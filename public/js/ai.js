// The Neighbor: the one intruder per house.
// He walks around the house, opens and closes doors and flips light switches at random, picks up items,
// and uses them: flashlight on in the dark, sodas and first aid kits on himself, practice swings with tools.
// He doesn't attack yet.
// The host runs hostUpdate(); every client renders via renderUpdate().
import { buildHumanoid, INTRUDER_LOOKS, animateRig, startAction, setHeld, flashRig, disposeRig } from './character.js';
import { makeItemMesh, ITEMS } from './items.js';
import { angDamp, damp, pick, rand, clamp, wrapAngle } from './util.js';
import { startRagdoll, updateRagdoll, stopRagdoll } from './physics.js';

export const TYPES = {
  neighbor: { name: 'The Neighbor' },
};
export const TYPE_CODES = ['neighbor'];
const ACTIONS = [null, 'swing', 'lift', 'use', 'grenade'];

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
    this.cd = 0; this.timer = 0; this.thinkT = 0; this.ignoreT = 0;
    this.fiddleT = rand(6, 16); this.lockT = rand(4, 8); this.lockGoal = null;
    this.wander = null; this.wanderT = 0;
    this.stuckT = 0; this.lastPos = { x, z };
    this.downT = 0;
    this.heldItem = null; this.itemGoal = null; this.lit = false; this.useT = rand(8, 16);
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
    // heavier weapons and harder hits send him further (knock = how heavy the weapon is)
    const heavy = hit ? hit.knock || 0 : 0;
    const force = Math.min(9.5, 1.6 + amount / 20 + heavy * 9 + (hit && hit.len ? hit.len * 2.2 : 0)) * (blast ? 1.4 : 1);
    this.lastImpulse = { x: dirx * force, y: blast ? force * 0.5 : 0.8 + force * 0.22, z: dirz * force, part: hit?.part || 'torso' };
    if (this.hp <= 0) {
      this.hp = 0;
      this.die(fromId);
      return;
    }
    // every hit staggers him (a split-second ragdoll); heavy hits can knock him over
    if (hit && this.downT <= 0) {
      const knockChance = blast ? 0.9 : (hit.knock || 0) * (0.6 + amount / 40);
      const down = Math.random() < knockChance;
      const dur = down ? rand(1.1, 1.8) : Math.min(0.9, 0.14 + force * 0.07);
      this.game.bcast({ e: 'rag', id: this.id, ix: +this.lastImpulse.x.toFixed(2), iy: +this.lastImpulse.y.toFixed(2), iz: +this.lastImpulse.z.toFixed(2), dur: +dur.toFixed(2), part: this.lastImpulse.part });
      this.downT = dur + (down ? 0.5 : 0.1);
    }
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
    this.cd -= dt; this.timer += dt; this.thinkT -= dt; this.lastSeenT += dt; this.ignoreT -= dt;
    if (this.downT > 0) {
      // knocked over / staggered: physics has the body, the brain waits
      this.downT -= dt;
      this.stop();
      this.kx = this.kz = 0;
      return;
    }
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
        if (Math.abs(wrapAngle(a - this.rot)) >= 1.3) continue;
        if (it.locked) {
          // it's his house: he unlocks it on his way through, if he's on the side with the lock
          const lk = it.lock;
          if (!lk || (this.x - lk.home.x) * lk.nx + (this.z - lk.home.z) * lk.nz <= 0) continue;
          this.game.hostSetInter(lk.id, false);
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
    if (Math.random() > 0.45 + this.diff * 0.3) return;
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
    this.game.hostSpawnItem(this.heldItem, this.x + Math.sin(this.rot) * 0.4, y + 0.02, this.z + Math.cos(this.rot) * 0.4, { lit: this.heldItem === 'flashlight' && this.lit });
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
      // flashlight: on in the dark, off once the room is lit (checked now and then, not every frame)
      if (this.useT <= 0) {
        this.useT = rand(0.6, 1.4);
        const dark = w.isDark(this.x, this.z, this.y) || !w.roomAt(this.x, this.z, this.y);
        if (dark !== this.lit && Math.random() < 0.8) this.lit = dark;
      }
      return;
    }
    this.lit = false;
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
    if (held.kind === 'melee' && this.useT <= 0 && this.moveSpeed < 0.3) {
      // a practice swing (it doesn't hit anyone)
      this.useT = rand(10, 22);
      this.act('swing'); this.cd = held.cd + 0.5;
    }
  }

  think(dt) {
    const g = this.game, w = g.world;
    this.useItem(dt);
    switch (this.state) {
      case 'wander': {
        this.wanderT -= dt;
        if (!this.wander || this.wanderT <= 0) { this.wander = this.randomRoomPoint(); this.wanderT = rand(5, 10); this.path = null; }
        if (this.navTo(this.wander.x, this.wander.z, this.def.walk, dt, 99, 0.35, this.wander.level)) this.stop();
        if (this.planLock(dt)) break;
        if (this.timer > 2.5) {
          this.timer = 0;
          if (!this.heldItem && Math.random() < 0.55) {
            const it = this.findItem();
            if (it) { this.itemGoal = it.id; this.state = 'getItem'; this.path = null; }
          } else if (this.heldItem && Math.random() < 0.07) this.dropItem();
        }
        break;
      }
      case 'getItem': {
        const it = g.items.get(this.itemGoal);
        if (!it || this.heldItem || (it.container && !w.isContainerOpen(it.container))) { this.state = 'wander'; break; }
        if (Math.hypot(it.x - this.x, it.z - this.z) < 0.75) {
          this.stop();
          this.act('lift');
          g.bcast({ e: 'idel', id: it.id });
          this.heldItem = it.type;
          this.state = 'wander'; this.timer = 0;
        } else this.navTo(it.x, it.z, this.def.walk * 1.4, dt, 99, 0.5, w.levelOf(it.y));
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
      default: this.state = 'wander';
    }
  }

  /** Called on a new host after migration: rebuild a sane AI state from replicated data. */
  resumeAsHost() {
    this.path = null;
    this.tx = this.x; this.tz = this.z;
    if (this.dead) return;
    this.state = 'wander'; this.target = null;
  }

  // ================= NETWORK =================
  snap() {
    let flags = 0;
    if (this.dead) flags |= 8;
    if (this.lit) flags |= 2;
    return [this.id, Math.max(0, TYPE_CODES.indexOf(this.type)), +this.x.toFixed(2), +this.z.toFixed(2), +this.y.toFixed(2), +this.rot.toFixed(2),
      Math.round(this.hp), flags, this.actionSeq, ACTIONS.indexOf(this.actionName), +this.animSpeed.toFixed(1), this.heldItem || ''];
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
    a.carry = false;
    a.crouch = damp(a.crouch, 0, 6, dt);
    a.dead = this.dead ? 1 : 0;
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
  }
}

