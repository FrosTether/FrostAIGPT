-- Cookie, the personal assistant: reminders, to-dos and notes, one list per person.
CREATE TABLE IF NOT EXISTS cookie_items (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  owner   TEXT NOT NULL,
  kind    TEXT NOT NULL CHECK (kind IN ('reminder', 'todo', 'note')),
  body    TEXT NOT NULL,
  due     INTEGER,
  done    INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cookie_items_owner ON cookie_items (owner, done, due);
