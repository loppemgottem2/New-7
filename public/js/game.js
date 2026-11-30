// Core gameplay: local player, host-authoritative simulation, replication, items, grenades, waves.
import * as THREE from 'three';
import { PLAYER_SPAWN, HOUSE, HOUSE_KINDS, furnShape } from './world.js';
import { buildHumanoid, animateRig, startAction, setHeld, setFirstPerson, disposeRig, flashRig, DEFAULT_LOOK } from './character.js';
import { ITEMS, FIST, isWeapon, makeItemMesh, makeGroundItem, makeHangingItem, spinSawChain } from './items.js';
import { Intruder, TYPES, TYPE_CODES } from './ai.js';
import { HOTBAR, BAG } from './ui.js';
import { sfx, setAmbience, sawEngine } from './audio.js';
import { clamp, damp, angDamp, rand, pick, circleRect, disposeTree } from './util.js';
import { BREAKS_WINDOWS, BREAKS_BOARDS } from './windows.js';
import { FurniturePhysics } from './furnphys.js';
import { capsuleHitsRig, sphereHitsRig, startRagdoll, updateRagdoll, stopRagdoll, limbCapsules } from './physics.js';

const PART_MUL = { head: 1.6, torso: 1.0, arm: 0.75, leg: 0.8 };
const STRIKE = { swing: [0.3, 0.72], punch: [0.2, 0.6] };

const INV_SIZE = HOTBAR + BAG;
const GRAV = 20;
const ACTS = ['swing', 'punch', 'grenade', 'use', 'wave', 'pull'];
const SNAP_RATE = 0.1;
const STATE_RATE = 1 / 12;
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();

let smokeTex = null;
function getSmokeTex() {
  if (smokeTex) return smokeTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.5, 'rgba(255,255,255,0.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  smokeTex = new THREE.CanvasTexture(c);
  return smokeTex;
}

export class Game {
  constructor({ renderer, scene, camera, world, hud, settings, onExit }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.world = world;
    this.hud = hud;
    this.settings = settings;
    this.onExit = onExit;
    this.running = false;
    this.fx = [];
    this.fphys = new FurniturePhysics(world); // host-side rigid bodies for the movable furniture
    // falling window chunks: glass tinkles, wood knocks
    world.onDebrisHit = (ch, p) => { if (this.me) sfx.chunk(ch.rest === 'flat' ? 'glass' : 'wood', this.me.pos.distanceTo(p)); };
    hud.onSlot = (i) => this.selectSlot(i);
    hud.onPrompt = (t) => this.interact(t);
    hud.onInvSwap = (a, b) => this.swapSlots(a, b);
    hud.onInvDrop = (i) => this.dropSlot(i);
    hud.onInvUse = (i) => { this.useFromInventory(i); };
    hud.onTap = (x, y) => this.tapWorld(x, y);
    hud.onKeyDoor = () => { const d = this.running && this.nearestDoor(); if (d) this.toHost({ a: 'toggle', id: d.id }); };
    this.ray = new THREE.Raycaster();
  }

  get isHost() { return !this.online || (this.net && this.net.id !== null && this.net.id === this.net.hostId); }

  // =====================================================================
  start({ net = null, name = 'Player', look = DEFAULT_LOOK } = {}) {
    this.roundN = 0; // a new game always starts in daylight
    this.net = net;
    this.online = !!net;
    this.myId = net ? net.id : 'solo';
    this.name = name;
    this.look = look;
    this.intruders = new Map();
    this.items = new Map();
    this.grenades = new Map();
    this.remotes = new Map();
    this.hostQueue = [];
    this.seq = 0;
    this.wave = 0; this.phase = 'intro'; this.phaseT = 7; this.clearedTotal = 0; this.remaining = 0;
    this.hbT = 0; this.lastHostT = 0; this.lastKind = null;
    this.snapT = 0; this.stateT = 0; this.fullFurnT = 0;
    this.time = 0;
    this.shake = 0;
    this.fpsT = 0; this.fpsN = 0;
    this.gotFull = !this.online || this.isHost;
    const rig = buildHumanoid(look);
    this.scene.add(rig.root);
    const sx = PLAYER_SPAWN.x + rand(-1.5, 1.5);
    this.me = {
      id: this.myId, rig, pos: new THREE.Vector3(sx, 0, PLAYER_SPAWN.z), vx: 0, vz: 0, vy: 0, grounded: true,
      yaw: PLAYER_SPAWN.yaw, pitch: 0.18, bodyYaw: PLAYER_SPAWN.yaw, camDist: 3.4, camCur: 3.4,
      hp: 100, dead: false, deadT: 0, inv: new Array(INV_SIZE).fill(null), sel: -1, cd: 0, pending: null,
      flashlight: false, speed: 0, interactCd: 0, stepT: 0,
      spec: false, specPos: new THREE.Vector3(), gameOver: false, crouch: false, crouchAmt: 0,
    };
    this.camYaw = this.me.yaw;
    this.hud.setEnabled(true);
    this.hud.clearWorldUI();
    this.hud.setHealth(100);
    this.renderInv();
    this.hud.showDead(false);
    if (this.online) {
      net.onMsg = (from, d) => this.onNet(from, d);
      net.onEvent = (t, m) => this.onNetEvent(t, m);
      this.sendHello('all');
      this.updateServerChip();
    } else {
      this.hud.setServer(null);
    }
    this.running = true;
    this.hud.showGameOver(false);
    this.hud.showSpectate(false);
    if (this.isHost) this.startRound();
  }

  stop() {
    this.running = false;
    for (const e of (this.saws || new Map()).values()) e.stop();
    this.saws = new Map();
    this.hud.setEnabled(false);
    this.hud.clearWorldUI();
    this.hud.closeInventory();
    this.hud.showDead(false);
    for (const i of this.intruders.values()) i.dispose();
    for (const it of this.items.values()) { this.scene.remove(it.mesh); disposeTree(it.mesh); }
    for (const g of this.grenades.values()) { this.scene.remove(g.mesh); disposeTree(g.mesh); }
    for (const r of this.remotes.values()) { this.scene.remove(r.rig.root); disposeRig(r.rig); }
    for (const f of this.fx) { this.scene.remove(f.obj); disposeTree(f.obj); }
    this.fx = [];
    if (this.me) { this.scene.remove(this.me.rig.root); disposeRig(this.me.rig); }
    this.intruders.clear(); this.items.clear(); this.grenades.clear(); this.remotes.clear();
    this.world.spot.intensity = 0;
    this.world.hemi.intensity = this.world.hemiOut;
    this.hud.showGameOver(false);
    this.hud.showSpectate(false);
    this.hud.setRoster([]);
    this.world.buildHouse({ kind: 'medium', seed: 1 });
    if (this.net) {
      this.net.onMsg = null;
      this.net.onEvent = null;
      this.net.leave();
    }
    this.net = null;
  }

  // =====================================================================
  // networking glue
  bcast(e) {
    this.onEvent(this.myId, e);
    if (this.online) this.net.relay('all', e);
  }
  sendTo(pid, e) {
    if (pid === this.myId) this.onEvent(this.myId, e);
    else if (this.online) this.net.relay(pid, e);
  }
  toHost(m) {
    if (this.isHost) this.hostQueue.push([this.myId, m]);
    else this.net.relay('host', { k: 'req', ...m });
  }
  fromHost(from) { return from === this.myId ? this.isHost : (this.online && from === this.net.hostId); }

  sendHello(to) {
    if (!this.online) return;
    this.net.relay(to, { e: 'hello', name: this.name, look: this.look });
  }
  updateServerChip() {
    if (!this.online) return;
    this.hud.setServer(this.net.code, this.net.peers.size + 1, this.netPublic);
  }

  onNet(from, d) {
    if (!d || typeof d !== 'object') return;
    if (d.k === 'req') { if (this.isHost) this.hostQueue.push([from, d]); return; }
    this.onEvent(from, d);
  }

  onNetEvent(type, m) {
    if (!this.running) return;
    switch (type) {
      case 'peerJoin':
        this.sendHello(m.id);
        if (this.isHost) this.sendFull(m.id);
        this.updateServerChip();
        break;
      case 'peerLeave': {
        const r = this.remotes.get(m.id);
        if (r) {
          this.hud.toast(`${r.name} left the server`);
          this.scene.remove(r.rig.root); disposeRig(r.rig);
          this.remotes.delete(m.id);
        }
        for (const i of this.intruders.values()) if (i.target === m.id) i.target = null;
        this.updateServerChip();
        break;
      }
      case 'hostChange':
        if (this.isHost) this.becomeHost();
        break;
      case 'disconnect':
        this.onExit?.('Lost connection to the server.');
        break;
      case 'error':
        this.hud.toast(m.msg || 'Server error', 'bad');
        break;
      default: break;
    }
  }

  becomeHost() {
    for (const i of this.intruders.values()) i.resumeAsHost();
    // pick the furniture up where the old host left it (a moving piece keeps moving)
    this.fphys.placeAll();
    if ((this.phase === 'won' || this.phase === 'lost') && this.phaseT <= 0) this.phaseT = 3;
    if (!this.world.houseSpec) this.startRound();
    this.gotFull = true;
    this.hud.toast('You are now hosting this server', 'good');
  }

  sendFull(pid) {
    const items = [...this.items.values()].map((i) => ({ id: i.id, type: i.type, count: i.count, x: i.x, y: i.y, z: i.z, ry: i.ry, container: i.container, spot: i.spot, lit: i.lit, hang: i.hang }));
    this.net.relay(pid, {
      e: 'full', house: this.world.houseSpec, wv: this.wave, ph: this.phase, pt: this.phaseT, cl: this.clearedTotal,
      items, inter: this.world.interStates(), F: this.world.furniture.map((f, i) => this.furnSnap(f, i)),
      I: [...this.intruders.values()].map((i) => i.snap()), seq: this.seq, wb: this.world.windowStates(),
    });
  }

  furnSnap(f, i) {
    return [i, +f.x.toFixed(2), +f.y.toFixed(2), +f.z.toFixed(2), +f.ry.toFixed(2), +f.rx.toFixed(2), +f.rz.toFixed(2), f.state === 'rest' ? 0 : 2];
  }

  // =====================================================================
  // events (applied on every client, including the host)
  onEvent(from, e) {
    if (!this.running || !e || typeof e.e !== 'string') return;
    const host = this.fromHost(from);
    switch (e.e) {
      case 'hello': {
        if (from === this.myId) return;
        const r = this.getRemote(from);
        r.name = String(e.name || 'Player').slice(0, 14);
        if (e.look && JSON.stringify(e.look) !== JSON.stringify(r.look)) this.rebuildRemote(r, e.look);
        if (!r.greeted) { r.greeted = true; this.hud.toast(`${r.name} is in the server`); }
        break;
      }
      case 'house': {
        if (!host) return;
        this.applyHouse(e.spec, true);
        break;
      }
      case 'rag': {
        if (!host) return;
        const i = this.intruders.get(e.id);
        if (i) i.startRag(e.ix || 0, e.iy || 0, e.iz || 0, e.dur, e.part || 'torso');
        break;
      }
      case 'tod': {
        if (!host) return;
        if (this.world.houseSpec) this.world.houseSpec.time = e.t;
        this.world.setTimeOfDay(e.t);
        break;
      }
      case 'hb': {
        if (from === this.myId) return;
        if (from === this.net?.hostId) this.lastHostT = this.time;
        const r = this.getRemote(from);
        r.lastT = this.time;
        r.dead = !!e.d; r.spec = !!e.sp;
        break;
      }
      case 'p': {
        if (from === this.myId) return;
        const r = this.getRemote(from);
        r.tx = e.x; r.ty = e.y; r.tz = e.z; r.tyaw = e.yaw; r.speed = e.sp; r.hp = e.hp; r.dead = !!e.d;
        r.flashlight = !!e.fl; r.sawOn = !!e.sw; r.heldWanted = e.h || null; r.lastT = this.time; r.spec = !!e.s; r.crouch = !!e.cr; r.pitch = +e.pt || 0;
        if (from === this.net?.hostId) this.lastHostT = this.time;
        if (!r.init) { r.init = true; r.x = e.x; r.y = e.y; r.z = e.z; r.yaw = e.yaw; }
        break;
      }
      case 'act': {
        const r = this.remotes.get(from);
        if (r && ACTS.includes(e.n)) startAction(r.rig, e.n);
        break;
      }
      case 'full': {
        if (!host || this.isHost) return;
        this.applyFull(e);
        break;
      }
      case 'snap': {
        if (!host || this.isHost) return;
        this.lastHostT = this.time;
        this.applySnap(e);
        break;
      }
      case 'iset': {
        if (!host) return;
        const it = this.world.inter.get(e.id);
        if (!it) return;
        const was = it.open;
        this.world.setInter(e.id, !!e.v);
        if (was !== !!e.v) {
          const d = this.me.pos.distanceTo(it.pos);
          if (it.kind === 'switch') { if (d < 12) sfx.sw(); } else if (it.kind === 'lock') { if (d < 12) sfx.bolt(); } else sfx.door(d);
        }
        break;
      }
      case 'wbrk': {
        if (!host) return;
        const kind = this.world.breakWindowPart(e.w | 0, e.p | 0, +e.dx || 0, +e.dz || 0);
        const c = this.world.windowPartCenter(e.w | 0, e.p | 0);
        const d = c ? this.me.pos.distanceTo(c) : 0;
        if (kind === 'glass') sfx.glass(d); else if (kind) sfx.snap(d);
        break;
      }
      case 'wfix': {
        // the Neighbor nails a board on
        if (!host) return;
        if (this.world.repairWindowPart(e.w | 0, e.p | 0)) {
          const c = this.world.windowPartCenter(e.w | 0, e.p | 0);
          sfx.impact('wood', c ? this.me.pos.distanceTo(c) : 0);
        }
        break;
      }
      case 'whitfx': {
        if (!host) return;
        const c = this.world.windowPartCenter(e.w | 0, e.p | 0);
        if (c && e.from !== this.myId) sfx.impact('wood', this.me.pos.distanceTo(c));
        break;
      }
      case 'rattle': {
        if (!host) return;
        const it = this.world.inter.get(e.id);
        if (!it) return;
        this.world.rattleDoor(e.id);
        sfx.rattle(this.me.pos.distanceTo(it.pos));
        if (e.by === this.myId) this.hud.subtitle("It's locked.");
        break;
      }
      case 'iadd': if (host) this.addItemLocal(e.it); break;
      case 'idel': if (host) this.removeItemLocal(e.id); break;
      case 'give': {
        if (!host) return;
        const left = this.addToInventory(e.type, e.count || 1);
        if (e.type === 'chainsaw' && e.lit) sfx.sawStop(); // a running saw stops once you've got it again
        sfx.pickup();
        this.hud.toast(`Picked up ${ITEMS[e.type]?.name || e.type}`, '', 1500);
        if (left > 0) this.requestDrop(e.type, left);
        break;
      }
      case 'gren': if (host) this.spawnGrenade(e); break;
      case 'boom': if (host) this.onBoom(e); break;
      case 'dmg': if (host) this.applyDamage(e); break;
      case 'toast': if (host) this.hud.toast(e.t, e.c || '', e.d || 2800); if (host && e.snd === 'clear') sfx.clear(); break;
      case 'say': {
        if (!host) return;
        this.hud.bubble(e.id, e.t, 3.2);

        break;
      }
      case 'fx': {
        if (!host) return;
        const d = Math.hypot(this.me.pos.x - e.x, this.me.pos.z - e.z);
        if (e.k.startsWith('imp_')) { if (e.from !== this.myId) sfx.impact(e.k.slice(4), d); }
        else if (e.k === 'hit') sfx.impact('fist', d);
        else if (e.k === 'crash') sfx.crash(d);
        else if (e.k === 'alert') sfx.alert(d);
        else if (e.k === 'clear') sfx.clear();
        else if (e.k === 'sawstart') sfx.sawStart(e.n || 2, d);
        else if (e.k === 'sawstop') sfx.sawStop(d);
        else if (e.k === 'pin') { if (d < 15) sfx.pin(); }
        break;
      }
      default: break;
    }
  }

