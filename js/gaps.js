/*
 * Fills gaps in OpenStreetMap with roads from BLM's route inventory and from traced satellite
 * images, joined to the trails already there so that routes can use them. Pure logic, like the
 * engine: no DOM and no network.
 *
 *   fillGaps   OpenStreetMap elements + official lines  ->  one set of elements
 *   blmTags    a BLM route record  ->  OpenStreetMap-style tags
 */
import { HOME, isRoad, classify } from './engine.js';

const RAD = Math.PI / 180;
const KY = 111195.08;
const KX = KY * Math.cos(HOME.lat * RAD);
const X = (lon) => (lon - HOME.lon) * KX;
const Y = (lat) => (lat - HOME.lat) * KY;
const toXY = ([lon, lat]) => [X(lon), Y(lat)];

const SAME = 32; // metres: a recorded line this close to a road, heading the same way, is that road
const SEEN = 14; // the same for a traced one, where two roads side by side can be told apart
const ANGLE = 35 * RAD;
const REACH = 35; // how far the end of a road may be from the one it meets
const TOUCH = 12;
const SCRAP = 120; // shorter than this on its own isn't worth drawing, unless someone traced it on purpose
const STEP = 12;

/** Smallest angle between two undirected lines. */
function between(a, b) {
  const d = Math.abs(a - b) % Math.PI;
  return Math.min(d, Math.PI - d);
}
function project(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  const x = ax + dx * t;
  const y = ay + dy * t;
  return { t, x, y, d: Math.hypot(px - x, py - y) };
}
/** Where two segments cross, as fractions of each, or null. */
function crossing(ax, ay, bx, by, cx, cy, dx, dy) {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = dx - cx;
  const sy = dy - cy;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((cx - ax) * sy - (cy - ay) * sx) / den;
  const u = ((cx - ax) * ry - (cy - ay) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { t, u } : null;
}

/** Line segments in a grid, for quick "what is near here?" questions. */
class Segments {
  constructor(cell = 120) {
    this.cell = cell;
    this.grid = new Map();
    this.list = [];
    this.stamp = [];
    this.tick = 0;
  }
  add(ax, ay, bx, by, way = null, i = 0) {
    const n = this.list.length;
    this.list.push({ ax, ay, bx, by, way, i, dir: Math.atan2(by - ay, bx - ax) });
    this.stamp.push(0);
    const c = this.cell;
    const [x0, y0, x1, y1] = ax <= bx ? [ax, ay, bx, by] : [bx, by, ax, ay];
    for (let gx = Math.floor(x0 / c); gx <= Math.floor(x1 / c); gx++) {
      const at = (x) => (x1 > x0 ? y0 + ((y1 - y0) * (Math.min(x1, Math.max(x0, x)) - x0)) / (x1 - x0) : null);
      const p = at(gx * c) ?? y0;
      const q = at((gx + 1) * c) ?? y1;
      for (let gy = Math.floor(Math.min(p, q) / c); gy <= Math.floor(Math.max(p, q) / c); gy++) {
        const k = gx * 100003 + gy;
        const cell = this.grid.get(k);
        if (cell) cell.push(n);
        else this.grid.set(k, [n]);
      }
    }
  }
  addLine(xy, way = null) {
    for (let i = 1; i < xy.length; i++) this.add(xy[i - 1][0], xy[i - 1][1], xy[i][0], xy[i][1], way, i - 1);
  }
  /** Calls fn once for every segment that may lie within r of a box. */
  each(x0, y0, x1, y1, r, fn) {
    const c = this.cell;
    const tick = ++this.tick;
    for (let gx = Math.floor((x0 - r) / c); gx <= Math.floor((x1 + r) / c); gx++) {
      for (let gy = Math.floor((y0 - r) / c); gy <= Math.floor((y1 + r) / c); gy++) {
        for (const n of this.grid.get(gx * 100003 + gy) || []) {
          if (this.stamp[n] === tick) continue;
          this.stamp[n] = tick;
          fn(this.list[n]);
        }
      }
    }
  }
  /** Where the straight line from a to b crosses any of these, as fractions of it. */
  hits(ax, ay, bx, by) {
    const out = [];
    this.each(Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by), 0, (s) => {
      const c = crossing(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by);
      if (c) out.push(c.t);
    });
    return out;
  }
  crosses(ax, ay, bx, by) {
    return this.hits(ax, ay, bx, by).length > 0;
  }
  /** Is anything here within r of a point? */
  within(x, y, r) {
    let hit = false;
    this.each(x, y, x, y, r, (s) => {
      if (!hit && project(x, y, s.ax, s.ay, s.bx, s.by).d <= r) hit = true;
    });
    return hit;
  }
}

