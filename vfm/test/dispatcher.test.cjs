const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, rmSync, rmdirSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { atomicWrite, dispatcher, initialState, failureDelay } = require('../tools/dispatch-vfm.cjs');
const { DispatchError, guardChanges, statusText, validateRelease } = require('../tools/dispatch-release.cjs');

const sha = 'f'.repeat(40);
const release = { commit: 'e'.repeat(40), expected: { manifest: { version: '0.1.5' } } };
const trigger = (id, command = 'RUN') => '## TASK ' + id + '\n- Дата: 2026-12-12\n- Команда: ' + command + '\n';

function fixture() {
  const status = { task: '', qa: '', status: '<!-- handled: -->', sha };
  const history = [];
  let saved = initialState();
  const local = { now: 0, live: false, answer: 'READY', report: undefined, publication: false };
  const adapter = {
    snapshot: async () => { if (local.offline) throw Error('offline'); return { ...status }; },
    now: () => local.now,
    save: state => { saved = structuredClone(state); },
    log: (event, id) => history.push({ event, id }),
    update: event => {
      history.push(event);
      if (event.completed) status.status = status.status.replace(' -->', ' ' + event.id + ' -->');
    },
    prepare: item => history.push({ event: 'workspace', id: item.id, sha: item.sha }),
    alive: () => local.live,
    recover: () => local.report,
    launch: async item => { history.push({ event: 'launch', id: item.id }); return local.answer; },
    verifyDraft: () => 3,
    release: () => release,
    pushOrConfirm: commit => history.push({ event: 'push_or_confirm', commit }),
    checkRelease: async () => local.publication,
  };
  return { local, adapter, status, history, get saved() { return structuredClone(saved); } };
}

test('idle polls leave CLI and status untouched', async () => {
  const f = fixture();
  const agent = dispatcher(f.adapter, f.saved);
  for (let i = 0; i < 3; i++) {
    assert.equal(await agent.tick(), 'WAITING');
    f.local.now += 300000;
  }
  assert.deepEqual(f.history, []);
});

test('worker stages and failed tests survive a blocked outcome without publication', async () => {
  const f = fixture();
  f.status.task = trigger('VFM-MONITOR');
  f.adapter.launch = async (item, publish, finish) => {
    publish('analysis');
    finish('npm test exit 1');
    return 'BLOCKED';
  };
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'BLOCKED');
  assert.match(f.history.find(row => row.phase === 'BLOCKED').details, /npm test exit 1/);
  assert(!f.history.some(row => row.event === 'push_or_confirm'));
});

test('new RUN, repeated ID, and QA receipt wait for real publication evidence', async () => {
  const f = fixture();
  f.status.task = trigger('VFM-NEW');
  f.status.qa = '## QA VFM-QA-NEW\n- Задание: VFM-NEW';
  const agent = dispatcher(f.adapter, f.saved);
  assert.equal(await agent.tick(), 'PUBLISHING');
  assert.equal(f.saved.active.phase, 'verifying');
  assert(!f.status.status.includes('VFM-NEW'));
  assert.equal(await agent.tick(), 'PUBLISHING');
  f.local.publication = 1234;
  assert.equal(await agent.tick(), 'WAITING');
  assert.equal(await agent.tick(), 'WAITING');
  assert.equal(f.saved.active, null);
  assert.deepEqual(f.history.filter(entry => entry.event === 'launch'), [{ event: 'launch', id: 'VFM-NEW' }]);
  assert.deepEqual(f.history.filter(entry => entry.event === 'qa_observed'), [{ event: 'qa_observed', id: 'VFM-QA-NEW' }]);
  assert.deepEqual(f.history.filter(entry => entry.phase).map(entry => entry.phase), ['IN_PROGRESS', 'READY_FOR_QA', 'WAITING']);
  assert.equal(f.history.filter(entry => entry.event === 'checking_pages').length, 1);
  assert.match(f.status.status, /VFM-NEW/);
  assert.equal(f.history.find(entry => entry.event === 'workspace').sha, sha);
});

