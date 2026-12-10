-- A final transaction outcome is applied off chain exactly once; this records when it was.
alter table tx_intents add column if not exists effect_applied_at timestamptz;
update tx_intents set effect_applied_at = coalesce(updated_at, now())
  where effect_applied_at is null and status in ('CONFIRMED', 'REVERTED', 'REPLACED', 'ORPHANED');
create index if not exists tx_intents_effect_pending on tx_intents (signer)
  where effect_applied_at is null and status in ('CONFIRMED', 'REVERTED');

-- Retention is now enforced. Recordings that existed before enforcement get at least seven more days from today.
update media set retention_at = greatest(retention_at, now() + interval '7 days') where status <> 'DELETED';
create index if not exists media_retention_due on media (retention_at) where status <> 'DELETED';

-- Jobs a worker may still work on, and the outbox lanes, are looked up on every pass.
create index if not exists outbox_due_kind on outbox (kind, due_at) where done_at is null;
