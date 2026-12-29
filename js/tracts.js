/*
 * Finds the private land worth a warning: big, open tracts that could pass for public land.
 * Towns, house lots and small parcels are left out, and so is land BLM hasn't classified.
 * Pure logic, like the engine. Works on a grid of small squares laid over the whole circle.
 */
import { HOME, RADIUS_M, MI, Land } from './engine.js';

const CELL = 60; // metres
const LEAST = 1280 * 4046.86; // two square miles
const STREETS = { window: 1600, most: 1 }; // miles of street per square mile, looking this many metres around
const GRID = { window: 2400, most: 2.5 }; // the same for streets plus dead-straight section-line roads
const KY = 111195.08;
const KX = KY * Math.cos((HOME.lat * Math.PI) / 180);
const N = 2 * Math.ceil((RADIUS_M + CELL) / CELL);
const HALF = (N / 2) * CELL;
const X = (lon) => (lon - HOME.lon) * KX + HALF;
const Y = (lat) => (lat - HOME.lat) * KY + HALF;

/** Squares whose middle is on private land, inside the circle. */
function privateCells(land) {
  const on = new Uint8Array(N * N);
  for (const p of land.polys) {
    if (p.owner !== 'private') continue;
    const j0 = Math.max(0, Math.floor(Y(p.y0) / CELL));
    const j1 = Math.min(N - 1, Math.ceil(Y(p.y1) / CELL));
    for (let j = j0; j <= j1; j++) {
      const y = (j + 0.5) * CELL;
      const cuts = [];
      for (const r of p.rings) {
        for (let i = 0, k = r.length - 2; i < r.length; k = i, i += 2) {
          const ya = Y(r[k + 1]);
          const yb = Y(r[i + 1]);
          if (ya > y !== yb > y) cuts.push(X(r[k]) + ((X(r[i]) - X(r[k])) * (y - ya)) / (yb - ya));
        }
      }
      cuts.sort((a, b) => a - b);
      for (let c = 0; c + 1 < cuts.length; c += 2) {
        const last = Math.min(N - 1, Math.ceil(cuts[c + 1] / CELL - 0.5) - 1);
        for (let i = Math.max(0, Math.ceil(cuts[c] / CELL - 0.5)); i <= last; i++) {
          if (Math.hypot((i + 0.5) * CELL - HALF, y - HALF) <= RADIUS_M) on[j * N + i] = 1;
        }
      }
    }
  }
  return on;
}

/** Metres of road in each square, for the ways a test picks. */
function roadCells(net, pick) {
  const sum = new Float32Array(N * N);
  const { lon, lat, refs } = net;
  for (let w = 0; w < net.wTag.length; w++) {
    const t = net.tags[net.wTag[w]];
    const { k } = net.info[net.wTag[w]];
    if (k === 'hwy' || k === 'foot' || k === 'race') continue;
    for (let r = net.wS[w]; r < net.wS[w + 1] - 1; r++) {
      const ax = X(lon[refs[r]]);
      const ay = Y(lat[refs[r]]);
      const dx = X(lon[refs[r + 1]]) - ax;
      const dy = Y(lat[refs[r + 1]]) - ay;
      const len = Math.hypot(dx, dy);
      if (!len || !pick(t, len, dx, dy)) continue;
      const n = Math.max(1, Math.ceil(len / 40));
      for (let s = 0; s < n; s++) {
        const i = Math.floor((ax + (dx * (s + 0.5)) / n) / CELL);
        const j = Math.floor((ay + (dy * (s + 0.5)) / n) / CELL);
        if (i >= 0 && j >= 0 && i < N && j < N) sum[j * N + i] += len / n;
      }
    }
  }
  return sum;
}

/** Miles of road per square mile around each square. */
function density(sum, window) {
  const h = Math.floor(window / CELL / 2);
  const mean = (get, set) => {
    for (let a = 0; a < N; a++) {
      let run = 0;
      for (let b = 0; b < h; b++) run += get(a, b);
      for (let b = 0; b < N; b++) {
        if (b + h < N) run += get(a, b + h);
        if (b - h - 1 >= 0) run -= get(a, b - h - 1);
        set(a, b, run);
      }
    }
  };
  const mid = new Float32Array(N * N);
  const out = new Float32Array(N * N);
  mean((j, i) => sum[j * N + i], (j, i, v) => (mid[j * N + i] = v));
  const scale = MI / ((2 * h + 1) * CELL) ** 2;
  mean((i, j) => mid[j * N + i], (i, j, v) => (out[j * N + i] = v * scale));
  return out;
}

