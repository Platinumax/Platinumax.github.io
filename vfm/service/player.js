'use strict';

var hosts = require('./hosts');

// PlayerJS #2 format compatibility. See THIRD_PARTY.md for the go-filmix reference.
var separators = [
  'MTluMWlLQnI4OXVic2tTNXpU', 'Mm93S0RVb0d6c3VMTkV5aE54',
  'SURhQnQwOEM5V2Y3bFlyMGVI', 'bE5qSTlWNVUxZ01uc3h0NFFy',
  'bzl3UHQwaWk0MkdXZVM3TDdB'
];

function removeSeparator(body, marker) {
  var start = body.indexOf(marker);
  if (start >= 0) { return body.slice(0, start) + body.slice(start + marker.length); }
  for (var split = marker.length - 1; split >= 6; split -= 1) {
    var part = marker.slice(0, split);
    var tail = marker.slice(split);
    start = body.indexOf(part);
    if (start < 0) { continue; }
    var end = body.indexOf(tail, start + part.length);
    if (end >= 0) { return body.slice(0, start) + body.slice(start + part.length, end) + body.slice(end + tail.length); }
  }
  return '';
}

function unwrap(value) {
  if (typeof value !== 'string' || value.length > 2000000 || value.slice(0, 2) !== '#2') { return ''; }
  var body = value.slice(2).replace(/:\s*<:/g, '');
  for (var index = 0; index < separators.length && body; index += 1) {
    body = removeSeparator(body, separators[index]);
  }
  if (!/^[A-Za-z0-9+/]+=*$/.test(body)) { return ''; }
  var decoded = typeof Buffer.from === 'function' ? Buffer.from(body, 'base64') : new Buffer(body, 'base64');
  var text = decoded.toString('utf8').trim();
  return /[\u0000-\u0008\u000B-\u001F\u007F\uFFFD]/.test(text) ? '' : text;
}

function maxQuality(page) {
  var account = /\bvar\s+user_data\s*=\s*\{([^{}]{1,2200})\}/.exec(page);
  if (!account) { return 0; }
  var fields = account[1];
  var known = /\bis_user_pro\s*:\s*([01])\b/.exec(fields);
  var plus = /\bis_user_pro_plus\s*:\s*([01])\b/.exec(fields);
  var loyal = /\bis_user_loyal\s*:\s*([01])\b/.exec(fields);
  if (!known || !plus || !loyal) { return 0; }
  if (plus[1] === '1' || loyal[1] === '1') { return 2160; }
  return known[1] === '1' ? 1080 : 720;
}

function routeFor(card, site) {
  var id = card.id;
  if (typeof id !== 'number' || id <= 0 || id > 2147483647 || id !== Math.floor(id)) { return ''; }
  var route = hosts.cardPath(card.page, site || 'filmix.gg', true);
  return route && (new RegExp('/' + id + '-')).test(route) ? route : '';
}

