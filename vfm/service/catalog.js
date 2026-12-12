'use strict';

var transport = require('./transport');
var categories = { s0: 'film', s7: 'seria', s14: 'mults', s93: 'multser' };

function selection(data) {
  var page = data.page;
  if (typeof page !== 'number' || page !== Math.floor(page) || page < 1 || page > 5000) { return null; }
  var category = Object.prototype.hasOwnProperty.call(categories, data.category) ? categories[data.category] : '';
  var genre = typeof data.genre === 'string' ? /^web-([a-z0-9-]{2,44})$/.exec(data.genre) : null;
  if (data.genre && !genre) { return null; }
  var query = typeof data.query === 'string' ? data.query.trim().slice(0, 100) : '';
  if (query) { return searchRequest(query, page); }
  var suffix = page > 1 ? 'pages/' + page + '/' : '';
  var path = category ? category + '/' : '';
  if (genre) {
    if (!category) { return null; }
    path += genre[1] + '/';
  }
  return { route: '/' + path + suffix };
}

function searchRequest(query, page) {
  if (query.length < 2) { return { shortQuery: true }; }
  return {
    route: '/engine/ajax/sphinx_search.php',
    page: '/search/' + encodeURIComponent(query),
    search: true,
    fields: { scf: 'fx', story: query, search_start: String(page === 1 ? 0 : page), do: 'search', subaction: 'search',
      simple: '1', years_ot: '1902', years_do: String(new Date().getUTCFullYear() + 1) }
  };
}

function extract(html) {
  var cards = html.match(/<article\b[^>]*\bclass=["'][^"']*\bshortstory\b[^"']*["'][^>]*>[\s\S]*?<\/article\s*>/gi) || [];
  var navigation = html.match(/<(?:div|nav)\b[^>]*\bclass=["'][^"']*\bnavigation\b[^"']*["'][^>]*>[\s\S]*?<\/(?:div|nav)\s*>/gi) || [];
  return {
    cards: cards.slice(0, 18).join(''),
    navigation: navigation.slice(0, 3).join('')
  };
}

function load(send, data, respond) {
  var request = selection(data);
  if (!request) { respond({ ok: false, code: 'catalog_options' }); return; }
  if (request.shortQuery) { respond({ ok: false, code: 'search_short' }); return; }
  send(transport.cookieJar(), request.route, request.fields || null, function (error, status, html) {
    if (error) { respond({ ok: false, code: error.message === 'timeout' ? 'timeout' : 'network' }); return; }
    if (status !== 200) { respond({ ok: false, code: 'http', status: status }); return; }
    var batch = extract(html);
    if (request.search) {
      batch.empty = /\bres_count\s*=\s*0\b/.test(html);
      var buttons = /list_submit2\(\s*(\d+)/g;
      var match;
      while ((match = buttons.exec(html))) {
        if (Number(match[1]) > data.page) { batch.next = true; break; }
      }
    }
    if ((!batch.cards && !batch.empty) || batch.cards.length + batch.navigation.length > 180000) {
      respond({ ok: false, code: 'response', status: status }); return;
    }
    batch.ok = true;
    batch.status = status;
    respond(batch);
  }, request.page);
}

module.exports = { selection: selection, extract: extract, load: load };
