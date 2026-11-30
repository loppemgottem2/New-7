// Boot, menus (main / play / customize / settings), render loop.
import * as THREE from 'three';
import { World } from './world.js';
import { buildHumanoid, animateRig, disposeRig, DEFAULT_LOOK, LOOK_OPTIONS, INTRUDER_LOOKS, startAction } from './character.js';
import { renderItemIcons } from './items.js';
import { HUD } from './ui.js';
import { Game } from './game.js';
import { createNet } from './net.js';
import { initAudio, setVolume, sfx, setAmbience } from './audio.js';
import { pick } from './util.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};

const settings = Object.assign({ quality: 'med', sens: 1, volume: 0.7, invert: false, fps: false, time: 'day' }, store.get('hoi_settings', {}));
delete settings.vibrate;
// daytime is the new default: move everyone who had the old default over once
if (!settings.todV2) { settings.time = 'day'; settings.todV2 = true; }
let look = Object.assign({}, DEFAULT_LOOK, store.get('hoi_look', {}));
let playerName = store.get('hoi_name', 'Player' + Math.floor(1000 + Math.random() * 9000));

const loadFill = $('load-fill'), loadText = $('load-text');
const progress = (p, t) => { loadFill.style.width = p + '%'; if (t) loadText.textContent = t; };
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

// ---------------------------------------------------------------- renderer
const canvas = $('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: settings.quality !== 'low', powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = settings.quality === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap; // soft edges only on High
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(68, 1, 0.08, 340);
function pixelRatio() {
  const dpr = window.devicePixelRatio || 1;
  return settings.quality === 'low' ? Math.min(dpr, 1) : settings.quality === 'med' ? Math.min(dpr, 1.25) : Math.min(dpr, 2);
}
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));
resize();

let world, hud, game, net = null, icons = {};
let curScreen = 'loading';
let prevScreen = 'menu';
let menuActors = [];
let preview = null;
let previewYaw = 0.3;
let menuT = 0;
const fill = new THREE.PointLight('#ffe9d0', 0, 8, 1.5);
scene.add(fill);

function show(id) {
  for (const s of ['loading', 'menu', 'play', 'custom', 'settings', 'hud', 'bye']) $(s).classList.toggle('show', s === id);
  curScreen = id;
}

// ---------------------------------------------------------------- boot
async function boot() {
  progress(10, 'Building the neighborhood...');
  await nextFrame();
  world = new World(scene, settings.quality);
  world.cameraRef = camera; // the room lamps follow the lit rooms nearest the camera
  progress(55, 'Furnishing your house...');
  await nextFrame();
  icons = renderItemIcons(96);
  progress(70, 'Moving in next door...');
  await nextFrame();
  hud = new HUD(icons);
  game = new Game({ renderer, scene, camera, world, hud, settings, onExit: (msg) => exitToMenu(msg) });
  hud.onLeave = () => confirmBox('Are you sure you want to leave to the main menu?', () => exitToMenu());
  hud.onSettings = () => openSettings(true);
  hud.onRestart = () => game.restart();
  hud.onMenu = () => exitToMenu();
  window.__hoi = { game, world, hud, scene, camera };
  setVolume(settings.volume);
  world.setTimeOfDay(settings.time);
  setupMenuActors();
  progress(85, 'Compiling shaders...');
  await nextFrame();
  renderer.compile(scene, camera);
  progress(100, 'Ready');
  await nextFrame();
  bindMenus();
  show('menu');
  checkGate();
  requestAnimationFrame(loop);
}

function checkGate() {
  const touch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
  const fine = window.matchMedia && window.matchMedia('(pointer: fine)').matches;
  if (!touch && fine && !sessionStorage.getItem('hoi_gate')) $('gate').classList.add('show');
}

// menu scenery: the neighbor glaring out of the right-hand front window, lights on
function setupMenuActors() {
  const nb = buildHumanoid(INTRUDER_LOOKS.neighbor);
  nb.root.position.set(4.4, 0, -12.75); // in the right-hand front window
  nb.root.rotation.y = 0;
  scene.add(nb.root);
  menuActors = [nb];
  world.setInter('sw_living', true);
  world.setInter('sw_bed1', true);
}
function setMenuActors(on) {
  for (const a of menuActors) a.root.visible = on;
  if (on) { world.setInter('sw_living', true); world.setInter('sw_bed1', true); }
}