const isStreet = (t) => /^(residential|living_street|service)$/.test(t.highway) || !!t.service;
/* The roads traced along the railroad are just as straight, but no one lives on them. */
const isGrid = (t, len, dx, dy) => isStreet(t) || (t.src !== 'traced' && len >= 80 && Math.min(Math.abs(dx), Math.abs(dy)) <= len * 0.07);

/** Wear away narrow necks and slivers, then grow back what is left. A square brush keeps square corners. */
function open(on, times) {
  let a = on;
  for (const all of [1, 0]) {
    /* a square brush is a row brush followed by a column brush */
    for (const [step, first, last] of [[1, (c) => c % N === 0, (c) => c % N === N - 1], [N, (c) => c < N, (c) => c >= N * (N - 1)]]) {
      for (let t = 0; t < times; t++) {
        const b = new Uint8Array(N * N);
        for (let c = 0; c < b.length; c++) {
          const l = first(c) ? 0 : a[c - step];
          const r = last(c) ? 0 : a[c + step];
          b[c] = all ? a[c] & l & r : a[c] | l | r;
        }
        a = b;
      }
    }
  }
  return a;
}

/** Number each connected patch of squares, dropping the small ones. */
function patches(on) {
  const id = new Int32Array(N * N);
  let next = 0;
  for (let s = 0; s < on.length; s++) {
    if (!on[s] || id[s]) continue;
    const list = [s];
    id[s] = ++next;
    for (let q = 0; q < list.length; q++) {
      const c = list[q];
      const i = c % N;
      for (const n of [i > 0 ? c - 1 : -1, i < N - 1 ? c + 1 : -1, c - N, c + N]) {
        if (n >= 0 && n < on.length && on[n] && !id[n]) {
          id[n] = next;
          list.push(n);
        }
      }
    }
    if (list.length * CELL * CELL < LEAST * 0.985) for (const c of list) id[c] = -1;
  }
  return id;
}

/** Outlines of each patch, as rings of grid corners with the patch on the left. */
function outlines(id) {
  const from = new Map(); // corner -> edges leaving it
  const at = (i, j) => (i >= 0 && j >= 0 && i < N && j < N ? id[j * N + i] : 0);
  const edge = (p, ax, ay, bx, by) => {
    const k = ay * (N + 1) + ax;
    const e = { p, ax, ay, bx, by, done: false };
    if (from.has(k)) from.get(k).push(e);
    else from.set(k, [e]);
  };
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const p = id[j * N + i];
      if (p <= 0) continue;
      if (at(i, j - 1) !== p) edge(p, i, j, i + 1, j);
      if (at(i + 1, j) !== p) edge(p, i + 1, j, i + 1, j + 1);
      if (at(i, j + 1) !== p) edge(p, i + 1, j + 1, i, j + 1);
      if (at(i - 1, j) !== p) edge(p, i, j + 1, i, j);
    }
  }
  const rings = new Map();
  for (const list of from.values()) {
    for (const first of list) {
      if (first.done) continue;
      const ring = [];
      let e = first;
      while (!e.done) {
        e.done = true;
        ring.push([e.ax * CELL, e.ay * CELL]);
        const out = from.get(e.by * (N + 1) + e.bx).filter((x) => !x.done && x.p === e.p);
        if (!out.length) break;
        /* where two corners touch, turn left: that keeps to the same square */
        const dx = e.bx - e.ax;
        const dy = e.by - e.ay;
        e = out.find((x) => x.bx - x.ax === -dy && x.by - x.ay === dx) || out[0];
      }
      if (!rings.has(first.p)) rings.set(first.p, []);
      rings.get(first.p).push(ring);
    }
  }
  return [...rings.values()];
}

