/* Rio 35: ties the map, the trail engine and the screens together. */
import * as E from './engine.js';
import * as Data from './data.js';
import * as Elev from './elev.js';
import { TrailMap, BASES, BRANCH_COLOR, CLOSED, POI, rankAt } from './map.js';
import { h, ic, arrow, pointer, vehicle, trailName, swatch, numbers, mixBar, notes, fits, elevation, turnList, toggle, radios, toast, hideToast, readGPX, vehicleNoun, clock } from './ui.js';
import { Locator, Guide, Recorder, awake } from './guide.js';
import { Live, Compass } from './live.js';
import { markTracts } from './tracts.js';

const $ = (id) => document.getElementById(id);
const { miles, duration, feet, MI, HOME, VEHICLES } = E;

/* ------------------------------------------------------------- settings */

const DEFAULTS = {
  veh: 'sxs', plated: false, unconfirmed: false, onlySingle: false, lessPrivate: false,
  range: { sxs: 100, truck: 300, bike: 70 },
  base: 'sat', priv: true, wild: true, other: false, places: true, labels: true, hideKinds: [],
  voice: true, style: 'trail', every: false, live: true, view: null
};
const set = { ...DEFAULTS };
try {
  Object.assign(set, JSON.parse(localStorage.getItem('rio35.settings') || '{}'));
  set.range = { ...DEFAULTS.range, ...set.range };
} catch { /* first run, or storage is blocked */ }
const keep = () => {
  try {
    localStorage.setItem('rio35.settings', JSON.stringify(set));
  } catch { /* fine: settings just won't be remembered */ }
};

/* ---------------------------------------------------------------- state */

const S = {
  tab: 'route',
  over: null, // a screen on top of the tab: layers, vehicle, search, info, export, detail, offline, rules
  net: null,
  land: null,
  cur: null, // the route on screen
  route: { a: null, b: null, active: 'a', all: null, note: '' },
  ex: { start: null, legs: [], opts: [], open: new Set() },
  build: { pts: [], legs: [], undo: [], redo: [] },
  saved: [],
  info: null,
  search: { q: '', to: 'go' },
  detail: null,
  offline: null,
  terrain: false
};

const map = new TrailMap($('map'));
const gps = new Locator();
const recorder = new Recorder({
  locator: gps,
  onChange: () => {
    map.drawTrack(recorder.pts);
    if (S.tab === 'saved' && !S.over) render();
  },
  save: (v) => Data.kv.set('ride', v),
  load: () => Data.kv.get('ride')
});

const profile = (extra = {}) => S.net.profile({ veh: set.veh, style: set.style, plated: set.plated, unconfirmed: set.unconfirmed, lessPrivate: set.lessPrivate, ...extra });
const treeOpts = () => ({ every: set.every });
const snapOpts = () => ({ tol: Math.max(12, map.metres(22)), max: Math.min(8000, Math.max(1600, map.metres(70))), maxRank: rankAt(map.zoom) });
const ready = () => {
  if (S.net) return true;
  toast('Trails are still loading.');
  return false;
};

/* ---------------------------------------------------------------- sheet */

const wide = window.matchMedia('(min-width: 700px)');
const sheet = { at: 'low', px: 230 };
const safeBottom = () => parseFloat(getComputedStyle($('credit')).getPropertyValue('--sab')) || 0;

function detents() {
  const H = window.innerHeight;
  const safe = safeBottom();
  const head = $('top').getBoundingClientRect().bottom || 80;
  const full = Math.max(260, H - head - 12);
  return { peek: 68 + safe, low: Math.min(full, 250 + safe), half: Math.min(full, Math.round(H * 0.5)), full };
}
function setSheet(at) {
  sheet.at = at;
  sheet.px = detents()[at];
  document.documentElement.style.setProperty('--sheet', `${sheet.px}px`);
  document.documentElement.dataset.sheet = wide.matches ? 'panel' : at;
}
/** Open far enough to show something, without shrinking a sheet someone pulled up. */
function raise(at) {
  if (wide.matches) return;
  const order = ['peek', 'low', 'half', 'full'];
  if (order.indexOf(at) > order.indexOf(sheet.at)) setSheet(at);
}
map.insets = () => {
  const H = window.innerHeight;
  if (document.body.classList.contains('guiding')) return { top: 170, right: 60, bottom: 130, left: 20 };
  if (wide.matches) return { top: 26, right: 78, bottom: 26, left: $('sheet').getBoundingClientRect().right + 12 };
  return { top: $('top').getBoundingClientRect().bottom + 8, right: 66, bottom: Math.min(sheet.px, H * 0.62) + 12, left: 14 };
};

