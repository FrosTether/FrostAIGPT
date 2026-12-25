-- Frozen AI's routing notes, one sealed row per person (AES-GCM under FINUX_VAULT,
-- AAD "owner|frozen-learn"): which AI they liked for which kind of question. Never pooled.
CREATE TABLE IF NOT EXISTS frozen_learn (
  owner TEXT PRIMARY KEY,
  sealed TEXT NOT NULL,
  updated INTEGER NOT NULL
);
