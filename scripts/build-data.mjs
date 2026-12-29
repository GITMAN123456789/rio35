/*
 * Builds data/trails.json and data/land.json, so phones load one small file instead of
 * querying public servers. Uses the same code as the app. Needs Node 20 or newer.
 *
 *   node scripts/build-data.mjs            both files
 *   node scripts/build-data.mjs trails     just one
 *   node scripts/build-data.mjs needed     both, but only if they are missing or out of date
 */
import fs from 'node:fs';
import path from 'node:path';
import { fetchTrails, fetchLand } from '../js/data.js';
import { Network, Land, MI } from '../js/engine.js';
import { markTracts } from '../js/tracts.js';

/* Raise this when the way the files are put together changes, and the next push rebuilds them. */
const RECIPE = '2';

const UA = `rio35-trail-map/1.0 (${process.env.GITHUB_REPOSITORY ? `https://github.com/${process.env.GITHUB_REPOSITORY}` : 'personal trail map'})`;
const plain = globalThis.fetch;
globalThis.fetch = (url, opt = {}) => plain(url, { ...opt, headers: { ...(opt.headers || {}), 'User-Agent': UA } });

const out = path.resolve(import.meta.dirname, '../data');
fs.mkdirSync(out, { recursive: true });
const stamp = path.join(out, 'recipe.txt');
const there = (name) => fs.existsSync(path.join(out, name));
let want = process.argv[2] || 'both';
if (want === 'needed') {
  if (there('trails.json') && there('land.json') && there('recipe.txt') && fs.readFileSync(stamp, 'utf8').trim() === RECIPE) {
    console.log('The data is up to date.');
    process.exit(0);
  }
  want = 'both';
}
const save = (name, pack) => {
  const file = path.join(out, name);
  const text = JSON.stringify(pack);
  fs.writeFileSync(file, text);
  console.log(`${name}: ${(text.length / 1e6).toFixed(2)} MB`);
};
const tick = (what) => (v) => console.log(`${what} ${Math.round(v * 100)}%`);

if (want === 'both' || want === 'trails') {
  const pack = await fetchTrails(tick('trails'));
  const net = new Network(pack);
  let len = 0;
  for (const l of net.eL) len += l;
  /* refuse to publish an obviously incomplete download */
  const old = path.join(out, 'trails.json');
  const before = fs.existsSync(old) ? JSON.parse(fs.readFileSync(old, 'utf8')).w.length : 0;
  if (pack.w.length < Math.max(8000, before * 0.8)) throw new Error(`Only ${pack.w.length} ways, expected at least ${Math.round(Math.max(8000, before * 0.8))}`);
  console.log(`${pack.w.length} ways, ${Math.round(len / MI)} miles, ${pack.poi.length} places, OpenStreetMap as of ${pack.osm}`);
  for (const src of ['blm', 'traced']) {
    const own = Array.from({ length: net.eL.length }, (_, e) => e).filter((e) => net.tagsOf(e).src === src);
    const long = own.reduce((s, e) => s + net.eL[e], 0) / MI;
    console.log(`${Math.round(long)} miles from ${src === 'blm' ? 'BLM\'s inventory' : 'traced images'}`);
    if (long < (src === 'blm' ? 150 : 8)) throw new Error(`Too few roads from ${src}`);
  }
  save('trails.json', pack);
}
if (want === 'both' || want === 'land') {
  const net = new Network(JSON.parse(fs.readFileSync(path.join(out, 'trails.json'), 'utf8')));
  const pack = markTracts(await fetchLand(tick('land'), 0.00006), net);
  const land = new Land(pack);
  if (!land.polys.some((p) => p.owner === 'private') || !land.polys.some((p) => p.owner === 'wild')) throw new Error('Land data is missing private or wilderness areas');
  const tracts = land.polys.filter((p) => p.owner === 'open').length;
  console.log(`${land.polys.length} areas, ${tracts} large private tracts marked`);
  if (tracts < 3 || tracts > 60) throw new Error('That can\'t be right');
  save('land.json', pack);
}
if (want === 'both') fs.writeFileSync(stamp, `${RECIPE}\n`);
