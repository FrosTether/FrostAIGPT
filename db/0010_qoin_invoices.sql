-- Qoin (FrostQoin) checkout, Jacob Dec 20. A Qoin payment carries no note, so each
-- open invoice gets its own exact amount; a payment of that amount to the shop's
-- Qoin id, on the configured network, settles it. Prepaid: 31 days per payment.
CREATE TABLE IF NOT EXISTS qoin_invoices (
  id        TEXT PRIMARY KEY,
  user_id   TEXT NOT NULL,
  plan      TEXT NOT NULL CHECK (plan IN ('light','pro')),
  atoms     INTEGER NOT NULL,
  created   INTEGER NOT NULL,
  expires   INTEGER NOT NULL,
  status    TEXT NOT NULL CHECK (status IN ('open','paid','expired')),
  block_id  TEXT
);
CREATE INDEX IF NOT EXISTS qoin_invoices_user ON qoin_invoices (user_id, status);
-- Two open invoices may never share an amount, or one payment could match both.
CREATE UNIQUE INDEX IF NOT EXISTS qoin_invoices_open_amount ON qoin_invoices (atoms) WHERE status = 'open';
-- One block's payment settles at most one invoice.
CREATE UNIQUE INDEX IF NOT EXISTS qoin_invoices_block ON qoin_invoices (block_id) WHERE block_id IS NOT NULL;
