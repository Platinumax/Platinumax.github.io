/* Filmix TV HTTPS adapter. Routes and wire contracts are listed in RESEARCH.md. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./core'), require('../service/trace'), require('../service/hosts')); }
  else { root.VFMFilmix = factory(root.VFMCore, root.VFMTrace, root.VFMHosts); }
}(this, function (core, traceApi, hosts) {
  'use strict';

  var base = core.origin + '/api-fx';
  var trace = traceApi.create('api.filmix.tv');

  function failure(code, status) { return { code: code, status: status || 0 }; }

  function requestText(url, method, headers, body, timeout, callback) {
    try {
      var xhr = new XMLHttpRequest();
      xhr.open(method, url, true);
      xhr.timeout = timeout;
      Object.keys(headers).forEach(function (name) { xhr.setRequestHeader(name, headers[name]); });
      xhr.onerror = function () { callback(failure('network')); };
      xhr.ontimeout = function () { callback(failure('timeout')); };
      xhr.onload = function () {
        if (!xhr.status) { callback(failure('network')); return; }
        if (xhr.status < 200 || xhr.status >= 300) {
          var problem = failure('http', xhr.status);
          if (xhr.status === 429) {
            try {
              var retry = (xhr.getResponseHeader('Retry-After') || '').trim();
              if (/^\d+$/.test(retry)) { problem.delay = Number(retry) * 1000; }
              else if (/GMT$/i.test(retry)) { problem.delay = Date.parse(retry) - Date.now(); }
            } catch (ignore) { /* The header may be unavailable to CORS clients. */ }
          }
          callback(problem, xhr.responseText);
          return;
        }
        callback(null, xhr.responseText, xhr.status);
      };
      xhr.send(body || null);
    } catch (error) { callback(failure('network')); }
  }

  var sequence = 0;
  function xhrTransport(spec, callback) {
    var started = Date.now();
    var headers = { Accept: 'application/json' };
    Object.keys(spec.headers || {}).forEach(function (name) { headers[name] = spec.headers[name]; });
    // Avoid replaying cached rotated sessions on legacy WebKit.
    var path = spec.path;
    if (path.indexOf('/refresh?') === 0) {
      path += (path.indexOf('?') < 0 ? '?' : '&') + '_=' + Date.now() + '-' + (++sequence);
    }
    requestText(base + path, spec.method, headers, spec.body, 12000, function (error, body, status) {
      trace.add(spec.method, '/api-fx' + path, started, spec.body, error, status || error && error.status, body);
      if (error) {
        if (error.status === 400 && spec.path.indexOf('/refresh?') === 0 && rejectsSession(body)) {
          error = failure('signin', 400);
        }
        if (spec.path === '/auth' || spec.path === '/request-token') { error.format = responseFormat(body); }
        callback(error);
        return;
      }
      if (spec.path === '/user/logout') { callback(null, null, status); return; }
      if (!body || body.length > 2000000) { callback(failure('response', status)); return; }
      var data;
      try { data = JSON.parse(body); }
      catch (error) { callback(failure('response', status)); return; }
      callback(null, data, status);
    });
  }

  function responseFormat(body) {
    if (!body) { return 'пустой ответ'; }
    if (body.length > 16384) { return 'большой ответ'; }
    try {
      var parsed = JSON.parse(body);
      var code = parsed && parsed.error_code;
      return typeof code === 'number' && code >= 0 && code <= 9999 && Math.floor(code) === code ?
        'JSON · error_code=' + code : 'JSON';
    } catch (ignore) { return 'не JSON'; }
  }

  function rejectsSession(body) {
    if (!body || body.length > 2048) { return false; }
    try {
      var data = JSON.parse(body);
      return data && data.error_code === 0 && data.message === 'Wrong JWT Token';
    } catch (error) { return false; }
  }

  function networkResult(error, status) {
    if (!error) { return status ? 'HTTP ' + status : 'HTTPS OK'; }
    if (error.code === 'response') { return 'Некорректный ответ' + (error.status ? ' · HTTP ' + error.status : ''); }
    if (error.status) { return 'HTTP ' + error.status; }
    if (error.code === 'timeout') { return 'Тайм-аут'; }
    return 'Запрос недоступен · сеть, TLS или CORS';
  }

  function hasSecret(value) { return typeof value === 'string' && value.length > 0 && value.length <= 8192; }
  function allowSession(value) { return value && hasSecret(value.hash) && hasSecret(value.refreshToken); }

  var plans = { plus: 'Подписка PRO+', pro: 'Подписка PRO', free: 'Подписка неактивна', active: 'Подписка активна' };

  function reportedPlan(data) {
    if (data.is_pro_plus === true) { return 'plus'; }
    if (data.is_pro === true) { return 'pro'; }
    if (data.is_pro === false && data.is_pro_plus === false) { return 'free'; }
    if (data.subscription && typeof data.subscription.active === 'boolean') {
      return data.subscription.active ? 'active' : 'free';
    }
    return '';
  }

  function storedPlan(session) {
    if (!session) { return ''; }
    if (Object.prototype.hasOwnProperty.call(plans, session.plan)) { return session.plan; }
    if (typeof session.subscribed === 'boolean') { return session.subscribed ? 'active' : 'free'; }
    return '';
  }

  function create(transport, storage, log) {
    var session = storage.get('session', null);
    if (!allowSession(session)) { session = null; }
    var persistent = !!session;
    var access = '';
    var epoch = 0;
    var pendingRefresh = null;
    var signingIn = false;
    var diagnostic = '';

    function request(label, spec, done) {
      var started = Date.now();
      log(label, 'Запрос отправляется · api.filmix.tv');
      transport(spec, function (error, data, status) {
        if (spec.path === '/request-token' || spec.path === '/auth') {
          var auth = spec.path === '/auth';
          var valid = data && hasSecret(auth ? data.accessToken : data.token);
          diagnostic += (auth ? ' → POST auth ' : 'GET request-token ') + networkResult(error, status) +
            (error ? (error.format ? ' · ' + error.format : '') : valid ? ' · OK' : ' · нет обязательного поля · ' + responseFormat(JSON.stringify(data)));
        }
        log(label, networkResult(error, status) + ' · ' + (Date.now() - started) + ' мс');
        done(error, data);
      });
    }

    function save(hash, data, previous, login) {
      if (!data || !hasSecret(data.accessToken)) { return false; }
      access = data.accessToken;
      session = {
        hash: hash, refreshToken: hasSecret(data.refreshToken) ? data.refreshToken : previous && previous.refreshToken || '',
        login: login || '', plan: reportedPlan(data) || storedPlan(previous)
      };
      persistent = allowSession(session) && storage.set('session', session);
      if (!allowSession(session)) {
        storage.remove('session');
        log('Сеанс', 'Filmix не прислал токен для следующего запуска');
      }
      else if (!persistent) { log('Сеанс', 'хранилище недоступно'); }
      return true;
    }

    function signOut() {
      epoch += 1;
      signingIn = false;
      access = '';
      session = null;
      persistent = false;
      pendingRefresh = null;
      if (!storage.remove('session')) { log('Сеанс', 'не удалось очистить хранилище'); }
    }

    function logout() {
      var signed = access && session ? { Authorization: 'Bearer ' + access, hash: session.hash } : null;
      signOut();
      if (signed) {
        request('Выход из Filmix', { method: 'GET', path: '/user/logout', headers: signed }, function () {});
      }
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
        if (!error && !save(previous.hash, data, previous, previous.login)) { error = failure('response'); }
        if (error && (error.code === 'signin' || error.status === 401 || error.status === 403)) { signOut(); }
        listeners.forEach(function (cb) { cb(error); });
      });
    }

    return {
      diagnostic: function () { return diagnostic; },
      traces: function (done) { done(trace.list()); },
      account: function () { return access ? 'active' : pendingRefresh ? 'restoring' : session ? 'saved' : 'guest'; },
      profile: function () {
        var plan = access ? storedPlan(session) : '';
        return { name: session && typeof session.login === 'string' && session.login || 'Filmix',
          subscription: plans[plan] || 'Подписка не уточнена', plan: plan === 'plus' ? 'pro_plus' : plan };
      },
      remembered: function () { return persistent; },
      signOut: signOut,
      logout: logout,
      refresh: refresh,
      signIn: function (login, password, done) {
        if (!login || !password) { done(failure('credentials')); return; }
        if (signingIn) { done(failure('busy')); return; }
        signingIn = true;
        diagnostic = session ? 'Сохранённый сеанс · ' : 'Гость · ';
        var current = ++epoch;
        pendingRefresh = null;
        function finish(error) {
          if (current === epoch) { signingIn = false; }
          done(error);
        }
        request('Подготовка входа', { method: 'GET', path: '/request-token' }, function (error, challenge) {
          if (epoch !== current) { password = ''; finish(failure('cancelled')); return; }
          if (error || !challenge || !hasSecret(challenge.token)) { password = ''; finish(error || failure('response')); return; }
          var spec = { method: 'POST', path: '/auth', headers: { 'Content-Type': 'application/json', hash: challenge.token },
            body: JSON.stringify({ user_name: login, user_passw: password, session: true }) };
          password = '';
          request('Вход', spec, function (authError, data) {
            if (epoch !== current) { finish(failure('cancelled')); return; }
            if (authError || !save(challenge.token, data, null, login)) { finish(authError || failure('response')); return; }
            finish(null);
          });
          delete spec.body;
        });
      },
      catalog: function (query, page, done, filters) {
        var path = '/list?limit=18&page=' + page;
        if (query) { path += '&search=' + encodeURIComponent(query); }
        if (filters) {
          if (/^s(?:0|7|14|93)$/.test(filters.category)) { path += '&category=' + filters.category.slice(1); }
          if (core.integer(filters.genre)) { path += '&genre=' + filters.genre; }
          if (filters.sort === 'year') { path += '&sort=year'; }
        }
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
          var plan = signedIn && storedPlan(session);
          var limit = !signedIn ? 480 : plan === 'plus' ? 2160 : plan === 'pro' ? 1080 : 720;
          done(null, core.tracks(raw, limit));
          });
        }
        if (session && !access) {
          refresh(function (error) { if (error) { done(error); } else { fetchVideos(false); } });
        } else { fetchVideos(false); }
      }
    };
  }

  function synopsisText(body) {
    var match = /<div\b[^>]*\bclass=["'][^"']*\bfull-story\b[^"']*["'][^>]*>/i.exec(body);
    if (!match) { return ''; }
    // Match the enclosing div, preserving paragraphs and nested divs.
    var start = match.index + match[0].length;
    var tags = /<\/?div\b[^>]*>/gi, depth = 1, tag;
    tags.lastIndex = start;
    while ((tag = tags.exec(body))) {
      depth += /^<\//.test(tag[0]) ? -1 : 1;
      if (!depth) { return plainText(body.slice(start, tag.index), 16000); }
    }
    return '';
  }

  function plainText(markup, limit) {
    var entities = { amp: '&', quot: '"', apos: "'", nbsp: ' ', lt: '<', gt: '>' };
    return markup.replace(/<[^>]*>/g, ' ').replace(/&(#\d{1,5}|#x[\da-f]{1,4}|[a-z]{2,6});/gi, function (all, code) {
      if (code.charAt(0) === '#') { return String.fromCharCode(code.charAt(1) === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))); }
      return Object.prototype.hasOwnProperty.call(entities, code) ? entities[code] : all;
    }).replace(/\s+/g, ' ').trim().slice(0, limit);
  }

  // Filmix's "Показ Мир" is the premiere, not time.date (card update).
  function detailMetadata(body) {
    var genreBlock = /<div\b[^>]*>\s*<span\b[^>]*class=["']label["'][^>]*>\s*Жанр:\s*<\/span>([\s\S]*?)<\/div\s*>/i.exec(body);
    var names = [];
    if (genreBlock) {
      var link = /<a\b[^>]*\bitemprop=["']genre["'][^>]*>([\s\S]*?)<\/a\s*>/gi, match;
      while ((match = link.exec(genreBlock[1])) && names.length < 24) {
        var name = plainText(match[1], 44);
        if (name && names.indexOf(name) === -1) { names.push(name); }
      }
    }
    var world = /<div\b[^>]*>\s*<span\b[^>]*class=["']label["'][^>]*>\s*Показ\s+Мир:\s*<\/span>\s*<span\b[^>]*class=["']item-content["'][^>]*>([\s\S]*?)<\/span\s*>/i.exec(body);
    var premiere = world ? plainText(world[1], 48) : '';
    if (!/^(?:0?[1-9]|[12][0-9]|3[01])\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)\s+(?:18|19|20|21)\d{2}$/i.test(premiere)) { premiere = ''; }
    // Only known label/value pairs from the actual Filmix fact sheet.
    // Display plain text, never execute or inject remote markup.
    var allowed = {
      'название': 'Название на сайте', 'оригинальное название': 'Оригинальное название',
      'режиссер': 'Режиссёр', 'режиссёр': 'Режиссёр', 'в ролях': 'В ролях',
      'сценарист': 'Сценарист', 'продюсер': 'Продюсер', 'художник': 'Художник',
      'монтажер': 'Монтажёр', 'монтажёр': 'Монтажёр', 'оператор': 'Оператор',
      'композитор': 'Композитор', 'показ рф': 'Показ РФ', 'показ украина': 'Показ в Украине',
      'показ украины': 'Показ в Украине', 'страна': 'Страна', 'время': 'Продолжительность',
      'перевод': 'Перевод', 'mpaa': 'Возрастной рейтинг (MPAA)', 'возраст': 'Возрастной рейтинг'
    };
    var facts = [], seen = Object.create(null);
    var rows = /<div\b[^>]*\bclass=["'][^"']*\bitem\b[^"']*["'][^>]*>\s*<span\b[^>]*class=["']label["'][^>]*>([\s\S]*?)<\/span\s*>\s*<span\b[^>]*class=["']item-content["'][^>]*>([\s\S]*?)<\/div\s*>/gi;
    var row;
    while ((row = rows.exec(body)) && facts.length < 20) {
      var field = plainText(row[1], 60).replace(/:\s*$/, '').toLowerCase();
      var label = Object.prototype.hasOwnProperty.call(allowed, field) ? allowed[field] : '';
      if (!label || seen[label]) { continue; }
      var value = plainText(row[2], 1000).replace(/\s+([,;])/g, '$1').replace(/,\s*/g, ', ');
      if (value) { seen[label] = true; facts.push({ label: label, value: value }); }
    }
    return { genres: names, premiere: premiere, facts: facts };
  }

  function votes(body) {
    var block = /<span\b[^>]*\bid=["']ratig-layer-\d+["'][^>]*\bitemprop=["']aggregateRating["'][^>]*>([\s\S]{0,2000})/i.exec(body);
    if (!block) { return null; }
    var counts = /^(?:(?!<\/span>)[\s\S])*<span class=["']rateinf ratePos["']>\s*(\d{1,9})\s*<\/span>\s*(?:<i\b[^>]*>\s*<\/i>\s*)?<span class=["']rateinf rateNeg["']>\s*(\d{1,9})\s*<\/span>/i.exec(block[1]);
    return counts ? { likes: Number(counts[1]), dislikes: Number(counts[2]) } : null;
  }

  function createMetadata(log, storage) {
    var cache = {};
    var keys = [];
    var pending = {};
    var queue = [];
    var active = 0;
    var timer = null;
    var nextStart = 0;
    var backoff = 45000;
    var limitedUntil = 0;
    // Keep only public counts. A restored pair must not suppress a detail synopsis request.
    var pairs = [];
    var saved = storage && storage.get('votes', []);
    if (Array.isArray(saved)) {
      saved.slice(-144).forEach(function (row) {
        if (Array.isArray(row) && row.length === 4 && core.integer(row[0]) === row[0] && row[0] &&
            core.integer(row[1]) === row[1] && core.integer(row[2]) === row[2] &&
            typeof row[3] === 'number' && row[3] <= Date.now() + 300000) { pairs.push(row); }
      });
    }
    function pair(id) {
      for (var i = pairs.length - 1; i >= 0; i -= 1) {
        if (pairs[i][0] === id) { return pairs[i]; }
      }
      return null;
    }

    function storeVotes(id, votes, until) {
      if (!votes || !core.integer(id)) { return; }
      pairs = pairs.filter(function (row) { return row[0] !== id; });
      pairs.push([id, votes.likes, votes.dislikes, until]);
      if (pairs.length > 144) { pairs.shift(); }
      if (storage) { storage.set('votes', pairs); }
    }

    function run() {
      if (active >= 2 || timer !== null || !queue.length) { return; }
      var wait = nextStart - Date.now();
      if (wait > 0) {
        timer = setTimeout(function () { timer = null; run(); }, Math.min(wait, 2147483647));
        return;
      }
      var job = queue.shift();
      var started = Date.now();
      active += 1;
      nextStart = Date.now() + 400;
      log('Карточка Filmix', 'Запрос отправляется · ' + job.url.split('/')[2]);
      requestText(job.url, 'GET', {}, null, 7000, function (error, body, status) {
        log('Карточка Filmix', networkResult(error, status));
        if (error && error.status === 429) {
          var hint = isFinite(error.delay) && error.delay > 0 ? error.delay : 0;
          limitedUntil = Math.max(limitedUntil, Date.now() + Math.max(backoff, hint));
          nextStart = Math.max(nextStart, limitedUntil);
          backoff = Math.min(300000, backoff * 2);
        } else if (!error && Date.now() >= limitedUntil) { backoff = 45000; }
        var page = null;
        var id = job.id;
        var old = load.peek(id);
        var valid = !error && body && body.length <= 1200000;
        var counts = valid && votes(body);
        var description = valid && synopsisText(body);
        var detail = valid ? detailMetadata(body) : { genres: [], premiere: '', facts: [] };
        var recordedAt = cache[id] && cache[id].recordedAt || 0;
        if (recordedAt && recordedAt >= started && old) { counts = old.votes; }
        var fetched = !!(valid && (counts || description || detail.genres.length || detail.premiere || detail.facts.length));
        if (fetched || old) {
          page = { description: description || (old && old.description) || '',
            votes: counts || (old && old.votes) || null,
            genres: detail.genres.length ? detail.genres : (old && old.genres) || [],
            premiere: detail.premiere || (old && old.premiere) || '',
            facts: detail.facts.length ? detail.facts : (old && old.facts) || [] };
        }
        if (!cache[id]) { keys.push(id); }
        cache[id] = { page: page, until: Date.now() + (counts ? 300000 : 60000), recordedAt: recordedAt,
          detailFetched: fetched || !!(cache[id] && cache[id].detailFetched) };
        storeVotes(id, counts, cache[id].until);
        if (keys.length > 144) { delete cache[keys.shift()]; }
        active -= 1;
        delete pending[id];
        job.listeners.forEach(function (done) { done(page, !!(valid && counts)); });
        run();
      });
    }

    function load(url, done, priority, id, site) {
      id = core.integer(id) || url;
      var path = hosts.cardPath(url, site || 'filmix.gg', true);
      if (!path) { done(null); return; }
      url = 'https://' + (site || 'filmix.gg') + path;
      if (cache[id] && cache[id].until > Date.now() && (!priority || cache[id].detailFetched)) { done(cache[id].page); return; }
      if (pending[id]) {
        var existing = pending[id];
        if (priority && queue.indexOf(existing) >= 0) {
          existing.priority = true;
          queue.splice(queue.indexOf(existing), 1);
          queue.unshift(existing);
        }
        if (existing.listeners.indexOf(done) >= 0) { return; }
        if (existing.listeners.length < 12) { existing.listeners.push(done); }
        else { done(load.peek(id) || null); }
        return;
      }
      if (queue.length >= (priority ? 8 : 4)) { done(null); return; }
      var job = { id: id, priority: priority, url: url, listeners: [done] };
      pending[id] = job;
      if (priority) { queue.unshift(job); } else { queue.push(job); }
      run();
    }
    load.peek = function (id) {
      if (cache[id]) { return cache[id].page; }
      var row = pair(id);
      return row && { votes: { likes: row[1], dislikes: row[2] } };
    };
    load.remember = function (id, counts) {
      var previous = load.peek(id);
      var now = Date.now();
      if (!cache[id]) { keys.push(id); }
      cache[id] = { page: { description: previous && previous.description || '', votes: counts,
          genres: previous && previous.genres || [], premiere: previous && previous.premiere || '', facts: previous && previous.facts || [] },
        until: now + 300000, recordedAt: now, detailFetched: !!(cache[id] && cache[id].detailFetched) };
      if (keys.length > 144) { delete cache[keys.shift()]; }
      storeVotes(id, counts, cache[id].until);
    };
    load.due = function (id) {
      var until = cache[id] ? cache[id].until : (pair(id) || [])[3];
      return !pending[id] && (!until || until <= Date.now()) && queue.length < 4;
    };
    load.visible = function (ids) {
      var removed = [];
      queue = queue.filter(function (job) {
        if (job.priority || ids.indexOf(job.id) >= 0) { return true; }
        removed.push(job);
        delete pending[job.id];
        return false;
      });
      removed.forEach(function (job) {
        job.listeners.forEach(function (done) { done(load.peek(job.id) || null); });
      });
      if (!queue.length && timer !== null) { clearTimeout(timer); timer = null; }
    };
    return load;
  }

  return { create: create, transport: xhrTransport, createMetadata: createMetadata, synopsisText: synopsisText, detailMetadata: detailMetadata, votes: votes };
}));
