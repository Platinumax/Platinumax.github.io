const { copyFileSync, mkdirSync, readdirSync } = require('node:fs');
const path = require('node:path');

const target = process.argv[2];
if (!target) throw new Error('Usage: node vfm/tools/stage-pages.cjs <Pages artifact directory>');

const root = path.resolve(__dirname, '..');
const destination = path.resolve(target, 'vfm');
const files = ['apps.json', 'manifest.json', 'description.html', 'app/assets/icon-large.png'];
for (const file of readdirSync(path.join(root, 'releases'), { withFileTypes: true })) {
  if (file.isFile() && /^io\.github\.platinumax\.vfm_\d+\.\d+\.\d+_all\.ipk$/.test(file.name)) {
    files.push(path.join('releases', file.name));
  }
}
for (const file of files) {
  const output = path.join(destination, file);
  mkdirSync(path.dirname(output), { recursive: true });
  copyFileSync(path.join(root, file), output);
}
console.log(`Staged ${files.length} public VFM files under ${destination}`);
