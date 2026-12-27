import { handleApi } from "../server/httpApi.js";

function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

export function requestPath(req) {
  const queryPath = first(req.query?.__path) || first(req.query?.path);
  if (queryPath) {
    const trimmed = String(queryPath).replace(/^\/+/, "").replace(/\/+$/, "");
    return trimmed ? `/api/${trimmed}` : "/api";
  }

  const raw = req.url || "/";
  const url = new URL(raw, "http://localhost");
  if (url.pathname.startsWith("/api/") && url.pathname !== "/api/index" && url.pathname !== "/api/handler") {
    return url.pathname.replace(/\/+$/, "") || url.pathname;
  }

  const invoked = String(req.headers?.["x-invoke-path"] || req.headers?.["x-matched-path"] || "");
  if (invoked.startsWith("/api/") && invoked !== "/api/index") {
    return invoked.split("?")[0].replace(/\/+$/, "");
  }

  return url.pathname;
}

export function requestQuery(req) {
  const raw = req.url || "/";
  const url = new URL(raw, "http://localhost");
  const query = Object.fromEntries(url.searchParams.entries());
  for (const [key, value] of Object.entries(req.query || {})) {
    if (key === "path" || key === "__path") continue;
    query[key] = first(value);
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
