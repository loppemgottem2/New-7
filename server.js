'use strict';
// House of Intruders - static file server + multiplayer relay server.
// Rooms ("servers") are identified by a unique code. One player in each room is the
// host: their client simulates the intruders and the house; everyone else sends
// requests to the host and receives the world state from it. If the host leaves,
// the server promotes another player and the game carries on.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const VENDOR = {}; // three.js is vendored in public/vendor
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

const MAX_PLAYERS = 6;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_RE = /^[A-Z0-9]{4,8}$/;

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400); res.end('Bad request'); return;
  }
  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';
  let file = VENDOR[urlPath];
  if (!file) {
    file = path.join(PUBLIC, path.normalize(urlPath));
    if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); res.end('Forbidden'); return; }
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
});

/** @type {Map<string, {code:string, public:boolean, clients:Map<string, any>, hostId:string|null}>} */
const rooms = new Map();
let nextId = 1;

function genCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 6; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  } while (rooms.has(code));
  return code;
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function joinRoom(ws, room) {
  room.clients.set(ws.id, ws);
  ws.room = room;
  if (!room.hostId || !room.clients.has(room.hostId)) room.hostId = ws.id;
  send(ws, {
    t: 'joined',
    id: ws.id,
    code: room.code,
    hostId: room.hostId,
    public: room.public,
    peers: [...room.clients.keys()].filter((id) => id !== ws.id),
  });
  for (const [id, c] of room.clients) if (id !== ws.id) send(c, { t: 'peerJoin', id: ws.id });
}

function leaveRoom(ws) {
  const room = ws.room;
  if (!room) return;
  room.clients.delete(ws.id);
  ws.room = null;
  if (room.clients.size === 0) { rooms.delete(room.code); return; }
  for (const c of room.clients.values()) send(c, { t: 'peerLeave', id: ws.id });
  if (room.hostId === ws.id) {
    room.hostId = room.clients.keys().next().value;
    for (const c of room.clients.values()) send(c, { t: 'hostChange', hostId: room.hostId });
  }
}

function createRoom(code, isPublic) {
  const room = { code, public: !!isPublic, clients: new Map(), hostId: null };
  rooms.set(code, room);
  return room;
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });

wss.on('connection', (ws) => {
  ws.id = String(nextId++);
  ws.room = null;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;

    switch (m.t) {
      case 'create': {
        leaveRoom(ws);
        let code = typeof m.code === 'string' ? m.code.trim().toUpperCase() : '';
        if (code) {
          if (!CODE_RE.test(code)) { send(ws, { t: 'error', msg: 'Server codes must be 4-8 letters or numbers.' }); return; }
          if (rooms.has(code)) { send(ws, { t: 'error', msg: `The code "${code}" is already being used by another server. Pick a different code.` }); return; }
        } else {
          code = genCode();
        }
        joinRoom(ws, createRoom(code, m.public !== false));
        break;
      }
      case 'join': {
        const code = typeof m.code === 'string' ? m.code.trim().toUpperCase() : '';
        const room = rooms.get(code);
        if (!room) { send(ws, { t: 'error', msg: `No server found with code "${code}".` }); return; }
        if (room === ws.room) return;
        if (room.clients.size >= MAX_PLAYERS) { send(ws, { t: 'error', msg: 'That server is full (6/6).' }); return; }
        leaveRoom(ws);
        joinRoom(ws, room);
        break;
      }
      case 'quick': {
        leaveRoom(ws);
        const open = [...rooms.values()].filter((r) => r.public && r.clients.size < MAX_PLAYERS && r.clients.size > 0);
        if (open.length) {
          open.sort((a, b) => b.clients.size - a.clients.size);
          const best = open.filter((r) => r.clients.size === open[0].clients.size);
          joinRoom(ws, best[Math.floor(Math.random() * best.length)]);
        } else {
          joinRoom(ws, createRoom(genCode(), true));
        }
        break;
      }
      case 'relay': {
        const room = ws.room;
        if (!room || m.d === undefined) return;
        const out = JSON.stringify({ t: 'msg', from: ws.id, d: m.d });
        if (m.to === 'all') {
          for (const [id, c] of room.clients) if (id !== ws.id && c.readyState === 1) c.send(out);
        } else {
          const targetId = m.to === 'host' ? room.hostId : String(m.to);
          if (targetId === ws.id) return;
          const c = room.clients.get(targetId);
          if (c && c.readyState === 1) c.send(out);
        }
        break;
      }
      case 'leave':
        leaveRoom(ws);
        send(ws, { t: 'left' });
        break;
      case 'ping':
        send(ws, { t: 'pong', ts: m.ts });
        break;
    }
  });

  ws.on('close', () => leaveRoom(ws));
  ws.on('error', () => leaveRoom(ws));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { leaveRoom(ws); ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch { /* ignore */ }
  }
}, 15000);
wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log(`House of Intruders running at http://localhost:${PORT}`);
});
