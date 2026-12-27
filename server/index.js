import express from "express";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createRoomStore } from "./game.js";
import { networkInfo } from "./network.js";
import { hostedNetworkInfo } from "./origin.js";
import { loadRoomsCompat as loadRooms, saveRoomsNow, saveRoomsSoon } from "./persist.js";
import { startTunnel, stopTunnel, tunnelDisabled, tunnelInfo } from "./tunnel.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
let listenPort = Number(process.env.PORT) || 3000;

const store = createRoomStore();
store.load(await loadRooms());

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));

function sendError(res, error) {
  const status = error.status || 500;
  if (status >= 500) console.error(error);
  res.status(status).json({ error: error.message || "Server error" });
}

function persist() {
  saveRoomsSoon(store.persistList());
}

function viewerFromRequest(room, req) {
  const role = String(req.query.role || "");
  const token = String(req.query.token || "");
  if (role === "host") {
    store.requireHost(room, token);
    return { role: "host" };
  }
  if (token) {
    const player = store.findPlayerByToken(room, token);
    if (!player) {
      const error = new Error("Player session not found");
      error.status = 401;
      throw error;
    }
    store.markPlayerSeen(room, player);
    return { role: "player", player };
  }
  const error = new Error("Join the room to see the game");
  error.status = 401;
  throw error;
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, rooms: store.rooms.size, port: listenPort });
});

app.get("/api/network-info", (req, res) => {
  res.json({ ...networkInfo(listenPort), ...tunnelInfo(), ...hostedNetworkInfo(req) });
});

app.post("/api/rooms", (_req, res) => {
  try {
    const room = store.createRoom();
    persist();
    res.json({ code: room.code, hostToken: room.hostToken });
  } catch (error) {
    sendError(res, error);
  }
});

app.get("/api/rooms/:code/state", (req, res) => {
  try {
    const room = store.requireRoom(req.params.code);
    const viewer = viewerFromRequest(room, req);
    res.json({ state: store.viewState(room, viewer) });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/rooms/:code/join", (req, res) => {
  try {
    const { room, player, rejoined } = store.joinRoom(req.params.code, req.body || {});
    persist();
    broadcast(room);
    res.json({
      rejoined,
      player: { id: player.id, name: player.name, teamId: player.teamId, token: player.token },
      state: store.viewState(room, { role: "player", player }),
    });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/rooms/:code/host", (req, res) => {
  try {
    const { hostToken, action, payload } = req.body || {};
    const room = store.hostAction(req.params.code, hostToken, action, payload || {});
    persist();
    broadcast(room);
    res.json({ state: store.viewState(room, { role: "host" }) });
  } catch (error) {
    sendError(res, error);
  }
});

app.post("/api/rooms/:code/player", (req, res) => {
  try {
    const { token, action, payload } = req.body || {};
    const { room, player } = store.playerAction(req.params.code, token, action, payload || {});
    persist();
    broadcast(room);
    res.json({ state: store.viewState(room, { role: "player", player }) });
  } catch (error) {
    sendError(res, error);
  }
});

const distExists = fs.existsSync(DIST);
if (distExists) {
  app.use(express.static(DIST, { index: false, maxAge: "1h" }));
}

app.get(["/", "/host", "/play", "/remote"], (_req, res) => {
  const indexPath = path.join(DIST, "index.html");
  if (!fs.existsSync(indexPath)) {
    res.status(503).send("Christmas Family Cup is building. Run npm run build, then npm start.");
    return;
  }
  res.sendFile(indexPath);
});

app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const indexPath = path.join(DIST, "index.html");
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
    return;
  }
  res.status(404).send("Not found");
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

function safeSend(socket, message) {
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(message));
  }
}

function broadcast(room) {
  for (const client of room.clients) {
    try {
      const viewer =
        client.role === "host"
          ? { role: "host" }
          : client.playerId
            ? { role: "player", player: room.players.find((item) => item.id === client.playerId) }
            : { role: "guest" };
      if (client.role === "player" && !viewer.player) continue;
      safeSend(client.socket, { type: "state", state: store.viewState(room, viewer) });
    } catch (error) {
      console.error("Broadcast failed", error.message);
    }
  }
}

