import handler from "../../handler.js";

export default async function route(req, res) {
  req.query = { ...(req.query || {}), __path: `rooms/${req.query?.code || ""}/state` };
  return handler(req, res);
}
