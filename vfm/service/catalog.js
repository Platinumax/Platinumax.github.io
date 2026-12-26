'use strict';

var transport = require('./transport');
var categories = { s0: 'film', s7: 'seria', s14: 'mults', s93: 'multser' };
var qualityFacets = { 720: ['q2', 'q4', 'q6', 'q8', 'qg', 'qh'],
  1080: ['q2', 'q4', 'q6', 'q8', 'qh'], 2160: ['q4', 'q8'] };

function year(value) {
  return typeof value === 'number' && value === Math.floor(value) && value >= 1902 && value <= new Date().getUTCFullYear() + 1;
}

function selection(data) {
  var page = data.page;
  if (typeof page !== 'number' || page !== Math.floor(page) || page < 1 || page > 5000) { return null; }
  var category = Object.prototype.hasOwnProperty.call(categories, data.category) ? categories[data.category] : '';
  var genre = typeof data.genre === 'string' ? /^web-([a-z0-9-]{2,44})$/.exec(data.genre) : null;
  if (data.genre && !genre) { return null; }
  var minYear = data.yearFrom || 1902;
  var maxYear = data.yearTo || new Date().getUTCFullYear() + 1;
  if (!year(minYear) || !year(maxYear) || minYear > maxYear) { return null; }
  var country = typeof data.country === 'string' && /^c\d{1,4}$/.test(data.country) ? data.country : '';
  if (data.country && (!country || !category)) { return null; }
  var translation = typeof data.translationId === 'string' && /^\d{1,4}$/.test(data.translationId) ? data.translationId : '';
  if (data.translationId && !translation) { return null; }
  var query = typeof data.query === 'string' ? data.query.trim().slice(0, 100) : '';
  if (query) { return searchRequest(query, page, minYear, maxYear); }
  var suffix = page > 1 ? 'pages/' + page + '/' : '';
  var path = category ? category + '/' : '';
  if (genre) {
    if (!category) { return null; }
    path += genre[1] + '/';
  }
  var facets = [];
  if (country) { facets.push([country]); }
  if (category && (data.yearFrom || data.yearTo)) {
    var years = [];
    for (var value = minYear; value <= maxYear; value += 1) { years.push('y' + value); }
    facets.push(years);
  }
  if (category && Object.prototype.hasOwnProperty.call(qualityFacets, data.qualityMin)) { facets.push(qualityFacets[data.qualityMin]); }
  if (category && translation) { facets.push(['t' + translation]); }
  if (facets.length) {
    path += facets.map(function (group) { return group.join('-'); }).join('-') + (!suffix && facets.length > 1 ? '' : '/');
  }
  var route = '/' + path + suffix;
  if (category && /^(rating-asc|rating-desc|year)$/.test(data.sort || '')) {
    return { route: route, page: route, fields: { dlenewssortby: data.sort === 'year' ? 'year' : 'rating',
      dledirection: data.sort === 'rating-asc' ? 'asc' : 'desc',
      set_new_sort: 'dle_sort_cat', set_direction_sort: 'dle_direction_cat' } };
  }
  return { route: route };
}

function facets(send, respond) {
  send(transport.cookieJar(), '/api/v2/category-filters', { type: 'countries', 'fd[s][999]': 'Фильмы' }, function (error, status, body) {
    if (error || status !== 200) { respond({ ok: false, status: status, code: error ? 'network' : 'http' }); return; }
    var data;
    try { data = JSON.parse(body); } catch (ignore) { data = null; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) { respond({ ok: false, code: 'response' }); return; }
    var countries = Object.keys(data).filter(function (key) {
      return /^f\d{1,4}$/.test(key) && typeof data[key] === 'string' && data[key].length > 0 && data[key].length <= 100;
    }).slice(0, 256).map(function (key) { return { id: key.slice(1), name: data[key] }; });
    respond({ ok: !!countries.length, code: 'response', choices: { countries: countries } });
  }, '/film/');
}

function searchRequest(query, page, minYear, maxYear) {
  if (query.length < 2) { return { shortQuery: true }; }
  return {
    route: '/engine/ajax/sphinx_search.php',
    page: '/search/' + encodeURIComponent(query),
    search: true,
    fields: { scf: 'fx', story: query, search_start: String(page === 1 ? 0 : page), do: 'search', subaction: 'search',
      simple: '1', years_ot: String(minYear), years_do: String(maxYear) }
  };
}

