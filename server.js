const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 10_000 });
const rooms = new Map();

app.get("/", (_req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/health", (_req, res) => res.json({ ok: true, rooms: rooms.size }));

io.on("connection", (socket) => {
  socket.on("room:join", ({ room } = {}) => {
    room = typeof room === "string" ? room.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 24) : "";
    if (!room) return socket.emit("room:error", { message: "올바르지 않은 방 코드입니다." });
    let members = rooms.get(room);
    if (!members) rooms.set(room, members = new Map());
    if (members.size >= 2) return socket.emit("room:full");
    const slot = members.size;
    members.set(socket.id, { state: null, slot });
    socket.data.room = room;
    socket.join(room);
    socket.emit("room:joined", { room, slot, count: members.size, players: [...members].map(([id, p]) => ({ id, state: p.state, slot: p.slot })) });
    socket.to(room).emit("room:count", { count: members.size });
  });

  socket.on("player:state", (raw) => {
    const room = socket.data.room;
    if (!room || !rooms.has(room)) return;
    const player = rooms.get(room).get(socket.id);
    if (!player || !raw || !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return;
    const state = {
      x: Math.max(0, Math.min(5000, raw.x)),
      y: Math.max(0, Math.min(1500, raw.y)),
      facing: raw.facing < 0 ? -1 : 1,
      anim: typeof raw.anim === "string" && raw.anim.startsWith("wiz-") ? raw.anim.slice(0, 24) : "wiz-idle"
    };
    player.state = state;
    socket.to(room).volatile.emit("player:state", { id: socket.id, state });
  });

  socket.on("disconnect", () => {
    const room = socket.data.room;
    if (!room || !rooms.has(room)) return;
    const members = rooms.get(room);
    members.delete(socket.id);
    socket.to(room).emit("player:left", { id: socket.id });
    socket.to(room).emit("room:count", { count: members.size });
    if (members.size === 0) rooms.delete(room);
  });
});

const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", () => console.log(`RUNE DUEL online server listening on ${port}`));
