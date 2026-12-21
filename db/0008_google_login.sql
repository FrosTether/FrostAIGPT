-- Short-lived, single-use Google sign-in attempts. Never stores any Google token.
CREATE TABLE IF NOT EXISTS google_login_flows (
  txn_hash TEXT PRIMARY KEY,
  state_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  verifier TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS google_login_flows_expiry ON google_login_flows(expires);
