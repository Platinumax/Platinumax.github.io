const assert = require('node:assert/strict');
const { test } = require('node:test');
const { cookieJar, authenticated, updateCookies, decode } = require('../service/transport');
const createSession = require('../service/session');
const traceApi = require('../service/trace');

const authCookies = ['dle_user_id=a', 'dle_password=b', 'dle_hash=c'].map(cookie => cookie + '; Path=/; Secure; HttpOnly');
const accountPage = '<header id="header"><a href="/profile/test-user/">Профиль</a></header>' +
  '<script>var dle_group = 4; var user_data = {is_user_pro: 0, is_user_pro_plus: 0, is_user_loyal: 0};</script>';

test('Filmix transport decodes both actual encodings of catalogue markup', () => {
  const windows = Buffer.from('c4e8f1efe5f2f7e5f0', 'hex');
  assert.equal(decode(windows, 'text/html; charset=windows-1251'), 'Диспетчер');
  assert.equal(decode(Buffer.from('Диспетчер', 'utf8'), 'text/html; charset=windows-1251'), 'Диспетчер');
  assert.equal(decode(Buffer.from('AUTHORIZED'), 'text/html; charset=UTF-8'), 'AUTHORIZED');
});

test('Network trace includes HTTP outcome and excludes private fields, URLs, and raw token values', () => {
  const trace = traceApi.create('filmix.gg');
  trace.add('POST', '/engine/ajax/user_auth.php', Date.now(), { login_name: 'fake-name', login_password: 'fake-secret', login: 'submit' }, null, 200, 'AUTHORIZED');
  trace.add('POST', '/api/movies/player-data?t=1780000000000', Date.now(), { post_id: '123', showfull: 'true' }, null, 200,
    JSON.stringify({ type: 'success', message: { translations: { video: 'https://cdn.example.test/movie.m3u8?secret=private' } }, cookie: 'fake-cookie' }));
  trace.add('GET', '/playlist-token.txt?secret=private', Date.now(), null, new Error('timeout'), 0, null);
  const [timedOut, player, auth] = trace.list();
  assert.equal(timedOut.error, 'timeout');
  assert.equal(timedOut.status, 0);
  assert.match(player.request, /post_id=123/);
  assert.equal(auth.response, 'AUTHORIZED');
  assert.match(auth.request, /login_password=\[скрыто\]/);
  assert.doesNotMatch(JSON.stringify(trace.list()), /fake-name|fake-secret|cdn\.example|private|fake-cookie|playlist-token/);
});

test('website cookies are restricted to Filmix.gg and expiry and deletion are respected', () => {
  const jar = cookieJar();
  updateCookies(jar, authCookies.concat([
    'remember_me=blocked; Path=/; Domain=unrelated.example',
    'FILMIXNET=blocked; Path=/some/subpath',
    'minotaurs=expired; Path=/; Max-Age=0',
    'x-a-key=allowed; Path=/; Domain=.filmix.gg',
  ]));
  assert(authenticated(jar));
  assert.deepEqual(Object.keys(cookieJar(jar)).sort(), ['dle_hash', 'dle_password', 'dle_user_id', 'x-a-key']);
  updateCookies(jar, ['dle_hash=c; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT']);
  assert(!authenticated(jar));
});

test('website login verifies the server session, restores it from storage and removes it on local logout', async () => {
  let saved = null;
  const store = {
    read: () => saved,
    write: jar => { saved = cookieJar(jar); return true; },
    remove: () => { saved = null; return true; }
  };
  const routes = [];
  function request(jar, route, fields, done) {
    routes.push(route);
    if (route === '/') { done(null, 200, 'guest'); return; }
    if (route === '/engine/ajax/user_auth.php') {
      assert.deepEqual(fields, { login_name: 'test-user', login_password: 'test-password', login_not_save: '1', login: 'submit' });
      updateCookies(jar, authCookies);
      done(null, 200, 'AUTHORIZED');
      return;
    }
    assert(authenticated(jar));
    assert.equal(route, '/film/');
    done(null, 200, accountPage);
  }
  const invoke = (session, method, data = {}) => new Promise(resolve => session[method](data, resolve));
  const login = await invoke(createSession(request, store), 'signIn', { login: 'test-user', password: 'test-password' });
  assert.deepEqual(routes, ['/', '/engine/ajax/user_auth.php', '/film/']);
  assert.deepEqual(login, { ok: true, active: true, remembered: true, code: '', status: 200 });
  assert(authenticated(saved));
  assert(!JSON.stringify(saved).includes('test-password'));
  const relaunched = createSession(request, store);
  assert((await invoke(relaunched, 'status')).active);
  const beforeProfile = routes.length;
  assert.equal((await invoke(relaunched, 'profile')).profile.name, 'test-user');
  assert.equal(routes.length, beforeProfile);
  assert.deepEqual(await invoke(relaunched, 'logout'), { ok: true, active: false, remembered: false, code: '', status: 0 });
  assert.equal(saved, null);
});

