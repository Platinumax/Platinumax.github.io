(function (window) {
  'use strict';

  function attach(mobile, log, storage, onProfile, onSiteChange) {
    if (typeof window.PalmServiceBridge !== 'function') { return mobile; }
    var siteState = 'guest';
    var siteRemembered = false;
    var siteDiagnostic = '';
    var checked = false;
    var statusListeners = null;
    var siteProfile = null;
    var profileVersion = 0;
    var rememberedTrace = [];
    var site = '';
    var revision = 0;
    var settings = { mode: 'auto', manual: '', priority: '', custom: [] };
    var pendingSettings = false;
    var plans = { free: 'Free', pro: 'PRO', pro_plus: 'PRO+', loyal: 'LOYAL' };

    function keepTrace(entries) {
      if (!Array.isArray(entries)) { return; }
      var present = Object.create(null);
      rememberedTrace = entries.concat(rememberedTrace).filter(function (entry) {
        var key = [entry.at, entry.ms, entry.method, entry.url, entry.status, entry.request].join('\n');
        if (present[key]) { return false; }
        present[key] = true;
        return true;
      }).sort(function (a, b) { return b.at - a.at; }).slice(0, 18);
    }

    function profileAfter(method, error) {
      var version = ++profileVersion;
      if (siteState !== 'active' || method === 'signIn') { siteProfile = null; }
      if (error || siteState !== 'active' || method === 'logout') { return; }
      call('profile', {}, function (failure, result) {
        if (failure || version !== profileVersion || siteState !== 'active' || !result.profile) { return; }
        siteProfile = result.profile;
        if (onProfile) { onProfile(); }
      });
    }

    function call(method, data, done) {
      var bridge;
      var timer = window.setTimeout(function () { finish({ code: 'service' }); },
        /^(status|catalog|facets|siteSettings)$/.test(method) ? 65000 : 36000);
      var finished = false;
      function finish(error, result) {
        if (finished) { return; }
        finished = true;
        window.clearTimeout(timer);
        if (bridge) { bridge.onservicecallback = null; }
        if (result && result.siteVersion && result.siteVersion < revision) { done({ code: 'site_changed' }); return; }
        if (result) { keepTrace(result.recentTrace); }
        var previous = site;
        if (result && result.siteVersion) { revision = result.siteVersion; }
        if (result && result.settings) { settings = result.settings; }
        if (result && typeof result.site === 'string' && (result.site || !error || !site)) { site = result.site; }
        else if (!site && !error && method === 'status') { site = 'filmix.gg'; }
        if (previous !== site) {
          siteState = 'guest'; siteRemembered = false; siteProfile = null; profileVersion += 1; siteDiagnostic = '';
        }
        if (result && typeof result.active === 'boolean' && method !== 'profile') {
          siteRemembered = result.remembered === true;
          // A restarted service may know the saved cookies but not have checked
          // its in-memory profile yet. Do not turn that into an apparent logout.
          if (siteState !== 'active' || result.active || !siteRemembered || method === 'status' || method === 'logout') {
            siteState = result.active === true ? 'active' : siteRemembered ? 'saved' : 'guest';
          }
        }
        if (method === 'status' || method === 'signIn' && !error || method === 'logout' && !error) { profileAfter(method, error); }
        var status = result && result.status;
        var label = site ? site.charAt(0).toUpperCase() + site.slice(1) : 'Filmix';
        siteDiagnostic = method === 'signIn' ? label + ' · ' + (status ? 'HTTP ' + status + ' · ' : '') +
          (error ? 'вход не выполнен' : 'сеанс проверен') : siteDiagnostic;
        if (method === 'catalog') {
          log('Каталог ' + label, error ? 'Код: ' + error.code + (status ? ' · HTTP ' + status : '') : 'Карточки получены от сайта');
        } else if (method === 'videos') {
          var phase = result && result.phase === 'card' ? ' · карточка' : result && result.phase === 'player' ? ' · плеер' : '';
          log('Источники ' + label, error ? 'Код: ' + error.code + (status ? ' · HTTP ' + status : '') + phase : 'Получены от сайта');
        } else if (method === 'rating') {
          log('Рейтинг ' + label, error ? 'Код: ' + error.code + (status ? ' · HTTP ' + status : '') : 'Подтверждён сайтом');
        } else if (method !== 'profile' && method !== 'trace' && method !== 'facets' && method !== 'siteSettings' &&
            (method !== 'status' || error || siteRemembered)) {
          log('Сеанс ' + label, error ? 'Код: ' + error.code : method === 'logout' ? 'Завершён на телевизоре' : 'Подтверждён сервером');
        }
        if (previous !== site && onSiteChange) { onSiteChange(previous, site); }
        if (previous && previous !== site && site && method !== 'status' && method !== 'siteSettings') {
          window.setTimeout(function () { checkStatus(function () {}); }, 0);
        }
        done(error, result);
      }
      try {
        bridge = new window.PalmServiceBridge();
        bridge.onservicecallback = function (raw) {
          var result;
          try { result = JSON.parse(raw); } catch (ignore) { finish({ code: 'service' }); return; }
          if (!result || result.returnValue !== true) { finish({ code: 'service' }); return; }
          var code = /^(busy|catalog_options|credentials|http|locked|network|playlist|response|search_short|signin|site_address|site_changed|site_format|site_limit|storage|timeout|vote)$/.test(result.code) ? result.code : 'response';
          finish(result.ok === true ? null : { code: code, status: result.status || 0 }, result);
        };
        bridge.call('luna://io.github.platinumax.vfm.session/' + method, JSON.stringify(data));
      } catch (ignore) { finish({ code: 'service' }); }
    }

    function checkStatus(done) {
      if (statusListeners) { statusListeners.push(done); return; }
      statusListeners = [done];
      var retries = [250, 600, 1300];
      function inspect() {
        call('status', {}, function (error) {
          if (error && (error.code === 'busy' || error.code === 'site_changed') && retries.length) {
            window.setTimeout(inspect, retries.shift());
            return;
          }
          checked = !error || error.code === 'signin';
          var listeners = statusListeners;
          statusListeners = null;
          listeners.forEach(function (listener) { listener(error); });
        });
      }
      inspect();
    }

    return {
      supportsSite: true,
      site: function () { return site; },
      settings: function () { return settings; },
      readSites: function (done) { call('siteSettings', {}, done); },
      changeSite: function (data, done) {
        if (pendingSettings) { done({ code: 'busy' }); return; }
        pendingSettings = true;
        call('siteSettings', data, function (error) {
          pendingSettings = false;
          if (!error && site) { checkStatus(function () {}); }
          done(error);
        });
      },
      diagnostic: function () { return siteDiagnostic || mobile.diagnostic(); },
      traces: function (done) {
        call('trace', {}, function (error, result) {
          if (!error && result) { keepTrace(result.entries); }
          mobile.traces(function (entries) {
            done(entries.concat(rememberedTrace).sort(function (a, b) {
              return b.at - a.at;
            }).slice(0, 18));
          });
        });
      },
      account: function () {
        var fallback = mobile.account();
        if (statusListeners && siteState !== 'active' && fallback !== 'active') { return 'restoring'; }
        return siteState === 'guest' ? fallback : siteState;
      },
      profile: function () {
        if (siteState === 'guest') { return mobile.profile(); }
        var plan = siteProfile && siteProfile.plan;
        return { name: siteProfile && siteProfile.name || 'Аккаунт',
          subscription: plans[plan] || 'Тариф уточняется', plan: plan || '', website: true };
      },
      remembered: function () { return siteState === 'guest' ? mobile.remembered() : siteRemembered; },
      refresh: function (done) {
        if (checked && siteState === 'guest' && !statusListeners) { mobile.refresh(done); return; }
        checkStatus(function (error) {
          if (!error && siteState === 'guest' && mobile.account() === 'saved') { mobile.refresh(done); return; }
          done(error);
        });
      },
      initializeSite: function (done) {
        if (checked) { done(null); return; }
        checkStatus(done);
      },
      signIn: function (login, password, done, useMobile, confirmedSite) {
        siteDiagnostic = '';
        if (useMobile) { mobile.signIn(login, password, done); return; }
        function start() {
          if (!site || confirmedSite !== site || pendingSettings) { done({ code: 'site_changed' }); return; }
          call('signIn', { login: login, password: password, site: confirmedSite }, done);
        }
        if (statusListeners) { statusListeners.push(start); }
        else { start(); }
      },
      logout: function (done) {
        if (siteState !== 'guest') { call('logout', { site: site }, done); return; }
        mobile.logout();
        done(null);
      },
      catalog: window.VFMSiteCatalog.create(call, mobile.catalog, storage, function () {
        return site || (settings.mode === 'manual' ? settings.manual : '');
      }),
      collection: function (data, done) { window.VFMSiteCatalog.loadCollection(call, data, done); },
      facets: function (done) { call('facets', {}, done); },
      rate: function (card, direction, done) {
        if (siteState !== 'active' || !site) { done({ code: 'signin' }); return; }
        call('rating', { id: card.id, page: card.page, direction: direction, site: site }, done);
      },
      videos: function (id, done, card) {
        if (!card || !card.page) { mobile.videos(id, done); return; }
        function load(error) {
          if (siteState !== 'active') {
            if (error && error.code !== 'signin' && (siteState === 'saved' || error.code === 'busy')) { done(error); }
            else { mobile.videos(id, done); }
            return;
          }
          call('videos', { id: id, page: card.page }, function (failure, result) {
            if (failure && failure.code === 'playlist') { mobile.videos(id, done); return; }
            done(failure, result && result.tracks);
          });
        }
        if (siteState !== 'active' && (statusListeners || !checked || siteState === 'saved')) { checkStatus(load); }
        else { load(null); }
      }
    };
  }

  window.VFMSiteAccount = { attach: attach };
}(window));
