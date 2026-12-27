const assert = require('node:assert/strict');
const { test } = require('node:test');
const hosts = require('../service/hosts');
const transport = require('../service/transport');
const createSites = require('../service/sites');
const createSession = require('../service/session');

const catalogue = '<script src="/templates/Filmix/media/public/js/site-main.js"></script>' +
  '<input name="login_name"><article class="shortstory" data-id="1"></article>';

function memory() {
  let saved = null;
  return { read: () => saved, write: data => { saved = JSON.parse(JSON.stringify(data)); return true; },
    remove: () => { saved = null; return true; } };
}

function access(sites) {
  return {
    settings: data => new Promise(resolve => sites.settings(data || {}, resolve)),
    invoke: (method, data = {}) => new Promise(resolve => sites.invoke(method, data, resolve))
  };
}

test('auto checks gg, moe and lat in order and only retries public requests', async () => {
  const checked = [];
  const reads = [];
  const api = access(createSites((host, jar, path, fields, done, referer, mode) => {
    assert.equal(mode, 'probe');
    assert.deepEqual(Object.keys(jar), []);
    checked.push(host);
    done(null, host === 'filmix.gg' ? 503 : 200, catalogue);
  }, memory(), host => ({
    catalog: (data, done) => {
      reads.push(host);
      done(host === 'filmix.moe' ? { ok: false, status: 503 } : { ok: true });
    },
    signIn: () => assert.fail('A stale displayed host cannot receive credentials')
  })));
  assert.equal((await api.invoke('catalog')).site, 'filmix.lat');
  assert.deepEqual(checked, hosts.builtIn);
  assert.deepEqual(reads, ['filmix.moe', 'filmix.lat']);
  assert.equal((await api.invoke('signIn', { site: 'filmix.moe', password: 'fixture' })).code, 'site_changed');
});

test('custom site can be used, added, prioritized, restored and removed', async () => {
  const store = memory();
  const probe = (host, jar, route, fields, done) => done(null, 200, host === 'other.org' ? '<h1>Other</h1>' : catalogue);
  let api = access(createSites(probe, store, () => ({
    catalog: (data, done) => done({ ok: false, status: 503 })
  })));
  assert.equal((await api.settings({ action: 'add', host: 'other.org' })).code, 'site_format');
  assert.equal((await api.settings({ action: 'use', host: 'https://mirror.org/' })).site, 'mirror.org');
  assert.deepEqual((await api.settings()).settings.custom, []);
  assert.equal((await api.invoke('catalog')).site, 'mirror.org');
  const added = await api.settings({ action: 'add', host: 'mirror.org' });
  assert.deepEqual(added.settings.custom, ['mirror.org']);
  assert.equal(added.settings.mode, 'manual');
  let priority = await api.settings({ action: 'priority', host: 'mirror.org' });
  assert.equal(priority.settings.mode, 'auto');
  assert.equal(priority.settings.priority, 'mirror.org');
  api = access(createSites(probe, store, () => ({ status: (data, done) => done({ ok: true }) })));
  assert.equal((await api.invoke('status')).site, 'mirror.org');
  const removed = await api.settings({ action: 'remove', host: 'mirror.org' });
  assert.deepEqual(removed.settings.custom, []);
  assert.equal(removed.settings.priority, '');
  assert.equal(removed.settings.mode, 'auto');
  assert.equal(removed.site, 'filmix.gg');
  assert.equal((await api.settings({ action: 'remove', host: 'filmix.gg' })).code, 'site_address');
  await api.settings({ action: 'add', host: 'mirror.org' });
  assert.equal((await api.settings({ action: 'remove', host: 'mirror.org' })).site, 'filmix.gg');
});

