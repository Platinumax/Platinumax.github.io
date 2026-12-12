(function (window, document, core, filmix) {
  'use strict';

  var screen = document.getElementById('screen');
  var topbar = document.getElementById('topbar');
  var footer = document.getElementById('footer');
  var shell = document.getElementById('shell');
  var boot = window.VFMStart;
  var storage;
  try { storage = core.makeStorage(window.localStorage); } catch (error) { storage = core.makeStorage(null); }
  var api = filmix.create(filmix.transport, storage, log);
  var loadMetadata = filmix.createMetadata(log);
  var view = { name: 'catalog', page: 1, category: '', genre: '', query: '' };
  var stack = [];
  var activePlayer = null;
  var ratingTimer = null;
  var ratingPending = false;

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
    if (error.code === 'busy') { return 'Запрос входа уже выполняется.'; }
    if (error.code === 'signin' || error.status === 401 || error.status === 403) { return 'Filmix отклонил вход или доступ. Проверьте данные и подписку либо войдите снова.'; }
    if (error.status === 429) { return 'Filmix ограничил частоту запросов. Повторите позже.'; }
    if (error.code === 'response') { return 'Filmix вернул ответ в неожиданном формате.'; }
    return 'Запрос к Filmix не выполнен' + (error.status ? ' (HTTP ' + error.status + ')' : '') + '.';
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
    if (target) { target.focus(); }
  }

  function enter(next) {
    stack.push({ view: view, key: focusKey(), y: window.pageYOffset });
    view = next;
    window.scrollTo(0, 0);
    render();
  }

  function back() {
    if (activePlayer) { stopPlayer(); }
    var previous = stack.pop();
    if (!previous) {
      enter({ name: 'exit' });
      return;
    }
    view = previous.view;
    render(previous.key);
    window.scrollTo(0, previous.y);
  }

  function tab(name) {
    if (activePlayer) { stopPlayer(); }
    if (view.name === name) { return; }
    enter({ name: name, page: 1, category: '', genre: '', query: '' });
  }

  function renderChrome() {
    topbar.textContent = '';
    footer.textContent = '';
    var brand = el('div', 'brand', 'VFM', topbar);
    el('small', '', 'Vlas Filmix', brand);
    var nav = el('nav', 'nav', null, topbar);
    [['catalog', 'Каталог'], ['search', 'Поиск'], ['history', 'История'], ['diagnostics', 'Диагностика'],
      ['account', api.account() === 'active' ? 'Аккаунт Filmix' : 'Войти']].forEach(function (item) {
      var style = view.name === item[0] ? 'active' : '';
      if (item[0] === 'account') { style += ' account'; }
      button(nav, 'nav-' + item[0], item[1], function () { tab(item[0]); }, style || 'nav-item');
    });
    el('span', '', 'Стрелки — выбор     ·     OK — открыть     ·     Back — назад', footer);
  }

  function render(key) {
    screen.textContent = '';
    shell.className = view.name === 'player' ? 'player' : '';
    renderChrome();
    if (view.name === 'catalog' || view.name === 'search') { showCatalog(); scheduleRating(); }
    if (view.name === 'details') { showDetails(); }
    if (view.name === 'history') { showHistory(); }
    if (view.name === 'diagnostics') { showDiagnostics(); }
    if (view.name === 'examples') { showExamples(); }
    if (view.name === 'account') { showAccount(); }
    if (view.name === 'player') { showPlayer(); }
    if (view.name === 'exit') { showExit(); }
    ensureFocus(key || (view.name === 'catalog' ? 'cat-all' : ''));
  }

  function catalogLoad() {
    var current = view;
    var request = (current.request || 0) + 1;
    current.request = request;
    current.loading = true;
    current.error = null;
    current.result = null;
    render(focusKey());
    api.catalog(current.query, current.page, function (error, result) {
      if (current.request !== request) { return; }
      current.loading = false;
      current.error = error;
      current.result = result;
      if (view === current) { render(focusKey()); }
    });
  }

  function showCatalog() {
    var current = view;
    var isSearch = current.name === 'search';
    title(isSearch ? 'Поиск' : 'Каталог Filmix', isSearch ? '' : 'Фильмы, сериалы и мультфильмы из каталога Filmix.');
    if (isSearch) {
      var form = el('form', 'search', null, screen);
      var input = el('input', 'field', null, form);
      input.type = 'search'; input.value = current.query; input.maxLength = 100;
      input.setAttribute('data-key', 'search-field'); input.setAttribute('aria-label', 'Название фильма или сериала');
      input.placeholder = 'Название фильма или сериала';
      var submit = function (event) {
        if (event) { event.preventDefault(); }
        var query = input.value.trim();
        if (!query) { input.focus(); return; }
        current.query = query; current.page = 1; current.genre = ''; current.category = ''; catalogLoad();
      };
      button(form, 'search-submit', 'Найти', submit, 'button primary').type = 'submit';
      form.addEventListener('submit', submit);
      if (!current.query) { return; }
    }

    if (!current.loading && !current.result && !current.error) {
      window.setTimeout(function () { if (view === current && !current.loading && !current.result && !current.error) { catalogLoad(); } }, 50);
    }
    if (current.error) {
      notice(screen, message(current.error), true);
      button(screen, 'retry-catalog', 'Повторить', catalogLoad, 'button primary');
      button(screen, 'try-example', 'Проверить плеер', function () { enter({ name: 'examples' }); });
    }
    if (current.loading) { notice(screen, 'Загрузка…'); }
    if (!current.result) { return; }

    var filter = el('div', 'chips', null, screen);
    core.categories.forEach(function (category) {
      button(filter, 'cat-' + (category.id || 'all'), category.label, function () {
        current.category = category.id; current.genre = ''; render(focusKey());
      }, 'chip' + (current.category === category.id ? ' active' : ''));
    });
    var categoryItems = current.result.items.filter(function (item) { return !current.category || item.section === current.category; });
    var foundGenres = [];
    categoryItems.forEach(function (item) { item.genres.forEach(function (genre) {
      if (foundGenres.indexOf(genre) === -1) { foundGenres.push(genre); }
    }); });
    if (foundGenres.length) {
      button(filter, 'genres', current.genre ? 'Жанр: ' + current.genre : 'Жанры страницы', function () {
        current.pickingGenre = !current.pickingGenre; render('genres');
      }, 'chip' + (current.genre ? ' active' : ''));
    }
    if (current.pickingGenre && foundGenres.length) {
      var genres = el('div', 'chips', null, screen);
      [''].concat(foundGenres.sort()).forEach(function (genre, index) {
        button(genres, 'genre-' + index, genre || 'Все жанры', function () {
          current.genre = genre; current.pickingGenre = false; render('genres');
        }, 'chip' + (current.genre === genre ? ' active' : ''));
      });
    }
    var items = categoryItems.filter(function (item) { return !current.genre || item.genres.indexOf(current.genre) !== -1; });
    if (!items.length) { notice(screen, 'На этой странице ничего не найдено. Смените фильтр или страницу.'); }
    else { renderTiles(items); }

    var pager = el('div', 'row', null, screen);
    if (current.page > 1) { button(pager, 'previous', 'Назад', function () { changePage(-1); }); }
    el('span', 'caption', 'Страница ' + current.page + '\u00a0\u00a0', pager);
    if (current.result.next) { button(pager, 'next', 'Далее', function () { changePage(1); }); }
    function changePage(delta) { current.page += delta; current.genre = ''; current.pickingGenre = false; window.scrollTo(0, 0); catalogLoad(); }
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

  function renderTiles(items) {
    var shelf = el('div', 'posters', null, screen);
    items.forEach(function (item) {
      var node = button(shelf, 'item-' + item.id, '', function () { details(item); }, 'tile');
      poster(item, node);
      var text = el('div', 'tile-text', null, node);
      el('b', '', item.title, text);
      el('span', '', (item.year ? item.year + ' · ' : '') + (item.example ? 'Тестовое видео' : item.series ? 'Сериал' : 'Фильм'), text);
      node.vfmItem = item;
      showRating(item.rating, text);
    });
  }

  function showRating(value, container) {
    if (typeof value !== 'number') { return; }
    el('span', 'filmix-score', 'Filmix ' + String(value).replace('.', ',') + '/10', container);
  }

  function scheduleRating() {
    if (ratingPending || ratingTimer !== null || (view.name !== 'catalog' && view.name !== 'search')) { return; }
    ratingTimer = window.setTimeout(loadVisibleRating, 100);
  }

  function loadVisibleRating() {
    ratingTimer = null;
    if (view.name !== 'catalog' && view.name !== 'search') { return; }
    var cards = screen.querySelectorAll('.tile');
    var limit = window.innerHeight || document.documentElement.clientHeight;
    for (var i = 0; i < cards.length; i += 1) {
      var tile = cards[i];
      var item = tile.vfmItem;
      var area = tile.getBoundingClientRect();
      if (!item || !item.page || item.ratingChecked || area.bottom <= 0 || area.top >= limit) { continue; }
      ratingPending = true;
      item.ratingChecked = true;
      loadMetadata(item.page, function (page) {
        ratingPending = false;
        if (page && typeof page.rating === 'number') {
          item.rating = page.rating;
          var visible = screen.querySelector('[data-key="item-' + item.id + '"]');
          if (visible && visible.vfmItem === item && !visible.querySelector('.filmix-score')) {
            showRating(item.rating, visible.querySelector('.tile-text'));
          }
        }
        scheduleRating();
      });
      return;
    }
  }

  function details(item, resume) {
    enter({ name: 'details', item: item, choice: resume ? {
      season: resume.season, episode: resume.episode, voice: resume.voice, quality: resume.quality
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
    current.waiting = true; current.error = null; current.tracks = null;
    render(focusKey());
    api.videos(current.item.id, function (error, tracks) {
      current.waiting = false; current.error = error; current.tracks = tracks;
      if (view === current) { render(focusKey()); }
    });
  }

  function unique(values) {
    return values.filter(function (value, index) { return values.indexOf(value) === index; });
  }

  function preferred(values, current) { return values.indexOf(current) !== -1 ? current : values[0]; }

  function showDetails() {
    var current = view;
    var item = current.item;
    var container = el('section', 'details', null, screen);
    poster(item, el('div', 'detail-poster', null, container));
    el('h1', '', item.title, container);
    var meta = [item.original, item.year, item.genres.join(', ')].filter(Boolean).join(' · ');
    if (meta) { el('p', 'meta', meta, container); }
    showRating(item.rating, container);
    if (item.description || current.description) { el('p', 'description', item.description || current.description, container); }
    if (item.page && !current.synopsisStarted) {
      current.synopsisStarted = true;
      loadMetadata(item.page, function (page) {
        if (!page) { return; }
        var change = !!page.description || (typeof page.rating === 'number' && item.rating !== page.rating);
        current.description = page.description;
        if (typeof page.rating === 'number') { item.rating = page.rating; }
        if (change && view === current) { render(focusKey()); }
      }, true);
    }
    if (item.example && !current.tracks) { current.tracks = demoTracks(item); }
    if (!current.tracks && !current.waiting && !current.error) {
      window.setTimeout(function () { if (view === current && !current.tracks && !current.waiting) { loadDetails(); } }, 0);
    }
    if (current.waiting) { notice(container, 'Получаем доступные озвучки и качество…'); }
    if (current.error) {
      notice(container, message(current.error), true);
      button(container, 'retry-media', 'Повторить', loadDetails, 'button primary');
      if (api.account() !== 'active') { button(container, 'sign-in-details', 'Войти в Filmix', function () { tab('account'); }); }
    }
    if (!current.tracks) { return; }
    if (!current.tracks.length) {
      notice(container, 'Filmix не выдал доступных HTTPS-источников для этого видео.');
      if (api.account() !== 'active') { button(container, 'sign-in-details', 'Войти в Filmix', function () { tab('account'); }); }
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
    var qualities = track.sources.map(function (item) { return item.quality; });
    var preferredQuality = qualities.filter(function (quality) { return quality > 0 && quality <= 1080; })[0];
    choice.quality = preferred(qualities, choice.quality === undefined ? preferredQuality : choice.quality);
    var source = track.sources.filter(function (item) { return item.quality === choice.quality; })[0];
    var record = findHistory(item, track);

    function picker(label, name, values, stringify) {
      var section = el('div', 'picker', null, container);
      el('h2', '', label, section);
      var row = el('div', 'row', null, section);
      values.forEach(function (value, index) {
        button(row, name + '-' + index, stringify(value), function () {
          choice[name] = value;
          if (name === 'season') { delete choice.episode; }
          if (name !== 'quality') { delete choice.quality; }
          render(focusKey());
        }, 'chip' + (value === choice[name] ? ' active' : ''));
      });
    }

    var row = el('div', 'row', null, container);
    if (record && !record.done && record.position >= 5) {
      button(row, 'resume', 'Продолжить с ' + clock(record.position), function () { play(item, track, source, record.position); }, 'button primary');
    }
    button(row, 'watch', record && !record.done && record.position >= 5 ? 'С начала' : 'Смотреть', function () {
      play(item, track, source, 0);
    }, 'button' + (record && !record.done && record.position >= 5 ? ' secondary' : ' primary'));
    if (episodes[0] > 0) {
      picker('Сезон', 'season', seasons, function (value) { return value ? String(value) : 'Спецвыпуски'; });
      picker('Серия', 'episode', episodes, String);
    }
    if (track.title) { el('p', 'meta', track.title, container); }
    picker('Озвучка', 'voice', voices, String);
    picker('Качество', 'quality', qualities, function (value) { return value ? value + 'p' : 'По потоку'; });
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

  function showHistory() {
    title('История', 'Позиция сохраняется на этом телевизоре.');
    var recent = history();
    if (!recent.length) { notice(screen, 'Здесь появятся просмотренные фильмы и серии.'); }
    recent.forEach(function (entry, index) {
      if (!entry || !entry.item) { return; }
      var row = button(screen, 'history-' + index, '', function () { details(entry.item, entry); }, 'history-item');
      el('b', '', entry.item.title, row);
      el('span', '', (entry.episode ? 'Сезон ' + entry.season + ', серия ' + entry.episode + ' · ' : '') +
        (entry.done ? 'Просмотрено' : clock(entry.position)), row);
    });
  }

  function showDiagnostics() {
    document.getElementById('boot-alert').setAttribute('hidden', 'hidden');
    title('Диагностика', 'Проверка соединения с Filmix и воспроизведения на телевизоре.');
    var row = el('div', 'row', null, screen);
    var test = button(row, 'test-network', view.waiting ? 'Проверка…' : 'Проверить Filmix', function () {
      var current = view; current.waiting = true; current.result = ''; render('test-network');
      api.catalog('', 1, function (error) {
        current.waiting = false; current.result = error ? message(error) : 'HTTPS и CORS каталога работают.';
        if (view === current) { render('test-network'); }
      });
    }, 'button primary');
    test.disabled = !!view.waiting;
    button(row, 'test-player', 'Проверить плеер', function () { enter({ name: 'examples' }); });
    if (view.result) { notice(screen, view.result); }
    var probe = document.createElement('video');
    var mp4 = typeof probe.canPlayType === 'function' ? probe.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"') : '';
    var hls = typeof probe.canPlayType === 'function' ?
      (probe.canPlayType('application/vnd.apple.mpegurl') || probe.canPlayType('application/x-mpegURL')) : '';
    el('p', 'caption', 'Возможности движка · MP4 H.264/AAC: ' + (mp4 || 'нет ответа') + ' · HLS: ' + (hls || 'нет ответа'), screen);
    el('pre', 'launch-environment', boot.environment().join('\n'), screen);
    var entries = el('ul', 'events', null, screen);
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

  function showExamples() { title('Проверка плеера', 'Тестовые клипы встроены в приложение и работают без сети.'); renderTiles(examples); }

  function showAccount() {
    var current = view;
    var state = api.account();
    title('Аккаунт Filmix', 'Авторизация выполняется напрямую на сервере Filmix по HTTPS.');
    if (current.notice) { notice(screen, current.notice, !!current.failed); }
    if (state !== 'guest') {
      el('p', 'caption', state === 'active' ? 'Вы вошли. Качество зависит от доступа вашего аккаунта.' : 'Найден сохранённый сеанс.', screen);
      if (state === 'saved') { button(screen, 'recover-session', 'Восстановить сеанс', function () {
        api.refresh(function (error) { finish(error); });
      }, 'button primary'); }
      button(screen, 'sign-out', 'Выйти из аккаунта', function () { api.signOut(); current.notice = ''; refreshDetailCache(); render('login'); });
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
    var submitButton = button(form, 'sign-in', current.waiting ? 'Вход…' : 'Войти', submit, 'button primary');
    submitButton.disabled = !!current.waiting;
    submitButton.addEventListener('keydown', function (event) {
      if ((event.keyCode || event.which) === 13 && event.repeat) { event.preventDefault(); }
    });
    var validation = notice(form, '', true);
    validation.setAttribute('hidden', 'hidden');
    form.addEventListener('submit', function (event) { event.preventDefault(); });
    [login, password].forEach(function (input) {
      input.addEventListener('keydown', function (event) {
        if ((event.keyCode || event.which) !== 13) { return; }
        event.preventDefault();
        event.stopPropagation();
        input.blur();
        submitButton.focus();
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
      api.signIn(name, phrase, finish);
    }
    function finish(error) {
      current.waiting = false; current.failed = !!error;
      current.notice = error ? message(error) : 'Вход подтверждён сервером Filmix.';
      if (!error) { refreshDetailCache(); }
      if (view === current) { render(error ? 'login' : 'sign-out'); }
    }
  }

  function refreshDetailCache() {
    stack.forEach(function (entry) { if (entry.view.name === 'details' && !entry.view.item.example) {
      entry.view.tracks = null; entry.view.error = null;
    } });
  }

  function showExit() {
    title('Закрыть VFM?');
    button(screen, 'stay', 'Остаться', back, 'button primary');
    button(screen, 'exit-now', 'Закрыть', function () { window.close(); });
  }

  function play(item, track, source, start) {
    enter({ name: 'player', item: item, track: track, source: source, start: start });
  }

  function showPlayer() {
    var current = view;
    var stage = el('div', 'stage', null, screen);
    var video = el('video', '', null, stage);
    video.preload = 'metadata'; video.muted = !!current.track.mute;
    var overlay = el('section', 'overlay', null, stage);
    el('h1', '', current.item.title, overlay);
    el('p', 'meta', [current.track.episode ? 'Сезон ' + current.track.season + ' · серия ' + current.track.episode : '', current.track.voice,
      current.source.quality ? current.source.quality + 'p' : ''].filter(Boolean).join(' · '), overlay);
    var event = el('p', 'meta', 'Открываем видео…', overlay);
    event.setAttribute('role', 'status');
    var progress = el('i', '', null, el('div', 'meter', null, overlay));
    var time = el('p', 'meta', '0:00', overlay);
    var row = el('div', 'row', null, overlay);
    var player = { video: video, view: current, stage: stage, lastSaved: -1, ready: false, resume: current.start, ended: false };
    activePlayer = player;
    var toggle = button(row, 'toggle', 'Пауза', function () {
      if (video.paused) { requestPlay(); } else { video.pause(); }
      showControls();
    }, 'button primary');
    button(row, 'rewind', '−10 сек', function () { seek(-10); });
    button(row, 'forward', '+10 сек', function () { seek(10); });
    button(row, 'retry-video', 'Перезапустить', function () {
      var position = video.currentTime || player.resume;
      player.resume = position; player.ready = false; player.ended = false;
      if (current.item.example) { video.load(); requestPlay(); }
      else { back(); loadDetails(); }
    });
    button(row, 'back-from-video', 'Назад', back);
    player.toggle = function () { toggle.click(); };
    player.showControls = showControls;
    player.seek = seek;

    function valid() { return player === activePlayer; }
    function requestPlay() {
      video.muted = !!current.track.mute;
      try {
        var request = video.play();
        if (request && typeof request['catch'] === 'function') { request['catch'](function (error) {
          if (valid() && error.name === 'NotAllowedError') { event.textContent = 'Выберите «Смотреть», чтобы запустить видео.'; }
        }); }
      } catch (error) { event.textContent = 'Движок телевизора отклонил запуск видео.'; }
    }
    function seek(delta) {
      if (!player.ready || !isFinite(video.duration)) { return; }
      try { video.currentTime = Math.max(0, Math.min(video.duration - 0.1, video.currentTime + delta)); }
      catch (error) { event.textContent = 'Перемотка недоступна для этого потока.'; }
      showControls();
    }
    function showControls() {
      stage.className = 'stage';
      window.clearTimeout(player.hideTimer);
      player.hideTimer = window.setTimeout(function () {
        if (valid() && !video.paused && player.ready) { stage.className = 'stage controls-hidden'; }
      }, 6500);
    }
    function resume() {
      if (!valid()) { return; }
      player.ready = true;
      if (player.resume > 0 && isFinite(video.duration) && video.duration > 1) {
        try { video.currentTime = Math.max(0, Math.min(player.resume, video.duration - 0.5)); player.resume = 0; }
        catch (error) { return; }
      }
    }

    video.addEventListener('loadedmetadata', resume);
    video.addEventListener('canplay', resume);
    video.addEventListener('playing', function () {
      if (!valid()) { return; }
      event.textContent = ''; toggle.textContent = 'Пауза'; showControls(); log('Плеер', 'Воспроизведение запущено');
    });
    video.addEventListener('waiting', function () { if (valid()) { event.textContent = 'Буферизация…'; } });
    video.addEventListener('pause', function () {
      if (valid()) { toggle.textContent = 'Смотреть'; showControls(); savePosition(player, false); }
    });
    video.addEventListener('timeupdate', function () {
      if (!valid()) { return; }
      var duration = isFinite(video.duration) ? video.duration : 0;
      time.textContent = clock(video.currentTime) + (duration ? ' / ' + clock(duration) : '');
      progress.style.width = (duration ? Math.min(100, 100 * video.currentTime / duration) : 0) + '%';
      if (video.currentTime >= 5 && Math.abs(video.currentTime - player.lastSaved) >= 5) { savePosition(player, false); }
    });
    video.addEventListener('ended', function () {
      if (valid()) { player.ended = true; savePosition(player, true); event.textContent = 'Просмотр завершён.'; showControls(); }
    });
    video.addEventListener('error', function () {
      if (!valid()) { return; }
      var code = video.error ? video.error.code : 0;
      event.textContent = 'Видео не открылось (код ' + code + '). Вернитесь к карточке и выберите другой источник или качество.';
      toggle.textContent = 'Смотреть';
      log('Плеер', 'Ошибка медиа ' + code); showControls();
    });
    player.waitTimer = window.setTimeout(function () {
      if (valid() && !player.ready) { event.textContent = 'Видео долго загружается. Попробуйте другое качество или проверьте соединение.'; showControls(); }
    }, 20000);
    video.src = current.source.url;
    requestPlay(); showControls();
  }

  function savePosition(player, ended) {
    var video = player.video;
    if (!player.ready || !isFinite(video.currentTime) || (video.currentTime < 5 && !ended)) { return; }
    var current = player.view;
    var entry = { key: core.idFor(current.item, current.track), item: current.item, season: current.track.season,
      episode: current.track.episode, voice: current.track.voice, quality: current.source.quality,
      position: Math.floor(video.currentTime), done: ended || player.ended, updatedAt: Date.now() };
    player.lastSaved = video.currentTime;
    storage.set('history', core.historyUpdate(history(), entry));
  }

  function stopPlayer() {
    var player = activePlayer;
    if (!player) { return; }
    savePosition(player, player.ended);
    activePlayer = null;
    window.clearTimeout(player.hideTimer); window.clearTimeout(player.waitTimer);
    player.video.pause(); player.video.removeAttribute('src'); player.video.load();
  }

  function rectangle(element) {
    var r = element.getBoundingClientRect();
    return { element: element, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2,
      left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  }

  document.addEventListener('keydown', function (event) {
    var key = event.keyCode || event.which;
    var node = document.activeElement;
    var input = node && node.tagName === 'INPUT';
    if (key === 461 || key === 27 || (key === 8 && !input)) {
      event.preventDefault();
      if (input && key === 461) { node.blur(); ensureFocus(view.name === 'account' ? 'sign-in' : 'search-submit'); }
      else { back(); }
      return;
    }
    if (activePlayer && (key === 415 || key === 19 || key === 412 || key === 417 || key === 413)) {
      event.preventDefault();
      if (key === 413) { back(); }
      else if (key === 412 || key === 417) { activePlayer.seek(key === 412 ? -10 : 10); }
      else if (key === 415 && activePlayer.video.paused || key === 19 && !activePlayer.video.paused) { activePlayer.toggle(); }
      return;
    }
    if (key >= 37 && key <= 40 && !(input && (key === 37 || key === 39))) {
      event.preventDefault();
      if (activePlayer && activePlayer.stage.className.indexOf('controls-hidden') !== -1) { activePlayer.showControls(); return; }
      if (!node || !node.getAttribute('data-key')) { ensureFocus(''); return; }
      var next = core.selectDirection(rectangle(node), focusables(shell).filter(function (item) { return item !== node; }).map(rectangle), key);
      if (next) { next.element.focus(); }
      if (activePlayer) { activePlayer.showControls(); }
    }
    if (key === 13 && activePlayer && activePlayer.stage.className.indexOf('controls-hidden') !== -1) {
      event.preventDefault(); activePlayer.showControls();
    }
  });

  window.addEventListener('pagehide', function () { if (activePlayer) { savePosition(activePlayer, activePlayer.ended); } });
  window.addEventListener('scroll', scheduleRating);
  window.addEventListener('resize', scheduleRating);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && activePlayer) { activePlayer.video.pause(); savePosition(activePlayer, activePlayer.ended); }
  });
  window.addEventListener('popstate', function () {
    try { window.history.pushState({ vfm: true }, ''); } catch (error) { /* The remote Back key still works. */ }
    back();
  });
  try { window.history.replaceState({ vfm: true }, ''); window.history.pushState({ vfm: true }, ''); } catch (error) { log('Запуск', 'History API недоступен. Используется клавиша Back.'); }
  boot.refresh = refreshDiagnostics;
  render();
  boot.ready();
  ensureFocus('cat-all');
}(window, document, window.VFMCore, window.VFMFilmix));
