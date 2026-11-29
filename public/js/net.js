// Multiplayer transport.
//  - If the page is served by the bundled Node server (server.js), use its WebSocket relay.
//  - Otherwise (static hosting such as GitHub Pages) use a free public MQTT broker as a relay.
// Both expose the same interface used by game.js:
//   id, hostId, code, peers(.size), isHost, onMsg(from, d), onEvent(type, payload),
//   quick(), create(code, isPublic), join(code), relay(to, d), leave()

const MAX_PLAYERS = 6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randCode = (n = 6) => Array.from({ length: n }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const randId = () => Math.random().toString(36).slice(2, 10);

const params = new URLSearchParams(location.search);
const BROKERS = params.get('broker')
  ? [{ url: params.get('broker') }]
  : [
    { url: 'wss://broker.hivemq.com:8884/mqtt' },
    { url: 'wss://broker.emqx.io:8084/mqtt' },
    { url: 'wss://public.cloud.shiftr.io', user: 'public', pass: 'public' },
  ];
const PREFIX = 'houseofintruders/v1';

/** Pick and connect the right backend. */
export async function createNet() {
  const forceMqtt = params.get('mp') === 'mqtt' || params.has('broker');
  if (!forceMqtt) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 2000);
      const r = await fetch('health', { signal: ctl.signal, cache: 'no-store' });
      clearTimeout(t);
      const j = r.ok ? await r.json().catch(() => null) : null;
      if (j && j.ok) {
        const n = new WsNet();
        await n.connect();
        return n;
      }
    } catch { /* not our server */ }
  }
  const n = new MqttNet();
  await n.connect();
  return n;
}

// =====================================================================
// Backend 1: bundled Node server (server.js)
export class WsNet {
  constructor() {
    this.ws = null; this.id = null; this.hostId = null; this.code = null; this._public = false;
    this.peers = new Set(); this.onMsg = null; this.onEvent = null; this.connected = false; this._pending = null;
  }
  connect(timeout = 7000) {
    if (this.ws && this.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let done = false;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const base = location.pathname.replace(/[^/]*$/, '');
      let ws;
      try { ws = new WebSocket(`${proto}//${location.host}${base}ws`); } catch { reject(new Error('Could not reach the game server.')); return; }
      this.ws = ws;
      const timer = setTimeout(() => { if (done) return; done = true; try { ws.close(); } catch { /* */ } reject(new Error('Connection timed out.')); }, timeout);
      ws.onopen = () => { if (done) return; done = true; clearTimeout(timer); this.connected = true; resolve(); };
      ws.onerror = () => { if (done) return; done = true; clearTimeout(timer); reject(new Error('Could not connect to the game server.')); };
      ws.onclose = () => {
        const was = this.connected;
        this.connected = false; this.id = null;
        if (this._pending) { this._pending.reject(new Error('Disconnected from server.')); this._pending = null; }
        if (was && this.onEvent) this.onEvent('disconnect', {});
      };
      ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } this.handle(m); };
    });
  }
  handle(m) {
    switch (m.t) {
      case 'joined':
        this.id = m.id; this.hostId = m.hostId; this.code = m.code; this._public = m.public;
        this.peers = new Set(m.peers);
        if (this._pending) { this._pending.resolve(m); this._pending = null; }
        break;
      case 'error':
        if (this._pending) { this._pending.reject(new Error(m.msg)); this._pending = null; } else this.onEvent?.('error', m);
        break;
      case 'peerJoin': this.peers.add(m.id); this.onEvent?.('peerJoin', m); break;
      case 'peerLeave': this.peers.delete(m.id); this.onEvent?.('peerLeave', m); break;
      case 'hostChange': this.hostId = m.hostId; this.onEvent?.('hostChange', m); break;
      case 'msg': this.onMsg?.(m.from, m.d); break;
      default: break;
    }
  }
  request(obj) {
    return new Promise((resolve, reject) => {
      if (!this.connected) { reject(new Error('Not connected.')); return; }
      if (this._pending) this._pending.reject(new Error('Cancelled'));
      this._pending = { resolve, reject };
      this.send(obj);
      setTimeout(() => { if (this._pending && this._pending.resolve === resolve) { this._pending = null; reject(new Error('The server did not respond.')); } }, 7000);
    });
  }
  create(code, isPublic) { return this.request({ t: 'create', code, public: isPublic }); }
  join(code) { return this.request({ t: 'join', code }); }
  quick() { return this.request({ t: 'quick' }); }
  send(obj) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj)); }
  relay(to, d) { this.send({ t: 'relay', to, d }); }
  leave() { this.send({ t: 'leave' }); this.peers.clear(); this.code = null; }
  get isHost() { return this.id !== null && this.id === this.hostId; }
}

