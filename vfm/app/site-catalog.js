(function (window, core) {
  'use strict';

  var sections = core.categories.filter(function (entry) { return !!entry.id; }).map(function (entry) { return entry.id; });
  var hosts = window.VFMHosts;
  var filterPageSize = 16;
  var sourcePageLimit = 12;
  var featuredTTL = 30 * 60 * 1000;
  var featuredRetry = 5 * 60 * 1000;
  var featuredReserve = 160;
  var day = 86400000;

  function absolute(url, site) {
    if (!url) { return ''; }
    if (url.indexOf('//') === 0) { return 'https:' + url; }
    return /^\/[^/]/.test(url) ? 'https://' + site + url : url;
  }

  function parseFeatured(markup, site) {
    if (!markup || typeof markup !== 'string') { return []; }
    var template = document.createElement('template');
    template.innerHTML = markup;
    var cards = [];
    var seen = Object.create(null);
    Array.prototype.forEach.call(template.content.querySelectorAll('li > a[href]'), function (link) {
      var page = absolute(link.getAttribute('href'), site);
      var id = /\/(\d{1,10})-[a-z0-9_-]+\.html$/i.exec(hosts.cardPath(page, site, true));
      if (!id || seen[id[1]]) { return; }
      var image = link.querySelector('img.film-poster');
      var label = link.querySelector('.film-name');
      var fullTitle = image && image.getAttribute('title');
      var alt = image && image.getAttribute('alt') || '';
      var year = /,\s*(\d{4})\s*$/.exec(alt);
      var cover = image && absolute(image.getAttribute('src'), site) || '';
      var coverHost = /^https:\/\/(?:thumbs\.)?([a-z0-9.-]+)\//i.exec(cover);
      var item = core.card({ id: id[1], url: page, title: fullTitle || alt.replace(/,\s*\d{4}\s*$/, '') || label && label.textContent,
        year: year && year[1], poster: coverHost && (coverHost[1] === site || hosts.builtIn.indexOf(coverHost[1]) >= 0) ? cover : '' }, site);
      if (item && item.page) { seen[id[1]] = true; cards.push(item); }
    });
    return cards;
  }

  function matches(item, filters) {
    if (filters.category && item.section !== filters.category || filters.query && filters.genre &&
        !item.genreOptions.some(function (genre) { return genre.id === filters.genre; })) { return false; }
    if (filters.yearFrom && item.year < filters.yearFrom || filters.yearTo && (!item.year || item.year > filters.yearTo)) { return false; }
    if (filters.qualityMin && item.releaseQuality < filters.qualityMin) { return false; }
    if (filters.releaseType && item.releaseType !== filters.releaseType) { return false; }
    if (filters.translation && (filters.query || !filters.translationId) &&
        (item.translation || '').toLowerCase().indexOf(filters.translation.toLowerCase()) === -1) { return false; }
    if (typeof filters.scoreAbove !== 'number') { return true; }
    return !!item.votes && item.votes.signed > filters.scoreAbove;
  }

  function parsePlaylists(batch) {
    var site = hosts.normalize(batch.site) || 'filmix.gg';
    var template = document.createElement('template');
    template.innerHTML = batch.cards;
    var items = [];
    var seen = Object.create(null);
    Array.prototype.forEach.call(template.content.querySelectorAll('article.pl[data-pl-id]'), function (article) {
      var id = article.getAttribute('data-pl-id');
      var link = article.querySelector('h3.name a[href]');
      var title = link && link.textContent.trim().slice(0, 140);
      var address = link && absolute(link.getAttribute('href'), site);
      var match = /^https:\/\/([a-z0-9.-]+)(\/playlist\/([1-9]\d{0,8})-[a-z0-9][a-z0-9-]{0,119})$/.exec(address || '');
      if (!title || !match || match[3] !== id || seen[id] ||
          (match[1] !== site && hosts.builtIn.indexOf(match[1]) < 0)) { return; }
      seen[id] = true;
      var count = article.querySelector('.count');
      var image = article.querySelector('img.poster');
      var cover = image && absolute(image.getAttribute('src'), site) || '';
      var coverHost = /^https:\/\/([a-z0-9.-]+)\/uploads\/playlists\/[^\s]+$/.exec(cover);
      items.push({ id: id, title: title, route: match[2], count: count ? count.textContent.trim().slice(0, 30) : '',
        poster: coverHost && (coverHost[1] === site || hosts.builtIn.indexOf(coverHost[1]) >= 0) ? cover : '' });
    });
    return items.length ? { items: items, next: false } : null;
  }

  function parse(batch, page) {
    var site = hosts.normalize(batch.site) || 'filmix.gg';
    var template = document.createElement('template');
    template.innerHTML = batch.cards + batch.navigation;
    var fragment = template.content;
    var items = [];
    var seen = {};
    Array.prototype.forEach.call(fragment.querySelectorAll('article.shortstory[data-id]'), function (article) {
      function field(selector) {
        var node = article.querySelector(selector);
        return node ? node.textContent.trim() : '';
      }
      var link = article.querySelector('h2.name a[href], a[itemprop="url"][href]');
      var poster = article.querySelector('img.poster');
      var item = core.card({
        id: article.getAttribute('data-id'), title: field('h2.name'),
        url: link && absolute(link.getAttribute('href'), site),
        poster: poster && absolute(poster.getAttribute('data-src') || poster.getAttribute('src'), site),
        year: (field('.item.year').match(/\b\d{4}\b/) || [])[0],
        description: field('p[itemprop="description"]')
      }, site);
      if (!item || !item.page || seen[item.id]) { return; }
      seen[item.id] = true;
      var signed = field('.like .count').replace('−', '-');
      var likes = field('.ratePos');
      var dislikes = field('.rateNeg');
      if (/^[+-]?\d{1,10}$/.test(signed) && /^\d{1,10}$/.test(likes) && /^\d{1,10}$/.test(dislikes)) {
        item.votes = { signed: Number(signed), likes: Number(likes), dislikes: Number(dislikes) };
      }
      item.translation = field('.item.translate .item-content').slice(0, 100);
      if (batch.featuredPool === true) {
        var time = article.querySelector('time.date[datetime]');
        var timestamp = time && time.getAttribute('datetime');
        // Require the actual offset supplied by Filmix, not the television's local timezone.
        if (timestamp && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp)) {
          item.updatedAt = Date.parse(timestamp);
        }
      }
      var quality = field('.quality');
      if (batch.featuredPool === true) { item.qualityLabel = quality.slice(0, 50); }
      item.releaseType = core.releaseType(quality);
      var resolution = /\b(2160|1080|720|480)(?:[pр]|\b)/i.exec(quality);
      item.releaseQuality = /(?:^|\W)4[kк](?![a-zа-я0-9])|\bUHD\b/i.test(quality) ? 2160 : resolution ? Number(resolution[1]) : 0;
      Array.prototype.forEach.call(article.querySelectorAll('.item.category a[href]'), function (genre) {
        var uri = absolute(genre.getAttribute('href'), site);
        var slug = /^https:\/\/([a-z0-9.-]+)\/(?:film|seria|mults|multser)\/([a-z0-9-]{2,44})\/?$/i.exec(uri);
        var title = genre.textContent.replace(/\s+/g, ' ').trim().slice(0, 44);
        if (title && item.genres.indexOf(title) === -1) { item.genres.push(title); }
        if (slug && (slug[1] === site || hosts.builtIn.indexOf(slug[1]) >= 0) && title && item.genreOptions.length < 12) {
          item.genreOptions.push({ id: 'web-' + slug[2].toLowerCase(), label: title, section: item.section });
        }
      });
      items.push(item);
    });
    var next = Array.prototype.some.call(fragment.querySelectorAll('.navigation a'), function (anchor) {
      var href = anchor.getAttribute('href') || '';
      var match = /\/pages?\/(\d+)|[?&](?:cstart|search_start)=(\d+)/.exec(href);
      return Number(match ? match[1] || match[2] : anchor.textContent.trim()) > page ||
        (anchor.getAttribute('rel') || '').toLowerCase() === 'next';
    });
    if (!items.length && !batch.empty) { return null; }
    return { items: items, next: next || batch.next === true, featured: parseFeatured(batch.featured, site), site: site };
  }

  // Same admission thresholds and weights as the verified VFM laboratory Balance preset.
  // Previous dates are only used for sorting; changed quality/translation starts a new freshness observation.
  function rankFeatured(items, previous, now, limit) {
    var maxRating = 1, maxLikes = 1, seen = Object.create(null), history = Object.create(null);
    var pool = [];
    items.forEach(function (item) {
      if (!item || !item.id || item.section !== 's0' || !item.page || seen[item.id] || !item.votes ||
          typeof item.updatedAt !== 'number' || !isFinite(item.updatedAt) || item.updatedAt > now + day) { return; }
      seen[item.id] = true;
      var v = item.votes, age = Math.max(0, (now - item.updatedAt) / day);
      var total = v.likes + v.dislikes, ratio = total ? v.likes / total : 0;
      var signature = (item.qualityLabel || '') + '|' + (item.translation || '');
      var earlier = previous && previous[item.id], sortDate = item.updatedAt;
      if (item.qualityLabel && earlier && earlier.signature === signature &&
          typeof earlier.date === 'number' && earlier.date <= item.updatedAt) {
        // Keep the prior ranking date across unchanged refreshes; ignore minute-level differences.
        if (item.updatedAt - earlier.date > day) { sortDate = earlier.date; }
      }
      history[item.id] = { date: sortDate, signature: signature };
      maxRating = Math.max(maxRating, Math.abs(v.signed)); maxLikes = Math.max(maxLikes, v.likes);
      function passes(a, r, n, l, p) {
        return age <= a && v.signed >= r && total >= n && v.likes >= l && ratio >= p;
      }
      var primary = passes(90, 200, 400, 400, .60) || passes(3, 50, 60, 30, .55) ||
          passes(14, 50, 125, 100, .70) || passes(60, 200, 200, 200, .85) ||
          // A fresh, strongly liked film can qualify before the usual vote minimum.
          (age <= 14 && v.signed >= 50 && total >= 100 && v.likes * 10 > total * 9);
      // Keep the original fresh Balance recommendations first. Fill remaining space
      // with stronger films over a wider time range instead of lowering vote quality.
      var tier = primary ? 0 : passes(240, 100, 150, 100, .70) ? 1 : -1;
      if (tier >= 0) {
        pool.push({ item: item, age: Math.max(0, (now - sortDate) / day), ratio: ratio, tier: tier });
      }
    });
    function log(value, max) { return Math.log(1 + value) / Math.log(1 + max); }
    pool.forEach(function (entry) {
      var v = entry.item.votes;
      entry.score = 30 * Math.exp(-entry.age / 30) + 20 * log(v.signed, maxRating) +
        15 * log(v.likes, maxLikes) + 35 * entry.ratio;
    });
    pool.sort(function (a, b) {
      return a.tier - b.tier || b.score - a.score || b.item.votes.likes - a.item.votes.likes || a.age - b.age || a.item.id - b.item.id;
    });
    return { items: pool.slice(0, limit || 100).map(function (entry) { return entry.item; }), history: history };
  }

  function create(call, mobile, storage, activeSite) {
    var smartPending = Object.create(null);
    function featuredKey(site) { return 'smart-featured-v4@' + site; }
    function previousFeatured(site) {
      return storage.get(featuredKey(site), null) || storage.get('smart-featured-v3@' + site, null) ||
        storage.get('smart-featured-v2@' + site, null) || storage.get('smart-featured-v1@' + site, null);
    }
    function voteKey(site) { return 'smart-featured-votes@' + site; }
    function recentVotes(site, now) {
      var saved = storage.get(voteKey(site), []);
      return Array.isArray(saved) ? saved.filter(function (row) {
        return row && row.at <= now && now - row.at < featuredTTL;
      }) : [];
    }
    function mergeFeatured(old, fresh) {
      var byId = Object.create(null);
      old.concat(fresh).forEach(function (item) { if (item && item.id) { byId[item.id] = item; } });
      return Object.keys(byId).map(function (id) { return byId[id]; });
    }
    function featuredResult(site, source, history, now, at, retryAt, cached) {
      var overrides = Object.create(null);
      recentVotes(site, now).forEach(function (row) { overrides[row.id] = row.votes; });
      var cards = source.map(function (item) {
        if (!overrides[item.id]) { return item; }
        var copy = {};
        Object.keys(item).forEach(function (key) { copy[key] = item[key]; });
        var observation = overrides[item.id];
        // Filmix signed score is independent from the vote counters; never fabricate it.
        copy.votes = { signed: typeof observation.signed === 'number' ? observation.signed :
          item.votes && item.votes.signed, likes: observation.likes, dislikes: observation.dislikes };
        return copy;
      });
      var ranked = rankFeatured(cards, history, now, featuredReserve);
      return { site: site, at: at, retryAt: retryAt, cached: cached, items: ranked.items.slice(0, 100),
        candidates: ranked.items, history: ranked.history };
    }
    function savedFeatured(site, now) {
      var previous = previousFeatured(site);
      if (!previous || !Array.isArray(previous.items) || now - previous.at >= 3 * day || previous.at > now) { return null; }
      return featuredResult(site, previous.candidates || previous.items, previous.history, now, previous.at,
        previous.retryAt || previous.at + featuredTTL, true);
    }
    function recordFeaturedVote(id, votes, site) {
      if (!site || site !== activeSite() || !id || !votes || typeof votes.likes !== 'number' ||
          typeof votes.dislikes !== 'number' || !isFinite(votes.likes) || !isFinite(votes.dislikes) ||
          votes.likes < 0 || votes.dislikes < 0) { return null; }
      var now = Date.now();
      var recent = recentVotes(site, now).filter(function (row) { return String(row.id) !== String(id); });
      recent.push({ id: id, at: now, votes: { signed: typeof votes.signed === 'number' && isFinite(votes.signed) ? votes.signed : undefined,
        likes: votes.likes, dislikes: votes.dislikes } });
      storage.set(voteKey(site), recent.slice(-200));
      var result = savedFeatured(site, now);
      if (!result) { return null; }
      storage.set(featuredKey(site), result);
      return result;
    }
    function smartFeatured(done, active, force) {
      var site = activeSite();
      if (!site) { done({ code: 'site_changed' }); return; }
      var key = featuredKey(site), now = Date.now();
      var previous = previousFeatured(site), cached = savedFeatured(site, now);
      if (!force && storage.get(key, null) && cached && now < cached.retryAt) { done(null, cached); return; }
      if (smartPending[site]) { done({ code: 'busy' }); return; }
      smartPending[site] = true;
      var currentYear = new Date(now).getUTCFullYear();
      var firstYear = now - Date.UTC(currentYear, 0, 1) < 240 * day ? currentYear - 1 : currentYear;
      var page = 1, items = [], started = now, finished = false, failed = false;
      var streams = [{ sort: '', ended: false }, { sort: 'rating-desc', ended: false }];
      function isActive() { return activeSite() === site && (!active || active()); }
      function finish(error) {
        if (finished) { return; }
        finished = true;
        delete smartPending[site];
        if (!isActive()) { done({ code: 'site_changed' }); return; }
        var now = Date.now(), latest = savedFeatured(site, now);
        // Fresh rows always replace old rows, including negative ratings. Never resurrect rejected cached films.
        var source = mergeFeatured(failed && latest ? latest.candidates : [], items);
        if (failed && !items.length && !latest) { done(error || { code: 'response' }); return; }
        var result = featuredResult(site, source, previous && previous.history, now,
          failed && latest ? latest.at : now, now + (failed ? featuredRetry : featuredTTL), failed);
        storage.set(key, result);
        done(null, result);
      }
      function next() {
        if (!isActive()) { finish({ code: 'site_changed' }); return; }
        if (page > 12 || streams.every(function (s) { return s.ended; })) { finish(null); return; }
        if (Date.now() - started > 75000) { failed = true; finish({ code: 'timeout' }); return; }
        var pending = streams.filter(function (s) { return !s.ended; }).length;
        function complete() {
          pending -= 1;
          if (pending) { return; }
          if (page >= 6 && featuredResult(site, mergeFeatured([], items), previous && previous.history, Date.now(), now, now, false).candidates.length >= featuredReserve) { finish(null); return; }
          page += 1; next();
        }
        streams.forEach(function (stream) {
          if (stream.ended) { return; }
          var data = { page: page, category: 's0', yearFrom: firstYear, yearTo: currentYear,
            sort: stream.sort, featuredPool: true, site: site };
          website(data, function (error, result) {
            if (finished) { return; }
            if (error) { stream.ended = true; failed = true; }
            else {
              items = items.concat(result.items.slice(0, 60));
              stream.ended = !result.next || !result.items.length;
              // After a reliably ordered page falls below every eligibility threshold,
              // additional pages from that stream cannot improve the selection.
              var last = result.items[result.items.length - 1];
              if (last && stream.sort && last.votes && last.votes.signed < 50 && result.items.every(function (item, i, a) {
                return item.votes && (!i || a[i-1].votes.signed >= item.votes.signed);
              })) { stream.ended = true; }
              if (last && !stream.sort && typeof last.updatedAt === 'number' && last.updatedAt < now - 240 * day &&
                  result.items.every(function (item, i, a) {
                    return typeof item.updatedAt === 'number' && (!i || a[i-1].updatedAt >= item.updatedAt);
                  })) { stream.ended = true; }
            }
            complete();
          });
        });
      }
      next();
    }
    function website(data, done) {
      call('catalog', data, function (error, batch) {
        if (error) { done(error); return; }
        if (data.featuredPool && (!batch || batch.featuredPool !== true)) { done({ code: 'response' }); return; }
        var result;
        try { result = parse(batch, data.page); } catch (ignore) { result = null; }
        if (!result) { done({ code: 'response' }); return; }
        if (!data.query && data.sort === 'rating-desc' && typeof data.scoreAbove === 'number' && result.items.length) {
          var last = result.items[result.items.length - 1];
          if (last.votes && last.votes.signed <= data.scoreAbove && result.items.every(function (item, index, items) {
            return item.votes && (!index || items[index - 1].votes.signed >= item.votes.signed);
          })) { result.next = false; }
        }
        result.items = result.items.filter(function (item) { return matches(item, data); });
        done(null, result);
      });
    }

    function filtered(data, previous, done, active) {
      var categories = data.query || data.category ? [data.category] : sections;
      var streams = categories.map(function (category, index) {
        var saved = previous && previous.streams[index];
        return { category: category, page: saved ? saved.page : 1, items: saved ? saved.items.slice() : [] };
      });
      var ordered = !data.query && /^(rating-asc|rating-desc|year)$/.test(data.sort || '');
      var nextSection = previous ? previous.nextSection : 0;
      var recent = previous ? previous.recent.slice() : [];
      var seen = Object.create(null);
      recent.forEach(function (id) { seen[id] = true; });
      var items = [];
      var requests = 0;
      var started = Date.now();

      function available(stream) { return stream.page || stream.items.length; }
      function finish() {
        done(null, { items: items, next: streams.some(available), filtered: true,
          cursor: { streams: streams, nextSection: nextSection, recent: recent.slice(-256) } });
      }
      function rank(item) {
        if (data.sort === 'year') { return item.year; }
        if (!item.votes) { return -Infinity; }
        return data.sort === 'rating-asc' ? -item.votes.signed : item.votes.signed;
      }
      function fetchPage(stream) {
        if (requests >= sourcePageLimit || (requests && Date.now() - started >= 12000)) { finish(); return; }
        var scoped = {};
        Object.keys(data).forEach(function (key) { scoped[key] = data[key]; });
        scoped.category = stream.category;
        scoped.page = stream.page;
        requests += 1;
        website(scoped, function (error, result) {
          if (active && !active()) { return; }
          if (error && (error.status !== 404 || stream.page === 1)) { done(error); return; }
          stream.items = result ? result.items : [];
          stream.page = result && result.next && stream.page < 5000 ? stream.page + 1 : 0;
          if (ordered) { stream.items.sort(function (a, b) { return rank(b) - rank(a) || a.id - b.id; }); }
          else if (!stream.items.length) { nextSection = (nextSection + 1) % streams.length; }
          readNext();
        });
      }
      function readNext() {
        while (items.length < filterPageSize) {
          var stream = null;
          if (ordered) {
            for (var i = 0; i < streams.length; i += 1) {
              var candidate = streams[i];
              if (!candidate.items.length && candidate.page) { fetchPage(candidate); return; }
              if (candidate.items.length && (!stream || rank(candidate.items[0]) > rank(stream.items[0]))) { stream = candidate; }
            }
          } else {
            for (var offset = 0; offset < streams.length; offset += 1) {
              if (available(streams[nextSection])) { stream = streams[nextSection]; break; }
              nextSection = (nextSection + 1) % streams.length;
            }
          }
          if (!stream) { break; }
          if (!stream.items.length) { fetchPage(stream); return; }
          var item = stream.items.shift();
          if (!ordered && !stream.items.length) { nextSection = (nextSection + 1) % streams.length; }
          if (!seen[item.id]) { seen[item.id] = true; recent.push(item.id); items.push(item); }
        }
        finish();
      }
      readNext();
    }

    function catalog(query, page, done, filters) {
      filters = filters || {};
      var data = { query: query, page: page, category: filters.category || '', genre: filters.genre || '',
        yearFrom: filters.yearFrom, yearTo: filters.yearTo, country: filters.country, sort: filters.sort,
        qualityMin: filters.qualityMin, releaseType: filters.releaseType, translation: filters.translation,
        translationId: filters.translationId, scoreAbove: filters.scoreAbove };
      var restricted = data.yearFrom || data.yearTo || data.country || data.qualityMin || data.releaseType || data.translation || data.translationId ||
        typeof data.scoreAbove === 'number' || /^(rating-asc|rating-desc|year)$/.test(data.sort || '') || (query && (data.category || data.genre));
      if (!restricted && data.genre && !/^web-/.test(data.genre)) {
        mobile(query, page, done, filters); return;
      }
      if (restricted) {
        filtered(data, page > 1 ? filters.filterCursor : null, done, filters.catalogActive);
        return;
      }
      var cacheable = page === 1 && !query && !data.genre && !restricted;
      function cacheKey(site) {
        return cacheable ? 'catalog-' + (data.category || 'all') + (site && site !== 'filmix.gg' ? '@' + site : '') : '';
      }
      function fallback(siteError) {
        mobile(query, page, function (error, result) {
          if (!error) { done(null, result); return; }
          var key = cacheKey(activeSite());
          var saved = key && storage.get(key, null);
          if (saved && Array.isArray(saved.items) && saved.items.length) {
            done(null, { items: saved.items, next: false, cached: true, featured: saved.featured }); return;
          }
          done(siteError || error);
        }, filters);
      }
      website(data, function (error, result) {
        if (error && (filters.siteOnly || error.code === 'search_short')) { done(error); return; }
        if (error) { fallback(error); return; }
        var key = cacheKey(result.site);
        if (key && result.items.length) {
          var previous = storage.get(key, null);
          if (result.featured.length || !previous || !Array.isArray(previous.featured) || !previous.featured.length) {
            storage.set(key, result);
          } else {
            storage.set(key, { items: result.items, next: result.next, featured: previous.featured });
          }
        }
        done(null, result);
      });
    }
    catalog.smartFeatured = smartFeatured;
    catalog.cachedFeatured = function () { var site = activeSite(); return site ? savedFeatured(site, Date.now()) : null; };
    catalog.recordFeaturedVote = recordFeaturedVote;
    return catalog;
  }

  function loadCollection(call, data, done) {
    call('catalog', data, function (error, batch) {
      if (error) { done(error); return; }
      var result = data.collection === 'popular' ? parsePlaylists(batch) : parse(batch, data.page);
      done(result ? null : { code: 'response' }, result);
    });
  }

  window.VFMSiteCatalog = { create: create, loadCollection: loadCollection, rankFeatured: rankFeatured };
}(window, window.VFMCore));