test('typed infrastructure block remains queued without attempting a release', async () => {
  const f = fixture();
  f.status.task = trigger('VFM-INFRA') + trigger('VFM-NEXT');
  f.local.answer = { outcome: 'BLOCKED', reason: 'INFRASTRUCTURE_HANDOFF' };
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'BLOCKED');
  assert.equal(f.saved.active, null);
  assert.match(f.saved.parked['VFM-INFRA'].blockage.details, /публикации инфраструктуры/);
  assert.equal(f.saved.parked['VFM-INFRA'].item.id, 'VFM-INFRA');
  assert.deepEqual(f.saved.queue.map(entry => entry.id), ['VFM-NEXT']);
  assert(!f.history.some(entry => entry.event === 'push_or_confirm'));
  f.status.status = '<!-- handled: VFM-INFRA -->';
  f.local.answer = 'READY';
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PUBLISHING');
  assert.deepEqual(f.history.filter(entry => entry.event === 'launch').map(entry => entry.id), ['VFM-INFRA', 'VFM-NEXT']);
});

test('STOP persists across restart and leaves queued work untouched', async () => {
  const f = fixture();
  const state = f.saved;
  state.queue.push({ id: 'VFM-OLDER', sha });
  f.status.task = trigger('VFM-NEW') + trigger('VFM-STOP', 'STOP');
  const agent = dispatcher(f.adapter, state);
  assert.equal(await agent.tick(), 'STOPPED');
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'STOPPED');
  assert.deepEqual(f.saved.queue, [{ id: 'VFM-OLDER', sha }]);
  assert.equal(f.saved.stopped, 'VFM-STOP');
  assert.equal(f.history.filter(entry => entry.event === 'launch').length, 0);
});

test('GitHub offline and duplicate Markdown IDs fail closed and back off', async () => {
  const f = fixture();
  const agent = dispatcher(f.adapter, f.saved);
  f.local.offline = true;
  f.status.task = trigger('VFM-NEW');
  assert.equal(await agent.tick(), 'RETRY');
  assert.equal(f.saved.networkAfter, 300000);
  f.local.offline = false;
  assert.equal(await agent.tick(), 'RETRY');
  assert.equal(f.history.length, 1);
  f.status.task += trigger('VFM-NEW');
  f.local.now = 300000;
  assert.equal(await agent.tick(), 'RETRY');
  assert.equal(f.saved.networkAfter, 900000);
  assert(!f.history.some(entry => entry.event === 'launch'));
  f.local.now = 900000;
  f.status.task = trigger('VFM-NEW');
  assert.equal(await agent.tick(), 'PUBLISHING');
  assert.equal(f.saved.networkFailures, 0);
});

test('limits retain accepted work and a second job through serialized restart', async () => {
  const f = fixture();
  f.status.task = trigger('VFM-ONE') + trigger('VFM-TWO');
  f.local.answer = 'LIMIT';
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'RETRY');
  assert.deepEqual(f.saved.queue.map(entry => entry.id), ['VFM-TWO']);
  assert.equal(f.saved.active.item.id, 'VFM-ONE');
  assert.equal(f.saved.active.after, 900000);
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'RETRY');
  assert.equal(f.history.filter(entry => entry.event === 'launch').length, 1);
  f.local.answer = 'READY';
  f.local.now = 900000;
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PUBLISHING');
  assert.equal(f.history.filter(entry => entry.event === 'launch').length, 2);
  assert.equal(failureDelay(12, 900000), 7200000);
});

