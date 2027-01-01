const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const core = require('../app/core');
const hosts = require('../service/hosts');
const source = readFileSync(require.resolve('../app/site-catalog.js'), 'utf8');
const minute = 60000, start = Date.parse('2026-12-29T19:20:00Z');
function harness() {
  let now = start, site = 'filmix.gg', reads = 0, response = null;
  const data = new Map();
  const storage = { get: (k, fallback) => data.has(k) ? JSON.parse(data.get(k)) : fallback,
    set: (k, v) => data.set(k, JSON.stringify(v)) };
  function article(row) {
    const field = value => ({ textContent: String(value), getAttribute: () => String(value) });
    return { getAttribute: () => String(row.id), querySelectorAll: () => [], querySelector(sel) {
      if (sel === 'h2.name a[href], a[itemprop="url"][href]') return field('/film/drama/' + row.id + '-test.html');
      return ({'h2.name':field(row.title),'.item.year':field('2026'),'.like .count':field(row.votes.signed),
        '.ratePos':field(row.votes.likes),'.rateNeg':field(row.votes.dislikes),
        'time.date[datetime]':field(new Date(row.updatedAt).toISOString()),'.quality':field('WEB-DLRip 2160')})[sel] || null;
    } };
  }
  const document = {createElement: () => ({content: {querySelectorAll: sel =>
    sel === 'article.shortstory[data-id]' ? (response || []).map(article) : []}})};
  const window = { VFMCore: core, VFMHosts: hosts };
  vm.runInNewContext(source, { window, document, Date: class extends Date { static now() { return now; } } });
  const api = window.VFMSiteCatalog.create((method, request, done) => {
    reads++;
    if (response === null) return done({code:'network'});
    done(null, {site, featuredPool:true, cards:'fixture', navigation:'', empty:!response.length, next:false});
  }, null, storage, () => site);
  return { api, storage, at: n => { now = start+n*minute; }, response: rows => { response=rows; },
    reads: () => reads, site: value => { site=value; }, get: force => {
      let out, err; api.smartFeatured((e,r) => {err=e;out=r;}, () => true, force);
      return {err,out};
    } };
}
const card = (id, signed=300, likes=450, dislikes=20) => ({
  id, section:'s0', page:'https://filmix.gg/film/drama/'+id+'-test.html', title:String(id), year:2026,
  updatedAt:start-86400000, qualityLabel:'WEB-DLRip 2160', votes:{signed,likes,dislikes}
});
const ids = r => Array.from(r.items, x => x.id);
test('negative detail rating removes the card, backfills from reserve and survives restart/cache read', () => {
  const h=harness(), candidates=Array.from({length:105},(_,i)=>card(i+1));
  h.storage.set('smart-featured-v4@filmix.gg',{at:start,retryAt:start+30*minute,items:candidates.slice(0,100),candidates});
  assert.equal(ids(h.api.cachedFeatured()).length,100);
  const updated=h.api.recordFeaturedVote(1,{likes:79,dislikes:121},'filmix.gg');
  assert.equal(updated.items.length,100);
  assert(!ids(updated).includes(1)); assert(ids(updated).includes(101));
  assert(!ids(h.get(false).out).includes(1)); assert.equal(h.reads(),0);
  assert(!ids(h.api.cachedFeatured()).includes(1));
});
test('startup forces network despite valid cache; thirty minute TTL, new and empty batches replace old data', () => {
  const h=harness();
  h.storage.set('smart-featured-v4@filmix.gg',{at:start,retryAt:start+30*minute,items:[card(1)]});
  h.response([card(2)]);
  assert.deepEqual(ids(h.get(true).out),[2]); assert.equal(h.reads(),2);
  h.at(29); assert.deepEqual(ids(h.get(false).out),[2]); assert.equal(h.reads(),2);
  h.at(31); h.response([card(3),card(2,-42,79,121)]);
  assert.deepEqual(ids(h.get(false).out),[3]); assert.equal(h.reads(),4);
  h.at(62); h.response([]); assert.deepEqual(ids(h.get(false).out),[]); assert.equal(h.reads(),6);
  assert.deepEqual(ids(h.api.cachedFeatured()),[]);
});
test('recent card votes override stale list responses and never cross mirrors', () => {
  const h=harness();
  h.response([card(1),card(2)]); h.get(true);
  h.api.recordFeaturedVote(1,{likes:79,dislikes:121},'filmix.gg');
  assert.deepEqual(ids(h.get(true).out),[2]);
  h.site('filmix.moe');
  assert.equal(h.api.recordFeaturedVote(2,{likes:79,dislikes:121},'filmix.gg'),null);
  assert.deepEqual(ids(h.get(true).out),[1,2]);
});
test('failure uses filtered saved candidates and retries five minutes later', () => {
  const h=harness();
  h.response([card(1),card(2)]); h.get(true);
  h.api.recordFeaturedVote(1,{likes:79,dislikes:121},'filmix.gg');
  h.at(31); h.response(null);
  const failed=h.get(false).out;
  assert.deepEqual(ids(failed),[2]); assert.equal(failed.retryAt,start+36*minute);
  const reads=h.reads();
  h.at(34); assert.deepEqual(ids(h.get(false).out),[2]); assert.equal(h.reads(),reads);
  h.at(37); h.response([card(3)]); assert.deepEqual(ids(h.get(false).out),[3]);
});

