const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const acorn = require('acorn');
const core = require('../app/core');
const filmix = require('../app/filmix');

const movie = {
  id: 7, title: 'Пример', original_name: 'Example', year: 2026,
  genres: [{ id: 1, name: 'Драмы', alt_name: 'drama' }],
  url: 'https://filmix.fm/film/drama/7-example.html', poster: 'https://cdn.example.test/poster.png'
};
const file = quality => ({ quality, url: `https://example.test/example-${quality}.m3u8`, proPlus: quality > 720 });

test('runtime scripts parse as ES5 without strict-mode block declarations rejected by Chromium 38', () => {
  const runtime = ['core.js', 'filmix.js', 'app.js'].map(name => [name, readFileSync(path.resolve(__dirname, '../app', name), 'utf8')]);
  const entry = readFileSync(path.resolve(__dirname, '../app/index.html'), 'utf8');
  runtime.push(['index.html', /<script id="vfm-bootstrap">([\s\S]*?)<\/script>/.exec(entry)[1]]);
  for (const [name, source] of runtime) {
    const ast = acorn.parse(source, { ecmaVersion: 5, sourceType: 'script', locations: true });
    checkDeclarations(ast, null, null, name);
    assert.doesNotMatch(source, /\b(?:fetch|Promise|URLSearchParams|IntersectionObserver|Object\.assign|Array\.from)\s*\(/);
  }
});

function checkDeclarations(node, parent, grandparent, file) {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'FunctionDeclaration') {
    const allowed = parent.type === 'Program' || (parent.type === 'BlockStatement' && grandparent &&
      /^(FunctionDeclaration|FunctionExpression)$/.test(grandparent.type) && grandparent.body === parent);
    assert(allowed, `${file}:${node.loc.start.line} has a function declaration inside a control-flow block`);
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) child.forEach(value => checkDeclarations(value, node, parent, file));
    else checkDeclarations(child, node, parent, file);
  }
}

test('Filmix TV record uses current field names, genre shape and canonical synopsis path', () => {
  assert.deepEqual(core.card(movie), { id: 7, title: 'Пример', original: 'Example', year: 2026, section: 's0',
    series: false, poster: movie.poster, page: 'https://filmix.gg/film/drama/7-example.html', description: '', genres: ['Драмы'] });
  assert.equal(core.card({ ...movie, url: 'https://evil.test/seria/a/7-example.html' }).page, '');
  assert.equal(core.card({ id: 'hello', title: 'Unknown' }), null);
  assert.equal(filmix.synopsisText('<div class="full-story">Драма &amp; <b>история</b></div>'), 'Драма & история');
  assert.equal(filmix.synopsisText('<meta name="description" content="Other">'), '');
});

test('uses the Filmix rating exclusively from the public AggregateRating block', () => {
  const metadata = (score, count) => `<span itemprop="aggregateRating" itemscope itemtype="https://schema.org/AggregateRating">
    <meta itemprop="bestRating" content="10"><meta itemprop="worstRating" content="0">
    <meta itemprop="ratingValue" content="${score}"><meta itemprop="ratingCount" content="${count}">
    <span class="rateinf ratePos">90</span></span>`;
  const unrelated = '<span class="kinopoisk">7.403</span><meta itemprop="ratingValue" content="9">';
  assert.equal(filmix.ratingValue(unrelated + metadata(7, 129)), 7);
  assert.equal(filmix.ratingValue(metadata('7,4', 3)), 7.4);
  assert.equal(filmix.ratingValue(metadata(0, 6)), 0);
  assert.equal(filmix.ratingValue(metadata(0, 0)), null);
  assert.equal(filmix.ratingValue(metadata(12, 63)), null);
  assert.equal(filmix.ratingValue(unrelated), null);
  assert.equal(filmix.ratingValue('<span itemprop="aggregateRating"></span>' + unrelated), null);
});

test('auth waits for one active sign-in before sending another request', () => {
  const pending = [];
  const seen = [];
  const api = filmix.create((spec, done) => {
    seen.push(JSON.parse(JSON.stringify(spec)));
    pending.push(done);
  }, core.makeStorage(null), () => {});
  const results = [];
  const finish = error => results.push(error ? error.code : 'success');
  api.signIn('mock-user', 'mock-pass', finish);
  api.signIn('mock-user', 'mock-pass', finish);
  assert.deepEqual(seen.map(item => item.path), ['/request-token']);
  assert.deepEqual(results, ['busy']);
  pending.shift()(null, { token: 'test-hash' });
  api.signIn('mock-user', 'mock-pass', finish);
  assert.deepEqual(seen.map(item => item.path), ['/request-token', '/auth']);
  assert.equal(JSON.parse(seen[1].body).user_passw, 'mock-pass');
  pending.shift()(null, { accessToken: 'test-access', refreshToken: 'test-refresh' });
  assert.deepEqual(results, ['busy', 'busy', 'success']);
});

