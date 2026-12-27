'use strict';

var hosts = require('./hosts');
var transport = require('./transport');
var catalog = require('./catalog');
var builtIn = hosts.builtIn;
var maxSaved = 8;

function settingsFrom(data) {
  data = data || {};
  var custom = [];
  if (Array.isArray(data.custom)) {
    data.custom.slice(0, maxSaved).forEach(function (value) {
      var name = hosts.normalize(value);
      if (name && builtIn.indexOf(name) < 0 && custom.indexOf(name) < 0) { custom.push(name); }
    });
  }
  var manual = hosts.normalize(data.manual);
  var priority = builtIn.concat(custom).indexOf(data.priority) >= 0 ? data.priority : '';
  return { mode: data.mode === 'manual' && manual ? 'manual' : 'auto', manual: manual, custom: custom, priority: priority };
}

function create(send, store, sessionFor) {
  var settings = settingsFrom(store.read());
  var selected = '';
  var pending = null;
  var configuring = false;
  var revision = Date.now() * 1000;
  var failed = Object.create(null);

  function siteResult(result) {
    result.site = selected;
    result.siteVersion = revision;
    return result;
  }

  function snapshot(ok, code) {
    return siteResult({ ok: ok, code: code, settings: settingsFrom(settings) });
  }

  function candidates() {
    if (settings.mode === 'manual') { return [settings.manual]; }
    return settings.priority ? [settings.priority].concat(builtIn.filter(function (host) { return host !== settings.priority; })) : builtIn.slice();
  }

  function probe(host, done) {
    send(host, transport.cookieJar(), '/film/', null, function (error, status, html) {
      if (error || status !== 200) { done(error && error.message === 'timeout' ? 'timeout' : error ? 'network' : 'http'); return; }
      done(typeof html === 'string' && /\/templates\/Filmix\/media\/public\//i.test(html) &&
        /\b(?:name|id)=["']login_name["']/i.test(html) && catalog.extract(html).cards ? '' : 'site_format');
    }, undefined, 'probe');
  }

  function choose(done) {
    if (selected) { done(selected); return; }
    if (pending) { pending.listeners.push(done); return; }
    var list = candidates();
    // A service may stop while a movie plays. Restore the already authorized host,
    // rather than silently moving the user to a guest session on another mirror.
    if (settings.mode === 'auto') {
      var savedHost = list.filter(function (host) {
        var session = sessionFor(host);
        return session.hasSavedSession && session.hasSavedSession();
      })[0];
      if (savedHost) { selected = savedHost; revision += 1; done(savedHost); return; }
    }
    var request = pending = { listeners: [done] };
    function finish(host) {
      pending = null;
      if (host) { selected = host; revision += 1; }
      request.listeners.forEach(function (listener) { listener(host); });
    }
    function next() {
      while (list.length && failed[list[0]] > Date.now()) { list.shift(); }
      if (!list.length) { finish(''); return; }
      var host = list.shift();
      probe(host, function (code) {
        if (pending !== request) { return; }
        if (!code) { finish(host); return; }
        failed[host] = Date.now() + 20000;
        next();
      });
    }
    next();
  }

  function siteSettings(data, respond) {
    var action = data.action;
    if (!action) { respond(snapshot(true)); return; }
    if (configuring) { respond(snapshot(false, 'busy')); return; }
    var draft = settingsFrom(settings);
    var host = hosts.normalize(data.host);
    var inList = builtIn.concat(draft.custom).indexOf(host) >= 0;
    function persist(verified) {
      if (!store.write(draft)) { configuring = false; respond(snapshot(false, 'storage')); return; }
      var previous = pending;
      pending = null;
      selected = verified || '';
      settings = draft;
      failed = Object.create(null);
      revision += 1;
      if (previous) { previous.listeners.forEach(function (listener) { listener(''); }); }
      choose(function (active) { configuring = false; respond(snapshot(!!active, active ? '' : 'network')); });
    }
    if (action === 'select' && (data.mode === 'auto' || inList || (host && host === draft.manual))) {
      draft.mode = data.mode === 'auto' ? 'auto' : 'manual';
      if (draft.mode === 'manual') { draft.manual = host; }
    } else if (action === 'priority' && (!data.host || inList)) {
      draft.priority = host;
      draft.mode = 'auto';
    } else if (action === 'remove' && draft.custom.indexOf(host) >= 0) {
      draft.custom = draft.custom.filter(function (value) { return value !== host; });
      if (draft.priority === host) { draft.priority = ''; }
      if (draft.manual === host) { draft.manual = ''; draft.mode = 'auto'; }
    } else if ((action === 'use' || action === 'add') && host) {
      if (action === 'add' && !inList) {
        if (draft.custom.length >= maxSaved) { respond(snapshot(false, 'site_limit')); return; }
        draft.custom.push(host);
      }
      draft.manual = host;
      draft.mode = 'manual';
      configuring = true;
      probe(host, function (code) {
        if (code) { configuring = false; respond(snapshot(false, code)); return; }
        persist(host);
      });
      return;
    } else { respond(snapshot(false, 'site_address')); return; }
    configuring = true;
    persist();
  }

  function invoke(method, data, respond) {
    var pool = method === 'catalog' && data.featuredPool === true;
    var switching = !pool && (method === 'catalog' || method === 'facets');
    var pinned = pool || method === 'signIn' || method === 'logout' || (method === 'rating' && data.direction !== undefined);
    if (pinned && (!selected || data.site !== selected || configuring)) {
      respond(siteResult({ ok: false, code: 'site_changed' })); return;
    }
    if (pinned) { use(selected); }
    else { choose(use); }

    function use(host) {
      if (!host) { respond(siteResult({ ok: false, code: 'network' })); return; }
      var at = revision;
      var session = sessionFor(host);
      session[method](data, function (result) {
        if (selected !== host || at !== revision) { respond(siteResult({ ok: false, code: 'site_changed' })); return; }
        if (switching && settings.mode === 'auto' && !(session.hasSavedSession && session.hasSavedSession()) &&
            !result.ok && (result.code === 'network' || result.code === 'timeout' ||
            result.status === 403 || result.status >= 500)) {
          failed[host] = Date.now() + 60000;
          selected = '';
          revision += 1;
          choose(use);
          return;
        }
        respond(siteResult(result));
      });
    }
  }

  return { settings: siteSettings, invoke: invoke };
}

module.exports = create;