  applyFull(e) {
    this.gotFull = true;
    if (e.house && JSON.stringify(e.house) !== JSON.stringify(this.world.houseSpec)) this.applyHouse(e.house, false);
    this.world.applyWindowStates(e.wb);
    for (const it of this.items.values()) { this.scene.remove(it.mesh); disposeTree(it.mesh); }
    this.items.clear();
    for (const it of e.items || []) this.addItemLocal(it);
    this.world.applyInterStates(e.inter || {});
    for (const it of this.world.inter.values()) if (it.pivot) { it.angle = it.open ? it.openAngle : 0; }
    this.applySnap({ wv: e.wv, ph: e.ph, pt: e.pt, cl: e.cl, I: e.I, F: e.F }, true);
  }

  applySnap(e, first = false) {
    this.wave = e.wv; this.phase = e.ph; this.phaseT = e.pt; this.clearedTotal = e.cl;
    const seen = new Set();
    for (const s of e.I || []) {
      const id = s[0];
      seen.add(id);
      let i = this.intruders.get(id);
      if (!i) {
        i = new Intruder(this, id, TYPE_CODES[s[1]] || 'neighbor', s[2], s[3], s[5], 0.5, s[4]);
        this.intruders.set(id, i);
        i.applySnap(s, true);
      } else i.applySnap(s, first);
    }
    for (const [id, i] of this.intruders) if (!seen.has(id)) { i.dispose(); this.intruders.delete(id); }
    for (const s of e.F || []) {
      const f = this.world.furniture[s[0]];
      if (!f) continue;
      f.tx = s[1]; f.ty = s[2]; f.tz = s[3]; f.ry = s[4]; f.rx = s[5]; f.rz = s[6];
      f.state = s[7] === 0 ? 'rest' : 'flying';
      if (first) { f.x = f.tx; f.y = f.ty; f.z = f.tz; }
    }
  }

  // =====================================================================
  // remote players
  getRemote(id) {
    let r = this.remotes.get(id);
    if (!r) {
      const rig = buildHumanoid(DEFAULT_LOOK);
      this.scene.add(rig.root);
      r = { id, name: 'Player', look: null, rig, x: 0, y: 0, z: 0, yaw: 0, tx: 0, ty: 0, tz: 0, tyaw: 0, speed: 0, hp: 100, dead: false, init: false, heldWanted: null, flashlight: false, lastT: this.time, vx: 0, vz: 0 };
      rig.root.visible = false;
      this.remotes.set(id, r);
      this.updateServerChip();
    }
    return r;
  }
  rebuildRemote(r, look) {
    r.look = look;
    const vis = r.rig.root.visible;
    this.scene.remove(r.rig.root);
    disposeRig(r.rig);
    r.rig = buildHumanoid(look);
    r.rig.root.visible = vis;
    this.scene.add(r.rig.root);
  }

  /** Players as seen by the AI (host side). */
  aiPlayers() {
    if (this._aiCache && this._aiCacheT === this.time) return this._aiCache;
    const out = [];
    const me = this.me;
    const held = me.sel >= 0 ? me.inv[me.sel]?.type : null;
    if (!me.dead) out.push({ id: this.myId, x: me.pos.x, y: me.pos.y, z: me.pos.z, vx: me.vx, vz: me.vz, dead: false, weapon: isWeapon(held), flashlight: me.flashlight, hp: me.hp });
    for (const r of this.remotes.values()) {
      if (!r.init || r.dead || this.time - r.lastT > 6) continue;
      out.push({ id: r.id, x: r.x, y: r.y, z: r.z, vx: r.vx, vz: r.vz, dead: false, weapon: isWeapon(r.heldWanted), flashlight: r.flashlight, hp: r.hp ?? 100 });
    }
    this._aiCache = out;
    this._aiCacheT = this.time;
    return out;
  }

  // =====================================================================
  // HOST
  /** New round: pick a premade house, rebuild it everywhere, respawn everyone outside. */
  startRound() {
    let kind = pick(HOUSE_KINDS);
    if (kind === this.lastKind && Math.random() < 0.6) kind = pick(HOUSE_KINDS);
    this.lastKind = kind;
    // the first house is always in daylight; every house after that gets a random time of day
    this.roundN = (this.roundN || 0) + 1;
    const time = this.roundN === 1 ? 'day' : pick(['day', 'sunset', 'midnight']);
    const spec = { kind, seed: Math.floor(Math.random() * 1e9), time };
    this.wave = (this.wave || 0) + 1;
    this.phase = 'intro';
    this.phaseT = 7;
    this.bcast({ e: 'house', spec });
    // yard tools: the rake and shovel live in the tool room, and only rarely get left outside
    for (const o of this.world.outsideItems) {
      if ((o.type === 'rake' || o.type === 'shovel') && Math.random() > 0.15) continue;
      this.hostSpawnItem(o.type, o.x, o.y, o.z, { ry: o.ry });
    }
    this.spawnIntruders();
    // some lights were left on, some off
    for (const it of this.world.inter.values()) if (it.kind === 'switch' && Math.random() < 0.35) this.hostSetInter(it.id, true);
  }

  /** Rebuild the house locally (every client) and reset the round state. */
  applyHouse(spec, respawn) {
    for (const i of this.intruders.values()) i.dispose();
    this.intruders.clear();
    for (const it of this.items.values()) { this.scene.remove(it.mesh); disposeTree(it.mesh); }
    this.items.clear();
    for (const g of this.grenades.values()) { this.scene.remove(g.mesh); disposeTree(g.mesh); }
    this.grenades.clear();
    for (const f of this.fx) { this.scene.remove(f.obj); disposeTree(f.obj); }
    this.fx = [];
    this.hud.clearWorldUI();
    this.world.buildHouse(spec);
    this.world.setTimeOfDay(spec.time || 'day');
    if (respawn) {
      // new house = fresh start: everyone's hotbar and backpack are emptied
      this.me.inv.fill(null);
      this.me.sel = -1;
      this.me.flashlight = false;
      this.me.sawOn = false;
      this.me.pending = null;
      this.me.swing = null;
      this.me.primed = null;
      this.hud.closeInventory();
      this.renderInv();
    }
    if (respawn || this.me.dead) this.respawn();
  }

  /** Host changed the time of day in settings: apply for everyone in the server. */
  setTimeOfDay(t) {
    if (!this.running || !this.isHost) return false;
    if (this.world.houseSpec) this.world.houseSpec.time = t;
    this.bcast({ e: 'tod', t });
    return true;
  }

  respawn() {
    const me = this.me;
    if (me.rig.rag) stopRagdoll(me.rig);
    me.dead = false; me.spec = false; me.gameOver = false; me.crouch = false; this.hud.setCrouch(false);
    me.climb = null;
    me.hp = 100;
    me.pos.set(PLAYER_SPAWN.x + rand(-1.5, 1.5), 0, PLAYER_SPAWN.z);
    me.vx = me.vz = me.vy = 0;
    me.yaw = me.bodyYaw = PLAYER_SPAWN.yaw;
    me.pitch = 0.18;
    me.pending = null;
    me.primed = null;
    this.hud.showDead(false);
    this.hud.showGameOver(false);
    this.hud.showSpectate(false);
  }

  /** Solo restart from the game over screen. */
  restart() {
    if (!this.running) return;
    if (this.isHost) this.startRound();
  }

  /** Players with a live heartbeat (seen in the last few seconds). */
  connectedPlayers() {
    const list = [{ id: this.myId, name: this.name, dead: this.me.dead, me: true }];
    for (const r of this.remotes.values()) if (r.init && this.time - r.lastT < 6) list.push({ id: r.id, name: r.name, dead: r.dead });
    return list;
  }

  newId(prefix) { this.seq++; return `${prefix}${this.myId}_${this.seq}`; }

  hostSpawnItem(type, x, y, z, opts = {}) {
    const it = { id: this.newId('i'), type, count: opts.count || 1, x: +x.toFixed(3), y: +y.toFixed(3), z: +z.toFixed(3), ry: +(opts.ry ?? rand(0, 6.28)).toFixed(2), container: opts.container || null, spot: opts.spot ?? -1, lit: opts.lit ? 1 : 0, hang: opts.hang ? 1 : 0 };
    this.bcast({ e: 'iadd', it });
    return it.id;
  }
  hostSpawnAtSpot(type, filter = () => true) {
    const used = new Set([...this.items.values()].map((i) => i.spot));
    const spots = [];
    this.world.itemSpots.forEach((s, i) => { if (!used.has(i) && filter(s)) spots.push(i); });
    if (!spots.length) return null;
    const i = pick(spots);
    const s = this.world.itemSpots[i];
    return this.hostSpawnItem(type, s.x, s.y, s.z, { container: s.container, spot: i });
  }

  hostSetInter(id, open) {
    const it = this.world.inter.get(id);
    if (!it || it.open === !!open) return;
    this.bcast({ e: 'iset', id, v: open ? 1 : 0 });
  }
  hostSay(id, text) { this.bcast({ e: 'say', id, t: text }); }
  hostFx(k, x, z) { this.bcast({ e: 'fx', k, x: +x.toFixed(1), z: +z.toFixed(1) }); }
  hostToast(t, c = '', d = 2800, snd) { this.bcast({ e: 'toast', t, c, d, snd }); }
  /** Host: a blow on one window part (from a player or the Neighbor); breaks it once its hits run out. */
  hostHitWindow(wi, pi, type, dx, dz, from) {
    const win = this.world.breakWins[wi], part = win && win.parts[pi];
    if (!part || part.broken) return false;
    if (part.kind === 'board' && !BREAKS_BOARDS.has(type)) return false;
    part.hp--;
    if (part.hp <= 0) this.bcast({ e: 'wbrk', w: wi, p: pi, dx: clamp(dx, -1, 1), dz: clamp(dz, -1, 1) });
    else this.bcast({ e: 'whitfx', w: wi, p: pi, from });
    return true;
  }

  /** The Neighbor throws the weapon in his hand at a player (spinning, like a player's throw). */
  hostIntruderToss(intr, tgt) {
    const type = intr.heldItem;
    if (!type) return;
    const sx = intr.x + Math.sin(intr.rot) * 0.4, sz = intr.z + Math.cos(intr.rot) * 0.4, sy = intr.y + 1.5;
    const spread = (1 - intr.diff) * 0.6;
    const tx = tgt.x + (tgt.vx || 0) * 0.35 + rand(-spread, spread), tz = tgt.z + (tgt.vz || 0) * 0.35 + rand(-spread, spread);
    const dx = tx - sx, dz = tz - sz, d = Math.max(0.5, Math.hypot(dx, dz));
    const t = clamp(d / 14, 0.18, 0.8);
    const vy = ((tgt.y || 0) + 1.1 - sy + 0.5 * 14 * t * t) / t;
    const id = this.newId('t');
    this.bcast({ e: 'gren', id, it: type, lit: type === 'chainsaw' && intr.lit ? 1 : 0, x: +sx.toFixed(2), y: +sy.toFixed(2), z: +sz.toFixed(2), vx: +(dx / t).toFixed(2), vy: +vy.toFixed(2), vz: +(dz / t).toFixed(2), owner: intr.id, fuse: null });
  }

  /** The Neighbor lobs a grenade he's holding at a player. */
  hostIntruderGrenade(intr, tgt) {
    const sx = intr.x + Math.sin(intr.rot) * 0.4, sz = intr.z + Math.cos(intr.rot) * 0.4, sy = intr.y + 1.6;
    const ang = rand(0, Math.PI * 2), spread = rand(0, 1) * (0.4 + (1 - intr.diff) * 1.2);
    const tx = tgt.x + (tgt.vx || 0) * 0.5 + Math.cos(ang) * spread, tz = tgt.z + (tgt.vz || 0) * 0.5 + Math.sin(ang) * spread;
    const dx = tx - sx, dz = tz - sz, d = Math.max(1, Math.hypot(dx, dz));
    const t = clamp(d / 9, 0.5, 1.4);
    const vy = ((tgt.y || 0) + 0.2 - sy + 0.5 * 14 * t * t) / t;
    const id = this.newId('g');
    this.bcast({ e: 'gren', id, x: +sx.toFixed(2), y: +sy.toFixed(2), z: +sz.toFixed(2), vx: +(dx / t).toFixed(2), vy: +vy.toFixed(2), vz: +(dz / t).toFixed(2), owner: intr.id, fuse: 2.4 });
  }

