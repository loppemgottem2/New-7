// Breakable windows: four glass panes and four frame posts per window. Smash the glass and chop the
// posts off with a hard tool; the pieces break into a few big chunks that fall with simple physics.
// Once every pane and post is gone you can climb through.
import * as THREE from 'three';

const _box = new THREE.Box3();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const MAX_DEBRIS = 140;

/** Tools that can break windows: anything metal or hard wood (not fists or the soft broom). */
export const BREAKS_WINDOWS = new Set(['wood', 'pan', 'metal', 'blade']);
/** Boards nailed over a window only come off with a proper tool. */
export const BREAKS_BOARDS = new Set(['hammer', 'axe', 'chainsaw', 'machete']);

const rnd = (a, b) => a + Math.random() * (b - a);

/**
 * Build the breakable parts of one window (called while the house is built).
 * `box` is World.box, so pieces land in the current group like the rest of the trim.
 */
export function buildBreakableWindow(world, axis, c, o, glassMat, postMat) {
  const len = o.a1 - o.a0, mid = (o.a0 + o.a1) / 2;
  const H = o.y1 - o.y0, ym = (o.y0 + o.y1) / 2, hl = len / 2, hh = H / 2;
  const at = (along, y, w, h, d, mat) => (axis === 'x'
    ? world.box(w, h, d, mat, along, y, c, world.cur, false)
    : world.box(d, h, w, mat, c, y, along, world.cur, false));
  const parts = [];
  for (const sa of [-1, 1]) {
    for (const sb of [-1, 1]) {
      const m = at(mid + (sa * hl) / 2, ym + (sb * hh) / 2, hl - 0.02, hh - 0.02, 0.02, glassMat);
      m.castShadow = false;
      parts.push({ kind: 'glass', mesh: m, w: hl - 0.02, h: hh - 0.02, hp: 1, broken: false });
    }
  }
  // the posts: the vertical one above and below the cross, the horizontal one left and right of it
  const posts = [
    [mid, ym + hh / 2, 0.04, hh, 'v'], [mid, ym - hh / 2, 0.04, hh, 'v'],
    [mid - hl / 2, ym, hl, 0.04, 'h'], [mid + hl / 2, ym, hl, 0.04, 'h'],
  ];
  for (const [along, y, w, h, dir] of posts) {
    const m = at(along, y, w, h, 0.04, postMat);
    m.castShadow = false;
    parts.push({ kind: 'post', mesh: m, len: dir === 'v' ? h : w, dir, th: 0.04, dp: 0.04, hp: 1, broken: false });
  }
  // which side is inside the house (the Neighbor boards windows up from in there)
  const probe = (s) => (axis === 'x' ? world.isInside(mid, c + s * 0.4) : world.isInside(c + s * 0.4, mid));
  const inSign = probe(-1) ? -1 : probe(1) ? 1 : -1;
  // three boards he can nail across the inside once it's broken (not there to begin with)
  if (!world.boardMat) { world.boardMat = new THREE.MeshStandardMaterial({ color: '#8a6a44', roughness: 0.85 }); world.boardMat.userData.shared = true; }
  const wood = world.boardMat;
  for (const f of [0.22, 0.52, 0.82]) {
    const bl = len + 0.24;
    const m = at(mid, o.y0 + H * f, bl, 0.14, 0.025, wood);
    if (axis === 'x') m.position.z += inSign * 0.075; else m.position.x += inSign * 0.075;
    m.rotation[axis === 'x' ? 'z' : 'x'] = (Math.random() - 0.5) * 0.16;
    m.visible = false;
    parts.push({ kind: 'board', mesh: m, len: bl, dir: 'h', th: 0.14, dp: 0.025, hp: 3, broken: true });
  }
  world.breakWins.push({ axis, c, a0: o.a0, a1: o.a1, y0: o.y0, y1: o.y1, base: world.yb, parts, glassMat, postMat, inSign });
}

