(function (window, core) {
  'use strict';

  function parse(batch, page, filters) {
    var template = document.createElement('template');
    template.innerHTML = batch.cards + batch.navigation;
    var fragment = template.content;
    var items = [];
    var seen = {};
    function absolute(url) {
      if (!url) { return ''; }
      return /^\/[^/]/.test(url) ? 'https://filmix.gg' + url : url;
    }
    Array.prototype.forEach.call(fragment.querySelectorAll('article.shortstory[data-id]'), function (article) {
      function field(selector) {
        var node = article.querySelector(selector);
        return node ? node.textContent.trim() : '';
      }
      var link = article.querySelector('h2.name a[href], a[itemprop="url"][href]');
      var poster = article.querySelector('img.poster');
      var item = core.card({
        id: article.getAttribute('data-id'), title: field('h2.name'),
        url: link && absolute(link.getAttribute('href')),
        poster: poster && absolute(poster.getAttribute('data-src') || poster.getAttribute('src')),
        year: (field('.item.year').match(/\b\d{4}\b/) || [])[0],
        description: field('p[itemprop="description"]')
      });
      if (!item || !item.page || seen[item.id]) { return; }
      seen[item.id] = true;
      Array.prototype.forEach.call(article.querySelectorAll('.item.category a[href]'), function (genre) {
        var uri = absolute(genre.getAttribute('href'));
        var slug = /^https:\/\/filmix\.gg\/(?:film|seria|mults|multser)\/([a-z0-9-]{2,44})\/?$/i.exec(uri);
        var title = genre.textContent.replace(/\s+/g, ' ').trim().slice(0, 44);
        if (title && item.genres.indexOf(title) === -1) { item.genres.push(title); }
        if (slug && title && item.genreOptions.length < 12) {
          item.genreOptions.push({ id: 'web-' + slug[1].toLowerCase(), label: title, section: item.section });
        }
      });
      items.push(item);
    });
    var next = Array.prototype.some.call(fragment.querySelectorAll('.navigation a'), function (anchor) {
      var href = anchor.getAttribute('href') || '';
      var match = /\/pages\/(\d+)|[?&](?:cstart|search_start)=(\d+)/.exec(href);
      return Number(match ? match[1] || match[2] : anchor.textContent.trim()) > page ||
        (anchor.getAttribute('rel') || '').toLowerCase() === 'next';
    });
    if (!items.length && !batch.empty) { return null; }
    return {
      items: items.filter(function (item) {
        return !filters.query || (!filters.category || item.section === filters.category) && (!filters.genre ||
          item.genreOptions.some(function (genre) { return genre.id === filters.genre; }));
      }),
      next: next || batch.next === true
    };
  }

  function create(call, mobile, storage) {
    return function (query, page, done, filters) {
      filters = filters || {};
      var data = { query: query, page: page, category: filters.category || '', genre: filters.genre || '' };
      if (filters.sort === 'year' || (data.genre && !/^web-/.test(data.genre))) {
        mobile(query, page, done, filters); return;
      }
      var key = page === 1 && !query && !data.genre ? 'catalog-' + (data.category || 'all') : '';
      function fallback(siteError) {
        mobile(query, page, function (error, result) {
          if (!error) { done(null, result); return; }
          var saved = key && storage.get(key, null);
          if (saved && Array.isArray(saved.items) && saved.items.length) {
            done(null, { items: saved.items, next: false, cached: true }); return;
          }
          done(siteError || error);
        }, filters);
      }
      call('catalog', data, function (error, batch) {
        if (error && error.code === 'search_short') { done(error); return; }
        if (error) { fallback(error); return; }
        var result;
        try { result = parse(batch, page, data); } catch (ignore) { result = null; }
        if (!result) { fallback({ code: 'response' }); return; }
        if (key && result.items.length) { storage.set(key, result); }
        done(null, result);
      });
    };
  }

  window.VFMSiteCatalog = { create: create };
}(window, window.VFMCore));
