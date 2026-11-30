// The neighborhood + the player's house: geometry, furniture, interactables, collision.
import * as THREE from 'three';
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';
import { NavGrid } from './nav.js';
import { compactHierarchy } from './merge.js';
import { circleRect, circleOverlapsRect, segRectT, pointInRect, clamp, disposeTree } from './util.js';
import { buildBreakableWindow, windowMethods } from './windows.js';

// Current house footprint (updated whenever a new house is built)
export const HOUSE = { x0: -8, x1: 8, z0: -24, z1: -12, wallH: 2.8, top: 2.8, kind: 'medium', name: 'Medium house' };
export const PLAYER_SPAWN = { x: 0, z: -4.6, yaw: Math.PI };
const SUN_H = (() => { const x = -0.55, z = 0.78, l = Math.hypot(x, z); return { x: x / l, z: z / l }; })();

const WALL_T = 0.15;

/** Split rect r into up to 4 rects that leave out the hole h. */
function cutRect(r, h) {
  if (!h || h.x1 <= r.x0 || h.x0 >= r.x1 || h.z1 <= r.z0 || h.z0 >= r.z1) return [r];
  const out = [];
  if (h.x0 > r.x0) out.push({ x0: r.x0, x1: h.x0, z0: r.z0, z1: r.z1 });
  if (h.x1 < r.x1) out.push({ x0: h.x1, x1: r.x1, z0: r.z0, z1: r.z1 });
  const xa = Math.max(r.x0, h.x0), xb = Math.min(r.x1, h.x1);
  if (h.z0 > r.z0) out.push({ x0: xa, x1: xb, z0: r.z0, z1: h.z0 });
  if (h.z1 < r.z1) out.push({ x0: xa, x1: xb, z0: h.z1, z1: r.z1 });
  return out;
}

