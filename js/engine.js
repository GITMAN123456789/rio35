/*
 * Rio 35 trail engine.
 * Pure logic: no DOM and no network, so it runs the same in Safari, in Node tests
 * and in the data build script.
 *
 *   packOSM / packLand   raw OpenStreetMap + land records  ->  compact region file
 *   Network              region file -> graph, snapping, routing, turn tree, cues
 *   Land                 region file -> "whose land is this point on?"
 *   toGPX and friends    export helpers
 */

export const HOME = { name: 'Rio Buena Vista', lon: -114.59856, lat: 34.8445 };
export const RADIUS_MI = 35;
export const MI = 1609.344;
export const FT = 0.3048;
export const RADIUS_M = RADIUS_MI * MI;

/* ------------------------------------------------------------------ geometry */

const RAD = Math.PI / 180;
const EARTH = 6371008.8;

export function dist(lon1, lat1, lon2, lat2) {
  const p1 = lat1 * RAD;
  const p2 = lat2 * RAD;
  const a = Math.sin((p2 - p1) / 2);
  const b = Math.sin(((lon2 - lon1) * RAD) / 2);
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(a * a + Math.cos(p1) * Math.cos(p2) * b * b)));
}

export function bearing(lon1, lat1, lon2, lat2) {
  const p1 = lat1 * RAD;
  const p2 = lat2 * RAD;
  const dl = (lon2 - lon1) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Signed turn from one heading to another: -180..180, right is positive. */
export const turn = (from, to) => ((to - from + 540) % 360) - 180;

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
export const compass = (deg) => COMPASS[Math.round(deg / 45) % 8];

export function lineLength(coords) {
  let sum = 0;
  for (let i = 1; i < coords.length; i++) {
    sum += dist(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
  }
  return sum;
}

/** Point at a distance along a line, clamped to its ends. */
export function pointAlong(coords, metres) {
  let left = Math.max(0, metres);
  for (let i = 1; i < coords.length; i++) {
    const [ax, ay] = coords[i - 1];
    const [bx, by] = coords[i];
    const d = dist(ax, ay, bx, by);
    if (d >= left && d > 0) {
      const t = left / d;
      return { lon: ax + (bx - ax) * t, lat: ay + (by - ay) * t, i: i - 1, heading: bearing(ax, ay, bx, by) };
    }
    left -= d;
  }
  const n = coords.length;
  const a = coords[Math.max(0, n - 2)];
  const b = coords[n - 1];
  return { lon: b[0], lat: b[1], i: Math.max(0, n - 2), heading: n > 1 ? bearing(a[0], a[1], b[0], b[1]) : 0 };
}

/** Closest point on segment a-b to p, in local metres. Returns t (0..1) and distance. */
function onSegment(px, py, ax, ay, bx, by) {
  const kx = EARTH * RAD * Math.cos(py * RAD);
  const ky = EARTH * RAD;
  const dx = (bx - ax) * kx;
  const dy = (by - ay) * ky;
  const qx = (px - ax) * kx;
  const qy = (py - ay) * ky;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.min(1, Math.max(0, (qx * dx + qy * dy) / len2)) : 0;
  return { t, d: Math.hypot(qx - dx * t, qy - dy * t) };
}

/** Closest point on a whole line: distance off it, and distance along it. */
export function nearestOnLine(coords, lon, lat, fromIndex = 0, toIndex = coords.length - 1) {
  let best = { d: Infinity, along: 0, i: fromIndex, lon, lat };
  let along = 0;
  for (let i = 1; i <= toIndex; i++) {
    const [ax, ay] = coords[i - 1];
    const [bx, by] = coords[i];
    const len = dist(ax, ay, bx, by);
    if (i > fromIndex) {
      const s = onSegment(lon, lat, ax, ay, bx, by);
      if (s.d < best.d) {
        best = { d: s.d, along: along + len * s.t, i: i - 1, lon: ax + (bx - ax) * s.t, lat: ay + (by - ay) * s.t };
      }
    }
    along += len;
  }
  return best;
}

/** Evenly spaced points for the elevation profile. */
export function sampleLine(coords, count) {
  const total = lineLength(coords);
  const out = [];
  if (coords.length < 2 || !total) return out;
  const step = total / (count - 1);
  let i = 1;
  let base = 0;
  let seg = dist(coords[0][0], coords[0][1], coords[1][0], coords[1][1]);
  for (let k = 0; k < count; k++) {
    const want = Math.min(total, k * step);
    while (i < coords.length - 1 && base + seg < want) {
      base += seg;
      i++;
      seg = dist(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    const t = seg ? Math.min(1, Math.max(0, (want - base) / seg)) : 0;
    const [ax, ay] = coords[i - 1];
    const [bx, by] = coords[i];
    out.push({ m: want, lon: ax + (bx - ax) * t, lat: ay + (by - ay) * t });
  }
  return out;
}

/** Climb and descent with a dead band, so elevation noise doesn't count as climbing. */
export function climb(eles, band = 4) {
  let up = 0;
  let down = 0;
  let ref = null;
  let min = Infinity;
  let max = -Infinity;
  for (const e of eles) {
    if (e == null || Number.isNaN(e)) continue;
    min = Math.min(min, e);
    max = Math.max(max, e);
    if (ref == null) ref = e;
    else if (e - ref >= band) {
      up += e - ref;
      ref = e;
    } else if (ref - e >= band) {
      down += ref - e;
      ref = e;
    }
  }
  return min === Infinity ? null : { up, down, min, max };
}

/** Ring of points around the centre, for the 35-mile boundary. */
export function circle(lon, lat, metres, n = 180) {
  const out = [];
  const d = metres / EARTH;
  const p1 = lat * RAD;
  for (let i = 0; i <= n; i++) {
    const b = ((i % n) / n) * 2 * Math.PI;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
    const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    out.push([l2 / RAD, p2 / RAD]);
  }
  return out;
}

export function regionBox(pad = 0) {
  const dLat = (RADIUS_M + pad) / (EARTH * RAD);
  const dLon = dLat / Math.cos(HOME.lat * RAD);
  return { w: HOME.lon - dLon, s: HOME.lat - dLat, e: HOME.lon + dLon, n: HOME.lat + dLat };
}

export const inRegion = (lon, lat, pad = 0) => dist(HOME.lon, HOME.lat, lon, lat) <= RADIUS_M + pad;

/** Sunset for a date and place (NOAA approximation, good to a couple of minutes). */
export function sunset(date, lat = HOME.lat, lon = HOME.lon) {
  const start = Date.UTC(date.getFullYear(), 0, 0);
  const today = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const day = Math.round((today - start) / 864e5);
  const g = ((2 * Math.PI) / 365) * (day - 1 + (18 - 12) / 24);
  const eq =
    229.18 *
    (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const dec =
    0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const cosH = Math.cos(90.833 * RAD) / (Math.cos(lat * RAD) * Math.cos(dec)) - Math.tan(lat * RAD) * Math.tan(dec);
  const ha = Math.acos(Math.min(1, Math.max(-1, cosH))) / RAD;
  const minutesUTC = 720 - 4 * (lon - ha) - eq;
  return new Date(today + minutesUTC * 60000);
}

/* ----------------------------------------------------------- what a road is */

export const KINDS = ['hwy', 'road', 'dirt', 'access', 'trail', 'single', 'foot', 'aisle', 'race'];
export const KIND = Object.fromEntries(KINDS.map((k, i) => [k, i]));
export const KIND_LABEL = {
  hwy: 'Highway',
  road: 'Paved or city road',
  dirt: 'Dirt road',
  access: 'Access road',
  trail: '4x4 trail',
  single: 'Single track',
  foot: 'Hiking or bike path',
  aisle: 'Parking lane',
  race: 'Race track'
};
const KIND_NOUN = {
  hwy: 'highway',
  road: 'road',
  dirt: 'dirt road',
  access: 'access road',
  trail: '4x4 trail',
  single: 'single track',
  foot: 'path',
  aisle: 'parking lane',
  race: 'race track'
};

const PAVED = new Set(['asphalt', 'paved', 'concrete', 'concrete:plates', 'concrete:lanes', 'chipseal', 'paving_stones', 'sett', 'metal', 'bricks']);

/** 1 paved, 2 unpaved, 0 not mapped. */
export function surfaceCode(t) {
  if (t.surface) return PAVED.has(t.surface) ? 1 : 2;
  if (t.tracktype) return t.tracktype === 'grade1' ? 0 : 2;
  if (/^(very_bad|horrible|very_horrible|impassable)$/.test(t.smoothness || '')) return 2;
  const h = t.highway || '';
  if (/^(motorway|trunk|primary|secondary)(_link)?$/.test(h)) return 1;
  if (h === 'track' || h === 'path' || h === 'bridleway') return 2;
  return 0;
}

const OK = new Set(['yes', 'designated', 'permissive', 'public', 'official', 'destination', 'delivery']);
const LIMITED = new Set(['private', 'permit', 'customers', 'residents', 'employees', 'military', 'agricultural', 'forestry', 'restricted', 'license']);

/** First access tag that says something: 1 open, 2 limited (with the reason), 0 closed, null silent. */
function access(t, keys) {
  for (const key of keys) {
    const raw = t[key];
    if (!raw) continue;
    const v = raw.split(';')[0].trim();
    if (OK.has(v)) return { code: 1 };
    if (LIMITED.has(v)) return { code: 2, why: v };
    if (v === 'no') return { code: 0 };
  }
  return null;
}

/** OSM widths: "2.5", "2.5 m", "50 in", `50"`, "6 ft", 6'8". Returns metres. */
export function parseWidth(s) {
  if (!s) return null;
  const ftin = /^\s*(\d+(?:\.\d+)?)\s*(?:'|ft|feet)\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in)?)?\s*$/i.exec(s);
  if (ftin) return parseFloat(ftin[1]) * FT + (ftin[2] ? parseFloat(ftin[2]) * 0.0254 : 0);
  const inch = /^\s*(\d+(?:\.\d+)?)\s*(?:"|''|in|inch|inches)\s*$/i.exec(s);
  if (inch) return parseFloat(inch[1]) * 0.0254;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:m|metres|meters)?\s*$/i.exec(s);
  return m ? parseFloat(m[1]) : null;
}

export const VEHICLES = {
  sxs: { label: 'Side-by-side', width: 1.63, range: 100 },
  truck: { label: 'Truck', width: 2.03, range: 300 },
  bike: { label: 'Dirt bike', width: 0.85, range: 70 }
};
export const VEH = ['sxs', 'truck', 'bike'];

const MOTOR = ['motor_vehicle', 'vehicle', 'access'];
const VEH_KEYS = {
  truck: ['motorcar', ...MOTOR],
  sxs: ['utv', 'side_by_side', 'ohv', 'atv', ...MOTOR],
  bike: ['motorcycle', 'ohv', ...MOTOR]
};

const FOOTLIKE = new Set(['footway', 'cycleway', 'steps', 'pedestrian', 'bridleway']);
const AISLE = new Set(['parking_aisle', 'drive-through', 'drive_through', 'nathan_lane']);

/**
 * Sorts one set of OSM tags into a kind, a surface and a permission per vehicle.
 * Permission: 0 closed, 1 open, 2 open but private/permit, 3 nobody has confirmed motorcycles.
 */
export function classify(t) {
  const h = t.highway;
  const su = surfaceCode(t);
  let k;
  if (/^(motorway|trunk|primary)(_link)?$/.test(h)) k = 'hwy';
  else if (/^(secondary|tertiary)(_link)?$/.test(h) || h === 'unclassified' || h === 'residential' || h === 'living_street' || h === 'road') {
    k = su === 2 ? 'dirt' : 'road';
  } else if (h === 'service') k = AISLE.has(t.service) ? 'aisle' : 'access';
  else if (h === 'track') k = su === 1 ? 'access' : 'trail';
  else if (h === 'path') k = 'single';
  else if (h === 'raceway') k = 'race';
  else k = 'foot';

  const narrow = k === 'single' || k === 'foot';
  const width = parseWidth(t['maxwidth:physical']) ?? parseWidth(t.maxwidth) ?? null;
  const pathWidth = parseWidth(t.width);
  const perm = {};
  const why = {};

  for (const v of VEH) {
    const a = access(t, VEH_KEYS[v]);
    let code = a ? a.code : 1;
    if (a && a.why) why[v] = a.why;

    if (k === 'race') code = 0;
    if (narrow) {
      // On a path the only thing that counts is a tag that names motor use outright.
      const explicit = access(t, v === 'bike' ? ['motorcycle', 'ohv', 'motor_vehicle'] : v === 'sxs' ? ['utv', 'side_by_side', 'ohv', 'motor_vehicle'] : ['motorcar', 'motor_vehicle']);
      if (v === 'bike') {
        if (explicit) code = explicit.code;
        else if (t['dirtbike:scale']) code = 1;
        else if (FOOTLIKE.has(h) || t.foot === 'designated' || t.bicycle === 'designated' || su === 1 || (a && a.code === 0)) code = 0;
        else code = 3;
      } else {
        code = explicit && explicit.code && pathWidth && pathWidth >= VEHICLES[v].width ? explicit.code : 0;
      }
    }
    if (width && width < VEHICLES[v].width) code = 0;
    if (t.smoothness === 'impassable' && v !== 'bike') code = 0;
    if ((/^motorway/.test(h) || t.motorroad === 'yes') && v !== 'truck') code = 0;
    perm[v] = code;
  }
  if (k === 'single' && perm.bike === 0 && perm.sxs === 0 && perm.truck === 0) k = 'foot';

  const reason = why.sxs || why.truck || why.bike || null;
  return { k, su, perm, reason };
}

/* ----------------------------------------------------------------- packing */

const KEEP = [
  'highway', 'name', 'ref', 'alt_name', 'name_1', 'surface', 'smoothness', 'tracktype', 'access', 'motor_vehicle', 'vehicle',
  'motorcycle', 'motorcar', 'atv', 'ohv', 'utv', 'side_by_side', '4wd_only', 'oneway', 'junction', 'maxspeed', 'service', 'width',
  'maxwidth', 'maxwidth:physical', 'bridge', 'tunnel', 'ford', 'foot', 'bicycle', 'dirtbike:scale', 'trail_visibility', 'motorroad', 'seasonal'
];
const DROP = new Set(['construction', 'proposed', 'abandoned', 'razed', 'platform', 'corridor', 'elevator', 'services', 'rest_area', 'bus_stop', 'emergency_bay', 'no']);
const SIDEWALK = new Set(['sidewalk', 'crossing', 'traffic_island', 'access_aisle', 'link']);

/** The Overpass query for one box. Shared by the app and the build script. */
export function trailQuery(box, timeout = 150) {
  const b = [box.s, box.w, box.n, box.e].map((v) => v.toFixed(5)).join(',');
  return (
    `[out:json][timeout:${timeout}][maxsize:536870912];` +
    `way["highway"]["area"!="yes"]["footway"!~"^(sidewalk|crossing|traffic_island|access_aisle)$"](${b})->.w;` +
    `.w out geom qt;node(w.w)["barrier"];out qt;rel(bw.w)["type"="restriction"];out body qt;`
  );
}

/** Railroad tracks and their crossings. */
export function railQuery(box, timeout = 120) {
  const b = [box.s, box.w, box.n, box.e].map((v) => v.toFixed(5)).join(',');
  return `[out:json][timeout:${timeout}];way["railway"="rail"](${b});out tags geom qt;node["railway"~"^(level_crossing|crossing)$"](${b});out qt;`;
}

export function placeQuery(box, timeout = 120) {
  const b = [box.s, box.w, box.n, box.e].map((v) => v.toFixed(5)).join(',');
  const any = (f) => `nwr${f}(${b});`;
  return (
    `[out:json][timeout:${timeout}];(` +
    any('["amenity"~"^(fuel|drinking_water|toilets|hospital)$"]') +
    any('["tourism"~"^(camp_site|caravan_site|viewpoint|picnic_site)$"]') +
    any('["natural"~"^(spring|peak|arch|cave_entrance)$"]["name"]') +
    any('["historic"~"^(mine|mine_shaft|ruins|monument|memorial|archaeological_site)$"]["name"]') +
    any('["man_made"~"^(adit|mineshaft)$"]') +
    any('["leisure"="slipway"]') +
    any('["highway"="trailhead"]') +
    `node["place"~"^(city|town|village|hamlet|locality|neighbourhood|suburb)$"]["name"](${b});` +
    `);out center qt;`
  );
}

const BARRIER_PASS = new Set(['cattle_grid', 'entrance', 'toll_booth', 'border_control', 'kerb', 'height_restrictor', 'sally_port', 'checkpoint']);
const BARRIER_GATE = new Set(['gate', 'lift_gate', 'swing_gate', 'sliding_gate', 'wire_gate', 'hampshire_gate', 'bump_gate', 'barrier_gate']);

/** 1 gate you can open, 2 gate marked locked or private, 3 closed to motor vehicles. Null: ignore. */
export function barrierCode(t) {
  const b = t.barrier;
  if (!b || b === 'no' || BARRIER_PASS.has(b)) return null;
  const a = access(t, ['motor_vehicle', 'vehicle', 'access']);
  if (BARRIER_GATE.has(b)) {
    if (t.locked === 'yes' || (a && (a.code === 2 || a.code === 0))) return 2;
    return 1;
  }
  if (a && a.code === 1) return null;
  return 3;
}

function placeType(t) {
  if (t.amenity === 'fuel') return 'fuel';
  if (t.amenity === 'drinking_water') return 'water';
  if (t.amenity === 'toilets') return 'toilet';
  if (t.amenity === 'hospital') return 'hospital';
  if (t.tourism === 'camp_site' || t.tourism === 'caravan_site') return 'camp';
  if (t.tourism === 'viewpoint') return 'view';
  if (t.tourism === 'picnic_site') return 'picnic';
  if (t.natural === 'spring') return 'spring';
  if (t.natural === 'peak') return 'peak';
  if (t.natural === 'arch' || t.natural === 'cave_entrance') return 'view';
  if (t.man_made === 'adit' || t.man_made === 'mineshaft' || t.historic === 'mine' || t.historic === 'mine_shaft') return 'mine';
  if (t.historic) return 'history';
  if (t.leisure === 'slipway') return 'ramp';
  if (t.highway === 'trailhead') return 'trailhead';
  if (t.place) return 'place';
  return null;
}

/** A way worth keeping: something people travel on, that exists. */
export const isRoad = (el) =>
  el.type === 'way' && !!el.tags && !!el.tags.highway && !!el.geometry && !!el.nodes && !DROP.has(el.tags.highway) && el.tags.area !== 'yes' && !(el.tags.highway === 'footway' && SIDEWALK.has(el.tags.footway));

/** Overpass elements in, compact JSON-safe region file out. */
export function packOSM(elements, meta = {}) {
  const nodeIndex = new Map();
  const lons = [];
  const lats = [];
  const tagIndex = new Map();
  const tags = [];
  const ways = [];
  const wayIndex = new Map();
  const seen = new Set();
  const barriers = new Map();

  for (const el of elements) {
    if (el.type === 'node' && el.tags && el.tags.barrier) {
      const code = barrierCode(el.tags);
      if (code) barriers.set(el.id, code);
    }
  }

  for (const el of elements) {
    if (!isRoad(el) || seen.has(el.id)) continue;
    seen.add(el.id);
    /* A road can run on for miles past the circle, where its junctions aren't loaded.
       Keep it to the first point beyond the edge; one that comes back becomes two pieces. */
    const inside = el.geometry.map((g) => !!g && inRegion(g.lon, g.lat));
    if (!inside.includes(true)) continue;

    const runs = [[]];
    for (let i = 0; i < el.nodes.length; i++) {
      const g = el.geometry[i];
      const refs = runs[runs.length - 1];
      if (!g || !(inside[i] || inside[i - 1] || inside[i + 1])) {
        if (refs.length) runs.push([]);
        continue;
      }
      const id = el.nodes[i];
      let n = nodeIndex.get(id);
      if (n === undefined) {
        n = lons.length;
        nodeIndex.set(id, n);
        lons.push(Math.round(g.lon * 1e6));
        lats.push(Math.round(g.lat * 1e6));
      }
      if (refs[refs.length - 1] !== n) refs.push(n);
    }

    const kept = {};
    for (const key of KEEP) if (el.tags[key]) kept[key] = el.tags[key];
    if (el.src) kept.src = el.src; // from official records rather than OpenStreetMap: see gaps.js
    const sig = JSON.stringify(kept);
    let ti = tagIndex.get(sig);
    if (ti === undefined) {
      ti = tags.length;
      tagIndex.set(sig, ti);
      tags.push(kept);
    }
    for (const refs of runs) {
      if (refs.length < 2) continue;
      if (!wayIndex.has(el.id)) wayIndex.set(el.id, ways.length);
      const row = [ti, el.id, refs[0]];
      for (let i = 1; i < refs.length; i++) row.push(refs[i] - refs[i - 1]);
      ways.push(row);
    }
  }

  const bar = [];
  for (const [id, code] of barriers) {
    const n = nodeIndex.get(id);
    if (n !== undefined) bar.push([n, code]);
  }

  const restrictions = [];
  const places = [];
  const seenPlace = new Set();
  for (const el of elements) {
    if (el.type === 'relation' && el.tags && el.tags.type === 'restriction' && el.members) {
      const rule = el.tags['restriction:motorcar'] || el.tags.restriction || '';
      if (!/^(no|only)_/.test(rule)) continue;
      const from = el.members.filter((m) => m.role === 'from' && m.type === 'way');
      const to = el.members.filter((m) => m.role === 'to' && m.type === 'way');
      const via = el.members.filter((m) => m.role === 'via');
      if (via.length !== 1 || via[0].type !== 'node') continue;
      const v = nodeIndex.get(via[0].ref);
      if (v === undefined) continue;
      for (const f of from) {
        for (const o of to) {
          const a = wayIndex.get(f.ref);
          const b = wayIndex.get(o.ref);
          if (a === undefined || b === undefined) continue;
          if (a === b && rule.startsWith('no')) continue; // a U-turn ban; those are never offered anyway
          restrictions.push([v, a, b, rule.startsWith('only') ? 1 : 0]);
        }
      }
      continue;
    }
    const t = el.tags;
    if (!t || (t.highway && t.highway !== 'trailhead')) continue;
    const type = placeType(t);
    if (!type) continue;
    const lon = el.lon ?? (el.center && el.center.lon);
    const lat = el.lat ?? (el.center && el.center.lat);
    if (lon == null || !inRegion(lon, lat)) continue;
    const key = `${type}|${t.name || ''}|${lon.toFixed(3)}|${lat.toFixed(3)}`;
    if (seenPlace.has(key)) continue;
    seenPlace.add(key);
    const row = [type, t.name || t.brand || t.operator || '', +lon.toFixed(5), +lat.toFixed(5)];
    if (type === 'place') row.push(t.place);
    else if (type === 'peak' && t.ele && Number.isFinite(parseFloat(t.ele))) row.push(Math.round(parseFloat(t.ele)));
    places.push(row);
  }

  const delta = (a) => a.map((v, i) => (i ? v - a[i - 1] : v));
  return {
    v: 2,
    osm: meta.osm || null,
    made: meta.made || new Date().toISOString(),
    lon: delta(lons),
    lat: delta(lats),
    tags,
    w: ways,
    bar,
    rs: restrictions,
    poi: places
  };
}

/* ------------------------------------------------- Needles OHV street network */

/*
 * City of Needles combined-use streets, 9.20 paved miles, from Table 1 of the city's
 * final technical memo (July 21, 2025; adopted by the council on Sept 9, 2025).
 * Each row picks the listed stretch of the street by name and box: S, W, N, E.
 */
export const NEEDLES_STREETS = [
  [/^J Street$/, 34.8354, -114.6252, 34.84145, -114.6096],
  [/^Lillyhill Drive$/, 34.8280, -114.6273, 34.8335, -114.6045],
  [/^D Street$/, 34.8326, -114.6057, 34.8347, -114.6046],
  [/^Clary Drive$/, 34.8241, -114.6140, 34.8296, -114.6128],
  [/^Columbus (Street|Drive)$/, 34.8510, -114.6275, 34.8538, -114.6249],
  [/^Pashard Street$/, 34.8512, -114.6256, 34.8519, -114.6249],
  [/^River Road$/, 34.8460, -114.6103, 34.8510, -114.6060],
  [/^(North |South )?Bridge Road$/, 34.8348, -114.6070, 34.8466, -114.5894],
  [/^(North |South )?K Street$/, 34.8427, -114.6112, 34.8521, -114.6086],
  [/^Needles Highway$/, 34.8480, -114.6272, 34.8559, -114.6103],
  [/^Parkway Street$/, 34.8282, -114.6272, 34.8361, -114.6243],
  [/^Cibola Street$/, 34.8340, -114.6056, 34.8349, -114.5966],
  [/^(West )?Broadway( Street)?$/, 34.8343, -114.6122, 34.8430, -114.5966],
  [/^(North |South )?L Street$/, 34.8413, -114.6130, 34.8434, -114.6110],
  [/^Front Street$/, 34.8426, -114.6116, 34.8434, -114.6106],
  [/^Bailey Avenue$/, 34.8288, -114.6187, 34.8361, -114.6179],
  [/^Eagle Pass Road$/, 34.8412, -114.6188, 34.8446, -114.6126]
];
/* The city side of the Colorado: inside this box and below the river's line. */
const NEEDLES_BOX = [34.822, -114.63, 34.8605, -114.5863];
const RIVER = [[-114.63, 34.862], [-114.6237, 34.8593], [-114.6097, 34.852], [-114.6022, 34.8489], [-114.596, 34.8451], [-114.5906, 34.8407], [-114.5863, 34.8363]];
function inNeedles(lon, lat) {
  if (lat < NEEDLES_BOX[0] || lat > NEEDLES_BOX[2] || lon < NEEDLES_BOX[1] || lon > NEEDLES_BOX[3]) return false;
  for (let i = 1; i < RIVER.length; i++) {
    const [x0, y0] = RIVER[i - 1];
    const [x1, y1] = RIVER[i];
    if (lon <= x1) return lat < y0 + ((y1 - y0) * (lon - x0)) / (x1 - x0);
  }
  return false;
}

function onNeedlesNet(name, ax, ay, bx, by) {
  for (const [re, s, w, n, e] of NEEDLES_STREETS) {
    if (re.test(name) && ay >= s && ay <= n && by >= s && by <= n && ax >= w && ax <= e && bx >= w && bx <= e) return true;
  }
  return false;
}

/* --------------------------------------------------------------- the network */

const BASE_MPH = {
  truck: { motorway: 70, trunk: 60, primary: 50, secondary: 45, tertiary: 40, unclassified: 35, residential: 25, living_street: 12, dirt: 25, access: 15, trail: 12, single: 5, aisle: 8 },
  sxs: { motorway: 45, trunk: 45, primary: 40, secondary: 40, tertiary: 35, unclassified: 30, residential: 25, living_street: 12, dirt: 28, access: 15, trail: 17, single: 8, aisle: 8 },
  bike: { motorway: 50, trunk: 50, primary: 45, secondary: 45, tertiary: 40, unclassified: 32, residential: 25, living_street: 12, dirt: 30, access: 15, trail: 19, single: 12, aisle: 8 }
};
const GRADE = { grade1: 1.6, grade2: 1.35, grade3: 1.1, grade4: 0.9, grade5: 0.65 };
const SMOOTH = { very_bad: 0.8, horrible: 0.55, very_horrible: 0.35, impassable: 0.15 };
const MPH = MI / 3600;

function speedMps(t, k, veh) {
  const table = BASE_MPH[veh];
  let mph;
  if (k === 'hwy' || k === 'road') {
    const h = t.highway.replace('_link', '');
    mph = table[h] || table.unclassified;
    if (t.highway.endsWith('_link')) mph = Math.min(mph, 35);
    const limit = /^(\d+)(?:\s*mph)?$/.exec(t.maxspeed || '');
    if (limit) mph = veh === 'truck' ? +limit[1] * 0.93 : Math.min(mph, +limit[1]);
  } else if (k === 'dirt') mph = table.dirt;
  else mph = table[k] || 10;
  if (k === 'trail') mph *= GRADE[t.tracktype] || 1;
  if (k === 'trail' || k === 'dirt' || k === 'access' || k === 'single') {
    mph *= SMOOTH[t.smoothness] || 1;
    if (t.surface === 'sand') mph *= 0.85;
    if (t.surface === 'rock' || t.surface === 'pebblestone') mph *= 0.7;
  }
  return Math.max(2, mph) * MPH;
}

/* Closed land is off the table whenever a legal way exists. When none does, it costs ten times as much. */
const CLOSED = 9;
const TRAIL_COST = { hwy: 5, road: 3, dirt: 1.15, access: 1.7, trail: 1, single: 1.05, foot: 9, aisle: 4, race: 9 };
const SNAP_BIAS = { hwy: 1, road: 0.7, dirt: 0.15, access: 0.6, trail: 0, single: 0.05, foot: 2, aisle: 2.2, race: 3 };

const GRID_X = 0.005;
const GRID_Y = 0.004;

class Heap {
  constructor() {
    this.k = [];
    this.v = [];
  }
  get size() {
    return this.k.length;
  }
  push(key, val) {
    const k = this.k;
    const v = this.v;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop() {
    const k = this.k;
    const v = this.v;
    const topK = k[0];
    const topV = v[0];
    const key = k.pop();
    const val = v.pop();
    const n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = key;
      v[i] = val;
    }
    return [topK, topV];
  }
}

export class Network {
  constructor(pack) {
    this.osm = pack.osm;
    this.made = pack.made;
    this.poi = pack.poi || [];

    /* nodes */
    const nN = pack.lon.length;
    const lon = (this.lon = new Float64Array(nN));
    const lat = (this.lat = new Float64Array(nN));
    let x = 0;
    let y = 0;
    for (let i = 0; i < nN; i++) {
      x += pack.lon[i];
      y += pack.lat[i];
      lon[i] = x / 1e6;
      lat[i] = y / 1e6;
    }

    /* tag sets */
    this.tags = pack.tags;
    this.info = pack.tags.map((t) => {
      const c = classify(t);
      const one = t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' ? 1 : t.oneway === '-1' || t.oneway === 'reverse' ? -1 : t.oneway === 'no' ? 0 : t.junction === 'roundabout' || t.junction === 'circular' || /^motorway(_link)?$/.test(t.highway) ? 1 : 0;
      const label = t.name || t.ref || '';
      return {
        ...c,
        one,
        name: label,
        ref: t.name && t.ref ? t.ref : '',
        rank: rankOf(t, c.k),
        minor: c.k === 'aisle' || t.service === 'driveway' || t.service === 'alley' || t.service === 'emergency_access'
      };
    });

    /* ways */
    const nW = pack.w.length;
    this.wTag = new Uint32Array(nW);
    this.wId = new Float64Array(nW);
    this.wS = new Uint32Array(nW + 1);
    let total = 0;
    for (let w = 0; w < nW; w++) {
      this.wTag[w] = pack.w[w][0];
      this.wId[w] = pack.w[w][1];
      this.wS[w] = total;
      total += pack.w[w].length - 2;
    }
    this.wS[nW] = total;
    const refs = (this.refs = new Uint32Array(total));
    const use = new Uint8Array(nN);
    const bump = (n) => {
      if (use[n] < 250) use[n]++;
    };
    for (let w = 0, p = 0; w < nW; w++) {
      const row = pack.w[w];
      let n = 0;
      for (let i = 2; i < row.length; i++) {
        n = i === 2 ? row[2] : n + row[i];
        refs[p++] = n;
        bump(n);
      }
      bump(refs[this.wS[w]]);
      bump(refs[p - 1]);
    }

    /* barriers force a split, so routing can see them */
    this.barrier = new Map();
    for (const [n, code] of pack.bar || []) {
      this.barrier.set(n, code);
      use[n] = Math.max(use[n], 2);
    }

    /* vertices and edges */
    const vOf = (this.vOf = new Int32Array(nN).fill(-1));
    const vNode = [];
    for (let n = 0; n < nN; n++) {
      if (use[n] > 1) {
        vOf[n] = vNode.length;
        vNode.push(n);
      }
    }
    this.vNode = Uint32Array.from(vNode);
    const eA = [];
    const eB = [];
    const eW = [];
    const eS = [];
    const eE = [];
    const eL = [];
    const eNet = [];
    this.edgeOfRef = new Int32Array(total).fill(-1);
    this.wEdge = new Uint32Array(nW + 1);
    for (let w = 0; w < nW; w++) {
      this.wEdge[w] = eA.length;
      const end = this.wS[w + 1] - 1;
      const { name, k: kind, su } = this.info[this.wTag[w]];
      const street = (kind === 'road' || kind === 'hwy') && su !== 2;
      let from = this.wS[w];
      let len = 0;
      for (let i = from + 1; i <= end; i++) {
        const a = refs[i - 1];
        const b = refs[i];
        len += dist(lon[a], lat[a], lon[b], lat[b]);
        if (vOf[b] < 0) continue;
        const e = eA.length;
        const n0 = refs[from];
        for (let r = from; r < i; r++) this.edgeOfRef[r] = e;
        eA.push(vOf[n0]);
        eB.push(vOf[b]);
        eW.push(w);
        eS.push(from);
        eE.push(i);
        eL.push(Math.max(len, 0.05));
        /* 1 on the city's off-highway network, 2 another city street, 0 elsewhere */
        const town = lat[b] > NEEDLES_BOX[0] && lat[b] < NEEDLES_BOX[2] && lon[b] > NEEDLES_BOX[1] && lon[b] < NEEDLES_BOX[3];
        eNet.push(town && name && onNeedlesNet(name, lon[n0], lat[n0], lon[b], lat[b]) ? 1 : town && street && inNeedles((lon[n0] + lon[b]) / 2, (lat[n0] + lat[b]) / 2) ? 2 : 0);
        from = i;
        len = 0;
      }
    }
    this.wEdge[nW] = eA.length;
    this.eA = Int32Array.from(eA);
    this.eB = Int32Array.from(eB);
    this.eW = Uint32Array.from(eW);
    this.eS = Uint32Array.from(eS);
    this.eE = Uint32Array.from(eE);
    this.eL = Float64Array.from(eL);
    this.eNet = Uint8Array.from(eNet);
    const nE = this.eA.length;
    const nV = this.vNode.length;

    /* outgoing directed edges per vertex: 2e runs A to B, 2e+1 runs B to A */
    const deg = new Uint32Array(nV + 1);
    for (let e = 0; e < nE; e++) {
      deg[this.eA[e]]++;
      deg[this.eB[e]]++;
    }
    const out = (this.out = new Uint32Array(nV + 1));
    for (let v = 0; v < nV; v++) out[v + 1] = out[v] + deg[v];
    const fill = out.slice();
    this.outE = new Uint32Array(out[nV]);
    for (let e = 0; e < nE; e++) {
      this.outE[fill[this.eA[e]]++] = 2 * e;
      this.outE[fill[this.eB[e]]++] = 2 * e + 1;
    }

    /* heading leaving each end, measured over the first 25 m */
    this.hA = new Float32Array(nE);
    this.hB = new Float32Array(nE);
    for (let e = 0; e < nE; e++) {
      this.hA[e] = this.#leaving(e, false);
      this.hB[e] = this.#leaving(e, true);
    }

    /* turn restrictions by via vertex */
    this.rules = new Map();
    for (const [n, fromW, toW, only] of pack.rs || []) {
      const v = vOf[n];
      if (v < 0) continue;
      if (!this.rules.has(v)) this.rules.set(v, []);
      this.rules.get(v).push([fromW, toW, only]);
    }

    /* grid of line segments for tapping and snapping */
    const box = { w: 180, s: 90, e: -180, n: -90 };
    for (let i = 0; i < nN; i++) {
      if (lon[i] < box.w) box.w = lon[i];
      if (lon[i] > box.e) box.e = lon[i];
      if (lat[i] < box.s) box.s = lat[i];
      if (lat[i] > box.n) box.n = lat[i];
    }
    this.box = box;
    const gx = (this.gx = Math.max(1, Math.ceil((box.e - box.w) / GRID_X) + 1));
    const gy = (this.gy = Math.max(1, Math.ceil((box.n - box.s) / GRID_Y) + 1));
    const count = new Uint32Array(gx * gy + 1);
    const each = (r, fn) => {
      const a = refs[r];
      const b = refs[r + 1];
      const x0 = Math.floor((Math.min(lon[a], lon[b]) - box.w) / GRID_X);
      const x1 = Math.floor((Math.max(lon[a], lon[b]) - box.w) / GRID_X);
      const y0 = Math.floor((Math.min(lat[a], lat[b]) - box.s) / GRID_Y);
      const y1 = Math.floor((Math.max(lat[a], lat[b]) - box.s) / GRID_Y);
      for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) fn(j * gx + i);
    };
    for (let r = 0; r < total; r++) if (this.edgeOfRef[r] >= 0) each(r, (c) => count[c + 1]++);
    for (let c = 0; c < gx * gy; c++) count[c + 1] += count[c];
    const at = count.slice();
    this.cell = count;
    this.cellRef = new Uint32Array(count[gx * gy]);
    for (let r = 0; r < total; r++) if (this.edgeOfRef[r] >= 0) each(r, (c) => (this.cellRef[at[c]++] = r));

    this.profiles = new Map();
    this.ePriv = null; // in a large private tract, filled in by useLand()
    this.eWild = null;
    this.eZone = null; // 1 + index into ZONES
  }

  #leaving(e, fromB) {
    const { lon, lat, refs } = this;
    const step = fromB ? -1 : 1;
    let i = fromB ? this.eE[e] : this.eS[e];
    const stop = fromB ? this.eS[e] : this.eE[e];
    const a = refs[i];
    let far = a;
    let len = 0;
    while (i !== stop && len < 25) {
      const p = refs[i];
      i += step;
      far = refs[i];
      len += dist(lon[p], lat[p], lon[far], lat[far]);
    }
    return bearing(lon[a], lat[a], lon[far], lat[far]);
  }

  /* ---- small lookups ---- */

  way(e) {
    return this.info[this.wTag[this.eW[e]]];
  }
  tagsOf(e) {
    return this.tags[this.wTag[this.eW[e]]];
  }
  head(d) {
    return d & 1 ? this.eA[d >> 1] : this.eB[d >> 1];
  }
  tail(d) {
    return d & 1 ? this.eB[d >> 1] : this.eA[d >> 1];
  }
  /** Heading when you set off along a directed edge. */
  setOff(d) {
    return d & 1 ? this.hB[d >> 1] : this.hA[d >> 1];
  }
  /** Heading when you arrive at the end of a directed edge. */
  arrive(d) {
    return ((d & 1 ? this.hA[d >> 1] : this.hB[d >> 1]) + 180) % 360;
  }
  turnBetween(d1, d2) {
    return turn(this.arrive(d1), this.setOff(d2));
  }
  nodeOf(v) {
    const n = this.vNode[v];
    return [this.lon[n], this.lat[n]];
  }

  /** What to call it: name, BLM number, or a plain description. */
  label(e) {
    const i = this.way(e);
    if (i.name) return i.ref ? `${i.name} (${i.ref.split(';')[0]})` : i.name.split(';')[0];
    return `unnamed ${KIND_NOUN[i.k]}`;
  }
  shortLabel(e) {
    const i = this.way(e);
    if (i.name) return i.name.split(';')[0];
    const noun = KIND_NOUN[i.k];
    return `Unnamed ${noun}`;
  }

  /** Geometry of an edge between two distances from its A end. Runs backwards if from > to. */
  slice(e, from, to) {
    const { lon, lat, refs } = this;
    const rev = from > to;
    const lo = Math.max(0, rev ? to : from);
    const hi = Math.min(this.eL[e], rev ? from : to);
    const pts = [];
    let run = 0;
    const s = this.eS[e];
    const t = this.eE[e];
    const at = (i, f) => {
      const a = refs[i];
      const b = refs[i + 1];
      return [lon[a] + (lon[b] - lon[a]) * f, lat[a] + (lat[b] - lat[a]) * f];
    };
    for (let i = s; i < t; i++) {
      const a = refs[i];
      const b = refs[i + 1];
      const len = dist(lon[a], lat[a], lon[b], lat[b]);
      const next = run + len;
      if (next >= lo - 1e-9 && run <= hi + 1e-9 && len > 0) {
        if (!pts.length) pts.push(at(i, Math.min(1, Math.max(0, (lo - run) / len))));
        pts.push(at(i, next <= hi ? 1 : Math.max(0, (hi - run) / len)));
      }
      run = next;
    }
    if (pts.length === 1) pts.push(pts[0].slice());
    if (!pts.length) {
      const n = refs[lo > 0 ? t : s];
      pts.push([lon[n], lat[n]], [lon[n], lat[n]]);
    }
    return rev ? pts.reverse() : pts;
  }

  /* ---- vehicle profiles ---- */

  /**
   * opt: veh 'sxs' | 'truck' | 'bike' | 'all'
   *      style 'trail' | 'fast' | 'short'
   *      plated       paved public roads are fine for this side-by-side or dirt bike
   *      unconfirmed  use single track nobody has confirmed for motorcycles
   *      lessPrivate  prefer public land when there's a choice (never a ban)
   */
  profile(opt) {
    const o = { veh: 'sxs', style: 'trail', plated: false, unconfirmed: false, lessPrivate: false, ...opt };
    const key = [o.veh, o.style, +o.plated, +o.unconfirmed, +o.lessPrivate, this.ePriv ? 1 : 0].join();
    let p = this.profiles.get(key);
    if (p) return p;

    const nT = this.tags.length;
    const nE = this.eA.length;
    const perM = new Float64Array(nT);
    const secM = new Float64Array(nT);
    const perm = new Uint8Array(nT);
    const speedVeh = o.veh === 'all' ? 'sxs' : o.veh;

    for (let i = 0; i < nT; i++) {
      const t = this.tags[i];
      const c = this.info[i];
      let code;
      if (o.veh === 'all') {
        code = 0;
        for (const v of VEH) {
          const q = c.perm[v];
          if (q === 3 && !o.unconfirmed) continue;
          if (q && (!code || q < code)) code = q;
        }
      } else {
        code = c.perm[o.veh];
        if (code === 3 && !o.unconfirmed) code = 0;
      }
      perm[i] = code;
      const sec = 1 / speedMps(t, c.k, speedVeh);
      secM[i] = sec;
      if (!code) {
        perM[i] = Infinity;
        continue;
      }
      let f;
      if (o.style === 'fast') f = sec;
      else if (o.style === 'short') f = 1;
      else {
        f = TRAIL_COST[c.k];
        if (c.k === 'single' && o.veh === 'bike') f = 0.8;
        if (c.k === 'road' && c.su === 0) f = 2.2;
        if (c.k === 'road' && /^secondary/.test(t.highway)) f = 3.6;
        if (c.k === 'access' && c.su === 2) f = 1.4;
        if (/^motorway/.test(t.highway)) f = 6;
        if (t.smoothness === 'horrible' || t.smoothness === 'very_horrible') f *= 1.25;
      }
      if (c.k === 'aisle') f *= 3;
      if (t.service === 'driveway') f *= 1.6;
      if (code === 2) f *= c.reason === 'private' ? (o.lessPrivate ? 8 : 1.1) : 2;
      if (code === 3) f *= 1.3;
      perM[i] = f;
    }

    /* per-edge cost: way cost, then the things that vary along a way */
    const cost = new Float64Array(nE);
    const closed = new Float32Array(nE); // share of each edge this vehicle may not ride
    const street = o.veh === 'sxs' || o.veh === 'bike';
    let floor = Infinity;
    for (let e = 0; e < nE; e++) {
      const ti = this.wTag[this.eW[e]];
      let f = perM[ti];
      if (f !== Infinity) {
        const c = this.info[ti];
        if (street && !o.plated) {
          if (this.eNet[e] === 1) f *= 0.6; // the legal way through town
          else if (this.eNet[e] === 2) f *= 4;
          else if (c.k === 'hwy') f *= 5;
          else if (c.k === 'road') f *= c.su === 1 ? 2.5 : 1.6;
        }
        if (f < floor) floor = f; // before the surcharge below, so the search never overestimates
        closed[e] = this.shut(e, o);
        if (o.lessPrivate && this.ePriv && this.ePriv[e] && (c.k === 'trail' || c.k === 'single' || c.k === 'dirt' || c.k === 'access')) f *= 2.5;
      }
      cost[e] = f;
    }

    p = { key, opt: o, perm, secM, cost, closed, anyClosed: closed.some((x) => x > 0), floor: floor === Infinity ? 1 : floor };
    /* gates and turns, in the same units as cost: seconds for 'fast', metres otherwise */
    p.gate = o.style === 'fast' ? 25 : 60;
    p.locked = o.style === 'fast' ? 900 : 6000;
    p.bend = o.style === 'fast' ? 4 : o.style === 'short' ? 0 : 12;
    this.#components(p);
    this.profiles.set(key, p);
    return p;
  }

  allowed(p, e) {
    return p.cost[e] !== Infinity;
  }
  /** One-way check for a directed edge. */
  open(d) {
    const one = this.way(d >> 1).one;
    return one === 0 || (one === 1 ? !(d & 1) : !!(d & 1));
  }

  #components(p) {
    const nV = this.vNode.length;
    const root = new Int32Array(nV);
    for (let v = 0; v < nV; v++) root[v] = v;
    const find = (v) => {
      while (root[v] !== v) {
        root[v] = root[root[v]];
        v = root[v];
      }
      return v;
    };
    const bike = p.opt.veh === 'bike';
    const blocked = (v) => this.barrier.get(this.vNode[v]) === 3 && !bike;
    for (let e = 0; e < this.eA.length; e++) {
      if (p.cost[e] === Infinity) continue;
      const a = this.eA[e];
      const b = this.eB[e];
      if (blocked(a) || blocked(b)) continue;
      const x = find(a);
      const y = find(b);
      if (x !== y) root[x] = y;
    }
    const size = new Float64Array(nV);
    const comp = new Int32Array(nV);
    for (let v = 0; v < nV; v++) comp[v] = find(v);
    for (let e = 0; e < this.eA.length; e++) if (p.cost[e] !== Infinity) size[comp[this.eA[e]]] += this.eL[e];
    let main = 0;
    for (let v = 0; v < nV; v++) if (size[v] > size[main]) main = v;
    p.comp = comp;
    p.size = size;
    p.main = main;
  }

  /** How much of an edge this vehicle may not ride, 0 to 1: wilderness, or an area that bars it. */
  shut(e, opt) {
    if (!this.eWild) return 0;
    return Math.max(this.eWild[e], this.barred(e, opt) ? this.eZoneShare[e] : 0);
  }
  /** Cost of riding part of an edge, where `fine` is the surcharge on closed land (Infinity: not at all). */
  #stretch(e, from, to, p, fine) {
    const len = Math.abs(to - from);
    if (!p.closed[e] || len < 1) return len * p.cost[e];
    /* only some of it may be closed: look at the part actually ridden */
    const n = Math.max(1, Math.ceil(len / 40));
    let shut = 0;
    for (let i = 0; i < n; i++) {
      const m = from + ((to - from) * (i + 0.5)) / n;
      const c = this.land.closure(...this.slice(e, m, m)[0]);
      if (c.wild || (c.zone && bans(c.zone, p.opt.veh, p.opt.plated))) shut++;
    }
    return shut ? len * p.cost[e] * (1 + (fine * shut) / n) : len * p.cost[e];
  }
  /** Name of the area that bars this vehicle from an edge, or ''. */
  barred(e, { veh, plated }) {
    const name = this.eZone && this.eZone[e] ? ZONES[this.eZone[e] - 1] : '';
    return name && bans(name, veh, plated) ? name : '';
  }

  /** Which connected piece an edge belongs to. */
  piece(p, e) {
    const a = p.comp[this.eA[e]];
    const b = p.comp[this.eB[e]];
    return p.size[a] >= p.size[b] ? a : b;
  }

  /** Tell the network about land ownership, once both are loaded. */
  useLand(land) {
    const { lon, lat, refs } = this;
    const nE = this.eA.length;
    const priv = new Uint8Array(nE);
    const wild = new Float32Array(nE);
    const zone = new Uint8Array(nE);
    const zoneShare = new Float32Array(nE);
    const step = 120; // look every 120 m, so nothing much longer than that slips through
    for (let e = 0; e < nE; e++) {
      const k = this.way(e).k;
      if (k === 'hwy' || k === 'foot' || k === 'aisle') continue;
      let next = Math.min(this.eL[e] / 2, step / 2);
      let run = 0;
      let seen = 0;
      let own = 0;
      let inWild = 0;
      let inZone = 0;
      for (let r = this.eS[e]; r < this.eE[e]; r++) {
        const a = refs[r];
        const b = refs[r + 1];
        const len = dist(lon[a], lat[a], lon[b], lat[b]);
        for (; len > 0 && next <= run + len; next += step) {
          const t = (next - run) / len;
          const x = lon[a] + (lon[b] - lon[a]) * t;
          const y = lat[a] + (lat[b] - lat[a]) * t;
          const here = land.at(x, y);
          const shut = land.closure(x, y, here);
          seen++;
          if (here.open) own++;
          if (shut.wild) inWild++;
          if (shut.zone) {
            inZone++;
            zone[e] = 1 + ZONES.indexOf(shut.zone);
          }
        }
        run += len;
      }
      if (!seen) continue;
      if (own * 2 > seen) priv[e] = 1;
      wild[e] = inWild / seen;
      zoneShare[e] = inZone / seen;
    }
    this.land = land;
    this.ePriv = priv;
    this.eWild = wild; // share of the edge inside a wilderness, 0 to 1
    this.eZone = zone;
    this.eZoneShare = zoneShare;
    this.profiles.clear();
  }

  /* ---- finding what is under a finger ---- */

  /** Best hit per edge within a radius. */
  near(lon, lat, radius, ok) {
    const { box, gx, gy, refs } = this;
    const dLat = radius / (EARTH * RAD);
    const dLon = dLat / Math.cos(lat * RAD);
    const x0 = Math.max(0, Math.floor((lon - dLon - box.w) / GRID_X));
    const x1 = Math.min(gx - 1, Math.floor((lon + dLon - box.w) / GRID_X));
    const y0 = Math.max(0, Math.floor((lat - dLat - box.s) / GRID_Y));
    const y1 = Math.min(gy - 1, Math.floor((lat + dLat - box.s) / GRID_Y));
    const best = new Map();
    for (let j = y0; j <= y1; j++) {
      for (let i = x0; i <= x1; i++) {
        const c = j * gx + i;
        for (let q = this.cell[c]; q < this.cell[c + 1]; q++) {
          const r = this.cellRef[q];
          const e = this.edgeOfRef[r];
          if (ok && !ok(e)) continue;
          const a = refs[r];
          const b = refs[r + 1];
          const s = onSegment(lon, lat, this.lon[a], this.lat[a], this.lon[b], this.lat[b]);
          if (s.d > radius) continue;
          const old = best.get(e);
          if (!old || s.d < old.d) best.set(e, { e, r, t: s.t, d: s.d });
        }
      }
    }
    return [...best.values()];
  }

  /** Turn a raw hit into a point on the network. */
  place(hit) {
    const { refs, lon, lat } = this;
    let off = 0;
    for (let i = this.eS[hit.e]; i < hit.r; i++) off += dist(lon[refs[i]], lat[refs[i]], lon[refs[i + 1]], lat[refs[i + 1]]);
    const a = refs[hit.r];
    const b = refs[hit.r + 1];
    off += dist(lon[a], lat[a], lon[b], lat[b]) * hit.t;
    return {
      e: hit.e,
      off: Math.min(this.eL[hit.e], off),
      d: hit.d,
      lon: lon[a] + (lon[b] - lon[a]) * hit.t,
      lat: lat[a] + (lat[b] - lat[a]) * hit.t
    };
  }

  /**
   * Snap candidates, best first. `tol` is how far a fingertip covers in metres:
   * inside it the better trail wins, beyond it the nearer one does. `maxRank` is the
   * least important class of road currently drawn on the map.
   */
  candidates(lon, lat, p, { tol = 40, max = 4000, limit = 14, maxRank = 9 } = {}) {
    const trailish = p.opt.style === 'trail';
    let hits = [];
    const first = Math.min(max, Math.max(60, tol * 1.2));
    for (const r of [first, ...[400, 1200, max].filter((x) => x > first)]) {
      hits = this.near(lon, lat, r, (e) => p.cost[e] !== Infinity);
      if (hits.length) break;
    }
    const mainSize = p.size[p.main];
    for (const h of hits) {
      const i = this.way(h.e);
      let bias = trailish ? SNAP_BIAS[i.k] : i.k === 'aisle' ? 1.5 : 0;
      if (trailish && i.k === 'single' && p.opt.veh === 'bike') bias = -0.2;
      if (i.minor && i.k !== 'aisle') bias += 0.5;
      if (i.rank > maxRank) bias += 0.8; // not drawn at this zoom, so probably not what was meant
      if (p.closed[h.e]) bias += 1.2;
      const pc = this.piece(p, h.e);
      if (p.size[pc] < mainSize * 0.02) bias += 1.4;
      h.piece = pc;
      h.score = h.d + bias * tol;
    }
    hits.sort((a, b) => a.score - b.score);
    const seen = new Map();
    const out = [];
    for (const h of hits) {
      const n = seen.get(h.piece) || 0;
      if (n > 5) continue;
      seen.set(h.piece, n + 1);
      out.push(h);
      if (out.length >= limit) break;
    }
    return out.map((h) => ({ ...this.place(h), score: h.score, piece: h.piece }));
  }

  /** Single best snap. With `piece`, stays on trails connected to that piece if it can. */
  snap(lon, lat, p, opts = {}) {
    const list = this.candidates(lon, lat, p, opts);
    if (opts.piece == null) return list[0] || null;
    const same = list.find((c) => c.piece === opts.piece);
    if (same) return same;
    const far = this.near(lon, lat, opts.reach || 8000, (e) => p.cost[e] !== Infinity && this.piece(p, e) === opts.piece);
    if (!far.length) return null;
    far.sort((a, b) => a.d - b.d);
    return { ...this.place(far[0]), piece: opts.piece, moved: true };
  }

  /** Pick the pair of snaps that can actually reach each other. */
  snapPair(a, b, p, opts = {}) {
    const A = this.candidates(a.lon, a.lat, p, opts);
    const B = this.candidates(b.lon, b.lat, p, opts);
    if (!A.length || !B.length) return { missing: !A.length ? 'start' : 'end' };
    let best = null;
    for (const s of A) {
      for (const t of B) {
        if (s.piece !== t.piece) continue;
        const sc = s.score + t.score;
        if (!best || sc < best.sc) best = { sc, a: s, b: t };
      }
    }
    if (best) return best;
    /* no shared piece nearby: try each end's piece, then the main one */
    const tries = [A[0].piece, B[0].piece, p.main];
    for (const piece of [...tries].sort((x, y) => p.size[y] - p.size[x])) {
      const s = this.snap(a.lon, a.lat, p, { ...opts, piece });
      const t = this.snap(b.lon, b.lat, p, { ...opts, piece });
      if (s && t) return { a: s, b: t, moved: s.moved ? 'start' : 'end' };
    }
    return { apart: true };
  }

  /* ---- routing ---- */

  /** Are you allowed to go from directed edge d1 onto d2 at vertex v? */
  #canTurn(d1, d2, v) {
    const rules = this.rules.get(v);
    if (!rules) return true;
    const from = this.eW[d1 >> 1];
    const to = this.eW[d2 >> 1];
    let only = false;
    let ok = false;
    for (const [f, t, isOnly] of rules) {
      if (f !== from) continue;
      if (isOnly) {
        only = true;
        if (t === to) ok = true;
      } else if (t === to) return false;
    }
    return !only || ok;
  }

  /** Extra cost of passing a vertex: gates and barriers. */
  #barrierCost(v, p) {
    const b = this.barrier.get(this.vNode[v]);
    if (!b) return 0;
    if (b === 1) return p.gate;
    if (b === 2) return p.locked;
    return p.opt.veh === 'bike' ? p.locked : Infinity;
  }

  /** Best path between two snapped points: a fully legal one if there is any, however long. */
  leg(s, t, p) {
    const legal = this.#search(s, t, p, Infinity);
    return legal || !p.anyClosed ? legal : this.#search(s, t, p, CLOSED);
  }

  /** A* over directed edges, so one-ways, gates and banned turns hold. */
  #search(s, t, p, fine) {
    const { floor, closed } = p;
    const whole = (e) => (closed[e] ? this.eL[e] * p.cost[e] * (1 + fine * closed[e]) : this.eL[e] * p.cost[e]);
    let best = Infinity;
    let bestFrom = -1;
    let bestDir = 0;
    /* Both on one edge: straight along it is a candidate, but a long bend may still have a shortcut. */
    const forward = t.off >= s.off;
    const along = Math.abs(t.off - s.off);
    let direct = false;
    if (s.e === t.e) {
      const one = this.way(s.e).one;
      direct = one === 0 || (forward ? one === 1 : one === -1) || along < 1;
      if (direct) best = this.#stretch(s.e, s.off, t.off, p, fine);
      if (best === Infinity) direct = false;
    }
    const n = this.eA.length * 2;
    const g = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    const heap = new Heap();
    const goalLon = t.lon;
    const goalLat = t.lat;
    const h = (v) => {
      const k = this.vNode[v];
      return dist(this.lon[k], this.lat[k], goalLon, goalLat) * floor * 0.999;
    };
    const START = -2;
    const seed = (d, c) => {
      if (!this.open(d) || c === Infinity) return;
      g[d] = c;
      prev[d] = START;
      heap.push(c + h(this.head(d)), d);
    };
    seed(2 * s.e, this.#stretch(s.e, s.off, this.eL[s.e], p, fine));
    seed(2 * s.e + 1, this.#stretch(s.e, s.off, 0, p, fine));
    const last = [this.#stretch(t.e, 0, t.off, p, fine), this.#stretch(t.e, this.eL[t.e], t.off, p, fine)]; // arriving from A, from B

    while (heap.size) {
      const [f, d] = heap.pop();
      if (f >= best) break;
      if (done[d]) continue;
      done[d] = 1;
      const v = this.head(d);
      const gate = this.#barrierCost(v, p);
      if (gate === Infinity) continue;
      for (let q = this.out[v]; q < this.out[v + 1]; q++) {
        const d2 = this.outE[q];
        const e2 = d2 >> 1;
        if (d2 === (d ^ 1) || p.cost[e2] === Infinity || !this.open(d2)) continue;
        if (!this.#canTurn(d, d2, v)) continue;
        const bend = p.bend && Math.abs(this.turnBetween(d, d2)) > 50 ? p.bend : 0;
        const base = g[d] + gate + bend;
        if (e2 === t.e) {
          const all = base + last[d2 & 1];
          if (all < best) {
            best = all;
            bestFrom = d;
            bestDir = d2 & 1;
          }
        }
        const c = base + whole(e2);
        if (c === Infinity) continue;
        if (c < g[d2]) {
          g[d2] = c;
          prev[d2] = d;
          heap.push(c + h(this.head(d2)), d2);
        }
      }
    }
    if (bestFrom < 0) {
      if (!direct) return null;
      const path = this.#build([{ d: 2 * s.e + (forward ? 0 : 1), from: s.off, to: t.off }]);
      path.cost = best;
      return path;
    }
    const chain = [];
    for (let d = bestFrom; d !== START; d = prev[d]) chain.push(d);
    chain.reverse();
    const steps = chain.map((d, i) => {
      const e = d >> 1;
      const L = this.eL[e];
      if (i === 0) return { d, from: s.off, to: d & 1 ? 0 : L };
      return { d, from: d & 1 ? L : 0, to: d & 1 ? 0 : L };
    });
    steps.push({ d: 2 * t.e + bestDir, from: bestDir ? this.eL[t.e] : 0, to: t.off });
    const path = this.#build(steps);
    path.cost = best;
    return path;
  }

  /** Steps (directed edge + offsets) to a drawable, measurable path. */
  #build(steps) {
    const coords = [];
    const segs = [];
    let len = 0;
    for (const st of steps) {
      const e = st.d >> 1;
      const L = Math.abs(st.to - st.from);
      if (L < 0.01 && steps.length > 1) continue;
      const piece = this.slice(e, st.from, st.to);
      const i0 = coords.length ? coords.length - 1 : 0;
      for (let i = coords.length ? 1 : 0; i < piece.length; i++) coords.push(piece[i]);
      segs.push({ d: st.d, e, from: st.from, to: st.to, len: L, i0, i1: coords.length - 1 });
      len += L;
    }
    if (!coords.length && steps.length) {
      const st = steps[0];
      coords.push(...this.slice(st.d >> 1, st.from, st.to));
      segs.push({ d: st.d, e: st.d >> 1, from: st.from, to: st.to, len: 0, i0: 0, i1: coords.length - 1 });
    }
    return { coords, segs, len };
  }

  /** Build a path straight from directed edges (used by the turn tree). */
  pathOf(dirs, startOff = null) {
    const steps = dirs.map((d, i) => {
      const e = d >> 1;
      const L = this.eL[e];
      const from = i === 0 && startOff != null ? startOff : d & 1 ? L : 0;
      return { d, from, to: d & 1 ? 0 : L };
    });
    return this.#build(steps);
  }

  /** Join legs end to end. */
  join(paths) {
    const out = { coords: [], segs: [], len: 0, stops: [] };
    for (const p of paths) {
      if (!p || !p.coords.length) continue;
      const shift = out.coords.length ? out.coords.length - 1 : 0;
      for (let i = out.coords.length ? 1 : 0; i < p.coords.length; i++) out.coords.push(p.coords[i]);
      for (const s of p.segs) {
        const last = out.segs[out.segs.length - 1];
        if (last && last.d === s.d && Math.abs(last.to - s.from) < 0.02) {
          last.to = s.to;
          last.len += s.len;
          last.i1 = s.i1 + shift;
        } else out.segs.push({ ...s, i0: s.i0 + shift, i1: s.i1 + shift });
      }
      out.len += p.len;
      out.stops.push(out.len);
    }
    return out;
  }

  /** The same path ridden the other way. Null if a one-way stretch forbids it. */
  reverse(path) {
    const steps = path.segs.map((g) => ({ d: g.d ^ 1, from: g.to, to: g.from })).reverse();
    if (steps.some((x) => !this.open(x.d))) return null;
    return this.#build(steps);
  }

  /** Way back to a point that avoids the trails already ridden, if another way exists. */
  otherWay(s, t, p, used) {
    const cost = p.cost.slice();
    for (const e of used) cost[e] *= 4;
    return this.leg(s, t, { ...p, cost });
  }

  /* ---- the turn tree ---- */

  /**
   * Ways onward after arriving along directed edge d, sorted left to right.
   * `every: false` skips driveways everywhere, and side streets while you are in town.
   */
  options(d, p, { every = false } = {}) {
    const v = this.head(d);
    const all = [];
    if (this.#barrierCost(v, p) === Infinity) return all;
    for (let q = this.out[v]; q < this.out[v + 1]; q++) {
      const d2 = this.outE[q];
      if (d2 === (d ^ 1) || p.cost[d2 >> 1] === Infinity || !this.open(d2) || !this.#canTurn(d, d2, v)) continue;
      all.push(d2);
    }
    let list = all;
    if (all.length > 1) {
      const trimmed = all.filter((x) => !this.#stub(x, p));
      if (trimmed.length) list = trimmed;
    }
    if (!every && list.length > 1) {
      const here = this.way(d >> 1);
      const onTrail = here.k === 'trail' || here.k === 'single' || here.k === 'dirt';
      const keep = list.filter((x) => {
        const w = this.way(x >> 1);
        if (w.k === 'trail' || w.k === 'single' || w.k === 'dirt') return true;
        if (here.name && w.name === here.name) return true;
        if (onTrail && (w.k === 'access' || w.k === 'road')) return !w.minor;
        return !w.minor && (w.k === 'hwy' || /^(secondary|tertiary)/.test(this.tagsOf(x >> 1).highway));
      });
      const onRoad = here.k === 'road' || here.k === 'hwy' || here.k === 'access';
      if (onRoad && !keep.some((x) => Math.abs(this.turnBetween(d, x)) < 50)) {
        const ahead = list
          .filter((x) => !this.way(x >> 1).minor && Math.abs(this.turnBetween(d, x)) < 50)
          .sort((a, b) => Math.abs(this.turnBetween(d, a)) - Math.abs(this.turnBetween(d, b)))[0];
        if (ahead !== undefined) keep.push(ahead);
      }
      if (keep.length) list = keep;
    }
    return list
      .map((x) => ({ d: x, angle: this.turnBetween(d, x) }))
      .sort((a, b) => a.angle - b.angle);
  }

  /** A nameless dead end under 60 m, or a driveway or parking lane: noise, not a choice. */
  #stub(d, p) {
    const w = this.way(d >> 1);
    if (w.minor) return true;
    if (w.name || this.eL[d >> 1] > 60) return false;
    const v = this.head(d);
    for (let q = this.out[v]; q < this.out[v + 1]; q++) {
      const x = this.outE[q];
      if (x !== (d ^ 1) && p.cost[x >> 1] !== Infinity) return false;
    }
    return true;
  }

  /** Follow a directed edge until there is a real choice, a dead end or a loop. */
  follow(d, p, opts = {}) {
    const dirs = [d];
    const seen = new Set([this.tail(d)]);
    let len = opts.startOff != null ? Math.abs((d & 1 ? 0 : this.eL[d >> 1]) - opts.startOff) : this.eL[d >> 1];
    let end = 'junction';
    let next = [];
    for (let guard = 0; guard < 20000; guard++) {
      const last = dirs[dirs.length - 1];
      const v = this.head(last);
      if (seen.has(v)) {
        end = 'loop';
        next = this.options(last, p, opts);
        break;
      }
      seen.add(v);
      next = this.options(last, p, opts);
      if (next.length === 0) {
        const [x, y] = this.nodeOf(v);
        end = inRegion(x, y, -400) ? 'dead' : 'edge';
        break;
      }
      if (next.length > 1) break;
      dirs.push(next[0].d);
      len += this.eL[next[0].d >> 1];
    }
    return { dirs, len, end, next };
  }

  /** Describe one branch for the tree. */
  branch(opt, p, opts = {}) {
    const run = this.follow(opt.d, p, opts);
    /* name the branch after whatever it is on for the longest */
    const by = new Map();
    const kinds = new Map();
    for (const d of run.dirs) {
      const e = d >> 1;
      const name = this.shortLabel(e);
      by.set(name, (by.get(name) || 0) + this.eL[e]);
      const k = this.way(e).k;
      kinds.set(k, (kinds.get(k) || 0) + this.eL[e]);
    }
    const top = (m) => [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const first = this.shortLabel(opt.d >> 1);
    const onto = run.next.length ? this.shortLabel(run.next[0].d >> 1) : '';
    return {
      d: opt.d,
      angle: opt.angle,
      heading: this.setOff(opt.d),
      label: this.way(opt.d >> 1).name ? first : top(by),
      kind: top(kinds),
      len: run.len,
      sec: run.dirs.reduce((s, d) => s + this.eL[d >> 1] * p.secM[this.wTag[this.eW[d >> 1]]], 0),
      end: run.end,
      ways: run.next.length,
      onto,
      dirs: run.dirs,
      next: run.next,
      limited: run.dirs.some((d) => p.perm[this.wTag[this.eW[d >> 1]]] === 2),
      unconfirmed: run.dirs.some((d) => p.perm[this.wTag[this.eW[d >> 1]]] === 3),
      priv: !!this.ePriv && run.dirs.some((d) => this.ePriv[d >> 1]),
      wild: !!this.eWild && run.dirs.some((d) => this.eWild[d >> 1]),
      banned: run.dirs.reduce((name, d) => name || this.barred(d >> 1, p.opt), '')
    };
  }

  /** The two ways you can head from a tapped point. */
  startBranches(s, p, opts = {}) {
    const out = [];
    for (const d of [2 * s.e, 2 * s.e + 1]) {
      if (!this.open(d)) continue;
      const left = d & 1 ? s.off : this.eL[s.e] - s.off;
      if (left < 3 && this.options(d, p, opts).length === 0) continue;
      const b = this.branch({ d, angle: 0 }, p, { ...opts, startOff: s.off });
      const pts = this.slice(s.e, s.off, d & 1 ? 0 : this.eL[s.e]);
      const probe = pointAlong(pts, Math.min(25, left));
      b.heading = left > 1 ? bearing(s.lon, s.lat, probe.lon, probe.lat) : this.setOff(d);
      b.startOff = s.off;
      out.push(b);
    }
    return out;
  }

  /** Every connected edge with the same name or number, to light up the whole trail. */
  trail(e) {
    const name = this.way(e).name;
    const kind = this.way(e).k;
    const w0 = this.eW[e];
    const seen = new Set([e]);
    const stack = [e];
    let len = 0;
    while (stack.length) {
      const x = stack.pop();
      len += this.eL[x];
      for (const v of [this.eA[x], this.eB[x]]) {
        for (let q = this.out[v]; q < this.out[v + 1]; q++) {
          const y = this.outE[q] >> 1;
          if (seen.has(y)) continue;
          const same = name ? this.way(y).name === name : this.eW[y] === w0 && this.way(y).k === kind;
          if (same) {
            seen.add(y);
            stack.push(y);
          }
        }
      }
    }
    return { edges: [...seen], len };
  }

  /* ---- describing a route ---- */

  /** Miles by kind, land, warnings and time for a path. */
  summary(path, p, land = null) {
    const s = {
      len: path.len, sec: 0, kinds: {}, paved: 0, unpaved: 0, unknown: 0,
      privRoad: 0, traced: 0, limited: {}, unconfirmed: 0, street: 0, highway: 0, maybe: 0, net: 0, town: 0, rough: 0,
      land: {}, open: 0, wild: {}, banned: {}, privateSpans: [], hasLand: !!land, gates: [], fords: 0,
      fits: { sxs: true, truck: true, bike: true }, bikeUnsure: false
    };
    const unplated = (p.opt.veh === 'sxs' || p.opt.veh === 'bike') && !p.opt.plated;
    let run = 0;
    path.segs.forEach((g, i) => {
      const ti = this.wTag[this.eW[g.e]];
      const c = this.info[ti];
      const t = this.tags[ti];
      s.sec += g.len * p.secM[ti];
      s.kinds[c.k] = (s.kinds[c.k] || 0) + g.len;
      if (c.su === 1) s.paved += g.len;
      else if (c.su === 2) s.unpaved += g.len;
      else s.unknown += g.len;
      if (c.reason === 'private') s.privRoad += g.len;
      else if (c.reason) s.limited[c.reason] = (s.limited[c.reason] || 0) + g.len;
      if (p.perm[ti] === 3) s.unconfirmed += g.len;
      if (t.src === 'traced') s.traced += g.len;
      if (this.eNet[g.e] === 1) s.net += g.len;
      else if (unplated && this.eNet[g.e] === 2) s.town += g.len;
      else if (unplated && (c.k === 'hwy' || (c.k === 'road' && c.su === 1))) {
        s.street += g.len;
        if (c.k === 'hwy') s.highway += g.len;
      } else if (unplated && c.k === 'road') s.maybe += g.len; // public road, surface not mapped
      if (/^(horrible|very_horrible)$/.test(t.smoothness || '')) s.rough += g.len;
      if (t.ford && t.ford !== 'no') s.fords++;
      for (const v of VEH) if (!c.perm[v]) s.fits[v] = false;
      if (c.perm.bike === 3) s.bikeUnsure = true;
      if (land && g.len > 0) {
        const part = landAlong(path.coords.slice(g.i0, g.i1 + 1), land);
        const road = c.k === 'hwy' || c.k === 'road';
        for (const [o, m] of Object.entries(part.owner)) s.land[o] = (s.land[o] || 0) + m;
        if (c.k !== 'hwy') {
          for (const [n, m] of Object.entries(part.zone)) {
            if (bans(n, p.opt.veh, p.opt.plated)) s.banned[n] = (s.banned[n] || 0) + m;
            for (const v of VEH) if (m > 60 && bans(n, v, p.opt.plated)) s.fits[v] = false;
          }
        }
        if (!road) {
          for (const [n, m] of Object.entries(part.wild)) {
            s.wild[n] = (s.wild[n] || 0) + m;
            if (m > 60) for (const v of VEH) s.fits[v] = false;
          }
          s.open += part.open;
          for (const span of part.privateSpans) {
            const last = s.privateSpans[s.privateSpans.length - 1];
            const end = last && last[last.length - 1];
            if (end && end[0] === span[0][0] && end[1] === span[0][1]) last.push(...span.slice(1));
            else s.privateSpans.push(span);
          }
        }
      }
      if (i < path.segs.length - 1) {
        const v = this.head(g.d);
        const code = this.barrier.get(this.vNode[v]);
        if (code && path.segs[i + 1].d !== (g.d ^ 1)) {
          const [lon, lat] = this.nodeOf(v);
          s.gates.push({ m: run + g.len, locked: code !== 1, lon, lat });
        }
      }
      run += g.len;
    });
    return s;
  }

  /** Turn-by-turn cues. */
  cues(path) {
    const out = [];
    const { segs } = path;
    if (!segs.length) return out;
    const at = (m, lon, lat) => ({ m, lon, lat });
    const c0 = path.coords[0];
    const h0 = pointAlong(path.coords, Math.min(15, path.len / 2)).heading;
    out.push({ ...at(0, c0[0], c0[1]), type: 'start', angle: 0, text: `Head ${compass(h0)} on ${this.label(segs[0].e)}` });
    let run = 0;
    for (let i = 1; i < segs.length; i++) {
      const a = segs[i - 1];
      const b = segs[i];
      run += a.len;
      const pos = path.coords[b.i0];
      if (b.d === (a.d ^ 1)) {
        out.push({ ...at(run, pos[0], pos[1]), type: 'uturn', angle: 180, text: `Turn around on ${this.label(b.e)}` });
        continue;
      }
      if (b.e === a.e) continue;
      const v = this.tail(b.d);
      const ang = this.turnBetween(a.d, b.d);
      const abs = Math.abs(ang);
      const others = [];
      for (let q = this.out[v]; q < this.out[v + 1]; q++) {
        const x = this.outE[q];
        const w = this.way(x >> 1);
        if (x === (a.d ^ 1) || x === b.d || w.k === 'foot' || w.k === 'aisle' || w.k === 'race') continue;
        others.push(this.turnBetween(a.d, x));
      }
      const wa = this.way(a.e);
      const wb = this.way(b.e);
      const same = wa.name === wb.name && (wa.name !== '' || wa.k === wb.k);
      const name = this.label(b.e);
      const side = ang < 0 ? 'left' : 'right';
      if (others.length && abs >= 50) {
        const how = abs > 135 ? `Sharp ${side}` : `Turn ${side}`;
        out.push({ ...at(run, pos[0], pos[1]), type: abs > 135 ? `sharp-${side}` : side, angle: ang, text: same && wa.name ? `${how} to stay on ${name}` : `${how} onto ${name}` });
      } else if (others.length) {
        const rivals = others.filter((x) => Math.abs(x) < 55);
        if (rivals.length) {
          const left = rivals.filter((x) => x < ang).length;
          const right = rivals.length - left;
          const keep = left && right ? 'straight' : left ? 'right' : 'left';
          if (keep === 'straight') {
            if (!same) out.push({ ...at(run, pos[0], pos[1]), type: 'straight', angle: ang, text: `Go straight onto ${name}` });
          } else out.push({ ...at(run, pos[0], pos[1]), type: `keep-${keep}`, angle: ang, text: same && wa.name ? `Keep ${keep} to stay on ${name}` : `Keep ${keep} onto ${name}` });
        } else if (!same && wb.name) {
          out.push({ ...at(run, pos[0], pos[1]), type: 'straight', angle: ang, text: `Continue onto ${name}` });
        }
      } else if (!same && wb.name && wa.name) {
        out.push({ ...at(run, pos[0], pos[1]), type: 'straight', angle: ang, text: `Continue onto ${name}` });
      }
    }
    const end = path.coords[path.coords.length - 1];
    out.push({ ...at(path.len, end[0], end[1]), type: 'finish', angle: 0, text: 'Arrive at the end' });
    return out;
  }

  /* ---- search and drawing ---- */

  /** One entry per named trail or road, for search. */
  names() {
    if (this._names) return this._names;
    const m = new Map();
    for (let w = 0; w < this.wTag.length; w++) {
      const i = this.info[this.wTag[w]];
      if (i.k === 'aisle' || i.k === 'foot') continue;
      const t = this.tags[this.wTag[w]];
      const labels = new Set([t.name, t.ref, t.alt_name, t.name_1].filter(Boolean).flatMap((x) => x.split(';').map((y) => y.trim())));
      for (const text of labels) {
        let r = m.get(text);
        if (!r) m.set(text, (r = { text, kind: i.k, len: 0, edges: [], kinds: {} }));
        for (let e = this.wEdge[w]; e < this.wEdge[w + 1]; e++) {
          r.edges.push(e);
          r.len += this.eL[e];
          r.kinds[i.k] = (r.kinds[i.k] || 0) + this.eL[e];
        }
      }
    }
    for (const r of m.values()) r.kind = Object.entries(r.kinds).sort((a, b) => b[1] - a[1])[0][0];
    this._names = [...m.values()];
    return this._names;
  }

  search(q, limit = 12) {
    const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const hit = (s) => {
      const t = s.toLowerCase();
      if (!words.every((w) => t.includes(w))) return 0;
      if (t === words.join(' ')) return 4;
      if (t.startsWith(words[0])) return 3;
      return words.every((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[^a-z0-9]/g, '\\$&')}`).test(t)) ? 2 : 1;
    };
    const out = [];
    for (const n of this.names()) {
      const s = hit(n.text);
      if (s) out.push({ type: 'way', text: n.text, kind: n.kind, len: n.len, edges: n.edges, rank: s * 10 + Math.min(6, n.len / 8000) + (n.kind === 'trail' || n.kind === 'dirt' || n.kind === 'single' ? 2 : 0) });
    }
    for (const [type, name, lon, lat, extra] of this.poi) {
      if (!name) continue;
      const s = hit(name);
      if (s) out.push({ type: 'poi', poi: type, text: name, lon, lat, extra, rank: s * 10 + (type === 'place' ? 7 : 3) });
    }
    out.sort((a, b) => b.rank - a.rank || a.text.localeCompare(b.text));
    return out.slice(0, limit);
  }

  boundsOf(edges) {
    const b = [180, 90, -180, -90];
    for (const e of edges) {
      for (let i = this.eS[e]; i <= this.eE[e]; i++) {
        const n = this.refs[i];
        b[0] = Math.min(b[0], this.lon[n]);
        b[1] = Math.min(b[1], this.lat[n]);
        b[2] = Math.max(b[2], this.lon[n]);
        b[3] = Math.max(b[3], this.lat[n]);
      }
    }
    return b;
  }

  /** Map features, one per OSM way. */
  toGeoJSON() {
    const features = [];
    for (let w = 0; w < this.wTag.length; w++) {
      const i = this.info[this.wTag[w]];
      const line = [];
      for (let r = this.wS[w]; r < this.wS[w + 1]; r++) line.push([this.lon[this.refs[r]], this.lat[this.refs[r]]]);
      const props = { k: i.k, s: i.perm.sxs, t: i.perm.truck, b: i.perm.bike, a: Math.max(...VEH.map((v) => i.perm[v])) ? 1 : 0, r: i.rank };
      const t = this.tags[this.wTag[w]];
      if (t.name) props.n = t.name;
      /* route numbers become markers: brown for BLM, white for highways */
      const m = /^(BLM|US|I|AZ|CA|NV) ?([A-Z]{0,2}\d+[A-Z]?)$/.exec((t.ref || '').split(';')[0].trim());
      if (m) props[m[1] === 'BLM' ? 'm' : 'h'] = m[1] === 'BLM' ? m[2] : `${m[1]} ${m[2]}`;
      if (i.reason) props.p = 1;
      features.push({ type: 'Feature', id: w + 1, properties: props, geometry: { type: 'LineString', coordinates: line } });
    }
    return { type: 'FeatureCollection', features };
  }

  /** Gates, in the form places come in. */
  gates() {
    const out = [];
    for (const [n, code] of this.barrier) if (code !== 3) out.push([code === 1 ? 'gate' : 'locked', '', this.lon[n], this.lat[n]]);
    return out;
  }

  /** The Needles OHV streets as lines. */
  needlesLines() {
    const lines = [];
    for (let e = 0; e < this.eA.length; e++) if (this.eNet[e] === 1) lines.push(this.slice(e, 0, this.eL[e]));
    return lines;
  }
}

/** Drawing priority: 1 motorway ... 5 access road, 6 side street. Controls when a road first appears. */
function rankOf(t, k) {
  if (k === 'aisle') return 7;
  const h = t.highway;
  if (/^(motorway|trunk)/.test(h)) return 1;
  if (/^(primary|secondary)/.test(h)) return 2;
  if (/^(tertiary|unclassified)/.test(h)) return 3;
  if (k === 'trail' || k === 'dirt' || k === 'single') return t.name || t.ref ? 3 : 4;
  if (k === 'foot') return 4;
  return k === 'access' && !t.service ? 5 : 6;
}

/* -------------------------------------------------------------------- land */

/** Live sources for ownership and wilderness. Shared by the app and the build script. */
const BLM_OWNERSHIP = 'https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_SMA_LimitedScale/MapServer/1/query';
const WILDERNESS = 'https://services1.arcgis.com/ERdCHt0sNM6dENSD/arcgis/rest/services/Wilderness_Areas_in_the_United_States/FeatureServer/0/query';
export const OWNER_CODES = ['PVT', 'UND', 'BIA', 'FWS', 'NPS', 'ST', 'LG', 'USBR', 'DOD'];
export function landUrl(code, tolerance = 0.0002) {
  const b = regionBox(500);
  const q = {
    where: code ? `ADMIN_AGENCY_CODE='${code}'` : '1=1',
    outFields: code ? 'ADMIN_AGENCY_CODE,ADMIN_ST' : 'NAME',
    geometry: [b.w, b.s, b.e, b.n].map((v) => v.toFixed(5)).join(','),
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    outSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    geometryPrecision: '5',
    maxAllowableOffset: String(tolerance),
    f: 'geojson'
  };
  return `${code ? BLM_OWNERSHIP : WILDERNESS}?${new URLSearchParams(q)}`;
}

export const OWNERS = {
  private: 'Private land',
  unclear: 'Not classified by BLM',
  tribal: 'Tribal land',
  refuge: 'Wildlife refuge',
  park: 'National Park Service land',
  state: 'State land',
  local: 'County or city land',
  water: 'Bureau of Reclamation land',
  military: 'Military land'
};
const AGENCY = { PVT: 'private', UND: 'unclear', BIA: 'tribal', FWS: 'refuge', NPS: 'park', ST: 'state', LG: 'local', USBR: 'water', DOD: 'military' };

/*
 * Places with vehicle rules of their own, checked December 2026:
 *   nps.gov/moja, Laws and Policies: no UTVs or side-by-sides at all; dirt bikes must be street-legal
 *   ohv.nv.gov, Clark County South: Lake Mead NRA is off limits unless street-legal
 *   fws.gov/refuge/havasu, Rules and Policies: designated roads only, street-legal
 */
export const MOJAVE = 'Mojave National Preserve';
const MEAD = 'Lake Mead National Recreation Area';
const HAVASU = 'Havasu National Wildlife Refuge';
export const ZONES = [MOJAVE, MEAD, HAVASU];

/** Is this kind of vehicle barred from a named area? */
export function bans(name, veh, plated) {
  if ((veh !== 'sxs' && veh !== 'bike') || !ZONES.includes(name)) return false;
  return !plated || (name === MOJAVE && veh === 'sxs');
}

function placeName(owner, lon, lat, state) {
  if (owner === 'tribal') return lat < 34.65 ? 'Chemehuevi Indian Reservation' : 'Fort Mojave Indian Reservation';
  if (owner === 'refuge') return HAVASU;
  if (owner === 'park') return lon < -114.85 ? MOJAVE : MEAD;
  if (owner === 'state') return { AZ: 'Arizona State Trust Land', CA: 'California state land', NV: 'Nevada state land' }[state] || 'State land';
  return '';
}

/** Split state-wide multipolygons and keep the pieces near the region. */
export function regionOnly(fc) {
  const box = regionBox(400);
  const features = [];
  for (const f of fc.features || []) {
    const g = f.geometry;
    if (!g) continue;
    const parts = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const rings of parts) {
      let x0 = 180;
      let x1 = -180;
      let y0 = 90;
      let y1 = -90;
      for (const [x, y] of rings[0] || []) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      if (x1 < box.w || x0 > box.e || y1 < box.s || y0 > box.n) continue;
      features.push({ type: 'Feature', properties: f.properties, geometry: { type: 'Polygon', coordinates: rings } });
    }
  }
  return { type: 'FeatureCollection', features };
}

/** BLM ownership + wilderness GeoJSON in, compact region file out. */
export function packLand(ownership, wilderness, meta = {}) {
  const box = regionBox(400);
  const polys = [];
  const add = (owner, name, rings) => {
    let x0 = 180;
    let x1 = -180;
    let y0 = 90;
    let y1 = -90;
    for (const [x, y] of rings[0]) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    if (x1 < box.w || x0 > box.e || y1 < box.s || y0 > box.n) return;
    const nx = Math.min(x1, Math.max(x0, HOME.lon));
    const ny = Math.min(y1, Math.max(y0, HOME.lat));
    if (!inRegion(nx, ny, 400)) return;
    const packed = [];
    for (const ring of rings) {
      const row = [];
      let px = 0;
      let py = 0;
      for (let i = 0; i < ring.length; i++) {
        const x = Math.round(ring[i][0] * 1e5);
        const y = Math.round(ring[i][1] * 1e5);
        if (i && x === px && y === py) continue;
        row.push(i ? x - px : x, i ? y - py : y);
        px = x;
        py = y;
      }
      if (row.length >= 8) packed.push(row);
    }
    if (packed.length) polys.push([owner, name, packed]);
  };
  const each = (g, fn) => {
    if (!g) return;
    if (g.type === 'Polygon') fn(g.coordinates);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach(fn);
  };
  for (const f of ownership.features || []) {
    const owner = AGENCY[f.properties.ADMIN_AGENCY_CODE];
    if (!owner) continue;
    each(f.geometry, (rings) => {
      if (rings[0] && rings[0].length > 3) add(owner, placeName(owner, rings[0][0][0], rings[0][0][1], f.properties.ADMIN_ST), rings);
    });
  }
  for (const f of wilderness.features || []) {
    each(f.geometry, (rings) => {
      if (rings[0] && rings[0].length > 3) add('wild', f.properties.NAME || 'Wilderness', rings);
    });
  }
  return { v: 1, made: meta.made || new Date().toISOString(), polys };
}

/* Each outline is indexed in thin bands of latitude, so a lookup only touches the few edges level with it. */
const BAND = 0.002;
function rowsOf(rings) {
  let base = 90; // simplified holes can poke a little outside their outline, so take every ring's extent
  let top = -90;
  for (const r of rings) {
    for (let i = 1; i < r.length; i += 2) {
      base = Math.min(base, r[i]);
      top = Math.max(top, r[i]);
    }
  }
  const rows = Array.from({ length: Math.floor((top - base) / BAND) + 1 }, () => []);
  const row = (y) => Math.floor((y - base) / BAND);
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const last = row(Math.max(r[i + 1], r[j + 1]));
      for (let k = row(Math.min(r[i + 1], r[j + 1])); k <= last; k++) rows[k].push(r[j], r[j + 1], r[i], r[i + 1]);
    }
  }
  return { base, rows };
}

export class Land {
  constructor(pack) {
    this.made = pack.made;
    this.tracts = !!pack.tracts; // have the large private tracts been worked out?
    this.polys = pack.polys.map(([owner, name, rings]) => {
      const out = rings.map((row) => {
        const pts = new Float64Array(row.length);
        let x = 0;
        let y = 0;
        for (let i = 0; i < row.length; i += 2) {
          x = i ? x + row[i] : row[0];
          y = i ? y + row[i + 1] : row[1];
          pts[i] = x / 1e5;
          pts[i + 1] = y / 1e5;
        }
        return pts;
      });
      let x0 = 180;
      let x1 = -180;
      let y0 = 90;
      let y1 = -90;
      for (let i = 0; i < out[0].length; i += 2) {
        x0 = Math.min(x0, out[0][i]);
        x1 = Math.max(x1, out[0][i]);
        y0 = Math.min(y0, out[0][i + 1]);
        y1 = Math.max(y1, out[0][i + 1]);
      }
      return { owner, name, rings: out, x0, x1, y0, y1, ...rowsOf(out) };
    });
    this.size = 0.02;
    this.grid = new Map();
    this.polys.forEach((p, i) => {
      for (let a = Math.floor(p.x0 / this.size); a <= Math.floor(p.x1 / this.size); a++) {
        for (let b = Math.floor(p.y0 / this.size); b <= Math.floor(p.y1 / this.size); b++) {
          const k = a * 100003 + b;
          if (!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push(i);
        }
      }
    });
  }

  static #inside(p, x, y) {
    let odd = false;
    const row = p.rows[Math.floor((y - p.base) / BAND)] || [];
    for (let i = 0; i < row.length; i += 4) {
      const yj = row[i + 1];
      const yi = row[i + 3];
      if (yi > y !== yj > y && x < ((row[i] - row[i + 2]) * (y - yi)) / (yj - yi) + row[i + 2]) odd = !odd;
    }
    return odd;
  }

  /** Is a point more than `limit` metres from the outline of a polygon it is in? */
  #clear(lon, lat, index, limit = 60) {
    const p = this.polys[index];
    const dy = limit / (EARTH * RAD);
    const dx = dy / Math.cos(lat * RAD);
    const last = Math.min(p.rows.length - 1, Math.floor((lat + dy - p.base) / BAND));
    for (let k = Math.max(0, Math.floor((lat - dy - p.base) / BAND)); k <= last; k++) {
      const row = p.rows[k];
      for (let i = 0; i < row.length; i += 4) {
        if ((row[i] < lon - dx && row[i + 2] < lon - dx) || (row[i] > lon + dx && row[i + 2] > lon + dx)) continue;
        if (onSegment(lon, lat, row[i], row[i + 1], row[i + 2], row[i + 3]).d <= limit) return false;
      }
    }
    return true;
  }

  /**
   * Owner and wilderness at a point. `owner: null` means none of the mapped owners, which here means BLM.
   * `open` means a large private tract that could pass for public land: see tracts.js.
   */
  at(lon, lat) {
    const list = this.grid.get(Math.floor(lon / this.size) * 100003 + Math.floor(lat / this.size)) || [];
    const res = { owner: null, name: '', index: -1, wild: '', wildIndex: -1, open: false };
    for (const i of list) {
      const p = this.polys[i];
      if (lon < p.x0 || lon > p.x1 || lat < p.y0 || lat > p.y1) continue;
      if (p.owner === 'wild' ? res.wild : p.owner === 'open' ? res.open : res.owner && res.owner !== 'unclear') continue;
      if (!Land.#inside(p, lon, lat)) continue;
      if (p.owner === 'open') res.open = true;
      else if (p.owner === 'wild') {
        res.wild = p.name;
        res.wildIndex = i;
      } else {
        res.owner = p.owner;
        res.name = p.name;
        res.index = i;
      }
    }
    if (res.owner !== 'private') res.open = false; // the outlines are drawn a little loosely
    return res;
  }

  /** Metres from a point to the edge of one polygon. Legal roads often run in slots cut into a wilderness edge. */
  depth(lon, lat, index) {
    const p = this.polys[index];
    if (!p) return 0;
    let best = Infinity;
    for (const r of p.rings) {
      for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
        best = Math.min(best, onSegment(lon, lat, r[j], r[j + 1], r[i], r[i + 1]).d);
      }
    }
    return best;
  }

  /** Wilderness or special-rule area around a point, ignoring roads that only skirt its edge. */
  closure(lon, lat, here = this.at(lon, lat)) {
    return {
      wild: here.wild && this.#clear(lon, lat, here.wildIndex) ? here.wild : '',
      zone: ZONES.includes(here.name) && this.#clear(lon, lat, here.index) ? here.name : ''
    };
  }

  toGeoJSON() {
    return {
      type: 'FeatureCollection',
      features: this.polys.map((p) => ({
        type: 'Feature',
        properties: { o: p.owner, n: p.name },
        geometry: {
          type: 'Polygon',
          coordinates: p.rings.map((r) => {
            const ring = [];
            for (let i = 0; i < r.length; i += 2) ring.push([r[i], r[i + 1]]);
            return ring;
          })
        }
      }))
    };
  }
}

/** Metres of a line on each kind of land, plus the stretches in large private tracts. */
export function landAlong(coords, land, step = 40) {
  const owner = {};
  const wild = {};
  const zone = {};
  const spans = [];
  let total = 0;
  let open = null;
  for (let i = 1; i < coords.length; i++) {
    const [ax, ay] = coords[i - 1];
    const [bx, by] = coords[i];
    const len = dist(ax, ay, bx, by);
    if (!len) continue;
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      const here = land.at(x, y);
      const part = len / n;
      const o = here.owner || 'blm';
      owner[o] = (owner[o] || 0) + part;
      const shut = land.closure(x, y, here);
      if (shut.wild) wild[shut.wild] = (wild[shut.wild] || 0) + part;
      if (shut.zone) zone[shut.zone] = (zone[shut.zone] || 0) + part;
      const p0 = [ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n];
      const p1 = [ax + ((bx - ax) * (k + 1)) / n, ay + ((by - ay) * (k + 1)) / n];
      if (here.open) {
        total += part;
        if (!open) spans.push((open = [p0]));
        open.push(p1);
      } else open = null;
    }
  }
  return { owner, wild, zone, open: total, privateSpans: spans };
}

/* ---------------------------------------------------------------- following */

/** Keeps your place on a route from raw GPS fixes. */
export class Follower {
  constructor(coords, cues) {
    this.coords = coords;
    this.cues = cues;
    this.cum = new Float64Array(coords.length);
    for (let i = 1; i < coords.length; i++) this.cum[i] = this.cum[i - 1] + dist(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    this.total = this.cum[coords.length - 1] || 0;
    this.along = 0;
    this.misses = 0;
    this.started = false;
  }

  #search(lon, lat, lo, hi, fair) {
    let best = null;
    for (let i = 1; i < this.coords.length; i++) {
      if (this.cum[i] < lo || this.cum[i - 1] > hi) continue;
      const [ax, ay] = this.coords[i - 1];
      const [bx, by] = this.coords[i];
      const s = onSegment(lon, lat, ax, ay, bx, by);
      const along = this.cum[i - 1] + (this.cum[i] - this.cum[i - 1]) * s.t;
      const jump = along - this.along;
      /* where a route doubles back on itself, stay on the pass you were already on */
      const score = s.d + (fair ? 0 : jump >= 0 ? jump * 0.01 : -jump * 0.06);
      if (!best || score < best.score) best = { score, d: s.d, along, lon: ax + (bx - ax) * s.t, lat: ay + (by - ay) * s.t };
    }
    return best;
  }

  update(lon, lat, acc = 10) {
    const limit = Math.min(120, Math.max(45, acc * 1.5));
    let hit = this.#search(lon, lat, this.along - 200, this.along + 2500, false);
    if (!hit || hit.d > limit || !this.started) {
      const any = this.#search(lon, lat, 0, this.total, !this.started);
      if (any && (!hit || any.d < hit.d - 5) && any.d <= limit) hit = any;
      else if (!hit) hit = any;
    }
    const on = hit.d <= limit;
    if (on) {
      this.along = hit.along;
      this.misses = 0;
      this.started = true;
    } else this.misses++;
    const left = this.total - this.along;
    const ahead = this.cues.filter((c) => c.type !== 'start' && c.m > this.along + 12);
    const cue = ahead[0] || this.cues[this.cues.length - 1];
    return {
      along: this.along,
      left,
      off: hit.d,
      lon: hit.lon,
      lat: hit.lat,
      offRoute: this.misses >= 3 || (this.misses >= 2 && hit.d > limit * 3) || (!this.started && !on),
      started: this.started,
      cue,
      toCue: Math.max(0, cue.m - this.along),
      next: ahead[1] || null,
      arrived: this.started && on && left < 35
    };
  }
}

/* --------------------------------------------------------------------- GPX */

const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

/** A GPX 1.1 track. Opens in Garmin, onX, Gaia, Trail Tech, Polaris Ride Command and the rest. */
export function toGPX({ name, desc = '', coords, eles = null, cues = null, points = [], times = null, made = new Date() }) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Rio 35" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
    '  <metadata>',
    `    <name>${esc(name)}</name>`
  ];
  if (desc) lines.push(`    <desc>${esc(desc)}</desc>`);
  lines.push('    <copyright author="OpenStreetMap contributors"><license>https://www.openstreetmap.org/copyright</license></copyright>');
  lines.push(`    <time>${made.toISOString()}</time>`, '  </metadata>');
  const wpt = (lon, lat, n, d, sym) => {
    lines.push(`  <wpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}">`, `    <name>${esc(n)}</name>`);
    if (d) lines.push(`    <desc>${esc(d)}</desc>`);
    if (sym) lines.push(`    <sym>${esc(sym)}</sym>`);
    lines.push('  </wpt>');
  };
  for (const p of points) wpt(p.lon, p.lat, p.name, p.desc || '', p.sym || 'Flag, Blue');
  if (cues) {
    cues.forEach((c, i) => {
      if (c.type === 'start' || c.type === 'finish') return;
      wpt(c.lon, c.lat, `${String(i).padStart(2, '0')} ${c.text}`, `Mile ${(c.m / MI).toFixed(1)}`, 'Pin, Blue');
    });
  }
  lines.push('  <trk>', `    <name>${esc(name)}</name>`);
  if (desc) lines.push(`    <desc>${esc(desc)}</desc>`);
  lines.push('    <trkseg>');
  coords.forEach(([lon, lat], i) => {
    const e = eles && eles[i] != null && Number.isFinite(eles[i]) ? `<ele>${eles[i].toFixed(1)}</ele>` : '';
    const t = times && times[i] ? `<time>${new Date(times[i]).toISOString()}</time>` : '';
    lines.push(e || t ? `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}">${e}${t}</trkpt>` : `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`);
  });
  lines.push('    </trkseg>', '  </trk>', '</gpx>', '');
  return lines.join('\n');
}

export const slug = (s) => (s || 'route').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60).toLowerCase() || 'route';

/* --------------------------------------------------------------- formatting */

export function miles(m) {
  const v = m / MI;
  if (v < 0.095) return `${Math.max(0, Math.round(m / FT / 10) * 10)} ft`;
  return `${v < 10 ? v.toFixed(1) : v < 100 ? v.toFixed(1) : Math.round(v)} mi`;
}
export function duration(sec) {
  const min = Math.max(1, Math.round(sec / 60));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}
export const feet = (m) => `${Math.round(m / FT).toLocaleString('en-US')} ft`;
