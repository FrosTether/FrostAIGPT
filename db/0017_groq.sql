-- Groq (fast hosted Llama and other open models) joins as the sixth provider.
-- SQLite can't change a CHECK in place, so usage_ledger is rebuilt with 'groq'
-- allowed, the same way 0005 added 'meta'. Rows, token columns and indexes are kept.
CREATE TABLE usage_ledger_new (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        TEXT NOT NULL,
  request_id     TEXT NOT NULL,
  provider       TEXT NOT NULL CHECK (provider IN ('openai','anthropic','xai','gemini','meta','groq')),
  model          TEXT NOT NULL,
  sponsored      INTEGER NOT NULL CHECK (sponsored IN (0,1)),
  reserved_cents INTEGER NOT NULL DEFAULT 0,
  cost_cents     INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL CHECK (status IN ('reserved','done','failed')),
  post_id        INTEGER,
  created        INTEGER NOT NULL,
  input_tokens   INTEGER,
  output_tokens  INTEGER,
  UNIQUE (user_id, request_id, provider)
);
INSERT INTO usage_ledger_new (id, user_id, request_id, provider, model, sponsored, reserved_cents, cost_cents, status, post_id, created, input_tokens, output_tokens)
  SELECT id, user_id, request_id, provider, model, sponsored, reserved_cents, cost_cents, status, post_id, created, input_tokens, output_tokens FROM usage_ledger;
DROP TABLE usage_ledger;
ALTER TABLE usage_ledger_new RENAME TO usage_ledger;
CREATE INDEX IF NOT EXISTS usage_ledger_user_month ON usage_ledger (user_id, sponsored, created);
CREATE INDEX IF NOT EXISTS usage_ledger_user_hour ON usage_ledger (user_id, created);