// =====================================================================
// Minimal MQTT 3.1.1 client over WebSocket (QoS 0 only)
const enc = new TextEncoder();
const dec = new TextDecoder();
function encLen(n) {
  const out = [];
  do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; out.push(b); } while (n > 0);
  return out;
}
function mqStr(s) {
  const b = enc.encode(s);
  const out = new Uint8Array(b.length + 2);
  out[0] = b.length >> 8; out[1] = b.length & 255; out.set(b, 2);
  return out;
}
function concat(parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function packet(first, ...body) {
  const b = concat(body.map((x) => (x instanceof Uint8Array ? x : new Uint8Array(x))));
  return concat([new Uint8Array([first, ...encLen(b.length)]), b]);
}

class Mqtt {
  constructor(broker) { this.broker = broker; this.ws = null; this.buf = new Uint8Array(0); this.pid = 1; this.onmessage = null; this.onclose = null; this.open = false; }
  connect(clientId, will, timeout = 6000) {
    return new Promise((resolve, reject) => {
      let done = false;
      const fail = (msg) => { if (done) return; done = true; clearTimeout(timer); try { this.ws?.close(); } catch { /* */ } reject(new Error(msg)); };
      const timer = setTimeout(() => fail('timeout'), timeout);
      try { this.ws = new WebSocket(this.broker.url, ['mqtt']); } catch { fail('bad url'); return; }
      this.ws.binaryType = 'arraybuffer';
      this.ws.onopen = () => {
        let flags = 0x02; // clean session
        const payload = [mqStr(clientId)];
        if (will) { flags |= 0x04; payload.push(mqStr(will.topic), mqStr(will.message)); }
        if (this.broker.user) { flags |= 0x80; payload.push(mqStr(this.broker.user)); }
        if (this.broker.pass) { flags |= 0x40; payload.push(mqStr(this.broker.pass)); }
        this.ws.send(packet(0x10, mqStr('MQTT'), [4, flags, 0, 30], ...payload));
      };
      this.ws.onerror = () => fail('error');
      this.ws.onclose = () => {
        if (!done) { fail('closed'); return; }
        const was = this.open;
        this.open = false;
        clearInterval(this.pingTimer);
        if (was) this.onclose?.();
      };
      this.ws.onmessage = (ev) => {
        const chunk = new Uint8Array(ev.data);
        this.buf = this.buf.length ? concat([this.buf, chunk]) : chunk;
        for (;;) {
          if (this.buf.length < 2) break;
          let mult = 1, len = 0, i = 1, b;
          do { if (i >= this.buf.length) return; b = this.buf[i++]; len += (b & 127) * mult; mult *= 128; } while (b & 128);
          if (this.buf.length < i + len) break;
          const type = this.buf[0];
          const body = this.buf.subarray(i, i + len);
          this.buf = this.buf.slice(i + len);
          if ((type >> 4) === 2) { // CONNACK
            if (body[1] === 0) {
              done = true; clearTimeout(timer); this.open = true;
              this.pingTimer = setInterval(() => this.raw(new Uint8Array([0xc0, 0])), 20000);
              resolve();
            } else fail('refused ' + body[1]);
          } else if ((type >> 4) === 3) { // PUBLISH
            const qos = (type >> 1) & 3;
            const tl = (body[0] << 8) | body[1];
            const topic = dec.decode(body.subarray(2, 2 + tl));
            const start = 2 + tl + (qos ? 2 : 0);
            this.onmessage?.(topic, dec.decode(body.subarray(start)));
          }
        }
      };
    });
  }
  raw(bytes) { if (this.ws && this.ws.readyState === 1) this.ws.send(bytes); }
  nextPid() { this.pid = (this.pid % 65000) + 1; return [this.pid >> 8, this.pid & 255]; }
  subscribe(topic) { this.raw(packet(0x82, this.nextPid(), mqStr(topic), [0])); }
  unsubscribe(topic) { this.raw(packet(0xa2, this.nextPid(), mqStr(topic))); }
  publish(topic, str) { this.raw(packet(0x30, mqStr(topic), enc.encode(str))); }
  close() { this.open = false; clearInterval(this.pingTimer); this.raw(new Uint8Array([0xe0, 0])); try { this.ws?.close(); } catch { /* */ } }
}

// =====================================================================
// Backend 2: rooms on top of a public MQTT broker (no game server needed)
export class MqttNet {
  constructor() {
    this.id = randId();
    this.hostId = null; this.code = null; this._public = false;
    this.peers = new Map(); // id -> { ts, last }
    this.onMsg = null; this.onEvent = null;
    this.mq = null; this.room = null; this.myTs = 0;
    this.lobby = null;
    this.timer = null;
  }
  get isHost() { return this.id !== null && this.id === this.hostId; }
  get connected() { return !!this.mq?.open; }

  async connect() {
    if (this.connected) return;
    let lastErr = null;
    for (const b of BROKERS) {
      const mq = new Mqtt(b);
      try {
        await mq.connect('hoi_' + this.id + '_' + randId().slice(0, 4), { topic: `${PREFIX}/bye`, message: this.id });
        this.mq = mq;
        this.broker = b;
        mq.onmessage = (t, s) => this.onRaw(t, s);
        mq.onclose = () => this.onDrop();
        return;
      } catch (e) { lastErr = e; }
    }
    throw new Error('Could not reach the multiplayer service' + (lastErr ? ` (${lastErr.message})` : '') + '.');
  }

  topics(code) {
    return { p: `${PREFIX}/r/${code}/p`, a: `${PREFIX}/r/${code}/a`, t: `${PREFIX}/r/${code}/t/${this.id}` };
  }
  pub(topic, obj) { this.mq?.publish(topic, JSON.stringify(obj)); }

  onRaw(topic, s) {
    if (topic === `${PREFIX}/bye`) {
      if (this.room) this.removePeer(String(s).replace(/"/g, '').trim());
      return;
    }
    let m;
    try { m = JSON.parse(s); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (topic === `${PREFIX}/lobby`) {
      if (this.lobby && typeof m.c === 'string') this.lobby.set(m.c, { c: m.c, n: m.n | 0, t: Date.now() });
      return;
    }
    const room = this.room;
    if (!room) return;
    const T = this.topics(room.code);
    if (topic === T.p) this.onPresence(m);
    else if ((topic === T.a || topic === T.t) && m.f && m.f !== this.id) {
      if (!room.settled) return;
      const p = this.peers.get(m.f);
      if (p) p.last = Date.now();
      this.onMsg?.(m.f, m.d);
    }
  }

  onPresence(m) {
    const room = this.room;
    if (!m.id || m.id === this.id) return;
    const now = Date.now();
    if (m.k === 'ping' || m.k === 'join') {
      if (room.settled) this.pub(this.topics(room.code).p, { k: 'here', id: this.id, ts: this.myTs, pub: room.pub });
    }
    if (m.k === 'leave') { this.removePeer(m.id); return; }
    if (m.k === 'ping') return;
    // join / here / hb
    const ts = Number(m.ts) || 0;
    if (!ts) return;
    const known = this.peers.get(m.id);
    if (known) { known.last = now; known.ts = ts; }
    else {
      this.peers.set(m.id, { ts, last: now });
      if (typeof m.pub === 'boolean' && !room.settled) room.pub = m.pub;
      if (room.settled) this.onEvent?.('peerJoin', { id: m.id });
    }
    if (room.settled) this.recomputeHost();
  }

  removePeer(id) {
    if (!this.peers.delete(id)) return;
    if (this.room?.settled) {
      this.onEvent?.('peerLeave', { id });
      this.recomputeHost();
    }
  }

  recomputeHost() {
    const all = [[this.id, this.myTs], ...[...this.peers].map(([id, p]) => [id, p.ts])];
    all.sort((a, b) => (a[1] - b[1]) || (a[0] < b[0] ? -1 : 1));
    const h = all[0][0];
    if (h !== this.hostId) {
      const first = this.hostId === null;
      this.hostId = h;
      if (!first) this.onEvent?.('hostChange', { hostId: h });
    }
  }

  enterRoom(code, pub) {
    this.room = { code, pub, settled: false };
    this.peers = new Map();
    this.hostId = null;
    const T = this.topics(code);
    this.mq.subscribe(T.p);
    return T;
  }
  settle() {
    const room = this.room;
    const T = this.topics(room.code);
    this.mq.subscribe(T.a);
    this.mq.subscribe(T.t);
    this.mq.subscribe(`${PREFIX}/bye`);
    room.settled = true;
    this.code = room.code;
    this._public = room.pub;
    this.pub(T.p, { k: 'join', id: this.id, ts: this.myTs, pub: room.pub });
    this.recomputeHost();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 2000);
    return { id: this.id, code: room.code, hostId: this.hostId, public: room.pub, peers: [...this.peers.keys()] };
  }
  tick() {
    const room = this.room;
    if (!room || !this.connected) return;
    const T = this.topics(room.code);
    this.pub(T.p, { k: 'hb', id: this.id, ts: this.myTs, pub: room.pub });
    const now = Date.now();
    for (const [id, p] of [...this.peers]) if (now - p.last > 7500) this.removePeer(id);
    if (room.pub && this.isHost) this.pub(`${PREFIX}/lobby`, { c: room.code, n: this.peers.size + 1 });
  }

  /** Ask who is in a room; resolves with the replies collected. */
  async probe(code, ms) {
    this.enterRoom(code, false);
    this.pub(this.topics(code).p, { k: 'ping', id: this.id });
    await sleep(ms);
    return this.peers.size;
  }
  abandon() {
    if (!this.room) return;
    const T = this.topics(this.room.code);
    for (const t of [T.p, T.a, T.t]) this.mq?.unsubscribe(t);
    this.room = null;
    this.peers = new Map();
  }

  async create(code, isPublic, skipCheck = false) {
    await this.connect();
    this.leave();
    code = (code || randCode()).toUpperCase();
    if (!skipCheck) {
      const n = await this.probe(code, 1300);
      if (n > 0) { this.abandon(); throw new Error(`The code "${code}" is already being used by another server. Pick a different code.`); }
    } else this.enterRoom(code, isPublic !== false);
    this.room.pub = isPublic !== false;
    this.peers = new Map();
    this.myTs = Date.now();
    return this.settle();
  }

  async join(code) {
    await this.connect();
    this.leave();
    code = String(code || '').toUpperCase();
    const n = await this.probe(code, 1400);
    if (n === 0) { this.abandon(); throw new Error(`No server found with code "${code}".`); }
    if (n >= MAX_PLAYERS) { this.abandon(); throw new Error('That server is full (6/6).'); }
    let max = 0;
    for (const p of this.peers.values()) max = Math.max(max, p.ts);
    this.myTs = max + 1 + Math.floor(Math.random() * 50);
    return this.settle();
  }

  /** Put the player in a public server automatically (or start a new one). */
  async quick() {
    await this.connect();
    this.leave();
    this.lobby = new Map();
    const LT = `${PREFIX}/lobby`;
    this.mq.subscribe(LT);
    await sleep(2300 + Math.random() * 800);
    this.mq.unsubscribe(LT);
    const rooms = [...this.lobby.values()].filter((r) => Date.now() - r.t < 6000 && r.n < MAX_PLAYERS).sort((a, b) => b.n - a.n);
    this.lobby = null;
    for (const r of rooms.slice(0, 3)) {
      try { return await this.join(r.c); } catch { /* try the next one */ }
    }
    return this.create('', true, true);
  }

  relay(to, d) {
    const room = this.room;
    if (!room || !room.settled) return;
    const msg = { f: this.id, d };
    if (to === 'all') this.pub(this.topics(room.code).a, msg);
    else {
      const target = to === 'host' ? this.hostId : String(to);
      if (!target || target === this.id) return;
      this.pub(`${PREFIX}/r/${room.code}/t/${target}`, msg);
    }
  }

  leave() {
    clearInterval(this.timer);
    this.timer = null;
    if (this.room) {
      if (this.room.settled) this.pub(this.topics(this.room.code).p, { k: 'leave', id: this.id });
      this.mq?.unsubscribe(`${PREFIX}/bye`);
      this.abandon();
    }
    this.code = null;
    this.hostId = null;
  }

  async onDrop() {
    const room = this.room;
    if (!room || !room.settled) return;
    const droppedAt = Date.now();
    for (const wait of [800, 2000, 4000]) {
      await sleep(wait);
      if (this.room !== room) return;
      try {
        const mq = new Mqtt(this.broker);
        await mq.connect('hoi_' + this.id + '_' + randId().slice(0, 4), { topic: `${PREFIX}/bye`, message: this.id });
        this.mq = mq;
        mq.onmessage = (t, s) => this.onRaw(t, s);
        mq.onclose = () => this.onDrop();
        const T = this.topics(room.code);
        for (const t of [T.p, T.a, T.t, `${PREFIX}/bye`]) mq.subscribe(t);
        if (Date.now() - droppedAt > 5000) {
          let max = 0;
          for (const p of this.peers.values()) max = Math.max(max, p.ts);
          if (max >= this.myTs) this.myTs = max + 1;
        }
        this.pub(T.p, { k: 'join', id: this.id, ts: this.myTs, pub: room.pub });
        this.recomputeHost();
        return;
      } catch { /* retry */ }
    }
    this.room = null;
    this.onEvent?.('disconnect', {});
  }
}
