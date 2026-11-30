// Rigid-body physics for the movable furniture (chairs, stools, boxes, lamps...), run by the host.
// Each piece is a box body that falls, slides, collides and tips over on its edges and corners like a
// real object. Walls, floors and fixed furniture are static boxes made from the world's collision rects.
import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { furnShape } from './world.js';

const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

export class FurniturePhysics {
  constructor(world) {
    this.world = world;
    this.cw = null;
    this.ver = -1;
    this.doors = [];
  }

  /** (Re)build the physics world for the current house. */
  ensure() {
    const w = this.world;
    if (this.cw && this.ver === w.houseVersion) return;
    this.ver = w.houseVersion;
    const cw = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.8, 0) });
    cw.allowSleep = true;
    cw.broadphase = new CANNON.SAPBroadphase(cw);
    cw.solver.iterations = 10;
    cw.defaultContactMaterial.friction = 0.45;
    cw.defaultContactMaterial.restitution = 0.12;
    // the ground
    const ground = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Plane() });
    ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    cw.addBody(ground);
    // walls, floors between stories, fixed furniture: only near the house
    this.doors = [];
    const near = (r) => r.x1 > w.layout.x0 - 8 && r.x0 < w.layout.x1 + 8 && r.z1 > w.layout.z0 - 8 && r.z0 < w.layout.z1 + 10;
    for (const r of w.rects) {
      if (!near(r)) continue;
      const y0 = Math.max(0, r.y0), y1 = Math.min(r.h, 14);
      if (y1 - y0 < 0.02 || r.x1 - r.x0 < 0.01 || r.z1 - r.z0 < 0.01) continue;
      const b = new CANNON.Body({ type: r.door ? CANNON.Body.KINEMATIC : CANNON.Body.STATIC });
      b.addShape(new CANNON.Box(new CANNON.Vec3((r.x1 - r.x0) / 2, (y1 - y0) / 2, (r.z1 - r.z0) / 2)));
      b.position.set((r.x0 + r.x1) / 2, (y0 + y1) / 2, (r.z0 + r.z1) / 2);
      cw.addBody(b);
      if (r.door) this.doors.push({ b, r });
    }
    // the pieces themselves
    for (const f of w.furniture) {
      const body = new CANNON.Body({
        mass: f.mass,
        // a touch smaller than the model, so pieces tucked against walls or under tables don't start out stuck
        shape: new CANNON.Box(new CANNON.Vec3(f.half.x * 0.95, f.half.y, f.half.z * 0.95)),
        linearDamping: 0.08, angularDamping: 0.12,
        allowSleep: true, sleepSpeedLimit: 0.12, sleepTimeLimit: 0.6,
      });
      cw.addBody(body);
      f.body = body;
      this.place(f);
    }
    this.cw = cw;
  }

  /** Put a body where the piece is (after a reset, a new house, or taking over as host). */
  place(f) {
    const b = f.body;
    if (!b) return;
    const sh = furnShape(f);
    b.position.set(f.x, f.y + sh.lift, f.z);
    _q.setFromEuler(_e.set(f.rx, f.ry, f.rz));
    b.quaternion.set(_q.x, _q.y, _q.z, _q.w);
    b.velocity.set(f.vx || 0, f.vy || 0, f.vz || 0);
    b.angularVelocity.set(0, 0, 0);
    if (f.state === 'rest') b.sleep(); else b.wakeUp();
  }
  placeAll() { this.ensure(); for (const f of this.world.furniture) this.place(f); }

  /** A shove (players walking into it): adds velocity, low down so tall pieces can topple. */
  push(f, vx, vz) {
    const b = f.body;
    if (!b) return;
    b.wakeUp();
    const sh = furnShape(f);
    // push a little below the middle: tall, light pieces tip, heavy squat ones slide
    const at = new CANNON.Vec3(b.position.x, b.position.y - sh.height * 0.15, b.position.z);
    b.applyImpulse(new CANNON.Vec3(vx * b.mass, 0, vz * b.mass), at);
  }

  /** Thrown, blasted or knocked: set its velocity and give it some tumble. */
  launch(f, vx, vy, vz, spin = 4) {
    const b = f.body;
    if (!b) return;
    b.wakeUp();
    b.velocity.set(vx, vy, vz);
    b.angularVelocity.set((Math.random() - 0.5) * spin, (Math.random() - 0.5) * spin, (Math.random() - 0.5) * spin);
  }

  step(dt) {
    this.ensure();
    // nothing moving: nothing to simulate (every piece sleeps until something pushes it)
    if (!this.world.furniture.some((f) => f.body && f.body.sleepState !== CANNON.Body.SLEEPING)) return;
    for (const d of this.doors) d.b.collisionResponse = d.r.active;
    this.cw.step(1 / 60, Math.min(dt, 0.1), 3);
    for (const f of this.world.furniture) {
      const b = f.body;
      if (!b) continue;
      // never let a bad overlap fling a piece across the map
      const v = b.velocity, sp = v.length();
      if (sp > 12) v.scale(12 / sp, v);
      const av = b.angularVelocity, asp = av.length();
      if (asp > 14) av.scale(14 / asp, av);
      if (b.position.y > 30 || b.position.y < -2) { b.position.y = Math.max(0, Math.min(b.position.y, 3)); v.set(0, 0, 0); }
      const asleep = b.sleepState === CANNON.Body.SLEEPING;
      if (asleep && f.state === 'rest') continue;
      _q.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w);
      _e.setFromQuaternion(_q, 'XYZ');
      f.rx = _e.x; f.ry = _e.y; f.rz = _e.z;
      f.x = b.position.x; f.z = b.position.z;
      f.y = b.position.y - furnShape(f).lift;
      f.vx = b.velocity.x; f.vy = b.velocity.y; f.vz = b.velocity.z;
      f.state = asleep ? 'rest' : 'flying';
      if (asleep) f.hit = false;
      f.tx = f.x; f.ty = f.y; f.tz = f.z;
      f.dirty = true;
    }
  }
}
