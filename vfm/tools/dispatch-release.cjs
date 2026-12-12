const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { gunzipSync } = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');
const { ledger } = require('./check-coordination.cjs');

const repo = 'Platinumax/Platinumax.github.io';
const remote = 'https://github.com/' + repo + '.git';
const github = 'https://api.github.com/repos/' + repo;
const pages = 'https://platinumax.github.io/vfm/';
const appId = 'io.github.platinumax.vfm';
const icon = 'https://raw.githubusercontent.com/' + repo + '/main/vfm/app/assets/icon-large.png';

class DispatchError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function run(program, args, cwd, options = {}) {
  const result = spawnSync(program, args, {
    cwd, input: options.input, encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never', ...options.env },
  });
  if (result.status !== 0 && !options.allowFailure) throw new DispatchError(options.code || 'git_or_archive');
  return result;
}

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function parts(version) {
  assert.match(version || '', /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/);
  return version.split('.').map(Number);
}

function packageEntry(ipk, app) {
  let tar;
  const members = new Set();
  for (let offset = 8; offset + 60 <= ipk.length;) {
    const header = ipk.subarray(offset, offset + 60);
    const sizeText = header.subarray(48, 58).toString('ascii').trim();
    assert.match(sizeText, /^\d+$/);
    const size = Number(sizeText);
    const data = offset + 60;
    assert(data + size <= ipk.length);
    const name = header.subarray(0, 16).toString('ascii').trim().replace(/\/$/, '');
    assert(!members.has(name));
    members.add(name);
    if (name === 'data.tar.gz') tar = gunzipSync(ipk.subarray(data, data + size), { maxOutputLength: 64 * 1024 * 1024 });
    offset = data + size + size % 2;
  }
  assert(tar && members.has('control.tar.gz') && members.has('debian-binary'));
  const prefix = 'usr/palm/applications/' + appId + '/';
  const files = new Map();
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString().split('\0')[0].replace(/^\.\//, '');
    if (!name) break;
    const sizeText = header.subarray(124, 136).toString().split('\0')[0].trim();
    assert.match(sizeText, /^[0-7]+$/);
    const size = Number.parseInt(sizeText, 8);
    const data = offset + 512;
    assert(data + size <= tar.length);
    if (name === prefix + 'appinfo.json' || name === prefix + app.main) {
      assert(!files.has(name));
      const mode = Number.parseInt(header.subarray(100, 108).toString().split('\0')[0].trim(), 8);
      assert(mode & 0o004);
      files.set(name, tar.subarray(data, data + size).toString('utf8'));
    }
    offset = data + Math.ceil(size / 512) * 512;
  }
  assert.deepEqual(JSON.parse(files.get(prefix + 'appinfo.json')), app);
  const html = files.get(prefix + app.main);
  assert.match(html, /<script id="vfm-runtime">/);
  assert.match(html, /<style id="vfm-style">/);
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=|<link\b[^>]*\bstylesheet\b/i);
}

