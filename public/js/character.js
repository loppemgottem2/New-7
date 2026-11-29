// Humanoid characters built from primitive shapes, with procedural animation.
import * as THREE from 'three';
import { damp } from './util.js';
import { compactHierarchy } from './merge.js';

export const LOOK_OPTIONS = {
  body: [['m', 'Masc'], ['f', 'Fem']],
  skin: ['#f6d7c3', '#eec1a0', '#e0ac85', '#c68a5e', '#a5694a', '#7b4a32', '#55321f', '#3b2216'],
  hair: [['bald', 'Bald'], ['buzz', 'Buzz'], ['short', 'Short'], ['messy', 'Messy'], ['spiky', 'Spiky'], ['long', 'Long'],
    ['ponytail', 'Ponytail'], ['bun', 'Bun'], ['curly', 'Curly'], ['afro', 'Afro'], ['wild', 'Crazy'], ['wildlong', 'Crazy Long']],
  hairColor: ['#151210', '#3a2618', '#6b4426', '#a8743a', '#e0c06e', '#b5442a', '#d8d8d8', '#7b3fa0', '#2c6fb5', '#e05a9a', '#3aa060', '#f2f2f2'],
  eyes: [['round', 'Round'], ['narrow', 'Narrow'], ['big', 'Big'], ['sleepy', 'Sleepy']],
  eyeColor: ['#3a2414', '#5c8a3a', '#3a6fb0', '#7a7a7a', '#121212'],
  brows: [['normal', 'Normal'], ['angry', 'Angry'], ['sad', 'Worried'], ['raised', 'Raised'], ['thick', 'Thick']],
  mouth: [['smile', 'Smile'], ['neutral', 'Neutral'], ['grin', 'Grin'], ['frown', 'Frown'], ['open', 'Open']],
  facial: [['none', 'None'], ['stubble', 'Stubble'], ['mustache', 'Mustache'], ['beard', 'Beard']],
  top: [['tshirt', 'T-Shirt'], ['hoodie', 'Hoodie'], ['sweater', 'Sweater'], ['jacket', 'Jacket'], ['tank', 'Tank Top'], ['dress', 'Dress']],
  topColor: ['#e8e8e8', '#222326', '#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#2e86de', '#8e44ad', '#e84393', '#6b4a2b'],
  pants: [['jeans', 'Jeans'], ['pants', 'Pants'], ['shorts', 'Shorts'], ['skirt', 'Skirt']],
  pantsColor: ['#34507a', '#1f2a3a', '#2b2b2b', '#6d6457', '#8a7a5a', '#556b2f', '#7a2e2e', '#d0d0d0'],
  shoesColor: ['#1a1a1a', '#f2f2f2', '#6b4426', '#c0392b', '#2e86de', '#27ae60'],
  acc: [['none', 'None'], ['cap', 'Cap'], ['beanie', 'Beanie'], ['glasses', 'Glasses'], ['sunglasses', 'Shades'], ['headphones', 'Headphones'], ['earrings', 'Earrings']],
  accColor: ['#c0392b', '#2e86de', '#27ae60', '#f1c40f', '#222326', '#e8e8e8', '#8e44ad', '#e67e22'],
};

export const DEFAULT_LOOK = {
  body: 'm', skin: '#e0ac85', hair: 'short', hairColor: '#3a2618', eyes: 'round', eyeColor: '#3a2414',
  brows: 'normal', mouth: 'smile', facial: 'none', top: 'hoodie', topColor: '#2e86de', pants: 'jeans',
  pantsColor: '#34507a', shoesColor: '#f2f2f2', acc: 'none', accColor: '#c0392b', age: 'adult',
};

/** Fixed looks for each intruder type. */
export const INTRUDER_LOOKS = {
  grandpa: {
    body: 'm', skin: '#e9bf9c', hair: 'balding', hairColor: '#e4e4e0', eyes: 'narrow', eyeColor: '#3a3a3a',
    brows: 'angrythick', browColor: '#f2f2f0', mouth: 'frown', facial: 'mustache', top: 'cardigan', topColor: '#6e5a3c',
    innerColor: '#d9d2bf', pants: 'pants', pantsColor: '#5d574d', shoesColor: '#4a3020', acc: 'glasses', accColor: '#2a2a2a',
    age: 'old',
  },
  grandma: {
    body: 'f', skin: '#f3cdb2', hair: 'bun', hairColor: '#a9a9b4', eyes: 'sleepy', eyeColor: '#4b6a8a',
    brows: 'sad', browColor: '#b8b8bc', mouth: 'neutral', facial: 'none', top: 'dress', topColor: '#b05a7a',
    pants: 'skirt', pantsColor: '#b05a7a', shoesColor: '#3a2a2a', acc: 'glasses', accColor: '#8a6a3a', age: 'old',
    shawl: '#e8dcc8', pearls: true,
  },
  hider: {
    body: 'm', skin: '#cf9a70', hair: 'messy', hairColor: '#55483d', eyes: 'narrow', eyeColor: '#1a1a1a',
    brows: 'angry', mouth: 'neutral', facial: 'stubble', top: 'sweater', topColor: '#6b4524', pants: 'jeans',
    pantsColor: '#3a5072', shoesColor: '#2b2118', acc: 'none', age: 'middle',
  },
};

