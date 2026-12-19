-- Files attached to questions. Additive only.
-- kind 'text': UTF-8 source/text, sent to every model inside the question.
-- kind 'image': base64 PNG/JPEG/WebP, sent to every model with the question it was attached to.
CREATE TABLE IF NOT EXISTS attachments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner      TEXT NOT NULL,
  room       TEXT NOT NULL,
  request_id TEXT NOT NULL,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('text','image')),
  size       INTEGER NOT NULL,
  data       TEXT NOT NULL,
  created    INTEGER NOT NULL,
  UNIQUE (owner, request_id, name)
);
CREATE INDEX IF NOT EXISTS attachments_request ON attachments (owner, room, request_id);