test('filters unverified premium quality, duplicates and insecure or executable media URLs', () => {
  const files = [file(1080), file(720), file(480), file(480), { quality: 720, url: 'http://example.test/x.mp4' },
    { quality: 720, url: 'javascript:alert(1)' }, { quality: 360, url: 'https://example.test@evil.test/x.mp4' }];
  assert.deepEqual(core.mediaOptions(files).map(x => x.quality), [720, 480]);
});

test('normalizes the movie array and serial voice / season / episode maps', () => {
  assert.equal(core.tracks([{ voiceover: 'Дубляж', files: [file(480)] }], false)[0].voice, 'Дубляж');
  const season = { season: 1, episodes: { e2: { episode: 2, files: [file(480)] }, e1: { episode: 1, files: [file(720)] } } };
  assert.deepEqual(core.tracks({ Оригинал: { 'season-1': season } }, false).map(x => [x.season, x.episode, x.voice]),
    [[1, 1, 'Оригинал'], [1, 2, 'Оригинал']]);
  assert.deepEqual(core.tracks({ error: 'unavailable' }, false), []);
});

test('remote direction, bounded per-episode history and failed storage', () => {
  const point = (x, y) => ({ x, y, left: x - 20, right: x + 20, top: y - 20, bottom: y + 20 });
  const origin = point(50, 50);
  const right = point(190, 50);
  const below = point(52, 130);
  assert.equal(core.selectDirection(origin, [below, right], 39), right);
  assert.equal(core.selectDirection(origin, [right, below], 40), below);
  assert.equal(core.selectDirection(origin, [right, below], 38), null);
  const records = Array.from({ length: 61 }, (_, i) => ({ key: `7/1/${i}` }));
  const latest = { key: core.idFor(movie, { season: 1, episode: 2 }), position: 19 };
  const next = core.historyUpdate(records, latest);
  assert.equal(next.length, 60);
  assert.equal(next[0], latest);
  assert.equal(next.filter(x => x.key === latest.key).length, 1);
  assert.equal(core.makeStorage(null).get('history', 'fallback'), 'fallback');
  assert.equal(core.makeStorage(null).set('history', []), false);
});

test('catalog request, account login, token refresh, signed request and logout with mock HTTP', async () => {
  const data = new Map();
  const storage = core.makeStorage({ getItem: key => data.get(key) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) });
  const seen = [];
  const logs = [];
  function transport(spec, done) {
    seen.push(JSON.parse(JSON.stringify(spec)));
    if (spec.path.startsWith('/list')) return done(null, { status: 'ok', items: [movie], has_next_page: true });
    if (spec.path === '/request-token') return done(null, { token: 'test-client-hash' });
    if (spec.path === '/auth') return done(null, { accessToken: 'test-access', refreshToken: 'test-refresh' });
    if (spec.path.startsWith('/refresh?')) return done(null, { accessToken: 'test-access-new', refreshToken: 'test-refresh-new' });
    return done(null, [{ voiceover: 'Основная', files: [file(1080), file(480)] }]);
  }
  const run = operation => new Promise((resolve, reject) => operation((error, result) => error ? reject(error) : resolve(result)));
  const api = filmix.create(transport, storage, (...args) => logs.push(args));
  const listing = await run(done => api.catalog('Солярис & Co', 2, done));
  assert.equal(listing.items[0].id, 7);
  assert.equal(listing.next, true);
  assert.equal(seen[0].path, '/list?limit=18&page=2&search=' + encodeURIComponent('Солярис & Co'));
  await run(done => api.signIn('mock-user', 'never-save-this', done));
  assert.deepEqual(JSON.parse(seen[2].body), { user_name: 'mock-user', user_passw: 'never-save-this', session: true });
  assert.equal(api.account(), 'active');
  assert(!JSON.stringify([...data]).includes('never-save-this'));
  assert(!JSON.stringify([...data]).includes('test-access'));
  const reopened = filmix.create(transport, storage, (...args) => logs.push(args));
  const tracks = await run(done => reopened.videos(7, done));
  assert.equal(tracks[0].sources[0].quality, 480);
  assert.equal(seen.at(-1).headers.Authorization, 'Bearer test-access-new');
  assert.equal(reopened.account(), 'active');
  reopened.signOut();
  assert.equal(data.size, 0);
  assert.equal((await run(done => reopened.videos(7, done)))[0].sources[0].quality, 480);
  assert(!JSON.stringify(logs).includes('test-refresh'));
});

test('malformed catalog, offline timeout and bad credentials are distinguishable', async () => {
  const api = filmix.create((spec, done) => {
    if (spec.path.includes('search=')) done({ code: 'timeout' });
    else done(null, { status: 'ok' });
  }, core.makeStorage(null), () => {});
  assert.equal(await new Promise(resolve => api.catalog('', 1, e => resolve(e.code))), 'response');
  assert.equal(await new Promise(resolve => api.catalog('network', 1, e => resolve(e.code))), 'timeout');
  assert.equal(await new Promise(resolve => api.signIn('', '', e => resolve(e.code))), 'credentials');
});
