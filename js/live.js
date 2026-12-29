/* Live location: a dot that keeps up with you, and a map that can keep up with the dot. */
import { HOME, MI, dist, inRegion, turn } from './engine.js';

const EDGE = 15000; // metres outside the circle at which this map stops being any use
const MOVING = 1.5; // metres a second; slower than this, GPS can't tell which way you face
const NORTH = 10.5; // degrees from magnetic to true north around Needles, 2026

/** Which way the device points. Needs a tap before iPhones and iPads allow it. */
export class Compass {
  constructor(onTurn) {
    this.onTurn = onTurn;
    this.last = null;
    this.told = null;
    this.running = false;
    this.listen = (e) => this.read(e, (screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0);
  }

  async ask() {
    const D = globalThis.DeviceOrientationEvent;
    if (!D) return false;
    try {
      if (D.requestPermission && (await D.requestPermission()) !== 'granted') return false;
    } catch {
      return false;
    }
    if (!this.running) {
      window.addEventListener('deviceorientation', this.listen);
      window.addEventListener('deviceorientationabsolute', this.listen);
      this.running = true;
    }
    return true;
  }
  stop() {
    if (!this.running) return;
    window.removeEventListener('deviceorientation', this.listen);
    window.removeEventListener('deviceorientationabsolute', this.listen);
    this.running = false;
    this.last = null;
  }

  read(e, angle, now = Date.now()) {
    const raw = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? 360 - e.alpha : null);
    if (raw == null || raw < 0) return;
    const deg = (raw + angle + NORTH + 720) % 360;
    /* ease towards the new reading: magnets are jumpy */
    const old = this.headingAt(now);
    const next = old == null ? deg : (old + turn(old, deg) * 0.25 + 360) % 360;
    this.last = { deg: next, t: now };
    if (this.told && (now - this.told.t < 120 || Math.abs(turn(this.told.deg, next)) < 1.5)) return;
    this.told = { deg: next, t: now };
    this.onTurn(next);
  }
  headingAt(now) {
    return this.last && now - this.last.t < 3000 ? this.last.deg : null;
  }
  get heading() {
    return this.headingAt(Date.now());
  }
}

/**
 * mode   off      no dot
 *        wait     looking for you
 *        free     dot is live, the map stays where you put it
 *        follow   the map stays centered on you, north up
 *        heading  the same, turned the way you face
 *
 * busy()          true while something else, like guidance, is driving the map
 * say(kind, x)    'away' with miles, 'blocked', or 'weak'
 */
export class Live {
  constructor({ map, gps, compass, busy, say, onMode }) {
    Object.assign(this, { map, gps, compass, busy, say, onMode });
    this.mode = 'off';
    this.pos = null;
    this.go = false; // center on the first fix
    this.quiet = false; // started by the app, not by a tap: don't interrupt
    this.warned = false;
  }

  #set(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.onMode(mode);
  }

  start({ go = false, quiet = false } = {}) {
    this.go = go;
    this.quiet = quiet;
    this.warned = false;
    if (this.mode !== 'off') return;
    this.#set('wait');
    this.wake();
  }

  /** GPS runs only while the app is on screen. */
  wake() {
    if (this.mode !== 'off') this.gps.on('live', (p) => this.#fix(p), (text, code) => this.#fail(code));
  }
  sleep() {
    this.gps.off('live');
  }

  stop() {
    this.gps.off('live');
    this.compass.stop();
    this.pos = null;
    this.map.setYou(null);
    this.#set('off');
  }

  /** The person has touched something: a late first fix must not pull the map away. */
  hold() {
    if (this.quiet) this.go = false;
  }

  /** The map was moved by hand, or by the app to show something else. */
  pause() {
    if (this.mode === 'follow' || this.mode === 'heading') this.#set('free');
  }

  tap() {
    if (this.mode === 'off') this.start({ go: true });
    else if (this.mode === 'wait') Object.assign(this, { go: true, quiet: false, warned: false });
    else if (this.mode === 'follow') {
      this.#set('heading');
      this.compass.ask();
      this.#move();
    } else {
      const turned = this.mode === 'heading';
      this.#set('follow');
      this.#move({ zoom: this.map.zoom < 13 ? 14.5 : undefined, bearing: turned ? 0 : undefined, duration: 600 });
    }
  }

  /** A new compass reading. */
  turned() {
    if (!this.pos || this.busy()) return;
    this.#draw();
    if (this.mode === 'heading' && !this.#moving()) this.#move({ duration: 250 });
  }

  #moving() {
    return this.pos.speed != null && this.pos.speed > MOVING && this.pos.heading != null;
  }
  #facing() {
    return this.#moving() ? this.pos.heading : this.compass.heading ?? this.pos.heading;
  }
  #draw() {
    this.map.setYou({ ...this.pos, heading: this.#facing() });
  }
  #move(more = {}) {
    this.map.track(this.pos, { bearing: this.mode === 'heading' ? this.#facing() ?? undefined : undefined, ...more });
  }

  #fix(p) {
    if (!inRegion(p.lon, p.lat, EDGE)) {
      const { quiet } = this;
      this.stop();
      if (!quiet) this.say('away', Math.round(dist(p.lon, p.lat, HOME.lon, HOME.lat) / MI));
      return;
    }
    this.pos = p;
    const first = this.mode === 'wait';
    if (first) this.#set(this.go ? 'follow' : 'free');
    if (this.busy()) return;
    this.#draw();
    if (this.mode === 'follow' || this.mode === 'heading') this.#move(first ? { zoom: Math.max(14.5, this.map.zoom), duration: 900 } : {});
    this.go = false;
  }

  #fail(code) {
    if (code === 1 || code == null) {
      const { quiet } = this;
      this.stop();
      if (!quiet) this.say('blocked');
    } else if (this.mode === 'wait' && !this.quiet && !this.warned) {
      this.warned = true;
      this.say('weak');
    }
  }
}
