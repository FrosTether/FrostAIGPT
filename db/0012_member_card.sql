-- Membership cards: each member gets a random card number. Its QR code opens /card/<number>,
-- which shows anyone who scans it whether the card is valid.
ALTER TABLE users ADD COLUMN card_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_card ON users (card_id) WHERE card_id IS NOT NULL;
