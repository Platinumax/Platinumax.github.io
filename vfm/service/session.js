'use strict';

var transport = require('./transport');
var player = require('./player');
var catalog = require('./catalog');
var readProfile = require('./account');
var rating = require('./rating');

function create(send, store, site) {
  site = site || 'filmix.gg';
  var jar = transport.cookieJar(store.read());
  var remembered = transport.authenticated(jar);
  var active = false;
  var activeProfile = null;
  var busy = false;
  var voting = false;

  function report(ok, code, status) {
    return { ok: ok, active: active, remembered: remembered, code: code || '', status: status || 0 };
  }

  function remove() {
    active = false;
    activeProfile = null;
    jar = transport.cookieJar();
    var removed = store.remove();
    remembered = !removed && remembered;
    return removed;
  }

  function check(cookies, done) {
    send(cookies, '/film/', null, function (error, status, body) {
      if (error) { done(error.message === 'timeout' ? 'timeout' : 'network'); return; }
      if (status === 401) { done('signin', status); return; }
      // Temporary mirror errors (including a gateway/challenge 403) do not prove logout.
      if (status !== 200) { done('http', status); return; }
      if (readProfile.isGuest(body) || !transport.authenticated(cookies)) { done('signin', status); return; }
      var profile = readProfile(body, site);
      done(profile ? '' : 'response', status, profile);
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
        check(next, function (code, checkStatus, profile) {
          if (!code) {
            active = true;
            activeProfile = profile;
            jar = next;
            remembered = store.write(jar);
          }
          done(code, checkStatus);
        });
      });
      form.login_password = '';
    });
  }

  function readCard(data, route, cookies, done, remaining) {
    send(cookies, route, null, function (error, status, body, redirect) {
      if (!error && status >= 300 && status < 400 && remaining && typeof redirect === 'string') {
        var address = /^\/[^/]/.test(redirect) ? 'https://' + site + redirect : redirect;
        var next = address.indexOf('https://' + site + '/') === 0 && player.routeFor({ id: data.id, page: address }, site);
        if (next && next !== route) { readCard(data, next, cookies, done, remaining - 1); return; }
      }
      done(error, status, body, route);
    });
  }

  function vote(data, respond) {
    var direction = data.direction;
    if (direction !== undefined && direction !== 1 && direction !== -1) { respond(report(false, 'vote')); return; }
    if (!transport.authenticated(jar)) { respond(report(false, 'signin')); return; }
    var route = player.routeFor(data, site);
    if (!route) { respond(report(false, 'vote')); return; }
    if (voting) { respond(report(false, 'busy')); return; }
    voting = true;
    function finish(code, status, state) {
      voting = false;
      var result = report(!code, code, status);
      if (state) { result.votes = state.votes; result.direction = state.direction; }
      respond(result);
    }
    readCard(data, route, jar, function (error, status, body, canonical) {
      if (error || status !== 200) { finish(error ? 'network' : 'http', status); return; }
      if (!transport.authenticated(jar) || readProfile.isGuest(body)) { finish('signin', status); return; }
      var state = rating.fromPage(body, data.id);
      if (!state) { finish('response', status); return; }
      if (direction === undefined || direction === state.direction) { finish('', status, state); return; }
      if (!state.skin) { finish('response', status); return; }
      send(jar, rating.route(data.id, direction, state.skin), null, function (failure, code, response) {
        if (failure || code !== 200) { finish(failure ? 'network' : 'http', code); return; }
        if (!transport.authenticated(jar)) { finish('signin', code); return; }
        var votes = rating.fromReply(response);
        if (!votes) { finish('vote', code, state); return; }
        finish('', code, { direction: direction, votes: votes });
      }, canonical);
    }, 2);
  }

  return {
    hasSavedSession: function () { return transport.authenticated(jar); },
    signIn: signIn,
    rating: vote,
    catalog: function (data, respond) {
      catalog.load(send, data, respond);
    },
    facets: function (data, respond) { catalog.facets(send, respond); },
    profile: function (data, respond) {
      if (!active || !activeProfile || !transport.authenticated(jar)) { respond(report(false, 'signin')); return; }
      var result = report(true, '', 200);
      result.profile = activeProfile;
      respond(result);
    },
    videos: function (data, respond) {
      if (busy) { respond(report(false, 'busy')); return; }
      if (!transport.authenticated(jar)) { respond(report(false, 'signin')); return; }
      var route = player.routeFor(data, site);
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
        readCard(data, path, jar, function (error, status, body, canonical) {
          if (error || status !== 200) { done(error ? 'network' : 'http', status, null, 'card'); return; }
          loadVideos(canonical, body);
        }, remaining);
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
          var streams = player.streamRefs(data);
          if (streams) {
            if (streams.code) { done(streams.code, playerStatus, null, 'player'); }
            else { loadStreams(streams.refs, path, cap); }
            return;
          }
          var result = player.movieTracks(data, cap);
          var manifests = result.code === 'playlist' ? player.seriesManifests(data, site) : [];
          if (manifests.length) { loadEpisodes(manifests, path, cap); }
          else { done(result.code, playerStatus, result.tracks, 'player'); }
        }, path);
      }
      function loadStreams(refs, path, cap) {
        var next = 0, pending = 0, results = [];
        function finish() {
          var tracks = [];
          results.forEach(function (group) { if (group) { tracks = tracks.concat(group).slice(0, 3000); } });
          if (!transport.authenticated(jar)) { remove(); done('signin', 200); return; }
          done(tracks.length ? '' : 'playlist', 200, tracks, 'player');
        }
        function start() {
          if (next === refs.length) { if (!pending) { finish(); } return; }
          var index = next++, ref = refs[index];
          pending += 1;
          function complete(tracks) {
            results[index] = tracks || [];
            pending -= 1;
            start();
          }
          send(jar, '/api/movies/player-link', { hash: ref.hash }, function (error, status, body) {
            if (error || status !== 200) { complete(); return; }
            var response;
            try { response = JSON.parse(body); } catch (ignore) { complete(); return; }
            var link = player.streamLink(response, ref.voice, cap, site);
            if (link.track) { complete([link.track]); }
            else if (link.manifest) {
              send(jar, link.manifest.route, null, function (failure, manifestStatus, manifestBody) {
                complete(!failure && manifestStatus === 200 ? player.episodeTracks(manifestBody, ref.voice, cap) : []);
              }, path);
            } else { complete(); }
          }, path);
        }
        start();
        if (next < refs.length) { start(); }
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
      check(jar, function (code, status, profile) {
        if (code) {
          if (code === 'signin') { remove(); }
          done(code, status);
        } else {
          active = true;
          activeProfile = profile;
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
      // Commit cookie updates only after a successful authenticated response.
      var candidate = transport.cookieJar(jar);
      check(candidate, function (code, status, profile) {
        busy = false;
        if (code === 'signin') { remove(); }
        if (!code) {
          jar = candidate;
          active = true;
          activeProfile = profile;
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
