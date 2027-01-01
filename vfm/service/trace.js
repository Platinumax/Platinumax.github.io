(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.VFMTrace = factory(); }
}(this, function () {
  'use strict';

  var publicField = /^(page|post_id|showfull|search_start|years_ot|years_do|scf|do|subaction|simple|login|login_not_save|dlenewssortby|dledirection|set_new_sort|set_direction_sort|type|limit|session)$/;

  function safeAddress(host, route) {
    var path = route.split('?')[0];
    var allowed = host !== 'api.filmix.tv' ?
      /^\/$|^\/(film|seria|mults|multser)(?:\/[a-z0-9_-]+)*(?:\/|\.html)?$|^\/(?:top250s?|playlist\/[1-9]\d{0,8}-[a-z0-9-]+)(?:\/page\/\d+)?\/?$|^\/playlists\/popular$|^\/engine\/ajax\/(user_auth|sphinx_search|rating)\.php$|^\/api\/(notifications\/get|movies\/player-(?:data|link)|v2\/category-filters)$/i :
      /^\/api-fx\/(request-token|auth|refresh|list|user\/logout|post\/\d+\/video-links)$/;
    var query = route.slice(path.length);
    if (path === '/api/movies/player-data' && /^\?t=\d{1,16}$/.test(query)) { path += query; }
    else if (query) { path += '?[параметры скрыты]'; }
    return 'https://' + host + (allowed.test(route.split('?')[0]) && path.length <= 220 ? path : '/[путь скрыт]');
  }

  function requestBody(fields) {
    if (!fields) { return ''; }
    if (typeof fields === 'string') {
      try { fields = JSON.parse(fields); } catch (ignore) { return '[тело скрыто]'; }
    }
    if (!fields || typeof fields !== 'object') { return '[тело скрыто]'; }
    return Object.keys(fields).slice(0, 32).map(function (key) {
      var name = /^[A-Za-z0-9_\[\]-]{1,64}$/.test(key) ? key : '[поле скрыто]';
      var value = fields[key];
      var visible = publicField.test(name) && /^(?:\d{1,16}|true|false|submit|fx|search|rating|asc|desc|dle_sort_cat|dle_direction_cat|translation)$/.test(String(value));
      return name + '=' + (visible ? String(value) : '[скрыто]');
    }).join('\n');
  }

  function responseBody(route, status, body) {
    if (body === null || body === undefined || body === '') { return ''; }
    if (typeof body === 'string' && status === 200 && /\/user_auth\.php$/.test(route) && body.trim() === 'AUTHORIZED') {
      return 'AUTHORIZED';
    }
    var path = route.split('?')[0];
    var raw = typeof body === 'string' ? body : '';
    if (raw && status === 200 && (path === '/' || /^\/(film|seria|mults|multser)\//.test(path) || /sphinx_search\.php$/.test(path))) {
      var card = /<article\b[^>]*\bdata-id=["'](\d{1,10})["'][^>]*>/i.exec(raw);
      if (card) { return '<article data-id="' + card[1] + '"> … </article>\n[санитизированный фрагмент HTML]'; }
      return '[HTML-ответ скрыт, содержит данные страницы]';
    }
    var data = body;
    if (raw && raw.length <= 250000) {
      try { data = JSON.parse(raw); } catch (ignore) { data = null; }
    }
    if (data && typeof data === 'object') {
      var visible = {};
      if (/^(success|error|failed)$/i.test(data.type || '')) { visible.type = data.type; }
      if (typeof data.ok === 'boolean') { visible.ok = data.ok; }
      if (typeof data.status === 'number' || /^(ok|error|success|failed)$/i.test(data.status || '')) { visible.status = data.status; }
      if (typeof data.code === 'number') { visible.code = data.code; }
      if (typeof data.error_code === 'number' && data.error_code >= 0 && data.error_code <= 9999) { visible.error_code = data.error_code; }
      if (Array.isArray(data.items)) { visible.items = '[карточек: ' + data.items.length + ']'; }
      if (Array.isArray(data)) { return '[элементов: ' + data.length + ', содержимое скрыто]'; }
      if (data.message && data.message.translations) { visible.message = { translations: '[ссылки и данные плеера скрыты]' }; }
      if (data.message && Array.isArray(data.message.links)) { visible.message = { links: '[вариантов озвучки: ' + data.message.links.length + ']'}; }
      return JSON.stringify(visible, null, 2) + '\n[остальные поля скрыты]';
    }
    if (status === 429 && /\bToo Many Requests\b/i.test(raw)) { return 'Too Many Requests'; }
    return '[ответ скрыт, показ безопасного фрагмента недоступен]';
  }

  function create(host) {
    var entries = [];
    return {
      add: function (method, route, started, fields, error, status, body, site) {
        var code = error && (error.code || error.message) || '';
        if (!/^(timeout|network|http|signin|body_limit|E[A-Z0-9_]{2,45}|CERT_[A-Z0-9_]{2,45}|UNABLE_TO_[A-Z0-9_]{2,45}|DEPTH_ZERO_SELF_SIGNED_CERT)$/.test(code)) {
          code = error ? 'network' : '';
        }
        entries.unshift({ at: Date.now(), ms: Math.max(0, Date.now() - started), method: method, url: safeAddress(site || host, route),
          status: Number(status) || 0, error: code, request: requestBody(fields), response: responseBody(route, status, body) });
        if (entries.length > 18) { entries.length = 18; }
      },
      list: function () { return entries.slice(); }
    };
  }

  return { create: create };
}));
