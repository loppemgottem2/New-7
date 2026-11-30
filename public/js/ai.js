// The Neighbor: the one intruder per house.
// At home he walks around, opens and closes doors, flips light switches, keeps the outside doors locked,
// picks up items and uses them, and boards up broken windows if he has the hammer.
// He sees only what's in front of him (a field of view, blocked by walls). Spot him on his property and
// he grabs the best weapon from the tool room, then chases you at running speed, out of the house if he
// has to, to where he last saw you and on to where he thinks you went. He gives up if you get far enough
// away or he's run far enough, then goes home. He blocks some of your hits with his arm.
// The host runs hostUpdate(); every client renders via renderUpdate().
import { buildHumanoid, INTRUDER_LOOKS, animateRig, startAction, setHeld, flashRig, disposeRig } from './character.js';
import { makeItemMesh, ITEMS } from './items.js';
import { angDamp, damp, pick, rand, clamp, wrapAngle } from './util.js';
import { capsuleHitsRig, startRagdoll, updateRagdoll, stopRagdoll } from './physics.js';
import { FIST } from './items.js';
import { BREAKS_WINDOWS, BREAKS_BOARDS } from './windows.js';

export const TYPES = {
  neighbor: { name: 'The Neighbor' },
};
export const TYPE_CODES = ['neighbor'];
const ACTIONS = [null, 'swing', 'lift', 'use', 'punch', 'block', 'pull'];
const STRIKE_WIN = { swing: [0.3, 0.72], punch: [0.2, 0.6] };
const RUN = 5.2; // same as the player's run
const FOV = 2.0; // ~115 degrees in front of him
// his property: the house and the yard around it
const PROP = { x0: -16.3, x1: 16.3, z0: -32.3, z1: -3.4 };
const onProperty = (p) => p.x > PROP.x0 && p.x < PROP.x1 && p.z > PROP.z0 && p.z < PROP.z1;
const offProperty = (p) => Math.hypot(Math.max(PROP.x0 - p.x, 0, p.x - PROP.x1), Math.max(PROP.z0 - p.z, 0, p.z - PROP.z1));
// everything he ever says
// a flashlight swung like a club (only he does this)
const FLASH_HIT = { name: 'Flashlight', kind: 'melee', dmg: 18, cd: 0.55, hit: { from: 0.0, len: 0.24, r: 0.05 }, mat: 'metal' };
/** How much he wants an item as a weapon. */
const weaponScore = (type) => { const d = ITEMS[type]; if (!d) return 0; if (d.kind === 'melee') return d.dmg; if (d.kind === 'throw') return 75; if (d.kind === 'light') return 18; return 0; };
const isWeaponType = (type) => { const d = ITEMS[type]; return !!d && (d.kind === 'melee' || d.kind === 'throw'); };
const SAY = { spot: 'I FOUND YOU!', got: 'BYE BYE NOW!', giveUp: ['GOOD JOB!', 'NEXT TIME!'] };

export class Intruder {
  constructor(game, id, type, x, z, rot = 0, diff = 0.5, y = 0) {
    this.game = game;
    this.id = id;
    this.type = type;
    this.diff = clamp(diff, 0, 1);
    // stats scale with difficulty (0 = clumsy, 1 = tough)
    this.def = { walk: 1.6 };
    this.x = x; this.z = z; this.y = y; this.vy = 0; this.rot = rot;
    this.kx = 0; this.kz = 0;
    this.hp = 100;
    this.state = 'wander';
    this.dead = false; this.deadT = 0; this.removed = false;
    this.path = null; this.pi = 0; this.repathT = 0; this.goal = null; this.stairMode = null;
    this.moveSpeed = 0; this.animSpeed = 0;
    this.target = null; this.lastSeenT = 99; this.lastKnown = { x, z, y };
    this.cd = 0; this.timer = 0; this.thinkT = 0;
    this.fiddleT = rand(6, 16); this.lockT = rand(4, 8); this.lockGoal = null;
    this.wander = null; this.wanderT = 0;
    this.stuckT = 0; this.lastPos = { x, z };
    this.downT = 0;
    this.heldItem = null; this.itemGoal = null; this.lit = false; this.useT = rand(8, 16);
    this.strike = null; this.pinT = 0; this.hitT = 99; this.blockCd = 0; this.chaseDist = 0; this.lastVel = { x: 0, z: 0 };
    this.predicted = null; this.armGoal = null; this.home = null; this.boardGoal = null; this.boardT = 0;
    // net interpolation targets
    this.tx = x; this.tz = z; this.ty = y; this.trot = rot;
    this.rig = buildHumanoid(INTRUDER_LOOKS.neighbor);
    this.rig.root.position.set(x, y, z);
    this.rig.root.rotation.y = rot;
    game.scene.add(this.rig.root);
  }

  get alive() { return !this.dead; }

  act(name) {
    this.actionSeq = ((this.actionSeq || 0) + 1) % 1000;
    this.actionName = name;
    startAction(this.rig, name);
  }

  dispose() {
    this.game.scene.remove(this.rig.root);
    disposeRig(this.rig);
  }