function dragSheet() {
  const el = $('sheet');
  let y0 = 0;
  let h0 = 0;
  let live = false;
  let moved = false;
  let track = [];
  const down = (e) => {
    if (wide.matches || (e.pointerType === 'mouse' && e.button)) return;
    y0 = e.clientY;
    h0 = el.offsetHeight;
    live = true;
    moved = false;
    track = [[e.timeStamp, e.clientY]];
  };
  const move = (e) => {
    if (!live) return;
    const dy = y0 - e.clientY;
    if (!moved && Math.abs(dy) < 7) return;
    if (!moved) {
      moved = true;
      el.classList.add('drag');
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    track.push([e.timeStamp, e.clientY]);
    if (track.length > 6) track.shift();
    const d = detents();
    document.documentElement.style.setProperty('--sheet', `${Math.max(d.peek, Math.min(d.full, h0 + dy))}px`);
  };
  const up = (e) => {
    if (!live) return;
    live = false;
    el.classList.remove('drag');
    if (!moved) return;
    const d = detents();
    const [t0, p0] = track[0];
    const speed = (p0 - e.clientY) / Math.max(16, e.timeStamp - t0); // px per ms, up is positive
    const target = Math.max(d.peek, Math.min(d.full, h0 + (y0 - e.clientY) + speed * 170));
    const best = Object.entries(d).sort((a, b) => Math.abs(a[1] - target) - Math.abs(b[1] - target))[0][0];
    setSheet(best);
  };
  for (const id of ['grab', 'tabs']) {
    const t = $(id);
    t.addEventListener('pointerdown', down);
    t.addEventListener('pointermove', move);
    t.addEventListener('pointerup', up);
    t.addEventListener('pointercancel', up);
  }
  $('tabs').addEventListener('click', (e) => {
    if (moved) {
      e.stopPropagation();
      e.preventDefault();
      moved = false;
    }
  }, true);
  $('grab').addEventListener('click', () => {
    if (!moved) setSheet(sheet.at === 'half' || sheet.at === 'full' ? 'low' : 'half');
    moved = false;
  });
}

/* -------------------------------------------------------------- screens */

const TABS = [['route', 'route', 'Route'], ['explore', 'tree', 'Explore'], ['build', 'build', 'Build'], ['saved', 'save', 'Saved']];

function drawTabs() {
  $('tabs').replaceChildren(...TABS.map(([id, icon, label]) => h('button', {
    role: 'tab', id: `tab-${id}`, 'aria-selected': String(S.tab === id), 'aria-controls': 'views', onclick: () => openTab(id)
  }, ic(icon), label)));
}

function openTab(id) {
  const same = S.tab === id && !S.over;
  S.tab = id;
  S.over = null;
  S.detail = null;
  drawTabs();
  if (same) {
    if (!wide.matches && sheet.at === 'peek') setSheet('low');
    return;
  }
  if (!wide.matches && sheet.at === 'peek') setSheet('low');
  refresh();
  if (id === 'saved') raise('half');
}

let sheetBefore = 'low';
function open(screen, at = 'half') {
  if (!S.over) sheetBefore = sheet.at;
  S.over = screen;
  if (!wide.matches) setSheet(at);
  render(true);
}
function closeOver() {
  const was = S.over;
  S.over = null;
  if (was === 'info') {
    map.setPins('drop', []);
    map.drawWhole([]);
  }
  if (!wide.matches) setSheet(sheetBefore === 'peek' ? 'low' : sheetBefore);
  if (S.detail && was !== 'detail') {
    /* back from exporting or saving maps for an opened route */
    S.over = 'detail';
    render(true);
    return;
  }
  if (was === 'detail') {
    S.detail = null;
    refresh();
    return;
  }
  if (was === 'info' && S.tab === 'explore') refresh();
  else render(true);
}

const head = (title) => h('div', { class: 'vhead' }, h('h2', {}, title), h('button', { class: 'icb on', 'aria-label': 'Close', onclick: closeOver }, ic('close')));

function render(top = false) {
  const box = $('views');
  const y = box.scrollTop;
  const screens = { layers: layersView, vehicle: vehicleView, search: searchView, info: infoView, export: exportView, detail: detailView, offline: offlineView, rules: rulesView, where: whereView };
  const tabs = { route: routeView, explore: exploreView, build: buildView, saved: savedView };
  const view = (S.over ? screens[S.over] : tabs[S.tab])();
  view.classList.add('view');
  box.replaceChildren(view);
  box.scrollTop = top ? 0 : y;
  $('b-tune').classList.toggle('on', set.plated || set.unconfirmed || set.onlySingle || set.lessPrivate);
}

/* ------------------------------------------------ the route on the screen */

/** Everything the summary, export, guidance and saving need. */
function present(kind, path, p, points) {
  const sum = S.net.summary(path, p, S.land);
  const cur = { kind, coords: path.coords, stops: path.stops || [path.len], path, sum, cues: S.net.cues(path), elev: undefined, points, veh: set.veh, style: p.opt.style };
  cur.name = autoName(cur);
  S.cur = cur;
  loadElevation(cur);
  return cur;
}
function loadElevation(cur) {
  Elev.profile(cur.coords, cur.sum.len).then(async (e) => {
    cur.elev = e;
    if (S.cur === cur) render();
  }).catch(() => (cur.elev = null));
}
function autoName(cur) {
  const by = new Map();
  for (const g of cur.path.segs) {
    const w = S.net.way(g.e);
    if (w.name && w.k !== 'hwy') by.set(w.name.split(';')[0], (by.get(w.name.split(';')[0]) || 0) + g.len);
  }
  const top = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map((x) => x[0]);
  return `${top.length ? top.join(' and ') : 'Desert ride'}, ${miles(cur.sum.len)}`;
}

const noteOpts = (cur) => ({ veh: cur.veh || set.veh, range: set.range[cur.veh || set.veh], routed: cur.kind === 'route' });

function resultBlock(cur, buttons = []) {
  return [
    numbers(cur.sum, cur.elev),
    notes(cur.sum, noteOpts(cur), 'red'),
    h('div', { class: 'btns fill' },
      h('button', { class: 'btn main', onclick: () => open('export') }, ic('share'), 'Export GPX'),
      h('button', { class: 'btn go', onclick: () => startGuide(cur) }, ic('go'), 'Guide me')),
    mixBar(cur.sum),
    h('div', { class: 'btns fill' },
      h('button', { class: 'btn small', onclick: () => saveCurrent(cur) }, ic('save'), 'Save'),
      ...buttons),
    notes(cur.sum, noteOpts(cur), 'rest'),
    cur.veh === 'all' ? fits(cur.sum) : null,
    cur.elev ? elevation(cur.elev, scrub) : cur.elev === null ? h('p', { class: 'hint' }, 'Elevation will appear when you have a signal.') : null,
    turnList(cur.cues, (c) => {
      map.go(c.lon, c.lat, Math.max(15, map.zoom));
      if (!wide.matches && sheet.at === 'full') setSheet('half');
    })
  ];
}
const scrub = (p) => map.setPins('scrub', p ? [{ id: 's', lon: p.lon, lat: p.lat, cls: 'scrub' }] : []);

/** Draw whatever the current tab owns, and nothing else. */
function clearMap() {
  map.drawRoute(null);
  map.drawBranches([]);
  map.drawWhole([]);
  map.drawImported(null);
  map.drawLeads([]);
  for (const g of ['ends', 'letters', 'scrub', 'drop']) map.setPins(g, []);
  map.setQuiet(false);
}

const FLAG = '<svg viewBox="0 0 34 44"><path d="M17 43C8 31 2.500 24 2.500 16.500a14.500 14.500 0 0 1 29 0C31.500 24 26 31 17 43z" fill="#ff2d9b" stroke="#fff" stroke-width="3"/><path d="M12 23.500V9.500h11l-2.600 3.700 2.600 3.700H12" fill="none" stroke="#fff" stroke-width="2.400" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const startPin = (p, drag) => ({ id: 'a', lon: p.lon, lat: p.lat, cls: 'start', label: 'Start', drag });
const endPin = (p, drag) => ({ id: 'b', lon: p.lon, lat: p.lat, cls: 'finish', html: FLAG, anchor: 'bottom', offset: [0, 4], label: 'End', drag });

/** Recalculate the current tab after anything it depends on changes. */
function refresh(fit = false) {
  S.cur = null;
  clearMap();
  if (S.net) {
    if (S.over === 'detail' && S.detail) showSaved(S.detail, false);
    else if (S.tab === 'route') planRoute(fit);
    else if (S.tab === 'explore') growTree(fit);
    else if (S.tab === 'build') layRoute(fit);
  }
  render();
}

/** What the colours mean, for the vehicle being shown. */
function mapKey() {
  const v = set.veh;
  const bike = v === 'bike' || v === 'all';
  const row = (mark, text) => h('li', {}, mark, h('span', {}, text));
  const box = (bg, extra = '') => h('i', { class: 'sw box', style: `background:${bg};${extra}` });
  return h('div', { class: 'key' }, h('h3', {}, 'Map key'), h('ul', {},
    row(swatch('trail'), '4x4 trail'),
    row(swatch('dirt'), 'Dirt road'),
    bike ? row(swatch('single'), 'Single track, open to motorcycles') : null,
    bike ? row(swatch('single', true), 'Single track, not confirmed') : null,
    row(swatch('access', true), 'Access road'),
    row(swatch('road'), 'Paved or city road'),
    v === 'all' ? row(swatch('foot', true), 'Hiking or bike path') : null,
    v === 'all' ? row(h('i', { class: 'sw dash', style: `--c:${CLOSED}` }), 'Closed to motor vehicles') : null,
    v !== 'truck' ? row(box('#21e39a'), 'Needles off-highway street') : null,
    row(box('rgba(255,212,0,.75)'), 'Large private tract'),
    row(box('rgba(192,21,21,.22)', 'border:1.5px dashed #e5483a;box-shadow:none'), v === 'sxs' ? 'Closed to side-by-sides' : bike && v === 'bike' ? 'Closed to dirt bikes' : 'Wilderness, no motor vehicles'),
    row(ic('gate'), 'Gate')));
}

/* ----------------------------------------------------- point to point tab */

const STYLES = [['trail', 'Most trail'], ['fast', 'Fastest'], ['short', 'Shortest']];

function labelNear(lon, lat) {
  if (E.dist(lon, lat, HOME.lon, HOME.lat) < 350) return HOME.name;
  const hit = S.net.near(lon, lat, 500, (e) => S.net.way(e).k !== 'aisle').sort((a, b) => a.d - b.d)[0];
  return hit ? S.net.shortLabel(hit.e) : 'Dropped pin';
}

function setEnd(key, lon, lat, label = null) {
  const r = S.route;
  r[key] = { lon, lat, label: label || labelNear(lon, lat) };
  r.active = key === 'a' ? 'b' : r.a ? 'b' : 'a';
  refresh(true);
}

function planRoute(fit) {
  const r = S.route;
  r.all = null;
  r.note = '';
  const pins = [];
  const drag = (key) => (lon, lat) => {
    r[key] = { lon, lat, label: labelNear(lon, lat) };
    refresh();
  };
  if (r.a && r.b) {
    r.all = {};
    const opts = { ...snapOpts(), tol: Math.min(snapOpts().tol, 250) };
    for (const [style] of STYLES) {
      const p = profile({ style });
      const pair = S.net.snapPair(r.a, r.b, p, opts);
      const path = pair.a ? S.net.leg(pair.a, pair.b, p) : null;
      r.all[style] = path ? { path, p, pair, sum: S.net.summary(path, p) } : { fail: pair };
    }
    /* Each style weighs pavement its own way, so one can beat another at its own game. Keep the names true. */
    const found = Object.values(r.all).filter((x) => x.path);
    for (const [style, by] of [['short', (x) => x.path.len], ['fast', (x) => x.sum.sec]]) {
      const own = r.all[style];
      if (!own.path) continue;
      const best = found.reduce((a, b) => (by(b) < by(a) - 1 ? b : a), own);
      if (best !== own) r.all[style] = { ...best, p: own.p };
    }
    const pick = r.all[set.style];
    if (pick.path) {
      const cur = present('route', pick.path, pick.p, [r.a, r.b]);
      cur.name = `${r.a.label} to ${r.b.label}`;
      const others = STYLES.map(([s]) => r.all[s]).filter((x) => x !== pick && x.path && Math.abs(x.path.len - pick.path.len) > 30);
      map.drawRoute(cur.coords, { alts: others.map((x) => x.path.coords), priv: cur.sum.privateSpans });
      map.setQuiet(true);
      map.drawLeads([[[r.a.lon, r.a.lat], cur.coords[0]], [[r.b.lon, r.b.lat], cur.coords[cur.coords.length - 1]]].filter(([x, y]) => E.dist(x[0], x[1], y[0], y[1]) > 25));
      if (pick.pair.moved) r.note = `Your ${pick.pair.moved} isn't connected to the rest of the trails, so the route uses the nearest spot that is.`;
      pins.push(startPin({ lon: cur.coords[0][0], lat: cur.coords[0][1] }, drag('a')), endPin({ lon: cur.coords[cur.coords.length - 1][0], lat: cur.coords[cur.coords.length - 1][1] }, drag('b')));
      if (fit) {
        raise('half');
        map.fit(cur.coords);
      }
    } else {
      const f = pick.fail;
      const what = vehicleNoun(set.veh);
      r.note = f.missing ? `There is no trail for a ${what} near your ${f.missing}. Tap closer to a colored line.` : `Those two spots aren't connected by anything a ${what} can use.`;
    }
  }
  if (!pins.length) {
    if (r.a) pins.push(startPin(r.a, drag('a')));
    if (r.b) pins.push(endPin(r.b, drag('b')));
  }
  map.setPins('ends', pins);
}

function routeView() {
  const r = S.route;
  const row = (key, dot, empty) => {
    const v = r[key];
    const on = r.active === key;
    return h('div', { class: `end${on ? ' on' : ''}` },
      h('button', { class: 'pick', 'aria-pressed': String(on), onclick: () => { if (on) openSearch(key); else { r.active = key; render(); } } },
        h('i', { class: `dot ${dot}` }), h('span', { class: `txt${v ? '' : ' none'}` }, v ? v.label : on ? `Tap the map for your ${empty}` : empty.charAt(0).toUpperCase() + empty.slice(1))),
      v ? h('button', { class: 'icb', 'aria-label': `Clear ${empty}`, onclick: () => { r[key] = null; r.active = key; refresh(); } }, ic('close'))
        : h('button', { class: 'icb', 'aria-label': `Search for your ${empty}`, onclick: () => openSearch(key) }, ic('search')));
  };
  const kids = [h('div', { class: 'ends' },
    h('div', { class: 'pair' }, row('a', '', 'start'), row('b', 'end-dot', 'end')),
    h('button', { class: 'icb', 'aria-label': 'Swap start and end', disabled: !r.a && !r.b, onclick: () => { [r.a, r.b] = [r.b, r.a]; refresh(); } }, ic('swap')))];
  if (!r.a || !r.b) {
    const key = r.active;
    kids.push(h('div', { class: 'chips' },
      h('button', { class: 'btn small', onclick: () => useMyLocation(key) }, ic('locate'), 'My location'),
      h('button', { class: 'btn small', onclick: () => ready() && setEnd(key, HOME.lon, HOME.lat, HOME.name) }, ic('home'), HOME.name)), mapKey());
  } else {
    if (r.note) kids.push(h('p', { class: 'hint' }, r.note));
    if (r.all) {
      kids.push(radios(STYLES.map(([id, label]) => {
        const x = r.all[id];
        return [id, label, h('small', {}, x.path ? `${miles(x.path.len)}, ${duration(x.sum.sec)}` : 'No way')];
      }), set.style, (v) => { set.style = v; keep(); refresh(); }, 'seg', 'Kind of route'));
    }
    if (S.cur) kids.push(...resultBlock(S.cur, [h('button', { class: 'btn small', onclick: editInBuild }, ic('build'), 'Edit')]));
  }
  return h('div', {}, kids);
}

function editInBuild() {
  const r = S.route;
  S.build.undo.push(S.build.pts.slice());
  S.build.redo = [];
  S.build.pts = [{ ...r.a }, { ...r.b }];
  openTab('build');
}

function useMyLocation(key) {
  toast('Finding you');
  const stop = () => gps.off('once');
  gps.on('once', (p) => {
    stop();
    hideToast();
    if (!E.inRegion(p.lon, p.lat, 3000)) {
      toast(`You are ${Math.round(E.dist(p.lon, p.lat, HOME.lon, HOME.lat) / MI)} miles from ${HOME.name}, outside this map.`);
      return;
    }
    if (ready()) setEnd(key, p.lon, p.lat, 'My location');
  }, (text, code) => {
    stop();
    hideToast();
    if (code === 1 || code == null) open('where');
    else toast(text);
  });
}

/* ---------------------------------------------------- explore: turn tree */

function startExplore(lon, lat) {
  const p = profile();
  const s = S.net.snap(lon, lat, p, snapOpts());
  if (!s) {
    toast(`No trail for a ${vehicleNoun(set.veh)} there. Tap closer to a colored line.`);
    return;
  }
  S.ex = { start: { ...s }, legs: [], opts: [], open: new Set() };
  hideToast();
  refresh(true);
}

function growTree(fit) {
  const x = S.ex;
  if (!x.start) return;
  const p = profile();
  const net = S.net;
  if (!net.allowed(p, x.start.e)) {
    const s = net.snap(x.start.lon, x.start.lat, p, { tol: 40, max: 400 });
    if (!s) {
      x.opts = [];
      x.legs = [];
      x.blocked = true;
      map.setPins('ends', [startPin(x.start)]);
      return;
    }
    x.start = { ...s };
    x.legs = [];
  }
  x.blocked = false;
  /* a change of vehicle can close part of the path: keep what still works */
  const bad = x.legs.findIndex((l) => l.dirs.some((d) => !net.allowed(p, d >> 1)));
  if (bad >= 0) x.legs = x.legs.slice(0, bad);

  const opts = treeOpts();
  const last = x.legs[x.legs.length - 1];
  if (!last) x.opts = net.startBranches(x.start, p, opts);
  else {
    const tail = last.dirs[last.dirs.length - 1];
    x.opts = net.options(tail, p, opts).map((o) => net.branch(o, p, opts));
    if (!x.opts.length) x.opts = [{ ...net.branch({ d: tail ^ 1, angle: 180 }, p, opts), back: true }];
  }
  if (!last) for (const b of x.opts) b.first = true;

  /* highlight the whole trail you are on */
  const at = last ? last.dirs[last.dirs.length - 1] >> 1 : x.start.e;
  map.drawWhole(net.trail(at).edges.map((e) => net.slice(e, 0, net.eL[e])));

  if (x.legs.length) {
    const path = net.pathOf(x.legs.flatMap((l) => l.dirs), x.start.off);
    path.stops = [path.len];
    const pts = [{ lon: x.start.lon, lat: x.start.lat }];
    let run = 0;
    for (const l of x.legs) {
      for (const t of [0.5, 1]) {
        const q = E.pointAlong(path.coords, run + l.len * t);
        pts.push({ lon: q.lon, lat: q.lat });
      }
      run += l.len;
    }
    present('explore', path, p, pts);
    map.drawRoute(path.coords, { priv: S.cur.sum.privateSpans });
  }
  map.setQuiet(true);
  map.setPins('ends', [startPin(x.start)]);
  drawTree();
  if (fit) fitBranches();
}

const branchCoords = (b) => (b.xy ||= S.net.pathOf(b.dirs, b.first ? b.startOff : null).coords);
const kidsOf = (b) => (b.kids ||= b.next.map((o) => S.net.branch(o, profile(), treeOpts())));
const color = (i) => BRANCH_COLOR[i % BRANCH_COLOR.length];
const letter = (i) => String.fromCharCode(65 + i);

function drawTree() {
  const x = S.ex;
  const subs = [];
  const pins = [];
  const reach = map.metres(74);
  const pin = (b, i, name, take, small) => {
    const q = E.pointAlong(branchCoords(b), Math.min(b.len * 0.55, reach));
    pins.push({ id: name, lon: q.lon, lat: q.lat, cls: 'letterpin', html: `<span style="--c:${color(i)}">${name}</span>`, label: `Take ${name}, ${b.label}`, tap: take });
    void small;
  };
  x.opts.forEach((b, i) => {
    pin(b, i, letter(i), () => take([b]));
    if (!x.open.has(i)) return;
    kidsOf(b).forEach((k, j) => {
      subs.push({ coords: branchCoords(k), color: color(i) });
      pin(k, i, `${letter(i)}${j + 1}`, () => take([b, k]));
    });
  });
  map.drawBranches(x.opts.map((b, i) => ({ coords: branchCoords(b), color: color(i) })), subs);
  map.setPins('letters', pins);
}

function fitBranches() {
  const near = [];
  for (const b of S.ex.opts) {
    const c = branchCoords(b);
    let run = 0;
    near.push(c[0]);
    for (let i = 1; i < c.length && run < 2600; i++) {
      run += E.dist(...c[i - 1], ...c[i]);
      near.push(c[i]);
    }
  }
  raise('half');
  if (near.length) map.fit(near, { max: 15.5, pad: 34 });
}

function take(chain) {
  for (const b of chain) S.ex.legs.push({ dirs: b.dirs, len: b.len, sec: b.sec, label: b.label, kind: b.kind, angle: b.angle, heading: b.heading, first: b.first, back: b.back, end: b.end });
  S.ex.open = new Set();
  refresh(true);
}

const WHICH = (b) => {
  if (b.first) return `Head ${E.compass(b.heading)}`;
  if (b.back) return 'Turn around';
  const a = b.angle;
  const s = a < 0 ? 'left' : 'right';
  const n = Math.abs(a);
  return n < 22 ? 'Straight' : n < 55 ? `Bear ${s}` : n < 135 ? `Turn ${s}` : `Sharp ${s}`;
};
function after(b) {
  if (b.end === 'dead') return 'dead end';
  if (b.end === 'edge') return 'leaves the 35-mile area';
  if (b.end === 'loop') return 'loops back on itself';
  return `then ${b.ways} ways`;
}

function branchRow(b, i, name, chain) {
  const nested = chain.length > 0;
  const openable = !nested && b.next.length > 1;
  const isOpen = !nested && S.ex.open.has(i);
  const tags = [b.wild ? h('span', { class: 'tag r' }, 'Wilderness') : null, b.banned ? h('span', { class: 'tag r' }, b.banned === E.MOJAVE && set.veh === 'sxs' ? 'No side-by-sides' : 'Street-legal only') : null, b.priv ? h('span', { class: 'tag y' }, 'Private land') : null, b.limited ? h('span', { class: 'tag y' }, 'Marked private') : null, b.unconfirmed ? h('span', { class: 'tag r' }, 'Not confirmed') : null].filter(Boolean);
  return h('div', { class: 'kid', style: `--c:${color(i)}` },
    h('div', { class: 'pickrow' },
      h('button', { class: 'take', onclick: () => take([...chain, b]) },
        h('span', { class: 'letter' }, name),
        b.first ? pointer(E.turn(map.map.getBearing(), b.heading), 'way') : arrow(b.angle, 'way'),
        h('span', {}, trailName(b.label), h('span', { class: 'd' }, h('b', {}, WHICH(b)), `, ${miles(b.len)}, ${after(b)}`), tags.length ? h('span', { class: 'tagrow' }, tags) : null)),
      openable ? h('button', { class: 'more', 'aria-expanded': String(isOpen), 'aria-label': `See the turns after ${name}`, onclick: () => { if (isOpen) S.ex.open.delete(i); else S.ex.open.add(i); drawTree(); render(); } }, ic('chev')) : null),
    isOpen ? h('div', { class: 'kids' }, kidsOf(b).map((k, j) => branchRow(k, i, `${name}${j + 1}`, [b]))) : null);
}

function exploreView() {
  const x = S.ex;
  if (!x.start) {
    return h('div', {},
      h('p', { class: 'hint lead' }, 'Tap any trail to start on it.'),
      h('p', { class: 'hint' }, 'You get every way it splits. Pick a branch, and the next set of turns opens up.'), mapKey());
  }
  if (x.blocked) {
    return h('div', {}, h('p', { class: 'hint lead' }, `A ${vehicleNoun(set.veh)} can't use this trail.`), h('div', { class: 'btns' }, h('button', { class: 'btn', onclick: resetExplore }, 'Pick another trail')));
  }
  let run = 0;
  const rows = [h('div', { class: 'row first' }, h('i'), h('div', { class: 't' }, trailName(S.net.shortLabel(x.start.e)), h('small', {}, 'start')), null)];
  const hidden = Math.max(0, x.legs.length - 4);
  x.legs.forEach((l, i) => {
    run += l.len;
    if (i < hidden) {
      if (i === 0) rows.push(h('div', { class: 'row' }, h('i'), h('div', { class: 't' }, h('small', {}, `${hidden} earlier ${hidden === 1 ? 'choice' : 'choices'}`)), null));
      return;
    }
    rows.push(h('div', { class: 'row' }, h('i'), h('div', { class: 't' }, trailName(l.label), h('small', {}, `${WHICH(l)}, ${miles(l.len)}`)),
      i < x.legs.length - 1 ? h('button', { class: 'icb', 'aria-label': `Go back to the end of ${l.label}`, onclick: () => { x.legs = x.legs.slice(0, i + 1); x.open = new Set(); refresh(true); } }, ic('undo')) : null));
  });
  const n = x.opts.length;
  const last = x.legs[x.legs.length - 1];
  const dead = n === 1 && x.opts[0].back;
  const title = !x.legs.length ? 'Which way?' : dead ? (last.end === 'edge' ? 'The map ends here' : 'Dead end') : n === 1 ? '1 way on' : `${n} ways on`;
  const kids = [
    h('div', { class: 'tree' }, rows, h('div', { class: 'fork' }, title, x.legs.length ? h('small', {}, ` at ${miles(run)}`) : null), h('div', { class: 'kids' }, x.opts.map((b, i) => branchRow(b, i, letter(i), [])))),
    toggle('Show every side street', 'Off: only trails, dirt roads and main roads count as turns.', set.every, (v) => { set.every = v; keep(); x.open = new Set(); refresh(); })
  ];
  if (S.cur) {
    kids.push(...resultBlock(S.cur, [h('button', { class: 'btn small', onclick: loopHome }, ic('loop'), 'Back to start')]));
  }
  kids.push(h('div', { class: 'sticky' }, h('div', { class: 'line' }, h('b', {}, miles(run)), S.cur ? h('span', { class: 'hint' }, duration(S.cur.sum.sec)) : null, h('span', { style: 'flex:1' }),
    h('button', { class: 'btn small', disabled: !x.legs.length, onclick: () => { x.legs.pop(); x.open = new Set(); refresh(true); } }, ic('undo'), 'Undo'),
    h('button', { class: 'btn small', onclick: resetExplore }, 'New'))));
  return h('div', {}, kids);
}
function resetExplore() {
  S.ex = { start: null, legs: [], opts: [], open: new Set() };
  refresh();
}
/** Finish an explored path with a way back to where it began. */
function loopHome() {
  const cur = S.cur;
  S.build.undo.push(S.build.pts.slice());
  S.build.redo = [];
  S.build.pts = cur.points.map((q) => ({ ...q }));
  S.build.pts.push({ ...S.build.pts[0], back: true });
  openTab('build');
  toast('Added a way back to your start. You can adjust it here.');
}

/* ------------------------------------------------------------- build tab */

function changeBuild(pts) {
  const b = S.build;
  b.undo.push(b.pts);
  if (b.undo.length > 60) b.undo.shift();
  b.redo = [];
  b.pts = pts;
}

function addPoint(lon, lat) {
  const b = S.build;
  const p = profile();
  const o = snapOpts();
  const prev = b.pts.length ? b.snaps[b.snaps.length - 1] : null;
  const s = S.net.snap(lon, lat, p, prev ? { ...o, piece: prev.piece } : o);
  if (!s) {
    toast(b.pts.length ? 'No connected trail near there.' : `No trail for a ${vehicleNoun(set.veh)} there. Tap closer to a colored line.`);
    return;
  }
  if (prev && prev.e === s.e && Math.abs(prev.off - s.off) < 3) return;
  changeBuild([...b.pts, { lon: s.lon, lat: s.lat }]);
  if (s.moved || s.d > Math.max(250, o.tol * 2)) toast(`Snapped to ${S.net.shortLabel(s.e)}, ${miles(s.d)} away.`);
  refresh();
}

function layRoute(fit) {
  const b = S.build;
  const p = profile();
  const net = S.net;
  b.snaps = [];
  b.legs = [];
  b.broken = -1;
  for (const [i, q] of b.pts.entries()) {
    const prev = b.snaps[i - 1];
    const exact = { tol: 4, max: 2500 };
    let s = net.snap(q.lon, q.lat, p, prev ? { ...exact, piece: prev.piece } : exact);
    if (!s) s = { ...q, missing: true, piece: prev ? prev.piece : null };
    b.snaps.push(s);
    if (!i) continue;
    let leg = null;
    if (!s.missing && prev && !prev.missing) {
      if (q.back === 'same') {
        const out = net.join(b.legs.filter(Boolean));
        leg = net.reverse(out);
      } else if (q.back) leg = net.otherWay(prev, s, p, new Set(b.legs.filter(Boolean).flatMap((l) => l.segs.map((g) => g.e))));
      leg ||= net.leg(prev, s, p);
    }
    if (!leg && b.broken < 0) b.broken = i;
    b.legs.push(leg);
  }
  const good = b.legs.filter(Boolean);
  if (good.length) {
    const path = net.join(good);
    const cur = present('build', path, p, b.pts);
    map.drawRoute(cur.coords, { priv: cur.sum.privateSpans });
    map.setQuiet(true);
    if (fit) map.fit(cur.coords);
  }
  map.setPins('ends', b.snaps.map((s, i) => ({
    id: `p${i}`, lon: s.lon, lat: s.lat, cls: 'via', html: `<span>${i + 1}</span>`, label: `Point ${i + 1}`,
    drag: (lon, lat) => {
      const o = snapOpts();
      const near = net.snap(lon, lat, p, i ? { ...o, piece: b.snaps[0].piece } : o);
      if (!near) {
        toast('No connected trail near there.');
        refresh();
        return;
      }
      changeBuild(b.pts.map((q, j) => (j === i ? { lon: near.lon, lat: near.lat } : q)));
      refresh();
    }
  })).filter((x, i, all) => !(i && all.slice(0, i).some((y) => Math.abs(y.lon - x.lon) < 1e-6 && Math.abs(y.lat - x.lat) < 1e-6))));
}

function buildView() {
  const b = S.build;
  const undo = () => { if (!b.undo.length) return; b.redo.push(b.pts); b.pts = b.undo.pop(); refresh(); };
  const redo = () => { if (!b.redo.length) return; b.undo.push(b.pts); b.pts = b.redo.pop(); refresh(); };
  const tools = h('div', { class: 'btns' },
    h('button', { class: 'btn small', disabled: !b.undo.length, onclick: undo }, ic('undo'), 'Undo'),
    h('button', { class: 'btn small', disabled: !b.redo.length, onclick: redo }, ic('redo'), 'Redo'),
    b.pts.length ? h('button', { class: 'btn small', onclick: () => { changeBuild([]); refresh(); } }, 'Clear') : null);
  if (!b.pts.length) {
    return h('div', {}, h('p', { class: 'hint lead' }, 'Tap along the way you want to ride.'), h('p', { class: 'hint' }, 'Each tap snaps to the best trail it can find and joins up with the last one. Drag a point to move it.'), b.undo.length || b.redo.length ? tools : null, mapKey());
  }
  const closed = b.pts.length > 1 && b.pts[b.pts.length - 1].back;
  const kids = [tools];
  if (b.broken >= 0) kids.push(h('ul', { class: 'notes' }, h('li', { class: 'red' }, ic('warn'), h('span', {}, h('b', {}, `Points ${b.broken} and ${b.broken + 1} aren't connected`), ` by anything a ${vehicleNoun(set.veh)} can use.`))));
  if (S.cur) {
    kids.push(...resultBlock(S.cur, closed ? [] : [
      h('button', { class: 'btn small', onclick: () => { changeBuild([...b.pts, { lon: b.pts[0].lon, lat: b.pts[0].lat, back: true }]); refresh(true); } }, ic('loop'), 'Loop back'),
      h('button', { class: 'btn small', onclick: () => { changeBuild([...b.pts, { lon: b.pts[0].lon, lat: b.pts[0].lat, back: 'same' }]); refresh(true); } }, ic('back'), 'Same way')]));
  } else kids.push(h('p', { class: 'hint' }, 'Tap the next spot.'));
  const list = h('ol', { class: 'stops' }, b.snaps.map((s, i) => h('li', {}, h('span', { class: 'num' }, String(i + 1)),
    h('div', {}, s.missing ? h('span', {}, 'No trail here') : trailName(S.net.shortLabel(s.e)), h('small', {}, i === 0 ? 'Start' : b.legs[i - 1] ? `${miles(b.legs[i - 1].len)} from ${i}` : 'Not connected')),
    h('button', { class: 'icb', 'aria-label': `Remove point ${i + 1}`, onclick: () => { changeBuild(b.pts.filter((_, j) => j !== i)); refresh(); } }, ic('trash')))));
  kids.push(h('div', { class: 'group' }, h('h3', {}, 'Points'), list));
  return h('div', {}, kids);
}

/* ---------------------------------------------------------------- saving */

const newId = () => (self.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const round = (coords) => coords.map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)]);