test('013 takes priority over the legacy blocked head; 011 and 012 drafts can proceed independently', async () => {
  const f = fixture();
  const id = 'VFM-20261212-011';
  const next = 'VFM-20261212-012';
  const recovery = 'VFM-20261212-013';
  const state = f.saved;
  state.active = { item: { id, sha }, phase: 'blocked', after: 0, blockage: { details: 'original', reported: true } };
  state.queue.push({ id: next, sha }, { id: recovery, sha });
  for (const key of ['parked','workDone','confirmed','controlsSeen']) delete state[key];
  f.status.task = trigger(id) + trigger(next) + trigger(recovery);
  assert.equal(await dispatcher(f.adapter, state).tick(), 'RECOVERY');
  assert.equal(f.saved.active, null);
  assert.equal(f.saved.parked[id].blockage.details, 'original');
  assert.equal(f.saved.parked[id].waitForPrerequisites, true);
  assert(!f.history.some(row => row.event === 'launch'));
  f.status.status = '<!-- handled: ' + recovery + ' -->';
  f.local.answer = 'PARTIAL';
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PARTIAL');
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PARTIAL');
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PARTIAL');
  const idle = dispatcher(f.adapter, f.saved);
  assert.equal(await idle.tick(), 'BLOCKED');
  assert.deepEqual(f.history.filter(row => row.event === 'launch').map(row => row.id),
    [id + '.CAT', next + '.CONFIG', next + '.CAT']);
  assert.equal(Object.keys(f.saved.workDone).length, 3);
  assert(idle.overview().some(row => row.id === id && row.state === 'BLOCKED'));
  assert(idle.overview().some(row => row.id === next + '.CONFIG' && row.state === 'PARTIAL'));
  assert(!f.status.status.includes(id));
  assert(!f.history.some(row => row.event === 'push_or_confirm'));
});

test('dependencies and CONFIRM survive restart and prevent publication until their evidence arrives', async () => {
  const f = fixture();
  f.status.task = trigger('VFM-DRAFT') + '- Режим: WORK\n' +
    trigger('VFM-RELEASE') + '- Зависит от: VFM-DRAFT\n- Условия: TEST_LG_OK\n';
  f.local.answer = 'PARTIAL';
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PARTIAL');
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'BLOCKED');
  f.status.task += trigger('VFM-EMPTY-PROOF', 'CONFIRM') + '- Условие: TEST_LG_OK\n';
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'BLOCKED');
  f.local.answer = 'READY';
  f.status.task += trigger('VFM-TEST-PROOF', 'CONFIRM') + '- Условие: TEST_LG_OK\n- Доказательство: VFM-QA-TEST\n';
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PUBLISHING');
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PUBLISHING');
  f.local.publication = 123;
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'WAITING');
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'WAITING');
  assert.equal(f.history.filter(row => row.event === 'push_or_confirm').length, 1);
  assert.equal(f.history.filter(row => row.event === 'condition_confirmed').length, 1);
  assert.match(f.status.status, /VFM-RELEASE/);
  assert.doesNotMatch(f.status.status, /VFM-DRAFT/);
});

test('RESUME is consumed once; STOP preserves blocked and partial work', async () => {
  const f = fixture();
  f.status.task = trigger('VFM-PARK') + trigger('VFM-DRAFT') + '- Режим: WORK\n';
  f.local.answer = { outcome: 'BLOCKED', reason: 'LIVE_QA_REQUIRED' };
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'BLOCKED');
  f.local.answer = 'PARTIAL';
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PARTIAL');
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'BLOCKED');
  f.status.task += trigger('VFM-RETRY', 'RESUME') + '- Задание: VFM-PARK\n';
  f.local.answer = { outcome: 'BLOCKED', reason: 'LIVE_QA_REQUIRED' };
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'BLOCKED');
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'BLOCKED');
  f.status.task += trigger('VFM-STOP', 'STOP') + trigger('VFM-LATER');
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'STOPPED');
  assert(f.saved.parked['VFM-PARK']);
  assert(f.saved.workDone['VFM-DRAFT']);
  assert.deepEqual(f.history.filter(row => row.event === 'launch').map(row => row.id),
    ['VFM-PARK', 'VFM-DRAFT', 'VFM-PARK']);
});

test('READY cannot make an offline work item publish', async () => {
  const f = fixture();
  f.status.task = trigger('VFM-DRAFT') + '- Режим: WORK\n';
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'BLOCKED');
  assert.equal(f.saved.parked['VFM-DRAFT'].blockage.reason, 'validation_failed');
  assert(!f.history.some(row => row.event === 'push_or_confirm'));
  assert(!f.saved.workDone['VFM-DRAFT']);
});