test('profile outage preserves a saved session and explicit guest markup expires it', async () => {
  const saved = cookieJar();
  updateCookies(saved, authCookies);
  let status = 503;
  let removed = false;
  const session = createSession((jar, route, fields, done) => {
    assert.equal(route, '/film/');
    done(null, status, status === 200 ? '<script>var dle_group = 5;</script>' : 'Service unavailable');
  }, { read: () => saved, remove: () => { removed = true; return true; } });
  const check = () => new Promise(resolve => session.status({}, resolve));
  assert.equal((await check()).remembered, true);
  assert.equal(removed, false);
  status = 200;
  assert.equal((await check()).code, 'signin');
  assert(removed);
});

test('HTTP 200 without AUTHORIZED cannot create or replace a session', async () => {
  const existing = cookieJar();
  updateCookies(existing, authCookies);
  const store = { read: () => existing, write: () => assert.fail('unexpected write'), remove: () => assert.fail('unexpected remove') };
  function request(jar, route, fields, done) {
    assert(!authenticated(jar));
    done(null, 200, route === '/' ? 'guest' : 'Unauthorized');
  }
  const session = createSession(request, store);
  const result = await new Promise(resolve => session.signIn({ login: 'test-user', password: 'wrong' }, resolve));
  assert.deepEqual(result, { ok: false, active: false, remembered: true, code: 'signin', status: 200 });
});

test('a restarted webOS service revalidates its saved session before requesting a movie', async () => {
  const existing = cookieJar();
  updateCookies(existing, authCookies);
  const store = { read: () => existing };
  const route = '/film/triller/179344-example.html';
  const routes = [];
  const api = createSession((jar, path, fields, reply, referer) => {
    assert(authenticated(jar));
    routes.push(path.split('?')[0]);
    if (path === '/film/') { reply(null, 200, accountPage); return; }
    if (path === route) {
      reply(null, 200, 'var user_data = {is_user_pro: 0, is_user_pro_plus: 0, is_user_loyal: 0};');
      return;
    }
    assert.equal(referer, route);
    assert.equal(fields.post_id, '179344');
    reply(null, 200, '{"type":"success","message":{"translations":{"lv":true}}}');
  }, store);
  const reply = await new Promise(resolve => api.videos({ id: 179344, page: 'https://filmix.gg' + route }, resolve));
  assert.equal(reply.code, 'locked');
  assert.deepEqual(routes, ['/film/', route, '/api/movies/player-data']);
});

test('temporary 403 during restore cannot erase valid saved cookies', async () => {
  const saved = cookieJar();
  updateCookies(saved, authCookies);
  let failed = true, removes = 0;
  const api = createSession((jar, route, fields, reply) => {
    if (failed) {
      updateCookies(jar, ['dle_hash=; Path=/; Max-Age=0']);
      reply(null, 403, 'Gateway unavailable');
    } else {
      assert(authenticated(jar));
      reply(null, 200, accountPage);
    }
  }, { read: () => saved, write: () => true, remove: () => { removes++; return true; } });
  const status = () => new Promise(resolve => api.status({}, resolve));
  const outage = await status();
  assert.equal(outage.code, 'http');
  assert.equal(outage.remembered, true);
  assert.equal(removes, 0);
  assert(api.hasSavedSession());
  failed = false;
  assert.equal((await status()).active, true);
});

