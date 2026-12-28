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
      window.testPages = [];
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
            xhr.responseText = '<span id="ratig-layer-701" itemprop="aggregateRating"><span class="rateinf ratePos">358</span><span class="rateinf rateNeg">180</span></span>';
          } else if (/request-token/.test(xhr.url)) {
            window.testAuth.push('challenge');
            xhr.responseText = '{"token":"fixture-hash"}';
          } else if (xhr.url.slice(-5) === '/auth') {
            window.testAuth.push(body);
            xhr.responseText = '{"accessToken":"fixture-access","refreshToken":"fixture-refresh"}';
          } else if (xhr.url.indexOf('/refresh?') !== -1) {
            window.testAuth.push('refresh');
            xhr.responseText = '{"accessToken":"fixture-access-new","refreshToken":"fixture-refresh-rotated"}';
          } else if (/video-links$/.test(xhr.url)) { xhr.responseText = '[]'; }
          else {
            var search = /search=/.test(xhr.url);
            var second = /page=2/.test(xhr.url);
            var first = second ? 718 : 701;
            var items = [];
            window.testPages.push(second ? 2 : 1);
            for (var offset = 0; offset < (search ? 1 : 18); offset += 1) {
              items.push({ id: first + offset, title: search ? 'Результат поиска' : 'Проверочный фильм',
                url: 'https://filmix.fm/film/drama/' + (first + offset) + '-example.html', genres: [{ id: 1, name: 'Драмы' }] });
            }
            xhr.responseText = JSON.stringify({ status: 'ok', has_next_page: !search && !second, items: items });
          }
          xhr.onload();
        }, 140);
      };
    </script>`;
    const mockDirectory = fixture('mock-catalog', { change: html => html.replace('<script id="vfm-bootstrap">', mock + '<script id="vfm-bootstrap">') });
    await open(mockDirectory);
    await until('document.querySelector("[data-key=item-701]").textContent.indexOf("Проверочный фильм") >= 0');
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".tile")).display'), 'inline-block');
    const send = key => `(function () { var event=document.createEvent("Event"); event.initEvent("keydown",true,true); Object.defineProperty(event,"keyCode",{value:${key}}); document.activeElement.dispatchEvent(event); }())`;
    await evaluate('document.querySelector("[data-key=item-701]").focus()');
    await evaluate(send(39));
    assert.equal(await evaluate('document.activeElement.getAttribute("data-key")'), 'item-702');
    for (let step = 0; step < 3; step += 1) await evaluate(send(40));
    await until('document.querySelectorAll(".tile").length === 35');
    assert(await evaluate('document.getElementById("shell").scrollTop > 0 && document.activeElement.getBoundingClientRect().bottom <= window.innerHeight'));
    assert(await evaluate('(function(){var b=document.getElementById("topbar").getBoundingClientRect();var s=document.getElementById("shell").getBoundingClientRect();return b.top===0 && Math.abs(s.top-b.bottom)<=1 && document.activeElement.getBoundingClientRect().top>=b.bottom;}())'));
    assert.equal(await evaluate('window.testPages.join(",")'), '1,2');
    assert.equal(await evaluate('document.querySelectorAll("[data-key=item-718]").length'), 1);
    const beforeDetails = await evaluate('document.activeElement.getAttribute("data-key")');
    await evaluate('document.activeElement.click()');
    await until('document.querySelector(".filmix-votes").textContent.indexOf("Лайки: 358") >= 0');
    await evaluate(send(461));
    assert.equal(await evaluate('document.activeElement.getAttribute("data-key")'), beforeDetails);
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
    await cdp.send('Page.reload');
    await until('window.testAuth[0] === "refresh" && /fixture-refresh-rotated/.test(localStorage.getItem("vfm.session"))');
    await evaluate('document.querySelector("[data-key=nav-account]").click(); document.querySelector("[data-key=sign-out]").click()');
    assert.equal(await evaluate('localStorage.getItem("vfm.session")'), null);
    console.log('PASS Filmix votes, remote scroll, appended page, search, TV Back, Enter and restored session in Chromium 38 with mocked XMLHttpRequest');

    const bridge = `<script>
      window.PalmServiceBridge = function () {};
      window.PalmServiceBridge.prototype.call = function (route, raw) {
        var method = route.split('/').pop();
        var bridge = this;
        var reply = { returnValue:true, ok:true, active:true, remembered:true };
        function card(id, year, score) {
          return '<article class="shortstory" data-id="' + id + '"><h2 class="name"><a href="https://filmix.gg/film/triller/' + id + '-fixture.html">Карточка ' + id + '</a></h2><span class="item year">' + year + '</span><span class="like"><span class="count">+' + score + '</span><span class="ratePos">400</span><span class="rateNeg">100</span></span></article>';
        }
        if (method === 'profile') { reply.profile = { name:'old_engine_login', plan:'free' }; }
        if (method === 'videos') { reply.tracks = [{season:0,episode:0,voice:'Дубляж',sources:[{quality:480,url:'https://media.example/test.mp4'}]}]; }
        if (method === 'facets') { reply.choices = { countries:[{id:'2',name:'США'}], translation:[{id:'1',name:'Дублированный'}] }; }
        if (method === 'catalog') {
          window.legacyCatalogue = JSON.parse(raw);
          reply = { returnValue:true, ok:true, cards:card(501,2024,300)+card(502,2024,250)+card(503,2025,350), navigation:'' };
          if (window.legacyCatalogue.collection === 'popular') {
            reply.cards = '<article class="shortstory pl" data-pl-id="40"><h3 class="name"><a href="/playlist/40-fixture">Подборка Filmix</a></h3><div class="count">14 видео</div></article>';
          }
          if (window.legacyCatalogue.collection === 'films' && window.legacyCatalogue.page === 1) {
            reply.navigation = '<div class="navigation"><a href="/top250/page/2/">2</a></div>';
          }
        }
        if (method === 'trace') {
          reply = { returnValue:true, ok:true, entries:[{ at:Date.now(), ms:65, method:'POST', url:'https://filmix.gg/engine/ajax/user_auth.php', status:200,
            request:'login_password=[скрыто]', response:'AUTHORIZED' }] };
        }
        window.setTimeout(function () { if (bridge.onservicecallback) { bridge.onservicecallback(JSON.stringify(reply)); } }, 20);
      };
    </script>`;
    const nativeFixture = fixture('native-bridge', { change: html => html.replace('<script id="vfm-bootstrap">', bridge + '<script id="vfm-bootstrap">') });
    await open(nativeFixture);
    await until('document.querySelector("[data-key=nav-account]").textContent.indexOf("old_engine_login · Free") !== -1');
    await evaluate('document.querySelector("[data-key=nav-account]").click(); document.querySelector("[data-key=theme]").focus()');
    assert.equal(await evaluate('document.documentElement.getAttribute("data-theme")'), 'dark');
    await evaluate(send(13)); await evaluate(send(40)); await evaluate(send(13));
    assert.equal(await evaluate('document.documentElement.getAttribute("data-theme")'), 'light');
    assert.equal(await evaluate('getComputedStyle(document.getElementById("shell")).backgroundColor'), 'rgb(232, 234, 237)');
    assert.equal(await evaluate('getComputedStyle(document.getElementById("topbar")).backgroundColor'), 'rgb(41, 44, 51)');
    assert.equal(await evaluate('JSON.parse(localStorage.getItem("vfm.theme"))'), 'light');
    await cdp.send('Page.reload');
    await until('document.documentElement.getAttribute("data-theme")==="light" && !!document.querySelector("[data-key=nav-account]")');
    await evaluate('document.querySelector("[data-key=nav-account]").click();document.querySelector("[data-key=theme]").focus()');
    await evaluate(send(13)); await evaluate(send(38)); await evaluate(send(13));
    assert.equal(await evaluate('document.documentElement.getAttribute("data-theme")'), 'dark');
    assert.equal(await evaluate('getComputedStyle(document.getElementById("shell")).backgroundColor'), 'rgb(16, 17, 20)');
    await evaluate('document.querySelector("[data-key=nav-catalog]").click()');
    console.log('PASS persisted daylight theme, remote selection and restored dark palette in Chromium 38');
    await evaluate('document.querySelector("[data-key=cat-s0]").click(); document.querySelector("[data-key=filters]").click();');
    await until('document.querySelector("[data-key=filter-country]").options.length > 1');
    await evaluate('document.querySelector("[data-key=score-above]").focus()');
    await evaluate(send(39));
    assert.equal(await evaluate('document.activeElement.getAttribute("data-key")'), 'filter-country');
    await evaluate(send(13));
    assert(await evaluate('!!document.querySelector(".choice-panel")'));
    await evaluate(send(40));
    await evaluate(send(461));
    assert(await evaluate('!document.querySelector(".choice-panel") && document.activeElement.getAttribute("data-key") === "filter-country" && document.activeElement.value === ""'));
    console.log('PASS remote Back closes a dropdown and restores its field in Chromium 38');
    await evaluate('document.querySelector("[data-key=release-year]").value="2024"; document.querySelector("[data-key=score-above]").value="250"; document.querySelector("[data-key=apply-filters]").click();');
    await until('document.querySelectorAll(".tile").length === 1 && !!document.querySelector("[data-key=item-501] .rating-badge")');
    assert(await evaluate('window.legacyCatalogue.yearFrom === 2024 && window.legacyCatalogue.yearTo === 2024 && window.legacyCatalogue.sort === "rating-desc"'));
    await evaluate('document.querySelector("[data-key=item-501]").click()');
    await until('!!document.querySelector("[data-key=watch] .playback-icon")');
    const buttonStyle=await evaluate('(function(){var n=document.querySelector("[data-key=watch]");var r=n.getBoundingClientRect();var row=n.parentNode.getBoundingClientRect();return {left:r.left,rowLeft:row.left,width:r.width,rowWidth:row.width,color:getComputedStyle(n).backgroundColor,fill:n.querySelector("svg path").getAttribute("fill"),viewport:window.innerWidth};}())');
    console.log('Legacy playback geometry',buttonStyle);
    assert(Math.abs(buttonStyle.left-buttonStyle.rowLeft)<1 && buttonStyle.width===(buttonStyle.viewport>900?300:Math.min(215,buttonStyle.rowWidth)) && buttonStyle.width<buttonStyle.rowWidth && buttonStyle.color==="rgb(242, 103, 57)" && buttonStyle.fill==="currentColor");
    await until('!document.querySelector("[data-key=watch]").disabled');
    await evaluate('document.querySelector("[data-key=watch]").focus()');
    const focusStyle=await evaluate('(function(){var n=document.activeElement;var c=getComputedStyle(n);return {key:n.getAttribute("data-key"),color:c.outlineColor,style:c.outlineStyle,width:c.outlineWidth};}())');
    assert.equal(focusStyle.key,'watch');
    // A minimized Chromium 38 window can keep activeElement but suppress :focus.
    if (await evaluate('document.hasFocus()')) {
      assert.equal(focusStyle.color,'rgb(242, 103, 57)');
      assert.equal(focusStyle.style,'solid');
    } else {
      assert(await evaluate('(function(){var rules=document.getElementById("vfm-style").sheet.cssRules;for(var i=0;i<rules.length;i++){var r=rules[i];if(r.selectorText && r.selectorText.indexOf("button:focus")>=0 && r.style.outlineColor==="rgb(242, 103, 57)" && r.style.outlineStyle==="solid")return true;}return false;}())'));
    }
    await evaluate(send(461));
    console.log('PASS fixed left playback action, SVG icon and exact Filmix focus color in Chromium 38');
    await evaluate('document.querySelector("[data-key=nav-diagnostics]").click(); document.querySelector("[data-key=open-trace]").click();');
    await until('document.querySelector(".trace-details").textContent.indexOf("AUTHORIZED") !== -1');
    assert(await evaluate('/HTTP 200[\\s\\S]*POST https:\\/\\/filmix\\.gg[\\s\\S]*login_password=\\[скрыто\\]/.test(document.querySelector(".trace-details").textContent)'));
    console.log('PASS login and plan, year plus strict rating threshold, and sanitized request log in Chromium 38 with a mocked native service');
    await evaluate('document.querySelector("[data-key=nav-catalog]").click(); document.querySelector("[data-key=collections]").click();');
    await until('!!document.querySelector("[data-key=playlist-40]")');
    await evaluate('document.querySelector("[data-key=playlist-40]").focus(); document.activeElement.click()');
    await until('!!document.querySelector("[data-key=item-501]") && window.legacyCatalogue.playlist === "/playlist/40-fixture"');
    await evaluate(send(461));
    assert.equal(await evaluate('document.activeElement.getAttribute("data-key")'), 'playlist-40');
    await evaluate('document.querySelector("[data-key=collection-films]").click()');
    await until('!!document.querySelector("[data-key=collection-next]")');
    await evaluate('document.querySelector("[data-key=collection-next]").click()');
    await until('!!document.querySelector("[data-key=collection-previous]") && window.legacyCatalogue.page === 2');
    console.log('PASS collection list, film cards, ranked pages and focus restoration in Chromium 38 with a mocked native service');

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
