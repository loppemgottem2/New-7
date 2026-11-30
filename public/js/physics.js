// Limb hitboxes (capsules) and verlet ragdolls for the humanoid rigs.
import * as THREE from 'three';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1);

/** Closest distance between segments p1-q1 and p2-q2. */
export function segSegDist(p1, q1, p2, q2) {
  const d1x = q1.x - p1.x, d1y = q1.y - p1.y, d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x, d2y = q2.y - p2.y, d2z = q2.z - p2.z;
  const rx = p1.x - p2.x, ry = p1.y - p2.y, rz = p1.z - p2.z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  let s, t;
  if (a <= 1e-9 && e <= 1e-9) { s = t = 0; }
  else if (a <= 1e-9) { s = 0; t = Math.min(1, Math.max(0, f / e)); }
  else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-9) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
    else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const den = a * e - b * b;
      s = den !== 0 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
      else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
    }
  }
  const x = p1.x + d1x * s - (p2.x + d2x * t), y = p1.y + d1y * s - (p2.y + d2y * t), z = p1.z + d1z * s - (p2.z + d2z * t);
  return Math.sqrt(x * x + y * y + z * z);
}

/** World positions of the 15 joints used by hitboxes and ragdolls. */
export function jointPositions(rig, out = []) {
  rig.root.updateMatrixWorld(true);
  const W = (obj, x = 0, y = 0, z = 0) => obj.localToWorld(new THREE.Vector3(x, y, z));
  const [L, R] = rig.arms;
  const [LL, RL] = rig.legs;
  out[0] = W(rig.hips, 0, 0.02, 0);
  out[1] = W(rig.spine, 0, 0.42, 0);
  out[2] = W(rig.head, 0, 0.11, 0);
  out[3] = W(L.shoulder); out[4] = W(L.elbow); out[5] = W(L.hand, 0, -0.02, 0);
  out[6] = W(R.shoulder); out[7] = W(R.elbow); out[8] = W(R.hand, 0, -0.02, 0);
  out[9] = W(LL.hip); out[10] = W(LL.knee); out[11] = W(LL.knee, 0, -0.4, 0);
  out[12] = W(RL.hip); out[13] = W(RL.knee); out[14] = W(RL.knee, 0, -0.4, 0);
  return out;
}

const CAPS = [
  // part, a, b, radius
  ['head', 2, 2, 0.125], ['torso', 0, 1, 0.17],
  ['arm', 3, 4, 0.06], ['arm', 4, 5, 0.055], ['arm', 6, 7, 0.06], ['arm', 7, 8, 0.055],
  ['leg', 9, 10, 0.08], ['leg', 10, 11, 0.068], ['leg', 12, 13, 0.08], ['leg', 13, 14, 0.068],
];

/** Capsule hitboxes for every limb: [{part, a, b, r}] in world space. */
export function limbCapsules(rig) {
  const j = rig.rag && rig.rag.active ? rig.rag.p : jointPositions(rig);
  return CAPS.map(([part, a, b, r]) => ({ part, a: j[a], b: j[b], r }));
}

/** Test a capsule (weapon) against a rig's limbs. Returns the part hit, or null. */
export function capsuleHitsRig(A, B, r, rig) {
  let best = null, bd = Infinity;
  for (const c of limbCapsules(rig)) {
    const d = segSegDist(A, B, c.a, c.b) - (r + c.r);
    if (d < 0 && d < bd) { bd = d; best = c.part; }
  }
  return best;
}

/** Sphere vs rig limbs. */
export function sphereHitsRig(center, r, rig) {
  return capsuleHitsRig(center, center, r, rig);
}