const geoCache = new Map();
function G(key, fn) {
  let g = geoCache.get(key);
  if (!g) { g = fn(); geoCache.set(key, g); }
  return g;
}
const cap = (r, l) => G(`cap${r}_${l}`, () => new THREE.CapsuleGeometry(r, l, 5, 12));
const sph = (r, w = 18, h = 14) => G(`sph${r}_${w}_${h}`, () => new THREE.SphereGeometry(r, w, h));
const box = (w, h, d) => G(`box${w}_${h}_${d}`, () => new THREE.BoxGeometry(w, h, d));
const cyl = (rt, rb, h, s = 14) => G(`cyl${rt}_${rb}_${h}_${s}`, () => new THREE.CylinderGeometry(rt, rb, h, s));
const sphPart = (r, ps, pl) => G(`sphp${r}_${ps}_${pl}`, () => new THREE.SphereGeometry(r, 22, 12, 0, Math.PI * 2, ps, pl));
const torus = (r, t, arc) => G(`tor${r}_${t}_${arc}`, () => new THREE.TorusGeometry(r, t, 8, 20, arc));
const cone = (r, h) => G(`cone${r}_${h}`, () => new THREE.ConeGeometry(r, h, 8));

function mesh(geo, mat, parent, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  if (parent) parent.add(m);
  return m;
}

function shade(hex, f) {
  const c = new THREE.Color(hex);
  c.multiplyScalar(f);
  return c;
}

