/**
 * RUNE DUEL 온라인 서버 — HTTP(정적 파일) + Socket.IO(실시간 통신)
 *
 *   npm start            →  http://localhost:3000
 *   PORT=8080 npm start  →  포트 변경
 *
 * 방(Room) 관리와 소켓 이벤트 연결만 담당하고, 실제 전투 판정은 match.js 가 합니다.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { Server } = require('socket.io');

const { Match } = require('./match');
const { NET } = require('./config');
const spells = require('./data/spells.json');

const PORT = Number(process.env.PORT) || 3000;
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const clock = () => performance.now();

// ───────────────────────── 정적 파일 서버 ─────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon',
};
const httpServer = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  const rel = url === '/' ? '/index.html' : url;
  const file = path.normalize(path.join(CLIENT_DIR, rel));
  if (!file.startsWith(CLIENT_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
});

const io = new Server(httpServer, { cors: { origin: true }, pingInterval: 5000, pingTimeout: 8000 });

// ───────────────────────── 방 관리 ─────────────────────────
/** @type {Map<string, Room>} */
const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => {
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0];
    if (!rooms.has(c)) return c;
  }
};
const cleanName = (n, fallback) => {
  const s = String(n ?? '').replace(/[\u0000-\u001f<>&"'`]/g, '').trim().slice(0, 12);
  return s || fallback;
};

class Room {
  constructor(code, isPublic) {
    this.code = code;
    this.isPublic = isPublic;
    this.players = [];       // { id, name }
    this.match = null;
    this.rematch = new Set();
    this.startTimer = null;
  }
  info() {
    return {
      code: this.code,
      state: this.match ? (this.match.state === 'matchEnd' ? 'ended' : 'playing') : 'waiting',
      players: this.players.map((p) => ({ id: p.id, name: p.name })),
    };
  }
  broadcastInfo() { io.to(this.code).emit('room:update', this.info()); }

  startMatch() {
    if (this.players.length !== 2) return;
    this.rematch.clear();
    this.match = new Match({
      players: this.players.map((p) => ({ id: p.id, name: p.name })),
      spells, clock,
      emitTo: (pid, ev, data) => io.to(pid).emit(ev, data),
      emitAll: (ev, data) => io.to(this.code).emit(ev, data),
    });
    this.broadcastInfo();
    io.to(this.code).emit('match:init', { players: this.players.map((p) => ({ id: p.id, name: p.name })), t: clock() });
    this.match.start();
  }

  scheduleStart(delay = 800) {
    clearTimeout(this.startTimer);
    this.startTimer = setTimeout(() => this.startMatch(), delay);
  }

  remove(id) {
    const idx = this.players.findIndex((p) => p.id === id);
    if (idx < 0) return;
    clearTimeout(this.startTimer);
    if (this.match) this.match.forfeit(id);
    this.players.splice(idx, 1);
    this.match = null;
    this.rematch.clear();
    this.broadcastInfo();
    if (this.players.length === 0) rooms.delete(this.code);
  }
}

function joinRoom(socket, room, name) {
  const player = { id: socket.id, name };
  room.players.push(player);
  socket.join(room.code);
  socket.data.room = room.code;
  socket.data.name = name;
  room.broadcastInfo();
  if (room.players.length === 2) room.scheduleStart();
  return room.info();
}

function leaveCurrentRoom(socket) {
  const code = socket.data.room;
  if (!code) return;
  const room = rooms.get(code);
  socket.leave(code);
  socket.data.room = null;
  if (room) room.remove(socket.id);
}

io.on('connection', (socket) => {
  socket.data.room = null;
  const budget = { key: 0, mv: 0, at: Date.now() };
  const allow = (kind, limit) => { // 초당 이벤트 수 제한 (과도한 전송 차단)
    const now = Date.now();
    if (now - budget.at >= 1000) { budget.key = 0; budget.mv = 0; budget.at = now; }
    return ++budget[kind] <= limit;
  };

  socket.on('sync', (t0, ack) => { if (typeof ack === 'function') ack({ t0, ts: clock() }); });

  socket.on('room:create', (data, ack) => {
    if (typeof ack !== 'function') return;
    leaveCurrentRoom(socket);
    const room = new Room(newCode(), !!(data && data.public));
    rooms.set(room.code, room);
    const info = joinRoom(socket, room, cleanName(data && data.name, '마법사1'));
    ack({ ok: true, you: socket.id, room: info });
  });

  socket.on('room:join', (data, ack) => {
    if (typeof ack !== 'function') return;
    const code = String((data && data.code) || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: '존재하지 않는 방 코드입니다.' });
    if (room.players.length >= 2) return ack({ ok: false, error: '이미 두 명이 있는 방입니다.' });
    leaveCurrentRoom(socket);
    const info = joinRoom(socket, room, cleanName(data && data.name, '마법사2'));
    ack({ ok: true, you: socket.id, room: info });
  });

  socket.on('room:quick', (data, ack) => {
    if (typeof ack !== 'function') return;
    leaveCurrentRoom(socket);
    let room = [...rooms.values()].find((r) => r.isPublic && r.players.length === 1 && !r.match);
    const waiting = !!room;
    if (!room) { room = new Room(newCode(), true); rooms.set(room.code, room); }
    const info = joinRoom(socket, room, cleanName(data && data.name, waiting ? '마법사2' : '마법사1'));
    ack({ ok: true, you: socket.id, room: info });
  });

  socket.on('room:leave', () => leaveCurrentRoom(socket));

  socket.on('mv', (mv) => {
    if (!mv || typeof mv !== 'object' || !allow('mv', 90)) return;
    const room = rooms.get(socket.data.room);
    room?.match?.onMove(socket.id, mv);
  });

  socket.on('key', (data) => {
    if (!data || typeof data.k !== 'string' || !allow('key', 40)) return;
    const room = rooms.get(socket.data.room);
    room?.match?.onKey(socket.id, data.k, data.aim);
  });

  socket.on('rematch', () => {
    const room = rooms.get(socket.data.room);
    if (!room || !room.match || room.match.state !== 'matchEnd' || room.players.length !== 2) return;
    room.rematch.add(socket.id);
    io.to(room.code).emit('rematch:update', { ready: [...room.rematch] });
    if (room.rematch.size === 2) room.startMatch();
  });

  socket.on('disconnect', () => leaveCurrentRoom(socket));
});

// 서버 시뮬레이션 루프
setInterval(() => {
  for (const room of rooms.values()) if (room.match) room.match.tick();
}, 1000 / NET.tickHz);

if (require.main === module) {
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`RUNE DUEL online server  →  http://localhost:${PORT}`);
  });
}

module.exports = { httpServer, io, rooms };
