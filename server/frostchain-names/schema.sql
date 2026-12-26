-- One name per identity and one identity per name. `names` holds public information only: no key that can
-- sign or spend, no password, no sound file, and no visitor address in the clear.
CREATE TABLE IF NOT EXISTS names (
  name          TEXT PRIMARY KEY,
  identity_hash TEXT NOT NULL UNIQUE,
  address       TEXT NOT NULL,
  curve_key     TEXT NOT NULL,
  signing_key   TEXT NOT NULL,
  signature     TEXT NOT NULL, -- over the latest statement, so anyone can check it for themselves
  signed_at     INTEGER NOT NULL,
  claimed       INTEGER NOT NULL,
  hidden        INTEGER NOT NULL DEFAULT 0, -- the owner took the page down; the name stays theirs
  wownero       TEXT -- NULL for files made before Wownero addresses were added
);
CREATE TABLE IF NOT EXISTS limits (
  key     TEXT PRIMARY KEY, -- visitors are an HMAC keyed by the PEPPER secret
  count   INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS backups (
  id     TEXT PRIMARY KEY,
  owner  TEXT NOT NULL, -- an HMAC of the Google account's number, keyed by the BACKUP_SECRET secret
  sealed TEXT NOT NULL, -- the zip's password, sealed with BACKUP_SECRET. The zip is in the person's Drive, never here.
  made   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS backups_owner ON backups (owner);
