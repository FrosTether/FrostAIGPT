-- Meta Muse joins as the fifth provider. SQLite can't change a CHECK in place,
-- so usage_ledger is rebuilt with 'meta' allowed; rows and indexes are kept.
CREATE TABLE usage_ledger_new (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        TEXT NOT NULL,
  request_id     TEXT NOT NULL,
  provider       TEXT NOT NULL CHECK (provider IN ('openai','anthropic','xai','gemini','meta')),
  model          TEXT NOT NULL,
  sponsored      INTEGER NOT NULL CHECK (sponsored IN (0,1)),
  reserved_cents INTEGER NOT NULL DEFAULT 0,
  cost_cents     INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL CHECK (status IN ('reserved','done','failed')),
  post_id        INTEGER,
  created        INTEGER NOT NULL,
  UNIQUE (user_id, request_id, provider)
);
INSERT INTO usage_ledger_new (id, user_id, request_id, provider, model, sponsored, reserved_cents, cost_cents, status, post_id, created)
  SELECT id, user_id, request_id, provider, model, sponsored, reserved_cents, cost_cents, status, post_id, created FROM usage_ledger;
DROP TABLE usage_ledger;
ALTER TABLE usage_ledger_new RENAME TO usage_ledger;
CREATE INDEX IF NOT EXISTS usage_ledger_user_month ON usage_ledger (user_id, sponsored, created);
CREATE INDEX IF NOT EXISTS usage_ledger_user_hour ON usage_ledger (user_id, created);
