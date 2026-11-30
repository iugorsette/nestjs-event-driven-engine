create table if not exists processed_events (
  event_id text primary key,
  fingerprint text not null check (length(fingerprint) = 64),
  event_type text not null,
  processed_at timestamptz not null default now()
);

create table if not exists order_projection (
  order_id text primary key,
  event_id text not null unique references processed_events(event_id),
  total_cents bigint not null check (total_cents between 0 and 9007199254740991),
  occurred_at timestamptz not null
);