async function saveCurrent(cur) {
  const item = {
    id: newId(), type: 'route', kind: cur.kind, name: cur.name, when: Date.now(), veh: cur.veh, style: cur.style,
    coords: round(cur.coords), stops: cur.stops, cues: cur.cues, sum: cur.sum, elev: cur.elev || null,
    points: (cur.points || []).map((q) => ({ lon: q.lon, lat: q.lat, ...(q.back ? { back: q.back } : {}) }))
  };
  await store(item, `Saved "${item.name}".`);
}
async function store(item, message) {
  try {
    await Data.items.put(item);
    S.saved = await Data.items.all();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    if (message) toast(message, 'View', () => { openTab('saved'); showDetail(item); });
    return true;
  } catch {
    toast('This device refused to save it. Free up some space and try again.');
    return false;
  }
}

function showDetail(item) {
  if (!S.over) sheetBefore = sheet.at;
  S.detail = item;
  S.over = 'detail';
  if (!wide.matches) setSheet('half');
  refresh(true);
}
function showSaved(item, fit = true) {
  const cur = { ...item, cues: item.cues || [], sum: item.sum, path: null };
  S.cur = cur;
  if (item.type === 'route') map.drawRoute(item.coords, { priv: item.sum.privateSpans || [] });
  else map.drawImported(item.coords);
  map.setQuiet(true);
  const a = item.coords[0];
  const b = item.coords[item.coords.length - 1];
  map.setPins('ends', [startPin({ lon: a[0], lat: a[1] }), endPin({ lon: b[0], lat: b[1] })]);
  if (fit) map.fit(item.coords);
  if (!cur.elev) loadElevation(cur);
}

