const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { URL } = require('node:url');
const info = require('../app/appinfo.json');

async function get(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, `${url} returned HTTP ${response.status}`);
  return response;
}

async function main() {
  const address = process.argv[2] || 'https://platinumax.github.io/vfm/apps.json';
  const catalog = await (await get(address)).json();
  assert.equal(catalog.paging.itemsTotal, catalog.packages.length);
  const entry = catalog.packages.find(x => x.id === info.id);
  assert(entry, 'VFM entry missing');
  const manifest = await (await get(new URL('manifest.json', address))).json();
  assert.deepEqual(entry.manifest, manifest);
  assert.equal(manifest.version, info.version);
  const ipkUrl = new URL(manifest.ipkUrl, address);
  const ipk = Buffer.from(await (await get(ipkUrl)).arrayBuffer());
  assert.equal(ipk.length, manifest.ipkSize);
  assert.equal(createHash('sha256').update(ipk).digest('hex'), manifest.ipkHash.sha256);
  const icon = Buffer.from(await (await get(new URL(entry.iconUri, address))).arrayBuffer());
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const description = await (await get(new URL(entry.fullDescriptionUrl, address))).text();
  assert.match(description, /VFM/);
  console.log(`Public catalog, manifest, icon, description and ${ipk.length}-byte IPK verified for ${info.version}`);
  console.log(`${ipkUrl.href} · SHA-256 ${manifest.ipkHash.sha256}`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
