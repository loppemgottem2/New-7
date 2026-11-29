// In-game HUD: touch controls (joystick, look, pinch zoom, buttons), hotbar, inventory,
// world-anchored prompts, speech bubbles, labels and toasts.
import { ITEMS } from './items.js';

const $ = (id) => document.getElementById(id);
export const HOTBAR = 5;
export const BAG = 15;

const BAG_SVG = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M9 3a3 3 0 016 0h2a3 3 0 013 3v13a3 3 0 01-3 3H7a3 3 0 01-3-3V6a3 3 0 013-3zm2 0h2a1 1 0 00-2 0zM7 8v3h10V8zm3 1h4v1h-4z"/></svg>';

export class HUD {
  constructor(icons) {
    this.icons = icons;
    this.input = { mx: 0, my: 0, lookX: 0, lookY: 0, zoom: 0, attack: false, attackPressed: false, jump: false };
    this.enabled = false;
    this.onSlot = null; this.onBag = null; this.onPrompt = null; this.onLeave = null;
    this.onInvSwap = null; this.onInvDrop = null; this.onInvUse = null; this.onSettings = null;
    this.joy = { id: null, cx: 0, cy: 0, r: 60 };
    this.looks = new Map();
    this.pinchDist = 0;
    this.keys = new Set();
    this.labelPool = [];
    this.bubbles = new Map();
    this.promptTarget = null;
    this.invPick = null;
    this.bindTouch();
    this.bindButtons();
    this.bindKeys();
    this.buildHotbar();
  }

