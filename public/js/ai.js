// Intruders: Grandpa (throws furniture), Grandma (scared off / give teddy), the Hider (axe, dark rooms).
// The host runs hostUpdate(); every client renders via renderUpdate().
import * as THREE from 'three';
import { buildHumanoid, INTRUDER_LOOKS, animateRig, startAction, setHeld, flashRig, disposeRig } from './character.js';
import { makeItemMesh, ITEMS } from './items.js';
import { angDamp, damp, pick, rand, clamp, wrapAngle } from './util.js';
import { sfx } from './audio.js';
import { capsuleHitsRig, startRagdoll, updateRagdoll, stopRagdoll } from './physics.js';

const HATCHET_HIT = { from: 0.25, len: 0.6, r: 0.07 };
const STRIKE_WIN = { swing: [0.3, 0.72], punch: [0.2, 0.6], axe: [0.3, 0.72] };

export const TYPES = {
  grandpa: { name: 'Grandpa', walk: 1.3, run: 4.1 },
  grandma: { name: 'Grandma', walk: 1.7, run: 3.1 },
  hider: { name: 'The Hider', walk: 2.1, run: 4.6 },
  squatter: { name: 'Squatter', walk: 1.6, run: 4.0 },
};
export const TYPE_CODES = ['grandpa', 'grandma', 'hider', 'squatter'];
const ACTIONS = [null, 'swing', 'punch', 'throw', 'lift', 'axe', 'give', 'wave', 'use', 'grenade'];

/** Random scruffy look for a squatter, derived from its id so every player sees the same person. */
function squatterLook(id) {
  let h = 2166136261;
  for (const ch of String(id)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const r = () => { h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0; h ^= h >>> 15; return (h >>> 0) / 4294967296; };
  const p = (a) => a[Math.floor(r() * a.length)];
  const female = r() < 0.4;
  const hairColors = ['#151210', '#3a2618', '#6b4426', '#a8743a', '#e0c06e', '#b5442a', '#7b3fa0', '#2c6fb5', '#e05a9a', '#3aa060', '#5a4a3a', '#8a7a64'];
  const hair = female ? p(['wildlong', 'wildlong', 'wild', 'long', 'curly', 'afro', 'ponytail', 'messy', 'bald'])
    : p(['wild', 'wild', 'wildlong', 'messy', 'long', 'curly', 'afro', 'buzz', 'bald', 'spiky']);
  return {
    body: female ? 'f' : 'm',
    skin: p(['#f6d7c3', '#eec1a0', '#e0ac85', '#c68a5e', '#a5694a', '#7b4a32', '#55321f', '#3b2216']),
    hair, hairSeed: Math.floor(r() * 1000) + 1,
    hairColor: p(female ? hairColors.slice(0, 11) : hairColors),
    eyes: p(['round', 'narrow', 'big']), eyeColor: p(['#3a2414', '#5c8a3a', '#3a6fb0', '#1a1a1a']),
    brows: p(['normal', 'thick', 'raised', 'angry']),
    mouth: p(['open', 'neutral', 'smile', 'frown']),
    facial: female ? 'none' : p(['stubble', 'beard', 'stubble', 'none', 'mustache']),
    top: p(female ? ['tshirt', 'hoodie', 'tank', 'sweater', 'jacket', 'dress'] : ['tshirt', 'hoodie', 'tank', 'sweater', 'jacket']),
    topColor: p(['#6b6a4a', '#5a4a3a', '#4a5a5a', '#7a6a58', '#5a3a3a', '#7a7462', '#3a4a3a', '#6a4a6a', '#4a4a6a']),
    pants: p(female ? ['jeans', 'pants', 'shorts', 'skirt'] : ['jeans', 'pants', 'shorts']), pantsColor: p(['#4a4a3a', '#3a3a3a', '#5a5040', '#3a4a5a', '#5a3a3a']),
    shoesColor: p(['#3a3028', '#2a2a2a', '#5a5048', '#6a2a2a']), acc: r() < 0.25 ? 'beanie' : 'none', accColor: p(['#5a4a3a', '#6a2a2a', '#3a4a3a', '#2a3a6a']),
    age: r() < 0.3 ? 'middle' : 'adult', dirty: true,
  };
}

const LINES = {
  grandpa: {
    alert: ['HEY! GET OUT OF MY HOUSE!', 'You young punk!', "I'll teach you some manners!", 'This is MY house now!', 'Back in my day...!'],
    throw: ['Catch!', 'HAH!', 'Take THAT!', 'Eat furniture!'],
    idle: ['Hmph.', 'Where are my pills...', 'Kids these days...'],
    hurt: ['OW! My back!', 'You little...!'],
  },
  grandma: {
    stand: ['Oh, hello dear.', 'I live here now, sweetie.', "I'm not leaving.", 'Have you seen my teddy?', 'I miss my teddy bear...'],
    flee: ['Put that down!', 'Oh my goodness!', 'Help! A hooligan!', 'Stay away from me!'],
    leaveScared: ["Fine! I'm leaving!", 'I never liked this house anyway!'],
    leaveHappy: ['Oh, my Teddy! Thank you, dear!', "Bless you! I'll be going now."],
    hurt: ['Ouch! How rude!', 'Have you no respect?!'],
  },
  squatter: {
    alert: ['Hey! This is MY spot!', 'Get lost!', "Finders keepers, buddy!", 'You want some?!'],
    flee: ["Don't hurt me!", 'Okay okay, I\'m going!', 'Not today!', 'Leave me alone!'],
    pick: ['Ooh, shiny!', 'Mine now.', 'Ha! Free stuff!', "I'll take that."],
    drop: ['Eh, don\'t need it.', 'Junk.'],
    idle: ['*mumbles*', 'Any snacks in here?', 'Nice place...', '*hums loudly*'],
    hurt: ['Ow!', 'Hey!', 'That hurt!'],
    eat: ['*munch*', 'Mmm.'],
  },
  hider: {
    chase: ['You shouldn\'t have come in here.', 'FOUND YOU.', 'Get out of my room!', 'Nobody sees me...'],
    hide: ['...', '*heavy breathing*'],
    hurt: ['Grrr...', 'ARGH!'],
  },
};

function makeHatchet() {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: '#7a5230', roughness: 0.75 });
  const grip = new THREE.MeshStandardMaterial({ color: '#2a1d14', roughness: 0.9 });
  const steel = new THREE.MeshStandardMaterial({ color: '#7d848c', roughness: 0.35, metalness: 0.85 });
  const edge = new THREE.MeshStandardMaterial({ color: '#dfe4ea', roughness: 0.15, metalness: 0.95 });
  for (const m of [wood, grip, steel, edge]) m.userData.shared = true;
  const add = (geo, mat, x, y, z) => { const o = new THREE.Mesh(geo, mat); o.position.set(x, y, z); o.castShadow = true; g.add(o); return o; };
  // slightly curved handle in two pieces
  const h1 = add(new THREE.CylinderGeometry(0.017, 0.021, 0.3, 10), wood, 0, 0.08, 0);
  h1.rotation.x = 0.06;
  add(new THREE.CylinderGeometry(0.016, 0.017, 0.3, 10), wood, 0, 0.37, 0.012);
  add(new THREE.CylinderGeometry(0.023, 0.023, 0.13, 10), grip, 0, -0.01, 0);
  add(new THREE.SphereGeometry(0.024, 10, 8), wood, 0, -0.08, 0).scale.set(1, 0.6, 1.2);
  // axe head: profile in the y/z plane, extruded across x; the cutting edge points forward (+z)
  const sh = new THREE.Shape();
  sh.moveTo(-0.035, 0.03);
  sh.lineTo(0.04, 0.035);
  sh.quadraticCurveTo(0.09, 0.05, 0.135, 0.085);
  sh.quadraticCurveTo(0.155, 0.0, 0.135, -0.085);
  sh.quadraticCurveTo(0.09, -0.04, 0.04, -0.035);
  sh.lineTo(-0.035, -0.03);
  sh.lineTo(-0.035, 0.03);
  const headGeo = new THREE.ExtrudeGeometry(sh, { depth: 0.02, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.004, bevelSegments: 1 });
  headGeo.translate(0, 0, -0.01);
  const head = new THREE.Mesh(headGeo, steel);
  // shape x -> item z (forward), shape y -> item y (up), extrusion -> item x
  head.rotation.y = -Math.PI / 2;
  head.position.set(0, 0.47, 0.0);
  head.castShadow = true;
  g.add(head);
  // bright sharpened edge
  const e = add(new THREE.BoxGeometry(0.03, 0.16, 0.012), edge, 0, 0.47, 0.142);
  e.rotation.y = Math.PI / 2;
  // poll (back of the head)
  add(new THREE.BoxGeometry(0.04, 0.06, 0.04), steel, 0, 0.47, -0.04);
  return g;
}

