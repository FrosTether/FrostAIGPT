-- FrostWAIV, Jacob's own model: one lesson pack the site owner uploads.
-- It answers from these lessons only, with no API key and no cost.
CREATE TABLE IF NOT EXISTS waiv_pack (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lessons TEXT NOT NULL,
  count INTEGER NOT NULL,
  hash TEXT NOT NULL,
  updated INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);