test('restart waits for an existing CLI process, then reuses its successful package', async () => {
  const f = fixture();
  f.status.task = trigger('VFM-CRASH');
  const state = f.saved;
  state.active = { item: { id: 'VFM-CRASH', sha }, phase: 'running', announced: true, failures: 0, after: 0 };
  f.local.live = true;
  assert.equal(await dispatcher(f.adapter, state).tick(), 'RUNNING');
  f.local.live = null;
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'RUNNING');
  f.local.live = false;
  f.local.report = 'READY';
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PUBLISHING');
  assert(!f.history.some(entry => entry.event === 'launch'));
  assert(f.history.some(entry => entry.event === 'push_or_confirm'));
});

test('an interrupted result without a receipt retries; moving main rebuilds the commit without another CLI', async () => {
  const f = fixture();
  f.status.task = trigger('VFM-CRASH');
  const state = f.saved;
  state.active = { item: { id: 'VFM-CRASH', sha }, phase: 'running', announced: true, failures: 0, after: 0 };
  f.local.report = 'CRASH';
  assert.equal(await dispatcher(f.adapter, state).tick(), 'RETRY');
  assert.equal(f.saved.active.phase, 'accepted');
  const originalPush = f.adapter.pushOrConfirm;
  f.adapter.pushOrConfirm = () => { throw new DispatchError('main_advanced'); };
  f.local.now = 300000;
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'RETRY');
  assert.equal(f.saved.active.phase, 'packaged');
  f.adapter.pushOrConfirm = originalPush;
  f.local.now = 600000;
  assert.equal(await dispatcher(f.adapter, f.saved).tick(), 'PUBLISHING');
  assert.equal(f.history.filter(entry => entry.event === 'launch').length, 1);
});

test('persistent JSON replacement, strict publication scope and existing release validation', () => {
  const holder = mkdtempSync(path.join(os.tmpdir(), 'vfm-dispatcher-'));
  const name = path.join(holder, 'state.json');
  try {
    atomicWrite(name, { i: 1 });
    atomicWrite(name, { i: 2 });
    assert.deepEqual(JSON.parse(readFileSync(name, 'utf8')), { i: 2 });
  } finally { rmSync(name, { force: true }); rmdirSync(holder); }
  guardChanges(['vfm/app/app.js', 'vfm/releases/io.github.platinumax.vfm_0.1.4_all.ipk']);
  for (const forbidden of ['.github/workflows/pages.yml', 'vfm/QA.md', 'vfm/.env', 'vfm/app/../outside', 'vfm/app/.gitmodules']) {
    assert.throws(() => guardChanges([forbidden]));
  }
  assert.equal(validateRelease(path.resolve(__dirname, '../..'), '0.0.0').manifest.version, require('../manifest.json').version);
});

test('status updates preserve history and handled IDs', () => {
  const before = '# Статус VFM\n\n- ID текущего задания: previous\n- Статус: **WAITING**\n- Готовность задания: 0%\n' +
    '- Последнее обновление: old\n- Версия: 0.1.4\n\n## История\n\nСохрани меня.\n\n<!-- handled: VFM-OLD -->\n<!-- observed-qa: -->\n';
  const after = statusText(before, { id: 'VFM-NEW', phase: 'READY_FOR_QA', percent: 100, version: '0.1.5', details: 'QA', completed: true, observed: ['VFM-QA-NEW'] });
  const latest = statusText(after, { id: 'VFM-NEW', phase: 'WAITING', percent: 100, details: 'Ожидание' });
  assert.match(latest, /Сохрани меня/);
  assert.match(latest, /VFM-OLD VFM-NEW/);
  assert.match(latest, /VFM-QA-NEW/);
  assert.match(latest, /- Версия: 0\.1\.5/);
  assert.equal(latest.match(/## Диспетчер Windows/g).length, 1);
});
