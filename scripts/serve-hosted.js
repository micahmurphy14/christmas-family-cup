import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import handler from "../api/handler.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".mp3": "audio/mpeg",
  ".json": "application/json; charset=utf-8",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath);
  const data = fs.readFileSync(filePath);
  send(res, 200, data, { "Content-Type": TYPES[ext] || "application/octet-stream" });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function vercelApiRewrite(pathname) {
  if (!pathname.startsWith("/api/")) return null;
  const rest = pathname.slice("/api/".length).replace(/\/+$/, "");
  if (!rest || rest === "index") return { pathname: "/api/index", search: "" };
  return { pathname: "/api/index", search: `__path=${encodeURIComponent(rest)}` };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const rewritten = vercelApiRewrite(url.pathname);
    if (rewritten) {
      const raw = req.method === "GET" || req.method === "HEAD" ? "" : await readBody(req);
      const search = new URLSearchParams(url.searchParams);
      if (rewritten.search) {
        const extra = new URLSearchParams(rewritten.search);
        for (const [key, value] of extra.entries()) search.set(key, value);
      }
      const fakeReq = {
        method: req.method,
        url: `${rewritten.pathname}?${search.toString()}`,
        query: Object.fromEntries(search.entries()),
        body: raw,
        headers: req.headers,
      };
      const fakeRes = {
        statusCode: 200,
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(payload) {
          send(res, this.statusCode, JSON.stringify(payload), {
            "Content-Type": "application/json; charset=utf-8",
          });
        },
      };
      await handler(fakeReq, fakeRes);
      return;
    }

    const relative = decodeURIComponent(url.pathname);
    const candidates = [];
    if (relative === "/" || relative === "/play" || relative === "/host" || relative === "/remote") {
      candidates.push(path.join(DIST, "index.html"));
    } else {
      candidates.push(path.join(DIST, relative));
      candidates.push(path.join(DIST, relative, "index.html"));
    }
    for (const candidate of candidates) {
      if (candidate.startsWith(DIST) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        sendFile(res, candidate);
        return;
      }
    }
    sendFile(res, path.join(DIST, "index.html"));
  } catch (error) {
    console.error(error);
    send(res, 500, "Server error");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Christmas Family Cup hosted server on http://127.0.0.1:${PORT}`);
});
