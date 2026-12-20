-- Apply only to the Frost.it D1 database during a reviewed release.
CREATE TABLE IF NOT EXISTS wear_pairings (
  device_hash TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL, pair_expires INTEGER NOT NULL,
  user_id TEXT, approved_at INTEGER, expires INTEGER, revoked INTEGER
);
CREATE INDEX IF NOT EXISTS wear_user ON wear_pairings(user_id, expires);
CREATE TABLE IF NOT EXISTS wear_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS wear_attempt_user ON wear_attempts(user_id,created);
CREATE TABLE IF NOT EXISTS wear_requests (
  device_hash TEXT NOT NULL, request_id TEXT NOT NULL, question_hash TEXT NOT NULL,
  status TEXT NOT NULL, answer TEXT, created INTEGER NOT NULL,
  PRIMARY KEY(device_hash,request_id)
);