/** A line without its first `a` and last `b` metres, or null if that leaves next to nothing. */
function trim(xy, a, b) {
  let len = 0;
  for (let i = 1; i < xy.length; i++) len += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
  if (len < a + b + STEP) return null;
  const out = [];
  let m = 0;
  for (let i = 1; i < xy.length; i++) {
    const [px, py] = xy[i - 1];
    const [qx, qy] = xy[i];
    const d = Math.hypot(qx - px, qy - py);
    if (!d) continue;
    const from = Math.max(0, (a - m) / d);
    const to = Math.min(1, (len - b - m) / d);
    if (from < 1 && to > 0 && from < to) {
      if (!out.length) out.push([px + (qx - px) * from, py + (qy - py) * from]);
      out.push([px + (qx - px) * to, py + (qy - py) * to]);
    }
    m += d;
  }
  return out;
}

/** Points along a line: every corner, and no more than STEP metres apart. */
function walk(xy) {
  const out = [];
  let m = 0;
  for (let i = 1; i < xy.length; i++) {
    const [ax, ay] = xy[i - 1];
    const [bx, by] = xy[i];
    const len = Math.hypot(bx - ax, by - ay);
    if (!len) continue;
    const dir = Math.atan2(by - ay, bx - ax);
    const n = Math.ceil(len / STEP);
    for (let k = out.length ? 1 : 0; k <= n; k++) out.push({ x: ax + ((bx - ax) * k) / n, y: ay + ((by - ay) * k) / n, m: m + (len * k) / n, dir });
    m += len;
  }
  return out;
}

/** Drop points that don't change the shape by more than `tol` metres. */
export function simplify(pts, tol = 2) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const { d } = project(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1]);
      if (d > far) {
        far = d;
        at = i;
      }
    }
    if (far > tol) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/* No junctions with these: you pass over or under them. */
const APART = (t) => /^motorway/.test(t.highway) || (t.bridge && t.bridge !== 'no') || (t.tunnel && t.tunnel !== 'no') || (t.layer && t.layer !== '0');

/**
 * elements: OpenStreetMap ways (with nodes and geometry) and nodes, as Overpass sends them.
 * lines:    [{ src, tags, c: [[lon, lat], ...] }], most trusted first.
 * rail:     railroad tracks as [[lon, lat], ...] lines. Nothing is joined across them.
 * passes:   where a road can get across: crossings as single points, railroad bridges as lines.
 *           Records cross the tracks nowhere else; roads traced from images are taken as seen.
 * gates:    [[lon, lat], ...] gates known to stand on a mapped road.
 */