  hostDamagePlayer(pid, amount, x, z, src, saw = false) { this.sendTo(pid, { e: 'dmg', a: Math.round(amount), x, z, s: src, saw: saw ? 1 : 0 }); }

  hostIntruderDown(intr, how, byId) {
    this.clearedTotal++;
    const name = TYPES[intr.type].name;
    const who = byId === this.myId ? this.name : this.remotes.get(byId)?.name;
    this.hostToast(who ? `${who} took down ${name}!` : `${name} was taken down!`, 'good');
  }

  hostHandle(from, m) {
    const w = this.world;
    switch (m.a) {
      case 'toggle': {
        const it = w.inter.get(m.id);
        if (!it) return;
        // a locked door only rattles in its frame
        if (it.kind === 'door' && it.locked && !it.open) { this.bcast({ e: 'rattle', id: m.id, by: from }); return; }
        this.bcast({ e: 'iset', id: m.id, v: it.open ? 0 : 1 });
        break;
      }
      case 'pickup': {
        const it = this.items.get(m.id);
        if (!it) return;
        if (it.container && !w.isContainerOpen(it.container)) return;
        this.bcast({ e: 'idel', id: m.id });
        this.sendTo(from, { e: 'give', type: it.type, count: it.count, lit: it.type === 'chainsaw' && it.lit ? 1 : 0 });
        break;
      }
      case 'drop': {
        if (!ITEMS[m.type]) return;
        const count = clamp(m.count | 0, 1, ITEMS[m.type].stack || 1);
        const y = w.groundAt(m.x, m.z, 0.15, (m.y || 0) + 0.3);
        this.hostSpawnItem(m.type, m.x, y + 0.02, m.z, { count });
        break;
      }
      case 'hit': {
        const i = this.intruders.get(m.id);
        if (!i || !i.alive) return;
        const dmg = clamp(+m.dmg || 0, 0, 200);
        i.damage(dmg, from, +m.x || 0, +m.z || 0, { ix: +m.ix || 0, iz: +m.iz || 0, part: m.part, knock: clamp(+m.knock || 0, 0, 1), len: clamp(+m.len || 0, 0, 1.5), saw: !!m.saw });
        if (this.online) this.bcast({ e: 'fx', k: 'imp_' + (m.mat || 'fist'), x: +i.x.toFixed(1), z: +i.z.toFixed(1), from });
        break;
      }
      case 'whit': this.hostHitWindow(m.w | 0, m.p | 0, m.t, +m.dx || 0, +m.dz || 0, from); break;
      case 'push': {
        const f = this.world.furniture[m.i | 0];
        if (f) this.hostPushFurniture(f, clamp(+m.dx || 0, -0.4, 0.4), clamp(+m.dz || 0, -0.4, 0.4));
        break;
      }
      case 'gren': {
        const id = this.newId('g');
        this.bcast({ e: 'gren', id, x: m.x, y: m.y, z: m.z, vx: clamp(m.vx, -25, 25), vy: clamp(m.vy, -25, 25), vz: clamp(m.vz, -25, 25), owner: from, fuse: clamp(+m.fuse || 0, 0, 3) });
        break;
      }
      case 'toss': {
        if (!ITEMS[m.type]) return;
        const id = this.newId('t');
        this.bcast({ e: 'gren', id, it: m.type, lit: m.lit ? 1 : 0, x: m.x, y: m.y, z: m.z, vx: clamp(m.vx, -25, 25), vy: clamp(m.vy, -25, 25), vz: clamp(m.vz, -25, 25), owner: from, fuse: null });
        break;
      }
      default: break;
    }
  }

  hostRound(dt) {
    this.phaseT -= dt;
    if (this.phase === 'intro' && this.phaseT <= 0) this.spawnIntruders();
    else if (this.phase === 'active') {
      let alive = 0;
      for (const i of this.intruders.values()) if (i.alive) alive++;
      this.remaining = alive;
      const players = this.connectedPlayers();
      if (alive === 0) {
        this.phase = 'won';
        this.phaseT = 10;
        this.bcast({ e: 'fx', k: 'clear', x: 0, z: 0 });
      } else if (players.length > 1 && players.every((p) => p.dead)) {
        this.phase = 'lost';
        this.phaseT = 8;
        this.hostToast('Everyone got knocked out...', 'bad', 3500);
      }
    } else if ((this.phase === 'won' || this.phase === 'lost') && this.phaseT <= 0) this.startRound();
  }

  /** Random floor, then a room weighted by darkness, then a spot. */
  pickSpawn() {
    const w = this.world;
    const li = Math.floor(Math.random() * w.levels.length);
    let rooms = w.rooms.filter((r) => (r.level || 0) === li);
    if (!rooms.length) rooms = w.rooms;
    const weights = rooms.map((r) => {
      const cx = (r.rect.x0 + r.rect.x1) / 2, cz = (r.rect.z0 + r.rect.z1) / 2;
      return w.lightAt(cx, cz, r.base) < 0.35 ? 1.7 : 1;
    });
    let t = Math.random() * weights.reduce((a, b) => a + b, 0), room = rooms[0];
    for (let i = 0; i < rooms.length; i++) { t -= weights[i]; if (t <= 0) { room = rooms[i]; break; } }
    // inside the room, lean toward its darker spots
    const nav = w.navs[room.level] || w.nav;
    let p = nav.randomPointIn(room.rect, 0.5), pl = w.lightAt(p.x, p.z, room.base);
    for (let k = 0; k < 3; k++) {
      const q = nav.randomPointIn(room.rect, 0.5), ql = w.lightAt(q.x, q.z, room.base);
      if (ql < pl && Math.random() < 0.6) { p = q; pl = ql; }
    }
    return { room, p };
  }

  /** One-time spawn for this house: exactly one neighbor, in a random room, with random difficulty. */
  spawnIntruders() {
    const w = this.world;
    this.phase = 'active';
    this.phaseT = 0;
    const id = this.newId('x');
    // difficulty skews low: most neighbors are average or worse, a few are tough
    const diff = Math.pow(Math.random(), 1.6);
    const { room, p } = this.pickSpawn();
    this.intruders.set(id, new Intruder(this, id, 'neighbor', p.x, p.z, rand(0, 6.28), diff, room.base ?? w.unitBase));
    // the tool room: axe, machete and hammer hanging on the pegboard; chainsaw, a grenade and the
    // Neighbor's flashlight on the bench
    // (the rake and the shovel hang there too)
    for (const s of w.toolSpots) this.hostSpawnItem(s.tool, s.x, s.y, s.z, { ry: s.ry, hang: s.hang });
    // items for this house
    const inside = (s) => !!s.room;
    this.hostSpawnAtSpot('grenade', inside);
    this.hostSpawnAtSpot('medkit', (s) => s.container === 'vanity' || s.room === 'bath' || s.room === 'bed1');
    if (Math.random() < 0.5) this.hostSpawnAtSpot('medkit', inside);
    this.hostSpawnAtSpot('soda', (s) => s.container === 'fridge');
    this.hostSpawnAtSpot('soda', (s) => s.container === 'fridge');
    this.hostSpawnAtSpot('pan', (s) => s.room === 'kitchen' && !s.container);
    this.hostSpawnAtSpot('knife', (s) => s.room === 'kitchen');
    this.hostSpawnAtSpot('flashlight', (s) => s.room === 'hall' || s.room === 'living');
    if (Math.random() < 0.6) this.hostSpawnAtSpot('grenade', (s) => s.container && s.container.startsWith('cab'));
    // a few random things tucked away in cupboards and wardrobes
    const extra = 2 + Math.floor(Math.random() * 3);
    for (let k = 0; k < extra; k++) this.hostSpawnAtSpot(pick(['soda', 'soda', 'medkit', 'knife', 'flashlight', 'grenade', 'pan']), (s) => !!s.container);
  }

  hostUpdate(dt) {
    // requests
    const q = this.hostQueue;
    this.hostQueue = [];
    for (const [from, m] of q) this.hostHandle(from, m);
    this.hostRound(dt);
    for (const [id, i] of this.intruders) {
      i.hostUpdate(dt);
      if (i.removed) { i.dispose(); this.intruders.delete(id); }
    }
    this.fphys.step(dt);
    for (const f of this.world.furniture) {
      if (f.state !== 'flying') continue;
      this.furnHitPlayers(f);
      // heavy furniture flying into a window smashes through the glass and posts it hits
      if (Math.hypot(f.vx, f.vy, f.vz) > 3.5) {
        const sh = furnShape(f), cy = f.y + sh.lift;
        const hw = this.world.windowHit(_v.set(f.x, cy, f.z), _v3.set(f.x + f.vx * 0.05, cy + f.vy * 0.05, f.z + f.vz * 0.05), Math.min(0.35, sh.rad * 0.7));
        if (hw) { const l = Math.hypot(f.vx, f.vz) || 1; this.hostHitWindow(hw.w, hw.p, 'axe', f.vx / l, f.vz / l, null); }
      }
    }
    // snapshots
    if (this.online) {
      this.snapT -= dt;
      this.fullFurnT -= dt;
      if (this.snapT <= 0) {
        this.snapT = SNAP_RATE;
        const allF = this.fullFurnT <= 0;
        if (allF) this.fullFurnT = 2;
        const F = [];
        this.world.furniture.forEach((f, idx) => { if (allF || f.dirty) { F.push(this.furnSnap(f, idx)); f.dirty = false; } });
        const I = [...this.intruders.values()].map((i) => i.snap());
        this.net.relay('all', { e: 'snap', wv: this.wave, ph: this.phase, pt: +this.phaseT.toFixed(1), cl: this.clearedTotal, I, F });
      }
    }
  }

  /** A piece moving fast enough hurts whoever it hits (once per throw). */
  furnHitPlayers(f) {
    const spd = Math.hypot(f.vx, f.vy, f.vz);
    if (f.hit || spd < 3.5) return;
    const sh = furnShape(f);
    for (const pl of this.aiPlayers()) {
      const d = Math.hypot(pl.x - f.x, pl.z - f.z);
      if (d > sh.rad + 1.2) continue;
      const rig = this.playerRig(pl.id);
      const hitLimb = rig ? sphereHitsRig(new THREE.Vector3(f.x, f.y + sh.lift, f.z), Math.max(sh.rad, sh.height * 0.45) * 0.85, rig)
        : (d < sh.rad + 0.34 && f.y < pl.y + 1.8 && f.y + sh.height > pl.y + 0.1);
      if (!hitLimb) continue;
      this.hostDamagePlayer(pl.id, clamp(f.mass * spd * 0.45, 8, 80), f.x, f.z, 'furniture');
      this.hostFx('crash', f.x, f.z);
      f.hit = true;
      break;
    }
  }

  /** Thrown, blasted or knocked over: the physics body takes it from here. */
  launchFurniture(f, vx, vy, vz, spinAmt = 4) {
    f.state = 'flying';
    this.fphys.ensure();
    this.fphys.launch(f, vx, vy, vz, spinAmt);
    f.dirty = true;
  }

  /** Host: a player walked into a piece: it gets a shove. Lighter pieces move more; tall ones can tip over. */
  hostPushFurniture(f, dx, dz) {
    if (!f) return;
    const l = Math.hypot(dx, dz);
    if (l < 1e-5) return;
    const k = clamp(26 / f.mass, 2.5, 8);
    const dv = Math.min(l * k * 6, 2.6 * (6 / f.mass + 0.5));
    f.state = 'flying';
    this.fphys.ensure();
    this.fphys.push(f, (dx / l) * dv, (dz / l) * dv);
    f.dirty = true;
  }

  // =====================================================================
  // items (local representation)
  addItemLocal(it) {
    if (!it || this.items.has(it.id) || !ITEMS[it.type]) return;
    const mesh = it.hang ? makeHangingItem(it.type) : makeGroundItem(it.type);
    mesh.position.set(it.x, it.y, it.z);
    mesh.rotation.y = it.ry || 0;
    this.scene.add(mesh);
    this.items.set(it.id, { ...it, mesh });
  }
  removeItemLocal(id) {
    const it = this.items.get(id);
    if (!it) return;
    this.scene.remove(it.mesh);
    disposeTree(it.mesh);
    this.items.delete(id);
    if (this.hud.promptTarget && this.hud.promptTarget.item === it) this.hud.hidePrompt();
  }

  // =====================================================================
  // inventory
  addToInventory(type, count) {
    const inv = this.me.inv;
    const max = ITEMS[type]?.stack || 1;
    let left = count;
    for (let i = 0; i < INV_SIZE && left > 0; i++) {
      const s = inv[i];
      if (s && s.type === type && s.count < max) {
        const add = Math.min(max - s.count, left);
        s.count += add; left -= add;
      }
    }
    const order = [...Array(INV_SIZE).keys()];
    for (const i of order) {
      if (left <= 0) break;
      if (!inv[i]) {
        const add = Math.min(max, left);
        inv[i] = { type, count: add }; left -= add;
        if (i < HOTBAR && this.me.sel < 0) this.me.sel = i;
      }
    }
    this.renderInv();
    return left;
  }
  canAdd(type) {
    const max = ITEMS[type]?.stack || 1;
    return this.me.inv.some((s) => !s || (s.type === type && s.count < max));
  }
  consumeSlot(i) {
    const s = this.me.inv[i];
    if (!s) return;
    s.count--;
    if (s.count <= 0) this.me.inv[i] = null;
    this.renderInv();
  }
  selectSlot(i) {
    if (!this.running) return;
    this.me.sel = this.me.sel === i ? -1 : i;
    if (this.heldType() !== 'flashlight') this.me.flashlight = false;
    this.syncSaw();
    sfx.click();
    this.renderInv();
  }
  heldType() { const s = this.me.sel >= 0 ? this.me.inv[this.me.sel] : null; return s ? s.type : null; }
  swapSlots(a, b) {
    const inv = this.me.inv;
    const A = inv[a], B = inv[b];
    if (A && B && A.type === B.type) {
      const max = ITEMS[A.type].stack || 1;
      const mv = Math.min(max - B.count, A.count);
      B.count += mv; A.count -= mv;
      if (A.count <= 0) inv[a] = null;
    } else {
      inv[a] = B; inv[b] = A;
    }
    if (this.heldType() !== 'flashlight') this.me.flashlight = false;
    this.syncSaw();
    this.renderInv();
  }
  dropSlot(i) {
    const s = this.me.inv[i];
    if (!s) return;
    this.me.inv[i] = null;
    if (this.heldType() !== 'flashlight') this.me.flashlight = false;
    this.syncSaw();
    this.renderInv();
    this.requestDrop(s.type, s.count);
  }
  requestDrop(type, count) {
    const me = this.me;
    const fx = Math.sin(me.bodyYaw), fz = Math.cos(me.bodyYaw);
    const p = { x: me.pos.x + fx * 0.7, z: me.pos.z + fz * 0.7 };
    // don't drop inside a wall
    if (this.world.losBlocked(me.pos.x, me.pos.z, p.x, p.z, 0.4, me.pos.y)) { p.x = me.pos.x; p.z = me.pos.z; }
    this.toHost({ a: 'drop', type, count, x: +p.x.toFixed(2), y: +me.pos.y.toFixed(2), z: +p.z.toFixed(2) });
  }
  useFromInventory(i) {
    const s = this.me.inv[i];
    if (!s || ITEMS[s.type].kind !== 'heal') return;
    if (this.me.hp >= 100) { this.hud.toast('Your health is already full'); return; }
    this.heal(ITEMS[s.type].heal, s.type);
    this.consumeSlot(i);
  }
  renderInv() { this.hud.renderHotbar(this.me.inv, this.me.sel); }
  heal(n, type = 'medkit') {
    this.me.hp = Math.min(100, this.me.hp + n);
    sfx.heal(type);
    this.hud.toast(`+${n} health`, 'good', 1400);
  }

