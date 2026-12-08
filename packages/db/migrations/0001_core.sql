-- Cuewright core schema. Money is numeric(78,0) atomic tUSD8 units; addresses are lower-case hex.
create extension if not exists pgcrypto;

create domain atomic as numeric(78, 0) check (value >= 0);
create domain evm_address as text check (value ~ '^0x[0-9a-f]{40}$');
create domain bytes32 as text check (value ~ '^0x[0-9a-f]{64}$');

-- ------------------------------------------------------------------ identity
create table users (
  id uuid primary key default gen_random_uuid(),
  wallet_address evm_address not null,
  chain_id integer not null,
  kind text not null default 'wallet' check (kind in ('wallet', 'demo')),
  status text not null default 'active' check (status in ('active', 'deleted')),
  created_at timestamptz not null default now(),
  unique (chain_id, wallet_address)
);

create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  retention_days integer not null default 7 check (retention_days between 1 and 90),
  default_providers uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1
);

create table memberships (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('OWNER', 'EDITOR', 'VIEWER')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create table auth_challenges (
  id uuid primary key default gen_random_uuid(),
  nonce text not null unique,
  address evm_address not null,
  chain_id integer not null,
  domain text not null,
  uri text not null,
  message text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index on auth_challenges (expires_at);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references users(id) on delete cascade,
  csrf_token text not null,
  expires_at timestamptz not null,
  idle_expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------------ providers
create table providers (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  display_name text not null,
  operator_note text not null,
  owner_wallet evm_address not null unique,
  payout_wallet evm_address not null,
  quote_signer evm_address not null,
  result_signer evm_address not null,
  terms_hash bytes32 not null,
  terms_text text not null,
  capability_json jsonb not null,
  price_atomic_per_min atomic not null,
  min_atomic atomic not null,
  languages text[] not null,
  model_id text not null,
  model_revision text not null,
  capacity integer not null default 2 check (capacity between 1 and 16),
  registry_tx text,
  registry_block bigint,
  identity_registry evm_address,
  identity_id numeric(78, 0),
  identity_tx text,
  identity_status text not null default 'unregistered'
    check (identity_status in ('unregistered', 'registry_confirmed', 'identity_linked')),
  active boolean not null default true,
  paused boolean not null default false,
  last_heartbeat_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1
);

create table provider_instances (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references providers(id) on delete cascade,
  worker_id text not null,
  model_digest text not null,
  hardware text not null,
  software_version text not null,
  capacity integer not null,
  status text not null default 'online' check (status in ('online', 'offline', 'stalled')),
  last_seen_at timestamptz not null default now(),
  last_error text,
  stall_requested_at timestamptz,
  unique (provider_id, worker_id)
);

create table api_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references workspaces(id) on delete cascade,
  provider_id uuid references providers(id) on delete cascade,
  service text check (service in ('verifier', 'ops')),
  name text not null,
  prefix text not null,
  token_hash text not null unique,
  scopes text[] not null,
  expires_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (num_nonnulls(workspace_id, provider_id, service) = 1)
);

-- ------------------------------------------------------------------ media
create table media (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  owner_user_id uuid not null references users(id),
  file_name text not null,
  object_key text not null,
  sha256 text not null,
  size_bytes bigint not null check (size_bytes > 0),
  mime text,
  codec text,
  duration_ms integer,
  sample_rate integer,
  audio_track integer,
  waveform_key text,
  source_id text,
  source_url text,
  source_license text,
  source_attribution text,
  rights_ack_at timestamptz not null,
  status text not null default 'VERIFYING'
    check (status in ('UPLOADING', 'VERIFYING', 'READY', 'REJECTED', 'DELETED')),
  reject_reason text,
  retention_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on media (workspace_id, created_at desc);

-- ------------------------------------------------------------------ jobs
create table jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  owner_user_id uuid not null references users(id),
  media_id uuid not null references media(id),
  demo_session_id uuid,
  title text not null,
  language text not null default 'en',
  quality_profile text not null default 'standard' check (quality_profile in ('standard', 'reviewed')),
  chain_id integer not null,
  settlement_address evm_address not null,
  chain_job_id bytes32 not null,
  owner_wallet evm_address not null,
  agent_wallet evm_address not null,
  verifier_wallet evm_address not null,
  account_mode text not null default 'eoa' check (account_mode in ('eoa', 'scoped-relay', 'erc4337')),
  funding_mode text check (funding_mode in ('gasless', 'permit', 'wallet')),
  cap_atomic atomic not null,
  max_segment_atomic atomic not null,
  max_attempts integer not null default 4,
  assignment_ttl_sec integer not null default 90,
  deadline_at timestamptz not null,
  session_expiry_at timestamptz not null,
  manifest_root bytes32,
  provider_root bytes32,
  policy_hash bytes32 not null,
  policy_json jsonb not null,
  provider_ids uuid[] not null,
  funding_nonce bytes32 not null unique,
  mandate_json jsonb,
  mandate_digest bytes32,
  plan_version integer not null default 1,
  status text not null default 'DRAFT' check (status in (
    'DRAFT', 'QUOTING', 'QUOTED', 'SIGNING', 'FUNDING_PENDING', 'FUNDED', 'ACTIVE', 'PAUSED',
    'REVIEW_REQUIRED', 'COMPLETE', 'CANCELLED', 'EXPIRED')),
  pause_reason text,
  close_reason text,
  stall_scenario jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  unique (chain_id, settlement_address, chain_job_id)
);
create index on jobs (workspace_id, created_at desc);
create index on jobs (status) where status in ('FUNDED', 'ACTIVE', 'PAUSED', 'REVIEW_REQUIRED');

create table segments (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  idx integer not null check (idx >= 0),
  core_start_sample bigint not null,
  core_end_sample bigint not null,
  context_start_sample bigint not null,
  context_end_sample bigint not null,
  duration_ms integer not null check (duration_ms > 0),
  clip_key text not null,
  clip_sha256 bytes32 not null,
  salt bytes32 not null,
  audio_commitment bytes32 not null,
  segment_id bytes32 not null,
  max_atomic atomic not null,
  state text not null default 'UNASSIGNED' check (state in (
    'UNASSIGNED', 'ASSIGN_PENDING', 'ASSIGNED', 'PROCESSING', 'DELIVERED', 'VALIDATING', 'REVIEW_REQUIRED',
    'REJECTED', 'RETRY_WAIT', 'ACCEPTANCE_READY', 'SETTLEMENT_PENDING', 'SETTLED', 'CANCELLED', 'UNRESOLVED')),
  active_nonce bigint not null default 0,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  unique (job_id, idx),
  unique (job_id, segment_id),
  check (core_end_sample > core_start_sample),
  check (context_start_sample <= core_start_sample and context_end_sample >= core_end_sample)
);

create table quote_requests (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  segment_id uuid not null references segments(id) on delete cascade,
  provider_id uuid not null references providers(id),
  attempt_nonce bigint not null,
  amount_atomic atomic not null,
  assignment_deadline bigint not null,
  quote_expiry bigint not null,
  typed_message jsonb not null,
  state text not null default 'OPEN' check (state in ('OPEN', 'SIGNED', 'EXPIRED', 'DECLINED')),
  signature text,
  quote_digest bytes32,
  created_at timestamptz not null default now(),
  signed_at timestamptz,
  unique (segment_id, attempt_nonce, provider_id)
);
create index on quote_requests (provider_id, state);

create table assignments (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  segment_id uuid not null references segments(id) on delete cascade,
  attempt_nonce bigint not null check (attempt_nonce >= 1),
  provider_id uuid not null references providers(id),
  quote_request_id uuid not null references quote_requests(id),
  worker_instance_id uuid references provider_instances(id),
  quote_digest bytes32 not null,
  amount_atomic atomic not null,
  payout_wallet_snapshot evm_address not null,
  result_signer_snapshot evm_address not null,
  chain_deadline bigint not null,
  lease_id uuid,
  lease_until timestamptz,
  last_heartbeat_at timestamptz,
  state text not null default 'CHAIN_PENDING' check (state in (
    'PROPOSED', 'CHAIN_PENDING', 'ACTIVE', 'CLAIMED', 'DELIVERED', 'RELEASE_PENDING', 'RELEASED', 'EXPIRED',
    'ACCEPTED', 'REJECTED', 'SUPERSEDED', 'FAILED')),
  failure_code text,
  decision_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (segment_id, attempt_nonce)
);
create unique index one_live_assignment_per_segment on assignments (segment_id)
  where state in ('PROPOSED', 'CHAIN_PENDING', 'ACTIVE', 'CLAIMED', 'DELIVERED', 'RELEASE_PENDING');
create index on assignments (provider_id, state);

create table results (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references assignments(id) on delete cascade,
  result_sha256 bytes32 not null,
  result_salt bytes32 not null,
  result_commitment bytes32 not null,
  signature text not null,
  result_valid_until bigint not null,
  object_key text not null,
  model_id text not null,
  model_revision text not null,
  language text not null,
  worker_timings jsonb not null,
  state text not null default 'RECEIVED' check (state in ('RECEIVED', 'VALIDATING', 'ACCEPTED', 'REVIEW', 'REJECTED', 'STALE')),
  received_at timestamptz not null default now(),
  unique (assignment_id)
);

create table late_results (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references assignments(id) on delete cascade,
  attempt_nonce bigint not null,
  reason text not null,
  chain_check text not null,
  received_at timestamptz not null default now()
);

create table validation_runs (
  id uuid primary key default gen_random_uuid(),
  result_id uuid not null references results(id) on delete cascade,
  policy_version text not null,
  validator_id text not null,
  verifier_wallet evm_address,
  structural_errors jsonb not null default '[]',
  metrics jsonb not null default '{}',
  decision text check (decision in ('ACCEPT', 'REVIEW', 'REJECT')),
  reason text,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create table reviews (
  id uuid primary key default gen_random_uuid(),
  result_id uuid not null references results(id) on delete cascade,
  reviewer_user_id uuid not null references users(id),
  decision text not null check (decision in ('APPROVE', 'REJECT')),
  reason text,
  accepted_original_digest bytes32,
  created_at timestamptz not null default now(),
  unique (result_id)
);

create table acceptances (
  id uuid primary key default gen_random_uuid(),
  result_id uuid not null references results(id) on delete cascade,
  typed_message jsonb not null,
  digest bytes32 not null unique,
  signature text not null,
  verifier_wallet evm_address not null,
  status text not null default 'SIGNED' check (status in ('SIGNED', 'SUBMITTED', 'SETTLED', 'VOID')),
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------------ chain
create table tx_intents (
  id uuid primary key default gen_random_uuid(),
  semantic_key text not null unique,
  kind text not null,
  job_id uuid references jobs(id),
  signer evm_address not null,
  to_address evm_address not null,
  calldata text not null,
  payload_hash text not null,
  chain_nonce bigint,
  signed_raw text,
  tx_hash text,
  status text not null default 'INTENT' check (status in (
    'INTENT', 'SIGNED', 'BROADCAST', 'UNKNOWN', 'INCLUDED', 'CONFIRMED', 'REVERTED', 'REPLACED', 'ORPHANED')),
  block_number bigint,
  block_hash text,
  gas_used bigint,
  revert_reason text,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (signer, chain_nonce)
);
create index on tx_intents (status);

create table chain_events (
  id bigserial primary key,
  chain_id integer not null,
  contract evm_address not null,
  block_number bigint not null,
  block_hash text not null,
  tx_hash text not null,
  log_index integer not null,
  event_name text not null,
  args jsonb not null,
  canonical boolean not null default true,
  observed_at timestamptz not null default now(),
  unique (chain_id, tx_hash, log_index, block_hash)
);
create index on chain_events (event_name, (args->>'jobId'));

create table checkpoints (
  name text primary key,
  block_number bigint not null,
  block_hash text not null,
  updated_at timestamptz not null default now()
);

create table chain_jobs (
  chain_job_id bytes32 primary key,
  owner evm_address not null,
  funded atomic not null default 0,
  paid atomic not null default 0,
  reserved atomic not null default 0,
  refunded atomic not null default 0,
  state text not null,
  epoch bigint not null,
  funding_tx text,
  close_tx text,
  close_reason text,
  updated_block bigint not null
);

-- ------------------------------------------------------------------ artifacts
create table artifacts (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  type text not null check (type in ('SRT', 'VTT', 'TXT', 'CSV', 'JSON', 'PARTIAL_SRT', 'PARTIAL_VTT')),
  version integer not null,
  origin text not null check (origin in ('original', 'revision')),
  object_key text not null,
  sha256 text not null,
  source_result_digests text[] not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (job_id, type, version)
);

create table revisions (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  number integer not null,
  base_version integer not null,
  cues jsonb not null,
  status text not null default 'DRAFT' check (status in ('DRAFT', 'PUBLISHED')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  unique (job_id, number)
);

-- ------------------------------------------------------------------ orchestration
create table outbox (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  semantic_key text not null unique,
  payload jsonb not null,
  due_at timestamptz not null default now(),
  locked_until timestamptz,
  attempts integer not null default 0,
  last_error text,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index outbox_due on outbox (due_at) where done_at is null;

create table decisions (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references jobs(id) on delete cascade,
  segment_idx integer,
  action text not null,
  reason_code text not null,
  observed jsonb not null,
  chosen_provider_id uuid,
  rejected jsonb not null default '[]',
  budget_delta_atomic text not null default '0',
  created_at timestamptz not null default now()
);

create table job_events (
  seq bigserial primary key,
  job_id uuid not null references jobs(id) on delete cascade,
  type text not null,
  segment_idx integer,
  attempt_nonce bigint,
  actor text not null,
  message text not null,
  data jsonb not null default '{}',
  tx_hash text,
  decision_id uuid,
  created_at timestamptz not null default now()
);
create index on job_events (job_id, seq);

create table idempotency_keys (
  scope text not null,
  actor text not null,
  route text not null,
  key text not null,
  request_digest text not null,
  status text not null check (status in ('IN_PROGRESS', 'DONE')),
  response_status integer,
  response_body jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (scope, actor, route, key)
);

create table webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  url text not null check (url like 'https://%'),
  secret text not null,
  events text[] not null,
  status text not null default 'active' check (status in ('active', 'disabled')),
  created_at timestamptz not null default now()
);

create table webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  endpoint_id uuid not null references webhook_endpoints(id) on delete cascade,
  event_id text not null,
  event_type text not null,
  attempt integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  http_status integer,
  delivered_at timestamptz,
  dead_at timestamptz,
  last_error text,
  unique (endpoint_id, event_id)
);

create table preview_orders (
  id uuid primary key default gen_random_uuid(),
  buyer_ref text not null,
  sample_id text not null,
  request_digest text not null,
  price_atomic atomic not null,
  pay_to evm_address not null,
  network text not null,
  asset evm_address not null,
  challenge_expires_at timestamptz not null,
  payload_digest text unique,
  payer evm_address,
  auth_nonce bytes32 unique,
  tx_hash text,
  preview_object_key text not null,
  preview_sha256 text not null,
  state text not null default 'CHALLENGED' check (state in ('CHALLENGED', 'SETTLING', 'PAID', 'FROZEN', 'REFUNDED')),
  idempotency_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table demo_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  workspace_id uuid not null references workspaces(id),
  wallet_address evm_address not null unique,
  wallet_key_enc text not null,
  cap_atomic atomic not null,
  client_fingerprint text not null,
  funding_tx text,
  return_tx text,
  status text not null default 'CREATED' check (status in ('CREATED', 'FUNDING', 'READY', 'RUNNING', 'RETURNING', 'CLOSED', 'FAILED')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table evidence_runs (
  id uuid primary key default gen_random_uuid(),
  public_id text not null unique,
  job_id uuid not null references jobs(id),
  scenario text not null,
  deployment_commit text not null,
  source_id text not null,
  started_at timestamptz not null,
  finished_at timestamptz,
  stall_at timestamptz,
  replacement_paid_at timestamptz,
  hero_tx text,
  totals jsonb not null default '{}',
  hardware text not null,
  model text not null,
  published boolean not null default false,
  created_at timestamptz not null default now()
);
