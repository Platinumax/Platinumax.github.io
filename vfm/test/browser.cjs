const assert = require('node:assert/strict');
const path = require('node:path');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const { chromium } = require('playwright-core');
const { stageApp } = require('../tools/bundle-entry.cjs');

const scratch = path.resolve(__dirname, '../.build');
mkdirSync(scratch, { recursive: true });
const generated = mkdtempSync(path.join(scratch, 'browser-'));
stageApp(generated);
const index = pathToFileURL(path.join(generated, 'index.html')).href;
const html = readFileSync(path.join(generated, 'index.html'), 'utf8');
const target = process.env.VFM_BROWSER_PATH || (process.platform === 'win32' ?
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : '');
const catalog = { status: 'ok', page: 1, has_next_page: false, items: [{
  id: 17, title: 'Тестовый сериал', original_name: 'Local test', year: 2026, last_episode: 2,
  url: 'https://filmix.fm/seria/drama/17-test.html', genres: [{ id: 1, name: 'Драмы' }]
}] };
const cors = { 'access-control-allow-origin': 'null', 'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'authorization,content-type,hash' };

async function browserPage(t, options = {}) {
  if (target) assert(existsSync(target), 'Set VFM_BROWSER_PATH to a Chromium executable');
  const browser = await chromium.launch(target ? { executablePath: target, headless: true } : { headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, ...options });
  page.setDefaultTimeout(10000);
  return page;
}

function entryOnly(name, transform = text => text) {
  const folder = path.join(generated, name);
  mkdirSync(folder);
  const file = path.join(folder, 'index.html');
  writeFileSync(file, transform(html));
  return pathToFileURL(file).href;
}

test('static startup wordmark remains visible when JavaScript is disabled', { timeout: 20000 }, async t => {
  const page = await browserPage(t, { javaScriptEnabled: false });
  await page.goto(index);
  assert.equal(await page.locator('#boot-screen h1').innerText(), 'VFM');
  assert(await page.locator('#boot-screen').isVisible());
  assert.match(await page.locator('#boot-status').innerText(), /Ожидаем JavaScript/);
  assert.equal(await page.locator('#shell').isVisible(), false);
});

test('only index.html is needed with local resources absent and Filmix unreachable', { timeout: 20000 }, async t => {
  const page = await browserPage(t);
  const attemptedFiles = [];
  page.on('request', request => { if (request.url().startsWith('file:')) attemptedFiles.push(request.url()); });
  await page.route('https://api.filmix.tv/**', route => route.abort());
  const singleFile = entryOnly('only-html');
  await page.goto(singleFile + '?token=fixture-secret#also-hidden');
  await page.getByRole('alert').getByText('Нет доступа к Filmix', { exact: false }).waitFor();
  await page.locator('[data-key="nav-diagnostics"]').click();
  const environment = await page.locator('#screen .launch-environment').innerText();
  assert.match(environment, /location\.href: file:.*index\.html/);
  assert.match(environment, /document\.baseURI: file:.*index\.html/);
  assert.match(environment, /core\.js → file:.*only-html\/core\.js/);
  assert.doesNotMatch(environment, /fixture-secret|also-hidden/);
  assert.match(await page.locator('#diagnostic-events').innerText(), /Встроенный PNG · отображается/);
  assert.deepEqual(attemptedFiles.map(url => url.split('?')[0]), [singleFile]);
});

test('a startup JavaScript exception is logged without exposing raw error text', { timeout: 20000 }, async t => {
  const page = await browserPage(t);
  await page.goto(entryOnly('broken-init', text => text.replace(/<script id="vfm-runtime">[\s\S]*?<\/script>/,
    '<script id="vfm-runtime">window.VFMStart.start(function () { throw new TypeError("fixture-secret"); });</script>')));
  await page.getByText('Ошибка JavaScript', { exact: true }).waitFor();
  const report = await page.locator('#boot-events').innerText();
  assert.match(report, /TypeError/);
  assert.doesNotMatch(report, /fixture-secret/);
});

test('missing bundled styles do not hide the static report or navigation', { timeout: 20000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://api.filmix.tv/**', route => route.abort());
  await page.goto(entryOnly('missing-style', text => text.replace(/<style id="vfm-style">[\s\S]*?<\/style>/, '')));
  await page.locator('[data-key="nav-diagnostics"]').waitFor();
  assert(await page.locator('#boot-screen h1').isVisible());
  await page.locator('#boot-status').getByText('Встроенные стили не применились.', { exact: false }).waitFor();
  assert.match(await page.locator('#boot-events').innerText(), /Ресурс · Встроенные стили не применились/);
});

test('navigation and live diagnostics work while Filmix is pending and after HTTP failure', { timeout: 20000 }, async t => {
  const page = await browserPage(t);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('https://api.filmix.tv/**', async route => {
    await pending;
    await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': 'null' }, json: { status: 'error' } });
  });
  try {
    await page.goto(index);
    await page.getByText('Загрузка…').waitFor();
    await page.locator('[data-key="nav-diagnostics"]').click();
    assert.match(await page.locator('#diagnostic-events').innerText(), /Запрос отправляется/);
    assert.match(await page.locator('#diagnostic-events').innerText(), /Первый экран отрисован/);
    release();
    await page.locator('#diagnostic-events').getByText('HTTP 503', { exact: false }).waitFor();
    assert(await page.locator('[data-key="nav-diagnostics"]').isVisible());
  } finally { release(); }
});

async function key(page, code, type = 'keydown') {
  await page.evaluate(({value,kind}) => {
    const event = new KeyboardEvent(kind, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'keyCode', { value });
    document.activeElement.dispatchEvent(event);
  }, {value:code,kind:type});
}

test('mock catalog, ordinary remote navigation, sign-in errors, live media element and resume', { timeout: 50000 }, async t => {
  const page = await browserPage(t);
  const errors = [];
  let searches = 0;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://api.filmix.tv/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { 'access-control-allow-origin': 'null', 'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'authorization,content-type,hash' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.searchParams.has('search')) searches += 1;
    const file = { quality: 480, url: 'https://example.test/fixture.m3u8', proPlus: false };
    const season = { season: 1, episodes: { e2: { episode: 2, files: [file] }, e1: { episode: 1, files: [file] } } };
    let body = catalog;
    let status = 200;
    if (url.pathname.endsWith('/request-token')) body = { token: 'mock-hash' };
    if (url.pathname.endsWith('/auth')) { status = 401; body = { status: 'error' }; }
    if (url.pathname.endsWith('/video-links')) body = { Дубляж: { 'season-1': season } };
    await route.fulfill({ status, headers, json: body });
  });
  await page.route('https://filmix.gg/**', route => route.fulfill({ status: 200, headers: {
    'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8'
  }, body: '<div class="full-story">Проверка описания карточки.</div><span id="ratig-layer-17" itemprop="aggregateRating"><meta itemprop="ratingValue" content="7"><span class="rateinf ratePos">358</span><span class="rateinf rateNeg">180</span></span>' }));

  const byKey = name => page.locator(`[data-key="${name}"]`);
  await page.goto(index);
  await byKey('item-17').waitFor();
  await byKey('item-17').locator('.card-votes').waitFor();
  assert.equal(await byKey('item-17').locator('.likes').textContent(), '▲ 358');
  assert.equal(await byKey('item-17').locator('.dislikes').textContent(), '▼ 180');
  await byKey('cat-all').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'cat-s0');
  await byKey('item-17').focus();
  await page.keyboard.press('Enter');
  await byKey('detail-episode').waitFor();
  await byKey('detail-episode').selectOption({value:'1'});
  await page.locator('.detail-content .description').getByText('Проверка описания карточки.').waitFor();
  await page.locator('.details').getByText('Лайки: 358', { exact: true }).waitFor();
  await page.locator('.details').getByText('Дизлайки: 180', { exact: true }).waitFor();
  await key(page, 461);
  await byKey('item-17').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'item-17');
  await byKey('nav-search').click();
  await byKey('search-field').fill('Сериал');
  await byKey('search-field').press('Enter');
  await byKey('item-17').waitFor();
  assert.equal(searches, 1);
  await byKey('nav-account').click();
  await byKey('login').fill('mock-account');
  await byKey('password').fill('mock-password');
  await byKey('sign-in').click();
  await page.getByRole('alert').getByText('Filmix отклонил вход', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('vfm.session')), null);

  await byKey('nav-diagnostics').click();
  await byKey('test-player').click();
  await byKey('item-100000002').click();
  await byKey('detail-season').selectOption({value:'1'});
  assert.equal(await byKey('detail-season').inputValue(),'1');
  await byKey('detail-episode').selectOption({value:'1'});
  assert.equal(await byKey('detail-episode').inputValue(),'1');
  await byKey('detail-quality').selectOption({value:'1'});
  assert.equal(await byKey('detail-season').inputValue(),'1');
  assert.equal(await byKey('detail-episode').inputValue(),'1');
  await byKey('watch').click();
  assert.match(await page.locator('.player-episode').textContent(), /Сезон 2 · серия 2/);
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0.2);
  assert.match(await page.locator('video').getAttribute('src'), /test-240\.mp4$/);
  await byKey('timeline').focus();
  await key(page, 39);
  assert.match(await page.locator('.seek-position').textContent(), /Перейти/);
  assert(await page.locator('video').evaluate(video => video.currentTime < 5));
  await key(page, 461);
  assert.equal(await page.locator('.seek-position').textContent(), '');
  await key(page, 39);
  await key(page, 39, 'keyup');
  await page.waitForFunction(() => {
    const v = document.querySelector('video');
    return v && !v.seeking && v.currentTime >= 9;
  });
  const landed = await page.locator('video').evaluate(v=>v.currentTime);
  await page.waitForFunction(t => document.querySelector('video').currentTime > t + 0.6, landed);
  await key(page, 19);
  await page.waitForFunction(() => document.querySelector('video')?.paused);
  await key(page, 461);
  await byKey('resume').waitFor();
  await byKey('resume').click();
  await page.waitForFunction(() => document.querySelector('video')?.currentTime >= 9);
  await key(page, 461);
  await page.reload();
  await byKey('nav-history').click();
  await byKey('history-0').waitFor();
  assert.match(await byKey('history-0').textContent(), /Сезон 2, серия 2/);
  assert.equal(await byKey('history-0').locator('.poster .placeholder').count(), 1);
  await byKey('history-0').click();
  await byKey('resume').waitFor();
  assert.equal(await byKey('detail-season').inputValue(), '1');
  await byKey('detail-season').selectOption({value:'0'});
  await byKey('detail-episode').selectOption({value:'0'});
  await byKey('detail-quality').selectOption({value:'1'});
  await byKey('watch').click();
  await byKey('next-episode').click();
  assert.match(await page.locator('.player-episode').textContent(), /Сезон 1 · серия 2/);
  assert.equal(await byKey('player-quality').inputValue(), '240');
  assert.deepEqual(errors, []);
});