test('UI keeps focused recommendation during a refresh and picks a valid neighbour when it is rejected', () => {
  const app = readFileSync(require.resolve('../app/app.js'), 'utf8');
  const ctx = {featuredLimit:100,hideWatched:false};
  vm.runInNewContext(app.slice(app.indexOf('  function installSmartFeatured('),app.indexOf('  function recordSmartVote(')),ctx);
  const old = {items:[card(1),card(2),card(3),card(4)],offset:1};
  const view = {featuredShelf:old};
  assert.equal(ctx.installSmartFeatured(view,{items:[card(4),card(3),card(2),card(5)]},'selection-3'),'selection-3');
  assert.equal(view.featuredShelf.items[(view.featuredShelf.offset+1)%4].id,3);
  const key=ctx.installSmartFeatured(view,{items:[card(4),card(2),card(5)]},'selection-3');
  assert.notEqual(key,'selection-3');
  assert(view.featuredShelf.items.some(x=>'selection-'+x.id===key));
  assert.equal(ctx.installSmartFeatured(view,{items:[]},key),'cat-all');
});
test('UI retries at deadline and never initiates an update in playback or when hidden', () => {
  const app=readFileSync(require.resolve('../app/app.js'),'utf8');
  let now=start, reads=0, activeResult;
  const view={name:'catalog',result:{},smartFeaturedNextAt:0};
  const ctx={view,activePlayer:null,choicePopup:null,document:{hidden:false},featuredRequestedSites:{},featuredRetry:5*minute,
    featuredCheckInterval:30000,Date:{now:()=>now},homeCatalogue:x=>x.name==='catalog',window:{setTimeout:fn=>fn()},
    focusKey:()=> 'selection-1',installSmartFeatured:(_v,_r,k)=>k,render:()=>{},
    api:{site:()=> 'filmix.gg',catalog:{smartFeatured:(done,active,force)=>{
      assert(active());reads++;activeResult=force;done(null,{items:[card(1)],retryAt:now+30*minute});
    }}}};
  vm.runInNewContext(app.slice(app.indexOf('  function prepareSmartFeatured('),app.indexOf('  // Only the visible home catalogue')),ctx);
  ctx.prepareSmartFeatured(view);assert.equal(reads,1);assert.equal(activeResult,true);
  now+=29*minute;ctx.prepareSmartFeatured(view);assert.equal(reads,1);
  now+=2*minute;ctx.activePlayer={};ctx.prepareSmartFeatured(view);assert.equal(reads,1);
  ctx.activePlayer=null;ctx.document.hidden=true;ctx.prepareSmartFeatured(view);assert.equal(reads,1);
  ctx.document.hidden=false;ctx.prepareSmartFeatured(view);assert.equal(reads,2);assert.equal(activeResult,false);
});

test('a count-only detail response does not synthesize the independent Filmix signed score', () => {
  const h=harness();
  h.response([card(1,359,450,20)]);
  h.get(true);
  const result=h.api.recordFeaturedVote(1,{likes:480,dislikes:22},'filmix.gg');
  assert.equal(result.items[0].votes.signed,359);
  assert.equal(result.items[0].votes.likes,480);
});
