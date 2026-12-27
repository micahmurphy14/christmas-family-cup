import handler from "../handler.js";

export default async function route(req, res) {
  req.query = { ...(req.query || {}), __path: `rooms/${req.query?.code || ""}` };
  return handler(req, res);
}
