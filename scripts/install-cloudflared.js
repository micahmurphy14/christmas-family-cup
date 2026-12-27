if (
  process.env.NODE_ENV === "production" ||
  process.env.DISABLE_TUNNEL === "1" ||
  process.env.SKIP_CLOUDFLARED === "1" ||
  process.env.CURSOR_APP_ID
) {
  console.log("Skipping the local phone link helper for hosted installs.");
  process.exit(0);
}

try {
  const { bin, install } = await import("cloudflared");
  await install(bin, {});
  console.log("Phone link helper is ready.");
} catch (error) {
  console.error("Phone link helper could not download yet.", error.message);
  console.error("The game can still start, and it will try the public phone link again.");
}
