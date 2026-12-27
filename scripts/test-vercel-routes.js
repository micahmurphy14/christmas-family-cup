import handler, { requestPath } from "../api/handler.js";
import stateRoute from "../api/rooms/[code]/state.js";
import joinRoute from "../api/rooms/[code]/join.js";
import hostRoute from "../api/rooms/[code]/host.js";
import playerRoute from "../api/rooms/[code]/player.js";

function mock(route, method, url, body, query = {}) {
  return new Promise(async (resolve, reject) => {
    const req = {
      method,
      url,
      query,
      body,
      headers: {
        host: "christmas-family-cup-apps-grok-lt0jtsd88.vercel.app",
        origin: "https://christmas-family-cup.apps.grok.bot",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "christmas-family-cup-apps-grok-lt0jtsd88.vercel.app",
      },
    };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        resolve({ status: this.statusCode, payload, path: requestPath(req) });
      },
    };
    try {
      await route(req, res);
    } catch (error) {
      reject(error);
    }
  });
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const health = await mock(handler, "GET", "/api/index?__path=health", null, { __path: "health" });
assert(health.status === 200 && health.payload.ok && health.payload.port, "rewritten /api/health failed");

const info = await mock(handler, "GET", "/api/index?__path=network-info", null, { __path: "network-info" });
assert(info.status === 200, "rewritten /api/network-info failed");
assert(
  info.payload.publicOrigin === "https://christmas-family-cup.apps.grok.bot",
  `publicOrigin was ${info.payload.publicOrigin}`,
);

const created = await mock(handler, "POST", "/api/index?__path=rooms", {}, { __path: "rooms" });
assert(created.status === 200 && created.payload.code && created.payload.hostToken, "create room failed");
const code = created.payload.code;
const hostToken = created.payload.hostToken;

const nestedState = await mock(
  handler,
  "GET",
  `/api/index?__path=rooms/${code}/state&role=host&token=${hostToken}`,
  null,
  { __path: `rooms/${code}/state`, role: "host", token: hostToken },
);
assert(nestedState.status === 200 && nestedState.payload.state?.code === code, "rewritten nested state failed");

const joined = await mock(joinRoute, "POST", `/api/rooms/${code}/join`, { name: "RouteKid" }, { code });
assert(joined.status === 200 && joined.payload.player?.token, "explicit join route failed");
const playerToken = joined.payload.player.token;

const explicitState = await mock(
  stateRoute,
  "GET",
  `/api/rooms/${code}/state?role=player&token=${playerToken}`,
  null,
  { code, role: "player", token: playerToken },
);
assert(explicitState.status === 200 && explicitState.payload.state?.you?.name === "RouteKid", "explicit state route failed");

const started = await mock(
  hostRoute,
  "POST",
  `/api/rooms/${code}/host`,
  { hostToken, action: "startGame", payload: {} },
  { code },
);
assert(started.status === 200 && String(started.payload.state?.phase || "").startsWith("trivia"), "explicit host route failed");

const answered = await mock(
  playerRoute,
  "POST",
  `/api/rooms/${code}/player`,
  { token: playerToken, action: "answerTrivia", payload: { choiceIndex: 0 } },
  { code },
);
assert(answered.status === 200 && answered.payload.state?.trivia?.myLocked, "explicit player route failed");

console.log("vercel routing checks passed", { code });