export function fillGaps(elements, lines, { rail = [], passes = [], gates = [] } = {}) {
  const rails = new Segments();
  for (const l of rail) rails.addLine(l.map(toXY));
  const across = new Segments();
  for (const l of passes) {
    const xy = l.map(toXY);
    across.addLine(xy.length > 1 ? xy : [xy[0], xy[0]]);
  }

  /* what is on the map already */
  const segs = new Segments();
  const ways = new Map();
  let fresh = 0; // ids for new nodes and ways count down from zero, OpenStreetMap's count up
  const register = (el, xy) => {
    const w = { el, xy, ids: el.nodes, cuts: [], apart: APART(el.tags), head: null, tail: null };
    ways.set(el.id, w);
    segs.addLine(xy, w);
    return w;
  };
  for (const el of elements) {
    if (!isRoad(el) || ways.has(el.id) || el.geometry.length < 2 || el.geometry.some((g) => !g)) continue;
    const { k } = classify(el.tags);
    if (k !== 'foot' && k !== 'aisle' && k !== 'race') register(el, el.geometry.map((g) => [X(g.lon), Y(g.lat)]));
  }

  /** The pieces of a recorded line, cut wherever it strays across the tracks. */
  const cut = (l) => {
    const xy = l.c.map(toXY);
    if (l.src === 'traced' || !rail.length) return [{ l, xy }];
    const out = [];
    let piece = [xy[0]];
    for (let i = 1; i < xy.length; i++) {
      const [ax, ay] = xy[i - 1];
      const [bx, by] = xy[i];
      for (const t of rails.hits(ax, ay, bx, by).sort((a, b) => a - b)) {
        const x = ax + (bx - ax) * t;
        const y = ay + (by - ay) * t;
        if (across.within(x, y, 60)) continue;
        piece.push([x, y]);
        out.push(piece);
        piece = [[x, y]];
      }
      piece.push(xy[i]);
    }
    out.push(piece);
    if (out.length === 1) return [{ l, xy }];
    /* stop each piece short of the rails, and forget slivers between them */
    return out.map((p, i) => ({ l, xy: trim(p, i ? 12 : 0, i < out.length - 1 ? 12 : 0) })).filter((p) => p.xy);
  };

  /** A node on a way at a point along one of its segments: an existing one if it is close by. */
  const join = (w, i, t) => {
    const [a, b] = [w.xy[i], w.xy[i + 1]];
    const x = a[0] + (b[0] - a[0]) * t;
    const y = a[1] + (b[1] - a[1]) * t;
    let best = null;
    const offer = (id, px, py) => {
      const d = Math.hypot(px - x, py - y);
      if (d <= 6 && (!best || d < best.d)) best = { id, x: px, y: py, d };
    };
    offer(w.ids[i], a[0], a[1]);
    offer(w.ids[i + 1], b[0], b[1]);
    for (const c of w.cuts) offer(c.id, c.x, c.y);
    if (!best) {
      best = { id: --fresh, x, y };
      w.cuts.push({ i, t, ...best });
    }
    return { id: best.id, x: best.x, y: best.y, way: w };
  };

  /** Nearest road running alongside a point, if that makes it the same road. */
  const alongside = (index, p, reach = SAME) => {
    const by = new Map();
    index.each(p.x, p.y, p.x, p.y, reach, (s) => {
      if (between(s.dir, p.dir) > ANGLE) return;
      const q = project(p.x, p.y, s.ax, s.ay, s.bx, s.by);
      const old = by.get(s.way);
      if (q.d > reach || (old && q.d >= old.d)) return;
      /* past the end of a road is ahead of it, not beside it */
      by.set(s.way, { ...q, way: s.way, i: s.i, past: q.d > 0.5 && ((q.t === 0 && s.i === 0) || (q.t === 1 && s.last)) });
    });
    let best = null;
    for (const q of by.values()) if (!q.past && (!best || q.d < best.d) && !rails.crosses(p.x, p.y, q.x, q.y)) best = q;
    return best;
  };
  const markEnds = (index) => {
    /* the last segment of each line, so "past the end" can be told from "beside" */
    for (let n = 0; n < index.list.length; n++) index.list[n].last = n === index.list.length - 1 || index.list[n + 1].i === 0;
  };
  markEnds(segs);

  /** Nearest road of any heading. */
  const nearest = (x, y, reach, ok = () => true) => {
    let best = null;
    segs.each(x, y, x, y, reach, (s) => {
      if (s.way.apart || !ok(s.way)) return;
      const q = project(x, y, s.ax, s.ay, s.bx, s.by);
      if (q.d <= reach && (!best || q.d < best.d) && (q.d < 0.5 || !rails.crosses(x, y, q.x, q.y))) best = { ...q, way: s.way, i: s.i };
    });
    return best;
  };

  /* ends of official lines that meet, to within a few metres */
  const knots = new Map();
  const knot = (x, y) => {
    const gx = Math.round(x / 4);
    const gy = Math.round(y / 4);
    for (let a = gx - 1; a <= gx + 1; a++) for (let b = gy - 1; b <= gy + 1; b++) {
      const k = knots.get(`${a},${b}`);
      if (k && Math.hypot(k.x - x, k.y - y) <= 4) return k;
    }
    const k = { x, y, runs: 0, mapped: false, node: null };
    knots.set(`${gx},${gy}`, k);
    return k;
  };

  /* 1. which stretches of each official line are missing? */
  const runs = [];
  const mine = new Segments();
  const number = new Map(); // way -> route number -> metres alongside
  let seen = 0;
  for (const { l, xy } of lines.flatMap(cut)) {
    const p = walk(xy);
    if (p.length < 2) continue;
    const sharp = l.src === 'traced';
    const onto = p.map((q) => alongside(segs, q, sharp ? SEEN : SAME));
    p.forEach((q, i) => {
      if (!onto[i] || !l.tags.ref) return;
      const w = onto[i].way;
      if (!number.has(w)) number.set(w, new Map());
      const m = number.get(w);
      m.set(l, (m.get(l) || 0) + (i ? q.m - p[i - 1].m : 0));
    });
    const has = onto.map((o, i) => !!(o || alongside(mine, p[i], sharp ? SEEN : SAME)));
    /* a road that only brushes past another for a moment is still its own road */
    for (let i = 0; i < p.length; i++) {
      if (!has[i]) continue;
      let j = i;
      while (j + 1 < p.length && has[j + 1]) j++;
      if (i > 0 && j < p.length - 1 && p[j].m - p[i].m < 40) has.fill(false, i, j + 1);
      i = j;
    }
    const first = knot(p[0].x, p[0].y);
    const last = knot(p[p.length - 1].x, p[p.length - 1].y);
    if (onto[0]) first.mapped = true;
    if (onto[p.length - 1]) last.mapped = true;
    for (let i = 0; i < p.length; i++) {
      if (has[i]) continue;
      let j = i;
      while (j + 1 < p.length && !has[j + 1]) j++;
      const run = { l, a: null, b: null, ka: null, kb: null, len: 0, pts: null };
      let s = i;
      let e = j;
      /* start where the two roads really part: walk back while they are still drawing closer */
      const back = (from, step) => {
        let k = from;
        while (onto[k + step] && onto[k].d > 3 && onto[k + step].d < onto[k].d - 0.05 && Math.abs(p[k + step].m - p[from].m) < 250) k += step;
        return k;
      };
      /* where it meets another official road instead, they get a junction of their own */
      const meet = (k) => {
        if (k === 0) return first;
        if (k === p.length - 1) return last;
        const n = knot(p[k].x, p[k].y);
        n.mapped = true;
        return n;
      };
      if (i > 0 && onto[i - 1]) run.a = onto[(s = back(i - 1, -1))];
      else run.ka = meet((s = Math.max(0, i - 1)));
      if (j < p.length - 1 && onto[j + 1]) run.b = onto[(e = back(j + 1, 1))];
      else run.kb = meet((e = Math.min(p.length - 1, j + 1)));
      run.len = p[e].m - p[s].m;
      run.pts = p.slice(s, e + 1).map((q) => [q.x, q.y]);
      /* parts from a mapped road and comes back without ever getting far from it: just loose drawing */
      const loose = (reach) => p.slice(i, j + 1).every((q) => nearest(q.x, q.y, reach));
      if (run.a && run.b && (sharp ? loose(p[j].m - p[i].m < SCRAP ? 20 : SEEN) : run.len < SCRAP || loose(45))) {
        i = j;
        continue;
      }
      /* a short link or a dip through a wash that was traced was seen to be there */
      run.sure = sharp && ((run.a && run.b) || (i === 0 && j === p.length - 1));
      for (const k of [run.ka, run.kb]) if (k) k.runs++;
      runs.push(run);
      mine.addLine(run.pts, run);
      i = j;
    }
    for (; seen < mine.list.length; seen++) mine.list[seen].last = seen === mine.list.length - 1 || mine.list[seen + 1].i === 0;
  }

  /* 2. drop scraps: pieces that, with everything they connect to, still come to next to nothing */
  const group = new Map();
  const find = (k) => {
    let r = k;
    while (group.has(r)) r = group.get(r);
    return r;
  };
  for (const r of runs) {
    r.g = r.ka || r.kb || {};
    if (r.ka && r.kb) {
      const [a, b] = [find(r.ka), find(r.kb)];
      if (a !== b) group.set(a, b);
    }
  }
  const total = new Map();
  for (const r of runs) total.set(find(r.g), (total.get(find(r.g)) || 0) + r.len);
  const kept = runs.filter((r) => r.sure || total.get(find(r.g)) >= SCRAP);

  /* 3. add what is left, sharing nodes wherever roads meet */
  let metres = 0;
  const made = [];
  for (const r of kept) {
    const end = (own, k, [x, y]) => {
      if (own) return [join(own.way, own.i, own.t)];
      if (k.node) return [k.node];
      /* where several official roads meet, only something right there counts as part of the junction */
      const hit = nearest(k.x, k.y, k.runs > 1 && !k.mapped ? TOUCH : REACH);
      if (hit && (k.runs > 1 || hit.d < 1)) return [(k.node = join(hit.way, hit.i, hit.t))];
      k.node = { id: --fresh, x, y };
      return hit ? [join(hit.way, hit.i, hit.t), k.node] : [k.node];
    };
    const a = end(r.a, r.ka, r.pts[0]);
    const b = end(r.b, r.kb, r.pts[r.pts.length - 1]);
    const mid = simplify([[a[a.length - 1].x, a[a.length - 1].y], ...r.pts.slice(1, -1), [b[b.length - 1].x, b[b.length - 1].y]]).slice(1, -1).map(([x, y]) => ({ id: --fresh, x, y }));
    const line = [...a, ...mid, ...b.reverse()].filter((q, i, all) => !i || q.id !== all[i - 1].id);
    if (line.length < 2) continue;

    /* shared nodes where it crosses something */
    const out = [line[0]];
    for (let i = 1; i < line.length; i++) {
      const p = line[i - 1];
      const q = line[i];
      const hits = [];
      segs.each(Math.min(p.x, q.x), Math.min(p.y, q.y), Math.max(p.x, q.x), Math.max(p.y, q.y), 0, (s) => {
        if (s.way.apart || p.way === s.way || q.way === s.way) return;
        const c = crossing(p.x, p.y, q.x, q.y, s.ax, s.ay, s.bx, s.by);
        if (c) hits.push({ t: c.t, u: c.u, s });
      });
      hits.sort((c, d) => c.t - d.t);
      for (const c of hits) {
        const n = join(c.s.way, c.s.i, c.u);
        if (!out.some((o) => o.id === n.id) && n.id !== q.id) out.push(n);
      }
      out.push(q);
    }
    const el = {
      type: 'way',
      id: --fresh,
      src: r.l.src,
      tags: { ...r.l.tags },
      nodes: out.map((n) => n.id),
      geometry: out.map((n) => ({ lon: HOME.lon + n.x / KX, lat: HOME.lat + n.y / KY }))
    };
    const n0 = segs.list.length;
    made.push(register(el, out.map((n) => [n.x, n.y])));
    for (let n = n0; n < segs.list.length; n++) segs.list[n].last = n === segs.list.length - 1;
    for (let i = 1; i < out.length; i++) metres += Math.hypot(out[i].x - out[i - 1].x, out[i].y - out[i - 1].y);
  }

  /* 4. trails that used to stop just short of a road nobody had mapped */
  const uses = new Map();
  for (const w of ways.values()) for (const n of new Set([...w.ids, ...w.cuts.map((c) => c.id)])) uses.set(n, (uses.get(n) || 0) + 1);
  if (made.length) {
    for (const w of [...ways.values()]) {
      if (w.apart || w.ids[0] === w.ids[w.ids.length - 1]) continue;
      for (const side of ['head', 'tail']) {
        const i = side === 'head' ? 0 : w.ids.length - 1;
        if (uses.get(w.ids[i]) > 1) continue;
        const [x, y] = w.xy[i];
        const hit = nearest(x, y, 25, (o) => o !== w && (o.el.src || w.el.src));
        if (!hit) continue;
        const n = join(hit.way, hit.i, hit.t);
        if (n.id === w.ids[i]) continue;
        w[side] = n;
        uses.set(w.ids[i], 2);
      }
    }
  }

  /* 5. gates */
  const posts = [];
  for (const g of gates) {
    const [x, y] = toXY(g);
    const hit = nearest(x, y, 15);
    if (hit) posts.push({ type: 'node', id: join(hit.way, hit.i, hit.t).id, lon: g[0], lat: g[1], tags: { barrier: 'gate' } });
  }

  /* 6. put it all back together, leaving everything else exactly as it was */
  const geo = (n) => ({ lon: HOME.lon + n.x / KX, lat: HOME.lat + n.y / KY });
  let numbered = 0;
  const finish = (w) => {
    let { el } = w;
    if (w.cuts.length || w.head || w.tail) {
      const cuts = w.cuts.slice().sort((a, b) => a.i - b.i || a.t - b.t);
      const nodes = [];
      const geometry = [];
      const put = (id, g) => {
        nodes.push(id);
        geometry.push(g);
      };
      if (w.head) put(w.head.id, geo(w.head));
      let c = 0;
      el.nodes.forEach((id, i) => {
        put(id, el.geometry[i]);
        for (; c < cuts.length && cuts[c].i === i; c++) put(cuts[c].id, geo(cuts[c]));
      });
      if (w.tail) put(w.tail.id, geo(w.tail));
      el = { ...el, nodes, geometry };
    }
    const tags = !el.src && numberFor(w, number.get(w));
    if (tags) {
      numbered++;
      el = { ...el, tags };
    }
    return el;
  };
  const done = new Set();
  const all = [];
  for (const el of elements) {
    if (el.type !== 'way') all.push(el);
    else if (!done.has(el.id)) {
      done.add(el.id);
      const w = ways.get(el.id);
      all.push(w ? finish(w) : el);
    }
  }
  for (const w of made) all.push(finish(w));
  all.push(...posts);
  return { elements: all, added: made.length, metres, numbered };
}

