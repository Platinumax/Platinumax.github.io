const test = require('node:test');
const assert = require('node:assert/strict');
const filmix = require('../app/filmix');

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
