/* VFM data handling. ES5 is required by webOS TV 3.x. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('../service/hosts')); }
  else { root.VFMCore = factory(root.VFMHosts); }
}(this, function (hosts) {
  'use strict';

  var origin = 'https://api.filmix.tv';
  var categories = [
    { id: '', label: 'Все' }, { id: 's0', label: 'Фильмы' },
    { id: 's7', label: 'Сериалы' }, { id: 's14', label: 'Мультфильмы' },
    { id: 's93', label: 'Мультсериалы' }
  ];
  var releaseTypes = [
    ['dvdrip', 'DVD-Rip'], ['bdrip', 'BD-Rip'], ['webdlrip', 'WEB-DLRip'], ['webrip', 'WEBRip'],
    ['hdtvrip', 'HDTVRip'], ['hdrip', 'HDRip'], ['satrip', 'SATRip'], ['iptvrip', 'IPTVRip'],
    ['dvb', 'DVB'], ['tc', 'TC'], ['ts', 'TS']
  ];

  function releaseType(value) {
    var match = /^\s*([a-z-]+)(?:\s|$)/i.exec(value || '');
    return match ? match[1].toLowerCase().replace(/-/g, '') : '';
  }

  function string(value, limit) {
    return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : '';
  }

  function integer(value) {
    return /^\d+$/.test(String(value)) && Number(value) <= 2147483647 ? Number(value) : 0;
  }

  function list(value) { return Array.isArray(value) ? value : []; }

  function safeUrl(value) {
    if (typeof value !== 'string') { return ''; }
    value = value.trim();
    if (!value || /[\s\\\x00-\x1f\x7f]/.test(value)) { return ''; }
    if (value.indexOf('//') === 0) { value = 'https:' + value; }
    return /^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(value) ? value : '';
  }

  function genres(value) {
    var result = [];
    (typeof value === 'string' ? value.split(',') : list(value)).slice(0, 24).forEach(function (entry) {
      var name = string(entry && typeof entry === 'object' ? entry.name : entry, 44);
      if (name && result.indexOf(name) === -1) { result.push(name); }
    });
    return result;
  }

  function genreOptions(value) {
    return list(value).slice(0, 24).filter(function (entry) {
      return entry && integer(entry.id) > 0 && string(entry.name, 44);
    }).map(function (entry) { return { id: integer(entry.id), label: string(entry.name, 44) }; });
  }

  function card(raw, site) {
    if (!raw || !integer(raw.id) || !string(raw.title, 140)) { return null; }
    site = hosts.normalize(site) || 'filmix.gg';
    var page = safeUrl(raw.url);
    var type = /\/\/(?:[^/]+)\/(film|seria|mults|multser)\//.exec(page);
    var canonical = hosts.cardPath(page, site, true);
    var section = type ? { film: 's0', seria: 's7', mults: 's14', multser: 's93' }[type[1]] : '';
    return {
      id: integer(raw.id), title: string(raw.title, 140), original: string(raw.original_name, 140),
      year: integer(raw.year), section: section,
      series: section === 's7' || section === 's93' || integer(raw.last_episode) > 0,
      poster: safeUrl(raw.poster), page: canonical ? 'https://' + site + canonical : '',
      description: string(raw.description, 2200), genres: genres(raw.genres), genreOptions: genreOptions(raw.genres)
    };
  }

  function flag(value) { return value === true || value === 1 || value === '1' || value === 'true'; }

  function mediaOptions(files, limit) {
    limit = limit || 0;
    var options = [];
    list(files).slice(0, 32).forEach(function (file) {
      if (!file || (limit !== 2160 && flag(file.proPlus))) { return; }
      var link = safeUrl(file.url);
      var quality = integer(file.quality);
      if ((!limit || quality <= limit) && link && /\.(mp4|m3u8)(?:[?#]|$)/i.test(link) &&
          !options.some(function (item) { return item.quality === quality; })) {
        options.push({ quality: quality, url: link });
      }
    });
    return options.sort(function (a, b) { return b.quality - a.quality; });
  }

  function tracks(player, limit) {
    var result = [];
    function add(season, episode, voice, info) {
      if (!info) { return; }
      var options = mediaOptions(info.files, limit);
      if (options.length && result.length < 3000) {
        result.push({ season: season, episode: episode, title: string(info.title, 140),
          voice: string(voice, 80) || 'Основная', sources: options });
      }
    }
    if (Array.isArray(player)) {
      player.forEach(function (item) { if (item) { add(0, 0, item.voiceover, item); } });
    } else {
      Object.keys(player || {}).forEach(function (voice) {
        var seasons = player[voice] || {};
        Object.keys(seasons).forEach(function (key) {
          var season = seasons[key];
          if (!season || season.season === null || !/^\d+$/.test(String(season.season))) { return; }
          var episodes = season.episodes || {};
          Object.keys(episodes).forEach(function (number) {
            var info = episodes[number];
            if (info && integer(info.episode)) { add(integer(season.season), integer(info.episode), voice, info); }
          });
        });
      });
    }
    return result.sort(function (a, b) {
      return a.season - b.season || a.episode - b.episode || a.voice.localeCompare(b.voice);
    });
  }

  function idFor(item, track) { return [item.id, track.season, track.episode].join('/'); }

  function historyUpdate(history, entry) {
    var rest = list(history).filter(function (value) { return value && value.key !== entry.key; });
    rest.unshift(entry);
    return rest.slice(0, 60);
  }

  function completedMovie(entry) {
    if (!entry || !entry.item || entry.item.series || entry.item.example || !integer(entry.item.id) ||
        (entry.season && Number(entry.season)) || (entry.episode && Number(entry.episode))) { return false; }
    return entry.done === true || (typeof entry.duration === 'number' && isFinite(entry.duration) &&
      entry.duration > 0 && typeof entry.position === 'number' && entry.position >= entry.duration * .95);
  }

  // IDs only; never mutate the full ranked pool or history. Reviewed movies remain searchable.
  function unwatchedFeatured(result, history, completed, reviewed, limit) {
    var seen = Object.create(null);
    list(completed).concat(list(reviewed)).forEach(function (id) {
      if (integer(id)) { seen[String(id)] = true; }
    });
    list(history).forEach(function (entry) {
      if (completedMovie(entry)) { seen[String(entry.item.id)] = true; }
    });
    var pool = Array.isArray(result.candidates) ? result.candidates : list(result.items);
    return pool.filter(function (item) { return item && !seen[String(item.id)]; }).slice(0, limit || 100);
  }

  function makeStorage(storage) {
    return {
      get: function (key, fallback) {
        try { var raw = storage.getItem('vfm.' + key); return raw === null ? fallback : JSON.parse(raw); }
        catch (error) { return fallback; }
      },
      set: function (key, value) {
        try { storage.setItem('vfm.' + key, JSON.stringify(value)); return true; }
        catch (error) { return false; }
      },
      remove: function (key) {
        try { storage.removeItem('vfm.' + key); return true; }
        catch (error) { return false; }
      }
    };
  }

  // Rank UHD and Ultra+ independently; Ultra+ has the same pixel dimensions
  // as 1080p but is a separate Filmix rendition.
  var qualityCaps = [480, 720, 1080, '1080-ultra', 1440, 2160];
  function qualityCap(value) {
    return qualityCaps.indexOf(value) >= 0 ? value : 1080;
  }
  function qualityRank(key) {
    return key === '1080-ultra' ? 1080.5 : typeof key === 'number' && isFinite(key) && key >= 0 ? key : Infinity;
  }
  function preferredQuality(available, cap) {
    var maximum = qualityRank(qualityCap(cap)), chosen, score = -1;
    list(available).forEach(function (key) {
      var rank = qualityRank(key);
      if (rank <= maximum && rank > score) { chosen = key; score = rank; }
    });
    return chosen;
  }

  function selectDirection(current, candidates, key) {
    var horizontal = key === 37 || key === 39;
    var sign = key === 37 || key === 38 ? -1 : 1;
    var best = null;
    var bestGap = Infinity;
    var bestAcross = Infinity;
    candidates.forEach(function (candidate) {
      if (candidate === current) { return; }
      var dx = candidate.x - current.x;
      var dy = candidate.y - current.y;
      var along = (horizontal ? dx : dy) * sign;
      if (along < 6) { return; }
      var rowOverlap = Math.min(current.bottom, candidate.bottom) - Math.max(current.top, candidate.top);
      var halfRow = Math.min(current.bottom - current.top, candidate.bottom - candidate.top) / 2;
      if (horizontal ? rowOverlap < halfRow : rowOverlap >= halfRow) { return; }
      var gap = horizontal ? (sign > 0 ? candidate.left - current.right : current.left - candidate.right) :
        (sign > 0 ? candidate.top - current.bottom : current.top - candidate.bottom);
      gap = Math.max(0, gap);
      var columnGap = Math.max(0, current.left - candidate.right, candidate.left - current.right);
      var across = horizontal ? Math.abs(dy) : columnGap * 3 + Math.abs(dx);
      var band = horizontal ? 1 : 12;
      if (gap < bestGap - band || (Math.abs(gap - bestGap) <= band && across < bestAcross)) {
        best = candidate; bestGap = gap; bestAcross = across;
      }
    });
    return best;
  }

  return { origin: origin, categories: categories, releaseTypes: releaseTypes, releaseType: releaseType, card: card, genres: genres, list: list,
    safeUrl: safeUrl, tracks: tracks, mediaOptions: mediaOptions, idFor: idFor, historyUpdate: historyUpdate,
    completedMovie: completedMovie, unwatchedFeatured: unwatchedFeatured,
    makeStorage: makeStorage, selectDirection: selectDirection, integer: integer,
    qualityCaps: qualityCaps, qualityCap: qualityCap, preferredQuality: preferredQuality };
}));