export const windowMethods = {
  /** Which unbroken window part does the swing capsule (A->B, radius r) touch? */
  windowHit(A, B, r, prevB) {
    const segs = prevB ? [[A, B], [prevB, B]] : [[A, B]];
    for (const [P, Q] of segs) {
      for (let s = 0; s <= 10; s++) {
        _v.lerpVectors(P, Q, s / 10);
        for (let wi = 0; wi < this.breakWins.length; wi++) {
          const win = this.breakWins[wi];
          const along = win.axis === 'x' ? _v.x : _v.z, across = win.axis === 'x' ? _v.z : _v.x;
          if (Math.abs(across - win.c) > 0.4 || along < win.a0 - 0.3 || along > win.a1 + 0.3) continue;
          for (let pi = 0; pi < win.parts.length; pi++) {
            const p = win.parts[pi];
            if (p.broken) continue;
            if (!p.box) { p.mesh.updateMatrixWorld(true); p.box = new THREE.Box3().setFromObject(p.mesh); }
            _box.copy(p.box).expandByScalar(r);
            if (_box.containsPoint(_v)) return { w: wi, p: pi, part: p };
          }
        }
      }
    }
    return null;
  },

  windowPartCenter(wi, pi) {
    const p = this.breakWins[wi]?.parts[pi];
    if (!p) return null;
    return p.mesh.getWorldPosition(new THREE.Vector3());
  },

  /** Break one pane or post: hide it and drop a few big chunks. (dx, dz) = direction of the blow. */
  breakWindowPart(wi, pi, dx = 0, dz = 0, chunks = true) {
    const win = this.breakWins[wi];
    const p = win?.parts[pi];
    if (!p || p.broken) return null;
    p.broken = true;
    p.hp = 0;
    p.mesh.visible = false;
    if (chunks) {
      p.mesh.updateMatrixWorld(true);
      const center = p.mesh.getWorldPosition(new THREE.Vector3());
      // the blow pushes the pieces through to the far side, unless it came from straight along the wall
      const n = win.axis === 'x' ? { x: 0, z: Math.sign(dz) || 1 } : { x: Math.sign(dx) || 1, z: 0 };
      const baseQ = new THREE.Quaternion().setFromEuler(_e.set(0, win.axis === 'x' ? 0 : -Math.PI / 2, 0));
      if (p.kind === 'glass') this.shatterPane(win, p, center, baseQ, n);
      else this.splitPost(win, p, center, baseQ, n, p.kind === 'board' ? 'flat' : null);
    }
    return p.kind;
  },

  /** Put a part back (the Neighbor nailing a board on). */
  repairWindowPart(wi, pi) {
    const p = this.breakWins[wi]?.parts[pi];
    if (!p || !p.broken) return null;
    p.broken = false;
    p.hp = p.kind === 'board' ? 3 : 1;
    p.mesh.visible = true;
    p.box = null;
    return p.kind;
  },

  /** Broken somewhere and not fully boarded up yet. */
  windowNeedsBoards(win) {
    return win.parts.some((p) => p.kind !== 'board' && p.broken) && win.parts.some((p) => p.kind === 'board' && p.broken);
  },

  windowStates() {
    return this.breakWins.map((w) => w.parts.reduce((m, p, i) => (p.broken ? m | (1 << i) : m), 0));
  },
  applyWindowStates(states) {
    if (!Array.isArray(states)) return;
    states.forEach((mask, wi) => {
      const win = this.breakWins[wi];
      if (!win) return;
      win.parts.forEach((p, pi) => { if (mask & (1 << pi)) this.breakWindowPart(wi, pi, 0, 0, false); else this.repairWindowPart(wi, pi); });
    });
  },

  // ---------------- chunks
  shatterPane(win, p, center, baseQ, n) {
    // 3-4 big shards: a fan of triangles around a random point, sometimes two merged into one piece
    const hw = p.w / 2, hh = p.h / 2;
    const cx = rnd(-hw * 0.45, hw * 0.45), cy = rnd(-hh * 0.45, hh * 0.45);
    const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
    let polys = corners.map((k, i) => [[cx, cy], k, corners[(i + 1) % 4]]);
    if (Math.random() < 0.6) {
      const i = Math.floor(Math.random() * 4);
      const a = polys[i], b = polys[(i + 1) % 4];
      polys = polys.filter((x) => x !== a && x !== b);
      polys.push([[cx, cy], a[1], a[2], b[2]]);
    }
    for (const poly of polys) {
      const gx = poly.reduce((s, q) => s + q[0], 0) / poly.length, gy = poly.reduce((s, q) => s + q[1], 0) / poly.length;
      const sh = new THREE.Shape();
      poly.forEach(([x, y], i) => (i ? sh.lineTo(x - gx, y - gy) : sh.moveTo(x - gx, y - gy)));
      sh.closePath();
      const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelEnabled: false });
      geo.translate(0, 0, -0.006);
      const off = new THREE.Vector3(gx, gy, 0).applyQuaternion(baseQ);
      this.addChunk(geo, p.mesh.material, center.clone().add(off), baseQ, n, 'flat', 0.006, 0.12);
    }
  },

  splitPost(win, p, center, baseQ, n, rest = null) {
    // 2-3 chunks of the post, cut at random points (never tiny)
    const L = p.len, cuts = [];
    const count = Math.random() < 0.55 ? 2 : 3;
    for (let tries = 0; cuts.length < count - 1 && tries < 20; tries++) {
      const t = rnd(0.14, L - 0.14);
      if (cuts.every((c) => Math.abs(c - t) > 0.14)) cuts.push(t);
    }
    cuts.sort((a, b) => a - b);
    const edges = [0, ...cuts, L];
    for (let i = 0; i < edges.length - 1; i++) {
      const s0 = edges[i], s1 = edges[i + 1], seg = s1 - s0, m = (s0 + s1) / 2 - L / 2;
      const th = p.th || 0.04, dp = p.dp || 0.04;
      const geo = p.dir === 'v' ? new THREE.BoxGeometry(th, seg - 0.005, dp) : new THREE.BoxGeometry(seg - 0.005, th, dp);
      const off = (p.dir === 'v' ? new THREE.Vector3(0, m, 0) : new THREE.Vector3(m, 0, 0)).applyQuaternion(baseQ);
      this.addChunk(geo, p.mesh.material, center.clone().add(off), baseQ, n, rest || (p.dir === 'v' ? 'postV' : 'postH'), rest === 'flat' ? dp / 2 : th / 2, Math.min(0.15, seg / 2));
    }
  },

  addChunk(geo, mat, pos, q, n, rest, thick, rad) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    // start just off the wall on the side it's pushed to, so the wall doesn't catch it
    mesh.position.copy(pos).add(new THREE.Vector3(n.x, 0, n.z).multiplyScalar(0.14 + Math.max(0.05, rad) * 0.6));
    mesh.quaternion.copy(q);
    this.scene.add(mesh);
    const ch = {
      mesh, rest, thick, rad: Math.max(0.05, rad),
      v: new THREE.Vector3(n.x * rnd(0.8, 2.4) + rnd(-0.5, 0.5) * Math.abs(n.z), rnd(0, 1.4), n.z * rnd(0.8, 2.4) + rnd(-0.5, 0.5) * Math.abs(n.x)),
      w: new THREE.Vector3(rnd(-7, 7), rnd(-4, 4), rnd(-7, 7)),
      landed: false, settleT: 0, target: null, sleep: false,
    };
    this.debris.push(ch);
    while (this.debris.length > MAX_DEBRIS) {
      const old = this.debris.shift();
      this.scene.remove(old.mesh); old.mesh.geometry.dispose();
    }
  },

  /** Resting pose: glass lies flat, posts lie on their side. */
  restQuat(ch) {
    const yaw = Math.random() * Math.PI * 2;
    if (ch.rest === 'flat') return new THREE.Quaternion().setFromEuler(_e.set(Math.random() < 0.5 ? -Math.PI / 2 : Math.PI / 2, 0, yaw, 'XYZ'));
    if (ch.rest === 'postV') return new THREE.Quaternion().setFromEuler(_e.set(Math.PI / 2, yaw, 0, 'YXZ'));
    return new THREE.Quaternion().setFromEuler(_e.set(0, yaw, 0, 'YXZ'));
  },

  updateDebris(dt) {
    dt = Math.min(dt, 0.05);
    for (const ch of this.debris) {
      if (ch.sleep) continue;
      const m = ch.mesh, half = ch.thick;
      if (!ch.landed) {
        ch.v.y -= 9.8 * dt;
        // walls and furniture stop it sideways
        const p = { x: m.position.x, z: m.position.z };
        this.moveCircle(p, ch.rad * 0.6, m.position.y - 0.1, ch.v.x * dt, ch.v.z * dt, 0.2);
        if (Math.abs(p.x - (m.position.x + ch.v.x * dt)) > 1e-3) ch.v.x *= -0.25;
        if (Math.abs(p.z - (m.position.z + ch.v.z * dt)) > 1e-3) ch.v.z *= -0.25;
        m.position.x = p.x; m.position.z = p.z;
        m.position.y += ch.v.y * dt;
        _q.setFromEuler(_e.set(ch.w.x * dt, ch.w.y * dt, ch.w.z * dt));
        m.quaternion.premultiply(_q);
        const g = this.groundAt(m.position.x, m.position.z, ch.rad, m.position.y);
        if (m.position.y - half - 0.02 <= g) {
          m.position.y = g + half + 0.02;
          if (ch.v.y < -2.2) {
            // bounce a little, lose most of the speed
            ch.v.y *= -0.28; ch.v.x *= 0.55; ch.v.z *= 0.55; ch.w.multiplyScalar(0.45);
            if (this.onDebrisHit) this.onDebrisHit(ch, m.position);
          } else {
            ch.landed = true; ch.target = this.restQuat(ch);
            ch.v.set(ch.v.x * 0.5, 0, ch.v.z * 0.5);
            ch.floor = g;
          }
        }
      } else {
        // slide to a stop and tip over into its resting pose
        ch.settleT += dt;
        ch.v.x *= Math.exp(-7 * dt); ch.v.z *= Math.exp(-7 * dt);
        const p = { x: m.position.x, z: m.position.z };
        this.moveCircle(p, ch.rad * 0.6, ch.floor + 0.02, ch.v.x * dt, ch.v.z * dt, 0.2);
        m.position.x = p.x; m.position.z = p.z;
        m.quaternion.slerp(ch.target, 1 - Math.exp(-10 * dt));
        m.position.y += (ch.floor + half + 0.003 - m.position.y) * (1 - Math.exp(-12 * dt));
        if (ch.settleT > 0.6) { m.quaternion.copy(ch.target); m.position.y = ch.floor + half + 0.003; ch.sleep = true; }
      }
    }
  },

  clearDebris() {
    for (const ch of this.debris || []) { this.scene.remove(ch.mesh); ch.mesh.geometry.dispose(); }
    this.debris = [];
  },

  /** A point in a window opening where the glass (or post) there is gone and no board covers it. */
  windowOpenAt(x, z, y) {
    for (const win of this.breakWins) {
      const along = win.axis === 'x' ? x : z, across = win.axis === 'x' ? z : x;
      if (Math.abs(across - win.c) > 0.3 || along < win.a0 || along > win.a1) continue;
      const yy = y - win.base;
      if (yy < win.y0 || yy > win.y1) continue;
      if (win.parts.some((p) => p.kind === 'board' && !p.broken)) return false;
      const mid = (win.a0 + win.a1) / 2, ym = (win.y0 + win.y1) / 2;
      // panes: 0 left-bottom, 1 left-top, 2 right-bottom, 3 right-top
      const pane = (along < mid ? 0 : 2) + (yy < ym ? 0 : 1);
      return win.parts[pane].broken;
    }
    return false;
  },

  /**
   * The biggest gap in a window that a person can squeeze through (at least 0.55 m wide and 0.75 m
   * tall, starting at the sill), or null. Panes: 0 left-bottom, 1 left-top, 2 right-bottom, 3 right-top;
   * posts: 4 upper vertical, 5 lower vertical, 6 left horizontal, 7 right horizontal.
   */
  windowGaps(win) {
    // nailed-on boards block the whole window until they're knocked off
    if (win.parts.some((p) => p.kind === 'board' && !p.broken)) return [];
    const b = (...ids) => ids.every((i) => win.parts[i].broken);
    const mid = (win.a0 + win.a1) / 2, H = win.y1 - win.y0;
    const cands = [
      [b(0, 1, 2, 3, 4, 5, 6, 7), win.a0, win.a1, H],
      [b(0, 1, 6), win.a0, mid, H],
      [b(2, 3, 7), mid, win.a1, H],
      [b(0, 2, 5), win.a0, win.a1, H / 2],
      [b(0), win.a0, mid, H / 2],
      [b(2), mid, win.a1, H / 2],
    ];
    return cands.filter(([ok, a0, a1, h]) => ok && a1 - a0 >= 0.55 && h >= 0.75).map(([, a0, a1, h]) => ({ a0, a1, h }));
  },

  /**
   * Standing (or jumping) at a window with a big enough gap, facing it: where the climb goes. Works from
   * below too, as long as the sill is within jumping reach (an upstairs window from the outside stairs).
   */
  climbTarget(pos, dir) {
    for (const win of this.breakWins) {
      const sill = win.base + win.y0;
      if (pos.y < sill - 1.6 || pos.y > sill + 0.3) continue;
      const along = win.axis === 'x' ? pos.x : pos.z, across = win.axis === 'x' ? pos.z : pos.x;
      const off = across - win.c;
      if (Math.abs(off) > 0.9) continue;
      const s = Math.sign(off) || 1;
      const hl = Math.hypot(dir.x, dir.z) || 1;
      const facing = ((win.axis === 'x' ? dir.z : dir.x) / hl) * -s;
      if (facing < 0.25) continue;
      const gap = this.windowGaps(win).find((g) => along > g.a0 - 0.15 && along < g.a1 + 0.15);
      if (!gap) continue;
      const a = gap.a1 - gap.a0 > 0.5 ? Math.min(gap.a1 - 0.25, Math.max(gap.a0 + 0.25, along)) : (gap.a0 + gap.a1) / 2;
      const tc = win.c - s * 0.6;
      const tx = win.axis === 'x' ? a : tc, tz = win.axis === 'x' ? tc : a;
      const ty = this.groundAt(tx, tz, 0.3, sill - 0.3);
      const mx = win.axis === 'x' ? a : win.c, mz = win.axis === 'x' ? win.c : a;
      return { to: { x: tx, y: ty, z: tz }, mid: { x: mx, z: mz }, sill };
    }
    return null;
  },
};