/** A nameless trail that follows an official route for most of its length gets that route's number. */
function numberFor(w, by) {
  const t = w.el.tags;
  if (!by || t.name || t.ref) return null;
  let len = 0;
  for (let i = 1; i < w.xy.length; i++) len += Math.hypot(w.xy[i][0] - w.xy[i - 1][0], w.xy[i][1] - w.xy[i - 1][1]);
  const refs = new Map();
  for (const [l, m] of by) refs.set(l.tags.ref, (refs.get(l.tags.ref) || 0) + m);
  const [ref, m] = [...refs].sort((a, b) => b[1] - a[1])[0];
  return m >= Math.max(60, len * 0.8) ? { ...t, ref } : null;
}

/* ------------------------------------------------------------ official records */

const CODE = /^[A-Z]{0,3}-?\d+[A-Z]{0,2}$/;
const SURFACE = { natural: 'ground', 'natural improved': 'compacted', aggregate: 'gravel', 'solid surface': 'asphalt' };
const proper = (s) => (/[a-z]/.test(s) ? s : s.toLowerCase().replace(/(^|[\s/-])([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/\s(To|Of|And|The)\b/g, (x) => x.toLowerCase()));

/** Tags for a route in BLM's inventory, or null if it isn't open to motor vehicles. */
export function blmTags(p) {
  if (!/^(open|limited)$/i.test(p.PLAN_OHV_ROUTE_DSGNTN || '')) return null;
  const mode = p.PLAN_ALLOW_MODE_TRNSPRT || '';
  const t = {};
  const surface = SURFACE[(p.OBSRVE_SRFCE_TYPE || '').toLowerCase()];
  if (mode === 'MTC_ONLY') {
    t.highway = 'path';
    t.motorcycle = 'designated';
  } else if (/ - road$/i.test(p.PLAN_ASSET_CLASS || '')) {
    t.highway = 'unclassified';
    t.surface = 'unpaved';
  } else t.highway = 'track';
  if (surface) t.surface = surface;
  if (mode === 'STRT_LGL_VEH') {
    t.motorcar = 'yes';
    t.ohv = 'no';
  } else if (mode && mode !== 'MTC_ONLY' && mode !== 'UNK') t.motor_vehicle = 'yes';
  if (mode === 'TECH_HI_CLEAR_VEH_ONLY') t.smoothness = 'very_bad';
  for (const raw of [p.ROUTE_PRMRY_NM, p.ROUTE_SCNDRY_SPCL_DSGNTN_NM]) {
    const s = (raw || '').trim();
    if (!s || /^(un(known|named)|none|n\/?a|null|tbd)$/i.test(s)) continue;
    if (CODE.test(s.toUpperCase())) t.ref ||= `BLM ${s.toUpperCase()}`;
    else t.name ||= proper(s);
  }
  return t;
}
