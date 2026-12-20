-- Invites that more than one person can use, and a record of who used each one.
ALTER TABLE invites ADD COLUMN max_uses INTEGER NOT NULL DEFAULT 1;
ALTER TABLE invites ADD COLUMN uses INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invites ADD COLUMN created INTEGER;
UPDATE invites SET uses = 1 WHERE used_by IS NOT NULL;
CREATE TABLE IF NOT EXISTS invite_uses (
  token_hash TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  at         INTEGER NOT NULL,
  PRIMARY KEY (token_hash, user_id)
);