function mediaOptions(value, cap) {
  var match;
  var variants = /\[((?:360|480|720|1080)p|1080p Ultra\+|2K|4K UHD)\]([^,\[]+)/gi;
  var accepted = [];
  while ((match = variants.exec(value))) {
    var label = match[1].toLowerCase();
    var quality = label === '4k uhd' ? 2160 : label === '2k' ? 1440 : parseInt(label, 10);
    var variant = label === '1080p ultra+' ? '1080-ultra' : '';
    var address = match[2].trim();
    if (address.indexOf('//') === 0) { address = 'https:' + address; }
    if (quality <= cap && (!variant || cap === 2160) &&
        /^https:\/\/[a-z0-9.-]+\/[^\s\\]+?\.(?:mp4|m3u8)(?:[?#][^\s\\]*)?$/i.test(address) &&
        !accepted.some(function (source) { return source.quality === quality && (source.variant || '') === variant; })) {
      var source = { quality: quality, url: address };
      if (variant) { source.variant = variant; }
      accepted.push(source);
    }
  }
  return accepted.sort(function (a, b) { return b.quality - a.quality || Number(!!b.variant) - Number(!!a.variant); });
}

// Filmix's current API returns message.links: [{name,files}].
// For films files is an array; for serials it is a season/episode map.
// Keep legacy translations/playlist behavior and the same quality entitlement.
function directMediaOptions(files, cap) {
  if (!Array.isArray(files)) { return []; }
  var accepted = [];
  files.slice(0, 64).forEach(function (file) {
    if (!file || (typeof file.quality !== 'string' && typeof file.quality !== 'number') ||
        typeof file.url !== 'string' || file.url.length > 4096) { return; }
    var label = String(file.quality).trim().toLowerCase();
    var variant = /^(?:1080p?)\s+ultra\+$/.test(label) ? '1080-ultra' : '';
    var quality = variant ? 1080 : label === '4k uhd' || label === '4k' ? 2160 :
      label === '2k' ? 1440 : /^(?:360|480|720|1080|1440|2160)p?$/.test(label) ? parseInt(label, 10) : 0;
    var address = file.url.trim();
    if (address.indexOf('//') === 0) { address = 'https:' + address; }
    if (!quality || quality > cap || (variant && cap !== 2160) ||
        !/^https:\/\/[a-z0-9.-]+\/[^\s\\]+?\.(?:mp4|m3u8)(?:[?#][^\s\\]*)?$/i.test(address) ||
        accepted.some(function (source) { return source.quality === quality && (source.variant || '') === variant; })) { return; }
    var source = { quality: quality, url: address };
    if (variant) { source.variant = variant; }
    accepted.push(source);
  });
  return accepted.sort(function (a, b) { return b.quality - a.quality || Number(!!b.variant) - Number(!!a.variant); });
}

function directTracks(message, cap) {
  var tracks = [];
  var series = message.hash && message.hash.pl === 'yes';
  if (message.lv === true || (message.hash && (message.hash.lv === true || message.hash.lv === 'yes'))) { return { code: 'locked' }; }
  message.links.slice(0, 32).forEach(function (link) {
    if (!link || typeof link.name !== 'string') { return; }
    var voice = link.name.replace(/<[^>]*>/g, ' ').trim().slice(0, 80);
    if (!voice) { return; }
    function add(season, episode, files) {
      if (tracks.length >= 3000) { return; }
      var sources = directMediaOptions(files, cap);
      if (sources.length) { tracks.push({ season: season, episode: episode, voice: voice, sources: sources }); }
    }
    if (Array.isArray(link.files)) {
      if (!series) { add(0, 0, link.files); }
      return;
    }
    if (!link.files || typeof link.files !== 'object') { return; }
    Object.keys(link.files).slice(0, 32).forEach(function (seasonKey) {
      var season = /^\s*\u0421\u0435\u0437\u043e\u043d\s+(\d{1,3})\s*$/i.exec(seasonKey);
      var episodes = link.files[seasonKey];
      if (!season || !episodes || typeof episodes !== 'object' || Array.isArray(episodes)) { return; }
      Object.keys(episodes).slice(0, 200).forEach(function (episodeKey) {
        var episode = /^\s*\u0421\u0435\u0440\u0438\u044f\s+(\d{1,4})\s*$/i.exec(episodeKey);
        if (episode && Number(episode[1]) > 0) { add(Number(season[1]), Number(episode[1]), episodes[episodeKey]); }
      });
    });
  });
  tracks.sort(function (a, b) { return a.season - b.season || a.episode - b.episode; });
  return tracks.length ? { tracks: tracks } : { code: 'playlist' };
}

// The current web player exchanges each server-issued voice hash for a streaming link.
function streamRefs(response) {
  var message = response && response.type === 'success' && response.message;
  if (!message || !message.hash || !Object.prototype.hasOwnProperty.call(message.hash, 'links')) { return null; }
  var hash = message.hash;
  if (message.lv === true || hash.lv === true || hash.lv === 'yes' ||
      (message.translations && message.translations.lv)) { return { code: 'locked', refs: [] }; }
  var links = hash.links;
  var refs = [];
  if (links && typeof links === 'object' && !Array.isArray(links)) {
    Object.keys(links).slice(0, 32).forEach(function (name) {
      var entry = links[name];
      var voice = name.replace(/<[^>]*>/g, ' ').trim().slice(0, 80);
      if (voice && entry && typeof entry.data === 'string' && entry.data.length > 0 &&
          entry.data.length <= 8192 && !/[\x00-\x20\x7f]/.test(entry.data)) {
        refs.push({ voice: voice, hash: entry.data });
      }
    });
  }
  return { refs: refs, code: refs.length ? '' : 'playlist' };
}

function streamLink(response, voice, cap, site) {
  var value = response && response.type === 'success' && response.message && unwrap(response.message.link);
  if (!value) { return {}; }
  if (value.indexOf('//') === 0) { value = 'https:' + value; }
  var route = /^https:\/\/([a-z0-9.-]+)(\/(?!\/)[^?#\s\\]+\.txt(?:\?[^#\s\\]*)?)$/i.exec(value);
  // Do not send a user's session to any other host.
  if (route && route[1].toLowerCase() === site) {
    return { manifest: { route: route[2], voice: voice } };
  }
  var options = mediaOptions(value, cap);
  return options.length ? { track: { season: 0, episode: 0, voice: voice, sources: options } } : {};
}

function movieTracks(player, cap) {
  if (!player || player.type !== 'success' || !player.message) { return { code: 'response' }; }
  var translations = player.message.translations;
  if (translations && translations.lv) { return { code: 'locked' }; }
  if (Array.isArray(player.message.links)) { return directTracks(player.message, cap); }
  if (!translations) { return { code: 'response' }; }
  if (translations.lv) { return { code: 'locked' }; }
  if (translations.pl === 'yes') { return { code: 'playlist' }; }
  var videos = translations.video;
  if (!videos || typeof videos !== 'object' || Array.isArray(videos)) { return { code: 'response' }; }
  var tracks = [];
  Object.keys(videos).slice(0, 32).forEach(function (voice) {
    var sources = mediaOptions(unwrap(videos[voice]), cap);
    if (sources.length) { tracks.push({ season: 0, episode: 0, voice: voice.replace(/<[^>]*>/g, ' ').trim().slice(0, 80), sources: sources }); }
  });
  return tracks.length ? { tracks: tracks } : { code: 'playlist' };
}

function seriesManifests(player, site) {
  var translations = player && player.message && player.message.translations;
  if (!translations || translations.lv || translations.pl !== 'yes' || !translations.video ||
      typeof translations.video !== 'object' || Array.isArray(translations.video)) { return []; }
  var manifests = [];
  Object.keys(translations.video).slice(0, 16).forEach(function (voice) {
    var value = unwrap(translations.video[voice]);
    var route = /^https:\/\/([a-z0-9.-]+)(\/(?!\/)[^?#\s\\]+\.txt(?:\?[^#\s\\]*)?)$/i.exec(value);
    if (route && (route[1].toLowerCase() === site || hosts.builtIn.indexOf(route[1].toLowerCase()) >= 0)) {
      manifests.push({ route: route[2], voice: voice.replace(/<[^>]*>/g, ' ').trim().slice(0, 80) });
    }
  });
  return manifests;
}

function episodeTracks(manifest, voice, cap) {
  var seasons;
  try { seasons = JSON.parse(unwrap(manifest) || manifest); }
  catch (error) { return []; }
  if (!Array.isArray(seasons)) { return []; }
  var tracks = [];
  seasons.slice(0, 32).forEach(function (season) {
    if (!season || !Array.isArray(season.folder)) { return; }
    var number = /^\s*Сезон\s+(\d{1,3})\s*$/i.exec(season.title);
    season.folder.slice(0, 200).forEach(function (entry) {
      if (!entry || typeof entry.file !== 'string') { return; }
      var identifier = /^s(\d{1,3})e(\d{1,4})$/i.exec(entry.id);
      var episode = /^\s*Серия\s+(\d{1,4})\b/i.exec(entry.title);
      var seasonNumber = identifier ? Number(identifier[1]) : number ? Number(number[1]) : null;
      var episodeNumber = identifier ? Number(identifier[2]) : episode ? Number(episode[1]) : 0;
      if (seasonNumber === null || !episodeNumber || tracks.length >= 1000) { return; }
      var sources = mediaOptions(entry.file, cap);
      if (sources.length) { tracks.push({ season: seasonNumber, episode: episodeNumber, voice: voice, sources: sources }); }
    });
  });
  return tracks;
}

module.exports = {
  routeFor: routeFor, maxQuality: maxQuality, movieTracks: movieTracks,
  seriesManifests: seriesManifests, episodeTracks: episodeTracks,
  streamRefs: streamRefs, streamLink: streamLink
};
