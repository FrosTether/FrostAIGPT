-- Additive only: no existing table or column is changed or dropped.
-- Existing: posts(id, owner, repo, room, author, body, sent), provider_keys(owner, service, sealed).
-- Back up D1 first:  wrangler d1 export <db> --remote --output=backup-pre-0002.sql

CREATE TABLE IF NOT EXISTS subscriptions (
  user_id            TEXT PRIMARY KEY,
  plan               TEXT NOT NULL CHECK (plan IN ('free','pro')),
  status             TEXT NOT NULL CHECK (status IN ('active','trialing','past_due','canceled')),
  current_period_end INTEGER NOT NULL,
  provider           TEXT,            -- 'stripe' | 'btcpay'
  external_ref       TEXT,            -- processor subscription or invoice id
  customer_ref       TEXT,            -- processor customer id (Stripe portal)
  last_event_at      INTEGER NOT NULL DEFAULT 0, -- ignore older, out-of-order webhooks
  updated            INTEGER NOT NULL
);

-- Every processed webhook, so a redelivered event is applied once.
CREATE TABLE IF NOT EXISTS payment_events (
  provider  TEXT NOT NULL,
  event_id  TEXT NOT NULL,
  user_id   TEXT,
  type      TEXT NOT NULL,
  received  INTEGER NOT NULL,
  PRIMARY KEY (provider, event_id)
);

CREATE TABLE IF NOT EXISTS usage_ledger (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        TEXT NOT NULL,
  request_id     TEXT NOT NULL,
  provider       TEXT NOT NULL CHECK (provider IN ('openai','anthropic','xai','gemini')),
  model          TEXT NOT NULL,
  sponsored      INTEGER NOT NULL CHECK (sponsored IN (0,1)),
  reserved_cents INTEGER NOT NULL DEFAULT 0,
  cost_cents     INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL CHECK (status IN ('reserved','done','failed')),
  post_id        INTEGER,
  created        INTEGER NOT NULL,
  UNIQUE (user_id, request_id, provider)
);
CREATE INDEX IF NOT EXISTS usage_ledger_user_month ON usage_ledger (user_id, sponsored, created);
CREATE INDEX IF NOT EXISTS usage_ledger_user_hour ON usage_ledger (user_id, created);

-- Team rooms. Private rooms stay as they are today (posts scoped by owner).
CREATE TABLE IF NOT EXISTS rooms (
  id      TEXT PRIMARY KEY,           -- random id; posts.room for team rooms uses 'team:' || id
  name    TEXT NOT NULL,
  repo    TEXT NOT NULL,
  creator TEXT NOT NULL,
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id),
  user_id TEXT NOT NULL,
  role    TEXT NOT NULL CHECK (role IN ('owner','member','viewer')),
  revoked INTEGER,                    -- unix ms; non-null means no access
  added   INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

-- Invite-only beta: the site owner issues invites; a token is stored only as its SHA-256.
CREATE TABLE IF NOT EXISTS invites (
  token_hash TEXT PRIMARY KEY,
  email      TEXT,
  room_id    TEXT,                    -- null = site access only
  role       TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','viewer')),
  created_by TEXT NOT NULL,
  expires    INTEGER NOT NULL,
  used_by    TEXT,
  revoked    INTEGER
);

CREATE TABLE IF NOT EXISTS site_members (
  user_id TEXT PRIMARY KEY,
  status  TEXT NOT NULL CHECK (status IN ('active','revoked')),
  joined  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  actor   TEXT NOT NULL,
  action  TEXT NOT NULL,              -- e.g. invite.create, room.revoke, key.replace, plan.change, deploy.approve
  target  TEXT,
  detail  TEXT,                       -- JSON, never secrets
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_created ON audit_events (created);
