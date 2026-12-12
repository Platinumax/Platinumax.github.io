'use strict';

var createSession = require('../service/session');
var transport = require('../service/transport');
var servers = require('./servers');
var catalogOptions = require('./catalog-options');
var profileFlags = require('../service/account');

function createClient(options) {
  options = options || {};
  var send = options.request || transport.request;
  var persistent = options.store;
  var jar = transport.cookieJar(persistent ? persistent.read() : null);
  var inflight = Object.create(null);
  var cache = Object.create(null);
  var cacheKeys = [];
  var cataloguePausedUntil = 0;
  var session = createSession(send, {
    read: function () { return jar; },
    write: function (cookies) {
      jar = cookies;
      return !!persistent && persistent.write(cookies) === true;
    },
    remove: function () {
      jar = transport.cookieJar();
      return !persistent || persistent.remove() === true;
    }
  });

  function fail(code, status) { return { ok: false, code: code, status: status || 0 }; }

  function canRetry(result) {
    return result && (result.code === 'network' || result.code === 'timeout' || result.status >= 500);
  }

  function readCatalog(params, done) {
    var key = JSON.stringify([params.page, params.query || '', params.category || '', params.genre || '']);
    var previous = cache[key];
    if (previous && Date.now() - previous.at < 45000) { done(null, previous.result); return; }
    if (Date.now() < cataloguePausedUntil) { done(fail('rate_limited', 429)); return; }
    if (inflight[key]) { inflight[key].push(done); return; }
    inflight[key] = [done];
    function attempt(retry) {
      session.catalog(params, function (result) {
        if (result.status === 429) {
          cataloguePausedUntil = Date.now() + 5000;
          result = fail('rate_limited', 429);
        }
        if (!result.ok && retry && canRetry(result)) {
          setTimeout(function () { attempt(false); }, 650);
          return;
        }
        var callbacks = inflight[key];
        delete inflight[key];
        if (result.ok) {
          if (!cache[key]) { cacheKeys.push(key); }
          cache[key] = { at: Date.now(), result: result };
          if (cacheKeys.length > 8) { delete cache[cacheKeys.shift()]; }
        }
        callbacks.forEach(function (callback) { callback(result.ok ? null : result, result.ok ? result : null); });
      });
    }
    attempt(true);
  }

  function accountRead(route, fields, decode, done) {
    if (!transport.authenticated(jar)) { done(fail('signin')); return; }
    var snapshot = transport.cookieJar(jar);
    send(snapshot, route, fields, function (error, status, body) {
      if (error) { done(fail(error.message === 'timeout' ? 'timeout' : 'network', status)); return; }
      if (status !== 200) { done(fail(status === 401 || status === 403 ? 'signin' : 'http', status)); return; }
      if (!transport.authenticated(snapshot)) { done(fail('signin', status)); return; }
      var result = decode(body);
      done(result === null ? fail('response', status) : null, result);
    });
  }

  function notificationData(body) {
    var result;
    try { result = JSON.parse(body); }
    catch (ignored) { return null; }
    var message = result && result.type === 'success' && result.message;
    if (!message || !Array.isArray(message.items)) { return null; }
    return { items: message.items, unread: typeof message.unreaded === 'number' ? message.unreaded : null };
  }

  function sessionOperation(method, params, callback) {
    session[method](params, function (result) { callback(result.ok ? null : result, result); });
  }

  return {
    servers: servers,
    signIn: function (login, password, done) { sessionOperation('signIn', { login: login, password: password }, done); },
    restore: function (done) { sessionOperation('status', {}, done); },
    logout: function (done) { sessionOperation('logout', {}, done); },
    catalog: function (params, done) { readCatalog(params || { page: 1 }, done); },
    search: function (query, page, done) { readCatalog({ query: query, page: page || 1 }, done); },
    catalogByRating: function (params, done) {
      catalogOptions.ratingBatch(send, params || {}, function (status, result) { done(status.ok ? null : status, result); });
    },
    translationFilters: function (params, done) {
      catalogOptions.translationFilters(send, params, function (status, result) { done(status.ok ? null : status, result); });
    },
    profile: function (done) { accountRead('/film/', null, profileFlags, done); },
    notifications: function (page, done) {
      if (typeof page !== 'number' || page !== Math.floor(page) || page < 1 || page > 5000) {
        done(fail('options')); return;
      }
      accountRead('/api/notifications/get', { page: String(page) }, notificationData, done);
    },
    sources: function (card, done) {
      if (!card || typeof card.page !== 'string') { done(fail('options')); return; }
      sessionOperation('videos', card, done);
    }
  };
}

module.exports = { createClient: createClient, profileFlags: profileFlags };
