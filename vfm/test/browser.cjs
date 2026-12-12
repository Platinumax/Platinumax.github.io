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

async function key(page, code) {
  await page.evaluate(value => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'keyCode', { value });
    document.activeElement.dispatchEvent(event);
  }, code);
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
  }, body: '<div class="full-story">Проверка описания карточки.</div><span itemprop="aggregateRating"><meta itemprop="bestRating" content="10"><meta itemprop="worstRating" content="0"><meta itemprop="ratingValue" content="7"><meta itemprop="ratingCount" content="129"></span>' }));

  const byKey = name => page.locator(`[data-key="${name}"]`);
  await page.goto(index);
  await byKey('item-17').waitFor();
  await byKey('item-17').getByText('Filmix 7/10').waitFor();
  await byKey('cat-all').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'cat-s0');
  await byKey('item-17').focus();
  await page.keyboard.press('Enter');
  await byKey('episode-1').waitFor();
  await byKey('episode-1').click();
  await page.getByText('Проверка описания карточки.').waitFor();
  await page.locator('.details').getByText('Filmix 7/10').waitFor();
  await key(page, 461);
  await byKey('item-17').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'item-17');
  await byKey('nav-search').click();
  await byKey('search-field').fill('Сериал');
  await byKey('search-field').press('Enter');
  await byKey('item-17').waitFor();
  await byKey('item-17').getByText('Filmix 7/10').waitFor();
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
  await byKey('season-1').click();
  await byKey('episode-1').click();
  await byKey('quality-1').click();
  await byKey('watch').click();
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0.2);
  assert.match(await page.locator('video').getAttribute('src'), /test-240\.mp4$/);
  await byKey('forward').click();
  await page.waitForFunction(() => document.querySelector('video')?.currentTime >= 9);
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
  assert.deepEqual(errors, []);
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
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-key')), 'sign-in');
    assert.deepEqual(transactions, []);
    await key('sign-in').click();
    await page.getByRole('alert').getByText('Введите логин и пароль Filmix.').waitFor();
    assert.equal(await key('login').inputValue(), 'account-example');
    assert.deepEqual(transactions, []);
    await key('password').fill('pass-example');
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
    assert.doesNotMatch(data, /account-example|pass-example|mock-access/);
  } finally { release(); }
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