function detailView() {
  const it = S.detail;
  const cur = S.cur;
  const box = h('input', { class: 'txtin', value: it.name, 'aria-label': 'Name', maxlength: 120, onchange: async (e) => {
    it.name = e.target.value.trim() || it.name;
    if (cur) cur.name = it.name;
    await store(it, null);
    toast('Renamed.');
  } });
  const editable = it.type === 'route' && it.points && it.points.length > 1;
  return h('div', {}, head(it.type === 'track' ? 'Recorded ride' : it.type === 'import' ? 'Imported GPX' : 'Saved route'), box,
    numbers(it.sum, cur && cur.elev), it.sum.kinds ? notes(it.sum, noteOpts(it), 'red') : null, it.sum.kinds && Object.keys(it.sum.kinds).length ? mixBar(it.sum) : null,
    h('div', { class: 'btns fill' }, h('button', { class: 'btn main', onclick: () => open('export') }, ic('share'), 'Export GPX'), h('button', { class: 'btn go', onclick: () => startGuide(cur) }, ic('go'), 'Guide me')),
    h('div', { class: 'btns fill' },
      editable ? h('button', { class: 'btn small', onclick: () => { changeBuild(it.points.map((q) => ({ ...q }))); if (it.veh !== set.veh) pickVehicle(it.veh, true); openTab('build'); refresh(true); } }, ic('build'), 'Edit') : null,
      it.type !== 'route' ? h('button', { class: 'btn small', onclick: () => traceImport(it) }, ic('build'), 'Snap to trails') : null,
      h('button', { class: 'btn small', onclick: () => openOffline(it) }, ic('import'), 'Save map'),
      h('button', { class: 'btn small bad', onclick: () => removeItem(it) }, ic('trash'), 'Delete')),
    it.sum.kinds ? notes(it.sum, noteOpts(it), 'rest') : null,
    cur && cur.elev ? elevation(cur.elev, scrub) : null,
    it.cues && it.cues.length > 2 ? turnList(it.cues, (c) => map.go(c.lon, c.lat, Math.max(15, map.zoom))) : null);
}

async function removeItem(it) {
  await Data.items.remove(it.id);
  S.saved = await Data.items.all();
  S.detail = null;
  S.over = null;
  refresh();
  toast(`Deleted "${it.name}".`, 'Undo', () => store(it, null).then(() => render()));
}

/** Turn an imported or recorded line into an editable route on mapped trails. */
function traceImport(it) {
  if (!ready()) return;
  const len = E.lineLength(it.coords);
  const n = Math.max(2, Math.min(40, Math.round(len / 1200) + 1));
  const pts = E.sampleLine(it.coords, n).filter((q) => E.inRegion(q.lon, q.lat, 1500));
  const p = profile();
  const on = pts.map((q) => S.net.snap(q.lon, q.lat, p, { tol: 15, max: 250 })).filter(Boolean).map((s) => ({ lon: s.lon, lat: s.lat }));
  if (on.length < 2) {
    toast('That line isn\'t on trails this map knows about.');
    return;
  }
  changeBuild(on);
  openTab('build');
  refresh(true);
}

async function importFile(file) {
  try {
    const g = readGPX(await file.text());
    const len = E.lineLength(g.coords);
    const timed = g.times.filter(Boolean);
    const sec = timed.length > 1 ? (timed[timed.length - 1] - timed[0]) / 1000 : len / 6.7;
    const item = { id: newId(), type: 'import', name: g.name || file.name.replace(/\.[^.]+$/, ''), when: Date.now(), veh: set.veh, coords: round(g.coords), stops: [len], sum: { len, sec, kinds: null }, cues: lineCues(g.coords), elev: null };
    if (await store(item, null)) {
      S.tab = 'saved';
      drawTabs();
      showDetail(item);
      if (!g.coords.some(([x, y]) => E.inRegion(x, y))) toast('That route is outside the 35-mile area, so it may sit off this map.');
    }
  } catch (e) {
    toast(e.message || 'That file could not be read.');
  }
}
/** Start and finish only: enough to follow a line that has no trail data behind it. */
function lineCues(coords) {
  const a = coords[0];
  const b = coords[coords.length - 1];
  return [{ m: 0, lon: a[0], lat: a[1], type: 'start', angle: 0, text: 'Follow the line' }, { m: E.lineLength(coords), lon: b[0], lat: b[1], type: 'finish', angle: 0, text: 'Follow the line to the end' }];
}

function toggleRecording() {
  if (!recorder.on) {
    recorder.begin(true);
    showMe();
    toast('Recording your ride. Keep this app open; iPhones stop GPS for web apps in the background.');
    return;
  }
  const ride = recorder.end();
  if (ride.pts.length < 5) {
    toast('Too short to save.');
    return;
  }
  const coords = ride.pts.map((q) => [q[0], q[1]]);
  const when = new Date(ride.pts[0][3]);
  const item = { id: newId(), type: 'track', name: `Ride on ${when.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${clock(when)}`, when: Date.now(), veh: set.veh, coords, times: ride.pts.map((q) => q[3]), stops: [ride.len], sum: { len: ride.len, sec: (ride.pts[ride.pts.length - 1][3] - ride.pts[0][3]) / 1000, kinds: null }, cues: lineCues(coords), elev: null };
  store(item, null).then((ok) => ok && showDetail(item));
}

