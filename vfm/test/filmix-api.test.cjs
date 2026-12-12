const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createClient, profileFlags } = require('../api/client');
const transport = require('../service/transport');

function accountPage(group, plan) {
  return '<script>var dle_group = ' + group + '; var user_data={is_user_pro: 0, is_user_pro_plus: ' +
    plan + ', is_user_loyal: 0};</script>';
}

function fixture() {
  let saved = null;
  const paths = [];
  const store = {
    read: () => saved,
    write: value => { saved = transport.cookieJar(value); return true; },
    remove: () => { saved = null; return true; }
  };
  const request = (jar, route, fields, done) => {
    paths.push(route);
    setImmediate(() => {
      if (route === '/') { done(null, 200, 'homepage'); return; }
      if (route === '/engine/ajax/user_auth.php') {
        assert.equal(fields.login_name, 'qa');
        transport.updateCookies(jar, ['dle_user_id=1', 'dle_password=b', 'dle_hash=c']);
        done(null, 200, 'AUTHORIZED');
        return;
      }
      if (route === '/api/notifications/get') {
        done(null, 200, '{"type":"success","message":{"items":[],"unreaded":0}}');
        return;
      }
      if (route === '/engine/ajax/sphinx_search.php') {
        done(null, 200, '<article class="shortstory" data-id="13"></article><script>res_count=1</script>');
        return;
      }
      assert(transport.authenticated(jar));
      done(null, 200, accountPage(4, 1));
    });
  };
  return { request, store, paths };
}

const call = (client, method, ...args) => new Promise((resolve, reject) => client[method](...args, (error, result) =>
  error ? reject(error) : resolve(result)));

test('Independent client signs in, reads the reported plan and restores a session without another password', async () => {
  const config = fixture();
  const first = createClient(config);
  assert.equal((await call(first, 'signIn', 'qa', 'fixture-password')).active, true);
  assert.equal((await call(first, 'profile')).plan, 'pro_plus');
  assert.deepEqual(await call(first, 'notifications', 1), { items: [], unread: 0 });
  const second = createClient(config);
  assert.equal((await call(second, 'restore')).active, true);
  assert.equal(config.paths.filter(path => path === '/engine/ajax/user_auth.php').length, 1);
  await assert.rejects(call(second, 'sources', null), { code: 'options' });
  assert.equal((await call(second, 'logout')).active, false);
  await assert.rejects(call(second, 'profile'), { code: 'signin' });
});

test('Unknown entitlement and guest markup do not become paid or free profiles', () => {
  assert.equal(profileFlags(accountPage(5, 1)), null);
  assert.equal(profileFlags('<html>No account markup</html>'), null);
  assert.equal(profileFlags(accountPage(4, 0)).plan, 'free');
  const personalMenu = '<header id="header"><a href="/profile/qa_example/">Аккаунт</a></header>';
  assert.equal(profileFlags(personalMenu + accountPage(4, 0)).name, 'qa_example');
  assert.equal(profileFlags(accountPage(4, 0) + '<a href="/profile/unrelated/">Автор</a>').name, '');
  assert.equal(profileFlags('<header id="header"><a href="/profile/%3Cbad%3E/">Аккаунт</a></header>' + accountPage(4, 0)).name, '');
});

test('Public search coalesces requests and stays available without a session', async () => {
  const config = fixture();
  const client = createClient(config);
  const [first, second] = await Promise.all([call(client, 'search', 'Фильм', 1), call(client, 'search', 'Фильм', 1)]);
  assert.deepEqual(first, second);
  assert.deepEqual(await call(client, 'search', 'Фильм', 1), first);
  assert.deepEqual(config.paths, ['/engine/ajax/sphinx_search.php']);
});

test('Web server sorting and translation filters use only the verified routes', async () => {
  const sent = [];
  const client = createClient({ request: (jar, route, fields, done) => {
    sent.push({ route, fields, authenticated:transport.authenticated(jar) });
    if (route === '/api/v2/category-filters') { done(null, 200, '{"f1":"Дублированный"}'); return; }
    done(null, 200, '<article class="shortstory" data-id="13"><span class="count">−6</span>' +
      '<span class="ratePos">2</span><span class="rateNeg">8</span></article>');
  } });
  const ordered = await call(client,'catalogByRating',{year:2024,page:2,direction:'desc'});
  assert.deepEqual(ordered.ratings, [{ id:13,signed:-6,likes:2,dislikes:8 }]);
  assert.equal(sent[0].route, '/film/y2024/pages/2/');
  assert.equal(sent[0].fields.dledirection, 'desc');
  const options = await call(client,'translationFilters',[{group:'s',id:999,label:'Фильмы'}]);
  assert.deepEqual(options,[{id:'f1',label:'Дублированный'}]);
  assert.equal(sent[1].fields['fd[s][999]'],'Фильмы');
  assert.equal(sent.some(item=>item.authenticated),false);
});

test('A 429 blocks immediate retries without treating a rate limit as bad credentials', async () => {
  let calls = 0;
  const client = createClient({ request: (jar, route, fields, done) => {
    calls += 1;
    done(null,429,'');
  } });
  await assert.rejects(call(client,'catalog',{page:1}),{code:'rate_limited',status:429});
  await assert.rejects(call(client,'catalog',{page:2}),{code:'rate_limited',status:429});
  assert.equal(calls,1);
});