  // ---------------- controls
  bindTouch() {
    const layer = $('touch');
    const joyEl = $('joy'), knob = $('joy-knob');
    const restJoy = () => {
      joyEl.style.transform = 'translate(0px, 0px)';
      knob.style.transform = 'translate(0px, 0px)';
      joyEl.classList.remove('active');
    };
    this.restJoy = restJoy;
    layer.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      const w = window.innerWidth, h = window.innerHeight;
      if (this.joy.id === null && e.clientX < w * 0.42 && e.clientY > h * 0.3 && e.pointerType !== 'mouse') {
        // floating joystick: move base under the finger
        const rect = joyEl.getBoundingClientRect();
        const baseX = rect.left - (parseFloat(joyEl.dataset.tx) || 0);
        const baseY = rect.top - (parseFloat(joyEl.dataset.ty) || 0);
        const size = rect.width;
        const tx = e.clientX - baseX - size / 2, ty = e.clientY - baseY - size / 2;
        joyEl.dataset.tx = tx; joyEl.dataset.ty = ty;
        joyEl.style.transform = `translate(${tx}px, ${ty}px)`;
        joyEl.classList.add('active');
        this.joy = { id: e.pointerId, cx: e.clientX, cy: e.clientY, r: size * 0.42, t0: performance.now(), ts: e.timeStamp, lx: e.clientX, ly: e.clientY };
      } else {
        this.looks.set(e.pointerId, { x: e.clientX, y: e.clientY, t0: performance.now(), ts: e.timeStamp, sx: e.clientX, sy: e.clientY, moved: 0 });
        this.startPinch();
      }
      try { layer.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    layer.addEventListener('pointermove', (e) => {
      if (!this.enabled) return;
      if (e.pointerId === this.joy.id) {
        this.joy.lx = e.clientX; this.joy.ly = e.clientY;
        const dx = e.clientX - this.joy.cx, dy = e.clientY - this.joy.cy;
        const d = Math.hypot(dx, dy);
        const r = this.joy.r;
        const ux = d > 1e-6 ? dx / d : 0, uy = d > 1e-6 ? dy / d : 0; // direction (unit vector)
        const kd = Math.min(d, r);
        knob.style.transform = `translate(${ux * kd}px, ${uy * kd}px)`;
        const m = Math.min(1, d / r);
        const dead = 0.12;
        const s = m < dead ? 0 : Math.min(1, (m - dead) / (0.92 - dead)); // full strength a bit before the edge
        this.input.mx = ux * s;
        this.input.my = uy * s;
        return;
      }
      const lp = this.looks.get(e.pointerId);
      if (!lp) return;
      if (this.looks.size >= 2) {
        lp.x = e.clientX; lp.y = e.clientY;
        // zoom only for a deliberate two-finger pinch (never while the joystick is held),
        // and only after the fingers have moved apart/together by a clear amount
        if (!this.pinch || this.joy.id !== null) return;
        const nd = this.pinchDistance();
        const total = nd - this.pinch.d0;
        if (!this.pinch.on && Math.abs(total) > 40) { this.pinch.on = true; this.pinchDist = nd; }
        if (this.pinch.on) {
          this.input.zoom += (this.pinchDist - nd) * 0.012;
          this.pinchDist = nd;
        }
        return;
      }
      lp.moved += Math.hypot(e.clientX - lp.x, e.clientY - lp.y);
      this.input.lookX += e.clientX - lp.x;
      this.input.lookY += e.clientY - lp.y;
      lp.x = e.clientX; lp.y = e.clientY;
    });
    const end = (e) => {
      // a quick tap that didn't drag = tap on the world (doors)
      const lp = this.looks.get(e.pointerId);
      // measured with the touch's own timestamps, so a slow frame can't turn a tap into a 'hold'
      const isTap = (q, ts) => e.timeStamp - ts < 450 && Math.hypot(e.clientX - q.x, e.clientY - q.y) < 14;
      if (e.type === 'pointerup') {
        if (lp && lp.moved < 14 && this.looks.size === 1 && isTap({ x: lp.sx, y: lp.sy }, lp.ts)) this.onTap?.(e.clientX, e.clientY);
        else if (e.pointerId === this.joy.id && isTap({ x: this.joy.cx, y: this.joy.cy }, this.joy.ts)) this.onTap?.(e.clientX, e.clientY);
      }
      if (e.pointerId === this.joy.id) {
        this.joy.id = null;
        this.input.mx = 0; this.input.my = 0;
        restJoy();
        delete $('joy').dataset.tx; delete $('joy').dataset.ty;
      }
      if (this.looks.delete(e.pointerId)) { this.pinch = null; if (this.looks.size === 2) this.startPinch(); }
    };
    layer.addEventListener('pointerup', end);
    layer.addEventListener('pointercancel', end);
    layer.addEventListener('lostpointercapture', end);
    // mouse wheel zoom (desktop testing)
    layer.addEventListener('wheel', (e) => { if (this.enabled) this.input.zoom += e.deltaY * 0.004; }, { passive: true });
    layer.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  /** A pinch only counts when both fingers land on the look area at nearly the same time. */
  startPinch() {
    this.pinch = null;
    if (this.looks.size !== 2 || this.joy.id !== null) return;
    const [a, b] = [...this.looks.values()];
    if (Math.abs(a.t0 - b.t0) > 350) return;
    this.pinch = { d0: this.pinchDistance(), on: false };
  }
  pinchDistance() {
    const pts = [...this.looks.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }

  bindButtons() {
    const hold = (el, down, up) => {
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); el.classList.add('down'); down(); try { el.setPointerCapture(e.pointerId); } catch { /* */ } });
      const u = (e) => { el.classList.remove('down'); up?.(); };
      el.addEventListener('pointerup', u);
      el.addEventListener('pointercancel', u);
      el.addEventListener('lostpointercapture', u);
    };
    hold($('btn-attack'), () => { this.input.attack = true; this.input.attackPressed = true; }, () => { this.input.attack = false; });
    hold($('btn-jump'), () => { this.input.jump = true; this.input.jumpHeld = true; }, () => { this.input.jumpHeld = false; });
    hold($('btn-crouch'), () => { this.input.crouchToggle = true; });
    hold($('btn-throw'), () => { this.input.throwPressed = true; });
    $('btn-restart').addEventListener('click', () => this.onRestart?.());
    $('btn-go-menu').addEventListener('click', () => this.onMenu?.());
    const prompt = $('prompt');
    prompt.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (this.promptTarget && this.onPrompt) this.onPrompt(this.promptTarget);
    });
    $('btn-leave').addEventListener('click', () => this.onLeave?.());
    $('btn-settings-ig').addEventListener('click', () => this.onSettings?.());
    $('btn-inv-close').addEventListener('click', () => this.closeInventory());
    $('btn-drop').addEventListener('click', () => { if (this.invPick !== null) { this.onInvDrop?.(this.invPick); this.invPick = null; this.renderInventory(); } });
    $('btn-use').addEventListener('click', () => { if (this.invPick !== null) { this.onInvUse?.(this.invPick); this.invPick = null; this.renderInventory(); } });
  }

  bindKeys() {
    // keyboard + mouse support for testing on desktop
    window.addEventListener('keydown', (e) => {
      if (!this.enabled || e.target.tagName === 'INPUT') return;
      const k = e.key.toLowerCase();
      this.keys.add(k);
      if (k === ' ') { this.input.jump = true; this.input.jumpHeld = true; }
      if (k === 'c' || k === 'control') this.input.crouchToggle = true;
      if (k === 'g' || k === 'q') this.input.throwPressed = true;
      if (k === 'f') { this.input.attack = true; this.input.attackPressed = true; }
      if (k === 'e') { if (this.promptTarget) this.onPrompt?.(this.promptTarget); else this.onKeyDoor?.(); }
      if (k >= '1' && k <= '5') this.onSlot?.(Number(k) - 1);
      if (k === 'b' || k === 'tab') { e.preventDefault(); this.toggleInventory(); }
      this.updateKeys();
    });
    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      this.keys.delete(k);
      if (k === 'f') this.input.attack = false;
      if (k === ' ') this.input.jumpHeld = false;
      this.updateKeys();
    });
  }
  updateKeys() {
    if (this.joy.id !== null) return;
    const k = this.keys;
    let x = 0, y = 0;
    if (k.has('w') || k.has('arrowup')) y -= 1;
    if (k.has('s') || k.has('arrowdown')) y += 1;
    if (k.has('a') || k.has('arrowleft')) x -= 1;
    if (k.has('d') || k.has('arrowright')) x += 1;
    const d = Math.hypot(x, y) || 1;
    this.input.mx = x / d; this.input.my = y / d;
  }

  consumeInput() {
    const i = this.input;
    const out = { ...i };
    i.lookX = 0; i.lookY = 0; i.zoom = 0; i.attackPressed = false; i.jump = false; i.crouchToggle = false; i.throwPressed = false;
    return out;
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) {
      this.input.mx = this.input.my = 0; this.input.attack = false; this.input.jumpHeld = false;
      this.looks.clear(); this.joy.id = null; this.restJoy();
      this.keys.clear();
      this.hidePrompt();
    }
  }

  // ---------------- hotbar + inventory
  buildHotbar() {
    const hb = $('hotbar');
    hb.innerHTML = '';
    this.hotSlots = [];
    for (let i = 0; i < HOTBAR; i++) {
      const b = document.createElement('button');
      b.className = 'slot';
      b.innerHTML = `<span class="key">${i + 1}</span><img alt=""><span class="cnt"></span>`;
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.onSlot?.(i); });
      hb.appendChild(b);
      this.hotSlots.push(b);
    }
    const bag = document.createElement('button');
    bag.className = 'slot bag';
    bag.innerHTML = BAG_SVG;
    bag.setAttribute('aria-label', 'Backpack');
    bag.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.toggleInventory(); });
    hb.appendChild(bag);
    // inventory grids
    const mk = (parent, start, n) => {
      parent.innerHTML = '';
      const arr = [];
      for (let i = 0; i < n; i++) {
        const idx = start + i;
        const b = document.createElement('button');
        b.className = 'slot';
        b.innerHTML = '<img alt=""><span class="cnt"></span>';
        b.addEventListener('click', () => this.invTap(idx));
        parent.appendChild(b);
        arr.push(b);
      }
      return arr;
    };
    this.invHot = mk($('inv-hot'), 0, HOTBAR);
    this.invBag = mk($('inv-bag'), HOTBAR, BAG);
  }

  fillSlot(el, stack) {
    const img = el.querySelector('img');
    const cnt = el.querySelector('.cnt');
    if (stack) {
      const src = this.icons[stack.type] || '';
      if (img.getAttribute('src') !== src) img.setAttribute('src', src);
      img.style.visibility = src ? 'visible' : 'hidden';
      cnt.textContent = stack.count > 1 ? stack.count : '';
      el.title = ITEMS[stack.type]?.name || '';
    } else {
      img.removeAttribute('src');
      img.style.visibility = 'hidden';
      cnt.textContent = '';
      el.title = '';
    }
  }

  renderHotbar(inv, sel) {
    this.inv = inv; this.sel = sel;
    for (let i = 0; i < HOTBAR; i++) {
      this.fillSlot(this.hotSlots[i], inv[i]);
      this.hotSlots[i].classList.toggle('sel', i === sel);
    }
    const held = sel >= 0 ? inv[sel] : null;
    $('held-name').textContent = held ? ITEMS[held.type].name : '';
    if ($('inventory').classList.contains('show')) this.renderInventory();
  }

  renderInventory() {
    const inv = this.inv || [];
    const all = [...this.invHot, ...this.invBag];
    all.forEach((el, i) => {
      this.fillSlot(el, inv[i]);
      el.classList.toggle('pick', i === this.invPick);
      el.classList.toggle('sel', i === this.sel && i < HOTBAR);
    });
    const p = this.invPick !== null ? inv[this.invPick] : null;
    $('inv-sel').textContent = p ? `${ITEMS[p.type].name}${p.count > 1 ? ' x' + p.count : ''} - tap a slot to move` : 'Tap an item, then tap a slot to move it.';
    $('btn-drop').disabled = !p;
    $('btn-use').disabled = !p || !['heal'].includes(ITEMS[p.type].kind);
  }
  invTap(idx) {
    const inv = this.inv || [];
    if (this.invPick === null) {
      if (inv[idx]) this.invPick = idx;
    } else if (this.invPick === idx) {
      this.invPick = null;
    } else {
      this.onInvSwap?.(this.invPick, idx);
      this.invPick = null;
    }
    this.renderInventory();
  }
  toggleInventory() {
    if ($('inventory').classList.contains('show')) this.closeInventory();
    else this.openInventory();
  }
  openInventory() {
    this.invPick = null;
    $('inventory').classList.add('show');
    this.renderInventory();
  }
  closeInventory() { $('inventory').classList.remove('show'); this.invPick = null; }
  get inventoryOpen() { return $('inventory').classList.contains('show'); }

  // ---------------- HUD info
  setHealth(hp) {
    const v = Math.max(0, Math.round(hp));
    if (v === this._hp) return;
    this._hp = v;
    $('hp-fill').style.width = v + '%';
    $('hp-text').textContent = `${v} / 100`;
  }
  setWave(main, sub) {
    if (main !== this._w1) { this._w1 = main; $('wave-text').textContent = main; }
    if (sub !== this._w2) { this._w2 = sub; $('wave-sub').textContent = sub; }
  }
  setServer(code, count, isPublic) {
    const el = $('server-chip');
    if (!code) { el.classList.remove('show'); return; }
    el.classList.add('show');
    el.innerHTML = `${isPublic ? 'Public' : 'Private'} server <b>${code}</b><br>${count} player${count === 1 ? '' : 's'}`;
  }
  setFps(show, v) {
    const el = $('fps');
    el.style.display = show ? 'block' : 'none';
    if (show) el.textContent = v + ' fps';
  }
  hurtFlash(amount) {
    const v = $('vignette');
    v.style.transition = 'none';
    v.style.opacity = Math.min(1, 0.35 + amount / 50);
    requestAnimationFrame(() => { v.style.transition = 'opacity 0.6s'; v.style.opacity = 0; });
  }
  showDead(show, text) {
    $('dead').classList.toggle('show', show);
    if (text) $('dead-text').textContent = text;
  }

  showGameOver(show, text) {
    $('gameover').classList.toggle('show', show);
    if (text !== undefined) $('gameover-text').textContent = text;
  }
  setCrouch(on) { $('btn-crouch').classList.toggle('on', on); }
  showSpectate(show) { $('spec-banner').classList.toggle('show', show); }
  setBanner(text) {
    const el = $('net-banner');
    if (!text) { el.classList.remove('show'); return; }
    el.textContent = text;
    el.classList.add('show');
  }
  /** rows: [{name, st: 'alive'|'down'|'spec'|'lag'}] */
  setRoster(rows) {
    const el = $('roster');
    const key = JSON.stringify(rows);
    if (key === this._roster) return;
    this._roster = key;
    el.innerHTML = '';
    const label = { alive: 'alive', down: 'down', spec: 'spectating', lag: 'no heartbeat' };
    for (const r of rows) {
      const d = document.createElement('div');
      d.className = 'ro ' + r.st;
      const dot = document.createElement('i');
      const nm = document.createElement('span');
      nm.textContent = `${r.name} - ${label[r.st] || r.st}`;
      d.append(dot, nm);
      el.appendChild(d);
    }
  }

  /** Inner-voice subtitle at the bottom of the screen. */
  subtitle(text, dur = 1800) {
    const el = $('subtitle');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(this._subT);
    this._subT = setTimeout(() => el.classList.remove('show'), dur);
  }

  toast(text, cls = '', dur = 2600) {
    const box = $('toasts');
    const t = document.createElement('div');
    t.className = 'toast ' + cls;
    t.textContent = text;
    box.appendChild(t);
    while (box.children.length > 4) box.removeChild(box.firstChild);
    setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 450); }, dur);
  }

  // ---------------- world anchored UI
  showPrompt(target, name, action, size, sx, sy) {
    const el = $('prompt');
    this.promptTarget = target;
    if (this._pk !== name + action + size) {
      this._pk = name + action + size;
      el.className = 'prompt show ' + size;
      el.querySelector('.pname').textContent = name;
      el.querySelector('.pbtn').textContent = action;
    }
    el.style.transform = `translate(${sx | 0}px, ${sy | 0}px) translate(-50%, -50%)`;
  }
  hidePrompt() {
    this.promptTarget = null;
    this._pk = '';
    $('prompt').className = 'prompt';
  }

  /** labels: array of {key, x, y, name, hp(0..1 or null)} in screen px */
  renderLabels(list) {
    const root = $('labels');
    while (this.labelPool.length < list.length) {
      const d = document.createElement('div');
      d.className = 'lbl';
      d.innerHTML = '<div class="nm"></div><div class="bar"><i></i></div>';
      root.appendChild(d);
      this.labelPool.push(d);
    }
    this.labelPool.forEach((d, i) => {
      const l = list[i];
      if (!l) { if (d.style.display !== 'none') d.style.display = 'none'; return; }
      d.style.display = '';
      d.style.transform = `translate(${l.x | 0}px, ${l.y | 0}px) translate(-50%, -100%)`;
      const nm = d.firstChild;
      if (nm.textContent !== l.name) nm.textContent = l.name;
      nm.style.color = l.color || '#fff';
      const bar = d.lastChild;
      if (l.hp === null || l.hp === undefined) bar.style.display = 'none';
      else { bar.style.display = ''; bar.firstChild.style.width = Math.max(0, l.hp * 100) + '%'; }
    });
  }

  bubble(key, text, dur = 3) {
    let b = this.bubbles.get(key);
    if (!b) {
      const el = document.createElement('div');
      el.className = 'bubble';
      $('labels').appendChild(el);
      b = { el, t: 0 };
      this.bubbles.set(key, b);
    }
    b.el.textContent = text;
    b.t = dur;
    b.el.style.display = '';
  }
  /** project: key -> {x,y,visible} | null */
  updateBubbles(dt, project) {
    for (const [key, b] of this.bubbles) {
      b.t -= dt;
      const p = b.t > 0 ? project(key) : null;
      if (!p) {
        if (b.t <= 0) { b.el.remove(); this.bubbles.delete(key); } else b.el.style.display = 'none';
        continue;
      }
      b.el.style.display = '';
      b.el.style.transform = `translate(${p.x | 0}px, ${p.y | 0}px) translate(-50%, -100%)`;
      b.el.style.opacity = Math.min(1, b.t * 2);
    }
  }
  clearWorldUI() {
    for (const b of this.bubbles.values()) b.el.remove();
    this.bubbles.clear();
    this.renderLabels([]);
    this.hidePrompt();
    $('toasts').innerHTML = '';
  }
}
