const test = require('node:test');
const assert = require('node:assert/strict');
const filmix = require('../app/filmix');

test('429 respects both Retry-After formats and backs off when CORS hides the header', t => {
  const sent = network(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 });
  const load = filmix.createMetadata(() => {});
  for (let id = 1; id <= 5; id++) load('https://filmix.gg/film/' + id + '.html', () => {}, false, id);
  function limit(index, header, delay) {
    sent[index].getResponseHeader = key => key === 'Retry-After' ? header : null;
    sent[index].reply(429, '');
    t.mock.timers.tick(delay - 1);
    assert.equal(sent.length, index + 1);
    t.mock.timers.tick(1);
    assert.equal(sent.length, index + 2);
  }
  limit(0, '75', 75000);
  limit(1, null, 90000);
  limit(2, new Date(Date.now() + 210000).toUTCString(), 210000);
  limit(3, 'invalid', 300000);
});

function network(t) {
  const sent = [];
  global.XMLHttpRequest = class {
    open(method, url) { this.url = url; }
    setRequestHeader() {}
    send() { sent.push(this); }
    reply(status, responseText) {
      Object.assign(this, { status, responseText });
      this.onload();
    }
  };
  t.after(() => { delete global.XMLHttpRequest; });
  return sent;
}

test('authenticated Filmix profile uses observed plan flags and logout accepts an empty HTTP 204', t => {
  const sent = network(t);
  let session = null;
  const store = {
    get: () => session,
    set: (key, value) => { session = value; return true; },
    remove: () => { session = null; return true; }
  };
  const events = [];
  const api = filmix.create(filmix.transport, store, (...event) => events.push(event));
  api.signIn('local-name', 'fixture-password', error => assert.equal(error, null));
  sent[0].reply(200, '{"token":"test-hash"}');
  sent[1].reply(200, '{"accessToken":"sample-access","refreshToken":"sample-refresh","is_pro":false,"is_pro_plus":true}');
  assert.deepEqual(api.profile(), { name: 'local-name', subscription: 'Подписка PRO+', plan: 'pro_plus' });
  api.refresh(error => assert.ifError(error));
  sent[2].reply(200, '{"accessToken":"renewed-access"}');
  assert.equal(api.profile().subscription, 'Подписка PRO+');
  api.logout();
  assert.equal(session, null);
  assert.equal(api.account(), 'guest');
  assert.match(sent[3].url, /\/api-fx\/user\/logout$/);
  sent[3].reply(204, '');
  assert.match(JSON.stringify(events), /HTTP 204/);
  assert.doesNotMatch(JSON.stringify(events), /fixture-password|renewed-access|test-hash/);
});

