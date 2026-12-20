-- The FrostWAIV trainer, open to every member: each member's own private lessons, and
-- lessons they suggest for the shared FrostWAIV, which go in only when the owner approves.
CREATE TABLE IF NOT EXISTS waiv_user_lessons (
  user_id TEXT PRIMARY KEY,
  lessons TEXT NOT NULL,
  count INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS waiv_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  q TEXT NOT NULL,
  a TEXT NOT NULL,
  created INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting'
);
CREATE INDEX IF NOT EXISTS waiv_suggestions_status ON waiv_suggestions (status, created);
