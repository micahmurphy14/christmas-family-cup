import { spawn } from "node:child_process";
import fs from "node:fs";

const TUNNEL_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

const state = {
  status: "disabled",
  publicUrl: null,
  message: "Public phone link is off.",
};

let child = null;
let stopping = false;
let pendingUrl = null;
let registered = false;

export function parseTunnelUrl(text) {
  const match = String(text || "").match(TUNNEL_URL);
  return match ? match[0].replace(/\/$/, "") : null;
}

export function tunnelDisabled(env = process.env) {
  if (String(env.DISABLE_TUNNEL || "") === "1") return true;
  if (String(env.NODE_ENV || "") === "production") return true;
  if (String(env.PORT || "").trim() !== "") return true;
  if (String(env.CURSOR_APP_ID || "").trim() !== "") return true;
  return false;
}

export function tunnelInfo() {
  return {
    publicUrl: state.publicUrl,
    tunnelStatus: state.status,
    tunnelMessage: state.message,
  };
}

function setState(next) {
  state.status = next.status;
  if ("publicUrl" in next) state.publicUrl = next.publicUrl;
  state.message = next.message;
}

function markReady() {
  if (!pendingUrl || !registered || state.publicUrl === pendingUrl) return;
  setState({
    status: "ready",
    publicUrl: pendingUrl,
    message: "Public HTTPS Ready",
  });
  console.log(`Public phone link: ${pendingUrl}`);
}

function watchOutput(chunk) {
  const text = String(chunk || "");
  if (text.trim()) console.log(text.trim());
  const url = parseTunnelUrl(text);
  if (url) pendingUrl = url;
  if (/Registered tunnel connection/i.test(text)) registered = true;
  markReady();
}

export async function startTunnel(port) {
  if (tunnelDisabled()) {
    setState({
      status: "disabled",
      publicUrl: null,
      message: "Public phone link is off.",
    });
    return tunnelInfo();
  }

  stopping = false;
  pendingUrl = null;
  registered = false;
  setState({
    status: "starting",
    publicUrl: null,
    message: "Starting public phone link...",
  });

  try {
    const { bin, install } = await import("cloudflared");
    if (!fs.existsSync(bin)) {
      await install(bin, {});
    }
    if (!fs.existsSync(bin)) {
      throw new Error("cloudflared binary is missing");
    }

    child = spawn(bin, ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate", "--protocol", "http2"], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    child.stdout.on("data", watchOutput);
    child.stderr.on("data", watchOutput);
    child.on("error", (error) => {
      if (stopping) return;
      console.error("Public phone link failed to start.", error.message);
      setState({
        status: "failed",
        publicUrl: null,
        message: "Public phone link unavailable. Using home Wi-Fi.",
      });
    });
    child.on("exit", (code) => {
      child = null;
      if (stopping) return;
      if (state.status === "ready") {
        setState({
          status: "failed",
          publicUrl: null,
          message: "Public phone link unavailable. Using home Wi-Fi.",
        });
        console.error(`Public phone link stopped with code ${code}.`);
        return;
      }
      setState({
        status: "failed",
        publicUrl: null,
        message: "Public phone link unavailable. Using home Wi-Fi.",
      });
      console.error(`Public phone link did not start. cloudflared exited with code ${code}.`);
    });
  } catch (error) {
    console.error("Public phone link unavailable.", error.message);
    setState({
      status: "failed",
      publicUrl: null,
      message: "Public phone link unavailable. Using home Wi-Fi.",
    });
  }

  return tunnelInfo();
}

export function stopTunnel() {
  stopping = true;
  if (!child) return;
  const running = child;
  child = null;
  try {
    running.kill("SIGTERM");
  } catch {
    /* already stopped */
  }
  setTimeout(() => {
    try {
      if (!running.killed) running.kill("SIGKILL");
    } catch {
      /* already stopped */
    }
  }, 1500).unref();
}
