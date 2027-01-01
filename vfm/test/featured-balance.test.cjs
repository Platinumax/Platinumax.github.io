const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const acorn = require('acorn');
const core = require('../app/core');
const hosts = require('../service/hosts');
const source = readFileSync(require.resolve('../app/site-catalog.js'), 'utf8');
const window = { VFMCore: core, VFMHosts: hosts };
vm.runInNewContext(source, { window });
const rank = window.VFMSiteCatalog.rankFeatured;
const now = Date.parse('2026-12-26T11:45:00+02:00'), day = 86400000;
const card = (id, age, rating, likes, dislikes, quality = 'WEB-DLRip 2160') => ({
  id, section: 's0', page: 'https://filmix.gg/film/drama/' + id + '-test.html', title: String(id),
  updatedAt: now - age * day, votes: { signed: rating, likes, dislikes }, qualityLabel: quality, translation: 'Дубляж'
});
const controls = [
  card(1, 10.44, 1201, 1344, 143), card(2, 4.47, 359, 249, 38), card(3, 2.12, 226, 253, 27),
  card(4, 36.55, 222, 239, 17, 'TC 1080'), card(5, 9.86, 66, 102, 36, 'TC 1080'),
  card(6, 1.42, 110, 37, 27, 'TC 1080')
];
test('all runtime changes remain ES5-compatible', () => {
  for (const name of ['app/site-catalog.js','app/app.js','service/catalog.js','service/sites.js','service/transport.js']) {
    acorn.parse(readFileSync(require.resolve('../' + name), 'utf8'), { ecmaVersion: 5 });
  }
});
test('adaptive Balance keeps established films and all controls, rejects marked negative and incomplete data', () => {
  const established = card(7, 85, 328, 654, 326);
  const negative = card(8, 1, -353, 23, 376);
  const missingDate = { ...card(9, 0, 900, 900, 12), updatedAt: undefined };
  const series = { ...card(10, 1, 1000, 1000, 5), section: 's7' };
  const low = card(11, 3, 49, 70, 4);
  const items = rank([...controls, established, negative, missingDate, series, low, controls[0]], null, now).items;
  assert.deepEqual(Array.from(items, x => x.id).sort((a,b)=>a-b), [1,2,3,4,5,6,7]);
});
test('date history affects order but not admission, changed quality or voice resets freshness', () => {
  const a = card(1, .4, 868, 390, 71), b = card(2, 2.12, 226, 253, 27);
  const previous = { 1: { date: now - 40*day, signature: a.qualityLabel + '|' + a.translation }};
  const changed = rank([a,b], previous, now);
  assert.equal(changed.items.length, 2);
  assert.equal(changed.items[0].id, 2);
  assert.equal(changed.history[1].date, previous[1].date);
  assert.equal(rank([a,b], null, now).items[0].id, 1);
  assert.equal(rank([{...a, translation:'Без рекламы'},b], previous, now).history[1].date, a.updatedAt);
  assert.equal(rank([{...a, qualityLabel:'WEB-DLRip 1080'},b], previous, now).history[1].date, a.updatedAt);
});
test('ranking has a hard cap of 100, and stable deterministic ties', () => {
  const items = Array.from({length: 125}, (_,i)=>card(125-i, 5, 500, 450, 12));
  const list = rank(items, {}, now).items;
  assert.equal(list.length, 100); assert.equal(list[0].id, 1); assert.equal(list[99].id, 100);
});

test('reserve tiers never displace original Balance candidates and do not admit weak negative or stale cards', () => {
  const core = card(401, 87, 450, 450, 20);
  const reserves = Array.from({length:130}, (_,i)=>card(500+i, 180, 125, 130, 20));
  const negative = card(999, 1, 40, 25, 50);
  const stale = card(998, 241, 250, 180, 20);
  const sparse = card(997, 1, 30, 24, 0);
  const ranked = rank([core, ...reserves, negative, stale, sparse], {}, now).items;
  assert.equal(ranked.length,100);
  assert.equal(ranked[0].id,401);
  assert(!ranked.some(x=>x.id>=997));
});

test('expanded reserve retains strong older films and rejects low-volume filler', () => {
  const older=card(201, 240, 100, 120, 30);
  const weak=card(202, 90, 99, 130, 20);
  const lowLikes=card(203, 100, 100, 99, 51);
  const lowPositive=card(204, 105, 105, 120, 60);
  assert.deepEqual(Array.from(rank([older, weak, lowLikes,lowPositive], null, now).items, x=>x.id),[201]);
});

test('fresh high-approval films qualify with 100 votes and strictly over 90 percent', () => {
  const hershey = card(188234, 10, 102, 107, 5);
  const boundary = card(188235, 14, 50, 91, 9);
  const fewerVotes = card(188236, 10, 273, 94, 5);
  const ninety = card(188237, 10, 273, 90, 10);
  const old = card(188238, 14.01, 273, 107, 5);
  const weakScore = card(188239, 10, 49, 107, 5);
  assert.deepEqual(Array.from(rank([hershey,boundary,fewerVotes,ninety,old,weakScore],null,now).items, x=>x.id).sort((a,b)=>a-b),[188234,188235]);
});