export function buildHumanoid(lookIn = {}) {
  const look = { ...DEFAULT_LOOK, ...lookIn };
  const female = look.body === 'f';
  const old = look.age === 'old';
  const std = (color, rough = 0.85, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, ...extra });
  const mats = {
    skin: std(look.skin, 0.65),
    top: std(look.topColor, 0.9),
    pants: std(look.pantsColor, 0.9),
    shoes: std(look.shoesColor, 0.6),
    hair: std(look.hairColor, 0.95),
    brow: std(look.browColor || shade(look.hairColor, 0.8), 0.95),
    eyeW: std('#f7f7f2', 0.3),
    pupil: std(look.eyeColor, 0.3),
    mouth: std('#7a2b2b', 0.6),
    teeth: std('#ffffff', 0.4),
    acc: std(look.accColor, 0.5),
    dark: std('#1b1b1b', 0.4),
    inner: std(look.innerColor || '#f0f0f0', 0.9),
    lip: std(shade(look.skin, 0.72), 0.6),
    skinDark: std(shade(look.skin, 0.82), 0.7),
  };
  const fpHide = [];
  const root = new THREE.Group();
  root.name = 'humanoid';
  const body = new THREE.Group();
  root.add(body);
  const hips = new THREE.Group();
  hips.position.y = 0.9;
  body.add(hips);

  // ----- legs
  const showLegSkin = look.pants === 'shorts' || look.pants === 'skirt' || look.top === 'dress';
  const legs = [];
  for (const s of [1, -1]) {
    const hip = new THREE.Group();
    hip.position.set(s * 0.093, -0.02, 0);
    hips.add(hip);
    const thighMat = look.top === 'dress' || look.pants === 'skirt' ? mats.skin : mats.pants;
    mesh(cap(0.066, 0.29), thighMat, hip, 0, -0.2, 0);
    const knee = new THREE.Group();
    knee.position.y = -0.42;
    hip.add(knee);
    mesh(cap(0.054, 0.29), showLegSkin ? mats.skin : mats.pants, knee, 0, -0.19, 0);
    if (look.dirty) {
      const mud = std('#4a3b26', 1);
      const m1 = mesh(sph(0.04, 8, 6), mud, knee, s * 0.01, -0.08, 0.05); m1.scale.set(1, 1.4, 0.35);
      const m2 = mesh(sph(0.035, 8, 6), mud, hip, -s * 0.02, -0.26, 0.06); m2.scale.set(1, 1.2, 0.35);
    }
    if (look.pants === 'shorts') {
      // shorts cuff
      mesh(cyl(0.07, 0.072, 0.05), mats.pants, hip, 0, -0.36, 0);
    }
    // rounded (cylinder-like) shoe
    const shoe = mesh(cap(0.052, 0.15), mats.shoes, knee, 0, -0.392, 0.045);
    shoe.rotation.x = Math.PI / 2;
    shoe.scale.set(1.0, 1.0, 0.72);
    shoe.userData.part = 'shoe';
    legs.push({ hip, knee });
  }

  // ----- pelvis + torso
  const pelvis = mesh(cap(0.14, 0.06), look.top === 'dress' ? mats.top : mats.pants, hips, 0, 0.02, 0);
  pelvis.scale.set(female ? 1.22 : 1.15, 0.75, 0.78);

  if (look.pants === 'skirt' || look.top === 'dress') {
    const skirtLen = look.top === 'dress' ? 0.5 : 0.36;
    const skirt = mesh(new THREE.CylinderGeometry(0.17, 0.27, skirtLen, 16, 1), look.top === 'dress' ? mats.top : mats.pants, hips, 0, 0.04 - skirtLen / 2, 0);
    skirt.scale.z = 0.85;

  }

  const spine = new THREE.Group();
  spine.position.y = 0.04;
  hips.add(spine);
  const torsoMat = look.top === 'tank' ? mats.top : mats.top;
  const torso = mesh(cap(0.155, 0.22), torsoMat, spine, 0, 0.25, 0);
  torso.scale.set(female ? 1.1 : 1.25, 1, 0.68);
  fpHide.push(torso);
  if (female) {
    const chest = mesh(cap(0.07, 0.12), mats.top, spine, 0, 0.32, 0.05);
    chest.rotation.z = Math.PI / 2;
    chest.scale.set(1, 1, 0.7);
    fpHide.push(chest);
  }
  // top details
  const addFp = (m) => { fpHide.push(m); return m; };
  if (look.top === 'hoodie') {
    const hood = addFp(mesh(torus(0.1, 0.045, Math.PI * 2), mats.top, spine, 0, 0.5, -0.03));
    hood.rotation.x = Math.PI / 2 + 0.3;
    addFp(mesh(box(0.2, 0.09, 0.03), shade(look.topColor, 1) && mats.top, spine, 0, 0.12, 0.1));
    const s1 = addFp(mesh(cyl(0.006, 0.006, 0.12, 5), mats.inner, spine, 0.035, 0.38, 0.105));
    const s2 = addFp(mesh(cyl(0.006, 0.006, 0.12, 5), mats.inner, spine, -0.035, 0.38, 0.105));
    s1.rotation.x = s2.rotation.x = 0.1;
  } else if (look.top === 'sweater') {
    const col = addFp(mesh(torus(0.06, 0.022, Math.PI * 2), mats.top, spine, 0, 0.5, 0));
    col.rotation.x = Math.PI / 2;
    addFp(mesh(cyl(0.165, 0.165, 0.05, 16), shade(look.topColor, 0.85) && std(shade(look.topColor, 0.8)), spine, 0, 0.0, 0)).scale.set(1.22, 1, 0.7);
  } else if (look.top === 'jacket') {
    addFp(mesh(box(0.08, 0.42, 0.02), mats.inner, spine, 0, 0.25, 0.103));
    const col = addFp(mesh(torus(0.065, 0.025, Math.PI * 2), mats.top, spine, 0, 0.5, -0.01));
    col.rotation.x = Math.PI / 2;
  } else if (look.top === 'cardigan') {
    addFp(mesh(box(0.07, 0.42, 0.02), mats.inner, spine, 0, 0.25, 0.103));
    for (let i = 0; i < 4; i++) addFp(mesh(sph(0.011, 6, 4), mats.dark, spine, 0.045, 0.1 + i * 0.1, 0.108));
    const col = addFp(mesh(torus(0.06, 0.02, Math.PI * 2), mats.inner, spine, 0, 0.5, 0));
    col.rotation.x = Math.PI / 2;
  } else if (look.top === 'dress') {
    addFp(mesh(cyl(0.16, 0.165, 0.035, 16), std('#7a3050'), spine, 0, 0.05, 0)).scale.set(1.12, 1, 0.72);
    // floral dots
    const flower = std('#f4e3a1');
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      addFp(mesh(sph(0.012, 6, 4), flower, spine, Math.sin(a) * 0.16, 0.13 + (i % 3) * 0.12, Math.cos(a) * 0.1));
    }
  }
  if (look.dirty) {
    const dirt = std('#3e3222', 1), dirt2 = std('#5a4a30', 1);
    const spots = [[0.07, 0.2, 0.095], [-0.09, 0.32, 0.09], [0.03, 0.4, -0.1], [-0.05, 0.12, -0.1], [0.12, 0.08, 0.06]];
    spots.forEach(([x, y, z], i) => {
      const m = addFp(mesh(sph(0.04 + (i % 2) * 0.015, 8, 6), i % 2 ? dirt : dirt2, spine, x, y, z));
      m.scale.set(1, 0.8, 0.25);
      m.lookAt(m.position.x * 3, m.position.y, m.position.z * 3);
    });
    // a rip in the shirt
    addFp(mesh(box(0.06, 0.012, 0.012), std('#1a1410'), spine, -0.04, 0.24, 0.106)).rotation.z = 0.5;
  }
  if (look.shawl) {
    const shawl = addFp(mesh(cap(0.155, 0.1), std(look.shawl, 1), spine, 0, 0.43, -0.012));
    shawl.scale.set(1.24, 0.42, 0.74);
  }
  if (look.pearls) {
    const pearl = std('#fbf7ee', 0.25);
    for (let i = 0; i < 9; i++) {
      const a = -1.1 + (i / 8) * 2.2;
      addFp(mesh(sph(0.011, 6, 4), pearl, spine, Math.sin(a) * 0.075, 0.5 - Math.cos(a) * 0.035, Math.cos(a) * 0.075 + 0.02));
    }
  }

  // ----- neck + head
  const neck = mesh(cyl(0.045, 0.052, 0.13), mats.skin, spine, 0, 0.53, 0);
  fpHide.push(neck);
  const head = new THREE.Group();
  head.position.y = 0.57;
  spine.add(head);
  fpHide.push(head);
  const skull = mesh(sph(0.11, 24, 18), mats.skin, head, 0, 0.11, 0);
  skull.scale.set(0.93, 1.12, 1.0);
  // jaw
  const jaw = mesh(sph(0.085, 16, 10), mats.skin, head, 0, 0.055, 0.02);
  jaw.scale.set(1.0, 0.8, 1.0);
  // ears
  for (const s of [1, -1]) {
    const ear = mesh(sph(0.026, 10, 8), mats.skin, head, s * 0.101, 0.1, -0.005);
    ear.scale.set(0.45, 1, 0.75);
  }
  // nose
  const nose = mesh(sph(0.021, 12, 8), mats.skin, head, 0, 0.095, 0.108);
  nose.scale.set(0.8, 1.05, 1.0);
  // eyes
  const eyeScale = { round: [1, 1], narrow: [1, 0.6], big: [1.25, 1.25], sleepy: [1, 0.5] }[look.eyes] || [1, 1];
  const eyes = [];
  for (const s of [1, -1]) {
    const w = mesh(sph(0.021, 14, 10), mats.eyeW, head, s * 0.04, 0.125, 0.09);
    w.scale.set(eyeScale[0], eyeScale[1], 0.55);
    const p = mesh(sph(0.0115, 10, 8), mats.pupil, head, s * 0.04, 0.124, 0.1);
    p.scale.set(eyeScale[0], Math.min(1, eyeScale[1] * 1.1), 0.5);
    if (look.eyes === 'sleepy') {
      const lid = mesh(sph(0.023, 12, 6), mats.skinDark, head, s * 0.04, 0.131, 0.089);
      lid.scale.set(1, 0.45, 0.6);
    }
    eyes.push(w, p);
  }
  // brows
  const browSet = look.brows;
  const thick = browSet === 'thick' || browSet === 'angrythick';
  for (const s of [1, -1]) {
    const b = mesh(box(0.048, thick ? 0.018 : 0.011, 0.014), mats.brow, head, s * 0.042, browSet === 'raised' ? 0.165 : 0.157, 0.098);
    let rz = 0;
    if (browSet === 'angry' || browSet === 'angrythick') rz = 0.38;
    else if (browSet === 'sad') rz = -0.3;
    else if (browSet === 'raised') rz = -0.1;
    b.rotation.z = rz * s;
  }
  // mouth
  const mouthY = 0.052;
  if (look.mouth === 'smile') {
    const m = mesh(torus(0.022, 0.0055, Math.PI), mats.mouth, head, 0, mouthY + 0.017, 0.107);
    m.rotation.z = Math.PI;
  } else if (look.mouth === 'frown') {
    mesh(torus(0.02, 0.0055, Math.PI), mats.mouth, head, 0, mouthY - 0.012, 0.107);
  } else if (look.mouth === 'grin') {
    const t = mesh(box(0.05, 0.016, 0.01), mats.teeth, head, 0, mouthY, 0.107);
    t.rotation.x = -0.15;
    const m = mesh(torus(0.026, 0.004, Math.PI), mats.mouth, head, 0, mouthY + 0.012, 0.105);
    m.rotation.z = Math.PI;
  } else if (look.mouth === 'open') {
    const m = mesh(sph(0.018, 12, 8), mats.mouth, head, 0, mouthY, 0.105);
    m.scale.set(1.1, 0.8, 0.4);
  } else {
    mesh(box(0.046, 0.011, 0.012), mats.mouth, head, 0, mouthY, 0.108);
  }
  if (old) {
    const wr = mats.skinDark;
    mesh(box(0.06, 0.004, 0.006), wr, head, 0, 0.19, 0.093).rotation.x = -0.4;
    mesh(box(0.05, 0.004, 0.006), wr, head, 0, 0.18, 0.097).rotation.x = -0.35;
    for (const s of [1, -1]) {
      const l = mesh(box(0.004, 0.03, 0.006), wr, head, s * 0.035, 0.065, 0.098);
      l.rotation.z = s * 0.3;
    }
  }

  // hair
  const hm = mats.hair;
  const hairCap = (r = 0.118, tilt = -0.28, pl = Math.PI * 0.52) => {
    const c = mesh(sphPart(r, 0, pl), hm, head, 0, 0.115, -0.004);
    c.rotation.x = tilt;
    c.scale.set(0.97, 1.12, 1.06);
    return c;
  };
  switch (look.hair) {
    case 'buzz': hairCap(0.113, -0.3); break;
    case 'short': hairCap(); mesh(sph(0.06, 10, 8), hm, head, 0, 0.09, -0.07).scale.set(1.5, 1.2, 0.8); break;
    case 'messy': {
      hairCap(0.12, -0.25);
      const bits = [[0.04, 0.22, 0.05], [-0.05, 0.21, 0.04], [0.0, 0.235, -0.02], [0.07, 0.17, 0.06], [-0.07, 0.18, 0.06], [0.0, 0.2, 0.08]];
      for (const [x, y, z] of bits) mesh(sph(0.035, 8, 6), hm, head, x, y, z).scale.set(1.2, 0.7, 1);
      mesh(sph(0.065, 10, 8), hm, head, 0, 0.09, -0.07).scale.set(1.4, 1.2, 0.8);
      break;
    }
    case 'spiky': {
      hairCap(0.118, -0.25);
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2;
        const c = mesh(cone(0.028, 0.09), hm, head, Math.sin(a) * 0.06, 0.225, Math.cos(a) * 0.06);
        c.rotation.set(Math.cos(a) * 0.5, 0, -Math.sin(a) * 0.5);
      }
      break;
    }
    case 'long': {
      hairCap(0.12, -0.2);
      const back = mesh(cap(0.1, 0.17), hm, head, 0, 0.02, -0.06);
      back.scale.set(1.08, 1, 0.5);
      for (const s of [1, -1]) {
        const side = mesh(cap(0.03, 0.17), hm, head, s * 0.095, 0.04, 0.01);
        side.scale.set(0.8, 1, 1.4);
      }
      break;
    }
    case 'ponytail': {
      hairCap(0.12, -0.22);
      mesh(sph(0.022, 8, 6), mats.acc, head, 0, 0.13, -0.125);
      const t = mesh(cap(0.035, 0.14), hm, head, 0, 0.05, -0.15);
      t.rotation.x = 0.35;
      break;
    }
    case 'bun': {
      hairCap(0.12, -0.2);
      mesh(sph(0.055, 14, 10), hm, head, 0, 0.215, -0.07);
      mesh(sph(0.065, 10, 8), hm, head, 0, 0.09, -0.07).scale.set(1.4, 1.2, 0.8);
      break;
    }
    case 'curly': {
      hairCap(0.12, -0.22);
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const yy = 0.15 + (i % 3) * 0.035;
        const rr = 0.1 - (i % 3) * 0.02;
        const zz = Math.cos(a) * rr;
        if (zz > 0.07 && yy < 0.2) continue;
        mesh(sph(0.032, 8, 6), hm, head, Math.sin(a) * rr, yy, zz - 0.01);
      }
      break;
    }
    case 'afro': {
      // sits on the back/top of the head so the face stays visible
      hairCap(0.12, -0.22);
      const a = mesh(sph(0.16, 18, 14), hm, head, 0, 0.18, -0.075);
      a.scale.set(1.05, 0.95, 0.95);
      break;
    }
    case 'wild': {
      // crazy hair: clumps and spikes sticking out every which way
      hairCap(0.12, -0.24);
      let seed = look.hairSeed || 7;
      const r = () => { const x = Math.sin(seed++ * 12.9898) * 43758.5453; return x - Math.floor(x); };
      for (let i = 0; i < 16; i++) {
        const a = r() * Math.PI * 2, el = 0.15 + r() * 1.2;
        const dx = Math.sin(a) * Math.cos(el), dy = Math.sin(el), dz = Math.cos(a) * Math.cos(el);
        if (dz > 0.55 && dy < 0.55) continue; // keep the face clear
        const len = 0.06 + r() * 0.09;
        const c = mesh(cone(0.026 + r() * 0.02, len), hm, head, dx * 0.11, 0.12 + dy * 0.11, dz * 0.11 - 0.01);
        c.lookAt(c.position.x + dx, c.position.y + dy, c.position.z + dz);
        c.rotateX(Math.PI / 2);
        c.position.addScaledVector(new THREE.Vector3(dx, dy, dz), len * 0.4);
      }
      for (let i = 0; i < 5; i++) mesh(sph(0.04, 8, 6), hm, head, (r() - 0.5) * 0.2, 0.2 + r() * 0.05, -0.02 - r() * 0.08).scale.set(1.2, 0.8, 1);
      break;
    }
    case 'wildlong': {
      hairCap(0.122, -0.2);
      let seed = (look.hairSeed || 11) + 3;
      const r = () => { const x = Math.sin(seed++ * 12.9898) * 43758.5453; return x - Math.floor(x); };
      const back = mesh(cap(0.115, 0.2), hm, head, 0, 0.0, -0.065);
      back.scale.set(1.25, 1.05, 0.62);
      for (const s2 of [1, -1]) {
        const side = mesh(cap(0.04, 0.2), hm, head, s2 * 0.1, 0.02, 0.0);
        side.scale.set(0.9, 1, 1.5);
        side.rotation.z = s2 * 0.12;
      }
      for (let i = 0; i < 14; i++) {
        const a = r() * Math.PI * 2, el = -0.4 + r() * 1.6;
        const dx = Math.sin(a) * Math.cos(el), dy = Math.sin(el), dz = Math.cos(a) * Math.cos(el);
        if (dz > 0.5 && dy < 0.6) continue;
        const len = 0.07 + r() * 0.1;
        const c = mesh(cone(0.028 + r() * 0.02, len), hm, head, dx * 0.12, 0.1 + dy * 0.12, dz * 0.12 - 0.02);
        c.lookAt(c.position.x + dx, c.position.y + dy, c.position.z + dz);
        c.rotateX(Math.PI / 2);
        c.position.addScaledVector(new THREE.Vector3(dx, dy, dz), len * 0.4);
      }
      break;
    }
    case 'balding': {
      const ring = mesh(torus(0.1, 0.034, Math.PI * 1.15), hm, head, 0, 0.105, -0.004);
      ring.rotation.set(-Math.PI / 2, 0, -Math.PI * 0.075);
      ring.scale.set(1.0, 1.12, 1.15);
      // wild tufts above ears
      for (const s of [1, -1]) {
        const t = mesh(sph(0.036, 8, 6), hm, head, s * 0.1, 0.15, -0.025);
        t.scale.set(0.9, 1.1, 1.3);
      }
      break;
    }
    default: break;
  }
  // facial hair
  if (look.facial === 'mustache' || look.facial === 'beard') {
    const mc = look.facial === 'beard' ? hm : mats.brow;
    for (const s of [1, -1]) {
      const m = mesh(cap(0.013, 0.028), mc, head, s * 0.02, 0.07, 0.104);
      m.rotation.z = Math.PI / 2 + s * 0.35;
    }
  }
  if (look.facial === 'beard') {
    const b = mesh(sphPart(0.1, Math.PI * 0.5, Math.PI * 0.42), hm, head, 0, 0.085, 0.015);
    b.scale.set(0.98, 1.1, 1.05);
  } else if (look.facial === 'stubble') {
    const st = std(shade(look.hairColor, 0.9), 1, { transparent: true, opacity: 0.55 });
    // stubble on cheeks/chin, kept behind the mouth so the lips stay visible
    const b = mesh(sphPart(0.088, Math.PI * 0.5, Math.PI * 0.38), st, head, 0, 0.07, 0.012);
    b.scale.set(1.02, 0.85, 1.0);
  }
  // accessories
  switch (look.acc) {
    case 'cap': {
      const c = mesh(sphPart(0.122, 0, Math.PI * 0.5), mats.acc, head, 0, 0.125, -0.004);
      c.scale.set(0.97, 1.05, 1.06);
      c.rotation.x = -0.12;
      const brim = mesh(box(0.15, 0.012, 0.1), mats.acc, head, 0, 0.165, 0.12);
      brim.rotation.x = 0.12;
      break;
    }
    case 'beanie': {
      const c = mesh(sphPart(0.124, 0, Math.PI * 0.55), mats.acc, head, 0, 0.13, -0.004);
      c.scale.set(0.97, 1.25, 1.06);
      c.rotation.x = -0.2;
      const f = mesh(torus(0.112, 0.02, Math.PI * 2), mats.acc, head, 0, 0.15, -0.015);
      f.rotation.x = Math.PI / 2 - 0.2;
      f.scale.set(0.97, 1.06, 1);
      break;
    }
    case 'glasses': {
      for (const s of [1, -1]) {
        mesh(torus(0.022, 0.0035, Math.PI * 2), mats.acc, head, s * 0.04, 0.125, 0.108);
        const arm = mesh(box(0.004, 0.004, 0.1), mats.acc, head, s * 0.09, 0.128, 0.06);
        arm.rotation.y = s * 0.1;
      }
      mesh(box(0.022, 0.004, 0.004), mats.acc, head, 0, 0.13, 0.11);
      break;
    }
    case 'sunglasses': {
      const lens = std('#0c0c10', 0.15, { metalness: 0.3 });
      for (const s of [1, -1]) mesh(box(0.045, 0.026, 0.008), lens, head, s * 0.04, 0.125, 0.108);
      mesh(box(0.13, 0.006, 0.006), lens, head, 0, 0.137, 0.106);
      break;
    }
    case 'headphones': {
      const band = mesh(torus(0.122, 0.009, Math.PI), mats.acc, head, 0, 0.11, 0);
      band.scale.set(0.95, 1.1, 1);
      for (const s of [1, -1]) {
        const cup = mesh(cyl(0.035, 0.035, 0.03, 14), mats.dark, head, s * 0.112, 0.11, 0);
        cup.rotation.z = Math.PI / 2;
      }
      break;
    }
    case 'earrings': {
      for (const s of [1, -1]) mesh(sph(0.01, 8, 6), std('#f4d35e', 0.2, { metalness: 0.8 }), head, s * 0.103, 0.065, 0);
      break;
    }
    default: break;
  }

  // ----- arms
  const longSleeve = ['hoodie', 'sweater', 'jacket', 'cardigan'].includes(look.top);
  const arms = [];
  for (const s of [1, -1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(s * (female ? 0.19 : 0.205), 0.44, 0);
    spine.add(shoulder);
    const upperMat = look.top === 'tank' ? mats.skin : mats.top;
    mesh(sph(0.058, 12, 10), upperMat, shoulder, 0, -0.005, 0);
    const upper = mesh(cap(0.047, 0.19), upperMat, shoulder, 0, -0.13, 0);
    if (!longSleeve && look.top !== 'tank') {
      // short sleeve: skin below sleeve
      mesh(cap(0.043, 0.08), mats.skin, shoulder, 0, -0.2, 0);
      upper.scale.y = 0.62;
      upper.position.y = -0.09;
    }
    const elbow = new THREE.Group();
    elbow.position.y = -0.27;
    shoulder.add(elbow);
    mesh(cap(0.041, 0.17), longSleeve ? mats.top : mats.skin, elbow, 0, -0.115, 0);
    if (longSleeve) mesh(cyl(0.046, 0.046, 0.03, 10), shade(look.topColor, 1) && mats.top, elbow, 0, -0.205, 0);
    const hand = new THREE.Group();
    hand.position.y = -0.25;
    elbow.add(hand);
    // simple ball hand
    mesh(sph(0.055, 14, 10), mats.skin, hand, 0, -0.02, 0.005);
    arms.push({ shoulder, elbow, hand });
  }
  // [0] = left (+x), [1] = right (-x)
  const rig = {
    root, body, hips, spine, head, legs, arms, mats, look, fpHide,
    handR: arms[1].hand, handL: arms[0].hand,
    held: null, heldType: null,
    anim: { phase: Math.random() * 6, speed: 0, action: null, actionP: 0, carry: false, hold: false, crouch: 0, dead: 0, airborne: false, fp: false, pitch: 0, idleT: Math.random() * 10 },
    flash: 0,
  };
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
  // merge meshes per bone + material to keep draw calls low
  const created = compactHierarchy(root, new Set(fpHide.filter((o) => o.isMesh)));
  rig.fpHide = fpHide.filter((o) => !o.isMesh || o.parent);
  for (const [m, tag] of created) if (tag) rig.fpHide.push(m);
  return rig;
}