test('episode autoplay can be cancelled, then advances to the next season at the selected quality', { timeout: 28000 }, async t => {
  const page = await browserPage(t);
  await page.clock.install();
  await page.route('https://**/*', route => route.abort());
  const byKey = name => page.locator(`[data-key="${name}"]`);
  const media = page.locator('video');
  await page.goto(index);
  await byKey('nav-diagnostics').click();
  await byKey('test-player').click();
  await byKey('item-100000002').click();
  await byKey('detail-episode').selectOption({value:'1'});
  await byKey('detail-quality').selectOption({value:'1'});
  await byKey('watch').click();
  const expire = async () => {
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 3);
    await media.evaluate(video => { video.currentTime = video.duration - 0.15; });
    await page.waitForFunction(() => document.querySelector('video')?.ended);
    await page.getByText('Отменить автопереход').waitFor();
  };
  await expire();
  assert.match(await page.locator('.player-status').textContent(), /Следующая серия через [78] сек/);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'next-episode');
  await page.keyboard.press('Enter');
  await page.clock.fastForward(9000);
  assert.match(await page.locator('.player-episode').textContent(), /Сезон 1 · серия 2/);
  assert.equal(await byKey('next-episode').textContent(), 'Следующая серия');
  await byKey('toggle').click();
  await expire();
  await page.clock.fastForward(9000);
  assert.match(await page.locator('.player-episode').textContent(), /Сезон 2 · серия 1/);
  assert.equal(await byKey('player-quality').inputValue(), '240');
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
  await expire();
  await key(page, 461);
  await page.clock.fastForward(9000);
  assert.equal(await media.count(), 0);
  await byKey('nav-history').click();
  assert.match(await page.locator('#screen').textContent(), /Просмотрено/);
});

test('Filmix collections support shelves, separate rankings, pagination and navigation back', { timeout: 25000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    window.collectionReads = [];
    window.PalmServiceBridge = function () {};
    window.PalmServiceBridge.prototype.call = function (path, raw) {
      const data = JSON.parse(raw);
      const catalog = path.endsWith('/catalog');
      const series = data.collection === 'series';
      const id = data.collection === 'playlist' ? 955 : series ? 957 : data.page === 2 ? 956 : 954;
      const article = (id, section) => `<article class="shortstory" data-id="${id}"><h2 class="name"><a href="/${section}/drama/${id}-fixture.html">Карточка ${id}</a></h2></article>`;
      const playlist = (id, host) => `<article class="line shortstory pl" data-pl-id="${id}"><h3 class="name"><a href="https://${host}/playlist/${id}-fixture">Подборка ${id}</a></h3><div class="count">14 видео</div></article>`;
      const response = { returnValue:true, ok:true, site:'filmix.gg', cards:article(id, series ? 'seria' : 'film'), navigation:'' };
      if (catalog && data.collection) window.collectionReads.push([data.collection, data.page, data.playlist || null]);
      if (data.collection === 'popular') response.cards = playlist(40, 'filmix.gg') + playlist(41, 'example.net');
      if (data.collection === 'films' && data.page === 1) {
        response.navigation = '<div class="navigation"><a class="next" href="https://filmix.gg/top250/page/2/"></a></div>';
      }
      setTimeout(() => this.onservicecallback?.(JSON.stringify(response)), 25);
    };
  });
  const byKey = name => page.locator(`[data-key="${name}"]`);
  const focus = () => page.evaluate(() => document.activeElement.getAttribute('data-key'));
  await page.goto(index);
  await byKey('collections').focus();
  await page.keyboard.press('Enter');
  await byKey('playlist-40').waitFor();
  assert.equal(await byKey('playlist-41').count(), 0);
  await byKey('playlist-40').focus();
  await page.keyboard.press('Enter');
  await byKey('item-955').waitFor();
  await key(page, 461);
  assert.equal(await focus(), 'playlist-40');
  await byKey('collection-films').click();
  await byKey('item-954').waitFor();
  await byKey('collection-next').click();
  await byKey('item-956').waitFor();
  await byKey('collection-previous').waitFor();
  assert.equal(await byKey('collection-next').count(), 0);
  await byKey('collection-series').click();
  assert.match(await byKey('item-957').innerText(), /Сериал/);
  await key(page, 461);
  assert.equal(await focus(), 'collections');
  assert.deepEqual(await page.evaluate(() => window.collectionReads), [
    ['popular', 1, null], ['playlist', 1, '/playlist/40-fixture'], ['films', 1, null], ['films', 2, null], ['series', 1, null]
  ]);
});

test('accelerated timeline commits on release and one-second buttons preserve paused playback', { timeout: 23000 }, async t => {
  const page = await browserPage(t);
  const startTime = new Date('2026-12-15T17:00:00Z');
  await page.clock.install({time:startTime});
  await page.route('https://**/*', route => route.abort());
  const byKey = name => page.locator(`[data-key="${name}"]`);
  const media = page.locator('video');
  await page.goto(index);
  await byKey('nav-diagnostics').click();
  await byKey('test-player').click();
  await byKey('item-100000001').click();
  await byKey('watch').click();
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
  await key(page, 19);
  await byKey('timeline').evaluate(timeline => {
    timeline.value = '6';
    timeline.dispatchEvent(new Event('change', {bubbles:true}));
  });
  await page.waitForFunction(() => { const video = document.querySelector('video'); return video.paused && !video.seeking && video.currentTime === 6; });
  await byKey('seek-step').focus();
  await key(page, 13);
  await key(page, 38);
  await key(page, 38);
  await key(page, 13);
  assert.equal(await byKey('seek-step').inputValue(), '1');
  assert.equal(await byKey('forward').getAttribute('aria-label'), 'Вперёд на 1 сек');
  assert.deepEqual(await byKey('seek-step').locator('option').evaluateAll(options => options.map(o => [o.value,o.textContent])),
    [['1','1 сек'],['5','5 сек'],['10','10 сек'],['30','30 сек'],['60','60 сек']]);
  async function expectPausedTime(seconds) {
    await page.waitForFunction(expected => {
      const v = document.querySelector('video');
      return v.paused && !v.seeking && Math.abs(v.currentTime - expected) < 0.005;
    }, seconds);
  }
  await byKey('forward').click();
  await expectPausedTime(7);
  await byKey('rewind').click();
  await expectPausedTime(6);
  assert.equal(await page.evaluate(() => localStorage.getItem('vfm.seekStep')), '1');
  await byKey('timeline').focus();
  await media.evaluate(video => {
    Object.defineProperty(video, 'duration', {value:6000, configurable:true});
    video.dispatchEvent(new Event('durationchange'));
  });
  await page.clock.pauseAt(new Date(startTime.getTime() + 60000));
  await key(page, 39);
  await key(page, 39);
  await page.clock.runFor(349);
  assert.equal(await page.locator('.seek-position').textContent(), 'Перейти к 0:21');
  await page.clock.runFor(1);
  assert.equal(await page.locator('.seek-position').textContent(), 'Перейти к 1:06');
  for (const target of ['2:06','3:06','5:06','7:06','9:06','13:06','17:06','21:06','28:06','35:06','42:06']) {
    await page.clock.runFor(250);
    assert.equal(await page.locator('.seek-position').textContent(), 'Перейти к ' + target);
  }
  assert.equal(await media.evaluate(video => video.currentTime), 6);
  await key(page, 461);
  await page.clock.runFor(500);
  assert.equal(await page.locator('.seek-position').textContent(), '');
  await key(page, 39, 'keyup');
  await media.evaluate(video => { delete video.duration; video.dispatchEvent(new Event('durationchange')); });
  await page.clock.resume();
  await key(page, 39);
  await key(page, 39, 'keyup');
  await page.waitForFunction(() => { const video = document.querySelector('video'); return video.paused && !video.seeking && Math.abs(video.currentTime - 21) < 0.15; });
  await key(page, 37);
  await key(page, 37, 'keyup');
  await page.waitForFunction(() => { const video = document.querySelector('video'); return !video.seeking && video.currentTime === 6; });
  await byKey('forward').click();
  await page.waitForFunction(() => { const video = document.querySelector('video'); return video.paused && !video.seeking && Math.abs(video.currentTime - 7) < 0.15; });
  await byKey('timeline').focus();
  await key(page, 38);
  assert.equal(await page.locator('.stage.controls-hidden').count(), 1);
  await key(page, 13);
  assert.equal(await page.locator('.stage.controls-hidden').count(), 0);
  assert.equal(await media.evaluate(video => video.paused), true);
  const menu = byKey('player-quality');
  await menu.focus();
  await key(page, 13);
  const anchor = await menu.boundingBox();
  const list = await page.locator('.choice-panel').boundingBox();
  assert(list.y + list.height < anchor.y, 'player quality menu opens above its selector');
  const step = await byKey('seek-step').boundingBox();
  assert(step.x < (await byKey('rewind').boundingBox()).x, 'seek step is the leftmost bottom control');
  await key(page, 461);
  for (const width of [1280, 720]) {
    await page.setViewportSize({width, height:720});
    const play = await byKey('toggle').boundingBox();
    assert(Math.abs(play.x + play.width / 2 - width / 2) <= 2, 'Play is horizontally centered');
    const bounds = await page.locator('.overlay [data-key]').evaluateAll(nodes => nodes.map(node => {
      const b = node.getBoundingClientRect();
      return [b.left - 5, b.top - 5, b.right + 5, b.bottom + 5];
    }));
    assert(bounds.every((box, i) => box[0] >= 0 && box[2] <= width && bounds.slice(i+1).every(other =>
      Math.min(box[2], other[2]) <= Math.max(box[0], other[0]) || Math.min(box[3], other[3]) <= Math.max(box[1], other[1]))));
  }
  await byKey('player-quality').selectOption('240');
  await page.waitForFunction(() => { const video = document.querySelector('video'); return video.paused && !video.seeking && /test-240\.mp4$/.test(video.src) && Math.abs(video.currentTime - 7) < 0.15; });
  await byKey('player-voice').selectOption('0');
  await byKey('player-voice').selectOption('1');
  await page.waitForFunction(() => { const video = document.querySelector('video'); return video.paused && video.muted && !video.seeking && Math.abs(video.currentTime - 7) < 0.15; });
  assert.equal(await page.locator('[data-key="retry-video"], [data-key="back-from-video"], [data-key="hide-player-controls"]').count(),0);
  await page.reload();
  assert.equal(await page.evaluate(() => localStorage.getItem('vfm.seekStep')), '1');
  for(const old of ['0.04','0.08','0.25','0.5','0.75']){
    await page.evaluate(value=>localStorage.setItem('vfm.seekStep',value),old);
    await page.reload();
    assert.equal(await page.evaluate(() => localStorage.getItem('vfm.seekStep')), '1');
  }
});

test('legacy webOS paused seek repaints the video and stops muted refresh', { timeout: 21000 }, async t => {
  const page = await browserPage(t, { userAgent:'Mozilla/5.0 (Web0S) AppleWebKit/537.36 Chrome/38.0.2125.122 Safari/537.36' });
  await page.route('https://**/*', route => route.abort());
  const byKey = name => page.locator(`[data-key="${name}"]`);
  await page.goto(index);
  await byKey('nav-diagnostics').click();
  await byKey('test-player').click();
  await byKey('item-100000001').click();
  await byKey('watch').click();
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0.1);
  await key(page, 19);
  await page.evaluate(() => {
    window.frameRefreshes = 0;
    const video = document.querySelector('video');
    video.addEventListener('playing', () => { if (video.muted) window.frameRefreshes += 1; });
  });
  const timeline = byKey('timeline');
  async function stillAt(target, refreshCount) {
    await timeline.evaluate((node, seconds) => {
      node.value = seconds;
      node.dispatchEvent(new Event('change', {bubbles:true}));
    }, String(target));
    await page.waitForFunction(({target,refreshCount}) => {
      const video = document.querySelector('video');
      return window.frameRefreshes >= refreshCount && video.paused && !video.muted && !video.seeking &&
        Math.abs(video.currentTime - target) < 0.65;
    }, {target,refreshCount});
    await timeline.focus();
    await key(page, 38);
    return page.screenshot({clip:{x:430, y:195, width:230, height:120}});
  }
  const before = await stillAt(6, 1);
  await key(page, 13);
  const after = await stillAt(7, 2);
  assert(!before.equals(after), 'the displayed pixels change after seeking on pause');
  await key(page, 461);
  assert.equal(await page.locator('video').count(), 0);
});

