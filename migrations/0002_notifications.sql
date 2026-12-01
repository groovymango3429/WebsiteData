ALTER TABLE orders ADD COLUMN internal_notes TEXT NOT NULL DEFAULT '';
CREATE TABLE notification_outbox (
  id TEXT PRIMARY KEY,
  order_id TEXT REFERENCES orders(id),
  notification_type TEXT NOT NULL,
  recipient TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed')),
  provider_message_id TEXT,
  payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_attempt_at TEXT,
  error_code TEXT
);
CREATE INDEX notification_outbox_order_idx ON notification_outbox(order_id, created_at);
CREATE INDEX notification_outbox_status_idx ON notification_outbox(status, created_at);
INSERT OR IGNORE INTO store_settings(key,value_json) VALUES
  ('emailSenderName','"Yaga Circuits"'),
  ('emailSenderAddress','"orders@yagacircuits.com"'),
  ('emailReplyTo','""'),
  ('customerEmailsEnabled','false'),
  ('adminEmailsEnabled','false'),
  ('sandboxTestRecipient','""');
