const fs = require('node:fs');
const { spawn } = require('node:child_process');

const stages = {
  analysis: 'Codex начал анализ задания.',
  edit: 'Codex сообщил об изменении файлов.',
  test: 'npm test',
  verify: 'npm run verify',
  build: 'npm run build',
  error: 'CLI сообщил об ошибке.',
};

function classifyEvent(event) {
  if (['error', 'turn.failed'].includes(event.type)) return { action: 'error' };
  if (event.type === 'turn.started') return { action: 'analysis' };
  const item = event.item;
  if (!item || !['item.started', 'item.completed'].includes(event.type)) return;
  const done = event.type === 'item.completed';
  if (item.type === 'file_change') {
    if (item.status === 'failed') return { action: 'error' };
    return { action: 'edit', count: Array.isArray(item.changes) ? item.changes.length : 0 };
  }
  if (item.type !== 'command_execution') return;
  // Accept only a single, exact command, optionally wrapped by Windows PowerShell.
  const cmd = String(item.command).replace(/^"[^"]*\\powershell\.exe" -Command "([^"]+)"$/i, '$1')
    .replace(/^Set-Location (?:\.\\)?vfm;\s*/i, '');
  const match = /^npm(?:\.cmd)? (test|run (?:test|build|verify))$/i.exec(cmd);
  const action = match ? match[1].toLowerCase().split(' ').pop() : 'command';
  return { action, result: done ? 'finished' : 'started',
    ...(done && Number.isInteger(item.exit_code) ? { exit: item.exit_code } : {}) };
}

function append(file, row, max = 512 * 1024) {
  if (fs.existsSync(file) && fs.statSync(file).size >= max) fs.renameSync(file, file + '.1');
  fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
}

function monitor(file, publish, now = Date.now) {
  let pending, last = -Infinity, previous;
  const results = new Map();
  function record(row) {
    try { append(file, row); } catch { /* A journal failure must not orphan the worker. */ }
  }
  function flush() {
    if (!pending || now() - last < 60000) return;
    last = now();
    try { publish(pending); pending = null; }
    catch { record({ action: 'status_retry' }); }
  }
  function event(data) {
    const row = classifyEvent(data);
    if (!row) return;
    record(row);
    if (Object.hasOwn(stages, row.action)) {
      const detail = stages[row.action] + (row.result === 'started' ? ' запущен.' :
        row.result ? ' завершён, код ' + (row.exit ?? 'неизвестен') + '.' : '');
      if (row.result === 'finished') results.set(row.action, detail);
      if (previous !== detail) pending = previous = detail;
    }
    flush();
  }
  return { event, record, flush, summary: () => [...results.values()].join(' ') };
}

function openViewer(file, id, record, powershell) {
  const args = [__filename, file, id, process.pid].map(value => '"' + value + '"').join(' ');
  const launcher = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference="Stop"; if ([Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { exit 1 }; ' +
    'Start-Process -FilePath $env:VFM_NODE -ArgumentList $env:VFM_ARGS -WindowStyle Normal'], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, VFM_NODE: process.execPath, VFM_ARGS: args },
  });
  launcher.on('error', () => record({ action: 'viewer_failed' }));
  launcher.on('exit', code => record({ action: code === 0 ? 'viewer_requested' : 'viewer_failed' }));
}

if (require.main === module) {
  const [, , file, id, parent] = process.argv;
  process.title = 'VFM ' + id;
  console.log('VFM', id, ' | CLI events');
  let offset = 0;
  const timer = setInterval(() => {
    try {
      const data = fs.readFileSync(file, 'utf8');
      if (data.length < offset) offset = 0;
      const end = data.lastIndexOf('\n') + 1;
      if (end > offset) console.log(data.slice(offset, end).trimEnd());
      offset = end;
      process.kill(Number(parent), 0);
    } catch {
      clearInterval(timer);
      setTimeout(() => process.exit(), 5000);
    }
  }, 400);
}
module.exports = { monitor, openViewer, append, classifyEvent };
