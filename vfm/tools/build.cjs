const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdirSync, readFileSync, statSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const app = path.join(root, 'app');
const packages = path.join(root, 'releases');
const pkg = require('../package.json');
const info = require('../app/appinfo.json');
const rawRoot = 'https://raw.githubusercontent.com/Platinumax/Platinumax.github.io/main/vfm/';
const packageName = `${info.id}_${info.version}_all.ipk`;

if (pkg.version !== info.version) throw new Error('package.json and appinfo.json versions differ');
for (const file of ['assets/icon.png', 'assets/icon-large.png', 'assets/test-240.mp4', 'assets/test-360.mp4']) {
  if (!statSync(path.join(app, file)).size) throw new Error(`Missing app asset: ${file}`);
}
mkdirSync(packages, { recursive: true });
if (!process.argv.includes('--catalog-only')) {
  const cli = require.resolve('@webos-tools/cli/bin/ares-package.js');
  const result = spawnSync(process.execPath, [cli, '--no-minify', '-o', packages, app], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`ares-package failed (${result.status})`);
}

const ipk = readFileSync(path.join(packages, packageName));
const iconUri = `${rawRoot}app/${info.largeIcon}`;
const manifest = {
  id: info.id, version: info.version, type: info.type, title: info.title, appDescription: info.appDescription,
  iconUri, sourceUrl: 'https://github.com/Platinumax/Platinumax.github.io/tree/main/vfm',
  ipkUrl: `releases/${packageName}`, ipkHash: { sha256: createHash('sha256').update(ipk).digest('hex') }, ipkSize: ipk.length
};
const index = {
  paging: { page: 1, count: 1, maxPage: 1, itemsTotal: 1 },
  packages: [{ id: info.id, title: info.title, category: 'multimedia', iconUri,
    shortDescription: 'Каталог Filmix и плеер для LG webOS. Экспериментальная версия.',
    fullDescriptionUrl: 'description.html', manifest }]
};
function json(file, data) { writeFileSync(path.join(root, file), `${JSON.stringify(data, null, 2)}\n`); }
json('apps.json', index);
json('manifest.json', manifest);
console.log(`${packageName}: ${ipk.length} bytes, SHA‑256 ${manifest.ipkHash.sha256}`);
