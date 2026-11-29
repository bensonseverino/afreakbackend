-- Paystack test-mode payments. Additive: reuses the existing orders table;
-- no parallel order system. Existing orders are unaffected.
--
-- Back up before applying remotely. Apply this BEFORE deploying the code.

ALTER TABLE orders ADD COLUMN payment_provider TEXT;
ALTER TABLE orders ADD COLUMN payment_reference TEXT;
ALTER TABLE orders ADD COLUMN paystack_transaction_id TEXT;
ALTER TABLE orders ADD COLUMN payment_amount_cents INTEGER;
ALTER TABLE orders ADD COLUMN payment_currency TEXT;
ALTER TABLE orders ADD COLUMN payment_verified_at TEXT;
ALTER TABLE orders ADD COLUMN paid_at TEXT;

-- SQLite cannot ADD COLUMN ... UNIQUE; a partial unique index gives the same
-- guarantee for orders that actually have a payment reference.
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_payment_reference
  ON orders(payment_reference)
 WHERE payment_reference IS NOT NULL AND payment_reference <> '';

CREATE INDEX IF NOT EXISTS idx_orders_payment_provider
  ON orders(payment_provider, status);

-- Webhook delivery ledger (the old webhook_events table was dropped in 0005).
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'paystack',
  type TEXT NOT NULL,
  subject_id TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  result TEXT
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_received
  ON webhook_events(received_at DESC);
