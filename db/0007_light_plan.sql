-- Light plan ($4.99, Jacob Dec 20). SQLite can't change a CHECK, so rebuild subscriptions.
-- The old table is kept as subscriptions_backup_0007 until the owner drops it.
CREATE TABLE subscriptions_new (
  user_id            TEXT PRIMARY KEY,
  plan               TEXT NOT NULL CHECK (plan IN ('free','light','pro')),
  status             TEXT NOT NULL CHECK (status IN ('active','trialing','past_due','canceled')),
  current_period_end INTEGER NOT NULL,
  provider           TEXT,
  external_ref       TEXT,
  customer_ref       TEXT,
  last_event_at      INTEGER NOT NULL DEFAULT 0,
  updated            INTEGER NOT NULL
);
INSERT INTO subscriptions_new SELECT user_id, plan, status, current_period_end, provider, external_ref, customer_ref, last_event_at, updated FROM subscriptions;
ALTER TABLE subscriptions RENAME TO subscriptions_backup_0007;
ALTER TABLE subscriptions_new RENAME TO subscriptions;
-- Which paid plan a Stripe subscription is for (NULL on old rows = Pro).
ALTER TABLE stripe_state ADD COLUMN plan TEXT CHECK (plan IN ('light','pro'));
