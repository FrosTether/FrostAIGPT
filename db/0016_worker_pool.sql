-- Public synthetic samples only; no user IDs, prompt/answer text, token contents, wallet
-- data or authoritative chain state. The optional node tip is a self-reported
-- public hash, not verified consensus. The row is a short-lived single-use probe reservation.
CREATE TABLE IF NOT EXISTS frozen_worker_sample (
  worker TEXT NOT NULL,
  nonce TEXT PRIMARY KEY,
  started INTEGER NOT NULL,
  finished INTEGER,
  passed INTEGER CHECK(passed IN (0,1) OR passed IS NULL),
  latency_ms INTEGER CHECK(latency_ms >= 0 OR latency_ms IS NULL),
  reported_pieces INTEGER CHECK(reported_pieces BETWEEN 1 AND 64 OR reported_pieces IS NULL),
  claimed_tip TEXT CHECK(length(claimed_tip)=64 OR claimed_tip IS NULL)
);
CREATE INDEX IF NOT EXISTS frozen_worker_sample_by_worker ON frozen_worker_sample(worker, started);
CREATE INDEX IF NOT EXISTS frozen_worker_sample_by_start ON frozen_worker_sample(started);
