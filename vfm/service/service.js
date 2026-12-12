'use strict';

var Service = require('webos-service');
var createSession = require('./session');
var createStore = require('./store');
var transport = require('./transport');
var appId = 'io.github.platinumax.vfm';
var service = new Service(appId + '.session');
var session = createSession(transport.request, createStore('/media/internal/.' + appId));

Object.keys(session).forEach(function (method) {
  service.register(method, function (message) {
    if (message.sender !== appId || message.isSubscription) {
      message.respond({ returnValue: false, errorText: 'Forbidden' });
      return;
    }
    session[method](message.payload || {}, function (result) {
      result.returnValue = true;
      message.respond(result);
    });
  });
});
