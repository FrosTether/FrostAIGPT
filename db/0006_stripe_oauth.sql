-- Reconcile signed checkout and subscription events in either delivery order.
-- Keep only identifiers and entitlement fields, never Stripe payloads.
CREATE TABLE IF NOT EXISTS stripe_state (
  subscription_id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  user_id TEXT,
  linked_at INTEGER,
  status TEXT CHECK (status IN ('active','trialing','past_due','canceled')),
  period_end INTEGER,
  event_at INTEGER
);
INSERT OR IGNORE INTO stripe_state
  SELECT external_ref, customer_ref, user_id, last_event_at, status, current_period_end, last_event_at
  FROM subscriptions WHERE provider='stripe' AND external_ref IS NOT NULL AND customer_ref IS NOT NULL;

-- One row per approved OAuth grant. Rotation replaces the refresh digest in place.
CREATE TABLE IF NOT EXISTS oauth_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  refresh_hash TEXT,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_grants_user ON oauth_grants(user_id);
CREATE INDEX IF NOT EXISTS oauth_grants_expiry ON oauth_grants(expires);