test('Current Filmix links work via the authenticated website session for films and series', async () => {
  const saved = cookieJar();
  updateCookies(saved, authCookies);
  const movie = '/film/triller/101-example.html';
  const series = '/seria/drama/102-sample.html';
  const routes = [];
  const source = { quality: '720', url: 'https://media.example/test.mp4?secret=fixture' };
  const session = createSession((jar, route, fields, done, referer) => {
    assert(authenticated(jar));
    routes.push(route.split('?')[0]);
    if (route === '/film/' || route === movie || route === series) { done(null,200,accountPage); return; }
    assert.match(route,/^\/api\/movies\/player-data\?t=/);
    assert(fields.showfull === 'true');
    if (fields.post_id === '101') {
      assert.equal(referer,movie);
      done(null,200,JSON.stringify({type:'success',message:{links:[{name:'Voice',files:[source]}]}})); return;
    }
    assert.equal(fields.post_id,'102');
    assert.equal(referer,series);
    done(null,200,JSON.stringify({type:'success',message:{hash:{pl:'yes'},links:[{name:'Voice',files:{'\u0421\u0435\u0437\u043e\u043d 1':{'\u0421\u0435\u0440\u0438\u044f 2':[source]}}}]}}));
  },{read:()=>saved,write:()=>true,remove:()=>assert.fail('session must remain')});
  const videos = (id,page) => new Promise(resolve=>session.videos({id,page:'https://filmix.gg'+page},resolve));
  const a=await videos(101,movie), b=await videos(102,series);
  assert.equal(a.ok,true);assert.equal(b.ok,true);
  assert.deepEqual(a.tracks.map(t=>[t.season,t.episode,t.voice,t.sources[0].quality]),[[0,0,'Voice',720]]);
  assert.deepEqual(b.tracks.map(t=>[t.season,t.episode,t.voice,t.sources[0].quality]),[[1,2,'Voice',720]]);
  assert.deepEqual(routes,['/film/',movie,'/api/movies/player-data',series,'/api/movies/player-data']);
});

test('New Filmix links diagnostics report only count and never video addresses or hashes', () => {
  const trace=traceApi.create('filmix.gg');
  trace.add('POST','/api/movies/player-data?t=1780000000000',Date.now(),{post_id:'123',showfull:'true'},null,200,
    JSON.stringify({type:'success',message:{links:[{name:'Voice',files:[{quality:'720',url:'https://private.example/movie.mp4?auth=secret'}]}],hash:{links:{'opaque':'secret-token'}}}}));
  const out=trace.list()[0].response;
  assert.match(out,/"links"/);
  assert.match(out,/: 1/);
  assert.doesNotMatch(out,/private\.example|movie\.mp4|secret|opaque|hash|Voice/);
});

test('Current website player exchanges the exact voice hash; never falls back to download links on denial', async () => {
  const jar = cookieJar(); updateCookies(jar, authCookies);
  const store = { read: () => jar };
  const route = '/film/triller/179344-example.html';
  const account = accountPage.replace('is_user_pro_plus: 0','is_user_pro_plus: 1');
  const enc = value => '#2' + ['MTluMWlLQnI4OXVic2tTNXpU','Mm93S0RVb0d6c3VMTkV5aE54','SURhQnQwOEM5V2Y3bFlyMGVI','bE5qSTlWNVUxZ01uc3h0NFFy','bzl3UHQwaWk0MkdXZVM3TDdB'].join(':<:') + ':<:' + Buffer.from(value).toString('base64');
  let denied = false;
  const api = createSession((cookies,path,fields,reply,referer) => {
    assert(authenticated(cookies));
    if(path === '/film/' || path === route) return reply(null,200,account);
    assert.equal(referer,route);
    if(path.startsWith('/api/movies/player-data')) return reply(null,200,JSON.stringify({type:'success',message:{
      hash:{links:{Voice:{data:'signed-voice-hash'}}},links:[{name:'Voice',files:[{quality:'720',url:'https://media.example/dls/wrong.mp4'}]}]
    }}));
    assert.equal(path,'/api/movies/player-link');
    assert.deepEqual(fields,{hash:'signed-voice-hash'});
    reply(null,200,JSON.stringify(denied ? {type:'error'} : {type:'success',message:{link:enc('[1080p Ultra+]https://media.example/s/right.mp4')}}));
  },store);
  const invoke = () => new Promise(resolve=>api.videos({id:179344,page:'https://filmix.gg'+route},resolve));
  assert.equal((await invoke()).tracks[0].sources[0].url,'https://media.example/s/right.mp4');
  denied = true;
  const deniedReply = await invoke();
  assert.equal(deniedReply.ok,false);
  assert.equal(deniedReply.tracks.length,0);
});