// =====================================================================
// Ragdoll
const BONES = [[0, 1], [1, 2], [1, 3], [1, 6], [3, 6], [0, 9], [0, 12], [9, 12], [3, 4], [4, 5], [6, 7], [7, 8], [9, 10], [10, 11], [12, 13], [13, 14]];
// extra braces keep the torso and neck from folding
const BRACES = [[3, 0], [6, 0], [9, 1], [12, 1], [2, 3], [2, 6], [3, 9], [6, 12]];
// joint limits (minimum distances): no full folding at elbows/knees, head stays off the hips
const LIMITS = [[3, 5, 0.18], [6, 8, 0.18], [9, 11, 0.36], [12, 14, 0.36], [2, 0, 0.5], [5, 1, 0.12], [8, 1, 0.12]];
const RADII = [0.13, 0.15, 0.12, 0.06, 0.05, 0.05, 0.06, 0.05, 0.05, 0.075, 0.06, 0.06, 0.075, 0.06, 0.06];
const LINKED = new Set([...BONES, ...BRACES].flatMap(([a, b]) => [`${a}_${b}`, `${b}_${a}`]));

/**
 * Start a ragdoll from the rig's current pose.
 * impulse: {x,y,z} velocity added to all joints (more on the hit part). dur < 0 = stays down (death).
 */
export function startRagdoll(rig, world, impulse = { x: 0, y: 0, z: 0 }, dur = -1, part = 'torso') {
  const p = jointPositions(rig).map((v) => v.clone());
  const prev = p.map((v) => v.clone());
  const dt = 1 / 60;
  const hitIdx = part === 'head' ? [2] : part === 'leg' ? [10, 13, 11, 14] : part === 'arm' ? [4, 7, 5, 8] : [0, 1];
  p.forEach((v, i) => {
    const k = hitIdx.includes(i) ? 1.1 : 0.85; // the hit part only a little faster, so it doesn't fling away from the body
    prev[i].x -= impulse.x * k * dt; prev[i].y -= impulse.y * k * dt; prev[i].z -= impulse.z * k * dt;
  });
  const cons = [...BONES, ...BRACES].map(([a, b]) => [a, b, p[a].distanceTo(p[b])]);
  // never sink below the floor the body started on
  const minY = world ? world.groundAt(p[0].x, p[0].z, 0.3, Math.min(p[11].y, p[14].y) + 0.3) : 0;
  rig.rag = { active: true, p, prev, cons, world, t: 0, dur, acc: 0, minY, rest: rig.rag?.rest || saveRest(rig) };
}

function saveRest(rig) {
  const objs = [rig.root, rig.body, rig.hips, rig.spine, rig.head, ...rig.arms.flatMap((a) => [a.shoulder, a.elbow, a.hand]), ...rig.legs.flatMap((l) => [l.hip, l.knee])];
  return objs.map((o) => ({ o, pos: o.position.clone() }));
}

/** Step + pose the ragdoll. Returns false once it has finished (for timed knockdowns). */
export function updateRagdoll(rig, dt) {
  const rg = rig.rag;
  if (!rg || !rg.active) return false;
  rg.t += dt;
  if (rg.dur >= 0 && rg.t >= rg.dur) return false;
  if (rg.sleep) return true; // resting: keep the pose, no work
  rg.acc += Math.min(dt, 0.1);
  const h = 1 / 60;
  let n = 0;
  while (rg.acc >= h && n < 4) { stepRagdoll(rg, h); rg.acc -= h; n++; }
  if (n === 4) rg.acc = 0; // never spiral into catching up on slow frames
  poseFromRagdoll(rig);
  return true;
}

import { circleRect, segRectT, circleOverlapsRect } from './util.js';

/** Only the walls/furniture near the body (refreshed now and then), not the whole house. */
function nearRects(rg) {
  const c = rg.p[0];
  if (rg.near && Math.hypot(c.x - rg.nearAt.x, c.z - rg.nearAt.z) < 1.2) return rg.near;
  rg.nearAt = { x: c.x, z: c.z };
  rg.near = rg.world.rects.filter((r) => !r.door && r.x1 > c.x - 3 && r.x0 < c.x + 3 && r.z1 > c.z - 3 && r.z0 < c.z + 3);
  return rg.near;
}