function validateRelease(folder, previous) {
  const root = path.join(folder, 'vfm');
  const manifest = readJson(path.join(root, 'manifest.json'));
  const catalog = readJson(path.join(root, 'apps.json'));
  const app = readJson(path.join(root, 'app/appinfo.json'));
  const actual = parts(manifest.version);
  const base = parts(previous);
  const delta = actual[0] - base[0] || actual[1] - base[1] || actual[2] - base[2];
  assert(delta > 0, 'release version must increase');
  assert.equal(manifest.id, appId);
  assert.equal(app.id, appId);
  assert.equal(app.version, manifest.version);
  assert.equal(readJson(path.join(root, 'package.json')).version, manifest.version);
  assert.equal(app.main, 'index.html');
  assert.equal(app.type, 'web');
  assert.equal(manifest.type, 'web');
  assert.equal(manifest.iconUri, icon);
  assert.equal(manifest.sourceUrl, 'https://github.com/' + repo + '/tree/main/vfm');
  assert.equal(manifest.ipkUrl, 'releases/' + appId + '_' + manifest.version + '_all.ipk');
  assert.match(manifest.ipkHash.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(catalog.paging, { page: 1, count: 1, maxPage: 1, itemsTotal: 1 });
  assert.equal(catalog.packages.length, 1);
  const entry = catalog.packages[0];
  assert.equal(entry.id, appId);
  assert.equal(entry.iconUri, icon);
  assert.equal(entry.fullDescriptionUrl, 'description.html');
  assert.deepEqual(entry.manifest, manifest);
  const bytes = fs.readFileSync(path.join(root, manifest.ipkUrl));
  assert.equal(bytes.length, manifest.ipkSize);
  assert.equal(bytes.subarray(0, 8).toString('ascii'), '!<arch>\n');
  assert.equal(digest(bytes), manifest.ipkHash.sha256);
  packageEntry(bytes, app);
  assert(fs.statSync(path.join(root, 'description.html')).size);
  const png = fs.readFileSync(path.join(root, 'app/assets/icon-large.png'));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  return { manifest, catalog, iconHash: digest(png) };
}

function guardChanges(paths) {
  assert(paths.length > 0);
  for (const file of paths) {
    assert(file.startsWith('vfm/') && !/[\\:\r\n\0]/.test(file), 'file outside VFM');
    assert(!file.split('/').some(component => /^\.{1,2}$|^\.git(?:attributes|modules)?$|^\.env(?:\.|$)|^auth\.json$|^node_modules$/i.test(component)),
      'unsafe or confidential file path');
    assert(!/^vfm\/(?:TASK|QA|STATUS)\.md$/i.test(file), 'coordination is owned by the dispatcher');
  }
}

function statusText(text, { id, phase, percent, version, details, completed, observed = [] }) {
  const stamp = new Intl.DateTimeFormat('sv-SE', {
    dateStyle: 'short', timeStyle: 'medium', timeZone: 'Europe/Kyiv',
  }).format(new Date()) + ' (Киев)';
  const input = text.replace(/\r\n/g, '\n');
  assert.match(input, /^# Статус VFM/m);
  assert.match(input, /^- ID текущего задания: .+$/m);
  assert.match(input, /^- Статус: \*\*[^*]+\*\*$/m);
  assert.match(input, /^<!-- handled:.*-->$/m);
  let output = input
    .replace(/^- ID текущего задания: .+$/m, '- ID текущего задания: ' + '\x60' + id + '\x60')
    .replace(/^- Статус: \*\*[^*]+\*\*$/m, '- Статус: **' + phase + '**')
    .replace(/^- Готовность задания: \d+%$/m, '- Готовность задания: ' + percent + '%')
    .replace(/^- Последнее обновление: .+$/m, '- Последнее обновление: ' + stamp);
  if (version) output = output.replace(/^- Версия: .+$/m, '- Версия: ' + version);
  const mark = '## Диспетчер Windows';
  const section = mark + '\n\n- ' + details + '\n\n';
  if (output.includes(mark)) {
    output = output.replace(/^## Диспетчер Windows\n[\s\S]*?(?=^## |^<!-- handled:)/m, section);
  } else {
    output = output.replace(/\n## /, '\n' + section + '## ');
  }
  if (completed) {
    const ids = new Set([...ledger(output, 'handled'), id]);
    output = output.replace(/^<!-- handled:.*-->$/m, '<!-- handled: ' + [...ids].join(' ') + ' -->');
  }
  if (observed.length) {
    const ids = new Set([...ledger(output, 'observed-qa'), ...observed]);
    output = output.replace(/^<!-- observed-qa:.*-->$/m, '<!-- observed-qa: ' + [...ids].join(' ') + ' -->');
  }
  return output;
}

function createPublisher(config) {
  const checkout = path.join(config.root, 'publisher');
  function git(cwd, args, options) {
    return run(config.git, ['-c', 'core.hooksPath=NUL', '-c', 'core.fsmonitor=false', ...args], cwd, options);
  }

  function isolated(directory, args, options = {}) {
    const root = path.join(directory, 'workspace');
    const gitDir = path.join(directory, 'baseline.git');
    return git(root, ['-c', 'core.autocrlf=input', '--git-dir=' + gitDir, '--work-tree=' + root, ...args],
      { ...options, env: { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' } });
  }

  function prepare() {
    fs.mkdirSync(checkout, { recursive: true });
    if (!fs.existsSync(path.join(checkout, '.git'))) {
      git(checkout, ['init', '-q']);
      git(checkout, ['remote', 'add', 'origin', remote]);
      git(checkout, ['sparse-checkout', 'set', '--no-cone', '/vfm/']);
    }
    assert.equal(git(checkout, ['remote', 'get-url', 'origin']).stdout.trim(), remote);
    git(checkout, ['fetch', '-q', '--depth=64', 'origin', 'main']);
  }

  function onMain() {
    prepare();
    git(checkout, ['checkout', '-q', '--detach', 'FETCH_HEAD', '--force']);
  }

  function update(details) {
    onMain();
    const file = path.join(checkout, 'vfm/STATUS.md');
    const previous = fs.readFileSync(file, 'utf8');
    if (ledger(previous, 'handled').has(details.id) && details.phase !== 'WAITING') return;
    fs.writeFileSync(file, statusText(previous, details), 'utf8');
    git(checkout, ['add', '--', 'vfm/STATUS.md']);
    git(checkout, ['commit', '-qm', 'vfm: dispatcher ' + details.phase + ' ' + details.id]);
    git(checkout, ['push', '-q', 'origin', 'HEAD:main'], { code: 'github_push' });
  }

  function workspace(item, directory) {
    const root = path.join(directory, 'workspace');
    const baseline = path.join(directory, 'base.json');
    if (fs.existsSync(baseline)) return root;
    fs.mkdirSync(root, { recursive: true });
    prepare();
    assert.match(item.sha, /^[0-9a-f]{40}$/);
    git(checkout, ['fetch', '-q', '--depth=1', 'origin', item.sha]);
    const objects = git(checkout, ['ls-tree', '-rz', item.sha, '--', 'vfm']).stdout.split('\0').filter(Boolean);
    assert(objects.length && objects.every(line => /^100(?:644|755) blob /.test(line)));
    const archive = path.join(directory, 'base.tar');
    git(checkout, ['-c', 'core.autocrlf=false', 'archive', '--format=tar', '--output=' + archive, item.sha, 'vfm']);
    run(config.tar, ['-xf', archive], root);
    fs.rmSync(archive);
    const gitDir = path.join(directory, 'baseline.git');
    if (!fs.existsSync(gitDir)) {
      git(root, ['init', '-q', '--separate-git-dir', gitDir], { env: { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' } });
    }
    isolated(directory, ['add', '--', 'vfm']);
    const existing = isolated(directory, ['rev-parse', '--verify', 'HEAD'], { allowFailure: true });
    if (existing.status !== 0) {
      isolated(directory, ['-c', 'user.name=VFM Dispatcher', '-c', 'user.email=dispatcher@localhost', 'commit', '-qm', 'VFM base']);
    }
    const head = isolated(directory, ['rev-parse', 'HEAD']).stdout.trim();
    const baselineObjects = isolated(directory, ['ls-tree', '-rz', head, '--', 'vfm']).stdout.split('\0').filter(Boolean);
    assert.deepEqual(baselineObjects, objects);
    const version = readJson(path.join(root, 'vfm/app/appinfo.json')).version;
    if (config.dependencies) {
      fs.cpSync(config.dependencies, path.join(root, 'vfm/node_modules'), { recursive: true });
    }
    fs.writeFileSync(baseline, JSON.stringify({ head, version }));
    return root;
  }

  function staged(directory) {
    const root = path.join(directory, 'workspace');
    const { head, version } = readJson(path.join(directory, 'base.json'));
    assert.match(head, /^[0-9a-f]{40}$/);
    isolated(directory, ['add', '-A', '--', '.']);
    const diff = ['diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv', head];
    const files = isolated(directory, [...diff, '--name-only', '-z']).stdout.split('\0').filter(Boolean);
    if (files.length) guardChanges(files);
    const modes = isolated(directory, [...diff, '--raw', '--no-abbrev']).stdout;
    assert(!/^:\d+ (?:120000|160000) /m.test(modes), 'symlinks and submodules are outside the release format');
    return { root, diff, files, version };
  }

  function verifyDraft(directory) {
    const { root, files, version } = staged(directory);
    assert.equal(readJson(path.join(root, 'vfm/app/appinfo.json')).version, version);
    assert.equal(readJson(path.join(root, 'vfm/package.json')).version, version);
    assert.equal(readJson(path.join(root, 'vfm/package-lock.json')).version, version);
    assert(!files.some(file => /^vfm\/(?:releases\/|apps\.json$|manifest\.json$)/i.test(file)), 'drafts cannot change package artifacts');
    return files.length;
  }

  function release(item, directory) {
    const { root, diff, files, version } = staged(directory);
    assert(files.length, 'release contains no changes');
    const changedArtifacts = isolated(directory, [...diff, '--diff-filter=DM', '--name-only', '-z']).stdout.split('\0');
    assert(!changedArtifacts.some(file => /^vfm\/releases\/.*\.ipk$/i.test(file)), 'published packages are immutable');
    validateRelease(root, version);
    const patch = path.join(directory, 'release.patch');
    isolated(directory, [...diff, '--binary', '--full-index', '--output=' + patch]);
    onMain();
    const statusFile = path.join(checkout, 'vfm/STATUS.md');
    const previousStatus = fs.readFileSync(statusFile, 'utf8');
    if (ledger(previousStatus, 'handled').has(item.id)) throw new DispatchError('already_handled');
    const previousVersion = readJson(path.join(checkout, 'vfm/app/appinfo.json')).version;
    git(checkout, ['apply', '--index', '--3way', patch], { code: 'review_conflict' });
    const expected = validateRelease(checkout, previousVersion);
    fs.writeFileSync(statusFile, statusText(previousStatus, { id: item.id, phase: 'PUBLISHING', percent: 90,
      details: 'Пакет проверен локально. Диспетчер проверит GitHub Actions, публичные файлы и SHA-256.' }), 'utf8');
    git(checkout, ['add', '--', 'vfm/STATUS.md']);
    git(checkout, ['commit', '-qm', 'vfm: publish ' + expected.manifest.version, '-m', 'VFM-Task: ' + item.id]);
    return { expected, commit: git(checkout, ['rev-parse', 'HEAD']).stdout.trim() };
  }

  function pushOrConfirm(commit) {
    assert.match(commit, /^[0-9a-f]{40}$/);
    prepare();
    const exists = git(checkout, ['merge-base', '--is-ancestor', commit, 'FETCH_HEAD'], { allowFailure: true });
    if (exists.status === 0) return;
    const parent = git(checkout, ['rev-parse', commit + '^']).stdout.trim();
    const tip = git(checkout, ['rev-parse', 'FETCH_HEAD']).stdout.trim();
    if (tip !== parent) throw new DispatchError('main_advanced');
    git(checkout, ['push', '-q', 'origin', commit + ':main'], { code: 'github_push' });
  }

  return { update, workspace, verifyDraft, release, pushOrConfirm };
}

async function web(url, kind) {
  const response = await fetch(url, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'User-Agent': 'VFM-dispatcher', 'Cache-Control': 'no-cache' },
  });
  if (response.status !== 200) throw new DispatchError(response.status === 404 ? 'pages_pending' : 'remote_http');
  return kind === 'json' ? response.json() : Buffer.from(await response.arrayBuffer());
}

async function checkRelease(release) {
  const { expected, commit } = release;
  const runs = await web(github + '/actions/runs?event=push&head_sha=' + commit, 'json');
  const run = runs.workflow_runs.find(item => item.path === '.github/workflows/rankings.yml');
  if (!run || run.status !== 'completed') return false;
  if (run.conclusion !== 'success') throw new DispatchError('actions_failed');
  const [catalog, manifest, bytes, declaredIcon, pagesIcon, description] = await Promise.all([
    web(pages + 'apps.json', 'json'), web(pages + 'manifest.json', 'json'),
    web(pages + expected.manifest.ipkUrl), web(icon), web(pages + 'app/assets/icon-large.png'), web(pages + 'description.html'),
  ]);
  if (manifest.version !== expected.manifest.version) return false;
  if (digest(bytes) !== expected.manifest.ipkHash.sha256) return false;
  assert.equal(bytes.length, expected.manifest.ipkSize);
  assert.deepEqual(manifest, expected.manifest);
  assert.deepEqual(catalog, expected.catalog);
  assert.equal(digest(declaredIcon), expected.iconHash);
  assert.equal(digest(pagesIcon), expected.iconHash);
  assert(description.toString('utf8').includes('VFM'));
  return Number(run.id);
}

module.exports = { createPublisher, checkRelease, guardChanges, statusText, validateRelease, DispatchError };