// ---------- procedural textures
function canvasTex(w, h, draw, repeat = [1, 1]) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat[0], repeat[1]);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
function noise(g, w, h, base, amt, n = 4000, size = 2) {
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  for (let i = 0; i < n; i++) {
    const v = Math.random() * amt;
    g.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${v})` : `rgba(0,0,0,${v})`;
    g.fillRect(Math.random() * w, Math.random() * h, size, size);
  }
}
const TEX = {};
function makeTextures() {
  TEX.wood = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#96643e'; g.fillRect(0, 0, w, h);
    const rows = 8;
    for (let r = 0; r < rows; r++) {
      const off = (r % 2) * 90 + r * 37;
      for (let x = -720; x < w; x += 180) {
        const shade = 0.85 + Math.random() * 0.3;
        g.fillStyle = `rgb(${150 * shade | 0},${100 * shade | 0},${62 * shade | 0})`;
        g.fillRect(x + off, r * (h / rows), 180, h / rows);
        g.fillStyle = 'rgba(40,20,10,0.5)';
        g.fillRect(x + off, r * (h / rows), 2, h / rows);
      }
      g.fillStyle = 'rgba(40,20,10,0.6)';
      g.fillRect(0, r * (h / rows), w, 1.5);
    }
    for (let i = 0; i < 300; i++) {
      g.strokeStyle = `rgba(60,30,10,${Math.random() * 0.15})`;
      g.beginPath();
      const y = Math.random() * h;
      g.moveTo(0, y); g.lineTo(w, y + (Math.random() - 0.5) * 6); g.stroke();
    }
  }, [3, 3]);
  TEX.tile = canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#9aa3a8'; g.fillRect(0, 0, w, h);
    const n = 4, s = w / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const v = 215 + Math.random() * 25;
      g.fillStyle = (i + j) % 2 ? `rgb(${v},${v},${v - 5})` : `rgb(${v - 30},${v - 25},${v - 20})`;
      g.fillRect(i * s + 1.5, j * s + 1.5, s - 3, s - 3);
    }
  }, [6, 6]);
  TEX.bathTile = canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#8aa0a8'; g.fillRect(0, 0, w, h);
    const n = 8, s = w / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const v = 200 + Math.random() * 30;
      g.fillStyle = `rgb(${v - 20},${v},${v + 10})`;
      g.fillRect(i * s + 1, j * s + 1, s - 2, s - 2);
    }
  }, [4, 4]);
  TEX.carpet = canvasTex(128, 128, (g, w, h) => noise(g, w, h, '#7d8a9c', 0.12, 3000, 2), [5, 5]);
  TEX.carpet2 = canvasTex(128, 128, (g, w, h) => noise(g, w, h, '#a58f7a', 0.12, 3000, 2), [5, 5]);
  TEX.lightWood = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#e8cda6'; g.fillRect(0, 0, w, h);
    const rows = 8;
    for (let r = 0; r < rows; r++) {
      const off = (r % 2) * 90 + r * 37;
      for (let x = -720; x < w; x += 180) {
        const s = 0.92 + Math.random() * 0.12;
        g.fillStyle = `rgb(${232 * s | 0},${205 * s | 0},${166 * s | 0})`;
        g.fillRect(x + off, r * (h / rows), 180, h / rows);
        g.fillStyle = 'rgba(120,80,40,0.35)';
        g.fillRect(x + off, r * (h / rows), 2, h / rows);
      }
      g.fillStyle = 'rgba(120,80,40,0.35)';
      g.fillRect(0, r * (h / rows), w, 1.5);
    }
  }, [3, 3]);
  TEX.marble = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#eeeae4'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 40; i++) {
      g.strokeStyle = `rgba(150,140,130,${0.08 + Math.random() * 0.12})`;
      g.lineWidth = 0.5 + Math.random() * 1.5;
      g.beginPath();
      let x = Math.random() * w, y = Math.random() * h;
      g.moveTo(x, y);
      for (let k = 0; k < 6; k++) { x += (Math.random() - 0.3) * 60; y += (Math.random() - 0.5) * 50; g.lineTo(x, y); }
      g.stroke();
    }
    g.fillStyle = 'rgba(0,0,0,0.12)';
    g.fillRect(0, 0, w, 2); g.fillRect(0, 0, 2, h); g.fillRect(w / 2, 0, 2, h); g.fillRect(0, h / 2, w, 2);
  }, [4, 4]);
  TEX.grime = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 26; i++) {
      const x = Math.random() * w, y = Math.random() * h, r = 10 + Math.random() * 34;
      const grd = g.createRadialGradient(x, y, 1, x, y, r);
      grd.addColorStop(0, `rgba(90,70,40,${0.05 + Math.random() * 0.08})`);
      grd.addColorStop(1, 'rgba(90,70,40,0)');
      g.fillStyle = grd; g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    for (let i = 0; i < 18; i++) { g.fillStyle = `rgba(70,55,35,${Math.random() * 0.1})`; g.fillRect(Math.random() * w, Math.random() * h * 0.3 + h * 0.7, 1 + Math.random() * 2, 10 + Math.random() * 40); }
  }, [2, 1]);
  TEX.concrete = canvasTex(128, 128, (g, w, h) => {
    noise(g, w, h, '#a4a19b', 0.1, 2500, 2);
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, 0, w, 2); g.fillRect(0, 0, 2, h);
  }, [1, 1]);
  TEX.grass = canvasTex(256, 256, (g, w, h) => {
    noise(g, w, h, '#4d6b34', 0.18, 9000, 2);
    for (let i = 0; i < 1500; i++) {
      g.fillStyle = `rgba(${90 + Math.random() * 40},${120 + Math.random() * 40},50,0.35)`;
      g.fillRect(Math.random() * w, Math.random() * h, 1, 3);
    }
  }, [60, 60]);
  TEX.asphalt = canvasTex(256, 256, (g, w, h) => noise(g, w, h, '#3a3b3e', 0.12, 9000, 2), [40, 2]);
  TEX.siding = canvasTex(64, 128, (g, w, h) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 16) {
      g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(0, y + 13, w, 3);
      g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillRect(0, y, w, 2);
    }
  }, [6, 2]);
  TEX.shingle = canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    for (let r = 0; r < 8; r++) {
      const off = (r % 2) * 8;
      for (let x = -16; x < w; x += 16) {
        const v = 180 + Math.random() * 75;
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.fillRect(x + off, r * 16, 15, 15);
      }
      g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(0, r * 16 + 14, w, 2);
    }
  }, [8, 4]);
  TEX.brick = canvasTex(128, 64, (g, w, h) => {
    g.fillStyle = '#d8d8d8'; g.fillRect(0, 0, w, h);
    for (let r = 0; r < 8; r++) {
      const off = (r % 2) * 16;
      for (let x = -32; x < w; x += 32) {
        const v = 170 + Math.random() * 80;
        g.fillStyle = `rgb(${v},${v * 0.9 | 0},${v * 0.85 | 0})`;
        g.fillRect(x + off + 1, r * 8 + 1, 30, 6);
      }
    }
  }, [4, 4]);
}

// ---------- material cache
const MATS = new Map();
function M(color, opts = {}) {
  const key = color + '|' + JSON.stringify(opts, (k, v) => (v && v.isTexture ? v.uuid : v));
  let m = MATS.get(key);
  if (!m) {
    const { rough = 0.85, metal = 0, map, emissive, ei, transparent, opacity, side, po } = opts;
    m = new THREE.MeshStandardMaterial({
      color, roughness: rough, metalness: metal, map: map || null,
      emissive: emissive || '#000000', emissiveIntensity: ei ?? 1,
      transparent: !!transparent, opacity: opacity ?? 1, side: side ?? THREE.FrontSide,
    });
    if (transparent) m.depthWrite = false;
    m.userData.shared = true;
    if (po) { m.polygonOffset = true; m.polygonOffsetFactor = -po; m.polygonOffsetUnits = -po * 2; }
    MATS.set(key, m);
  }
  return m;
}

const BOXG = new Map();
/** Invisible tap target on door locks (one material for all of them). */
const LOCK_HIT_MAT = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
LOCK_HIT_MAT.userData.shared = true;

function boxGeo(w, h, d) {
  const k = `${w}|${h}|${d}`;
  let g = BOXG.get(k);
  if (!g) { g = new THREE.BoxGeometry(w, h, d); g.userData.shared = true; BOXG.set(k, g); }
  return g;
}

export class World {
  constructor(scene, quality = 'med') {
    this.scene = scene;
    this.quality = quality;
    this.rects = [];
    this.surfaces = []; // outdoor ground types for footsteps: street, sidewalks, paths, porches, driveways
    this.breakWins = []; this.debris = [];
    this.rooms = [];
    this.inter = new Map();
    this.furniture = [];
    this.itemSpots = [];
    this.outsideItems = [];
    this.toolSpots = [];
    this.windows = [];
    this.unitBase = 0;
    this.yb = 0;
    this.unitBuild = false;
    this.inHouse = false;
    this.root = new THREE.Group();
    scene.add(this.root);
    this.dyn = new THREE.Group();
    scene.add(this.dyn);
    this.cur = this.root;
    makeTextures();
    this.buildEnvironment();
    this.buildGround();
    this.buildNeighborhood();
    this.mergeStatic(this.root);
    // explosion flash light (reused)
    this.flash = new THREE.PointLight('#ffb060', 0, 14, 1.5);
    scene.add(this.flash);
    // flashlight spotlight for the local player
    this.spot = new THREE.SpotLight('#fff3d6', 0, 22, 0.42, 0.45, 1.4);
    scene.add(this.spot, this.spot.target);
    // a thrown/dropped flashlight that's still switched on
    this.dropLight = new THREE.SpotLight('#fff3d6', 0, 16, 0.45, 0.5, 1.4);
    scene.add(this.dropLight, this.dropLight.target);
    // the Neighbor's flashlight
    this.npcLight = new THREE.SpotLight('#fff3d6', 0, 18, 0.42, 0.45, 1.4);
    scene.add(this.npcLight, this.npcLight.target);
    // flashlight beams cast shadows: their light stops at walls, doors and furniture instead of shining through
    for (const L of [this.spot, this.dropLight, this.npcLight]) {
      L.castShadow = true;
      L.shadow.mapSize.set(512, 512);
      L.shadow.bias = -0.0015;
      L.shadow.normalBias = 0.03;
      L.shadow.camera.near = 0.15;
      L.shadow.camera.far = L.distance;
      L.shadow.autoUpdate = false; // only redrawn while the light is on (see update)
    }
    this.flashT = 0;
    this.buildHouse({ kind: 'medium', seed: 1 });
  }

  // ---------------- helpers
  box(w, h, d, mat, x, y, z, parent = this.cur, isStatic = true) {
    const m = new THREE.Mesh(boxGeo(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData.static = isStatic;
    m.userData.shell = !!this.shellMode;
    parent.add(m);
    return m;
  }
  mesh(geo, mat, x, y, z, parent = this.cur, isStatic = true) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData.static = isStatic;
    m.userData.shell = !!this.shellMode;
    parent.add(m);
    return m;
  }
  /** Rect relative to the unit being built (h is a height above that unit's floor). h >= 90 = full height wall. */
  addRect(x0, z0, x1, z1, h = 99, extra = {}) {
    const yb = this.unitBuild ? this.yb : 0;
    if (h >= 90) return this.addRectAbs(x0, z0, x1, z1, 0, 99, extra);
    return this.addRectAbs(x0, z0, x1, z1, yb, yb + h, extra);
  }
  addRectAbs(x0, z0, x1, z1, y0, h, extra = {}) {
    const r = { x0: Math.min(x0, x1), x1: Math.max(x0, x1), z0: Math.min(z0, z1), z1: Math.max(z0, z1), y0, h, active: true, house: this.inHouse, ...extra };
    this.rects.push(r);
    return r;
  }
  /**
   * Collision for a fixed object: one box per visible part, exactly as big as that part (a bed's mattress
   * and headboard each get their own box, so you stand on the mattress, not at headboard height).
   * Parts that sit entirely inside a bigger part's box are skipped.
   */
  /**
   * Collision for a gable roof so you can stand and walk on it: thin strips stepping down each slope.
   * Ridge along x at z = cz, spanning x0..x1; each side runs `run` out from the ridge and drops `rise`.
   */
  roofStrips(x0, x1, cz, run, base, rise, n = 10) {
    for (const side of [1, -1]) {
      for (let k = 0; k < n; k++) {
        const u0 = (k / n) * run, u1 = ((k + 1) / n) * run;
        const h = base + rise * (1 - (k + 0.5) / n) + 0.08;
        const za = cz + side * u0, zb = cz + side * u1;
        this.addRectAbs(x0, Math.min(za, zb), x1, Math.max(za, zb), h - 0.3, h, { noNav: true, roof: true });
      }
    }
  }
  solid(obj, pad = 0, extra = {}) {
    obj.updateMatrixWorld(true);
    const boxes = [];
    obj.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      if (o.material && o.material.transparent && o.material.opacity < 0.05) return; // invisible tap targets
      const b = new THREE.Box3().setFromObject(o);
      if (b.isEmpty()) return;
      boxes.push(b);
    });
    boxes.sort((a, b) => (b.max.x - b.min.x) * (b.max.y - b.min.y) * (b.max.z - b.min.z) - (a.max.x - a.min.x) * (a.max.y - a.min.y) * (a.max.z - a.min.z));
    const kept = [];
    for (const b of boxes) {
      if (kept.some((k) => k.min.x <= b.min.x + 0.01 && k.min.y <= b.min.y + 0.01 && k.min.z <= b.min.z + 0.01 && k.max.x >= b.max.x - 0.01 && k.max.y >= b.max.y - 0.01 && k.max.z >= b.max.z - 0.01)) continue;
      kept.push(b);
    }
    let first = null;
    for (const b of kept) {
      const r = this.addRectAbs(b.min.x - pad, b.min.z - pad, b.max.x + pad, b.max.z + pad, b.min.y, b.max.y, extra);
      first = first || r;
    }
    return first;
  }
  group(x, z, rotY = 0, parent = this.cur, y = 0) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    parent.add(g);
    return g;
  }
  /** Item spot, y relative to the unit floor. */
  spot2(x, y, z, room, container = null) {
    this.itemSpots.push({ x, y: y + this.yb, z, room, container });
  }

  // ---------------- sky, fog, light

  buildEnvironment() {
    const scene = this.scene;
    const skyGeo = new THREE.SphereGeometry(320, 32, 16);
    const cols = [];
    const top = new THREE.Color('#1c2350'), mid = new THREE.Color('#b0607a'), hor = new THREE.Color('#f39a5c'), bot = new THREE.Color('#3a2a35');
    const pos = skyGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 320;
      const c = new THREE.Color();
      if (y > 0.35) c.copy(mid).lerp(top, Math.min(1, (y - 0.35) / 0.5));
      else if (y > 0.02) c.copy(hor).lerp(mid, (y - 0.02) / 0.33);
      else c.copy(hor).lerp(bot, Math.min(1, -y * 6));
      cols.push(c.r, c.g, c.b);
    }
    skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    const sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
    sky.renderOrder = -10;
    scene.add(sky);
    this.sky = sky;
    // sun disc
    const sun = new THREE.Mesh(new THREE.CircleGeometry(9, 24), new THREE.MeshBasicMaterial({ color: '#ffd9a0', fog: false }));
    const sunDir = new THREE.Vector3(-0.55, 0.32, 0.78).normalize();
    sun.position.copy(sunDir).multiplyScalar(300);
    sun.lookAt(0, 0, 0);
    scene.add(sun);
    this.sunMesh = sun;

    scene.fog = new THREE.Fog('#7b5a6a', 35, 190);
    const hemi = new THREE.HemisphereLight('#8a90c8', '#4a3a30', 0.55);
    scene.add(hemi);
    this.hemi = hemi;
    const dl = new THREE.DirectionalLight('#ffb27a', 2.6);
    dl.position.set(0 + sunDir.x * 40, sunDir.y * 40, -18 + sunDir.z * 40);
    dl.target.position.set(0, 0, -18);
    scene.add(dl, dl.target);
    dl.castShadow = this.quality !== 'low';
    const ms = this.quality === 'high' ? 2048 : 1024;
    dl.shadow.mapSize.set(ms, ms);
    const sc = dl.shadow.camera;
    sc.left = -20; sc.right = 20; sc.top = 20; sc.bottom = -20; sc.near = 1; sc.far = 100;
    dl.shadow.bias = -0.0005;
    dl.shadow.normalBias = 0.045;
    this.sun = dl;
    // stars (only visible at night)
    const sp = [];
    for (let i = 0; i < 700; i++) {
      const u = Math.random() * Math.PI * 2, v = Math.random() * 0.95 + 0.05;
      const r = Math.sqrt(1 - v * v);
      sp.push(Math.cos(u) * r * 300, v * 300, Math.sin(u) * r * 300);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: '#ffffff', size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.9, depthWrite: false }));
    this.stars.renderOrder = -9;
    this.stars.visible = false;
    scene.add(this.stars);
    this.hemiOut = 0.55; this.hemiIn = 0.26; this.windowMul = 1; this.exposure = 1.05;
  }

  /** midnight (moonlight), sunset, or day. */
  setTimeOfDay(t) {
    const P = {
      day: {
        sky: ['#3d7fd0', '#86bce9', '#d9ecf7', '#8a9a7a'], fog: ['#bdd3e4', 70, 280],
        hemi: ['#c4dcff', '#6e5e44'], hemiOut: 1.15, hemiIn: 0.42, sun: ['#fff3df', 3.3], dir: [-0.35, 0.85, 0.42],
        disc: ['#fffbe8', 8], stars: false, lamps: 0, windowMul: 1.7, exposure: 1.0,
      },
      sunset: {
        sky: ['#26306a', '#c46e86', '#f8a764', '#4a3540'], fog: ['#8f6a78', 40, 210],
        hemi: ['#9aa0d4', '#5a4838'], hemiOut: 0.8, hemiIn: 0.32, sun: ['#ffbb84', 2.9], dir: [-0.55, 0.32, 0.78],
        disc: ['#ffd9a0', 9], stars: false, lamps: 1.0, windowMul: 1.0, exposure: 1.12,
      },
      midnight: {
        sky: ['#02040b', '#081026', '#18213d', '#04050a'], fog: ['#0a0e1c', 25, 150],
        hemi: ['#4a5c94', '#121220'], hemiOut: 0.38, hemiIn: 0.12, sun: ['#a8bcff', 0.6], dir: [0.45, 0.6, 0.66],
        disc: ['#eef2ff', 5], stars: true, lamps: 2.4, windowMul: 0.3, exposure: 1.15,
      },
    }[t] || null;
    if (!P) return;
    this.timeOfDay = t;
    const [top, mid, hor, bot] = P.sky.map((c) => new THREE.Color(c));
    const pos = this.sky.geometry.attributes.position, col = this.sky.geometry.attributes.color;
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 320;
      if (y > 0.35) c.copy(mid).lerp(top, Math.min(1, (y - 0.35) / 0.5));
      else if (y > 0.02) c.copy(hor).lerp(mid, (y - 0.02) / 0.33);
      else c.copy(hor).lerp(bot, Math.min(1, -y * 6));
      col.setXYZ(i, c.r, c.g, c.b);
    }
    col.needsUpdate = true;
    this.scene.fog.color.set(P.fog[0]); this.scene.fog.near = P.fog[1]; this.scene.fog.far = P.fog[2];
    this.hemi.color.set(P.hemi[0]); this.hemi.groundColor.set(P.hemi[1]);
    this.hemiOut = P.hemiOut; this.hemiIn = P.hemiIn;
    this.hemi.intensity = P.hemiOut;
    this.sun.color.set(P.sun[0]); this.sun.intensity = P.sun[1];
    const d = new THREE.Vector3(...P.dir).normalize();
    this.sun.position.set(d.x * 40, d.y * 40, -18 + d.z * 40);
    this.sunMesh.position.copy(d).multiplyScalar(300);
    this.sunMesh.lookAt(0, 0, 0);
    this.sunMesh.material.color.set(P.disc[0]);
    this.sunMesh.scale.setScalar(P.disc[1] / 9);
    this.stars.visible = P.stars;
    if (this.lampMat) this.lampMat.emissiveIntensity = P.lamps;
    this.windowMul = P.windowMul;
    this.exposure = P.exposure;
  }

  setQuality(q) {
    this.quality = q;
    this.sun.castShadow = q !== 'low';
    const fs = q === 'high' ? 1024 : 512;
    for (const L of [this.spot, this.dropLight, this.npcLight]) {
      if (!L) continue;
      L.castShadow = q !== 'low';
      if (L.shadow.mapSize.x !== fs) { L.shadow.mapSize.set(fs, fs); if (L.shadow.map) { L.shadow.map.dispose(); L.shadow.map = null; } }
    }
    const ms = q === 'high' ? 2048 : 1024;
    if (this.sun.shadow.mapSize.x !== ms) {
      this.sun.shadow.mapSize.set(ms, ms);
      if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    }
  }

  // ---------------- ground + street
  buildGround() {
    const grass = this.mesh(new THREE.PlaneGeometry(240, 240), M('#ffffff', { map: TEX.grass, rough: 1 }), 0, 0, 0);
    grass.rotation.x = -Math.PI / 2;
    grass.castShadow = false;
    const road = this.mesh(new THREE.PlaneGeometry(240, 8), M('#ffffff', { map: TEX.asphalt, rough: 0.95, po: 1 }), 0, 0.012, 0);
    road.rotation.x = -Math.PI / 2;
    road.castShadow = false;
    this.surface(-120, 120, -4, 4, 'asphalt');
    for (const z of [-5, 5]) this.surface(-120, 120, z - 1, z + 1, 'concrete');
    const yellow = M('#e8c23a', { rough: 0.8, po: 3 });
    for (let x = -118; x < 118; x += 6) {
      const d = this.mesh(new THREE.PlaneGeometry(3, 0.15), yellow, x, 0.016, 0);
      d.rotation.x = -Math.PI / 2; d.castShadow = false;
    }
    const sideMat = M('#ffffff', { map: TEX.concrete, rough: 0.9 });
    for (const z of [-5, 5]) {
      const s = this.mesh(new THREE.PlaneGeometry(240, 2), sideMat, 0, 0.02, z);
      s.rotation.x = -Math.PI / 2; s.castShadow = false;
      s.material = M('#ffffff', { map: (() => { const t = TEX.concrete.clone(); t.needsUpdate = true; t.repeat.set(120, 1); return t; })(), rough: 0.9, po: 1 });
      const curb = this.box(240, 0.08, 0.15, M('#9c9a95'), 0, 0.04, z > 0 ? 4.0 : -4.0);
      curb.castShadow = false;
    }
    // invisible world bounds
    this.addRect(-80, -40, 80, -37, 99);
    this.addRect(-80, 33, 80, 36, 99);
    this.addRect(-80, -40, -77, 36, 99);
    this.addRect(77, -40, 80, 36, 99);
    // street lamps
    const pole = M('#2d2f33', { rough: 0.5, metal: 0.6 });
    const bulb = new THREE.MeshStandardMaterial({ color: '#fff2c8', emissive: '#ffd890', emissiveIntensity: 1.0 });
    this.lampMat = bulb;
    for (let x = -60; x <= 60; x += 24) {
      for (const z of [-4.4, 4.4]) {
        const xx = x + (z > 0 ? 12 : 0);
        this.mesh(new THREE.CylinderGeometry(0.07, 0.1, 5, 8), pole, xx, 2.5, z);
        const arm = this.box(0.08, 0.08, 1.0, pole, xx, 4.95, z + (z > 0 ? -0.45 : 0.45));
        arm.castShadow = false;
        this.box(0.35, 0.12, 0.25, pole, xx, 4.9, z + (z > 0 ? -0.9 : 0.9));
        this.box(0.28, 0.04, 0.18, bulb, xx, 4.83, z + (z > 0 ? -0.9 : 0.9)).castShadow = false;
        this.addRect(xx - 0.1, z - 0.1, xx + 0.1, z + 0.1, 5);
      }
    }
  }

  tree(x, z, s = 1) {
    const trunk = this.mesh(new THREE.CylinderGeometry(0.16 * s, 0.24 * s, 2.4 * s, 8), M('#5a3d25', { rough: 1 }), x, 1.2 * s, z);
    trunk.castShadow = true;
    const leaf = M(['#3f6a2c', '#4b7a33', '#36602a'][Math.floor(Math.random() * 3)], { rough: 1 });
    const geo = new THREE.IcosahedronGeometry(1.4 * s, 1);
    this.mesh(geo, leaf, x, 3.1 * s, z);
    this.mesh(geo, leaf, x + 0.7 * s, 2.7 * s, z + 0.3 * s).scale.setScalar(0.75);
    this.mesh(geo, leaf, x - 0.6 * s, 2.8 * s, z - 0.4 * s).scale.setScalar(0.7);
    this.mesh(geo, leaf, x, 4.0 * s, z).scale.setScalar(0.65);
    this.addRect(x - 0.2 * s, z - 0.2 * s, x + 0.2 * s, z + 0.2 * s, 2.4 * s);
  }

  bush(x, z, s = 1) {
    const g = new THREE.IcosahedronGeometry(0.55 * s, 1);
    const m = M('#3d6b2e', { rough: 1 });
    this.mesh(g, m, x, 0.4 * s, z).scale.set(1.2, 0.8, 1);
    this.mesh(g, m, x + 0.5 * s, 0.35 * s, z + 0.1).scale.set(0.9, 0.7, 0.9);
    this.addRect(x - 0.55 * s, z - 0.45 * s, x + 0.9 * s, z + 0.45 * s, 0.75 * s);
  }

  car(x, z, rotY, color) {
    const g = this.group(x, z, rotY);
    const paint = M(color, { rough: 0.35, metal: 0.4 });
    const glass = M('#1a2230', { rough: 0.1, metal: 0.5 });
    const tire = M('#151515', { rough: 0.9 });
    this.box(1.8, 0.6, 4.2, paint, 0, 0.6, 0, g);
    this.box(1.6, 0.55, 2.2, paint, 0, 1.17, -0.2, g);
    this.box(1.62, 0.42, 2.0, glass, 0, 1.18, -0.2, g);
    this.box(1.5, 0.45, 0.05, glass, 0, 1.17, 0.92, g);
    this.box(1.5, 0.12, 0.05, M('#fff3c0', { emissive: '#000000' }), 0, 0.68, 2.11, g);
    this.box(1.5, 0.1, 0.05, M('#a01010', { rough: 0.4 }), 0, 0.72, -2.11, g);
    const wg = new THREE.CylinderGeometry(0.34, 0.34, 0.25, 14);
    for (const [wx, wz] of [[-0.85, 1.35], [0.85, 1.35], [-0.85, -1.35], [0.85, -1.35]]) {
      const w = this.mesh(wg, tire, wx, 0.34, wz, g);
      w.rotation.z = Math.PI / 2;
    }
    this.solid(g);
  }

  neighborHouse(x, z, facing, color, roofColor, trim = '#f2f0ea') {
    // facing: +1 => front faces +z (north side of street), -1 => front faces -z
    const W = 12, D = 10, H = 3.0;
    const g = this.group(x, z, facing > 0 ? 0 : Math.PI);
    const siding = M(color, { map: TEX.siding, rough: 0.9 });
    const trimM = M(trim, { rough: 0.7 });
    const darkGlass = M('#151a24', { rough: 0.15, metal: 0.3 });
    this.box(W, H, D, siding, 0, H / 2, 0, g);
    this.box(W + 0.1, 0.2, D + 0.1, trimM, 0, 0.1, 0, g);
    // roof
    const roofM = M(roofColor, { map: TEX.shingle, rough: 0.9 });
    const rise = 2.6, half = D / 2 + 0.5;
    const slopeLen = Math.hypot(half, rise);
    const ang = Math.atan2(rise, half);
    const f = this.box(W + 0.8, 0.14, slopeLen, roofM, 0, H + rise / 2, half / 2, g);
    f.rotation.x = ang;
    const b = this.box(W + 0.8, 0.14, slopeLen, roofM, 0, H + rise / 2, -half / 2, g);
    b.rotation.x = -ang;
    this.roofStrips(x - (W + 0.8) / 2, x + (W + 0.8) / 2, z, half, H, rise);
    const shape = new THREE.Shape([new THREE.Vector2(-D / 2, 0), new THREE.Vector2(D / 2, 0), new THREE.Vector2(0, rise - 0.1)]);
    const sg = new THREE.ShapeGeometry(shape);
    const e1 = this.mesh(sg, siding, W / 2, H, 0, g); e1.rotation.y = Math.PI / 2;
    const e2 = this.mesh(sg, siding, -W / 2, H, 0, g); e2.rotation.y = -Math.PI / 2;
    // chimney
    this.box(0.8, 2.2, 0.8, M('#8a4f3d', { map: TEX.brick }), W / 2 - 1.6, H + 1.8, -1.5, g);
    // front windows + door (all dark: the houses are empty)
    const fz = D / 2 + 0.03;
    for (const wx of [-4, -1.8, 2.6]) {
      this.box(1.4, 1.2, 0.05, darkGlass, wx, 1.65, fz, g);
      this.box(1.6, 0.1, 0.1, trimM, wx, 2.3, fz, g);
      this.box(1.6, 0.1, 0.14, trimM, wx, 1.0, fz, g);
      this.box(0.08, 1.2, 0.08, trimM, wx, 1.65, fz + 0.01, g);
      // shutters
      this.box(0.35, 1.3, 0.05, M(roofColor), wx - 0.95, 1.65, fz, g);
      this.box(0.35, 1.3, 0.05, M(roofColor), wx + 0.95, 1.65, fz, g);
    }
    this.box(1.0, 2.1, 0.06, M('#5a3a2a', { rough: 0.6 }), 0.5, 1.05, fz, g);
    this.box(1.2, 0.1, 0.1, trimM, 0.5, 2.15, fz, g);
    this.box(1.8, 0.15, 1.2, M('#9b9893', { map: TEX.concrete }), 0.5, 0.075, fz + 0.6, g);
    // a "for sale" sign on some houses
    if (Math.abs(x) % 3 < 1.5) {
      const sg2 = this.group(3.5, D / 2 + 4, 0, g);
      this.box(0.06, 1.2, 0.06, M('#ffffff'), -0.4, 0.6, 0, sg2);
      this.box(0.06, 1.2, 0.06, M('#ffffff'), 0.4, 0.6, 0, sg2);
      this.box(1.0, 0.6, 0.04, M('#c0392b'), 0, 1.0, 0, sg2);
      this.box(0.8, 0.12, 0.045, M('#ffffff'), 0, 1.05, 0, sg2);
    }
    // driveway
    const dw = this.mesh(new THREE.PlaneGeometry(3, 4.5), M('#ffffff', { map: TEX.concrete, po: 2 }), -W / 2 + 1.8, 0.015, D / 2 + 2.25, g);
    dw.rotation.x = -Math.PI / 2; dw.castShadow = false;
    const walk = this.mesh(new THREE.PlaneGeometry(1.2, 4.5), M('#ffffff', { map: TEX.concrete, po: 2 }), 0.5, 0.014, D / 2 + 2.25, g);
    walk.rotation.x = -Math.PI / 2; walk.castShadow = false;
    const fs = facing > 0 ? 1 : -1;
    for (const [lx, lz, sw, sd] of [[-W / 2 + 1.8, D / 2 + 2.25, 3, 4.5], [0.5, D / 2 + 2.25, 1.2, 4.5]]) {
      const cx = x + fs * lx, cz = z + fs * lz;
      this.surface(cx - sw / 2, cx + sw / 2, cz - sd / 2, cz + sd / 2, 'concrete');
    }
    g.updateMatrixWorld(true);
    this.addRect(x - W / 2, z - D / 2, x + W / 2, z + D / 2, H);
  }

  buildNeighborhood() {
    const palette = [
      ['#c9b48a', '#4a3b33'], ['#8fa6b5', '#2f3740'], ['#b98d7a', '#3a2f2a'], ['#a6b38f', '#3b3b34'],
      ['#d1c6b4', '#5a2e2a'], ['#9aa0a6', '#2a2d33'], ['#c4a46b', '#3f3a35'], ['#b7a6c4', '#353040'],
    ];
    let i = 0;
    for (const x of [-70, -48, -26, 26, 48, 70]) {
      const [c, r] = palette[i++ % palette.length];
      this.neighborHouse(x, -18, 1, c, r);
      this.tree(x + 8.5, -9, 0.9 + Math.random() * 0.3);
      this.bush(x - 4, -12.3, 0.8);
      this.mailbox(x + 3, -6.3);
    }
    for (const x of [-55, -33, -11, 11, 33, 55]) {
      const [c, r] = palette[i++ % palette.length];
      this.neighborHouse(x, 17, -1, c, r);
      this.tree(x - 8.5, 9, 0.9 + Math.random() * 0.3);
      this.bush(x + 4, 12.3, 0.8);
      this.mailbox(x - 3, 6.3);
    }
    this.tree(-18.5, -26, 1.2);
    this.tree(18.5, -27, 1.1);
    this.tree(18, -10, 0.95);
    this.car(26 - 6 + 1.8, -9.5, 0, '#7a8a99');
    this.car(-11 + 6 - 1.8, 9.5, Math.PI, '#9a2f2f');
    // your lot
    this.mailbox(1.6, -6.3);
    this.fence(-15, -31.5, 15, -31.5);
    this.fence(-15, -31.5, -15, -13.5);
    this.fence(15, -31.5, 15, -13.5);
  }

  mailbox(x, z) {
    this.box(0.08, 1.0, 0.08, M('#4a3a2a'), x, 0.5, z);
    this.box(0.25, 0.25, 0.45, M('#2c3e50', { metal: 0.4, rough: 0.5 }), x, 1.1, z);
    this.addRect(x - 0.1, z - 0.1, x + 0.1, z + 0.1, 1.2);
  }

  fence(x0, z0, x1, z1) {
    const m = M('#c9b79a', { rough: 0.9 });
    const len = Math.hypot(x1 - x0, z1 - z0);
    const alongX = Math.abs(z1 - z0) < 0.01;
    const n = Math.floor(len / 0.18);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
      const p = this.box(alongX ? 0.14 : 0.03, 1.5, alongX ? 0.03 : 0.14, m, x, 0.75, z);
      p.castShadow = i % 2 === 0;
    }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    this.box(alongX ? len : 0.06, 0.08, alongX ? 0.06 : len, M('#a8977c'), cx, 0.4, cz + (alongX ? -0.04 : 0));
    this.box(alongX ? len : 0.06, 0.08, alongX ? 0.06 : len, M('#a8977c'), cx, 1.2, cz + (alongX ? -0.04 : 0));
    this.addRect(x0 - 0.05, z0 - 0.05, x1 + 0.05, z1 + 0.05, 1.5);
  }

  // ---------------- the player's house
  // =====================================================================
  // HOUSES: a premade layout is picked each round (small / medium / large)
  clearHouse() {
    this.clearDebris();
    this.breakWins = [];
    this.toolSpots = [];
    this.roomMeshes = [];
    if (this.hroot) {
      this.scene.remove(this.hroot);
      disposeTree(this.hroot); // the house, its doors, locks, lights, windows and the bulb/fridge/flame materials
      this.hroot = null;
    }
    for (const f of this.furniture) {
      this.dyn.remove(f.mesh);
      disposeTree(f.mesh);
    }
    this.rects = this.rects.filter((r) => !r.house);
    this.surfaces = this.surfaces.filter((s) => !s.house);
    this.rooms = [];
    this.inter = new Map();
    this.furniture = [];
    this.itemSpots = [];
    this.outsideItems = [];
    this.windows = [];
    this.stairs = [];
    this.hole = null;
    this.doorDefs = [];
    this.spiral = null;
    this.pendingPictures = [];
    this.arches = [];
    this.portals = [];
    this.wardN = 0;
    this.flameMat = null;
  }

  buildHouse(spec) {
    this.clearHouse();
    this.houseVersion = (this.houseVersion || 0) + 1; // physics rebuilds when this changes
    const L = LAYOUTS[spec.kind] || LAYOUTS.medium;
    this.houseSpec = { kind: L.kind, seed: spec.seed | 0 };
    // deterministic decoration randomness so every player builds the same house
    const orig = Math.random;
    let seed = (spec.seed >>> 0) || 1;
    Math.random = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    try {
      this.inHouse = true;
      this.layout = L;
      this.unitBase = 0;
      Object.assign(HOUSE, {
        x0: L.x0, x1: L.x1, z0: L.z0, z1: L.z1, wallH: L.wallH, kind: this.houseSpec.kind,
        top: L.uppers ? L.uppers[L.uppers.length - 1].base + L.wallH : L.wallH,
        stories: L.uppers ? L.uppers.length + 1 : 1,
        name: L.name,
      });
      this.hroot = new THREE.Group();
      this.scene.add(this.hroot);
      this.uroot = new THREE.Group();
      this.uroot.position.y = this.unitBase;
      this.hroot.add(this.uroot);
      this.hroot.updateMatrixWorld(true);
      this.mats = {
        paint: M(L.paint, { rough: 0.95, map: L.dirty ? TEX.grime : null }),
        sidingM: M(L.siding || '#e4dccd', { map: TEX.siding, rough: 0.9 }),
        trim: M('#f7f5ef', { rough: 0.6 }),
      };
      // ---- your unit (furnished)
      this.cur = this.uroot; this.yb = this.unitBase; this.unitBuild = true;
      this.levels = [{ base: this.unitBase, wallH: L.wallH }];
      this.hole = L.hole || null;
      this.buildUnit({ ...L, slabTo: L.uppers ? L.uppers[0].base : 0 }, true, 0, !!L.uppers);
      L.furnish(this);
      this.buildDoors(L.doors);
      const ups = L.uppers || [];
      ups.forEach((U, k) => {
        // more stories (mansion)
        const ug = new THREE.Group();
        ug.position.y = U.base;
        this.uroot.add(ug);
        this.hroot.updateMatrixWorld(true);
        this.cur = ug; this.yb = U.base;
        this.levels.push({ base: U.base, wallH: U.wallH });
        const next = ups[k + 1];
        this.buildUnit({ ...L, ...U, x0: L.x0, x1: L.x1, z0: L.z0, z1: L.z1, uppers: next ? [next] : null, slabTo: next ? next.base - U.base : 0 }, true, k + 1, true);
        U.furnish(this);
        this.buildDoors(U.doors);
      });
      this.cur = this.uroot; this.yb = this.unitBase;
      if (L.spiral) this.buildSpiral(L.spiral, this.levels);
      this.buildLights(L);
      this.unitBuild = false; this.yb = 0;
      // ---- shell: roof, porch, stairs, driveway
      this.cur = this.hroot;
      this.buildShell(L);
      for (const o of L.outside) this.outsideItems.push({ type: o[0], x: o[1], y: o[2], z: o[3], ry: o[4] || 0 });
      this.hangPictures();
      this.mergeStatic(this.hroot);
    } finally {
      Math.random = orig;
      this.inHouse = false;
      this.cur = this.root;
      this.unitBuild = false;
      this.yb = 0;
    }
    // windows per room (used by darkness checks)
    for (const room of this.rooms) room.windows = this.windows.filter((w) => w.level === room.level && pointInRect(w.x - w.nx * 0.3, w.z - w.nz * 0.3, room.rect)).length;
    this.buildPortals();
    // one navigation grid per floor intruders can walk on
    this.navs = this.levels.map((lv, i) => {
      const yb = lv.base;
      const navRects = this.rects.filter((r) => !r.door && !r.noNav && r.h > yb + 0.3 && r.y0 < yb + 1.7 && r.x1 > -17 && r.x0 < 17 && r.z1 > -34 && r.z0 < -3);
      if ((i > 0 || this.spiral) && this.hole) navRects.push(this.hole); // stairwell: AI follows the stair path instead
      return new NavGrid({ x0: -16.5, x1: 16.5, z0: -32.5, z1: -3.5 }, 0.25, navRects, 0.28);
    });
    this.nav = this.navs[0];
  }

  buildUnit(L, primary, level = 0, ranged = false) {
    const floorMats = {
      wood: M('#ffffff', { map: TEX.wood, rough: 0.6, po: 1 }),
      lightWood: M('#ffffff', { map: TEX.lightWood, rough: 0.45, po: 1 }),
      dirtyWood: M('#b9a68c', { map: TEX.wood, rough: 0.9, po: 1 }),
      tile: M('#ffffff', { map: TEX.tile, rough: 0.4, po: 1 }),
      dirtyTile: M('#b5ab98', { map: TEX.tile, rough: 0.8, po: 1 }),
      marble: M('#ffffff', { map: TEX.marble, rough: 0.2, po: 1 }),
      bathTile: M('#ffffff', { map: TEX.bathTile, rough: 0.35, po: 1 }),
      carpet: M('#ffffff', { map: TEX.carpet, rough: 1, po: 1 }),
      carpet2: M('#ffffff', { map: TEX.carpet2, rough: 1, po: 1 }),
      concrete: M('#ffffff', { map: TEX.concrete, rough: 0.95, po: 1 }),
    };
    for (const rd of L.rooms) {
      const [id, name, x0, x1, z0, z1, fl, sw, fixed] = rd;
      if (primary) this.rooms.push({ id, name, rect: { x0, x1, z0, z1 }, floor: fl, switchPos: sw, windows: 0, on: false, level, base: this.yb, fixedSwitch: !!fixed });
      // upstairs floors leave a gap for the stairwell
      const pieces = level > 0 && this.hole ? cutRect({ x0, x1, z0, z1 }, this.hole) : [{ x0, x1, z0, z1 }];
      for (const r of pieces) {
        const f = this.mesh(new THREE.PlaneGeometry(r.x1 - r.x0, r.z1 - r.z0), primary ? floorMats[fl] : floorMats.concrete, (r.x0 + r.x1) / 2, 0.02, (r.z0 + r.z1) / 2);
        f.rotation.x = -Math.PI / 2;
        f.castShadow = false;
        const uv = f.geometry.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (r.x1 - r.x0) / 4, uv.getY(i) * (r.z1 - r.z0) / 4);
      }
    }
    for (const w of L.walls) this.wall(w, primary, L.wallH, ranged, level);
    // ceiling
    const W = L.x1 - L.x0, D = L.z1 - L.z0, cx = (L.x0 + L.x1) / 2, cz = (L.z0 + L.z1) / 2;
    const ceilM = M(L.dirty ? '#cfc6b2' : '#efece6', { rough: 1 });
    this.shellMode = true;
    if (L.slabTo) {
      // floor between stories, with the stairwell cut out
      const th = L.slabTo - L.wallH;
      for (const r of cutRect({ x0: L.x0 - 0.15, x1: L.x1 + 0.15, z0: L.z0 - 0.15, z1: L.z1 + 0.15 }, this.hole)) {
        this.box(r.x1 - r.x0, th, r.z1 - r.z0, ceilM, (r.x0 + r.x1) / 2, L.wallH + th / 2, (r.z0 + r.z1) / 2);
        this.addRectAbs(r.x0, r.z0, r.x1, r.z1, this.yb + L.wallH, this.yb + L.slabTo, { noNav: true });
      }
      this.shellMode = false;
      return;
    }
    const th = 0.1;
    this.box(W + 0.3, th, D + 0.3, ceilM, cx, L.wallH + th / 2, cz);
    this.shellMode = false;
  }

  /** Spiral staircase through every story: one full turn per floor around a center column. */
  buildSpiral(S, levels) {
    const prevShell = this.shellMode; this.shellMode = true;
    try {
    const { cx, cz, R, r0 } = S;
    const steps = S.steps || 16, H = levels[1].base - levels[0].base;
    const flights = levels.length - 1;
    S.railGap = 0.42;
    this.spiral = { cx, cz, R, r0, steps, H, bases: levels.map((l) => l.base), flights, t0: 0, railGap: S.railGap };
    const wood = M('#6b3a22', { rough: 0.5 });
    const carpet = M('#8a1a1a', { rough: 1 });
    const brass = M('#c9a64a', { metal: 0.8, rough: 0.3 });
    const top = levels[levels.length - 1].base;
    // the center column runs all the way up to the top floor's ceiling
    const colH = top + levels[levels.length - 1].wallH;
    const col = this.mesh(new THREE.CylinderGeometry(r0, r0, colH, 16), M('#e8dcc4', { rough: 0.4 }), cx, colH / 2, cz, this.uroot);
    col.castShadow = true;
    this.addRectAbs(cx - r0 * 0.9, cz - r0 * 0.9, cx + r0 * 0.9, cz + r0 * 0.9, 0, colH, { noNav: true });
    const da = (Math.PI * 2) / steps, rm = (R + r0) / 2, depth = rm * da * 1.12;
    for (let f = 0; f < flights; f++) {
      for (let k = 0; k < steps; k++) {
        const a = (k + 0.5) * da, h = levels[f].base + (k + 1) * (H / steps);
        const sx = cx + Math.cos(a) * rm, sz = cz + Math.sin(a) * rm;
        const st = this.mesh(boxGeo(R - r0, 0.07, depth), wood, sx, h - 0.035, sz, this.uroot);
        st.rotation.y = -a;
        const rugM = this.mesh(boxGeo(R - r0 - 0.15, 0.012, depth * 0.8), carpet, sx, h + 0.006, sz, this.uroot);
        rugM.rotation.y = -a; rugM.castShadow = false;
        // outer baluster (not at the openings where you step on/off)
        if (a > S.railGap && a < Math.PI * 2 - S.railGap) {
          const ox = cx + Math.cos(a) * (R - 0.04), oz = cz + Math.sin(a) * (R - 0.04);
          this.mesh(boxGeo(0.03, 0.95, 0.03), brass, ox, h + 0.47, oz, this.uroot).castShadow = false;
        }
      }
      // one continuous handrail following the spiral, open at the bottom and top of each flight
      const pts = [];
      for (let k = 0; k <= 48; k++) {
        const a = S.railGap + (k / 48) * (Math.PI * 2 - 2 * S.railGap);
        pts.push(new THREE.Vector3(cx + Math.cos(a) * (R - 0.04), levels[f].base + (a / (Math.PI * 2)) * H + 1.0, cz + Math.sin(a) * (R - 0.04)));
      }
      this.mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 96, 0.03, 8, false), wood, 0, 0, 0, this.uroot);
      // the AI's route up this flight: in from the east, around the column, out east one floor up
      // (straight in through the middle of the railing's opening, and straight out again at the top)
      const path = [{ x: cx + R + 0.45, z: cz + 0.05 }, { x: cx + R - 0.2, z: cz + 0.1 }];
      for (let k = 1; k <= 11; k++) { const a = (k / 12) * Math.PI * 2; path.push({ x: cx + Math.cos(a) * rm, z: cz + Math.sin(a) * rm }); }
      path.push({ x: cx + rm, z: cz - 0.2 }, { x: cx + R - 0.2, z: cz - 0.1 }, { x: cx + R + 0.5, z: cz - 0.1 });
      this.stairs.push({ from: f, to: f + 1, path });
    }
    // railings around the stairwell on the upper floors, open on the east side
    const h0 = this.hole;
    for (let f = 1; f < levels.length; f++) {
      const b = levels[f].base;
      const segs = [
        [h0.x0, h0.z0, h0.x1, h0.z0], [h0.x0, h0.z1, h0.x1, h0.z1], [h0.x0, h0.z0, h0.x0, h0.z1],
        [h0.x1, h0.z0, h0.x1, cz - 0.6], [h0.x1, cz + 0.6, h0.x1, h0.z1], // a 1.2 m opening onto the stairs
      ];
      for (const [x0, z0, x1, z1] of segs) {
        const len = Math.hypot(x1 - x0, z1 - z0), along = Math.abs(z1 - z0) < 0.01;
        this.mesh(boxGeo(along ? len : 0.06, 0.06, along ? 0.06 : len), wood, (x0 + x1) / 2, b + 1.0, (z0 + z1) / 2, this.uroot);
        for (let t = 0.15; t < len; t += 0.4) this.mesh(boxGeo(0.03, 1.0, 0.03), brass, x0 + ((x1 - x0) * t) / len, b + 0.5, z0 + ((z1 - z0) * t) / len, this.uroot).castShadow = false;
        this.addRectAbs(Math.min(x0, x1) - 0.04, Math.min(z0, z1) - 0.04, Math.max(x0, x1) + 0.04, Math.max(z0, z1) + 0.04, b, b + 1.1, { noNav: true });
      }
    }
    // the top of the stairs: a roomier last step (a landing from the column out to the floor), with a railing
    // along its far side so the open stairwell beyond it is closed off
    {
      const b = top, lx0 = cx + r0, lx1 = h0.x1, lz0 = cz - 0.15, lz1 = cz + 0.6; // starts where the top step does (no ledge over the step below)
      this.mesh(boxGeo(lx1 - lx0, 0.08, lz1 - lz0), wood, (lx0 + lx1) / 2, b - 0.04, (lz0 + lz1) / 2, this.uroot);
      this.mesh(boxGeo(lx1 - lx0 - 0.1, 0.012, lz1 - lz0 - 0.1), carpet, (lx0 + lx1) / 2, b + 0.006, (lz0 + lz1) / 2, this.uroot).castShadow = false;
      this.addRectAbs(lx0, lz0, lx1, lz1, b - 0.12, b, { noNav: true });
      // the rail runs from the floor's edge along the landing, then turns in and meets the column (no gap)
      const bend = { x: cx + r0 + 0.15, z: lz1 };
      const toC = Math.hypot(bend.x - cx, bend.z - cz);
      const atCol = { x: cx + ((bend.x - cx) / toC) * r0, z: cz + ((bend.z - cz) / toC) * r0 };
      for (const [p0, p1] of [[{ x: lx1, z: lz1 }, bend], [bend, atCol]]) {
        const len = Math.hypot(p1.x - p0.x, p1.z - p0.z), ang = Math.atan2(p1.z - p0.z, p1.x - p0.x);
        const rail = this.mesh(boxGeo(len + 0.03, 0.06, 0.06), wood, (p0.x + p1.x) / 2, b + 1.0, (p0.z + p1.z) / 2, this.uroot);
        rail.rotation.y = -ang;
        for (let t = 0.1; t < len - 0.05; t += 0.3) this.mesh(boxGeo(0.03, 1.0, 0.03), brass, p0.x + ((p1.x - p0.x) * t) / len, b + 0.5, p0.z + ((p1.z - p0.z) * t) / len, this.uroot).castShadow = false;
        this.addRectAbs(Math.min(p0.x, p1.x) - 0.04, Math.min(p0.z, p1.z) - 0.04, Math.max(p0.x, p1.x) + 0.04, Math.max(p0.z, p1.z) + 0.04, b, b + 1.1, { noNav: true });
      }
    }
    } finally { this.shellMode = prevShell; }
  }

  /** Candidate step heights of the spiral at (x, z), or null when not on it. */
  spiralHeights(x, z) {
    const S = this.spiral;
    if (!S) return null;
    const dx = x - S.cx, dz = z - S.cz, r = Math.hypot(dx, dz);
    if (r < S.r0 || r > S.R) return null;
    let a = Math.atan2(dz, dx);
    if (a < 0) a += Math.PI * 2;
    const k = Math.floor((a / (Math.PI * 2)) * S.steps) + 1;
    const out = [];
    for (let f = 0; f < S.flights; f++) out.push(S.bases[f] + k * (S.H / S.steps));
    return out;
  }
  /** Is (x, z) blocked by spiral steps for someone with feet at feetY? */
  spiralBlocks(x, z, feetY, height = 1.7, rad = 0.3) {
    const S = this.spiral;
    const dx = x - S.cx, dz = z - S.cz, r = Math.hypot(dx, dz);
    // handrail + balusters along the outer edge: a solid fence except at each floor's opening
    if (Math.abs(r - (S.R - 0.04)) < rad + 0.04) {
      let a = Math.atan2(dz, dx);
      if (a < 0) a += Math.PI * 2;
      if (a > S.railGap && a < Math.PI * 2 - S.railGap) {
        for (let f = 0; f < S.flights; f++) {
          const step = S.bases[f] + (Math.floor((a / (Math.PI * 2)) * S.steps) + 1) * (S.H / S.steps);
          if (feetY < step + 1.02 && feetY + height > step - 0.05) return true;
        }
      }
    }
    const hs = this.spiralHeights(x, z);
    if (!hs) return false;
    for (const h of hs) if (h > feetY + 0.36 && h - 0.3 < feetY + height) return true;
    return false;
  }

  /** Wall with door/window/arch openings. Collision skips door + arch openings. */
  wall({ axis, c, a0, a1, open = [], ext = 0 }, primary = true, H = 2.8, ranged = false, level = 0) {
    const prevShell = this.shellMode; this.shellMode = true;
    try {
    const paint = this.mats.paint, siding = this.mats.sidingM;
    const ops = [...open].sort((a, b) => a.a0 - b.a0);
    const piece = (s0, s1, y0, y1) => {
      if (s1 - s0 < 0.001 || y1 - y0 < 0.001) return;
      const len = s1 - s0, mid = (s0 + s1) / 2, h = y1 - y0, ym = (y0 + y1) / 2;
      if (axis === 'x') {
        this.box(len, h, WALL_T, paint, mid, ym, c);
        if (ext) this.box(len, h, 0.05, siding, mid, ym, c + ext * (WALL_T / 2 + 0.025));
      } else {
        this.box(WALL_T, h, len, paint, c, ym, mid);
        if (ext) this.box(0.05, h, len, siding, c + ext * (WALL_T / 2 + 0.025), ym, mid);
      }
    };
    const rect = (s0, s1) => {
      if (!primary) return;
      const t = WALL_T / 2 + (ext ? 0.05 : 0);
      // ranged = only this story (multi-story houses), otherwise full height
      const y0 = ranged ? this.yb : 0, y1 = ranged ? this.yb + H + 0.21 : H + 0.15;
      if (axis === 'x') this.addRectAbs(s0, c - t, s1, c + t, y0, y1, { wall: true });
      else this.addRectAbs(c - t, s0, c + t, s1, y0, y1, { wall: true });
    };
    let cur = a0, runStart = a0;
    for (const o of ops) {
      piece(cur, o.a0, 0, H);
      piece(o.a0, o.a1, 0, o.y0);
      piece(o.a0, o.a1, Math.min(o.y1, H), H);
      if (o.type !== 'window') { rect(runStart, o.a0); runStart = o.a1; }
      if (o.type === 'arch' && primary) this.arches.push({ axis, c, a0: o.a0, a1: o.a1, base: this.yb });
      else if (primary && ext) {
        const mid = (o.a0 + o.a1) / 2;
        const nx = axis === 'z' ? ext : 0, nz = axis === 'x' ? ext : 0;
        const sun = 0.3 + Math.max(0, nx * SUN_H.x + nz * SUN_H.z);
        this.windows.push({ x: axis === 'x' ? mid : c, z: axis === 'x' ? c : mid, nx, nz, len: o.a1 - o.a0, sun, level });
      }
      this.openingTrim(axis, c, o, ext, primary);
      cur = o.a1;
    }
    piece(cur, a1, 0, H);
    rect(runStart, a1);
    } finally { this.shellMode = prevShell; }
  }

  buildShell(L) {
    const prevShell = this.shellMode; this.shellMode = true;
    try {
    const trim = this.mats.trim, sidingM = this.mats.sidingM;
    const W = L.x1 - L.x0, D = L.z1 - L.z0, cz = (L.z0 + L.z1) / 2;
    const top = HOUSE.top;
    // roof
    const roofM = M(L.roof || '#5c4a42', { map: TEX.shingle, rough: 0.9 });
    const run = D / 2 + 0.7, rise = Math.min(3.2, D * 0.2);
    const slopeLen = Math.hypot(run, rise);
    const ang = Math.atan2(rise, run);
    const base = top + 0.1;
    const rf = this.box(W + 1.0, 0.14, slopeLen, roofM, 0, base + rise / 2, cz + run / 2);
    rf.rotation.x = ang;
    const rb = this.box(W + 1.0, 0.14, slopeLen, roofM, 0, base + rise / 2, cz - run / 2);
    rb.rotation.x = -ang;
    this.roofStrips(-(W + 1.0) / 2, (W + 1.0) / 2, cz, run, base, rise);
    const gw = D / 2 + 0.15;
    const shape = new THREE.Shape([new THREE.Vector2(-gw, 0), new THREE.Vector2(gw, 0), new THREE.Vector2(0, rise * (gw / run) - 0.02)]);
    const sg = new THREE.ShapeGeometry(shape);
    const g1 = this.mesh(sg, sidingM, L.x1 + 0.13, top + 0.05, cz); g1.rotation.y = Math.PI / 2;
    const g2 = this.mesh(sg, sidingM, L.x0 - 0.13, top + 0.05, cz); g2.rotation.y = -Math.PI / 2;
    this.box(W + 1.0, 0.18, 0.12, trim, 0, top, L.z1 + 0.67);
    this.box(W + 1.0, 0.18, 0.12, trim, 0, top, L.z0 - 0.67);
    this.box(0.9, rise + 0.6, 0.9, M('#8a4f3d', { map: TEX.brick }), L.x0 + 2.5, top + rise * 0.7, cz - D * 0.15);
    // porch
    const porch = this.box(4.2, 0.16, 1.8, M('#ffffff', { map: TEX.concrete }), 0, 0.08, L.z1 + 0.92);
    this.solid(porch);
    // concrete underfoot: porch, front path, driveway, back patio
    this.surface(-2.1, 2.1, L.z1, L.z1 + 1.82, 'concrete', true);
    this.surface(-0.7, 0.7, -10.2, -6.0, 'concrete', true);
    this.surface(L.x0 - 4.1, L.x0 - 0.7, -13.3, -6.0, 'concrete', true);
    this.surface(-2.5, 2.5, L.z0 - 3.1, L.z0 - 0.1, 'concrete', true);
    const pz = L.z1 + 1.7;
    const ph = Math.min(L.wallH, 2.75);
    this.box(4.4, 0.12, 2.0, trim, 0, ph, L.z1 + 0.95);
    this.addRectAbs(-2.2, L.z1 - 0.05, 2.2, L.z1 + 1.95, ph - 0.06, ph + 0.06, { noNav: true }); // porch roof: walkable
    for (const px of [-2.0, 2.0]) {
      this.box(0.14, ph - 0.15, 0.14, trim, px, (ph + 0.1) / 2, pz);
      this.addRectAbs(px - 0.07, pz - 0.07, px + 0.07, pz + 0.07, 0, ph - 0.06);
    }
    this.box(1.1, 0.012, 0.6, M('#6b4a2b', { rough: 1, po: 2 }), 0, 0.166, L.z1 + 0.4).castShadow = false;
    const walk = this.mesh(new THREE.PlaneGeometry(1.4, 4.2), M('#ffffff', { map: TEX.concrete, po: 2 }), 0, 0.015, -8.1);
    walk.rotation.x = -Math.PI / 2; walk.castShadow = false;
    // driveway + your car
    const dx = L.x0 - 2.4;
    const dw = this.mesh(new THREE.PlaneGeometry(3.4, 7.3), M('#ffffff', { map: TEX.concrete, po: 2 }), dx, 0.014, -9.65);
    dw.rotation.x = -Math.PI / 2; dw.castShadow = false;
    this.car(dx, -9.6, 0, '#2f4f6a');
    // front bushes
    for (let bx = L.x0 + 1.5; bx < -2.6; bx += 2.6) this.bush(bx, L.z1 + 0.7, 0.7);
    for (let bx = 2.6 + 0.9; bx < L.x1 - 1; bx += 2.6) this.bush(bx, L.z1 + 0.7, 0.7);
    // back patio
    const patio = this.mesh(new THREE.PlaneGeometry(5, 3), M('#ffffff', { map: TEX.concrete, po: 2 }), 0, 0.015, L.z0 - 1.6);
    patio.rotation.x = -Math.PI / 2; patio.castShadow = false;
    } finally { this.shellMode = prevShell; }
  }

  buildDoors(list) {
    for (const [id, name, axis, c, a0, a1, sign, color] of list) {
      this.doorDefs.push({ id, axis, c, a0, a1, sign, base: this.yb });
      const pivot = new THREE.Group();
      const w = a1 - a0 - 0.05;
      if (axis === 'x') { pivot.position.set(a0 + 0.025, 0, c); pivot.rotation.y = 0; }
      else { pivot.position.set(c, 0, a0 + 0.025); pivot.rotation.y = -Math.PI / 2; }
      this.cur.add(pivot);
      const m = M(color, { rough: 0.55 });
      this.box(w, 2.05, 0.045, m, w / 2, 1.035, 0, pivot, false);
      for (const py of [0.55, 1.5]) {
        this.box(w * 0.7, 0.6, 0.075, M(new THREE.Color(color).multiplyScalar(0.92).getStyle(), { rough: 0.6 }), w / 2, py, 0, pivot, false).castShadow = false;
      }
      const knob = M('#c9a64a', { rough: 0.25, metal: 0.85 });
      for (const s of [1, -1]) this.mesh(new THREE.SphereGeometry(0.035, 10, 8), knob, w - 0.09, 1.0, s * 0.055, pivot, false).castShadow = false;
      const t = 0.07;
      const rect = axis === 'x'
        ? this.addRect(a0, c - t, a1, c + t, 2.2, { door: id })
        : this.addRect(c - t, a0, c + t, a1, 2.2, { door: id });
      const mid = (a0 + a1) / 2;
      const pos = axis === 'x' ? new THREE.Vector3(mid, 1.15 + this.yb, c) : new THREE.Vector3(c, 1.15 + this.yb, mid);
      const door = { id, kind: 'door', name, pos, size: 'l', open: false, locked: false, pivot, base: pivot.rotation.y, angle: 0, openAngle: sign * (Math.PI / 2 - 0.08), rect, axis, c, mid, width: w, y0: this.yb, seg: null, rattleT: 0 };
      this.inter.set(id, door);
      this.addDoorLock(door, w, id === 'door_front' || id === 'door_back');
    }
  }

  /**
   * A metal thumb-turn on the door itself, just above the knob, on the inside face (outside doors) or
   * on the side of the smaller room (bedrooms, bathrooms...). Upright = unlocked, twisted sideways = locked.
   * Outside doors start locked.
   */
  addDoorLock(door, w, outer) {
    const { axis, c, mid } = door;
    const roomOn = (s) => {
      const x = axis === 'x' ? mid : c + s * 0.4, z = axis === 'x' ? c + s * 0.4 : mid;
      return this.rooms.find((r) => Math.abs((r.base ?? 0) - door.y0) < 0.5 && pointInRect(x, z, r.rect)) || null;
    };
    // never on the hallway side: the lock belongs to the room the door closes off
    const area = (r) => (/^hall/.test(r.id) ? 1e6 : 0) + (r.rect.x1 - r.rect.x0) * (r.rect.z1 - r.rect.z0);
    const ra = roomOn(-1), rb = roomOn(1);
    let sg; // world side (along the door's normal) the lock faces
    if (!ra && !rb) sg = -1;
    else if (!ra || !rb) sg = ra ? -1 : 1;
    else sg = area(ra) <= area(rb) ? -1 : 1;
    // door-local z points along world +z for 'x' doors and along world -x for 'z' doors
    const ls = axis === 'x' ? sg : -sg;
    const brass = M('#a9adb2', { rough: 0.3, metal: 0.9 });
    const g = new THREE.Group();
    g.position.set(w - 0.09, 1.17, ls * 0.0225);
    if (ls < 0) g.rotation.y = Math.PI; // face out of the door on that side
    door.pivot.add(g);
    // round rose plate
    const rose = this.mesh(new THREE.CylinderGeometry(0.028, 0.03, 0.008, 18), brass, 0, 0, 0.004, g, false);
    rose.rotation.x = Math.PI / 2;
    rose.castShadow = false;
    // the turn: a flat half-rectangle tab with a rounded top that twists a quarter turn
    const lever = new THREE.Group();
    lever.position.z = 0.008;
    g.add(lever);
    const tabMat = M('#c3c7cc', { rough: 0.22, metal: 0.95 });
    this.box(0.016, 0.034, 0.014, tabMat, 0, -0.002, 0.007, lever, false).castShadow = false;
    const cap = this.mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.014, 12, 1, false, 0, Math.PI), tabMat, 0, 0.015, 0.007, lever, false);
    cap.rotation.x = Math.PI / 2; cap.rotation.y = Math.PI / 2;
    cap.castShadow = false;
    // small invisible target so it's easy to tap (only sticks out on the lock's side)
    const hit = new THREE.Mesh(boxGeo(0.09, 0.1, 0.04), LOCK_HIT_MAT);
    hit.position.z = 0.02;
    g.add(hit);
    const nx = axis === 'x' ? 0 : sg, nz = axis === 'x' ? sg : 0;
    // where to stand to reach it with the door shut
    const hx = axis === 'x' ? door.mid + w / 2 - 0.09 : c, hz = axis === 'x' ? c : door.mid + w / 2 - 0.09;
    const id = 'lk_' + door.id;
    const it = { id, kind: 'lock', name: door.name + ' Lock', pos: new THREE.Vector3(hx + nx * 0.1, 1.17 + this.yb, hz + nz * 0.1), home: { x: hx, z: hz }, nx, nz, size: 's', open: false, lever, turn: 0, root: g, hit, door, outer };
    door.lock = it;
    this.inter.set(id, it);
    this.setInter(id, outer);
  }

  /** A locked door budges in its frame for a moment. */
  rattleDoor(id) {
    const it = this.inter.get(id);
    if (it && it.kind === 'door') it.rattleT = 0.55;
  }

  /** Put the switch next to the room's door on the latch side, where the open door doesn't cover it. */
  placeSwitch(room) {
    if (room.fixedSwitch) return room.switchPos;
    const R = room.rect, eps = 0.02;
    const doors = this.doorDefs.filter((d) => Math.abs(d.base - room.base) < 0.5 && (d.axis === 'z'
      ? (Math.abs(d.c - R.x0) < eps || Math.abs(d.c - R.x1) < eps) && d.a0 >= R.z0 - eps && d.a1 <= R.z1 + eps
      : (Math.abs(d.c - R.z0) < eps || Math.abs(d.c - R.z1) < eps) && d.a0 >= R.x0 - eps && d.a1 <= R.x1 + eps));
    if (!doors.length) return room.switchPos;
    const otherRoom = (d) => {
      const cx = d.axis === 'z' ? d.c : (d.a0 + d.a1) / 2, cz = d.axis === 'z' ? (d.a0 + d.a1) / 2 : d.c;
      const inX = d.axis === 'z' ? ((R.x0 + R.x1) / 2 > d.c ? -0.4 : 0.4) : 0, inZ = d.axis === 'x' ? ((R.z0 + R.z1) / 2 > d.c ? -0.4 : 0.4) : 0;
      return this.rooms.find((r) => r !== room && Math.abs(r.base - room.base) < 0.5 && pointInRect(cx + inX, cz + inZ, r.rect));
    };
    doors.sort((a, b) => {
      const score = (d) => (d.id === 'door_front' ? -3 : 0) + (/^hall/.test(otherRoom(d)?.id || '') ? -2 : 0);
      return score(a) - score(b);
    });
    const d = doors[0];
    const t = WALL_T / 2 + 0.015;
    if (d.axis === 'z') {
      const sg = (R.x0 + R.x1) / 2 > d.c ? 1 : -1;
      if (d.a1 + 0.3 <= R.z1 - 0.25) return { x: d.c + sg * t, z: d.a1 + 0.3, nx: sg, nz: 0 };
      if (d.a0 - 0.3 >= R.z0 + 0.25) return { x: d.c + sg * t, z: d.a0 - 0.3, nx: sg, nz: 0 };
      const zw = Math.abs(R.z1 - d.a1) < Math.abs(R.z0 - d.a0) ? R.z1 : R.z0, nz = zw === R.z1 ? -1 : 1;
      return { x: d.c + sg * (d.a1 - d.a0 + 0.2), z: zw + nz * t, nx: 0, nz };
    }
    const sg = (R.z0 + R.z1) / 2 > d.c ? 1 : -1;
    if (d.a1 + 0.3 <= R.x1 - 0.25) return { x: d.a1 + 0.3, z: d.c + sg * t, nx: 0, nz: sg };
    if (d.a0 - 0.3 >= R.x0 + 0.25) return { x: d.a0 - 0.3, z: d.c + sg * t, nx: 0, nz: sg };
    const xw = Math.abs(R.x1 - d.a1) < Math.abs(R.x0 - d.a0) ? R.x1 : R.x0, nx = xw === R.x1 ? -1 : 1;
    return { x: xw + nx * t, z: d.c + sg * (d.a1 - d.a0 + 0.2), nx, nz: 0 };
  }

  buildLights(L) {
    const H = L.wallH;
    for (const room of this.rooms) {
      room.switchPos = this.placeSwitch(room);
      const { x0, x1, z0, z1 } = room.rect;
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const size = Math.max(x1 - x0, z1 - z0);
      const ry = (room.base ?? this.unitBase) - this.unitBase;
      // no light object per room: a small shared pool of lamps lights the lit rooms nearest the camera
      room.lamp = {
        x: cx, y: (room.base ?? this.unitBase) + H - 0.35, z: cz, dist: size * 1.25 + 2,
        on: (room.id === 'hall' ? 9 : 15) * (L.lightMul || 1) * Math.max(1, size / 7),
        color: L.bright ? '#fff1dc' : '#ffdcae',
      };
      room.bulbMat = new THREE.MeshStandardMaterial({ color: '#fff7e6', emissive: '#ffe2b0', emissiveIntensity: 0, roughness: 0.4 });
      this.mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.08, 18), room.bulbMat, cx, ry + H - 0.04, cz, this.cur, false).castShadow = false;
      this.mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.02, 10), M('#c9a64a', { metal: 0.7, rough: 0.3 }), cx, ry + H - 0.005, cz).castShadow = false;
      const sp = room.switchPos;
      const g = this.group(sp.x, sp.z, Math.atan2(sp.nx, sp.nz));
      g.position.y = ry + 1.2;
      this.box(0.08, 0.12, 0.015, M('#f4f2ec', { rough: 0.5 }), 0, 0, 0, g).castShadow = false;
      const toggle = this.box(0.022, 0.04, 0.02, M('#ffffff', { rough: 0.4 }), 0, 0, 0.012, g, false);
      toggle.castShadow = false;
      const it = { id: 'sw_' + room.id, kind: 'switch', name: room.name + ' Light', pos: new THREE.Vector3(sp.x + sp.nx * 0.05, 1.2 + (room.base ?? this.unitBase), sp.z + sp.nz * 0.05), size: 's', open: false, toggle, room };
      this.inter.set(it.id, it);
    }
  }

  // ---------------- luxury decor
  flame() {
    if (!this.flameMat) this.flameMat = new THREE.MeshStandardMaterial({ color: '#ffd27a', emissive: '#ff9a2a', emissiveIntensity: 2.2, roughness: 1 });
    return this.flameMat;
  }
  candle(x, y, z, h = 0.16, parent = this.cur) {
    this.mesh(new THREE.CylinderGeometry(0.016, 0.018, h, 8), M('#f4ecd8', { rough: 0.8 }), x, y + h / 2, z, parent).castShadow = false;
    const f = this.mesh(new THREE.ConeGeometry(0.01, 0.035, 6), this.flame(), x, y + h + 0.018, z, parent, false);
    f.castShadow = false;
  }
  candelabra(x, z, y = 0) {
    const brass = M('#c9a64a', { metal: 0.8, rough: 0.3 });
    if (y === 0) { // floor stand
      this.mesh(new THREE.CylinderGeometry(0.03, 0.14, 1.2, 10), brass, x, 0.6, z);
      y = 1.2;
      this.addRect(x - 0.15, z - 0.15, x + 0.15, z + 0.15, 1.3);
    }
    this.box(0.36, 0.025, 0.025, brass, x, y + 0.02, z);
    for (const dx of [-0.16, 0, 0.16]) this.candle(x + dx, y + 0.03, z, dx === 0 ? 0.2 : 0.15);
  }
  grandfatherClock(x, z, rot) {
    const g = this.group(x, z, rot);
    const wood = M('#4a2414', { rough: 0.5 }), brass = M('#c9a64a', { metal: 0.8, rough: 0.3 });
    this.box(0.5, 2.1, 0.32, wood, 0, 1.05, 0, g);
    this.box(0.56, 0.12, 0.36, wood, 0, 2.15, 0, g);
    const face = this.mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.02, 20), M('#f4ecd8', { rough: 0.6 }), 0, 1.8, 0.165, g);
    face.rotation.x = Math.PI / 2;
    this.box(0.02, 0.5, 0.012, brass, 0, 1.15, 0.165, g);
    this.mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.012, 14), brass, 0, 0.9, 0.165, g).rotation.x = Math.PI / 2;
    this.solid(g);
  }
  chandelier(x, z, y) {
    const brass = M('#c9a64a', { metal: 0.8, rough: 0.3 }), crystal = M('#f8fbff', { emissive: '#fff3d0', ei: 0.4, rough: 0.05 });
    this.box(0.02, 0.5, 0.02, brass, x, y - 0.25, z).castShadow = false;
    const ring = this.mesh(new THREE.TorusGeometry(0.35, 0.025, 6, 20), brass, x, y - 0.5, z);
    ring.rotation.x = Math.PI / 2; ring.castShadow = false;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      this.mesh(new THREE.OctahedronGeometry(0.035), crystal, x + Math.cos(a) * 0.35, y - 0.6, z + Math.sin(a) * 0.35).castShadow = false;
      this.candle(x + Math.cos(a) * 0.35, y - 0.5, z + Math.sin(a) * 0.35, 0.09);
    }
  }
  fireplace(x, z, rot) {
    const g = this.group(x, z, rot);
    const stone = M('#d8cfc0', { rough: 0.8 }), dark = M('#1a1412', { rough: 1 });
    this.box(1.6, 1.2, 0.45, stone, 0, 0.6, 0, g);
    this.box(1.8, 0.1, 0.55, M('#4a2414', { rough: 0.5 }), 0, 1.25, 0.02, g);
    this.box(0.9, 0.75, 0.05, dark, 0, 0.42, 0.21, g);
    const fire = this.mesh(new THREE.ConeGeometry(0.18, 0.35, 8), this.flame(), 0, 0.25, 0.12, g, false);
    fire.castShadow = false;
    for (const dx of [-0.6, 0.6]) this.candle(dx, 1.3, 0.05, 0.18, g);
    this.solid(g);
  }
  pedestalVase(x, z) {
    this.mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.95, 12), M('#efe9de', { rough: 0.4 }), x, 0.475, z);
    const v = this.mesh(new THREE.SphereGeometry(0.16, 14, 10), M('#2a4a8a', { rough: 0.2 }), x, 1.12, z);
    v.scale.set(1, 1.3, 1);
    this.mesh(new THREE.CylinderGeometry(0.06, 0.09, 0.12, 12), M('#2a4a8a', { rough: 0.2 }), x, 1.38, z);
    this.addRect(x - 0.2, z - 0.2, x + 0.2, z + 0.2, 1.45);
  }
  armor(x, z, rot) {
    const g = this.group(x, z, rot);
    const steel = M('#9aa2aa', { metal: 0.9, rough: 0.3 });
    this.box(0.5, 0.06, 0.4, M('#3a2a1a'), 0, 0.03, 0, g);
    for (const s of [1, -1]) this.box(0.1, 0.85, 0.12, steel, s * 0.09, 0.48, 0, g);
    this.box(0.36, 0.55, 0.22, steel, 0, 1.18, 0, g);
    this.mesh(new THREE.SphereGeometry(0.12, 12, 10), steel, 0, 1.6, 0, g);
    this.box(0.1, 0.02, 0.05, M('#111111'), 0, 1.62, 0.1, g);
    for (const s of [1, -1]) this.box(0.08, 0.5, 0.1, steel, s * 0.24, 1.15, 0, g);
    this.box(0.02, 1.4, 0.02, steel, 0.3, 0.9, 0.08, g);
    this.solid(g);
  }
  piano(x, z, rot) {
    const g = this.group(x, z, rot);
    const black = M('#0e0e10', { rough: 0.15, metal: 0.2 });
    this.box(1.5, 0.35, 1.7, black, 0, 0.85, 0, g);
    for (const [lx, lz] of [[-0.65, 0.7], [0.65, 0.7], [0, -0.75]]) this.box(0.1, 0.7, 0.1, black, lx, 0.35, lz, g);
    this.box(1.3, 0.04, 0.16, M('#f4f2ec', { rough: 0.3 }), 0, 0.98, 0.92, g);
    for (let k = 0; k < 9; k++) this.box(0.025, 0.02, 0.09, black, -0.6 + k * 0.15, 1.005, 0.89, g).castShadow = false;
    this.box(1.5, 0.03, 1.1, black, 0, 1.32, -0.25, g).rotation.x = -0.6;
    this.solid(g);
  }
  canopyBed(x, z, rot, w, l, color) {
    this.bed(x, z, rot, w, l, color, '#f4ead8');
    const g = this.group(x, z, rot);
    const wood = M('#4a2414', { rough: 0.5 }), cloth = M(color, { rough: 1, transparent: true, opacity: 0.75, side: THREE.DoubleSide });
    for (const [px, pz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) this.box(0.07, 2.2, 0.07, wood, px * (w / 2 + 0.02), 1.1, pz * (l / 2 - 0.02), g);
    this.box(w + 0.12, 0.08, l, wood, 0, 2.2, 0, g);
    this.box(w + 0.1, 0.5, 0.02, cloth, 0, 1.95, -l / 2, g).castShadow = false;
    this.solid(g); // the posts are solid too
  }

  // ---------------- reusable fixtures
  kitchenRow(x0, n, zc, sinkIdx, stoveIdx, upper = []) {
    const cab = M(this.layout.dirty ? '#cfc4ad' : '#e9e4d8', { rough: 0.6 });
    const top = M(this.layout.bright ? '#e8e6e1' : '#3a3633', { rough: 0.25, metal: 0.1 });
    const handle = M('#b8bcc2', { rough: 0.3, metal: 0.8 });
    for (let i = 0; i < n; i++) {
      const x = x0 + i * 0.6;
      if (i === sinkIdx) {
        const g = this.group(x, zc, 0);
        this.box(0.6, 0.86, 0.6, cab, 0, 0.45, 0, g);
        this.box(0.44, 0.012, 0.38, M('#9aa0a6', { rough: 0.2, metal: 0.8, po: 3 }), 0, 0.921, 0.02, g).castShadow = false;
        this.box(0.03, 0.3, 0.03, handle, 0, 1.07, -0.24, g);
        this.box(0.03, 0.03, 0.2, handle, 0, 1.21, -0.15, g);
      } else if (i === stoveIdx) {
        const g = this.group(x, zc, 0);
        this.box(0.6, 0.88, 0.6, M('#d9d9d9', { rough: 0.4, metal: 0.4 }), 0, 0.44, 0, g);
        this.box(0.5, 0.35, 0.012, M('#1a1a1a', { rough: 0.1 }), 0, 0.45, 0.306, g);
        this.box(0.4, 0.03, 0.03, handle, 0, 0.7, 0.33, g);
        for (const [bx, bz] of [[-0.14, -0.14], [0.14, -0.14], [-0.14, 0.14], [0.14, 0.14]]) {
          this.mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.012, 14), M('#151515'), bx, 0.886, bz, g).castShadow = false;
        }
        this.box(0.6, 0.12, 0.04, M('#cfcfcf', { metal: 0.4 }), 0, 1.0, -0.28, g);
        continue;
      } else {
        this.cabinet(`cab_k${i}`, 'Cabinet', x, zc, 0, 0.6, 0.86, 0.6, cab, handle);
      }
      this.box(0.6, 0.04, 0.62, top, x, 0.9, zc);
    }
    this.addRect(x0 - 0.3, zc - 0.31, x0 + (n - 1) * 0.6 + 0.3, zc + 0.31, 0.92);
    this.box(n * 0.6, 0.5, 0.02, M('#ffffff', { map: TEX.bathTile, rough: 0.3 }), x0 + (n - 1) * 0.3, 1.17, zc - 0.29).castShadow = false;
    upper.forEach((ux, k) => this.cabinet(`cab_u${k}`, 'Wall Cabinet', ux, zc - 0.125, 0, 0.58, 0.68, 0.35, cab, handle, true, 1.5, true));
  }
  tub(x, z, rot, len = 2.0) {
    const white = M('#f4f4f2', { rough: 0.25 });
    const g = this.group(x, z, rot);
    const t = 0.08;
    this.box(len, 0.55, t, white, 0, 0.275, -0.36, g);
    this.box(len, 0.55, t, white, 0, 0.275, 0.36, g);
    this.box(t, 0.55, 0.8, white, -len / 2 + 0.04, 0.275, 0, g);
    this.box(t, 0.55, 0.8, white, len / 2 - 0.04, 0.275, 0, g);
    this.box(len - 0.1, 0.1, 0.7, white, 0, 0.08, 0, g);
    this.box(0.05, 0.05, 0.18, M('#c8ccd0', { rough: 0.2, metal: 0.9 }), len / 2 - 0.15, 0.7, -0.3, g);
    this.solid(g);
  }
  toilet(x, z, rot) {
    const white = M('#f4f4f2', { rough: 0.25 });
    const g = this.group(x, z, rot);
    this.box(0.4, 0.4, 0.5, white, 0, 0.2, 0.05, g);
    this.box(0.42, 0.05, 0.52, white, 0, 0.42, 0.06, g);
    this.box(0.44, 0.4, 0.18, white, 0, 0.62, -0.2, g);
    this.solid(g);
  }
  vanity(id, x, z, rot, w = 0.8) {
    const chrome = M('#c8ccd0', { rough: 0.2, metal: 0.9 });
    this.cabinet(id, 'Vanity', x, z, rot, w, 0.8, 0.48, M('#e1ddd2', { rough: 0.6 }), chrome);
    const g = this.group(x, z, rot);
    this.box(w, 0.04, 0.5, M('#ffffff', { rough: 0.2 }), 0, 0.84, 0, g);
    this.box(w * 0.5, 0.012, 0.3, M('#dfe7ec', { rough: 0.1, po: 3 }), 0, 0.861, 0.02, g).castShadow = false;
    this.box(0.03, 0.2, 0.03, chrome, 0, 0.96, -0.18, g);
    this.solid(g);
  }
  mirror(x, z, rot) {
    const g = this.group(x, z, rot);
    this.box(0.78, 0.98, 0.015, M('#d9d3c6'), 0, 1.55, 0.0075, g).castShadow = false;
    this.box(0.7, 0.9, 0.02, M('#c9d6e0', { rough: 0.05, metal: 0.9 }), 0, 1.55, 0.02, g).castShadow = false;
  }
  shelves(x, z, rot, len = 1.8) {
    const metal = M('#c8ccd0', { rough: 0.3, metal: 0.8 });
    const g = this.group(x, z, rot);
    for (const y of [0.05, 0.45, 0.85, 1.25, 1.65]) this.box(len, 0.03, 0.36, metal, 0, y, 0, g);
    for (const sx of [-len / 2 + 0.02, len / 2 - 0.02]) for (const sz of [-0.16, 0.16]) this.box(0.03, 1.7, 0.03, metal, sx, 0.85, sz, g);
    const cols = ['#c0392b', '#2e86de', '#e1b12c', '#8e44ad', '#27ae60', '#7f8c8d'];
    const n = Math.floor(len / 0.22);
    for (let i = 0; i < n; i++) this.box(0.18, 0.25, 0.28, M(cols[i % cols.length], { rough: 0.8 }), -len / 2 + 0.15 + i * 0.22, i % 2 ? 1.39 : 0.59, 0, g);
    this.solid(g);
  }
  /**
   * Tool room: a workbench against the wall with a metal pegboard above it. (x, z) is the middle of the
   * bench's back edge at the wall; rot turns it so its front faces into the room. Leaves spots for the
   * tools: three hooks on the board (axe, machete, hammer) and two on the bench top (chainsaw, grenade).
   */
  toolBench(x, z, rot, width = 1.8) {
    const g = this.group(x, z, rot);
    const top = M('#9b7a52', { map: TEX.wood, rough: 0.75 });
    const frame = M('#4a4f55', { rough: 0.5, metal: 0.6 });
    const steel = M('#8f969c', { rough: 0.35, metal: 0.75 });
    const dark = M('#2c3034', { rough: 0.6, metal: 0.4 });
    const W = width, D = 0.62, H = 0.9;
    this.box(W, 0.06, D, top, 0, H - 0.03, D / 2, g); // thick wooden top
    for (const sx of [-W / 2 + 0.05, W / 2 - 0.05]) for (const sz of [0.06, D - 0.06]) this.box(0.05, H - 0.06, 0.05, frame, sx, (H - 0.06) / 2, sz, g);
    this.box(W - 0.1, 0.03, D - 0.1, frame, 0, 0.18, D / 2, g); // lower shelf
    this.box(W - 0.1, 0.06, 0.03, frame, 0, H - 0.1, D - 0.03, g); // front rail
    this.box(0.08, 0.1, 0.12, dark, -W / 2 + 0.16, H + 0.05, D - 0.12, g); // a vise
    this.box(0.12, 0.04, 0.04, steel, -W / 2 + 0.16, H + 0.12, D - 0.12, g);
    // the metal wall: a steel pegboard with grooves and a frame
    const BH = 1.1, by = H + 0.2 + BH / 2;
    this.box(W, BH, 0.02, steel, 0, by, 0.012, g);
    for (let i = 1; i < 6; i++) this.box(W - 0.04, 0.008, 0.006, dark, 0, by - BH / 2 + (BH * i) / 6, 0.024, g);
    for (const sx of [-W / 2, W / 2]) this.box(0.03, BH + 0.03, 0.03, frame, sx, by, 0.015, g);
    for (const sy of [by - BH / 2, by + BH / 2]) this.box(W + 0.03, 0.03, 0.03, frame, 0, sy, 0.015, g);
    this.solid(g);
    const spot = (lx, ly, lz, hang, tool) => {
      g.updateMatrixWorld(true);
      const p = new THREE.Vector3(lx, ly, lz).applyMatrix4(g.matrixWorld);
      this.toolSpots.push({ x: +p.x.toFixed(3), y: +p.y.toFixed(3), z: +p.z.toFixed(3), ry: rot, hang, tool });
    };
    // hooks: a small steel peg under each hanging tool (the long rake and shovel reach above the board)
    ['rake', 'axe', 'machete', 'hammer', 'shovel'].forEach((tool, i) => {
      const lx = -W / 2 + 0.14 + (i * (W - 0.28)) / 4;
      const peg = this.mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.07, 6), steel, lx, H + 0.32, 0.05, g);
      peg.rotation.x = Math.PI / 2;
      spot(lx, H + 0.26, 0.07, 1, tool);
    });
    spot(-W / 4, H + 0.005, D / 2, 0, 'chainsaw');
    spot(W / 4 + 0.1, H + 0.005, D / 2 + 0.05, 0, 'grenade');
    spot(W / 4 - 0.22, H + 0.005, D / 2 - 0.12, 0, 'flashlight');
  }
  washer(x, z, rot) {
    const g = this.group(x, z, rot);
    this.box(0.62, 0.85, 0.62, M('#f2efe8', { rough: 0.6 }), 0, 0.425, 0, g);
    const door = this.mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.03, 20), M('#2b3440', { rough: 0.2, metal: 0.5 }), 0, 0.45, 0.31, g);
    door.rotation.x = Math.PI / 2;
    this.box(0.5, 0.06, 0.02, M('#aab2bb'), 0, 0.77, 0.315, g);
    this.solid(g);
  }
  dresser(x, z, rot, w = 0.9) {
    const g = this.group(x, z, rot);
    this.box(w, 0.9, 0.5, M(this.layout.bright ? '#f2ede4' : '#e6d5b8'), 0, 0.45, 0, g);
    for (const y of [0.25, 0.55, 0.8]) this.box(w - 0.1, 0.02, 0.02, M('#5a3a22'), 0, y, 0.26, g);
    this.solid(g);
  }
  tvStand(x, z, rot, w = 1.6) {
    const g = this.group(x, z, rot);
    const black = M('#1d1d1f', { rough: 0.4 });
    this.box(w, 0.5, 0.45, M('#5a3a22', { rough: 0.7 }), 0, 0.25, 0, g);
    this.box(w * 0.85, 0.75 * (w / 1.6), 0.06, black, 0, 0.5 + 0.4 * (w / 1.6), -0.05, g);
    this.box(w * 0.8, 0.68 * (w / 1.6), 0.012, M('#0b0d12', { rough: 0.15, metal: 0.3 }), 0, 0.5 + 0.4 * (w / 1.6), -0.014, g);
    this.box(0.3, 0.04, 0.2, black, 0, 0.52, -0.05, g);
    this.solid(g);
  }
  coffeeTable(x, z, rot) {
    const wood = M('#8b5a33', { rough: 0.7 }), dark = M('#5a3a22', { rough: 0.7 });
    const g = this.group(x, z, rot);
    this.box(1.1, 0.05, 0.6, wood, 0, 0.42, 0, g);
    this.box(1.0, 0.02, 0.5, dark, 0, 0.15, 0, g);
    for (const [lx, lz] of [[-0.5, -0.25], [0.5, -0.25], [-0.5, 0.25], [0.5, 0.25]]) this.box(0.05, 0.42, 0.05, dark, lx, 0.21, lz, g);
    this.solid(g);
  }
  diningTable(x, z, rot, len = 1.6, wid = 0.9) {
    const dark = M('#5a3a22', { rough: 0.7 });
    const g = this.group(x, z, rot);
    this.box(len, 0.05, wid, M(this.layout.bright ? '#d9c3a0' : '#a87b4f', { rough: 0.6 }), 0, 0.74, 0, g);
    for (const [lx, lz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) this.box(0.06, 0.74, 0.06, dark, lx * (len / 2 - 0.08), 0.37, lz * (wid / 2 - 0.07), g);
    this.mesh(new THREE.CylinderGeometry(0.08, 0.06, 0.14, 12), M('#3a7ca5'), 0, 0.84, 0, g);
    this.solid(g);
  }
  island(x, z, w, d) {
    const g = this.group(x, z, 0);
    this.box(w, 0.88, d, M('#e9e4d8', { rough: 0.6 }), 0, 0.44, 0, g);
    this.box(w + 0.1, 0.04, d + 0.1, M('#e8e6e1', { rough: 0.2 }), 0, 0.9, 0, g);
    this.solid(g);
  }
  // dirty house clutter (decoration only, no collision)
  trashBag(x, z, s = 1) {
    const m = this.mesh(new THREE.IcosahedronGeometry(0.28 * s, 1), M('#151617', { rough: 0.35 }), x, 0.2 * s, z);
    m.scale.set(1, 0.75, 0.9);
    this.mesh(new THREE.ConeGeometry(0.06 * s, 0.12 * s, 6), M('#151617', { rough: 0.35 }), x, 0.42 * s, z);
  }
  stain(x, z, r, y = 0.02) {
    const m = this.mesh(new THREE.CircleGeometry(r, 14), M('#3a2a16', { transparent: true, opacity: 0.35, po: 4 }), x, y + 0.004, z);
    m.rotation.x = -Math.PI / 2;
    m.scale.set(1, 0.6 + Math.random() * 0.5, 1);
    m.castShadow = false;
  }
  pizzaBox(x, y, z, ry = 0) {
    const g = this.group(x, z, ry);
    this.box(0.36, 0.04, 0.36, M('#c8a064', { rough: 1 }), 0, y + 0.02, 0, g).castShadow = false;
    this.box(0.18, 0.006, 0.12, M('#b83a2a', { rough: 1 }), 0.05, y + 0.043, 0, g).castShadow = false;
  }
  clothes(x, z, color) {
    const m = this.mesh(new THREE.SphereGeometry(0.3, 10, 6), M(color, { rough: 1 }), x, 0.04, z);
    m.scale.set(1, 0.18, 0.7);
    m.castShadow = false;
  }

  openingTrim(axis, c, o, ext, primary = false) {
    const trim = this.mats.trim;
    const T = WALL_T + (ext ? 0.12 : 0.04);
    const off = ext ? ext * 0.025 : 0;
    const len = o.a1 - o.a0, mid = (o.a0 + o.a1) / 2;
    const B = (along, h, y, a) => (axis === 'x'
      ? this.box(along, h, T, trim, a, y, c + off)
      : this.box(T, h, along, trim, c + off, y, a));
    // top + sides overlap 2cm into the opening (no coplanar faces with the wall cut = no z-fighting)
    B(len + 0.16, 0.1, o.y1 + 0.03, mid);
    B(0.1, o.y1 - o.y0, (o.y0 + o.y1) / 2, o.a0 - 0.03);
    B(0.1, o.y1 - o.y0, (o.y0 + o.y1) / 2, o.a1 + 0.03);
    if (o.type === 'window') {
      B(len + 0.2, 0.06, o.y0 - 0.02, mid); // sill
      const glass = M('#a8c4d8', { transparent: true, opacity: 0.18, rough: 0.05, metal: 0.1 });
      // the player's house: every pane and post can be broken
      if (primary) { buildBreakableWindow(this, axis, c, o, glass, trim); return; }
      const gm = axis === 'x'
        ? this.box(len, o.y1 - o.y0, 0.02, glass, mid, (o.y0 + o.y1) / 2, c)
        : this.box(0.02, o.y1 - o.y0, len, glass, c, (o.y0 + o.y1) / 2, mid);
      gm.castShadow = false;
      // muntins
      const mu = axis === 'x'
        ? this.box(0.04, o.y1 - o.y0, 0.04, trim, mid, (o.y0 + o.y1) / 2, c)
        : this.box(0.04, o.y1 - o.y0, 0.04, trim, c, (o.y0 + o.y1) / 2, mid);
      mu.castShadow = false;
      const mh = axis === 'x'
        ? this.box(len, 0.04, 0.04, trim, mid, (o.y0 + o.y1) / 2, c)
        : this.box(0.04, 0.04, len, trim, c, (o.y0 + o.y1) / 2, mid);
      mh.castShadow = false;
    }
  }

  // ---------------- furniture
  picture(x, z, rotY, y, color) {
    // hung later, once every wall/door/window exists, so it can be checked
    this.pendingPictures.push({ x, z, rotY, y, color, parent: this.cur, yb: this.yb });
  }
  hangPictures() {
    for (const pc of this.pendingPictures) {
      const nx = Math.sin(pc.rotY), nz = Math.cos(pc.rotY); // the picture faces this way
      const bx = pc.x - nx * 0.12, bz = pc.z - nz * 0.12; // a point just inside the wall behind it
      const tx = Math.abs(nz) > 0.5 ? 1 : 0, tz = 1 - tx; // along the wall
      const ys = pc.yb + pc.y;
      // solid wall behind the whole frame (no door gap) ...
      const solid = [-0.4, 0, 0.4].every((o) => this.rects.some((r) => r.wall && pointInRect(bx + tx * o, bz + tz * o, r) && r.y0 <= ys && r.h >= ys));
      // ... and not over a window
      const overWindow = this.windows.some((w) => Math.hypot(w.x - pc.x, w.z - pc.z) < w.len / 2 + 0.5);
      if (!solid || overWindow) continue;
      const g = this.group(pc.x, pc.z, pc.rotY, pc.parent);
      this.box(0.7, 0.5, 0.03, M('#3a2a1a'), 0, pc.y, 0.015, g).castShadow = false;
      this.box(0.6, 0.4, 0.035, M(pc.color, { rough: 0.6 }), 0, pc.y, 0.02, g).castShadow = false;
    }
    this.pendingPictures = [];
  }

  rug(x, z, w, d, color, border) {
    const r = this.box(w, 0.006, d, M(border, { rough: 1, po: 2 }), x, 0.024, z);
    r.castShadow = false;
    const r2 = this.box(w - 0.2, 0.006, d - 0.2, M(color, { rough: 1, po: 3 }), x, 0.027, z);
    r2.castShadow = false;
  }

  sofa(x, z, rot, color) {
    const g = this.group(x, z, rot);
    const fab = M(color, { rough: 1 });
    const dark = M(new THREE.Color(color).multiplyScalar(0.8).getStyle(), { rough: 1 });
    this.box(2.2, 0.25, 0.9, dark, 0, 0.2, 0, g);
    for (const cx of [-0.68, 0, 0.68]) this.box(0.66, 0.16, 0.68, fab, cx, 0.4, 0.08, g);
    this.box(2.2, 0.55, 0.22, fab, 0, 0.55, -0.34, g);
    for (const ax of [-1.0, 1.0]) this.box(0.2, 0.55, 0.9, fab, ax, 0.38, 0, g);
    this.box(0.4, 0.3, 0.12, M('#e2c290', { rough: 1 }), -0.75, 0.6, -0.15, g).rotation.z = 0.15;
    this.solid(g);
  }
  armchair(x, z, rot, color) {
    const g = this.group(x, z, rot);
    const fab = M(color, { rough: 1 });
    this.box(0.9, 0.38, 0.85, fab, 0, 0.25, 0, g);
    this.box(0.9, 0.5, 0.2, fab, 0, 0.65, -0.32, g);
    for (const ax of [-0.4, 0.4]) this.box(0.14, 0.3, 0.85, fab, ax, 0.55, 0, g);
    this.solid(g);
  }
  bookshelf(x, z, rot) {
    const g = this.group(x, z, rot);
    const w = M('#6b4426', { rough: 0.7 });
    this.box(1.0, 1.9, 0.04, w, 0, 0.95, -0.15, g);
    for (const sx of [-0.48, 0.48]) this.box(0.04, 1.9, 0.34, w, sx, 0.95, 0, g);
    const cols = ['#a33', '#36a', '#3a6', '#c93', '#639', '#eee', '#333'];
    for (let s = 0; s < 5; s++) {
      const y = 0.05 + s * 0.42;
      this.box(0.96, 0.03, 0.32, w, 0, y, 0, g);
      if (s < 4) {
        let bx = -0.42;
        while (bx < 0.4) {
          const bw = 0.04 + Math.random() * 0.05, bh = 0.22 + Math.random() * 0.12;
          this.box(bw, bh, 0.22, M(cols[Math.floor(Math.random() * cols.length)], { rough: 0.8 }), bx + bw / 2, y + 0.015 + bh / 2, 0.02, g).castShadow = false;
          bx += bw + 0.01;
        }
      }
    }
    this.solid(g);
  }
  bed(x, z, rot, w, l, blanket, sheet) {
    const g = this.group(x, z, rot);
    const frame = M('#6b4426', { rough: 0.7 });
    this.box(w + 0.08, 0.3, l, frame, 0, 0.18, 0, g);
    this.box(w, 0.2, l - 0.06, M(sheet, { rough: 1 }), 0, 0.42, 0.02, g);
    this.box(w + 0.04, 0.08, l * 0.62, M(blanket, { rough: 1 }), 0, 0.53, l * 0.18, g);
    this.box(w + 0.1, 1.0, 0.08, frame, 0, 0.5, -l / 2, g);
    const pw = w > 1.2 ? [-w / 4, w / 4] : [0];
    for (const px of pw) this.box(w > 1.2 ? w / 2 - 0.12 : w - 0.2, 0.12, 0.38, M('#fbfaf6', { rough: 1 }), px, 0.58, -l / 2 + 0.3, g);
    this.solid(g);
  }
  wardrobe(x, z, rot, color = '#7a5232') {
    this.wardN = (this.wardN || 0) + 1;
    const it = this.cabinet(`ward_${this.wardN}`, 'Wardrobe', x, z, rot, 1.0, 1.95, 0.58, M(color, { rough: 0.7 }), M('#c9a64a', { metal: 0.7, rough: 0.3 }));
    this.box(1.04, 0.06, 0.62, M(color, { rough: 0.6 }), 0, 2.0, 0, it.group);
    this.solid(it.group);
  }
  desk(x, z, rot) {
    const g = this.group(x, z, rot);
    const w = M('#a87b4f', { rough: 0.6 });
    this.box(1.2, 0.04, 0.55, w, 0, 0.74, 0, g);
    this.box(0.4, 0.7, 0.5, w, 0.38, 0.36, 0, g);
    for (const y of [0.2, 0.5]) this.box(0.36, 0.012, 0.012, M('#3a2616'), 0.38, y, 0.256, g);
    this.box(0.04, 0.72, 0.5, w, -0.56, 0.36, 0, g);
    // desk lamp + laptop
    this.box(0.36, 0.02, 0.25, M('#2b2b2e', { rough: 0.3, metal: 0.4 }), -0.2, 0.77, 0.02, g);
    this.solid(g);
  }

  cabinet(id, name, x, z, rot, w, h, d, mat, handleMat, container = true, y = 0, upper = false) {
    const g = this.group(x, z, rot);
    g.position.y = y;
    const t = 0.02;
    this.box(t, h, d, mat, -w / 2 + t / 2, h / 2 + 0.02, 0, g);
    this.box(t, h, d, mat, w / 2 - t / 2, h / 2 + 0.02, 0, g);
    this.box(w, h, t, mat, 0, h / 2 + 0.02, -d / 2 + t / 2, g);
    this.box(w, t, d, mat, 0, 0.1, 0, g);
    this.box(w, t, d, mat, 0, h + 0.01, 0, g);
    if (!upper) this.box(w - 0.04, 0.06, d - 0.06, M('#3b3631'), 0, 0.05, -0.02, g).castShadow = false;
    this.box(w - 0.04, t, d - 0.06, mat, 0, h * 0.55, -0.02, g);
    // door
    const pivot = new THREE.Group();
    pivot.position.set(-w / 2 + 0.01, 0, d / 2 + 0.012);
    g.add(pivot);
    const panel = this.box(w - 0.025, h - 0.06, 0.022, mat, (w - 0.025) / 2, h / 2 + 0.03, 0, pivot, false);
    this.box(0.02, 0.14, 0.025, handleMat, w - 0.09, h * 0.62, 0.02, pivot, false);
    panel.castShadow = true;
    g.updateMatrixWorld(true);
    const inside = new THREE.Vector3(0, 0.14, 0).applyMatrix4(g.matrixWorld);
    const front = new THREE.Vector3(0, h * 0.55, d / 2 + 0.05).applyMatrix4(g.matrixWorld);
    const it = {
      id, kind: 'cab', name, pos: front, size: 's', open: false, pivot, angle: 0, openAngle: -1.95, group: g,
      insidePos: [inside.clone(), new THREE.Vector3(0, h * 0.55 + 0.03, 0).applyMatrix4(g.matrixWorld)],
    };
    this.inter.set(id, it);
    if (container) {
      for (const p of it.insidePos) this.itemSpots.push({ x: p.x, y: p.y, z: p.z, room: this.roomAt(p.x, p.z, p.y)?.id || 'kitchen', container: id });
    }
    return it;
  }

  fridge(x, z) {
    const g = this.group(x, z, 0);
    const body = M('#e6e8ea', { rough: 0.35, metal: 0.3 });
    const inner = M('#f6f8fa', { rough: 0.6 });
    const w = 0.8, h = 1.85, d = 0.72, t = 0.04;
    this.box(t, h, d, body, -w / 2 + t / 2, h / 2, 0, g);
    this.box(t, h, d, body, w / 2 - t / 2, h / 2, 0, g);
    this.box(w, h, t, body, 0, h / 2, -d / 2 + t / 2, g);
    this.box(w, t, d, body, 0, t / 2 + 0.02, 0, g);
    this.box(w, t, d, body, 0, h - t / 2, 0, g);
    this.box(w - 0.08, 0.02, d - 0.08, M('#d8e8f0', { transparent: true, opacity: 0.6 }), 0, 0.6, 0, g).castShadow = false;
    this.box(w - 0.08, 0.02, d - 0.08, M('#d8e8f0', { transparent: true, opacity: 0.6 }), 0, 1.1, 0, g).castShadow = false;
    this.box(w - 0.08, 0.02, d - 0.08, body, 0, 1.38, 0, g);
    this.fridgeInner = new THREE.MeshStandardMaterial({ color: '#f6f8fa', emissive: '#e8f4ff', emissiveIntensity: 0, roughness: 0.6 });
    this.box(w - 0.09, h - 0.1, 0.01, this.fridgeInner, 0, h / 2, -d / 2 + 0.05, g, false);
    void inner;
    const pivot = new THREE.Group();
    pivot.position.set(w / 2 - 0.01, 0, d / 2 + 0.02);
    g.add(pivot);
    this.box(w - 0.01, h - 0.04, 0.05, body, -(w - 0.01) / 2, h / 2, 0, pivot, false);
    this.box(0.03, 0.5, 0.04, M('#9aa0a6', { metal: 0.8, rough: 0.3 }), -w + 0.08, 1.15, 0.045, pivot, false);
    this.box(w - 0.02, 0.01, 0.052, M('#b8bcc2'), -(w - 0.01) / 2, 1.38, 0, pivot, false);
    g.updateMatrixWorld(true);
    this.addRect(x - w / 2, z - d / 2, x + w / 2, z + d / 2, h);
    const front = new THREE.Vector3(0, 1.1, d / 2 + 0.06).applyMatrix4(g.matrixWorld);
    const it = { id: 'fridge', kind: 'cab', name: 'Fridge', pos: front, size: 'm', open: false, pivot, angle: 0, openAngle: 1.95, light: this.fridgeInner };
    this.inter.set('fridge', it);
    for (const [px, py] of [[-0.15, 0.62], [0.15, 0.62], [0, 1.12]]) {
      const p = new THREE.Vector3(px, py, 0.05).applyMatrix4(g.matrixWorld);
      this.itemSpots.push({ x: p.x, y: p.y, z: p.z, room: 'kitchen', container: 'fridge' });
    }
  }

  // ---------------- throwable furniture
  throwable(type, x, z, rot, color) {
    const g = new THREE.Group();
    const add = (w, h, d, m, px, py, pz) => {
      const o = new THREE.Mesh(boxGeo(w, h, d), m);
      o.position.set(px, py, pz);
      o.castShadow = true; o.receiveShadow = true;
      g.add(o);
      return o;
    };
    const wood = M(color || '#8b5a33', { rough: 0.7 });
    let mass = 5, rad = 0.3, h = 1;
    switch (type) {
      case 'chair': {
        add(0.44, 0.05, 0.44, wood, 0, 0.46, 0);
        for (const [lx, lz] of [[-0.19, -0.19], [0.19, -0.19], [-0.19, 0.19], [0.19, 0.19]]) add(0.04, 0.46, 0.04, wood, lx, 0.23, lz);
        add(0.44, 0.48, 0.04, wood, 0, 0.72, -0.2);
        add(0.4, 0.06, 0.4, M('#c9b48a', { rough: 1 }), 0, 0.5, 0.01);
        mass = 6; rad = 0.28; h = 0.96;
        break;
      }
      case 'stool': {
        const m = M('#b5442a', { rough: 0.6 });
        const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.06, 14), m);
        seat.position.y = 0.68; seat.castShadow = true; g.add(seat);
        for (const [lx, lz] of [[-0.12, -0.12], [0.12, -0.12], [-0.12, 0.12], [0.12, 0.12]]) add(0.03, 0.66, 0.03, M('#2d2f33', { metal: 0.6, rough: 0.4 }), lx, 0.33, lz);
        mass = 4; rad = 0.22; h = 0.72;
        break;
      }
      case 'lamp': {
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.04, 16), M('#2d2f33', { metal: 0.5, rough: 0.4 }));
        base.position.y = 0.02; g.add(base);
        add(0.03, 1.4, 0.03, M('#2d2f33', { metal: 0.5, rough: 0.4 }), 0, 0.72, 0);
        const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.24, 0.3, 16, 1, true), M('#f1e3c4', { rough: 1, side: THREE.DoubleSide }));
        shade.position.y = 1.45; shade.castShadow = true; g.add(shade);
        mass = 3; rad = 0.2; h = 1.6;
        break;
      }
      case 'plant': {
        const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.15, 0.35, 14), M('#b3643a', { rough: 0.9 }));
        pot.position.y = 0.175; pot.castShadow = true; g.add(pot);
        const leaf = M('#3f7a35', { rough: 1 });
        for (const [lx, ly, lz, s] of [[0, 0.65, 0, 0.3], [0.12, 0.5, 0.05, 0.22], [-0.1, 0.55, -0.08, 0.24], [0.02, 0.85, 0.02, 0.2]]) {
          const l = new THREE.Mesh(new THREE.IcosahedronGeometry(s, 0), leaf);
          l.position.set(lx, ly, lz); l.castShadow = true; g.add(l);
        }
        mass = 4; rad = 0.22; h = 1.0;
        break;
      }
      case 'box': {
        add(0.5, 0.42, 0.42, M('#b08a5a', { rough: 1 }), 0, 0.21, 0);
        add(0.51, 0.06, 0.08, M('#d4c49a', { rough: 0.8 }), 0, 0.42, 0);
        mass = 5; rad = 0.3; h = 0.43;
        break;
      }
      case 'sidetable': {
        add(0.5, 0.04, 0.4, M('#6b4426'), 0, 0.58, 0);
        for (const [lx, lz] of [[-0.21, -0.16], [0.21, -0.16], [-0.21, 0.16], [0.21, 0.16]]) add(0.04, 0.58, 0.04, M('#6b4426'), lx, 0.29, lz);
        add(0.12, 0.2, 0.12, M('#3a7ca5', { rough: 0.3 }), 0.1, 0.7, 0);
        mass = 8; rad = 0.3; h = 0.8;
        break;
      }
      case 'nightstand': {
        add(0.5, 0.55, 0.42, M('#6b4426'), 0, 0.3, 0);
        add(0.42, 0.01, 0.01, M('#2a1a0a'), 0, 0.42, 0.211);
        add(0.06, 0.03, 0.03, M('#c9a64a', { metal: 0.7, rough: 0.3 }), 0, 0.42, 0.225);
        const lb = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.2, 12), M('#e2c290'));
        lb.position.set(0.1, 0.68, -0.05); lb.castShadow = true; g.add(lb);
        mass = 9; rad = 0.32; h = 0.8;
        break;
      }
      case 'coatrack': {
        add(0.04, 1.75, 0.04, M('#4a2e1a'), 0, 0.875, 0);
        add(0.4, 0.03, 0.03, M('#4a2e1a'), 0, 0.03, 0);
        add(0.03, 0.03, 0.4, M('#4a2e1a'), 0, 0.03, 0);
        add(0.32, 0.6, 0.12, M('#7a2e2e', { rough: 1 }), 0.08, 1.35, 0.05);
        mass = 4; rad = 0.2; h = 1.8;
        break;
      }
      case 'trash': {
        const c = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.15, 0.55, 14), M('#9aa0a6', { metal: 0.6, rough: 0.35 }));
        c.position.y = 0.275; c.castShadow = true; g.add(c);
        mass = 3; rad = 0.2; h = 0.56;
        break;
      }
      case 'chest': {
        add(0.75, 0.42, 0.45, M('#5a3018', { rough: 0.6 }), 0, 0.21, 0);
        add(0.77, 0.08, 0.47, M('#4a2412', { rough: 0.6 }), 0, 0.45, 0);
        for (const bx of [-0.25, 0.25]) add(0.05, 0.5, 0.48, M('#c9a64a', { metal: 0.7, rough: 0.3 }), bx, 0.25, 0);
        mass = 9; rad = 0.38; h = 0.5;
        break;
      }
      case 'toybox': {
        add(0.7, 0.45, 0.45, M('#2e86de', { rough: 0.6 }), 0, 0.225, 0);
        add(0.72, 0.06, 0.47, M('#f1c40f', { rough: 0.6 }), 0, 0.47, 0);
        mass = 7; rad = 0.36; h = 0.5;
        break;
      }
      default: break;
    }
    compactHierarchy(g);
    // pivot around the center so it can tumble, tip over and land upside down
    g.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(g);
    const cy = (bb.min.y + bb.max.y) / 2;
    g.position.y = -cy;
    const outer = new THREE.Group();
    outer.add(g);
    outer.position.set(x, this.yb + cy, z);
    outer.rotation.y = rot;
    this.dyn.add(outer);
    const half = { x: Math.max(Math.abs(bb.min.x), Math.abs(bb.max.x)), y: (bb.max.y - bb.min.y) / 2, z: Math.max(Math.abs(bb.min.z), Math.abs(bb.max.z)) };
    const f = {
      id: 'f' + this.furniture.length, type, mass, rad, h, mesh: outer, half, sx: 0, sz: 0,
      x, y: this.yb, z, ry: rot, rx: 0, rz: 0, vx: 0, vy: 0, vz: 0, spin: 0,
      state: 'rest', hit: false, home: { x, y: this.yb, z, ry: rot },
      tx: x, ty: this.yb, tz: z, // network targets
    };
    this.furniture.push(f);
    return f;
  }

  // ---------------- doors
  // ---------------- static merge (draw call reduction)
  /** Room a static mesh belongs to (for culling), or null for walls/shell/anything spanning rooms. */
  meshRoom(o, g) {
    if (o.userData.shell || !this.rooms.length) return null;
    g.computeBoundingBox();
    const b = g.boundingBox, cy = (b.min.y + b.max.y) / 2;
    for (const r of this.rooms) {
      const R = r.rect, base = r.base ?? 0;
      if (b.min.x >= R.x0 - 0.06 && b.max.x <= R.x1 + 0.06 && b.min.z >= R.z0 - 0.06 && b.max.z <= R.z1 + 0.06 && cy >= base - 0.1 && cy <= base + HOUSE.wallH + 0.2) return r;
    }
    return null;
  }

  mergeStatic(rootObj) {
    rootObj.updateMatrixWorld(true);
    const buckets = new Map();
    const remove = [];
    const byRoom = rootObj === this.hroot;
    rootObj.traverse((o) => {
      if (!o.isMesh || !o.userData.static) return;
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      g.applyMatrix4(o.matrixWorld);
      const room = byRoom ? this.meshRoom(o, g) : null;
      for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      if (!g.attributes.normal) g.computeVertexNormals();
      const key = o.material.uuid + (o.castShadow ? '|c' : '|n') + (room ? '|' + room.id + room.level : '');
      let b = buckets.get(key);
      if (!b) { b = { mat: o.material, cast: o.castShadow, geos: [], room }; buckets.set(key, b); }
      b.geos.push(g);
      remove.push(o);
    });
    for (const o of remove) o.parent.remove(o);
    for (const b of buckets.values()) {
      const merged = mergeGeometries(b.geos, false);
      for (const g of b.geos) g.dispose();
      if (!merged) continue;
      merged.userData.own = true;
      const m = new THREE.Mesh(merged, b.mat);
      m.castShadow = b.cast && !b.mat.transparent;
      m.receiveShadow = !b.mat.transparent;
      if (b.room) { m.userData.room = b.room; (this.roomMeshes ||= []).push(m); }
      rootObj.add(m);
    }
  }

  // ---------------- queries
  /** Which floor (index into levels) a height belongs to. */
  levelOf(y) {
    let li = 0;
    const lv = this.levels || [];
    for (let i = 1; i < lv.length; i++) if (y >= lv[i].base - 0.6) li = i;
    return li;
  }
  roomAt(x, z, y) {
    const li = y === undefined ? 0 : this.levelOf(y);
    let any = null;
    for (const r of this.rooms) {
      if (!pointInRect(x, z, r.rect)) continue;
      if ((r.level || 0) === li) return r;
      any = any || r;
    }
    return y === undefined ? any : null;
  }
  isInside(x, z) { return x > HOUSE.x0 && x < HOUSE.x1 && z > HOUSE.z0 && z < HOUSE.z1; }
  /** Is someone at this height standing on your unit's floor? */
  isDark(x, z, y) {
    const r = this.roomAt(x, z, y);
    return !!r && this.lightAt(x, z, y) < 0.35;
  }
  floorBase(y) {
    return (this.levels && this.levels[this.levelOf(y)]?.base) || 0;
  }
  /** Ceiling height above a point (Infinity outside the house). */
  ceilAt(x, z, y) {
    if (!this.isInside(x, z) || y >= HOUSE.top - 0.3) return Infinity; // outside, or up on the roof
    const lv = this.levels || [];
    // the stairwell is open all the way to the top floor's ceiling
    if (this.hole && lv.length > 1 && pointInRect(x, z, this.hole, 0.3)) return lv[lv.length - 1].base + lv[lv.length - 1].wallH;
    return this.floorBase(y) + HOUSE.wallH;
  }
  /** Rough brightness estimate: room lamp + sunlight through that room's windows. */
  lightAt(x, z, y) {
    const room = this.roomAt(x, z, y);
    let L = room && room.on ? 1.5 : 0;
    for (const w of this.windows) {
      if (room && (w.level !== (room.level || 0) || !pointInRect(w.x - w.nx * 0.3, w.z - w.nz * 0.3, room.rect))) continue;
      const d2 = (x - w.x) ** 2 + (z - w.z) ** 2;
      L += (w.sun * w.len * 0.25 * (this.windowMul ?? 1)) / (1 + d2 * 0.35);
    }
    return L;
  }
  /**
   * Collision rects overlapping an area, from a 2 m grid (rebuilt when the rect list changes), so a check
   * only looks at what's nearby instead of every rect in the map.
   */
  near(x0, z0, x1, z1) {
    const C = 2;
    if (this._grid === undefined || this._gridRef !== this.rects || this._gridN !== this.rects.length) {
      this._grid = new Map(); this._gridRef = this.rects; this._gridN = this.rects.length;
      for (const r of this.rects) {
        const i0 = Math.floor(r.x0 / C), i1 = Math.floor(r.x1 / C), j0 = Math.floor(r.z0 / C), j1 = Math.floor(r.z1 / C);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
          const k = i * 100000 + j;
          let cell = this._grid.get(k);
          if (!cell) { cell = []; this._grid.set(k, cell); }
          cell.push(r);
        }
      }
    }
    const q = (this._q = (this._q || 0) + 1), out = this._nearOut || (this._nearOut = []);
    out.length = 0;
    const i0 = Math.floor(Math.min(x0, x1) / C), i1 = Math.floor(Math.max(x0, x1) / C);
    const j0 = Math.floor(Math.min(z0, z1) / C), j1 = Math.floor(Math.max(z0, z1) / C);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const cell = this._grid.get(i * 100000 + j);
      if (!cell) continue;
      for (const r of cell) if (r._q !== q) { r._q = q; out.push(r); }
    }
    return out.slice();
  }
  /** Does rect r block someone with feet at feetY who is `height` tall (crouching = shorter)? */
  blocks(r, feetY, height = 1.7) { return r.active && !r.door && r.h > feetY + 0.36 && r.y0 < feetY + height; }
  resolveCircle(p, rad, feetY, height = 1.7) {
    const nr = this.near(p.x - rad - 1, p.z - rad - 1, p.x + rad + 1, p.z + rad + 1);
    for (let it = 0; it < 2; it++) {
      for (const r of nr) {
        if (!this.blocks(r, feetY, height)) continue;
        const push = circleRect(p.x, p.z, rad, r);
        if (push) { p.x += push[0]; p.z += push[1]; }
      }
      this.doorPush(p, rad, feetY, feetY + height);
    }
  }
  /** Door panels are solid in any position (open, closed or halfway): push a circle out of each panel. */
  doorPush(p, rad, y0, y1) {
    const T = 0.03; // half panel thickness
    for (const it of this.inter.values()) {
      const sg = it.seg;
      if (!sg || y1 <= sg.y0 + 0.02 || y0 >= sg.y0 + 2.07) continue;
      const ex = sg.bx - sg.ax, ez = sg.bz - sg.az, L2 = ex * ex + ez * ez;
      let t = ((p.x - sg.ax) * ex + (p.z - sg.az) * ez) / L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const cx = sg.ax + ex * t, cz = sg.az + ez * t;
      const dx = p.x - cx, dz = p.z - cz, d = Math.hypot(dx, dz), min = rad + T;
      if (d >= min) continue;
      if (d > 1e-5) { p.x += (dx / d) * (min - d); p.z += (dz / d) * (min - d); }
      else { p.x += (-ez / Math.sqrt(L2)) * min; p.z += (ex / Math.sqrt(L2)) * min; }
    }
  }
  moveCircle(p, rad, feetY, dx, dz, height = 1.7) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / (rad * 0.5)));
    for (let i = 0; i < steps; i++) {
      const ox = p.x, oz = p.z;
      p.x += dx / steps; p.z += dz / steps;
      this.resolveCircle(p, rad, feetY, height);
      // spiral steps above you work like a wall
      if (this.spiral && this.spiralBlocks(p.x, p.z, feetY, height, rad)) { p.x = ox; p.z = oz; }
    }
  }
  /**
   * Body collision from real limb hitboxes: parts = [{dx, dz, r, y0, y1}] (offsets from the feet point).
   * Each part is pushed out of anything at its own height; steps you can walk up don't block.
   */
  resolveBody(p, feetY, parts) {
    const nr = this.near(p.x - 1.5, p.z - 1.5, p.x + 1.5, p.z + 1.5);
    for (let it = 0; it < 2; it++) {
      for (const pt of parts) {
        const c = { x: p.x + pt.dx, z: p.z + pt.dz };
        const y0 = feetY + pt.y0, y1 = feetY + pt.y1;
        for (const r of nr) {
          if (!r.active || r.door || r.h <= feetY + 0.36 || r.h <= y0 || r.y0 >= y1) continue;
          const push = circleRect(c.x, c.z, pt.r, r);
          if (push) { c.x += push[0]; c.z += push[1]; }
        }
        this.doorPush(c, pt.r, y0, y1);
        p.x = c.x - pt.dx; p.z = c.z - pt.dz;
      }
    }
  }
  /** How deep the body is pushed into the spiral staircase (rail or steps). */
  spiralPen(x, z, feetY, parts) {
    let pen = 0;
    for (const pt of parts) {
      const height = pt.y1;
      if (this.spiralBlocks(x + pt.dx, z + pt.dz, feetY, height, pt.r)) {
        const S = this.spiral, r = Math.hypot(x + pt.dx - S.cx, z + pt.dz - S.cz);
        pen = Math.max(pen, 0.05 + Math.max(0, pt.r + 0.04 - Math.abs(r - (S.R - 0.04))));
      }
    }
    return pen;
  }
  moveBody(p, feetY, dx, dz, parts) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dz)) / 0.1));
    for (let i = 0; i < steps; i++) {
      const ox = p.x, oz = p.z;
      const before = this.spiral ? this.spiralPen(ox, oz, feetY, parts) : 0;
      p.x += dx / steps; p.z += dz / steps;
      this.resolveBody(p, feetY, parts);
      // the spiral only stops moves that push you deeper in, so you can always step back out
      if (this.spiral && this.spiralPen(p.x, p.z, feetY, parts) > before + 1e-4) { p.x = ox; p.z = oz; }
    }
  }

  /** Is there something above a crouching player that would hit their head if they stood up? */
  headBlocked(x, z, rad, feetY) {
    for (const r of this.near(x - rad, z - rad, x + rad, z + rad)) {
      if (!r.active || r.h <= feetY + 0.36 || r.y0 < feetY + 1.0 || r.y0 >= feetY + 1.7) continue;
      if (circleOverlapsRect(x, z, rad * 0.95, r)) return true;
    }
    return false;
  }
  groundAt(x, z, rad, feetY) {
    let g = 0;
    for (const r of this.near(x - rad, z - rad, x + rad, z + rad)) {
      if (!r.active || r.h > feetY + 0.36 || r.h <= g || r.h > 90) continue;
      if (circleOverlapsRect(x, z, rad * 0.6, r)) g = r.h;
    }
    const hs = this.spiral ? this.spiralHeights(x, z) : null;
    if (hs) for (const h of hs) if (h <= feetY + 0.36 && h > g) g = h;
    return g;
  }
  /** Line of sight at height (base + yRel), blocked by walls / closed doors / tall furniture. */
  losBlocked(x1, z1, x2, z2, yRel = 1.3, base = 0, ignoreX, ignoreZ, glass = false) {
    const y = base + yRel;
    for (const r of this.near(x1, z1, x2, z2)) {
      if (!r.active || r.h < y || r.y0 > y) continue;
      if (ignoreX !== undefined && pointInRect(ignoreX, ignoreZ, r, 0.05)) continue; // the thing the target sits on
      const t = segRectT(x1, z1, x2, z2, r);
      if (t < 0) continue;
      // glass = see-through: a wall is no obstacle where the line passes through a window (unless it's boarded up)
      if (glass && r.wall && this.throughWindow(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t, y)) continue;
      return true;
    }
    return false;
  }
  surface(x0, x1, z0, z1, kind, house = false) { this.surfaces.push({ x0, x1, z0, z1, kind, house }); }
  /** What's underfoot here: the room's floor inside, otherwise street, concrete or grass. */
  surfaceAt(x, z, y) {
    const r = this.roomAt(x, z, y);
    if (r) return r.floor;
    // later entries (paths on top of the lawn, the house's own concrete) win
    for (let i = this.surfaces.length - 1; i >= 0; i--) {
      const s = this.surfaces[i];
      if (x >= s.x0 && x <= s.x1 && z >= s.z0 && z <= s.z1) return s.kind;
    }
    return 'grass';
  }
  /** Is this point (on a wall) inside a window opening that isn't boarded up? */
  throughWindow(x, z, y) {
    for (const win of this.breakWins) {
      const along = win.axis === 'x' ? x : z, across = win.axis === 'x' ? z : x;
      if (Math.abs(across - win.c) > 0.3 || along < win.a0 || along > win.a1) continue;
      if (y < win.base + win.y0 || y > win.base + win.y1) continue;
      if (win.parts.some((p) => p.kind === 'board' && !p.broken)) return false;
      return true;
    }
    return false;
  }
  /** Camera collision: fraction (0..1) of the segment that is clear + ceiling limit. */
  cameraClip(x1, y1, z1, x2, y2, z2, feetY = 0) {
    let t = 1;
    const lo = Math.min(y1, y2) - 0.2, hi = Math.max(y1, y2) + 0.2;
    for (const r of this.near(Math.min(x1, x2) - 0.2, Math.min(z1, z2) - 0.2, Math.max(x1, x2) + 0.2, Math.max(z1, z2) + 0.2)) {
      if (!r.active || r.h - r.y0 < 1.4 || r.h < lo || r.y0 > hi) continue;
      const tt = segRectT(x1, z1, x2, z2, r, 0.18);
      if (tt >= 0 && tt < t) t = tt;
    }
    const cx = x1 + (x2 - x1) * t, cz = z1 + (z2 - z1) * t;
    const cy = y1 + (y2 - y1) * t;
    let maxY = Infinity;
    if (this.isInside(cx, cz) || this.isInside(x1, z1)) maxY = Math.max(this.ceilAt(x1, z1, feetY), this.ceilAt(cx, cz, feetY)) - 0.2;
    return { t: Math.max(0, t), maxY: cy > maxY ? maxY : Infinity };
  }

  // ---------------- interactables state
  setInter(id, open) {
    const it = this.inter.get(id);
    if (!it) return;
    it.open = !!open;
    if (it.kind === 'door') this.navDirty = true;
    if (it.kind === 'lock') {
      it.door.locked = it.open;
    }
    if (it.kind === 'switch') {
      it.room.on = it.open;
      this.lampT = 0; // re-pick which rooms get the lamps right away
      it.room.bulbMat.emissiveIntensity = it.open ? 2.2 : 0;
      it.toggle.rotation.x = it.open ? -0.5 : 0.5;
    }
  }
  interStates() {
    const o = {};
    for (const [id, it] of this.inter) o[id] = it.open ? 1 : 0;
    return o;
  }
  applyInterStates(states) {
    for (const id of Object.keys(states)) this.setInter(id, states[id]);
  }
  interLabel(it) {
    if (it.kind === 'switch') return it.open ? 'Turn Off' : 'Turn On';
    return it.open ? 'Close' : 'Open';
  }
  isContainerOpen(id) {
    const it = this.inter.get(id);
    return !it || it.open;
  }

  /** Links between rooms (doors, arches, the stairwell) used to work out which rooms can be seen. */
  buildPortals() {
    this.portals = [];
    const side = (axis, c, mid, base, s) => (axis === 'z' ? this.roomAt(c + s * 0.3, mid, base + 0.5) : this.roomAt(mid, c + s * 0.3, base + 0.5));
    for (const d of this.doorDefs) {
      const mid = (d.a0 + d.a1) / 2;
      const a = side(d.axis, d.c, mid, d.base, -1), b = side(d.axis, d.c, mid, d.base, 1);
      this.portals.push({ a, b, door: this.inter.get(d.id) });
    }
    for (const ar of this.arches) {
      const mid = (ar.a0 + ar.a1) / 2;
      this.portals.push({ a: side(ar.axis, ar.c, mid, ar.base, -1), b: side(ar.axis, ar.c, mid, ar.base, 1), door: null });
    }
    // open stairwell: the halls of every floor see each other
    if (this.hole) {
      const halls = this.rooms.filter((r) => pointInRect((this.hole.x0 + this.hole.x1) / 2, (this.hole.z0 + this.hole.z1) / 2, r.rect));
      for (let i = 0; i < halls.length; i++) for (let j = i + 1; j < halls.length; j++) this.portals.push({ a: halls[i], b: halls[j], door: null });
    }
  }

  /**
   * Rooms that could be visible from a camera position: its room plus everything reachable through
   * open doors, arches and the stairwell. null = camera is outside, show everything.
   */
  visibleRooms(x, y, z) {
    // from outside (or up on the roof) you can only see in through windows and open outside doors
    const outside = !this.isInside(x, z) || y > HOUSE.top + 0.2;
    let start = null;
    if (!outside) start = this.roomAt(x, z, y - 1.2) || this.roomAt(x, z, y - 0.4);
    const seen = new Set();
    const queue = [];
    if (start) { seen.add(start); queue.push(start); }
    else {
      // rooms with a window, or with an open door to the outside
      for (const r of this.rooms) if (r.windows > 0) { seen.add(r); queue.push(r); }
      for (const p of this.portals) {
        const isOpen = !p.door || Math.abs(p.door.angle) >= 0.12;
        if (!isOpen) continue;
        if (p.a === null && p.b && !seen.has(p.b)) { seen.add(p.b); queue.push(p.b); }
        if (p.b === null && p.a && !seen.has(p.a)) { seen.add(p.a); queue.push(p.a); }
      }
    }
    while (queue.length) {
      const r = queue.shift();
      for (const p of this.portals) {
        if (p.door && Math.abs(p.door.angle) < 0.12) continue; // closed door
        const other = p.a === r ? p.b : p.b === r ? p.a : undefined;
        if (other === undefined) continue;
        if (other === null) { if (!outside) return null; continue; } // inside, looking out an open outside door: show everything
        if (!seen.has(other)) { seen.add(other); queue.push(other); }
      }
    }
    return seen;
  }

  /** Open door panels become obstacles on the navigation grid so intruders walk around them. */
  updateDoorNav() {
    this.navDirty = false;
    this.navVersion = (this.navVersion || 0) + 1;
    if (!this.navs) return;
    const per = this.navs.map(() => []);
    for (const it of this.inter.values()) {
      if (it.kind !== 'door' || !it.open) continue;
      it.pivot.updateMatrixWorld(true);
      const a = new THREE.Vector3().setFromMatrixPosition(it.pivot.matrixWorld);
      const th = (it.base || 0) + it.openAngle;
      const b = { x: a.x + Math.cos(th) * it.width, z: a.z - Math.sin(th) * it.width };
      per[this.levelOf(it.y0 + 0.1)]?.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z });
    }
    this.navs.forEach((n, i) => n.setDynamicSegments(per[i], 0.3));
  }

  /** How many room lamps the renderer carries (each one costs on every lit surface, on or off). */
  lampCount() { return this.quality === 'low' ? 2 : this.quality === 'high' ? 6 : 4; }

  /** Point the pooled lamps at the lit rooms nearest the camera. */
  updateLamps(dt) {
    const K = this.lampCount();
    this.lampPool = this.lampPool || [];
    while (this.lampPool.length < K) { const l = new THREE.PointLight('#ffdcae', 0, 8, 1.6); this.scene.add(l); this.lampPool.push(l); }
    while (this.lampPool.length > K) { const l = this.lampPool.pop(); this.scene.remove(l); }
    this.lampT = (this.lampT || 0) - dt;
    if (this.lampT > 0) return;
    this.lampT = 0.25;
    const cam = this.cameraRef ? this.cameraRef.position : { x: 0, y: 1.6, z: -10 };
    const lit = this.rooms.filter((r) => r.on && r.lamp)
      .map((r) => ({ r, d: Math.hypot(r.lamp.x - cam.x, (r.lamp.y - cam.y) * 2, r.lamp.z - cam.z) }))
      .sort((a, b) => a.d - b.d);
    this.lampPool.forEach((l, i) => {
      const e = lit[i];
      if (!e) { l.intensity = 0; return; }
      const lp = e.r.lamp;
      l.position.set(lp.x, lp.y, lp.z); l.distance = lp.dist; l.color.set(lp.color); l.intensity = lp.on;
    });
  }

  update(dt) {
    if (this.navDirty) this.updateDoorNav();
    this.updateLamps(dt);
    // a flashlight's shadow map only needs redrawing while that flashlight is on
    for (const L of [this.spot, this.dropLight, this.npcLight]) L.shadow.autoUpdate = L.intensity > 0;
    if (this.debris.length) this.updateDebris(dt);
    for (const it of this.inter.values()) {
      if (it.kind === 'door' || it.kind === 'cab') {
        const target = it.open ? it.openAngle : 0;
        it.angle += (target - it.angle) * (1 - Math.exp(-9 * dt));
        let wob = 0;
        if (it.rattleT > 0) { // budging against the bolt
          it.rattleT -= dt;
          wob = Math.sin(it.rattleT * 48) * 0.035 * Math.min(1, it.rattleT / 0.2) * Math.sign(it.openAngle || 1);
        }
        it.pivot.rotation.y = (it.base || 0) + it.angle + wob;
        if (it.rect) it.rect.active = Math.abs(it.angle) < 0.45;
        if (it.kind === 'door') {
          it.pivot.updateMatrixWorld(true);
          const a = new THREE.Vector3(0.0, 0, 0).applyMatrix4(it.pivot.matrixWorld);
          const b = new THREE.Vector3(it.width, 0, 0).applyMatrix4(it.pivot.matrixWorld);
          it.seg = { ax: a.x, az: a.z, bx: b.x, bz: b.z, y0: a.y };
        }
        if (it.light) it.light.emissiveIntensity = Math.abs(it.angle) > 0.2 ? 1.0 : 0;
      } else if (it.kind === 'lock') {
        // twist a quarter turn to lock, back to upright to unlock
        it.turn += ((it.open ? -Math.PI / 2 : 0) - it.turn) * (1 - Math.exp(-16 * dt));
        it.lever.rotation.z = it.turn;
        it.root.updateMatrixWorld(true);
        it.pos.set(0, 0, 0.1).applyMatrix4(it.root.matrixWorld); // a point just off the door, on the lock's side
      }
    }
    if (this.flameMat) this.flameMat.emissiveIntensity = 2.2 + Math.sin(performance.now() * 0.013) * 0.35 + Math.sin(performance.now() * 0.031) * 0.2;
    if (this.flashT > 0) {
      this.flashT -= dt;
      this.flash.intensity = Math.max(0, this.flashT / 0.5) * 140;
    }
  }

  explosionFlash(x, y, z) {
    this.flash.position.set(x, y + 0.6, z);
    this.flashT = 0.5;
    this.flash.intensity = 140;
  }

  /** Reset doors/lights/furniture of the current house. */
  resetState() {
    for (const it of this.inter.values()) this.setInter(it.id, it.kind === 'lock' && it.outer);
    for (const it of this.inter.values()) { if (it.pivot) { it.angle = 0; it.pivot.rotation.y = it.base || 0; } if (it.rect) it.rect.active = true; }
    for (const f of this.furniture) {
      f.x = f.tx = f.home.x; f.z = f.tz = f.home.z; f.y = f.ty = f.home.y; f.ry = f.home.ry; f.rx = f.rz = 0;
      f.vx = f.vy = f.vz = 0; f.state = 'rest'; f.hit = false;
      f.sx = f.sz = 0;
      f.mesh.position.set(f.x, f.y + f.half.y, f.z); f.mesh.rotation.set(0, f.ry, 0);
    }
  }
}

Object.assign(World.prototype, windowMethods);

const _e = new THREE.Euler(), _qv = new THREE.Vector3();
/** Shape of a furniture piece in its current rotation: lift (center above its lowest point), height, horizontal radius. */
export function furnShape(f) {
  _e.set(f.rx, f.ry, f.rz);
  let minY = Infinity, maxY = -Infinity, rad = 0;
  const { x: hx, y: hy, z: hz } = f.half;
  for (let i = 0; i < 8; i++) {
    _qv.set(i & 1 ? hx : -hx, i & 2 ? hy : -hy, i & 4 ? hz : -hz).applyEuler(_e);
    if (_qv.y < minY) minY = _qv.y;
    if (_qv.y > maxY) maxY = _qv.y;
    rad = Math.max(rad, Math.hypot(_qv.x, _qv.z));
  }
  return { lift: -minY, height: maxY - minY, rad: Math.max(0.15, rad * 0.78) };
}
export const QUARTER = Math.PI / 2;
export const snapQuarter = (a) => Math.round(a / QUARTER) * QUARTER;


// =====================================================================
// Premade house layouts. All coordinates are world x/z; the front door is always at x=0, z=-12.
const win = (a0, a1, y0 = 0.9, y1 = 2.1) => ({ a0, a1, y0, y1, type: 'window' });
const door = (a0, a1) => ({ a0, a1, y0: 0, y1: 2.1, type: 'door' });
const arch = (a0, a1) => ({ a0, a1, y0: 0, y1: 2.3, type: 'arch' });
const P = Math.PI;

const MEDIUM = {
  kind: 'medium', name: 'Medium house', x0: -8, x1: 8, z0: -24, z1: -12, wallH: 2.8, paint: '#ddd3c1', lightMul: 1,
  rooms: [
    ['living', 'Living Room', -8, -1.5, -18, -12, 'wood', { x: -1.59, z: -14.05, nx: -1, nz: 0 }],
    ['kitchen', 'Kitchen', -8, -1.5, -24, -18, 'tile', { x: -1.59, z: -20.05, nx: -1, nz: 0 }],
    ['hall', 'Hallway', -1.5, 1.5, -24, -12, 'wood', { x: -1.41, z: -13.0, nx: 1, nz: 0 }],
    ['bed1', 'Master Bedroom', 1.5, 8, -17, -12, 'carpet', { x: 1.59, z: -13.55, nx: 1, nz: 0 }],
    ['bath', 'Bathroom', 1.5, 5, -20.5, -17, 'bathTile', { x: 1.59, z: -17.8, nx: 1, nz: 0 }],
    ['storage', 'Tool Room', 5, 8, -20.5, -17, 'concrete', { x: 5.75, z: -17.09, nx: 0, nz: -1 }],
    ['bed2', 'Kids Bedroom', 1.5, 8, -24, -20.5, 'carpet2', { x: 1.59, z: -21.35, nx: 1, nz: 0 }],
  ],
  walls: [
    { axis: 'x', c: -12, a0: -8.1, a1: 8.1, ext: 1, open: [win(-6.5, -3.5), door(-0.5, 0.5), win(3.5, 6.5)] },
    { axis: 'x', c: -24, a0: -8.1, a1: 8.1, ext: -1, open: [win(-6, -4, 1.1, 2.1), door(-0.5, 0.5), win(4, 6)] },
    { axis: 'z', c: -8, a0: -24.1, a1: -11.9, ext: -1, open: [win(-22.6, -20.4)] },
    { axis: 'z', c: 8, a0: -24.1, a1: -11.9, ext: 1, open: [win(-23.2, -21.4), win(-15.5, -13.5)] },
    { axis: 'z', c: -1.5, a0: -24, a1: -12, open: [door(-15.5, -14.5), door(-21.5, -20.5)] },
    { axis: 'z', c: 1.5, a0: -24, a1: -12, open: [door(-15, -14), door(-19.25, -18.25), door(-22.75, -21.75)] },
    { axis: 'x', c: -18, a0: -8, a1: -1.5, open: [arch(-3.6, -2.2)] },
    { axis: 'x', c: -17, a0: 1.5, a1: 8, open: [door(6.2, 7.2)] },
    { axis: 'x', c: -20.5, a0: 1.5, a1: 8, open: [] },
    { axis: 'z', c: 5, a0: -20.5, a1: -17, open: [] },
  ],
  doors: [
    ['door_front', 'Front Door', 'x', -12, -0.5, 0.5, 1, '#8e2a2a'],
    ['door_back', 'Back Door', 'x', -24, -0.5, 0.5, -1, '#f1efe9'],
    ['door_living', 'Living Room Door', 'z', -1.5, -15.5, -14.5, -1, '#f1efe9'],
    ['door_kitchen', 'Kitchen Door', 'z', -1.5, -21.5, -20.5, -1, '#f1efe9'],
    ['door_bed1', 'Bedroom Door', 'z', 1.5, -15, -14, 1, '#f1efe9'],
    ['door_bath', 'Bathroom Door', 'z', 1.5, -19.25, -18.25, 1, '#f1efe9'],
    ['door_bed2', 'Bedroom Door', 'z', 1.5, -22.75, -21.75, 1, '#f1efe9'],
    ['door_storage', 'Storage Door', 'x', -17, 6.2, 7.2, 1, '#f1efe9'],
  ],
  outside: [['broom', 1.6, 0.17, -10.6, 0.3], ['rake', -4.2, 0, -8.6, 1.1], ['shovel', 10.0, 0, -19.5, -0.6], ['golf', 3.8, 0, -27.2, 0.4], ['bat', -3.2, 0, -26.6, -1.2]],
  furnish(w) {
    // living room
    w.tvStand(-7.68, -15, P / 2, 1.6);
    w.sofa(-3.6, -15, -P / 2, '#5d6f8a');
    w.coffeeTable(-5.5, -15, P / 2);
    w.armchair(-5.0, -17.35, 0, '#7a4f3a');
    w.bookshelf(-7.73, -12.75, P / 2);
    w.rug(-5.5, -15, 2.6, 1.9, '#8a3b3b', '#d9b779');
    w.throwable('lamp', -2.0, -12.5, 0);
    w.throwable('plant', -7.45, -17.45, 0);
    w.throwable('chair', -2.3, -13.3, -P / 2 - 0.4, '#a0703f');
    w.picture(-6.6, -17.925, 0, 1.65, '#3a6ea5');
    w.picture(-1.575, -16.7, -P / 2, 1.65, '#c08a3a');
    // kitchen
    w.kitchenRow(-7.625, 9, -23.62, 4, 6, [-7.325, -6.725, -3.725, -3.125]);
    w.fridge(-2.12, -23.55);
    w.diningTable(-5.0, -20.6, 0, 1.6, 0.9);
    w.throwable('chair', -5.4, -19.85, P, '#a0703f');
    w.throwable('chair', -4.6, -19.85, P, '#a0703f');
    w.throwable('chair', -5.4, -21.35, 0, '#a0703f');
    w.throwable('chair', -4.6, -21.35, 0, '#a0703f');
    w.throwable('stool', -7.4, -19.0, 0);
    w.throwable('stool', -2.4, -19.3, 0);
    w.throwable('trash', -7.5, -22.7, 0);
    // hall
    w.rug(0, -15.5, 1.2, 4.5, '#3b5a7a', '#c9b48a');
    w.rug(0, -21.5, 1.2, 3.0, '#3b5a7a', '#c9b48a');
    w.throwable('sidetable', 1.1, -12.55, 0);
    w.throwable('coatrack', -1.15, -13.55, 0);
    w.picture(1.425, -16.6, -P / 2, 1.6, '#4a7a4a');
    w.picture(-1.425, -18.0, P / 2, 1.6, '#7a4a6a');
    // master bedroom
    w.bed(4.2, -15.87, 0, 1.6, 2.1, '#7a8fb0', '#e8e4da');
    w.throwable('nightstand', 2.98, -16.62, 0);
    w.throwable('nightstand', 5.42, -16.62, 0);
    w.wardrobe(7.62, -12.85, -P / 2);
    w.desk(2.45, -12.38, P);
    w.throwable('chair', 2.45, -13.05, 0, '#3a3a3a');
    w.throwable('lamp', 7.55, -16.55, 0);
    w.rug(4.2, -14.2, 2.4, 1.4, '#c9b48a', '#8a6a4a');
    // bathroom
    w.tub(3.9, -20.06, 0, 2.0);
    w.box(2.0, 0.03, 0.03, M('#c8ccd0', { rough: 0.2, metal: 0.9 }), 3.9, 2.0, -19.64);
    w.box(0.5, 1.4, 0.02, M('#7ec8c8', { rough: 0.9 }), 3.0, 1.3, -19.64).castShadow = false;
    w.toilet(4.66, -18.05, -P / 2);
    w.vanity('vanity', 2.55, -17.33, P, 0.8);
    w.mirror(2.55, -17.075, P);
    w.box(0.4, 0.6, 0.04, M('#4a8fbf', { rough: 1 }), 4.0, 1.25, -17.12).castShadow = false;
    // tool room
    w.shelves(7.74, -19.4, -P / 2, 1.8);
    w.washer(5.42, -17.42, P);
    w.throwable('box', 5.55, -18.75, 0.2);
    w.toolBench(6.1, -20.42, 0, 1.75);
    // kids bedroom
    w.bed(4.0, -21.07, P / 2, 1.0, 2.0, '#d46a6a', '#f1e7d0');
    w.desk(6.9, -23.62, 0);
    w.throwable('chair', 6.9, -22.95, P, '#2e86de');
    w.dresser(7.66, -21.05, -P / 2, 0.9);
    w.throwable('toybox', 2.35, -23.4, 0);
    w.rug(4.3, -22.6, 1.8, 1.2, '#4aa3df', '#f4d35e');
    const S = (x, y, z, r) => w.spot2(x, y, z, r);
    S(-7.25, 0.94, -23.6, 'kitchen'); S(-3.4, 0.94, -23.6, 'kitchen'); S(-5.0, 0.775, -20.3, 'kitchen'); S(-3.0, 0.03, -19.8, 'kitchen');
    S(-5.4, 0.475, -15.25, 'living'); S(-2.6, 0.03, -16.6, 'living'); S(-7.7, 0.535, -14.25, 'living'); S(-6.4, 0.03, -13.0, 'living');
    S(0.6, 0.03, -17.2, 'hall'); S(-0.6, 0.03, -22.6, 'hall');
    S(4.7, 0.58, -15.4, 'bed1'); S(2.75, 0.79, -12.35, 'bed1'); S(6.6, 0.03, -15.3, 'bed1');
    S(3.6, 0.03, -18.4, 'bath'); S(3.9, 0.17, -20.05, 'bath');
    S(7.74, 0.88, -19.9, 'storage'); S(6.5, 0.03, -18.8, 'storage');
    S(4.4, 0.6, -21.1, 'bed2'); S(3.1, 0.03, -22.8, 'bed2'); S(6.6, 0.79, -23.62, 'bed2');
  },
};

const SMALL = {
  kind: 'small', name: 'Small house', x0: -5.5, x1: 5.5, z0: -21, z1: -12, wallH: 2.6, paint: '#b9ab8f', dirty: true, lightMul: 0.75, roof: '#4a423c', siding: '#c9bfae',
  rooms: [
    ['living', 'Living Room', -5.5, -0.6, -16.5, -12, 'dirtyWood', { x: -0.69, z: -13.4, nx: -1, nz: 0 }],
    ['kitchen', 'Kitchen', -5.5, -0.6, -21, -16.5, 'dirtyTile', { x: -0.69, z: -18.2, nx: -1, nz: 0 }],
    ['hall', 'Hallway', -0.6, 0.6, -21, -12, 'dirtyWood', { x: -0.51, z: -12.5, nx: 1, nz: 0 }],
    ['bed1', 'Bedroom', 0.6, 5.5, -16, -12, 'carpet', { x: 0.69, z: -13.2, nx: 1, nz: 0 }],
    ['bath', 'Bathroom', 0.6, 3.3, -19, -16, 'bathTile', { x: 0.69, z: -16.6, nx: 1, nz: 0 }],
    ['storage', 'Tool Room', 3.3, 5.5, -19, -16, 'concrete', { x: 3.65, z: -16.09, nx: 0, nz: -1 }],
    ['laundry', 'Laundry Room', 0.6, 5.5, -21, -19, 'concrete', { x: 0.69, z: -19.3, nx: 1, nz: 0 }],
  ],
  walls: [
    { axis: 'x', c: -12, a0: -5.6, a1: 5.6, ext: 1, open: [win(-4.6, -2.2), door(-0.45, 0.45), win(2.2, 4.6)] },
    { axis: 'x', c: -21, a0: -5.6, a1: 5.6, ext: -1, open: [win(-4.2, -2.6, 1.1, 1.9), door(-0.45, 0.45), win(2.6, 3.8, 1.3, 1.9)] },
    { axis: 'z', c: -5.5, a0: -21.1, a1: -11.9, ext: -1, open: [win(-19.8, -18.4)] },
    { axis: 'z', c: 5.5, a0: -21.1, a1: -11.9, ext: 1, open: [win(-15.2, -13.4)] },
    { axis: 'z', c: -0.6, a0: -21, a1: -12, open: [door(-14.7, -13.8), door(-19.5, -18.6)] },
    { axis: 'z', c: 0.6, a0: -21, a1: -12, open: [door(-14.5, -13.6), door(-17.95, -17.05), door(-20.45, -19.55)] },
    { axis: 'x', c: -16.5, a0: -5.5, a1: -0.6, open: [arch(-3.8, -2.6)] },
    { axis: 'x', c: -16, a0: 0.6, a1: 5.5, open: [door(4.0, 4.9)] },
    { axis: 'x', c: -19, a0: 0.6, a1: 5.5, open: [] },
    { axis: 'z', c: 3.3, a0: -19, a1: -16, open: [] },
  ],
  doors: [
    ['door_front', 'Front Door', 'x', -12, -0.45, 0.45, 1, '#6e3b2a'],
    ['door_back', 'Back Door', 'x', -21, -0.45, 0.45, -1, '#c9c2b0'],
    ['door_living', 'Living Room Door', 'z', -0.6, -14.7, -13.8, -1, '#d8d0bd'],
    ['door_kitchen', 'Kitchen Door', 'z', -0.6, -19.5, -18.6, -1, '#d8d0bd'],
    ['door_bed1', 'Bedroom Door', 'z', 0.6, -14.5, -13.6, 1, '#d8d0bd'],
    ['door_bath', 'Bathroom Door', 'z', 0.6, -17.95, -17.05, 1, '#d8d0bd'],
    ['door_laundry', 'Laundry Door', 'z', 0.6, -20.45, -19.55, 1, '#d8d0bd'],
    ['door_storage', 'Closet Door', 'x', -16, 4.0, 4.9, 1, '#d8d0bd'],
  ],
  outside: [['broom', 1.6, 0.17, -10.6, 0.3], ['rake', -4.0, 0, -8.6, 1.1], ['shovel', 7.2, 0, -17.0, -0.6], ['golf', 3.0, 0, -24.5, 0.4], ['bat', -3.0, 0, -24.0, -1.2]],
  furnish(w) {
    // living room
    w.sofa(-5.0, -14.3, P / 2, '#6b5a4a');
    w.tvStand(-1.05, -15.6, -P / 2, 1.2);
    w.coffeeTable(-3.4, -14.3, P / 2);
    w.pizzaBox(-3.3, 0.445, -14.5, 0.3);
    w.pizzaBox(-3.5, 0.485, -14.2, -0.2);
    w.throwable('chair', -2.0, -12.6, P, '#7a6a52');
    w.throwable('lamp', -5.1, -12.45, 0);
    w.throwable('box', -1.3, -12.55, 0.3);
    w.rug(-3.4, -14.3, 2.0, 1.5, '#5a4a3a', '#7a6a4a');
    w.trashBag(-4.5, -16.05); w.trashBag(-2.0, -15.9, 0.8);
    w.stain(-2.6, -13.4, 0.35); w.stain(-4.2, -15.6, 0.25);
    w.clothes(-1.8, -14.8, '#5d6f8a');
    // kitchen
    w.kitchenRow(-5.125, 5, -20.62, 1, 2, [-5.125]);
    w.fridge(-1.6, -20.55);
    w.diningTable(-3.2, -18.0, 0, 1.0, 0.7);
    w.throwable('chair', -3.2, -17.35, P, '#7a6a52');
    w.throwable('chair', -3.2, -18.65, 0, '#7a6a52');
    w.throwable('stool', -1.2, -17.2, 0);
    w.throwable('trash', -5.05, -19.6, 0);
    w.trashBag(-4.6, -17.4, 0.9); w.trashBag(-1.3, -19.8, 0.8);
    w.stain(-3.0, -19.3, 0.4); w.stain(-1.5, -18.3, 0.2);
    w.pizzaBox(-3.1, 0.765, -17.95, 0.5);
    // hall
    w.stain(0, -14.8, 0.3); w.stain(0.1, -19.4, 0.22);
    w.trashBag(0.25, -17.9, 0.7);
    // bedroom
    w.bed(4.42, -14.3, -P / 2, 1.4, 2.0, '#7a6a5a', '#cfc6b2');
    w.throwable('nightstand', 5.05, -12.55, 0);
    w.dresser(2.0, -12.35, P, 0.9);
    w.throwable('box', 2.5, -15.5, 0.4);
    w.clothes(1.6, -14.9, '#8e3b3b'); w.clothes(3.2, -15.5, '#3b5a7a');
    w.stain(2.4, -13.6, 0.3);
    // bathroom
    w.vanity('vanity', 2.7, -16.315, P, 0.7);
    w.mirror(2.7, -16.075, P);
    w.toilet(2.95, -17.6, -P / 2);
    w.tub(1.6, -18.525, 0, 1.6);
    w.stain(1.5, -17.3, 0.2);
    // tool room
    w.shelves(5.24, -17.6, -P / 2, 1.6);
    w.throwable('box', 3.7, -17.0, 0.2);
    w.toolBench(4.18, -18.92, 0, 1.5);
    // laundry
    w.washer(4.95, -20.6, 0);
    w.washer(4.3, -20.6, 0);
    w.throwable('box', 1.4, -20.55, -0.2);
    w.trashBag(2.6, -20.6, 0.9);
    w.stain(3.2, -19.8, 0.35);
    const S = (x, y, z, r) => w.spot2(x, y, z, r);
    S(-3.4, 0.475, -14.0, 'living'); S(-2.4, 0.03, -15.8, 'living'); S(-1.05, 0.535, -15.15, 'living');
    S(-4.9, 0.94, -20.62, 'kitchen'); S(-2.75, 0.94, -20.62, 'kitchen'); S(-2.95, 0.775, -18.15, 'kitchen'); S(-1.4, 0.03, -18.0, 'kitchen');
    S(0, 0.03, -16.0, 'hall');
    S(4.0, 0.58, -14.0, 'bed1'); S(1.3, 0.03, -12.6, 'bed1'); S(2.0, 0.92, -12.35, 'bed1');
    S(1.4, 0.03, -16.9, 'bath'); S(1.6, 0.17, -18.53, 'bath');
    S(5.24, 0.88, -17.4, 'storage'); S(4.2, 0.03, -17.6, 'storage');
    S(4.95, 0.87, -20.6, 'laundry'); S(2.0, 0.03, -19.9, 'laundry');
  },
};

// Luxury mansion: smaller footprint, three stories joined by a spiral staircase in the foyer
const SP = { cx: -0.6, cz: -19, R: 1.25, r0: 0.2, steps: 16 };
const HALL_SW = { x: 2.41, z: -19.0, nx: -1, nz: 0 }; // hall switches face the stairs
const LARGE = {
  kind: 'large', name: 'Luxury mansion (3 stories)', x0: -9, x1: 9, z0: -26, z1: -12, wallH: 3.2, paint: '#efe2c6', bright: true, lightMul: 1.3, roof: '#3d2a24', siding: '#f2ece0',
  spiral: SP,
  hole: { x0: SP.cx - SP.R - 0.05, x1: SP.cx + SP.R + 0.05, z0: SP.cz - SP.R - 0.05, z1: SP.cz + SP.R + 0.05 },
  rooms: [
    ['hall', 'Grand Foyer', -2.5, 2.5, -26, -12, 'marble', HALL_SW, true],
    ['living', 'Parlor', -9, -2.5, -19, -12, 'lightWood', { x: -2.59, z: -13.0, nx: -1, nz: 0 }],
    ['dining', 'Dining Hall', -9, -2.5, -26, -19, 'lightWood', { x: -2.59, z: -23.0, nx: -1, nz: 0 }],
    ['kitchen', 'Kitchen', 2.5, 9, -26, -19, 'marble', { x: 2.59, z: -23.0, nx: 1, nz: 0 }],
    ['office', 'Library', 2.5, 9, -19, -12, 'carpet', { x: 2.59, z: -13.0, nx: 1, nz: 0 }],
  ],
  walls: [
    { axis: 'x', c: -12, a0: -9.1, a1: 9.1, ext: 1, open: [win(-7.5, -4.5, 0.6, 2.6), door(-0.75, 0.75), win(4.5, 7.5, 0.6, 2.6)] },
    { axis: 'x', c: -26, a0: -9.1, a1: 9.1, ext: -1, open: [win(-7.5, -4.5, 0.9, 2.5), door(-0.5, 0.5), win(4.5, 7.5, 1.1, 2.4)] },
    { axis: 'z', c: -9, a0: -26.1, a1: -11.9, ext: -1, open: [win(-14.0, -12.6, 0.8, 2.5), win(-24.5, -21)] },
    { axis: 'z', c: 9, a0: -26.1, a1: -11.9, ext: 1, open: [win(-17.5, -15.5, 0.8, 2.5), win(-24.5, -21, 1.1, 2.4)] },
    { axis: 'z', c: -2.5, a0: -26, a1: -12, open: [door(-14.6, -13.4), door(-24.6, -23.4)] },
    { axis: 'z', c: 2.5, a0: -26, a1: -12, open: [door(-14.6, -13.4), door(-24.6, -23.4)] },
    { axis: 'x', c: -19, a0: -9, a1: -2.5, open: [arch(-8.4, -7.0)] },
    { axis: 'x', c: -19, a0: 2.5, a1: 9, open: [] },
  ],
  doors: [
    ['door_front', 'Front Door', 'x', -12, -0.75, 0.75, 1, '#3a1a0e'],
    ['door_back', 'Back Door', 'x', -26, -0.5, 0.5, -1, '#5a2e1a'],
    ['door_living', 'Parlor Door', 'z', -2.5, -14.6, -13.4, -1, '#5a2e1a'],
    ['door_dining', 'Dining Hall Door', 'z', -2.5, -24.6, -23.4, -1, '#5a2e1a'],
    ['door_kitchen', 'Kitchen Door', 'z', 2.5, -24.6, -23.4, 1, '#5a2e1a'],
    ['door_office', 'Library Door', 'z', 2.5, -14.6, -13.4, 1, '#5a2e1a'],
  ],
  outside: [['broom', 2.6, 0.17, -10.6, 0.3], ['rake', -5.5, 0, -8.6, 1.1], ['shovel', 10.2, 0, -21.0, -0.6], ['golf', 4.0, 0, -28.0, 0.4], ['bat', -4.0, 0, -28.2, -1.2]],
  furnish(w) {
    const red = '#8a1a1a', gold = '#d9b779';
    // foyer
    w.rug(0.9, -14.6, 1.5, 4.8, red, gold);
    w.rug(0.9, -23.3, 1.5, 4.6, red, gold);
    w.grandfatherClock(2.15, -12.9, -P / 2);
    w.candelabra(2.15, -16.6);
    w.pedestalVase(2.15, -22.0);
    w.candelabra(-2.05, -24.6);
    w.chandelier(0.9, -15.0, 3.2);
    w.throwable('coatrack', -2.05, -12.7, 0);
    w.picture(2.425, -24.2, -P / 2, 1.8, '#7a2a2a');
    w.picture(-2.425, -16.5, P / 2, 1.8, '#2a4a3a');
    // parlor
    w.fireplace(-8.7, -15.6, P / 2);
    w.armchair(-6.8, -14.6, -P / 2, '#7a1f2a');
    w.armchair(-6.8, -16.6, -P / 2, '#7a1f2a');
    w.sofa(-4.8, -18.45, 0, '#7a1f2a');
    w.coffeeTable(-4.8, -16.7, 0);
    w.candle(-4.6, 0.445, -16.7, 0.14);
    w.rug(-5.6, -15.8, 4.2, 3.2, red, gold);
    w.dresser(-3.3, -12.32, P, 1.0);
    w.candle(-3.3, 0.9, -12.35, 0.18);
    w.throwable('lamp', -3.0, -18.5, 0);
    w.throwable('chair', -3.6, -15.6, -P / 2, '#5a2e1a');
    w.picture(-5.7, -18.92, 0, 1.9, '#5a3a1a');
    // dining hall
    w.diningTable(-5.75, -22.5, 0, 2.6, 1.0);
    for (const x of [-6.6, -5.75, -4.9]) { w.throwable('chair', x, -21.4, P, '#5a2e1a'); w.throwable('chair', x, -23.6, 0, '#5a2e1a'); }
    w.candelabra(-5.75, -22.5, 0.77);
    w.dresser(-5.75, -25.67, 0, 1.6);
    w.candle(-6.3, 0.9, -25.67); w.candle(-5.2, 0.9, -25.67);
    w.rug(-5.75, -22.5, 3.6, 2.4, red, gold);
    w.wardrobe(-3.0, -25.6, 0, '#4a2414');
    w.chandelier(-5.75, -22.5, 3.2);
    // kitchen
    w.kitchenRow(3.0, 9, -25.62, 3, 5, [3.0, 3.6, 8.4 - 0.6]);
    w.fridge(8.5, -25.55);
    w.island(5.75, -22.4, 2.4, 1.0);
    w.throwable('stool', 5.1, -21.3, 0);
    w.throwable('stool', 6.4, -21.3, 0);
    w.throwable('trash', 8.5, -21.0, 0);
    w.candle(5.75, 0.92, -22.4, 0.14);
    // library
    w.bookshelf(8.75, -18.3, -P / 2);
    w.bookshelf(8.75, -13.0, -P / 2);
    w.bookshelf(8.75, -14.05, -P / 2);
    w.desk(5.75, -12.38, P);
    w.throwable('chair', 5.75, -13.05, 0, '#3a1a0e');
    w.armchair(3.6, -18.2, 0, '#2a4a3a');
    w.throwable('chest', 6.6, -18.4, 0);
    w.candle(5.4, 0.76, -12.4, 0.15);
    w.rug(5.75, -15.6, 3.0, 2.2, red, gold);
    const S = (x, y, z, r) => w.spot2(x, y, z, r);
    S(-4.8, 0.475, -16.5, 'living'); S(-4.0, 0.03, -14.2, 'living'); S(-3.3, 0.93, -12.3, 'living');
    S(-5.75, 0.775, -22.2, 'dining'); S(-8.0, 0.03, -21.0, 'dining');
    S(5.75, 0.95, -22.4, 'kitchen'); S(3.4, 0.94, -25.62, 'kitchen'); S(7.0, 0.03, -20.4, 'kitchen');
    S(6.0, 0.79, -12.38, 'office'); S(4.5, 0.03, -15.5, 'office');
    S(1.6, 0.03, -21.0, 'hall');
  },
  uppers: [
    {
      base: 3.4, wallH: 3.2,
      rooms: [
        ['hall2', 'Upper Landing', -2.5, 2.5, -26, -12, 'marble', HALL_SW, true],
        ['bed1', 'Master Suite', -9, -2.5, -19, -12, 'carpet', { x: -2.59, z: -13.0, nx: -1, nz: 0 }],
        ['bath', 'Master Bath', -9, -2.5, -26, -19, 'bathTile', { x: -2.59, z: -23.0, nx: -1, nz: 0 }],
        ['bed2', 'Guest Suite', 2.5, 9, -19, -12, 'carpet2', { x: 2.59, z: -13.0, nx: 1, nz: 0 }],
        ['bath2', 'Guest Bath', 2.5, 6, -26, -19, 'bathTile', { x: 2.59, z: -23.0, nx: 1, nz: 0 }],
        ['storage', 'Tool Room', 6, 9, -26, -19, 'concrete', { x: 6.6, z: -19.09, nx: 0, nz: -1 }],
      ],
      walls: [
        { axis: 'x', c: -12, a0: -9.1, a1: 9.1, ext: 1, open: [win(-7.5, -4.5), win(-1, 1), win(4.5, 7.5)] },
        { axis: 'x', c: -26, a0: -9.1, a1: 9.1, ext: -1, open: [win(-7, -5, 1.1, 2.1), win(-1, 1), win(3.5, 5.2, 1.1, 2.1)] },
        { axis: 'z', c: -9, a0: -26.1, a1: -11.9, ext: -1, open: [win(-17.5, -14), win(-24, -21, 1.1, 2.1)] },
        { axis: 'z', c: 9, a0: -26.1, a1: -11.9, ext: 1, open: [win(-17.5, -14)] },
        { axis: 'z', c: -2.5, a0: -26, a1: -12, open: [door(-14.6, -13.4), door(-24.6, -23.4)] },
        { axis: 'z', c: 2.5, a0: -26, a1: -12, open: [door(-14.6, -13.4), door(-24.6, -23.4)] },
        { axis: 'x', c: -19, a0: -9, a1: -2.5, open: [] },
        { axis: 'x', c: -19, a0: 2.5, a1: 9, open: [door(7.0, 8.0)] },
        { axis: 'z', c: 6, a0: -26, a1: -19, open: [] },
      ],
      doors: [
        ['door_bed1', 'Master Suite Door', 'z', -2.5, -14.6, -13.4, -1, '#5a2e1a'],
        ['door_bath', 'Master Bath Door', 'z', -2.5, -24.6, -23.4, -1, '#5a2e1a'],
        ['door_bed2', 'Guest Suite Door', 'z', 2.5, -14.6, -13.4, 1, '#5a2e1a'],
        ['door_bath2', 'Guest Bath Door', 'z', 2.5, -24.6, -23.4, 1, '#5a2e1a'],
        ['door_storage', 'Linen Closet Door', 'x', -19, 7.0, 8.0, 1, '#5a2e1a'],
      ],
      furnish(w) {
        const red = '#8a1a1a', gold = '#d9b779';
        w.rug(0.9, -14.6, 1.5, 4.6, red, gold); w.rug(0.9, -23.3, 1.5, 4.6, red, gold);
        w.candelabra(2.15, -16.6); w.pedestalVase(2.15, -22.2);
        w.throwable('chest', -1.95, -12.8, P / 2);
        w.picture(2.425, -24.2, -P / 2, 1.8, '#3a2a5a');
        w.chandelier(0.9, -23.5, 3.2);
        // master suite
        w.canopyBed(-5.75, -17.82, 0, 1.9, 2.2, '#7a1f2a');
        w.throwable('nightstand', -7.2, -18.55, 0); w.throwable('nightstand', -4.3, -18.55, 0);
        w.candle(-7.2, 0.6, -18.6); w.candle(-4.3, 0.6, -18.6);
        w.wardrobe(-8.63, -12.85, P / 2, '#4a2414');
        w.dresser(-3.3, -12.35, P, 1.0);
        w.rug(-5.75, -15.4, 3.6, 2.2, red, gold);
        w.throwable('chair', -3.6, -16.0, -P / 2, '#5a2e1a');
        // master bath
        w.tub(-5.75, -25.525, 0, 2.0);
        w.toilet(-8.68, -20.0, P / 2);
        w.vanity('vanity', -4.0, -19.315, P, 1.0);
        w.mirror(-4.0, -19.075, P);
        w.candle(-6.6, 0.55, -25.2); w.candle(-4.9, 0.55, -25.2);
        // guest suite
        w.canopyBed(5.75, -17.87, 0, 1.6, 2.1, '#2a3a6a');
        w.throwable('nightstand', 4.4, -18.55, 0); w.throwable('nightstand', 7.1, -18.55, 0);
        w.wardrobe(8.63, -12.85, -P / 2, '#4a2414');
        w.desk(3.3, -12.38, P);
        w.throwable('chair', 3.3, -13.05, 0, '#5a2e1a');
        w.rug(5.75, -15.5, 3.0, 2.0, red, gold);
        // guest bath + linen closet
        w.tub(4.25, -25.525, 0, 2.0);
        w.toilet(5.67, -20.0, -P / 2);
        w.vanity('vanity2', 3.4, -19.315, P, 0.8);
        w.mirror(3.4, -19.075, P);
        w.shelves(8.74, -22.5, -P / 2, 3.0);
        w.toolBench(7.15, -25.92, 0, 1.8);
        w.throwable('box', 6.6, -24.6, 0.2);
        w.throwable('box', 7.4, -25.4, -0.3);
        const S = (x, y, z, r) => w.spot2(x, y, z, r);
        S(-5.2, 0.58, -17.4, 'bed1'); S(-4.0, 0.03, -14.0, 'bed1'); S(-3.3, 0.93, -12.3, 'bed1');
        S(-6.0, 0.03, -22.0, 'bath'); S(6.0, 0.58, -17.4, 'bed2'); S(5.0, 0.03, -14.0, 'bed2');
        S(3.6, 0.03, -21.5, 'bath2'); S(8.74, 0.88, -22.0, 'storage'); S(1.6, 0.03, -16.0, 'hall2');
      },
    },
    {
      base: 6.8, wallH: 3.2,
      rooms: [
        ['hall3', 'Top Landing', -2.5, 2.5, -26, -12, 'marble', HALL_SW, true],
        ['game', 'Ballroom', -9, -2.5, -26, -12, 'lightWood', { x: -2.59, z: -13.0, nx: -1, nz: 0 }],
        ['study', 'Study', 2.5, 9, -19, -12, 'carpet', { x: 2.59, z: -13.0, nx: 1, nz: 0 }],
        ['attic', 'Attic', 2.5, 9, -26, -19, 'concrete', { x: 4.1, z: -19.09, nx: 0, nz: -1 }],
      ],
      walls: [
        { axis: 'x', c: -12, a0: -9.1, a1: 9.1, ext: 1, open: [win(-7.5, -4.5), win(-1, 1), win(4.5, 7.5)] },
        { axis: 'x', c: -26, a0: -9.1, a1: 9.1, ext: -1, open: [win(-7.5, -4.5), win(-1, 1)] },
        { axis: 'z', c: -9, a0: -26.1, a1: -11.9, ext: -1, open: [win(-17, -14), win(-24, -21)] },
        { axis: 'z', c: 9, a0: -26.1, a1: -11.9, ext: 1, open: [win(-17, -14)] },
        { axis: 'z', c: -2.5, a0: -26, a1: -12, open: [door(-14.6, -13.4), door(-24.6, -23.4)] },
        { axis: 'z', c: 2.5, a0: -26, a1: -12, open: [door(-14.6, -13.4)] },
        { axis: 'x', c: -19, a0: 2.5, a1: 9, open: [door(4.5, 5.5)] },
      ],
      doors: [
        ['door_ball1', 'Ballroom Door', 'z', -2.5, -14.6, -13.4, -1, '#5a2e1a'],
        ['door_ball2', 'Ballroom Door', 'z', -2.5, -24.6, -23.4, -1, '#5a2e1a'],
        ['door_study', 'Study Door', 'z', 2.5, -14.6, -13.4, 1, '#5a2e1a'],
        ['door_attic', 'Attic Door', 'x', -19, 4.5, 5.5, 1, '#5a2e1a'],
      ],
      furnish(w) {
        const red = '#8a1a1a', gold = '#d9b779';
        w.rug(0.9, -14.6, 1.5, 4.6, red, gold); w.rug(0.9, -23.3, 1.5, 4.6, red, gold);
        w.armor(2.1, -13.0, -P / 2); w.armor(2.1, -25.0, -P / 2);
        w.candelabra(-2.05, -24.8);
        // ballroom
        w.piano(-7.6, -22.8, P / 2);
        w.rug(-5.75, -19.0, 5.0, 9.0, red, gold);
        w.chandelier(-5.75, -16.0, 3.2); w.chandelier(-5.75, -22.0, 3.2);
        w.sofa(-8.45, -15.0, P / 2, '#7a1f2a');
        w.grandfatherClock(-8.7, -12.6, P / 2);
        w.armor(-3.0, -25.5, 0);
        for (const [x, z] of [[-5.0, -16.0], [-4.2, -17.0], [-5.8, -17.2]]) w.throwable('chair', x, z, Math.atan2(-5 - x, -16.6 - z), '#5a2e1a');
        w.throwable('sidetable', -5.0, -16.8, 0);
        w.candelabra(-3.05, -12.6);
        w.throwable('plant', -8.5, -25.5, 0);
        // study
        w.desk(8.62, -16.0, -P / 2);
        w.throwable('chair', 8.0, -16.0, P / 2, '#3a1a0e');
        w.bookshelf(3.5, -18.75, 0); w.bookshelf(7.5, -18.75, 0);
        w.armchair(3.6, -12.9, P, '#2a4a3a');
        w.candle(8.6, 0.76, -16.5, 0.15);
        w.rug(5.75, -15.6, 3.0, 2.2, red, gold);
        // attic: old junk
        w.throwable('chest', 3.5, -25.3, 0); w.throwable('chest', 6.0, -25.4, 0.3);
        w.throwable('box', 8.3, -24.0, 0.2); w.throwable('box', 7.5, -21.0, -0.4); w.throwable('box', 3.4, -21.6, 0.1);
        w.trashBag(6.5, -22.5, 0.8);
        const S = (x, y, z, r) => w.spot2(x, y, z, r);
        S(-5.0, 0.6, -16.8, 'game'); S(-6.0, 0.03, -20.5, 'game'); S(-4.0, 0.03, -24.0, 'game');
        S(8.62, 0.79, -15.5, 'study'); S(5.0, 0.03, -15.0, 'study');
        S(5.0, 0.03, -23.0, 'attic'); S(1.6, 0.03, -21.0, 'hall3');
      },
    },
  ],
};

const LAYOUTS = { small: SMALL, medium: MEDIUM, large: LARGE };
export const HOUSE_KINDS = ['small', 'medium', 'large'];

export { clamp };
