const assert = require('node:assert/strict');
const test = require('node:test');
const { classify } = require('../tools/check-coordination.cjs');

test('selects only new task IDs and QA records, and detects STOP independently of order', () => {
  const request = [
    '## TASK VFM-001', '- Дата: 2026-12-12', '- Команда: RUN', 'Completed.',
    '## TASK VFM-002', '- Дата: 2026-12-12', '- Команда: RUN', 'New.',
    '## TASK VFM-003', '- Дата: 2026-12-12', '- Команда: STOP',
    '## TASK VFM-004', '- Команда: RUN', 'Missing date.',
  ].join('\n');
  const qa = '## QA VFM-QA-001\n- Задание: VFM-001\n\n## QA VFM-QA-002\n- Задание: VFM-002';
  const status = '<!-- handled: VFM-001 -->\n<!-- observed-qa: VFM-QA-001 -->';
  const result = classify(request, qa, status);
  assert.deepEqual(result.tasks.map(task => task.id), ['VFM-002']);
  assert.deepEqual(result.invalidTaskIds, ['VFM-004']);
  assert.deepEqual(result.unreadQa.map(report => [report.id, report.taskId]), [['VFM-QA-002', 'VFM-002']]);
  assert.equal(result.stop.id, 'VFM-003');
  assert.equal(classify(request, qa, '<!-- handled: VFM-001 VFM-002 VFM-003 -->').stop, null);
});

test('rejects duplicate IDs and gives a standalone STOP a stable ID', () => {
  assert.throws(() => classify('## TASK VFM-001\n\n## TASK VFM-001', '', ''), /Duplicate/);
  const stop = classify('STOP', '', '').stop;
  assert.match(stop.id, /^STOP-[0-9a-f]{12}$/);
  assert.equal(classify('STOP\n', '', `<!-- handled: ${stop.id} -->`).stop, null);
});
