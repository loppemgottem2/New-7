// Small math + 2D collision helpers shared by every module.

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
export const rand = (a, b) => a + Math.random() * (b - a);
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export function wrapAngle(a) {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}
export function angDamp(a, b, lambda, dt) {
  return a + wrapAngle(b - a) * (1 - Math.exp(-lambda * dt));
}

/** Slab test: parametric entry t (0..1) where segment hits the rect, or -1. */
export function segRectT(x1, z1, x2, z2, r, pad = 0) {
  const dx = x2 - x1, dz = z2 - z1;
  let t0 = 0, t1 = 1;
  const minX = r.x0 - pad, maxX = r.x1 + pad, minZ = r.z0 - pad, maxZ = r.z1 + pad;
  if (Math.abs(dx) < 1e-9) {
    if (x1 < minX || x1 > maxX) return -1;
  } else {
    let a = (minX - x1) / dx, b = (maxX - x1) / dx;
    if (a > b) { const t = a; a = b; b = t; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return -1;
  }
  if (Math.abs(dz) < 1e-9) {
    if (z1 < minZ || z1 > maxZ) return -1;
  } else {
    let a = (minZ - z1) / dz, b = (maxZ - z1) / dz;
    if (a > b) { const t = a; a = b; b = t; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return -1;
  }
  return t0;
}

/** Push-out vector for a circle overlapping an axis aligned rect, or null. */
export function circleRect(x, z, rad, r) {
  const cx = clamp(x, r.x0, r.x1), cz = clamp(z, r.z0, r.z1);
  const dx = x - cx, dz = z - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= rad * rad) return null;
  if (d2 > 1e-10) {
    const d = Math.sqrt(d2);
    return [(dx / d) * (rad - d), (dz / d) * (rad - d)];
  }
  const l = x - r.x0, ri = r.x1 - x, t = z - r.z0, b = r.z1 - z;
  const m = Math.min(l, ri, t, b);
  if (m === l) return [-(l + rad), 0];
  if (m === ri) return [ri + rad, 0];
  if (m === t) return [0, -(t + rad)];
  return [0, b + rad];
}

export function circleOverlapsRect(x, z, rad, r) {
  const cx = clamp(x, r.x0, r.x1), cz = clamp(z, r.z0, r.z1);
  const dx = x - cx, dz = z - cz;
  return dx * dx + dz * dz < rad * rad;
}

export function pointInRect(x, z, r, pad = 0) {
  return x >= r.x0 - pad && x <= r.x1 + pad && z >= r.z0 - pad && z <= r.z1 + pad;
}

/** Tiny binary heap used by A*. */
export class MinHeap {
  constructor() { this.a = []; this.p = []; }
  get size() { return this.a.length; }
  push(v, pr) {
    const a = this.a, p = this.p;
    a.push(v); p.push(pr);
    let i = a.length - 1;
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (p[j] <= p[i]) break;
      [a[i], a[j]] = [a[j], a[i]];
      [p[i], p[j]] = [p[j], p[i]];
      i = j;
    }
  }
  pop() {
    const a = this.a, p = this.p;
    const top = a[0];
    const lv = a.pop(), lp = p.pop();
    if (a.length) {
      a[0] = lv; p[0] = lp;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < a.length && p[l] < p[m]) m = l;
        if (r < a.length && p[r] < p[m]) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m], a[i]];
        [p[i], p[m]] = [p[m], p[i]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Free the GPU memory of everything under `root` (geometries and materials), except pieces that are
 * shared through a cache (marked userData.shared). Textures are left alone: they're all shared.
 */
export function disposeTree(root) {
  if (!root) return;
  root.traverse((o) => {
    if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) if (!m.userData.shared) m.dispose();
  });
}
