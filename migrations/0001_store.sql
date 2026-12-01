PRAGMA foreign_keys = ON;

CREATE TABLE products (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 100),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 200),
  model TEXT,
  sku TEXT UNIQUE,
  hardware_revision TEXT,
  category TEXT,
  price_cents INTEGER NOT NULL CHECK(price_cents >= 0),
  sale_price_cents INTEGER CHECK(sale_price_cents IS NULL OR (sale_price_cents >= 0 AND sale_price_cents <= price_cents)),
  currency TEXT NOT NULL DEFAULT 'USD' CHECK(currency = 'USD'),
  availability TEXT,
  short_description TEXT,
  full_description TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(capabilities_json)),
  features_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(features_json)),
  materials_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(materials_json)),
  specifications_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(specifications_json)),
  software_requirements_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(software_requirements_json)),
  compatibility_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(compatibility_json)),
  included_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(included_json)),
  excluded_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(excluded_json)),
  accessories_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(accessories_json)),
  power_requirements_json TEXT CHECK(power_requirements_json IS NULL OR json_valid(power_requirements_json)),
  dimensions_json TEXT CHECK(dimensions_json IS NULL OR json_valid(dimensions_json)),
  weight_json TEXT CHECK(weight_json IS NULL OR json_valid(weight_json)),
  warranty_information_json TEXT CHECK(warranty_information_json IS NULL OR json_valid(warranty_information_json)),
  stripe_price_id TEXT,
  stripe_payment_link TEXT,
  featured INTEGER NOT NULL DEFAULT 0 CHECK(featured IN (0, 1)),
  published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0, 1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0, 1)),
  release_date TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX products_publication_idx ON products(published, archived, category);
CREATE INDEX products_release_idx ON products(release_date);

CREATE TABLE product_images (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  alt_text TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0 CHECK(position >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX product_images_product_idx ON product_images(product_id, position);

CREATE TABLE product_specifications (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK(json_valid(value_json)),
  position INTEGER NOT NULL DEFAULT 0 CHECK(position >= 0),
  PRIMARY KEY(product_id, name)
);

CREATE TABLE inventory (
  product_id TEXT PRIMARY KEY REFERENCES products(id) ON DELETE RESTRICT,
  on_hand_quantity INTEGER NOT NULL DEFAULT 0 CHECK(on_hand_quantity >= 0),
  reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK(reserved_quantity >= 0 AND reserved_quantity <= on_hand_quantity),
  low_stock_threshold INTEGER NOT NULL DEFAULT 3 CHECK(low_stock_threshold >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE inventory_reservations (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','converted','released')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(order_id, product_id)
);
CREATE INDEX reservations_expiry_idx ON inventory_reservations(status, expires_at);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  order_number TEXT NOT NULL UNIQUE,
  stripe_session_id TEXT UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  payment_status TEXT NOT NULL DEFAULT 'pending' CHECK(payment_status IN ('pending','paid','failed','refunded','partially_refunded')),
  fulfillment_status TEXT NOT NULL DEFAULT 'awaiting_fulfillment' CHECK(fulfillment_status IN ('awaiting_fulfillment','processing','shipped','delivered','cancelled')),
  currency TEXT NOT NULL DEFAULT 'USD' CHECK(currency = 'USD'),
  subtotal_cents INTEGER NOT NULL CHECK(subtotal_cents >= 0),
  shipping_cents INTEGER NOT NULL DEFAULT 599 CHECK(shipping_cents >= 0),
  tax_cents INTEGER NOT NULL DEFAULT 0 CHECK(tax_cents >= 0),
  total_cents INTEGER NOT NULL CHECK(total_cents >= 0),
  refunded_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK(refunded_amount_cents >= 0 AND refunded_amount_cents <= total_cents),
  customer_email TEXT,
  customer_name TEXT,
  shipping_address_json TEXT CHECK(shipping_address_json IS NULL OR json_valid(shipping_address_json)),
  tracking_number TEXT,
  shipping_carrier TEXT,
  stripe_payment_intent_id TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX orders_created_idx ON orders(created_at);
CREATE INDEX orders_status_idx ON orders(payment_status, fulfillment_status);
CREATE INDEX orders_stripe_intent_idx ON orders(stripe_payment_intent_id);

CREATE TABLE order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  sku TEXT,
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK(unit_price_cents >= 0),
  line_total_cents INTEGER NOT NULL CHECK(line_total_cents = quantity * unit_price_cents)
);
CREATE INDEX order_items_order_idx ON order_items(order_id);
CREATE INDEX order_items_product_idx ON order_items(product_id);

CREATE TABLE processed_stripe_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE discounts (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  discount_type TEXT NOT NULL CHECK(discount_type IN ('percent','fixed')),
  amount INTEGER NOT NULL CHECK(amount > 0),
  currency TEXT NOT NULL DEFAULT 'USD' CHECK(currency = 'USD'),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  starts_at TEXT,
  ends_at TEXT,
  max_redemptions INTEGER CHECK(max_redemptions IS NULL OR max_redemptions >= 0),
  redemption_count INTEGER NOT NULL DEFAULT 0 CHECK(redemption_count >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE store_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK(json_valid(value_json)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO store_settings(key, value_json) VALUES
  ('storeName', '"Yaga Circuits"'),
  ('discordInvitation', '"https://discord.gg/Nfr3SYRqF"'),
  ('shippingRateCents', '599'),
  ('shippingCountries', '["US"]'),
  ('estimatedDelivery', '""'),
  ('lowStockThreshold', '3'),
  ('maintenanceMode', 'false'),
  ('checkoutEnabled', 'false'),
  ('shippingReturnsInformation', '""'),
  ('warrantyInformation', '""'),
  ('taxEnabled', 'false');

CREATE TABLE admin_audit_logs (
  id TEXT PRIMARY KEY,
  admin_email TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX audit_created_idx ON admin_audit_logs(created_at);
CREATE INDEX audit_entity_idx ON admin_audit_logs(entity_type, entity_id);

CREATE TRIGGER orders_prevent_delete BEFORE DELETE ON orders
BEGIN SELECT RAISE(ABORT, 'historical orders cannot be deleted'); END;
