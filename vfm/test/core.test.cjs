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
    series: false, poster: movie.poster, page: 'https://filmix.gg/film/drama/7-example.html', description: '', genres: ['Драмы'],
    genreOptions: [{ id: 1, label: 'Драмы' }] });
  assert.equal(core.card({ ...movie, url: 'https://evil.test/seria/a/7-example.html' }).page, '');
  assert.equal(core.card({ id: 'hello', title: 'Unknown' }), null);
  assert.equal(filmix.synopsisText('<div class="full-story">Драма &amp; <b>история</b></div>'), 'Драма & история');
  assert.equal(filmix.synopsisText('<meta name="description" content="Other">'), '');
});

test('reads separate public Filmix vote counters, including zero, and ignores external ratings', () => {
  const markup = '<span id="ratig-layer-186767" itemprop="aggregateRating">' +
    '<meta itemprop="ratingValue" content="7"><span class="rateinf ratePos">358</span>' +
    '<i title="Плохо" class="negative"></i><span class="rateinf rateNeg">180</span></span>';
  assert.deepEqual(filmix.votes(markup), { likes: 358, dislikes: 180 });
  assert.deepEqual(filmix.votes(markup.replace('358', '0')), { likes: 0, dislikes: 180 });
  assert.equal(filmix.votes(markup.replace('358', '-1')), null);
  assert.equal(filmix.votes(markup.replace('ratig-layer-186767', 'kinopoisk')), null);
  assert.equal(filmix.votes('<span id="ratig-layer-4" itemprop="aggregateRating"></span>' + markup.replace(/<span [^>]+>/, '')), null);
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
  assert.equal(core.selectDirection(origin, [point(90, 100)], 39), null);
  const nearbyRow = point(155, 110);
  assert.equal(core.selectDirection(origin, [point(51, 260), nearbyRow], 40), nearbyRow);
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

test('verified catalog filters combine, while unknown values are dropped', () => {
  const routes = [];
  const api = filmix.create((spec, done) => {
    routes.push(spec.path);
    done(null, { status: 'ok', items: [], has_next_page: false });
  }, core.makeStorage(null), () => {});
  api.catalog('', 3, () => {}, { category: 's0', genre: 8, sort: 'year' });
  api.catalog('', 1, () => {}, { category: '0&extra', genre: '1&extra', sort: 'unknown' });
  assert.deepEqual(routes, ['/list?limit=18&page=3&category=0&genre=8&sort=year', '/list?limit=18&page=1']);
});

test('restoration preserves tokens on transient errors, serializes concurrent refresh and clears rejected sessions', () => {
  const records = new Map();
  const storage = core.makeStorage({ getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value), removeItem: key => records.delete(key) });
  storage.set('session', { hash: 'mock-hash', refreshToken: 'mock-initial' });
  const pending = [];
  const outcomes = [];
  const api = filmix.create((spec, done) => pending.push({ spec, done }), storage, () => {});
  const outcome = error => outcomes.push(error && (error.status || error.code));
  api.refresh(outcome);
  api.refresh(outcome);
  assert.equal(api.account(), 'restoring');
  assert.equal(pending.length, 1);
  pending.shift().done({ code: 'http', status: 503 });
  assert.deepEqual(outcomes, [503, 503]);
  assert.equal(storage.get('session').refreshToken, 'mock-initial');
  api.refresh(outcome);
  pending.shift().done(null, { accessToken: 'mock-access' });
  assert.equal(api.account(), 'active');
  assert.equal(storage.get('session').refreshToken, 'mock-initial');
  api.refresh(outcome);
  pending.shift().done({ code: 'http', status: 401 });
  assert.equal(api.account(), 'guest');
  assert.equal(storage.get('session', null), null);
  assert.equal(outcomes.at(-1), 401);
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

test('logout invalidates pending refresh and permits new sign-ins after network and server errors', () => {
  const pending = [];
  const api = filmix.create((spec, done) => pending.push(done), core.makeStorage(null), () => {});
  const results = [];
  function start() {
    api.signIn('fixture', 'fixture-password', error => results.push(error ? error.code : 'ok'));
    pending.shift()(null, { token: 'challenge-' + results.length });
  }
  const success = { accessToken: 'fixture-access', refreshToken: 'fixture-refresh', subscription: { active: false } };
  start();
  pending.shift()(null, success);
  assert.equal(api.profile().subscription, 'Подписка неактивна');
  api.refresh(error => assert.equal(error.code, 'cancelled'));
  const stale = pending.shift();
  api.signOut();
  start();
  pending.shift()({ code: 'network' });
  start();
  pending.shift()({ code: 'http', status: 500 });
  start();
  pending.shift()(null, { accessToken: 'another-access', refreshToken: 'another-refresh' });
  stale(null, success);
  assert.equal(api.profile().subscription, 'Подписка не уточнена');
  assert.equal(api.account(), 'active');
  api.signOut();
  start();
  pending.shift()(null, success);
  assert.deepEqual(results, ['ok', 'network', 'http', 'ok', 'ok']);
});


test('film detail extracts real genres and explicit world premiere, not update date', () => {
  const { detailMetadata } = require('../app/filmix');
  const html = '<time class="date" datetime="2026-12-16T00:00:00+02:00">16 дек 2026</time>' +
    '<div class="item category"><span class="label">Жанр:</span> <span class="item-content">' +
    '<span><a itemprop="genre" href="/film/drama/">Драмы</a>,&nbsp;</span>' +
    '<span><a itemprop="genre" href="/film/fantastiks/">Фантастика</a></span></span></div>' +
    '<div class="item category"><span class="label">Показ Мир:</span> <span class="item-content">15 декабря 2026</span></div>';
  assert.deepEqual(detailMetadata(html), {genres: ['Драмы','Фантастика'], premiere: '15 декабря 2026', facts: []});
  assert.deepEqual(detailMetadata('<time class="date">16 дек 2026</time>'), {genres: [], premiere: '', facts: []});
  assert.deepEqual(detailMetadata(html.replace('15 декабря 2026','2026')), {genres: ['Драмы','Фантастика'], premiere: '', facts: []});
  assert.deepEqual(detailMetadata(html.replace('Жанр:', 'Страна:')).genres, []);
  const sheet = html.replace('15 декабря 2026','02 октября 2026') +
    '<div class="item category"><span class="label">В ролях:</span> <span class="item-content"><span>Деннис Куэйд,</span>&nbsp; <span><a href="/actor/test">Жан Рено</a></span></span></div>' +
    '<div class="item durarion"><span class="label">Время:</span><span class="item-content">98 мин.</span></div>' +
    '<div class="item category"><span class="label">MPAA:</span><span class="item-content">18+</span></div>';
  assert.equal(detailMetadata(sheet).premiere,'02 октября 2026');
  assert.deepEqual(detailMetadata(sheet).facts, [
    {label:'В ролях',value:'Деннис Куэйд, Жан Рено'},
    {label:'Продолжительность',value:'98 мин.'}, {label:'Возрастной рейтинг (MPAA)',value:'18+'}
  ]);
});


test('quality cap ranks Ultra+ separately, chooses nearest lower and never silently escalates',()=>{
  const q=[2160,1440,'1080-ultra',1080,720,480];
  assert.equal(core.preferredQuality(q,1080),1080);
  assert.equal(core.preferredQuality(q,'1080-ultra'),'1080-ultra');
  assert.equal(core.preferredQuality([720,1080],'1080-ultra'),1080);
  assert.equal(core.preferredQuality(q,2160),2160);
  assert.equal(core.preferredQuality(q,1440),1440);
  assert.equal(core.preferredQuality([2160,1440],1080),undefined);
  assert.equal(core.preferredQuality([360,240],1080),360);
  assert.equal(core.preferredQuality([0],480),0);
  assert.equal(core.qualityCap('bad'),1080);
});


test('detailed synopsis retains nested paragraphs and content beyond 2200 characters',()=>{
  const long='Фрагмент '+ 'текст '.repeat(600);
  const html='<div class="full-story">Начало<div>Вложенный абзац.</div>'+long+' Конец.</div><div>Не описание.</div>';
  const result=filmix.synopsisText(html);
  assert(result.startsWith('Начало Вложенный абзац.'));
  assert(result.endsWith('Конец.'));
  assert(result.length>2200);
  assert(!result.includes('Не описание.'));
});

test('watched filter retains unfinished films, hides votes and completed history, and backfills from reserve', () => {
  const c = require('../app/core');
  const films = Array.from({length:110},(_,i)=>({id:i+1,series:false}));
  const history = [
    {item:films[0],done:true}, {item:films[1],position:95,duration:100},
    {item:films[2],position:94,duration:100}, {item:{id:4,series:true},done:true},
    {item:films[4],position:999,duration:0}, {item:films[5],position:96,duration:100,season:1}
  ];
  const result={items:films.slice(0,100),candidates:films};
  const filtered=c.unwatchedFeatured(result,history,['7'],[8],100);
  assert.equal(filtered.length,100);
  assert.deepEqual(filtered.slice(0,5).map(x=>x.id),[3,4,5,6,9]);
  assert.equal(result.items.length,100);
  assert.equal(filtered[99].id,104);
  assert.equal(c.completedMovie({item:{id:1},position:95,duration:100}),true);
  assert.equal(c.completedMovie({item:{id:1},position:94,duration:100}),false);
});
