/* Shared interface pieces. Text from map data always goes in as text, never as markup. */
import { miles, duration, feet, MI, KINDS, KIND_LABEL, VEHICLES, VEH, MOJAVE, sunset } from './engine.js';
import { TRAIL_COLOR } from './map.js';

const SVG = 'http://www.w3.org/2000/svg';

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'value' || k === 'disabled' || k === 'open') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(9)) if (kid != null && kid !== false && kid !== '') el.append(kid);
  return el;
}

export function s(tag, props, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(props || {})) if (v != null) el.setAttribute(k, v);
  for (const kid of kids.flat(9)) if (kid != null) el.append(kid);
  return el;
}

export const ic = (name, cls = '') => s('svg', { class: `ic ${cls}`, viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('use', { href: `#i-${name}` }));
export const vehicle = (v) => s('svg', { class: 'v', viewBox: '0 0 48 25', 'aria-hidden': 'true' }, s('use', { href: `#v-${v}` }));

/** An arrow bent to the true angle of a turn, in degrees; right is positive. */
export function arrow(angle, cls = '') {
  const svg = s('svg', { class: `ic ${cls}`, viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  const n = Math.abs(angle);
  if (n > 146) {
    /* doubling back: a hook. US drivers turn around to the left. */
    const right = angle > 0 && n < 168;
    svg.append(s('path', { d: 'M17 21V9.500a4.800 4.800 0 0 0-9.600 0V17M3.500 13.200 7.400 17.100l3.900-3.900', transform: right ? 'translate(24 0) scale(-1 1)' : null }));
    return svg;
  }
  /* the sharper the turn, the higher the corner and the further the stem moves aside, so the arm stays clear of it */
  const a = (angle * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const cx = 12 - (n > 90 ? Math.sign(angle) : dx) * 4.5;
  const cy = n > 90 ? 8.5 - ((n - 90) / 56) * 4.3 : 12.5 - 4 * Math.abs(dx);
  const len = dy < -0.01 ? Math.min(9 + 3 * Math.abs(dx), (cy - 3) / -dy) : 12;
  const x = cx + dx * len;
  const y = cy + dy * len;
  const head = (t) => {
    const c = Math.cos(t);
    const q = Math.sin(t);
    return `${(x - 4.9 * (dx * c - dy * q)).toFixed(1)} ${(y - 4.9 * (dx * q + dy * c)).toFixed(1)}`;
  };
  const r = Math.min(3.2, len * 0.4);
  const bend = `M${cx.toFixed(1)} 21.200V${(cy + r).toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${(cx + dx * r).toFixed(1)} ${(cy + dy * r).toFixed(1)}L${x.toFixed(1)} ${y.toFixed(1)}`;
  svg.append(s('path', { d: `${bend}M${head(0.72)}L${x.toFixed(1)} ${y.toFixed(1)}L${head(-0.72)}` }));
  return svg;
}

/** A straight arrow pointing along a compass heading, as seen on the map right now. */
export function pointer(angle, cls = '') {
  return s('svg', { class: `ic ${cls}`, viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('path', { d: 'M12 21V3.500M5.500 10 12 3.500 18.500 10', transform: `rotate(${angle.toFixed(0)} 12 12)` }));
}

export function cueIcon(c, cls = '') {
  if (c.type === 'start') return ic('go', cls);
  if (c.type === 'finish') return ic('pin', cls);
  const k = { 'keep-left': -28, 'keep-right': 28, straight: 0, uturn: 180 }[c.type];
  return arrow(k ?? c.angle, cls);
}

/** A trail's name, with BLM and highway numbers shown as a route marker. */
export function trailName(text) {
  const t = (text || '').split(';')[0];
  const m = /^(BLM|US|AZ|CA|NV|I|CR|NF|SR)[ -]?([A-Z]{0,2}\d+[A-Z]?)$/.exec(t);
  if (m) return h('span', { class: 'name' }, h('span', { class: 'mark' }, m[1] === 'BLM' ? m[2] : `${m[1]} ${m[2]}`), m[1] === 'BLM' ? h('span', {}, 'BLM route') : null);
  const p = /^(.*) \((?:BLM )?([^)]+)\)$/.exec(t);
  if (p) return h('span', { class: 'name' }, h('span', { class: 'mark' }, p[2]), h('span', {}, p[1]));
  return h('span', { class: 'name' }, h('span', {}, t));
}

export const swatch = (kind, dash = false) => h('i', { class: `sw${dash ? ' dash' : ''}`, style: `--c:${TRAIL_COLOR[kind]};background:${TRAIL_COLOR[kind]}` });
export const clock = (d) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/* ---- the numbers ---- */

export function numbers(sum, elev, small = false) {
  const cell = (big, label) => h('div', { class: small ? 'sm' : null }, big, h('small', {}, label));
  return h('div', { class: 'nums' }, cell(miles(sum.len), 'distance'), cell(duration(sum.sec), 'riding time'), elev ? cell(feet(elev.up), 'climb') : null);
}

export function mixBar(sum) {
  const list = KINDS.filter((k) => (sum.kinds[k] || 0) > 20).map((k) => [k, sum.kinds[k]]).sort((a, b) => b[1] - a[1]);
  if (!list.length) return null;
  return h('div', { class: 'mix' },
    h('div', { class: 'bar', 'aria-hidden': 'true' }, list.map(([k, m]) => h('i', { style: `flex:${m} 0 0;background:${TRAIL_COLOR[k]}` }))),
    h('ul', {}, list.map(([k, m]) => h('li', {}, swatch(k), h('span', {}, `${KIND_LABEL[k]} `, h('b', {}, miles(m)))))));
}

const NOUN = { sxs: 'side-by-side', truck: 'truck', bike: 'dirt bike', all: 'vehicle' };
export const vehicleNoun = (v) => NOUN[v];

/** Everything worth knowing before riding a route. `part` picks the red ones or the rest. */
export function notes(sum, { veh, range, routed = false, now = new Date() }, part) {
  const out = [];
  const add = (cls, icon, bold, text = '') => out.push(h('li', { class: cls }, typeof icon === 'string' ? ic(icon) : icon, h('span', {}, bold ? h('b', {}, bold) : null, bold && text ? ' ' : '', text)));
  const L = sum.land || {};
  const big = 60; // metres; anything less is GPS and boundary fuzz
  /* the router goes around closed land whenever it can, so if it's on a planned route there is no other way */
  const stuck = routed ? 'No mapped way avoids it.' : 'Pick another way.';

  for (const [name, m] of Object.entries(sum.wild || {})) if (m > big) add('red', 'warn', `${miles(m)} inside ${name}.`, `Motor vehicles are not allowed there. ${stuck}`);
  for (const [name, m] of Object.entries(sum.banned || {})) {
    if (m > big) add('red', 'warn', `${miles(m)} in ${name}.`, name === MOJAVE && veh === 'sxs' ? `The Park Service bans side-by-sides there, with or without plates. ${stuck}` : `Only street-legal vehicles are allowed there, so not a ${NOUN[veh]} without plates. ${stuck}`);
  }
  if (sum.unconfirmed > big) add('red', 'warn', `${miles(sum.unconfirmed)} of unconfirmed single track.`, 'Nobody has mapped it as open to motorcycles. Check the signs before you ride it.');

  const priv = (L.private || 0) + (L.unclear || 0);
  const road = ((sum.landRoad || {}).private || 0) + ((sum.landRoad || {}).unclear || 0);
  const box = h('i', { class: 'sw box' });
  if (priv > big || sum.privRoad > big) {
    const parts = [];
    if (priv > big && (L.unclear || 0) > big) parts.push(`BLM lists ${L.unclear > priv * 0.95 ? 'it' : `${miles(L.unclear)} of that`} as unclassified, which here usually means private.`);
    if (sum.privRoad > big) parts.push(priv > big ? `${miles(sum.privRoad)} follows roads marked private.` : 'Nothing is blocked. Respect signs and gates.');
    if (priv > big) parts.push('Nothing is blocked. Respect signs, gates and owners.');
    add('yellow', box, priv > big ? `${miles(priv)} of trail on private land.` : `${miles(sum.privRoad)} on roads marked private.`, parts.join(' '));
  } else if (road > big) add('', box, '', `Public roads on this route pass through ${miles(road)} of private land.`);

  if (L.tribal > big) add('', 'info', `${miles(L.tribal)} of trail on tribal land.`, 'Get permission from the tribe before you ride it.');
  const barred = Object.keys(sum.banned || {});
  if (L.refuge > big && !barred.some((n) => /Refuge/.test(n))) add('', 'info', `${miles(L.refuge)} of trail in Havasu National Wildlife Refuge.`, 'Street-legal vehicles only. Stay on the designated roads.');
  if (L.park > big && !barred.some((n) => !/Refuge/.test(n))) add('', 'info', `${miles(L.park)} of trail on National Park Service land.`, 'Street-legal vehicles only. Stay on open roads.');
  if (L.state > big) add('', 'info', `${miles(L.state)} of trail on state land.`, 'Arizona State Trust Land can require a recreation permit.');

  const maybe = sum.maybe > 160 ? `${sum.street > big ? 'Another ' : ''}${miles(sum.maybe)} of road has no surface on the map and may be paved.` : '';
  if (sum.street > big) add('', 'info', `${miles(sum.street)} on paved public roads${sum.highway > big ? `, ${miles(sum.highway)} of it highway` : ''}.`, `Your ${NOUN[veh]} needs to be plated for those. ${maybe}`);
  else if (maybe) add('', 'info', '', `${maybe} Your ${NOUN[veh]} needs to be plated for pavement.`);
  if (sum.town > big) add('', 'info', `${miles(sum.town)} on Needles streets outside the off-highway network.`, `A ${NOUN[veh]} without plates is not legal there.`);
  if (sum.net > big && (veh === 'sxs' || veh === 'bike')) add('', 'info', `${miles(sum.net)} on the Needles off-highway street network.`, 'Daylight only, 35 mph or less, with a license, insurance and OHV sticker.');
  if (sum.gates && sum.gates.length) {
    const locked = sum.gates.filter((g) => g.locked).length;
    add('', 'gate', `${sum.gates.length} ${sum.gates.length === 1 ? 'gate' : 'gates'}.`, locked ? `${locked} marked locked or private.` : 'Leave them as you find them.');
  }
  if (sum.rough > big) add('', 'info', `${miles(sum.rough)} rated very rough.`);
  if (range && sum.len > range * MI * 0.8) add('', 'fuel', sum.len > range * MI ? `Longer than your ${range}-mile range.` : `Uses most of your ${range}-mile range.`, 'Plan where you will fill up.');
  const end = new Date(now.getTime() + sum.sec * 1000);
  const set = sunset(now);
  if (now < set && end > set) add('', 'sun', `Sunset is ${clock(set)}.`, `Leaving now, you would finish around ${clock(end)}.`);
  const list = out.filter((li) => li.classList.contains('red') === (part === 'red'));
  return list.length ? h('ul', { class: 'notes' }, list) : null;
}

export function fits(sum) {
  return h('div', { class: 'can' }, VEH.map((v) => {
    const ok = sum.fits[v];
    const unsure = v === 'bike' && ok && sum.bikeUnsure;
    return h('div', { class: ok ? '' : 'no' }, vehicle(v), h('b', {}, VEHICLES[v].label), ok ? (unsure ? 'Check signs' : 'Can ride it all') : 'Not all of it');
  }));
}

/* ---- elevation ---- */

export function elevation(prof, onScrub) {
  const el = h('div', { class: 'elev' });
  const read = h('div', { class: 'read' }, `Low ${feet(prof.min)}, high ${feet(prof.max)}. Climbs ${feet(prof.up)}, drops ${feet(prof.down)}.`);
  const rest = read.textContent;
  const draw = () => {
    const W = Math.max(200, el.clientWidth || 340);
    const H = 96;
    const top = 16;
    const total = prof.line[prof.line.length - 1].m;
    const span = Math.max(30, prof.max - prof.min);
    const x = (m) => (m / total) * W;
    const y = (e) => H - 2 - ((e - prof.min) / span) * (H - top - 8);
    const pts = prof.line.filter((p) => p.e != null).map((p) => `${x(p.m).toFixed(1)},${y(p.e).toFixed(1)}`);
    const cursor = s('g', { style: 'display:none' }, s('line', { y1: 8, y2: H, stroke: 'currentColor', 'stroke-width': 1.5 }), s('circle', { r: 5, fill: 'var(--route)', stroke: 'var(--paper)', 'stroke-width': 2 }));
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': rest },
      s('polygon', { points: `0,${H} ${pts.join(' ')} ${W},${H}`, fill: 'var(--route)', opacity: '.16' }),
      s('polyline', { points: pts.join(' '), fill: 'none', stroke: 'var(--route)', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }),
      s('text', { x: 0, y: 11, class: 'lab' }, feet(prof.max)),
      s('text', { x: W, y: 11, class: 'lab', 'text-anchor': 'end' }, miles(total)),
      cursor);
    const move = (e) => {
      const b = svg.getBoundingClientRect();
      const m = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)) * total;
      let p = prof.line[0];
      for (const q of prof.line) if (q.e != null && Math.abs(q.m - m) < Math.abs(p.m - m)) p = q;
      cursor.style.display = '';
      cursor.children[0].setAttribute('x1', x(p.m));
      cursor.children[0].setAttribute('x2', x(p.m));
      cursor.children[1].setAttribute('cx', x(p.m));
      cursor.children[1].setAttribute('cy', y(p.e));
      read.textContent = `${miles(p.m)} in, ${feet(p.e)} up`;
      onScrub(p);
    };
    const done = () => {
      cursor.style.display = 'none';
      read.textContent = rest;
      onScrub(null);
    };
    svg.addEventListener('pointerdown', (e) => {
      if (svg.setPointerCapture) svg.setPointerCapture(e.pointerId);
      move(e);
    });
    svg.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' || e.buttons || e.pressure) move(e);
    });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) svg.addEventListener(t, done);
    el.replaceChildren(svg, read);
  };
  requestAnimationFrame(draw);
  el.append(read);
  return el;
}

