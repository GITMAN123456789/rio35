/* The map: imagery, trails, land, routes and pins. A thin wrapper around MapLibre. */
import { HOME, RADIUS_M, ZONES, MOJAVE, bans, circle, regionBox } from './engine.js';

const ml = window.maplibregl;
const FONT = ['Rio Label Semibold'];

export const TRAIL_COLOR = {
  hwy: '#ffffff',
  road: '#e4e4e4',
  dirt: '#ffe2b3',
  access: '#ffe9c9',
  trail: '#ff7d1a',
  single: '#38e6ff',
  foot: '#a6e887',
  aisle: '#c9c9c9',
  race: '#ff9ad5'
};
const CASE_COLOR = { hwy: '#2a2a2a', road: '#4c4c4c', dirt: '#5e3c10', access: '#4d3a20', trail: '#3d1d00', single: '#02404a', foot: '#1f3d12', aisle: '#555555', race: '#5c1440' };
export const BRANCH_COLOR = ['#1f78ff', '#0fa968', '#8a5cf6', '#e5484d', '#00a3a3', '#7a6a5a'];
export const ROUTE_COLOR = '#ff2d9b';
const PRIVATE = '#ffd400';
export const CLOSED = '#ff3d30';

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const USGS = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
const TOPO = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
const STREET = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

export const BASES = {
  sat: { label: 'Satellite', note: 'Sharpest', credit: 'Esri, Vantor, Earthstar' },
  usgs: { label: 'Satellite, USGS', note: 'Can be saved offline', credit: 'USGS' },
  topo: { label: 'Topo map', note: 'Contours and place names', credit: 'USGS' },
  street: { label: 'Street map', note: 'OpenStreetMap', credit: '' }
};

/* Which classes of road are drawn at a zoom. Snapping uses the same table, so taps match what you see. */
const RANK_ZOOM = [0, 0, 0, 7, 9, 11, 12, 14]; // whole numbers: the map filters by tile zoom
export const rankAt = (zoom) => {
  let r = 1;
  for (let i = 1; i < RANK_ZOOM.length; i++) if (Math.floor(zoom) >= RANK_ZOOM[i]) r = i;
  return r;
};

const GLIDE = 900; // milliseconds for the live dot, and the map under it, to reach a new fix

const empty = () => ({ type: 'FeatureCollection', features: [] });
const line = (coords, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: coords } });
const point = (lon, lat, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [lon, lat] } });
const fc = (features) => ({ type: 'FeatureCollection', features });

/** Per-kind widths at zooms 8, 12, 15 and 18, optionally widened. */
const WIDTH = {
  hwy: [1.7, 3, 5.5, 10],
  road: [0.6, 1.4, 3, 8],
  dirt: [0.9, 2.1, 3.6, 7],
  access: [0.5, 1.6, 3, 5.5],
  trail: [0.9, 2.3, 4, 7],
  single: [1, 2.1, 3.2, 5],
  foot: [0.5, 1.2, 2, 3.5],
  aisle: [0, 0.5, 1.4, 3],
  race: [0.6, 1.4, 2.6, 5]
};
function widths(plus = [0, 0, 0, 0], times = 1) {
  const at = (i) => ['match', ['get', 'k'], ...Object.entries(WIDTH).flatMap(([k, w]) => [k, +(w[i] * times + plus[i]).toFixed(2)]), 1];
  return ['interpolate', ['exponential', 1.3], ['zoom'], 8, at(0), 12, at(1), 15, at(2), 18, at(3)];
}
const byKind = (table) => ['match', ['get', 'k'], ...Object.entries(table).flat(), '#ffffff'];

const VEH_KEY = { sxs: 's', truck: 't', bike: 'b', all: 'a' };

/* Little pictures for places. Paths drawn on a 24-unit square. */
export const POI = {
  fuel: { label: 'Fuel', d: 'M6 20V6a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v14M4.5 20h12M8 8h5M15 11h1.5a1.5 1.5 0 0 1 1.5 1.5V16a1.4 1.4 0 0 0 2.8 0V9L18 6.5' },
  water: { label: 'Drinking water', d: 'M12 4c3 4 5 6.600 5 9.500a5 5 0 0 1-10 0C7 10.600 9 8 12 4z' },
  spring: { label: 'Spring', d: 'M12 4c3 4 5 6.600 5 9.500a5 5 0 0 1-10 0C7 10.600 9 8 12 4zM5 20.500c2-1 4-1 7 0s5 1 7 0' },
  toilet: { label: 'Toilets', d: 'M8 6.500a1.500 1.500 0 1 0 .01 0M16 6.500a1.500 1.500 0 1 0 .01 0M6 10h4v5H9v5H7v-5H6zM16 10l2.500 6H17v4h-2v-4h-1.500z' },
  hospital: { label: 'Hospital', d: 'M9.500 4.500h5v5h5v5h-5v5h-5v-5h-5v-5h5z' },
  camp: { label: 'Camping', d: 'M12 5 3.500 19.500h17zM12 12l-3.500 7.500M12 12l3.500 7.500' },
  picnic: { label: 'Picnic area', d: 'M5 9h14M3.500 13.500h17M8 9l-3 10M16 9l3 10' },
  view: { label: 'Viewpoint', d: 'M3 12c2.500-4 5.500-6 9-6s6.500 2 9 6c-2.500 4-5.500 6-9 6s-6.500-2-9-6zM12 9.500a2.500 2.500 0 1 0 .01 0' },
  peak: { label: 'Peak', d: 'M3 19 9.500 7l4 7 2-3L21 19z' },
  mine: { label: 'Mine: keep out of openings', d: 'M5 19 15 9M11 5.500c4 0 7 3 7.500 7.500M9 7.500 16.500 15' },
  history: { label: 'Historic site', d: 'M4 9.500 12 5l8 4.500zM6 10v8M10 10v8M14 10v8M18 10v8M4 19.500h16' },
  ramp: { label: 'Boat ramp', d: 'M4 13h16l-2.500 4h-11zM8 13V7l6 2.500M3.500 20.500c2-1 4-1 6 0s4 1 6 0 3.500-1 5 0' },
  gate: { label: 'Gate', d: 'M4.500 5v14.500M19.500 5v14.500M4.500 8.500h15M4.500 16h15M4.500 16l15-7.500' },
  locked: { label: 'Gate, marked locked or private', d: 'M7 11V8.500a5 5 0 0 1 10 0V11M5.500 11h13v8.500h-13z' },
  trailhead: { label: 'Trailhead or staging area', d: 'M12 21V4M12 5.500h6l2 2-2 2h-6zM12 11.500H6.500l-2 2 2 2H12z' }
};

