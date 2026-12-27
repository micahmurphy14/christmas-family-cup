import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleApi } from "../server/httpApi.js";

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

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (url.pathname.startsWith("/api/")) {
      const raw = req.method === "GET" || req.method === "HEAD" ? "" : await readBody(req);
      const result = await handleApi({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams.entries()),
        body: raw,
        headers: req.headers,
      });
      send(res, result.status, JSON.stringify(result.body), { "Content-Type": "application/json; charset=utf-8" });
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