  // ================= HOST SIMULATION =================
  targetPlayer() {
    if (!this.target) return null;
    return this.game.aiPlayers().find((p) => p.id === this.target) || null;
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
      this.steer(pt.x, pt.z, Math.min(speed, 3.8), dt);
      const pd = Math.hypot(pt.x - this.x, pt.z - this.z);
      // not getting any closer to this point (snagged on a rail or a step edge): go for the next one
      if (sm.best === undefined || pd < sm.best - 0.05) { sm.best = pd; sm.stall = 0; } else sm.stall = (sm.stall || 0) + dt;
      if (pd < 0.3 || sm.stall > 0.8) { sm.i++; sm.best = undefined; sm.stall = 0; }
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
      // skip waypoints he's already at or past, so a re-plan never makes him turn back for a moment
      if (this.path) {
        while (this.pi < this.path.length - 1) {
          const a = this.path[this.pi], b = this.path[this.pi + 1];
          const close = Math.hypot(a.x - this.x, a.z - this.z) < 0.5;
          const behind = (a.x - this.x) * (b.x - a.x) + (a.z - this.z) * (b.z - a.z) < 0 && nav.lineFree(this.x, this.z, b.x, b.z);
          if (!close && !behind) break;
          this.pi++;
        }
      }
      this.goal = { x: gx, z: gz };
      this.repathT = repathEvery;
    }
    if (!this.path) {
      // no path: walk directly if close
      const d = Math.hypot(gx - this.x, gz - this.z);
      if (d < arriveDist) { this.moveSpeed = 0; return true; }
      this.steer(gx, gz, speed * 0.85, dt);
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
    // he sometimes throws an arm up and blocks a hit he sees coming (from the front)
    const facingHit = Math.abs(wrapAngle(Math.atan2(fx - this.x, fz - this.z) - this.rot)) < 1.3;
    // (a running chainsaw can't be blocked with an arm)
    if (hit && !hit.blast && !hit.saw && fromId && facingHit && this.downT <= 0 && this.blockCd <= 0 && Math.random() < 0.55 + this.diff * 0.2) {
      this.blockCd = 0.7;
      this.act('block');
      this.hp -= amount * 0.5;
      flashRig(this.rig);
      if (this.hp <= 0) { this.hp = 0; this.lastImpulse = { x: 0, y: 1, z: 0, part: 'torso' }; this.die(fromId); return; }
      this.aggro(fromId);
      return;
    }
    this.hp -= amount;
    flashRig(this.rig);
    const d = Math.hypot(this.x - fx, this.z - fz) || 1;
    const dirx = hit ? hit.ix : (this.x - fx) / d, dirz = hit ? hit.iz : (this.z - fz) / d;
    const kb = Math.min(4, amount / 10);
    this.kx += dirx * kb;
    this.kz += dirz * kb;
    if (!hit) this.game.hostFx('hit', this.x, this.z);
    const blast = hit && hit.blast;
    // heavier weapons and harder hits send him further (knock = how heavy the weapon is)
    const heavy = hit ? hit.knock || 0 : 0;
    const force = Math.min(9.5, 1.6 + amount / 20 + heavy * 9 + (hit && hit.len ? hit.len * 2.2 : 0)) * (blast ? 1.4 : 1);
    this.lastImpulse = { x: dirx * force, y: blast ? force * 0.5 : 0.8 + force * 0.22, z: dirz * force, part: hit?.part || 'torso' };
    if (this.hp <= 0) {
      this.hp = 0;
      this.die(fromId);
      return;
    }
    // every hit staggers him (a split-second ragdoll); heavy hits can knock him over. A chainsaw's cut doesn't
    // knock him away: it keeps biting while it touches him
    if (hit && hit.saw) { this.kx -= dirx * kb * 0.9; this.kz -= dirz * kb * 0.9; }
    else if (hit && this.downT <= 0) {
      const knockChance = blast ? 0.9 : (hit.knock || 0) * (0.6 + amount / 40);
      const down = Math.random() < knockChance;
      const dur = down ? rand(1.1, 1.8) : Math.min(0.9, 0.14 + force * 0.07);
      this.game.bcast({ e: 'rag', id: this.id, ix: +this.lastImpulse.x.toFixed(2), iy: +this.lastImpulse.y.toFixed(2), iz: +this.lastImpulse.z.toFixed(2), dur: +dur.toFixed(2), part: this.lastImpulse.part });
      this.downT = dur + (down ? 0.5 : 0.1);
      this.strike = null;
    }
    this.aggro(fromId);
  }

  /** Somebody hit him: he knows where they are now. */
  aggro(fromId) {
    if (!fromId || this.state === 'chase' || this.state === 'arm' || this.state === 'window') return;
    const p = this.game.aiPlayers().find((pp) => pp.id === fromId);
    if (p) this.alert(p);
  }

  die(byId) {
    this.dead = true;
    this.deadT = 0;
    this.dropItem();
    this.stop();
    const im = this.lastImpulse || { x: 0, y: 1, z: 0, part: 'torso' };
    this.game.bcast({ e: 'rag', id: this.id, ix: +im.x.toFixed(2), iy: +im.y.toFixed(2), iz: +im.z.toFixed(2), dur: -1, part: im.part });
    this.game.hostIntruderDown(this, 'killed', byId);
  }