wss.on("connection", (socket) => {
  const client = { socket, role: "guest", roomCode: null, playerId: null, hostToken: null };
  socket.isAlive = true;
  socket.on("pong", () => {
    socket.isAlive = true;
  });

  socket.on("message", (raw) => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      safeSend(socket, { type: "error", error: "Bad message" });
      return;
    }
    try {
      if (message.type === "ping") {
        socket.isAlive = true;
        if (client.roomCode && client.playerId) {
          const room = store.getRoom(client.roomCode);
          const player = room?.players.find((item) => item.id === client.playerId);
          if (room && player) store.markPlayerSeen(room, player);
        }
        safeSend(socket, { type: "pong", serverNow: Date.now() });
        return;
      }

      if (message.type === "hello") {
        const room = store.requireRoom(message.room);
        if (client.roomCode) {
          const previous = store.getRoom(client.roomCode);
          previous?.clients.delete(client);
        }
        client.roomCode = room.code;
        room.clients.add(client);
        if (message.role === "host") {
          store.requireHost(room, message.token);
          client.role = "host";
          client.hostToken = message.token;
          store.markHost(room, true);
          safeSend(socket, { type: "state", state: store.viewState(room, { role: "host" }) });
          return;
        }
        const player = store.findPlayerByToken(room, message.token);
        if (!player) {
          const error = new Error("Player session not found");
          error.status = 401;
          throw error;
        }
        client.role = "player";
        client.playerId = player.id;
        store.markPlayerSeen(room, player);
        safeSend(socket, { type: "state", state: store.viewState(room, { role: "player", player }) });
        return;
      }

      if (message.type === "host") {
        const room = store.hostAction(message.room, message.token, message.action, message.payload || {});
        persist();
        broadcast(room);
        return;
      }

      if (message.type === "player") {
        const { room } = store.playerAction(message.room, message.token, message.action, message.payload || {});
        persist();
        broadcast(room);
      }
    } catch (error) {
      safeSend(socket, { type: "error", error: error.message || "Action failed" });
    }
  });

  socket.on("close", () => {
    if (!client.roomCode) return;
    const room = store.getRoom(client.roomCode);
    if (!room) return;
    room.clients.delete(client);
    if (client.role === "host") {
      const stillHost = [...room.clients].some((item) => item.role === "host");
      if (!stillHost) store.markHost(room, false);
    }
    if (client.role === "player" && client.playerId) {
      const stillHere = [...room.clients].some(
        (item) => item.role === "player" && item.playerId === client.playerId
      );
      const player = room.players.find((item) => item.id === client.playerId);
      if (player && !stillHere) player.connected = false;
    }
  });
});

setInterval(() => {
  const changed = store.tick();
  if (!changed) return;
  persist();
  for (const room of store.rooms.values()) broadcast(room);
}, 250);

setInterval(() => {
  for (const socket of wss.clients) {
    if (socket.isAlive === false) {
      socket.terminate();
      continue;
    }
    socket.isAlive = false;
    socket.ping();
  }
}, 10000);

function shutdown() {
  stopTunnel();
  saveRoomsNow(store.persistList()).finally(() => {
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", () => {
  stopTunnel();
});

function portFree(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.unref();
    tester.once("error", () => resolve(false));
    tester.listen(port, "0.0.0.0", () => {
      tester.close(() => resolve(true));
    });
  });
}

async function choosePort() {
  if (process.env.PORT) {
    const port = Number(process.env.PORT);
    if (!Number.isInteger(port) || port <= 0) {
      throw new Error("PORT must be a positive number");
    }
    return port;
  }
  for (const port of [3000, 3001, 3002]) {
    if (await portFree(port)) return port;
  }
  const error = new Error("Ports 3000, 3001, and 3002 are all busy");
  throw error;
}

function listenOn(port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ port, host, ipv6Only: false });
  });
}

function canConnect(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    socket.setTimeout(700);
    const finish = (ok) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

try {
  listenPort = await choosePort();
  await listenOn(listenPort, "0.0.0.0");
  if (!(await canConnect(listenPort, "127.0.0.1"))) {
    console.error("The server started, but 127.0.0.1 did not accept a connection.");
  }
  const info = networkInfo(listenPort);
  console.log(`Christmas Family Cup listening on http://127.0.0.1:${listenPort}`);
  if (info.preferredAddress) {
    console.log(`Phone join address: http://${info.preferredAddress}:${listenPort}`);
  }
  if (!tunnelDisabled()) {
    startTunnel(listenPort).catch((error) => {
      console.error("Public phone link unavailable.", error.message);
    });
  }
} catch (error) {
  console.error(error.message || error);
  process.exit(1);
}
