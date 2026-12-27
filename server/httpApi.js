import { createRoomStore } from "./game.js";
import { networkInfo } from "./network.js";
import { hostedNetworkInfo } from "./origin.js";
import { sql, withLock } from "./db.js";
import { loadRooms, saveRooms } from "./persist.js";

function errorResult(error) {
  const status = error.status || 500;
  return { status, body: { error: error.message || "Server error" } };
}

function viewerFromRequest(store, room, query) {
  const role = String(query.role || "");
  const token = String(query.token || "");
  if (role === "host") {
    store.requireHost(room, token);
    store.markHost(room, true);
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

async function withStore(fn) {
  return withLock(async (query) => {
    const store = createRoomStore();
    store.load(await loadRooms(query));
    store.tick();
    const result = await fn(store);
    await saveRooms(store.persistList(), query);
    return result;
  });
}

function browserOrigin(headers) {
  const origin = String(headers.origin || headers.Origin || "").split(",")[0].trim();
  if (/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin)) return origin.replace(/\/$/, "");
  return null;
}

function parseBody(body) {
  if (!body) return {};
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return {};
    }
  }
  return body;
}

export async function handleApi({ method, path, query = {}, body = {}, headers = {} }) {
  const route = String(path || "").replace(/\/+$/, "") || "/";
  const verb = String(method || "GET").toUpperCase();
  const payload = parseBody(body);

  try {
    if (verb === "GET" && route === "/api/health") {
      let rooms = 0;
      try {
        const rows = await sql("select count(*)::int as n from cup_rooms");
        rooms = Number(rows[0]?.n || 0);
      } catch {
        rooms = 0;
      }
      return { status: 200, body: { ok: true, rooms, port: 443 } };
    }

    if (verb === "GET" && route === "/api/network-info") {
      return {
        status: 200,
        body: {
          ...networkInfo(Number(process.env.PORT) || 3000),
          publicUrl: null,
          tunnelStatus: "disabled",
          tunnelMessage: "Public phone link is off.",
          ...hostedNetworkInfo({
            headers,
            secure: String(headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https",
            protocol: String(headers["x-forwarded-proto"] || "").split(",")[0].trim() || "http",
          }),
          publicOrigin: browserOrigin(headers),
        },
      };
    }

    if (verb === "POST" && route === "/api/rooms") {
      const created = await withStore((store) => {
        const room = store.createRoom();
        return { code: room.code, hostToken: room.hostToken };
      });
      return { status: 200, body: created };
    }

    const roomMatch = route.match(/^\/api\/rooms\/([^/]+)(?:\/(state|join|host|player))?$/);
    if (!roomMatch) {
      return { status: 404, body: { error: "Not found" } };
    }
    const code = decodeURIComponent(roomMatch[1] || "");
    const action = roomMatch[2] || "";

    if (verb === "GET" && action === "state") {
      const state = await withStore((store) => {
        const room = store.requireRoom(code);
        const viewer = viewerFromRequest(store, room, query);
        return store.viewState(room, viewer);
      });
      return { status: 200, body: { state } };
    }

    if (verb === "POST" && action === "join") {
      const joined = await withStore((store) => {
        const { room, player, rejoined } = store.joinRoom(code, payload);
        return {
          rejoined,
          player: { id: player.id, name: player.name, teamId: player.teamId, token: player.token },
          state: store.viewState(room, { role: "player", player }),
        };
      });
      return { status: 200, body: joined };
    }

    if (verb === "POST" && action === "host") {
      const state = await withStore((store) => {
        const room = store.hostAction(code, payload.hostToken, payload.action, payload.payload || {});
        store.markHost(room, true);
        return store.viewState(room, { role: "host" });
      });
      return { status: 200, body: { state } };
    }

    if (verb === "POST" && action === "player") {
      const state = await withStore((store) => {
        const { room, player } = store.playerAction(code, payload.token, payload.action, payload.payload || {});
        store.markPlayerSeen(room, player);
        return store.viewState(room, { role: "player", player });
      });
      return { status: 200, body: { state } };
    }

    return { status: 404, body: { error: "Not found" } };
  } catch (error) {
    if ((error.status || 500) >= 500) console.error(error);
    return errorResult(error);
  }
}

export function sendApiResult(res, result) {
  res.status(result.status).json(result.body);
}