// ---------------------------------------------------------------- confirm
let confirmCb = null;
function confirmBox(text, yes) {
  $('confirm-text').textContent = text;
  $('confirm').classList.add('show');
  confirmCb = yes;
  sfx.click();
}
$('confirm-yes').addEventListener('click', () => { $('confirm').classList.remove('show'); const cb = confirmCb; confirmCb = null; cb?.(); });
$('confirm-no').addEventListener('click', () => { $('confirm').classList.remove('show'); confirmCb = null; });

// ---------------------------------------------------------------- menus
function bindMenus() {
  document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => {
    initAudio();
    sfx.click();
    const go = b.dataset.go;
    if (go === 'back') { closeSettings(); return; }
    if (go === 'custom') openCustomize();
    else if (go === 'settings') openSettings(false);
    else { show(go); if (go === 'play') setStatus(''); }
  }));
  $('btn-exit').addEventListener('click', () => confirmBox('Are you sure you want to leave the game?', () => {
    try { window.close(); } catch { /* ignore */ }
    setTimeout(() => show('bye'), 150);
  }));
  $('btn-unbye').addEventListener('click', () => show('menu'));
  $('gate-continue').addEventListener('click', () => { $('gate').classList.remove('show'); sessionStorage.setItem('hoi_gate', '1'); });

  $('btn-play').addEventListener('click', () => autoPlay());
  $('btn-solo').addEventListener('click', () => startSolo());
  $('btn-quick').addEventListener('click', () => startOnline('quick'));
  $('btn-create').addEventListener('click', () => startOnline('create'));
  $('btn-join').addEventListener('click', () => startOnline('join'));
  for (const id of ['create-code', 'join-code']) {
    $(id).addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); });
  }
  bindSettings();
  bindCustomize();
}

function setStatus(msg, err = false) {
  const el = $('play-status');
  el.textContent = msg;
  el.classList.toggle('err', err);
}

function enterFullscreen() {
  const el = document.documentElement;
  try {
    if (!document.fullscreenElement && el.requestFullscreen && (navigator.maxTouchPoints > 0)) {
      el.requestFullscreen({ navigationUI: 'hide' }).then(() => {
        try { window.screen.orientation?.lock?.('landscape').catch(() => {}); } catch { /* ignore */ }
      }).catch(() => {});
    }
  } catch { /* ignore */ }
}

function beginGame(n) {
  setMenuActors(false);
  world.resetState();
  fill.intensity = 0;
  show('hud');
  game.netPublic = n ? n._public : false;
  game.start({ net: n, name: playerName, look });
}

function startSolo() {
  initAudio();
  enterFullscreen();
  beginGame(null);
}

let busy = false;
async function startOnline(mode) {
  if (busy) return;
  initAudio();
  let code = '';
  if (mode === 'create') {
    code = $('create-code').value.trim().toUpperCase();
    if (code && !/^[A-Z0-9]{4,8}$/.test(code)) { setStatus('Server codes must be 4-8 letters or numbers.', true); sfx.error(); return; }
  }
  if (mode === 'join') {
    code = $('join-code').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{4,8}$/.test(code)) { setStatus('Enter a valid server code (4-8 letters or numbers).', true); sfx.error(); return; }
  }
  busy = true;
  setStatus('Connecting...');
  try {
    if (!net || !net.connected) net = await createNet();
    let res;
    if (mode === 'quick') res = await net.quick();
    else if (mode === 'create') res = await net.create(code || undefined, $('create-public').checked);
    else res = await net.join(code);
    net._public = res.public;
    setStatus('');
    enterFullscreen();
    beginGame(net);
  } catch (e) {
    setStatus(e.message || 'Could not connect.', true);
    sfx.error();
  }
  busy = false;
}

function menuStatus(msg, err = false) {
  const el = $('menu-status');
  el.textContent = msg;
  el.classList.toggle('err', err);
}

/** Play: drop the player straight into a public server; fall back to solo if multiplayer is unreachable. */
async function autoPlay() {
  if (busy) return;
  busy = true;
  initAudio();
  sfx.click();
  enterFullscreen();
  const btns = document.querySelectorAll('.menu-buttons .btn');
  btns.forEach((b) => { b.disabled = true; });
  menuStatus('Finding a server...');
  try {
    if (!net || !net.connected) net = await createNet();
    const res = await net.quick();
    net._public = res.public;
    menuStatus('');
    beginGame(net);
  } catch (e) {
    console.warn(e);
    menuStatus("Couldn't reach multiplayer, starting solo...", true);
    await new Promise((r) => setTimeout(r, 1200));
    menuStatus('');
    beginGame(null);
  }
  btns.forEach((b) => { b.disabled = false; });
  busy = false;
}