export function turnList(cues, onPick) {
  const n = cues.filter((c) => c.type !== 'start' && c.type !== 'finish').length;
  return h('details', { class: 'turns' }, h('summary', {}, h('span', {}, n === 1 ? '1 turn' : `${n} turns`), ic('down')),
    cues.map((c) => h('button', { class: 'turn', onclick: () => onPick(c) }, cueIcon(c), h('span', {}, c.text), h('span', {}, c.m < 10 ? 'Start' : miles(c.m)))));
}

/* ---- form pieces ---- */

export function toggle(label, small, checked, onchange, cls = '') {
  return h('label', { class: 'opt' }, h('span', { class: 'grow' }, label, small ? h('small', {}, small) : null), h('input', { type: 'checkbox', role: 'switch', class: cls, checked, onchange: (e) => onchange(e.target.checked) }));
}

export function radios(items, value, onpick, cls, label) {
  const el = h('div', { class: cls, role: 'radiogroup', 'aria-label': label }, items.map(([v, ...kids]) => h('button', { role: 'radio', 'aria-checked': String(v === value), 'data-v': v, tabindex: v === value ? 0 : -1, onclick: () => onpick(v) }, ...kids)));
  el.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const b = [...el.querySelectorAll('[role=radio]:not([disabled])')];
    const i = b.indexOf(document.activeElement);
    const next = b[(i + step + b.length) % b.length];
    next.focus();
    next.click();
  });
  return el;
}

