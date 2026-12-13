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

function movieTracks(player, cap) {
  if (!player || player.type !== 'success' || !player.message) { return { code: 'response' }; }
  var translations = player.message.translations;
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
  seriesManifests: seriesManifests, episodeTracks: episodeTracks
};