test('credentials are submitted once to the displayed domain and saved sessions remain separate', async () => {
  const cookies = ['dle_user_id=1', 'dle_password=privatehash', 'dle_hash=session'];
  const stores = Object.fromEntries(hosts.builtIn.map(host => [host, memory()]));
  const loginHosts = [];
  const sessions = {};
  for (const host of hosts.builtIn) {
    sessions[host] = createSession((jar, route, fields, done) => {
      if (route === '/') { assert(!transport.authenticated(jar)); done(null, 200, 'guest'); return; }
      if (route.endsWith('user_auth.php')) {
        loginHosts.push(host);
        if (host === 'filmix.moe') { done(null, 503, 'temporary'); return; }
        transport.updateCookies(jar, cookies.map(value => value + '; Path=/; Domain=' + host), host);
        done(null, 200, 'AUTHORIZED');
        return;
      }
      assert(transport.authenticated(jar));
      done(null, 200, '<header id="header"><a href="https://' + host + '/profile/fixture/">Профиль</a></header>' +
        '<script>var dle_group = 4; var user_data = {is_user_pro: 0,is_user_pro_plus: 0,is_user_loyal: 0};</script>');
    }, stores[host], host);
  }
  const api = access(createSites((host, jar, route, fields, done) => done(null, 200, catalogue), memory(), host => sessions[host]));
  await api.invoke('status');
  assert((await api.invoke('signIn', { site: 'filmix.gg', login: 'fixture', password: 'secret' })).active);
  await api.settings({ action: 'select', mode: 'manual', host: 'filmix.moe' });
  assert.equal((await api.invoke('status')).active, false);
  assert.equal((await api.invoke('signIn', { site: 'filmix.moe', login: 'fixture', password: 'secret' })).status, 503);
  assert.equal(stores['filmix.moe'].read(), null);
  assert.deepEqual(loginHosts, ['filmix.gg', 'filmix.moe']);
  await api.settings({ action: 'select', mode: 'manual', host: 'filmix.gg' });
  assert.equal((await api.invoke('profile')).profile.name, 'fixture');
  assert(!JSON.stringify(stores['filmix.gg'].read()).includes('secret'));
});

test('site syntax, destination addresses, and host-scoped cookies are validated', () => {
  assert.equal(hosts.normalize('  HTTPS://MIRROR.ORG/ '), 'mirror.org');
  for (const bad of ['127.0.0.1', 'http://mirror.org', 'https://mirror.org:9922', 'https://a@mirror.org',
    'mirror.org/card', 'mirror.org?q=1', '127.0.0.1.nip.io:80', 'host.local', 'mirror.org\\a']) assert.equal(hosts.normalize(bad), '');
  for (const bad of ['10.0.0.1', '127.1.1.1', '169.254.169.254', '172.22.1.2', '192.168.0.8',
    '198.51.100.1', '224.0.0.2', '100.66.0.1', '1.1.1.256', '::1']) assert.equal(transport.publicIPv4(bad), false);
  assert(transport.publicIPv4('1.1.1.1'));
  const jar = transport.cookieJar();
  transport.updateCookies(jar, ['FILMIXNET=blocked; Domain=.filmix.gg; Path=/', 'x-a-key=allowed; Domain=.filmix.moe; Path=/'], 'filmix.moe');
  assert.deepEqual(Object.keys(jar), ['x-a-key']);
});

test('background featured failure does not switch mirrors or invalidate the main catalogue', async () => {
  const reads = [], probes = [];
  const api = access(createSites((host, jar, route, fields, done) => {
    probes.push(host); done(null,200,catalogue);
  }, memory(), host => ({catalog: (data,done) => {
    reads.push(host); done(data.featuredPool ? {ok:false,status:503}: {ok:true});
  }})));
  assert.equal((await api.invoke('catalog')).site,'filmix.gg');
  const failed = await api.invoke('catalog',{featuredPool:true,site:'filmix.gg'});
  assert.equal(failed.status,503); assert.equal(failed.site,'filmix.gg');
  assert.equal((await api.invoke('catalog')).site,'filmix.gg');
  assert.deepEqual(probes,['filmix.gg']); assert.deepEqual(reads,['filmix.gg','filmix.gg','filmix.gg']);
});

test('after idle restart an authorized host stays selected through network failures', async () => {
  const probes = [], reads = [];
  const sessions = Object.fromEntries(hosts.builtIn.map(host => [host, {
    hasSavedSession: () => host === 'filmix.moe',
    status: (data, done) => done({ok:true, active:host === 'filmix.moe', remembered:host === 'filmix.moe'}),
    catalog: (data, done) => {reads.push(host); done({ok:false, status:503});}
  }]));
  const api = access(createSites((host, jar, path, fields, done) => {
    probes.push(host); done(null,200,catalogue);
  }, memory(), host => sessions[host]));
  assert.equal((await api.invoke('status')).site, 'filmix.moe');
  assert.equal((await api.invoke('catalog')).site, 'filmix.moe');
  assert.equal((await api.invoke('status')).active,true);
  assert.deepEqual(probes,[]);
  assert.deepEqual(reads,['filmix.moe']);
  assert.equal((await api.settings({action:'select', mode:'manual', host:'filmix.gg'})).site,'filmix.gg');
});