function stepRagdoll(rg, h) {
  const { p, prev, world } = rg;
  const g = -14 * h * h;
  const near = world ? nearRects(rg) : [];
  let motion = 0;
  for (let i = 0; i < p.length; i++) {
    const v = p[i], o = prev[i];
    const damp = i === 2 ? 0.95 : 0.985; // the head settles quickly instead of wobbling about
    let vx = (v.x - o.x) * damp, vy = (v.y - o.y) * damp, vz = (v.z - o.z) * damp;
    // cap speed so nothing tunnels through walls or floors
    const sp = Math.hypot(vx, vy, vz), cap = 0.16;
    if (sp > cap) { vx *= cap / sp; vy *= cap / sp; vz *= cap / sp; }
    motion = Math.max(motion, sp);
    o.copy(v);
    v.x += vx; v.y += vy + g; v.z += vz;
    // a joint may not cross a wall
    for (const r of near) {
      if (!r.active || r.h < v.y || r.y0 > v.y) continue;
      if (segRectT(o.x, o.z, v.x, v.z, r) >= 0) { v.x = o.x; v.z = o.z; break; }
    }
  }
  for (let it = 0; it < 10; it++) {
    for (const [a, b, len] of rg.cons) {
      const pa = p[a], pb = p[b];
      _a.subVectors(pb, pa);
      const d = _a.length() || 1e-6;
      const k = ((d - len) / d) * 0.5;
      pa.addScaledVector(_a, k); pb.addScaledVector(_a, -k);
    }
    for (const [a, b, min] of LIMITS) {
      const pa = p[a], pb = p[b];
      _a.subVectors(pb, pa);
      const d = _a.length() || 1e-6;
      if (d < min) { const k = ((d - min) / d) * 0.5; pa.addScaledVector(_a, k); pb.addScaledVector(_a, -k); }
    }
    if (it % 2 === 0) {
      // limbs can't pass through each other
      for (let a = 0; a < p.length; a++) {
        for (let b = a + 1; b < p.length; b++) {
          if (LINKED.has(`${a}_${b}`)) continue;
          const min = (RADII[a] + RADII[b]) * 0.85;
          _a.subVectors(p[b], p[a]);
          const d = _a.length();
          if (d < min && d > 1e-6) { const k = ((d - min) / d) * 0.5; p[a].addScaledVector(_a, k); p[b].addScaledVector(_a, -k); }
        }
      }
    }
  }
  // world: walls, floor/furniture tops, ceiling (once per step, nearby rects only)
  for (let i = 0; i < p.length; i++) {
    const v = p[i], r = RADII[i];
    if (!world) { if (v.y < r) v.y = r; continue; }
    const feet = v.y - r;
    let gy = 0;
    for (const rc of near) {
      if (!rc.active) continue;
      if (rc.h > feet + 0.3 && rc.y0 < feet + r * 2) {
        const push = circleRect(v.x, v.z, r, rc);
        if (push) { v.x += push[0]; v.z += push[1]; }
      } else if (rc.h <= feet + 0.3 && rc.h > gy && rc.h < 90 && circleOverlapsRect(v.x, v.z, r * 0.6, rc)) gy = rc.h;
    }
    const pt = { x: v.x, z: v.z };
    world.doorPush(pt, r, feet, feet + r * 2);
    v.x = pt.x; v.z = pt.z;
    gy = Math.max(gy, rg.minY) + r;
    if (v.y < gy) {
      v.y = gy;
      const o = prev[i];
      o.x = v.x - (v.x - o.x) * 0.6; o.z = v.z - (v.z - o.z) * 0.6; // ground friction
    }
    const cy = world.ceilAt(v.x, v.z, v.y - 0.5) - r;
    if (v.y > cy) v.y = cy;
  }
  // floors and walls can push single joints away: pull the bones back to length so no limb or head ever
  // ends up detached from the body
  for (let it = 0; it < 3; it++) {
    for (const [a, b, len] of rg.cons) {
      const pa = p[a], pb = p[b];
      _a.subVectors(pb, pa);
      const d = _a.length() || 1e-6;
      if (Math.abs(d - len) < 0.005) continue;
      const k = (d - len) / d;
      // the head and hands/feet are light: they move to the body, not the other way round
      const wb = (b === 2 || b === 5 || b === 8 || b === 11 || b === 14) ? 0.85 : 0.5;
      pa.addScaledVector(_a, k * (1 - wb)); pb.addScaledVector(_a, -k * wb);
    }
  }
  // a body that has come to rest goes to sleep (costs nothing until something touches it)
  rg.still = motion < 0.004 ? (rg.still || 0) + h : 0;
  if (rg.still > 0.6) rg.sleep = true;
}

