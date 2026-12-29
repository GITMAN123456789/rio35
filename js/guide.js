/* Location, turn-by-turn guidance and ride recording. */
import { Follower, dist, bearing, miles, duration, MI, FT } from './engine.js';
import { h, ic, cueIcon, clock, toast } from './ui.js';

/* ---- where am I ---- */

export class Locator {
  constructor() {
    this.watchers = new Map();
    this.last = null;
    this.id = null;
  }

  /** Listen under a name. GPS runs while anyone is listening. */
  on(name, fn, fail = () => {}) {
    this.watchers.set(name, { fn, fail });
    if (this.id == null) this.#run();
    else if (this.last && Date.now() - this.last.t < 15000) fn(this.last);
  }
  off(name) {
    this.watchers.delete(name);
    if (!this.watchers.size && this.id != null) {
      navigator.geolocation.clearWatch(this.id);
      this.id = null;
    }
  }

  #run() {
    if (!('geolocation' in navigator)) {
      for (const w of this.watchers.values()) w.fail('This browser has no location service.');
      return;
    }
    this.id = navigator.geolocation.watchPosition(
      (p) => {
        const c = p.coords;
        const now = { lon: c.longitude, lat: c.latitude, acc: c.accuracy || 30, alt: c.altitude, speed: c.speed != null && c.speed >= 0 ? c.speed : null, heading: null, t: p.timestamp || Date.now() };
        const old = this.last;
        if (c.heading != null && !Number.isNaN(c.heading) && (now.speed == null || now.speed > 0.8)) now.heading = c.heading;
        else if (old && now.t - old.t < 30000) {
          const d = dist(old.lon, old.lat, now.lon, now.lat);
          now.heading = d > Math.max(6, now.acc * 0.4) ? bearing(old.lon, old.lat, now.lon, now.lat) : old.heading;
        }
        this.last = now;
        for (const w of [...this.watchers.values()]) w.fn(now);
      },
      (e) => {
        /* parked, a phone can go quiet for a while: that isn't a lost signal */
        if (e.code === 3 && this.last && Date.now() - this.last.t < 120000) return;
        const text = e.code === 1 ? 'Location is off for this app.' : 'No GPS fix yet. Move into the open.';
        if (e.code === 1) {
          navigator.geolocation.clearWatch(this.id);
          this.id = null;
        }
        for (const w of [...this.watchers.values()]) w.fail(text, e.code);
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 25000 }
    );
  }
}

/* ---- keep the screen on ---- */

export const awake = {
  users: new Set(),
  lock: null,
  async take() {
    if (!this.users.size || this.lock || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    try {
      this.lock = await navigator.wakeLock.request('screen');
      this.lock.addEventListener('release', () => (this.lock = null));
    } catch {
      this.lock = null;
    }
  },
  want(name) {
    this.users.add(name);
    this.take();
  },
  drop(name) {
    this.users.delete(name);
    if (!this.users.size && this.lock) this.lock.release().catch(() => {});
  }
};
document.addEventListener('visibilitychange', () => awake.take());

/* ---- guidance ---- */

function say(text) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/\bBLM\b/g, 'B L M').replace(/\bft\b/g, 'feet').replace(/\bmi\b/g, 'miles'));
  u.lang = 'en-US';
  window.speechSynthesis.speak(u);
}
const spoken = (m) => (m > 0.9 * MI ? `${(m / MI).toFixed(1)} miles` : m > 0.35 * MI ? 'half a mile' : m > 0.18 * MI ? 'a quarter mile' : `${Math.max(50, Math.round(m / FT / 50) * 50)} feet`);

export class Guide {
  /**
   * route: { coords, cues, sum, stops, name }
   * reroute(pos, along) -> new route or null
   */
  constructor({ route, map, locator, voice, onVoice, reroute, onEnd }) {
    Object.assign(this, { route, map, locator, voice, onVoice, reroute, onEnd });
    this.root = document.getElementById('guide');
    this.follow = true;
    this.told = new Set();
    this.trail = [];
    this.#load(route);
  }

