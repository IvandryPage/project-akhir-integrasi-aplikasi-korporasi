import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface Databases {
  omni: DatabaseSync;
  legacyPos: DatabaseSync;
}

const omniSchema = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS ref_stores (
  store_id TEXT PRIMARY KEY, name TEXT NOT NULL, is_drop_point INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS catalog_products (
  sku TEXT PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL, category TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inv_stock (
  store_id TEXT NOT NULL, sku TEXT NOT NULL, qty_on_hand INTEGER NOT NULL,
  qty_reserved INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (store_id, sku)
);
CREATE TABLE IF NOT EXISTS inv_reservations (
  reservation_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, store_id TEXT NOT NULL,
  sku TEXT NOT NULL, qty INTEGER NOT NULL, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ord_orders (
  order_id TEXT PRIMARY KEY, channel TEXT NOT NULL, store_id TEXT NOT NULL,
  customer_ref TEXT, payment_method TEXT NOT NULL, status TEXT NOT NULL,
  pickup_code TEXT UNIQUE, total INTEGER NOT NULL, created_at TEXT NOT NULL,
  trace_id TEXT NOT NULL, payment_status TEXT NOT NULL DEFAULT 'UNPAID',
  unavailable_lines TEXT NOT NULL DEFAULT '[]', refund_amount INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ord_orders_customer_created
  ON ord_orders(customer_ref, created_at DESC);
CREATE TABLE IF NOT EXISTS ord_order_lines (
  order_id TEXT NOT NULL, sku TEXT NOT NULL, qty INTEGER NOT NULL,
  price_at_order INTEGER NOT NULL, PRIMARY KEY (order_id, sku)
);
CREATE TABLE IF NOT EXISTS ord_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL,
  from_status TEXT, to_status TEXT NOT NULL, at TEXT NOT NULL, reason TEXT
);
CREATE TABLE IF NOT EXISTS gw_idempotency_keys (
  key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, response_status INTEGER NOT NULL,
  response_body TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
  event_id TEXT PRIMARY KEY, type TEXT NOT NULL, routing_key TEXT NOT NULL,
  payload TEXT NOT NULL, traceparent TEXT NOT NULL, created_at TEXT NOT NULL,
  published_at TEXT
);
CREATE TABLE IF NOT EXISTS bus_messages (
  id TEXT PRIMARY KEY, queue TEXT NOT NULL, event_id TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS bus_messages_ready ON bus_messages(status, next_attempt_at);
CREATE TABLE IF NOT EXISTS bus_dlq (
  id TEXT PRIMARY KEY, queue TEXT NOT NULL, event_id TEXT NOT NULL,
  payload TEXT NOT NULL, last_error TEXT, moved_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS loy_members (
  member_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, points INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS loy_coupons (
  coupon_id TEXT PRIMARY KEY, member_id TEXT NOT NULL, order_id TEXT NOT NULL,
  receipt_no TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS loy_processed_sales (event_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS trace_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, trace_id TEXT NOT NULL, order_id TEXT NOT NULL,
  component TEXT NOT NULL, event TEXT NOT NULL, at TEXT NOT NULL, detail TEXT
);
CREATE TABLE IF NOT EXISTS app_toggles (
  name TEXT PRIMARY KEY, enabled INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_settings (
  name TEXT PRIMARY KEY, value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS privacy_requests (
  request_id TEXT PRIMARY KEY, member_id TEXT NOT NULL, request_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN', created_at TEXT NOT NULL, resolved_at TEXT
);
`;

const legacySchema = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS MST_BRG (
  KD_BRG TEXT PRIMARY KEY, NM_BRG TEXT NOT NULL, HRG_JUAL INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS TRX_HOLD (
  NO_HOLD TEXT NOT NULL, KD_PESANAN TEXT NOT NULL, KD_BRG TEXT NOT NULL,
  QTY INTEGER NOT NULL, STATUS TEXT NOT NULL,
  UNIQUE (KD_PESANAN, KD_BRG)
);
CREATE TABLE IF NOT EXISTS TRX_JUAL (
  NO_STRUK TEXT PRIMARY KEY, TGL TEXT NOT NULL, TOTAL INTEGER NOT NULL, KD_MEMBER TEXT
);
CREATE TABLE IF NOT EXISTS TRX_JUAL_DTL (
  NO_STRUK TEXT NOT NULL, KD_BRG TEXT NOT NULL, QTY_JUAL INTEGER NOT NULL, HRG INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS TRX_PAYMENT (
  KD_PESANAN TEXT PRIMARY KEY, NO_STRUK TEXT NOT NULL, METODE TEXT NOT NULL,
  DIBAYAR INTEGER NOT NULL, KEMBALI INTEGER NOT NULL, TGL TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS INBOX_EVENT (
  EVENT_ID TEXT PRIMARY KEY, DIPROSES_PADA TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS POS_SKU_MAP (
  sku TEXT PRIMARY KEY, plu TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS POS_OUTBOX (
  EVENT_ID TEXT PRIMARY KEY, ROUTING_KEY TEXT NOT NULL, PAYLOAD TEXT NOT NULL,
  CREATED_AT TEXT NOT NULL, PUBLISHED_AT TEXT
);
CREATE INDEX IF NOT EXISTS POS_OUTBOX_READY ON POS_OUTBOX(PUBLISHED_AT, CREATED_AT);
`;

function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") {
    mkdirSync(dirname(resolve(path)), { recursive: true });
  }
  return new DatabaseSync(path);
}

export function initializeDatabases(omniPath = ":memory:", posPath = ":memory:"): Databases {
  const omni = openDatabase(omniPath);
  const legacyPos = openDatabase(posPath);
  omni.exec(omniSchema);
  const orderColumns = omni.prepare("PRAGMA table_info(ord_orders)").all() as Array<{ name: string }>;
  if (!orderColumns.some(({ name }) => name === "unavailable_lines")) {
    omni.exec("ALTER TABLE ord_orders ADD COLUMN unavailable_lines TEXT NOT NULL DEFAULT '[]'");
  }
  if (!orderColumns.some(({ name }) => name === "refund_amount")) {
    omni.exec("ALTER TABLE ord_orders ADD COLUMN refund_amount INTEGER NOT NULL DEFAULT 0");
  }
  const dlqColumns = omni.prepare("PRAGMA table_info(bus_dlq)").all() as Array<{ name: string }>;
  if (!dlqColumns.some(({ name }) => name === "attempts")) {
    omni.exec("ALTER TABLE bus_dlq ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0");
  }
  legacyPos.exec(legacySchema);
  seed(omni, legacyPos);
  return { omni, legacyPos };
}

function seed(omni: DatabaseSync, legacyPos: DatabaseSync): void {
  const storeInsert = omni.prepare("INSERT OR IGNORE INTO ref_stores VALUES (?, ?, ?)");
  for (let n = 1; n <= 10; n += 1) {
    const id = `MK${n}`;
    storeInsert.run(id, `Gerai Demo ${n}`, n <= 6 ? 1 : 0);
  }

  const products: Array<[string, string, number, string]> = [
    ["SKU-023057", "Beras Pulen 5 kg", 30000, "Sembako"],
    ["SKU-005546", "Minyak Goreng 1 L", 28626, "Sembako"]
  ];
  for (let n = 1; n <= 28; n += 1) {
    const sku = `SKU-${String(700000 + n).padStart(6, "0")}`;
    const name = n === 1 ? "Tepung Terigu 1 kg" : n === 2 ? "Gula Pasir 1 kg" : `Produk Demo ${n}`;
    products.push([sku, name, 1000 + n * 725, n % 2 ? "Sembako" : "Rumah Tangga"]);
  }
  const productInsert = omni.prepare("INSERT OR IGNORE INTO catalog_products VALUES (?, ?, ?, ?)");
  const stockInsert = omni.prepare("INSERT OR IGNORE INTO inv_stock VALUES (?, ?, ?, 0)");
  const posProductInsert = legacyPos.prepare("INSERT OR IGNORE INTO MST_BRG VALUES (?, ?, ?)");
  const mapInsert = legacyPos.prepare("INSERT OR IGNORE INTO POS_SKU_MAP VALUES (?, ?)");
  for (const [sku, name, price, category] of products) {
    productInsert.run(sku, name, price, category);
    const plu = sku.slice(-6);
    mapInsert.run(sku, plu);
    posProductInsert.run(plu, name, price);
    for (let n = 1; n <= 10; n += 1) {
      const storeId = `MK${n}`;
      const qty = storeId === "MK5" && sku === "SKU-700001" ? 1 : 30;
      stockInsert.run(storeId, sku, qty);
    }
  }

  const memberInsert = omni.prepare("INSERT OR IGNORE INTO loy_members VALUES (?, ?, 0)");
  for (let n = 1; n <= 5; n += 1) {
    memberInsert.run(`M-${String(n).padStart(6, "0")}`, `Anggota Demo ${n}`);
  }
  omni.prepare("INSERT OR IGNORE INTO app_toggles VALUES ('inventory', 1)").run();
  omni.prepare("INSERT OR IGNORE INTO app_toggles VALUES ('pos-MK5', 1)").run();
  omni.prepare("INSERT OR IGNORE INTO app_toggles VALUES ('outbox-relay', 1)").run();
  omni.prepare("INSERT OR IGNORE INTO app_toggles VALUES ('shadow-mode', 0)").run();
  omni.prepare("INSERT OR IGNORE INTO app_settings VALUES ('active-phase', '1')").run();
}

