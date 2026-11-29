// Grid based A* pathfinding for intruders.
import { MinHeap, clamp } from './util.js';

export class NavGrid {
  /**
   * @param {{x0:number,x1:number,z0:number,z1:number}} bounds
   * @param {number} cell
   */
  constructor(bounds, cell, rects, clearance) {
    this.b = bounds;
    this.cell = cell;
    this.w = Math.ceil((bounds.x1 - bounds.x0) / cell);
    this.h = Math.ceil((bounds.z1 - bounds.z0) / cell);
    this.blocked = new Uint8Array(this.w * this.h);
    for (const r of rects) {
      const x0 = r.x0 - clearance, x1 = r.x1 + clearance, z0 = r.z0 - clearance, z1 = r.z1 + clearance;
      const i0 = clamp(Math.floor((x0 - bounds.x0) / cell), 0, this.w - 1);
      const i1 = clamp(Math.floor((x1 - bounds.x0) / cell), 0, this.w - 1);
      const j0 = clamp(Math.floor((z0 - bounds.z0) / cell), 0, this.h - 1);
      const j1 = clamp(Math.floor((z1 - bounds.z0) / cell), 0, this.h - 1);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const cx = bounds.x0 + (i + 0.5) * cell, cz = bounds.z0 + (j + 0.5) * cell;
          if (cx > x0 && cx < x1 && cz > z0 && cz < z1) this.blocked[j * this.w + i] = 1;
        }
      }
    }
    // border cells are blocked
    for (let i = 0; i < this.w; i++) { this.blocked[i] = 1; this.blocked[(this.h - 1) * this.w + i] = 1; }
    for (let j = 0; j < this.h; j++) { this.blocked[j * this.w] = 1; this.blocked[j * this.w + this.w - 1] = 1; }
    this.dyn = new Uint8Array(this.w * this.h); // live obstacles (open door panels)
    this.g = new Float32Array(this.w * this.h);
    this.came = new Int32Array(this.w * this.h);
    this.stamp = new Uint32Array(this.w * this.h);
    this.closed = new Uint32Array(this.w * this.h);
    this.run = 0;
  }
  ci(x) { return Math.floor((x - this.b.x0) / this.cell); }
  cj(z) { return Math.floor((z - this.b.z0) / this.cell); }
  cx(i) { return this.b.x0 + (i + 0.5) * this.cell; }
  cz(j) { return this.b.z0 + (j + 0.5) * this.cell; }
  inBounds(i, j) { return i >= 0 && j >= 0 && i < this.w && j < this.h; }
  free(i, j) { return this.inBounds(i, j) && !this.blocked[j * this.w + i] && !this.dyn[j * this.w + i]; }

  /** Replace the live obstacles with these segments [{ax,az,bx,bz}], inflated by clearance. */
  setDynamicSegments(segs, clearance) {
    this.dyn.fill(0);
    for (const s of segs) {
      const x0 = Math.min(s.ax, s.bx) - clearance, x1 = Math.max(s.ax, s.bx) + clearance;
      const z0 = Math.min(s.az, s.bz) - clearance, z1 = Math.max(s.az, s.bz) + clearance;
      const ex = s.bx - s.ax, ez = s.bz - s.az, L2 = ex * ex + ez * ez || 1;
      for (let j = Math.max(0, this.cj(z0)); j <= Math.min(this.h - 1, this.cj(z1)); j++) {
        for (let i = Math.max(0, this.ci(x0)); i <= Math.min(this.w - 1, this.ci(x1)); i++) {
          const px = this.cx(i), pz = this.cz(j);
          let t = ((px - s.ax) * ex + (pz - s.az) * ez) / L2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          if (Math.hypot(px - (s.ax + ex * t), pz - (s.az + ez * t)) < clearance) this.dyn[j * this.w + i] = 1;
        }
      }
    }
  }
  isFreeWorld(x, z) { return this.free(this.ci(x), this.cj(z)); }

  /** Nearest free cell to (i, j) via expanding rings. */
  nearestFree(i, j, maxR = 12) {
    if (this.free(i, j)) return [i, j];
    for (let r = 1; r <= maxR; r++) {
      let best = null, bd = 1e9;
      for (let dj = -r; dj <= r; dj++) {
        for (let di = -r; di <= r; di++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
          if (this.free(i + di, j + dj)) {
            const d = di * di + dj * dj;
            if (d < bd) { bd = d; best = [i + di, j + dj]; }
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  /** Straight-line walkability on the grid (for path smoothing). */
  lineFree(x1, z1, x2, z2) {
    const d = Math.hypot(x2 - x1, z2 - z1);
    const steps = Math.ceil(d / (this.cell * 0.5));
    for (let s = 0; s <= steps; s++) {
      const t = steps ? s / steps : 0;
      if (!this.isFreeWorld(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t)) return false;
    }
    return true;
  }

  findPath(sx, sz, gx, gz, maxIter = 9000) {
    const s = this.nearestFree(this.ci(sx), this.cj(sz));
    const g = this.nearestFree(this.ci(gx), this.cj(gz));
    if (!s || !g) return null;
    const W = this.w;
    const start = s[1] * W + s[0], goal = g[1] * W + g[0];
    if (start === goal) return [{ x: gx, z: gz }];
    const run = ++this.run;
    const heap = new MinHeap();
    this.g[start] = 0; this.stamp[start] = run; this.came[start] = -1;
    const hfn = (idx) => {
      const i = idx % W, j = (idx / W) | 0;
      const dx = Math.abs(i - g[0]), dz = Math.abs(j - g[1]);
      return (dx + dz) + (Math.SQRT2 - 2) * Math.min(dx, dz);
    };
    heap.push(start, hfn(start));
    let found = false, iter = 0;
    const N = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    while (heap.size && iter++ < maxIter) {
      const cur = heap.pop();
      if (cur === goal) { found = true; break; }
      if (this.closed[cur] === run) continue;
      this.closed[cur] = run;
      const ci = cur % W, cj = (cur / W) | 0;
      for (const [di, dj, c] of N) {
        const ni = ci + di, nj = cj + dj;
        if (!this.free(ni, nj)) continue;
        if (di && dj && (!this.free(ci + di, cj) || !this.free(ci, cj + dj))) continue; // no corner cutting
        const n = nj * W + ni;
        if (this.closed[n] === run) continue;
        const ng = this.g[cur] + c;
        if (this.stamp[n] !== run || ng < this.g[n]) {
          this.stamp[n] = run; this.g[n] = ng; this.came[n] = cur;
          heap.push(n, ng + hfn(n));
        }
      }
    }
    if (!found) return null;
    const cells = [];
    for (let c = goal; c !== -1; c = this.came[c]) cells.push(c);
    cells.reverse();
    const pts = cells.map((c) => ({ x: this.cx(c % W), z: this.cz((c / W) | 0) }));
    // replace final point with exact goal if it's free
    if (this.isFreeWorld(gx, gz)) pts[pts.length - 1] = { x: gx, z: gz };
    // string pulling
    const out = [];
    let anchor = { x: sx, z: sz };
    let i = 0;
    while (i < pts.length) {
      let j = pts.length - 1;
      while (j > i && !this.lineFree(anchor.x, anchor.z, pts[j].x, pts[j].z)) j--;
      out.push(pts[j]);
      anchor = pts[j];
      i = j + 1;
    }
    return out;
  }

  /** Random free point inside a rect. */
  randomPointIn(r, margin = 0.4, tries = 40) {
    for (let t = 0; t < tries; t++) {
      const x = r.x0 + margin + Math.random() * (r.x1 - r.x0 - margin * 2);
      const z = r.z0 + margin + Math.random() * (r.z1 - r.z0 - margin * 2);
      if (this.isFreeWorld(x, z)) return { x, z };
    }
    const c = this.nearestFree(this.ci((r.x0 + r.x1) / 2), this.cj((r.z0 + r.z1) / 2));
    return c ? { x: this.cx(c[0]), z: this.cz(c[1]) } : { x: (r.x0 + r.x1) / 2, z: (r.z0 + r.z1) / 2 };
  }
}
