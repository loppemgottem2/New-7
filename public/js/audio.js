// Realistic-ish synthesized sound: filtered noise, body resonances and a short room reverb.
// No audio files are needed; every sound is built from noise + oscillators at play time.
let ctx = null;
let master = null, dry = null, wet = null;
let volume = 0.7;
let white = null, brown = null;
let amb = null;

export function initAudio() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 3; comp.attack.value = 0.003; comp.release.value = 0.2;
    comp.connect(ctx.destination);
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(comp);
    dry = ctx.createGain(); dry.gain.value = 1; dry.connect(master);
    // short, warm room reverb
    const verb = ctx.createConvolver();
    verb.buffer = impulse(1.3, 2.6);
    wet = ctx.createGain(); wet.gain.value = 0.22;
    verb.connect(wet).connect(master);
    dry.verb = verb;
    white = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const w = white.getChannelData(0);
    for (let i = 0; i < w.length; i++) w[i] = Math.random() * 2 - 1;
    brown = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const b = brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < b.length; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; b[i] = last * 3.5; }
    startAmbience();
  } catch {
    ctx = null;
  }
}
export function setVolume(v) {
  volume = v;
  if (master) master.gain.value = v;
}

function impulse(sec, decay) {
  const len = Math.floor(ctx.sampleRate * sec);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

/** Output bus with optional distance damping + reverb send. */
function out(gain = 1, dist = 0, verb = 0.6) {
  const g = ctx.createGain();
  const att = Math.max(0, 1 - dist / 32);
  g.gain.value = gain * att * att;
  if (dist > 6) {
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.max(700, 12000 - dist * 420);
    g.connect(lp).connect(dry);
    if (verb) { const s = ctx.createGain(); s.gain.value = verb; lp.connect(s).connect(dry.verb); }
  } else {
    g.connect(dry);
    if (verb) { const s = ctx.createGain(); s.gain.value = verb; g.connect(s).connect(dry.verb); }
  }
  return g;
}
const now = () => ctx.currentTime;

/** Filtered noise burst. */
function noise({ t = 0, dur = 0.2, type = 'bandpass', f = 1000, f2 = null, q = 1, gain = 0.4, attack = 0.004, buf = null, dest }) {
  const t0 = now() + t;
  const s = ctx.createBufferSource();
  s.buffer = buf || white;
  const fl = ctx.createBiquadFilter();
  fl.type = type; fl.Q.value = q;
  fl.frequency.setValueAtTime(f, t0);
  if (f2) fl.frequency.exponentialRampToValueAtTime(Math.max(30, f2), t0 + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  s.connect(fl).connect(g).connect(dest);
  s.start(t0, Math.random() * 1.5, dur + 0.1);
  return g;
}
/** Decaying sine partial (resonances, clangs, thumps). */
function tone({ t = 0, f = 200, f2 = null, dur = 0.3, gain = 0.3, type = 'sine', attack = 0.002, dest }) {
  const t0 = now() + t;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f, t0);
  if (f2) o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(dest);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}
const jitter = (v, amt = 0.08) => v * (1 + (Math.random() * 2 - 1) * amt);

/** A dull body thud (punches, falls, furniture on bodies). */
function thud(dest, gain = 0.5, f = 95) {
  tone({ f: jitter(f), f2: f * 0.55, dur: 0.16, gain, dest });
  noise({ type: 'lowpass', f: 380, dur: 0.09, gain: gain * 0.8, dest });
}

/**
 * A chainsaw engine that keeps running: two buzzy oscillators through a resonant filter, a fast putter,
 * and a whine of chain noise. update(dist, rev) every frame: rev 0 idle .. 1 cutting.
 */
export function sawEngine() {
  if (!ctx) return null;
  const t0 = ctx.currentTime;
  const out = ctx.createGain(); out.gain.value = 0;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3000;
  out.connect(lp).connect(dry);
  const body = ctx.createGain(); body.gain.value = 0.5;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 1.4;
  const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 92;
  const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = 185; o2.detune.value = 18;
  const g2 = ctx.createGain(); g2.gain.value = 0.35;
  o1.connect(bp); o2.connect(g2).connect(bp);
  // two-stroke putter: a fast tremolo on the engine
  const trem = ctx.createGain(); trem.gain.value = 0.6;
  const lfo = ctx.createOscillator(); lfo.frequency.value = 23;
  const lfoG = ctx.createGain(); lfoG.gain.value = 0.4;
  lfo.connect(lfoG).connect(trem.gain);
  bp.connect(trem).connect(body).connect(out);
  // the chain: filtered noise
  const ns = ctx.createBufferSource(); ns.buffer = white; ns.loop = true;
  const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 3200; nf.Q.value = 0.9;
  const ng = ctx.createGain(); ng.gain.value = 0.12;
  ns.connect(nf).connect(ng).connect(out);
  for (const n of [o1, o2, lfo, ns]) n.start(t0);
  return {
    update(dist, rev = 0) {
      const now = ctx.currentTime, att = Math.max(0, 1 - dist / 28);
      out.gain.setTargetAtTime(0.11 * att * att * (0.75 + rev * 0.45), now, 0.06);
      lp.frequency.setTargetAtTime(dist > 6 ? Math.max(600, 3000 - dist * 90) : 3000, now, 0.1);
      const f = 92 * (1 + rev * 0.55);
      o1.frequency.setTargetAtTime(f, now, 0.08); o2.frequency.setTargetAtTime(f * 2, now, 0.08);
      lfo.frequency.setTargetAtTime(23 + rev * 14, now, 0.08);
      ng.gain.setTargetAtTime(0.12 + rev * 0.25, now, 0.06);
    },
    stop() {
      const now = ctx.currentTime;
      out.gain.setTargetAtTime(0, now, 0.08);
      for (const n of [o1, o2, lfo, ns]) { try { n.stop(now + 0.5); } catch { /* */ } }
    },
  };
}

export const sfx = {
  /** Pull-starting a chainsaw: `pulls` tugs on the cord (the last one catches). Returns when it catches (s). */
  sawStart(pulls = 2, dist = 0) {
    const gap = 0.24, caught = pulls * gap - 0.04;
    if (!ctx) return caught;
    const d = out(0.8, dist, 0.3);
    for (let i = 0; i < pulls; i++) {
      noise({ t: i * gap, type: 'bandpass', f: jitter(1450), f2: 620, q: 1.5, dur: 0.17, gain: 0.18, dest: d }); // the cord
      if (i < pulls - 1) tone({ t: i * gap + 0.1, f: 60, f2: 45, dur: 0.1, gain: 0.05, type: 'sawtooth', dest: d }); // a cough
    }
    tone({ t: caught, f: 70, f2: 95, dur: 0.25, gain: 0.08, type: 'sawtooth', dest: d }); // catches
    return caught;
  },
  /** Switching it off: the engine sputters down. */
  sawStop(dist = 0) {
    if (!ctx) return;
    const d = out(0.7, dist, 0.3);
    tone({ f: 95, f2: 40, dur: 0.45, gain: 0.07, type: 'sawtooth', dest: d });
  },
  click() { if (!ctx) return; noise({ type: 'bandpass', f: 3200, q: 2, dur: 0.018, gain: 0.08, dest: out(1, 0, 0) }); },
  pickup() {
    if (!ctx) return;
    const d = out(0.9, 0, 0.3);
    noise({ type: 'bandpass', f: 1800, f2: 2600, q: 0.8, dur: 0.14, gain: 0.14, attack: 0.02, dest: d });
    noise({ t: 0.06, type: 'bandpass', f: 1200, q: 1, dur: 0.1, gain: 0.08, dest: d });
  },
  swing(mat = 'fist') {
    if (!ctx) return;
    const heavy = mat === 'metal' || mat === 'wood' || mat === 'pan';
    const d = out(1, 0, 0.2);
    const len = mat === 'blade' ? 0.16 : mat === 'fist' ? 0.13 : heavy ? 0.3 : 0.22;
    const fc = mat === 'blade' ? 2600 : heavy ? 650 : 1100;
    noise({ type: 'bandpass', f: fc * 0.6, f2: fc * 1.6, q: 1.6, dur: len * 0.55, gain: heavy ? 0.22 : 0.15, attack: len * 0.35, dest: d });
    noise({ t: len * 0.5, type: 'bandpass', f: fc * 1.4, f2: fc * 0.7, q: 1.6, dur: len * 0.5, gain: heavy ? 0.12 : 0.08, dest: d });
  },
  /** Weapon impact on a body. mat: fist / wood / soft / metal / pan / blade */
  impact(mat = 'fist', dist = 0, part = 'torso') {
    if (!ctx) return;
    const d = out(1, dist, 0.5);
    switch (mat) {
      case 'wood':
        thud(d, 0.55, 110);
        noise({ type: 'bandpass', f: jitter(900), q: 3, dur: 0.06, gain: 0.45, dest: d });
        tone({ f: jitter(240), dur: 0.12, gain: 0.18, dest: d });
        tone({ f: jitter(370), dur: 0.08, gain: 0.1, dest: d });
        break;
      case 'soft':
        thud(d, 0.3, 120);
        noise({ type: 'lowpass', f: 1600, dur: 0.12, gain: 0.25, dest: d });
        break;
      case 'metal':
        thud(d, 0.5, 100);
        noise({ type: 'highpass', f: 2500, dur: 0.03, gain: 0.3, dest: d });
        for (const [f, g, t] of [[540, 0.14, 0.7], [1370, 0.09, 0.5], [2260, 0.06, 0.35], [3190, 0.04, 0.25]]) tone({ f: jitter(f, 0.03), dur: t, gain: g, dest: d });
        break;
      case 'pan':
        thud(d, 0.45, 95);
        noise({ type: 'highpass', f: 2000, dur: 0.03, gain: 0.25, dest: d });
        for (const [f, g, t] of [[310, 0.2, 1.1], [820, 0.12, 0.8], [1460, 0.07, 0.55], [2330, 0.04, 0.4]]) tone({ f: jitter(f, 0.02), dur: t, gain: g, dest: d });
        break;
      case 'blade':
        noise({ type: 'highpass', f: 3500, f2: 6500, dur: 0.07, gain: 0.25, dest: d });
        noise({ t: 0.01, type: 'bandpass', f: 500, q: 1.2, dur: 0.12, gain: 0.35, dest: d });
        thud(d, 0.3, 120);
        break;
      default: // fist
        thud(d, 0.6, 85);
        noise({ type: 'bandpass', f: 1200, q: 1.5, dur: 0.035, gain: 0.18, dest: d });
    }
    if (part === 'head') noise({ type: 'bandpass', f: 2200, q: 3, dur: 0.03, gain: 0.2, dest: d });
  },
  hurt() {
    if (!ctx) return;
    const d = out(1, 0, 0.3);
    thud(d, 0.5, 80);
    noise({ t: 0.02, type: 'bandpass', f: 650, f2: 420, q: 2.5, dur: 0.22, gain: 0.2, attack: 0.02, dest: d }); // "oof" breath
  },
  door(dist = 0) {
    if (!ctx) return;
    const d = out(0.8, dist, 0.6);
    // hinge creak: a buzzy low tone through a resonant filter with a little wobble
    const t0 = now(), dur = 0.55;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(jitter(85), t0);
    o.frequency.linearRampToValueAtTime(jitter(120), t0 + dur);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 18;
    const lg = ctx.createGain(); lg.gain.value = 9;
    lfo.connect(lg).connect(o.frequency);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1100; bp.Q.value = 6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.05, t0 + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(bp).connect(g).connect(d);
    o.start(t0); lfo.start(t0); o.stop(t0 + dur + 0.05); lfo.stop(t0 + dur + 0.05);
    noise({ t: 0.0, type: 'bandpass', f: 2400, q: 2, dur: 0.025, gain: 0.12, dest: d }); // latch
    thud(d, 0.12, 140);
  },
  /** A locked door budging in its frame: a few knocks of wood on the bolt with a metal rattle. */
  rattle(dist = 0) {
    if (!ctx) return;
    const d = out(0.9, dist, 0.5);
    const n = 3 + Math.floor(Math.random() * 2);
    for (let i = 0; i < n; i++) {
      const t = i * jitter(0.13, 0.25);
      tone({ t, f: jitter(120), f2: 70, dur: 0.12, gain: 0.22, dest: d }); // door against the frame
      noise({ t, type: 'lowpass', f: 420, dur: 0.07, gain: 0.2, dest: d });
      noise({ t: t + 0.005, type: 'bandpass', f: jitter(2600), q: 4, dur: 0.035, gain: 0.08, dest: d }); // bolt clack
      tone({ t: t + 0.005, f: jitter(1850), dur: 0.05, gain: 0.03, type: 'triangle', dest: d });
    }
  },
  /** A window pane smashing: a sharp crack, then glass raining down. */
  glass(dist = 0) {
    if (!ctx) return;
    const d = out(1, dist, 0.6);
    noise({ type: 'highpass', f: 2500, dur: 0.12, gain: 0.35, dest: d });
    noise({ type: 'bandpass', f: 5200, q: 1.5, dur: 0.5, gain: 0.12, attack: 0.01, dest: d });
    for (let i = 0; i < 9; i++) tone({ t: 0.03 + Math.random() * 0.45, f: jitter(3800, 0.35), dur: 0.08, gain: 0.025, type: 'triangle', dest: d });
  },
  /** A wooden window post snapping off. */
  snap(dist = 0) {
    if (!ctx) return;
    const d = out(1, dist, 0.5);
    noise({ type: 'bandpass', f: 1400, q: 1.2, dur: 0.09, gain: 0.3, dest: d });
    noise({ t: 0.02, type: 'lowpass', f: 600, dur: 0.15, gain: 0.25, dest: d });
    thud(d, 0.25, 160);
  },
  /** A chunk landing: glass tinkles, wood knocks. */
  chunk(kind = 'glass', dist = 0) {
    if (!ctx) return;
    const d = out(0.6, dist, 0.3);
    if (kind === 'glass') tone({ f: jitter(4200, 0.3), dur: 0.06, gain: 0.03, type: 'triangle', dest: d });
    else thud(d, 0.08, 210);
  },
  /** The metal lock switch sliding over. */
  bolt() {
    if (!ctx) return;
    const d = out(0.8, 0, 0.2);
    noise({ type: 'bandpass', f: 1800, f2: 1200, q: 3, dur: 0.07, gain: 0.12, dest: d });
    noise({ t: 0.07, type: 'highpass', f: 3000, dur: 0.015, gain: 0.25, dest: d });
    tone({ t: 0.07, f: 2300, dur: 0.06, gain: 0.04, type: 'triangle', dest: d });
  },
  sw() {
    if (!ctx) return;
    const d = out(0.8, 0, 0.2);
    noise({ type: 'highpass', f: 3500, dur: 0.008, gain: 0.25, dest: d });
    noise({ t: 0.028, type: 'highpass', f: 2800, dur: 0.012, gain: 0.18, dest: d });
  },

  crash(dist = 0) {
    if (!ctx) return;
    const d = out(1, dist, 0.6);
    thud(d, 0.55, 75);
    const n = 3 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const t = Math.random() * 0.22;
      noise({ t, type: 'bandpass', f: 400 + Math.random() * 1400, q: 4, dur: 0.06 + Math.random() * 0.08, gain: 0.25, dest: d });
      tone({ t, f: 180 + Math.random() * 300, dur: 0.1, gain: 0.08, dest: d });
    }
  },
  explode(dist = 0) {
    if (!ctx) return;
    const d = out(1.2, dist * 0.5, 0.9);
    noise({ type: 'highpass', f: 1500, dur: 0.05, gain: 0.6, dest: d }); // crack
    noise({ type: 'lowpass', f: 900, f2: 90, dur: 2.2, gain: 1.0, attack: 0.01, buf: brown, dest: d });
    noise({ t: 0.05, type: 'lowpass', f: 400, f2: 60, dur: 2.8, gain: 0.7, buf: brown, dest: d });
    tone({ f: 55, f2: 28, dur: 1.4, gain: 0.6, dest: d });
    for (let i = 0; i < 6; i++) noise({ t: 0.2 + Math.random() * 1.2, type: 'bandpass', f: 1200 + Math.random() * 2000, q: 3, dur: 0.05, gain: 0.08, dest: d }); // debris
  },
  heal(type = 'medkit') {
    if (!ctx) return;
    const d = out(0.9, 0, 0.3);
    if (type === 'soda') {
      noise({ type: 'highpass', f: 2500, f2: 5000, dur: 0.35, gain: 0.18, attack: 0.005, dest: d }); // can opening fizz
      noise({ t: 0.35, type: 'bandpass', f: 400, q: 2, dur: 0.15, gain: 0.12, dest: d }); // gulp
      noise({ t: 0.6, type: 'bandpass', f: 380, q: 2, dur: 0.15, gain: 0.12, dest: d });
    } else {
      noise({ type: 'bandpass', f: 3000, f2: 1800, q: 1, dur: 0.4, gain: 0.12, attack: 0.05, dest: d }); // velcro/wrapper rip
      noise({ t: 0.45, type: 'bandpass', f: 1500, q: 1, dur: 0.2, gain: 0.08, dest: d });
    }
  },
  clear() {
    if (!ctx) return;
    const d = out(0.6, 0, 0.9);
    [261.6, 329.6, 392, 523.3].forEach((f, i) => tone({ t: i * 0.08, f, dur: 2.0, gain: 0.06, attack: 0.3, dest: d }));
  },
  alert(dist = 0) {
    if (!ctx) return;
    const d = out(0.7, dist, 0.6);
    thud(d, 0.25, 60); // a heavy footstep
  },
  jump() { if (!ctx) return; noise({ type: 'bandpass', f: 900, q: 0.8, dur: 0.12, gain: 0.06, attack: 0.03, dest: out(1, 0, 0.1) }); },
  land() { if (!ctx) return; thud(out(1, 0, 0.2), 0.25, 90); },
  step(surface = 'wood') {
    if (!ctx) return;
    const d = out(1, 0, 0.25);
    const g = jitter(0.12, 0.25);
    if (surface === 'grass') {
      // soft swish of blades and a muffled thud
      noise({ type: 'bandpass', f: jitter(2200), q: 0.7, dur: 0.09, gain: g * 0.55, attack: 0.012, dest: d });
      noise({ type: 'lowpass', f: 260, dur: 0.06, gain: g * 0.45, dest: d });
      return;
    }
    if (surface === 'asphalt') {
      // gritty scuff of a shoe on road grit, a dull low knock
      noise({ type: 'bandpass', f: jitter(1500), q: 1.1, dur: 0.045, gain: g * 0.85, dest: d });
      noise({ type: 'highpass', f: 4500, dur: 0.03, gain: g * 0.25, dest: d });
      noise({ type: 'lowpass', f: 380, dur: 0.05, gain: g * 0.6, dest: d });
      return;
    }
    if (surface === 'concrete') {
      // a hard, clean heel click on sidewalk and paths
      noise({ type: 'bandpass', f: jitter(3000), q: 2.5, dur: 0.02, gain: g * 1.05, dest: d });
      noise({ type: 'lowpass', f: 550, dur: 0.045, gain: g * 0.7, dest: d });
      return;
    }
    if (surface === 'carpet' || surface === 'carpet2') { noise({ type: 'lowpass', f: 450, dur: 0.07, gain: g * 0.8, dest: d }); return; }
    if (surface === 'tile' || surface === 'marble' || surface === 'bathTile' || surface === 'concrete' || surface === 'dirtyTile') {
      noise({ type: 'bandpass', f: jitter(2600), q: 2, dur: 0.025, gain: g, dest: d });
      noise({ type: 'lowpass', f: 500, dur: 0.05, gain: g * 0.7, dest: d });
      return;
    }
    // wood
    noise({ type: 'bandpass', f: jitter(700), q: 2.5, dur: 0.05, gain: g, dest: d });
    tone({ f: jitter(160), dur: 0.06, gain: g * 0.5, dest: d });
  },
  pin() {
    // pulling the pin: metal scrape, a sharp "unclick" as the lever springs off
    if (!ctx) return;
    const d = out(0.9, 0, 0.2);
    noise({ type: 'bandpass', f: 5200, q: 3, dur: 0.06, gain: 0.12, attack: 0.02, dest: d });
    noise({ t: 0.07, type: 'highpass', f: 3800, dur: 0.012, gain: 0.35, dest: d });
    tone({ t: 0.07, f: 3400, dur: 0.06, gain: 0.05, dest: d });
    noise({ t: 0.1, type: 'bandpass', f: 1800, q: 4, dur: 0.02, gain: 0.15, dest: d });
  },
  tink(n = 1) {
    // small metal piece bouncing on the floor
    if (!ctx) return;
    const d = out(0.8 / n, 0, 0.3);
    tone({ f: jitter(4200, 0.1), dur: 0.08, gain: 0.05, dest: d });
    tone({ f: jitter(6100, 0.1), dur: 0.05, gain: 0.03, dest: d });
    noise({ type: 'highpass', f: 5000, dur: 0.01, gain: 0.12, dest: d });
  },
  bounce() {
    if (!ctx) return;
    const d = out(0.8, 0, 0.3);
    noise({ type: 'bandpass', f: 1800, q: 3, dur: 0.03, gain: 0.15, dest: d });
    tone({ f: jitter(1250), dur: 0.08, gain: 0.04, dest: d });
  },
  death() { if (!ctx) return; const d = out(1, 0, 0.5); thud(d, 0.7, 70); thud(d, 0.35, 60); },
  error() { if (!ctx) return; thud(out(0.8, 0, 0), 0.3, 110); },
};

