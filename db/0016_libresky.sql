-- Only a digest is stored. Rotation replaces the previous authorization.
CREATE TABLE IF NOT EXISTS libresky_grants (
  owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  digest TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  expires INTEGER NOT NULL,
  hour INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
