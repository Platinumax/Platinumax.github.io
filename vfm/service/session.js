'use strict';

var transport = require('./transport');
var player = require('./player');
var catalog = require('./catalog');
var readProfile = require('./account');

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
    catalog: function (data, respond) {
      catalog.load(send, data, respond);
    },
    facets: function (data, respond) { catalog.facets(send, respond); },
    profile: function (data, respond) {
      if (!active || !transport.authenticated(jar)) { respond(report(false, 'signin')); return; }
      var viewed = jar;
      send(transport.cookieJar(viewed), '/film/', null, function (error, status, body) {
        if (viewed !== jar || !active) { respond(report(false, 'signin')); return; }
        if (error || status !== 200) { respond(report(false, error ? 'network' : 'http', status)); return; }
        var profile = readProfile(body);
        var result = report(!!profile, profile ? '' : 'response', status);
        if (profile) { result.profile = profile; }
        respond(result);
      });
    },
    videos: function (data, respond) {
      if (busy) { respond(report(false, 'busy')); return; }
      if (!transport.authenticated(jar)) { respond(report(false, 'signin')); return; }
      var route = player.routeFor(data);
      if (!route) { respond(report(false, 'playlist')); return; }
      busy = true;
      function done(code, status, tracks, phase) {
        busy = false;
        var result = report(!code, code, status);
        if (tracks) { result.tracks = tracks; }
        if (phase) { result.phase = phase; }
        respond(result);
      }
      function loadPage(path, remaining) {
        send(jar, path, null, function (error, status, body, redirect) {
          if (!error && status >= 300 && status < 400 && remaining && typeof redirect === 'string') {
            var next = player.routeFor({ id: data.id, page: /^\/[^/]/.test(redirect) ? 'https://filmix.gg' + redirect : redirect });
            if (next && next !== path) { loadPage(next, remaining - 1); return; }
          }
          if (error || status !== 200) { done(error ? 'network' : 'http', status, null, 'card'); return; }
          loadVideos(path, body);
        });
      }
      function loadVideos(path, body) {
        var cap = player.maxQuality(body);
        if (!cap) { done('response', 200, null, 'card'); return; }
        var fields = { post_id: String(data.id), showfull: 'true' };
        send(jar, '/api/movies/player-data?t=' + Date.now(), fields, function (playerError, playerStatus, playerBody) {
          if (playerError || playerStatus !== 200) { done(playerError ? 'network' : 'http', playerStatus, null, 'player'); return; }
          if (!transport.authenticated(jar)) { remove(); done('signin', playerStatus); return; }
          var data;
          try { data = JSON.parse(playerBody); }
          catch (ignore) { done('response', playerStatus, null, 'player'); return; }
          var result = player.movieTracks(data, cap);
          var manifests = result.code === 'playlist' ? player.seriesManifests(data) : [];
          if (manifests.length) { loadEpisodes(manifests, path, cap); }
          else { done(result.code, playerStatus, result.tracks, 'player'); }
        }, path);
      }
      function loadEpisodes(manifests, path, cap) {
        var next = 0;
        var pending = 0;
        var tracks = [];
        function start() {
          if (next === manifests.length) {
            if (!pending) { done(tracks.length ? '' : 'playlist', 200, tracks, 'player'); }
            return;
          }
          var manifest = manifests[next++];
          pending += 1;
          send(jar, manifest.route, null, function (error, status, body) {
            pending -= 1;
            if (!error && status === 200 && tracks.length < 3000) {
              tracks = tracks.concat(player.episodeTracks(body, manifest.voice, cap)).slice(0, 3000);
            }
            start();
          }, path);
        }
        start();
        if (next < manifests.length) { start(); }
      }
      if (active) { loadPage(route, 2); return; }
      check(jar, function (code, status) {
        if (code) {
          if (code === 'signin') { remove(); }
          done(code, status);
        } else {
          active = true;
          loadPage(route, 2);
        }
      });
    },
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