export class Intruder {
  constructor(game, id, type, x, z, rot = 0, diff = 0.5, y = 0) {
    this.game = game;
    this.id = id;
    this.type = type;
    this.diff = clamp(diff, 0, 1);
    this.def = this.makeStats(type, this.diff);
    this.x = x; this.z = z; this.y = y; this.vy = 0; this.rot = rot;
    this.fiddleT = rand(6, 16);
    this.kx = 0; this.kz = 0;
    this.hp = 100;
    this.state = type === 'grandma' ? 'stand' : type === 'hider' ? 'seek' : 'idle';
    this.dead = false; this.deadT = 0; this.removed = false; this.gone = false;
    this.path = null; this.pi = 0; this.repathT = 0; this.goal = null;
    this.moveSpeed = 0; this.animSpeed = 0;
    this.target = null; this.lastSeenT = 99; this.lastKnown = { x, z, y }; this.stairMode = null;
    this.cd = 0; this.timer = 0; this.thinkT = 0; this.furn = null;
    this.scare = 0; this.threatT = 0; this.hideRoom = null; this.hideSpot = null;
    this.crouch = 0; this.carry = false; this.cower = false; this.teddy = false; this.happy = false;
    this.actionSeq = 0; this.actionName = null;
    this.bubbleT = rand(3, 8);
    this.stuckT = 0; this.lastPos = { x, z };
    this.strike = null;
    this.downT = 0;
    this.exitIdx = 0;
    this.wander = null; this.wanderT = 0;
    // net interpolation targets
    this.tx = x; this.tz = z; this.ty = y; this.trot = rot;
    this.rig = buildHumanoid(type === 'squatter' ? squatterLook(id) : INTRUDER_LOOKS[type]);
    this.heldItem = null;
    if (type === 'squatter') this.state = 'wander';
    if (type === 'hider') {
      this.rig.held = makeHatchet();
      this.rig.held.rotation.x = Math.PI / 2;
      this.rig.held.position.set(0, -0.03, 0.02);
      this.rig.handR.add(this.rig.held);
      this.rig.heldType = 'hatchet';
      this.rig.anim.hold = true;
    }
    this.rig.root.position.set(x, y, z);
    this.rig.root.rotation.y = rot;
    game.scene.add(this.rig.root);
  }

  get alive() { return !this.dead && !this.gone; }

  /** Stats scale with difficulty (0 = clumsy, 1 = as tough as the original). */
  makeStats(type, d) {
    const base = TYPES[type];
    if (type === 'grandpa') {
      return { name: base.name, walk: base.walk, run: 3.1 + d * 1.0, sight: 10 + d * 6, punch: Math.round(6 + d * 4),
        spread: 0.25 + (1 - d) * 1.6, power: 0.78 + d * 0.17, rest: 0.5 + (1 - d) * 2.0, pause: 0.12 + (1 - d) * 0.45 };
    }
    if (type === 'grandma') return { name: base.name, walk: base.walk, run: 2.4 + d * 0.7, scareRate: 34 - d * 12 };
    if (type === 'squatter') {
      return { name: base.name, walk: base.walk, run: 3.2 + d * 0.9, sight: 8 + d * 5, fist: Math.round(5 + d * 3), wpn: 0.5 + d * 0.4,
        aggro: 0.3 + d * 0.45, spread: 0.6 + (1 - d) * 1.6, power: 0.72 + d * 0.15, rest: 1.0 + (1 - d) * 2.0, pause: 0.3 };
    }
    return { name: base.name, walk: base.walk, run: 3.7 + d * 0.9, dmg: Math.round(17 + d * 8), notice: 1.6 + d * 0.8, cd: 1.15 + (1 - d) * 0.6 };
  }

  say(kind, chance = 1) {
    if (Math.random() > chance) return;
    const l = LINES[this.type]?.[kind];
    if (!l) return;
    this.game.hostSay(this.id, pick(l));
  }

  act(name) {
    this.actionSeq = (this.actionSeq + 1) % 1000;
    this.actionName = name;
    startAction(this.rig, name);
  }

  dispose() {
    this.game.scene.remove(this.rig.root);
    disposeRig(this.rig);
  }

  // ================= HOST SIMULATION =================
  visiblePlayers(range, darkRange = range, fov = Math.PI * 2) {
    const w = this.game.world;
    const out = [];
    for (const p of this.game.aiPlayers()) {
      if (Math.abs((p.y || 0) - this.y) > 1.6) continue;
      const dx = p.x - this.x, dz = p.z - this.z;
      const d = Math.hypot(dx, dz);
      const r = w.isDark(p.x, p.z, p.y || 0) && !p.flashlight ? darkRange : range;
      if (d > r) continue;
      if (fov < Math.PI * 2 && d > 3) {
        const fwdA = Math.atan2(dx, dz);
        if (Math.abs(wrapAngle(fwdA - this.rot)) > fov / 2) continue;
      }
      if (w.losBlocked(this.x, this.z, p.x, p.z, 1.3, this.y)) continue;
      out.push({ p, d });
    }
    out.sort((a, b) => a.d - b.d);
    return out;
  }
  targetPlayer() {
    if (!this.target) return null;
    return this.game.aiPlayers().find((p) => p.id === this.target) || null;
  }
  canSee(p) {
    if (Math.abs((p.y || 0) - this.y) > 1.6) return false;
    return !this.game.world.losBlocked(this.x, this.z, p.x, p.z, 1.3, this.y);
  }