function extract(html, featuredPool) {
  var cards = html.match(/<article\b[^>]*\bclass=["'][^"']*\bshortstory\b[^"']*["'][^>]*>[\s\S]*?<\/article\s*>/gi) || [];
  var navigation = html.match(/<(?:div|nav)\b[^>]*\bclass=["'][^"']*\bnavigation\b[^"']*["'][^>]*>[\s\S]*?<\/(?:div|nav)\s*>/gi) || [];
  return {
    cards: cards.slice(0, featuredPool ? 60 : 18).join(''),
    navigation: navigation.slice(0, 3).join('')
  };
}

function featured(html) {
  var shelf = /<div\b[^>]*\bid=["']favorites["'][^>]*>[\s\S]{0,1400}?<ul\b[^>]*\bclass=["'][^"']*\boverview\b[^"']*["'][^>]*>([\s\S]*?)<\/ul\s*>/i.exec(html);
  if (!shelf || shelf[1].length > 30000) { return ''; }
  var cards = shelf[1].match(/<li\b[^>]*>[\s\S]*?<\/li\s*>/gi) || [];
  return cards.slice(0, 32).join('');
}

function collectionRoute(data) {
  var page = data.page;
  if (typeof page !== 'number' || page !== Math.floor(page) || page < 1 || page > 500) { return ''; }
  if (data.collection === 'popular') { return page === 1 ? '/playlists/popular' : ''; }
  var root;
  if (data.collection === 'films') { root = '/top250'; }
  if (data.collection === 'series') { root = '/top250s'; }
  if (data.collection === 'playlist' && typeof data.playlist === 'string' &&
      /^\/playlist\/[1-9]\d{0,8}-[a-z0-9][a-z0-9-]{0,119}$/.test(data.playlist)) { root = data.playlist; }
  if (!root) { return ''; }
  return page > 1 ? root + '/page/' + page + '/' : data.collection === 'playlist' ? root : root + '/';
}

function load(send, data, respond) {
  var pool = data.featuredPool === true;
  // The separate recommendation pool is deliberately bounded and cannot change catalogue filters.
  if (pool && (data.category !== 's0' || !year(data.yearFrom) || !year(data.yearTo) ||
      data.yearTo - data.yearFrom > 1 || data.page > 12 || data.query || data.genre || data.collection ||
      data.country || data.qualityMin || data.releaseType || data.translation || data.translationId ||
      typeof data.scoreAbove === 'number' || (data.sort && data.sort !== 'rating-desc'))) {
    respond({ ok: false, code: 'catalog_options' }); return;
  }
  var route = data.collection && collectionRoute(data);
  var request = data.collection ? route && { route: route } : selection(data);
  if (!request) { respond({ ok: false, code: 'catalog_options' }); return; }
  if (request.shortQuery) { respond({ ok: false, code: 'search_short' }); return; }
  var home = request.route === '/' && !request.fields && !data.yearFrom && !data.yearTo && !data.sort &&
    !data.qualityMin && !data.releaseType && !data.translation && typeof data.scoreAbove !== 'number';
  var route = request.route;
  // Filmix's own catalogue loader honors its 60-card presentation cookie.
  // Keep the normal catalogue request and cookie jar unchanged.
  if (pool) {
    var base = '/film/' + (data.yearFrom === data.yearTo ? 'y' + data.yearFrom : 'y' + data.yearFrom + '-y' + data.yearTo) + '/';
    route = '/loader.php?requested_url=' + encodeURIComponent(base) + '&do=cat&category=film&cstart=' + data.page;
  }
  send(transport.cookieJar(), route, request.fields || null, function (error, status, html) {
    if (error) { respond({ ok: false, code: error.message === 'timeout' ? 'timeout' : 'network' }); return; }
    if (status !== 200) { respond({ ok: false, code: 'http', status: status }); return; }
    var batch = extract(html, pool);
    if (pool) { batch.featuredPool = true; }
    if (home) { batch.featured = featured(html); }
    if (request.search) {
      batch.empty = /\bres_count\s*=\s*0\b/.test(html);
      var buttons = /list_submit2\(\s*(\d+)/g;
      var match;
      while ((match = buttons.exec(html))) {
        if (Number(match[1]) > data.page) { batch.next = true; break; }
      }
    }
    if (!request.search && (data.country || data.yearFrom || data.yearTo || data.qualityMin || data.translationId || data.genre) &&
        !batch.cards && /\bid=["']dle-content["'][^>]*>\s*<script>\s*var\s+filter_data\s*=\s*\{/i.test(html)) {
      batch.empty = true;
    }
    if ((!batch.cards && !batch.empty) || batch.cards.length + batch.navigation.length > (pool ? 900000 : 180000)) {
      respond({ ok: false, code: 'response', status: status }); return;
    }
    batch.ok = true;
    batch.status = status;
    respond(batch);
  }, request.page || request.route, pool ? 'featuredPool' : home ? 'document' : undefined);
}

module.exports = { selection: selection, extract: extract, load: load, facets: facets };
