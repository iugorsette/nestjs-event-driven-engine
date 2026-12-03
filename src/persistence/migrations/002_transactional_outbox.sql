create table if not exists event_outbox (
  event_id uuid primary key,
  source_event_id text not null unique references processed_events(event_id),
  event jsonb not null,
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  claim_token uuid,
  published_at timestamptz
);

create index if not exists event_outbox_pending_idx
  on event_outbox (next_attempt_at, event_id) where published_at is null;