function badge(d, bg, fg) {
  const c = document.createElement('canvas');
  c.width = c.height = 60;
  const g = c.getContext('2d');
  g.scale(2.5, 2.5);
  g.beginPath();
  g.arc(12, 12, 11, 0, 7);
  g.fillStyle = bg;
  g.fill();
  g.lineWidth = 1.2;
  g.strokeStyle = 'rgba(0,0,0,.35)';
  g.stroke();
  g.translate(12, 12);
  g.scale(0.66, 0.66);
  g.translate(-12, -12);
  g.strokeStyle = fg;
  g.lineWidth = 2.3;
  g.lineJoin = g.lineCap = 'round';
  g.stroke(new Path2D(d));
  return g.getImageData(0, 0, 60, 60);
}
/** A stretchable route marker: brown post for BLM numbers, white plate for highways. */
function plate(bg, edge) {
  const c = document.createElement('canvas');
  c.width = 72;
  c.height = 54;
  const g = c.getContext('2d');
  const box = (inset, r) => {
    g.beginPath();
    g.moveTo(inset + r, inset);
    g.arcTo(72 - inset, inset, 72 - inset, 54 - inset, r);
    g.arcTo(72 - inset, 54 - inset, inset, 54 - inset, r);
    g.arcTo(inset, 54 - inset, inset, inset, r);
    g.arcTo(inset, inset, 72 - inset, inset, r);
    g.closePath();
  };
  box(2, 11);
  g.fillStyle = bg;
  g.fill();
  box(6, 8);
  g.strokeStyle = edge;
  g.lineWidth = 2.5;
  g.stroke();
  return { data: g.getImageData(0, 0, 72, 54), opt: { pixelRatio: 3, stretchX: [[24, 48]], stretchY: [[20, 34]], content: [15, 8, 57, 46] } };
}
function chevron() {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.strokeStyle = '#ffffff';
  g.lineWidth = 5;
  g.lineJoin = g.lineCap = 'round';
  g.beginPath();
  g.moveTo(12, 8);
  g.lineTo(21, 16);
  g.lineTo(12, 24);
  g.stroke();
  return g.getImageData(0, 0, 32, 32);
}

export class TrailMap {
  constructor(el, on = {}) {
    this.el = el;
    this.on = on;
    this.pins = new Map();
    this.insets = () => ({ top: 80, right: 60, bottom: 220, left: 20 });
    this.base = 'sat';
    this.you = null;
    this.fingers = 0;
    this.quietUntil = 0;
  }

