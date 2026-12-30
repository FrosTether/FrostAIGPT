-- Existing Finux owners only. Event hashes are retained when content is cleared
-- so a provider retry cannot restore a deleted prompt or repeat an alert.
CREATE TABLE IF NOT EXISTS dino_inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL,
  event TEXT NOT NULL,
  sealed TEXT,
  created INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  alert TEXT NOT NULL DEFAULT 'off',
  UNIQUE(owner, event)
);
CREATE INDEX IF NOT EXISTS dino_queue ON dino_inbox(owner,done,id) WHERE sealed IS NOT NULL;

-- Single-use TwiML callback paths. No phone numbers or transcripts.
CREATE TABLE IF NOT EXISTS dino_calls (
  call_hash TEXT PRIMARY KEY,
  step TEXT NOT NULL,
  phase TEXT NOT NULL,
  turns INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  context TEXT
);
