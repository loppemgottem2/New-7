// Item definitions + their 3D models. Item models have their origin at the grip and
// extend along +Y, which becomes "forward/up" once placed in a hand.
import * as THREE from 'three';
import { compactHierarchy } from './merge.js';

export const ITEMS = {
  // hit: the weapon's hitbox, a capsule from the grip up to len (meters) with radius r
  // knock: chance a hit knocks the intruder over; mat: impact sound
  broom: { name: 'Broom', kind: 'melee', dmg: 12, range: 2.1, cd: 0.55, size: 'l', stack: 1, hit: { from: 0.15, len: 1.33, r: 0.09 }, knock: 0.08, mat: 'soft' },
  bat: { name: 'Baseball Bat', kind: 'melee', dmg: 55, range: 1.9, cd: 0.65, size: 'm', stack: 1, hit: { from: 0.15, len: 0.78, r: 0.045 }, knock: 0.45, mat: 'wood' },
  pan: { name: 'Frying Pan', kind: 'melee', dmg: 45, range: 1.7, cd: 0.55, size: 'm', stack: 1, hit: { from: 0.05, len: 0.43, r: 0.13 }, knock: 0.32, mat: 'pan' },
  knife: { name: 'Kitchen Knife', kind: 'melee', dmg: 55, range: 1.5, cd: 0.35, size: 's', stack: 1, hit: { from: 0.06, len: 0.3, r: 0.03 }, knock: 0.04, mat: 'blade' },
  shovel: { name: 'Shovel', kind: 'melee', dmg: 60, range: 2.1, cd: 0.85, size: 'l', stack: 1, hit: { from: 0.1, len: 1.14, r: 0.11 }, knock: 0.55, mat: 'metal' },
  rake: { name: 'Rake', kind: 'melee', dmg: 30, range: 2.3, cd: 0.6, size: 'l', stack: 1, hit: { from: 0.15, len: 1.16, r: 0.12 }, knock: 0.15, mat: 'wood' },
  golf: { name: 'Golf Club', kind: 'melee', dmg: 50, range: 2.0, cd: 0.55, size: 'm', stack: 1, hit: { from: 0.1, len: 0.88, r: 0.05 }, knock: 0.35, mat: 'metal' },
  // the tool room
  axe: { name: 'Axe', kind: 'melee', dmg: 85, range: 2.0, cd: 0.9, size: 'l', stack: 1, hit: { from: 0.45, len: 0.78, r: 0.08 }, knock: 0.6, mat: 'blade' },
  // the chainsaw doesn't swing: the action button starts/stops it, and while it runs it cuts whatever the bar
  // touches (cut = damage per tick); thrown while running it does full damage, switched off much less
  chainsaw: { name: 'Chainsaw', kind: 'melee', motor: true, cut: 14, dmg: 95, range: 1.9, cd: 1.0, size: 'l', stack: 1, hit: { from: 0.3, len: 0.86, r: 0.06 }, knock: 0.4, mat: 'metal' },
  machete: { name: 'Machete', kind: 'melee', dmg: 70, range: 1.8, cd: 0.5, size: 'm', stack: 1, hit: { from: 0.1, len: 0.62, r: 0.05 }, knock: 0.12, mat: 'blade' },
  hammer: { name: 'Hammer', kind: 'melee', dmg: 50, range: 1.6, cd: 0.5, size: 'm', stack: 1, hit: { from: 0.18, len: 0.36, r: 0.06 }, knock: 0.25, mat: 'metal' },
  grenade: { name: 'Grenade', kind: 'throw', size: 's', stack: 3 },
  medkit: { name: 'First Aid Kit', kind: 'heal', heal: 50, size: 's', stack: 3 },
  soda: { name: 'Soda', kind: 'heal', heal: 15, size: 's', stack: 5 },
  flashlight: { name: 'Flashlight', kind: 'light', size: 's', stack: 1 },
};
export const FIST = { name: 'Fists', kind: 'melee', dmg: 10, range: 1.4, cd: 0.4, knock: 0.04, mat: 'fist' };

