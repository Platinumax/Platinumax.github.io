(function (window, core) {
  'use strict';

  var sections = core.categories.filter(function (entry) { return !!entry.id; }).map(function (entry) { return entry.id; });

  function matches(item, filters) {
    if (filters.query && (filters.category && item.section !== filters.category || filters.genre &&
        !item.genreOptions.some(function (genre) { return genre.id === filters.genre; }))) { return false; }
    if (filters.yearFrom && item.year < filters.yearFrom || filters.yearTo && (!item.year || item.year > filters.yearTo)) { return false; }
    if (filters.qualityMin && item.releaseQuality < filters.qualityMin) { return false; }
    if (filters.translation && (item.translation || '').toLowerCase().indexOf(filters.translation.toLowerCase()) === -1) { return false; }
    if (typeof filters.scoreAbove !== 'number') { return true; }
    return !!item.votes && item.votes.signed > filters.scoreAbove;
  }

  function parse(batch, page) {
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
      var signed = field('.like .count').replace('−', '-');
      var likes = field('.ratePos');
      var dislikes = field('.rateNeg');
      if (/^[+-]?\d{1,10}$/.test(signed) && /^\d{1,10}$/.test(likes) && /^\d{1,10}$/.test(dislikes)) {
        item.votes = { signed: Number(signed), likes: Number(likes), dislikes: Number(dislikes) };
      }
      item.translation = field('.item.translate .item-content').slice(0, 100);
      var quality = /\b(2160|1080|720|480)(?:[pр]|\b)/i.exec(field('.quality'));
      item.releaseQuality = quality ? Number(quality[1]) : 0;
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
    return { items: items, next: next || batch.next === true };
  }

  function create(call, mobile, storage) {
    function website(data, done) {
      call('catalog', data, function (error, batch) {
        if (error) { done(error); return; }
        var result;
        try { result = parse(batch, data.page); } catch (ignore) { result = null; }
        if (!result) { done({ code: 'response' }); return; }
        result.items = result.items.filter(function (item) { return matches(item, data); });
        done(null, result);
      });
    }

    function allCountries(data, previous, done) {
      var pages = previous ? previous.pages.slice() : sections.map(function () { return 1; });
      var nextSection = previous ? previous.nextSection : 0;
      function readNext() {
        var offset = 0;
        while (offset < sections.length && !pages[(nextSection + offset) % sections.length]) { offset += 1; }
        if (offset === sections.length) { done(null, { items: [], next: false }); return; }
        var index = (nextSection + offset) % sections.length;
        var scoped = {};
        Object.keys(data).forEach(function (key) { scoped[key] = data[key]; });
        scoped.category = sections[index];
        scoped.page = pages[index];
        website(scoped, function (error, result) {
          if (error && error.status !== 404) { done(error); return; }
          nextSection = (index + 1) % sections.length;
          if (error) {
            pages[index] = 0;
            readNext();
            return;
          }
          pages[index] = result.next ? pages[index] + 1 : 0;
          if (!result.items.length && !pages[index]) { readNext(); return; }
          result.next = pages.some(function (page) { return page > 0; });
          result.countryPages = { pages: pages, nextSection: nextSection };
          done(null, result);
        });
      }
      readNext();
    }

    return function (query, page, done, filters) {
      filters = filters || {};
      var data = { query: query, page: page, category: filters.category || '', genre: filters.genre || '',
        yearFrom: filters.yearFrom, yearTo: filters.yearTo, country: filters.country, sort: filters.sort,
        qualityMin: filters.qualityMin, translation: filters.translation, scoreAbove: filters.scoreAbove };
      var restricted = data.yearFrom || data.yearTo || data.country || data.qualityMin || data.translation ||
        typeof data.scoreAbove === 'number' || /^rating-/.test(data.sort || '');
      if (!restricted && (filters.sort === 'year' || (data.genre && !/^web-/.test(data.genre)))) {
        mobile(query, page, done, filters); return;
      }
      if (data.country && !data.category && !query) {
        allCountries(data, page > 1 ? filters.countryPages : null, done);
        return;
      }
      var key = page === 1 && !query && !data.genre && !restricted ? 'catalog-' + (data.category || 'all') : '';
      function fallback(siteError) {
        if (restricted) { done(siteError); return; }
        mobile(query, page, function (error, result) {
          if (!error) { done(null, result); return; }
          var saved = key && storage.get(key, null);
          if (saved && Array.isArray(saved.items) && saved.items.length) {
            done(null, { items: saved.items, next: false, cached: true }); return;
          }
          done(siteError || error);
        }, filters);
      }
      website(data, function (error, result) {
        if (error && error.code === 'search_short') { done(error); return; }
        if (error) { fallback(error); return; }
        if (key && result.items.length) { storage.set(key, result); }
        done(null, result);
      });
    };
  }

  window.VFMSiteCatalog = { create: create };
}(window, window.VFMCore));