/* ---- toast ---- */

let toastTimer = null;
export function toast(text, action = null, onAction = null) {
  const el = document.getElementById('toast');
  el.replaceChildren(h('span', {}, text), action ? h('button', { onclick: () => { el.classList.remove('on'); onAction(); } }, action) : '');
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), action ? 7000 : Math.max(2600, text.length * 60));
}
export const hideToast = () => document.getElementById('toast').classList.remove('on');

/* ---- reading GPX files ---- */

export function readGPX(text) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('That file is not readable GPX.');
  const all = (name) => [...doc.getElementsByTagNameNS('*', name)];
  let pts = all('trkpt');
  if (pts.length < 2) pts = all('rtept');
  const coords = [];
  const eles = [];
  const times = [];
  for (const p of pts) {
    const lat = parseFloat(p.getAttribute('lat'));
    const lon = parseFloat(p.getAttribute('lon'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    coords.push([lon, lat]);
    const kid = (n) => [...p.children].find((c) => c.localName === n);
    const e = kid('ele');
    eles.push(e ? parseFloat(e.textContent) : null);
    const t = kid('time');
    times.push(t ? Date.parse(t.textContent) || null : null);
  }
  if (coords.length < 2) throw new Error('That GPX file has no track or route in it.');
  const box = all('trk')[0] || all('rte')[0] || all('metadata')[0];
  const nameEl = box && [...box.children].find((c) => c.localName === 'name');
  return { name: nameEl ? nameEl.textContent.trim() : '', coords, eles, times };
}