test('keyboard Enter confirms each account field, while only the button sends one sign-in', { timeout: 25000 }, async t => {
  const page = await browserPage(t);
  const transactions = [];
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('https://api.filmix.tv/**', async route => {
    const url = new URL(route.request().url());
    const headers = { 'access-control-allow-origin': 'null', 'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'authorization,content-type,hash' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.endsWith('/request-token')) {
      transactions.push({ path: 'request-token' });
      return route.fulfill({ status: 200, headers, json: { token: 'mock-hash' } });
    }
    if (url.pathname.endsWith('/auth')) {
      transactions.push({ path: 'auth', credentials: route.request().postDataJSON() });
      await pending;
      return route.fulfill({ status: 200, headers, json: { accessToken: 'mock-access', refreshToken: 'mock-refresh' } });
    }
    return route.fulfill({ status: 200, headers, json: { status: 'ok', items: [] } });
  });
  try {
    const key = name => page.locator(`[data-key="${name}"]`);
    await page.goto(index);
    await key('nav-account').click();
    await key('login').fill('account-example');
    await key('login').press('Enter');
    assert.equal(await key('login').inputValue(), 'account-example');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'password');
    assert.deepEqual(transactions, []);
    await key('sign-in').click();
    await page.getByRole('alert').getByText('Введите логин и пароль Filmix.').waitFor();
    assert.equal(await key('login').inputValue(), 'account-example');
    assert.deepEqual(transactions, []);
    await key('password').fill('pass-example');
    assert.equal(await key('password').getAttribute('type'), 'password');
    await key('show-password').click();
    assert.equal(await key('password').getAttribute('type'), 'text');
    await key('show-password').click();
    await key('password').press('Enter');
    assert.equal(await key('password').inputValue(), 'pass-example');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'sign-in');
    assert.deepEqual(transactions, []);
    await key('sign-in').press('Enter');
    await key('sign-in').waitFor();
    assert.equal(await key('sign-in').isDisabled(), true);
    await key('sign-in').evaluate(el => { el.click(); el.form.dispatchEvent(new Event('submit', { cancelable: true })); });
    release();
    await key('sign-out').waitFor();
    assert.deepEqual(transactions, [{ path: 'request-token' }, { path: 'auth', credentials: {
      user_name: 'account-example', user_passw: 'pass-example', session: true
    } }]);
    const data = await page.evaluate(() => localStorage.getItem('vfm.session'));
    assert.match(data, /mock-refresh/);
    assert.doesNotMatch(data, /pass-example|mock-access/);
  } finally { release(); }
});

test('Down reveals cards, appends one page at a time and Back restores scroll and focus', { timeout: 40000 }, async t => {
  const page = await browserPage(t, { viewport: { width: 960, height: 530 } });
  const calls = [];
  const requests = [];
  let failPageThree = true;
  await page.route('https://api.filmix.tv/**', async route => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith('/list')) return route.fulfill({ status: 200, headers: cors, json: [] });
    const number = Number(url.searchParams.get('page'));
    calls.push(number);
    requests.push(url.searchParams.toString());
    if (number === 3 && failPageThree) {
      failPageThree = false;
      return route.fulfill({ status: 503, headers: cors, json: {} });
    }
    if (number === 2) await new Promise(resolve => setTimeout(resolve, 300));
    const start = (number - 1) * 17 + 1;
    const items = Array.from({ length: 18 }, (_, i) => ({ id: start + i, title: 'Карточка ' + (start + i),
      genres: [{ id: 1, name: 'Драмы' }] }));
    await route.fulfill({ status: 200, headers: cors, json: { status: 'ok', page: number, has_next_page: number < 5, items } });
  });
  const byKey = name => page.locator(`[data-key="${name}"]`);
  const focused = () => page.evaluate(() => document.activeElement.getAttribute('data-key'));
  await page.goto(index);
  await byKey('item-1').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await focused(), 'item-2');
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowDown');
  assert(await page.evaluate(() => document.getElementById('shell').scrollTop > 450));
  assert(await page.evaluate(() => document.activeElement.getBoundingClientRect().bottom <= window.innerHeight));
  assert(await page.evaluate(() => {
    const bar=document.getElementById('topbar').getBoundingClientRect(), shell=document.getElementById('shell').getBoundingClientRect();
    return bar.top===0 && Math.abs(shell.top-bar.bottom)<=1 && document.activeElement.getBoundingClientRect().top>=bar.bottom;
  }), 'fixed header does not obscure focused card');
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 35);
  assert.deepEqual(calls, [1, 2]);
  assert.equal(await byKey('item-18').count(), 1);
  const item = await focused();
  const scroll = await page.evaluate(() => document.getElementById('shell').scrollTop);
  await page.keyboard.press('Enter');
  await page.getByText('Filmix не выдал доступных HTTPS-источников', { exact: false }).waitFor();
  await key(page, 461);
  assert.equal(await focused(), item);
  assert.equal(await page.evaluate(() => document.getElementById('shell').scrollTop), scroll);
  await byKey('next').click();
  await byKey('retry-catalog').waitFor();
  assert.equal(await page.locator('.tile').count(), 35);
  await byKey('retry-catalog').click();
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 52);
  await byKey('next').click();
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 69);
  assert.equal(await byKey('next').innerText(), 'Следующие страницы');
  await byKey('next').click();
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 17);
  assert.equal(await byKey('item-69').count(), 0);
  assert.equal(await byKey('item-70').count(), 1);
  await byKey('previous').click();
  await byKey('item-1').waitFor();
  await byKey('cat-s7').click();
  await byKey('cat-s7').waitFor();
  await byKey('genres').click();
  await byKey('genre-1').click();
  await byKey('genres').waitFor();
  await byKey('sort').selectOption('year');
  await byKey('sort').waitFor();
  assert.deepEqual(calls, [1, 2, 3, 3, 4, 5, 1, 1, 1, 1]);
  assert.match(requests.at(-1), /&category=7&genre=1&sort=year$/);
});

test('website profile, combined rating filter, and sanitized trace through the service bridge', { timeout: 21000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    window.PalmServiceBridge = function () {};
    window.PalmServiceBridge.prototype.call = function (path, raw) {
      const method = path.split('/').pop();
      const data = JSON.parse(raw);
      const card = (id, year, signed, quality = '2160') => `<article class="shortstory" data-id="${id}"><h2 class="name"><a href="https://filmix.gg/film/triller/${id}-test.html">Карточка ${id}</a></h2><span class="item year">${year}</span><span class="quality">${quality}</span><span class="like"><span class="count">+${signed}</span><span class="ratePos">450</span><span class="rateNeg">170</span></span></article>`;
      let response = { returnValue: true, ok: true, active: true, remembered: true };
      if (method === 'profile') response.profile = { name: 'fixture_login', plan: 'free' };
      if (method === 'catalog') {
        window.lastCatalogue = data;
        response = { returnValue: true, ok: true, cards: card(401, 2024, 280) + card(402, 2024, 250) + card(403, 2025, 315), navigation: '' };
        if (data.country) {
          window.countryCatalogue = (window.countryCatalogue || []).concat([data.category, data.page]);
          if (data.category === 's0') {
            response.cards = data.page === 1 ? Array.from({ length: 8 }, (_, i) => card(410 + i, 2024, 500 - i, 'BDRip 2160')).join('') + card(440, 2024, 360, 'WEBRip 1080') :
              Array.from({ length: 12 }, (_, i) => card(420 + i, 2025, 350 - i, 'BD-Rip 1080')).join('');
            response.next = data.page === 1;
          } else if (data.category === 's7') {
            response.cards = Array.from({ length: 8 }, (_, i) => card(460 + i, 2024, 480 - i, 'BDRip 720').replace('/film/', '/seria/')).join('');
          } else { response.cards = card(480 + Number(data.category.slice(1)), 2024, 250); }
          window.combinedOptions = [data.yearFrom, data.yearTo, data.releaseType];
        }
      }
      if (method === 'facets') response = { returnValue: true, ok: true, choices: { countries: [{ id: '2', name: 'США' }], translation: [{ id: '1', name: 'Дублированный' }] } };
      if (method === 'trace') response = { returnValue: true, ok: true, entries: [{ at: Date.now(), ms: 45, method: 'POST', url: 'https://filmix.gg/engine/ajax/user_auth.php', status: 200, request: 'login_password=[скрыто]', response: 'AUTHORIZED' }] };
      window.setTimeout(() => this.onservicecallback?.(JSON.stringify(response)), 10);
    };
  });
  const byKey = name => page.locator(`[data-key="${name}"]`);
  await page.goto(index);
  await page.getByText('fixture_login', { exact: true }).waitFor();
  assert.equal(await byKey('nav-account').textContent(), 'fixture_login · Free');
  await byKey('cat-s0').click();
  await byKey('filters').click();
  await byKey('score-above').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'filter-country');
  await byKey('release-year').selectOption('2024');
  await byKey('score-above').fill('250');
  await byKey('score-above').press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'filter-country');
  assert.equal(await byKey('apply-filters').count(), 1);
  await byKey('apply-filters').click();
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 1);
  assert.equal(await byKey('item-401').locator('.rating-badge').textContent(), '+280');
  assert.equal(await byKey('item-401').locator('.rating-badge').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(117, 199, 27)');
  assert.match(await byKey('item-401').locator('.tile-votes').textContent(), /450.*170/);
  assert.equal(await byKey('item-401').locator('.vote-positive').evaluate(node => getComputedStyle(node).color), 'rgb(117, 199, 27)');
  assert.equal(await byKey('item-401').locator('.vote-negative').evaluate(node => getComputedStyle(node).color), 'rgb(255, 101, 114)');
  assert.deepEqual(await page.evaluate(() => [window.lastCatalogue.yearFrom, window.lastCatalogue.yearTo, window.lastCatalogue.sort]), [2024, 2024, 'rating-desc']);
  await byKey('cat-all').click();
  await byKey('item-401').waitFor();
  await byKey('filters').click();
  await byKey('score-above').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'filter-country');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'score-above');
  await byKey('filter-country').selectOption('c2');
  await byKey('release-year').selectOption('range');
  await byKey('first-year').selectOption('2024');
  await byKey('last-year').selectOption('2025');
  await byKey('filter-quality').selectOption('bdrip');
  assert.equal(await byKey('filter-translation').count(), 0);
  assert.equal(await page.locator('.catalog-filters .chips').locator('select, input').last().getAttribute('data-key'), 'filter-quality');
  await byKey('apply-filters').click();
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 16);
  assert.deepEqual(await page.locator('.tile').evaluateAll(nodes => nodes.map(node => Number(node.dataset.key.slice(5)))),
    [...Array.from({ length: 8 }, (_, i) => 410 + i), ...Array.from({ length: 8 }, (_, i) => 460 + i)]);
  assert.deepEqual(await page.evaluate(() => window.combinedOptions), [2024, 2025, 'bdrip']);
  await byKey('next').click();
  await page.waitForFunction(() => document.querySelectorAll('.tile').length === 28);
  assert.equal(await byKey('item-411').count(), 1);
  assert.equal(await byKey('item-440').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.countryCatalogue), ['s0', 1, 's7', 1, 's14', 1, 's93', 1, 's0', 2]);
  await byKey('cat-s7').click();
  await byKey('item-460').waitFor();
  assert.equal(await page.locator('.tile').count(), 8);
  assert.equal(await byKey('item-410').count(), 0);
  await byKey('cat-all').click();
  await byKey('item-410').waitFor();
  await byKey('filters').click();
  await byKey('clear-filters').click();
  await byKey('item-401').waitFor();
  assert.equal(await byKey('sort').inputValue(), '');
  await byKey('nav-diagnostics').click();
  await byKey('open-trace').click();
  await page.getByText('AUTHORIZED', { exact: true }).waitFor();
  assert.match(await page.locator('.trace-details').textContent(), /HTTP 200.*POST https:\/\/filmix\.gg.*login_password=\[скрыто\]/s);
});