test('scroll, slow requests, shared ID, expiry and stale votes on failure', t => {
  const sent = network(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const load = filmix.createMetadata(() => {});
  const request = id => load('https://filmix.gg/film/' + id + '.html', () => {}, false, id);
  request(1);
  request(1);
  request(2);
  load.visible([1, 3]);
  assert.equal(load.due(2), true);
  assert.equal(sent.length, 1);
  sent[0].reply(200, '<span id="ratig-layer-1" itemprop="aggregateRating"><span class="rateinf ratePos">9</span><span class="rateinf rateNeg">0</span></span>');
  const expected = { likes: 9, dislikes: 0 };
  assert.deepEqual(load.peek(1).votes, expected);
  load.visible([]);
  now += 299999;
  t.mock.timers.tick(400);
  load.visible([1]);
  load('https://filmix.gg/film/new.html', () => {}, true, 1);
  assert.equal(sent.length, 1);
  now++;
  assert(load.due(1));
  request(1);
  assert.deepEqual(load.peek(1).votes, expected);
  sent[1].reply(503, '');
  assert.deepEqual(load.peek(1).votes, expected);
  assert(!load.due(1));
  now += 60000;
  request(1);
  sent[2].reply(200, 'no counters');
  assert.deepEqual(load.peek(1).votes, expected);
});

test('legacy challenge URL and sanitized auth diagnostics', t => {
  const sent = network(t);
  const api = filmix.create(filmix.transport, { get: () => null }, () => {});
  api.signIn('mock-user', 'mock-password', () => {});
  assert(sent[0].url.endsWith('/request-token'));
  sent[0].reply(200, '{"token":"mock-value"}');
  sent[1].reply(400, '{"message":"mock-reflected"}');
  assert.match(api.diagnostic(), /POST auth HTTP 400.*JSON/);
  assert.doesNotMatch(api.diagnostic(), /mock/);
});

test('challenge and auth expose only small numeric error codes, retry starts a new GET', t => {
  const sent = network(t);
  const api = filmix.create(filmix.transport, { get: () => null }, () => {});
  const login = () => api.signIn('fixture', 'fixture', () => {});
  login();
  sent[0].reply(400, '{"error_code":0,"message":"fixture"}');
  assert.match(api.diagnostic(), /GET request-token HTTP 400.*error_code=0/);
  assert(!api.diagnostic().includes('fixture'));
  login();
  assert(sent[1].url.endsWith('/request-token'));
  sent[1].reply(200, '{"token":"fixture"}');
  sent[2].reply(400, '{"error_code":"fixture","message":"fixture"}');
  assert.match(api.diagnostic(), /POST auth HTTP 400/);
  assert(!api.diagnostic().includes('fixture'));
});

test('continuous scroll, cancellation, delayed paint, rebuild and cold cache', t => {
  const sent = network(t);
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1000});
  let raw, scroll;
  const storage = {get: () => raw && JSON.parse(raw), set: (_, v) => { raw = JSON.stringify(v); }};
  const create = () => filmix.createMetadata(() => {}, storage);
  const bounds = () => ({top: 0, bottom: 100});
  const tile = id => ({voteId: id, voteUrl: 'https://filmix.gg/film/' + id + '.html',
    getBoundingClientRect: bounds, querySelector() { return this.badge; }});
  let tiles = [tile(1), tile(2)];
  const ctx = {window: {setTimeout, clearTimeout}, document: {hidden: false}, loadMetadata: create(), api: {},
    shell: {getBoundingClientRect: bounds, addEventListener: (_, fn) => { scroll = fn; }},
    screen: {querySelectorAll: () => tiles},
    el(tag, cls, value, parent) {
      if (tag === 'div') return parent.badge = {};
      return parent[cls] = {value};
    }};
  const src = require('node:fs').readFileSync(require.resolve('../app/app.js'), 'utf8');
  require('node:vm').runInNewContext(src.slice(src.indexOf('var voteScan = null;'), src.indexOf('function renderTiles')), ctx);
  const move = () => { for (let i = 0; i < 4; i++) { scroll(); t.mock.timers.tick(30); } };
  move();
  assert.equal(sent.length, 1);
  let cancelled = false;
  ctx.loadMetadata(tiles[1].voteUrl, page => { cancelled = page === null; }, false, 2);
  tiles = [tile(3)];
  move();
  assert(cancelled);
  move();
  move();
  move();
  assert(sent[1].url.endsWith('/3.html'));
  sent[1].reply(200, '<span id="ratig-layer-3" itemprop="aggregateRating"><span class="rateinf ratePos">9</span><span class="rateinf rateNeg">0</span></span>');
  assert.equal(tiles[0].badge.likes.value, '▲ 9');
  for (let i = 0; i < 3; i++) {
    tiles = [tile(3)];
    move();
    assert.equal(tiles[0].badge.dislikes.value, '▼ 0');
  }
  const cold = create();
  assert.equal(cold.peek(3).votes.likes, 9);
  assert(!cold.due(3));
  assert.equal(sent.length, 2);
  t.mock.timers.tick(300000);
  assert(cold.due(3));
  assert.equal(cold.peek(3).votes.likes, 9);
});