  async start(view, base = 'sat') {
    this.base = base;
    const raster = (tiles, maxzoom) => ({ type: 'raster', tiles: [tiles], tileSize: 256, maxzoom });
    const b = regionBox(60000);
    const vis = (name) => ({ visibility: name === base ? 'visible' : 'none' });
    const style = {
      version: 8,
      sources: {
        sat: raster(ESRI, 18),
        usgs: raster(USGS, 16),
        topo: raster(TOPO, 16),
        street: raster(STREET, 19)
      },
      layers: [
        { id: 'ground', type: 'background', paint: { 'background-color': '#b89c7c' } },
        { id: 'base-sat', type: 'raster', source: 'sat', layout: vis('sat'), paint: { 'raster-fade-duration': 150 } },
        { id: 'base-usgs', type: 'raster', source: 'usgs', layout: vis('usgs'), paint: { 'raster-fade-duration': 150 } },
        { id: 'base-topo', type: 'raster', source: 'topo', layout: vis('topo'), paint: { 'raster-fade-duration': 150 } },
        { id: 'base-street', type: 'raster', source: 'street', layout: vis('street'), paint: { 'raster-fade-duration': 150 } }
      ]
    };
    const opts = {
      container: this.el,
      style,
      minZoom: 6.5,
      maxZoom: 19,
      maxPitch: 70,
      maxBounds: [[b.w - 0.6, b.s - 0.6], [b.e + 0.6, b.n + 0.6]],
      attributionControl: false,
      clickTolerance: 6,
      dragRotate: true,
      renderWorldCopies: false,
      fadeDuration: 120,
      localIdeographFontFamily: false,
      ...(view || { bounds: this.ringBounds(), fitBoundsOptions: { padding: this.insets() } })
    };
    const map = (this.map = new ml.Map(opts));
    map.touchZoomRotate.enableRotation();
    map.keyboard.enable();
    await new Promise((ok, no) => {
      map.once('style.load', ok);
      map.once('error', (e) => {
        if (/webgl/i.test(String(e.error && e.error.message))) no(e.error);
      });
    });
    this.#layers();
    this.#taps();
    map.on('move', () => this.on.move && this.on.move());
    map.on('moveend', () => this.on.moveend && this.on.moveend());
    map.on('dragstart', () => this.on.drag && this.on.drag(this.fingers));
    map.on('zoomstart', (e) => e.originalEvent && this.#hush(700));
    map.on('error', (e) => {
      if (e.sourceId === 'sat' && this.on.tileError) this.on.tileError();
    });
    return this;
  }

  ringBounds() {
    const b = regionBox(1500);
    return [[b.w, b.s], [b.e, b.n]];
  }

  /* ---- layers ---- */

  #layers() {
    const { map } = this;
    const src = (id, extra = {}) => map.addSource(id, { type: 'geojson', data: empty(), ...extra });
    for (const id of ['needles', 'whole', 'alts', 'route', 'route-priv', 'branches', 'subs', 'branch-tags', 'track', 'imported', 'here', 'leads']) src(id);
    src('trails', { tolerance: 0.4, buffer: 64 });
    src('land', { tolerance: 0.3 });
    src('places');

    map.addImage('chevron', chevron(), { pixelRatio: 2.4 });
    for (const [id, bg, edge] of [['plate-blm', '#4c2f16', 'rgba(255,255,255,.75)'], ['plate-hwy', '#ffffff', '#21170e']]) {
      const im = plate(bg, edge);
      map.addImage(id, im.data, im.opt);
    }
    for (const [k, v] of Object.entries(POI)) map.addImage(`poi-${k}`, badge(v.d, k === 'mine' || k === 'hospital' ? '#a3231a' : '#ffffff', k === 'mine' || k === 'hospital' ? '#ffffff' : '#4c2f16'), { pixelRatio: 2.4 });

    const ring = circle(HOME.lon, HOME.lat, RADIUS_M);
    map.addSource('ring', { type: 'geojson', data: line(ring) });
    map.addSource('mask', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[-125, 28], [-105, 28], [-105, 42], [-125, 42], [-125, 28]], ring.slice().reverse()] } } });

    const add = (l) => map.addLayer(l);
    const owner = (...o) => ['in', ['get', 'o'], ['literal', o]];

    /* land */
    const other = { tribal: '#b78bff', refuge: '#19c5b5', park: '#58b957', state: '#5fb4ff', local: '#d9d9d9', water: '#5a7dff', military: '#ff8a7a' };
    add({ id: 'land-other', type: 'fill', source: 'land', filter: owner(...Object.keys(other)), paint: { 'fill-color': ['match', ['get', 'o'], ...Object.entries(other).flat(), '#fff'], 'fill-opacity': 0.26 } });
    add({ id: 'land-other-line', type: 'line', source: 'land', filter: owner(...Object.keys(other)), paint: { 'line-color': ['match', ['get', 'o'], ...Object.entries(other).flat(), '#fff'], 'line-width': 1.4, 'line-opacity': 0.9 } });
    add({ id: 'land-private', type: 'fill', source: 'land', filter: owner('open'), paint: { 'fill-color': PRIVATE, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.42, 14, 0.32, 17, 0.22] } });
    add({ id: 'land-private-line', type: 'line', source: 'land', filter: owner('open'), paint: { 'line-color': PRIVATE, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 14, 2.2], 'line-opacity': 0.95 } });
    add({ id: 'wild', type: 'fill', source: 'land', filter: owner('wild'), paint: { 'fill-color': '#c01515', 'fill-opacity': 0.13 } });
    add({ id: 'wild-line', type: 'line', source: 'land', filter: owner('wild'), paint: { 'line-color': '#ff5a4a', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 14, 2.2], 'line-dasharray': [3, 2] } });

    /* parks and refuges that bar the chosen vehicle, filled in by setFilter */
    add({ id: 'ban', type: 'fill', source: 'land', filter: ['literal', false], paint: { 'fill-color': '#c01515', 'fill-opacity': 0.13 } });
    add({ id: 'ban-line', type: 'line', source: 'land', filter: ['literal', false], paint: { 'line-color': '#ff5a4a', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 14, 2.2], 'line-dasharray': [3, 2] } });

    add({ id: 'mask', type: 'fill', source: 'mask', paint: { 'fill-color': '#1a110a', 'fill-opacity': 0.58, 'fill-antialias': false } });

    /* trails */
    const order = ['-', 9, ['get', 'r']];
    const round = { 'line-cap': 'round', 'line-join': 'round' };
    add({ id: 'needles', type: 'line', source: 'needles', minzoom: 11, layout: round, paint: { 'line-color': '#21e39a', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 5, 15, 12, 18, 24], 'line-opacity': 0.75 } });
    add({ id: 't-context', type: 'line', source: 'trails', layout: round, paint: { 'line-color': '#ffffff', 'line-width': widths(undefined, 0.6), 'line-opacity': 0.55 } });
    add({ id: 't-case', type: 'line', source: 'trails', layout: { ...round, 'line-sort-key': order }, paint: { 'line-color': byKind(CASE_COLOR), 'line-width': widths([0.9, 1.7, 2.4, 3]), 'line-opacity': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 12, 0.85] } });
    const solid = (id, kinds, extra = {}) => add({ id, type: 'line', source: 'trails', layout: { ...round, 'line-sort-key': order }, paint: { 'line-color': byKind(TRAIL_COLOR), 'line-width': widths() }, ...extra, metadata: { kinds } });
    const dashed = (id, kinds, dash) => add({ id, type: 'line', source: 'trails', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': byKind(TRAIL_COLOR), 'line-width': widths(), 'line-dasharray': dash }, metadata: { kinds } });
    dashed('t-foot', ['foot'], [1, 1.4]);
    add({ id: 't-closed', type: 'line', source: 'trails', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': CLOSED, 'line-width': widths([0.4, 0.4, 0.4, 0], 0.95), 'line-dasharray': [0.9, 1.1] } });
    dashed('t-access', ['access', 'aisle'], [4, 1.2]);
    solid('t-road', ['road', 'race']);
    solid('t-dirt', ['dirt']);
    solid('t-trail', ['trail']);
    dashed('t-unsure', ['single'], [2, 1.3]);
    solid('t-single', ['single']);
    solid('t-hwy', ['hwy']);

    add({ id: 'ring', type: 'line', source: 'ring', paint: { 'line-color': '#ffffff', 'line-width': 1.6, 'line-opacity': 0.9 } });

    /* selections and routes */
    const w = (a, b, c) => ['interpolate', ['linear'], ['zoom'], 8, a, 13, b, 17, c];
    add({ id: 'whole', type: 'line', source: 'whole', layout: round, paint: { 'line-color': '#ffffff', 'line-width': w(4, 9, 16), 'line-opacity': 0.55 } });
    add({ id: 'imported-case', type: 'line', source: 'imported', layout: round, paint: { 'line-color': '#ffffff', 'line-width': w(4, 6.5, 9) } });
    add({ id: 'imported', type: 'line', source: 'imported', layout: round, paint: { 'line-color': '#1f78ff', 'line-width': w(2.2, 4, 6) } });
    add({ id: 'alts', type: 'line', source: 'alts', layout: round, paint: { 'line-color': '#ffffff', 'line-width': w(2.4, 4, 7), 'line-opacity': 0.75, 'line-dasharray': [1.4, 1.4] } });
    add({ id: 'route-case', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#ffffff', 'line-width': w(5, 9, 14) } });
    add({ id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': ROUTE_COLOR, 'line-width': w(3.2, 6, 10) } });
    add({ id: 'route-priv', type: 'line', source: 'route-priv', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': PRIVATE, 'line-width': w(1.4, 2.6, 4.5), 'line-dasharray': [1.6, 1.6] } });
    add({ id: 'route-arrows', type: 'symbol', source: 'route', minzoom: 11, layout: { 'symbol-placement': 'line', 'symbol-spacing': 90, 'icon-image': 'chevron', 'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.55, 16, 0.95], 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
    add({ id: 'track', type: 'line', source: 'track', layout: round, paint: { 'line-color': '#0a7cff', 'line-width': w(2, 3.5, 6), 'line-dasharray': [0.4, 1.6] } });
    add({ id: 'subs-case', type: 'line', source: 'subs', layout: round, paint: { 'line-color': '#ffffff', 'line-width': w(3, 5, 8), 'line-opacity': 0.8 } });
    add({ id: 'subs', type: 'line', source: 'subs', layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': w(1.8, 3, 5), 'line-dasharray': [1.8, 1] } });
    add({ id: 'branches-case', type: 'line', source: 'branches', layout: round, paint: { 'line-color': '#ffffff', 'line-width': w(5, 9, 14) } });
    add({ id: 'branches', type: 'line', source: 'branches', layout: round, paint: { 'line-color': ['get', 'c'], 'line-width': w(3.2, 6, 10) } });
    add({ id: 'leads', type: 'line', source: 'leads', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 2.5, 'line-dasharray': [0.2, 2] } });

    /* words and places */
    const halo = { 'text-color': '#ffffff', 'text-halo-color': 'rgba(24,14,6,.88)', 'text-halo-width': 1.7 };
    add({ id: 't-label', type: 'symbol', source: 'trails', minzoom: 10.5, layout: { 'symbol-placement': 'line', 'symbol-spacing': 330, 'text-field': ['get', 'n'], 'text-font': FONT, 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 12, 16, 15], 'text-max-angle': 55, 'text-padding': 6, 'symbol-sort-key': ['get', 'r'] }, paint: halo });
    const marker = (id, key, img, ink, zoom, gap) => add({ id, type: 'symbol', source: 'trails', minzoom: zoom, layout: { 'symbol-placement': 'line', 'symbol-spacing': gap, 'text-field': ['get', key], 'text-font': FONT, 'text-size': 12.5, 'text-rotation-alignment': 'viewport', 'icon-rotation-alignment': 'viewport', 'icon-image': img, 'icon-text-fit': 'both', 'icon-text-fit-padding': [1, 3, 1, 3], 'text-padding': 4, 'icon-padding': 4, 'symbol-sort-key': ['get', 'r'] }, paint: { 'text-color': ink } });
    marker('t-mark', 'm', 'plate-blm', '#ffffff', 11, 420);
    marker('t-shield', 'h', 'plate-hwy', '#21170e', 8.5, 520);
    add({ id: 'wild-label', type: 'symbol', source: 'land', minzoom: 9.4, filter: owner('wild'), layout: { 'text-field': ['concat', ['get', 'n'], '\nno motor vehicles'], 'text-font': FONT, 'text-size': 12, 'text-max-width': 9, 'text-padding': 12 }, paint: { ...halo, 'text-color': '#ffc9c2' } });
    add({ id: 'ban-label', type: 'symbol', source: 'land', minzoom: 8.6, filter: ['literal', false], layout: { 'text-field': ['get', 'n'], 'text-font': FONT, 'text-size': 12, 'text-max-width': 9, 'text-padding': 40 }, paint: { ...halo, 'text-color': '#ffc9c2' } });
    add({ id: 'land-other-label', type: 'symbol', source: 'land', minzoom: 9.4, filter: ['all', owner('tribal', 'refuge', 'park'), ['!=', ['get', 'n'], '']], layout: { 'text-field': ['get', 'n'], 'text-font': FONT, 'text-size': 12, 'text-max-width': 9, 'text-padding': 30 }, paint: { ...halo, 'text-color': '#eadcff' } });
    add({ id: 'gate', type: 'symbol', source: 'places', minzoom: 13, filter: ['in', ['get', 't'], ['literal', ['gate', 'locked']]], layout: { 'icon-image': ['concat', 'poi-', ['get', 't']], 'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.6, 16, 0.9], 'icon-padding': 1, 'text-field': ['step', ['zoom'], '', 14.5, ['get', 'n']], 'text-font': FONT, 'text-size': 12.5, 'text-offset': [0, 1.2], 'text-anchor': 'top', 'text-optional': true, 'text-max-width': 9 }, paint: halo });
    add({ id: 'poi', type: 'symbol', source: 'places', minzoom: 10, filter: ['!', ['in', ['get', 't'], ['literal', ['place', 'gate', 'locked']]]], layout: { 'icon-image': ['concat', 'poi-', ['get', 't']], 'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.62, 14, 1], 'icon-padding': 1, 'text-field': ['step', ['zoom'], '', 12.5, ['get', 'n']], 'text-font': FONT, 'text-size': 12.5, 'text-offset': [0, 1.25], 'text-anchor': 'top', 'text-optional': true, 'text-max-width': 9, 'symbol-sort-key': ['get', 's'] }, paint: halo });
    add({ id: 'place', type: 'symbol', source: 'places', filter: ['==', ['get', 't'], 'place'], layout: { 'text-field': ['step', ['zoom'], ['case', ['<=', ['get', 's'], 1], ['get', 'n'], ''], 9.5, ['case', ['<=', ['get', 's'], 3], ['get', 'n'], ''], 11.5, ['get', 'n']], 'text-font': FONT, 'text-size': ['interpolate', ['linear'], ['zoom'], 8, ['case', ['<=', ['get', 's'], 1], 14, 12], 14, ['case', ['<=', ['get', 's'], 1], 20, 15]], 'text-max-width': 8, 'text-padding': 4, 'symbol-sort-key': ['get', 's'] }, paint: { ...halo, 'text-halo-width': 2 } });
    add({ id: 'branch-tags', type: 'symbol', source: 'branch-tags', layout: { 'text-field': ['get', 'l'], 'text-font': FONT, 'text-size': 15, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': 'rgba(0,0,0,0)' } });
    add({ id: 'here', type: 'fill', source: 'here', paint: { 'fill-color': '#0a7cff', 'fill-opacity': 0.16, 'fill-outline-color': '#0a7cff' } });
    this.setFilter({ veh: 'sxs', kinds: null });
  }

  #data(id, data) {
    const s = this.map.getSource(id);
    if (s) s.setData(data);
  }

  setTrails(geojson) {
    this.#data('trails', geojson);
  }
  setNeedles(lines) {
    this.#data('needles', fc(lines.map((c) => line(c))));
  }
  setLand(geojson) {
    this.#data('land', geojson);
  }
  /** Rows of [type, name, lon, lat, extra], as in the data file. */
  setPlaces(poi) {
    const size = { city: 0, town: 1, village: 2, hamlet: 3, neighbourhood: 4, suburb: 4, locality: 5 };
    this.#data('places', fc(poi.map(([t, n, lon, lat, extra]) => point(lon, lat, { t, n: t === 'peak' && extra ? `${n}\n${Math.round(extra / 0.3048).toLocaleString('en-US')} ft` : n, s: t === 'place' ? (n === HOME.name ? 1 : (size[extra] ?? 5)) : t === 'fuel' || t === 'water' || t === 'camp' || t === 'trailhead' ? 1 : 3 }))));
  }

  /** Show what a vehicle can use. `kinds` limits it further to certain types of trail. */
  setFilter({ veh, plated = false, unconfirmed = false, kinds = null, onlySingle = false }) {
    const { map } = this;
    const shut = ['in', ['get', 'n'], ['literal', ZONES.filter((n) => bans(n, veh, plated))]];
    for (const id of ['ban', 'ban-line', 'ban-label']) map.setFilter(id, shut);
    map.setLayoutProperty('ban-label', 'text-field', ['concat', ['get', 'n'], ['match', ['get', 'n'], MOJAVE, veh === 'sxs' ? '\nno side-by-sides' : '\nstreet-legal only', '\nstreet-legal only']]);
    const key = VEH_KEY[veh];
    /* 'All' draws everything, with ways closed to every motor vehicle kept apart */
    const open = veh === 'all' ? ['any', ['==', ['get', 'a'], 1], ['==', ['get', 'k'], 'race']] : ['>', ['get', key], 0];
    const sure = veh === 'bike' || veh === 'all' ? ['!=', ['get', 'b'], 3] : true;
    const pick = (list) => list.filter((k) => (!kinds || kinds.includes(k)) && (!onlySingle || k === 'single'));
    const has = (list) => ['in', ['get', 'k'], ['literal', pick(list)]];
    const visible = ['step', ['zoom'], ['<=', ['get', 'r'], 2], ...RANK_ZOOM.flatMap((z, i) => (i > 2 ? [z, ['<=', ['get', 'r'], i]] : []))];
    const f = (...tests) => ['all', visible, ...tests.filter((x) => x !== true)];
    this.kindsShown = pick(['hwy', 'road', 'dirt', 'access', 'trail', 'single', 'foot', 'aisle', 'race']);
    map.setFilter('t-case', f(open, has(['hwy', 'road', 'dirt', 'access', 'trail', 'single', 'race']), sure === true ? true : ['any', ['!=', ['get', 'k'], 'single'], sure]));
    map.setFilter('t-road', f(open, has(['road', 'race'])));
    map.setFilter('t-hwy', f(open, has(['hwy'])));
    map.setFilter('t-dirt', f(open, has(['dirt'])));
    map.setFilter('t-trail', f(open, has(['trail'])));
    map.setFilter('t-access', f(open, has(['access', 'aisle'])));
    map.setFilter('t-closed', f(veh === 'all' ? ['==', ['get', 'a'], 0] : ['literal', false], has(['hwy', 'road', 'dirt', 'access', 'trail', 'single', 'aisle'])));
    map.setFilter('t-foot', f(veh === 'all' ? true : ['literal', false], has(['foot'])));
    map.setFilter('t-single', f(open, sure, has(['single'])));
    map.setFilter('t-unsure', veh === 'bike' || veh === 'all' ? f(['==', ['get', 'b'], 3], has(['single'])) : ['literal', false]);
    map.setPaintProperty('t-unsure', 'line-opacity', veh === 'bike' && !unconfirmed ? 0.62 : 1);
    map.setFilter('t-context', veh === 'all' ? ['literal', false] : ['all', ['==', ['get', 'k'], 'hwy'], ['<=', ['get', 'r'], 1], ['==', ['get', key], 0]]);
    const named = veh === 'all' ? true : ['any', open, ['==', ['get', 'r'], 1]];
    const lines = has(['hwy', 'road', 'dirt', 'access', 'trail', 'single', 'foot']);
    for (const [id, key] of [['t-label', 'n'], ['t-mark', 'm'], ['t-shield', 'h']]) map.setFilter(id, f(['has', key], named, lines));
    this.show('needles', veh !== 'truck' && !onlySingle);
  }

  /** Dim the network while one route or branch is the subject. */
  setQuiet(on) {
    for (const id of ['t-road', 't-dirt', 't-trail', 't-access', 't-single', 't-hwy', 't-foot', 't-closed']) this.map.setPaintProperty(id, 'line-opacity', on ? 0.55 : 1);
  }

  show(group, on) {
    const ids = {
      private: ['land-private', 'land-private-line', 'route-priv'],
      wild: ['wild', 'wild-line', 'wild-label', 'ban', 'ban-line', 'ban-label'],
      other: ['land-other', 'land-other-line', 'land-other-label'],
      places: ['poi', 'gate', 'place'],
      labels: ['t-label', 't-mark', 't-shield'],
      needles: ['needles']
    }[group];
    for (const id of ids) this.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }

  setBase(name) {
    this.base = name;
    for (const k of Object.keys(BASES)) this.map.setLayoutProperty(`base-${k}`, 'visibility', k === name ? 'visible' : 'none');
    const pale = name === 'topo' || name === 'street';
    this.map.setPaintProperty('mask', 'fill-opacity', pale ? 0.4 : 0.58);
    this.map.setPaintProperty('ring', 'line-color', pale ? '#4c2f16' : '#ffffff');
  }

  setTerrain(on) {
    const { map } = this;
    this.#hush(1000);
    if (on) {
      if (!map.getSource('dem')) map.addSource('dem', { type: 'raster-dem', tiles: [DEM], tileSize: 256, maxzoom: 13, encoding: 'terrarium' });
      map.setTerrain({ source: 'dem', exaggeration: 1.35 });
      if (map.getPitch() < 30) map.easeTo({ pitch: 58, duration: 900 });
    } else {
      map.setTerrain(null);
      map.easeTo({ pitch: 0, bearing: 0, duration: 700 });
    }
  }

  /* ---- routes, branches, pins ---- */

  drawRoute(coords, { alts = [], priv = [] } = {}) {
    this.#data('route', coords && coords.length > 1 ? fc([line(coords)]) : empty());
    this.#data('alts', fc(alts.filter((c) => c && c.length > 1).map((c) => line(c))));
    this.#data('route-priv', fc((priv || []).map((c) => line(c))));
  }
  drawBranches(list, subs = []) {
    this.#data('branches', fc(list.map((b) => line(b.coords, { c: b.color }))));
    this.#data('subs', fc(subs.map((b) => line(b.coords, { c: b.color }))));
  }
  drawWhole(lines) {
    this.#data('whole', fc(lines.map((c) => line(c))));
  }
  drawTrack(coords) {
    this.#data('track', coords && coords.length > 1 ? fc([line(coords)]) : empty());
  }
  drawImported(coords) {
    this.#data('imported', coords && coords.length > 1 ? fc([line(coords)]) : empty());
  }
  drawLeads(pairs) {
    this.#data('leads', fc(pairs.map((c) => line(c))));
  }

  /**
   * Keep a set of pins in step with a list.
   * Each: { id, lon, lat, html, cls, label, drag(lngLat), tap() }
   */
  setPins(group, list) {
    const old = this.pins.get(group) || new Map();
    const next = new Map();
    for (const p of list) {
      let m = old.get(p.id);
      if (m && m.sig !== `${p.cls}|${p.html}|${!!p.drag}`) {
        m.marker.remove();
        m = null;
      }
      if (!m) {
        const el = document.createElement(p.tap ? 'button' : 'div');
        el.className = `pin ${p.cls || ''}`;
        el.innerHTML = p.html || '';
        const marker = new ml.Marker({ element: el, draggable: !!p.drag, anchor: p.anchor || 'center', offset: p.offset || [0, 0] });
        m = { marker, el, sig: `${p.cls}|${p.html}|${!!p.drag}` };
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          if (m.tap && !m.dragging) m.tap();
        });
        /* Presses must still reach the map: that is how it starts dragging a pin, or panning past one. */
        el.addEventListener('dblclick', (e) => e.stopPropagation());
        marker.on('dragstart', () => (m.dragging = true));
        marker.on('dragend', () => {
          const at = marker.getLngLat();
          setTimeout(() => (m.dragging = false), 60);
          if (m.drag) m.drag(at.lng, at.lat);
        });
        marker.setLngLat([p.lon, p.lat]).addTo(this.map);
      } else if (!m.dragging) m.marker.setLngLat([p.lon, p.lat]);
      m.tap = p.tap;
      m.drag = p.drag;
      if (p.label) m.el.setAttribute('aria-label', p.label);
      next.set(p.id, m);
      old.delete(p.id);
    }
    for (const m of old.values()) m.marker.remove();
    this.pins.set(group, next);
  }

  /** Where you are. The dot glides from fix to fix, and its arrow points the way you face. */
  setYou(pos) {
    if (!pos) {
      if (this.you) {
        cancelAnimationFrame(this.you.frame);
        this.you.marker.remove();
      }
      this.you = null;
      this.#data('here', empty());
      return;
    }
    const to = [pos.lon, pos.lat];
    if (!this.you) {
      const el = document.createElement('div');
      el.className = 'pin you';
      el.innerHTML = '<i class="cone"></i><i class="dot"></i>';
      el.setAttribute('role', 'img');
      const marker = new ml.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'viewport' }).setLngLat(to).addTo(this.map);
      el.setAttribute('aria-label', 'You are here');
      this.you = { marker, el, to, frame: 0 };
    }
    const { you } = this;
    const has = pos.heading != null && !Number.isNaN(pos.heading);
    you.el.querySelector('.cone').style.display = has ? '' : 'none';
    if (has) you.marker.setRotation(pos.heading);
    if (to[0] === you.to[0] && to[1] === you.to[1]) return;
    you.to = to;
    cancelAnimationFrame(you.frame);
    const from = you.marker.getLngLat();
    const a = this.map.project(from);
    const b = this.map.project(to);
    if (Math.hypot(a.x - b.x, a.y - b.y) > 400 || matchMedia('(prefers-reduced-motion: reduce)').matches) you.marker.setLngLat(to);
    else {
      const start = performance.now();
      const step = (t) => {
        const k = Math.min(1, Math.max(0, (t - start) / GLIDE));
        you.marker.setLngLat([from.lng + (to[0] - from.lng) * k, from.lat + (to[1] - from.lat) * k]);
        if (k < 1) you.frame = requestAnimationFrame(step);
      };
      you.frame = requestAnimationFrame(step);
    }
    this.#data('here', pos.acc > 12 && pos.acc < 4000 ? { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circle(pos.lon, pos.lat, pos.acc, 48)] } } : empty());
  }

  /* ---- camera ---- */

  get zoom() {
    return this.map.getZoom();
  }
  /** Ground metres covered by a number of screen points at the middle of the map. */
  metres(px) {
    return (px * 40075016.686 * Math.cos((this.map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** this.map.getZoom());
  }
  fit(coords, { max = 15.5, pad = 26, animate = true } = {}) {
    if (!coords.length) return;
    const b = [180, 90, -180, -90];
    for (const [x, y] of coords) {
      b[0] = Math.min(b[0], x);
      b[1] = Math.min(b[1], y);
      b[2] = Math.max(b[2], x);
      b[3] = Math.max(b[3], y);
    }
    this.fitBox(b, { max, pad, animate });
  }
  fitBox(b, { max = 15.5, pad = 26, animate = true } = {}) {
    if (this.on.steer) this.on.steer();
    const i = this.insets();
    const w = this.el.clientWidth;
    const h = this.el.clientHeight;
    const p = { top: i.top + pad, right: i.right + pad, bottom: i.bottom + pad, left: i.left + pad };
    /* never let padding eat the whole map on a small or landscape screen */
    const kx = Math.min(1, (w * 0.72) / (p.left + p.right));
    const ky = Math.min(1, (h * 0.72) / (p.top + p.bottom));
    this.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: p.top * ky, bottom: p.bottom * ky, left: p.left * kx, right: p.right * kx }, maxZoom: max, bearing: this.map.getBearing(), duration: animate ? 700 : 0 });
  }
  /** Keep the map on you. Never fights a finger or a zoom in progress. */
  track(pos, { zoom, bearing, duration = GLIDE } = {}) {
    if (this.fingers || Date.now() < this.quietUntil) return;
    if (zoom != null) this.#hush(duration);
    this.map.easeTo({ center: [pos.lon, pos.lat], offset: this.offset(), duration, easing: (t) => t, ...(zoom != null ? { zoom } : {}), ...(bearing != null ? { bearing } : {}) });
  }
  #hush(ms) {
    this.quietUntil = Date.now() + ms;
  }
  /** Offset that puts a point in the middle of the uncovered part of the map. */
  offset() {
    const i = this.insets();
    return [(i.left - i.right) / 2, (i.top - i.bottom) / 2];
  }
  /** Straight down and north up, at once, so a zoom that follows can't be cut off halfway. */
  level() {
    this.map.stop();
    this.map.jumpTo({ bearing: 0, pitch: this.map.getTerrain() ? 50 : 0 });
  }
  go(lon, lat, zoom = null) {
    if (this.on.steer) this.on.steer();
    this.map.easeTo({ center: [lon, lat], zoom: zoom ?? this.map.getZoom(), offset: this.offset(), duration: 700 });
  }

  /* ---- touch: tap, double-tap (zoom only) and press-and-hold ---- */

  #taps() {
    const { map } = this;
    let pending = null;
    let held = 0;
    let doubled = 0;
    let lifted = null;
    const flush = () => {
      if (!pending) return;
      const p = pending;
      pending = null;
      clearTimeout(p.timer);
      if (this.on.tap) this.on.tap(p.lngLat.lng, p.lngLat.lat, p.point);
    };
    map.on('click', (e) => {
      if (Date.now() - held < 700 || Date.now() - doubled < 450) return;
      if (pending) {
        const near = Math.hypot(e.point.x - pending.point.x, e.point.y - pending.point.y) < 34;
        if (near) {
          /* second tap in the same spot: a zoom, not two points */
          clearTimeout(pending.timer);
          pending = null;
          return;
        }
        flush();
      }
      if (this.on.touch) this.on.touch(e.point);
      pending = { lngLat: e.lngLat, point: e.point, timer: setTimeout(flush, 270) };
    });

    const canvas = map.getCanvasContainer();
    let timer = null;
    let from = null;
    let began = 0;
    let still = false; // one finger that hasn't moved: a tap in the making
    const stop = () => {
      clearTimeout(timer);
      timer = null;
    };
    let holding = false;
    const hold = (x, y) => {
      held = Date.now();
      holding = true;
      const box = canvas.getBoundingClientRect();
      const p = map.unproject([x - box.left, y - box.top]);
      if (this.on.hold) this.on.hold(p.lng, p.lat);
    };
    canvas.addEventListener('touchstart', (e) => {
      stop();
      this.fingers = e.touches.length;
      /* A second finger-down in the same spot is a zoom, not two points. Judged by the fingers,
         because the click from the first tap can arrive late or not at all. */
      const t = e.touches[0];
      if (e.touches.length > 1 || (lifted && e.timeStamp - lifted.at < 300 && Math.hypot(t.clientX - lifted.x, t.clientY - lifted.y) < 34)) {
        if (pending) clearTimeout(pending.timer);
        pending = null;
        doubled = Date.now();
      }
      still = e.touches.length === 1;
      began = e.timeStamp;
      from = [t.clientX, t.clientY];
      if (still && !e.target.closest('.pin')) timer = setTimeout(() => hold(...from), 520);
    }, { passive: true });
    canvas.addEventListener('touchmove', (e) => {
      const t = e.touches[0];
      if (still && Math.hypot(t.clientX - from[0], t.clientY - from[1]) > 9) {
        still = false;
        stop();
      }
    }, { passive: true });
    const lift = (e) => {
      if (this.fingers > 1) this.#hush(500); // let a pinch coast to a stop
      this.fingers = e.touches.length;
      const t = e.changedTouches[0];
      lifted = still && e.timeStamp - began < 400 ? { at: e.timeStamp, x: t.clientX, y: t.clientY } : null;
      still = false;
      stop();
      if (holding) held = Date.now(); // however long they held on, letting go is not a tap
      holding = false;
    };
    canvas.addEventListener('touchend', lift, { passive: true });
    canvas.addEventListener('touchcancel', lift, { passive: true });
    map.on('contextmenu', (e) => {
      if (Date.now() - held < 900) return;
      held = Date.now();
      if (this.on.hold) this.on.hold(e.lngLat.lng, e.lngLat.lat);
    });
  }
}
