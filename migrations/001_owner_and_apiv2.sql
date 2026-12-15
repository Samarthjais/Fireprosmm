-- StarproSMM PostgreSQL Migration (Supabase & Neon.tech compatible)
-- Idempotent schema migration preserving core SMM panel entities and adding
-- Owner RBAC, Sessions, 2FA, API V2 Providers, Service Mappings, Order Routing,
-- Sync History, API Logs, and Security Audit Logs.

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  telephone TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('owner', 'admin', 'user')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
  balance NUMERIC(14, 4) NOT NULL DEFAULT 0,
  spent NUMERIC(14, 4) NOT NULL DEFAULT 0,
  tier TEXT NOT NULL DEFAULT 'Starter Member',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  api_key TEXT NOT NULL UNIQUE,
  referral_code TEXT NOT NULL DEFAULT '',
  referral_clicks INTEGER NOT NULL DEFAULT 0,
  referral_signups INTEGER NOT NULL DEFAULT 0,
  referral_earnings NUMERIC(14, 4) NOT NULL DEFAULT 0,
  two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  two_factor_secret_enc TEXT NOT NULL DEFAULT '',
  recovery_codes_hash JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by INTEGER,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Guarantee at most ONE verified owner account at the database level
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_owner ON users (role) WHERE role = 'owner';

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'general',
  icon TEXT NOT NULL DEFAULT 'ti-bolt'
);

CREATE TABLE IF NOT EXISTS api_providers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  adapter_type TEXT NOT NULL DEFAULT 'standard-v2',
  api_url TEXT NOT NULL,
  api_key_enc TEXT NOT NULL,
  api_key_mask TEXT NOT NULL,
  api_version TEXT NOT NULL DEFAULT 'v2',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  balance NUMERIC(14, 4) NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  default_markup_pct NUMERIC(8, 2) NOT NULL DEFAULT 30,
  auto_sync_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  sync_interval_mins INTEGER NOT NULL DEFAULT 15,
  last_sync_at TIMESTAMPTZ,
  last_balance_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  rate NUMERIC(14, 4) NOT NULL,
  min INTEGER NOT NULL DEFAULT 50,
  max INTEGER NOT NULL DEFAULT 100000,
  speed TEXT NOT NULL DEFAULT '10K/Day',
  avg_time TEXT NOT NULL DEFAULT '15 mins',
  refill BOOLEAN NOT NULL DEFAULT FALSE,
  cancel BOOLEAN NOT NULL DEFAULT FALSE,
  dripfeed BOOLEAN NOT NULL DEFAULT FALSE,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  description TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  provider_id INTEGER REFERENCES api_providers(id) ON DELETE SET NULL,
  external_service_id TEXT,
  provider_rate NUMERIC(14, 4),
  markup_pct NUMERIC(8, 2),
  price_locked BOOLEAN NOT NULL DEFAULT FALSE,
  manual_disabled BOOLEAN NOT NULL DEFAULT FALSE,
  last_synced_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_services_provider_ext
  ON services (provider_id, external_service_id)
  WHERE provider_id IS NOT NULL AND external_service_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  service_id INTEGER NOT NULL,
  service_name TEXT NOT NULL,
  link TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  start_count INTEGER NOT NULL DEFAULT 0,
  remains INTEGER NOT NULL DEFAULT 0,
  charge NUMERIC(14, 4) NOT NULL,
  status TEXT NOT NULL DEFAULT 'Pending',
  dripfeed BOOLEAN NOT NULL DEFAULT FALSE,
  runs INTEGER NOT NULL DEFAULT 1,
  interval_mins INTEGER NOT NULL DEFAULT 0,
  provider_id INTEGER REFERENCES api_providers(id) ON DELETE SET NULL,
  external_order_id TEXT,
  routing_status TEXT NOT NULL DEFAULT 'local',
  idempotency_key TEXT UNIQUE,
  provider_charge NUMERIC(14, 4),
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_route_error TEXT NOT NULL DEFAULT '',
  refill_external_id TEXT,
  refill_status TEXT,
  refunded_amount NUMERIC(14, 4) NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  payload JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  payload JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  payload JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS child_panels (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  payload JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS api_logs (
  id INTEGER PRIMARY KEY,
  provider_id INTEGER,
  provider_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  status_code INTEGER NOT NULL DEFAULT 0,
  ok BOOLEAN NOT NULL DEFAULT FALSE,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  request_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  response_summary TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sync_history (
  id INTEGER PRIMARY KEY,
  provider_id INTEGER,
  provider_name TEXT NOT NULL DEFAULT '',
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'success',
  fetched_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  deactivated_count INTEGER NOT NULL DEFAULT 0,
  price_locked_skipped INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER,
  actor_username TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
