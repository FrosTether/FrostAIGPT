-- Base tables, same shape as the original Finux Build database, so its data can be imported later.
CREATE TABLE IF NOT EXISTS posts (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  owner  TEXT NOT NULL,
  repo   TEXT,
  room   TEXT NOT NULL,
  author TEXT NOT NULL,
  body   TEXT NOT NULL,
  sent   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS provider_keys (
  owner   TEXT NOT NULL,
  service TEXT NOT NULL,
  sealed  TEXT NOT NULL,
  PRIMARY KEY (owner, service)
);
