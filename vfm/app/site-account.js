(function (window) {
  'use strict';

  function attach(mobile, log) {
    if (typeof window.PalmServiceBridge !== 'function') { return mobile; }
    var siteState = 'guest';
    var siteRemembered = false;
    var siteDiagnostic = '';
    var checked = false;

    function call(method, data, done) {
      var bridge;
      var timer = window.setTimeout(function () { finish({ code: 'service' }); }, 36000);
      var finished = false;
      function finish(error, result) {
        if (finished) { return; }
        finished = true;
        window.clearTimeout(timer);
        if (bridge) { bridge.onservicecallback = null; }
        if (result) {
          siteRemembered = result.remembered === true;
          siteState = result.active === true ? 'active' : siteRemembered ? 'saved' : 'guest';
        }
        var status = result && result.status;
        siteDiagnostic = method === 'signIn' ? 'Filmix.gg · ' + (status ? 'HTTP ' + status + ' · ' : '') +
          (error ? 'вход не выполнен' : 'сеанс проверен') : siteDiagnostic;
        if (method !== 'status' || error || siteRemembered) {
          log('Сеанс Filmix.gg', error ? 'Код: ' + error.code : method === 'logout' ? 'Завершён на телевизоре' : 'Подтверждён сервером');
        }
        done(error);
      }
      try {
        bridge = new window.PalmServiceBridge();
        bridge.onservicecallback = function (raw) {
          var result;
          try { result = JSON.parse(raw); } catch (ignore) { finish({ code: 'service' }); return; }
          if (!result || result.returnValue !== true) { finish({ code: 'service' }); return; }
          var code = /^(busy|credentials|http|network|response|signin|storage|timeout)$/.test(result.code) ? result.code : 'response';
          finish(result.ok === true ? null : { code: code, status: result.status || 0 }, result);
        };
        bridge.call('luna://io.github.platinumax.vfm.session/' + method, JSON.stringify(data));
      } catch (ignore) { finish({ code: 'service' }); }
    }

    return {
      supportsSite: true,
      diagnostic: function () { return siteDiagnostic || mobile.diagnostic(); },
      account: function () { return siteState === 'guest' ? mobile.account() : siteState; },
      profile: function () {
        return siteState === 'guest' ? mobile.profile() : { name: 'Filmix.gg', subscription: 'Сеанс сайта', website: true };
      },
      remembered: function () { return siteState === 'guest' ? mobile.remembered() : siteRemembered; },
      refresh: function (done) {
        if (checked && siteState === 'guest') { mobile.refresh(done); return; }
        checked = true;
        call('status', {}, function (error) {
          if (!error && siteState === 'guest' && mobile.account() === 'saved') { mobile.refresh(done); return; }
          done(error);
        });
      },
      initializeSite: function (done) {
        if (checked) { done(null); return; }
        checked = true;
        call('status', {}, done);
      },
      signIn: function (login, password, done, useMobile) {
        siteDiagnostic = '';
        if (useMobile) { mobile.signIn(login, password, done); return; }
        call('signIn', { login: login, password: password }, done);
      },
      logout: function (done) {
        if (siteState !== 'guest') { call('logout', {}, done); return; }
        mobile.logout();
        done(null);
      },
      catalog: mobile.catalog,
      videos: mobile.videos
    };
  }

  window.VFMSiteAccount = { attach: attach };
}(window));
