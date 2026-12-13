const assert = require('node:assert/strict');
const { test } = require('node:test');
const createSession = require('../service/session');
const rating = require('../service/rating');
const transport = require('../service/transport');

function details(id, direction) {
  return '<script>var dle_group = 4; var dle_skin="Filmix";</script><span id="ratig-layer-' + id + '">' +
    '<i class="fa positive' + (direction === 1 ? ' active' : '') + '"></i><span class="rateinf ratePos">180</span>' +
    '<i class="fa negative' + (direction === -1 ? ' active' : '') + '"></i><span class="rateinf rateNeg">200</span></span>';
}

test('Filmix rating reads the active direction and exact counters from a title', () => {
  assert.deepEqual(rating.fromPage(details(987, -1), 987), {
    direction: -1, votes: { likes: 180, dislikes: 200, signed: -20 }, skin: 'Filmix'
  });
  assert.equal(rating.fromPage(details(987, -1), 988), null);
  assert.equal(rating.route(987, -1, 'Filmix'), '/engine/ajax/rating.php?go_rate=-1&news_id=987&skin=Filmix&module=showfull');
  assert.equal(rating.fromReply('{"type":"error","error":"already"}'), null);
  assert.deepEqual(rating.fromReply('{"type":"success","error":{"rate":"+8","p_votes":"10","n_votes":2}}'),
    { likes: 10, dislikes: 2, signed: 8 });
});

test('films and series use the current website session and handle repeats and server failure', async () => {
  const paths = [];
  const jar = transport.cookieJar();
  transport.updateCookies(jar, ['dle_user_id=a', 'dle_password=b', 'dle_hash=c'], 'filmix.moe');
  let direction = 1;
  let reject = false;
  const api = createSession((cookies, path, fields, done, page) => {
    assert(transport.authenticated(cookies));
    paths.push(path);
    if (path.endsWith('.html')) { done(null, 200, details(987, direction)); return; }
    assert.match(page, /^\/(film|seria)\/drama\/987-fixture\.html$/);
    if (reject) { done(null, 200, '{"type":"error"}'); return; }
    direction = path.includes('go_rate=-1') ? -1 : 1;
    done(null, 200, '{"type":"success","error":{"rate":"-18","p_votes":181,"n_votes":199}}');
  }, { read: () => jar }, 'filmix.moe');
  const ask = data => new Promise(resolve => api.rating(data, resolve));
  const film = { id: 987, page: 'https://filmix.moe/film/drama/987-fixture.html' };
  const series = { id: 987, page: 'https://filmix.moe/seria/drama/987-fixture.html' };
  assert.equal((await ask(film)).direction, 1);
  assert.equal((await ask({ ...film, direction: 1 })).direction, 1);
  assert.equal(paths.filter(path => path.includes('rating.php')).length, 0);
  assert.equal((await ask({ ...film, direction: -1 })).direction, -1);
  assert.equal((await ask({ ...series, direction: 1 })).votes.signed, -18);
  reject = true;
  assert.equal((await ask({ ...series, direction: -1 })).code, 'vote');
  assert.equal((await ask({ id: 987, page: 'https://outside.org/film/drama/987-fixture.html', direction: 1 })).code, 'vote');
  const guest = createSession(() => assert.fail('guest voting attempted a network request'), { read: () => null });
  assert.equal((await new Promise(resolve => guest.rating({ ...film, direction: 1 }, resolve))).code, 'signin');
});
