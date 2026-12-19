-- fOTR sound-key identities. Additive only.
-- A user's id is "fk_" + the first 40 hex chars of SHA-256(SPKI public key).
-- The server stores public keys only; private keys never leave the user's device
-- except inside their passphrase-locked sound key WAV, which the server never sees.
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,                -- base64 SPKI, ECDSA P-256
  name       TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('pending','active')),
  created    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS users_status ON users (status, created);

-- Single-use sign-in challenges.
CREATE TABLE IF NOT EXISTS auth_challenges (
  id      TEXT PRIMARY KEY,
  nonce   TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('register','login')),
  expires INTEGER NOT NULL,
  used    INTEGER
);

-- Sessions: only the SHA-256 of the cookie value is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  created    INTEGER NOT NULL,
  expires    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

-- Link answers to the question that asked for them, so a retried question
-- never saves twice.
ALTER TABLE posts ADD COLUMN request_id TEXT;
ALTER TABLE posts ADD COLUMN kind TEXT;      -- question | answer | review | paste
ALTER TABLE posts ADD COLUMN provider TEXT;
ALTER TABLE posts ADD COLUMN model TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS posts_request ON posts (owner, room, request_id, kind, author) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS posts_room ON posts (room, id);
CREATE INDEX IF NOT EXISTS posts_owner_room ON posts (owner, room, id);
