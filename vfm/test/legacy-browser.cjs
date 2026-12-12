const assert = require('node:assert/strict');
const { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { stageApp } = require('../tools/bundle-entry.cjs');

const endpoint = process.env.VFM_CHROMIUM38_ENDPOINT;
const scratch = process.env.VFM_LEGACY_SCRATCH;
assert(endpoint && /^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint), 'Set VFM_CHROMIUM38_ENDPOINT to a loopback DevTools endpoint');
assert(scratch, 'Set VFM_LEGACY_SCRATCH to an existing test workspace');
mkdirSync(scratch, { recursive: true });
const fixtures = mkdtempSync(path.join(scratch, 'vfm38-'));
const source = path.resolve(process.env.VFM_LEGACY_APP || path.join(fixtures, 'bundled'));
if (!process.env.VFM_LEGACY_APP) stageApp(source);

async function localJson(resource) {
  const response = await fetch(`${endpoint}/${resource}`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  return response.json();
}

function fixture(name, options = {}) {
  const dest = path.join(fixtures, name);
  mkdirSync(dest);
  const index = path.join(dest, 'index.html');
  const text = readFileSync(path.join(source, 'index.html'), 'utf8');
  writeFileSync(index, options.change ? options.change(text) : text);
  return dest;
}

async function connect(address) {
  const socket = new WebSocket(address);
  const calls = new Map();
  const messages = [];
  let id = 0;
  socket.addEventListener('message', event => {
    const packet = JSON.parse(event.data);
    if (packet.method === 'Console.messageAdded') messages.push(packet.params.message);
    const call = calls.get(packet.id);
    if (!call) return;
    calls.delete(packet.id);
    clearTimeout(call.timer);
    if (packet.error) call.reject(new Error(packet.error.message));
    else call.resolve(packet.result);
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('DevTools connection timed out')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('DevTools connection failed')); }, { once: true });
  });
  return {
    messages,
    close: () => socket.close(),
    send: (method, params = {}) => new Promise((resolve, reject) => {
      const request = ++id;
      const timer = setTimeout(() => { calls.delete(request); reject(new Error(`DevTools command timed out: ${method}`)); }, 7000);
      calls.set(request, { resolve, reject, timer });
      socket.send(JSON.stringify({ id: request, method, params }));
    })
  };
}