  /** Follow a navmesh path towards (gx, gz). Returns true when arrived. */
  /** Navigate to (gx, gz) on floor gLevel (default: current floor), taking the stairs if needed. */
  navTo(gx, gz, speed, dt, repathEvery = 0.8, arriveDist = 0.35, gLevel) {
    const w = this.game.world;
    const myL = w.levelOf(this.y);
    if (gLevel === undefined || gLevel === null) gLevel = myL;
    if (this.stairMode) {
      // follow the flight's path point by point (works for straight and spiral stairs)
      const sm = this.stairMode;
      sm.t += dt;
      const pt = sm.pts[sm.i];
      this.steer(pt.x, pt.z, Math.min(speed, 2.4), dt);
      if (Math.hypot(pt.x - this.x, pt.z - this.z) < 0.3) sm.i++;
      if (sm.i >= sm.pts.length || sm.t > 14) { this.stairMode = null; this.path = null; }
      return false;
    }
    if (gLevel !== myL && w.stairs.length) {
      const up = gLevel > myL;
      const fl = up ? w.stairs.find((f) => f.from === myL) : w.stairs.find((f) => f.to === myL);
      if (fl) {
        const pts = up ? fl.path : [...fl.path].reverse();
        const entry = pts[0];
        if (Math.hypot(entry.x - this.x, entry.z - this.z) < 0.45) {
          this.stairMode = { pts, i: 1, t: 0 };
          this.path = null;
          return false;
        }
        this.navLevel(entry.x, entry.z, speed, dt, repathEvery, 0.3, myL);
        return false;
      }
    }
    return this.navLevel(gx, gz, speed, dt, repathEvery, arriveDist, myL);
  }
  navLevel(gx, gz, speed, dt, repathEvery, arriveDist, level) {
    const w = this.game.world;
    const nav = w.navs[level] || w.nav;
    if (this.navVer !== w.navVersion) { this.navVer = w.navVersion; this.path = null; } // a door opened/closed: re-plan
    this.repathT -= dt;
    const goalMoved = !this.goal || Math.hypot(this.goal.x - gx, this.goal.z - gz) > 0.6;
    if (!this.path || (goalMoved && this.repathT <= 0) || this.repathT < -4) {
      this.path = nav.findPath(this.x, this.z, gx, gz);
      this.pi = 0;
      this.goal = { x: gx, z: gz };
      this.repathT = repathEvery;
    }
    if (!this.path) {
      // no path: walk directly if close
      const d = Math.hypot(gx - this.x, gz - this.z);
      if (d < arriveDist) { this.moveSpeed = 0; return true; }
      this.steer(gx, gz, speed * 0.6, dt);
      return false;
    }
    while (this.pi < this.path.length) {
      const wp = this.path[this.pi];
      const d = Math.hypot(wp.x - this.x, wp.z - this.z);
      const last = this.pi === this.path.length - 1;
      if (d < (last ? arriveDist : 0.3)) { this.pi++; continue; }
      break;
    }
    if (this.pi >= this.path.length) { this.moveSpeed = 0; return true; }
    const wp = this.path[this.pi];
    this.steer(wp.x, wp.z, speed, dt);
    return false;
  }
  steer(tx, tz, speed, dt) {
    const dx = tx - this.x, dz = tz - this.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-4) { this.moveSpeed = 0; return; }
    const step = Math.min(d, speed * dt);
    this.mvx = (dx / d) * step; this.mvz = (dz / d) * step;
    this.moveSpeed = speed;
    this.rot = angDamp(this.rot, Math.atan2(dx, dz), 10, dt);
  }
  face(tx, tz, dt, k = 10) {
    this.rot = angDamp(this.rot, Math.atan2(tx - this.x, tz - this.z), k, dt);
  }
  stop() { this.moveSpeed = 0; this.mvx = 0; this.mvz = 0; }

  damage(amount, fromId, fx, fz, hit = null) {
    if (!this.alive) return;
    this.hp -= amount;
    flashRig(this.rig);
    const d = Math.hypot(this.x - fx, this.z - fz) || 1;
    const dirx = hit ? hit.ix : (this.x - fx) / d, dirz = hit ? hit.iz : (this.z - fz) / d;
    const kb = Math.min(4, amount / 10);
    this.kx += dirx * kb;
    this.kz += dirz * kb;
    if (!hit) this.game.hostFx('hit', this.x, this.z);
    const blast = hit && hit.blast;
    // heavier weapons and harder hits send them further (knock = how heavy the weapon is)
    const heavy = hit ? hit.knock || 0 : 0;
    // long weapons (broom, shovel, rake) have extra leverage
    const force = Math.min(9.5, 1.6 + amount / 20 + heavy * 9 + (hit && hit.len ? hit.len * 2.2 : 0)) * (blast ? 1.4 : 1);
    this.lastImpulse = { x: dirx * force, y: blast ? force * 0.5 : 0.8 + force * 0.22, z: dirz * force, part: hit?.part || 'torso' };
    if (this.hp <= 0) {
      this.hp = 0;
      this.die(fromId);
      return;
    }
    // every hit staggers them (a split-second ragdoll); heavy hits can knock them over
    if (hit && this.downT <= 0) {
      const knockChance = blast ? 0.9 : (hit.knock || 0) * (0.6 + amount / 40);
      const down = Math.random() < knockChance;
      // a strong hit keeps them limp long enough to actually fly back
      const dur = down ? rand(1.1, 1.8) : Math.min(0.9, 0.14 + force * 0.07);
      this.game.bcast({ e: 'rag', id: this.id, ix: +this.lastImpulse.x.toFixed(2), iy: +this.lastImpulse.y.toFixed(2), iz: +this.lastImpulse.z.toFixed(2), dur: +dur.toFixed(2), part: this.lastImpulse.part });
      this.downT = dur + (down ? 0.5 : 0.1);
      this.dropFurniture();
      this.strike = null;
    }
    this.say('hurt', 0.5);
    if (fromId) { this.target = fromId; this.lastSeenT = 0; }
    if (this.type === 'grandpa' && (this.state === 'idle')) this.state = 'fetch';
    if (this.type === 'hider') { this.state = 'chase'; this.crouch = 0; }
    if (this.type === 'squatter' && !this.throwMode && fromId) {
      const p = this.game.aiPlayers().find((pp) => pp.id === fromId);
      if (p && (this.state === 'wander' || this.state === 'getItem' || Math.random() < 0.4)) this.squatterDecide(p);
    }
    if (this.type === 'grandma') {
      this.scare += 40;
      if (this.state === 'stand') { this.state = 'flee'; this.fleeGoal = null; }
    }
  }

  die(byId) {
    this.dead = true;
    this.deadT = 0;
    this.dropFurniture();
    this.dropItem(true);
    this.stop();
    const im = this.lastImpulse || { x: 0, y: 1, z: 0, part: 'torso' };
    this.game.bcast({ e: 'rag', id: this.id, ix: +im.x.toFixed(2), iy: +im.y.toFixed(2), iz: +im.z.toFixed(2), dur: -1, part: im.part });
    this.game.hostIntruderDown(this, 'killed', byId);
  }

  dropFurniture() {
    if (this.furn) {
      const f = this.furn;
      f.state = 'flying';
      f.carrier = null;
      f.vx = rand(-1, 1); f.vz = rand(-1, 1); f.vy = 0;
      f.spin = rand(-3, 3); f.sx = rand(-4, 4); f.sz = rand(-4, 4);
      f.hit = true;
      this.furn = null;
    }
    this.carry = false;
  }

  hostUpdate(dt) {
    const g = this.game, w = g.world;
    this.mvx = 0; this.mvz = 0;
    if (this.dead) {
      this.deadT += dt;
      if (this.deadT > 7) this.removed = true;
      this.physics(dt);
      return;
    }
    if (this.gone) { this.removed = true; return; }
    this.cd -= dt; this.timer += dt; this.thinkT -= dt; this.lastSeenT += dt;
    this.bubbleT -= dt;
    if (this.downT > 0) {
      // knocked over / staggered: physics has the body, the brain waits
      this.downT -= dt;
      this.stop();
      this.kx = this.kz = 0;
      return;
    }
    if (this.type === 'squatter') this.updateSquatter(dt);
    else if (this.type === 'grandpa') this.updateGrandpa(dt);
    else if (this.type === 'grandma') this.updateGrandma(dt);
    else this.updateHider(dt);
    this.physics(dt);
    this.openDoors();
    this.fiddle(dt);
  }

  physics(dt) {
    const w = this.game.world;
    const p = { x: this.x, z: this.z };
    let dx = this.mvx || 0, dz = this.mvz || 0;
    dx += this.kx * dt; dz += this.kz * dt;
    this.kx = damp(this.kx, 0, 6, dt); this.kz = damp(this.kz, 0, 6, dt);
    // separation from others
    for (const o of this.game.intruders.values()) {
      if (o === this || !o.alive || !this.alive) continue;
      const ox = this.x - o.x, oz = this.z - o.z;
      const d = Math.hypot(ox, oz);
      if (d < 0.6 && d > 1e-4) { dx += (ox / d) * (0.6 - d) * 0.5; dz += (oz / d) * (0.6 - d) * 0.5; }
    }
    if (this.alive) {
      for (const pl of this.game.aiPlayers()) {
        if (Math.abs((pl.y || 0) - this.y) > 1.5) continue;
        const ox = this.x - pl.x, oz = this.z - pl.z;
        const d = Math.hypot(ox, oz);
        if (d < 0.62 && d > 1e-4) { dx += (ox / d) * (0.62 - d) * 0.5; dz += (oz / d) * (0.62 - d) * 0.5; }
      }
    }
    w.moveCircle(p, 0.3, this.y, dx, dz);
    this.x = p.x; this.z = p.z;
    const gy = w.groundAt(this.x, this.z, 0.3, this.y);
    this.vy -= 20 * dt;
    this.y += this.vy * dt;
    if (this.y <= gy) { this.y = gy; this.vy = 0; }
    // stuck detection
    if (this.moveSpeed > 0.5) {
      this.stuckT += dt;
      if (this.stuckT > 1.2) {
        const moved = Math.hypot(this.x - this.lastPos.x, this.z - this.lastPos.z);
        if (moved < 0.3) {
          this.path = null;
          this.kx += rand(-2, 2); this.kz += rand(-2, 2);
        }
        this.stuckT = 0; this.lastPos = { x: this.x, z: this.z };
      }
    } else { this.stuckT = 0; this.lastPos = { x: this.x, z: this.z }; }
    this.animSpeed = this.moveSpeed > 0.05 && (Math.abs(dx) + Math.abs(dz)) > 1e-4 ? this.moveSpeed : 0;
  }

  openDoors() {
    if (this.moveSpeed < 0.3) return;
    const w = this.game.world;
    for (const it of w.inter.values()) {
      if (it.kind !== 'door' || it.open || Math.abs(it.pos.y - (this.y + 1.15)) > 1.0) continue;
      const d = Math.hypot(it.pos.x - this.x, it.pos.z - this.z);
      if (d < 1.05) {
        // only if heading roughly toward the door
        const a = Math.atan2(it.pos.x - this.x, it.pos.z - this.z);
        if (Math.abs(wrapAngle(a - this.rot)) < 1.3) this.game.hostSetInter(it.id, true);
      }
    }
  }

  /** Now and then flip a nearby door or light switch (more often on higher difficulty). */
  fiddle(dt) {
    this.fiddleT -= dt;
    if (this.fiddleT > 0) return;
    this.fiddleT = rand(14, 32) / (0.6 + this.diff * 0.6);
    if (this.type === 'hider' && this.state === 'chase') return;
    const squat = this.type === 'squatter';
    const chance = squat ? 0.3 + this.diff * 0.35 : (this.type === 'grandma' ? 0.05 : 0.1) + this.diff * 0.12;
    if (Math.random() > chance) return;
    const doorsToo = squat || Math.random() < 0.25;
    let best = null, bd = 1.6;
    for (const it of this.game.world.inter.values()) {
      if (it.kind !== 'switch' && !(doorsToo && it.kind === 'door')) continue;
      if (Math.abs(it.pos.y - (this.y + 1.15)) > 1.0) continue;
      const d = Math.hypot(it.pos.x - this.x, it.pos.z - this.z);
      if (d < bd) { bd = d; best = it; }
    }
    if (!best) return;
    // the hider only ever turns lights off
    if (this.type === 'hider' && (best.kind !== 'switch' || !best.open)) return;
    this.face(best.pos.x, best.pos.z, 1, 30);
    this.game.hostSetInter(best.id, !best.open);
  }

  randomRoomPoint(excludeRooms = []) {
    const w = this.game.world;
    let rooms = w.rooms.filter((r) => !excludeRooms.includes(r.id));
    // mostly stay on the floor they're on, sometimes wander to another one
    const lv = w.levelOf(this.y);
    const same = rooms.filter((r) => (r.level || 0) === lv);
    if (same.length && Math.random() < 0.75) rooms = same;
    const r = pick(rooms.length ? rooms : w.rooms);
    const p = (w.navs[r.level] || w.nav).randomPointIn(r.rect, 0.45);
    return { x: p.x, z: p.z, level: r.level || 0 };
  }

  // ---------------- GRANDPA
  updateGrandpa(dt) {
    const g = this.game, w = g.world;
    const tgt = this.targetPlayer();
    if (tgt && tgt.dead) { this.target = null; }
    if (this.target && (!tgt || tgt.dead)) { this.target = null; }
    // keep track of target
    let tVis = false, tDist = 99;
    if (this.target && tgt) {
      tDist = Math.hypot(tgt.x - this.x, tgt.z - this.z);
      tVis = tDist < this.def.sight + 2 && this.canSee(tgt);
      if (tVis) { this.lastSeenT = 0; this.lastKnown = { x: tgt.x, z: tgt.z, y: tgt.y || 0 }; }
    }
    const lose = () => { this.target = null; this.dropFurniture(); this.state = 'idle'; this.say('idle', 0.6); };
    switch (this.state) {
      case 'idle': {
        this.carry = !!this.furn;
        this.wanderT -= dt;
        if (!this.wander || this.wanderT <= 0) { this.wander = this.randomRoomPoint(); this.wanderT = rand(5, 9); this.path = null; }
        if (this.navTo(this.wander.x, this.wander.z, this.def.walk, dt, 99, 0.35, this.wander.level)) { this.stop(); }
        if (this.bubbleT <= 0) { this.say('idle', 0.4); this.bubbleT = rand(8, 15); }
        if (this.thinkT <= 0) {
          this.thinkT = 0.25;
          const v = this.visiblePlayers(this.def.sight, 7, Math.PI * 0.85);
          if (v.length) {
            this.target = v[0].p.id; this.lastSeenT = 0; this.lastKnown = { x: v[0].p.x, z: v[0].p.z, y: v[0].p.y || 0 };
            this.state = this.furn ? 'carry' : 'fetch';
            this.path = null;
            this.say('alert');
            g.hostFx('alert', this.x, this.z);
          }
        }
        break;
      }
      case 'fetch': {
        if (this.furn) { this.state = 'carry'; break; }
        if (this.lastSeenT > 10) { lose(); break; }
        if (!this.reserve || this.reserve.state !== 'rest') {
          this.reserve = this.findFurniture();
          this.path = null;
          if (!this.reserve) { this.state = 'chase'; this.timer = 0; break; }
        }
        const f = this.reserve;
        const d = Math.hypot(f.x - this.x, f.z - this.z);
        if (d < 0.85) {
          this.stop();
          this.face(f.x, f.z, dt);
          this.state = 'lift'; this.timer = 0; this.act('lift');
        } else {
          this.navTo(f.x, f.z, this.def.run, dt, 1.0, 0.6);
        }
        break;
      }
      case 'lift': {
        this.stop();
        const f = this.reserve;
        if (!f || f.state !== 'rest') { this.state = 'fetch'; this.reserve = null; break; }
        if (this.timer > 0.4) {
          f.state = 'carried'; f.carrier = this.id; this.furn = f; this.reserve = null;
          this.carry = true;
          this.state = 'carry';
          this.path = null;
        }
        break;
      }
      case 'carry': {
        this.carry = true;
        if (!this.furn) { this.state = 'fetch'; break; }
        if (!this.target || this.lastSeenT > 9) { lose(); break; }
        if (tVis && tDist < 10 && tDist > 1.2 && this.cd <= 0) {
          this.stop();
          // sometimes he hesitates before throwing
          if (Math.random() < this.def.pause) { this.cd = rand(0.6, 1.6); break; }
          this.state = 'windup'; this.timer = 0; this.act('throw');
          if (Math.random() < 0.5) this.say('throw');
        } else if (tVis && tDist <= 1.2) {
          // too close: back off a bit
          this.steer(this.x - (tgt.x - this.x), this.z - (tgt.z - this.z), this.def.run * 0.6, dt);
        } else {
          this.navTo(this.lastKnown.x, this.lastKnown.z, this.def.run * 0.92, dt, 0.6, 0.35, w.levelOf(this.lastKnown.y ?? this.y));
        }
        break;
      }
      case 'windup': {
        this.stop();
        if (tgt) this.face(tgt.x, tgt.z, dt, 16);
        if (this.timer > 0.27) {
          if (this.furn && tgt) this.throwFurniture(tgt);
          this.carry = false;
          this.state = 'recover'; this.timer = 0; this.cd = 0.4 + rand(0, this.def.rest * 0.5);
        }
        break;
      }
      case 'recover': {
        this.stop();
        if (this.timer > 0.5 + rand(0, this.def.rest) * 0.02 + this.def.rest * 0.5) {
          // not always straight back to throwing: sometimes chase on foot for a bit
          if (Math.random() < this.def.pause) { this.state = 'chase'; this.timer = -rand(1, 3); } else this.state = 'fetch';
          this.path = null;
        }
        break;
      }
      case 'chase': {
        // Grandpa never hits you himself: he keeps his distance and looks for something to throw
        if (!this.target || this.lastSeenT > 10) { lose(); break; }
        if (tgt && tVis && tDist < 3.2) {
          this.steer(this.x - (tgt.x - this.x), this.z - (tgt.z - this.z), this.def.run * 0.7, dt);
          if (this.bubbleT <= 0) { this.say('alert', 0.5); this.bubbleT = rand(4, 8); }
        } else if (tgt && tVis && tDist < 6) {
          this.stop();
          this.face(tgt.x, tgt.z, dt, 8);
        } else {
          this.navTo(this.lastKnown.x, this.lastKnown.z, this.def.run * 0.8, dt, 0.5, 0.35, this.game.world.levelOf(this.lastKnown.y ?? this.y));
        }
        if (this.timer > 0.8 + (1 - this.diff) * 1.2) {
          this.timer = 0;
          const f = this.findFurniture(22);
          if (f) { this.reserve = f; this.state = 'fetch'; this.path = null; }
        }
        break;
      }
      default: this.state = 'idle';
    }
  }

  findFurniture(maxD = 13) {
    let best = null, bd = maxD;
    for (const f of this.game.world.furniture) {
      if (f.state !== 'rest' || Math.abs(f.y - this.y) > 1.2) continue;
      let taken = false;
      for (const o of this.game.intruders.values()) if (o !== this && o.reserve === f) taken = true;
      if (taken) continue;
      const d = Math.hypot(f.x - this.x, f.z - this.z);
      if (d < bd) { bd = d; best = f; }
    }
    return best;
  }

  throwFurniture(tgt) {
    const f = this.furn;
    this.furn = null;
    const fwdx = Math.sin(this.rot), fwdz = Math.cos(this.rot);
    const sx = this.x + fwdx * 0.4, sz = this.z + fwdz * 0.4, sy = this.y + 2.0;
    // lead the target a little
    const lead = 0.25 * this.diff;
    // random aim spread (worse on lower difficulty)
    const sa = rand(0, Math.PI * 2), sr = rand(0, 1) * this.def.spread;
    const tx = tgt.x + (tgt.vx || 0) * lead + Math.cos(sa) * sr, tz = tgt.z + (tgt.vz || 0) * lead + Math.sin(sa) * sr;
    const dx = tx - sx, dz = tz - sz;
    const d = Math.max(0.5, Math.hypot(dx, dz));
    // random throw strength, a little weaker than before
    const vh = clamp(7 + d * 0.8, 8, 15) * clamp(this.def.power + rand(-0.08, 0.06), 0.6, 1.0);
    const t = d / vh;
    const ty = (tgt.y || 0) + 0.9 + rand(-0.3, 0.3) * (1 - this.diff);
    const vy = (ty - sy + 0.5 * 9.8 * t * t) / t;
    f.state = 'flying'; f.carrier = null; f.hit = false;
    f.x = sx; f.z = sz; f.y = sy - f.h / 2;
    f.vx = (dx / d) * vh; f.vz = (dz / d) * vh; f.vy = vy;
    f.spin = rand(-6, 6); f.sx = rand(-3, 3); f.sz = rand(-3, 3);
    f.thrower = this.id;
    this.thrownOnce = true;
    this.game.hostFx('throw', this.x, this.z);
  }

  // ---------------- GRANDMA
  updateGrandma(dt) {
    const g = this.game;
    this.cower = false;
    // threat: visible player holding a weapon within 7.5m
    let threat = null;
    if (this.state !== 'leave') {
      for (const { p, d } of this.visiblePlayers(7.5, 5)) {
        if (p.weapon) { threat = { p, d }; break; }
      }
    }
    switch (this.state) {
      case 'stand': {
        this.stop();
        const v = this.visiblePlayers(6, 4);
        if (v.length) this.face(v[0].p.x, v[0].p.z, dt, 3);
        if (threat) {
          this.state = 'flee'; this.fleeGoal = null; this.threatT = 0;
          this.say('flee');
          g.hostFx('scream', this.x, this.z);
          break;
        }
        if (this.bubbleT <= 0 && v.length) { this.say('stand', 0.7); this.bubbleT = rand(7, 13); }
        break;
      }
      case 'flee': {
        if (threat) {
          this.scare += this.def.scareRate * dt;
          this.threatT = 0;
          if (!this.fleeGoal || this.timer > 2.5 || Math.hypot(this.fleeGoal.x - threat.p.x, this.fleeGoal.z - threat.p.z) < 4) {
            this.fleeGoal = this.pickFleePoint(threat.p);
            this.timer = 0; this.path = null;
          }
          if (this.bubbleT <= 0) { this.say('flee', 0.8); this.bubbleT = rand(3, 6); }
        } else {
          this.threatT += dt;
        }
        if (this.scare >= 100) {
          this.state = 'leave'; this.happy = false; this.exitIdx = 0; this.path = null;
          this.say('leaveScared');
          break;
        }
        if (this.fleeGoal) {
          const arrived = this.navTo(this.fleeGoal.x, this.fleeGoal.z, this.def.run, dt, 99, 0.5, this.fleeGoal.level);
          if (arrived) {
            this.stop();
            this.cower = !!threat;
            if (threat) this.face(threat.p.x, threat.p.z, dt, 4);
            if (this.threatT > 2.5) { this.state = 'stand'; this.fleeGoal = null; }
          }
        } else if (this.threatT > 2.5) this.state = 'stand';
        break;
      }
      case 'leave': {
        const pts = g.world.exitPoints;
        const pt = pts[Math.min(this.exitIdx, pts.length - 1)];
        const sp = this.happy ? this.def.walk : this.def.run;
        let arrived;
        if (pt.direct) {
          arrived = Math.hypot(pt.x - this.x, pt.z - this.z) < 0.45;
          if (!arrived) this.steer(pt.x, pt.z, sp, dt);
        } else arrived = this.navTo(pt.x, pt.z, sp, dt, 99, 0.45, 0);
        if (arrived) {
          this.exitIdx++;
          this.path = null;
          if (this.exitIdx >= pts.length) {
            this.gone = true;
            g.hostIntruderDown(this, this.happy ? 'teddy' : 'scared');
          }
        }
        break;
      }
      default: this.state = 'stand';
    }
  }

  pickFleePoint(threatP) {
    const w = this.game.world;
    let best = null, bd = -1;
    for (let i = 0; i < 10; i++) {
      const p = this.randomRoomPoint();
      const d = Math.hypot(p.x - threatP.x, p.z - threatP.z);
      if (d > bd) { bd = d; best = p; }
    }
    return best;
  }

  giveTeddy() {
    this.teddy = true;
    this.happy = true;
    this.state = 'leave';
    this.exitIdx = 0;
    this.path = null;
    this.act('give');
    this.say('leaveHappy');
  }

  // ---------------- HIDER
  /** Find the darkest spot in the house (lights off, far from windows) away from players. */
  chooseHideRoom() {
    const w = this.game.world;
    const players = this.game.aiPlayers();
    const exclude = new Set(players.map((p) => w.roomAt(p.x, p.z, p.y || 0)?.id).filter(Boolean));
    for (const o of this.game.intruders.values()) if (o !== this && o.type === 'hider' && o.hideRoom && o.alive) exclude.add(o.hideRoom.id);
    let best = w.darkestSpot(exclude);
    if (!best) best = w.darkestSpot(new Set());
    this.hideRoom = best.room;
    this.hideSpot = { x: best.x, z: best.z };
  }

  playerInHideRoom() {
    if (!this.hideRoom) return null;
    const r = this.hideRoom.rect;
    for (const p of this.game.aiPlayers()) {
      if (Math.abs((p.y || 0) - this.y) > 1.6) continue;
      if (p.x > r.x0 + 0.12 && p.x < r.x1 - 0.12 && p.z > r.z0 + 0.12 && p.z < r.z1 - 0.12) return p;
    }
    return null;
  }

  updateHider(dt) {
    const g = this.game, w = g.world;
    const tgt = this.targetPlayer();
    if (this.target && (!tgt || tgt.dead)) { this.target = null; if (this.state === 'chase') { this.state = 'seek'; this.hideRoom = null; } }
    switch (this.state) {
      case 'seek': {
        this.crouch = 0;
        if (!this.hideRoom) { this.chooseHideRoom(); this.path = null; }
        const s = this.hideSpot;
        if (this.navTo(s.x, s.z, this.def.walk, dt, 99, 0.35, this.hideRoom.level || 0)) {
          this.stop();
          if (this.hideRoom.on) {
            this.state = 'lightsOff'; this.path = null;
          } else {
            this.state = 'hide'; this.timer = 0;
          }
        }
        // someone barged in while walking there
        const intruderP = this.playerInHideRoom();
        if (intruderP && w.roomAt(this.x, this.z, this.y) === this.hideRoom) this.startChase(intruderP);
        break;
      }
      case 'lightsOff': {
        const sp = this.hideRoom.switchPos;
        const tx = sp.x + sp.nx * 0.55, tz = sp.z + sp.nz * 0.55;
        if (this.navTo(tx, tz, this.def.walk, dt, 99, 0.4, this.hideRoom.level || 0)) {
          this.stop();
          g.hostSetInter('sw_' + this.hideRoom.id, false);
          this.state = 'seek'; this.path = null;
        }
        const p2 = this.playerInHideRoom();
        if (p2) this.startChase(p2);
        break;
      }
      case 'hide': {
        this.stop();
        this.crouch = 1;
        if (this.bubbleT <= 0) { this.say('hide', 0.3); this.bubbleT = rand(10, 20); }
        if (this.thinkT <= 0) {
          this.thinkT = 0.15;
          const p = this.playerInHideRoom();
          if (p) { this.startChase(p); break; }
          const v = this.visiblePlayers(this.def.notice, this.def.notice);
          if (v.length) { this.startChase(v[0].p); break; }
          // if someone turns the light on in his room from outside, go turn it off again
          if (this.hideRoom.on && this.timer > 1.5) { this.state = 'lightsOff'; this.path = null; this.crouch = 0; }
        }
        break;
      }
      case 'chase': {
        this.crouch = 0;
        if (!tgt) { this.state = 'seek'; this.hideRoom = null; break; }
        const d = Math.hypot(tgt.x - this.x, tgt.z - this.z);
        const vis = this.canSee(tgt);
        if (vis) { this.lastSeenT = 0; this.lastKnown = { x: tgt.x, z: tgt.z, y: tgt.y || 0 }; }
        if (d < 1.2 && vis) {
          this.stop();
          this.face(tgt.x, tgt.z, dt, 16);
          if (this.cd <= 0) {
            this.act('axe'); this.cd = this.def.cd;
            this.strike = { action: 'axe', dmg: this.def.dmg, hit: HATCHET_HIT, done: new Set() };
          }
        } else {
          this.navTo(this.lastKnown.x, this.lastKnown.z, this.def.run, dt, 0.4, 0.35, w.levelOf(this.lastKnown.y ?? this.y));
        }
        if (this.lastSeenT > 6 && !this.playerInHideRoom()) {
          this.state = 'seek'; this.hideRoom = null; this.target = null; this.path = null;
        }
        break;
      }
      default: this.state = 'seek';
    }
  }

  startChase(p) {
    if (this.state !== 'chase') {
      this.say('chase');
      this.game.hostFx('alert', this.x, this.z);
    }
    this.state = 'chase';
    this.target = p.id;
    this.lastSeenT = 0;
    this.lastKnown = { x: p.x, z: p.z, y: p.y || 0 };
    this.crouch = 0;
    this.path = null;
  }

  // ---------------- SQUATTER
  dropItem(silent = false) {
    if (!this.heldItem) return;
    const w = this.game.world;
    const y = w.groundAt(this.x, this.z, 0.2, this.y + 0.3);
    this.game.hostSpawnItem(this.heldItem, this.x + Math.sin(this.rot) * 0.4, y + 0.02, this.z + Math.cos(this.rot) * 0.4);
    if (!silent) this.say('drop', 0.6);
    this.heldItem = null;
  }

  findItem() {
    const g = this.game, w = g.world;
    let best = null, bd = 9;
    for (const it of g.items.values()) {
      if (it.container && !w.isContainerOpen(it.container)) continue;
      if (Math.abs(it.y - this.y) > 1.5) continue;
      const d = Math.hypot(it.x - this.x, it.z - this.z);
      if (d < bd && !w.losBlocked(this.x, this.z, it.x, it.z, 0.9, this.y)) { bd = d; best = it; }
    }
    return best;
  }

  kitchenPoint() {
    const w = this.game.world;
    const k = w.rooms.find((r) => r.id === 'kitchen' && r.level === w.levelOf(this.y)) || w.rooms.find((r) => r.id === 'kitchen');
    if (!k || Math.random() < 0.35) return this.randomRoomPoint();
    const p = (w.navs[k.level] || w.nav).randomPointIn(k.rect, 0.45);
    return { x: p.x, z: p.z, level: k.level || 0 };
  }

  squatterDecide(p) {
    this.target = p.id; this.lastSeenT = 0; this.lastKnown = { x: p.x, z: p.z, y: p.y || 0 };
    this.decideT = rand(4, 7);
    this.path = null;
    // now and then grab furniture and throw it, like grandpa
    if (Math.random() < 0.12 && this.findFurniture(8)) {
      this.throwMode = true; this.thrownOnce = false; this.throwT = 0;
      this.state = 'fetch'; this.reserve = null;
      this.say('alert');
      return;
    }
    if (Math.random() < this.def.aggro) { this.state = 'attack'; this.say('alert', 0.7); }
    else { this.state = 'flee'; this.fleeGoal = null; this.timer = 0; this.say('flee', 0.7); }
  }

  updateSquatter(dt) {
    const g = this.game, w = g.world;
    if (this.throwMode) {
      this.throwT += dt;
      this.updateGrandpa(dt);
      if ((this.thrownOnce && this.state !== 'recover') || this.state === 'idle' || this.state === 'chase' || this.throwT > 25) {
        this.dropFurniture();
        this.throwMode = false; this.state = 'wander'; this.wander = null; this.reserve = null;
      }
      return;
    }
    const tgt = this.targetPlayer();
    if (this.target && (!tgt || tgt.dead)) { this.target = null; if (this.state === 'attack' || this.state === 'flee') this.state = 'wander'; }
    // eat / patch up when hurt
    if (this.heldItem && ITEMS[this.heldItem]?.kind === 'heal' && this.hp < 60 && this.cd <= 0) {
      this.act('use'); this.cd = 1.2;
      this.hp = Math.min(100, this.hp + ITEMS[this.heldItem].heal);
      this.heldItem = null;
      this.say('eat', 0.6);
    }
    switch (this.state) {
      case 'wander': {
        this.wanderT -= dt;
        if (!this.wander || this.wanderT <= 0) { this.wander = this.kitchenPoint(); this.wanderT = rand(4, 9); this.path = null; }
        if (this.navTo(this.wander.x, this.wander.z, this.def.walk, dt, 99, 0.35, this.wander.level)) this.stop();
        if (this.bubbleT <= 0) { this.say('idle', 0.4); this.bubbleT = rand(9, 16); }
        if (this.thinkT <= 0) {
          this.thinkT = 0.35;
          const v = this.visiblePlayers(this.def.sight, 5, Math.PI * 1.2);
          if (v.length) { this.squatterDecide(v[0].p); break; }
          if (this.timer > 2.5) {
            this.timer = 0;
            if (!this.heldItem && Math.random() < 0.55) {
              const it = this.findItem();
              if (it) { this.itemGoal = it.id; this.state = 'getItem'; this.path = null; }
            } else if (this.heldItem && Math.random() < 0.07) this.dropItem();
          }
        }
        break;
      }
      case 'getItem': {
        const it = g.items.get(this.itemGoal);
        if (!it || this.heldItem) { this.state = 'wander'; break; }
        if (Math.hypot(it.x - this.x, it.z - this.z) < 0.75) {
          this.stop();
          this.act('lift');
          g.bcast({ e: 'idel', id: it.id });
          this.heldItem = it.type;
          this.say('pick', 0.6);
          this.state = 'wander'; this.timer = 0;
        } else this.navTo(it.x, it.z, this.def.walk * 1.4, dt, 99, 0.5, w.levelOf(it.y));
        if (this.thinkT <= 0) {
          this.thinkT = 0.35;
          const v = this.visiblePlayers(this.def.sight, 5, Math.PI * 1.2);
          if (v.length) this.squatterDecide(v[0].p);
        }
        break;
      }
      case 'attack': {
        if (!tgt) { this.state = 'wander'; break; }
        const d = Math.hypot(tgt.x - this.x, tgt.z - this.z);
        const vis = this.canSee(tgt);
        if (vis) { this.lastSeenT = 0; this.lastKnown = { x: tgt.x, z: tgt.z, y: tgt.y || 0 }; }
        if (this.lastSeenT > 6) { this.state = 'wander'; this.target = null; break; }
        this.decideT -= dt;
        if (this.decideT <= 0 && vis) { this.squatterDecide(tgt); break; }
        const held = this.heldItem ? ITEMS[this.heldItem] : null;
        if (held && held.kind === 'throw' && vis && d > 3.5 && d < 12 && this.cd <= 0) {
          // throw the grenade it picked up
          this.stop(); this.face(tgt.x, tgt.z, dt, 20);
          this.act('grenade'); this.cd = 2.5;
          this.heldItem = null;
          this.game.hostIntruderGrenade(this, tgt);
          break;
        }
        const melee = held && held.kind === 'melee' ? held : null;
        const range = melee ? Math.min(1.35, 0.7 + (melee.hit ? melee.hit.len : 0.3)) : 0.95;
        if (d < range && vis) {
          this.stop();
          this.face(tgt.x, tgt.z, dt, 16);
          if (this.cd <= 0) {
            this.act(melee ? 'swing' : 'punch');
            this.cd = (melee ? melee.cd : 0.8) + 0.5 + (1 - this.diff) * 0.5;
            this.strike = { action: melee ? 'swing' : 'punch', dmg: melee ? Math.round(melee.dmg * this.def.wpn) : this.def.fist, hit: melee ? melee.hit : null, done: new Set() };
          }
        } else this.navTo(this.lastKnown.x, this.lastKnown.z, this.def.run, dt, 0.5, range * 0.7, w.levelOf(this.lastKnown.y ?? this.y));
        break;
      }
      case 'flee': {
        this.decideT -= dt;
        const v = this.visiblePlayers(this.def.sight + 2, 6);
        const threat = v.length ? v[0].p : null;
        if (threat && (!this.fleeGoal || this.timer > 3)) { this.fleeGoal = this.pickFleePoint(threat); this.timer = 0; this.path = null; }
        if (this.fleeGoal) {
          if (this.navTo(this.fleeGoal.x, this.fleeGoal.z, this.def.run, dt, 99, 0.5, this.fleeGoal.level)) {
            this.stop();
            if (!threat && this.timer > 2.5) { this.state = 'wander'; this.target = null; }
          }
        } else this.state = 'wander';
        if (threat && this.decideT <= 0) this.squatterDecide(threat);
        break;
      }
      default: this.state = 'wander';
    }
  }

  /** Called on a new host after migration: rebuild a sane AI state from replicated data. */
  resumeAsHost() {
    this.path = null;
    this.tx = this.x; this.tz = this.z;
    if (this.dead || this.gone) return;
    if (this.type === 'grandpa') {
      const f = this.game.world.furniture.find((ff) => ff.state === 'carried' && ff.carrier === this.id);
      this.furn = f || null;
      this.state = this.furn ? 'carry' : 'idle';
    } else if (this.type === 'squatter') {
      this.throwMode = false; this.state = 'wander'; this.target = null;
    } else if (this.type === 'grandma') {
      this.state = this.teddy ? 'leave' : 'stand';
      this.happy = this.teddy;
      this.exitIdx = 0;
    } else {
      this.state = 'seek';
      this.hideRoom = null;
    }
  }

  // ================= NETWORK =================
  snap() {
    let flags = 0;
    if (this.crouch > 0.5) flags |= 1;
    if (this.carry) flags |= 2;
    if (this.cower) flags |= 4;
    if (this.dead) flags |= 8;
    if (this.teddy) flags |= 16;
    if (this.gone) flags |= 32;
    return [this.id, TYPE_CODES.indexOf(this.type), +this.x.toFixed(2), +this.z.toFixed(2), +this.y.toFixed(2), +this.rot.toFixed(2),
      Math.round(this.hp), flags, this.actionSeq, ACTIONS.indexOf(this.actionName), +this.animSpeed.toFixed(1), this.heldItem || ''];
  }
  applySnap(s, first = false) {
    this.tx = s[2]; this.tz = s[3]; this.ty = s[4]; this.trot = s[5];
    if (first) { this.x = this.tx; this.z = this.tz; this.y = this.ty; this.rot = this.trot; }
    if (s[6] < this.hp) flashRig(this.rig);
    this.hp = s[6];
    const f = s[7];
    this.crouch = f & 1 ? 1 : 0;
    this.carry = !!(f & 2);
    this.cower = !!(f & 4);
    this.dead = !!(f & 8);
    this.teddy = !!(f & 16);
    this.gone = !!(f & 32);
    this.netSpeed = s[10];
    if (this.dead && !(this.rig.rag && this.rig.rag.active) && !this.ragDone) { this.ragDone = true; this.startRag(0, 0.5, 0, -1, 'torso'); }
    this.heldItem = s[11] || null;
    if (s[8] !== this.actionSeq) {
      this.actionSeq = s[8];
      const a = ACTIONS[s[9]];
      if (a && !first) { this.actionName = a; startAction(this.rig, a); }
    }
  }
  clientUpdate(dt) {
    this.x = damp(this.x, this.tx, 12, dt);
    this.z = damp(this.z, this.tz, 12, dt);
    this.y = damp(this.y, this.ty, 12, dt);
    this.rot = angDamp(this.rot, this.trot, 12, dt);
    this.animSpeed = this.netSpeed || 0;
  }

  startRag(ix, iy, iz, dur, part) {
    startRagdoll(this.rig, this.game.world, { x: ix, y: iy, z: iz }, dur, part);
    if (dur >= 0) this.downT = Math.max(this.downT || 0, dur + 0.1);
  }

  /** Host: an intruder's swing must actually touch a player's limb. */
  checkStrike() {
    const st = this.strike;
    if (!st) return;
    const a = this.rig.anim;
    if (a.action !== st.action) { this.strike = null; return; }
    const [w0, w1] = STRIKE_WIN[st.action] || [0.3, 0.7];
    if (a.actionP < w0) return;
    if (a.actionP > w1) { this.strike = null; return; }
    const cap = this.game.weaponCapsule(this.rig, st.hit ? { hit: st.hit } : null);
    for (const p of this.game.aiPlayers()) {
      if (st.done.has(p.id) || Math.hypot(p.x - this.x, p.z - this.z) > 3) continue;
      const rig = this.game.playerRig(p.id);
      if (!rig) continue;
      const part = capsuleHitsRig(cap.A, cap.B, cap.r, rig);
      if (!part) continue;
      st.done.add(p.id);
      const mul = part === 'head' ? 1.4 : part === 'torso' ? 1 : 0.8;
      this.game.hostDamagePlayer(p.id, Math.round(st.dmg * mul), this.x, this.z, this.type);
      this.game.hostFx(this.type === 'hider' ? 'imp_blade' : st.hit ? 'imp_wood' : 'imp_fist', p.x, p.z);
    }
  }

  // ================= RENDER =================
  renderUpdate(dt) {
    const r = this.rig;
    if (r.rag && r.rag.active) {
      if (!updateRagdoll(r, dt)) {
        // getting back up where the body landed
        const longFall = r.rag.dur > 1;
        const res = stopRagdoll(r);
        const gy = this.game.world.groundAt(res.x, res.z, 0.3, res.y + 0.4);
        if (this.game.isHost) {
          this.x = this.tx = res.x; this.z = this.tz = res.z; this.y = this.ty = gy;
          if (longFall) this.rot = this.trot = res.yaw;
        } else {
          // the host's copy is the real one: start where our body landed and glide to the host's position
          this.x = res.x; this.z = res.z; this.y = gy;
          if (longFall) this.rot = res.yaw;
        }
        r.root.position.set(this.x, this.y, this.z);
        r.root.rotation.y = this.rot;
        if (longFall) { r.body.rotation.x = -Math.PI / 2; r.body.position.y = 0.12; } // eases back upright = getting up
        r.anim.dead = 0;
        r.anim.crouch = 0;
      }
      return;
    }
    r.root.position.set(this.x, this.y, this.z);
    r.root.rotation.y = this.rot;
    const a = r.anim;
    a.speed = this.dead ? 0 : this.animSpeed;
    a.carry = this.carry && !this.dead;
    a.crouch = damp(a.crouch, this.crouch, 6, dt);
    a.cower = this.cower;
    a.dead = this.dead ? 1 : 0;
    if (this.type === 'grandma') {
      if (this.teddy && r.heldType !== 'teddy') setHeld(r, 'teddy', makeItemMesh);
      a.hold = this.teddy;
    } else if (this.type === 'squatter') {
      const want = this.dead ? null : this.heldItem;
      if (r.heldType !== want) setHeld(r, want, makeItemMesh);
      a.hold = !!want && !this.carry;
    }
    animateRig(r, dt);
    if (this.game.isHost && this.strike) this.checkStrike();
  }
}

export { sfx };
