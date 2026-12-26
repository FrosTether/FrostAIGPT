-- Phone numbers are never stored in the clear: number_hash is HMAC-SHA256 keyed by the PEPPER secret.
CREATE TABLE IF NOT EXISTS registrations (
  number_hash TEXT PRIMARY KEY,
  address     TEXT NOT NULL,
  token_hash  TEXT NOT NULL UNIQUE,
  device_key  TEXT NOT NULL, -- public key of the one phone that may use this registration
  created     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pending (
  session     TEXT PRIMARY KEY,
  number_hash TEXT NOT NULL,
  address     TEXT NOT NULL,
  device_key  TEXT NOT NULL,
  code_hash   TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  expires     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS limits (
  key     TEXT PRIMARY KEY,
  count   INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