const area = (r) => r.reduce((s, [x, y], i) => s + x * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * y, 0) / 2;

/** Turn the staircase of grid corners back into straight property lines. */
function straighten(ring, tol) {
  const far = (a, b) => {
    let best = -1;
    let d = tol;
    const [ax, ay] = ring[a];
    const [bx, by] = ring[b % ring.length];
    const l = Math.hypot(bx - ax, by - ay);
    for (let i = a + 1; i < b; i++) {
      const [x, y] = ring[i];
      const t = l ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / (l * l))) : 0;
      const q = Math.hypot(x - ax - (bx - ax) * t, y - ay - (by - ay) * t);
      if (q > d) {
        d = q;
        best = i;
      }
    }
    return best;
  };
  let start = 0;
  for (let i = 1; i < ring.length; i++) if (ring[i][0] + ring[i][1] < ring[start][0] + ring[start][1]) start = i;
  ring = [...ring.slice(start), ...ring.slice(0, start)];
  let mid = 0;
  for (let i = 1; i < ring.length; i++) if (Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]) > Math.hypot(ring[mid][0] - ring[0][0], ring[mid][1] - ring[0][1])) mid = i;
  const keep = new Set([0, mid]);
  const todo = [[0, mid], [mid, ring.length]];
  while (todo.length) {
    const [a, b] = todo.pop();
    const m = far(a, b);
    if (m < 0) continue;
    keep.add(m);
    todo.push([a, m], [m, b]);
  }
  return [...keep].sort((a, b) => a - b).map((i) => ring[i]);
}

/** Adds the tracts to a land file, as areas of their own. */
export function markTracts(pack, net) {
  const land = new Land({ ...pack, polys: pack.polys.filter((p) => p[0] !== 'open') });
  const on = privateCells(land);
  const town = density(roadCells(net, isStreet), STREETS.window);
  for (let c = 0; c < on.length; c++) if (on[c] && town[c] >= STREETS.most) on[c] = 0;
  const grid = density(roadCells(net, isGrid), GRID.window);
  for (let c = 0; c < on.length; c++) if (on[c] && grid[c] >= GRID.most) on[c] = 0;

  /* real property corners, to snap to */
  const corners = new Map();
  for (const p of land.polys) {
    if (p.owner !== 'private') continue;
    for (const r of p.rings) for (let i = 0; i < r.length; i += 2) {
      const x = X(r[i]);
      const y = Y(r[i + 1]);
      const k = `${Math.floor(x / 120)},${Math.floor(y / 120)}`;
      if (corners.has(k)) corners.get(k).push([x, y]);
      else corners.set(k, [[x, y]]);
    }
  }
  const snap = ([x, y]) => {
    let best = null;
    let d = CELL * 1.6;
    const a = Math.floor(x / 120);
    const b = Math.floor(y / 120);
    for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (const c of corners.get(`${i},${j}`) || []) {
      const q = Math.hypot(c[0] - x, c[1] - y);
      if (q < d) {
        d = q;
        best = c;
      }
    }
    return best || [x, y];
  };

  const polys = [];
  for (const rings of outlines(patches(open(on, 3)))) {
    const big = rings.map((r) => [area(r), r]).filter(([a]) => a > 0 || a < -160000).sort((a, b) => b[0] - a[0]); // forget holes under 40 acres
    const row = [];
    for (const [, r] of big) {
      const pts = straighten(r, CELL * 1.2).map(snap).filter((q, i, all) => !i || q[0] !== all[i - 1][0] || q[1] !== all[i - 1][1]);
      if (pts.length < 3) continue;
      const out = [];
      let px = 0;
      let py = 0;
      for (const [i, [x, y]] of [...pts, pts[0]].entries()) {
        const a = Math.round((HOME.lon + (x - HALF) / KX) * 1e5);
        const b = Math.round((HOME.lat + (y - HALF) / KY) * 1e5);
        out.push(i ? a - px : a, i ? b - py : b);
        px = a;
        py = b;
      }
      row.push(out);
    }
    if (row.length) polys.push(['open', '', row]);
  }
  return { ...pack, polys: [...pack.polys.filter((p) => p[0] !== 'open'), ...polys], tracts: true };
}
