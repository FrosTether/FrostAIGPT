-- Sign in with Google: a Google account linked to an existing sound-key account,
-- and the short-lived sign-in attempts (state, PKCE verifier, nonce), bound to one browser.
CREATE TABLE IF NOT EXISTS google_links (
  sub     TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  email   TEXT,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS google_states (
  state        TEXT PRIMARY KEY,
  verifier     TEXT NOT NULL,
  nonce        TEXT NOT NULL,
  mode         TEXT NOT NULL CHECK (mode IN ('login', 'link')),
  user_id      TEXT,
  next         TEXT NOT NULL,
  browser_hash TEXT NOT NULL,
  expires      INTEGER NOT NULL
);