export function setFirstPerson(rig, fp) {
  if (rig.anim.fp === fp) return;
  rig.anim.fp = fp;
  for (const m of rig.fpHide) m.visible = !fp;
}

export function disposeRig(rig) {
  rig.root.traverse((o) => { if (o.isMesh && o.geometry.userData.own) o.geometry.dispose(); });
  for (const m of Object.values(rig.mats)) m.dispose();
  rig.root.traverse((o) => {
    if (o.isMesh && o.material && !Object.values(rig.mats).includes(o.material)) {
      // per-rig materials created inline
      if (!o.material.userData.shared) o.material.dispose();
    }
  });
}

/** Attach a held item mesh to the right hand. */
export function setHeld(rig, type, makeMesh) {
  if (rig.heldType === type) return;
  if (rig.held) { rig.handR.remove(rig.held); rig.held = null; }
  rig.heldType = type;
  if (type && makeMesh) {
    const m = makeMesh(type, true);
    if (m) {
      m.rotation.x = Math.PI / 2;
      m.position.set(0, -0.03, 0.02);
      rig.handR.add(m);
      rig.held = m;
    }
  }
}

/** Briefly flash the character red when damaged. */
export function flashRig(rig) {
  // no red hit flash
}

const ACTION_DUR = { swing: 0.45, punch: 0.35, throw: 0.55, grenade: 0.6, use: 0.9, lift: 0.6, axe: 0.55, give: 0.6, wave: 1.2 };
export function actionDuration(a) { return ACTION_DUR[a] || 0.5; }

