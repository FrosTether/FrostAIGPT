-- FINP restaurant pilot. Menu snapshots and local reviewed envelopes are owner-scoped.
CREATE TABLE IF NOT EXISTS finp_menus (
  owner TEXT PRIMARY KEY REFERENCES users(id), revision TEXT NOT NULL, menu TEXT NOT NULL, imported_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS finp_tickets (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), revision TEXT NOT NULL,
  location_id TEXT NOT NULL, lines TEXT NOT NULL, subtotal_cents INTEGER NOT NULL CHECK(subtotal_cents>=0),
  created INTEGER NOT NULL, expires INTEGER NOT NULL, confirmed INTEGER
);
CREATE INDEX IF NOT EXISTS finp_tickets_owner ON finp_tickets(owner,created);
CREATE TABLE IF NOT EXISTS finp_delivery_links (
  provider TEXT NOT NULL CHECK(provider IN ('doordash','uber')), delivery_id TEXT NOT NULL,
  owner TEXT NOT NULL REFERENCES users(id), ticket_id TEXT NOT NULL REFERENCES finp_tickets(id),
  PRIMARY KEY(provider,delivery_id)
);
CREATE INDEX IF NOT EXISTS finp_links_owner ON finp_delivery_links(owner);
CREATE TABLE IF NOT EXISTS finp_delivery_events (
  provider TEXT NOT NULL, event_id TEXT NOT NULL, delivery_id TEXT NOT NULL, event_name TEXT NOT NULL,
  happened INTEGER NOT NULL, PRIMARY KEY(provider,event_id),
  FOREIGN KEY(provider,delivery_id) REFERENCES finp_delivery_links(provider,delivery_id)
);
CREATE INDEX IF NOT EXISTS finp_events_delivery ON finp_delivery_events(provider,delivery_id,happened);
