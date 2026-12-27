function firstHeader(value) {
  return String(value || "").split(",")[0].trim();
}

export function hostnameOf(hostHeader) {
  const raw = firstHeader(hostHeader).toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end === -1 ? raw.slice(1) : raw.slice(1, end);
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(raw) || /^[a-z0-9.-]+:\d+$/.test(raw)) {
    return raw.replace(/:\d+$/, "");
  }
  return raw;
}

export function isPrivateHostname(hostname) {
  const host = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0") return true;
  if (host.endsWith(".localhost") || host.endsWith(".local")) return true;

  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }

  if (host.includes(":")) {
    if (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  }
  return false;
}

export function requestPublicOrigin(req) {
  const forwardedProto = firstHeader(req.headers["x-forwarded-proto"]);
  const proto = forwardedProto || (req.secure ? "https" : req.protocol) || "http";
  const host = firstHeader(req.headers["x-forwarded-host"]) || firstHeader(req.headers.host);
  if (!host) return null;
  const safeProto = proto === "https" ? "https" : "http";
  return `${safeProto}://${host}`.replace(/\/$/, "");
}

export function isHostedRequest(req, env = process.env) {
  if (String(env.NODE_ENV || "") === "production") return true;
  if (String(env.CURSOR_APP_ID || "").trim()) return true;
  const host = hostnameOf(firstHeader(req.headers["x-forwarded-host"]) || firstHeader(req.headers.host));
  return Boolean(host) && !isPrivateHostname(host);
}

export function hostedNetworkInfo(req, env = process.env) {
  const hosted = isHostedRequest(req, env);
  return {
    hosted,
    publicOrigin: hosted ? requestPublicOrigin(req) : null,
  };
}