  // =====================================================================
  // local player
  applyDamage(e) {
    const me = this.me;
    if (me.dead) return;
    me.hp -= e.a;
    this.hud.hurtFlash(e.a);
    flashRig(me.rig);
    sfx.hurt();
    this.shake = Math.min(1, this.shake + e.a / 40);
    const d = Math.hypot(me.pos.x - e.x, me.pos.z - e.z) || 1;
    const kb = e.saw ? 0.6 : 5; // a chainsaw's bite barely shoves you (it keeps cutting)
    me.vx += ((me.pos.x - e.x) / d) * kb; me.vz += ((me.pos.z - e.z) / d) * kb;
    if (me.hp <= 0) {
      me.hp = 0;
      me.dead = true;
      me.deadT = 2.5;
      startRagdoll(me.rig, this.world, { x: ((me.pos.x - e.x) / d) * 3, y: 1.5, z: ((me.pos.z - e.z) / d) * 3 }, -1);
      me.spec = false;
      me.gameOver = false;
      me.flashlight = false;
      me.pending = null;
      sfx.death();
      const by = e.s === 'furniture' ? 'flying furniture' : e.s === 'grenade' ? 'your own grenade' : 'the Neighbor';
      this.deathText = `Taken out by ${by}.`;
      const alone = this.connectedPlayers().length === 1;
      this.hud.showDead(true, alone ? this.deathText : `${this.deathText} You'll spectate until the next house.`);
      this.hud.closeInventory();
      this.sendHeartbeat();
    }
  }

  act(name) {
    startAction(this.me.rig, name);
    if (this.online) this.net.relay('all', { e: 'act', n: name });
  }

  tryAttack() {
    const me = this.me;
    if (me.cd > 0 || me.dead || me.pending) return;
    const type = this.heldType();
    const def = type ? ITEMS[type] : FIST;
    if (def.motor) {
      // the action button only starts it: 2 or 3 pulls on the cord, then it catches and runs. There's no
      // switching it off with the button (it disappears while the saw runs); see syncSaw for how it stops
      if (me.sawOn) return;
      me.sawOn = true;
      const pulls = Math.random() < 0.5 ? 2 : 3;
      me.sawWarm = sfx.sawStart(pulls); me.cd = me.sawWarm + 0.1;
      for (let i = 0; i < pulls; i++) setTimeout(() => { if (this.running && me.sawOn) this.act('pull'); }, i * 240); // a tug on the cord each time
      return;
    }
    switch (def.kind) {
      case 'melee':
        this.act(type ? 'swing' : 'punch');
        me.cd = def.cd;
        // the weapon has to actually touch a limb during the strike part of the swing
        me.swing = { def, type, action: type ? 'swing' : 'punch', hits: new Set(), prevA: null, prevB: null };
        sfx.swing(def.mat);
        break;
      case 'throw':
        // pull the pin: the safety lever pops off and falls; it goes off in ~2.6s unless you throw it in time
        if (me.primed) return;
        me.primed = { t: 2.6, slot: me.sel };
        me.cd = 0.4;
        sfx.pin();
        this.dropPinFx();
        this.hud.toast('Pin pulled! Press THROW before it goes off', 'bad', 1600);
        break;
      case 'heal':
        if (me.hp >= 100) { this.hud.toast('Your health is already full', '', 1500); me.cd = 0.6; return; }
        this.act('use');
        me.cd = 1.0;
        me.pending = { t: 0.65, kind: 'heal', slot: me.sel, type };
        break;
      case 'light':
        me.flashlight = !me.flashlight;
        me.cd = 0.25;
        sfx.sw();
        break;
      default: break;
    }
  }

  resolvePending() {
    const me = this.me;
    const p = me.pending;
    me.pending = null;
    if (me.dead) return;
    if (p.kind === 'grenade') {
      const slot = me.sel;
      const s = me.inv[slot];
      if (!s || s.type !== 'grenade') return;
      this.consumeSlot(slot);
      const dir = this.camDir(_v);
      const ox = me.pos.x + Math.sin(me.bodyYaw) * 0.35, oz = me.pos.z + Math.cos(me.bodyYaw) * 0.35, oy = me.pos.y + 1.55;
      const sp = 11;
      this.toHost({ a: 'gren', x: +ox.toFixed(2), y: +oy.toFixed(2), z: +oz.toFixed(2), vx: +(dir.x * sp + me.vx * 0.5).toFixed(2), vy: +(dir.y * sp + 3.2).toFixed(2), vz: +(dir.z * sp + me.vz * 0.5).toFixed(2) });
    } else if (p.kind === 'heal') {
      const s = me.inv[p.slot];
      if (!s || s.type !== p.type) return;
      this.heal(ITEMS[p.type].heal, p.type);
      this.consumeSlot(p.slot);
    }
  }

  /**
   * Your body's collision shape, taken from the real limb hitboxes (torso, head, both legs), as offsets
   * from your feet. Arms are left out so swinging doesn't shove you around.
   */
  bodyParts() {
    const me = this.me, rig = me.rig;
    if (rig.rag && rig.rag.active) return [{ dx: 0, dz: 0, r: 0.2, y0: 0, y1: 0.6 }];
    const out = [];
    const o = rig.root.position; // limb positions are measured from where the model stands
    for (const c of limbCapsules(rig)) {
      if (c.part === 'arm') continue;
      for (const v of c.a === c.b ? [c.a] : [c.a, c.b]) {
        out.push({ dx: v.x - o.x, dz: v.z - o.z, r: c.r, y0: Math.max(0, v.y - o.y - c.r), y1: v.y - o.y + c.r });
      }
    }
    return out;
  }

  /** Throw whatever is in your hand (a primed grenade keeps its fuse; a lit flashlight stays on). */
  throwHeld() {
    const me = this.me;
    if (me.dead || me.cd > 0.15) return;
    const slot = me.sel;
    const st = slot >= 0 ? me.inv[slot] : null;
    if (!st) { this.hud.toast('Nothing in your hand to throw', '', 1000); return; }
    const type = st.type;
    const dir = this.camDir(_v);
    const ox = me.pos.x + Math.sin(me.bodyYaw) * 0.35, oz = me.pos.z + Math.cos(me.bodyYaw) * 0.35, oy = me.pos.y + 1.55;
    const sp = type === 'grenade' ? 11 : 10;
    const v = { vx: +(dir.x * sp + me.vx * 0.5).toFixed(2), vy: +(dir.y * sp + 3).toFixed(2), vz: +(dir.z * sp + me.vz * 0.5).toFixed(2) };
    const at = { x: +ox.toFixed(2), y: +oy.toFixed(2), z: +oz.toFixed(2) };
    this.act('grenade');
    me.cd = 0.6;
    sfx.swing('soft');
    if (type === 'grenade' && me.primed) {
      this.toHost({ a: 'gren', ...at, ...v, fuse: Math.max(0.05, me.primed.t) });
      me.primed = null;
    } else {
      this.toHost({ a: 'toss', type, ...at, ...v, lit: (type === 'flashlight' && me.flashlight) || (type === 'chainsaw' && !!me.sawOn) });
    }
    if (type === 'flashlight') me.flashlight = false;
    if (type === 'chainsaw') me.sawOn = false;
    this.consumeSlot(slot);
  }

