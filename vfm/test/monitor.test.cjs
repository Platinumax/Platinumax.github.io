const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { monitor, classifyEvent, append } = require('../tools/dispatch-monitor.cjs');

function journal(t) {
  const folder = fs.mkdtempSync(path.join(__dirname, 'monitor-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  return path.join(folder, 'events.jsonl');
}

test('allowlisted CLI events, bounded status writes, no payload or hidden reasoning', t => {
  const file = journal(t);
  const updates = [];
  let clock = 0;
  const stream = monitor(file, text => updates.push(text), () => clock);
  stream.event({ type: 'turn.started' });
  stream.event({ type: 'item.completed', item: { type: 'reasoning', text: 'PRIVATE' } });
  stream.event({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'PRIVATE' }] } });
  stream.event({ type: 'item.started', item: { type: 'command_execution', command: 'npm test && echo PRIVATE' } });
  stream.event({ type: 'item.completed', item: { type: 'command_execution', command: '"C:\\Windows\\powershell.exe" -Command "Set-Location vfm; npm.cmd test"', exit_code: 1, aggregated_output: 'PRIVATE' } });
  assert.equal(updates.length, 1);
  clock = 60000;
  stream.flush();
  assert.match(updates[1], /npm test.*1/);
  assert.equal(stream.summary(), updates[1]);
  stream.event({ type: 'error', message: 'PRIVATE' });
  const data = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(data + updates.join(), /PRIVATE/);
  assert.deepEqual(data.trim().split('\n').map(line => JSON.parse(line).action), ['analysis','edit','command','test','error']);
  for (const action of ['build', 'verify']) {
    assert.equal(classifyEvent({ type: 'item.started', item: { type: 'command_execution', command: 'npm run ' + action } }).action, action);
  }
});

test('journal rotates once and status retry respects interval', t => {
  const file = journal(t);
  for (let i = 0; i < 3; i++) append(file, { index: i }, 1);
  assert.equal(JSON.parse(fs.readFileSync(file + '.1')).index, 1);
  let attempts = 0, now = 0;
  const stream = monitor(file, () => { if (++attempts === 1) throw Error(); }, () => now);
  stream.event({ type: 'turn.started' });
  stream.flush();
  assert.equal(attempts, 1);
  now += 60000;
  stream.flush();
  assert.equal(attempts, 2);
});