test('failed Balance request never displays unfiltered Filmix shelf', { timeout: 28000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://**/*', route => route.abort());
  await page.route('https://filmix.gg/film/triller/701-fixture.html', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    body: '<span id="ratig-layer-701" itemprop="aggregateRating"><span class="rateinf ratePos">4</span><span class="rateinf rateNeg">9</span></span>'
  }));
  await page.route('https://filmix.gg/film/triller/702-fixture.html', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    body: '<span id="ratig-layer-702" itemprop="aggregateRating"><span class="rateinf ratePos">4</span><span class="rateinf rateNeg">4</span></span>'
  }));
  await page.addInitScript(() => {
    window.shelfCataloguePages = [];
    window.PalmServiceBridge = function () {};
    window.PalmServiceBridge.prototype.call = function (path, body) {
      const catalog = path.endsWith('/catalog');
      const data = JSON.parse(body);
      const slide = id => `<li><a href="https://filmix.gg/film/triller/${id}-fixture.html"><img class="film-poster" title="Подборка ${id}" alt="Подборка ${id}, 2026" src="https://thumbs.filmix.gg/posters/1/thumbs/w160/${id}.jpg"><div class="film-name">Короткое</div></a></li>`;
      const article = id => `<article class="shortstory" data-id="${id}"><h2 class="name"><a href="https://filmix.gg/film/triller/${id}-catalog.html">Фильм ${id}</a></h2></article>`;
      const featured = Array.from({ length: 20 }, (_, index) => slide(701 + index)).join('') + slide(702) + '<li><a href="https://example.net/film/100-another.html"><img class="film-poster" title="Лишнее"></a></li>';
      let reply = catalog ? { returnValue:true, ok:true, featured, cards:article(200), navigation:'' } : { returnValue:true, ok:true, active:false, remembered:false };
      if (catalog && data.featuredPool) { reply = {returnValue:true,ok:false,code:'response'}; }
      else if (catalog && data.category === 's0') {
        window.shelfCataloguePages.push(data.page);
        const start = data.page === 1 ? 721 : 736;
        const cards = article(708) + Array.from({ length: data.page === 1 ? 15 : 16 }, (_, index) => article(start + index)).join('');
        reply = window.shelfCataloguePages.length === 1 ? { returnValue:true, ok:false, code:'network' } :
          { returnValue:true, ok:true, cards, navigation:'', next:true };
      }
      setTimeout(() => this.onservicecallback?.(JSON.stringify(reply)), 20);
    };
  });
  await page.goto(index);
  await page.getByText('Не удалось обновить топ фильмов', {exact:true}).waitFor();
  assert.equal(await page.locator('.featured-card').count(), 0);
  await page.locator('[data-key="item-200"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.shelfCataloguePages), []);
});

test('film and series cards reflect confirmed votes and preserve counts on refusal', { timeout: 25000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    window.testVotes = [];
    window.testVideoReads = [];
    const selected = { 901: 0, 902: -1 };
    window.PalmServiceBridge = function () {};
    window.PalmServiceBridge.prototype.call = function (path, raw) {
      const method = path.split('/').pop();
      const data = JSON.parse(raw);
      const result = { returnValue: true, ok: true, active: true, remembered: true, site: 'filmix.gg', siteVersion: 1 };
      if (method === 'profile') result.profile = { name: 'Тест', plan: 'free' };
      if (method === 'videos') {
        window.testVideoReads.push(data.id);
        if (data.id === 902) result.tracks = [];
      }
      if (method === 'catalog') result.cards = '<article class="shortstory" data-id="901"><h2 class="name"><a href="/film/drama/901-fixture.html">Фильм 901</a></h2></article>' +
        '<article class="shortstory" data-id="902"><h2 class="name"><a href="/seria/drama/902-fixture.html">Сериал 902</a></h2></article>';
      if (method === 'rating') {
        if (data.direction) {
          window.testVotes.push([data.id, data.direction, data.site]);
          if (data.id === 902 && data.direction === 1) { result.ok = false; result.code = 'vote'; }
          else { selected[data.id] = data.direction; }
        }
        result.direction = selected[data.id];
        result.votes = { likes: 4 + (selected[data.id] === 1 ? 1 : 0), dislikes: selected[data.id] === -1 ? 3 : 2 };
      }
      setTimeout(() => this.onservicecallback?.(JSON.stringify(result)), 10);
    };
  });
  const byKey = name => page.locator('[data-key="' + name + '"]');
  await page.goto(index);
  await byKey('nav-account').getByText('Тест').waitFor();
  await byKey('item-901').click();
  await page.getByRole('button', { name: 'Лайк · 4' }).waitFor();
  await page.getByText('Filmix вернул ответ в неожиданном формате.').waitFor();
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual(await page.evaluate(() => window.testVideoReads), [901]);
  await byKey('vote-like').click();
  await page.getByRole('button', { name: 'Лайк · 5' }).waitFor();
  assert.equal(await byKey('vote-like').getAttribute('aria-pressed'), 'true');
  assert.equal(await byKey('vote-like').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(117, 199, 27)');
  await byKey('vote-like').click();
  await page.getByText('Этот голос уже учтён.').waitFor();
  await key(page, 461);
  await byKey('item-902').click();
  await page.getByRole('button', { name: 'Дизлайк · 3' }).waitFor();
  assert.equal(await byKey('vote-dislike').getAttribute('aria-pressed'), 'true');
  assert.equal(await byKey('vote-dislike').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(255, 41, 61)');
  await byKey('vote-like').click();
  await page.getByText(/Filmix не принял голос/).waitFor();
  assert.equal(await byKey('vote-dislike').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await page.evaluate(() => window.testVotes), [[901, 1, 'filmix.gg'], [902, 1, 'filmix.gg']]);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('vfm.reviewedMovies'))), ['901']);
});

test('website 1080p and Ultra+ remain separately selectable in playback', { timeout: 21000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    window.playerSourceReads = 0;
    window.PalmServiceBridge = function () {};
    window.PalmServiceBridge.prototype.call = function (path) {
      const method = path.split('/').pop();
      const response = { returnValue: true, ok: true, active: true, remembered: true };
      if (method === 'profile') response.profile = { name: 'fixture', plan: 'pro_plus' };
      if (method === 'catalog') response.cards = '<article class="shortstory" data-id="6423"><h2 class="name"><a href="https://filmix.gg/film/triller/6423-fixture.html">Престиж</a></h2></article>';
      if (method === 'videos') response.tracks = [{ season: 0, episode: 0, voice: 'Дубляж', sources: [
        { quality: 1080, variant: '1080-ultra', url: 'https://media.example/ultra-' + (++window.playerSourceReads) + '.mp4' },
        { quality: 1080, url: 'https://media.example/normal.mp4' },
        { quality: 720, url: 'https://media.example/720.mp4' }
      ] }];
      setTimeout(() => this.onservicecallback?.(JSON.stringify(response)), 10);
    };
  });
  const byKey = name => page.locator(`[data-key="${name}"]`);
  await page.goto(index);
  await byKey('item-6423').click();
  await byKey('detail-quality').waitFor();
  assert.deepEqual(await byKey('detail-quality').locator('option').allTextContents(), ['1080p Ultra+', '1080p', '720p']);
  assert.equal(await byKey('detail-quality').inputValue(), '1');
  await byKey('detail-quality').selectOption({value:'0'});
  await byKey('watch').click();
  assert.equal(await byKey('player-quality').inputValue(), '1080-ultra');
  assert.equal(await page.locator('video').getAttribute('src'), 'https://media.example/ultra-1.mp4');
  await page.getByRole('button', { name:'Повторить загрузку', exact:true }).click();
  await page.waitForFunction(() => document.querySelector('video')?.src === 'https://media.example/ultra-2.mp4');
  assert.equal(await byKey('player-quality').inputValue(), '1080-ultra');
  await key(page, 461);
  await byKey('detail-quality').selectOption({value:'1'});
  await byKey('watch').click();
  assert.equal(await page.locator('video').getAttribute('src'), 'https://media.example/normal.mp4');
});

test('remote Back closes an open list and the diagnostic panes scroll with the arrows', { timeout: 27000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    window.PalmServiceBridge = function () {};
    window.PalmServiceBridge.prototype.call = function (path) {
      const method = path.split('/').pop();
      const result = { returnValue: true, ok: true, active: false, remembered: false, site: 'filmix.gg' };
      if (method === 'catalog') result.cards = '<article class="shortstory" data-id="951"><h2 class="name"><a href="/film/drama/951-fixture.html">Фильм 951</a></h2></article>';
      if (method === 'facets') result.choices = { countries: Array.from({ length: 80 }, (_, i) => ({ id: String(i + 1), name: 'Страна ' + (i + 1) })) };
      if (method === 'trace') result.entries = Array.from({ length: 18 }, (_, i) => ({
        at: Date.now() - i * 1000, ms: i + 50, status: 200, method: 'GET',
        url: 'https://filmix.gg/film/pages/' + (i + 1) + '/', request: 'Запрос ' + (i + 1),
        response: Array.from({ length: 80 }, (_, line) => 'Строка ' + (line + 1)).join('\n')
      }));
      setTimeout(() => this.onservicecallback?.(JSON.stringify(result)), 15);
    };
  });
  const byKey = name => page.locator('[data-key="' + name + '"]');
  const focus = () => page.evaluate(() => document.activeElement.getAttribute('data-key'));
  await page.goto(index);
  await byKey('item-951').waitFor();
  await byKey('filters').click();
  await byKey('filter-country').locator('option[value="c80"]').waitFor({ state: 'attached' });
  const country = byKey('filter-country');
  await country.focus();
  await page.keyboard.press('Enter');
  const options = page.getByRole('listbox', { name: 'Страна' });
  await options.waitFor();
  await page.keyboard.press('PageDown');
  assert(await options.evaluate(node => node.scrollTop > 0));
  assert.equal(await country.inputValue(), '');
  await key(page, 461);
  await options.waitFor({ state: 'detached' });
  assert.equal(await focus(), 'filter-country');
  assert.equal(await country.inputValue(), '');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await options.waitFor({ state: 'detached' });
  assert.equal(await country.inputValue(), 'c1');
  assert.equal(await focus(), 'filter-country');
  await key(page, 461);
  assert.equal(await focus(), 'filters');

  await byKey('nav-diagnostics').click();
  await page.evaluate(() => {
    for (let i = 0; i < 48; i += 1) window.VFMStart.log('Проверка', 'Событие ' + i);
  });
  await byKey('test-player').focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await focus(), 'diagnostic-reading');
  await page.keyboard.press('ArrowDown');
  assert(await byKey('diagnostic-reading').evaluate(node => node.scrollTop > 0));
  await byKey('open-trace').click();
  await byKey('trace-0').waitFor();
  assert.equal(await focus(), 'trace-0');
  for (let i = 0; i < 17; i += 1) await page.keyboard.press('ArrowDown');
  assert.equal(await focus(), 'trace-17');
  const list = page.locator('.trace-list');
  assert(await list.evaluate(node => node.scrollTop > 0));
  assert(await page.locator('#shell, .trace-list, .trace-details').evaluateAll(nodes => nodes.every(node =>
    getComputedStyle(node, '::-webkit-scrollbar').display === 'none')));
  assert.equal(await byKey('trace-17').getAttribute('aria-current'), 'false');
  await page.keyboard.press('ArrowRight');
  assert.equal(await focus(), 'trace-details');
  const details = byKey('trace-details');
  assert.match(await details.textContent(), /GET https:\/\/filmix\.gg\/film\/pages\/18\//);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('PageDown');
  assert(await details.evaluate(node => node.scrollTop >= 100));
  await page.keyboard.press('ArrowLeft');
  assert.equal(await focus(), 'trace-17');
  assert(await list.evaluate(node => node.scrollTop > 0));
  await key(page, 461);
  assert.equal(await focus(), 'open-trace');
});

