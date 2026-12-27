const once = process.argv.includes("--once");
const startPort = Number(process.env.PORT) || 3000;
const ports = [startPort, startPort + 1, startPort + 2];
const timeoutMs = once ? 0 : 60000;
const started = Date.now();

async function check(port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 800);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) return false;
    const data = await response.json();
    return Boolean(data && data.ok && data.port);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function findPort() {
  for (const port of ports) {
    if (await check(port)) return port;
  }
  return 0;
}

let port = await findPort();
while (!port && Date.now() - started < timeoutMs) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  port = await findPort();
}

if (!port) {
  if (!once) {
    process.stderr.write("The game server did not answer /api/health with HTTP 200.\n");
  }
  process.exit(1);
}

process.stdout.write(`${port}\n`);