  hostUpdate(dt) {
    this.mvx = 0; this.mvz = 0;
    if (this.dead) {
      this.deadT += dt;
      if (this.deadT > 7) this.removed = true;
      this.physics(dt);
      return;
    }
    this.pitch = (this.pitch || 0) * Math.exp(-1.2 * dt);
    this.cd -= dt; this.timer += dt; this.thinkT -= dt; this.lastSeenT += dt; this.hitT += dt; this.blockCd -= dt;
    if (this.downT > 0) {
      // knocked over / staggered: physics has the body, the brain waits
      this.downT -= dt;
      this.stop();
      this.kx = this.kz = 0;
      return;
    }
    if (this.climb) { this.updateClimb(dt); return; }
    this.think(dt);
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
          if (!this.unstickFromDoor()) { this.kx += rand(-2, 2); this.kz += rand(-2, 2); }
        }
        this.stuckT = 0; this.lastPos = { x: this.x, z: this.z };
      }
    } else { this.stuckT = 0; this.lastPos = { x: this.x, z: this.z }; }
    this.animSpeed = this.moveSpeed > 0.05 && (Math.abs(dx) + Math.abs(dz)) > 1e-4 ? this.moveSpeed : 0;
  }

  /**
   * Stuck at a door: open it if it's shut; if it's open and he's jammed against the panel (or caught behind
   * it), step out from the panel so the path finder can take him round it. True if a door was the problem.
   */
  unstickFromDoor() {
    const w = this.game.world;
    let best = null, bd = 1.3;
    for (const it of w.inter.values()) {
      if (it.kind !== 'door' || !it.seg || Math.abs(it.pos.y - (this.y + 1.15)) > 1.0) continue;
      const sg = it.seg, ex = sg.bx - sg.ax, ez = sg.bz - sg.az, L2 = ex * ex + ez * ez || 1;
      const t = clamp(((this.x - sg.ax) * ex + (this.z - sg.az) * ez) / L2, 0, 1);
      const px = sg.ax + ex * t, pz = sg.az + ez * t, d = Math.hypot(this.x - px, this.z - pz);
      if (d < bd) { bd = d; best = { it, px, pz, d }; }
    }
    if (!best) return false;
    const { it, px, pz, d } = best;
    if (!it.open) {
      if (it.locked && it.lock) this.game.hostSetInter(it.lock.id, false);
      this.game.hostSetInter(it.id, true);
      return true;
    }
    // open: push straight out from the panel
    const nx = d > 1e-3 ? (this.x - px) / d : Math.random() - 0.5, nz = d > 1e-3 ? (this.z - pz) / d : Math.random() - 0.5;
    this.kx += nx * 3; this.kz += nz * 3;
    return true;
  }

  openDoors() {
    if (this.moveSpeed < 0.3) return;
    const w = this.game.world;
    for (const it of w.inter.values()) {
      if (it.kind !== 'door' || it.open || Math.abs(it.pos.y - (this.y + 1.15)) > 1.0) continue;
      const d = Math.hypot(it.pos.x - this.x, it.pos.z - this.z);
      // opens a door a little before he gets to it, so it has swung clear by the time he's there
      if (d < 1.45) {
        // only if heading roughly toward the door
        const a = Math.atan2(it.pos.x - this.x, it.pos.z - this.z);
        if (Math.abs(wrapAngle(a - this.rot)) >= 1.3) continue;
        if (it.locked) {
          // it's his house and he has the keys: he unlocks it on his way through
          if (!it.lock) continue;
          this.game.hostSetInter(it.lock.id, false);
        }
        this.game.hostSetInter(it.id, true);
      }
    }
  }

  /** Now and then flip a nearby door or light switch (more often on higher difficulty). Never locked doors. */
  fiddle(dt) {
    this.fiddleT -= dt;
    if (this.fiddleT > 0) return;
    this.fiddleT = rand(10, 24) / (0.6 + this.diff * 0.6);
    if (this.state === 'chase' || this.state === 'arm' || this.state === 'search' || this.state === 'window' || Math.random() > 0.45 + this.diff * 0.3) return;
    let best = null, bd = 1.6;
    for (const it of this.game.world.inter.values()) {
      if (it.kind !== 'switch' && it.kind !== 'door' && it.kind !== 'lock') continue;
      if (it.kind === 'door' && it.locked && !it.open) continue;
      // it's his house: he locks up far more often than he unlocks
      if (it.kind === 'lock' && Math.random() > (it.outer ? (it.open ? 0.15 : 0.85) : 0.12)) continue;
      if (Math.abs(it.pos.y - (this.y + 1.15)) > 1.0) continue;
      const d = Math.hypot(it.pos.x - this.x, it.pos.z - this.z);
      if (d < bd) { bd = d; best = it; }
    }
    if (!best) return;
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

  // ---------------- ITEMS
  dropItem() {
    if (!this.heldItem) return;
    const w = this.game.world;
    const y = w.groundAt(this.x, this.z, 0.2, this.y + 0.3);
    this.game.hostSpawnItem(this.heldItem, this.x + Math.sin(this.rot) * 0.4, y + 0.02, this.z + Math.cos(this.rot) * 0.4, { lit: (this.heldItem === 'flashlight' || this.heldItem === 'chainsaw') && this.lit });
    this.heldItem = null;
    this.lit = false;
  }

  /** The nearest item he can see inside the house. */
  findItem() {
    const g = this.game, w = g.world;
    let best = null, bd = 9;
    for (const it of g.items.values()) {
      if (it.container && !w.isContainerOpen(it.container)) continue;
      if (Math.abs(it.y - this.y) > 1.5 || !w.roomAt(it.x, it.z, it.y)) continue;
      const d = Math.hypot(it.x - this.x, it.z - this.z);
      if (d < bd && !w.losBlocked(this.x, this.z, it.x, it.z, 0.9, this.y)) { bd = d; best = it; }
    }
    return best;
  }

  // ---------------- BRAIN: wander / getItem / lockDoor
  /** Now and then go and check the outside doors: lock them (usually) or unlock one (rarely). */
  planLock(dt) {
    this.lockT -= dt;
    if (this.lockT > 0) return false;
    this.lockT = rand(5, 10);
    const locks = [...this.game.world.inter.values()].filter((it) => it.kind === 'lock' && it.outer);
    const open = locks.filter((l) => !l.open);
    let goal = null, want = true;
    if (open.length && Math.random() < 0.75) goal = open[Math.floor(Math.random() * open.length)];
    else if (!open.length && locks.length && Math.random() < 0.06) { goal = locks[Math.floor(Math.random() * locks.length)]; want = false; }
    if (!goal) return false;
    this.lockGoal = { id: goal.id, want };
    this.state = 'lockDoor'; this.path = null; this.timer = 0;
    return true;
  }

  /** Use whatever he's holding, the way it's meant to be used. */
  useItem(dt) {
    const w = this.game.world;
    const held = this.heldItem ? ITEMS[this.heldItem] : null;
    if (!held) { this.lit = false; return; }
    this.useT -= dt;
    if (held.kind === 'light') {
      // he's paranoid: the flashlight stays on while he checks round the house
      this.lit = true;
      return;
    }
    // his chainsaw works like yours: when he goes after you he pull-starts it (2 or 3 tugs on the cord) and only
    // then does it run; when he gives up he switches it off
    if (this.heldItem === 'chainsaw') {
      const want = this.state === 'chase' || this.state === 'window' || this.state === 'search';
      if (want && !this.lit) {
        if (this.pullN === undefined) {
          this.pullN = Math.random() < 0.5 ? 2 : 3; this.pullT = 0;
          this.game.bcast({ e: 'fx', k: 'sawstart', n: this.pullN, x: +this.x.toFixed(1), z: +this.z.toFixed(1) });
        }
        this.pullT -= dt;
        if (this.pullT <= 0) {
          if (this.pullN > 0) { this.act('pull'); this.pullN--; this.pullT = 0.24; }
          else { this.lit = true; this.pullN = undefined; }
        }
      } else if (!want && this.lit) {
        this.lit = false; this.pullN = undefined;
        this.game.bcast({ e: 'fx', k: 'sawstop', x: +this.x.toFixed(1), z: +this.z.toFixed(1) });
      }
    } else { this.lit = false; this.pullN = undefined; }
    if (this.cd > 0) return;
    if (held.kind === 'heal') {
      // a first aid kit when he's hurt; a soda when he's a bit hurt, or now and then just because
      const want = held.heal >= 40 ? this.hp < 60 : this.hp < 90 || this.useT <= 0;
      if (want) {
        this.act('use'); this.cd = 1.2;
        this.hp = Math.min(100, this.hp + held.heal);
        this.heldItem = null;
        this.useT = rand(8, 16);
      }
      return;
    }
    if (held.kind === 'melee' && this.state === 'wander' && this.useT <= 0 && this.moveSpeed < 0.3) {
      // a practice swing (it doesn't hit anyone)
      this.useT = rand(10, 22);
      this.act('swing'); this.cd = held.cd + 0.5;
    }
  }

  say(text) { this.game.hostSay(this.id, text); }

  // ---------------- SEEING YOU
  /** Can he see this player right now? Only in front of him, never through walls, not far in the dark. */
  sees(p) {
    if (Math.abs((p.y || 0) - this.y) > 1.6) return false;
    const w = this.game.world;
    const dx = p.x - this.x, dz = p.z - this.z, d = Math.hypot(dx, dz);
    const range = w.isDark(p.x, p.z, p.y || 0) && !p.flashlight ? 7 : 24;
    if (d > range) return false;
    if (d > 1.2 && Math.abs(wrapAngle(Math.atan2(dx, dz) - this.rot)) > FOV / 2) return false;
    // windows don't hide you: he sees through the glass
    return !w.losBlocked(this.x, this.z, p.x, p.z, 1.3, this.y, undefined, undefined, true);
  }

  /** Spotted someone on his property: shout, then go arm himself (or straight for them if he already is). */
  alert(p) {
    if (this.state !== 'chase' && this.state !== 'arm' && this.state !== 'search' && this.state !== 'window') this.say(SAY.spot);
    this.target = p.id; this.lastSeenT = 0; this.lastKnown = { x: p.x, z: p.z, y: p.y || 0 };
    this.lastVel = { x: p.vx || 0, z: p.vz || 0 };
    this.chaseDist = 0; this.predicted = null; this.path = null; this.lockGoal = null; this.boardGoal = null; this.engaged = false; this.approach = null;
    this.game.hostFx('alert', this.x, this.z);
    if (isWeaponType(this.heldItem) && weaponScore(this.heldItem) >= 45) { this.state = 'chase'; return; }
    this.armGoal = this.pickWeapon();
    this.armT = 0; this.armBest = undefined;
    this.state = this.armGoal ? 'arm' : 'chase';
  }

  /**
   * A weapon to go and get: anything on his property that can hurt (tools, the grenade, even the flashlight),
   * picked at random but favoring the stronger and the closer ones (so usually something from the tool room).
   */
  pickWeapon(minScore = 0, skip = null) {
    // the strongest weapon he can get, with only a little allowance for distance (he'll run back to the tool
    // room for the axe rather than settle for something weak nearby); never the broom unless it's all there is
    const g = this.game, w = g.world;
    let pool = [...g.items.values()].filter((it) => isWeaponType(it.type) && weaponScore(it.type) > minScore && it.id !== skip && !(it.container && !w.isContainerOpen(it.container)) && onProperty(it));
    if (pool.some((it) => weaponScore(it.type) >= 30)) pool = pool.filter((it) => weaponScore(it.type) >= 30);
    let best = null, bv = -Infinity;
    for (const it of pool) {
      const v = weaponScore(it.type) - Math.hypot(it.x - this.x, it.z - this.z) * 1.2 - Math.abs(it.y - this.y) * 3 + Math.random() * 6;
      if (v > bv) { bv = v; best = it; }
    }
    return best ? best.id : null;
  }

  /** Mid-chase: something clearly better lying close by, in sight? Go grab it, then carry on. */
  spotBetterWeapon() {
    const g = this.game, w = g.world, mine = weaponScore(this.heldItem);
    let best = null, bs = mine + 15;
    for (const it of g.items.values()) {
      const sc = weaponScore(it.type);
      if (sc < bs || (it.container && !w.isContainerOpen(it.container)) || Math.abs(it.y - this.y) > 1.2) continue;
      if (Math.hypot(it.x - this.x, it.z - this.z) > 6 || w.losBlocked(this.x, this.z, it.x, it.z, 0.9, this.y)) continue;
      best = it; bs = sc;
    }
    return best;
  }

  /** Can he pick this item up from where he stands? Close, in the same room, nothing solid in between. */
  canReach(it) {
    const w = this.game.world;
    if (Math.hypot(it.x - this.x, it.z - this.z) > 1.25 || Math.abs(it.y - this.y) > 1.6) return false;
    const ri = w.roomAt(it.x, it.z, it.y), rs = w.roomAt(this.x, this.z, this.y);
    if ((ri && ri.id) !== (rs && rs.id)) return false;
    return !w.losBlocked(this.x, this.z, it.x, it.z, 0.9, this.y, it.x, it.z);
  }

  /**
   * Where to stand to pick an item up: a free spot in the item's own room within arm's reach and in
   * plain view of it (so he never walks to the far side of a wall and reaches through it).
   */
  approachFor(it) {
    if (this.approach && this.approach.id === it.id) return this.approach;
    const w = this.game.world;
    const room = w.roomAt(it.x, it.z, it.y);
    const nav = w.navs[w.levelOf(it.y)] || w.nav;
    let best = null, bd = Infinity;
    for (const r of [0.45, 0.7, 0.95, 1.15]) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        const x = it.x + Math.cos(a) * r, z = it.z + Math.sin(a) * r;
        if (!nav.isFreeWorld(x, z)) continue;
        if (room && !(x > room.rect.x0 + 0.25 && x < room.rect.x1 - 0.25 && z > room.rect.z0 + 0.25 && z < room.rect.z1 - 0.25)) continue;
        if (w.losBlocked(x, z, it.x, it.z, 0.9, room ? room.base : 0, it.x, it.z)) continue;
        if (r < bd) { bd = r; best = { x, z }; }
      }
      if (best) break;
    }
    this.approach = { id: it.id, x: best ? best.x : it.x, z: best ? best.z : it.z, y: it.y };
    return this.approach;
  }

  /** What he hits with: the held tool, a flashlight as a club, or his fist. */
  weaponDef() {
    const d = this.heldItem ? ITEMS[this.heldItem] : null;
    if (d && d.kind === 'melee') return d;
    if (d && d.kind === 'light') return FLASH_HIT;
    return FIST;
  }

  /** Track the target: true if he can see them (and updates where they were and where they were heading). */
  track(tgt) {
    if (!tgt || !this.sees(tgt)) return false;
    this.lastSeenT = 0;
    this.lastKnown = { x: tgt.x, z: tgt.z, y: tgt.y || 0 };
    this.lastVel = { x: tgt.vx || 0, z: tgt.vz || 0 };
    this.predicted = null;
    return true;
  }

  /** Run to a point, in the house or outside it (the nav grid only covers his property). */
  runTo(gx, gz, gy, speed, dt, arrive = 0.6) {
    const w = this.game.world;
    const inGrid = (x, z) => x > PROP.x0 && x < PROP.x1 && z > PROP.z0 && z < PROP.z1;
    if (inGrid(gx, gz)) {
      let lv = w.levelOf(gy ?? this.y);
      // someone partway up or down the spiral staircase: take the flight toward them
      const myL = w.levelOf(this.y);
      if (w.spiral && gy !== undefined && Math.abs(gy - this.y) > 0.6 && w.spiralHeights(gx, gz)) {
        lv = clamp(myL + (gy > this.y ? 1 : -1), 0, (w.levels?.length || 1) - 1);
      }
      const nav = w.navs[lv] || w.nav;
      // same floor and a clear straight line: run right at it (no path to follow, nothing to stutter on)
      if (!this.stairMode && lv === w.levelOf(this.y) && nav.lineFree(this.x, this.z, gx, gz)) {
        this.path = null;
        if (Math.hypot(gx - this.x, gz - this.z) < arrive) { this.stop(); return true; }
        this.steer(gx, gz, speed, dt);
        return false;
      }
      return this.navTo(gx, gz, speed, dt, 0.5, arrive, lv);
    }
    // off his property: head for the nearest edge through the grid, then straight at it
    const cx = clamp(gx, PROP.x0 + 0.4, PROP.x1 - 0.4), cz = clamp(gz, PROP.z0 + 0.4, PROP.z1 - 0.4);
    if (inGrid(this.x, this.z) && Math.hypot(cx - this.x, cz - this.z) > 1.0) { this.navTo(cx, cz, speed, dt, 0.5, 0.5, 0); return false; }
    if (Math.hypot(gx - this.x, gz - this.z) < arrive) { this.stop(); return true; }
    this.path = null; this.stairMode = null;
    this.steer(gx, gz, speed, dt);
    return false;
  }

  giveUp(text = SAY.giveUp[Math.floor(Math.random() * SAY.giveUp.length)]) {
    if (text) this.say(text);
    this.state = 'return'; this.target = null; this.strike = null; this.predicted = null; this.path = null;
    this.home = this.randomRoomPoint();
  }

  /** Swing whatever he's holding (or his fist) at the target. */
  strikeAt(tgt, dt) {
    // still pulling the cord: he waits for it to catch
    if (this.heldItem === 'chainsaw' && !this.lit && this.pullN !== undefined) { this.stop(); this.face(tgt.x, tgt.z, dt, 12); return; }
    // a running chainsaw isn't swung: he pushes the bar into you and it cuts on contact (see sawContact)
    if (this.heldItem === 'chainsaw' && this.lit) {
      this.aimAt(tgt);
      const d = Math.hypot(tgt.x - this.x, tgt.z - this.z);
      if (d > 0.85) this.steer(tgt.x, tgt.z, this.def.walk * 1.5, dt); else this.stop();
      this.face(tgt.x, tgt.z, dt, 16);
      return;
    }
    const wpn = this.weaponDef();
    this.stop();
    this.face(tgt.x, tgt.z, dt, 16);
    this.aimAt(tgt);
    if (this.cd > 0) return;
    const action = wpn === FIST ? 'punch' : 'swing';
    this.act(action);
    this.cd = (wpn.cd || 0.5) + 0.35 + (1 - this.diff) * 0.4;
    this.strike = { action, dmg: Math.round(wpn.dmg * (0.85 + this.diff * 0.15)), hit: wpn.hit || null, mat: wpn.mat || 'fist', done: new Set() };
  }

  /** Same aiming as the player: the swing goes up or down to where the target's body is. */
  aimAt(tgt) {
    const d = Math.max(0.3, Math.hypot(tgt.x - this.x, tgt.z - this.z));
    // same sign as the player's camera pitch: positive = aiming down
    this.pitch = clamp(Math.atan2(this.y + 1.45 - ((tgt.y || 0) + 1.25), d), -0.9, 0.9);
  }

  /** Host: his running chainsaw cuts whoever the bar touches, several times a second. */
  sawContact(dt) {
    this.sawT = (this.sawT || 0) - dt;
    if (this.sawT > 0) return;
    this.sawT = 0.15;
    const def = ITEMS.chainsaw;
    const cap = this.game.weaponCapsule(this.rig, def);
    for (const p of this.game.aiPlayers()) {
      if (Math.hypot(p.x - this.x, p.z - this.z) > 3) continue;
      const rig = this.game.playerRig(p.id);
      if (!rig) continue;
      const part = capsuleHitsRig(cap.A, cap.B, cap.r + 0.02, rig);
      if (!part) continue;
      const mul = part === 'head' ? 1.4 : part === 'torso' ? 1 : 0.8;
      this.game.hostDamagePlayer(p.id, Math.round(def.cut * mul), this.x, this.z, 'neighbor', true);
      this.hitT = 0;
    }
  }

  /** Host: his swing has to actually touch one of your limbs. */
  checkStrike() {
    const st = this.strike;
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
      this.game.hostDamagePlayer(p.id, Math.round(st.dmg * mul), this.x, this.z, 'neighbor');
      this.game.hostFx('imp_' + st.mat, p.x, p.z);
      this.hitT = 0;
    }
  }

  /**
   * A window worth going through: between him and the goal, close to him, and a lot shorter than walking
   * round (or there's no way round). He needs a gap already, or a tool that can make one.
   */
  windowShortcut(goal) {
    const w = this.game.world;
    if (!goal) return null;
    const tool = this.heldItem, def = tool ? ITEMS[tool] : null;
    const canBreak = !!def && BREAKS_WINDOWS.has(def.mat);
    let best = null, bestV = Infinity;
    w.breakWins.forEach((win, i) => {
      if (this.skipWin && this.skipWin.i === i) return;
      if (Math.abs(this.y - win.base) > 0.6 || Math.abs((goal.y || 0) - win.base) > 1.2) return;
      const mid = (win.a0 + win.a1) / 2;
      const wx = win.axis === 'x' ? mid : win.c, wz = win.axis === 'x' ? win.c : mid;
      const sMe = (win.axis === 'x' ? this.z : this.x) - win.c, sGoal = (win.axis === 'x' ? goal.z : goal.x) - win.c;
      if (sMe * sGoal >= 0 || Math.abs(sMe) > 7) return;
      const gaps = w.windowGaps(win).length > 0;
      const boarded = win.parts.some((p) => p.kind === 'board' && !p.broken);
      if (!gaps && (!canBreak || (boarded && !BREAKS_BOARDS.has(tool)))) return;
      const v = Math.hypot(wx - this.x, wz - this.z) + Math.hypot(goal.x - wx, goal.z - wz) + (gaps ? 0 : 3);
      if (v < bestV) { bestV = v; best = i; }
    });
    if (best === null) return null;
    // how far is it the normal way?
    const nav = w.navs[w.levelOf(this.y)] || w.nav;
    const path = nav.findPath(this.x, this.z, goal.x, goal.z);
    let L = Infinity;
    if (path && path.length) {
      L = Math.hypot(path[0].x - this.x, path[0].z - this.z);
      for (let k = 1; k < path.length; k++) L += Math.hypot(path[k].x - path[k - 1].x, path[k].z - path[k - 1].z);
    }
    return L > bestV * 1.6 + 3 ? best : null;
  }

  /** Climbing through a window: up onto the sill, through, and down (like the player). */
  updateClimb(dt) {
    const c = this.climb;
    c.t = Math.min(1, c.t + dt / 1.1);
    const t = c.t, ease = (x) => x * x * (3 - 2 * x);
    if (t < 0.5) {
      const k = ease(t / 0.5);
      this.x = c.from.x + (c.mid.x - c.from.x) * k; this.z = c.from.z + (c.mid.z - c.from.z) * k;
      this.y = c.from.y + (c.sill + 0.05 - c.from.y) * Math.sin(k * Math.PI / 2);
    } else {
      const k = ease((t - 0.5) / 0.5);
      this.x = c.mid.x + (c.to.x - c.mid.x) * k; this.z = c.mid.z + (c.to.z - c.mid.z) * k;
      this.y = c.sill + 0.05 + (c.to.y - c.sill - 0.05) * k * k;
    }
    this.moveSpeed = 2; this.animSpeed = 1.5;
    this.rot = angDamp(this.rot, Math.atan2(c.to.x - c.from.x, c.to.z - c.from.z), 10, dt);
    if (t >= 1) { this.climb = null; this.vy = 0; this.path = null; this.stuckT = 0; this.lastPos = { x: this.x, z: this.z }; }
  }

  /** Boarding up: a broken window that isn't boarded yet (only if he has the hammer). */
  pickBoardWindow() {
    const w = this.game.world;
    const list = w.breakWins.map((win, i) => ({ win, i })).filter(({ win }) => w.windowNeedsBoards(win));
    if (!list.length) return null;
    list.sort((a, b) => Math.hypot(a.win.c - this.x, a.win.c - this.z) - Math.hypot(b.win.c - this.x, b.win.c - this.z));
    return list[0].i;
  }

  think(dt) {
    const g = this.game, w = g.world;
    this.useItem(dt);
    // always looking: anyone on his property, in front of him, in sight
    if (this.state !== 'chase' && this.state !== 'arm' && this.state !== 'window' && this.thinkT <= 0) {
      this.thinkT = 0.25;
      const seen = g.aiPlayers().find((p) => onProperty(p) && this.sees(p));
      if (seen) { this.alert(seen); return; }
    }
    switch (this.state) {
      case 'wander': {
        this.wanderT -= dt;
        if (!this.wander || this.wanderT <= 0) { this.wander = this.randomRoomPoint(); this.wanderT = rand(5, 10); this.path = null; }
        if (this.navTo(this.wander.x, this.wander.z, this.def.walk, dt, 99, 0.35, this.wander.level)) {
          // paranoid: stop and sweep the room with his flashlight
          this.stop();
          this.rot = wrapAngle(this.rot + Math.sin(this.timer * 1.3) * dt * 1.4);
        }
        // he always fetches his flashlight (unless he's boarding up a window with the hammer)
        this.flashSkip = (this.flashSkip || 0) - dt;
        if (this.flashSkip <= 0 && this.heldItem !== 'flashlight' && !(this.heldItem === 'hammer' && this.pickBoardWindow() !== null)) {
          const fl = [...g.items.values()].find((it) => it.type === 'flashlight' && onProperty(it) && !(it.container && !w.isContainerOpen(it.container)));
          if (fl) { this.itemGoal = fl.id; this.state = 'getItem'; this.path = null; this.getT = 0; break; }
        }
        if (this.planLock(dt)) break;
        if (this.timer > 2.5) {
          this.timer = 0;
          // a broken window and he has the hammer: board it up. No hammer: go get it.
          if (this.heldItem === 'hammer') {
            const bw = this.pickBoardWindow();
            if (bw !== null) { this.boardGoal = bw; this.state = 'board'; this.path = null; this.boardT = 0; break; }
          } else if (this.pickBoardWindow() !== null && Math.random() < 0.5) {
            const hammer = [...g.items.values()].find((it) => it.type === 'hammer' && w.roomAt(it.x, it.z, it.y));
            if (hammer) { if (this.heldItem) this.dropItem(); this.itemGoal = hammer.id; this.state = 'getItem'; this.path = null; break; }
          }
          if (!this.heldItem && Math.random() < 0.55) {
            const it = this.findItem();
            if (it) { this.itemGoal = it.id; this.state = 'getItem'; this.path = null; }
          } else if (this.heldItem && this.heldItem !== 'flashlight' && Math.random() < 0.07) this.dropItem();
        }
        break;
      }
      case 'getItem': {
        const it = g.items.get(this.itemGoal);
        if (!it || it.type === this.heldItem || (it.container && !w.isContainerOpen(it.container))) { this.state = 'wander'; break; }
        if (this.canReach(it)) {
          this.stop();
          if (this.heldItem) this.dropItem();
          this.act('lift');
          g.bcast({ e: 'idel', id: it.id });
          this.heldItem = it.type;
          this.state = 'wander'; this.timer = 0;
        } else {
          const ap = this.approachFor(it);
          this.getT = (this.getT || 0) + dt;
          if (this.navTo(ap.x, ap.z, this.def.walk * 1.4, dt, 99, 0.3, w.levelOf(it.y)) || this.getT > 25) { this.getT = 0; if (!this.canReach(it)) { if (it.type === 'flashlight') this.flashSkip = 20; this.state = 'wander'; } }
        }
        break;
      }
      case 'lockDoor': {
        const lk = this.lockGoal && w.inter.get(this.lockGoal.id);
        if (!lk || this.timer > 40) { this.state = 'wander'; this.lockGoal = null; break; }
        const sx = lk.home.x + lk.nx * 0.55, sz = lk.home.z + lk.nz * 0.55;
        if (this.navTo(sx, sz, this.def.walk * 1.2, dt, 99, 0.35, w.levelOf(lk.door.y0 + 0.1))) {
          this.stop();
          this.face(lk.home.x, lk.home.z, 1, 30);
          if (this.lockGoal.want && lk.door.open) g.hostSetInter(lk.door.id, false); // shut it first
          if (lk.open !== this.lockGoal.want) { this.act('use'); g.hostSetInter(lk.id, this.lockGoal.want); }
          this.state = 'wander'; this.lockGoal = null; this.wander = null; this.timer = 0;
        }
        break;
      }
      case 'board': {
        const win = w.breakWins[this.boardGoal];
        if (!win || this.heldItem !== 'hammer' || !w.windowNeedsBoards(win)) {
          if (this.heldItem === 'hammer' && this.pickBoardWindow() === null) this.dropItem(); // done: hammer down, flashlight next
          this.state = 'wander'; this.boardGoal = null; break;
        }
        const mid = (win.a0 + win.a1) / 2, sx = win.axis === 'x' ? mid : win.c + win.inSign * 0.65, sz = win.axis === 'x' ? win.c + win.inSign * 0.65 : mid;
        if (this.navTo(sx, sz, this.def.walk * 1.3, dt, 99, 0.4, w.levelOf(win.base + 0.1))) {
          this.stop();
          this.face(win.axis === 'x' ? mid : win.c, win.axis === 'x' ? win.c : mid, dt, 12);
          this.boardT += dt;
          if (this.boardT > 0.9) {
            // one board per few hammer blows
            this.boardT = 0;
            this.act('swing');
            const pi = win.parts.findIndex((p) => p.kind === 'board' && p.broken);
            if (pi >= 0 && Math.random() < 0.5) g.bcast({ e: 'wfix', w: this.boardGoal, p: pi });
          }
        }
        break;
      }
      case 'arm': {
        // to the tool room for a weapon first
        const tgt = this.targetPlayer();
        this.track(tgt);
        // can't get to it in time: go after them with what he's got
        this.armT = (this.armT || 0) + dt;
        let it = g.items.get(this.armGoal);
        if (it) {
          const ap0 = this.approachFor(it), dd = Math.hypot(ap0.x - this.x, ap0.z - this.z);
          if (this.armBest === undefined || dd < this.armBest - 0.3) { this.armBest = dd; this.armT = 0; }
        }
        this.nearT = (this.nearT || 0) - dt;
        if (it && this.nearT <= 0) {
          this.nearT = 0.4;
          const goalSc = weaponScore(it.type);
          for (const o of g.items.values()) {
            if (o === it || !isWeaponType(o.type) || weaponScore(o.type) < goalSc - 10) continue;
            if (Math.hypot(o.x - this.x, o.z - this.z) > 5 || Math.abs(o.y - this.y) > 1.4 || w.losBlocked(this.x, this.z, o.x, o.z, 0.9, this.y, o.x, o.z)) continue;
            if (Math.hypot(o.x - this.x, o.z - this.z) < Math.hypot(it.x - this.x, it.z - this.z) - 1) { this.armGoal = o.id; it = o; this.approach = null; this.armBest = undefined; this.armT = 0; break; }
          }
        }
        if (this.armT > 6 || !it) {
          // can't get to that one (or it's gone): go for another weapon; fists only if there's none at all
          const prev = this.armGoal;
          this.armGoal = this.pickWeapon(0, it ? prev : null); this.armT = 0; this.armBest = undefined; this.approach = null; this.path = null;
          it = g.items.get(this.armGoal);
          if (!it) { this.state = 'chase'; this.engaged = false; this.chaseDist = 0; this.lastSeenT = 0; break; }
        }
        if (this.canReach(it)) {
          this.stop();
          if (this.heldItem) this.dropItem();
          this.act('lift');
          g.bcast({ e: 'idel', id: it.id });
          this.heldItem = it.type;
          this.armBest = undefined;
          // armed: the chase (and anything that could end it) starts fresh from here
          this.state = 'chase'; this.path = null; this.cd = 0.3;
          this.engaged = false; this.chaseDist = 0; this.lastSeenT = 0; this.predicted = null;
        } else { const ap = this.approachFor(it); this.runTo(ap.x, ap.z, ap.y, RUN, dt, 0.3); }
        break;
      }
      case 'window': {
        // through a window: break it if he has to (and can), then climb through
        const win = w.breakWins[this.winGoal];
        const tgt = this.targetPlayer();
        this.track(tgt);
        this.winT = (this.winT || 0) + dt;
        if (!win || !tgt || this.winT > 14) { this.skipWin = { i: this.winGoal, t: 12 }; this.state = 'chase'; this.path = null; break; }
        const mid = (win.a0 + win.a1) / 2, side = Math.sign((win.axis === 'x' ? this.z : this.x) - win.c) || 1;
        const gap = w.windowGaps(win)[0];
        const along = gap ? (gap.a0 + gap.a1) / 2 : mid;
        const sx = win.axis === 'x' ? along : win.c + side * 0.75, sz = win.axis === 'x' ? win.c + side * 0.75 : along;
        if (!this.navTo(sx, sz, RUN, dt, 0.6, 0.35, w.levelOf(win.base + 0.1))) break;
        this.stop();
        const fx = win.axis === 'x' ? along : win.c, fz = win.axis === 'x' ? win.c : along;
        this.face(fx, fz, dt, 14);
        if (gap) {
          // over the sill and down the other side
          const tc = win.c - side * 0.7;
          const tx = win.axis === 'x' ? along : tc, tz = win.axis === 'x' ? tc : along;
          this.climb = { t: 0, from: { x: this.x, y: this.y, z: this.z }, mid: { x: fx, z: fz }, sill: win.base + win.y0, to: { x: tx, z: tz, y: w.groundAt(tx, tz, 0.3, win.base + win.y0 - 0.3) } };
          this.state = 'chase'; this.path = null;
          break;
        }
        // smash a way through: boards first (if his tool can), then one side's glass and post
        if (this.cd > 0) break;
        const tool = this.heldItem, def = tool ? ITEMS[tool] : null;
        const order = [8, 9, 10, 0, 1, 6, 2, 3, 7, 4, 5];
        const pi = order.find((i) => win.parts[i] && !win.parts[i].broken && (win.parts[i].kind !== 'board' || BREAKS_BOARDS.has(tool)));
        if (pi === undefined || !def || !BREAKS_WINDOWS.has(def.mat)) { this.skipWin = { i: this.winGoal, t: 12 }; this.state = 'chase'; break; }
        this.act('swing');
        this.cd = (def.cd || 0.6) + 0.25;
        g.hostHitWindow(this.winGoal, pi, tool, -side * (win.axis === 'z' ? 1 : 0), -side * (win.axis === 'x' ? 1 : 0), this.id);
        break;
      }
      case 'chase': {
        const tgt = this.targetPlayer();
        if (!tgt) { this.giveUp(this.hitT < 4 ? SAY.got : undefined); break; } // knocked out (or left)
        // never chase empty-handed while there's a weapon to be had
        if (!isWeaponType(this.heldItem)) {
          const wpnId = this.pickWeapon();
          if (wpnId) { this.armGoal = wpnId; this.armT = 0; this.armBest = undefined; this.approach = null; this.state = 'arm'; this.path = null; break; }
        }
        const vis = this.track(tgt);
        if (vis) this.engaged = true; // seen you with his weapon in hand: the chase is on
        const before = { x: this.x, z: this.z };
        // only once the chase is on: he gives up when you're far enough off his property, he's run far enough,
        // or he's lost you for long enough (fetching his weapon doesn't count)
        // (losing you doesn't end it here: he goes to where he last saw you, then where you were heading,
        // and searches; only that search can end in giving up)
        if (this.engaged && offProperty(tgt) > 14) { this.giveUp(); break; }
        const d = Math.hypot(tgt.x - this.x, tgt.z - this.z);
        // grab a better weapon he runs past, then carry on
        this.grabT = (this.grabT || 0) - dt;
        if (this.grabT <= 0) {
          this.grabT = 1;
          const better = this.spotBetterWeapon();
          if (better) { this.armGoal = better.id; this.armT = 0; this.state = 'arm'; this.path = null; break; }
          // a window between him and you that's much quicker than the way round
          const wi = this.windowShortcut(vis ? tgt : this.lastKnown);
          if (wi !== null) { this.winGoal = wi; this.winT = 0; this.state = 'window'; this.path = null; break; }
        }
        if (this.skipWin) { this.skipWin.t -= dt; if (this.skipWin.t <= 0) this.skipWin = null; }
        const held = this.heldItem ? ITEMS[this.heldItem] : null;
        if (held && held.kind === 'throw') {
          // a grenade is thrown, never swung: back off if you're too close, pull the pin, then throw
          if (this.pinT > 0) {
            this.stop(); this.face(this.lastKnown.x, this.lastKnown.z, dt, 16);
            this.pinT -= dt;
            if (this.pinT <= 0) {
              const at = vis ? tgt : { ...this.lastKnown, vx: 0, vz: 0 };
              this.act('grenade'); this.cd = 1.0; this.heldItem = null; g.hostIntruderGrenade(this, at);
              this.armGoal = this.pickWeapon(); this.armT = 0; this.armBest = undefined; this.approach = null;
              if (this.armGoal) { this.state = 'arm'; this.path = null; }
            }
            break;
          }
          if ((vis || this.lastSeenT < 1.5) && d < 3.5) {
            // too close to throw: back away while keeping his eyes on you
            const ax = this.x - tgt.x, az = this.z - tgt.z, al = Math.hypot(ax, az) || 1, step = RUN * 0.8 * dt;
            this.mvx = (ax / al) * step; this.mvz = (az / al) * step; this.moveSpeed = RUN * 0.8;
            this.face(tgt.x, tgt.z, dt, 16);
            break;
          }
          if (vis && d < 13 && Math.abs((tgt.y || 0) - this.y) < 2 && this.cd <= 0) {
            this.stop(); this.face(tgt.x, tgt.z, dt, 16);
            this.act('use'); this.pinT = 0.55; // the pin comes out
            g.hostFx('pin', this.x, this.z);
            break;
          }
        }
        // throw his weapon at you: you're nearly dead, or there's another one close by to grab right after
        this.tossT = (this.tossT || 0) - dt;
        if (held && held.kind === 'melee' && vis && d > 3 && d < 10 && Math.abs((tgt.y || 0) - this.y) < 1.5 && this.tossT <= 0 && this.cd <= 0) {
          this.tossT = 1.2;
          const spare = [...g.items.values()].find((it) => isWeaponType(it.type) && Math.hypot(it.x - this.x, it.z - this.z) < 6 && Math.abs(it.y - this.y) < 1.4 && !(it.container && !w.isContainerOpen(it.container)));
          const low = (tgt.hp ?? 100) <= 35;
          if ((low && Math.random() < 0.6) || (spare && Math.random() < 0.35)) {
            this.stop(); this.face(tgt.x, tgt.z, dt, 20);
            this.act('grenade'); this.cd = 0.9;
            g.hostIntruderToss(this, tgt);
            this.heldItem = null;
            this.armGoal = spare ? spare.id : this.pickWeapon(); this.armT = 0; this.armBest = undefined; this.approach = null;
            if (this.armGoal) { this.state = 'arm'; this.path = null; }
            break;
          }
        }
        const wpn = this.weaponDef();
        const range = wpn.hit ? Math.min(1.6, 0.75 + wpn.hit.len * 0.75) : 0.95;
        if (vis && d < range && Math.abs((tgt.y || 0) - this.y) < 1 && !(held && held.kind === 'throw')) { this.strikeAt(tgt, dt); break; }
        let goal = vis ? { x: tgt.x, z: tgt.z, y: tgt.y || 0 } : this.predicted || this.lastKnown;
        let reached = this.runTo(goal.x, goal.z, goal.y, RUN, dt, vis ? range * 0.7 : 0.6);
        if (!vis) {
          const gd = Math.hypot(goal.x - this.x, goal.z - this.z) + Math.abs((goal.y || 0) - this.y);
          if (this.goalBest === undefined || gd < this.goalBest - 0.3) { this.goalBest = gd; this.goalT = 0; }
          this.goalT = (this.goalT || 0) + dt;
          if (this.goalT > 5) { reached = true; this.goalT = 0; this.goalBest = undefined; }
        } else { this.goalBest = undefined; this.goalT = 0; }
        if (reached && !vis) {
          this.goalBest = undefined;
          if (!this.predicted) {
            // lost you at the last spot he saw you: keep going the way you were heading
            const vl = Math.hypot(this.lastVel.x, this.lastVel.z);
            const k = vl > 0.3 ? Math.min(9, vl * 2.2) / vl : 0;
            this.predicted = { x: this.lastKnown.x + this.lastVel.x * k, z: this.lastKnown.z + this.lastVel.z * k, y: this.lastKnown.y };
            if (k === 0) { this.state = 'search'; this.timer = 0; }
          } else { this.state = 'search'; this.timer = 0; }
          this.path = null;
        }
        if (this.engaged) this.chaseDist += Math.hypot(this.x + (this.mvx || 0) - before.x, this.z + (this.mvz || 0) - before.z);
        break;
      }
      case 'search': {
        // look around where he lost you: a few nearby spots, turning to scan at each, before giving up
        const tgt = this.targetPlayer();
        if (this.track(tgt)) { this.state = 'chase'; this.path = null; this.searchPt = null; break; }
        // looks a while before giving up; longer if he never got to chase you with his weapon
        if (this.timer > (this.engaged ? 9 : 22)) { this.searchPt = null; this.giveUp(); break; }
        if (!this.searchPt) {
          const a = rand(0, Math.PI * 2), r = rand(1.5, 4);
          this.searchPt = { x: this.lastKnown.x + Math.cos(a) * r, z: this.lastKnown.z + Math.sin(a) * r, y: this.lastKnown.y, look: 0 };
          this.path = null;
        }
        const sp = this.searchPt;
        if (sp.look > 0) {
          this.stop();
          this.rot = wrapAngle(this.rot + dt * 2.4);
          sp.look -= dt;
          if (sp.look <= 0) this.searchPt = null;
        } else if (this.runTo(sp.x, sp.z, sp.y, RUN * 0.6, dt, 0.6) || this.stuckT > 1) sp.look = 1.3;
        break;
      }
      case 'return': {
        // back home, then life as usual (random rooms and items, locking up)
        if (!this.home) this.home = this.randomRoomPoint();
        if (this.runTo(this.home.x, this.home.z, w.levels?.[this.home.level]?.base ?? 0, this.def.walk * 1.5, dt, 0.5) && w.roomAt(this.x, this.z, this.y)) {
          this.state = 'wander'; this.wander = null; this.home = null; this.lockT = 1;
        }
        break;
      }
      default: this.state = 'wander';
    }
  }

  /** Called on a new host after migration: rebuild a sane AI state from replicated data. */
  resumeAsHost() {
    this.path = null;
    this.tx = this.x; this.tz = this.z;
    if (this.dead) return;
    this.state = 'wander'; this.target = null; this.strike = null;
  }

  // ================= NETWORK =================
  snap() {
    let flags = 0;
    if (this.dead) flags |= 8;
    if (this.lit) flags |= 2;
    return [this.id, Math.max(0, TYPE_CODES.indexOf(this.type)), +this.x.toFixed(2), +this.z.toFixed(2), +this.y.toFixed(2), +this.rot.toFixed(2),
      Math.round(this.hp), flags, this.actionSeq, ACTIONS.indexOf(this.actionName), +this.animSpeed.toFixed(1), this.heldItem || '', +(this.pitch || 0).toFixed(2)];
  }
  applySnap(s, first = false) {
    this.tx = s[2]; this.tz = s[3]; this.ty = s[4]; this.trot = s[5];
    if (first) { this.x = this.tx; this.z = this.tz; this.y = this.ty; this.rot = this.trot; }
    if (s[6] < this.hp) flashRig(this.rig);
    this.hp = s[6];
    const f = s[7];
    this.dead = !!(f & 8);
    this.lit = !!(f & 2);
    this.netSpeed = s[10];
    if (this.dead && !(this.rig.rag && this.rig.rag.active) && !this.ragDone) { this.ragDone = true; this.startRag(0, 0.5, 0, -1, 'torso'); }
    this.heldItem = s[11] || null;
    this.pitch = +s[12] || 0;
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
    a.crouch = damp(a.crouch, 0, 6, dt);
    a.dead = this.dead ? 1 : 0;
    a.pitch = damp(a.pitch || 0, this.pitch || 0, 10, dt);
    const want = this.dead ? null : this.heldItem;
    if (r.heldType !== want) setHeld(r, want, makeItemMesh);
    a.hold = !!want;
    if (this.lit && want === 'flashlight') {
      // his flashlight beam, from the hand, pointing where he faces (a little down)
      const L = this.game.world.npcLight;
      r.handR.getWorldPosition(L.position);
      L.target.position.set(L.position.x + Math.sin(this.rot) * 8, L.position.y - 1.6, L.position.z + Math.cos(this.rot) * 8);
      L.intensity = 40;
    }
    animateRig(r, dt);
    if (this.game.isHost && this.strike) this.checkStrike();
    if (this.game.isHost && this.lit && this.heldItem === 'chainsaw' && !this.dead) this.sawContact(dt);
  }
}

