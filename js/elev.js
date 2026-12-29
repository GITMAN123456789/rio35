/* Ground elevation from the public USGS-based terrain tiles, for profiles, climb and GPX. */
import { demTile } from './data.js';
import { sampleLine, climb } from './engine.js';

const Z = 12; // about 31 m per pixel here, plenty for a trail profile
const N = 2 ** Z;
const tiles = new Map(); // "x/y" -> Float32Array | null (failed) | Promise
const MAX = 90;

const px = (lon) => ((lon + 180) / 360) * N * 256;
const py = (lat) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * N * 256;
};

async function decode(blob) {
  let img;
  if (self.createImageBitmap) {
    img = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }).catch(() => createImageBitmap(blob));
  } else {
    img = await new Promise((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = no;
      i.src = URL.createObjectURL(blob);
    });
  }
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, 256, 256).data;
  const out = new Float32Array(65536);
  for (let i = 0, k = 0; i < 65536; i++, k += 4) out[i] = d[k] * 256 + d[k + 1] + d[k + 2] / 256 - 32768;
  if (img.close) img.close();
  return out;
}

function need(x, y) {
  const key = `${x}/${y}`;
  const had = tiles.get(key);
  if (had) return had;
  const job = fetch(demTile(Z, x, y))
    .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(r.status))))
    .then(decode)
    .then((t) => {
      tiles.set(key, t);
      return t;
    })
    .catch(() => {
      tiles.delete(key); // try again next time, the signal may be back
      return null;
    });
  tiles.set(key, job);
  if (tiles.size > MAX) tiles.delete(tiles.keys().next().value);
  return job;
}

function pixel(ix, iy) {
  const t = tiles.get(`${ix >> 8}/${iy >> 8}`);
  return t instanceof Float32Array ? t[(iy & 255) * 256 + (ix & 255)] : null;
}

/** Elevation in metres if the tile is already here, else null. */
export function at(lon, lat) {
  const x = px(lon) - 0.5;
  const y = py(lat) - 0.5;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const a = pixel(ix, iy);
  if (a == null) return null;
  const b = pixel(ix + 1, iy) ?? a;
  const c = pixel(ix, iy + 1) ?? a;
  const d = pixel(ix + 1, iy + 1) ?? a;
  const fx = x - ix;
  const fy = y - iy;
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

export async function ready(points) {
  const jobs = new Set();
  for (const [lon, lat] of points) {
    const x = px(lon) - 0.5;
    const y = py(lat) - 0.5;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) jobs.add(`${Math.floor(x + dx) >> 8}/${Math.floor(y + dy) >> 8}`);
  }
  await Promise.all([...jobs].map((k) => need(...k.split('/').map(Number))));
}

/** Profile for a line: evenly spaced samples, climb, descent, low and high. */
export async function profile(coords, len) {
  const pts = sampleLine(coords, Math.max(24, Math.min(320, Math.round(len / 60))));
  if (pts.length < 2) return null;
  await ready(pts.map((p) => [p.lon, p.lat]));
  const line = pts.map((p) => ({ ...p, e: at(p.lon, p.lat) }));
  const good = line.filter((p) => p.e != null);
  if (good.length < pts.length * 0.6) return null;
  const sum = climb(good.map((p) => p.e), 3);
  return sum ? { line: good, ...sum } : null;
}
