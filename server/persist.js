import { sql } from "./db.js";

async function ensureTable(query) {
  await query(`create table if not exists cup_rooms (
    code text primary key,
    room jsonb not null,
    updated_at timestamptz not null default now()
  )`);
}

export async function loadRooms(query) {
  await ensureTable(query);
  const rows = await query("select room from cup_rooms");
  return rows
    .map((row) => (typeof row.room === "string" ? JSON.parse(row.room) : row.room))
    .filter((room) => room && typeof room === "object");
}

export async function saveRooms(rooms, query) {
  await ensureTable(query);
  const snapshot = Array.isArray(rooms) ? rooms : [];
  const codes = snapshot.map((room) => String(room.code || "").toUpperCase()).filter(Boolean);
  for (const room of snapshot) {
    const code = String(room.code || "").toUpperCase();
    if (!code) continue;
    await query(
      `insert into cup_rooms (code, room, updated_at)
       values ($1, $2::jsonb, now())
       on conflict (code) do update set room = excluded.room, updated_at = now()`,
      [code, JSON.stringify(room)],
    );
  }
  if (codes.length === 0) {
    await query("delete from cup_rooms");
    return;
  }
  await query("delete from cup_rooms where not (code = any($1::text[]))", [codes]);
}

export async function loadRoomsCompat() {
  return loadRooms(sql);
}

export function saveRoomsSoon(rooms) {
  saveRooms(rooms, sql).catch((error) => {
    console.error("Failed to persist rooms", error.message);
  });
}

export async function saveRoomsNow(rooms) {
  await saveRooms(rooms, sql);
}

export { loadRoomsCompat as loadRoomsLegacy };

