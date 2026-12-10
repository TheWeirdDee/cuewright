-- When each background service last did a full pass, so readiness reports what is really running.
create table if not exists service_heartbeats (
  name text primary key,
  seen_at timestamptz not null default now()
);