async function main() {
  const version = await localJson('json/version');
  assert.match(version.Browser, /^Chrome\/38\./);
  console.log(`Engine: ${version.Browser} · DevTools ${version['Protocol-Version']}`);
  const pages = await localJson('json');
  const tab = pages.find(item => item.type === 'page' && item.url === 'about:blank');
  assert(tab, 'Start Chromium with a dedicated about:blank tab');
  const cdp = await connect(tab.webSocketDebuggerUrl);
  async function evaluate(expression, allowNavigation = false) {
    const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true });
    if (allowNavigation && result.wasThrown) return false;
    assert(!result.wasThrown, result.result?.description || 'Evaluation failed');
    return result.result.value;
  }
  async function until(expression) {
    for (let attempt = 0; attempt < 125; attempt += 1) {
      const value = await evaluate(expression, true);
      if (value) return value;
      await delay(120);
    }
    throw new Error(`Timed out: ${expression}\n${await evaluate('document.body ? document.body.innerText : location.href', true)}`);
  }
  async function open(dir) {
    const url = pathToFileURL(path.join(dir, 'index.html')).href;
    await cdp.send('Page.navigate', { url });
    await until(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`);
  }

  try {
    await cdp.send('Console.enable');
    if (process.env.VFM_BASELINE_APP) {
      const baseline = path.resolve(process.env.VFM_BASELINE_APP);
      await open(baseline);
      assert.equal(await evaluate('document.body.innerText.trim()'), '');
      assert.equal(await evaluate('typeof VFMCore + "/" + typeof VFMFilmix'), 'object/object');
      const parseError = cdp.messages.find(message => /In strict mode code, functions can only be declared/.test(message.text));
      assert(parseError, 'The 0.1.0 JavaScript parser failure was not reproduced');
      assert.match(parseError.url, /\/app\.js$/);
      console.log(`PASS reproduced 0.1.0 blank screen · app.js:${parseError.line} · ${parseError.text}`);
    }

    await open(fixture('only-html'));
    await until('document.querySelector("[data-key=nav-diagnostics]").offsetHeight > 0 && document.getElementById("boot-screen").hasAttribute("hidden")');
    await until('window.VFMStart.events().some(function (entry) { return /Каталог.*Запрос отправляется/.test(entry.text); })');
    await evaluate('document.querySelector("[data-key=nav-diagnostics]").click()');
    await until('/Запрос недоступен|Тайм-аут/.test(document.getElementById("diagnostic-events").textContent)');
    assert(await evaluate('document.getElementById("diagnostic-events").textContent.indexOf("Первый экран отрисован") >= 0'));
    assert(await evaluate('document.querySelector("script[src],link[rel=stylesheet]") === null && document.getElementById("boot-logo").naturalWidth > 0'));
    assert(await evaluate('/location\.href: file:/.test(document.querySelector("#screen .launch-environment").textContent)'));
    assert(await evaluate('/document\.baseURI: file:/.test(document.querySelector("#screen .launch-environment").textContent)'));
    assert.equal(await evaluate('getComputedStyle(document.getElementById("topbar")).display'), 'flex');
    assert(await evaluate('document.querySelector("[data-key=nav-diagnostics]").getBoundingClientRect().right > 0'));
    console.log('PASS only the packaged index.html on disk, inline PNG, CSS, path diagnostics and navigation with real XMLHttpRequest offline');
    console.log(await evaluate('JSON.stringify({Promise:typeof Promise,fetch:typeof fetch,CSSVariables:CSS.supports("color","var(--accent)"),XHR:typeof XMLHttpRequest,DOM:typeof document.querySelector,Flex:getComputedStyle(document.getElementById("topbar")).display,MP4:document.createElement("video").canPlayType("video/mp4")})'));

    const mock = `<script>
      window.XMLHttpRequest = function () {};
      window.testAuth = [];
      window.XMLHttpRequest.prototype.open = function (method, url, async) {
        if (async !== true) { throw new Error('Expected an asynchronous request'); }
        this.method = method;
        this.url = url;
      };
      window.XMLHttpRequest.prototype.setRequestHeader = function () {};
      window.XMLHttpRequest.prototype.send = function (body) {
        var xhr = this;
        window.setTimeout(function () {
          xhr.status = 200;
          if (xhr.url.indexOf('://filmix.gg/') !== -1) {
            xhr.responseText = '<span itemprop="aggregateRating"><meta itemprop="bestRating" content="10"><meta itemprop="worstRating" content="0"><meta itemprop="ratingValue" content="7"><meta itemprop="ratingCount" content="129"></span>';
          } else if (/request-token/.test(xhr.url)) {
            window.testAuth.push('challenge');
            xhr.responseText = '{"token":"fixture-hash"}';
          } else if (xhr.url.slice(-5) === '/auth') {
            window.testAuth.push(body);
            xhr.responseText = '{"accessToken":"fixture-access","refreshToken":"fixture-refresh"}';
          } else { xhr.responseText = JSON.stringify({ status: 'ok', has_next_page: false,
            items: [{ id: 701, title: /search=/.test(xhr.url) ? 'Результат поиска' : 'Проверочный фильм',
              url: 'https://filmix.fm/film/drama/701-example.html', genres: [{ name: 'Драмы' }] }] }); }
          xhr.onload();
        }, 140);
      };
    </script>`;
    await open(fixture('mock-catalog', { change: html => html.replace('<script id="vfm-bootstrap">', mock + '<script id="vfm-bootstrap">') }));
    await until('document.querySelector("[data-key=item-701]").textContent.indexOf("Проверочный фильм") >= 0');
    await until('document.querySelector("[data-key=item-701] .filmix-score").textContent === "Filmix 7/10"');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".tile")).display'), 'inline-block');
    await evaluate('document.querySelector("[data-key=nav-search]").click()');
    await evaluate('document.querySelector("[data-key=search-field]").value="Проверка"; document.querySelector("[data-key=search-submit]").click()');
    await until('document.querySelector("[data-key=item-701]").textContent.indexOf("Результат поиска") >= 0');
    await evaluate('document.querySelector("[data-key=search-submit]").focus(); var back=document.createEvent("Event"); back.initEvent("keydown",true,true); Object.defineProperty(back,"keyCode",{value:461}); document.activeElement.dispatchEvent(back);');
    await until('document.querySelector("[data-key=item-701]").textContent.indexOf("Проверочный фильм") >= 0');
    await evaluate('document.querySelector("[data-key=nav-account]").click()');
    const fieldEnter = (field, value) => `(function(){ var input=document.getElementById(${JSON.stringify(field)}); input.focus(); input.value=${JSON.stringify(value)}; var key=document.createEvent('Event'); key.initEvent('keydown',true,true); Object.defineProperty(key,'keyCode',{value:13}); input.dispatchEvent(key); return input.value; }())`;
    assert.equal(await evaluate(fieldEnter('login', 'fixture-user')), 'fixture-user');
    assert.equal(await evaluate(fieldEnter('password', 'fixture-pass')), 'fixture-pass');
    assert.equal(await evaluate('document.activeElement.getAttribute("data-key")'), 'sign-in');
    assert.equal(await evaluate('window.testAuth.length'), 0);
    await evaluate('document.querySelector("[data-key=sign-in]").click()');
    await until('!!document.querySelector("[data-key=sign-out]")');
    assert.equal(await evaluate('window.testAuth.length'), 2);
    console.log('PASS Filmix rating, search, TV Back and Enter without implicit sign-in in Chromium 38 with mocked XMLHttpRequest');

    const noScript = fixture('no-script', { change: html => html.replace(/<script id="vfm-bootstrap">[\s\S]*?<\/script>/, '') });
    await open(noScript);
    assert.equal(await evaluate('document.querySelector("#boot-screen h1").innerText'), 'VFM');
    assert(await evaluate('document.getElementById("boot-screen").offsetHeight > 0 && document.getElementById("shell").offsetHeight === 0'));
    console.log('PASS static logo and startup screen without any bootstrap script');

    await open(fixture('missing-runtime', { change: html => html.replace(/<script id="vfm-runtime">[\s\S]*?<\/script>/, '') }));
    await until('document.getElementById("boot-status").textContent.indexOf("Интерфейс не запущен") >= 0');
    assert(await evaluate('document.getElementById("boot-screen").offsetHeight > 0'));
    console.log('PASS missing bundled runtime leaves a visible diagnostic');

    await open(fixture('broken-init', { change: html => html.replace(/<script id="vfm-runtime">[\s\S]*?<\/script>/,
      '<script id="vfm-runtime">window.VFMStart.start(function () { throw new TypeError("will-not-be-logged"); });</script>') }));
    await until('/JavaScript · TypeError · index\\.html/.test(document.getElementById("boot-events").textContent)');
    assert(!await evaluate('document.getElementById("boot-events").textContent.indexOf("will-not-be-logged") >= 0'));
    console.log('PASS startup exception remains visible and redacts the exception payload');

    await open(fixture('missing-css', { change: html => html.replace(/<style id="vfm-style">[\s\S]*?<\/style>/, '') }));
    await until('document.querySelector("[data-key=nav-diagnostics]").offsetHeight > 0 && document.getElementById("boot-events").textContent.indexOf("Встроенные стили не применились") >= 0');
    assert(await evaluate('document.getElementById("boot-screen").offsetHeight > 0'));
    console.log('PASS missing bundled styles leave static diagnostics and usable navigation');
  } finally { cdp.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