test('remote settings select official addresses, use and save a custom address, prioritize it and remove it', { timeout: 25000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    let site = 'filmix.gg';
    let version = 1;
    let signedIn = false;
    const settings = { mode: 'auto', manual: '', priority: '', custom: [] };
    window.verifiedVfmLogins = [];
    window.PalmServiceBridge = function () {};
    window.PalmServiceBridge.prototype.call = function (path, raw) {
      const command = path.split('/').pop();
      const data = JSON.parse(raw);
      let extra = {};
      if (command === 'siteSettings') {
        if (data.action) {
          version += 1;
          signedIn = false;
          if (data.action === 'select') {
            settings.mode = data.mode; settings.manual = data.mode === 'manual' ? data.host : '';
            site = settings.manual || settings.priority || 'filmix.gg';
          }
          if (data.action === 'use' || data.action === 'add') {
            settings.mode = 'manual'; settings.manual = site = data.host;
            if (data.action === 'add') settings.custom = [data.host];
          }
          if (data.action === 'priority') { settings.priority = site = data.host; settings.mode = 'auto'; }
          if (data.action === 'remove') {
            settings.custom = []; settings.priority = settings.manual = ''; settings.mode = 'auto'; site = 'filmix.gg';
          }
        }
        extra.settings = settings;
      }
      if (command === 'signIn') {
        window.verifiedVfmLogins.push(data.site);
        signedIn = site === data.site;
      }
      if (command === 'profile') extra.profile = { name: 'test-user', plan: 'free' };
      if (command === 'catalog') extra.cards = '<article class="shortstory" data-id="801"><h2 class="name"><a href="/film/drama/801-film.html">Карточка</a></h2></article>';
      const reply = JSON.stringify({ returnValue: true, ok: true, site, siteVersion: version, active: signedIn, remembered: signedIn, ...extra });
      setTimeout(() => this.onservicecallback?.(reply), 10);
    };
  });
  const key = name => page.locator('[data-key="' + name + '"]');
  await page.goto(index);
  await key('item-801').waitFor();
  await key('nav-account').click();
  await key('site-settings').click();
  assert.deepEqual(await key('site-mode').locator('option').evaluateAll(nodes => nodes.map(node => node.value)),
    ['auto', 'filmix.gg', 'filmix.moe', 'filmix.lat']);
  await key('site-mode').selectOption('filmix.lat');
  await page.getByText('Сейчас используется filmix.lat').waitFor();
  await key('site-back').click();
  await key('login').fill('test-user');
  await key('password').fill('fixture-pass');
  await key('sign-in').click();
  await page.getByText(/Вход на Filmix\.lat подтверждён/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.verifiedVfmLogins), ['filmix.lat']);
  await key('site-settings').click();
  await key('site-address').fill('http://mirror.film.org');
  await key('site-use').click();
  await page.getByText('Введите домен или HTTPS-адрес без пути и порта.').waitFor();
  await key('site-address').fill('https://mirror.film.org/');
  await key('site-address').press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'site-use');
  await key('site-use').click();
  await page.getByText('Сейчас используется mirror.film.org').waitFor();
  assert.equal(await key('site-remove-0').count(), 0);
  await key('site-address').fill('mirror.film.org');
  await key('site-add').click();
  await key('site-remove-0').waitFor();
  await key('site-priority').selectOption('mirror.film.org');
  await page.getByText('Порядок «Авто» · mirror.film.org → filmix.gg → filmix.moe → filmix.lat').waitFor();
  assert.equal(await key('site-mode').inputValue(), 'auto');
  await key('site-remove-0').click();
  await page.getByText('Сейчас используется filmix.gg').waitFor();
  assert.equal(await key('site-mode').inputValue(), 'auto');
  assert.equal(await key('site-remove-0').count(), 0);
});

test('a movie opened during Filmix session restore waits for the web source through a busy reply', { timeout: 20000 }, async t => {
  const page = await browserPage(t);
  let mobileCalls = 0;
  await page.route('https://**/*', route => {
    if (new URL(route.request().url()).hostname === 'api.filmix.tv') mobileCalls += 1;
    return route.abort();
  });
  await page.addInitScript(() => {
    window.webRequests = [];
    let attempts = 0;
    window.PalmServiceBridge = class {
      call(uri) {
        const method = uri.split('/').pop();
        window.webRequests.push(method);
        let response = {returnValue:true, ok:true, site:'filmix.gg'};
        if (method === 'catalog') response.cards = '<article class="shortstory" data-id="6423"><h2 class="name"><a href="https://filmix.gg/film/triller/6423-fixture.html">Престиж</a></h2></article>';
        if (method === 'status' && ++attempts === 1) response = {...response, ok:false, code:'busy', active:false, remembered:true};
        else if (method === 'status') response = {...response, active:true, remembered:true};
        if (method === 'profile') response.profile = {name:'fixture-account', plan:'pro_plus'};
        if (method === 'videos') response.tracks = [{season:0,episode:0,voice:'Дубляж',sources:[{quality:1080,url:'https://media.example/test.mp4'}]}];
        setTimeout(() => this.onservicecallback?.(JSON.stringify(response)), method === 'status' ? 400 : 15);
      }
    };
  });
  const byKey = name => page.locator(`[data-key="${name}"]`);
  await page.goto(index);
  await byKey('item-6423').click();
  await byKey('watch').waitFor();
  await byKey('detail-quality').waitFor();
  assert.equal(await byKey('detail-quality').locator('option:checked').textContent(), '1080p');
  assert.equal(mobileCalls, 0);
  const requests = await page.evaluate(() => window.webRequests);
  assert.deepEqual(requests.filter(item => /^(status|videos)$/.test(item)), ['status','status','videos']);
  const badge = byKey('nav-account').locator('.account-badge[data-plan="pro_plus"]');
  assert.equal(await badge.innerText(), 'PRO+');
  assert.equal(await badge.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(117, 199, 27)');
});

test('the red PRO badge stays beside a long username in the TV header', { timeout: 20000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    window.PalmServiceBridge = class {
      call(uri) {
        const method = uri.split('/').pop();
        const result = {returnValue:true, ok:true, active:true, remembered:true, site:'filmix.gg'};
        if (method === 'profile') result.profile = {name:'long-filmix-account-name-for-tv-check', plan:'pro'};
        setTimeout(() => this.onservicecallback?.(JSON.stringify(result)), 20);
      }
    };
  });
  await page.goto(index);
  const account = page.locator('[data-key="nav-account"]');
  const badge = account.locator('.account-badge[data-plan="pro"]');
  assert.equal(await badge.innerText(), 'PRO');
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-key="nav-account"] .account-badge[data-plan="pro"]');
    return node && getComputedStyle(node).backgroundColor === 'rgb(197, 33, 41)';
  });
  assert.equal(await account.getAttribute('aria-label'), 'long-filmix-account-name-for-tv-check · PRO');
  assert(await account.evaluate(node => {
    const name = node.querySelector('.account-name').getBoundingClientRect();
    const badge = node.querySelector('.account-badge').getBoundingClientRect();
    return name.right < badge.left && badge.right < node.getBoundingClientRect().right;
  }));
});

test('startup restores the saved session, retries safely and persists logout', { timeout: 25000 }, async t => {
  const page = await browserPage(t);
  const refreshes = [];
  let response = 503;
  await page.route('https://api.filmix.tv/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (!url.pathname.endsWith('/refresh')) return route.fulfill({ status: 200, headers: cors, json: catalog });
    refreshes.push(url.searchParams.get('refreshToken'));
    return route.fulfill({ status: response, headers: cors,
      json: response === 200 ? { accessToken: 'temporary-access', refreshToken: 'rotated-token' } :
        response === 400 ? { message: 'Wrong JWT Token', error_code: 0 } : {} });
  });
  const byKey = name => page.locator(`[data-key="${name}"]`);
  await page.goto(index);
  await page.evaluate(() => localStorage.setItem('vfm.session', JSON.stringify({ hash: 'saved-hash', refreshToken: 'saved-token' })));
  await page.reload();
  await byKey('item-17').waitFor();
  await byKey('nav-account').click();
  await byKey('recover-session').waitFor();
  assert.deepEqual(refreshes, ['saved-token']);
  assert.match(await page.evaluate(() => localStorage.getItem('vfm.session')), /saved-token/);
  response = 200;
  await byKey('recover-session').click();
  await page.getByText('Вы вошли.', { exact: false }).waitFor();
  assert.match(await page.evaluate(() => localStorage.getItem('vfm.session')), /rotated-token/);
  response = 400;
  await page.reload();
  await page.waitForFunction(() => localStorage.getItem('vfm.session') === null);
  await byKey('nav-account').click();
  await byKey('login').waitFor();
  await page.getByText('Срок сохранённого сеанса истёк.', { exact: false }).waitFor();
  assert.deepEqual(refreshes, ['saved-token', 'saved-token', 'rotated-token']);
  response = 200;
  await page.evaluate(() => localStorage.setItem('vfm.session', JSON.stringify({ hash: 'saved-hash', refreshToken: 'other-token' })));
  await page.reload();
  await byKey('nav-account').click();
  await page.getByText('Вы вошли.', { exact: false }).waitFor();
  await byKey('sign-out').click();
  await page.reload();
  await byKey('nav-account').click();
  await byKey('login').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('vfm.session')), null);
  assert.deepEqual(refreshes, ['saved-token', 'saved-token', 'rotated-token', 'other-token']);
});

test('live HTTPS Filmix catalog, search and guest media options in Edge', { skip: process.env.VFM_LIVE !== '1', timeout: 45000 }, async t => {
  const page = await browserPage(t);
  const failures = [];
  page.on('requestfailed', req => failures.push(`${new URL(req.url()).hostname}: ${req.failure()?.errorText}`));
  try {
    await page.goto(index);
    await page.locator('.tile').first().waitFor({ timeout: 15000 });
    await page.locator('[data-key="nav-search"]').click();
    await page.locator('[data-key="search-field"]').fill('Solaris');
    await page.locator('[data-key="search-submit"]').click();
    await page.locator('[data-key="item-3218"]').click();
    await page.locator('[data-key="watch"]').waitFor();
    assert.match(await page.locator('#screen h1').textContent(), /Солярис/i);
  } catch (error) {
    throw new Error(`${error.message}\nFailed requests: ${failures.join(', ')}`);
  }
});