export function startAction(rig, action) {
  rig.anim.action = action;
  rig.anim.actionP = 0;
}

/**
 * Procedural animation.
 * anim.speed: horizontal speed m/s, anim.hold: holding an item, anim.carry: carrying furniture overhead,
 * anim.crouch 0..1, anim.dead 0..1, anim.action + actionP.
 */
export function animateRig(rig, dt) {
  const a = rig.anim;
  if (rig.rag && rig.rag.active) return; // physics drives the body
  const old = rig.look.age === 'old';
  const L = rig.legs, A = rig.arms;
  const k = 14;
  if (a.action) {
    a.actionP += dt / actionDuration(a.action);
    if (a.actionP >= 1) { a.action = null; a.actionP = 0; }
  }
  a.idleT += dt;
  const s = Math.min(a.speed / 4.5, 1.3);
  const moving = a.speed > 0.15;
  a.phase += dt * (moving ? 3.2 + a.speed * 1.55 : 0) * (old ? 0.85 : 1);
  const sw = Math.sin(a.phase);
  const amp = (old ? 0.5 : 0.7) * s;

  // legs
  let lhx = sw * amp, rhx = -sw * amp;
  let lk = Math.max(0, -Math.cos(a.phase)) * 1.1 * s + 0.05;
  let rk = Math.max(0, Math.cos(a.phase)) * 1.1 * s + 0.05;
  if (a.airborne) { lhx = -0.5; rhx = 0.2; lk = 0.9; rk = 0.5; }
  if (a.crouch > 0) {
    // crouched: hips low, knees deeply bent so the feet stay on the floor; short careful steps when moving
    const c = a.crouch;
    const st = moving ? Math.min(1, s * 2.2) : 0;
    // same gait as walking (legs swing opposite, knee bends as the leg comes forward), just low and short
    const cs = Math.sin(a.phase) * 0.32 * st;
    lhx = -1.15 * c + cs; rhx = -1.15 * c - cs;
    lk = 2.15 * c + Math.max(0, -Math.cos(a.phase)) * 0.45 * st;
    rk = 2.15 * c + Math.max(0, Math.cos(a.phase)) * 0.45 * st;
  }
  L[0].hip.rotation.x = damp(L[0].hip.rotation.x, lhx, k, dt);
  L[1].hip.rotation.x = damp(L[1].hip.rotation.x, rhx, k, dt);
  L[0].knee.rotation.x = damp(L[0].knee.rotation.x, lk, k, dt);
  L[1].knee.rotation.x = damp(L[1].knee.rotation.x, rk, k, dt);

  // body bob + posture
  const bob = moving ? Math.abs(Math.sin(a.phase)) * 0.035 * s : Math.sin(a.idleT * 1.8) * 0.004;
  const crouchDrop = a.crouch * 0.46;
  rig.hips.position.y = 0.9 + bob - crouchDrop;
  let spineX = (old ? 0.22 : rig.look.age === 'middle' ? 0.08 : 0.02) + s * 0.12 + a.crouch * 0.42;
  let spineY = 0;
  let headX = old ? -0.18 : 0;
  if (a.fp) headX = 0;

  // arms default swing
  let lsx = -sw * amp * 0.9, rsx = sw * amp * 0.9;
  let lsz = 0.08, rsz = -0.08;
  let lex = -0.15 - s * 0.35, rex = -0.15 - s * 0.35;
  if (old && !moving) { lex = -0.35; rex = -0.35; }
  if (a.hold) { rsx = -0.75 + sw * amp * 0.2; rex = -0.75; rsz = -0.05; }
  if (rig.held) {
    // held upright normally; during a swing the weapon swings out in line with the arm so it reaches forward
    let rx = rig.heldType === 'flashlight' ? 2.95 : Math.PI / 2; // a flashlight points forward like a real one
    if (a.action === 'swing' || a.action === 'axe') {
      const p = a.actionP;
      const k = p < 0.25 ? p / 0.25 : p < 0.72 ? 1 : Math.max(0, 1 - (p - 0.72) / 0.28);
      rx += (2.9 - rx) * k;
    }
    rig.held.rotation.x = rx;
  }
  if (a.carry) {
    // arms up, a little wider, back straight so the furniture rests in the hands
    lsx = rsx = -2.95; lex = rex = -0.25; lsz = 0.32; rsz = -0.32;
    spineX = 0.02; headX = -0.15;
  }
  if (a.crouch > 0.5 && !a.action) {
    const cw = moving ? Math.sin(a.phase) * 0.25 : 0;
    lsx = -0.55 - cw; lex = -1.0;
    if (!a.hold) { rsx = -0.55 + cw; rex = -1.0; }
  }

  // actions
  if (a.action) {
    const p = a.actionP;
    switch (a.action) {
      case 'swing':
      case 'axe': {
        // wind up high and to the right, then drive diagonally across to the center in front with the arm
        // fully extended (max reach), torso twisting into the hit, then follow through
        const ease = (x) => x * x * (3 - 2 * x);
        if (p < 0.3) { // wind up out to the right at chest height
          const e = ease(p / 0.3);
          rsx = -0.75 - e * 0.6; rsz = -0.05 - e * 0.95; rex = -0.75 + e * 0.25;
          spineY = -0.5 * e;
        } else if (p < 0.6) { // sweep across the center in front, arm locked out
          const e = ease((p - 0.3) / 0.3);
          rsx = -1.35 - e * 0.15; rsz = -1.0 + e * 1.6; rex = -0.5 + e * 0.45;
          spineY = -0.5 + e * 1.0; spineX += e * 0.15;
        } else { // follow through and recover
          const e = ease((p - 0.6) / 0.4);
          rsx = -1.5 + e * 0.75; rsz = 0.6 - e * 0.65; rex = -0.05 - e * 0.7;
          spineY = 0.5 - e * 0.5; spineX += 0.15 - e * 0.15;
        }
        lsx = -0.6; lex = -0.9; lsz = 0.2; // off hand comes up for balance
        break;
      }
      case 'punch': {
        // straight punch to the center in front: shoulder turns in, arm locks out at full reach
        const e = p < 0.38 ? Math.sin((p / 0.38) * Math.PI / 2) : 1 - (p - 0.38) / 0.62;
        rsx = -0.55 - e * 1.05; rsz = -0.05 + e * 0.38; rex = -1.7 + e * 1.68;
        spineY = e * 0.5; spineX += e * 0.12;
        break;
      }
      case 'throw': {
        // overhead throw with both arms (carrying)
        const e = p < 0.45 ? 0 : Math.min(1, (p - 0.45) / 0.2);
        lsx = rsx = -2.95 + e * 1.9; lex = rex = -0.4 + e * 0.1;
        spineX += p < 0.45 ? -0.2 : 0.25 * e;
        break;
      }
      case 'grenade': {
        const e = p < 0.4 ? p / 0.4 : 1;
        const f = p < 0.4 ? 0 : Math.min(1, (p - 0.4) / 0.25);
        rsx = -0.5 - e * 2.3 + f * 2.0; rex = -1.2 + f * 1.0; spineY = 0.3 * e - f * 0.6;
        break;
      }
      case 'use': {
        const e = Math.sin(Math.min(1, p) * Math.PI);
        rsx = -0.5 - e * 1.0; rex = -0.5 - e * 1.6; rsz = 0.3 * e;
        break;
      }
      case 'give': {
        const e = Math.sin(Math.min(1, p) * Math.PI);
        rsx = -0.5 - e * 0.9; rex = -0.3; lsx = -0.5 - e * 0.9; lex = -0.3;
        break;
      }
      case 'lift': {
        const e = Math.sin(Math.min(1, p) * Math.PI);
        spineX += e * 0.7; lsx = rsx = -1.2 - p * 1.6; lex = rex = -0.3;
        break;
      }
      case 'wave': {
        rsx = -2.6; rsz = -0.4 + Math.sin(p * 18) * 0.3; rex = -0.4;
        break;
      }
      default: break;
    }
  }
  // attacks aim up or down with where you're looking (same animation, just angled)
  if (a.action === 'swing' || a.action === 'axe' || a.action === 'punch' || a.action === 'grenade') {
    const aim = Math.max(-0.9, Math.min(0.9, a.pitch || 0));
    rsx += aim * 0.95;
    spineX += aim * 0.25;
  }
  if (a.cower) { // grandma cowering
    lsx = rsx = -2.2; lex = rex = -1.9; lsz = 0.35; rsz = -0.35; spineX += 0.25; headX = 0.3;
  }

  rig.spine.rotation.x = damp(rig.spine.rotation.x, spineX, k, dt);
  rig.spine.rotation.y = damp(rig.spine.rotation.y, spineY, k, dt);
  rig.head.rotation.x = damp(rig.head.rotation.x, headX, k, dt);
  const kk = a.action ? 26 : k;
  A[0].shoulder.rotation.x = damp(A[0].shoulder.rotation.x, lsx, kk, dt);
  A[1].shoulder.rotation.x = damp(A[1].shoulder.rotation.x, rsx, kk, dt);
  A[0].shoulder.rotation.z = damp(A[0].shoulder.rotation.z, lsz, k, dt);
  A[1].shoulder.rotation.z = damp(A[1].shoulder.rotation.z, rsz, k, dt);
  A[0].elbow.rotation.x = damp(A[0].elbow.rotation.x, lex, kk, dt);
  A[1].elbow.rotation.x = damp(A[1].elbow.rotation.x, rex, kk, dt);

  // death: fall onto back
  const deadT = a.dead;
  rig.body.rotation.x = damp(rig.body.rotation.x, -Math.PI / 2 * deadT, 8, dt);
  rig.body.position.y = damp(rig.body.position.y, 0.12 * deadT, 8, dt);

  // hit flash
  if (rig.flash > 0) {
    rig.flash = Math.max(0, rig.flash - dt * 4);
    const v = rig.flash * 0.8;
    for (const key of ['skin', 'top', 'pants']) rig.mats[key].emissive.setRGB(v, 0, 0);
  }
}