/** Does holding this count as "showing a weapon"? */
export function isWeapon(type) {
  const d = ITEMS[type];
  return !!d && (d.kind === 'melee' || d.kind === 'throw');
}

const M = new Map();
function mat(color, rough = 0.7, metal = 0, extra = {}) {
  const key = color + rough + metal + JSON.stringify(extra);
  let m = M.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...extra });
    m.userData.shared = true;
    M.set(key, m);
  }
  return m;
}
function add(g, geo, m, x = 0, y = 0, z = 0) {
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z);
  o.castShadow = true;
  g.add(o);
  return o;
}

export function makeItemMesh(type) {
  const g = new THREE.Group();
  const wood = mat('#a5743f', 0.8);
  const metal = mat('#b8bcc2', 0.35, 0.8);
  const dark = mat('#222326', 0.5);
  switch (type) {
    case 'broom': {
      add(g, new THREE.CylinderGeometry(0.016, 0.016, 1.15, 8), wood, 0, 0.42, 0);
      add(g, new THREE.CylinderGeometry(0.03, 0.05, 0.08, 10), mat('#c0392b', 0.6), 0, 1.02, 0);
      const br = add(g, new THREE.CylinderGeometry(0.07, 0.15, 0.28, 12), mat('#d9b44a', 1), 0, 1.2, 0);
      br.scale.z = 0.35;
      break;
    }
    case 'bat': {
      add(g, new THREE.CylinderGeometry(0.038, 0.018, 0.82, 12), mat('#c89b5f', 0.55), 0, 0.33, 0);
      add(g, new THREE.SphereGeometry(0.038, 12, 8), mat('#c89b5f', 0.55), 0, 0.74, 0);
      add(g, new THREE.CylinderGeometry(0.026, 0.026, 0.02, 10), dark, 0, -0.08, 0);
      add(g, new THREE.CylinderGeometry(0.02, 0.02, 0.16, 10), dark, 0, 0.0, 0);
      break;
    }
    case 'pan': {
      add(g, new THREE.CylinderGeometry(0.016, 0.018, 0.22, 8), dark, 0, 0.06, 0);
      const p = add(g, new THREE.CylinderGeometry(0.13, 0.115, 0.04, 20), dark, 0, 0.3, 0);
      p.rotation.x = Math.PI / 2;
      const inner = add(g, new THREE.CylinderGeometry(0.115, 0.115, 0.005, 20), mat('#3a3a3e', 0.3, 0.5), 0, 0.3, 0.021);
      inner.rotation.x = Math.PI / 2;
      break;
    }
    case 'knife': {
      // rounded handle with rivets, steel bolster, and a tapered blade whose edge faces forward
      const handle = add(g, new THREE.CapsuleGeometry(0.014, 0.085, 4, 10), mat('#2a1e16', 0.6), 0, 0.0, -0.002);
      handle.scale.set(0.8, 1, 1.25);
      for (const y of [-0.025, 0.02]) add(g, new THREE.CylinderGeometry(0.004, 0.004, 0.026, 6), metal, 0, y, 0).rotation.z = Math.PI / 2;
      add(g, new THREE.BoxGeometry(0.026, 0.016, 0.034), metal, 0, 0.058, 0.004);
      const sh = new THREE.Shape();
      sh.moveTo(-0.012, 0); // spine side at -z, edge at +z
      sh.lineTo(-0.012, 0.19);
      sh.quadraticCurveTo(-0.004, 0.235, 0.005, 0.25);
      sh.quadraticCurveTo(0.024, 0.18, 0.026, 0.08);
      sh.lineTo(0.026, 0.0);
      sh.lineTo(-0.012, 0);
      const bg = new THREE.ExtrudeGeometry(sh, { depth: 0.003, bevelEnabled: true, bevelThickness: 0.0012, bevelSize: 0.001, bevelSegments: 1 });
      bg.translate(0, 0, -0.0015);
      const blade = new THREE.Mesh(bg, mat('#d4d9de', 0.2, 0.9));
      blade.rotation.y = -Math.PI / 2; // shape x -> item z (edge forward), extrusion -> item x
      blade.position.y = 0.064;
      blade.castShadow = true;
      g.add(blade);
      break;
    }
    case 'shovel': {
      add(g, new THREE.CylinderGeometry(0.018, 0.018, 1.0, 8), wood, 0, 0.38, 0);
      add(g, new THREE.BoxGeometry(0.12, 0.03, 0.03), dark, 0, -0.12, 0);
      const bl = add(g, new THREE.BoxGeometry(0.2, 0.26, 0.015), mat('#6f7378', 0.4, 0.7), 0, 1.0, 0);
      bl.rotation.x = 0.15;
      break;
    }
    case 'rake': {
      add(g, new THREE.CylinderGeometry(0.016, 0.016, 1.25, 8), wood, 0, 0.5, 0);
      add(g, new THREE.BoxGeometry(0.42, 0.03, 0.03), mat('#2e7d32', 0.5), 0, 1.12, 0);
      for (let i = 0; i < 9; i++) add(g, new THREE.BoxGeometry(0.012, 0.012, 0.09), mat('#2e7d32', 0.5), -0.19 + i * 0.0475, 1.12, 0.05);
      break;
    }
    case 'golf': {
      add(g, new THREE.CylinderGeometry(0.009, 0.007, 0.9, 6), metal, 0, 0.38, 0);
      add(g, new THREE.CylinderGeometry(0.016, 0.014, 0.2, 8), dark, 0, 0.0, 0);
      const head = add(g, new THREE.BoxGeometry(0.03, 0.05, 0.11), metal, 0, 0.845, 0.045);
      head.rotation.x = 0.15;
      break;
    }
    case 'axe': {
      add(g, new THREE.CylinderGeometry(0.017, 0.021, 0.78, 10), wood, 0, 0.3, 0);
      add(g, new THREE.BoxGeometry(0.03, 0.09, 0.09), mat('#6d737a', 0.35, 0.85), 0, 0.68, 0.03);
      const bl = add(g, new THREE.BoxGeometry(0.02, 0.15, 0.05), mat('#d4d9de', 0.2, 0.9), 0, 0.68, 0.095);
      bl.scale.set(1, 1, 1);
      add(g, new THREE.BoxGeometry(0.035, 0.05, 0.04), mat('#6d737a', 0.35, 0.85), 0, 0.68, -0.035); // poll
      break;
    }
    case 'chainsaw': {
      // origin = the rear handle grip; the bar points forward along +Y; -Z is the top of the saw (so it's the right
      // way up in the hand)
      const orange = mat('#e8731c', 0.45), orange2 = mat('#c95f12', 0.5), black = mat('#1f2022', 0.7), steel = mat('#a3a9b0', 0.28, 0.85);
      add(g, new THREE.BoxGeometry(0.036, 0.15, 0.036), black, 0, 0, 0); // rear handle grip
      add(g, new THREE.BoxGeometry(0.03, 0.03, 0.08), black, 0, -0.06, 0.04); // the handle's closed loop underneath
      add(g, new THREE.BoxGeometry(0.03, 0.12, 0.03), black, 0, 0.0, 0.08);
      // engine housing: runs from the rear handle to the bar, so the saw is all one piece
      const body = add(g, new THREE.CapsuleGeometry(0.07, 0.16, 6, 12), orange, 0, 0.19, 0.05);
      body.scale.set(0.85, 1, 1.2);
      add(g, new THREE.BoxGeometry(0.1, 0.24, 0.03), orange2, 0, 0.19, -0.04); // top cover
      for (const vy of [0.12, 0.16, 0.2, 0.24]) add(g, new THREE.BoxGeometry(0.006, 0.012, 0.07), black, -0.062, vy, 0.06); // air vents (right side)
      add(g, new THREE.BoxGeometry(0.014, 0.03, 0.03), black, -0.066, 0.1, 0.0); // starter cord grip
      // front handle: a loop over the top and down the saw's left side (where the left hand holds it)
      const wrap = add(g, new THREE.TorusGeometry(0.09, 0.012, 6, 20, Math.PI), black, 0, 0.2, 0.04);
      wrap.rotation.set(Math.PI / 2, 0, -Math.PI / 2);
      // hand guard: a plate in front of the front handle, on the left
      const guard = add(g, new THREE.BoxGeometry(0.09, 0.012, 0.12), black, 0.05, 0.27, 0.0);
      guard.rotation.x = 0.3;
      // bar with a rounded nose
      add(g, new THREE.BoxGeometry(0.009, 0.52, 0.07), steel, 0, 0.56, 0.1);
      const nose = add(g, new THREE.CylinderGeometry(0.035, 0.035, 0.009, 16), steel, 0, 0.82, 0.1);
      nose.rotation.z = Math.PI / 2;
      // the chain: teeth that travel round the bar while it runs (see spinSawChain)
      const chain = new THREE.InstancedMesh(new THREE.BoxGeometry(0.016, 0.02, 0.014), black, 34);
      chain.name = 'sawChain';
      chain.userData.keep = true;
      chain.userData.phase = 0;
      chain.castShadow = true;
      g.add(chain);
      placeSawTeeth(chain);
      break;
    }
    case 'machete': {
      const h = add(g, new THREE.CapsuleGeometry(0.016, 0.11, 4, 10), dark, 0, 0.0, 0);
      h.scale.set(0.8, 1, 1.2);
      add(g, new THREE.BoxGeometry(0.03, 0.012, 0.05), metal, 0, 0.07, 0.004);
      const sh = new THREE.Shape();
      sh.moveTo(-0.014, 0); sh.lineTo(-0.012, 0.5); sh.quadraticCurveTo(0.01, 0.56, 0.04, 0.5);
      sh.quadraticCurveTo(0.045, 0.3, 0.032, 0.0); sh.lineTo(-0.014, 0);
      const bg = new THREE.ExtrudeGeometry(sh, { depth: 0.003, bevelEnabled: true, bevelThickness: 0.001, bevelSize: 0.001, bevelSegments: 1 });
      bg.translate(0, 0, -0.0015);
      const blade = new THREE.Mesh(bg, mat('#c9ced3', 0.25, 0.9));
      blade.rotation.y = -Math.PI / 2;
      blade.position.y = 0.075;
      blade.castShadow = true;
      g.add(blade);
      break;
    }
    case 'hammer': {
      add(g, new THREE.CylinderGeometry(0.014, 0.017, 0.34, 10), wood, 0, 0.13, 0);
      add(g, new THREE.CylinderGeometry(0.019, 0.019, 0.1, 10), dark, 0, -0.01, 0);
      const head = add(g, new THREE.BoxGeometry(0.03, 0.03, 0.12), mat('#5f656c', 0.35, 0.85), 0, 0.31, 0.0);
      head.position.z = 0.01;
      add(g, new THREE.CylinderGeometry(0.02, 0.02, 0.025, 10), mat('#5f656c', 0.35, 0.85), 0, 0.31, 0.07).rotation.x = Math.PI / 2; // face
      break;
    }
    case 'grenade': {
      const b = add(g, new THREE.SphereGeometry(0.045, 14, 10), mat('#4b5a2a', 0.6), 0, 0.045, 0);
      b.scale.y = 1.2;
      add(g, new THREE.CylinderGeometry(0.018, 0.02, 0.03, 10), metal, 0, 0.11, 0);
      add(g, new THREE.BoxGeometry(0.012, 0.07, 0.008), metal, 0.024, 0.08, 0);
      // the pin's ring: kept separate so it can disappear when the pin is pulled
      const ring = add(g, new THREE.TorusGeometry(0.014, 0.003, 6, 12), metal, -0.02, 0.12, 0);
      ring.rotation.y = Math.PI / 2;
      ring.name = 'pinRing';
      ring.userData.keep = true;
      for (let i = 0; i < 3; i++) {
        const t = add(g, new THREE.TorusGeometry(0.047, 0.004, 4, 16), mat('#3b4720', 0.7), 0, 0.02 + i * 0.025, 0);
        t.rotation.x = Math.PI / 2;
      }
      break;
    }
    case 'medkit': {
      add(g, new THREE.BoxGeometry(0.24, 0.16, 0.08), mat('#f2f2f2', 0.5), 0, 0.08, 0);
      add(g, new THREE.BoxGeometry(0.1, 0.03, 0.082), mat('#d32f2f', 0.5), 0, 0.08, 0);
      add(g, new THREE.BoxGeometry(0.03, 0.1, 0.082), mat('#d32f2f', 0.5), 0, 0.08, 0);
      add(g, new THREE.BoxGeometry(0.08, 0.02, 0.02), dark, 0, 0.17, 0);
      break;
    }
    case 'soda': {
      add(g, new THREE.CylinderGeometry(0.033, 0.033, 0.12, 14), mat('#d62828', 0.35, 0.5), 0, 0.06, 0);
      add(g, new THREE.CylinderGeometry(0.03, 0.033, 0.01, 14), metal, 0, 0.125, 0);
      add(g, new THREE.CylinderGeometry(0.0335, 0.0335, 0.03, 14), mat('#f5f5f5', 0.4), 0, 0.07, 0);
      break;
    }
    case 'flashlight': {
      add(g, new THREE.CylinderGeometry(0.02, 0.02, 0.18, 10), dark, 0, 0.05, 0);
      add(g, new THREE.CylinderGeometry(0.032, 0.022, 0.06, 12), dark, 0, 0.17, 0);
      add(g, new THREE.CylinderGeometry(0.029, 0.029, 0.005, 12), mat('#fff6d0', 0.2, 0, { emissive: '#fff2b0', emissiveIntensity: 0.6 }), 0, 0.2, 0);
      add(g, new THREE.BoxGeometry(0.012, 0.025, 0.012), mat('#c0392b', 0.5), 0, 0.06, 0.02);
      break;
    }
    default:
      add(g, new THREE.BoxGeometry(0.1, 0.1, 0.1), mat('#ff00ff'));
  }
  compactHierarchy(g);
  g.userData.itemType = type;
  return g;
}