function basis(xAxis, yAxis, zAxis, pos) {
  _m.makeBasis(xAxis, yAxis, zAxis);
  _q.setFromRotationMatrix(_m);
  return new THREE.Matrix4().compose(pos, _q, _s);
}
function ortho(y, zRef) {
  const yy = y.clone().normalize();
  let z = zRef.clone().addScaledVector(yy, -zRef.dot(yy));
  if (z.lengthSq() < 1e-6) z = new THREE.Vector3(0, 0, 1).addScaledVector(yy, -yy.z);
  z.normalize();
  const x = new THREE.Vector3().crossVectors(yy, z).normalize();
  return [x, yy, z];
}
function setWorld(obj, worldM) {
  obj.parent.updateMatrixWorld(true);
  _m.copy(obj.parent.matrixWorld).invert().multiply(worldM);
  _m.decompose(obj.position, obj.quaternion, _c);
  obj.updateMatrixWorld(true);
}

/** Pose the rig's bones from the ragdoll joints. */
function poseFromRagdoll(rig) {
  const p = rig.rag.p;
  rig.root.position.set(0, 0, 0); rig.root.rotation.set(0, 0, 0);
  rig.body.position.set(0, 0, 0); rig.body.rotation.set(0, 0, 0);
  rig.root.updateMatrixWorld(true);
  const up = _b.subVectors(p[1], p[0]).clone().normalize();
  let left = new THREE.Vector3().subVectors(p[9], p[12]);
  left.addScaledVector(up, -left.dot(up));
  if (left.lengthSq() < 1e-6) left.set(1, 0, 0);
  left.normalize();
  const fwd = new THREE.Vector3().crossVectors(left, up).normalize();
  setWorld(rig.hips, basis(left, up, fwd, p[0].clone().addScaledVector(up, -0.02)));
  let sl = new THREE.Vector3().subVectors(p[3], p[6]);
  sl.addScaledVector(up, -sl.dot(up));
  if (sl.lengthSq() < 1e-6) sl.copy(left);
  sl.normalize();
  const sf = new THREE.Vector3().crossVectors(sl, up).normalize();
  setWorld(rig.spine, basis(sl, up, sf, p[0].clone().addScaledVector(up, 0.02)));
  const hu = new THREE.Vector3().subVectors(p[2], p[1]).normalize();
  const [hx, hy, hz] = ortho(hu, sf);
  setWorld(rig.head, basis(hx, hy, hz, p[2].clone().addScaledVector(hy, -0.11)));
  const limb = (obj, a, b) => {
    const dir = new THREE.Vector3().subVectors(p[b], p[a]);
    const [x, y, z] = ortho(dir.negate(), fwd);
    setWorld(obj, basis(x, y, z, p[a]));
  };
  const [L, R] = rig.arms, [LL, RL] = rig.legs;
  limb(L.shoulder, 3, 4); limb(L.elbow, 4, 5);
  limb(R.shoulder, 6, 7); limb(R.elbow, 7, 8);
  limb(LL.hip, 9, 10); limb(LL.knee, 10, 11);
  limb(RL.hip, 12, 13); limb(RL.knee, 13, 14);
}

/** End the ragdoll: restore bone offsets. Returns where the body ended up ({x,y,z,yaw}). */
export function stopRagdoll(rig) {
  const rg = rig.rag;
  if (!rg || !rg.active) return null;
  const p = rg.p;
  const res = { x: p[0].x, y: Math.min(p[11].y, p[14].y) - 0.06, z: p[0].z, yaw: 0 };
  const left = new THREE.Vector3().subVectors(p[9], p[12]);
  res.yaw = Math.atan2(-left.z, left.x); // facing direction from the hip line
  // put every bone back exactly as built: rest offsets, no leftover twist, no squash
  for (const { o, pos } of rg.rest) { o.position.copy(pos); o.quaternion.identity(); o.scale.set(1, 1, 1); }
  rig.root.updateMatrixWorld(true);
  rig.rag = { active: false, rest: rg.rest };
  return res;
}
