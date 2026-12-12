'use strict';

var transport = require('./transport');

function create(send, store) {
  var jar = transport.cookieJar(store.read());
  var remembered = transport.authenticated(jar);
  var active = false;
  var busy = false;

  function report(ok, code, status) {
    return { ok: ok, active: active, remembered: remembered, code: code || '', status: status || 0 };
  }

  function remove() {
    active = false;
    jar = transport.cookieJar();
    var removed = store.remove();
    remembered = !removed && remembered;
    return removed;
  }

  function check(cookies, done) {
    send(cookies, '/api/notifications/get', { page: '1' }, function (error, status, body) {
      if (error) { done(error.message === 'timeout' ? 'timeout' : 'network'); return; }
      if (status === 401 || status === 403 || !transport.authenticated(cookies)) { done('signin', status); return; }
      if (status !== 200) { done('http', status); return; }
      try { done(JSON.parse(body).type === 'success' ? '' : 'response', status); }
      catch (ignore) { done('response', status); }
    });
  }

  function signIn(data, respond) {
    if (busy) { respond(report(false, 'busy')); return; }
    var login = typeof data.login === 'string' && data.login.trim();
    var password = typeof data.password === 'string' && data.password;
    if (!login || !password || login.length > 200 || password.length > 200) {
      respond(report(false, 'credentials')); return;
    }
    busy = true;
    var next = transport.cookieJar();
    function done(code, status) {
      password = '';
      busy = false;
      respond(report(!code, code, status));
    }
    send(next, '/', null, function (error, status) {
      if (error || status !== 200) { done(error ? 'network' : 'http', status); return; }
      var form = { login_name: login, login_password: password, login_not_save: '1', login: 'submit' };
      password = '';
      send(next, '/engine/ajax/user_auth.php', form, function (loginError, loginStatus, body) {
        if (loginError) { done(loginError.message === 'timeout' ? 'timeout' : 'network'); return; }
        if (loginStatus !== 200) { done('http', loginStatus); return; }
        if (body.trim() !== 'AUTHORIZED' || !transport.authenticated(next)) { done('signin', loginStatus); return; }
        check(next, function (code, checkStatus) {
          if (!code) {
            active = true;
            jar = next;
            remembered = store.write(jar);
          }
          done(code, checkStatus);
        });
      });
      form.login_password = '';
    });
  }

  return {
    signIn: signIn,
    status: function (data, respond) {
      if (busy) { respond(report(false, 'busy')); return; }
      if (!transport.authenticated(jar)) {
        if (active || remembered) { remove(); }
        respond(report(true)); return;
      }
      busy = true;
      check(jar, function (code, status) {
        busy = false;
        if (code === 'signin') { remove(); }
        if (!code) {
          active = true;
          remembered = store.write(jar);
        }
        respond(report(!code, code, status));
      });
    },
    logout: function (data, respond) {
      if (busy) { respond(report(false, 'busy')); return; }
      var removed = remove();
      respond(report(removed, removed ? '' : 'storage'));
    }
  };
}

module.exports = create;
