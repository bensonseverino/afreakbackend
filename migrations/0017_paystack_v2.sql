-- Paystack v2 payments: attempt ledger, event idempotency and stock-reservation expiry.
-- Additive on top of 0015_paystack_payments.sql. Back up before applying remotely;
-- apply local -> preview -> remote BEFORE deploying the code.

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'paystack',
  mode TEXT NOT NULL DEFAULT 'test' CHECK (mode IN ('test','live')),
  reference TEXT NOT NULL UNIQUE,
  access_code TEXT,
  authorization_url TEXT,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'initiated'
    CHECK (status IN ('initiated','pending','success','failed','abandoned','refunded','partially_refunded')),
  channel TEXT,
  provider_txn_id TEXT,
  gateway_response TEXT,
  card_brand TEXT,
  card_last4 TEXT,
  paid_at TEXT,
  duplicate INTEGER NOT NULL DEFAULT 0,
  flag_note TEXT,
  raw_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id, created_at);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status, created_at);
CREATE INDEX IF NOT EXISTS idx_payments_flags ON payments(duplicate, flag_note);

CREATE TABLE IF NOT EXISTS payment_events (
  event_key TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  reference TEXT,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received','processed','ignored','failed')),
  error TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  processed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_payment_events_received ON payment_events(received_at DESC);

-- `paid_at` and `idempotency_key` already exist from 0015 / 0001.
ALTER TABLE orders ADD COLUMN expires_at TEXT;
ALTER TABLE orders ADD COLUMN public_token TEXT;
ALTER TABLE orders ADD COLUMN cancel_reason TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_public_token
  ON orders(public_token) WHERE public_token IS NOT NULL AND public_token <> '';
CREATE INDEX IF NOT EXISTS idx_orders_expiry
  ON orders(status, payment_status, expires_at);
