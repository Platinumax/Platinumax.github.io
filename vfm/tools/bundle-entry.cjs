const { copyFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const source = path.resolve(__dirname, '../app');
const packageAssets = ['appinfo.json', 'assets/icon.png', 'assets/icon-large.png', 'assets/test-240.mp4', 'assets/test-360.mp4'];

function renderEntry() {
  const readText = name => readFileSync(path.join(source, name), 'utf8');
  const css = readText('style.css') + '\n' + readText('light-theme.css');
  const js = ['../service/trace.js', '../service/hosts.js', 'core.js', 'filmix.js', 'site-catalog.js', 'site-account.js', 'app.js'].map(readText).join('\n;\n');
  if (/<\/script/i.test(js) || /<\/style/i.test(css)) throw new Error('A bundled source contains an HTML closing tag');
  const version = JSON.parse(readText('appinfo.json')).version;
  const hash = require('node:crypto').createHash('sha256');
  for (const file of ['index.html', ...packageAssets]) hash.update(readFileSync(path.join(source, file)));
  const build = hash.update(css).update(js).digest('hex').slice(0, 10);
  const replacements = {
    VFM_VERSION: version,
    VFM_BUILD_LABEL: version + ' · ' + build,
    '/* VFM_BUNDLED_CSS */': css,
    '/* VFM_BUNDLED_JS */': `\nwindow.VFMStart.start(function () {\n${js}\n});\n`,
    VFM_BUNDLED_ICON: `data:image/png;base64,${readFileSync(path.join(source, 'assets/icon.png')).toString('base64')}`,
  };
  let html = readText('index.html');
  for (const [token, content] of Object.entries(replacements)) {
    if (html.split(token).length !== 2) throw new Error(`Missing or repeated bundle marker ${token}`);
    html = html.replace(token, () => content);
  }
  return html;
}

function stageApp(target) {
  mkdirSync(path.join(target, 'assets'), { recursive: true });
  writeFileSync(path.join(target, 'index.html'), renderEntry());
  for (const file of packageAssets) copyFileSync(path.join(source, file), path.join(target, file));
}

if (require.main === module) {
  const target = path.resolve(process.argv[2] || path.join(__dirname, '../.build/preview'));
  stageApp(target);
  console.log(path.join(target, 'index.html'));
}

module.exports = { renderEntry, stageApp, packageAssets };