test('Balance replaces only the homepage carousel and caches bounded Filmix requests', { timeout: 25000 }, async t => {
  const page = await browserPage(t);
  await page.route('https://**/*', route => route.abort());
  await page.route('https://filmix.gg/film/drama/701-fixture.html', route => route.fulfill({
    headers:{'access-control-allow-origin':'*'},
    body:'<span id="ratig-layer-701" itemprop="aggregateRating"><span class="rateinf ratePos">79</span><span class="rateinf rateNeg">121</span></span>'
  }));
  await page.addInitScript(() => {
    window.poolReads = [];
    window.poolOffset = 0;
    const realNow = Date.now.bind(Date);
    Date.now = () => realNow() + window.poolOffset;
    window.PalmServiceBridge = function () {};
    const year = new Date().getUTCFullYear();
    const article = (id, name, age, rating, likes, dislikes, section = 'film') => {
      const stamp = new Date(Date.now()-age*86400000).toISOString();
      return '<article class="shortstory" data-id="'+id+'"><h2 class="name"><a href="/'+section+'/drama/'+id+
        '-fixture.html">'+name+'</a></h2><div class="item year">'+year+'</div><time class="date" datetime="'+stamp+'"></time>'+
        '<div class="quality">WEB-DLRip 2160</div><span class="like"><span class="count">'+rating+'</span></span>'+
        '<span class="ratePos">'+likes+'</span><span class="rateNeg">'+dislikes+'</span></article>';
    };
    const original = '<li><a href="/film/drama/900-fixture.html"><img class="film-poster" title="Старая карусель" alt="Film, '+year+'"></a></li>';
    const rc = [
      article(701,'Клэйфейс',10.44,1201,1344,143),article(702,'Рокки',4.47,359,249,38),
      article(703,'Клифф Бут',2.12,226,253,27),article(704,'Голодные игры',36.55,222,239,17),
      article(705,'Дюна',9.86,66,102,36),article(706,'Джуманджи',1.42,110,37,27),
      article(707,'Мстители',1,-353,23,376),article(708,'Ранее отобранный',46,2677,2112,249),article(188234,'Hershey',10,102,107,5)
    ];
    window.PalmServiceBridge.prototype.call = function (path, raw) {
      const method = path.split('/').pop(), data=JSON.parse(raw);
      const out={returnValue:true,ok:true,site:'filmix.gg',siteVersion:1,active:false,remembered:false};
      if(method==='catalog') {
        if(data.featuredPool) {
          window.poolReads.push([data.page,data.sort||'',data.site]);
          out.featuredPool=true; out.cards=(window.poolOffset ? [article(709,'Новый фильм',1,300,400,30), ...rc.filter((_,i)=>i!==0)] : rc).join(''); out.next=true;
        } else {
          out.cards=article(800,'Первый оригинальный',1,0,1,1)+article(801,'Второй оригинальный',1,0,1,1,'seria');
          out.featured=original;out.next=false;
        }
        out.navigation='';
      }
      setTimeout(()=>this.onservicecallback?.(JSON.stringify(out)),20);
    };
  });
  await page.goto(index);
  await page.getByRole('heading',{name:'Топ фильмов VFM',exact:true}).waitFor();
  assert.deepEqual(await page.locator('.tile').evaluateAll(x=>x.map(e=>e.getAttribute('data-key'))), ['item-800','item-801']);
  assert.equal(await page.locator('.featured-card').count(),7);
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('data-key')),await page.locator('.featured-card').first().getAttribute('data-key'));
  const all = await page.locator('.featured-name').allTextContents();
  // Only seven cards are rendered at once, so advance to verify the eighth.
  await page.locator('[data-key="selection-next"]').click();
  all.push(...await page.locator('.featured-name').allTextContents());
  await page.locator('[data-key="selection-prev"]').click();
  for (const title of ['Клэйфейс','Рокки','Клифф Бут','Голодные игры','Дюна','Джуманджи','Ранее отобранный']) assert(all.includes(title));
  assert(all.includes('Hershey'));
  assert(!all.includes('Мстители'));
  const reads = await page.evaluate(()=>window.poolReads);
  assert.equal(reads.length, 24);
  assert.deepEqual(reads.filter(r=>r[1]==='').map(r=>r[0]), Array.from({length:12},(_,i)=>i+1));
  assert.deepEqual(reads.filter(r=>r[1]==='rating-desc').map(r=>r[0]), Array.from({length:12},(_,i)=>i+1));
  await page.locator('[data-key="selection-701"]').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('heading',{name:'Клэйфейс',exact:true}).waitFor();
  await page.getByText('79', {exact:false}).first().waitFor();
  await key(page,461);
  assert.equal(await page.locator('[data-key="selection-701"]').count(),0);
  assert.equal(await page.locator('.featured-card').count(),7);
  assert.match(await page.evaluate(()=>document.activeElement.getAttribute('data-key')), /^selection-\d+$/);
  await page.locator('[data-key="cat-s0"]').click();
  await page.locator('[data-key="item-800"]').waitFor();
  assert.equal(await page.locator('.featured-card').count(),0);
  await page.locator('[data-key="cat-all"]').click();
  await page.getByRole('heading',{name:'Топ фильмов VFM',exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.poolReads),reads);
  // After a long viewing/navigation session, returning to the home view refreshes the pool.
  await page.locator('[data-key="nav-history"]').click();
  await page.evaluate(()=>{ window.poolOffset=31*60000; });
  await key(page,461);
  await page.waitForFunction(() => {
    const cached = JSON.parse(localStorage.getItem('vfm.smart-featured-v4@filmix.gg') || '{}');
    return cached.items && cached.items.some(x => Number(x.id) === 709);
  });
  for (let i=0; i<8 && !(await page.locator('[data-key="selection-709"]').count()); i++) {
    await page.locator('[data-key="selection-next"]').click();
  }
  await page.locator('[data-key="selection-709"]').waitFor();
  assert.equal(await page.locator('[data-key="selection-701"]').count(),0);
  assert((await page.evaluate(()=>window.poolReads)).length > reads.length);
});


test('detail genre and world premiere from full card; voting after playback preserves playback controls and focus', { timeout: 28000 }, async t => {
  const page = await browserPage(t);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('https://**/*', route => route.abort());
  await page.route('https://filmix.gg/film/drama/501-regression.html', route => route.fulfill({
    headers: {'access-control-allow-origin':'*','content-type':'text/html; charset=utf-8'},
    body: '<div class="full-story">Полное описание: <div>вторая часть сюжета.</div> Последний абзац.</div><time class="date">16 дек 2026</time>' +
      '<div class="item category"><span class="label">Жанр:</span> <span class="item-content"><span><a itemprop="genre" href="/film/drama/">Драмы</a></span></span></div>' +
      '<div class="item category"><span class="label">Показ Мир:</span> <span class="item-content">15 декабря 2026</span></div>' +
      '<div class="item category"><span class="label">В ролях:</span> <span class="item-content"><span>Деннис Куэйд,</span> <span>Жан Рено</span></span></div>' +
      '<div class="item category"><span class="label">Режиссер:</span><span class="item-content">Бабак Наджафи</span></div>'
  }));
  const clip = readFileSync(path.join(generated,'assets','test-360.mp4'));
  await page.route('https://media.example/test.mp4', route => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers()['range'] || '');
    const headers = {'access-control-allow-origin':'*','accept-ranges':'bytes','content-type':'video/mp4'};
    if (!range) return route.fulfill({status:200,headers,body:clip});
    const start=Number(range[1]), end=range[2]?Math.min(Number(range[2]),clip.length-1):clip.length-1;
    return route.fulfill({status:206,headers:{...headers,'content-range':'bytes '+start+'-'+end+'/'+clip.length},body:clip.subarray(start,end+1)});
  });
  await page.addInitScript(() => {
    let voted = false;
    window.videoReads = 0;
    window.PalmServiceBridge = class {
      call(uri, raw) {
        const method = uri.split('/').pop(); const data=JSON.parse(raw);
        let response = {returnValue:true, ok:true, active:true, remembered:true, site:'filmix.gg'};
        if (method === 'profile') response.profile = {name:'test-account',plan:'pro_plus'};
        if (method === 'catalog') response.cards = '<article class="shortstory" data-id="501"><h2 class="name"><a href="/film/drama/501-regression.html">Тест карточки</a></h2><span class="item year">2026</span><p itemprop="description">Укороченный текст из каталога.</p></article>';
        if (method === 'videos') { window.videoReads++; response.tracks = [{season:0,episode:0,voice:'Дубляж',sources:[{quality:480,url:'https://media.example/test.mp4'}]}]; }
        if (method === 'rating') { if (data.direction===1) voted=true; response.direction=voted?1:0; response.votes={likes:voted?5:4,dislikes:1}; }
        setTimeout(() => this.onservicecallback?.(JSON.stringify(response)), method==='rating' && data.direction===1 ? 650 : 15);
      }
    };
  });
  const k = name => page.locator('[data-key="'+name+'"]');
  const focus = () => page.evaluate(() => document.activeElement.getAttribute('data-key'));
  await page.goto(index);
  await k('nav-account').getByText('test-account').waitFor();
  await k('item-501').click();
  await k('watch').waitFor();
  await k('detail-quality').waitFor();
  const firstWatch = await k('watch').boundingBox();
  const playRow = await page.locator('.detail-playback').boundingBox();
  assert.equal(await k('watch').innerText(),'Смотреть');
  assert.equal(await k('watch').locator('svg.playback-icon').count(),1);
  assert.equal(await k('watch').evaluate(n=>getComputedStyle(n).backgroundColor),'rgb(242, 103, 57)');
  await k('watch').focus();
  assert.equal(await k('watch').evaluate(n=>getComputedStyle(n).outlineColor),'rgb(242, 103, 57)');
  assert(Math.abs(firstWatch.x-playRow.x)<1 && firstWatch.width===300 && firstWatch.width<playRow.width);
  await page.getByText('Жанр: Драмы',{exact:true}).waitFor();
  await page.getByText('Мировая премьера: 15 декабря 2026',{exact:true}).waitFor();
  assert.equal(await page.getByText('Деннис Куэйд, Жан Рено',{exact:true}).isVisible(),false);
  await k('detail-more').click();
  assert.equal(await page.locator('.full-description').textContent(),'Полное описание: вторая часть сюжета. Последний абзац.');
  assert(await k('detail-more').evaluate(node => {
    const style=getComputedStyle(node,'::after');
    return style.content==='""' || style.content==="''";
  }));
  await page.getByText('Деннис Куэйд, Жан Рено',{exact:true}).waitFor();
  await page.getByText('Бабак Наджафи',{exact:true}).waitFor();
  await k('detail-more').focus();
  await key(page,40);
  assert.equal(await focus(),'detail-facts');
  await key(page,38);
  assert.equal(await focus(),'detail-more');
  await k('detail-more').click();
  assert.equal(await page.getByText('Деннис Куэйд, Жан Рено',{exact:true}).isVisible(),false);
  await k('watch').click();
  await page.waitForFunction(() => document.querySelector('video')?.currentTime>0);
  await key(page,19);
  await k('timeline').evaluate(node=>{node.value='8';node.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.waitForFunction(() => {const v=document.querySelector('video');return v.paused && !v.seeking && Math.abs(v.currentTime-8)<.15;});
  await k('timeline').focus();
  await key(page,40);
  assert.equal(await focus(),'toggle');
  await key(page,38);
  assert.equal(await focus(),'timeline');
  await key(page,461);
  await k('resume').waitFor();
  const resume = await k('resume').boundingBox(), restart = await k('watch').boundingBox();
  assert.equal(await k('resume').locator('.playback-label').innerText(),'Продолжить\n0:08');
  assert.equal(await k('watch').innerText(),'С начала');
  assert.equal(await k('resume').locator('svg.playback-icon').count(),1);
  assert.equal(await k('watch').locator('svg.playback-icon').count(),1);
  assert(Math.abs(resume.x-firstWatch.x)<1 && resume.width===firstWatch.width &&
    restart.width===resume.width && restart.x>resume.x+resume.width && restart.y===resume.y);
  await k('resume').focus(); await key(page,39);
  assert.equal(await focus(),'watch');
  await k('vote-like').waitFor();
  await k('vote-like').focus();
  await key(page,39);
  assert.equal(await focus(),'vote-dislike');
  await key(page,37);
  assert.equal(await focus(),'vote-like');
  const geometry = await page.locator('.details').evaluate(node => {
    const r = sel => node.querySelector(sel).getBoundingClientRect();
    return {poster:r('.detail-poster').width, hero:r('.detail-hero').bottom, more:r('.detail-more').top,
      votesGap:r('[data-key="vote-dislike"]').left-r('[data-key="vote-like"]').right,
      barRight:r('.vote-bar').right, likeLeft:r('[data-key="vote-like"]').left,
      metaSize:parseFloat(getComputedStyle(node.querySelector('.detail-genres')).fontSize)};
  });
  assert(geometry.poster >= 270 && geometry.more >= geometry.hero && geometry.votesGap >= 0 &&
    geometry.votesGap <= 20 && geometry.barRight <= geometry.likeLeft && geometry.metaSize >= 22);
  await k('watch').evaluate(node => window.originalWatch=node);
  await k('vote-like').click();
  await k('watch').focus();
  await page.getByText('Голос учтён.',{exact:true}).waitFor();
  assert.equal(await focus(),'watch');
  assert(await k('resume').isVisible());
  assert(await k('watch').isVisible());
  assert(await k('detail-voice').isVisible());
  assert(await k('detail-quality').isVisible());
  assert.equal(await k('watch').evaluate(node=>node===window.originalWatch),true);
  assert.equal(await page.evaluate(()=>window.videoReads),1);
  await page.evaluate(()=>{
    const items=JSON.parse(localStorage.getItem('vfm.history'));
    items[0].done=true; localStorage.setItem('vfm.history',JSON.stringify(items));
  });
  await key(page,461);
  await k('item-501').click();
  await k('watch').waitFor();
  await k('detail-quality').waitFor();
  assert.equal(await k('watch').innerText(),'Смотреть снова');
  assert.equal(await k('resume').count(),0);
  assert.equal((await k('watch').boundingBox()).width,firstWatch.width);
  await page.setViewportSize({width:900,height:540});
  const narrow=await k('watch').boundingBox(), narrowRow=await page.locator('.detail-playback').boundingBox();
  assert(narrow.width===215 && Math.abs(narrow.x-narrowRow.x)<1 && narrow.width<narrowRow.width);
  assert.deepEqual(errors,[]);
});


