CREATE TABLE integration.retry_messages (
  event_id text PRIMARY KEY,
  queue text NOT NULL,
  payload jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  last_error text
);
CREATE INDEX retry_messages_due ON integration.retry_messages(next_attempt_at);

CREATE VIEW ref_stores AS
  SELECT store_id, name, CASE WHEN is_drop_point THEN 1 ELSE 0 END AS is_drop_point
  FROM reference.stores;
CREATE VIEW catalog_products AS SELECT sku, name, price, category FROM catalog.products;
CREATE VIEW inv_stock AS
  SELECT store_id, sku, qty_on_hand, qty_reserved FROM inventory.stock;
CREATE VIEW inv_reservations AS
  SELECT reservation_id, order_id, store_id, sku, qty, status FROM inventory.reservations;
CREATE VIEW ord_orders AS
  SELECT order_id, channel, store_id, customer_ref, payment_method, status, pickup_code, total,
    created_at, trace_id, payment_status, unavailable_lines, refund_amount
  FROM orders.orders;
CREATE VIEW ord_order_lines AS
  SELECT order_id, sku, qty, price_at_order FROM orders.order_lines;
CREATE VIEW ord_status_history AS
  SELECT id, order_id, from_status, to_status, at, reason FROM orders.status_history;
CREATE VIEW gw_idempotency_keys AS
  SELECT key, request_hash, response_status, response_body, created_at
  FROM platform.idempotency_keys;
CREATE VIEW outbox AS
  SELECT event_id, type, routing_key, payload, traceparent, created_at, published_at
  FROM integration.outbox;
CREATE VIEW app_toggles AS SELECT name, enabled FROM platform.toggles;
CREATE VIEW loy_members AS SELECT member_id, display_name, points FROM loyalty.members;
CREATE VIEW loy_coupons AS SELECT coupon_id, member_id, order_id, receipt_no FROM loyalty.coupons;
CREATE VIEW loy_processed_sales AS SELECT event_id FROM loyalty.processed_sales;
CREATE VIEW trace_events AS
  SELECT id, trace_id, order_id, component, event, at, detail FROM observability.trace_events;
CREATE VIEW privacy_requests AS
  SELECT request_id, member_id, request_type, status, created_at, resolved_at
  FROM privacy.requests;
CREATE VIEW bus_messages AS
  SELECT event_id AS id, queue, event_id, payload, attempts,
    floor(extract(epoch FROM next_attempt_at) * 1000)::bigint AS next_attempt_at,
    'pending'::text AS status, last_error
  FROM integration.retry_messages;
CREATE VIEW bus_dlq AS
  SELECT id, queue, event_id, payload, last_error, moved_at, attempts
  FROM integration.dead_letters;
