const assert = require('node:assert/strict');
const { test } = require('node:test');
const catalog = require('../service/catalog');

test('Filmix.gg catalogue routes keep category, genre and page on the same host', () => {
  assert.deepEqual(catalog.selection({ page: 1 }), { route: '/' });
  assert.deepEqual(catalog.selection({ page: 2, category: 's7', genre: 'web-drama' }), { route: '/seria/drama/pages/2/' });
  assert.equal(catalog.selection({ page: 1, genre: 'web-../unsafe' }), null);
  assert.equal(catalog.selection({ page: 0 }), null);
  assert.equal(catalog.selection({ page: 1, category: 's0', yearFrom: 2024, yearTo: 2024 }).route, '/film/y2024/');
  assert.equal(catalog.selection({ page: 1, category: 's0', country: 'c2' }).route, '/film/c2/');
  const ranked = catalog.selection({ page: 2, category: 's0', country: 'c2', yearFrom: 2024, yearTo: 2024, sort: 'rating-desc' });
  assert.equal(ranked.route, '/film/c2-y2024/pages/2/');
  assert.equal(ranked.fields.dledirection, 'desc');
  assert.equal(catalog.selection({ page: 1, category: 's0', yearFrom: 2025, yearTo: 2024 }), null);
  const combined = catalog.selection({ page: 1, category: 's0', country: 'c2', yearFrom: 2022, yearTo: 2024,
    genre: 'web-triller', qualityMin: 2160, translationId: '1', sort: 'year' });
  assert.equal(combined.route, '/film/triller/c2-y2022-y2023-y2024-q4-q8-t1');
  assert.deepEqual([combined.fields.dlenewssortby, combined.fields.dledirection], ['year', 'desc']);
  assert.equal(catalog.selection({ page: 2, category: 's7', translationId: '10' }).route, '/seria/t10/pages/2/');
  assert.equal(catalog.selection({ page: 1, category: 's0', qualityMin: 1080 }).route, '/film/q2-q4-q6-q8-qh/');
  assert.equal(catalog.selection({ page: 1, category: 's0', translationId: '1-q4' }), null);
});

test('Website search gets title results and reads the website pagination callback', async () => {
  const response = await new Promise(resolve => {
    catalog.load((jar, route, fields, done, referer) => {
      assert.equal(route, '/engine/ajax/sphinx_search.php');
      assert.equal(fields.story, 'Диспетчер');
      assert.equal(fields.search_start, '0');
      assert.equal(referer, '/search/' + encodeURIComponent('Диспетчер'));
      done(null, 200, '<section><article class="shortstory" data-id="179344">Фильм</article><script>res_count=18</script>' +
        '<div class="navigation"><a onclick="list_submit2(2)">2</a></div></section>');
    }, { query: 'Диспетчер', page: 1 }, resolve);
  });
  assert.equal(response.next, true);
  assert.equal(response.ok, true);
  assert.match(response.cards, /data-id="179344"/);
  assert.doesNotMatch(response.cards, /<script>/);
});

test('Collection requests use the verified public routes and reject arbitrary links', async () => {
  const cards = '<article class="line shortstory pl" data-pl-id="40"><h3 class="name">Подборка</h3></article>';
  const checks = [
    [{ collection: 'popular', page: 1 }, '/playlists/popular'],
    [{ collection: 'films', page: 2 }, '/top250/page/2/'],
    [{ collection: 'series', page: 1 }, '/top250s/'],
    [{ collection: 'playlist', page: 2, playlist: '/playlist/40-luchshie-serialy-21-veka' }, '/playlist/40-luchshie-serialy-21-veka/page/2/']
  ];
  for (const [options, expected] of checks) {
    const response = await new Promise(resolve => catalog.load((jar, route, fields, done) => {
      assert.equal(route, expected);
      assert.equal(fields, null);
      done(null, 200, cards);
    }, options, resolve));
    assert.equal(response.cards, cards);
  }
  for (const options of [{ collection: 'popular', page: 2 }, { collection: 'films', page: '2' },
    { collection: 'playlist', page: 1, playlist: 'https://example.net/playlist/40-name' },
    { collection: 'playlist', page: 1, playlist: '/playlist/40-name/../other' }]) {
    const response = await new Promise(resolve => catalog.load(() => assert.fail('Unexpected request'), options, resolve));
    assert.equal(response.code, 'catalog_options');
  }
});

