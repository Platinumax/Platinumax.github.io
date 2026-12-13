'use strict';

var Service = require('webos-service');
var createSession = require('./session');
var createStore = require('./store');
var transport = require('./transport');
var trace = require('./trace').create('filmix.gg');
var appId = 'io.github.platinumax.vfm';
var service = new Service(appId + '.session');
var session = createSession(function (jar, route, fields, done, page, mode) {
  var started = Date.now();
  return transport.request(jar, route, fields, function (error, status, body, location) {
    trace.add(fields ? 'POST' : 'GET', route, started, fields, error, status, body);
    done(error, status, body, location);
  }, page, mode);
}, createStore('/media/internal/.' + appId));
session.trace = function (data, respond) { respond({ ok: true, entries: trace.list() }); };

Object.keys(session).forEach(function (method) {
  service.register(method, function (message) {
    if (message.sender !== appId || message.isSubscription) {
      message.respond({ returnValue: false, errorText: 'Forbidden' });
      return;
    }
    session[method](message.payload || {}, function (result) {
      result.returnValue = true;
    if (method !== 'trace' && method !== 'logout') { result.recentTrace = trace.list().slice(0, method === 'videos' ? 12 : 3); }
      message.respond(result);
    });
  });
});
