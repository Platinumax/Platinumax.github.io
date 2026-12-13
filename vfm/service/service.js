'use strict';

var Service = require('webos-service');
var createSession = require('./session');
var createStore = require('./store');
var createSites = require('./sites');
var transport = require('./transport');
var trace = require('./trace').create('filmix.gg');
var appId = 'io.github.platinumax.vfm';
var service = new Service(appId + '.session');
var location = '/media/internal/.' + appId;
var sessions = Object.create(null);

function send(host, jar, route, fields, done, page, mode) {
  var started = Date.now();
  return transport.request(jar, route, fields, function (error, status, body, location) {
    trace.add(fields ? 'POST' : 'GET', route, started, fields, error, status, body, host);
    done(error, status, body, location);
  }, page, mode, host);
}

function sessionFor(host) {
  if (!sessions[host]) {
    var file = host === 'filmix.gg' ? undefined : 'filmix-session-' + host + '.json';
    sessions[host] = createSession(function (jar, route, fields, done, page, mode) {
      send(host, jar, route, fields, done, page, mode);
    }, createStore(location, file), host);
  }
  return sessions[host];
}

var sites = createSites(send, createStore(location, 'filmix-sites.json'), sessionFor);

['signIn', 'catalog', 'facets', 'profile', 'videos', 'rating', 'status', 'logout', 'trace', 'siteSettings'].forEach(function (method) {
  service.register(method, function (message) {
    if (message.sender !== appId || message.isSubscription) {
      message.respond({ returnValue: false, errorText: 'Forbidden' });
      return;
    }
    var data = message.payload || {};
    function reply(result) {
      result.returnValue = true;
      if (method !== 'trace' && method !== 'logout') { result.recentTrace = trace.list().slice(0, method === 'videos' ? 12 : 3); }
      message.respond(result);
    }
    if (method === 'trace') { reply({ ok: true, entries: trace.list() }); }
    else if (method === 'siteSettings') { sites.settings(data, reply); }
    else { sites.invoke(method, data, reply); }
  });
});
