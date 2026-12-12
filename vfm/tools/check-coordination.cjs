const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const project = 'Platinumax/Platinumax.github.io';
const idPattern = '[A-Za-z0-9][A-Za-z0-9._-]{2,79}';

function entries(markdown, kind) {
  const headings = [...markdown.matchAll(new RegExp(`^## ${kind} (${idPattern})[ \\t]*\\r?$`, 'gm'))];
  const ids = new Set();
  return headings.map((match, index) => {
    const id = match[1];
    assert(!ids.has(id), `Duplicate ${kind} ID: ${id}`);
    ids.add(id);
    const body = markdown.slice(match.index + match[0].length, headings[index + 1]?.index).trim();
    const date = /^- Дата:[ \t]*(\d{4}-\d{2}-\d{2})(?:[ \t]*$|T)/m.exec(body)?.[1];
    const command = /^- Команда:[ \t]*(RUN|STOP|CONFIRM|RESUME)[ \t]*\r?$/m.exec(body)?.[1];
    const taskId = new RegExp(`^- Задание:[ \\t]*(${idPattern})[ \\t]*\\r?$`, 'm').exec(body)?.[1];
    return { id, date: date || '', command: command || '', taskId: taskId || '', body };
  });
}

function ledger(status, key) {
  const value = new RegExp(`^<!-- ${key}:([ A-Za-z0-9._-]*) -->[ \\t]*\\r?$`, 'm').exec(status)?.[1] || '';
  return new Set(value.trim().split(/ +/).filter(Boolean));
}

function classify(taskText, qaText, statusText) {
  const handled = ledger(statusText, 'handled');
  const observedQa = ledger(statusText, 'observed-qa');
  const tasks = entries(taskText, 'TASK');
  if (taskText.trim().toUpperCase() === 'STOP') {
    const hash = createHash('sha256').update(taskText.trim()).digest('hex').slice(0, 12);
    tasks.push({ id: `STOP-${hash}`, date: 'explicit', command: 'STOP', body: 'STOP' });
  }
  const unhandled = tasks.filter(item => !handled.has(item.id));
  const unreadQa = entries(qaText, 'QA').filter(item => !observedQa.has(item.id));
  return {
    stop: unhandled.find(item => item.command === 'STOP') || null,
    tasks: unhandled.filter(item => item.date && item.command === 'RUN'),
    controls: unhandled.filter(item => item.date && ['CONFIRM', 'RESUME'].includes(item.command)),
    invalidTaskIds: unhandled.filter(item => !item.date || !item.command).map(item => item.id),
    unreadQa,
  };
}

async function read(url) {
  const response = await fetch(url, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(14000),
    headers: { 'User-Agent': 'VFM-coordination', 'Cache-Control': 'no-cache' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.text();
}

async function snapshot() {
  const ref = JSON.parse(await read(`https://api.github.com/repos/${project}/git/ref/heads/main`));
  const sha = ref.object?.sha;
  assert.match(sha || '', /^[0-9a-f]{40}$/);
  const base = `https://raw.githubusercontent.com/${project}/${sha}/vfm`;
  const [task, qa, status] = await Promise.all(['TASK.md', 'QA.md', 'STATUS.md'].map(file => read(`${base}/${file}`)));
  return { task, qa, status, sha, checkedAt: new Date().toISOString() };
}

async function check() {
  const { task, qa, status, sha, checkedAt } = await snapshot();
  return { ...classify(task, qa, status), sha, checkedAt };
}

if (require.main === module) {
  check().then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { classify, check, ledger, snapshot };
