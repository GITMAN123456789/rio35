/* Loading and keeping data: bundled file first, then this device, then the live services. */
import { packOSM, packLand, regionOnly, trailQuery, placeQuery, regionBox, landUrl, OWNER_CODES } from './engine.js';

/* ---- on-device storage ---- */

const DB_NAME = 'rio35';
let dbPromise = null;
const memory = { kv: new Map(), items: new Map() }; // used only if the browser refuses storage

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME, 1);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

async function tx(name, mode, fn, fallback) {
  const db = await openDB();
  if (!db) return fallback();
  return new Promise((resolve, reject) => {
    const t = db.transaction(name, mode);
    const req = fn(t.objectStore(name));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage was refused'));
  });
}

export const kv = {
  get: (key) => tx('kv', 'readonly', (s) => s.get(key), () => memory.kv.get(key)),
  set: (key, value) => tx('kv', 'readwrite', (s) => s.put(value, key), () => void memory.kv.set(key, value))
};

export const items = {
  all: async () => {
    const list = await tx('items', 'readonly', (s) => s.getAll(), () => [...memory.items.values()]);
    return list.sort((a, b) => b.when - a.when);
  },
  put: (item) => tx('items', 'readwrite', (s) => s.put(item), () => void memory.items.set(item.id, item)),
  remove: (id) => tx('items', 'readwrite', (s) => s.delete(id), () => void memory.items.delete(id))
};

/* ---- fetching ---- */

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url, opt = {}, ms = 60000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { ...opt, signal: ctl.signal });
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

/* Public OpenStreetMap query servers, tried in turn. */
export const OSM_SERVERS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];
let bestServer = 0;

async function overpass(query, tries = 6) {
  let last;
  for (let i = 0; i < tries; i++) {
    const n = (bestServer + i) % OSM_SERVERS.length;
    try {
      const j = await getJSON(OSM_SERVERS[n], { method: 'POST', body: new URLSearchParams({ data: query }) }, 150000);
      /* A server that runs out of time still answers 200, with part of the data and a remark. */
      if (j.remark && /error|timed out|out of memory/i.test(j.remark)) throw new Error(j.remark);
      if (!Array.isArray(j.elements)) throw new Error('Unexpected answer');
      bestServer = n;
      return j;
    } catch (e) {
      last = e;
      if (navigator.onLine === false) break;
      if (i >= OSM_SERVERS.length - 1) await wait(1500 * (i - OSM_SERVERS.length + 2));
    }
  }
  throw last;
}

export async function fetchTrails(progress = () => {}) {
  const b = regionBox();
  const nx = 2;
  const ny = 3;
  const jobs = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      jobs.push(trailQuery({ w: b.w + ((b.e - b.w) * i) / nx, e: b.w + ((b.e - b.w) * (i + 1)) / nx, s: b.s + ((b.n - b.s) * j) / ny, n: b.s + ((b.n - b.s) * (j + 1)) / ny }));
    }
  }
  const found = [];
  let osm = null;
  let done = 0;
  const run = async () => {
    while (jobs.length) {
      const q = jobs.shift();
      const j = await overpass(q);
      osm = (j.osm3s && j.osm3s.timestamp_osm_base) || osm;
      found.push(j.elements);
      done++;
      progress(done / (nx * ny + 1));
    }
  };
  await Promise.all([run(), run()]);
  const all = [];
  for (const part of found) for (const el of part) all.push(el);
  const pack = packOSM(all, { osm });
  if (pack.w.length < 200) throw new Error('Too little trail data came back');
  /* Fuel, camps and place names are welcome but not worth losing the trails over. */
  pack.poi = await fetchPlaces().catch(() => []);
  return pack;
}

export async function fetchPlaces() {
  const j = await overpass(placeQuery(regionBox()), 4);
  return packOSM(j.elements).poi;
}

export async function fetchLand(progress = () => {}, tolerance = undefined) {
  const own = { features: [] };
  let done = 0;
  const jobs = [...OWNER_CODES];
  const run = async () => {
    while (jobs.length) {
      const code = jobs.shift();
      let j;
      for (let i = 0; ; i++) {
        try {
          j = await getJSON(landUrl(code, tolerance), {}, 90000);
          if (j.error) throw new Error(j.error.message || 'Land service error');
          break;
        } catch (e) {
          if (i >= 3 || navigator.onLine === false) throw e;
          await wait(1500 * (i + 1));
        }
      }
      for (const f of regionOnly(j).features) own.features.push(f);
      done++;
      progress(done / (OWNER_CODES.length + 1));
    }
  };
  const wildJob = getJSON(landUrl(null, tolerance), {}, 90000);
  await Promise.all([run(), run()]);
  const wild = regionOnly(await wildJob);
  progress(1);
  return packLand(own, wild);
}

