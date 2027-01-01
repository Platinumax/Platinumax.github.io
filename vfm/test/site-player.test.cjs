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

test('New Filmix links format preserves real quality, variants and entitlement', () => {
  const base = 'https://media.example/';
  const r = { type: 'success', message: { links: [{ name: '<b>Voice</b>', files: [
    { quality: '2160', url: base + '4k.mp4?token=fixture' },
    { quality: '1080p Ultra+', url: base + 'ultra.mp4' },
    { quality: '1080', url: base + '1080.mp4' },
    { quality: 1080, url: base + 'duplicate.mp4' },
    { quality: '720', url: '//media.example/720.m3u8' },
    { quality: '480', url: base + '480.mp4' },
    { quality: '360', url: 'http://media.example/360.mp4' },
    { quality: '360', url: 'https://user:pass@media.example/360.mp4' },
    { quality: '480foo', url: base + 'invalid.mp4' }
  ] }], hash: { ok: true } } };
  assert.deepEqual(player.movieTracks(r, 720).tracks[0].sources.map(s => s.quality), [720, 480]);
  assert.deepEqual(player.movieTracks(r, 1080).tracks[0].sources.map(s => s.quality), [1080, 720, 480]);
  const t = player.movieTracks(r, 2160).tracks[0];
  assert.equal(t.voice, 'Voice');
  assert.deepEqual(t.sources.map(s => [s.quality, s.variant || '']), [[2160,''],[1080,'1080-ultra'],[1080,''],[720,''],[480,'']]);
  assert.equal(t.sources[3].url, base + '720.m3u8');
  r.message.hash.lv = true;
  assert.deepEqual(player.movieTracks(r, 2160), { code: 'locked' });
});

test('New Filmix links serial season/episode objects preserve episode selection', () => {
  const f = q => [{ quality: q, url: 'https://media.example/episode.mp4' }];
  const r = { type: 'success', message: { hash: { pl: 'yes' }, links: [
    { name: 'Voice', files: {
        '\u0421\u0435\u0437\u043e\u043d 2': {'\u0421\u0435\u0440\u0438\u044f 3': f('1080')},
        '\u0421\u0435\u0437\u043e\u043d 1': {'\u0421\u0435\u0440\u0438\u044f 2': f('720'),'\u0421\u0435\u0440\u0438\u044f 1': f('480'),'\u0421\u0435\u0440\u0438\u044f 0': f('720')},
        'unrecognized': {'\u0421\u0435\u0440\u0438\u044f 1': f('480')}
    } },
    { name: 'Second', files: {'\u0421\u0435\u0437\u043e\u043d 1': {'\u0421\u0435\u0440\u0438\u044f 2': f('480')}} },
    { name: 'Bad movie', files: f('720') }
  ] } };
  const t = player.movieTracks(r, 720).tracks;
  assert.deepEqual(t.map(s => [s.season,s.episode,s.voice,s.sources[0].quality]), [[1,1,'Voice',480],[1,2,'Voice',720],[1,2,'Second',480]]);
  assert.equal(player.movieTracks(r, 2160).tracks.slice(-1)[0].season, 2);
  assert.deepEqual(player.seriesManifests(r), []);
});

test('Both malformed and empty new Filmix responses are rejected safely', () => {
  assert.deepEqual(player.movieTracks({type:'success',message:{links:{}}},2160), {code:'response'});
  assert.deepEqual(player.movieTracks({type:'success',message:{links:[{name:'Voice',files:[{quality:'9999',url:'https://media.example/invalid.mp4'}]}]}},2160), {code:'playlist'});
  assert.deepEqual(player.movieTracks({type:'success',message:{links:[],translations:{lv:true}}},2160), {code:'locked'});
  assert.deepEqual(player.movieTracks({type:'error',message:{links:[]}},2160), {code:'response'});
});

test('Server-issued voice hashes resolve only authorized streaming links and same-site playlists', () => {
  const result = {type:'success',message:{hash:{links:{Voice:{data:'server-token'},Invalid:{data:'line break'}}},links:[]}};
  assert.deepEqual(player.streamRefs(result), {code:'',refs:[{voice:'Voice',hash:'server-token'}]});
  result.message.hash.lv = true;
  assert.equal(player.streamRefs(result).code,'locked');
  const reply = link => ({type:'success',message:{link:encoded(link)}});
  const stream = player.streamLink(reply('[720p]https://media.example/s/720.mp4,[1080p Ultra+]https://media.example/s/ultra.mp4'),'Voice',2160,'filmix.gg');
  assert.deepEqual(stream.track.sources.map(s=>s.variant||s.quality),['1080-ultra',720]);
  assert.equal(player.streamLink(reply('[1080p Ultra+]https://media.example/s/ultra.mp4'),'Voice',720,'filmix.gg').track,undefined);
  assert.deepEqual(player.streamLink(reply('https://filmix.gg/pl/opaque.txt'),'Voice',2160,'filmix.gg').manifest,{route:'/pl/opaque.txt',voice:'Voice'});
  assert.deepEqual(player.streamLink(reply('https://foreign.example/pl/opaque.txt'),'Voice',2160,'filmix.gg'),{});
});
