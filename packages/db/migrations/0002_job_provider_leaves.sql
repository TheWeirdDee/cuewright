-- Provider leaves approved in a job's providerRoot, frozen at plan time so later assign proofs
-- are rebuilt from exactly what the owner signed, never from mutable provider rows.
alter table jobs add column if not exists provider_leaves jsonb;

-- One open quote request per segment attempt at a time.
create unique index if not exists quote_requests_one_open on quote_requests (segment_id) where state = 'OPEN';
