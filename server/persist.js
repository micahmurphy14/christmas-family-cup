import { sql } from "./db.js";

export async function loadRooms() {
  try {
    const rows = await sql("select room from cup_rooms");
    return rows
      .map((row) => (typeof row.room === "string" ? JSON.parse(row.room) : row.room))
      .filter((room) => room && typeof room === "object");
  } catch (error) {
    console.error("Failed to load rooms", error.message);
    return [];
  }
}

let saveTimer = null;
let pendingRooms = null;
let saveChain = Promise.resolve();

async function writeRooms(rooms) {
  const snapshot = Array.isArray(rooms) ? rooms : [];
  const codes = snapshot.map((room) => String(room.code || "").toUpperCase()).filter(Boolean);
  for (const room of snapshot) {
    const code = String(room.code || "").toUpperCase();
    if (!code) continue;
    await sql(
      `insert into cup_rooms (code, room, updated_at)
       values ($1, $2::jsonb, now())
       on conflict (code) do update set room = excluded.room, updated_at = now()`,
      [code, JSON.stringify(room)],
    );
  }
  if (codes.length === 0) {
    await sql("delete from cup_rooms");
    return;
  }
  await sql("delete from cup_rooms where not (code = any($1::text[]))", [codes]);
}

function enqueueSave(rooms) {
  saveChain = saveChain.then(() => writeRooms(rooms)).catch((error) => {
    console.error("Failed to persist rooms", error.message);
  });
  return saveChain;
}

export function saveRoomsSoon(rooms) {
  pendingRooms = rooms;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const snapshot = pendingRooms;
    pendingRooms = null;
    enqueueSave(snapshot);
  }, 150);
}

export async function saveRoomsNow(rooms) {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  pendingRooms = null;
  await enqueueSave(rooms);
}