// the chain's path round the bar (item coords): along the top edge, round the nose, back along the bottom
const SAW = { y0: 0.3, y1: 0.82, zc: 0.1, r: 0.04 };
const SAW_LEN = 2 * (SAW.y1 - SAW.y0) + 2 * Math.PI * SAW.r;
const _m4 = new THREE.Matrix4(), _q4 = new THREE.Quaternion(), _p4 = new THREE.Vector3(), _s4 = new THREE.Vector3(1, 1, 1), _ax = new THREE.Vector3(1, 0, 0);
function sawPoint(u) {
  const L = SAW.y1 - SAW.y0, arc = Math.PI * SAW.r;
  u = ((u % SAW_LEN) + SAW_LEN) % SAW_LEN;
  if (u < L) return { y: SAW.y0 + u, z: SAW.zc + SAW.r, a: 0 };
  u -= L;
  if (u < arc) { const t = u / SAW.r; return { y: SAW.y1 + Math.sin(t) * SAW.r, z: SAW.zc + Math.cos(t) * SAW.r, a: -t }; }
  u -= arc;
  if (u < L) return { y: SAW.y1 - u, z: SAW.zc - SAW.r, a: -Math.PI };
  u -= L;
  const t = u / SAW.r;
  return { y: SAW.y0 - Math.sin(t) * SAW.r, z: SAW.zc - Math.cos(t) * SAW.r, a: -Math.PI - t };
}
function placeSawTeeth(chain) {
  const n = chain.count;
  for (let k = 0; k < n; k++) {
    const p = sawPoint(chain.userData.phase + (k / n) * SAW_LEN);
    _q4.setFromAxisAngle(_ax, p.a);
    chain.setMatrixAt(k, _m4.compose(_p4.set(0, p.y, p.z), _q4, _s4));
  }
  chain.instanceMatrix.needsUpdate = true;
}
/** Run a chainsaw's chain round its bar (call every frame while it's running). */
export function spinSawChain(obj, dt) {
  const chain = obj && obj.getObjectByName('sawChain');
  if (!chain) return;
  chain.userData.phase = (chain.userData.phase + dt * 9) % SAW_LEN;
  placeSawTeeth(chain);
}

