const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('the account badge survives an idle service restart and failed mirror lookup', async () => {
  let revision = 1;
  const answers = {};
  function Bridge() {}
  Bridge.prototype.call = function (url) {
    const method = url.split('/').pop();
    const result = answers[method] || {ok: true, active:true, remembered:true, site:'filmix.gg', siteVersion:revision, profile:{name:'fixture', plan:'pro_plus'}};
    setImmediate(() => this.onservicecallback && this.onservicecallback(JSON.stringify({returnValue:true,...result})));
  };
  const window = {PalmServiceBridge:Bridge, setTimeout, clearTimeout, VFMSiteCatalog:{ create: call => (data,done)=>call('catalog',data,done), loadCollection:()=>{} }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../app/site-account.js'),'utf8'),{window});
  const mobile={account:()=> 'guest',diagnostic:()=>'',profile:()=>({}),remembered:()=>false,catalog:()=>{},logout:()=>{}};
  const api=window.VFMSiteAccount.attach(mobile,()=>{},null,()=>{});
  const status=()=>new Promise(resolve=>api.refresh(resolve));
  await status(); assert.equal(api.account(),'active');
  revision=2;
  answers.rating={ok:true, active:false, remembered:true,site:'filmix.gg',siteVersion:revision};
  await new Promise(resolve=>api.rate({id:1,page:'https://filmix.gg/film/drama/1-fixture.html'},undefined,resolve));
  assert.equal(api.account(),'active');
  answers.catalog={ok:false,code:'network',site:'',siteVersion:revision};
  await new Promise(resolve=>api.catalog({},resolve));
  assert.equal(api.site(),'filmix.gg'); assert.equal(api.account(),'active');
  await status(); assert.equal(api.account(),'active');
  answers.logout={ok:true,active:false,remembered:false,site:'filmix.gg',siteVersion:revision};
  await new Promise(resolve=>api.logout(resolve));
  assert.equal(api.account(),'guest');
});
