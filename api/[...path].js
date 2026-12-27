import { handleApi } from "../server/httpApi.js";

function requestPath(req) {
  const raw = req.url || "/";
  const url = new URL(raw, "http://localhost");
  if (url.pathname.startsWith("/api/")) return url.pathname;
  const parts = req.query?.path;
  if (Array.isArray(parts)) return `/api/${parts.join("/")}`;
  if (typeof parts === "string" && parts) return `/api/${parts}`;
  return url.pathname;
}

function requestQuery(req) {
  const raw = req.url || "/";
  const url = new URL(raw, "http://localhost");
  const query = Object.fromEntries(url.searchParams.entries());
  for (const [key, value] of Object.entries(req.query || {})) {
    if (key === "path") continue;
    query[key] = Array.isArray(value) ? value[0] : value;
  }
  return query;
}

export default async function handler(req, res) {
  const result = await handleApi({
    method: req.method,
    path: requestPath(req),
    query: requestQuery(req),
    body: req.body,
    headers: req.headers || {},
  });
  res.status(result.status).json(result.body);
}