/** Build a model positioned to lie on the ground, origin at its bottom-center. */
export function makeGroundItem(type) {
  const inner = makeItemMesh(type);
  const long = ['broom', 'bat', 'shovel', 'rake', 'golf', 'knife', 'flashlight', 'pan', 'axe', 'machete', 'hammer', 'chainsaw'].includes(type);
  if (long) inner.rotation.z = Math.PI / 2;
  if (type === 'pan') { inner.rotation.set(-Math.PI / 2, 0, 0); }
  const wrap = new THREE.Group();
  wrap.add(inner);
  wrap.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(inner);
  const c = b.getCenter(new THREE.Vector3());
  inner.position.set(-c.x, -b.min.y + 0.005, -c.z);
  wrap.userData.itemType = type;
  wrap.userData.height = b.max.y - b.min.y;
  return wrap;
}

/** Build a model hanging upright on a wall hook (tool room pegboard), origin at the grip. */
export function makeHangingItem(type) {
  const inner = makeItemMesh(type);
  inner.rotation.y = Math.PI / 2; // blades and heads point along the wall
  const wrap = new THREE.Group();
  wrap.add(inner);
  wrap.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(inner);
  wrap.userData.itemType = type;
  wrap.userData.height = b.max.y - b.min.y;
  return wrap;
}