function exitToMenu(msg) {
  if (game.running) game.stop();
  world.setTimeOfDay(settings.time);
  $('settings').classList.remove('ingame');
  setMenuActors(true);
  show(msg ? 'play' : 'menu');
  if (msg) setStatus(msg, true);
}

// ---------------------------------------------------------------- settings
function bindSettings() {
  const q = $('set-quality');
  const refreshQ = () => q.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === settings.quality));
  q.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    settings.quality = b.dataset.v; refreshQ(); saveSettings();
    world.setQuality(settings.quality);
    resize();
  }));
  refreshQ();
  const tod = $('set-time');
  const refreshT = () => tod.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === settings.time));
  tod.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    settings.time = b.dataset.v; refreshT(); saveSettings();
    if (game.running) {
      if (!game.setTimeOfDay(settings.time)) hud.toast("Only the host's time of day is used in this server", '', 2500);
    } else world.setTimeOfDay(settings.time);
  }));
  refreshT();
  const sens = $('set-sens'), vol = $('set-vol');
  sens.value = settings.sens; vol.value = settings.volume;
  const upd = () => { $('set-sens-v').textContent = Number(settings.sens).toFixed(1); $('set-vol-v').textContent = Math.round(settings.volume * 100); };
  sens.addEventListener('input', () => { settings.sens = Number(sens.value); upd(); saveSettings(); });
  vol.addEventListener('input', () => { settings.volume = Number(vol.value); setVolume(settings.volume); upd(); saveSettings(); });
  upd();
  for (const [id, key] of [['set-invert', 'invert'], ['set-fps', 'fps']]) {
    const el = $(id);
    el.checked = !!settings[key];
    el.addEventListener('change', () => { settings[key] = el.checked; saveSettings(); });
  }
}
function saveSettings() { store.set('hoi_settings', settings); }
function openSettings(ingame) {
  prevScreen = ingame ? 'hud' : 'menu';
  if (ingame) {
    $('settings').classList.add('show', 'ingame');
    hud.setEnabled(false);
  } else show('settings');
}
function closeSettings() {
  if (prevScreen === 'hud' && game.running) {
    $('settings').classList.remove('show', 'ingame');
    hud.setEnabled(true);
  } else {
    $('settings').classList.remove('ingame');
    show('menu');
  }
}

// ---------------------------------------------------------------- customize
const TABS = [
  ['Body', [['body', 'Body type'], ['skin', 'Skin tone']]],
  ['Face', [['eyes', 'Eyes'], ['eyeColor', 'Eye color'], ['brows', 'Eyebrows'], ['mouth', 'Mouth'], ['facial', 'Facial hair']]],
  ['Hair', [['hair', 'Hair style'], ['hairColor', 'Hair color']]],
  ['Clothes', [['top', 'Top'], ['topColor', 'Top color'], ['pants', 'Bottoms'], ['pantsColor', 'Bottoms color'], ['shoesColor', 'Shoes']]],
  ['Extras', [['acc', 'Accessory'], ['accColor', 'Accessory color']]],
];
let tab = 0;
function bindCustomize() {
  const tabs = $('custom-tabs');
  tabs.innerHTML = '';
  TABS.forEach(([name], i) => {
    const b = document.createElement('button');
    b.className = 'tab';
    b.textContent = name;
    b.addEventListener('click', () => { tab = i; renderCustomize(); sfx.click(); });
    tabs.appendChild(b);
  });
  $('btn-custom-done').addEventListener('click', () => { saveLook(); show('menu'); sfx.click(); });
  $('btn-random').addEventListener('click', () => {
    for (const key of Object.keys(LOOK_OPTIONS)) {
      const opts = LOOK_OPTIONS[key];
      const o = pick(opts);
      look[key] = Array.isArray(o) ? o[0] : o;
    }
    if (Math.random() < 0.5) look.acc = 'none';
    if (look.body === 'm' && look.top === 'dress') look.top = 'tshirt';
    rebuildPreview(); renderCustomize(); sfx.click();
  });
  const ni = $('name-input');
  ni.value = playerName;
  ni.addEventListener('input', () => { playerName = ni.value.replace(/[<>]/g, '').slice(0, 14) || 'Player'; store.set('hoi_name', playerName); });
  // drag to spin the preview (on the empty right side)
  const cs = $('custom');
  let drag = null;
  cs.addEventListener('pointerdown', (e) => { if (e.target === cs) drag = { x: e.clientX, id: e.pointerId }; });
  cs.addEventListener('pointermove', (e) => { if (drag && e.pointerId === drag.id) { previewYaw += (e.clientX - drag.x) * 0.012; drag.x = e.clientX; } });
  const end = () => { drag = null; };
  cs.addEventListener('pointerup', end);
  cs.addEventListener('pointercancel', end);
}
function renderCustomize() {
  [...$('custom-tabs').children].forEach((b, i) => b.classList.toggle('on', i === tab));
  const box = $('custom-opts');
  box.innerHTML = '';
  for (const [key, label] of TABS[tab][1]) {
    const g = document.createElement('div');
    g.className = 'opt-group';
    g.innerHTML = `<div class="opt-label">${label}</div>`;
    const row = document.createElement('div');
    row.className = 'opt-row';
    for (const o of LOOK_OPTIONS[key]) {
      const b = document.createElement('button');
      if (Array.isArray(o)) {
        b.className = 'chip' + (look[key] === o[0] ? ' on' : '');
        b.textContent = o[1];
        b.addEventListener('click', () => { look[key] = o[0]; rebuildPreview(); renderCustomize(); sfx.click(); });
      } else {
        b.className = 'swatch' + (look[key] === o ? ' on' : '');
        b.style.background = o;
        b.setAttribute('aria-label', o);
        b.addEventListener('click', () => { look[key] = o; rebuildPreview(); renderCustomize(); sfx.click(); });
      }
      row.appendChild(b);
    }
    g.appendChild(row);
    box.appendChild(g);
  }
}
function saveLook() { store.set('hoi_look', look); }
function rebuildPreview() {
  if (preview) { scene.remove(preview.root); disposeRig(preview); }
  preview = buildHumanoid(look);
  preview.root.position.set(0, 0, -8.4);
  scene.add(preview.root);
  saveLook();
}
function openCustomize() {
  show('custom');
  $('name-input').value = playerName;
  rebuildPreview();
  renderCustomize();
}

