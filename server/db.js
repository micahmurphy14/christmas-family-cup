import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
const cache = globalThis;
const LOCK_ID = 7272742;

function buildingNow() {
  return process.env.npm_lifecycle_event === "build" || process.env.NEXT_PHASE === "phase-production-build";
}

async function getPool() {
  cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 });
  return cache.dbPool;
}

async function getLocal() {
  if (published && !buildingNow()) {
    throw new Error("DATABASE_URL is not set: declare the database in cursor-app.json and publish again");
  }
  cache.dbLocal ??= startLocal().catch((error) => {
    cache.dbLocal = undefined;
    throw error;
  });
  return cache.dbLocal;
}

export async function sql(text, params = []) {
  if (databaseUrl !== "") {
    return (await (await getPool()).query(text, params)).rows;
  }
  return (await (await getLocal()).query(text, params)).rows;
}

async function withLocalLock(fn) {
  const db = await getLocal();
  const run = async () => {
    await db.exec("BEGIN");
    try {
      await db.query("SELECT pg_advisory_xact_lock($1)", [LOCK_ID]);
      const query = async (text, params = []) => (await db.query(text, params)).rows;
      const result = await fn(query);
      await db.exec("COMMIT");
      return result;
    } catch (error) {
      await db.exec("ROLLBACK").catch(() => undefined);
      throw error;
    }
  };
  const next = (cache.dbQueue || Promise.resolve()).then(run, run);
  cache.dbQueue = next.catch(() => undefined);
  return next;
}

export async function withLock(fn) {
  if (databaseUrl === "") return withLocalLock(fn);
  const client = await (await getPool()).connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_ID]);
    const query = async (text, params = []) => (await client.query(text, params)).rows;
    const result = await fn(query);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function startLocal() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite(process.env.NODE_ENV === "production" ? undefined : ".pglite");
  try {
    await db.exec("create table if not exists schema_migrations (name text primary key)");
    const done = new Set(
      (await db.query("select name from schema_migrations")).rows.map((row) => row.name),
    );
    const files = (await readdir("migrations").catch(() => [])).filter((file) => file.endsWith(".sql")).sort();
    for (const file of files.filter((name) => !done.has(name))) {
      const migration = await readFile(`migrations/${file}`, "utf8");
      await db.transaction(async (tx) => {
        await tx.exec(migration);
        await tx.query("insert into schema_migrations (name) values ($1)", [file]);
      });
    }
    await db.exec(`create table if not exists cup_rooms (
      code text primary key,
      room jsonb not null,
      updated_at timestamptz not null default now()
    )`);
    return db;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}
