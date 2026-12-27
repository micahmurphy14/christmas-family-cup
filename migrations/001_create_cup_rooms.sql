create table if not exists cup_rooms (
  code text primary key,
  room jsonb not null,
  updated_at timestamptz not null default now()
);