test('preferred quality is persistent, capped, follows voice and manual override is local to the card', {timeout:30000},async t=>{
  const page=await browserPage(t);
  await page.route('https://**/*', r=>r.abort());
  await page.addInitScript(()=>{
    window.PalmServiceBridge=class {
      call(uri,raw) {
        const method=uri.split('/').pop(),data=JSON.parse(raw);
        let result={returnValue:true,ok:true,active:true,remembered:true,site:'filmix.gg'};
        if(method==='profile') result.profile={name:'fixture',plan:'pro_plus'};
        if(method==='catalog') result.cards=[801,802,803].map(id=>'<article class="shortstory" data-id="'+id+'"><h2 class="name"><a href="/film/drama/'+id+'-fixture.html">Фильм '+id+'</a></h2></article>').join('');
        if(method==='videos'){
          const source=(q,variant)=>({quality:q,variant,url:'https://media.example/'+q+(variant||'')+'.mp4'});
          const ordinary=[source(1080),source(720)];
          const full=[source(2160),source(1440),source(1080,'1080-ultra'),...ordinary];
          const id=Number(data.id);
          result.tracks=[{season:0,episode:0,voice:'Дубляж',sources:id===801?full:id===802?ordinary:[source(2160)]},{season:0,episode:0,voice:'Многоголосый',sources:[source(720)]}];
        }
        if(method==='rating'){result.votes={likes:453,dislikes:235};result.direction=0;}
        setTimeout(()=>this.onservicecallback?.(JSON.stringify(result)),15);
      }
    };
  });
  const k=name=>page.locator('[data-key="'+name+'"]');
  const current=()=>k('detail-quality').locator('option:checked').textContent();
  const openFilm=async id=>{await k('item-'+id).click();await k('detail-quality').waitFor();};
  await page.goto(index);
  await k('nav-account').click();
  await k('preferred-quality').waitFor();
  assert.equal(await k('preferred-quality').inputValue(),'1080');
  await k('preferred-quality').focus();await key(page,13);
  assert.equal(await page.getByRole('listbox',{name:'Предпочтительное качество'}).count(),1);
  await key(page,40);await key(page,13);
  assert.equal(await k('preferred-quality').inputValue(),'1080-ultra');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('vfm.preferredQuality'))),'1080-ultra');
  await page.reload();
  await k('nav-account').click();
  assert.equal(await k('preferred-quality').inputValue(),'1080-ultra');
  await k('nav-catalog').click();await openFilm(801);
  assert.equal(await current(),'1080p Ultra+');
  await k('detail-voice').focus();await key(page,13);
  const list=page.getByRole('listbox',{name:'Озвучка'});
  assert.equal(await list.getByRole('option',{name:'Дубляж'}).getAttribute('aria-selected'),'true');
  await key(page,40);await key(page,461);
  assert.equal(await k('detail-voice').inputValue(),'0');
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.key),'detail-voice');
  await key(page,13);await key(page,40);await key(page,13);
  assert.equal(await current(),'720p');
  await k('detail-voice').selectOption({value:'0'});assert.equal(await current(),'1080p Ultra+');
  await k('detail-quality').selectOption({value:'4'});assert.equal(await current(),'720p');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('vfm.preferredQuality'))),'1080-ultra');
  await key(page,461);await openFilm(802);assert.equal(await current(),'1080p');
  await key(page,461);await openFilm(803);
  assert.equal(await k('watch').isDisabled(),true);
  await k('detail-quality').selectOption({value:'0'});assert.equal(await current(),'4K UHD');
  assert.equal(await k('watch').isEnabled(),true);
  await k('nav-account').click();await k('preferred-quality').selectOption('2160');
  await k('nav-catalog').click();await openFilm(801);assert.equal(await current(),'4K UHD');
});


test('daylight theme persists and stays independent of quality, dark hero and player', {timeout:30000}, async t => {
  const page=await browserPage(t);
  await page.route('https://**/*', r=>r.abort());
  await page.addInitScript(()=>{
    window.PalmServiceBridge=class {
      call(uri,raw) {
        const method=uri.split('/').pop();
        const result={returnValue:true,ok:true,active:true,remembered:true,site:'filmix.gg'};
        if(method==='profile') result.profile={name:'theme-fixture',plan:'pro_plus'};
        if(method==='catalog') result.cards='<article class="shortstory" data-id="801"><h2 class="name"><a href="/film/drama/801-fixture.html">Тест для темы</a></h2><p itemprop="description">Описание тестового фильма.</p><span class="like"><span class="count">+200</span><span class="ratePos">400</span><span class="rateNeg">100</span></span></article>';
        if(method==='videos') result.tracks=[{season:0,episode:0,voice:'Дубляж',sources:[{quality:480,url:'https://media.example/demo.mp4'}]}];
        if(method==='rating') { result.votes={likes:400,dislikes:100}; result.direction=1; }
        setTimeout(()=>this.onservicecallback?.(JSON.stringify(result)),15);
      }
    };
  });
  const k=name=>page.locator('[data-key="'+name+'"]');
  const bg=sel=>page.locator(sel).evaluate(n=>getComputedStyle(n).backgroundColor);
  const color=sel=>page.locator(sel).evaluate(n=>getComputedStyle(n).color);
  const theme=()=>page.locator('html').getAttribute('data-theme');
  const focused=()=>page.evaluate(()=>document.activeElement.dataset.key);
  await page.goto(index);
  await k('nav-account').getByText('theme-fixture').waitFor();
  assert.equal(await theme(),'dark');
  assert.equal(await bg('#shell'),'rgb(16, 17, 20)');
  await k('nav-account').click();
  await k('theme').waitFor();
  assert.equal(await k('theme').inputValue(),'dark');
  await k('preferred-quality').selectOption('1440');
  await k('theme').focus(); await key(page,13); await key(page,40); await key(page,461);
  assert.equal(await theme(),'dark');
  assert.equal(await focused(),'theme');
  await key(page,13); await key(page,40); await key(page,13);
  assert.equal(await theme(),'light');
  assert.equal(await focused(),'theme');
  assert.equal(await bg('#shell'),'rgb(232, 234, 237)');
  assert.equal(await bg('#topbar'),'rgb(41, 44, 51)');
  assert.equal(await bg('[data-key="theme"]'),'rgb(255, 255, 255)');
  assert.equal(await k('preferred-quality').inputValue(),'1440');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('vfm.theme'))),'light');
  await k('theme').focus(); await key(page,13);
  assert.equal(await bg('.choice-panel'),'rgb(255, 255, 255)');
  assert.equal(await bg('.choice-option:focus'),'rgb(242, 103, 57)');
  await key(page,461);
  await page.reload();
  await k('nav-account').getByText('theme-fixture').waitFor();
  assert.equal(await theme(),'light');
  await k('nav-account').click(); assert.equal(await k('theme').inputValue(),'light');
  assert.equal(await k('preferred-quality').inputValue(),'1440');
  await k('nav-catalog').click(); await k('item-801').waitFor();
  assert.equal(await bg('[data-key="item-801"]'),'rgb(255, 255, 255)');
  assert.equal(await color('[data-key="item-801"]'),'rgb(37, 39, 43)');
  await k('item-801').click(); await k('watch').waitFor(); await k('detail-quality').waitFor();
  assert.equal(await bg('.detail-hero'),'rgb(23, 24, 28)');
  assert.equal(await color('.detail-content h1'),'rgb(244, 244, 246)');
  assert.equal(await bg('[data-key="watch"]'),'rgb(242, 103, 57)');
  await k('vote-like').waitFor();
  await page.waitForFunction(()=>document.querySelector('[data-key=vote-like]').getAttribute('aria-pressed')==='true');
  assert.equal(await bg('[data-key="vote-like"]'),'rgb(117, 199, 27)');
  await k('detail-more').click();
  assert.equal(await bg('.detail-facts'),'rgb(255, 255, 255)');
  assert.equal(await color('.full-description'),'rgb(37, 39, 43)');
  await k('nav-diagnostics').click();
  assert.equal(await bg('#screen .launch-environment'),'rgb(244, 246, 250)');
  await k('test-player').click(); await k('item-100000001').click();
  await k('watch').click(); await page.locator('.stage video').waitFor();
  assert.equal(await theme(),'dark');
  assert.equal(await bg('.stage'),'rgb(9, 9, 14)');
  assert.equal(await color('.overlay h1'),'rgb(244, 244, 246)');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('vfm.theme'))),'light');
  await key(page,461); await k('watch').waitFor();
  assert.equal(await theme(),'light');
  await k('nav-account').click(); await k('theme').focus(); await key(page,13); await key(page,38); await key(page,13);
  assert.equal(await theme(),'dark');
  assert.equal(await bg('#shell'),'rgb(16, 17, 20)');
  await page.reload();
  assert.equal(await theme(),'dark');
  await page.evaluate(()=>localStorage.setItem('vfm.theme',JSON.stringify('unsupported')));
  await page.reload();
  assert.equal(await theme(),'dark');
});

