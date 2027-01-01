(function (window, document, core, filmix) {
  'use strict';

  var screen = document.getElementById('screen');
  var topbar = document.getElementById('topbar');
  var footer = document.getElementById('footer');
  var buildLabel = document.getElementById('build-label');
  var shell = document.getElementById('shell');
  var boot = window.VFMStart;
  var storage;
  try { storage = core.makeStorage(window.localStorage); } catch (error) { storage = core.makeStorage(null); }
  var api = window.VFMSiteAccount.attach(filmix.create(filmix.transport, storage, log), log, storage, function () {
    if (view.name === 'account' && api.account() === 'active') { render(focusKey()); }
    else { refreshAccountChrome(); }
  }, websiteChanged);
  var loadMetadata = filmix.createMetadata(log, storage);
  var view = { name: 'catalog', page: 1, category: '', genre: '', query: '', initialFeaturedFocus: true };
  var stack = [];
  var activePlayer = null;
  var catalogWindow = 72;
  var featuredLimit = 100;
  var featuredRequestedSites = Object.create(null);
  var featuredCheckInterval = 30000;
  var featuredRetry = 5 * 60 * 1000;
  var restoreError = null;
  var catalogFacets = null;
  var facetListeners = null;
  var choicePopup = null;
  var seekSteps = [1, 5, 10, 30, 60];
  // Sub-second native seeking proved too imprecise on legacy television decoders.
  function seekStepLabel(step) {
    return String(step).replace('.', ',') + ' сек';
  }
  var seekStep = storage.get('seekStep', 10);
  var preferredQualityCap = core.qualityCap(storage.get('preferredQuality', 1080));
  var theme = storage.get('theme', 'dark') === 'light' ? 'light' : 'dark';
  var hideWatched = storage.get('hideWatched', false) === true;
  var completedMovies = core.list(storage.get('completedMovies', []));
  var reviewedMovies = core.list(storage.get('reviewedMovies', []));
  // Retain completed films from existing local history even after that history rolls over.
  history().forEach(function (entry) {
    if (core.completedMovie(entry)) { rememberReviewedMovie('completedMovies', completedMovies, entry.item, true); }
  });

  var timelineHoldSteps = [60, 120, 240, 420];
  var timelineHoldDelay = 350;
  var timelineHoldInterval = 250;
  var timerNow = window.performance && typeof window.performance.now === 'function' ?
    function () { return window.performance.now(); } : Date.now;
  var legacyPauseFrame = /Chrome\/38\./.test(window.navigator.userAgent) && /Web[O0]S|WebAppManager/i.test(window.navigator.userAgent);
  if (typeof seekStep === 'number' && seekStep > 0 && seekStep < 1) { seekStep = 1; storage.set('seekStep', seekStep); }
  if (seekSteps.indexOf(seekStep) === -1) { seekStep = 10; }

  var examples = [
    { id: 100000001, title: 'Спектр', description: 'Цветовая шкала и звуковой сигнал для проверки изображения, звука и перемотки.',
      genres: ['Диагностика'], example: true, series: false },
    { id: 100000002, title: 'Контрольный сериал', description: 'Два сезона, две серии и два варианта звука на одном тестовом видео.',
      genres: ['Диагностика'], example: true, series: true }
  ];

  function el(tag, className, text, parent) {
    var node = document.createElement(tag);
    if (className) { node.className = className; }
    if (text !== undefined && text !== null) { node.textContent = text; }
    if (parent) { parent.appendChild(node); }
    return node;
  }

  function button(parent, key, title, action, className) {
    var node = el('button', className || 'button secondary', title, parent);
    node.type = 'button';
    node.setAttribute('data-key', key);
    node.addEventListener('click', action);
    return node;
  }

  function log(section, message) {
    boot.log(section, message);
  }

  function message(error) {
    if (!error) { return ''; }
    if (error.code === 'timeout') { return 'Filmix не ответил вовремя. Повторите попытку.'; }
    if (error.code === 'network') { return 'Нет доступа к Filmix по HTTPS. Проверьте сеть и дату телевизора. Подробности в диагностике.'; }
    if (error.code === 'credentials') { return 'Введите логин и пароль Filmix.'; }
    if (error.code === 'vote') { return 'Filmix не принял голос. Сохранён последний подтверждённый рейтинг.'; }
    if (error.code === 'site_address') { return 'Введите домен или HTTPS-адрес без пути и порта.'; }
    if (error.code === 'site_format') { return 'На этом адресе не найден совместимый веб-каталог Filmix.'; }
    if (error.code === 'site_limit') { return 'Список своих адресов заполнен. Удалите один адрес перед добавлением.'; }
    if (error.code === 'site_changed') { return 'Адрес Filmix изменился. Проверьте его и повторите действие.'; }
    if (error.code === 'search_short') { return 'Введите не менее двух символов для поиска.'; }
    if (error.code === 'busy') { return 'Запрос входа уже выполняется.'; }
    if (error.code === 'service') { return 'Служба входа VFM недоступна. Проверьте установку IPK или выберите вход через ТВ API.'; }
    if (error.code === 'storage') { return 'Не удалось удалить сохранённый сеанс с телевизора.'; }
    if (error.code === 'locked') { return 'Filmix сообщил, что это видео заблокировано.'; }
    if (error.code === 'signin' || error.status === 401 || error.status === 403) { return 'Filmix отклонил вход или доступ. Проверьте данные и подписку либо войдите снова.'; }
    if (error.status === 429) { return 'Filmix ограничил частоту запросов. Повторите позже.'; }
    if (error.code === 'response') { return 'Filmix вернул ответ в неожиданном формате.'; }
    if (error.status >= 500) { return 'Ошибка сервера Filmix. Попробуйте позже.'; }
    return 'Filmix не принял запрос. Повторите попытку позже.';
  }

  function title(text, subtitle) {
    el('h1', '', text, screen);
    if (subtitle) { el('p', 'lede', subtitle, screen); }
  }

  function notice(parent, text, alert) {
    var node = el('p', 'notice', text, parent);
    node.setAttribute('role', alert ? 'alert' : 'status');
    return node;
  }

  function focusKey() {
    return document.activeElement && document.activeElement.getAttribute('data-key');
  }

  function focusables(scope) {
    return Array.prototype.filter.call(scope.querySelectorAll('[data-key]'), function (node) {
      var bounds = node.getBoundingClientRect();
      return !node.disabled && bounds.right > bounds.left && bounds.bottom > bounds.top;
    });
  }

  function ensureFocus(key) {
    var nodes = focusables(shell);
    var target = nodes.filter(function (node) { return node.getAttribute('data-key') === key; })[0];
    target = target || focusables(screen)[0] || nodes[0];
    if (target) { focusAndReveal(target); }
  }

  function focusAndReveal(node) {
    node.focus();
    reveal(node);
    window.requestAnimationFrame(function () {
      if (document.activeElement === node && shell.contains(node)) { reveal(node); }
    });
  }

  function revealWithin(scroller, node, margin) {
    var bounds = node.getBoundingClientRect();
    var top = scroller.getBoundingClientRect().top;
    var height = scroller.clientHeight;
    if (bounds.top < top + margin || bounds.height > height - margin * 2) {
      scroller.scrollTop += bounds.top - top - margin;
    } else if (bounds.bottom > top + height - margin) {
      scroller.scrollTop += bounds.bottom - top - height + margin;
    }
  }

  function reveal(node) {
    // Navigation lives in a fixed header, not in the scrolling content area.
    if (topbar.contains(node)) { return; }
    var parent = node.parentNode;
    while (parent && parent !== shell) {
      if (parent.hasAttribute && parent.hasAttribute('data-scroll-region')) {
        revealWithin(parent, node, 7);
        node = parent;
        break;
      }
      parent = parent.parentNode;
    }
    revealWithin(shell, node, 12);
  }

  function enter(next) {
    if (view.name === 'details') { view.playRequested = false; }
    if (homeCatalogue(next)) { next.initialFeaturedFocus = true; }
    stack.push({ view: view, key: focusKey(), y: shell.scrollTop });
    if (stack.length > 8) { stack.shift(); }
    view = next;
    shell.scrollTop = 0;
    render();
  }

  function back() {
    if (choicePopup) { closeChoices(true); return; }
    if (view.name === 'details') { view.playRequested = false; }
    var leavingPlayback = !!activePlayer;
    if (leavingPlayback) { stopPlayer(); }
    var previous = stack.pop();
    if (!previous) {
      enter({ name: 'exit' });
      return;
    }
    view = previous.view;
    if (leavingPlayback && view.name === 'details' && previous.key === 'watch') { view.promotePlaybackFocus = true; }
    render(previous.key);
    shell.scrollTop = previous.y;
    if (shell.contains(document.activeElement)) { reveal(document.activeElement); }
    if (leavingPlayback && api.supportsSite && api.remembered()) { restoreSession(true); }
  }

  function tab(name) {
    if (activePlayer) { stopPlayer(); }
    if (view.name === name) { return; }
    enter({ name: name, page: 1, category: '', genre: '', query: '' });
  }

  function syncHeader() {
    shell.style.top = view.name === 'player' ? '0px' : (topbar.offsetHeight || 77) + 'px';
  }

  function renderChrome() {
    topbar.textContent = '';
    footer.textContent = '';
    var brand = el('div', 'brand', 'VFM', topbar);
    el('small', '', 'Vlas Filmix', brand);
    var nav = el('nav', 'nav', null, topbar);
    [['catalog', 'Каталог'], ['search', 'Поиск'], ['history', 'История'], ['diagnostics', 'Диагностика'],
      ['account', '']].forEach(function (item) {
      var style = view.name === item[0] || item[0] === 'catalog' && view.name === 'collections' ? 'active' : '';
      if (item[0] === 'account') { style += ' account'; }
      button(nav, 'nav-' + item[0], item[1], function () { tab(item[0]); }, style || 'nav-item');
    });
    refreshAccountChrome();
    syncHeader();
    footer.appendChild(buildLabel);
    el('span', '', 'Стрелки — выбор     ·     OK — открыть     ·     Back — назад', footer);
  }

  function refreshAccountChrome() {
    var account = topbar.querySelector('[data-key="nav-account"]');
    if (!account) { return; }
    var state = api.account();
    account.title = '';
    account.removeAttribute('aria-label');
    if (state !== 'active') {
      account.textContent = state === 'guest' ? 'Войти в Filmix' : state === 'restoring' ? 'Проверяем сеанс…' : 'Проверить сеанс';
      syncHeader();
      return;
    }
    var profile = api.profile();
    account.textContent = '';
    account.title = profile.name + ' · ' + profile.subscription;
    account.setAttribute('aria-label', account.title);
    el('span', 'account-name', profile.name, account);
    if (profile.plan === 'pro' || profile.plan === 'pro_plus') {
      el('span', 'account-plan account-badge', profile.plan === 'pro_plus' ? 'PRO+' : 'PRO', account)
        .setAttribute('data-plan', profile.plan);
    } else { el('span', 'account-plan', ' · ' + profile.subscription, account); }
    syncHeader();
  }

  function applyTheme() {
    // The video and its controls always use the dark palette; the preference remains saved.
    document.documentElement.setAttribute('data-theme', view.name === 'player' ? 'dark' : theme);
  }

  function render(key) {
    if (choicePopup && choicePopup.owner !== view) { closeChoices(false); }
    buildLabel.hidden = view.name !== 'catalog';
    scheduleVotes();
    screen.textContent = '';
    shell.className = view.name === 'player' ? 'player' : '';
    applyTheme();
    renderChrome();
    if (view.name === 'catalog' || view.name === 'search') { showCatalog(); }
    if (view.name === 'collections') { showCollections(); }
    if (view.name === 'details') { showDetails(); }
    if (view.name === 'history') { showHistory(); }
    if (view.name === 'voice-favorites') { showVoiceFavorites(); }
    if (view.name === 'diagnostics') { showDiagnostics(); }
    if (view.name === 'trace') { showTrace(); }
    if (view.name === 'examples') { showExamples(); }
    if (view.name === 'account') { showAccount(); }
    if (view.name === 'sites') { showSites(); }
    if (view.name === 'player') { showPlayer(); }
    if (view.name === 'exit') { showExit(); }
    if (!choicePopup) {
      if (homeCatalogue(view) && view.initialFeaturedFocus && !view.filtersOpen) {
        var firstFeatured = screen.querySelector('.featured-card[data-featured-slot="0"]');
        if (firstFeatured) {
          key = firstFeatured.getAttribute('data-key');
          view.initialFeaturedFocus = false;
        }
      }
      if (view.name === 'details' && view.promotePlaybackFocus) {
        if (key === 'watch' || !key) { key = view.primaryPlaybackKey || 'watch'; }
        view.promotePlaybackFocus = false;
      }
      ensureFocus(key || (view.name === 'catalog' ? 'cat-all' : view.name === 'player' ? 'toggle' :
        view.name === 'collections' ? 'collection-' + (view.kind === 'playlist' ? 'back' : view.kind) :
        view.name === 'details' ? (view.primaryPlaybackKey || 'watch') : ''));
    }
  }

  function catalogLoad(page, replace, start) {
    var current = view;
    var request = (current.request || 0) + 1;
    if (current.loading && !start) { return; }
    current.request = request;
    current.loading = true;
    current.error = null;
    current.retry = { page: page, replace: replace };
    var filters = Object.create(current);
    filters.catalogActive = function () { return current.request === request; };
    var startFocus = current.resetFocus;
    current.resetFocus = '';
    if (startFocus) { shell.scrollTop = 0; }
    render(startFocus || focusKey());
    api.catalog(current.query, page, function (error, result) {
      if (current.request !== request) { return; }
      current.loading = false;
      current.error = error;
      var focus = focusKey();
      if (!error) {
        var existing = replace || !current.result ? [] : current.result.items;
        var seen = {};
        existing.forEach(function (item) { seen[item.id] = true; });
        if (replace && current.page && page > current.page && current.result) {
          current.result.items.forEach(function (item) { seen[item.id] = true; });
        }
        var unique = result.items.filter(function (item) {
          if (seen[item.id]) { return false; }
          seen[item.id] = true;
          return true;
        });
        var featured = result.featured && result.featured.length ? result.featured : page > 1 && current.result && current.result.featured;
        current.result = { items: existing.concat(unique), next: result.next, cached: result.cached, featured: featured, filtered: result.filtered };
        if (page === 1) { current.featuredShelf = null; }
        current.filterCursor = result.cursor || null;
        if (!result.filtered && !current.category && /^rating-/.test(current.sort || '')) {
          current.result.items.sort(function (a, b) {
            if (!a.votes || !b.votes) { return (b.votes ? 1 : 0) - (a.votes ? 1 : 0); }
            return (a.votes.signed - b.votes.signed) * (current.sort === 'rating-asc' ? 1 : -1);
          });
        }
        current.page = page;
        if (replace || !current.firstPage) { current.firstPage = page; }
        current.genres = current.genres || [];
        unique.forEach(function (item) {
          item.genreOptions.forEach(function (genre) {
            if (current.genres.every(function (known) { return known.id !== genre.id; }) && current.genres.length < 120) {
              current.genres.push(genre);
            }
          });
        });
        if (replace && (focus === 'next' || focus === 'previous' || focus === 'retry-catalog')) {
          focus = 'cat-' + (current.category || 'all');
          if (view === current) { shell.scrollTop = 0; }
        }
      }
      if (view === current) { render(focus); }
    }, filters);
  }

  function resetCatalog(key) {
    view.page = 1;
    view.firstPage = 1;
    view.result = null;
    view.featuredShelf = null;
    view.smartFeatured = null; view.smartFeaturedNextAt = 0; view.smartFeaturedLoading = false;
    view.smartFeaturedToken = (view.smartFeaturedToken || 0) + 1;
    view.filterCursor = null;
    view.resetFocus = key;
    if (key === 'cat-all' && homeCatalogue(view)) { view.initialFeaturedFocus = true; }
    catalogLoad(1, true, true);
  }

  function catalogNext(replace) {
    if (!view.result || !view.result.next || view.loading) { return; }
    catalogLoad(view.page + 1, replace, false);
  }

  function catalogFull(current) {
    return current.result.items.length + 18 > catalogWindow || current.page - current.firstPage >= 3;
  }

  function preloadAfterFocus(node, key) {
    if (key !== 40 || (view.name !== 'catalog' && view.name !== 'search') ||
        view.loading || view.error || !view.result || catalogFull(view)) { return; }
    if (node.getAttribute('data-key') === 'next') { catalogNext(false); return; }
    var tiles = screen.querySelectorAll('.tile');
    for (var i = Math.max(0, tiles.length - 6); i < tiles.length; i += 1) {
      if (tiles[i] === node) { catalogNext(false); return; }
    }
  }

  function homeCatalogue(current) {
    return current.name === 'catalog' && !current.category && !current.genre && !current.sort &&
      !current.yearFrom && !current.yearTo && !current.country && !current.releaseType &&
      !current.qualityMin && !current.translation && !current.translationId && typeof current.scoreAbove !== 'number';
  }

  function installSmartFeatured(current, result, key) {
    var old = current.featuredShelf;
    var items = hideWatched ? core.unwatchedFeatured(result, history(), completedMovies, reviewedMovies, featuredLimit) :
      result.items.slice(0, featuredLimit);
    var offset = 0, slot = 0;
    if (old && old.items.length && items.length) {
      var selected = /^selection-(\d+)$/.exec(key || '');
      var anchor = selected ? selected[1] : String(old.items[old.offset].id);
      var oldIndex = old.items.map(function (item) { return String(item.id); }).indexOf(anchor);
      var newIndex = items.map(function (item) { return String(item.id); }).indexOf(anchor);
      if (oldIndex >= 0) { slot = (oldIndex - old.offset + old.items.length) % old.items.length; }
      if (newIndex >= 0) { offset = (newIndex - slot + items.length) % items.length; }
      else {
        offset = Math.min(old.offset, items.length - 1);
        if (selected) { key = 'selection-' + items[(offset + Math.min(slot, items.length - 1)) % items.length].id; }
      }
    }
    if (!items.length && /^selection-/.test(key || '')) { key = 'cat-all'; }
    current.smartFeatured = result;
    current.featuredShelf = items.length ? { items: items, offset: offset, nextPage: 1, smart: true, more: false } : null;
    return key;
  }

  function rememberReviewedMovie(key, ids, item, include) {
    if (!item || item.series || item.example || !core.integer(item.id)) { return false; }
    var id = String(item.id);
    var index = ids.map(String).indexOf(id);
    if ((include && index >= 0) || (!include && index < 0)) { return false; }
    if (include) { ids.unshift(id); }
    else { ids.splice(index, 1); }
    if (ids.length > 3000) { ids.splice(3000); }
    storage.set(key, ids);
    return true;
  }

  function reapplyWatchedFilter() {
    stack.forEach(function (entry) {
      var current = entry.view;
      if (homeCatalogue(current) && current.smartFeatured) {
        entry.key = installSmartFeatured(current, current.smartFeatured, entry.key);
      }
    });
    if (homeCatalogue(view) && view.smartFeatured) {
      var key = installSmartFeatured(view, view.smartFeatured, focusKey());
      if (!view.filtersOpen && !choicePopup) { render(key); }
    }
  }

  function recordSmartVote(id, votes, site) {
    if (!api.catalog.recordFeaturedVote || !site || api.site() !== site) { return; }
    var result = api.catalog.recordFeaturedVote(id, votes, site);
    if (!result) { return; }
    stack.forEach(function (entry) {
      var current = entry.view;
      if (homeCatalogue(current) && current.smartFeatured) { entry.key = installSmartFeatured(current, result, entry.key); }
    });
    if (homeCatalogue(view) && view.smartFeatured) {
      var key = installSmartFeatured(view, result, focusKey());
      if (!view.filtersOpen && !choicePopup) { render(key); }
    }
  }

  function prepareSmartFeatured(current) {
    if (!current.result || current.smartFeaturedLoading || !api.catalog.smartFeatured || !api.site || !api.site() ||
        !homeCatalogue(current) || current.filtersOpen || choicePopup || document.hidden || activePlayer || Date.now() < (current.smartFeaturedNextAt || 0)) { return; }
    var site = api.site(), force = !featuredRequestedSites[site];
    current.smartFeaturedLoading = true;
    var token = current.smartFeaturedToken || 0;
    function active() { return view === current && homeCatalogue(current) && (current.smartFeaturedToken || 0) === token &&
      !document.hidden && !activePlayer && !current.filtersOpen && !choicePopup && api.site() === site; }
    window.setTimeout(function () {
      if (!active()) { if ((current.smartFeaturedToken || 0) === token) { current.smartFeaturedLoading = false; } return; }
      api.catalog.smartFeatured(function (error, result) {
        if ((current.smartFeaturedToken || 0) !== token) { return; }
        current.smartFeaturedLoading = false;
        if (!active()) { current.smartFeaturedNextAt = 0; return; }
        if (!error && result) { featuredRequestedSites[site] = true; }
        current.smartFeaturedNextAt = error || !result ? Date.now() + (error && error.code === 'busy' ? featuredCheckInterval : featuredRetry) : result.retryAt || Date.now() + featuredRetry;
        current.smartFeaturedError = !!error;
        if (!error && result) {
          var key = installSmartFeatured(current, result, focusKey());
          if (!current.filtersOpen && !choicePopup) { render(key); }
        } else {
          var indicator = screen.querySelector('.featured-status');
          if (indicator) { indicator.textContent = 'Не удалось обновить топ фильмов'; }
        }
      }, active, force);
    }, 0);
  }

  // Only the visible home catalogue may initiate network refreshes; returning from playback
  // calls showCatalog again and immediately checks the deadline.
  window.setInterval(function () {
    if (homeCatalogue(view)) { prepareSmartFeatured(view); }
  }, featuredCheckInterval);

  function showCatalog() {
    var current = view;
    var isSearch = current.name === 'search';
    if (isSearch) { title('Поиск'); }
    else if (homeCatalogue(current) && current.result) {
      if (!current.smartFeatured && api.catalog.cachedFeatured) {
        var cached = api.catalog.cachedFeatured();
        if (cached) { installSmartFeatured(current, cached, focusKey()); }
      }
      prepareSmartFeatured(current);
      if (current.smartFeatured && current.featuredShelf && current.featuredShelf.items.length) {
        showFeatured(current, current.featuredShelf.items, true);
      } else {
        title('Рекомендации VFM');
        el('p', 'featured-status', current.smartFeaturedLoading ? 'Обновляем топ фильмов…' :
          current.smartFeaturedError ? 'Не удалось обновить топ фильмов' : 'Нет фильмов, соответствующих критериям', screen);
      }
    } else { catalogHeading(current.result && current.result.items[0]); }
    if (isSearch) {
      var form = el('form', 'search', null, screen);
      var input = el('input', 'field', null, form);
      input.type = 'search'; input.value = current.draft === undefined ? current.query : current.draft; input.maxLength = 100;
      input.setAttribute('data-key', 'search-field'); input.setAttribute('aria-label', 'Название фильма или сериала');
      input.placeholder = 'Название фильма или сериала';
      input.addEventListener('input', function () { current.draft = input.value; });
      var submit = function (event) {
        if (event) { event.preventDefault(); }
        var query = input.value.trim();
        if (!query) { input.focus(); return; }
        if (query === current.query && (current.loading || current.result)) { return; }
        current.query = query; current.genre = ''; current.genres = [];
        resetCatalog('search-submit');
      };
      button(form, 'search-submit', 'Найти', submit, 'button primary').type = 'submit';
      form.addEventListener('submit', submit);
      if (!current.query) { return; }
    }

    if (!current.loading && !current.result && !current.error) {
      window.setTimeout(function () {
        if (view === current && !current.loading && !current.result && !current.error) { catalogLoad(1, true, false); }
      }, 50);
    }
    var filter = el('div', 'chips catalog-toolbar', null, screen);
    core.categories.forEach(function (category) {
      button(filter, 'cat-' + (category.id || 'all'), category.label, function () {
        if (current.category === category.id) { return; }
        current.category = category.id; current.genre = ''; current.genres = []; current.pickingGenre = false;
        resetCatalog('cat-' + (category.id || 'all'));
      }, 'chip' + (current.category === category.id ? ' active' : ''));
    });
    if (!isSearch) {
      var sort = selectField(filter, 'sort', 'Порядок', [
        ['', 'Filmix'], ['rating-desc', 'Рейтинг ↓'], ['rating-asc', 'Рейтинг ↑'], ['year', 'По году']
      ], current.sort || '');
      sort.addEventListener('change', function () {
        current.sort = sort.value;
        current.autoRating = false;
        resetCatalog('sort');
      });
    }
    if (api.supportsSite) {
      button(filter, 'filters', current.filtersOpen ? 'Закрыть фильтры' : 'Фильтры', function () {
        current.filtersOpen = !current.filtersOpen;
        if (!current.filtersOpen) { current.filterDraft = null; }
        render(current.filtersOpen ? 'release-year' : 'filters');
      }, 'chip' + (current.filtersOpen ? ' active' : ''));
    }
    var foundGenres = (current.genres || []).slice().sort(function (a, b) { return a.label.localeCompare(b.label); });
    var selected = foundGenres.filter(function (genre) { return genre.id === current.genre; })[0];
    if (foundGenres.length) {
      button(filter, 'genres', selected ? 'Жанр: ' + selected.label : 'Жанры', function () {
        current.pickingGenre = !current.pickingGenre; render('genres');
      }, 'chip' + (current.genre ? ' active' : ''));
    }
    if (current.pickingGenre && foundGenres.length) {
      var genres = el('div', 'chips', null, screen);
      [{ id: '', label: 'Все жанры' }].concat(foundGenres).forEach(function (genre) {
        button(genres, 'genre-' + (genre.id || 'all'), genre.label, function () {
          current.pickingGenre = false;
          if (current.genre === genre.id) { render('genres'); return; }
          current.genre = genre.id;
          if (!current.category && genre.section && !isSearch) { current.category = genre.section; }
          resetCatalog('genres');
        }, 'chip' + (current.genre === genre.id ? ' active' : ''));
      });
    }
    if (!isSearch && api.collection) {
      button(filter, 'collections', 'Подборки', function () { enter({ name: 'collections', kind: 'popular', page: 1 }); }, 'chip');
    }
    if (current.filtersOpen && api.supportsSite) { showCatalogFilters(current, isSearch); }
    var applied = [current.yearFrom || current.yearTo ? (current.yearFrom === current.yearTo ? 'Год ' + current.yearFrom :
      'Годы ' + (current.yearFrom || '…') + '–' + (current.yearTo || '…')) : '',
    typeof current.scoreAbove === 'number' ? 'Рейтинг > ' + current.scoreAbove : '', current.countryLabel,
    current.releaseLabel ? 'Тип релиза · ' + current.releaseLabel : ''].filter(Boolean);
    if (applied.length) { el('p', 'caption', applied.join(' · '), screen); }
    if (!current.result) {
      catalogFeedback(current, screen);
      if (current.error) { button(screen, 'try-example', 'Проверить плеер', function () { enter({ name: 'examples' }); }); }
      return;
    }
    var items = current.result.items;
    if (current.result.cached) {
      notice(screen, 'Показан сохранённый каталог. Нажмите «Обновить каталог», чтобы проверить соединение.');
      button(screen, 'refresh-catalog', 'Обновить каталог', function () { resetCatalog('refresh-catalog'); });
    }
    if (!items.length) { notice(screen, current.result.next ? (current.result.filtered ?
      'На проверенных страницах совпадений пока нет. Продолжите поиск.' : 'На загруженной странице совпадений нет. Можно проверить следующие страницы Filmix.') :
      'Нет карточек по этим условиям. Попробуйте изменить поиск или фильтры.'); }
    else { renderTiles(items); }

    var pager = el('div', 'row', null, screen);
    if (current.firstPage > 1 && !current.loading) {
      button(pager, 'previous', 'К началу каталога', function () { catalogLoad(1, true, false); });
    }
    var pages = current.firstPage === current.page ? current.page : current.firstPage + '–' + current.page;
    el('span', 'caption', (current.result.filtered ? 'Страницы результатов: ' : 'Страницы Filmix: ') + pages + '\u00a0\u00a0', pager);
    catalogFeedback(current, pager);
    if (current.result.next && !current.error) {
      var full = catalogFull(current);
      button(pager, 'next', current.loading ? 'Загрузка…' : current.result.filtered && items.length < 16 ? 'Продолжить поиск' :
        full ? 'Следующие страницы' : 'Загрузить ещё', function () {
        catalogNext(full);
      });
    }
  }

  function showCollections() {
    var current = view;
    title(current.playlist ? current.playlist.title : 'Что посмотреть');
    var tabs = el('div', 'chips', null, screen);
    if (current.playlist) { button(tabs, 'collection-back', 'Все подборки', back, 'chip'); }
    else {
      [['popular', 'Популярные подборки'], ['films', 'Топ 250 · Фильмы'], ['series', 'Топ 250 · Сериалы']].forEach(function (entry) {
        button(tabs, 'collection-' + entry[0], entry[1], function () {
          if (current.kind === entry[0]) { return; }
          current.kind = entry[0];
          load(1, 'collection-' + current.kind);
        }, 'chip' + (entry[0] === current.kind ? ' active' : ''));
      });
    }

    function load(page, key) {
      if (view !== current) { return; }
      var request = (current.request || 0) + 1;
      current.request = request;
      current.page = page;
      current.loading = true;
      current.error = null;
      current.result = null;
      shell.scrollTop = 0;
      render(key);
      api.collection({ collection: current.kind, page: page, playlist: current.playlist && current.playlist.route }, function (error, result) {
        if (request !== current.request) { return; }
        current.loading = false;
        current.error = error;
        current.result = result;
        if (view === current) { render(focusKey()); }
      });
    }

    if (!current.loading && !current.result && !current.error) {
      window.setTimeout(function () { if (!current.request) { load(current.page, focusKey()); } }, 0);
    }
    if (current.error) {
      notice(screen, 'Не удалось открыть подборку. ' + message(current.error), true);
      button(screen, 'collection-retry', 'Повторить', function () { load(current.page); });
    } else if (!current.result) { notice(screen, 'Загрузка подборки…'); }
    else if (current.kind === 'popular') {
      var shelf = el('div', 'posters', null, screen);
      current.result.items.forEach(function (item) {
        var node = button(shelf, 'playlist-' + item.id, '', function () {
          enter({ name: 'collections', kind: 'playlist', page: 1, playlist: item });
        }, 'tile');
        poster(item, node);
        var text = el('div', 'tile-text', null, node);
        el('b', '', item.title, text);
        if (item.count) { el('span', '', item.count, text); }
      });
    } else {
      renderTiles(current.result.items);
      var row = el('div', 'row', null, screen);
      if (current.page > 1) {
        button(row, 'collection-previous', 'Предыдущая', function () { load(current.page - 1); });
      }
      el('span', 'caption', 'Страница ' + current.page, row);
      if (current.result.next) {
        button(row, 'collection-next', 'Следующая', function () { load(current.page + 1); });
      }
    }
  }

  function catalogHeading(feature) {
    if (!feature) { title('Каталог Filmix'); return; }
    var hero = el('section', 'catalog-hero', null, screen);
    if (feature.poster) {
      var backdrop = el('div', 'hero-backdrop', null, hero);
      var image = el('img', '', null, backdrop);
      image.alt = '';
      image.src = feature.poster;
    }
    var content = el('div', 'hero-content', null, hero);
    el('p', 'hero-label', 'Каталог Filmix', content);
    el('h1', '', feature.title, content);
    var meta = [feature.year, feature.series ? 'Сериал' : 'Фильм', feature.genres.slice(0, 2).join(', ')];
    var metadata = el('p', 'meta', meta.filter(Boolean).join(' · '), content);
    if (feature.votes) {
      metadata.appendChild(document.createTextNode(' · Рейтинг '));
      paintRating(el('span', 'rating-inline', '', metadata), feature.votes);
    }
    button(content, 'featured-card', 'Открыть карточку', function () { details(feature); }, 'button primary');
  }

  function showFeatured(current, original, smart) {
    var shelf = current.featuredShelf;
    if (!shelf) {
      shelf = current.featuredShelf = { items: original.slice(0, smart ? featuredLimit : 50), offset: 0,
        nextPage: 1, smart: smart, more: !smart && !current.result.cached && original.length < 50 };
    }
    var items = shelf.items;
    var section = el('section', 'featured-shelf', null, screen);
    var heading = el('h1', '', shelf.smart ? 'Топ фильмов VFM' : 'Подборка Filmix', section);
    heading.id = 'featured-heading';
    section.setAttribute('aria-labelledby', heading.id);
    var status = el('span', 'featured-status', '', heading);
    status.setAttribute('role', 'status');
    var controls = el('div', 'featured-controls', null, section);
    var columns = window.innerWidth >= 1000 ? 7 : window.innerWidth >= 740 ? 5 : 4;
    var visible = Math.min(items.length, columns);
    var pendingMove;

    function at(slot) { return items[(shelf.offset + slot + items.length) % items.length]; }
    function feedback() {
      if (view !== current) { return; }
      var indicator = screen.querySelector('.featured-status');
      if (!indicator) { return; }
      indicator.textContent = current.smartFeaturedLoading ? 'Обновляем топ фильмов…' : shelf.loading ? 'Загружаем ещё фильмы…' :
        shelf.failed ? 'Подборка не загрузилась полностью. Нажмите вправо ещё раз.' : shelf.smart ? ' · ' + items.length + ' фильмов' : '';
    }
    function loadMore() {
      if (!shelf.more || shelf.loading) { return; }
      shelf.loading = true;
      shelf.failed = false;
      feedback();
      api.catalog('', shelf.nextPage, function (error, result) {
        if (current.featuredShelf !== shelf) { return; }
        shelf.loading = false;
        shelf.failed = !!error;
        if (!error) {
          var seen = {};
          items.forEach(function (item) { seen[item.id] = true; });
          result.items.forEach(function (item) {
            if (items.length < (shelf.smart ? featuredLimit : 50) && item.section === 's0' && item.page && !seen[item.id]) {
              seen[item.id] = true;
              items.push(item);
            }
          });
          shelf.nextPage += 1;
          shelf.more = result.next && items.length < (shelf.smart ? featuredLimit : 50) && shelf.nextPage <= 5;
        }
        feedback();
        if (view !== current || !screen.contains(controls)) { return; }
        var advance = pendingMove;
        pendingMove = null;
        if (advance && !error && focusKey() === advance.focus) { move(1, advance.key, advance.target); }
      }, { category: 's0', siteOnly: true });
    }
    function move(amount, key, target) {
      if (amount > 0 && shelf.more && shelf.offset + visible >= items.length) {
        pendingMove = { key: key, focus: focusKey(), target: target };
        loadMore();
        return;
      }
      if (items.length <= visible && !shelf.more) { return; }
      pendingMove = null;
      if (amount < 0 && shelf.more && shelf.offset === 0) { return; }
      shelf.offset = (shelf.offset + amount + items.length) % items.length;
      draw();
      ensureFocus(key || 'selection-' + items[(target + items.length) % items.length].id);
      if (amount > 0 && !shelf.failed && shelf.offset + visible >= items.length - 2) { loadMore(); }
    }
    function draw() {
      controls.textContent = '';
      if (items.length > visible || shelf.more) {
        button(controls, 'selection-prev', '‹', function () { move(-1, 'selection-prev'); }, 'featured-arrow')
          .setAttribute('aria-label', 'Предыдущая карточка подборки');
      }
      scheduleVotes();
      var track = el('div', 'featured-track', null, controls);
      visible = Math.min(items.length, columns);
      for (var slot = 0; slot < visible; slot += 1) { placeFeatured(track, at(slot), slot, shelf.smart); }
      if (items.length > visible || shelf.more) {
        button(controls, 'selection-next', '›', function () { move(1, 'selection-next'); }, 'featured-arrow')
          .setAttribute('aria-label', 'Следующая карточка подборки');
      }
    }
    current.featuredArrow = function (slot, delta) {
      var target = slot + delta;
      if (target >= 0 && target < visible) { ensureFocus('selection-' + at(target).id); return; }
      move(delta, '', shelf.offset + target);
    };
    draw();
    feedback();
  }

  function placeFeatured(track, item, slot, smart) {
    var tile = button(track, 'selection-' + item.id, '', function () { details(item); }, 'featured-card');
    tile.setAttribute('data-featured-slot', String(slot));
    tile.title = item.title;
    poster(item, tile);
    el('span', 'featured-name', item.title, tile);
    el('span', 'featured-votes', '\u00a0', tile);
    tile.voteId = item.id;
    tile.voteUrl = smart && item.votes ? '' : item.page;
    if (item.votes) { paintFeaturedVotes(tile, item.votes); }
    if (!smart) { paintVotes(tile); }
  }

  function readFacets(done) {
    if (catalogFacets) { done(catalogFacets); return; }
    if (facetListeners) { facetListeners.push(done); return; }
    facetListeners = [done];
    api.facets(function (error, result) {
      if (!error && result.choices) { catalogFacets = result.choices; }
      var listeners = facetListeners;
      facetListeners = null;
      listeners.forEach(function (callback) { callback(catalogFacets); });
    });
  }

  function selectField(parent, key, label, choices, selected, compact) {
    var frame = el('label', compact ? 'player-picker' : 'filter-field', compact ? '' : label, parent);
    var node = el('select', 'field', null, frame);
    node.setAttribute('data-key', key);
    node.setAttribute('aria-haspopup', 'listbox');
    node.setAttribute('aria-expanded', String(!!choicePopup && choicePopup.key === key));
    choices.forEach(function (item) { el('option', '', item[1], node).value = item[0]; });
    node.value = selected || '';
    node.addEventListener('mousedown', function (event) { event.preventDefault(); });
    node.addEventListener('click', function (event) { event.preventDefault(); openChoices(node, label); });
    node.choiceLabel = label;
    if (compact) { node.setAttribute('aria-label', label); node.choiceAbove = true; }
    return node;
  }

  function choiceField(key) {
    return screen.querySelector('[data-key="' + key + '"]');
  }

  function closeChoices(restore) {
    var popup = choicePopup;
    if (!popup) { return null; }
    choicePopup = null;
    popup.backdrop.parentNode.removeChild(popup.backdrop);
    if (popup.owner !== view) { return null; }
    var field = choiceField(popup.key);
    if (field) { field.setAttribute('aria-expanded', 'false'); }
    if (restore) { ensureFocus(popup.key); }
    if (activePlayer) { activePlayer.showControls(); }
    return field;
  }

  function focusChoice(index) {
    var popup = choicePopup;
    if (popup.index >= 0) { popup.items[popup.index].tabIndex = -1; }
    popup.index = Math.max(0, Math.min(popup.items.length - 1, index));
    var option = popup.items[popup.index];
    option.tabIndex = 0;
    option.focus();
    revealWithin(popup.list, option, 7);
  }

  function commitChoice(index) {
    var value = choicePopup.items[index].choiceValue;
    var field = closeChoices(true);
    if (!field || field.disabled || field.value === value) { return; }
    if (!Array.prototype.some.call(field.options, function (option) { return option.value === value && !option.disabled; })) {
      return;
    }
    field.value = value;
    var changed = document.createEvent('Event');
    changed.initEvent('change', true, false);
    field.dispatchEvent(changed);
  }

  function openChoices(node, label) {
    if (choicePopup || node.disabled) { return; }
    var options = Array.prototype.filter.call(node.options, function (option) { return !option.disabled; });
    if (!options.length) { return; }
    if (activePlayer) { activePlayer.stopAutoplay(); }
    var backdrop = el('div', node.choiceAbove ? 'choice-backdrop choice-above' : 'choice-backdrop', null, document.body);
    var panel = el('section', 'choice-panel' + (view.name === 'details' || (node.getAttribute('data-key') === 'preferred-quality' || node.getAttribute('data-key') === 'theme') ? ' choice-tv' : ''), null, backdrop);
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'choice-title');
    panel.setAttribute('aria-modal', 'true');
    el('h2', '', label, panel).id = 'choice-title';
    var list = el('div', 'choice-options', null, panel);
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    var index = 0;
    var items = options.map(function (option, position) {
      var item = el('button', 'choice-option', option.textContent, list);
      item.type = 'button';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(option.selected));
      item.tabIndex = -1;
      item.choiceValue = option.value;
      item.addEventListener('click', function () { commitChoice(position); });
      if (option.selected) { index = position; }
      return item;
    });
    if (node.choiceAbove) {
      var anchor = node.getBoundingClientRect();
      var screenWidth = document.documentElement.clientWidth;
      panel.style.left = Math.max(12, Math.min(anchor.right - panel.offsetWidth, screenWidth - panel.offsetWidth - 12)) + 'px';
      panel.style.bottom = Math.round(document.documentElement.clientHeight - anchor.top + 10) + 'px';
      list.style.maxHeight = Math.max(42, Math.min(300, anchor.top - 76)) + 'px';
    } else { el('p', 'meta choice-hint', '↑ ↓ — выбрать · OK — применить · Back — закрыть', panel); }
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) { closeChoices(true); } });
    node.setAttribute('aria-expanded', 'true');
    choicePopup = { owner: view, key: node.getAttribute('data-key'), backdrop: backdrop, list: list, items: items, index: -1 };
    focusChoice(index);
  }

  function choiceKey(event, key) {
    if (!choicePopup) { return false; }
    var index = choicePopup.index;
    var count = choicePopup.items.length;
    var option = choicePopup.items[index];
    var page = Math.max(1, Math.floor(choicePopup.list.clientHeight / (option.offsetHeight || 40)) - 1);
    if (key === 461 || key === 27 || key === 8) { closeChoices(true); }
    else if (key === 13 || key === 32) { if (!event.repeat) { commitChoice(index); } }
    else if (key === 38 || key === 40 || key === 9) {
      focusChoice(index + (key === 38 || key === 9 && event.shiftKey ? -1 : 1));
    } else if (key === 33 || key === 34 || key === 37 || key === 39 || key === 427 || key === 428) {
      focusChoice(index + (key === 33 || key === 37 || key === 427 ? -page : page));
    } else if (key === 36 || key === 35) { focusChoice(key === 36 ? 0 : count - 1); }
    else { return false; }
    event.preventDefault();
    return true;
  }

  function showCatalogFilters(current, isSearch) {
    var panel = el('form', 'catalog-filters', null, screen);
    var fields = el('div', 'chips', null, panel);
    function draft(key, applied) {
      return current.filterDraft && current.filterDraft[key] !== undefined ? current.filterDraft[key] : applied;
    }
    var exact = current.yearFrom && current.yearFrom === current.yearTo ? String(current.yearFrom) : '';
    var mode = exact || (current.yearFrom || current.yearTo ? 'range' : '');
    var years = [['', 'Любой']];
    for (var year = new Date().getUTCFullYear() + 1; year >= 1902; year -= 1) { years.push([String(year), String(year)]); }
    var date = selectField(fields, 'release-year', 'Год выпуска', [years[0], ['range', 'Диапазон']].concat(years.slice(1)), draft('mode', mode));
    var first = selectField(fields, 'first-year', 'Год от', years, draft('first', String(current.yearFrom || '')));
    var last = selectField(fields, 'last-year', 'Год до', years, draft('last', String(current.yearTo || '')));
    function showRange() {
      first.parentNode.hidden = date.value !== 'range';
      last.parentNode.hidden = date.value !== 'range';
    }
    date.addEventListener('change', showRange);
    showRange();

    var scoreFrame = el('label', 'filter-field', 'Рейтинг Filmix · больше', fields);
    var score = el('input', 'field', null, scoreFrame);
    score.type = 'number'; score.step = '1'; score.placeholder = '250';
    score.value = draft('score', typeof current.scoreAbove === 'number' ? String(current.scoreAbove) : '');
    score.setAttribute('data-key', 'score-above');
    var country = isSearch ? null : selectField(fields, 'filter-country', 'Страна', [['', 'Любая']], '');
    var quality = selectField(fields, 'filter-quality', 'Тип релиза', [['', 'Любой']].concat(core.releaseTypes),
      draft('quality', current.releaseType || ''));
    function preserveFields() {
      current.filterDraft = { mode: date.value, first: first.value, last: last.value, score: score.value, quality: quality.value,
        country: country ? country.value : '' };
    }
    panel.addEventListener('change', preserveFields);
    panel.addEventListener('input', preserveFields);
    function fillChoices(node, choices, selected) {
      while (node.options.length > 1) { node.remove(1); }
      choices.forEach(function (item) { el('option', '', item[1], node).value = item[0]; });
      node.value = selected || '';
    }
    function loadOptions(facets) {
      if (country) {
        fillChoices(country, facets.countries.map(function (entry) { return ['c' + entry.id, entry.name]; }), draft('country', current.country));
      }
    }
    if (country && catalogFacets) { loadOptions(catalogFacets); }
    else if (country) {
      var loading = el('p', 'meta', 'Загружаем страны…', panel);
      readFacets(function (facets) {
        if (!facets) { loading.textContent = 'Список стран пока недоступен.'; return; }
        loadOptions(facets);
        loading.hidden = true;
      });
    }
    var warning = el('p', 'meta', '', panel);
    score.addEventListener('keydown', function (event) {
      if ((event.keyCode || event.which) !== 13) { return; }
      event.preventDefault(); event.stopPropagation();
      if (event.repeat) { return; }
      if (!score.validity.valid) { warning.textContent = 'Введите целое число для рейтинга.'; return; }
      preserveFields();
      focusAndReveal(country || quality);
    });
    function apply(event) {
      if (event) { event.preventDefault(); }
      var from = date.value === 'range' ? Number(first.value) : Number(date.value);
      var to = date.value === 'range' ? Number(last.value) : Number(date.value);
      if (from && to && from > to) { warning.textContent = 'Начальный год должен быть меньше или равен конечному.'; first.focus(); return; }
      if (!score.validity.valid) { warning.textContent = 'Введите целое число для рейтинга.'; score.focus(); return; }
      current.yearFrom = from || undefined;
      current.yearTo = to || undefined;
      current.scoreAbove = score.value.trim() === '' ? undefined : Number(score.value);
      current.country = country ? country.value : '';
      current.countryLabel = current.country ? country.options[country.selectedIndex].textContent : '';
      current.releaseType = quality.value;
      current.releaseLabel = current.releaseType ? quality.options[quality.selectedIndex].textContent : '';
      if (!isSearch && typeof current.scoreAbove === 'number' && !current.sort) {
        current.sort = 'rating-desc'; current.autoRating = true;
      } else if (typeof current.scoreAbove !== 'number' && current.autoRating) {
        current.sort = ''; current.autoRating = false;
      }
      current.filtersOpen = false;
      current.filterDraft = null;
      resetCatalog('filters');
    }
    var row = el('div', 'row', null, panel);
    button(row, 'apply-filters', 'Применить', apply, 'button primary').type = 'submit';
    button(row, 'clear-filters', 'Сбросить', function () {
      date.value = first.value = last.value = score.value = quality.value = '';
      if (country) { country.value = ''; }
      apply();
    });
    panel.addEventListener('submit', apply);
  }

  function catalogFeedback(current, parent) {
    if (current.loading && !current.result) { notice(parent, 'Загрузка…'); }
    if (!current.error) { return; }
    notice(parent, message(current.error), true);
    button(parent, 'retry-catalog', 'Повторить', function () { catalogLoad(current.retry.page, current.retry.replace, false); }, 'button primary');
  }

  function poster(item, parent) {
    var cover = el('span', 'poster', null, parent);
    el('span', 'placeholder', item.title.charAt(0), cover);
    if (item.poster) {
      var img = el('img', '', null, cover);
      img.alt = '';
      img.onerror = function () { if (img.parentNode) { img.parentNode.removeChild(img); } };
      img.src = item.poster;
    }
  }

  var voteScan = null;
  function scheduleVotes() {
    if (voteScan !== null || document.hidden) { return; }
    voteScan = window.setTimeout(function () {
      voteScan = null;
      loadVisibleVotes();
    }, 120);
  }
  shell.addEventListener('scroll', scheduleVotes);
  function paintRating(rating, votes) {
    var score = typeof votes.signed === 'number' ? votes.signed : votes.likes - votes.dislikes;
    rating.textContent = (score > 0 ? '+' : '') + score;
    rating.title = 'Рейтинг Filmix';
    rating.setAttribute('data-tone', score > 0 ? 'positive' : score < 0 ? 'negative' : 'neutral');
  }
  function paintVoteCounts(counts, votes) {
    counts.textContent = '';
    el('span', 'vote-positive', '▲ ' + votes.likes, counts).title = 'Лайки';
    counts.appendChild(document.createTextNode(' · '));
    el('span', 'vote-negative', '▼ ' + votes.dislikes, counts).title = 'Дизлайки';
  }
  function paintFeaturedVotes(tile, votes) {
    var rating = tile.querySelector('.rating-badge') || el('b', 'rating-badge', '', tile);
    paintRating(rating, votes);
    paintVoteCounts(tile.querySelector('.featured-votes'), votes);
  }
  function paintVotes(tile) {
    var page = loadMetadata.peek(tile.voteId);
    if (!page || !page.votes || tile.counts === page.votes) { return; }
    tile.counts = page.votes;
    if (tile.querySelector('.featured-votes')) { paintFeaturedVotes(tile, page.votes); return; }
    var badge = tile.querySelector('.card-votes') || el('div', 'filmix-votes card-votes', null, tile);
    badge.textContent = '';
    el('span', 'likes', '▲ ' + page.votes.likes, badge).title = 'Лайки';
    el('span', 'dislikes', '▼ ' + page.votes.dislikes, badge).title = 'Дизлайки';
  }
  function loadVisibleVotes() {
    if (document.hidden) { loadMetadata.visible([]); return; }
    var area = shell.getBoundingClientRect();
    var visible = Array.prototype.filter.call(screen.querySelectorAll('.tile, .featured-card'), function (tile) {
      var bounds = tile.getBoundingClientRect();
      return tile.voteUrl && bounds.bottom > area.top && bounds.top < area.bottom;
    });
    loadMetadata.visible(visible.map(function (tile) { return tile.voteId; }));
    visible.forEach(function (tile) {
      paintVotes(tile);
      if (loadMetadata.due(tile.voteId)) {
        loadMetadata(tile.voteUrl, function (page) {
          if (page) { paintVotes(tile); }
          scheduleVotes();
        }, false, tile.voteId, api.site && api.site());
      }
    });
  }

  function renderTiles(items, historyEntries) {
    scheduleVotes();
    var shelf = el('div', 'posters', null, screen);
    items.forEach(function (item, index) {
      var entry = historyEntries && historyEntries[index];
      var key = entry ? 'history-' + index : 'item-' + item.id;
      var node = button(shelf, key, '', function () { details(item, entry); }, 'tile');
      poster(item, node);
      if (item.votes) {
        paintRating(el('b', 'rating-badge', '', node), item.votes);
      } else if (item.page) { node.voteUrl = item.page; node.voteId = item.id; paintVotes(node); }
      var text = el('div', 'tile-text', null, node);
      el('b', '', item.title, text);
      if (entry) {
        el('span', '', (entry.episode ? 'Сезон ' + entry.season + ', серия ' + entry.episode + ' · ' : '') +
          (entry.done ? 'Просмотрено' : clock(entry.position)), text);
      } else {
        el('span', '', (item.year ? item.year + ' · ' : '') + (item.example ? 'Тестовое видео' : item.series ? 'Сериал' : 'Фильм'), text);
        if (item.votes) { paintVoteCounts(el('span', 'tile-votes', '', text), item.votes); }
      }
    });
  }

  function details(item, resume) {
    enter({ name: 'details', item: item, votes: item.votes, choice: resume ? {
      season: resume.season, episode: resume.episode, voice: resume.voice, quality: resume.quality, qualityExplicit: true
    } : {} });
  }

  function demoTracks(item) {
    var tracks = [];
    var seasons = item.series ? [1, 2] : [0];
    var episodes = item.series ? [1, 2] : [0];
    seasons.forEach(function (season) { episodes.forEach(function (episode) {
      ['Тон', 'Без звука'].forEach(function (voice) {
        tracks.push({ season: season, episode: episode, voice: voice, title: '', example: true,
          mute: voice === 'Без звука', sources: [{ quality: 360, url: 'assets/test-360.mp4' }, { quality: 240, url: 'assets/test-240.mp4' }] });
      });
    }); });
    return tracks;
  }

  function loadDetails() {
    var current = view;
    if (current.waiting) { return; }
    var retrying = !!current.error || !!current.tracks;
    current.waiting = true; current.error = null; current.tracks = null;
    var initialKey = focusKey();
    // The first render already has the same pending action; avoid a redundant visual rebuild.
    if (retrying) { render(initialKey === 'retry-media' ? 'watch' : initialKey); }
    api.videos(current.item.id, function (error, tracks) {
      current.waiting = false;
      current.error = error || (Array.isArray(tracks) ? null : { code: 'response' });
      current.tracks = current.error ? null : tracks;
      if (view === current) {
        var key = focusKey();
        if (key !== 'watch') { current.playRequested = false; }
        if (key === 'watch' || !key) { current.promotePlaybackFocus = true; }
        render(key);
      } else {
        current.playRequested = false;
      }
    }, current.item);
  }

  function unique(values) {
    return values.filter(function (value, index) { return values.indexOf(value) === index; });
  }

  function preferred(values, current) { return values.indexOf(current) !== -1 ? current : values[0]; }

  function qualityKey(source) { return source.variant || source.quality; }

  function qualityLabel(key) {
    if (key === '1080-ultra') { return '1080p Ultra+'; }
    if (key === 2160) { return '4K UHD'; }
    if (key === 1440) { return '2K (1440p)'; }
    return key ? key + 'p' : 'По потоку';
  }

  function qualityRank(source) { return source.quality + (source.variant === '1080-ultra' ? 0.5 : 0); }

  function refreshRating(current) {
    var region = current.ratingRegion;
    if (view !== current || !region || !screen.contains(region)) { return; }
    var focused = region.contains(document.activeElement) ? focusKey() : '';
    region.textContent = '';
    showRating(current, region);
    if (focused) {
      var nodes = focusables(region);
      var target = nodes.filter(function (node) { return node.getAttribute('data-key') === focused; })[0] || nodes[0];
      if (target) { focusAndReveal(target); }
      else { ensureFocus('watch'); }
    }
  }

  function voteBar(row, counts) {
    if (!counts || typeof counts.likes !== 'number' || typeof counts.dislikes !== 'number' ||
        !isFinite(counts.likes) || !isFinite(counts.dislikes) || counts.likes < 0 || counts.dislikes < 0) { return; }
    var sum = counts.likes + counts.dislikes;
    var pct = sum ? Math.round(100 * counts.likes / sum) : 0;
    var bar = el('div', 'vote-bar', null, row);
    bar.setAttribute('role', 'img');
    if (!sum) { bar.setAttribute('data-empty', 'true'); }
    bar.setAttribute('aria-label', sum ? pct + '% положительных, ' + (100 - pct) + '% отрицательных' : 'Нет голосов');
    el('div', 'vote-bar-good', null, bar).style.width = (sum ? pct : 0) + '%';
    el('div', 'vote-bar-bad', null, bar).style.width = (sum ? 100 - pct : 0) + '%';
    var values = el('div', 'vote-bar-values', null, bar);
    if (sum) { el('b', '', pct + '%', values); el('b', '', (100 - pct) + '%', values); }
    else { el('b', '', 'Нет голосов', values); }
  }

  function voteIcon(parent, direction) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'vote-icon' + (direction < 0 ? ' vote-icon-down' : ''));
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M2 10h4v12H2zM8 10l6-8c1-1 3 0 3 2l-1 5h4c2 0 3 1 3 3l-2 8c-.4 1.3-1.2 2-3 2H8z');
    path.setAttribute('fill', 'currentColor'); svg.appendChild(path); parent.appendChild(svg);
  }

  function showRating(current, container) {
    var voteSite = api.site && api.site();
    var item = current.item;
    var counts = current.votes;
    var hasWebsite = api.rate && item.page && !item.example;
    var signedIn = hasWebsite && api.account() === 'active' && api.profile().website;
    if (!counts && !hasWebsite) { return; }
    var row = el('div', 'row filmix-votes detail-votes', null, container);
    voteBar(row, counts);
    if (signedIn) {
      [1, -1].forEach(function (direction) {
        var key = direction === 1 ? 'vote-like' : 'vote-dislike';
        var label = direction === 1 ? 'Лайк' : 'Дизлайк';
        var amount = counts && counts[direction === 1 ? 'likes' : 'dislikes'];
        var selected = current.voteDirection === direction;
        var control = button(row, key, '', function () {
          if (current.voteWaiting) { return; }
          if (selected) { current.voteNotice = 'Этот голос уже учтён.'; refreshRating(current); return; }
          current.voteWaiting = true;
          current.voteRevision = (current.voteRevision || 0) + 1;
          current.voteNotice = ''; current.voteError = false;
          refreshRating(current);
          api.rate(item, direction, function (error, result) {
            current.voteWaiting = false;
            current.voteError = !!error;
            current.voteNotice = error ? message(error) : 'Голос учтён.';
            if (result && result.votes) { updateVote(result); }
            refreshRating(current);
          });
        }, 'button vote-button secondary ' + (direction === 1 ? 'vote-positive' : 'vote-negative'));
        control.setAttribute('aria-label', label + (counts ? ' · ' + amount : ''));
        control.setAttribute('title', label);
        voteIcon(control, direction);
        el('b', 'vote-total', counts ? String(amount) : '—', control);
        if (selected) { el('b', 'vote-selected', '', control).setAttribute('aria-hidden', 'true'); }
        control.setAttribute('aria-pressed', String(selected));
        control.setAttribute('aria-disabled', String(!!current.voteWaiting));
      });
      if (!current.voteChecked) {
        current.voteChecked = true;
        var revision = current.voteRevision || 0;
        api.rate(item, undefined, function (error, result) {
          if (error || !result || !result.votes || current.voteWaiting || (current.voteRevision || 0) !== revision) { return; }
          updateVote(result);
          // A service bridge may complete synchronously during initial rendering.
          window.setTimeout(function () { refreshRating(current); }, 0);
        });
      }
    } else {
      if (counts) {
        el('span', 'likes', 'Лайки: ' + counts.likes, row);
        el('span', 'dislikes', 'Дизлайки: ' + counts.dislikes, row);
      }
      if (hasWebsite) { button(row, 'vote-sign-in', 'Войти для голосования', function () { tab('account'); }); }
    }
    if (current.voteNotice) { notice(container, current.voteNotice, current.voteError); }
    function updateVote(result) {
      current.voteDirection = result.direction;
      if (result.direction === 1 || result.direction === -1 || result.direction === 0) {
        if (rememberReviewedMovie('reviewedMovies', reviewedMovies, item, result.direction !== 0) && hideWatched) {
          reapplyWatchedFilter();
        }
      }
      item.votes = current.votes = result.votes;
      loadMetadata.remember(item.id, result.votes);
      recordSmartVote(item.id, result.votes, voteSite);
    }
  }

  function updateDetailText(current) {
    var item = current.item;
    var facts = core.list(item.facts);
    function factValue(key) {
      var fact = facts.filter(function (entry) { return entry && entry.label === key; })[0];
      return fact ? fact.value : '';
    }
    var meta = [item.year, factValue('Продолжительность'), factValue('Возрастной рейтинг (MPAA)') || factValue('Возрастной рейтинг')].filter(Boolean).join(' · ');
    current.detailMeta.textContent = meta;
    current.detailMeta.hidden = !meta;
    var genres = core.list(item.genres).join(', ');
    current.detailGenres.textContent = genres ? 'Жанр: ' + genres : '';
    current.detailGenres.hidden = !genres;
    current.detailPremiere.textContent = item.premiere ? 'Мировая премьера: ' + item.premiere : '';
    current.detailPremiere.hidden = !item.premiere;
    var description = current.description || item.description || '';
    current.detailDescription.textContent = description;
    current.detailDescription.hidden = !description;
    current.detailMore.hidden = !facts.length && !description && !item.original;
    current.detailMoreButton.textContent = current.moreDetails ? 'Свернуть подробности' : 'Подробнее о фильме';
    current.detailMoreButton.setAttribute('aria-expanded', String(!!current.moreDetails));
    current.detailFacts.hidden = !current.moreDetails;
    current.detailFacts.textContent = '';
    if (description) { el('p', 'full-description', description, current.detailFacts); }
    if (item.original && !facts.some(function (fact) { return fact && fact.label === 'Оригинальное название'; })) {
      var original = el('div', 'detail-fact', null, current.detailFacts);
      el('span', 'fact-label', 'Оригинальное название', original);
      el('span', 'fact-value', item.original, original);
    }
    facts.slice(0, 20).forEach(function (fact) {
      if (!fact || typeof fact.label !== 'string' || typeof fact.value !== 'string') { return; }
      var row = el('div', 'detail-fact', null, current.detailFacts);
      el('span', 'fact-label', fact.label, row);
      el('span', 'fact-value', fact.value, row);
    });
  }

  function detailPlaybackButton(row, key, label, secondary, restart, time, action) {
    var control = button(row, key, '', action,
      'button' + (secondary ? ' secondary' : ' primary'));
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'playback-icon');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', restart ? 'M12 5a7 7 0 1 1-6.8 8.7H3a9 9 0 1 0 2.6-8.1L3 3v7h7L7.1 7.1A7 7 0 0 1 12 5z' : 'M5 2.5v19L21 12z');
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    control.appendChild(svg);
    var caption = el('span', 'playback-label', label, control);
    if (time) {
      el('small', 'playback-time', time, caption);
      control.setAttribute('aria-label', label + ' с ' + time);
    }
    return control;
  }

  function showDetails() {
    var current = view;
    var item = current.item;
    var page = el('section', 'details', null, screen);
    var hero = el('div', 'detail-hero', null, page);
    if (item.poster) {
      var backdrop = el('div', 'detail-backdrop', null, hero);
      var art = el('img', '', null, backdrop); art.alt = '';
      art.onerror = function () { if (art.parentNode) { art.parentNode.removeChild(art); } };
      art.src = item.poster;
    }
    poster(item, el('div', 'detail-poster', null, hero));
    var container = el('div', 'detail-content', null, hero);
    el('h1', '', item.title, container);
    current.detailMeta = el('p', 'meta', '', container);
    current.detailGenres = el('p', 'meta detail-genres', '', container);
    current.detailPremiere = el('p', 'meta detail-premiere', '', container);
    current.ratingRegion = el('div', 'rating-region', null, container);
    showRating(current, current.ratingRegion);
    current.detailDescription = el('p', 'description', '', container);
    current.detailMore = el('section', 'detail-more', null, page);
    current.detailMoreButton = button(current.detailMore, 'detail-more', 'Подробнее о фильме', function () {
      current.moreDetails = !current.moreDetails;
      updateDetailText(current);
      focusAndReveal(current.detailMoreButton);
    }, 'button secondary');
    current.detailFacts = el('div', 'detail-facts', null, current.detailMore);
    current.detailFacts.setAttribute('tabindex', '0');
    current.detailFacts.setAttribute('data-key', 'detail-facts');
    current.detailFacts.setAttribute('aria-label', 'Сведения о фильме. Стрелки вверх и вниз прокручивают сведения.');
    updateDetailText(current);
    if (item.page && !current.synopsisStarted) {
      current.synopsisStarted = true;
      var detailSite = api.site && api.site();
      loadMetadata(item.page, function (page, confirmedVotes) {
        if (!page) { return; }
        current.description = page.description;
        if (page.genres && page.genres.length) { item.genres = page.genres; }
        if (page.premiere) { item.premiere = page.premiere; }
        if (page.facts && page.facts.length) { item.facts = page.facts; }
        if (current.voteDirection === undefined && !current.voteWaiting) {
          current.votes = page.votes || current.votes;
          if (page.votes && confirmedVotes) { recordSmartVote(item.id, page.votes, detailSite); }
        }
        if (view === current) {
          updateDetailText(current);
          window.setTimeout(function () { refreshRating(current); }, 0);
        }
      }, true, item.id, api.site && api.site());
    }
    if (item.example && !current.tracks) { current.tracks = demoTracks(item); }
    if (!current.tracks && !current.waiting && !current.error) {
      window.setTimeout(function () { if (view === current && !current.tracks && !current.waiting && !current.error) { loadDetails(); } }, 0);
    }
    // Keep the primary action visible and focusable from the first render.
    var row = el('div', 'row detail-playback', null, container);
    container.insertBefore(row, current.ratingRegion);
    current.primaryPlaybackKey = 'watch';
    var mediaFeedback = el('div', 'detail-feedback', null, container);
    if (!current.tracks) {
      var pending = !current.error;
      var waitNotice;
      var watch = detailPlaybackButton(row, 'watch', 'Смотреть', false, false, '', function () {
        if (!pending || current.playRequested) { return; }
        current.playRequested = true;
        if (waitNotice) { waitNotice.textContent = 'Подготавливаем воспроизведение…'; }
        if (!current.waiting) { loadDetails(); }
      });
      watch.disabled = !pending;
      if (pending) {
        watch.setAttribute('aria-busy', 'true');
        waitNotice = notice(mediaFeedback, current.playRequested ? 'Подготавливаем воспроизведение…' : 'Получаем доступные озвучки и качество…');
        waitNotice.setAttribute('role', 'status');
      } else {
        current.playRequested = false;
        current.primaryPlaybackKey = 'retry-media';
      }
    }
    if (current.error) {
      notice(mediaFeedback, message(current.error), true);
      button(mediaFeedback, 'retry-media', 'Повторить', loadDetails, 'button primary');
      if (api.account() !== 'active') { button(mediaFeedback, 'sign-in-details', 'Войти в Filmix', function () { tab('account'); }); }
    }
    if (!current.tracks) { return; }
    if (!current.tracks.length) {
      current.playRequested = false;
      current.primaryPlaybackKey = api.account() !== 'active' ? 'sign-in-details' : 'detail-more';
      detailPlaybackButton(row, 'watch', 'Смотреть', false, false, '', function () {}).disabled = true;
      notice(mediaFeedback, 'Filmix не выдал доступных HTTPS-источников для этого видео.');
      if (api.account() !== 'active') { button(mediaFeedback, 'sign-in-details', 'Войти в Filmix', function () { tab('account'); }); }
      return;
    }

    var options = current.tracks;
    var choice = current.choice;
    var seasons = unique(options.map(function (item) { return item.season; }));
    choice.season = preferred(seasons, choice.season);
    options = options.filter(function (item) { return item.season === choice.season; });
    var episodes = unique(options.map(function (item) { return item.episode; }));
    choice.episode = preferred(episodes, choice.episode);
    options = options.filter(function (item) { return item.episode === choice.episode; });
    var voices = unique(options.map(function (item) { return item.voice; }));
    choice.voice = preferred(voices, choice.voice);
    var track = options.filter(function (item) { return item.voice === choice.voice; })[0];
    var qualities = track.sources.map(qualityKey);
    if (!choice.qualityExplicit || qualities.indexOf(choice.quality) === -1) {
      choice.qualityExplicit = false;
      choice.quality = core.preferredQuality(qualities, preferredQualityCap);
    }
    var source = track.sources.filter(function (item) { return qualityKey(item) === choice.quality; })[0];
    var record = findHistory(item, track);
    var voiceResumeIntent = !!current.voiceResumeKey;
    if (current.voiceResumeKey) {
      var wanted = current.voiceResumeKey;
      current.voiceResumeKey = null;
      if (record && record.key === wanted && !record.done && record.position >= 5 && source) {
        window.setTimeout(function () { if (view === current) { play(item, track, source, record.position); } }, 0);
      }
    }

    var selectors = el('div', 'row detail-selectors', null, container);
    container.insertBefore(selectors, current.detailDescription);
    function picker(label, name, values, stringify) {
      var selected = values.indexOf(choice[name]);
      var choices = values.map(function (value, index) { return [String(index), stringify(value)]; });
      if (selected < 0) { choices.unshift(['', 'Выберите качество']); }
      var field = selectField(selectors, 'detail-' + name, label, choices, selected < 0 ? '' : String(selected));
      if (selected < 0) { field.options[0].disabled = true; }
      field.setAttribute('aria-label', label);
      field.addEventListener('change', function () {
        var index = Number(field.value);
        if (field.value === '' || index < 0 || index >= values.length) { return; }
        choice[name] = values[index];
        if (name === 'season') { delete choice.episode; }
        if (name === 'quality') { choice.qualityExplicit = true; }
        else { delete choice.quality; choice.qualityExplicit = false; }
        render('detail-' + name);
      });
    }

    var canResume = record && !record.done && record.position >= 5;
    current.primaryPlaybackKey = !source ? 'detail-quality' : canResume ? 'resume' : 'watch';
    function playbackButton(key, label, position, secondary, restart, time) {
      var control = detailPlaybackButton(row, key, label, secondary, restart, time, function () {
        if (source) { play(item, track, source, position); }
      });
      control.disabled = !source;
    }
    if (canResume) { playbackButton('resume', 'Продолжить', record.position, false, false, clock(record.position)); }
    playbackButton('watch', canResume ? 'С начала' : record && record.done ? 'Смотреть снова' : 'Смотреть',
      0, !!canResume, !!canResume);
    if (current.playRequested) {
      current.playRequested = false;
      if (source && !voiceResumeIntent) {
        window.setTimeout(function () { if (view === current) { play(item, track, source, canResume ? record.position : 0); } }, 0);
      }
    }
    if (!source) { notice(mediaFeedback, 'Доступно только качество выше предпочтительного. Выберите качество вручную.'); }
    if (episodes[0] > 0) {
      picker('Сезон', 'season', seasons, function (value) { return value ? String(value) : 'Спецвыпуски'; });
      picker('Серия', 'episode', episodes, String);
    }
    if (track.title) { el('p', 'meta detail-track-title', track.title, mediaFeedback); }
    picker('Озвучка', 'voice', voices, String);
    picker('Качество', 'quality', qualities, qualityLabel);
  }

  function history() { return core.list(storage.get('history', [])); }

  function findHistory(item, track) {
    var key = core.idFor(item, track);
    return history().filter(function (entry) { return entry && entry.key === key; })[0];
  }

  function clock(seconds) {
    var number = Math.max(0, Math.floor(seconds || 0));
    var pad = function (value) { return value < 10 ? '0' + value : String(value); };
    var minutes = Math.floor(number / 60);
    return (minutes > 59 ? Math.floor(minutes / 60) + ':' + pad(minutes % 60) : minutes) + ':' + pad(number % 60);
  }

  function voiceFavorites() {
    return core.list(storage.get('voiceFavorites', [])).filter(function (item) {
      return item && typeof item.title === 'string' && item.id;
    });
  }
  function voiceSaveFavorite() {
    var item = activePlayer ? activePlayer.view.item : view.name === 'details' ? view.item : null;
    if (!item || !item.id || typeof item.title !== 'string' || item.example) { return false; }
    var favorites = voiceFavorites().filter(function (entry) { return String(entry.id) !== String(item.id); });
    var saved = { id: item.id, title: item.title, original: item.original, page: item.page,
      poster: item.poster, year: item.year, series: !!item.series, genres: core.list(item.genres), premiere: item.premiere, facts: core.list(item.facts) };
    favorites.unshift(saved);
    storage.set('voiceFavorites', favorites.slice(0, 100));
    log('VOICE', 'Favorite stored locally');
    return true;
  }
  function showVoiceFavorites() {
    title('Избранное', 'Локально на этом ТВ');
    var items = voiceFavorites();
    if (!items.length) { notice(screen, 'Пока нет избранных фильмов.'); }
    else { renderTiles(items); }
  }
  function showHistory() {
    title('История', 'Позиция сохраняется на этом телевизоре.');
    button(screen, 'voice-favorites', 'Избранное', function () { tab('voice-favorites'); });
    var recent = history().filter(function (entry) {
      return entry && entry.item && typeof entry.item.title === 'string';
    });
    if (!recent.length) { notice(screen, 'Здесь появятся просмотренные фильмы и серии.'); }
    else { renderTiles(recent.map(function (entry) { return entry.item; }), recent); }
  }

  function showDiagnostics() {
    document.getElementById('boot-alert').setAttribute('hidden', 'hidden');
    title('Диагностика', 'Проверка соединения с Filmix и воспроизведения на телевизоре.');
    var row = el('div', 'row', null, screen);
    if (api.diagnostic()) { el('p', '', 'Последний вход · ' + api.diagnostic(), screen); }
    var test = button(row, 'test-network', view.waiting ? 'Проверка…' : 'Проверить Filmix', function () {
      var current = view; current.waiting = true; current.result = ''; render('test-network');
      api.catalog('', 1, function (error) {
        current.waiting = false; current.result = error ? message(error) : 'HTTPS и CORS каталога работают.';
        if (view === current) { render('test-network'); }
      });
    }, 'button primary');
    test.disabled = !!view.waiting;
    button(row, 'open-trace', 'Журнал запросов', function () { enter({ name: 'trace' }); });
    button(row, 'test-player', 'Проверить плеер', function () { enter({ name: 'examples' }); });
    if (view.result) { notice(screen, view.result); }
    var probe = document.createElement('video');
    var mp4 = typeof probe.canPlayType === 'function' ? probe.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"') : '';
    var hls = typeof probe.canPlayType === 'function' ?
      (probe.canPlayType('application/vnd.apple.mpegurl') || probe.canPlayType('application/x-mpegURL')) : '';
    el('p', 'caption', 'Возможности движка · MP4 H.264/AAC: ' + (mp4 || 'нет ответа') + ' · HLS: ' + (hls || 'нет ответа'), screen);
    var reading = el('section', 'diagnostic-reading', null, screen);
    reading.tabIndex = 0;
    reading.setAttribute('data-key', 'diagnostic-reading');
    reading.setAttribute('role', 'region');
    reading.setAttribute('aria-label', 'Сведения и журнал событий');
    el('pre', 'launch-environment', boot.environment().join('\n'), reading);
    var entries = el('ul', 'events', null, reading);
    entries.id = 'diagnostic-events';
    refreshDiagnostics();
  }

  function refreshDiagnostics() {
    var entries = document.getElementById('diagnostic-events');
    if (!entries) { return; }
    entries.textContent = '';
    var events = boot.events();
    if (!events.length) { el('li', '', 'Событий пока нет.', entries); }
    events.forEach(function (entry) { el('li', '', entry.time + ' · ' + entry.text, entries); });
  }

  function showTrace() {
    var current = view;
    title('Журнал запросов', '↑ ↓ — запросы · OK или → — открыть детали · ← — вернуться к списку.');
    function read() {
      current.loading = true;
      api.traces(function (entries) {
        current.loading = false;
        current.entries = entries;
        if (view === current) { render(entries.length ? 'trace-' + Math.min(current.selected || 0, entries.length - 1) : 'refresh-trace'); }
      });
    }
    button(screen, 'refresh-trace', 'Обновить журнал', read).disabled = current.loading === true;
    if (!current.entries) {
      if (!current.loading) { window.setTimeout(function () { if (view === current) { read(); } }, 0); }
      notice(screen, 'Загружаем журнал…');
      return;
    }
    if (!current.entries.length) { notice(screen, 'Записей пока нет. Сначала откройте каталог или проверьте Filmix.'); return; }
    var selected = Math.min(current.selected || 0, current.entries.length - 1);
    var panel = el('div', 'trace-panel', null, screen);
    var list = el('div', 'trace-list', null, panel);
    list.setAttribute('data-scroll-region', '');
    current.entries.forEach(function (entry, index) {
      var address = entry.url.replace(/^https:\/\//, '').split('?')[0];
      var summary = (entry.status ? 'HTTP ' + entry.status : 'Без HTTP') + ' · ' + entry.method + ' · ' + address;
      var item = button(list, 'trace-' + index, summary, function () { openTraceEntry(index); },
        index === selected ? 'button primary' : 'button secondary');
      item.title = summary;
      item.setAttribute('aria-current', index === selected ? 'true' : 'false');
    });
    var entry = current.entries[selected];
    var details = el('section', 'trace-details', null, panel);
    details.tabIndex = 0;
    details.setAttribute('data-key', 'trace-details');
    details.setAttribute('role', 'region');
    details.setAttribute('aria-label', 'Запрос и ответ');
    el('h2', '', entry.status ? 'HTTP ' + entry.status : 'HTTP-ответ не получен', details);
    el('p', 'trace-url', entry.method + ' ' + entry.url, details);
    var date = new Date(entry.at);
    el('p', 'meta', date.toLocaleTimeString() + ' · ' + entry.ms + ' мс' +
      (entry.error ? ' · ' + (entry.error === 'timeout' ? 'Тайм-аут' : entry.error) : ''), details);
    var bodies = el('div', 'trace-bodies', null, details);
    var request = el('section', '', null, bodies);
    el('h2', '', 'Тело запроса', request);
    el('pre', '', entry.request || 'Без тела', request);
    var response = el('section', '', null, bodies);
    el('h2', '', 'Тело ответа', response);
    el('pre', '', entry.response || (entry.status ? 'Без тела' : 'Ответ отсутствует'), response);
    el('p', 'meta', 'Логин, пароль, cookies, токены и ссылки на видео скрыты. Журнал хранится до закрытия VFM.', details);
    list.scrollTop = current.listScroll || 0;
  }

  function openTraceEntry(index) {
    var list = screen.querySelector('.trace-list');
    view.listScroll = list ? list.scrollTop : 0;
    view.selected = index;
    render('trace-details');
  }

  function readingKey(node, key) {
    if (!node) { return false; }
    if (view.name === 'details' && node.getAttribute('data-key') === 'detail-facts') {
      var lower = key === 40 || key === 34 || key === 428;
      var higher = key === 38 || key === 33 || key === 427;
      if (higher && node.scrollTop <= 1) { ensureFocus('detail-more'); return true; }
      if (lower && node.scrollTop + node.clientHeight >= node.scrollHeight - 1) { return false; }
      if (lower || higher) {
        node.scrollTop += (lower ? 1 : -1) * (key === 38 || key === 40 ? 72 : Math.max(72, node.clientHeight - 35));
        return true;
      }
      return false;
    }
    if (view.name !== 'trace' && view.name !== 'diagnostics') { return false; }
    var focus = node.getAttribute('data-key');
    var down = key === 40 || key === 34 || key === 428;
    var up = key === 38 || key === 33 || key === 427;
    var byPage = key !== 38 && key !== 40;
    if (focus === 'trace-details' && key === 37) {
      ensureFocus('trace-' + (view.selected || 0));
      return true;
    }
    if (focus === 'diagnostic-reading' || focus === 'trace-details') {
      if (!down && !up) { return false; }
      if (focus === 'diagnostic-reading' && up && node.scrollTop <= 1) { return false; }
      var step = byPage ? Math.max(50, node.clientHeight - 40) : 72;
      node.scrollTop += down ? step : -step;
      return true;
    }
    var row = /^trace-(\d+)$/.exec(focus || '');
    if (!row || !view.entries) { return false; }
    var index = Number(row[1]);
    if (key === 39) { openTraceEntry(index); return true; }
    if (!down && !up) { return false; }
    if (up && index === 0) { ensureFocus('refresh-trace'); return true; }
    var rows = byPage ? Math.max(1, Math.floor(node.parentNode.clientHeight / (node.offsetHeight + 12)) - 1) : 1;
    var next = Math.max(0, Math.min(view.entries.length - 1, index + (down ? rows : -rows)));
    ensureFocus('trace-' + next);
    return true;
  }

  function showExamples() { title('Проверка плеера', 'Тестовые клипы встроены в приложение и работают без сети.'); renderTiles(examples); }

  function restoreSession(force) {
    if (force !== true && api.account() !== 'saved') { return; }
    restoreError = null;
    api.refresh(function (error) {
      if (error && error.code === 'cancelled') { return; }
      restoreError = error || null;
      if (!error) { refreshDetailCache(); }
      if (view.name === 'account') { render(error ? (api.account() === 'guest' ? 'login' : 'recover-session') : 'sign-out'); }
      else { refreshAccountChrome(); if (view.name === 'details') { refreshRating(view); } }
    });
    if (view.name === 'account' && api.account() === 'restoring') { render('sign-out'); }
  }

  function showAccount() {
    var current = view;
    var state = current.websiteForm ? 'guest' : api.account();
    var site = api.site ? api.site() : '';
    var siteText = site ? site.charAt(0).toUpperCase() + site.slice(1) : '';
    title(state === 'guest' ? 'Вход в Filmix' : 'Личный кабинет');
    var preference = el('div', 'account-quality', null, screen);
    var qualityField = selectField(preference, 'preferred-quality', 'Предпочтительное качество',
      core.qualityCaps.map(function (quality) { return [String(quality), qualityLabel(quality)]; }),
      String(preferredQualityCap));
    var themeField = selectField(preference, 'theme', 'Тема оформления', [['dark', 'Тёмная'], ['light', 'Светлая']], theme);
    var watchedField = selectField(preference, 'hide-watched', 'Скрывать просмотренные фильмы',
      [['off', 'Выключено'], ['on', 'Включено']], hideWatched ? 'on' : 'off');
    watchedField.addEventListener('change', function () {
      hideWatched = watchedField.value === 'on';
      if (!storage.set('hideWatched', hideWatched)) { notice(preference, 'Не удалось сохранить настройку.'); }
      reapplyWatchedFilter();
    });
    themeField.addEventListener('change', function () {
      theme = themeField.value === 'light' ? 'light' : 'dark';
      themeField.value = theme;
      applyTheme();
      if (!storage.set('theme', theme)) { notice(preference, 'Тема изменена до закрытия VFM. Сохранить настройку не удалось.'); }
    });
    var preferenceNote = el('p', 'caption', 'Автоматический выбор при открытии фильма. Если нужного качества нет, берём ближайшее ниже; настройка сохраняется на телевизоре.', preference);
    qualityField.addEventListener('change', function () {
      var selected = qualityField.value === '1080-ultra' ? '1080-ultra' : Number(qualityField.value);
      preferredQualityCap = core.qualityCap(selected);
      preferenceNote.textContent = storage.set('preferredQuality', preferredQualityCap) ?
        'Сохранено: ' + qualityLabel(preferredQualityCap) + '. Для новых карточек.' :
        'Выбрано до закрытия VFM. Сохранить настройку не удалось.';
    });
    if (api.supportsSite) {
      var siteRow = el('div', 'row', null, screen);
      el('span', 'caption', site ? 'Сайт · ' + site : state === 'restoring' ? 'Выбираем адрес Filmix…' : 'Сайт Filmix пока недоступен', siteRow);
      button(siteRow, 'site-settings', 'Адрес сайта', function () { enter({ name: 'sites' }); }).disabled = !!current.waiting;
    }
    if (state !== 'guest' && current.notice) { notice(screen, current.notice, !!current.failed); }
    if (restoreError && !current.notice) {
      notice(screen, restoreError.code === 'signin' && state === 'guest' ? 'Срок сохранённого сеанса истёк. Войдите в Filmix снова.' :
        (state === 'saved' ? 'Сеанс сохранён. ' : '') + message(restoreError), true);
    }
    if (state !== 'guest') {
      if (state === 'active') {
        var profile = api.profile();
        el('p', 'caption', 'Вы вошли. ' + profile.name + ' · ' + profile.subscription, screen);
        if (profile.website) {
          notice(screen, 'Вход на ' + siteText + ' подтверждён. VFM запрашивает доступное качество у сайта.');
          button(screen, 'check-session', 'Проверить сеанс', function () { restoreSession(true); });
        } else { notice(screen, 'Управление подпиской в VFM недоступно. Используйте сайт Filmix.'); }
        if (!api.remembered()) { notice(screen, 'Сеанс действует до закрытия VFM. Сохранить его для следующего запуска не удалось.'); }
      } else if (state === 'restoring') { notice(screen, 'Проверяем сохранённый сеанс Filmix…'); return; }
      else { button(screen, 'recover-session', 'Восстановить сеанс', restoreSession, 'button primary'); }
      if (api.supportsSite && (!api.profile().website || state === 'saved') && state !== 'restoring') {
        button(screen, 'link-website', api.profile().website ? 'Войти заново' : 'Войти через сайт Filmix', function () {
          current.websiteForm = true; current.mobileLogin = false; current.notice = ''; current.failed = false;
          render('login');
        });
      }
      button(screen, 'sign-out', 'Выйти из аккаунта', function () {
        function finishLogout(error) {
          current.notice = error ? message(error) : ''; current.failed = !!error; restoreError = null;
          if (!error) { refreshDetailCache(); }
          if (view === current) { render(error ? 'sign-out' : 'login'); }
          else { refreshAccountChrome(); }
        }
        if (api.supportsSite) { api.logout(finishLogout); }
        else { api.logout(); finishLogout(null); }
      });
      return;
    }
    var form = el('form', 'card-form', null, screen);
    function field(id, label, type) {
      var text = el('label', '', label, form); text.htmlFor = id;
      var input = el('input', 'field', null, form); input.id = id; input.type = type; input.maxLength = 200;
      input.setAttribute('data-key', id); input.setAttribute('autocomplete', 'off'); input.disabled = !!current.waiting;
      return input;
    }
    var login = field('login', 'Логин Filmix', 'text');
    var password = field('password', 'Пароль', 'password');
    if (api.supportsSite) {
      notice(form, current.mobileLogin ? 'Вход через ТВ API Filmix.' : siteText ? 'Вход через сайт ' + siteText + '.' :
        'Проверяем адрес для входа. При необходимости выберите его вручную.');
    }
    var actions = el('div', 'row account-actions', null, form);
    var toggle = button(actions, 'show-password', 'Показать пароль', function () {
      var visible = password.type === 'password';
      password.type = visible ? 'text' : 'password';
      toggle.textContent = visible ? 'Скрыть пароль' : 'Показать пароль';
      toggle.setAttribute('aria-pressed', String(visible));
    });
    toggle.disabled = !!current.waiting;
    var submitButton = button(actions, 'sign-in', current.waiting ? 'Вход…' : 'Войти', submit, 'button primary');
    submitButton.disabled = !!current.waiting || (api.supportsSite && !current.mobileLogin && !site);
    if (api.supportsSite) {
      button(actions, 'switch-login', current.websiteForm ? 'К личному кабинету' : current.mobileLogin ? 'Вход через сайт Filmix' : 'Вход через ТВ API', function () {
        if (current.websiteForm) {
          current.websiteForm = false; current.notice = ''; current.failed = false;
          render('link-website'); return;
        }
        current.mobileLogin = !current.mobileLogin; current.notice = ''; current.failed = false;
        render('login');
      }).disabled = !!current.waiting;
    }
    submitButton.addEventListener('keydown', function (event) {
      if ((event.keyCode || event.which) === 13 && event.repeat) { event.preventDefault(); }
    });
    var validation = notice(form, '', true);
    if (current.failed && current.notice) { validation.textContent = current.notice;
      if (api.diagnostic()) { el('div', 'meta', api.diagnostic(), form); } }
    else { validation.setAttribute('hidden', 'hidden'); }
    form.addEventListener('submit', function (event) { event.preventDefault(); });
    [login, password].forEach(function (input) {
      input.addEventListener('keydown', function (event) {
        if ((event.keyCode || event.which) !== 13) { return; }
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) { return; }
        focusAndReveal(input === login ? password : submitButton);
      });
    });
    function submit(event) {
      if (event) { event.preventDefault(); }
      if (current.waiting) { return; }
      var name = login.value.trim();
      var phrase = password.value;
      if (!name || !phrase.trim()) {
        validation.textContent = message({ code: 'credentials' });
        validation.removeAttribute('hidden');
        (name ? password : login).focus();
        return;
      }
      password.value = '';
      current.waiting = true; current.notice = ''; render();
      api.signIn(name, phrase, finish, current.mobileLogin, site);
    }
    function finish(error) {
      current.waiting = false; current.failed = !!error;
      current.notice = error ? message(error) : 'Вход подтверждён сервером Filmix.';
      if (!error) { current.websiteForm = false; restoreError = null; refreshDetailCache(); }
      if (view === current) { render(error ? 'login' : 'sign-out'); }
      else { refreshAccountChrome(); }
    }
  }

  function websiteChanged(previous, site) {
    if (previous) {
      catalogFacets = null;
      restoreError = null;
      refreshDetailCache();
      stack.concat([{ view: view }]).forEach(function (entry) {
        var page = entry.view;
        if (page.name !== 'catalog' && page.name !== 'search') { return; }
        page.request = (page.request || 0) + 1;
        page.result = null; page.loading = false; page.error = null; page.page = 1;
        page.genres = []; page.featuredShelf = null; page.filterCursor = null;
        page.smartFeatured = null; page.smartFeaturedNextAt = 0; page.smartFeaturedLoading = false;
        page.smartFeaturedToken = (page.smartFeaturedToken || 0) + 1;
      });
    }
    window.setTimeout(function () {
      if (api.site() !== site) { return; }
      if (((view.name === 'account' || view.name === 'sites') && !view.waiting) ||
          (previous && (view.name === 'catalog' || view.name === 'search'))) {
        render(focusKey());
      } else { refreshAccountChrome(); }
    }, 0);
  }

  function showSites() {
    var current = view;
    var settings = api.settings();
    var active = api.site();
    var builtIn = window.VFMHosts.builtIn;
    var all = builtIn.concat(settings.custom);
    var choices = all.map(function (host) { return [host, host]; });
    var modes = [['auto', 'Авто']].concat(choices);
    if (settings.mode === 'manual' && all.indexOf(settings.manual) < 0) {
      modes.push([settings.manual, settings.manual + ' · свой адрес']);
    }
    title('Адрес Filmix', active ? 'Сейчас используется ' + active : 'Сайт пока недоступен.');
    var settingsRow = el('div', 'chips site-controls', null, screen);
    var mode = selectField(settingsRow, 'site-mode', 'Подключение', modes, settings.mode === 'auto' ? 'auto' : settings.manual);
    var priority = selectField(settingsRow, 'site-priority', 'Первый адрес в «Авто»', [['', 'Стандартный порядок']].concat(choices), settings.priority);
    var order = settings.priority ? [settings.priority].concat(builtIn.filter(function (host) { return host !== settings.priority; })) : builtIn;
    el('p', 'meta', 'Порядок «Авто» · ' + order.join(' → '), screen);
    mode.disabled = priority.disabled = !!current.waiting;
    mode.addEventListener('change', function () {
      update({ action: 'select', mode: mode.value === 'auto' ? 'auto' : 'manual', host: mode.value }, 'site-mode');
    });
    priority.addEventListener('change', function () {
      update({ action: 'priority', host: priority.value }, 'site-priority');
    });
    var options = el('div', 'row', null, screen);
    button(options, 'site-retry', 'Проверить адрес', function () {
      update({ action: 'select', mode: settings.mode, host: settings.manual }, 'site-retry');
    }).disabled = !!current.waiting;
    button(options, 'site-back', 'К аккаунту', back);
    if (settings.custom.length) {
      var saved = el('div', 'row', null, screen);
      settings.custom.forEach(function (host, index) {
        button(saved, 'site-remove-' + index, 'Удалить ' + host, function () {
          update({ action: 'remove', host: host }, 'site-mode');
        }).disabled = !!current.waiting;
      });
    }
    var form = el('form', 'card-form', null, screen);
    var label = el('label', '', 'Свой HTTPS-адрес', form);
    label.htmlFor = 'site-address';
    var input = el('input', 'field', null, form);
    input.id = 'site-address'; input.type = 'text'; input.maxLength = 270;
    input.placeholder = 'Домен сайта'; input.value = current.draft || '';
    input.setAttribute('data-key', 'site-address'); input.setAttribute('autocomplete', 'off');
    input.disabled = !!current.waiting;
    input.addEventListener('input', function () { current.draft = input.value; });
    var buttons = el('div', 'row', null, form);
    var use = button(buttons, 'site-use', 'Использовать', function () { submit('use'); });
    var add = button(buttons, 'site-add', 'Добавить в список', function () { submit('add'); }, 'button primary');
    use.disabled = add.disabled = !!current.waiting;
    form.addEventListener('submit', function (event) { event.preventDefault(); submit('use'); });
    input.addEventListener('keydown', function (event) {
      if ((event.keyCode || event.which) === 13) { event.preventDefault(); event.stopPropagation(); focusAndReveal(use); }
    });
    if (current.waiting) { notice(screen, 'Проверяем доступность сайта…'); }
    else if (current.notice) { notice(screen, current.notice, current.failed); }
    function submit(action) {
      var host = window.VFMHosts.normalize(input.value);
      if (!host) {
        current.draft = input.value; current.notice = message({ code: 'site_address' }); current.failed = true;
        render('site-address'); return;
      }
      current.draft = input.value;
      update({ action: action, host: host }, 'site-mode');
    }
    function update(data, key) {
      if (current.waiting) { return; }
      current.draft = input.value;
      current.waiting = true; current.notice = ''; render();
      api.changeSite(data, function (error) {
        current.waiting = false; current.failed = !!error;
        current.notice = error ? (error.code === 'storage' ? 'Не удалось сохранить адреса Filmix.' : message(error)) : 'Настройки сохранены.';
        if (!error && (data.action === 'use' || data.action === 'add')) { current.draft = ''; }
        if (view === current) { render(key); }
      });
    }
    if (!current.loaded) {
      current.loaded = true;
      api.readSites(function () { if (view === current && !current.waiting) { render(focusKey()); } });
    }
  }

  function refreshDetailCache() {
    stack.forEach(function (entry) { if (entry.view.name === 'details' && !entry.view.item.example) {
      entry.view.tracks = null; entry.view.error = null;
      entry.view.voteChecked = false; entry.view.voteDirection = undefined; entry.view.voteNotice = '';
    } });
  }

  function showExit() {
    title('Закрыть VFM?');
    button(screen, 'stay', 'Остаться', back, 'button primary');
    button(screen, 'exit-now', 'Закрыть', function () { window.close(); });
  }

  function play(item, track, source, start) {
    enter({ name: 'player', item: item, track: track, source: source, start: start, tracks: view.tracks });
  }

  function nextTrack(tracks, current) {
    if (!current.episode || !tracks) { return null; }
    var next = tracks.reduce(function (candidate, track) {
      var afterCurrent = track.episode > 0 && (track.season > current.season ||
        track.season === current.season && track.episode > current.episode);
      if (!afterCurrent || !track.sources.length) { return candidate; }
      if (!candidate || track.season < candidate.season || track.season === candidate.season &&
          (track.episode < candidate.episode || track.episode === candidate.episode && track.voice === current.voice)) { return track; }
      return candidate;
    }, null);
    return next;
  }

  function sameEpisode(track, current) { return track.season === current.season && track.episode === current.episode; }

  function sameQuality(track, source) {
    return track.sources.filter(function (option) { return qualityKey(option) === qualityKey(source); })[0];
  }

  function lowerQuality(track, source) {
    return track.sources.filter(function (option) { return qualityRank(option) < qualityRank(source); })[0];
  }

  function showPlayer() {
    var current = view;
    var stage = el('div', 'stage', null, screen);
    var video = el('video', '', null, stage);
    video.preload = 'auto'; video.muted = !!current.track.mute;
    var overlay = el('section', 'overlay', null, stage);
    el('h1', '', current.item.title, overlay);
    if (current.track.episode) { el('p', 'player-episode', 'Сезон ' + current.track.season + ' · серия ' + current.track.episode, overlay); }
    var event = el('p', 'player-status', 'Открываем видео…', overlay);
    event.setAttribute('role', 'status');
    var line = el('div', 'row player-line', null, overlay);
    var row = el('div', 'row player-options', null, overlay);
    var skips = el('div', 'player-options-left', null, row);
    var toggle = button(row, 'toggle', '', function () {
      stopAutoplay();
      if (video.error || player.problem) { retrySource(); return; }
      if (player.wantsPlay && !player.ended && (!video.paused || !player.ready)) { player.pause(); return; }
      if (player.ended) { seekTo(0); player.ended = false; }
      requestPlay();
      showControls();
    }, 'player-toggle');
    var timeline = el('input', 'timeline', null, line);
    timeline.type = 'range'; timeline.min = '0'; timeline.max = '0'; timeline.value = '0'; timeline.step = '1';
    timeline.disabled = true;
    timeline.setAttribute('data-key', 'timeline');
    timeline.setAttribute('aria-label', 'Позиция просмотра. Стрелки выбирают, OK перематывает.');
    var time = el('div', 'player-time', null, line);
    var target = el('span', 'seek-position', '', time);
    var played = el('span', '', '0:00', time);
    var streams = el('div', 'player-options-right', null, row);
    var player = { video: video, view: current, stage: stage, lastSaved: -1, ready: false, resume: current.start,
      ended: false, pending: null, timeline: timeline, wantsPlay: !current.paused, retrying: false, problem: false, waitTimer: null,
      lastPosition: current.start || 0, seekTarget: null, seekProbe: null };
    var timelineHold = null;
    var autoplayTimer = null;
    activePlayer = player;
    updateToggle();
    var stepField = selectField(skips, 'seek-step', 'Шаг перемотки', seekSteps.map(function (step) {
      return [String(step), seekStepLabel(step)];
    }), String(seekStep), true);
    var rewind = button(skips, 'rewind', '', function () { seek(-seekStep); }, 'player-small');
    el('span', 'skip-icon skip-left', null, rewind).setAttribute('aria-hidden', 'true');
    var rewindLabel = el('span', '', '', rewind);
    var forward = button(skips, 'forward', '', function () { seek(seekStep); }, 'player-small');
    var forwardLabel = el('span', '', '', forward);
    el('span', 'skip-icon', null, forward).setAttribute('aria-hidden', 'true');
    stepField.addEventListener('change', function () {
      seekStep = Number(stepField.value);
      storage.set('seekStep', seekStep);
      updateSeekLabels();
      showControls();
    });
    updateSeekLabels();
    var next = nextTrack(current.tracks, current.track);
    var nextButton;
    if (next) {
      nextButton = button(streams, 'next-episode', 'Следующая серия', function () {
        if (autoplayTimer !== null) { stopAutoplay(); return; }
        playNext();
      }, 'player-small player-next');
    }
    player.stopAutoplay = stopAutoplay;
    var voices = core.list(current.tracks).filter(function (track) { return sameEpisode(track, current.track) && track.sources.length; });
    if (!voices.length) { voices = [current.track]; }
    var voiceField = selectField(streams, 'player-voice', 'Озвучка', voices.map(function (track, index) {
      return [String(index), track.voice];
    }), String(voices.indexOf(current.track)), true);
    voiceField.addEventListener('change', function () {
      var track = voices[Number(voiceField.value)];
      if (!track || track === current.track) { return; }
      replaceVideo(track, sameQuality(track, current.source) || lowerQuality(track, current.source) || track.sources[0], position(), 'player-voice');
    });
    var qualityField = selectField(streams, 'player-quality', 'Качество', current.track.sources.map(function (source) {
      var key = qualityKey(source);
      return [String(key), qualityLabel(key)];
    }), String(qualityKey(current.source)), true);
    qualityField.addEventListener('change', function () {
      var source = current.track.sources.filter(function (option) { return String(qualityKey(option)) === qualityField.value; })[0];
      if (source && source !== current.source) { replaceVideo(current.track, source, position(), 'player-quality'); }
    });
    player.toggle = function () { toggle.click(); };
    player.pause = function () {
      stopAutoplay();
      player.wantsPlay = false;
      stopFrameRefresh();
      video.pause();
      player.pausedTarget = video.currentTime;
      updateToggle();
      clearWait();
      showControls();
      savePosition(player, false);
    };
    player.showControls = showControls;
    player.verticalKey = function (key, node, repeat) {
      if (key !== 38 && key !== 40) { return false; }
      if (key === 38 && line.contains(node)) { if (!repeat) { hideControls(); } return true; }
      if (key === 38) { focusAndReveal(timeline.disabled ? toggle : timeline); }
      else if (line.contains(node)) { focusAndReveal(toggle); }
      showControls();
      return true;
    };
    player.step = function (direction) { seek(direction * seekStep); };
    player.voiceSeek = function (seconds) {
      if (player.ready && (seconds === 30 || seconds === -30)) { seek(seconds); }
    };
    player.voiceNext = function () {
      if (next && player.ready) { stopAutoplay(); playNext(false); }
    };
    player.voiceNextAudio = function () {
      if (voices.length < 2 || !player.ready) { return; }
      var index = (voices.indexOf(current.track) + 1) % voices.length;
      var track = voices[index];
      replaceVideo(track, sameQuality(track, current.source) || lowerQuality(track, current.source) || track.sources[0], position(), 'player-voice');
    };
    player.timelineKey = function (key) {
      if (timeline.disabled || (timelineHold && timelineHold.key === key)) { return; }
      stopTimelineHold();
      var direction = key === 37 ? -1 : 1;
      var hold = { key: key, target: player.pending === null ? position() : player.pending, tick: 0,
        nextAt: timerNow() + timelineHoldDelay };
      timelineHold = hold;
      previewSeek(hold.target + direction * 15);
      function advance() {
        if (!valid() || timelineHold !== hold || timeline.disabled) { return; }
        var now = timerNow();
        var before = hold.tick;
        while (now >= hold.nextAt) {
          var stage = Math.min(timelineHoldSteps.length - 1, Math.floor(hold.tick / 3));
          hold.target = bounded(hold.target + direction * timelineHoldSteps[stage]);
          hold.tick += 1;
          hold.nextAt += timelineHoldInterval;
          if (hold.target <= 0 || hold.target >= video.duration - 0.1) { break; }
        }
        if (hold.tick !== before) { previewSeek(hold.target); }
        if (hold.target > 0 && hold.target < video.duration - 0.1) {
          hold.timer = window.setTimeout(advance, Math.max(0, Math.ceil(hold.nextAt - timerNow())));
        }
      }
      hold.timer = window.setTimeout(advance, Math.max(0, Math.ceil(hold.nextAt - timerNow())));
    };
    player.stopTimelineHold = stopTimelineHold;
    player.releaseTimelineKey = function (key) {
      if (!timelineHold || timelineHold.key !== key) { return false; }
      stopTimelineHold();
      if (player.pending !== null) { seekTo(player.pending); }
      return true;
    };
    player.cancelSeek = function () {
      stopTimelineHold();
      if (player.pending === null) { return false; }
      player.pending = null;
      updateTime(); showControls();
      return true;
    };
    function stopTimelineHold() {
      if (timelineHold) { window.clearTimeout(timelineHold.timer); timelineHold = null; }
    }

    function updateSeekLabels() {
      var shortStep = String(seekStep).replace('.', ',');
      rewindLabel.textContent = '−' + shortStep;
      forwardLabel.textContent = '+' + shortStep;
      rewind.setAttribute('aria-label', 'Назад на ' + seekStepLabel(seekStep));
      forward.setAttribute('aria-label', 'Вперёд на ' + seekStepLabel(seekStep));
      timeline.setAttribute('aria-label', 'Позиция просмотра. Удерживайте стрелку для ускорения и отпустите для перемотки.');
    }

    function updateToggle() {
      var playing = player.wantsPlay && !player.ended && !player.problem;
      toggle.setAttribute('data-playing', String(playing));
      toggle.setAttribute('aria-label', player.problem ? 'Повторить загрузку' : playing ? 'Пауза' : 'Смотреть');
    }

    function position() {
      if (player.resume) { return player.resume; }
      if (player.seekTarget !== null) { return player.seekTarget; }
      if (!player.wantsPlay && typeof player.pausedTarget === 'number') { return player.pausedTarget; }
      return video.currentTime || player.lastPosition;
    }

    function playNext(automatic) {
      if (player.ended) { player.wantsPlay = true; }
      replaceVideo(next, sameQuality(next, current.source) || lowerQuality(next, current.source) || next.sources[0], 0, 'toggle',
        null, automatic && !current.item.example);
    }

    function stopAutoplay() {
      if (autoplayTimer === null) { return; }
      window.clearTimeout(autoplayTimer);
      autoplayTimer = null;
      nextButton.textContent = 'Следующая серия';
      event.textContent = 'Просмотр завершён.';
    }

    function startAutoplay() {
      var deadline = timerNow() + 8000;
      nextButton.textContent = 'Отменить автопереход';
      function tick() {
        if (!valid() || !player.ended || document.hidden || choicePopup) { stopAutoplay(); return; }
        var remaining = Math.max(0, deadline - timerNow());
        if (!remaining) { playNext(true); return; }
        event.textContent = 'Следующая серия через ' + Math.ceil(remaining / 1000) + ' сек';
        autoplayTimer = window.setTimeout(tick, remaining % 1000 || 1000);
      }
      tick();
    }

    function replaceVideo(track, source, start, key, tracks, refreshOnError) {
      stopPlayer();
      view = { name: 'player', item: current.item, tracks: tracks || current.tracks, track: track, source: source,
        start: start, paused: !player.wantsPlay, refreshOnError: refreshOnError, autoSeekRecovery: current.autoSeekRecovery };
      var prior = stack.length && stack[stack.length - 1].view;
      if (prior && prior.name === 'details') {
        if (tracks) { prior.tracks = tracks; }
        prior.choice = { season: track.season, episode: track.episode, voice: track.voice, quality: qualityKey(source), qualityExplicit: true };
      }
      render(key);
    }

    function retrySource() {
      if (player.retrying) { return; }
      player.pending = null;
      updateTime();
      if (current.item.example) { replaceVideo(current.track, current.source, position(), 'toggle'); return; }
      player.retrying = true;
      clearWait();
      event.textContent = 'Получаем новый адрес видео…';
      showControls();
      log('Плеер', 'Запрос нового источника · ' + qualityLabel(qualityKey(current.source)));
      api.videos(current.item.id, function (error, tracks) {
        if (!valid()) { return; }
        player.retrying = false;
        var track = core.list(tracks).filter(function (option) {
          return sameEpisode(option, current.track) && option.voice === current.track.voice;
        })[0];
        var source = track && sameQuality(track, current.source);
        if (!error && source) { replaceVideo(track, source, position(), 'toggle', tracks); return; }
        player.problem = true;
        updateToggle();
        event.textContent = error ? 'Не удалось обновить адрес. ' + message(error) : 'Выбранное качество больше недоступно у Filmix.';
        log('Плеер', 'Обновление источника · ' + (error ? error.code : 'качество недоступно'));
        showControls();
      }, current.item);
    }

    function recoverNextSource() {
      if (!current.refreshOnError || !player.wantsPlay) { return false; }
      current.refreshOnError = false;
      retrySource();
      return true;
    }

    function valid() { return player === activePlayer; }
    function requestPlay() {
      stopFrameRefresh();
      player.pausedTarget = null;
      player.wantsPlay = true;
      updateToggle();
      video.muted = !!current.track.mute;
      if (video.readyState < 3) { waitForVideo(player.ready ? 'буферизация' : 'загрузка'); }
      try {
        var request = video.play();
        if (request && typeof request['catch'] === 'function') { request['catch'](function (error) {
          if (valid() && error.name === 'NotAllowedError') {
            player.pause();
            event.textContent = 'Нажмите ▶, чтобы запустить видео.';
          }
        }); }
      } catch (error) { mediaProblem('Движок телевизора отклонил запуск видео.', 'запуск'); }
    }
    function seek(delta) {
      seekTo(position() + delta);
    }
    function bounded(position) { return Math.max(0, Math.min(video.duration - 0.1, position)); }
    function seekTo(position) {
      if (!player.ready || timeline.disabled) { return; }
      stopAutoplay();
      stopTimelineHold();
      player.pending = null;
      try { applyPosition(bounded(position)); player.ended = false; }
      catch (error) { mediaProblem('Перемотка недоступна для этого потока.', 'перемотка'); }
      updateTime(); showControls();
    }

    function applyPosition(seconds) {
      stopFrameRefresh();
      if (!player.wantsPlay) {
        player.pausedTarget = seconds;
        if (legacyPauseFrame && Math.abs(video.currentTime - seconds) > 0.02) { player.framePending = seconds; }
      }
      // A legacy decoder can report the requested time before it actually seeks.
      player.seekTarget = seconds;
      player.seekProbe = null;
      video.currentTime = seconds;
      waitForVideo('перемотка');
    }

    function stopFrameRefresh() {
      player.framePending = null;
      if (!player.frameRefresh) { return; }
      window.clearTimeout(player.frameRefresh.limit);
      player.frameRefresh = null;
      video.pause();
      video.muted = !!current.track.mute;
    }
    player.stopFrameRefresh = stopFrameRefresh;

    function refreshPausedFrame() {
      if (typeof player.framePending !== 'number' || player.wantsPlay || document.hidden ||
          Math.abs(video.currentTime - player.framePending) > 0.35) { return; }
      var refresh = { target:player.framePending, limit:window.setTimeout(stopFrameRefresh, 700) };
      player.framePending = null;
      player.frameRefresh = refresh;
      video.muted = true;
      try {
        var started = video.play();
        if (started && typeof started['catch'] === 'function') {
          started['catch'](function () { if (player.frameRefresh === refresh) { stopFrameRefresh(); } });
        }
      } catch (error) { stopFrameRefresh(); }
    }
    function previewSeek(position) {
      if (timeline.disabled || !isFinite(position)) { return; }
      player.pending = bounded(position);
      updateTime(); showControls();
    }
    function updateTime() {
      var duration = isFinite(video.duration) ? video.duration : 0;
      var shownPosition = !player.wantsPlay && typeof player.pausedTarget === 'number' ? player.pausedTarget : video.currentTime;
      played.textContent = clock(shownPosition) + (duration ? ' / ' + clock(duration) : '');
      target.textContent = player.pending === null ? '' : 'Перейти к ' + clock(player.pending);
      if (!timeline.disabled) {
        var position = player.pending === null ? shownPosition : player.pending;
        timeline.value = String(Math.floor(position));
        timeline.setAttribute('aria-valuetext', clock(position));
      }
    }
    function showControls() {
      stage.className = 'stage';
      window.clearTimeout(player.hideTimer);
      player.hideTimer = window.setTimeout(function () {
        if (valid() && !video.paused && player.ready && player.pending === null && document.activeElement !== timeline &&
            !choicePopup && !player.retrying && !player.problem) {
          hideControls();
        }
      }, 6500);
    }
    function hideControls() {
      stopAutoplay();
      player.cancelSeek();
      window.clearTimeout(player.hideTimer);
      stage.className = 'stage controls-hidden';
    }
    function resume() {
      if (!valid() || video.readyState < 1) { return; }
      player.ready = true;
      timeline.disabled = !isFinite(video.duration) || video.duration < 1;
      forward.disabled = rewind.disabled = timeline.disabled;
      timeline.max = String(timeline.disabled ? 0 : Math.floor(video.duration));
      if (player.resume > 0 && isFinite(video.duration) && video.duration > 1) {
        try { applyPosition(Math.max(0, Math.min(player.resume, video.duration - 0.5))); player.resume = 0; }
        catch (error) { return; }
      }
      updateTime();
    }

    function clearWait() {
      window.clearTimeout(player.waitTimer);
      player.waitTimer = null;
    }

    function mediaProblem(text, phase) {
      clearWait();
      player.problem = true;
      event.textContent = text;
      updateToggle();
      log('Плеер', phase + ' · ' + qualityLabel(qualityKey(current.source)));
      showControls();
    }

    function recoverSeekSource() {
      if (player.seekTarget === null || !player.wantsPlay || current.item.example || current.autoSeekRecovery) { return false; }
      current.autoSeekRecovery = true;
      clearWait();
      log('Плеер', 'Восстановление перемотки · новый источник');
      retrySource();
      return true;
    }

    function waitForVideo(phase) {
      if (player.waitTimer !== null || player.retrying || player.problem) { return; }
      player.waitTimer = window.setTimeout(function () {
        if (valid() && !recoverNextSource()) {
          if (recoverSeekSource()) { return; }
          mediaProblem('Видео долго не отвечает. Нажмите ▶ для повтора или выберите другое качество.', 'Тайм-аут · ' + phase);
        }
      }, 20000);
    }

    function buffered() {
      // canplay/playing may arrive while the native seek is still stalled.
      if (player.seekTarget !== null || video.seeking) { return; }
      clearWait();
      if (!player.retrying && !video.error) {
        player.problem = false;
        updateToggle();
        if (!player.ended) { event.textContent = ''; }
      }
    }

    timeline.addEventListener('input', function () { stopTimelineHold(); previewSeek(Number(timeline.value)); });
    timeline.addEventListener('change', function () { seekTo(Number(timeline.value)); });
    timeline.addEventListener('blur', function () { if (valid()) { player.cancelSeek(); showControls(); } });
    forward.disabled = rewind.disabled = true;
    video.addEventListener('loadedmetadata', function () {
      resume();
      if (valid()) { log('Плеер', 'Метаданные получены · ' + (video.videoWidth || '?') + '×' + (video.videoHeight || '?')); }
    });
    video.addEventListener('durationchange', resume);
    video.addEventListener('canplay', function () {
      if (!valid()) { return; }
      resume();
      if (!video.seeking) { buffered(); }
    });
    video.addEventListener('playing', function () {
      if (!valid()) { return; }
      if (player.frameRefresh) {
        var refresh = player.frameRefresh;
        // `playing` can precede the first frame produced by the legacy TV decoder.
        var waitForFrame = function () {
          if (player.frameRefresh !== refresh) { return; }
          if (!video.seeking && video.currentTime >= refresh.target + 0.05) { stopFrameRefresh(); }
          else { window.requestAnimationFrame(waitForFrame); }
        };
        window.requestAnimationFrame(waitForFrame);
        return;
      }
      current.refreshOnError = false;
      buffered(); updateToggle(); showControls(); log('Плеер', 'Воспроизведение идёт');
    });
    video.addEventListener('waiting', function () {
      if (valid() && player.wantsPlay) {
        if (!player.retrying && !player.problem) { event.textContent = 'Буферизация…'; }
        waitForVideo(video.seeking ? 'перемотка' : 'буферизация');
      }
    });
    video.addEventListener('stalled', function () {
      if (valid() && (player.wantsPlay || !player.ready)) { waitForVideo('медиа перестало поступать'); }
    });
    video.addEventListener('seeking', function () { if (valid()) { waitForVideo('перемотка'); } });
    video.addEventListener('seeked', function () {
      if (!valid()) { return; }
      if (!player.wantsPlay && player.seekTarget !== null && Math.abs(video.currentTime - player.seekTarget) <= 1) {
        player.seekTarget = null;
        player.seekProbe = null;
        player.lastPosition = video.currentTime;
      }
      if (!player.wantsPlay || video.readyState >= 3) { buffered(); }
      refreshPausedFrame();
      updateTime();
      savePosition(player, false);
    });
    video.addEventListener('pause', function () {
      if (valid()) { updateToggle(); savePosition(player, false); }
    });
    video.addEventListener('timeupdate', function () {
      if (!valid()) { return; }
      if (player.seekTarget !== null && !video.seeking && !video.error && player.wantsPlay && video.readyState >= 3) {
        if (player.seekProbe !== null && video.currentTime > player.seekProbe + 0.05) {
          player.seekTarget = null;
          player.seekProbe = null;
          current.autoSeekRecovery = false;
          buffered();
        } else { player.seekProbe = video.currentTime; }
      }
      if (player.ready && !player.resume && !video.error && !video.seeking && player.seekTarget === null && !player.problem) { player.lastPosition = video.currentTime; }
      updateTime();
      if (video.currentTime >= 5 && Math.abs(video.currentTime - player.lastSaved) >= 5) { savePosition(player, false); }
    });
    video.addEventListener('ended', function () {
      if (!valid() || player.ended) { return; }
      clearWait();
      stopFrameRefresh();
      player.cancelSeek();
      player.ended = true;
      if (!video.seeking && isFinite(video.duration) && video.currentTime >= video.duration - 1) {
        player.seekTarget = null;
        player.seekProbe = null;
      }
      savePosition(player, true);
      event.textContent = 'Просмотр завершён.';
      updateToggle();
      if (next && !choicePopup && !document.hidden) { startAutoplay(); }
      if (!choicePopup) { ensureFocus(next ? 'next-episode' : 'toggle'); }
      showControls();
    });
    video.addEventListener('error', function () {
      if (!valid()) { return; }
      stopFrameRefresh();
      var code = video.error ? video.error.code : 0;
      if ((code === 2 || code === 4) && recoverNextSource()) { return; }
      if (code === 2 && recoverSeekSource()) { return; }
      var reason = { 1: 'Загрузка прервана.', 2: 'Сетевой сбой при загрузке видео.', 3: 'Телевизор не смог декодировать видео.',
        4: 'Источник недоступен или его формат не поддерживается.' }[code] || 'Видео не открылось.';
      if (!player.retrying) { mediaProblem(reason + ' Нажмите ▶ для повтора или выберите другое качество.', 'Ошибка медиа ' + code); }
    });
    video.src = current.source.url;
    waitForVideo('загрузка');
    if (player.wantsPlay) { requestPlay(); }
    showControls();
  }

  function savePosition(player, ended) {
    var video = player.video;
    if (!player.ready || player.resume || player.seekTarget !== null || video.seeking || player.problem || video.error || !isFinite(video.currentTime) || (video.currentTime < 5 && !ended)) { return; }
    var current = player.view;
    var entry = { key: core.idFor(current.item, current.track), item: current.item, season: current.track.season,
      episode: current.track.episode, voice: current.track.voice, quality: qualityKey(current.source),
      position: Math.floor(video.currentTime), duration: isFinite(video.duration) && video.duration > 0 ? video.duration : 0,
      done: ended || player.ended, updatedAt: Date.now() };
    player.lastSaved = video.currentTime;
    storage.set('history', core.historyUpdate(history(), entry));
    if (core.completedMovie(entry) && rememberReviewedMovie('completedMovies', completedMovies, current.item, true) && hideWatched) {
      reapplyWatchedFilter();
    }
  }

  function stopPlayer() {
    var player = activePlayer;
    if (!player) { return; }
    savePosition(player, player.ended);
    activePlayer = null;
    player.stopAutoplay();
    player.stopTimelineHold();
    player.stopFrameRefresh();
    window.clearTimeout(player.hideTimer); window.clearTimeout(player.waitTimer);
    player.video.pause(); player.video.removeAttribute('src'); player.video.load();
  }

  function rectangle(element) {
    var r = element.getBoundingClientRect();
    return { element: element, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2,
      left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }

  function focusGroup(node) {
    var group = /(?:^|\s)(?:nav|row|chips|search|posters|featured-controls|trace-list)(?:\s|$)/;
    for (var parent = node.parentNode; parent && parent !== shell; parent = parent.parentNode) {
      if (group.test(parent.className || '')) { return parent; }
    }
    return null;
  }

  var lastVoiceNonce = null;
  var voiceActions = {
    vfm_seek30_forward: true, vfm_seek30_back: true, vfm_next: true, vfm_voice: true,
    vfm_movies: true, vfm_series: true, vfm_history: true, vfm_resume: true,
    vfm_search: true, vfm_search_dune: true, vfm_search_query: true, vfm_favorite_add: true, vfm_favorites: true
  };
  function handleVoiceLaunch(event) {
    var p = event && event.detail;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (error) { return; } }
    if (!p || p.voiceVersion !== 2 || !Object.prototype.hasOwnProperty.call(voiceActions, p.voiceAction) ||
        typeof p.voiceNonce !== 'string' || !/^[0-9]{10,14}-[0-9]{1,10}$/.test(p.voiceNonce) || p.voiceNonce === lastVoiceNonce) { return; }
    var action = p.voiceAction;
    var voiceQuery = '';
    if (action === 'vfm_search_query') {
      if (typeof p.voiceQuery !== 'string' || p.voiceQuery.length > 96) { return; }
      voiceQuery = p.voiceQuery.trim().replace(/\s+/g, ' ');
      if (!/^[A-Za-z\u0400-\u04ff0-9][A-Za-z\u0400-\u04ff0-9 -]{0,95}$/.test(voiceQuery)) { return; }
    }
    lastVoiceNonce = p.voiceNonce;
    if (action === 'vfm_seek30_forward' || action === 'vfm_seek30_back') {
      if (activePlayer) { activePlayer.voiceSeek(action === 'vfm_seek30_forward' ? 30 : -30); }
      return;
    }
    if (action === 'vfm_next') { if (activePlayer) { activePlayer.voiceNext(); } return; }
    if (action === 'vfm_voice') { if (activePlayer) { activePlayer.voiceNextAudio(); } return; }
    if (action === 'vfm_favorite_add') { voiceSaveFavorite(); return; }
    if (action === 'vfm_resume' && activePlayer) {
      if (activePlayer.video.paused && !activePlayer.ended) { activePlayer.toggle(); } return;
    }
    if (activePlayer) { stopPlayer(); }
    if (action === 'vfm_movies' || action === 'vfm_series') {
      enter({ name: 'catalog', page: 1, category: action === 'vfm_movies' ? 's0' : 's7', genre: '', query: '' }); return;
    }
    if (action === 'vfm_history') { tab('history'); return; }
    if (action === 'vfm_favorites') { tab('voice-favorites'); return; }
    if (action === 'vfm_search_query') {
      enter({ name: 'search', page: 1, category: '', genre: '', query: voiceQuery });
      return;
    }
    if (action === 'vfm_search' || action === 'vfm_search_dune') {
      enter({ name: 'search', page: 1, category: '', genre: '', query: action === 'vfm_search_dune' ? 'Дюна' : '' });
      return;
    }
    if (action === 'vfm_resume') {
      var last = history().filter(function (entry) { return entry && entry.item && !entry.done && entry.position >= 5; })[0];
      if (!last) { tab('history'); return; }
      details(last.item, last);
      view.voiceResumeKey = last.key;
      render();
    }
  }
  document.addEventListener('webOSLaunch', handleVoiceLaunch);
  document.addEventListener('webOSRelaunch', handleVoiceLaunch);

  document.addEventListener('mousedown', function () {
    if (homeCatalogue(view)) { view.initialFeaturedFocus = false; }
  }, true);
  document.addEventListener('touchstart', function () {
    if (homeCatalogue(view)) { view.initialFeaturedFocus = false; }
  }, true);
  document.addEventListener('keydown', function (event) {
    var key = event.keyCode || event.which;
    if (homeCatalogue(view) && (key === 13 || key === 32 || key >= 37 && key <= 40 || key === 461 || key === 27 || key === 8)) {
      view.initialFeaturedFocus = false;
    }
    var node = document.activeElement;
    var timeline = activePlayer && node === activePlayer.timeline;
    var input = node && node.tagName === 'INPUT' && !timeline;
    var select = node && node.tagName === 'SELECT';
    if (choiceKey(event, key)) { return; }
    if (key === 461 || key === 27 || (key === 8 && !input)) {
      event.preventDefault();
      if (timeline && activePlayer.cancelSeek()) { return; }
      if (view.filtersOpen && (view.name === 'catalog' || view.name === 'search')) {
        view.filtersOpen = false; view.filterDraft = null; render('filters'); return;
      }
      if (input && key === 461) { node.blur(); ensureFocus(view.name === 'sites' ? 'site-use' : view.name === 'account' ? 'sign-in' : 'search-submit'); }
      else { back(); }
      return;
    }
    if (activePlayer && (key === 13 || key >= 37 && key <= 40) && activePlayer.stage.className.indexOf('controls-hidden') !== -1) {
      event.preventDefault(); if (!event.repeat) { activePlayer.showControls(); } return;
    }
    if (activePlayer && activePlayer.verticalKey(key, node, event.repeat)) { event.preventDefault(); return; }
    if (select && (key === 13 || key === 32 || (key === 40 && event.altKey))) {
      event.preventDefault();
      if (!event.repeat) { openChoices(node, node.choiceLabel); }
      return;
    }
    if (readingKey(node, key)) { event.preventDefault(); return; }
    if (timeline && (key === 13 || key === 37 || key === 39)) {
      event.preventDefault();
      if (key !== 13) { activePlayer.timelineKey(key); }
      return;
    }
    if ((key === 37 || key === 39) && node && node.hasAttribute('data-featured-slot') && view.featuredArrow) {
      event.preventDefault();
      view.featuredArrow(Number(node.getAttribute('data-featured-slot')), key === 37 ? -1 : 1);
      return;
    }
    if (activePlayer && (key === 415 || key === 19 || key === 412 || key === 417 || key === 413 || key === 179)) {
      event.preventDefault();
      if (key === 413) { back(); }
      else if (key === 412 || key === 417) { activePlayer.step(key === 412 ? -1 : 1); }
      else if (key === 19) { activePlayer.pause(); }
      else if (key === 179 || activePlayer.video.paused) { activePlayer.toggle(); }
      return;
    }
    if (key >= 37 && key <= 40 && !(input && node.type !== 'number' && (key === 37 || key === 39))) {
      event.preventDefault();
      if (!node || !node.getAttribute('data-key')) { ensureFocus(''); return; }
      var group = key === 37 || key === 39 ? focusGroup(node) : null;
      var next = core.selectDirection(rectangle(node), focusables(group || shell).filter(function (item) { return item !== node; }).map(rectangle), key);
      if (next) { focusAndReveal(next.element); }
      preloadAfterFocus(next ? next.element : node, key);
      if (activePlayer) { activePlayer.showControls(); }
    }
  });
  document.addEventListener('keyup', function (event) {
    if (activePlayer && activePlayer.releaseTimelineKey(event.keyCode || event.which)) { event.preventDefault(); }
  });
  window.addEventListener('blur', function () { if (activePlayer) { activePlayer.cancelSeek(); } });
  window.addEventListener('resize', function () { syncHeader(); });

  window.addEventListener('pagehide', function () {
    if (activePlayer) { activePlayer.stopAutoplay(); savePosition(activePlayer, activePlayer.ended); }
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      if (voteScan !== null) { window.clearTimeout(voteScan); voteScan = null; }
      loadMetadata.visible([]);
      if (activePlayer) { activePlayer.cancelSeek(); activePlayer.pause(); }
    } else { scheduleVotes(); if (homeCatalogue(view)) { prepareSmartFeatured(view); } }
  });
  window.addEventListener('popstate', function () {
    try { window.history.pushState({ vfm: true }, ''); } catch (error) { /* The remote Back key still works. */ }
    if (!choicePopup && activePlayer && activePlayer.cancelSeek()) { return; }
    back();
  });
  try { window.history.replaceState({ vfm: true }, ''); window.history.pushState({ vfm: true }, ''); } catch (error) { log('Запуск', 'History API недоступен. Используется клавиша Back.'); }
  boot.refresh = refreshDiagnostics;
  render();
  boot.ready();
  syncHeader();
  window.setTimeout(function () {
    if (api.initializeSite && api.account() === 'guest') {
      api.initializeSite(function (error) {
        restoreError = error || null;
        if (view.name === 'account' && !view.waiting) { render(api.account() === 'guest' ? 'login' : 'sign-out'); }
        else { refreshAccountChrome(); }
      });
      refreshAccountChrome();
    } else { restoreSession(); }
  }, 0);
}(window, document, window.VFMCore, window.VFMFilmix));