// ---------------------------------------------------------------- loop
let last = performance.now();
let hiddenTimer = null;
function frame(dt) {
  menuT += dt;
  if (game.running) {
    game.update(dt);
    world.update(dt);
    fill.intensity = 0;
    if (preview) { scene.remove(preview.root); disposeRig(preview); preview = null; }
  } else {
    world.update(dt);
    if (curScreen === 'custom' && preview) {
      preview.root.visible = true;
      preview.root.rotation.y = previewYaw;
      preview.anim.speed = 0;
      animateRig(preview, dt);
      if (Math.random() < 0.004 && !preview.anim.action) startAction(preview, 'wave');
      const aspect = camera.aspect;
      camera.position.set(-0.75 * Math.min(1.6, aspect / 1.4), 1.25, -5.55);
      camera.lookAt(-0.75 * Math.min(1.6, aspect / 1.4) - 0.62, 1.0, -8.4);
      fill.position.set(0.6, 2.2, -6.6);
      fill.intensity = 7;
      for (const a of menuActors) a.root.visible = false;
    } else {
      if (preview) preview.root.visible = false;
      fill.intensity = 0;
      for (const a of menuActors) { a.root.visible = true; animateRig(a, dt); }
      const a = 0.25 + Math.sin(menuT * 0.06) * 0.35;
      camera.position.set(Math.sin(a) * 19, 4.2 + Math.sin(menuT * 0.1) * 0.4, -18 + Math.cos(a) * 19);
      camera.lookAt(Math.sin(a) * 6 - 5.5, 2.2, -16);
    }
  }
  if (!game.running) setAmbience(world.timeOfDay || 'sunset', false, curScreen === 'menu');
  renderer.toneMappingExposure = world.exposure;
  renderer.render(scene, camera);
}
function loop(t) {
  const dt = Math.min(0.05, Math.max(0, (t - last) / 1000));
  last = t;
  frame(dt);
  requestAnimationFrame(loop);
}
// keep the host simulation alive (no rendering) while the tab is in the background
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (!hiddenTimer) {
      let prev = performance.now();
      hiddenTimer = setInterval(() => {
        const now = performance.now();
        const dt = Math.min(0.1, (now - prev) / 1000);
        prev = now;
        if (game?.running && game.online) game.update(dt);
      }, 100);
    }
  } else if (hiddenTimer) {
    clearInterval(hiddenTimer);
    hiddenTimer = null;
    last = performance.now();
  }
});

boot().catch((e) => {
  console.error(e);
  progress(100, 'Failed to start: ' + (e && e.message ? e.message : e));
});
