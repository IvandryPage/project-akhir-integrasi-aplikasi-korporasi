CREATE SCHEMA IF NOT EXISTS reference;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS inventory;
CREATE SCHEMA IF NOT EXISTS orders;
CREATE SCHEMA IF NOT EXISTS integration;
CREATE SCHEMA IF NOT EXISTS loyalty;
CREATE SCHEMA IF NOT EXISTS observability;
CREATE SCHEMA IF NOT EXISTS privacy;
CREATE SCHEMA IF NOT EXISTS platform;

CREATE TABLE reference.stores (
  store_id text PRIMARY KEY,
  name text NOT NULL,
  is_drop_point boolean NOT NULL
);

CREATE TABLE catalog.products (
  sku text PRIMARY KEY,
  name text NOT NULL,
  price integer NOT NULL CHECK (price >= 0),
  category text NOT NULL
);

CREATE TABLE orders.orders (
  order_id text PRIMARY KEY,
  channel text NOT NULL,
  store_id text NOT NULL REFERENCES reference.stores(store_id),
  customer_ref text,
  payment_method text NOT NULL,
  status text NOT NULL,
  pickup_code text UNIQUE,
  total integer NOT NULL CHECK (total >= 0),
  created_at timestamptz NOT NULL,
  trace_id text NOT NULL,
  payment_status text NOT NULL DEFAULT 'UNPAID',
  unavailable_lines jsonb NOT NULL DEFAULT '[]'::jsonb,
  refund_amount integer NOT NULL DEFAULT 0 CHECK (refund_amount >= 0)
);
CREATE INDEX orders_customer_created ON orders.orders(customer_ref, created_at DESC);
CREATE INDEX orders_store_status_created ON orders.orders(store_id, status, created_at);

CREATE TABLE orders.order_lines (
  order_id text NOT NULL REFERENCES orders.orders(order_id),
  sku text NOT NULL REFERENCES catalog.products(sku),
  qty integer NOT NULL CHECK (qty > 0),
  price_at_order integer NOT NULL CHECK (price_at_order >= 0),
  PRIMARY KEY (order_id, sku)
);

CREATE TABLE orders.status_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders.orders(order_id),
  from_status text,
  to_status text NOT NULL,
  at timestamptz NOT NULL,
  reason text
);

CREATE TABLE inventory.stock (
  store_id text NOT NULL REFERENCES reference.stores(store_id),
  sku text NOT NULL REFERENCES catalog.products(sku),
  qty_on_hand integer NOT NULL CHECK (qty_on_hand >= 0),
  qty_reserved integer NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0 AND qty_reserved <= qty_on_hand),
  PRIMARY KEY (store_id, sku)
);

CREATE TABLE inventory.reservations (
  reservation_id uuid PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders.orders(order_id),
  store_id text NOT NULL,
  sku text NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  status text NOT NULL CHECK (status IN ('reserved', 'released', 'consumed')),
  FOREIGN KEY (store_id, sku) REFERENCES inventory.stock(store_id, sku)
);
CREATE INDEX reservations_order_status ON inventory.reservations(order_id, status);

CREATE TABLE platform.idempotency_keys (
  key text PRIMARY KEY,
  request_hash text NOT NULL,
  response_status integer NOT NULL,
  response_body jsonb NOT NULL,
  created_at timestamptz NOT NULL
);

CREATE TABLE integration.outbox (
  event_id text PRIMARY KEY,
  type text NOT NULL,
  routing_key text NOT NULL,
  payload jsonb NOT NULL,
  traceparent text NOT NULL,
  created_at timestamptz NOT NULL,
  published_at timestamptz
);
CREATE INDEX outbox_unpublished ON integration.outbox(created_at)
  WHERE published_at IS NULL;

CREATE TABLE integration.dead_letters (
  id uuid PRIMARY KEY,
  queue text NOT NULL,
  event_id text NOT NULL,
  payload jsonb NOT NULL,
  last_error text,
  moved_at timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0)
);
CREATE INDEX dead_letters_moved_at ON integration.dead_letters(moved_at DESC);

CREATE TABLE loyalty.members (
  member_id text PRIMARY KEY,
  display_name text NOT NULL,
  points integer NOT NULL DEFAULT 0 CHECK (points >= 0)
);

CREATE TABLE loyalty.coupons (
  coupon_id uuid PRIMARY KEY,
  member_id text NOT NULL REFERENCES loyalty.members(member_id),
  order_id text NOT NULL REFERENCES orders.orders(order_id),
  receipt_no text NOT NULL
);

CREATE TABLE loyalty.processed_sales (
  event_id text PRIMARY KEY
);

CREATE TABLE observability.trace_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trace_id text NOT NULL,
  order_id text NOT NULL,
  component text NOT NULL,
  event text NOT NULL,
  at timestamptz NOT NULL,
  detail text
);
CREATE INDEX trace_events_order_id ON observability.trace_events(order_id, id);

CREATE TABLE privacy.requests (
  request_id text PRIMARY KEY,
  member_id text NOT NULL REFERENCES loyalty.members(member_id),
  request_type text NOT NULL CHECK (request_type IN ('ACCESS', 'CORRECT', 'DELETE')),
  status text NOT NULL DEFAULT 'OPEN',
  created_at timestamptz NOT NULL,
  resolved_at timestamptz
);

CREATE TABLE platform.toggles (
  name text PRIMARY KEY,
  enabled boolean NOT NULL
);

INSERT INTO reference.stores (store_id, name, is_drop_point)
SELECT 'MK' || n, 'Gerai Demo ' || n, n <= 6
FROM generate_series(1, 10) AS series(n)
ON CONFLICT (store_id) DO NOTHING;

INSERT INTO catalog.products (sku, name, price, category) VALUES
  ('SKU-023057', 'Beras Pulen 5 kg', 30000, 'Sembako'),
  ('SKU-005546', 'Minyak Goreng 1 L', 28626, 'Sembako')
ON CONFLICT (sku) DO NOTHING;

INSERT INTO catalog.products (sku, name, price, category)
SELECT
  'SKU-' || lpad((700000 + n)::text, 6, '0'),
  CASE n
    WHEN 1 THEN 'Tepung Terigu 1 kg'
    WHEN 2 THEN 'Gula Pasir 1 kg'
    ELSE 'Produk Demo ' || n
  END,
  1000 + n * 725,
  CASE WHEN n % 2 = 1 THEN 'Sembako' ELSE 'Rumah Tangga' END
FROM generate_series(1, 28) AS series(n)
ON CONFLICT (sku) DO NOTHING;

INSERT INTO inventory.stock (store_id, sku, qty_on_hand)
SELECT stores.store_id, products.sku,
  CASE WHEN stores.store_id = 'MK5' AND products.sku = 'SKU-700001' THEN 1 ELSE 30 END
FROM reference.stores AS stores
CROSS JOIN catalog.products AS products
ON CONFLICT (store_id, sku) DO NOTHING;

INSERT INTO loyalty.members (member_id, display_name)
SELECT 'M-' || lpad(n::text, 6, '0'), 'Anggota Demo ' || n
FROM generate_series(1, 5) AS series(n)
ON CONFLICT (member_id) DO NOTHING;

INSERT INTO platform.toggles (name, enabled) VALUES
  ('inventory', true),
  ('pos-MK5', true),
  ('outbox-relay', true),
  ('shadow-mode', false)
ON CONFLICT (name) DO NOTHING;