// ---------------------------------------------------------------- ambience
function startAmbience() {
  const bus = ctx.createGain();
  bus.gain.value = 0;
  bus.connect(master);
  // wind: slow, soft brown noise
  const ws = ctx.createBufferSource();
  ws.buffer = brown; ws.loop = true;
  const wl = ctx.createBiquadFilter(); wl.type = 'lowpass'; wl.frequency.value = 420;
  const wg = ctx.createGain(); wg.gain.value = 0.05;
  const lfo = ctx.createOscillator(); lfo.frequency.value = 0.06;
  const lg = ctx.createGain(); lg.gain.value = 0.03;
  lfo.connect(lg).connect(wg.gain);
  ws.connect(wl).connect(wg).connect(bus);
  ws.start(); lfo.start();
  amb = { bus, wind: wg, tod: 'sunset', indoor: false, timer: null };
  amb.timer = setInterval(ambienceTick, 450);
}
function ambienceTick() {
  if (!ctx || !amb || ctx.state !== 'running') return;
  // birds only during the day: quick chirps and short warbles (no crickets)
  if (amb.tod !== 'day') return;
  if (Math.random() < 0.2) {
    const d = out(0.5 * (amb.indoor ? 0.35 : 1), 0, 0.5);
    const base = 2200 + Math.random() * 1500, n = 1 + Math.floor(Math.random() * 4), t = Math.random() * 0.3;
    for (let k = 0; k < n; k++) tone({ t: t + k * 0.12, f: base * (1 + Math.random() * 0.25), f2: base * (0.75 + Math.random() * 0.5), dur: 0.09, gain: 0.012, attack: 0.012, dest: d });
  }
}
/** Call often: time of day + whether the listener is indoors. */
export function setAmbience(tod, indoor, on = true) {
  if (!ctx || !amb) return;
  amb.tod = tod; amb.indoor = indoor;
  const target = on ? (indoor ? 0.45 : 1) * (tod === 'day' ? 1.2 : 1) : 0;
  amb.bus.gain.setTargetAtTime(target, ctx.currentTime, 0.6);
}

