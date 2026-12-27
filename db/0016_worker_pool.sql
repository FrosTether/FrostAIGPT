-- Public synthetic samples only; no user IDs, prompt/answer text, tokens, wallet
-- data or chain state. The row is a short-lived single-use probe reservation.
CREATE TABLE IF NOT EXISTS frozen_worker_sample (
  worker TEXT NOT NULL,
  nonce TEXT PRIMARY KEY,
  started INTEGER NOT NULL,
  finished INTEGER,
  passed INTEGER CHECK(passed IN (0,1) OR passed IS NULL),
  latency_ms INTEGER CHECK(latency_ms >= 0 OR latency_ms IS NULL)
);
CREATE INDEX IF NOT EXISTS frozen_worker_sample_by_worker ON frozen_worker_sample(worker, started);
CREATE INDEX IF NOT EXISTS frozen_worker_sample_by_start ON frozen_worker_sample(started);