  dropPinFx() {
    // only the pin and its ring come off and drop to the floor
    const me = this.me;
    const metal = new THREE.MeshStandardMaterial({ color: '#c8ccd0', metalness: 0.85, roughness: 0.25 });
    const ring = new THREE.Group();
    const loop = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.0035, 6, 16), metal);
    ring.add(loop);
    const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.002, 0.04, 5), metal);
    pin.position.set(0.028, 0, 0); pin.rotation.z = Math.PI / 2;
    ring.add(pin);
    const hx = me.pos.x + Math.sin(me.bodyYaw) * 0.3, hz = me.pos.z + Math.cos(me.bodyYaw) * 0.3;
    for (const [m, vy, sx] of [[ring, 1.0, 0.5]]) {
      m.position.set(hx, me.pos.y + 1.15, hz);
      this.scene.add(m);
      this.fx.push({ obj: m, t: 0, dur: 6, kind: 'pin', vy, vx: rand(-0.4, 0.4) + sx * Math.cos(me.bodyYaw), vz: rand(-0.4, 0.4) - sx * Math.sin(me.bodyYaw), floor: me.pos.y + 0.006, tinks: 0 });
    }
  }

  /** Weapon (or fist) hitbox of a rig as a capsule {A, B, r}. */
  weaponCapsule(rig, def) {
    rig.root.updateMatrixWorld(true);
    if (rig.held && def && def.hit) {
      return { A: rig.held.localToWorld(new THREE.Vector3(0, def.hit.from, 0)), B: rig.held.localToWorld(new THREE.Vector3(0, def.hit.len, 0)), r: def.hit.r };
    }
    const A = rig.handR.localToWorld(new THREE.Vector3(0, 0.02, 0));
    const B = rig.handR.localToWorld(new THREE.Vector3(0, -0.07, 0.01));
    return { A, B, r: 0.085 };
  }

  /**
   * A running chainsaw keeps running when you put it away (switch to another slot); it only stops when you
   * take it back in hand, and then you can start it again. No chainsaw left on you: nothing is running.
   */
  syncSaw() {
    const me = this.me;
    if (!me.sawOn) { me.sawUnheld = false; return; }
    if (!me.inv.some((s) => s && s.type === 'chainsaw')) { me.sawOn = false; me.sawUnheld = false; return; }
    if (this.heldType() !== 'chainsaw') me.sawUnheld = true;
    else if (me.sawUnheld) { me.sawOn = false; me.sawUnheld = false; me.sawWarm = 0; sfx.sawStop(); }
  }

  /** Your running chainsaw cuts whatever its bar touches: the Neighbor, window glass, posts and boards. */
  updateSaw(dt) {
    const me = this.me;
    me.sawWarm = Math.max(0, (me.sawWarm || 0) - dt);
    if (me.dead || !me.sawOn || me.sawWarm > 0 || this.heldType() !== 'chainsaw') return;
    me.sawT = (me.sawT || 0) - dt;
    if (me.sawT > 0) return;
    me.sawT = 0.15;
    const def = ITEMS.chainsaw;
    const cap = this.weaponCapsule(me.rig, def);
    for (const i of this.intruders.values()) {
      if (!i.alive || Math.hypot(i.x - me.pos.x, i.z - me.pos.z) > 3) continue;
      const part = capsuleHitsRig(cap.A, cap.B, cap.r + 0.02, i.rig);
      if (!part) continue;
      const dx = i.x - me.pos.x, dz = i.z - me.pos.z, d = Math.hypot(dx, dz) || 1;
      this.toHost({ a: 'hit', id: i.id, dmg: Math.round(def.cut * (PART_MUL[part] || 1)), x: +me.pos.x.toFixed(2), z: +me.pos.z.toFixed(2), part, knock: 0, len: 0, ix: +(dx / d).toFixed(2), iz: +(dz / d).toFixed(2), mat: 'metal', saw: 1 });
      me.sawCutT = 0.3;
      if (!this.isHost) flashRig(i.rig);
    }
    const h = this.world.windowHit(cap.A, cap.B, cap.r);
    if (h) {
      const c = this.world.windowPartCenter(h.w, h.p), dx = c.x - me.pos.x, dz = c.z - me.pos.z, d = Math.hypot(dx, dz) || 1;
      this.toHost({ a: 'whit', w: h.w, p: h.p, t: 'chainsaw', dx: +(dx / d).toFixed(2), dz: +(dz / d).toFixed(2) });
      me.sawCutT = 0.3;
    }
  }

  /** Engine noise for every running chainsaw: yours, other players', the Neighbor's, thrown or lying on the floor. */
  updateSawSounds(dt) {
    const me = this.me, here = me.pos, src = new Map();
    const add = (key, x, y, z, rev) => src.set(key, { d: Math.hypot(x - here.x, y - here.y, z - here.z), rev });
    me.sawCutT = Math.max(0, (me.sawCutT || 0) - dt);
    if (me.sawOn && !(me.sawWarm > 0) && !me.dead) add('me', here.x, here.y, here.z, me.sawCutT > 0 ? 1 : 0);
    for (const r of this.remotes.values()) if (r.sawOn && r.heldWanted === 'chainsaw' && !r.dead) add('r' + r.id, r.x, r.y, r.z, 0.2);
    for (const i of this.intruders.values()) if (i.alive && i.lit && i.heldItem === 'chainsaw') add('n' + i.id, i.x, i.y, i.z, 0.5);
    for (const it of this.items.values()) if (it.type === 'chainsaw' && it.lit) add('i' + it.id, it.x, it.y, it.z, 0.1);
    for (const g of this.grenades.values()) if (g.item === 'chainsaw' && g.lit) add('g' + g.id, g.x, g.y, g.z, 0.6);
    this.saws = this.saws || new Map();
    for (const [k, e] of this.saws) if (!src.has(k)) { e.stop(); this.saws.delete(k); }
    for (const [k, v] of src) {
      if (v.d > 30) { const e = this.saws.get(k); if (e) { e.stop(); this.saws.delete(k); } continue; }
      let e = this.saws.get(k);
      if (!e) { e = sawEngine(); if (!e) continue; this.saws.set(k, e); }
      e.update(v.d, v.rev);
    }
    // a running saw on the floor shudders; every running chain spins round its bar
    for (const it of this.items.values()) if (it.type === 'chainsaw' && it.lit) { it.mesh.position.set(it.x + (Math.random() - 0.5) * 0.01, it.y + Math.random() * 0.008, it.z + (Math.random() - 0.5) * 0.01); spinSawChain(it.mesh, dt); }
    if (me.sawOn && !(me.sawWarm > 0) && me.rig.held && this.heldType() === 'chainsaw') spinSawChain(me.rig.held, dt);
    for (const r of this.remotes.values()) if (r.sawOn && r.rig.held && r.heldWanted === 'chainsaw') spinSawChain(r.rig.held, dt);
    for (const i of this.intruders.values()) if (i.lit && i.heldItem === 'chainsaw' && i.rig.held) spinSawChain(i.rig.held, dt);
    for (const g of this.grenades.values()) if (g.item === 'chainsaw' && g.lit) spinSawChain(g.mesh, dt);
  }

  /** Check the local player's swing against intruder limbs every frame of the strike window. */
  updateSwing() {
    const me = this.me, sw = me.swing;
    if (!sw) return;
    const a = me.rig.anim;
    if (me.dead || a.action !== sw.action) { me.swing = null; return; }
    const [w0, w1] = STRIKE[sw.action];
    if (a.actionP < w0) return;
    if (a.actionP > w1) { me.swing = null; return; }
    const cap = this.weaponCapsule(me.rig, sw.type ? sw.def : null);
    for (const i of this.intruders.values()) {
      if (!i.alive || sw.hits.has(i.id)) continue;
      if (Math.hypot(i.x - me.pos.x, i.z - me.pos.z) > 3.5) continue;
      let part = capsuleHitsRig(cap.A, cap.B, cap.r, i.rig);
      // sweep: the tip's path since last frame also counts (fast swings)
      if (!part && sw.prevB) part = capsuleHitsRig(sw.prevB, cap.B, cap.r, i.rig);
      if (!part) continue;
      sw.hits.add(i.id);
      const dmg = Math.round(sw.def.dmg * (PART_MUL[part] || 1));
      const dx = i.x - me.pos.x, dz = i.z - me.pos.z, d = Math.hypot(dx, dz) || 1;
      this.toHost({ a: 'hit', id: i.id, dmg, x: +me.pos.x.toFixed(2), z: +me.pos.z.toFixed(2), part, knock: sw.def.knock || 0, len: sw.def.hit ? sw.def.hit.len : 0, ix: +(dx / d).toFixed(2), iz: +(dz / d).toFixed(2), mat: sw.def.mat || 'fist' });
      sfx.impact(sw.def.mat || 'fist', 0, part);
      if (!this.isHost) flashRig(i.rig);
      this.shake = Math.max(this.shake, 0.18);
    }
    // hard tools (metal or hard wood) break window glass and chop off the frame posts: one part per swing
    if (sw.type && !sw.winHit && BREAKS_WINDOWS.has(sw.def.mat)) {
      const h = this.world.windowHit(cap.A, cap.B, cap.r, sw.prevB);
      if (h) {
        sw.winHit = true;
        const c = this.world.windowPartCenter(h.w, h.p);
        const dx = c.x - me.pos.x, dz = c.z - me.pos.z, d = Math.hypot(dx, dz) || 1;
        // boards only give way to a hammer, axe, chainsaw or machete; anything else just thuds off them
        if (h.part.kind !== 'board' || BREAKS_BOARDS.has(sw.type)) this.toHost({ a: 'whit', w: h.w, p: h.p, t: sw.type, dx: +(dx / d).toFixed(2), dz: +(dz / d).toFixed(2) });
        if (h.part.kind !== 'glass') sfx.impact('wood', 0);
        this.shake = Math.max(this.shake, 0.12);
      }
    }
    sw.prevA = cap.A; sw.prevB = cap.B;
  }

  /** Over the sill and down the other side: up to the sill, through the opening, then drop to the floor. */
  updateClimb(dt) {
    const me = this.me, c = me.climb;
    c.t = Math.min(1, c.t + dt / c.dur);
    const t = c.t;
    const ease = (x) => x * x * (3 - 2 * x);
    let x, z, y;
    if (t < 0.5) { // step up onto the sill, at the opening
      const k = ease(t / 0.5);
      x = c.from.x + (c.mid.x - c.from.x) * k; z = c.from.z + (c.mid.z - c.from.z) * k;
      y = c.from.y + (c.sill + 0.05 - c.from.y) * Math.sin(k * Math.PI / 2);
    } else { // over and down
      const k = ease((t - 0.5) / 0.5);
      x = c.mid.x + (c.to.x - c.mid.x) * k; z = c.mid.z + (c.to.z - c.mid.z) * k;
      y = c.sill + 0.05 + (c.to.y - c.sill - 0.05) * k * k;
    }
    me.pos.set(x, y, z);
    me.vx = me.vz = me.vy = 0;
    me.speed = 0;
    me.bodyYaw = angDamp(me.bodyYaw, Math.atan2(c.to.x - c.from.x, c.to.z - c.from.z), 10, dt);
    if (t >= 1) {
      me.climb = null;
      me.crouch = c.crouch || this.world.headBlocked(me.pos.x, me.pos.z, 0.3, me.pos.y);
      this.hud.setCrouch(me.crouch);
      me.grounded = true;
      sfx.land();
    }
  }

  playerRig(id) {
    if (id === this.myId) return this.me.rig;
    return this.remotes.get(id)?.rig || null;
  }

  camDir(out) {
    const me = this.me;
    const cp = Math.cos(me.pitch);
    return out.set(Math.sin(me.yaw) * cp, -Math.sin(me.pitch), Math.cos(me.yaw) * cp);
  }

  updateMe(dt, inp) {
    const me = this.me, w = this.world, s = this.settings;
    // look
    const sens = s.sens || 1;
    me.yaw -= inp.lookX * 0.0058 * sens;
    me.pitch += inp.lookY * 0.0048 * sens * (s.invert ? -1 : 1);
    me.pitch = clamp(me.pitch, -1.15, 1.3);
    if (inp.zoom) {
      me.camDist = clamp(me.camDist + inp.zoom, 0, 7);
      if (me.camDist < 0.75) me.camDist = inp.zoom < 0 ? 0 : 0.75;
    }
    me.cd -= dt;
    me.interactCd -= dt;
    if (me.pending) { me.pending.t -= dt; if (me.pending.t <= 0) this.resolvePending(); }

    if (me.dead) {
      me.speed = 0;
      if (me.gameOver) return;
      me.deadT -= dt;
      if (me.deadT > 0) return;
      const alone = this.connectedPlayers().length === 1;
      if (alone) {
        // nobody left to watch: game over, restart from the menu
        me.gameOver = true; me.spec = false;
        this.hud.showDead(false);
        this.hud.showSpectate(false);
        this.hud.showGameOver(true, this.deathText || '');
        return;
      }
      if (!me.spec) {
        me.spec = true;
        me.specPos.copy(this.camera.position);
        this.hud.showDead(false);
        this.hud.showSpectate(true);
        this.sendHeartbeat();
      }
      // free flying spectator camera
      const d = this.camDir(_v);
      const sx = -Math.cos(me.yaw), sz = Math.sin(me.yaw);
      const sp = 7;
      me.specPos.x += (d.x * -inp.my + sx * inp.mx) * sp * dt;
      me.specPos.y += d.y * -inp.my * sp * dt + ((inp.jumpHeld ? 1 : 0) - (inp.attack ? 1 : 0)) * sp * 0.7 * dt;
      me.specPos.z += (d.z * -inp.my + sz * inp.mx) * sp * dt;
      me.specPos.x = clamp(me.specPos.x, -45, 45);
      me.specPos.y = clamp(me.specPos.y, 0.4, 30);
      me.specPos.z = clamp(me.specPos.z, -45, 25);
      return;
    }

    // climbing through a broken window
    if (me.climb) { this.updateClimb(dt); return; }
    // press Jump at a window gap, or hold it while jumping up to one (an upstairs window from the stairs)
    if ((inp.jump && me.grounded) || (!me.grounded && inp.jumpHeld)) {
      const c = this.world.climbTarget(me.pos, this.camDir(_v));
      if (c) {
        me.climb = { t: 0, dur: 1.0, from: { x: me.pos.x, y: me.pos.y, z: me.pos.z }, ...c, crouch: me.crouch };
        me.crouch = true; me.vx = me.vz = me.vy = 0;
        sfx.jump();
        return;
      }
    }

    // movement
    const fx = Math.sin(me.yaw), fz = Math.cos(me.yaw);
    const rx = -fz, rz = fx;
    const mx = inp.mx, my = inp.my;
    const mag = Math.min(1, Math.hypot(mx, my));
    let dx = fx * -my + rx * mx, dz = fz * -my + rz * mx;
    const dl = Math.hypot(dx, dz);
    if (dl > 1e-4) { dx /= dl; dz /= dl; }
    // crouch toggle (can't stand up under something low)
    if (inp.crouchToggle) {
      if (me.crouch && w.headBlocked(me.pos.x, me.pos.z, 0.3, me.pos.y)) this.hud.toast('No room to stand up here', '', 1200);
      else me.crouch = !me.crouch;
      this.hud.setCrouch(me.crouch);
    }
    // walk with a light push, run when the joystick is pushed all the way (any direction); crouch-walk is slow
    let speed = mag >= 0.85 ? 5.2 : mag < 0.05 ? 0 : 1.6 + 1.4 * (mag / 0.85);
    if (me.crouch) speed = Math.min(speed, mag < 0.05 ? 0 : 1.2 + 0.9 * mag);
    me.vx = damp(me.vx, dx * speed, me.grounded ? 12 : 3, dt);
    me.vz = damp(me.vz, dz * speed, me.grounded ? 12 : 3, dt);
    const prev = { x: me.pos.x, z: me.pos.z };
    const p = { x: me.pos.x, z: me.pos.z };
    const parts = this.bodyParts();
    w.moveBody(p, me.pos.y, me.vx * dt, me.vz * dt, parts);
    // furniture: walk into it to push it (lighter pieces move more), duck under things that are high enough
    const pH = me.crouch ? 1.0 : 1.7;
    w.furniture.forEach((f, idx) => {
      if (f.state === 'flying' && Math.hypot(f.vx, f.vy, f.vz) > 3.5) return;
      const sh = furnShape(f);
      const top = f.y + sh.height;
      if (me.pos.y >= top - 0.36 || f.y >= me.pos.y + pH) return;
      const ox = p.x - f.x, oz = p.z - f.z, d = Math.hypot(ox, oz), min = sh.rad + 0.22;
      if (d >= min || d < 1e-4) return;
      const ov = min - d;
      const give = clamp(4.2 / f.mass, 0.35, 0.9); // how much the furniture moves vs. you
      const fdx = (-ox / d) * ov * give, fdz = (-oz / d) * ov * give;
      p.x += (ox / d) * ov * (1 - give); p.z += (oz / d) * ov * (1 - give);
      if (this.isHost) this.hostPushFurniture(f, fdx, fdz);
      else {
        f.x += fdx; f.z += fdz; f.tx = f.x; f.tz = f.z; // predict locally
        this.pushAcc = this.pushAcc || new Map();
        const a = this.pushAcc.get(idx) || { dx: 0, dz: 0 };
        a.dx += fdx; a.dz += fdz;
        this.pushAcc.set(idx, a);
      }
    });
    if (this.pushAcc && this.pushAcc.size && (this.pushT = (this.pushT || 0) - dt) <= 0) {
      this.pushT = 0.08;
      for (const [i, a] of this.pushAcc) this.toHost({ a: 'push', i, dx: +a.dx.toFixed(3), dz: +a.dz.toFixed(3) });
      this.pushAcc.clear();
    }
    for (const i of this.intruders.values()) {
      if (!i.alive || (i.rig.rag && i.rig.rag.active) || Math.abs(i.y - me.pos.y) > 1.4) continue;
      const ox = p.x - i.x, oz = p.z - i.z, d = Math.hypot(ox, oz), min = 0.58;
      if (d < min && d > 1e-4) { p.x += (ox / d) * (min - d) * 0.7; p.z += (oz / d) * (min - d) * 0.7; }
    }
    // ragdolled bodies (knocked down or dead) are solid: you bump into them and nudge them
    const bodies = [...this.intruders.values()].map((i) => i.rig).concat([...this.remotes.values()].map((r) => r.rig));
    for (const rig of bodies) {
      const rg = rig.rag;
      if (!rg || !rg.active) continue;
      for (const j of [0, 1, 2, 4, 7, 10, 13]) {
        const v = rg.p[j];
        if (v.y < me.pos.y - 0.1 || v.y > me.pos.y + pH) continue;
        const ox = p.x - v.x, oz = p.z - v.z, d = Math.hypot(ox, oz), min = 0.3 + (j === 0 || j === 1 ? 0.16 : 0.1);
        if (d >= min || d < 1e-4) continue;
        const ov = min - d;
        p.x += (ox / d) * ov * 0.6; p.z += (oz / d) * ov * 0.6;
        v.x -= (ox / d) * ov * 0.4; v.z -= (oz / d) * ov * 0.4; // the body gets shoved a little
        rg.sleep = false; rg.still = 0;
      }
    }
    w.resolveBody(p, me.pos.y, parts);
    me.pos.x = p.x; me.pos.z = p.z;
    // vertical
    let ground = w.groundAt(me.pos.x, me.pos.z, 0.3, me.pos.y);
    for (const f of w.furniture) {
      if (f.state !== 'rest') continue;
      const sh = furnShape(f);
      if (Math.hypot(me.pos.x - f.x, me.pos.z - f.z) < sh.rad && me.pos.y >= f.y + sh.height - 0.36) ground = Math.max(ground, f.y + sh.height);
    }
    if (inp.jump && me.grounded) { me.vy = me.crouch ? 6.0 : 7.6; me.grounded = false; sfx.jump(); }
    me.vy -= GRAV * dt;
    me.pos.y += me.vy * dt;
    if (me.pos.y <= ground) {
      me.pos.y = ground;
      if (me.vy < -5) sfx.land();
      if (me.vy < 0) me.vy = 0;
      me.grounded = true;
    } else if (me.pos.y > ground + 0.05) me.grounded = false;
    me.speed = Math.hypot(me.pos.x - prev.x, me.pos.z - prev.z) / Math.max(dt, 1e-4);
    // facing
    const fp = me.camDist < 0.75;
    if (fp) me.bodyYaw = angDamp(me.bodyYaw, me.yaw, 30, dt);
    else if (mag > 0.1) me.bodyYaw = angDamp(me.bodyYaw, Math.atan2(dx, dz), 12, dt);
    // footsteps
    if (me.grounded && me.speed > 1) {
      me.stepT -= dt * me.speed;
      if (me.stepT <= 0) { me.stepT = 1.6; sfx.step(this.world.surfaceAt(me.pos.x, me.pos.z, me.pos.y)); }
    }
    // attack
    if ((inp.attackPressed || inp.attack) && !this.hud.inventoryOpen) this.tryAttack();
    if (inp.throwPressed && !this.hud.inventoryOpen) this.throwHeld();
    // a primed grenade: goes off in your hand if you hold it too long, or drops if you put it away
    if (me.primed) {
      me.primed.t -= dt;
      const still = me.sel === me.primed.slot && me.inv[me.sel]?.type === 'grenade';
      if (me.primed.t <= 0 || !still) {
        const fuse = Math.max(0, me.primed.t);
        const slot = me.primed.slot;
        me.primed = null;
        if (me.inv[slot]?.type === 'grenade') this.consumeSlot(slot);
        const hx = me.pos.x + Math.sin(me.bodyYaw) * 0.3, hz = me.pos.z + Math.cos(me.bodyYaw) * 0.3;
        this.toHost({ a: 'gren', x: +hx.toFixed(2), y: +(me.pos.y + 1.1).toFixed(2), z: +hz.toFixed(2), vx: 0, vy: 0, vz: 0, fuse });
        if (fuse <= 0) this.hud.toast('You held the grenade too long!', 'bad', 1500);
      }
    }
  }

  sendHeartbeat() {
    if (!this.online || !this.net) return;
    this.hbT = 1;
    this.net.relay('all', { e: 'hb', d: this.me.dead ? 1 : 0, sp: this.me.spec ? 1 : 0 });
  }

  // =====================================================================
  // interaction prompt
  findInteraction() {
    const me = this.me, w = this.world;
    if (me.dead || me.spec || this.hud.inventoryOpen) return null;
    const cands = [];
    const dir = this.camDir(_v2);
    const score = (x, y, z, d) => {
      const dx = x - me.pos.x, dz = z - me.pos.z;
      const l = Math.hypot(dx, dz) || 1;
      const dot = (dx * dir.x + dz * dir.z) / l;
      return d - dot * 0.6;
    };
    for (const it of this.items.values()) {
      if (it.container && !w.isContainerOpen(it.container)) continue;
      const d = Math.hypot(it.x - me.pos.x, it.z - me.pos.z);
      if (d > 1.9 || Math.abs(it.y - me.pos.y) > 1.7) continue;
      if (w.losBlocked(me.pos.x, me.pos.z, it.x, it.z, 0.95, me.pos.y, it.x, it.z)) continue;
      const def = ITEMS[it.type];
      cands.push({ s: score(it.x, it.y, it.z, d), t: { item: it, name: def.name + (it.count > 1 ? ` x${it.count}` : ''), action: 'Pick up', size: def.size, pos: [it.x, it.y + (it.mesh.userData.height || 0.1) * 0.5 + 0.12, it.z] } });
    }
    for (const it of w.inter.values()) {
      if (it.kind === 'door' || it.kind === 'lock') continue; // doors and door locks: just tap them
      const d = Math.hypot(it.pos.x - me.pos.x, it.pos.z - me.pos.z);
      const range = it.kind === 'door' ? 1.7 : 1.45;
      if (d > range || Math.abs(it.pos.y - (me.pos.y + 1)) > 1.6) continue;
      if (it.kind !== 'door' && w.losBlocked(me.pos.x, me.pos.z, it.pos.x, it.pos.z, 0.95, me.pos.y)) continue;
      cands.push({ s: score(it.pos.x, it.pos.y, it.pos.z, d) + (it.kind === 'door' ? 0.25 : 0), t: { inter: it, name: it.name, action: w.interLabel(it), size: it.size, pos: [it.pos.x, it.pos.y, it.pos.z] } });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => a.s - b.s);
    return cands[0].t;
  }

  /** Tap on the screen: open/close the door under your finger (anywhere on the door), or flip a door lock. */
  tapWorld(sx, sy) {
    const me = this.me;
    if (!this.running || me.dead || me.spec) return;
    const ndc = new THREE.Vector2((sx / window.innerWidth) * 2 - 1, -(sy / window.innerHeight) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    this.ray.far = 12;
    // locks first: they sit on the door, so a tap on one would otherwise count as the door
    const targets = [...this.world.inter.values()].filter((it) => it.kind === 'lock').concat([...this.world.inter.values()].filter((it) => it.kind === 'door'));
    const hits = this.ray.intersectObjects(targets.map((d) => d.kind === 'lock' ? d.hit : d.pivot), true);
    if (!hits.length) return;
    const door = targets.find((d) => { const root = d.kind === 'lock' ? d.hit : d.pivot; let o = hits[0].object; while (o) { if (o === root) return true; o = o.parent; } return false; });
    if (!door) return;
    if (door.kind === 'lock') {
      // the lock is on the inside: you have to be next to it, on its side of the wall
      const far = Math.hypot(door.pos.x - me.pos.x, door.pos.z - me.pos.z) > 2.2 || Math.abs(door.pos.y - (me.pos.y + 1.05)) > 1.4;
      if (far || this.world.losBlocked(me.pos.x, me.pos.z, door.pos.x, door.pos.z, 0.95, me.pos.y)) { if (far) this.hud.toast('Get closer to the lock', '', 1000); return; }
      this.toHost({ a: 'toggle', id: door.id });
      return;
    }
    // you have to be near the door (and on the same floor)
    const sg = door.seg;
    const cx = sg ? (sg.ax + sg.bx) / 2 : door.pos.x, cz = sg ? (sg.az + sg.bz) / 2 : door.pos.z;
    if (Math.hypot(cx - me.pos.x, cz - me.pos.z) > 2.6 || Math.abs(door.pos.y - (me.pos.y + 1.15)) > 1.6) {
      this.hud.toast('Get closer to the door', '', 1000);
      return;
    }
    this.toHost({ a: 'toggle', id: door.id });
  }

  /** Keyboard (desktop): toggle the nearest door in front of you. */
  nearestDoor() {
    const me = this.me, dir = this.camDir(_v2);
    let best = null, bd = 2.2;
    for (const it of this.world.inter.values()) {
      if (it.kind !== 'door' && it.kind !== 'lock') continue;
      const d = Math.hypot(it.pos.x - me.pos.x, it.pos.z - me.pos.z);
      if (d > bd || Math.abs(it.pos.y - (me.pos.y + 1.15)) > 1.6) continue;
      if (it.kind === 'lock' && this.world.losBlocked(me.pos.x, me.pos.z, it.pos.x, it.pos.z, 0.95, me.pos.y)) continue;
      const dot = ((it.pos.x - me.pos.x) * dir.x + (it.pos.z - me.pos.z) * dir.z) / (d || 1);
      if (dot < 0.2) continue;
      bd = d; best = it;
    }
    return best;
  }

  interact(t) {
    const me = this.me;
    if (me.dead || me.interactCd > 0) return;
    me.interactCd = 0.25;
    if (t.item) {
      if (!this.items.has(t.item.id)) return;
      if (!this.canAdd(t.item.type)) { this.hud.toast('Your inventory is full!', 'bad'); sfx.error(); return; }
      this.toHost({ a: 'pickup', id: t.item.id });
      this.hud.hidePrompt();
    } else if (t.inter) {
      this.toHost({ a: 'toggle', id: t.inter.id });
    }
  }

  // =====================================================================
  // grenades + explosions
  spawnGrenade(e) {
    if (this.grenades.has(e.id)) return;
    const type = e.it || 'grenade';
    const mesh = makeItemMesh(type);
    this.scene.add(mesh);
    const isItem = !!e.it;
    const g = { id: e.id, x: e.x, y: e.y, z: e.z, vx: e.vx, vy: e.vy, vz: e.vz, fuse: isItem ? null : (e.fuse ?? 2.4), mesh, rot: 0, owner: e.owner, item: isItem ? type : null, lit: !!e.lit, rest: 0, hit: false };
    mesh.position.set(g.x, g.y, g.z);
    this.grenades.set(e.id, g);
  }
  stepGrenade(g, dt) {
    const w = this.world;
    g.fuse -= dt;
    const steps = 3, h = dt / steps;
    for (let s = 0; s < steps; s++) {
      g.vy -= 14 * h;
      const p = { x: g.x + g.vx * h, z: g.z + g.vz * h };
      // a heavy or metal object (or a grenade) flying into a window breaks the glass or post it hits
      if (this.isHost && Math.hypot(g.vx, g.vy, g.vz) > 4) {
        const def = g.item ? ITEMS[g.item] : null;
        const hard = !g.item || (def && (def.kind === 'throw' || BREAKS_WINDOWS.has(def.mat) || ['medkit', 'flashlight'].includes(g.item)));
        if (hard) {
          const hw = w.windowHit(_v.set(g.x, g.y, g.z), _v3.set(p.x, g.y + g.vy * h, p.z), 0.08);
          if (hw) {
            const l = Math.hypot(g.vx, g.vz) || 1;
            this.hostHitWindow(hw.w, hw.p, g.item || 'grenade', g.vx / l, g.vz / l, null);
            g.vx *= 0.75; g.vz *= 0.75;
          }
        }
      }
      for (const r of w.near(p.x - 0.4, p.z - 0.4, p.x + 0.4, p.z + 0.4)) {
        if (!r.active || r.h <= g.y || r.y0 > g.y + 0.1) continue;
        if (r.wall && w.windowOpenAt(p.x, p.z, g.y)) continue; // flies on through the hole
        const push = circleRect(p.x, p.z, 0.07, r);
        if (push) {
          p.x += push[0]; p.z += push[1];
          const len = Math.hypot(push[0], push[1]) || 1;
          const nx = push[0] / len, nz = push[1] / len;
          const vn = g.vx * nx + g.vz * nz;
          if (vn < 0) { g.vx -= 1.45 * vn * nx; g.vz -= 1.45 * vn * nz; if (Math.abs(vn) > 2) sfx.bounce(); }
        }
      }
      g.x = p.x; g.z = p.z;
      g.y += g.vy * h;
      const ceil = w.ceilAt(g.x, g.z, g.y);
      if (g.y > ceil - 0.1) { g.y = ceil - 0.1; g.vy = -Math.abs(g.vy) * 0.4; }
      const ground = w.groundAt(g.x, g.z, 0.07, g.y + 0.05);
      if (g.y <= ground) {
        g.y = ground;
        if (g.vy < -1.5) { g.vy = -g.vy * 0.35; sfx.bounce(); } else g.vy = 0;
        g.vx *= 0.82; g.vz *= 0.82;
      }
    }
    const sp = Math.hypot(g.vx, g.vz);
    g.rot += sp * dt * 3;
    g.mesh.position.set(g.x, g.y, g.z);
    g.mesh.rotation.set(g.rot, g.rot * 0.3, 0);
    if (g.item) {
      // thrown object: hurts an intruder it hits, then lands and becomes a normal item again
      const spd = Math.hypot(g.vx, g.vy, g.vz);
      if (this.isHost && !g.hit && spd > 3.5 && this.intruders.has(g.owner)) {
        // a weapon the Neighbor threw: it hurts players
        const def = ITEMS[g.item];
        for (const pl of this.aiPlayers()) {
          if (Math.hypot(pl.x - g.x, pl.z - g.z) > 1.5) continue;
          const rig = this.playerRig(pl.id);
          const part = rig && sphereHitsRig(_v.set(g.x, g.y, g.z), def.hit ? 0.12 : 0.09, rig);
          if (!part) continue;
          const dmg = Math.round((def.motor && !g.lit ? 30 : def.kind === 'melee' ? def.dmg * 0.85 : 12) * (part === 'head' ? 1.4 : 1));
          this.hostDamagePlayer(pl.id, dmg, g.x, g.z, 'neighbor');
          this.hostFx('imp_' + (def.mat || 'fist'), pl.x, pl.z);
          g.hit = true;
          g.vx *= -0.25; g.vz *= -0.25;
          break;
        }
      } else if (this.isHost && !g.hit && spd > 3.5) {
        const def = ITEMS[g.item];
        for (const i of this.intruders.values()) {
          if (!i.alive || Math.hypot(i.x - g.x, i.z - g.z) > 1.5) continue;
          const part = sphereHitsRig(_v.set(g.x, g.y, g.z), def.hit ? 0.12 : 0.09, i.rig);
          if (!part) continue;
          const base = def.motor && !g.lit ? 30 : def.kind === 'melee' ? def.dmg * 0.85 : def.kind === 'throw' ? 15 : 10;
          const dmg = Math.round(base * (part === 'head' ? 1.4 : 1));
          const dl = Math.hypot(g.vx, g.vz) || 1;
          i.damage(dmg, g.owner, g.x - g.vx / dl, g.z - g.vz / dl, { ix: g.vx / dl, iz: g.vz / dl, part, knock: def.knock || 0.1 });
          this.hostFx('imp_' + (def.mat || 'fist'), i.x, i.z);
          g.hit = true;
          g.vx *= -0.25; g.vz *= -0.25;
          break;
        }
      }
      const ground = this.world.groundAt(g.x, g.z, 0.07, g.y + 0.05);
      g.rest = spd < 0.4 && g.y <= ground + 0.02 ? g.rest + dt : 0;
      if (this.isHost && g.rest > 0.25) {
        this.bcast({ e: 'boom', id: g.id, land: 1 });
        this.hostSpawnItem(g.item, g.x, ground + 0.02, g.z, { lit: g.lit });
      } else if (!this.isHost && g.rest > 3) { this.scene.remove(g.mesh); disposeTree(g.mesh); this.grenades.delete(g.id); }
      return;
    }
    if (this.isHost && g.fuse <= 0) {
      this.bcast({ e: 'boom', id: g.id, x: +g.x.toFixed(2), y: +g.y.toFixed(2), z: +g.z.toFixed(2), owner: g.owner });
    } else if (!this.isHost && g.fuse < -2) {
      this.scene.remove(g.mesh);
      disposeTree(g.mesh);
      this.grenades.delete(g.id);
    }
  }
  onBoom(e) {
    const g = this.grenades.get(e.id);
    if (g) { this.scene.remove(g.mesh); disposeTree(g.mesh); this.grenades.delete(e.id); }
    if (e.land) return; // a thrown item came to rest (no explosion)
    const w = this.world;
    const R = 5.2;
    this.spawnExplosionFx(e.x, e.y, e.z);
    const me = this.me;
    const d = Math.hypot(me.pos.x - e.x, me.pos.z - e.z, (me.pos.y + 0.9) - e.y);
    sfx.explode(d);
    this.shake = Math.min(1.2, this.shake + Math.max(0, 1.2 - d / 12));
    if (!me.dead && d < R && !w.losBlocked(e.x, e.z, me.pos.x, me.pos.z, 0.6, e.y)) {
      this.applyDamage({ a: Math.round(140 * Math.pow(1 - d / R, 0.7)), x: e.x, z: e.z, s: this.intruders.has(e.owner) ? 'neighbor' : 'grenade' });
    }
    if (this.isHost) {
      for (const i of this.intruders.values()) {
        if (!i.alive) continue;
        const di = Math.hypot(i.x - e.x, i.z - e.z, (i.y + 0.9) - e.y);
        if (di > R || w.losBlocked(e.x, e.z, i.x, i.z, 0.6, e.y)) continue;
        const dmg = 175 * Math.pow(1 - di / R, 0.7);
        const ddx = i.x - e.x, ddz = i.z - e.z, dl = Math.hypot(ddx, ddz) || 1;
        i.damage(dmg, e.owner, e.x, e.z, { ix: ddx / dl, iz: ddz / dl, blast: true, part: 'torso', knock: 1 });
      }
      for (const f of w.furniture) {
        const df = Math.hypot(f.x - e.x, f.z - e.z);
        if (df > R * 0.8 || w.losBlocked(e.x, e.z, f.x, f.z, 0.6, e.y)) continue;
        const k = (1 - df / (R * 0.8)) * 9 / Math.sqrt(f.mass);
        this.launchFurniture(f, f.vx + ((f.x - e.x) / (df || 1)) * k * 2, f.vy + k * 1.4, f.vz + ((f.z - e.z) / (df || 1)) * k * 2, 8);
        f.hit = true;
      }
    }
  }
  spawnExplosionFx(x, y, z) {
    this.world.explosionFlash(x, y, z);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
    ball.position.set(x, y + 0.4, z);
    this.scene.add(ball);
    this.fx.push({ obj: ball, t: 0, dur: 0.45, kind: 'ball' });
    const tex = getSmokeTex();
    for (let i = 0; i < 12; i++) {
      const m = new THREE.SpriteMaterial({ map: tex, color: i < 4 ? '#ff9a40' : '#5a5550', transparent: true, opacity: 0.8, depthWrite: false });
      const s = new THREE.Sprite(m);
      s.position.set(x + rand(-0.4, 0.4), y + rand(0.2, 0.8), z + rand(-0.4, 0.4));
      s.scale.setScalar(rand(0.8, 1.4));
      this.scene.add(s);
      this.fx.push({ obj: s, t: 0, dur: rand(1.2, 2.2), kind: 'smoke', vx: rand(-1.5, 1.5), vy: rand(0.8, 2), vz: rand(-1.5, 1.5), fire: i < 4 });
    }
    const scorch = new THREE.Mesh(new THREE.CircleGeometry(1.1, 20), new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.55, depthWrite: false }));
    scorch.rotation.x = -Math.PI / 2;
    scorch.position.set(x, this.world.groundAt(x, z, 0.1, y + 0.1) + 0.035, z);
    this.scene.add(scorch);
    this.fx.push({ obj: scorch, t: 0, dur: 12, kind: 'scorch' });
  }
  updateFx(dt) {
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      f.t += dt;
      const k = f.t / f.dur;
      if (k >= 1) {
        this.scene.remove(f.obj);
        disposeTree(f.obj);
        this.fx.splice(i, 1);
        continue;
      }
      if (f.kind === 'ball') { f.obj.scale.setScalar(0.3 + k * 3.2); f.obj.material.opacity = 0.95 * (1 - k); }
      else if (f.kind === 'smoke') {
        f.obj.position.x += f.vx * dt; f.obj.position.y += f.vy * dt; f.obj.position.z += f.vz * dt;
        f.vx *= 0.96; f.vz *= 0.96;
        f.obj.scale.setScalar(f.obj.scale.x + dt * (f.fire ? 1.5 : 1.0));
        f.obj.material.opacity = (f.fire ? 0.9 : 0.7) * (1 - k);
      } else if (f.kind === 'scorch') f.obj.material.opacity = 0.55 * Math.min(1, (1 - k) * 3);
      else if (f.kind === 'pin') {
        f.vy -= 12 * dt;
        f.obj.position.x += f.vx * dt; f.obj.position.y += f.vy * dt; f.obj.position.z += f.vz * dt;
        f.obj.rotation.x += dt * 9; f.obj.rotation.z += dt * 6;
        if (f.obj.position.y < f.floor) {
          if (f.vy < -0.6 && f.tinks < 3) { f.tinks++; sfx.tink(f.tinks); } // little metal bounce on the floor
          f.obj.position.y = f.floor; f.vy = -f.vy * 0.3; f.vx *= 0.5; f.vz *= 0.5;
          if (Math.abs(f.vy) < 0.2) { f.vy = 0; f.obj.rotation.x = Math.PI / 2; }
        }
      }
    }
  }

  // =====================================================================
  // main update
  update(dt) {
    if (!this.running) return;
    this.time += dt;
    const inp = this.hud.consumeInput();
    this.updateMe(dt, inp);
    if (this.isHost) this.hostUpdate(dt);
    else {
      for (const i of this.intruders.values()) i.clientUpdate(dt);
      for (const f of this.world.furniture) {
        f.x = damp(f.x, f.tx, 14, dt); f.y = damp(f.y, f.ty, 14, dt); f.z = damp(f.z, f.tz, 14, dt);
      }
      if (!this.gotFull) this.hud.setWave('Joining...', 'Syncing with host');
    }
    for (const g of [...this.grenades.values()]) this.stepGrenade(g, dt);
    // remote players interpolate
    for (const r of this.remotes.values()) {
      const px = r.x, pz = r.z;
      r.x = damp(r.x, r.tx, 14, dt); r.y = damp(r.y, r.ty, 14, dt); r.z = damp(r.z, r.tz, 14, dt);
      r.vx = (r.x - px) / Math.max(dt, 1e-4); r.vz = (r.z - pz) / Math.max(dt, 1e-4);
      r.yaw = angDamp(r.yaw, r.tyaw, 14, dt);
      const stale = this.time - r.lastT > 8;
      r.rig.root.visible = r.init && !stale;
      if (r.dead && !(r.rig.rag && r.rig.rag.active) && r.init) startRagdoll(r.rig, this.world, { x: rand(-2, 2), y: 1, z: rand(-2, 2) }, -1);
      if (!r.dead && r.rig.rag && r.rig.rag.active) stopRagdoll(r.rig);
      if (r.rig.rag && r.rig.rag.active) { updateRagdoll(r.rig, dt); continue; }
      r.rig.root.position.set(r.x, r.y, r.z);
      r.rig.root.rotation.y = r.yaw;
      const a = r.rig.anim;
      a.speed = r.speed || 0; a.dead = r.dead ? 1 : 0;
      a.crouch = damp(a.crouch, r.crouch ? 1 : 0, 10, dt);
      a.pitch = r.pitch || 0;
      a.hold = !!r.heldWanted;
      setHeld(r.rig, r.heldWanted, makeItemMesh);
      animateRig(r.rig, dt);
    }
    // send my state
    if (this.online) {
      this.stateT -= dt;
      if (this.stateT <= 0) {
        this.stateT = STATE_RATE;
        const me = this.me;
        this.net.relay('all', { e: 'p', x: +me.pos.x.toFixed(2), y: +me.pos.y.toFixed(2), z: +me.pos.z.toFixed(2), yaw: +me.bodyYaw.toFixed(2), sp: +me.speed.toFixed(1), hp: Math.round(me.hp), d: me.dead ? 1 : 0, h: this.heldType() || '', fl: me.flashlight ? 1 : 0, sw: me.sawOn ? 1 : 0, s: me.spec ? 1 : 0, cr: me.crouch ? 1 : 0, pt: +me.pitch.toFixed(2) });
      }
      this.hbT -= dt;
      if (this.hbT <= 0) this.sendHeartbeat();
    }
    this.world.npcLight.intensity = 0;
    for (const i of this.intruders.values()) i.renderUpdate(dt);
    // furniture visuals
    for (const f of this.world.furniture) {
      f.mesh.rotation.set(f.rx, f.ry, f.rz);
      f.mesh.position.set(f.x, f.y + furnShape(f).lift, f.z);
    }
    for (const it of this.items.values()) it.mesh.visible = !it.container || this.world.isContainerOpen(it.container);
    this.renderMe(dt);
    this.updateSwing();
    this.updateSaw(dt);
    this.updateSawSounds(dt);
    this.updateFx(dt);
    this.updateCamera(dt);
    // indoors the sky light is blocked by the roof: dim ambient so rooms with the lights off are dark
    const cp = this.camera.position;
    const inside = this.world.isInside(cp.x, cp.z) && cp.y < HOUSE.top;
    this.world.hemi.intensity = damp(this.world.hemi.intensity, inside ? this.world.hemiIn : this.world.hemiOut, 4, dt);
    setAmbience(this.world.timeOfDay || 'sunset', inside);
    this.applyCulling();
    this.updateDropLight();
    this.updateHUD(dt);
  }

  renderMe(dt) {
    const me = this.me, rig = me.rig;
    if (rig.rag && rig.rag.active) {
      updateRagdoll(rig, dt);
      const p = rig.rag.p[0];
      me.pos.set(p.x, Math.max(0, p.y - 0.9), p.z); // camera follows the body
      this.world.spot.intensity = 0;
      setFirstPerson(rig, false);
      return;
    }
    rig.root.position.copy(me.pos);
    rig.root.rotation.y = me.bodyYaw;
    const a = rig.anim;
    a.speed = me.speed;
    a.airborne = !me.grounded && me.vy > -8 && !me.dead && me.pos.y > 0.25;
    a.dead = me.dead ? 1 : 0;
    a.pitch = me.pitch;
    const held = this.heldType();
    a.hold = !!held;
    me.crouchAmt = damp(me.crouchAmt, me.crouch ? 1 : 0, 10, dt);
    a.crouch = me.crouchAmt;
    setHeld(rig, held, makeItemMesh);
    // a pulled pin: the ring is gone from the grenade in your hand
    if (held === 'grenade' && rig.held) { const ring = rig.held.getObjectByName('pinRing'); if (ring) ring.visible = !me.primed; }
    setFirstPerson(rig, !!this.fpView && !me.dead);
    animateRig(rig, dt);
    this.aimStrike(rig);
    if (held === 'chainsaw' && rig.held && !me.dead) this.aimSaw(rig);
    // flashlight
    const spot = this.world.spot;
    if (me.flashlight && held === 'flashlight' && !me.dead) {
      spot.intensity = 45;
      spot.position.copy(this.camera.position);
      if (me.camDist >= 0.75) { rig.handR.getWorldPosition(spot.position); }
      const d = this.camDir(_v);
      spot.target.position.set(spot.position.x + d.x * 10, spot.position.y + d.y * 10, spot.position.z + d.z * 10);
    } else spot.intensity = 0;
  }

  /**
   * A held chainsaw points where you look: the upper body turns and tips so the bar lines up with the
   * middle of the screen (first or third person), and follows as you look around.
   */
  aimSaw(rig) {
    // only the arms move (the body stays as it is): the right arm points the bar at the screen center, then the
    // left arm follows so its hand stays on the front handle
    const cam = this.camera, dir = this.camDir(_v4), me = this.me;
    const reach = (this.fpView ? 0 : me.camCur || me.camDist || 0) + 12; // a point well out in the middle of the view
    const T = new THREE.Vector3(cam.position.x + dir.x * reach, cam.position.y + dir.y * reach, cam.position.z + dir.z * reach);
    const RS = rig.arms[1].shoulder, LS = rig.arms[0].shoulder, LE = rig.arms[0].elbow;
    const A = new THREE.Vector3(), B = new THREE.Vector3(), H = new THREE.Vector3(), G = new THREE.Vector3();
    const barErr = () => {
      rig.root.updateMatrixWorld(true);
      rig.held.localToWorld(A.set(0, 0.3, 0)); rig.held.localToWorld(B.set(0, 0.86, 0));
      const cur = B.sub(A).normalize(), want = G.copy(T).sub(A).normalize();
      return 1 - cur.dot(want);
    };
    const handErr = () => {
      rig.root.updateMatrixWorld(true);
      rig.held.localToWorld(G.set(0.09, 0.2, 0.05));
      return rig.handL.getWorldPosition(H).distanceTo(G);
    };
    // small numeric steps: keep whichever nudge of each joint brings the bar (then the hand) closer
    const tune = (props, err, iters, step) => {
      let e = err();
      for (let it = 0; it < iters; it++) {
        for (const [o, k, lo, hi] of props) {
          for (const sgn of [1, -1]) {
            const old = o.rotation[k];
            o.rotation[k] = clamp(old + sgn * step, lo, hi);
            const e2 = err();
            if (e2 < e) { e = e2; break; }
            o.rotation[k] = old;
          }
        }
        step *= 0.6;
      }
    };
    tune([[RS, 'x', -2.6, 0.3], [RS, 'y', -1.0, 1.0], [RS, 'z', -0.6, 1.4]], barErr, 6, 0.25);
    const leftJoints = [[LS, 'x', -2.8, 0.4], [LS, 'z', -1.6, 1.0], [LS, 'y', -1.2, 1.2], [LE, 'x', -2.4, 0]];
    tune(leftJoints, handErr, 12, 0.35);
    // if the hand didn't make it (stuck in an awkward pose), try again from the standard grip and keep the better
    if (handErr() > 0.08) {
      const keep = [LS.rotation.x, LS.rotation.y, LS.rotation.z, LE.rotation.x], kErr = handErr();
      LS.rotation.set(-1.3, 0, 0.05); LE.rotation.x = -0.25;
      tune(leftJoints, handErr, 12, 0.35);
      if (handErr() > kErr) { LS.rotation.set(keep[0], keep[1], keep[2]); LE.rotation.x = keep[3]; }
    }
    rig.root.updateMatrixWorld(true);
  }

  /**
   * During the strike, point the right arm (and weapon) at the center of the screen at full reach:
   * the punch goes straight to it, a swing sweeps across and passes right through it.
   */
  aimStrike(rig) {
    const a = rig.anim, me = this.me;
    if (!a.action || (a.action !== 'swing' && a.action !== 'punch') || me.dead) return;
    const p = a.actionP;
    const punch = a.action === 'punch';
    const [p0, p1, pk] = punch ? [0.08, 0.75, 0.38] : [0.22, 0.78, 0.48];
    if (p < p0 || p > p1) return;
    const w = p < pk ? (p - p0) / (pk - p0) : 1 - (p - pk) / (p1 - pk);
    const weight = Math.min(1, (w * w * (3 - 2 * w)) * 1.4);
    const sh = rig.arms[1].shoulder;
    rig.root.updateMatrixWorld(true);
    const shW = sh.getWorldPosition(_v3);
    // the point at the center of the screen, about an arm + weapon length past the shoulder
    const def = this.heldType() ? ITEMS[this.heldType()] : FIST;
    const reach = 0.6 + (def.hit ? def.hit.len * 0.75 : 0.12);
    const dir = this.camDir(_v4);
    // don't aim behind the body (the body no longer turns when you attack)
    const fy = rig.root.rotation.y;
    let yaw = Math.atan2(dir.x, dir.z), dy = Math.atan2(Math.sin(yaw - fy), Math.cos(yaw - fy));
    dy = clamp(dy, -1.1, 1.1);
    // swing: sweep from right to left through the center
    if (!punch) dy += -0.75 + 1.3 * ((p - p0) / (p1 - p0));
    yaw = fy + dy;
    // the screen center is on your eye line: aim at the point on that line about one reach in front of you
    const eye = rig.head.localToWorld(new THREE.Vector3(0, 0.125, 0.07));
    const hz = Math.sqrt(Math.max(0, 1 - dir.y * dir.y));
    const t = reach + 0.1;
    const tgt = new THREE.Vector3(eye.x + Math.sin(yaw) * hz * t, eye.y + dir.y * t, eye.z + Math.cos(yaw) * hz * t);
    // direction in the shoulder's parent (spine) space -> shoulder rotation
    const local = sh.parent.worldToLocal(tgt.clone()).sub(sh.position).normalize();
    const rz = Math.asin(clamp(local.x, -1, 1));
    const rx = Math.atan2(-local.z, -local.y);
    sh.rotation.x += (rx - sh.rotation.x) * weight;
    sh.rotation.z += (rz - sh.rotation.z) * weight;
    rig.arms[1].elbow.rotation.x *= 1 - weight; // arm locks out at contact
    if (rig.held && rig.heldType !== 'chainsaw') rig.held.rotation.x += (2.95 - rig.held.rotation.x) * weight; // weapon in line with the arm
    rig.root.updateMatrixWorld(true);
  }

  updateCamera(dt) {
    const me = this.me, cam = this.camera, w = this.world;
    const dir = this.camDir(_v);
    if (me.spec) {
      const d = this.camDir(_v);
      cam.position.copy(me.specPos);
      cam.lookAt(me.specPos.x + d.x, me.specPos.y + d.y, me.specPos.z + d.z);
      this.fpView = false;
      return;
    }
    let fp = me.camDist < 0.75 && !me.dead;
    const sh = this.shake;
    this.shake = Math.max(0, this.shake - dt * 2.2);
    const jx = (Math.random() - 0.5) * sh * 0.12, jy = (Math.random() - 0.5) * sh * 0.12;
    // third person camera squeezed against a wall: fall back to the first person view
    if (!fp && !me.dead && me.camCur < 0.6) {
      const tx0 = me.pos.x - dir.x * me.camDist, tz0 = me.pos.z - dir.z * me.camDist;
      const c0 = w.cameraClip(me.pos.x, me.pos.y + 1.55, me.pos.z, tx0, me.pos.y + 1.55 - dir.y * me.camDist, tz0, me.pos.y);
      if (me.camDist * c0.t < 0.6) { fp = true; me.camCur = me.camDist * c0.t; }
    }
    this.fpView = fp;
    if (fp) {
      // the camera sits in your character's head, at eye height (follows crouching, leaning, swinging)
      me.rig.root.updateMatrixWorld(true);
      me.rig.head.localToWorld(_v3.set(0, 0.125, 0.07));
      if (!this.eyePos) this.eyePos = _v3.clone();
      this.eyePos.x = _v3.x; this.eyePos.z = _v3.z;
      this.eyePos.y = damp(this.eyePos.y, _v3.y, 18, dt); // take the edge off the walking bob
      cam.position.copy(this.eyePos);
      cam.position.x += jx; cam.position.y += jy;
      cam.lookAt(cam.position.x + dir.x, cam.position.y + dir.y, cam.position.z + dir.z);
      if (me.camDist < 0.75) me.camCur = 0;
      return;
    }
    const pivotY = me.pos.y + (me.dead ? 0.6 : 1.6 - me.crouchAmt * 0.6);
    // over-the-shoulder offset so the character doesn't block the middle of the screen
    const rxv = -Math.cos(me.yaw), rzv = Math.sin(me.yaw);
    let off = me.dead ? 0 : Math.min(0.5, me.camDist * 0.15);
    if (off > 0) off *= w.cameraClip(me.pos.x, pivotY, me.pos.z, me.pos.x + rxv * off, pivotY, me.pos.z + rzv * off, me.pos.y).t;
    const px = me.pos.x + rxv * off, pz = me.pos.z + rzv * off;
    const want = me.dead ? 4.5 : me.camDist;
    const tx = px - dir.x * want, ty = pivotY - dir.y * want, tz = pz - dir.z * want;
    const clip = w.cameraClip(px, pivotY, pz, tx, ty, tz, me.pos.y);
    let dist = want * clip.t;
    // smooth: snap in, ease out
    me.camCur = dist < me.camCur ? dist : damp(me.camCur, dist, 6, dt);
    const d = me.camCur;
    let cx = px - dir.x * d, cy = pivotY - dir.y * d, cz = pz - dir.z * d;
    if (clip.maxY !== Infinity) cy = Math.min(cy, clip.maxY);
    const fb = w.floorBase(me.pos.y);
    cy = Math.max(cy, (w.isInside(cx, cz) ? fb + 0.25 : 0.3));
    if (w.isInside(px, pz) || w.isInside(cx, cz)) cy = Math.min(cy, Math.max(w.ceilAt(px, pz, me.pos.y), w.ceilAt(cx, cz, me.pos.y)) - 0.2);
    cam.position.set(cx + jx, cy + jy, cz);
    cam.lookAt(cx + dir.x, cy + dir.y, cz + dir.z);
  }

  /** A flashlight that was thrown while on keeps shining wherever it lies. */
  updateDropLight() {
    const L = this.world.dropLight;
    let src = null;
    for (const g of this.grenades.values()) if (g.item === 'flashlight' && g.lit) src = g.mesh;
    if (!src) for (const it of this.items.values()) if (it.type === 'flashlight' && it.lit && it.mesh.visible) { src = it.mesh.children[0] || it.mesh; break; }
    if (!src) { L.intensity = 0; return; }
    src.updateMatrixWorld(true);
    const a = src.localToWorld(_v3.set(0, 0.2, 0)), b = src.localToWorld(_v4.set(0, 1.2, 0));
    L.position.copy(a);
    L.target.position.copy(b);
    L.intensity = 30;
  }

  /** Hide rooms (and what's in them) that can't be seen from the camera; they come back the moment they can. */
  applyCulling() {
    const w = this.world, cp = this.camera.position;
    const vis = w.visibleRooms(cp.x, cp.y, cp.z);
    // each player's own camera decides what's drawn on their own screen (nothing is sent over the network)
    const seen = (x, y, z) => { if (!vis) return true; const r = w.roomAt(x, z, y + 0.3); return !r || vis.has(r); };
    for (const m of w.roomMeshes || []) m.visible = !vis || vis.has(m.userData.room);
    for (const f of w.furniture) f.mesh.visible = f.state !== 'rest' || seen(f.x, f.y, f.z);
    for (const it of this.items.values()) if (it.mesh.visible) it.mesh.visible = seen(it.x, it.y, it.z);
    for (const i of this.intruders.values()) {
      const rg = i.rig.rag;
      const p = rg && rg.active ? rg.p[0] : i;
      i.rig.root.visible = seen(p.x, (p.y || 0) - (rg && rg.active ? 0.5 : 0), p.z);
    }
    for (const r of this.remotes.values()) if (r.rig.root.visible) r.rig.root.visible = seen(r.x, r.y, r.z);
    // breakable window parts and fallen chunks inside hidden rooms
    for (const ch of w.debris) ch.mesh.visible = seen(ch.mesh.position.x, ch.mesh.position.y - 0.2, ch.mesh.position.z);
    this.cullStats = vis ? vis.size : -1;
  }

  project(x, y, z) {
    _v2.set(x, y, z).project(this.camera);
    if (_v2.z > 1 || _v2.z < -1) return null;
    const W = window.innerWidth, H = window.innerHeight;
    const sx = (_v2.x + 1) / 2 * W, sy = (1 - _v2.y) / 2 * H;
    if (sx < -50 || sx > W + 50 || sy < -50 || sy > H + 50) return null;
    return { x: sx, y: sy };
  }

  updateHUD(dt) {
    const sawBusy = this.heldType() === 'chainsaw' && this.me.sawOn && !this.me.dead;
    if (sawBusy !== this._atkHidden) { this._atkHidden = sawBusy; const b = document.getElementById('btn-attack'); if (b) b.style.visibility = sawBusy ? 'hidden' : ''; if (sawBusy) this.hud.input.attack = false; }
    const hud = this.hud, me = this.me;
    hud.setHealth(me.hp);
    // wave text
    let alive = 0;
    for (const i of this.intruders.values()) if (i.alive) alive++;
    if (this.gotFull || this.isHost) {
      const t = Math.max(0, Math.ceil(this.phaseT));
      if (this.phase === 'intro' || this.phase === 'active') hud.setWave(HOUSE.name, '');
      else if (this.phase === 'active') hud.setWave(HOUSE.name, '');
      else if (this.phase === 'won') hud.setWave('House cleared!', `Moving to a new house in ${t}s`);
      else hud.setWave('Everyone got knocked out', `New house in ${t}s`);
    }
    // prompt
    const t = this.findInteraction();
    if (t) {
      const p = this.project(t.pos[0], t.pos[1], t.pos[2]);
      if (p) hud.showPrompt(t, t.name, t.action, t.size, p.x, p.y);
      else hud.hidePrompt();
    } else hud.hidePrompt();
    // labels
    const labels = [];
    for (const i of this.intruders.values()) {
      if (!i.alive || i.hp >= 100) continue;
      if (this.me.pos.distanceTo(_v.set(i.x, i.y, i.z)) > 16) continue;
      const p = this.project(i.x, i.y + (i.crouch ? 1.3 : 2.0), i.z);
      if (p) labels.push({ x: p.x, y: p.y, name: TYPES[i.type].name, hp: i.hp / 100, color: '#ffb3b3' });
    }
    for (const r of this.remotes.values()) {
      if (!r.rig.root.visible) continue;
      const p = this.project(r.x, r.y + 2.0, r.z);
      if (p) labels.push({ x: p.x, y: p.y, name: r.name + (r.spec ? ' (spectating)' : r.dead ? ' (down)' : ''), hp: r.hp < 100 && !r.dead ? r.hp / 100 : null, color: '#bfe6ff' });
    }
    // roster with heartbeat status
    if (this.online) {
      const rows = [{ name: this.name + ' (you)', st: this.me.spec ? 'spec' : this.me.dead ? 'down' : 'alive' }];
      for (const r of this.remotes.values()) {
        if (!r.init && !r.greeted) continue;
        const age = this.time - r.lastT;
        rows.push({ name: r.name + (r.id === this.net.hostId ? ' (host)' : ''), st: age > 3 ? 'lag' : r.spec ? 'spec' : r.dead ? 'down' : 'alive' });
      }
      hud.setRoster(rows);
      const hostGone = !this.isHost && this.gotFull && this.time - this.lastHostT > 5;
      hud.setBanner(hostGone ? 'Lost contact with the host... waiting' : null);
    }
    hud.renderLabels(labels);
    hud.updateBubbles(dt, (key) => {
      const i = this.intruders.get(key);
      if (!i || i.removed) return null;
      if (this.me.pos.distanceTo(_v.set(i.x, i.y, i.z)) > 20) return null;
      return this.project(i.x, i.y + (i.crouch ? 1.45 : 2.15), i.z);
    });
    // fps
    this.fpsT += dt; this.fpsN++;
    if (this.fpsT >= 0.5) {
      hud.setFps(this.settings.fps, Math.round(this.fpsN / this.fpsT));
      this.fpsT = 0; this.fpsN = 0;
    }
  }
}

export { DEFAULT_LOOK };