test('primary watch action appears and receives focus before delayed sources; pressing once starts only after readiness', {timeout:25000}, async t => {
  const page=await browserPage(t);
  await page.route('https://**/*', r=>r.abort());
  const clip=readFileSync(path.join(generated,'assets','test-360.mp4'));
  await page.route('https://media.example/early.mp4', r=>r.fulfill({status:200,headers:{'access-control-allow-origin':'*','content-type':'video/mp4'},body:clip}));
  await page.addInitScript(()=>{
    window.pendingVideos=[];
    window.PalmServiceBridge=class {
      call(uri,raw) {
        const method=uri.split('/').pop();
        const reply={returnValue:true,ok:true,active:true,remembered:true,site:'filmix.gg'};
        if(method==='catalog') reply.cards='<article class="shortstory" data-id="901"><h2 class="name"><a href="/film/drama/901-fixture.html">Тест задержки</a></h2><p itemprop="description">Описание тестовой карточки</p></article>';
        if(method==='profile') reply.profile={name:'fixture-account',plan:'pro_plus'};
        if(method==='videos'){
          window.pendingVideos.push(mode=>{
            const response=mode==='error'?{...reply,ok:false,code:'response'}:{...reply,tracks:[{season:0,episode:0,voice:'Дубляж',sources:[{quality:480,url:'https://media.example/early.mp4'}]}]};
            this.onservicecallback?.(JSON.stringify(response));
          });
          return;
        }
        setTimeout(()=>this.onservicecallback?.(JSON.stringify(reply)),10);
      }
    };
  });
  const k=name=>page.locator('[data-key="'+name+'"]');
  const focus=()=>page.evaluate(()=>document.activeElement.getAttribute('data-key'));
  const release=mode=>page.evaluate(mode=>window.pendingVideos.shift()(mode),mode);
  await page.goto(index);
  await k('item-901').click();
  await k('watch').waitFor();
  assert.equal(await k('watch').innerText(),'Смотреть');
  assert.equal(await k('watch').getAttribute('aria-busy'),'true');
  assert.equal(await focus(),'watch');
  assert.equal(await k('detail-quality').count(),0);
  const initial=await k('watch').boundingBox();
  await page.waitForFunction(()=>window.pendingVideos.length===1);
  // Moving to details while the source request is pending must not steal focus.
  await k('detail-more').waitFor();
  await k('detail-more').focus();
  assert.equal(await focus(),'detail-more');
  await release('success');
  await k('detail-quality').waitFor();
  assert.equal(await focus(),'detail-more');
  const ready=await k('watch').boundingBox();
  assert.equal(ready.width,initial.width);
  assert(Math.abs(ready.x-initial.x)<1);
  await key(page,461);
  await k('item-901').click();
  await page.waitForFunction(()=>window.pendingVideos.length===1);
  await k('watch').click();
  assert.equal(await page.locator('.stage video').count(),0);
  assert(await page.getByText('Подготавливаем воспроизведение…',{exact:true}).isVisible());
  await release('success');
  await page.locator('.stage video').waitFor();
  assert.match(await page.locator('.stage video').getAttribute('src'),/early\.mp4$/);
  // On error the stable action remains visible, but the meaningful retry gets focus.
  await key(page,461); await key(page,461);
  await k('item-901').click(); await page.waitForFunction(()=>window.pendingVideos.length===1);
  await release('error');
  await k('retry-media').waitFor();
  assert.equal(await focus(),'retry-media');
  assert(await k('watch').isVisible());
  assert(await k('watch').isDisabled());
  await k('retry-media').click();await page.waitForFunction(()=>window.pendingVideos.length===1);
  assert.equal(await focus(),'watch');
  // Leaving while a click is pending must never open playback in the background.
  await k('watch').click();await key(page,461);await release('success');
  await page.waitForTimeout(120);
  assert.equal(await page.locator('.stage video').count(),0);
  assert(await k('item-901').isVisible());
});

test('a late home carousel does not steal focus after the user navigates', {timeout:25000}, async t => {
  const page=await browserPage(t);
  await page.route('https://**/*', r=>r.abort());
  await page.addInitScript(()=>{
    window.releaseFeatured=false;
    const year=new Date().getUTCFullYear();
    const stamp=new Date(Date.now()-86400000).toISOString();
    const article=(id,title)=>'<article class="shortstory" data-id="'+id+'"><h2 class="name"><a href="/film/drama/'+id+'-fixture.html">'+title+'</a></h2><div class="item year">'+year+'</div><time class="date" datetime="'+stamp+'"></time><div class="quality">WEB-DLRip 2160</div><span class="like"><span class="count">1000</span></span><span class="ratePos">1300</span><span class="rateNeg">50</span></article>';
    window.PalmServiceBridge=class {
      call(uri,raw) {
        const method=uri.split('/').pop(),data=JSON.parse(raw);
        const reply={returnValue:true,ok:true,site:'filmix.gg',siteVersion:1,active:false,remembered:false};
        if(method==='catalog'){
          reply.cards=data.featuredPool?article(905,'Карусель'):article(906,'Обычный каталог');
          reply.featuredPool=!!data.featuredPool;reply.next=false;reply.navigation='';
        }
        const finish=()=>this.onservicecallback?.(JSON.stringify(reply));
        if(method==='catalog'&&data.featuredPool&&!window.releaseFeatured){
          const timer=setInterval(()=>{if(window.releaseFeatured){clearInterval(timer);finish();}},20);
        } else setTimeout(finish,10);
      }
    };
  });
  await page.goto(index);
  await page.locator('[data-key="item-906"]').waitFor();
  assert.equal(await page.locator('.featured-card').count(),0);
  await page.keyboard.press('ArrowRight');
  const before=await page.evaluate(()=>document.activeElement.getAttribute('data-key'));
  assert.notEqual(before,'cat-all');
  await page.evaluate(()=>window.releaseFeatured=true);
  await page.locator('.featured-card').first().waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('data-key')),before);
});


test('a stalled native seek cannot overwrite saved playback or hide its timeout', { timeout: 25000 }, async t => {
  const page = await browserPage(t);
  await page.clock.install();
  await page.route('https://**/*', route => route.abort());
  const byKey = name => page.locator('[data-key="' + name + '"]');
  await page.goto(index);
  await byKey('nav-diagnostics').click();
  await byKey('test-player').click();
  await byKey('item-100000001').click();
  await byKey('watch').click();
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
  await key(page, 19);
  await byKey('timeline').evaluate(node => {
    node.value = '6';
    node.dispatchEvent(new Event('change', {bubbles:true}));
  });
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    const history = JSON.parse(localStorage.getItem('vfm.history') || '[]');
    return video.paused && !video.seeking && video.currentTime === 6 && history.some(e => e.position === 6);
  });
  await byKey('seek-step').selectOption('1');
  await page.evaluate(() => {
    const v = document.querySelector('video');
    let position = v.currentTime;
    Object.defineProperty(v, 'currentTime', {configurable:true, get:()=>position, set:value=>{ position=value; v.dispatchEvent(new Event('seeking')); }});
    Object.defineProperty(v, 'seeking', {configurable:true, get:()=>true});
  });
  await byKey('forward').click();
  await page.evaluate(() => {
    const v = document.querySelector('video');
    v.dispatchEvent(new Event('canplay'));
    v.dispatchEvent(new Event('playing'));
    v.dispatchEvent(new Event('timeupdate'));
  });
  await page.clock.runFor(20100);
  assert.match(await page.locator('.overlay [role="status"]').innerText(), /\u0412\u0438\u0434\u0435\u043e \u0434\u043e\u043b\u0433\u043e \u043d\u0435 \u043e\u0442\u0432\u0435\u0447\u0430\u0435\u0442/);
  await key(page, 461);
  await page.waitForFunction(() => !document.querySelector('video'));
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('vfm.history')).find(e => e.item.id === 100000001));
  assert.equal(saved.position, 6);
});


test('optional watched filter is reversible, persists, and affects only the home carousel', {timeout: 25000}, async t => {
  const page=await browserPage(t);
  await page.route('https://**/*',r=>r.abort());
  await page.addInitScript(()=>{
    if (!localStorage.getItem('vfm.history')) localStorage.setItem('vfm.history', JSON.stringify([
      {key:'701/0/0',item:{id:701,title:'Finished'},done:true,position:100},
      {key:'702/0/0',item:{id:702,title:'Almost finished'},position:95,duration:100},
      {key:'703/0/0',item:{id:703,title:'Unfinished'},position:20,duration:100}
    ]));
    if (!localStorage.getItem('vfm.reviewedMovies')) localStorage.setItem('vfm.reviewedMovies','["704"]');
    const article=(id)=>'<article class="shortstory" data-id="'+id+'"><h2 class="name"><a href="/film/drama/'+id+'-fixture.html">Movie '+id+'</a></h2><div class="item year">'+new Date().getUTCFullYear()+'</div><time class="date" datetime="'+new Date(Date.now()-86400000).toISOString()+'"></time><div class="quality">WEB-DLRip 1080</div><span class="like"><span class="count">400</span></span><span class="ratePos">450</span><span class="rateNeg">20</span></article>';
    window.PalmServiceBridge=function(){};
    window.PalmServiceBridge.prototype.call=function(path,raw){
      const d=JSON.parse(raw),method=path.split('/').pop(),r={returnValue:true,ok:true,site:'filmix.gg',siteVersion:1,active:false,remembered:false};
      if(method==='catalog'){r.cards=[701,702,703,704,705].map(article).join('');r.navigation='';r.next=false;if(d.featuredPool)r.featuredPool=true;}
      setTimeout(()=>this.onservicecallback?.(JSON.stringify(r)),15);
    };
  });
  const k=name=>page.locator('[data-key="'+name+'"]');
  await page.goto(index);
  await k('selection-701').waitFor();
  assert.equal(await page.locator('.featured-card').count(),5);
  await k('nav-account').click();
  assert.equal(await k('hide-watched').inputValue(),'off');
  await k('hide-watched').selectOption('on');
  await key(page,461);
  await k('selection-703').waitFor();
  assert.deepEqual(await page.locator('.featured-card').evaluateAll(x=>x.map(e=>e.getAttribute('data-key')).sort()),['selection-703','selection-705']);
  assert.equal(await k('item-701').count(),1);
  await k('nav-history').click();
  await k('history-0').waitFor();
  assert.equal(await page.locator('.tile').count(),3);
  await page.reload();
  await k('selection-703').waitFor();
  assert.equal(await page.locator('.featured-card').count(),2);
  await k('nav-account').click();
  assert.equal(await k('hide-watched').inputValue(),'on');
  await k('hide-watched').selectOption('off');
  await key(page,461);
  await k('selection-701').waitFor();
  assert.equal(await page.locator('.featured-card').count(),5);
});