  #load(route) {
    this.route = route;
    this.f = new Follower(route.coords, route.cues);
    this.pace = route.sum.sec / Math.max(1, route.sum.len);
    this.told.clear();
  }

  start() {
    document.body.classList.add('guiding');
    this.root.hidden = false;
    awake.want('guide');
    if (this.voice) say('Guidance started.');
    this.#render(null, null);
    this.before = this.map.on.drag;
    this.map.on.drag = () => {
      this.follow = false;
      this.#buttons();
    };
    this.locator.on('guide', (p) => this.#fix(p), (text) => {
      this.problem = text;
      this.#render(null, null);
    });
  }

  stop() {
    this.locator.off('guide');
    awake.drop('guide');
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    document.body.classList.remove('guiding');
    this.root.hidden = true;
    this.root.replaceChildren();
    this.map.on.drag = this.before;
    this.map.level();
    this.onEnd();
  }

  #fix(p) {
    this.problem = null;
    this.map.setYou(p);
    const st = this.f.update(p.lon, p.lat, p.acc);
    if (this.follow) {
      const heading = p.heading ?? this.map.map.getBearing();
      const H = this.map.el.clientHeight;
      this.map.map.easeTo({ center: [p.lon, p.lat], bearing: p.speed == null || p.speed > 0.8 ? heading : this.map.map.getBearing(), pitch: 45, zoom: Math.max(15, Math.min(17, this.map.zoom)), offset: [0, H * 0.18], duration: 900, easing: (t) => t });
    }
    this.#speak(st, p);
    this.#render(st, p);
  }

  #speak(st, p) {
    if (!this.voice) return;
    if (st.arrived) {
      if (!this.told.has('end')) say('You have arrived.');
      this.told.add('end');
      return;
    }
    if (st.offRoute) {
      if (!this.wasOff) say('You are off the route.');
      this.wasOff = true;
      return;
    }
    this.wasOff = false;
    if (!st.cue || st.cue.type === 'finish') return;
    const v = p.speed ?? 6;
    const key = st.cue.m.toFixed(0);
    const near = Math.max(45, v * 6);
    if (st.toCue < near && !this.told.has(`${key}n`)) {
      this.told.add(`${key}n`).add(`${key}f`);
      say(st.cue.text);
    } else if (st.toCue < Math.max(420, v * 35) && st.toCue > near * 1.8 && !this.told.has(`${key}f`)) {
      this.told.add(`${key}f`);
      say(`In ${spoken(st.toCue)}, ${st.cue.text.charAt(0).toLowerCase()}${st.cue.text.slice(1)}`);
    }
  }

  #render(st, p) {
    const top = h('div', { class: `g-top${st && st.offRoute ? ' off' : ''}`, role: 'status' });
    if (!st) top.append(ic('locate'), h('div', {}, h('div', { class: 'what' }, this.problem || 'Finding your location')));
    else if (st.arrived) top.append(ic('check'), h('div', {}, h('div', { class: 'far' }, 'You made it'), h('div', { class: 'what' }, this.route.name || 'End of the route')));
    else if (st.offRoute) {
      top.append(ic('warn'), h('div', {}, h('div', { class: 'far' }, st.started ? 'Off route' : 'Not on the route yet'), h('div', { class: 'what' }, `The route is ${miles(st.off)} away`)),
        h('div', { class: 'then' }, h('button', { class: 'btn small', style: 'background:#fff;color:#7d1a13', onclick: () => this.#reroute(p) }, ic('loop'), 'Guide me from here')));
    } else {
      top.append(cueIcon(st.cue), h('div', {}, h('div', { class: 'far' }, miles(st.toCue)), h('div', { class: 'what' }, st.cue.text)));
      if (st.next && st.next.m - st.cue.m < 400 && st.cue.type !== 'finish') top.append(h('div', { class: 'then' }, `Then ${st.next.text.charAt(0).toLowerCase()}${st.next.text.slice(1)}`));
    }
    const left = st ? st.left : this.route.sum.len;
    const sec = left * this.pace;
    const cell = (big, label) => h('div', {}, big, h('small', {}, label));
    const bot = h('div', { class: 'g-bot' },
      h('div', { class: 'nums' }, st && st.arrived ? null : cell(miles(left), 'to go'), st && st.arrived ? cell(miles(this.route.sum.len), 'route') : cell(clock(new Date(Date.now() + sec * 1000)), `in ${duration(sec)}`), p && p.speed != null ? cell(`${Math.round((p.speed * 3600) / MI)}`, 'mph') : null),
      h('button', { class: 'btn small bad', onclick: () => this.stop() }, st && st.arrived ? 'Done' : 'End'));
    const mid = h('div', { class: 'g-mid' });
    this.root.replaceChildren(top, bot, mid);
    this.#buttons();
  }

  #buttons() {
    const mid = this.root.querySelector('.g-mid');
    if (!mid) return;
    mid.replaceChildren(
      ...(this.follow ? [] : [h('button', { class: 'round', 'aria-label': 'Follow me', onclick: () => { this.follow = true; if (this.locator.last) this.#fix(this.locator.last); } }, ic('locate'))]),
      h('button', { class: 'round', 'aria-pressed': String(this.voice), 'aria-label': this.voice ? 'Turn voice off' : 'Turn voice on', onclick: () => {
        this.voice = !this.voice;
        this.onVoice(this.voice);
        if (this.voice) say('Voice on.');
        else if ('speechSynthesis' in window) window.speechSynthesis.cancel();
        this.#buttons();
      } }, ic(this.voice ? 'loud' : 'mute'))
    );
  }

  #reroute(p) {
    const next = this.reroute(p, this.f.along);
    if (!next) {
      toast('No mapped way from here back to the route.');
      return;
    }
    this.#load(next);
    this.wasOff = false;
    this.#fix(p);
  }
}

/* ---- recording a ride ---- */

export class Recorder {
  constructor({ locator, onChange, save, load }) {
    Object.assign(this, { locator, onChange, save, load });
    this.on = false;
    this.pts = [];
    this.len = 0;
  }

  /** Bring back a ride that was cut off, for example by the phone closing the app. */
  async restore() {
    const old = await this.load().catch(() => null);
    if (!old || !old.pts || old.pts.length < 2) return false;
    this.pts = old.pts;
    this.len = old.len;
    return true;
  }

  begin(fresh = true) {
    if (fresh) {
      this.pts = [];
      this.len = 0;
    }
    this.on = true;
    awake.want('rec');
    this.locator.on('rec', (p) => {
      if (p.acc > 60) return;
      const last = this.pts[this.pts.length - 1];
      const d = last ? dist(last[0], last[1], p.lon, p.lat) : 0;
      if (last && d < Math.max(4, Math.min(12, p.acc * 0.35))) return;
      /* a jump no vehicle could make is a bad fix */
      if (last && d / Math.max(1, (p.t - last[3]) / 1000) > 70) return;
      this.len += d;
      this.pts.push([p.lon, p.lat, p.alt == null ? null : Math.round(p.alt * 10) / 10, p.t]);
      if (this.pts.length % 8 === 0) this.save({ pts: this.pts, len: this.len }).catch(() => {});
      this.onChange();
    }, (text) => toast(text));
    this.onChange();
  }

  end() {
    this.on = false;
    this.locator.off('rec');
    awake.drop('rec');
    const ride = { pts: this.pts, len: this.len };
    this.pts = [];
    this.len = 0;
    this.save(null).catch(() => {});
    this.onChange();
    return ride;
  }
}