/* ------------------------------------------------------------- saved tab */

function savedView() {
  const age = (iso) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'unknown');
  const kids = [h('div', { class: 'btns fill' },
    h('button', { class: `btn${recorder.on ? ' bad' : ''}`, onclick: toggleRecording }, ic(recorder.on ? 'stop' : 'rec'), recorder.on ? `Stop, ${miles(recorder.len)}` : 'Record ride'),
    h('button', { class: 'btn', onclick: () => $('file').click() }, ic('import'), 'Import GPX'))];
  if (S.saved.length) {
    kids.push(h('div', { class: 'rows' }, S.saved.map((it) => h('button', { onclick: () => showDetail(it) },
      it.type === 'route' ? vehicle(it.veh === 'all' ? 'all' : it.veh) : ic(it.type === 'track' ? 'rec' : 'import'),
      h('span', { class: 'grow' }, h('b', {}, it.name), h('small', {}, `${miles(it.sum.len)}, ${new Date(it.when).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`)), ic('chev')))));
  } else kids.push(h('p', { class: 'hint' }, 'Routes you save, rides you record and GPX files you import show up here.'));
  kids.push(h('div', { class: 'rows' },
    h('button', { onclick: () => openOffline(null) }, ic('map'), h('span', { class: 'grow' }, h('b', {}, 'Maps for no signal'), h('small', {}, 'Trails are saved already. Add satellite images here.')), ic('chev')),
    h('button', { onclick: () => open('rules', 'full') }, ic('info'), h('span', { class: 'grow' }, h('b', {}, 'Local rules'), h('small', {}, 'Needles streets, permits, wilderness, reservations')), ic('chev'))));
  if (S.net) kids.push(h('p', { class: 'hint' }, `Trail map: OpenStreetMap, ${age(S.net.osm || S.net.made)}. ${S.land ? `Land ownership: BLM, ${age(S.land.made)}.` : ''}`));
  return h('div', {}, kids);
}

/* ------------------------------------------------------------ GPX export */