/** Render a small icon for each item (dataURL). */
export function renderItemIcons(size = 96) {
  const icons = {};
  let r;
  try {
    r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  } catch {
    return icons;
  }
  r.setSize(size, size);
  r.setPixelRatio(1);
  r.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#ffffff', '#666677', 2.2));
  const dl = new THREE.DirectionalLight('#ffffff', 2.2);
  dl.position.set(1, 2, 3);
  scene.add(dl);
  const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 20);
  for (const type of Object.keys(ITEMS)) {
    const m = makeItemMesh(type);
    const holder = new THREE.Group();
    holder.add(m);
    if (['broom', 'bat', 'shovel', 'rake', 'golf', 'knife', 'flashlight'].includes(type)) m.rotation.z = -Math.PI / 4;
    if (type === 'pan') m.rotation.z = -Math.PI / 4;
    holder.rotation.y = type === 'medkit' || type === 'soda' ? -0.4 : 0.35;
    scene.add(holder);
    holder.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(holder);
    const c = b.getCenter(new THREE.Vector3());
    const s = b.getSize(new THREE.Vector3());
    const rad = Math.max(s.x, s.y, s.z) * 0.62;
    const d = rad / Math.tan((cam.fov * Math.PI) / 360);
    cam.position.set(c.x, c.y + rad * 0.15, c.z + d);
    cam.lookAt(c);
    r.render(scene, cam);
    icons[type] = r.domElement.toDataURL('image/png');
    scene.remove(holder);
  }
  r.dispose();
  r.forceContextLoss?.();
  return icons;
}