test('An empty verified search can be displayed while an unrecognized page fails', async () => {
  const call = body => new Promise(resolve => catalog.load((jar, route, fields, done) =>
    done(null, 200, body), { query: 'query', page: 1 }, resolve));
  assert.equal((await call('<script>var res_count=0;</script>')).empty, true);
  assert.equal((await call('<h1>Unexpected page</h1>')).ok, false);
});

test('Empty catalogue facets use the Filmix filter markup and preserve network errors', async () => {
  const load = (status, body) => new Promise(resolve => catalog.load((jar, route, fields, done) => {
    assert.equal(route, '/multser/c30-y2024');
    done(null, status, body);
  }, { page: 1, category: 's93', country: 'c30', yearFrom: 2024, yearTo: 2024 }, resolve));
  const body = "<div id='dle-content'><script>var filter_data={};</script></div>";
  assert.equal((await load(200, body)).empty, true);
  assert.equal((await load(503, body)).status, 503);
  assert.equal((await load(200, '<title>Unexpected</title>')).ok, false);
  const quality = await new Promise(resolve => catalog.load((jar, route, fields, done) => {
    assert.equal(route, '/multser/y2024-q4-q8-t1');
    done(null, 200, body);
  }, { page: 1, category: 's93', yearFrom: 2024, yearTo: 2024, qualityMin: 2160, translationId: '1' }, resolve));
  assert.equal(quality.empty, true);
});

test('Homepage document request returns the public Filmix shelf alongside the catalogue', async () => {
  const films = '<article class="shortstory" data-id="12">Каталог</article>';
  const card = '<li><a href="/film/triller/123-fixture.html"><img class="film-poster" title="Фильм" src="https://thumbs.filmix.gg/posters/1/thumbs/w160/test.jpg"></a></li>';
  const shelf = '<div id="favorites" class="slider"><div class="viewport"><ul class="overview">' + card + '</ul></div></div>';
  const other = '<div id="latest-news"><ul class="overview"><li>Новости</li></ul></div>';
  const response = await new Promise(resolve => catalog.load((jar, route, fields, done, page, mode) => {
    assert.equal(route, '/');
    assert.equal(mode, 'document');
    done(null, 200, shelf + other + films);
  }, { page:1 }, resolve));
  assert.equal(response.featured, card);
  assert.equal(response.cards, films);
  const category = await new Promise(resolve => catalog.load((jar, route, fields, done, page, mode) => {
    assert.equal(mode, undefined);
    done(null, 200, shelf + films);
  }, { page:1, category:'s0' }, resolve));
  assert.equal(category.featured, undefined);
});

test('featured source reads up to 60 cards separately, keeping ordinary 18-card extraction unchanged', async () => {
  const y = new Date().getUTCFullYear();
  const markup = Array.from({length:65}, (_,i) => '<article class="shortstory" data-id="' + (i+1) + '">Film</article>').join('');
  const data = { page:2, category:'s0', yearFrom:y, yearTo:y, sort:'rating-desc', featuredPool:true };
  const pool = await new Promise(resolve => catalog.load((jar,route,fields,done) => {
    assert.equal(route, '/loader.php?requested_url=%2Ffilm%2Fy'+y+'%2F&do=cat&category=film&cstart=2'); assert.equal(fields.dledirection,'desc');
    done(null,200,markup);
  }, data, resolve));
  assert.equal(pool.featuredPool, true);
  assert.equal((pool.cards.match(/<article/g)||[]).length,60);
  assert.equal((catalog.extract(markup).cards.match(/<article/g)||[]).length,18);
  const invalid = await new Promise(resolve => catalog.load(() => assert.fail('unexpected network access'), {...data,page:13}, resolve));
  assert.equal(invalid.code, 'catalog_options');
});