function exportView() {
  const cur = S.cur;
  if (!cur) return h('div', {}, head('Export GPX'), h('p', { class: 'hint' }, 'Make a route first.'));
  const name = h('input', { class: 'txtin', value: cur.name, maxlength: 120, 'aria-label': 'Route name' });
  const file = () => {
    const eles = cur.coords.map(([x, y]) => Elev.at(x, y));
    const title = name.value.trim() || cur.name;
    const c = cur.coords;
    const ends = [{ lon: c[0][0], lat: c[0][1], name: 'Start', sym: 'Flag, Green' }, { lon: c[c.length - 1][0], lat: c[c.length - 1][1], name: 'Finish', sym: 'Flag, Red' }];
    const veh = VEHICLES[cur.veh];
    const text = E.toGPX({ name: title, desc: `${miles(cur.sum.len)}${veh ? ` for a ${vehicleNoun(cur.veh)}` : ''}. Made with Rio 35 from OpenStreetMap data.`, coords: c, eles: eles.some((e) => e != null) ? eles : null, cues: S.gpxTurns ? cur.cues : null, points: ends, times: cur.times || null });
    return new File([text], `${E.slug(title)}.gpx`, { type: 'application/gpx+xml' });
  };
  const canShare = !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'a.gpx', { type: 'application/gpx+xml' })] });
  const download = (f) => {
    const url = URL.createObjectURL(f);
    const a = h('a', { href: url, download: f.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast(`Downloaded ${f.name}.`);
  };
  return h('div', {}, head('Export GPX'),
    h('label', {}, h('span', { class: 'hint' }, 'Name'), name),
    toggle('Add a waypoint at every turn', 'Handy on a GPS that has no turn prompts of its own.', !!S.gpxTurns, (v) => (S.gpxTurns = v)),
    h('div', { class: 'btns fill' },
      canShare ? h('button', { class: 'btn main', onclick: async () => {
        const f = file();
        try {
          await navigator.share({ files: [f], title: f.name });
        } catch (e) {
          if (e.name !== 'AbortError') download(f);
        }
      } }, ic('share'), 'Share or save') : null,
      h('button', { class: `btn${canShare ? '' : ' main'}`, onclick: () => download(file()) }, ic('import'), 'Download')),
    h('p', { class: 'hint' }, 'The file opens in Garmin, Polaris Ride Command, onX, Gaia, Trail Tech and most other GPS apps.'));
}

/* --------------------------------------------------------------- vehicle */

function drawVehicles() {
  const list = [['sxs', 'Side-by-side'], ['truck', 'Truck'], ['bike', 'Dirt bike'], ['all', 'All']];
  const bar = radios(list.map(([v, label]) => [v, vehicle(v), h('span', {}, label)]), set.veh, (v) => pickVehicle(v), 'veh', 'Show trails for');
  bar.id = 'veh';
  $('veh').replaceWith(bar);
}
function pickVehicle(v, quiet = false) {
  if (v === set.veh) return;
  set.veh = v;
  keep();
  drawVehicles();
  const now = document.querySelector('#veh [aria-checked=true]');
  if (now && !quiet) now.focus({ preventScroll: true });
  applyFilter();
  if (!quiet) refresh();
}
function applyFilter() {
  const all = ['hwy', 'road', 'dirt', 'access', 'trail', 'single', 'foot', 'aisle', 'race'];
  const kinds = set.hideKinds.length ? all.filter((k) => !set.hideKinds.includes(k) && !(k === 'aisle' && set.hideKinds.includes('access'))) : null;
  map.setFilter({ veh: set.veh, plated: set.plated, unconfirmed: set.unconfirmed, kinds, onlySingle: set.veh === 'bike' && set.onlySingle });
}
function vehicleView() {
  const v = set.veh;
  const change = (k) => (on) => {
    set[k] = on;
    keep();
    applyFilter();
    refresh();
  };
  const kids = [head(v === 'all' ? 'All trails' : VEHICLES[v].label)];
  const list = [];
  if (v === 'bike') {
    list.push(toggle('Show single track only', 'Hides roads and two-track. Routes can still use them to connect.', set.onlySingle, change('onlySingle')));
    list.push(toggle('Ride unconfirmed single track', 'Dashed trails: nobody has mapped them as open to motorcycles. Some are hiking trails.', set.unconfirmed, change('unconfirmed')));
  }
  if (v === 'all') list.push(toggle('Include unconfirmed single track in routes', 'Dashed trails: nobody has mapped them as open to motorcycles.', set.unconfirmed, change('unconfirmed')));
  if (v === 'sxs' || v === 'bike') list.push(toggle('Plated for paved roads', 'Street-legal, with a license plate. Off: routes stay off pavement where they can and flag it where they can\'t. Needles off-highway streets are fine either way.', set.plated, change('plated')));
  list.push(toggle('Prefer public land', 'Goes around large private tracts and roads marked private when there is another way. Never blocks them.', set.lessPrivate, change('lessPrivate')));
  if (v !== 'all') {
    const box = h('input', { type: 'number', inputmode: 'numeric', min: 10, max: 900, value: set.range[v], id: 'range', onchange: (e) => {
      const n = Math.max(10, Math.min(900, Math.round(+e.target.value) || E.VEHICLES[v].range));
      e.target.value = n;
      set.range[v] = n;
      keep();
      if (S.cur) refresh();
    } });
    list.push(h('label', { class: 'opt', for: 'range' }, h('span', { class: 'grow' }, 'Fuel range in miles', h('small', {}, 'You get a warning when a route comes close to it.')), box));
  }
  kids.push(h('div', {}, list));
  kids.push(h('p', { class: 'hint' }, { sxs: 'Shows roads, dirt roads and two-track wide enough for a side-by-side. Hides single track, interstates and anything closed to motor vehicles.', truck: 'Shows every road and two-track a full-size truck can use. Hides single track and width-limited trails.', bike: 'Shows single track plus every dirt road and two-track. Solid blue trails are mapped as open to motorcycles.', all: 'Shows everything on the map, including hiking and bike paths and trails closed to motor vehicles. Routes only use what a side-by-side, truck or dirt bike may ride.' }[v]));
  return h('div', {}, kids);
}

/* ---------------------------------------------------------------- layers */

function setLand(on) {
  set.priv = on;
  keep();
  $('b-land').setAttribute('aria-pressed', String(on));
  map.show('private', on);
}
function layersView() {
  const flip = (key, group) => (on) => {
    set[key] = on;
    keep();
    map.show(group, on);
  };
  const legend = [['trail', '4x4 trails'], ['dirt', 'Dirt roads'], ['single', 'Single track'], ['access', 'Access roads'], ['road', 'Paved and city roads'], ['hwy', 'Highways'], ['foot', 'Hiking and bike paths']];
  return h('div', {}, head('Map layers'),
    radios(Object.entries(BASES).map(([id, b]) => [id, b.label, h('small', {}, b.note)]), set.base, (v) => { setBase(v); render(); }, 'basegrid', 'Base map'),
    h('div', {},
      toggle('Live location', 'Your dot moves as you do. Tap the arrow button to keep the map on you, and again to turn it the way you face.', live.mode !== 'off', (on) => {
        set.live = on;
        keep();
        if (on) live.start({ go: true });
        else live.stop();
      }),
      toggle('Large private tracts', 'Yellow: big, empty land that looks public but isn\'t, from BLM records. Towns and small parcels aren\'t marked.', set.priv, (v) => { setLand(v); }, 'yel'),
      toggle('Closed areas', 'Wilderness, and parks that bar your vehicle', set.wild, flip('wild', 'wild')),
      toggle('Other land', 'Reservations, refuge, parks, state land', set.other, flip('other', 'other')),
      toggle('Fuel, camps, gates and places', null, set.places, flip('places', 'places')),
      toggle('Trail names', null, set.labels, flip('labels', 'labels')),
      toggle('3D terrain', null, S.terrain, (v) => { S.terrain = v; map.setTerrain(v); })),
    h('div', { class: 'group' }, h('h3', {}, 'Trail types'), legend.map(([k, label]) => h('label', { class: 'opt' }, swatch(k, k === 'foot' || k === 'access'), h('span', { class: 'grow' }, label), h('input', { type: 'checkbox', role: 'switch', checked: !set.hideKinds.includes(k), onchange: (e) => {
      set.hideKinds = e.target.checked ? set.hideKinds.filter((x) => x !== k) : [...set.hideKinds, k];
      keep();
      applyFilter();
    } }))),
      h('p', { class: 'hint' }, 'The filter for your vehicle still applies. Mint green marks the Needles off-highway streets.')),
    h('div', { class: 'btns' }, h('button', { class: 'btn small', onclick: refreshData }, ic('loop'), 'Update trail data')));
}
function setBase(v) {
  set.base = v;
  keep();
  map.setBase(v);
  credit();
}
function credit() {
  const b = BASES[map.base];
  $('credit').replaceChildren(h('a', { href: 'https://www.openstreetmap.org/copyright', target: '_blank', rel: 'noopener' }, '\u00a9 OpenStreetMap'), b.credit ? `, ${b.credit}` : '', ', BLM');
}

/* ---------------------------------------------------------------- search */

function openSearch(to = 'go') {
  if (!ready()) return;
  S.search = { q: '', to };
  open('search', 'full');
  const box = $('q');
  if (box) box.focus();
}
function searchView() {
  const { to } = S.search;
  const list = h('div', { class: 'rows' });
  const fill = () => {
    const q = S.search.q.trim();
    const spot = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
    const rows = [];
    if (spot) {
      let lat = +spot[1];
      let lon = +spot[2];
      if (lon > 0 && lon > 90) lon = -lon;
      if (Math.abs(lat) > 90) [lat, lon] = [lon, lat];
      rows.push(h('button', { onclick: () => useResult({ lon, lat, text: 'Coordinates' }) }, ic('pin'), h('span', { class: 'grow' }, h('b', {}, `${lat}, ${lon}`), h('small', {}, E.inRegion(lon, lat) ? 'Go to these coordinates' : 'Outside the 35-mile area'))));
    }
    const found = q ? S.net.search(q, 25) : S.net.poi.filter((x) => x[0] === 'place' && /city|town|village|hamlet|neighbourhood/.test(x[4])).sort((a, b) => E.dist(a[2], a[3], HOME.lon, HOME.lat) - E.dist(b[2], b[3], HOME.lon, HOME.lat)).slice(0, 8).map(([, text, lon, lat]) => ({ type: 'poi', poi: 'place', text, lon, lat }));
    for (const r of found) {
      rows.push(r.type === 'way'
        ? h('button', { onclick: () => useResult(r) }, swatch(r.kind), h('span', { class: 'grow' }, trailName(r.text), h('small', {}, `${E.KIND_LABEL[r.kind]}, ${miles(r.len)}`)))
        : h('button', { onclick: () => useResult(r) }, ic(r.poi === 'fuel' ? 'fuel' : 'pin'), h('span', { class: 'grow' }, h('b', {}, r.text), h('small', {}, `${r.poi === 'place' ? 'Place' : POI[r.poi].label}, ${r.text === HOME.name ? 'the center of this map' : `${miles(E.dist(r.lon, r.lat, HOME.lon, HOME.lat))} from ${HOME.name}`}`))));
    }
    if (q && !rows.length) rows.push(h('p', { class: 'hint' }, 'Nothing by that name in the area. Try part of the name, or a route number like NS229.'));
    list.replaceChildren(...rows);
  };
  const box = h('input', { class: 'txtin', id: 'q', type: 'search', placeholder: 'Trail, road, BLM number or place', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search', value: S.search.q, oninput: (e) => { S.search.q = e.target.value; fill(); }, onkeydown: (e) => { if (e.key === 'Enter') { const first = list.querySelector('button'); if (first) first.click(); } } });
  fill();
  return h('div', {}, head(to === 'a' ? 'Choose your start' : to === 'b' ? 'Choose your end' : 'Search'), box, list);
}
function useResult(r) {
  const { to } = S.search;
  let { lon, lat } = r;
  if (r.type === 'way') {
    /* a long trail has many ends: use the part nearest your other point, or home */
    const ref = (to === 'a' ? S.route.b : to === 'b' ? S.route.a : null) || HOME;
    let best = Infinity;
    for (const e of r.edges) {
      const [x, y] = S.net.slice(e, S.net.eL[e] / 2, S.net.eL[e] / 2)[0];
      const d = E.dist(x, y, ref.lon, ref.lat);
      if (d < best) {
        best = d;
        lon = x;
        lat = y;
      }
    }
  }
  if (document.activeElement) document.activeElement.blur();
  S.over = null;
  sheetBefore = 'low';
  if (!wide.matches) setSheet('low');
  if (to === 'a' || to === 'b') {
    setEnd(to, lon, lat, r.text === 'Coordinates' ? null : r.text);
    return;
  }
  render(true);
  if (r.type === 'way') {
    map.fitBox(S.net.boundsOf(r.edges));
    showInfo(lon, lat, { edges: r.edges });
  } else {
    showInfo(lon, lat, { place: r });
    map.go(lon, lat, Math.max(13, map.zoom));
  }
}

/* ----------------------------------------------------------- spot details */

const TRACK = { grade1: 'Solid, well kept', grade2: 'Mostly solid', grade3: 'Hard and soft mixed', grade4: 'Mostly soft', grade5: 'Soft or loose' };
const SMOOTH = { excellent: 'Smooth', good: 'Smooth', intermediate: 'Fair', bad: 'Rutted', very_bad: 'High clearance needed', horrible: '4x4 needed', very_horrible: 'Extreme off-road', impassable: 'Not passable on wheels' };

function showInfo(lon, lat, { edges = null, place = null } = {}) {
  const net = S.net;
  const hit = net.near(lon, lat, Math.max(30, map.metres(26)), (e) => map.kindsShown.includes(net.way(e).k)).sort((a, b) => a.d - b.d)[0];
  const e = edges ? edges.reduce((m, x) => (net.near(lon, lat, 60, (y) => y === x).length ? x : m), edges[0]) : hit ? hit.e : null;
  const whole = e != null ? net.trail(e) : null;
  S.info = { lon, lat, e, whole, place, land: S.land ? S.land.at(lon, lat) : null, ele: undefined };
  const info = S.info;
  map.drawWhole(edges ? edges.map((x) => net.slice(x, 0, net.eL[x])) : whole ? whole.edges.map((x) => net.slice(x, 0, net.eL[x])) : []);
  map.setPins('drop', [{ id: 'd', lon, lat, cls: 'drop', html: '<span></span>', label: 'Selected spot' }]);
  Elev.ready([[lon, lat]]).then(() => {
    info.ele = Elev.at(lon, lat);
    if (S.info === info && S.over === 'info') render();
  });
  open('info');
}

function infoView() {
  const i = S.info;
  const net = S.net;
  const kids = [];
  let title = i.place ? i.place.text : 'This spot';
  const facts = [];
  const fact = (k, v) => v && facts.push(h('li', {}, h('span', {}, k), h('div', { class: 'sel' }, v)));
  if (i.e != null) {
    const w = net.way(i.e);
    const t = net.tagsOf(i.e);
    if (!i.place) title = net.shortLabel(i.e);
    const shut = i.land && w.k !== 'hwy' ? S.land.closure(i.lon, i.lat, i.land) : { wild: '', zone: '' };
    const no = (v) => (shut.wild ? 'Wilderness' : shut.zone && E.bans(shut.zone, v, set.plated) ? (shut.zone === E.MOJAVE && v === 'sxs' ? 'Not allowed' : 'Street-legal only') : '');
    const say = (code, v) => (code && no(v) ? no(v) : code === 1 ? (t.src === 'traced' ? 'Not confirmed' : 'Open') : code === 2 ? (w.reason === 'private' ? 'Marked private' : `Needs ${w.reason === 'permit' ? 'a permit' : 'permission'}`) : code === 3 ? 'Not confirmed' : v === 'bike' ? 'Not allowed' : w.k === 'single' ? 'Too narrow' : 'Not allowed');
    kids.push(h('div', { class: 'can' }, E.VEH.map((v) => h('div', { class: w.perm[v] && !no(v) ? '' : 'no' }, vehicle(v), h('b', {}, VEHICLES[v].label), say(w.perm[v], v)))));
    const mix = {};
    for (const e of i.whole.edges) mix[net.way(e).k] = (mix[net.way(e).k] || 0) + net.eL[e];
    const most = Object.entries(mix).sort((a, b) => b[1] - a[1])[0][0];
    fact('Type', `${E.KIND_LABEL[w.k]}${Object.keys(mix).length > 1 ? ' at this spot' : ''}`);
    fact('Length', `${miles(i.whole.len)}${Object.keys(mix).length > 1 ? `, mostly ${E.KIND_LABEL[most].toLowerCase()}` : ''}`);
    fact('Number', w.ref);
    fact('Surface', t.surface ? t.surface.replace(/_/g, ' ') : w.k === 'road' && w.su === 0 ? 'Not mapped, may be dirt' : null);
    fact('Condition', [TRACK[t.tracktype], SMOOTH[t.smoothness], t['4wd_only'] === 'yes' ? '4x4 only' : null].filter(Boolean).join('. '));
  }
  if (i.place && POI[i.place.poi]) fact('What', POI[i.place.poi].label);
  if (i.land) fact('Land', i.land.owner ? i.land.name || E.OWNERS[i.land.owner] : 'BLM or other public land');
  if (i.land && i.land.wild) fact('Wilderness', `${i.land.wild}. No motor vehicles.`);
  if (i.ele != null) fact('Elevation', feet(i.ele));
  const at = `${i.lat.toFixed(5)}, ${i.lon.toFixed(5)}`;
  fact('Position', [h('span', {}, at), h('button', { onclick: async () => {
    try {
      await navigator.clipboard.writeText(at);
      toast('Position copied.');
    } catch {
      toast(at);
    }
  } }, 'Copy')]);
  const name = i.place ? i.place.text : null;
  const go = (fn) => () => {
    map.setPins('drop', []);
    map.drawWhole([]);
    S.over = null;
    fn();
  };
  kids.push(h('div', { class: 'btns' },
    h('button', { class: 'btn small', onclick: go(() => { S.tab = 'route'; drawTabs(); setEnd('a', i.lon, i.lat, name); }) }, h('i', { class: 'dot' }), 'Start here'),
    h('button', { class: 'btn small', onclick: go(() => { S.tab = 'route'; drawTabs(); setEnd('b', i.lon, i.lat, name); }) }, h('i', { class: 'dot end-dot' }), 'End here'),
    i.e != null ? h('button', { class: 'btn small', onclick: go(() => { S.tab = 'explore'; drawTabs(); startExplore(i.lon, i.lat); }) }, ic('tree'), 'Explore') : null,
    null));
  kids.push(h('ul', { class: 'facts' }, facts));
  if (i.e != null) {
    const w = net.way(i.e);
    const t = net.tagsOf(i.e);
    const said = ['access', 'motor_vehicle', 'vehicle', 'ohv', 'atv', 'utv', 'side_by_side', 'motorcar', 'motorcycle'].some((k) => t[k]);
    if (t.src === 'blm') kids.push(h('p', { class: 'hint' }, `From BLM's route inventory, which lists it as open to ${w.k === 'single' ? 'motorcycles' : 'motor vehicles'}. OpenStreetMap doesn't have it.`));
    else if (t.src === 'traced') kids.push(h('p', { class: 'hint' }, `Traced from satellite images in December 2026. Nobody has recorded who may use it, so signs and gates have the last word.${/railroad/i.test(w.name) ? ' The strip beside the tracks usually belongs to the railroad.' : ''}`));
    else if (!said && ['trail', 'dirt', 'access'].includes(w.k) && !(i.land && i.land.wild)) kids.push(h('p', { class: 'hint' }, 'Nobody has mapped any limits on this one, so it counts as open. Signs on the ground have the last word.'));
    if (!t.src) kids.push(h('p', { class: 'hint' }, 'Something wrong? ', h('a', { href: `https://www.openstreetmap.org/way/${net.wId[net.eW[i.e]]}`, target: '_blank', rel: 'noopener' }, 'Fix it on OpenStreetMap'), '.'));
  }
  return h('div', {}, head(title), kids);
}

/* ------------------------------------------------------- offline imagery */

function openOffline(item) {
  S.offline = { item, count: null, job: null };
  Data.tileCount().then((n) => {
    if (S.offline) S.offline.count = n;
    if (S.over === 'offline') render();
  });
  open('offline');
}
function offlineView() {
  const o = S.offline;
  const cur = S.cur;
  const kids = [head('Maps for no signal')];
  kids.push(h('p', { class: 'hint' }, 'Every trail, road and land boundary is already saved on this device. Satellite images are big, so you choose which ones to keep.'));
  const target = o.item || cur;
  const run = async (urls, what) => {
    if (!('caches' in window)) {
      toast('This browser can\'t store maps. Open the app from your Home Screen.');
      return;
    }
    const ctl = new AbortController();
    o.job = { done: 0, total: urls.length, ctl, what };
    render();
    let last = 0;
    try {
      const r = await Data.saveTiles(urls, (done) => {
        o.job.done = done;
        if (Date.now() - last > 250 && S.over === 'offline') {
          last = Date.now();
          const bar = document.querySelector('#off-bar i');
          const txt = $('off-txt');
          if (bar) bar.style.width = `${(done / urls.length) * 100}%`;
          if (txt) txt.textContent = `${done} of ${urls.length} images`;
        }
      }, ctl.signal);
      toast(r.stopped ? 'Stopped. What was saved so far is kept.' : r.failed ? `Saved, but ${r.failed} images didn't arrive. Run it again to fill the gaps.` : `${what} saved for no signal.`);
    } catch {
      toast('This device is out of space for maps.');
    }
    o.job = null;
    o.count = await Data.tileCount();
    if (S.over === 'offline') render();
  };
  if (o.job) {
    kids.push(h('div', { class: 'group' }, h('p', { id: 'off-txt' }, `${o.job.done} of ${o.job.total} images`), h('div', { class: 'meter', id: 'off-bar', style: 'height:8px;border-radius:4px;background:var(--sunk);overflow:hidden;margin:8px 0 12px' }, h('i', { style: `display:block;height:100%;background:var(--accent);width:${(o.job.done / o.job.total) * 100}%` })), h('button', { class: 'btn', onclick: () => o.job.ctl.abort() }, 'Stop')));
  } else {
    const size = (n) => `about ${Math.max(1, Math.round((n * 26) / 1000))} MB`;
    if (target) {
      const urls = Data.tileList({ line: target.coords, from: 9, to: 16 });
      kids.push(h('button', { class: 'btn main', onclick: () => run(urls, 'Your route is') }, ic('route'), `Save this route, ${size(urls.length)}`));
    }
    const b = map.map.getBounds();
    const box = { w: b.getWest(), e: b.getEast(), s: b.getSouth(), n: b.getNorth() };
    const small = map.zoom >= 10.5;
    const urls = small ? Data.tileList({ box, from: 9, to: 16 }) : [];
    const okay = small && urls.length <= 6000;
    kids.push(h('button', { class: 'btn', disabled: !okay, onclick: () => run(urls, 'This area is') }, ic('map'), okay ? `Save the area on screen, ${size(urls.length)}` : 'Zoom in to save the area on screen'));
    kids.push(h('p', { class: 'hint' }, 'Saved images come from the USGS satellite layer, which is public. The map switches to it by itself when you lose signal.'));
    if (o.count) kids.push(h('div', { class: 'rows' }, h('div', { class: 'opt' }, h('span', { class: 'grow' }, `${o.count.toLocaleString('en-US')} images saved`, h('small', {}, size(o.count))), h('button', { class: 'btn small bad', onclick: async () => { await Data.clearTiles(); o.count = 0; render(); toast('Saved images removed.'); } }, 'Remove'))));
  }
  return h('div', {}, kids);
}

/* ----------------------------------------------------------- local rules */

function rulesView() {
  const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  const part = (title, ...text) => h('div', { class: 'group' }, h('h3', {}, title), h('p', { class: 'hint' }, ...text));
  return h('div', {}, head('Local rules'),
    part('Riding Needles streets', 'Since June 2026 the city has 9.2 miles of streets open to off-highway vehicles, marked mint green on this map. Marina Drive from Rio Buena Vista meets that network at River Road; Marina Drive itself is not part of it. On network streets: daylight only, 35 mph or less, with a driver\'s license, insurance and an OHV sticker. Follow the posted Begin and End signs. ', link('https://cityofneedles.com/community/tourism-area-recreation/off-highway-motor-vehicle/', 'City of Needles')),
    part('Stickers by state', 'California needs an OHV sticker, or a nonresident permit if your machine is registered in Arizona. Arizona needs its own OHV decal, including for visitors. ', link('https://ohv.parks.ca.gov/', 'California permits'), ' and ', link('https://azstateparks.com/OHV', 'Arizona decals'), '.'),
    part('Private land', 'Yellow marks big, empty private tracts that are easy to mistake for public land: two square miles or more, with hardly any streets. They come from BLM\'s ownership map, which is not a survey. Towns, small parcels and land BLM hasn\'t classified aren\'t marked. Routes cross yellow without blocking you, and tell you how much. Fences, signs and owners have the last word.'),
    part('Wilderness', 'Sixteen wilderness areas touch this circle, including Dead Mountains, Chemehuevi Mountains and Warm Springs. No motor vehicles in any of them. Some legal roads run in narrow slots between them.'),
    part('Reservations', 'Much of the river valley north of Needles is the Fort Mojave Reservation, and the Chemehuevi Reservation is on the river to the south. Ask the tribe before leaving public roads.'),
    part('Parks and the refuge', 'Side-by-sides are banned from Mojave National Preserve, in the northwest of this map, even with plates. Dirt bikes there must be street-legal. Lake Mead National Recreation Area and Havasu National Wildlife Refuge allow street-legal vehicles only. These areas turn red when your vehicle isn\'t allowed, and routes go around them. ', link('https://www.nps.gov/moja/learn/management/laws-and-policies.htm', 'Preserve rules'), ' and ', link('https://www.fws.gov/refuge/havasu/visit-us/rules-policies', 'refuge rules'), '.'),
    part('How sure is the map?', 'Trails come from OpenStreetMap, which volunteers keep up to date, and from BLM\'s own inventory of open routes. The access roads beside the railroad, from Goffs through Needles and Topock toward Yucca, were traced from satellite images. Washes move, gates get locked and routes close. BLM signs on the ground beat this map. Carry water and tell someone your route.'));
}

/* --------------------------------------------------------------- guidance */

function startGuide(cur) {
  if (!cur) return;
  const g = new Guide({
    route: cur, map, locator: gps, voice: set.voice,
    onVoice: (v) => { set.voice = v; keep(); },
    reroute: (pos, along) => {
      if (!S.net) return null;
      const p = S.net.profile({ veh: cur.veh || set.veh, style: cur.style || set.style, plated: set.plated, unconfirmed: set.unconfirmed, lessPrivate: set.lessPrivate });
      const from = S.net.snap(pos.lon, pos.lat, p, { tol: 25, max: 3000 });
      if (!from) return null;
      /* rejoin a little way ahead, then carry on along the planned line */
      const total = E.lineLength(cur.coords);
      for (const ahead of [800, 2500, 6000, total]) {
        const m = Math.min(total, along + ahead);
        const q = E.pointAlong(cur.coords, m);
        const to = S.net.snap(q.lon, q.lat, p, { tol: 10, max: 400, piece: from.piece });
        const leg = to && S.net.leg(from, to, p);
        if (!leg) continue;
        const rest = [];
        let run = 0;
        for (let i = 1; i < cur.coords.length; i++) {
          run += E.dist(...cur.coords[i - 1], ...cur.coords[i]);
          if (run > m) rest.push(cur.coords[i]);
        }
        const coords = [...leg.coords, ...rest];
        const shift = leg.len - m;
        const cues = [...S.net.cues(leg).slice(0, -1), { m: leg.len, lon: q.lon, lat: q.lat, type: 'straight', angle: 0, text: 'Back on your route' }, ...cur.cues.filter((c) => c.m > m + 20).map((c) => ({ ...c, m: c.m + shift }))];
        const len = E.lineLength(coords);
        const next = { ...cur, coords, cues, sum: { ...cur.sum, len, sec: cur.sum.sec * (len / Math.max(1, cur.sum.len)) } };
        cur = next;
        map.drawRoute(coords, { priv: next.sum.privateSpans || [] });
        return next;
      }
      return null;
    },
    onEnd: () => {
      if (live.mode === 'off') map.setYou(null);
      refresh(true);
      raise('half');
    }
  });
  /* only the line itself while riding: nothing to nudge by accident */
  for (const p of ['scrub', 'letters', 'drop']) map.setPins(p, []);
  map.drawBranches([]);
  map.drawWhole([]);
  const [a, b] = [cur.coords[0], cur.coords[cur.coords.length - 1]];
  map.setPins('ends', [startPin({ lon: a[0], lat: a[1] }), endPin({ lon: b[0], lat: b[1] })]);
  g.start();
}

/* -------------------------------------------------------- live location */

const LOCATE = { off: 'Show my location', wait: 'Finding you', free: 'Follow my location', follow: 'Turn the map the way I face', heading: 'Keep north at the top' };
const compass = new Compass(() => live.turned());
const live = new Live({
  map, gps, compass,
  busy: () => guiding(),
  say: (kind, far) => {
    if (kind === 'blocked') open('where');
    else toast(kind === 'away' ? `You are ${far} miles from ${HOME.name}, outside this map.` : 'Still looking for GPS. It works best under open sky.');
  },
  onMode: (mode) => {
    const b = $('b-locate');
    b.dataset.mode = mode;
    b.setAttribute('aria-label', LOCATE[mode]);
    b.querySelector('use').setAttribute('href', mode === 'heading' ? '#i-heading' : '#i-locate');
    /* turning with you is for riding, so the screen stays on */
    if (mode === 'heading') awake.want('live');
    else awake.drop('live');
    if (S.over === 'layers') render();
  }
});

/** Put the dot on screen and stay with it. */
function showMe() {
  if (live.mode === 'off') live.start({ go: true });
  else if (live.mode === 'free') live.tap();
}

/** What to do when the phone won't share its location. */
function whereView() {
  const step = (...text) => h('li', {}, h('span', {}, ...text));
  return h('div', {}, head('Turn on location'),
    h('p', { class: 'hint' }, 'This device isn\'t sharing its location with Rio 35, so the map can\'t show where you are.'),
    h('ol', { class: 'steps' },
      step('Open ', h('b', {}, 'Settings'), ', then ', h('b', {}, 'Privacy & Security'), ', then ', h('b', {}, 'Location Services'), '. Make sure it\'s on.'),
      step('Tap ', h('b', {}, 'Safari Websites'), ' in the list and choose ', h('b', {}, 'While Using the App'), '.'),
      step('Come back here and try again. If it asks, tap ', h('b', {}, 'Allow'), '.')),
    h('div', { class: 'btns fill' }, h('button', { class: 'btn main', onclick: () => { closeOver(); live.start({ go: true }); } }, ic('locate'), 'Try again')),
    h('p', { class: 'hint' }, 'Still nothing? Open this page in Safari, tap the page menu beside the address, then Website Settings, and set Location to Allow.'));
}

/* --------------------------------------------------------------- loading */

const jobs = {};
function status() {
  const el = $('status');
  const live = Object.values(jobs).filter(Boolean);
  if (!live.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.replaceChildren(...live.map((j) => h('div', {}, h('b', {}, j.text), j.retry ? h('div', { class: 'btns', style: 'margin-top:8px' }, h('button', { class: 'btn small main', onclick: j.retry }, 'Try again')) : h('div', { class: 'meter', style: 'margin-top:7px' }, h('i', { style: `width:${Math.max(4, Math.round(j.v * 100))}%` })))));
}
const say = (what, job) => {
  jobs[what] = job;
  status();
};

async function loadTrails(how = Data.load) {
  say('trails', { text: 'Loading trails', v: 0 });
  try {
    const pack = await how('trails', (v) => say('trails', { text: S.net ? 'Getting the latest trails' : 'Getting every trail within 35 miles. First time only.', v }));
    S.net = new E.Network(pack);
    map.setTrails(S.net.toGeoJSON());
    map.setNeedles(S.net.needlesLines());
    map.setPlaces([...S.net.poi, ...S.net.gates()]);
    joinLand();
    say('trails', null);
    refresh();
    if (!S.net.poi.length && navigator.onLine !== false) {
      const net = S.net;
      Data.addPlaces(pack).then((poi) => {
        if (S.net !== net) return;
        net.poi = poi;
        map.setPlaces([...poi, ...net.gates()]);
      }).catch(() => {});
    }
    return true;
  } catch (e) {
    console.warn('Trails failed to load', e);
    if (S.net) {
      say('trails', null);
      toast('The trail servers didn\'t answer. You still have the trails from before.');
      return false;
    }
    say('trails', { text: navigator.onLine === false ? 'No signal. Trails need one download first.' : 'The trail servers didn\'t answer.', retry: () => loadTrails(how) });
    return false;
  }
}
/** Trails and land arrive in either order. Once both are here, work out what each says about the other. */
let landPack = null;
function joinLand() {
  if (!S.net || !S.land) return;
  if (!S.land.tracts) {
    landPack = markTracts(landPack, S.net);
    S.land = new E.Land(landPack);
    map.setLand(S.land.toGeoJSON());
    Data.kv.set('land', landPack).catch(() => {});
  }
  S.net.useLand(S.land);
}
async function loadLand(how = Data.load) {
  try {
    landPack = await how('land', (v) => say('land', { text: 'Getting land ownership', v }));
    S.land = new E.Land(landPack);
    map.setLand(S.land.toGeoJSON());
    say('land', null);
    if (S.net) {
      joinLand();
      refresh();
    }
  } catch (e) {
    console.warn('Land failed to load', e);
    if (S.land) {
      say('land', null);
      return;
    }
    say('land', { text: 'Land ownership didn\'t load, so private tracts aren\'t marked.', retry: () => loadLand(how) });
  }
}
async function refreshData() {
  if (jobs.trails) return;
  closeOver();
  const done = await loadTrails(Data.refresh);
  if (!done) return;
  await loadLand(Data.refresh);
  toast('Trails and land ownership are up to date.');
}

/* ------------------------------------------------------------ new versions */

let worker = null;
let looked = 0;

/** A new version downloads in the background and waits. Offer it, but never in the middle of a ride. */
function offerUpdate() {
  if (!worker.waiting || !navigator.serviceWorker.controller) return; // nothing newer, or the very first visit
  if (guiding() || recorder.on) {
    setTimeout(offerUpdate, 60000);
    return;
  }
  toast('A new version of Rio 35 is ready.', 'Restart', () => {
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    if (worker.waiting) worker.waiting.postMessage('take over');
    else location.reload();
  }, 15000);
}
async function checkForUpdate() {
  if (!worker) return;
  looked = Date.now();
  await worker.update().catch(() => {}); // no signal: there will be another time
}
async function keepUpToDate() {
  worker = await navigator.serviceWorker.register('sw.js');
  looked = Date.now();
  worker.addEventListener('updatefound', () => {
    const next = worker.installing;
    next.addEventListener('statechange', () => next.state === 'installed' && offerUpdate());
  });
  offerUpdate();
}

/* ----------------------------------------------------------------- start */

const guiding = () => document.body.classList.contains('guiding');

function onTap(lon, lat, point) {
  if (guiding()) return;
  if (['layers', 'vehicle', 'rules', 'search', 'where'].includes(S.over)) {
    if (!wide.matches) {
      closeOver();
      return;
    }
    S.over = null;
  }
  if (!ready()) return;
  if (S.over === 'info') {
    map.setPins('drop', []);
    map.drawWhole([]);
    S.over = null;
  }
  const hit = map.map.queryRenderedFeatures([[point.x - 14, point.y - 14], [point.x + 14, point.y + 14]], { layers: ['poi'] })[0];
  const place = hit && { text: (hit.properties.n || POI[hit.properties.t].label).split('\n')[0], poi: hit.properties.t, lon: hit.geometry.coordinates[0], lat: hit.geometry.coordinates[1] };
  if (S.over === 'detail' || S.over === 'export' || S.over === 'offline' || S.tab === 'saved') {
    if (S.over && S.over !== 'detail') return;
    showInfo(place ? place.lon : lon, place ? place.lat : lat, { place });
    return;
  }
  if (S.tab === 'route') {
    if (place) setEnd(S.route.active, place.lon, place.lat, place.text);
    else setEnd(S.route.active, lon, lat);
  } else if (S.tab === 'build') addPoint(lon, lat);
  else if (S.tab === 'explore') {
    const x = S.ex;
    if (!x.start || x.blocked) {
      startExplore(lon, lat);
      return;
    }
    /* a tap on a drawn branch takes it */
    const reach = map.metres(20);
    let best = null;
    x.opts.forEach((b, i) => {
      const d = E.nearestOnLine(branchCoords(b), lon, lat).d;
      if (d < reach && (!best || d < best.d)) best = { d, chain: [b] };
      if (x.open.has(i)) for (const k of kidsOf(b)) {
        const q = E.nearestOnLine(branchCoords(k), lon, lat).d;
        if (q < reach && (!best || q < best.d - 1)) best = { d: q, chain: [b, k] };
      }
    });
    if (best) take(best.chain);
    else if (!x.legs.length) startExplore(lon, lat);
    else toast('Start over from there?', 'Start here', () => startExplore(lon, lat));
  }
}

async function boot() {
  /* a readable copy of the bottom safe area for the sheet maths */
  $('credit').style.setProperty('--sab', '0px');
  const probe = h('div', { style: 'position:fixed;bottom:0;height:env(safe-area-inset-bottom);width:1px;visibility:hidden' });
  document.body.append(probe);
  const safe = () => $('credit').style.setProperty('--sab', `${probe.offsetHeight}px`);
  safe();
  drawVehicles();
  drawTabs();
  setSheet('low');
  dragSheet();
  $('b-land').setAttribute('aria-pressed', String(set.priv));
  render();

  $('b-tune').onclick = () => (S.over === 'vehicle' ? closeOver() : open('vehicle'));
  $('b-layers').onclick = () => (S.over === 'layers' ? closeOver() : open('layers', 'half'));
  $('b-search').onclick = () => openSearch('go');
  $('b-land').onclick = () => {
    setLand(!set.priv);
    toast(set.priv ? 'Yellow marks large private tracts.' : 'Yellow is off. Routes still mention large private tracts.');
    if (S.over === 'layers') render();
  };
  $('b-locate').onclick = () => {
    if (live.mode === 'off') {
      set.live = true;
      keep();
    }
    live.tap();
  };
  $('b-north').onclick = () => {
    if (live.mode === 'heading') live.tap();
    else map.map.easeTo({ bearing: 0, pitch: S.terrain ? map.map.getPitch() : 0, duration: 400 });
  };
  $('file').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) importFile(f);
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.over) closeOver();
  });

  Object.assign(map.on, {
    tap: onTap,
    drag: (fingers) => fingers > 1 || live.pause(), // a pinch only zooms
    steer: () => live.pause(),
    hold: (lon, lat) => {
      if (guiding() || !ready()) return;
      if (navigator.vibrate) navigator.vibrate(12);
      showInfo(lon, lat);
    },
    touch: (p) => {
      const r = $('ripple');
      r.style.setProperty('--x', `${p.x}px`);
      r.style.setProperty('--y', `${p.y}px`);
      r.classList.remove('go');
      void r.offsetWidth;
      r.classList.add('go');
    },
    move: () => {
      const b = map.map.getBearing();
      const tilted = Math.abs(b) > 0.5 || map.map.getPitch() > 1;
      $('b-north').hidden = !tilted;
      $('b-north').querySelector('svg').style.transform = `rotate(${-b}deg)`;
    },
    moveend: () => {
      const c = map.map.getCenter();
      set.view = { center: [+c.lng.toFixed(5), +c.lat.toFixed(5)], zoom: +map.zoom.toFixed(2) };
      keep();
      if (S.tab === 'explore' && !S.over && S.ex.opts.length && S.net && !guiding()) drawTree();
    },
    tileError: () => {
      if (navigator.onLine === false && map.base === 'sat') {
        map.setBase('usgs');
        credit();
      }
    }
  });

  if (document.fonts && document.fonts.load) await Promise.race([document.fonts.load('600 24px "Rio Label Semibold"'), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
  try {
    await map.start(set.view, set.base);
  } catch (e) {
    console.error(e);
    $('map').append(h('p', { style: 'position:absolute;inset:40% 20px auto;text-align:center;font-weight:600' }, 'This device can\'t draw the map. It needs WebGL 2, which iPhones and iPads have had since iOS 15.'));
    return;
  }
  credit();
  applyFilter();
  map.show('private', set.priv);
  map.show('wild', set.wild);
  map.show('other', set.other);
  map.show('places', set.places);
  map.show('labels', set.labels);

  if (set.live) {
    live.start({ go: true, quiet: true });
    document.addEventListener('pointerdown', () => live.hold(), { once: true, capture: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      live.sleep();
      return;
    }
    live.wake();
    if (Date.now() - looked > 36e5) checkForUpdate(); // a Home Screen app can stay open for days
  });

  let timer = null;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      safe();
      setSheet(sheet.at);
      render();
    }, 150);
  });
  window.addEventListener('offline', () => {
    if (map.base === 'sat') {
      map.setBase('usgs');
      credit();
      toast('No signal. Showing saved USGS images.');
    }
  });
  window.addEventListener('online', () => {
    if (set.base === 'sat' && map.base !== 'sat') {
      map.setBase('sat');
      credit();
    }
  });
  if (navigator.onLine === false && set.base === 'sat') {
    map.setBase('usgs');
    credit();
  }

  Data.items.all().then((list) => {
    S.saved = list;
    if (S.tab === 'saved' && !S.over) render();
  }).catch(() => {});
  recorder.restore().then((had) => {
    if (had) toast('Your last ride recording was cut off.', 'Keep going', () => { recorder.begin(false); showMe(); });
  });

  loadTrails();
  loadLand();
  if ('serviceWorker' in navigator && window.isSecureContext) keepUpToDate().catch((e) => console.warn('Offline support is off', e));
}

boot();

/* for the automated tests */
window.rio35 = { S, set, map, E, gps, live, checkForUpdate };
