const assert = require('node:assert/strict');
const { test } = require('node:test');
const player = require('../service/player');

function encoded(track) {
  return '#2' + [
    'MTluMWlLQnI4OXVic2tTNXpU', 'Mm93S0RVb0d6c3VMTkV5aE54', 'SURhQnQwOEM5V2Y3bFlyMGVI',
    'bE5qSTlWNVUxZ01uc3h0NFFy', 'bzl3UHQwaWk0MkdXZVM3TDdB'
  ].join(':<:') + ':<:' + Buffer.from(track).toString('base64');
}

test('Website playback uses the account entitlement and skips unfamiliar or insecure media', () => {
  const variants = [
    '[480p]https://media.example/test480.mp4', '[720p]https://media.example/test720.mp4',
    '[1080p]https://media.example/test1080.mp4', '[1080p Ultra+]https://media.example/test-ultra.mp4',
    '[1080p Ultra+]https://media.example/duplicate-ultra.mp4', '[360p]http://media.example/test360.mp4'
  ].join(',');
  const response = { type: 'success', message: { translations: { lv: false, video: { Voice: encoded(variants) } } } };
  const free = player.maxQuality('var user_data = {is_user_pro: 0, is_user_pro_plus: 0, is_user_loyal: 0};');
  const pro = player.maxQuality('var user_data = {is_user_pro: 1, is_user_pro_plus: 0, is_user_loyal: 0};');
  const plus = player.maxQuality('var user_data = {is_user_pro: 1, is_user_pro_plus: 1, is_user_loyal: 0};');
  assert.equal(player.maxQuality('var user_data = {};'), 0);
  assert.equal(plus, 2160);
  assert.deepEqual(player.movieTracks(response, free).tracks[0].sources.map(source => source.quality), [720, 480]);
  assert.deepEqual(player.movieTracks(response, pro).tracks[0].sources.map(source => source.quality), [1080, 720, 480]);
  assert.deepEqual(player.movieTracks(response, plus).tracks[0].sources.slice(0, 2), [
    { quality: 1080, variant: '1080-ultra', url: 'https://media.example/test-ultra.mp4' },
    { quality: 1080, url: 'https://media.example/test1080.mp4' }
  ]);
  response.message.translations.lv = true;
  assert.deepEqual(player.movieTracks(response, pro), { code: 'locked' });
});

test('Website playback cannot send session cookies to external URLs or mismatched titles', () => {
  const title = 'film/triller/179344-sample.html';
  assert.equal(player.routeFor({ id: 179344, page: 'https://filmix.gg/' + title }), '/' + title);
  assert.equal(player.routeFor({ id: 179343, page: 'https://filmix.gg/' + title }), '');
  assert.equal(player.routeFor({ id: 179344, page: 'https://external.example/' + title }), '');
});

test('Only Filmix.gg episode manifests are fetched and they enforce episode and quality selection', () => {
  const translations = { pl: 'yes', video: {
    Voice: encoded('https://filmix.gg/playlists/sample.txt'),
    Foreign: encoded('https://external.example/playlists/sample.txt'),
  } };
  const result = { type: 'success', message: { translations } };
  assert.deepEqual(player.seriesManifests(result), [{ route: '/playlists/sample.txt', voice: 'Voice' }]);
  const manifest = [{ title: 'Сезон 1', folder: [
    { id: 's1e2', title: 'Серия 2', file: '[480p]https://media.example/480.mp4,[720p]https://media.example/720.mp4' },
  ] }];
  const tracks = player.episodeTracks(encoded(JSON.stringify(manifest)), 'Voice', 720);
  assert.equal(tracks[0].season, 1);
  assert.equal(tracks[0].episode, 2);
  assert.deepEqual(tracks[0].sources.map(source => source.quality), [720, 480]);
});
