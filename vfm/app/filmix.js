/* Filmix TV HTTPS adapter. Routes and wire contracts are listed in RESEARCH.md. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./core')); }
  else { root.VFMFilmix = factory(root.VFMCore); }
}(this, function (core) {
  'use strict';

  var base = core.origin + '/api-fx';

  function failure(code, status) { return { code: code, status: status || 0 }; }

  function xhrTransport(spec, callback) {
    var xhr = new XMLHttpRequest();
    xhr.open(spec.method, base + spec.path, true);
    xhr.timeout = 12000;
    xhr.setRequestHeader('Accept', 'application/json');
    Object.keys(spec.headers || {}).forEach(function (name) { xhr.setRequestHeader(name, spec.headers[name]); });
    xhr.onerror = function () { callback(failure('network')); };
    xhr.ontimeout = function () { callback(failure('timeout')); };
    xhr.onload = function () {
      if (xhr.status < 200 || xhr.status >= 300) { callback(failure('http', xhr.status)); return; }
      if (!xhr.responseText || xhr.responseText.length > 2000000) { callback(failure('response', xhr.status)); return; }
      var data;
      try { data = JSON.parse(xhr.responseText); }
      catch (error) { callback(failure('response', xhr.status)); return; }
      callback(null, data);
    };
    try { xhr.send(spec.body || null); }
    catch (error) { callback(failure('network')); }
  }

  function hasSecret(value) { return typeof value === 'string' && value.length > 0 && value.length <= 8192; }
  function allowSession(value) { return value && hasSecret(value.hash) && hasSecret(value.refreshToken); }

  function create(transport, storage, log) {
    var session = storage.get('session', null);
    if (!allowSession(session)) { session = null; }
    var access = '';
    var epoch = 0;
    var pendingRefresh = null;

    function request(label, spec, done) {
      transport(spec, function (error, data) {
        log(label, error ? (error.status ? 'HTTP ' + error.status : error.code) : 'HTTPS OK');
        done(error, data);
      });
    }

    function save(hash, data, previous) {
      if (!data || !hasSecret(data.accessToken)) { return false; }
      access = data.accessToken;
      session = { hash: hash, refreshToken: hasSecret(data.refreshToken) ? data.refreshToken : previous || '' };
      if (allowSession(session) && !storage.set('session', session)) { log('Сеанс', 'хранилище недоступно'); }
      return true;
    }

    function signOut() {
      epoch += 1;
      access = '';
      session = null;
      pendingRefresh = null;
      storage.remove('session');
    }

    function refresh(done) {
      if (!allowSession(session)) { done(failure('signin')); return; }
      if (pendingRefresh) { pendingRefresh.push(done); return; }
      var current = epoch;
      var previous = session;
      var listeners = [done];
      pendingRefresh = listeners;
      request('Восстановление сеанса', { method: 'GET', path: '/refresh?refreshToken=' + encodeURIComponent(previous.refreshToken),
        headers: { hash: previous.hash } }, function (error, data) {
        if (epoch !== current) { listeners.forEach(function (cb) { cb(failure('cancelled')); }); return; }
        pendingRefresh = null;
        if (!error && !save(previous.hash, data, previous.refreshToken)) { error = failure('signin'); }
        if (error && (error.code === 'signin' || error.status === 401 || error.status === 403)) { signOut(); }
        listeners.forEach(function (cb) { cb(error); });
      });
    }

    return {
      account: function () { return access ? 'active' : session ? 'saved' : 'guest'; },
      signOut: signOut,
      refresh: refresh,
      signIn: function (login, password, done) {
        if (!login || !password) { done(failure('credentials')); return; }
        var current = ++epoch;
        pendingRefresh = null;
        request('Подготовка входа', { method: 'GET', path: '/request-token' }, function (error, challenge) {
          if (epoch !== current) { password = ''; done(failure('cancelled')); return; }
          if (error || !challenge || !hasSecret(challenge.token)) { password = ''; done(error || failure('response')); return; }
          var spec = { method: 'POST', path: '/auth', headers: { 'Content-Type': 'application/json', hash: challenge.token },
            body: JSON.stringify({ user_name: login, user_passw: password, session: true }) };
          password = '';
          request('Вход', spec, function (authError, data) {
            if (epoch !== current) { done(failure('cancelled')); return; }
            if (authError || !save(challenge.token, data)) { done(authError || failure('signin')); return; }
            done(null);
          });
          delete spec.body;
        });
      },
      catalog: function (query, page, done) {
        var path = '/list?limit=18&page=' + page;
        if (query) { path += '&search=' + encodeURIComponent(query); }
        request(query ? 'Поиск' : 'Каталог', { method: 'GET', path: path }, function (error, data) {
          if (error) { done(error); return; }
          if (!data || data.status !== 'ok' || !Array.isArray(data.items)) { done(failure('response')); return; }
          done(null, { items: data.items.slice(0, 18).map(core.card).filter(Boolean), next: data.has_next_page === true });
        });
      },
      videos: function (id, done) {
        id = core.integer(id);
        if (!id) { done(failure('response')); return; }
        var startEpoch = epoch;
        function fetchVideos(retried) {
          var signedIn = !!access;
          var headers = signedIn ? { Authorization: 'Bearer ' + access, hash: session.hash } : {};
          request('Источники видео', { method: 'GET', path: '/post/' + id + '/video-links', headers: headers }, function (error, raw) {
            if (startEpoch !== epoch) { done(failure('cancelled')); return; }
            if (error && signedIn && !retried && error.status === 401) {
              refresh(function (refreshError) { if (refreshError) { done(refreshError); } else { fetchVideos(true); } });
              return;
            }
            if (error) { done(error); return; }
            if (!raw || typeof raw !== 'object') { done(failure('response')); return; }
            done(null, core.tracks(raw, signedIn));
          });
        }
        if (session && !access) {
          refresh(function (error) { if (error) { done(error); } else { fetchVideos(false); } });
        } else { fetchVideos(false); }
      }
    };
  }

  function synopsisText(body) {
    var match = /<div\s+class=["']full-story["'][^>]*>([\s\S]*?)<\/div\s*>/i.exec(body);
    if (!match) { return ''; }
    var entities = { amp: '&', quot: '"', apos: "'", nbsp: ' ', lt: '<', gt: '>' };
    return match[1].replace(/<[^>]*>/g, ' ').replace(/&(#\d{1,5}|#x[\da-f]{1,4}|[a-z]{2,6});/gi, function (all, code) {
      if (code.charAt(0) === '#') { return String.fromCharCode(code.charAt(1) === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))); }
      return Object.prototype.hasOwnProperty.call(entities, code) ? entities[code] : all;
    }).replace(/\s+/g, ' ').trim().slice(0, 2200);
  }

  function synopsis(url, done) {
    if (!/^https:\/\/filmix\.gg\/(?:film|seria|mults|multser)\/[a-z0-9_/-]+\.html$/i.test(url)) { done(''); return; }
    var xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.timeout = 7000;
    xhr.onerror = xhr.ontimeout = function () { done(''); };
    xhr.onload = function () {
      done(xhr.status === 200 && xhr.responseText.length <= 1200000 ? synopsisText(xhr.responseText) : '');
    };
    try { xhr.send(null); } catch (error) { done(''); }
  }

  return { create: create, transport: xhrTransport, synopsis: synopsis, synopsisText: synopsisText };
}));