/* ---- the load order ---- */

const FILES = { trails: 'data/trails.json', land: 'data/land.json' };
const VERSION = { trails: 2, land: 1 };
const FETCH = { trails: fetchTrails, land: fetchLand };
const stamp = (p) => Date.parse((p && (p.osm || p.made)) || 0) || 0;

async function bundled(what, ms) {
  try {
    const p = await getJSON(FILES[what], {}, ms);
    return p && p.v === VERSION[what] ? p : null;
  } catch {
    return null;
  }
}

/** Newest of the bundled file and what this device saved; otherwise go and get it. */
export async function load(what, progress) {
  const mine = await kv.get(what).catch(() => null);
  const saved = mine && mine.v === VERSION[what] ? mine : null;
  /* with a copy on the device, nobody should wait on one bar of signal for a newer one */
  const shipped = await bundled(what, saved ? 4000 : 45000);
  if (shipped && stamp(shipped) > stamp(saved)) {
    await kv.set(what, shipped).catch(() => {}); // the very next launch may have no signal
    return shipped;
  }
  return saved || refresh(what, progress);
}

/** Places can be missing if a server was busy the first time. Fill them in quietly later. */
export async function addPlaces(pack) {
  pack.poi = await fetchPlaces();
  if (pack.poi.length) await kv.set('trails', pack).catch(() => {});
  return pack.poi;
}

export async function refresh(what, progress) {
  const p = await FETCH[what](progress);
  await kv.set(what, p).catch(() => {});
  return p;
}

/* ---- offline imagery ---- */

export const TILE_CACHE = 'rio35-tiles';
export const usgsTile = (z, x, y) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;
export const demTile = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

const tx2 = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const ty2 = (lat, z) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z);
};

/** Tiles covering a box, or hugging a line. */
export function tileList({ box = null, line = null, from = 9, to = 16 }) {
  const set = new Set();
  const put = (z, x, y) => {
    set.add(usgsTile(z, x, y));
    if (z === 9 || z === 12) set.add(demTile(z, x, y));
  };
  for (let z = from; z <= to; z++) {
    if (box) for (let x = tx2(box.w, z); x <= tx2(box.e, z); x++) for (let y = ty2(box.n, z); y <= ty2(box.s, z); y++) put(z, x, y);
    if (line) {
      const reach = z >= 15 ? 0.0035 : 0.007; // about 350 m either side close in, 700 m further out
      const gap = Math.max(0.0008, 180 / 2 ** z);
      let last = null;
      for (let i = 0; i < line.length; i++) {
        const p = line[i];
        const n = last ? Math.max(1, Math.ceil(Math.max(Math.abs(p[0] - last[0]), Math.abs(p[1] - last[1])) / gap)) : 1;
        for (let k = 1; k <= n; k++) {
          const lon = last ? last[0] + ((p[0] - last[0]) * k) / n : p[0];
          const lat = last ? last[1] + ((p[1] - last[1]) * k) / n : p[1];
          for (let x = tx2(lon - reach, z); x <= tx2(lon + reach, z); x++) for (let y = ty2(lat + reach, z); y <= ty2(lat - reach, z); y++) put(z, x, y);
        }
        last = p;
      }
    }
  }
  return [...set];
}

export async function saveTiles(urls, progress = () => {}, signal = null) {
  const cache = await caches.open(TILE_CACHE);
  let done = 0;
  let failed = 0;
  let bytes = 0;
  const queue = urls.slice();
  const run = async () => {
    while (queue.length && !(signal && signal.aborted)) {
      const url = queue.shift();
      try {
        if (!(await cache.match(url))) {
          const r = await fetch(url, { mode: 'cors' });
          if (r.ok) {
            const b = await r.blob();
            bytes += b.size;
            await cache.put(url, new Response(b, { headers: { 'content-type': b.type } }));
          } else if (r.status !== 404) failed++;
        }
      } catch (e) {
        failed++;
        if (e && e.name === 'QuotaExceededError') throw e;
      }
      done++;
      progress(done, urls.length, bytes);
    }
  };
  await Promise.all(Array.from({ length: 6 }, run));
  return { done, failed, bytes, stopped: !!(signal && signal.aborted) };
}

export async function tileCount() {
  try {
    const c = await caches.open(TILE_CACHE);
    return (await c.keys()).length;
  } catch {
    return 0;
  }
}
export const clearTiles = () => caches.delete(TILE_CACHE);
