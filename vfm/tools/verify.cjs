const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { readFileSync, statSync } = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const acorn = require('acorn');
const { renderEntry, packageAssets } = require('./bundle-entry.cjs');

const root = path.resolve(__dirname, '..');
const base = new URL('https://platinumax.github.io/vfm/');
const rawBase = new URL('https://raw.githubusercontent.com/Platinumax/Platinumax.github.io/main/vfm/');
const catalog = require('../apps.json');
const manifest = require('../manifest.json');
const app = require('../app/appinfo.json');
const [entry] = catalog.packages;
assert.deepEqual(catalog.paging, { page: 1, count: 1, maxPage: 1, itemsTotal: 1 });
assert.equal(catalog.packages.length, 1);
assert.equal(entry.id, app.id);
assert.equal(entry.iconUri, manifest.iconUri);
assert.deepEqual(entry.manifest, manifest);
assert.equal(manifest.id, app.id);
assert.equal(manifest.version, app.version);
assert.equal(manifest.type, app.type);
assert.match(manifest.ipkHash.sha256, /^[0-9a-f]{64}$/);

function publicRelative(url) {
  const target = new URL(url, base);
  const host = [base, rawBase].find(item => target.origin === item.origin && target.pathname.startsWith(item.pathname));
  assert(host, `Unexpected public URL: ${target.href}`);
  return target.pathname.slice(host.pathname.length);
}

assert.equal(new URL(manifest.ipkUrl, rawBase).origin, rawBase.origin);
assert.equal(new URL(entry.fullDescriptionUrl, rawBase).origin, rawBase.origin);

const location = path.join(root, publicRelative(manifest.ipkUrl));
const ipk = readFileSync(location);
assert.equal(ipk.subarray(0, 8).toString(), '!<arch>\n');
assert.equal(ipk.length, manifest.ipkSize);
assert.equal(createHash('sha256').update(ipk).digest('hex'), manifest.ipkHash.sha256);
for (const url of [manifest.iconUri, entry.fullDescriptionUrl]) {
  assert(statSync(path.join(root, publicRelative(url))).isFile());
}

const cli = require.resolve('@webos-tools/cli/bin/ares-package.js');
const output = spawnSync(process.execPath, [cli, '--info-detail', location], { encoding: 'utf8', cwd: root });
if (output.error) throw output.error;
assert.equal(output.status, 0, output.stderr);
assert(output.stdout.includes(app.id));
let bundle;
for (let offset = 8; offset + 60 <= ipk.length;) {
  const label = ipk.subarray(offset, offset + 16).toString().trim().replace(/\/$/, '');
  const size = Number(ipk.subarray(offset + 48, offset + 58).toString().trim());
  assert(Number.isInteger(size) && size >= 0 && offset + 60 + size <= ipk.length);
  if (label === 'data.tar.gz') bundle = gunzipSync(ipk.subarray(offset + 60, offset + 60 + size));
  offset += 60 + size + size % 2;
}
assert(bundle, 'IPK data archive is missing');
const contents = new Map();
const modes = new Map();
for (let offset = 0; offset + 512 <= bundle.length;) {
  const name = bundle.subarray(offset, offset + 100).toString().split('\0')[0].replace(/^\.\//, '');
  if (!name) break;
  const size = parseInt(bundle.subarray(offset + 124, offset + 136).toString().split('\0')[0].trim(), 8);
  assert(Number.isInteger(size) && size >= 0 && offset + 512 + size <= bundle.length);
  contents.set(name, bundle.subarray(offset + 512, offset + 512 + size));
  modes.set(name, parseInt(bundle.subarray(offset + 100, offset + 108).toString().split('\0')[0].trim(), 8));
  offset += 512 + Math.ceil(size / 512) * 512;
}
const prefix = `usr/palm/applications/${app.id}/`;
for (const file of packageAssets) {
  const packaged = contents.get(prefix + file);
  assert(packaged?.length, `Missing inside IPK: ${file}`);
  assert(packaged.equals(readFileSync(path.join(root, 'app', file))), `Packaged asset differs from source: ${file}`);
  assert(modes.get(prefix + file) & 0o004, `Packaged asset is not readable by other users: ${file}`);
}
for (const dir of [prefix, `${prefix}assets/`]) assert(modes.get(dir) & 0o001, `Packaged directory is not traversable: ${dir}`);
const packagedMetadata = JSON.parse(contents.get(`${prefix}appinfo.json`).toString());
assert.deepEqual(packagedMetadata, app);
const service = require('../service/package.json');
const serviceMetadata = require('../service/services.json');
assert.equal(service.version, app.version);
assert.equal(serviceMetadata.id, service.name);
const servicePrefix = 'usr/palm/services/' + service.name + '/';
for (const file of ['package.json', 'services.json', 'service.js', 'session.js', 'store.js', 'transport.js', 'catalog.js', 'account.js', 'player.js', 'rating.js', 'trace.js', 'hosts.js', 'sites.js', 'isrg-root-x1.pem', 'THIRD_PARTY.md']) {
  const packaged = contents.get(servicePrefix + file);
  assert(packaged && packaged.equals(readFileSync(path.join(root, 'service', file))), 'Invalid service asset: ' + file);
  if (file.endsWith('.js')) acorn.parse(packaged.toString(), { ecmaVersion: 5 });
}
const entryPoint = contents.get(prefix + packagedMetadata.main).toString();
assert(modes.get(prefix + packagedMetadata.main) & 0o004);
assert.equal(entryPoint, renderEntry());
const label = /id="build-label" hidden>([0-9.]+) · [a-f0-9]{10}</.exec(entryPoint);
assert.equal(label && label[1], app.version);
assert(entryPoint.includes('Vlas Filmix · ' + app.version));
assert.doesNotMatch(entryPoint, /<script\b[^>]*\bsrc\s*=|<link\b[^>]*\bstylesheet\b/i);
for (const name of ['vfm-bootstrap', 'vfm-runtime']) {
  const script = new RegExp(`<script id="${name}">([\\s\\S]*?)<\\/script>`).exec(entryPoint);
  assert(script, `Missing ${name} in entry point`);
  acorn.parse(script[1], { ecmaVersion: 5 });
}
assert(entryPoint.includes('<img id="boot-logo" src="data:image/png;base64,'));
for (const formerlyExternal of ['style.css', 'core.js', 'filmix.js', 'app.js']) {
  assert(!contents.has(prefix + formerlyExternal), `Startup script or stylesheet was not consolidated: ${formerlyExternal}`);
}
assert(entryPoint.includes('<h1>VFM</h1>'), 'Expected a static VFM wordmark');
console.log(`IPK structure, application metadata, catalog and SHA‑256 verified for ${app.id} ${app.version}`);
