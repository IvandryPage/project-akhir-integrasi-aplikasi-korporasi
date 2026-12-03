import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createApplication } from "../../src/server.js";

const demoOrder = {
  channel: "app",
  storeId: "MK5",
  customerRef: "M-000001",
  lines: [{ sku: "SKU-023057", qty: 2 }, { sku: "SKU-005546", qty: 1 }],
  paymentMethod: "pay_at_store"
};
const traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

async function setup() {
  const runtime = await createApplication({
    databasePath: ":memory:",
    posDatabasePath: ":memory:",
    timeScale: 0.001,
    retryMax: 2,
    breakerOpenSeconds: 30,
    startWorkers: false
  });
  return { ...runtime, tokens: {} as Record<string, string> };
}

function request(
  app: Awaited<ReturnType<typeof setup>>["app"],
  _tokens: Record<string, string>,
  _actor: string,
  method: string,
  url: string,
  payload?: unknown,
  extraHeaders: Record<string, string> = {}
) {
  return app.inject({
    method,
    url,
    headers: {
      ...(payload !== undefined ? { "content-type": "application/json" } : {}),
      ...extraHeaders
    },
    ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {})
  });
}

async function pause(ms = 5) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test("D1 app order becomes a POS basket, is scanned once, completes, and earns 2 coupons + 8 points", async () => {
  const runtime = await setup();
  try {
    const key = randomUUID();
    const created = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", demoOrder, {
      "Idempotency-Key": key, traceparent
    });
    assert.equal(created.statusCode, 201);
    const order = created.json();
    assert.equal(order.total, 88626);
    assert.equal(order.status, "PAY_AT_STORE");
    assert.equal(runtime.omni.prepare("SELECT routing_key FROM outbox WHERE type = 'order.created'").get()?.routing_key, "order.created.MK5");

    await runtime.tick();
    await runtime.tick();
    const beforeReady = await request(runtime.app, runtime.tokens, "pos-adapter", "GET", `/v1/pickups/${order.pickupCode}`);
    assert.equal(beforeReady.statusCode, 409);

    const ready = await request(runtime.app, runtime.tokens, "picker", "POST", `/v1/orders/${order.orderId}/ready`, {});
    assert.equal(ready.statusCode, 200);
    assert.equal(ready.json().status, "READY");
    const readyOrders = await request(runtime.app, runtime.tokens, "picker", "GET", "/v1/stores/MK5/orders?status=READY");
    assert.equal(readyOrders.statusCode, 200);
    assert.equal(readyOrders.json().orders[0].pickupCode, order.pickupCode);
    const basketResponse = await request(runtime.app, runtime.tokens, "pos-adapter", "GET", `/v1/pickups/${order.pickupCode}`);
    assert.equal(basketResponse.statusCode, 200);
    assert.equal(basketResponse.json().status, "POSTED_TO_POS");
    assert.equal(basketResponse.json().items.length, 2);
    const secondScan = await request(runtime.app, runtime.tokens, "pos-adapter", "GET", `/v1/pickups/${order.pickupCode}`);
    assert.equal(secondScan.statusCode, 409);

    const invalidPayment = await request(runtime.app, runtime.tokens, "pos-adapter", "POST", `/v1/orders/${order.orderId}/pay`, {
      method: "cash", amountPaid: order.total - 1
    });
    assert.equal(invalidPayment.statusCode, 422);
    const sale = await request(runtime.app, runtime.tokens, "pos-adapter", "POST", `/v1/orders/${order.orderId}/pay`, {
      method: "cash", amountPaid: order.total + 5000
    });
    assert.equal(sale.statusCode, 200);
    assert.equal(sale.json().changeDue, 5000);
    const payment = runtime.legacyPos.prepare("SELECT METODE AS method, DIBAYAR AS paid, KEMBALI AS changeDue FROM TRX_PAYMENT WHERE KD_PESANAN = ?")
      .get(order.orderId) as { method: string; paid: number; changeDue: number };
    assert.deepEqual({ ...payment }, { method: "cash", paid: order.total + 5000, changeDue: 5000 });
    const report = await request(runtime.app, runtime.tokens, "admin", "GET", `/admin/reports/sales?date=${new Date().toISOString().slice(0, 10)}`);
    assert.equal(report.json().count, 1);
    assert.equal(report.json().total, order.total);
    await runtime.tick();
    const repeatedSale = await request(runtime.app, runtime.tokens, "pos-adapter", "POST", `/v1/orders/${order.orderId}/pay`, {
      method: "cash", amountPaid: order.total + 5000
    });
    assert.equal(repeatedSale.statusCode, 200);
    assert.equal(repeatedSale.json().receiptNo, sale.json().receiptNo);
    assert.equal(runtime.omni.prepare("SELECT payment_status FROM ord_orders WHERE order_id = ?").get(order.orderId)?.payment_status, "PAID");
    const rewards = await request(runtime.app, runtime.tokens, "pos-adapter", "GET", `/v1/orders/${order.orderId}/rewards`);
    assert.equal(rewards.json().status, "COMPLETED");
    assert.equal(rewards.json().rewards.points, 8, JSON.stringify(rewards.json()));
    assert.equal(rewards.json().rewards.coupons, 2);

    const holdCount = runtime.legacyPos.prepare("SELECT COUNT(*) AS count FROM TRX_HOLD WHERE KD_PESANAN = ?").get(order.orderId) as { count: number };
    assert.equal(holdCount.count, 2);
    const stockAfterSale = runtime.omni.prepare("SELECT qty_on_hand, qty_reserved FROM inv_stock WHERE store_id = 'MK5' AND sku = 'SKU-023057'").get() as { qty_on_hand: number; qty_reserved: number };
    assert.equal(stockAfterSale.qty_on_hand, 28);
    assert.equal(stockAfterSale.qty_reserved, 0);
    const pluRows = runtime.legacyPos.prepare("SELECT KD_BRG FROM TRX_HOLD WHERE KD_PESANAN = ? ORDER BY KD_BRG").all(order.orderId) as Array<{ KD_BRG: string }>;
    assert.deepEqual(pluRows.map((row) => row.KD_BRG), ["005546", "023057"]);
    const trace = runtime.omni.prepare("SELECT trace_id FROM trace_events WHERE order_id = ?").all(order.orderId) as Array<{ trace_id: string }>;
    assert.ok(trace.length >= 3);
    assert.ok(trace.every((row) => row.trace_id === "4bf92f3577b34da6a3ce929d0e0e4736"));
  } finally { await runtime.close(); }
});

test("D2 stock and POS outage returns idempotent 202, then retries, DLQs, and replays once", async () => {
  const runtime = await setup();
  try {
    await request(runtime.app, runtime.tokens, "admin", "POST", "/admin/toggles", { inventory: false, posMK5: false });
    const key = randomUUID();
    const first = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", demoOrder, { "Idempotency-Key": key, traceparent });
    assert.equal(first.statusCode, 202);
    assert.deepEqual(first.json(), { orderId: first.json().orderId, status: "PENDING_STOCK", total: 88626 });
    assert.equal(first.json().pickupCode, undefined);
    const duplicate = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", demoOrder, { "Idempotency-Key": key, traceparent });
    assert.equal(duplicate.statusCode, 202);
    assert.deepEqual(duplicate.json(), first.json());

    let adminState = await request(runtime.app, runtime.tokens, "admin", "GET", "/admin/state");
    for (let attempt = 0; attempt < 25 && adminState.json().breakers.MK5 !== "OPEN"; attempt += 1) {
      await runtime.tick();
      adminState = await request(runtime.app, runtime.tokens, "admin", "GET", "/admin/state");
    }
    assert.equal(adminState.json().breakers.MK5, "OPEN");
    await request(runtime.app, runtime.tokens, "admin", "POST", "/admin/toggles", { inventory: true });

    let order = first.json();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await runtime.tick();
      await pause(5);
      const current = await request(runtime.app, runtime.tokens, "customer", "GET", `/v1/orders/${order.orderId}`);
      order = current.json();
      if (order.status !== "PENDING_STOCK") break;
    }
    assert.equal(order.status, "PAY_AT_STORE");
    assert.ok(order.pickupCode);
    const retryState = await request(runtime.app, runtime.tokens, "admin", "GET", "/admin/state");
    const retryMessage = retryState.json().pendingMessages.find((message: { queue: string }) =>
      message.queue === "order.created.MK5"
    );
    assert.ok(retryMessage);
    assert.equal(retryMessage.attempts, 1);
    assert.equal(typeof retryMessage.nextAttemptAt, "number");
    assert.ok(retryMessage.lastError);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      await runtime.tick();
      await pause(5);
      const state = await request(runtime.app, runtime.tokens, "admin", "GET", "/admin/state");
      if (state.json().dlq.length > 0) break;
    }
    let state = await request(runtime.app, runtime.tokens, "admin", "GET", "/admin/state");
    assert.equal(state.json().dlq.length, 1);
    assert.equal(state.json().dlq[0].attempts, 2);
    await request(runtime.app, runtime.tokens, "admin", "POST", "/admin/toggles", { posMK5: true });
    const dlqId = state.json().dlq[0].id;
    const replay = await request(runtime.app, runtime.tokens, "admin", "POST", `/admin/dlq/${dlqId}/replay`, {});
    assert.equal(replay.statusCode, 202);
    await runtime.tick();
    await runtime.tick();
    const count = runtime.legacyPos.prepare("SELECT COUNT(*) AS count FROM TRX_HOLD WHERE KD_PESANAN = ?").get(order.orderId) as { count: number };
    assert.equal(count.count, 2);
    state = await request(runtime.app, runtime.tokens, "admin", "GET", "/admin/state");
    assert.equal(state.json().dlq.length, 0);
  } finally { await runtime.close(); }
});

test("D3 same idempotency key replays the original response; changed content returns 422", async () => {
  const runtime = await setup();
  try {
    const key = randomUUID();
    const first = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", demoOrder, { "Idempotency-Key": key });
    const retry = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", demoOrder, { "Idempotency-Key": key });
    assert.equal(first.statusCode, 201);
    assert.equal(retry.statusCode, 201);
    assert.deepEqual(retry.json(), first.json());
    const changed = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", { ...demoOrder, lines: [{ sku: "SKU-023057", qty: 1 }] }, { "Idempotency-Key": key });
    assert.equal(changed.statusCode, 422);
    assert.equal(changed.headers["content-type"], "application/problem+json; charset=utf-8");
    const orders = runtime.omni.prepare("SELECT COUNT(*) AS count FROM ord_orders").get() as { count: number };
    assert.equal(orders.count, 1);
  } finally { await runtime.close(); }
});

test("D4 WhatsApp translator suggests SKU lines and submits a canonical order", async () => {
  const runtime = await setup();
  try {
    const suggestion = await request(runtime.app, runtime.tokens, "picker", "POST", "/v1/whatsapp/suggestions", { text: "minyak goreng 2, terigu 1" });
    assert.deepEqual(suggestion.json().suggestions.map((item: { product: { sku: string }; qty: number }) => [item.product.sku, item.qty]), [
      ["SKU-005546", 2], ["SKU-700001", 1]
    ]);
    const naturalOrder = await request(runtime.app, runtime.tokens, "picker", "POST", "/v1/whatsapp/suggestions", {
      text: "2x minyak goreng, gula sebanyak 3, 1 beras"
    });
    assert.deepEqual(naturalOrder.json().suggestions.map((item: { product: { sku: string }; qty: number }) => [item.product.sku, item.qty]), [
      ["SKU-005546", 2], ["SKU-700002", 3], ["SKU-023057", 1]
    ]);
    const created = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", {
      ...demoOrder,
      channel: "whatsapp",
      lines: suggestion.json().suggestions.map((item: { product: { sku: string }; qty: number }) => ({ sku: item.product.sku, qty: item.qty }))
    }, { "Idempotency-Key": randomUUID() });
    assert.equal(created.statusCode, 201);
    assert.equal(runtime.omni.prepare("SELECT channel FROM ord_orders WHERE order_id = ?").get(created.json().orderId)?.channel, "whatsapp");
  } finally { await runtime.close(); }
});

test("D5 exactly one of 20 concurrent orders reserves the final MK5 unit, 19 return RFC problem 409", async () => {
  const runtime = await setup();
  try {
    const attempts = await Promise.all(Array.from({ length: 20 }, (_, index) => request(
      runtime.app,
      runtime.tokens,
      "customer",
      "POST",
      "/v1/orders",
      { ...demoOrder, lines: [{ sku: "SKU-700001", qty: 1 }], customerRef: `M-${String(index + 1).padStart(6, "0")}` },
      { "Idempotency-Key": randomUUID() }
    )));
    assert.equal(attempts.filter((result) => result.statusCode === 201).length, 1);
    const rejected = attempts.filter((result) => result.statusCode === 409);
    assert.equal(rejected.length, 19);
    assert.ok(rejected.every((result) => result.headers["content-type"] === "application/problem+json; charset=utf-8"));
    assert.ok(rejected.every((result) => result.json().type.endsWith("/out-of-stock")));
  } finally { await runtime.close(); }
});

test("D6 schema and store validation fail with 422 before order or outbox creation", async () => {
  const runtime = await setup();
  try {
    const badQty = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", {
      ...demoOrder, lines: [{ sku: "SKU-023057", qty: 0 }]
    }, { "Idempotency-Key": randomUUID() });
    assert.equal(badQty.statusCode, 422);
    assert.match(String(badQty.headers["content-type"]), /^application\/problem\+json/);
    const badStore = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", {
      ...demoOrder, storeId: "NOT-A-STORE"
    }, { "Idempotency-Key": randomUUID() });
    assert.equal(badStore.statusCode, 422);
    const orders = runtime.omni.prepare("SELECT COUNT(*) AS count FROM ord_orders").get() as { count: number };
    const outbox = runtime.omni.prepare("SELECT COUNT(*) AS count FROM outbox").get() as { count: number };
    assert.equal(orders.count, 0);
    assert.equal(outbox.count, 0);
  } finally { await runtime.close(); }
});

test("order CRUD lists and reads orders, edits reserved items atomically, and deletes by cancellation", async () => {
  const runtime = await setup();
  try {
    const created = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", {
      ...demoOrder,
      lines: [{ sku: "SKU-023057", qty: 1 }]
    }, { "Idempotency-Key": randomUUID() });
    assert.equal(created.statusCode, 201);
    const orderId = created.json().orderId as string;

    const listed = await request(runtime.app, runtime.tokens, "customer", "GET", "/v1/orders?customerRef=M-000001");
    assert.equal(listed.statusCode, 200);
    assert.equal(listed.json().orders[0].orderId, orderId);
    const detail = await request(runtime.app, runtime.tokens, "customer", "GET", `/v1/orders/${orderId}`);
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.json().lines[0].qty, 1);

    const updated = await request(runtime.app, runtime.tokens, "customer", "PATCH", `/v1/orders/${orderId}`, {
      lines: [{ sku: "SKU-023057", qty: 2 }, { sku: "SKU-005546", qty: 1 }]
    });
    assert.equal(updated.statusCode, 200);
    assert.equal(updated.json().total, 88626);
    assert.deepEqual(updated.json().lines.map((line: { sku: string; qty: number }) => [line.sku, line.qty]), [
      ["SKU-005546", 1], ["SKU-023057", 2]
    ]);

    const outOfStock = await request(runtime.app, runtime.tokens, "customer", "PATCH", `/v1/orders/${orderId}`, {
      lines: [{ sku: "SKU-700001", qty: 2 }]
    });
    assert.equal(outOfStock.statusCode, 409);
    assert.equal((await request(runtime.app, runtime.tokens, "customer", "GET", `/v1/orders/${orderId}`)).json().total, 88626);

    await runtime.tick();
    assert.deepEqual(runtime.pos.loadBasket(orderId).map((line) => [line.sku, line.qty]), [
      ["SKU-005546", 1], ["SKU-023057", 2]
    ]);

    const key = randomUUID();
    const deleted = await request(runtime.app, runtime.tokens, "customer", "DELETE", `/v1/orders/${orderId}`, undefined, {
      "Idempotency-Key": key
    });
    assert.equal(deleted.statusCode, 202);
    assert.equal(deleted.json().status, "CANCELLED");
    const replay = await request(runtime.app, runtime.tokens, "customer", "DELETE", `/v1/orders/${orderId}`, undefined, {
      "Idempotency-Key": key
    });
    assert.equal(replay.statusCode, 202);
    assert.equal(replay.json().status, "CANCELLED");
    await runtime.tick();
    const reserved = runtime.omni.prepare(`
      SELECT SUM(qty_reserved) AS qty FROM inv_stock
      WHERE store_id = 'MK5' AND sku IN ('SKU-023057', 'SKU-005546')
    `).get() as { qty: number };
    assert.equal(reserved.qty, 0);
    assert.equal(runtime.legacyPos.prepare("SELECT COUNT(*) AS count FROM TRX_HOLD WHERE KD_PESANAN = ? AND STATUS = 'HELD'").get(orderId)?.count, 0);
    assert.equal((await request(runtime.app, runtime.tokens, "customer", "GET", `/v1/orders/${orderId}`)).json().status, "CANCELLED");
  } finally { await runtime.close(); }
});

test("outbox relay resumes without losing events; duplicate order.created delivery leaves one POS basket", async () => {
  const runtime = await setup();
  try {
    await request(runtime.app, runtime.tokens, "admin", "POST", "/admin/toggles", { outboxRelay: false });
    const created = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", demoOrder, { "Idempotency-Key": randomUUID() });
    await runtime.tick();
    assert.equal(runtime.legacyPos.prepare("SELECT COUNT(*) AS count FROM TRX_HOLD").get()?.count, 0);
    await request(runtime.app, runtime.tokens, "admin", "POST", "/admin/toggles", { outboxRelay: true });
    await runtime.tick();
    const outbox = runtime.omni.prepare("SELECT payload FROM outbox WHERE type = 'order.created'").get() as { payload: string };
    const event = JSON.parse(outbox.payload);
    await runtime.pos.receiveOrderCreated(event);
    await runtime.pos.receiveOrderCreated(event);
    const count = runtime.legacyPos.prepare("SELECT COUNT(*) AS count FROM TRX_HOLD WHERE KD_PESANAN = ?").get(created.json().orderId) as { count: number };
    assert.equal(count.count, 2);
    const inboxCount = runtime.legacyPos.prepare("SELECT COUNT(*) AS count FROM INBOX_EVENT WHERE EVENT_ID = ?").get(event.id) as { count: number };
    assert.equal(inboxCount.count, 1);
  } finally { await runtime.close(); }
});

test("a stuck MK5 queue does not block delivery to MK1", async () => {
  const runtime = await setup();
  try {
    await request(runtime.app, runtime.tokens, "admin", "POST", "/admin/toggles", { posMK5: false });
    const mk5 = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", demoOrder, { "Idempotency-Key": randomUUID() });
    const mk1 = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", { ...demoOrder, storeId: "MK1" }, { "Idempotency-Key": randomUUID() });
    assert.equal(mk5.statusCode, 201);
    assert.equal(mk1.statusCode, 201);
    await runtime.tick();
    const mk1Rows = runtime.legacyPos.prepare("SELECT COUNT(*) AS count FROM TRX_HOLD WHERE KD_PESANAN = ?").get(mk1.json().orderId) as { count: number };
    const mk5Rows = runtime.legacyPos.prepare("SELECT COUNT(*) AS count FROM TRX_HOLD WHERE KD_PESANAN = ?").get(mk5.json().orderId) as { count: number };
    assert.equal(mk1Rows.count, 2);
    assert.equal(mk5Rows.count, 0);
  } finally { await runtime.close(); }
});

test("saga cancellation releases its stock reservation", async () => {
  const runtime = await setup();
  try {
    const created = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", {
      ...demoOrder, lines: [{ sku: "SKU-023057", qty: 1 }]
    }, { "Idempotency-Key": randomUUID() });
    const reservedBefore = runtime.omni.prepare("SELECT qty_reserved FROM inv_stock WHERE store_id = 'MK5' AND sku = 'SKU-023057'").get() as { qty_reserved: number };
    assert.equal(reservedBefore.qty_reserved, 1);
    const cancellationKey = randomUUID();
    const cancelled = await request(runtime.app, runtime.tokens, "customer", "POST", `/v1/orders/${created.json().orderId}/cancellations`, {}, {
      "Idempotency-Key": cancellationKey
    });
    assert.equal(cancelled.statusCode, 202);
    assert.equal(cancelled.json().status, "CANCELLED");
    const replay = await request(runtime.app, runtime.tokens, "customer", "POST", `/v1/orders/${created.json().orderId}/cancellations`, {}, {
      "Idempotency-Key": cancellationKey
    });
    assert.equal(replay.statusCode, 202);
    const reservedAfter = runtime.omni.prepare("SELECT qty_reserved FROM inv_stock WHERE store_id = 'MK5' AND sku = 'SKU-023057'").get() as { qty_reserved: number };
    assert.equal(reservedAfter.qty_reserved, 0);
    assert.equal(runtime.omni.prepare("SELECT status FROM inv_reservations WHERE order_id = ?").get(created.json().orderId)?.status, "released");
  } finally { await runtime.close(); }
});

test("partial picking releases the missing SKU and synchronizes the POS basket", async () => {
  const runtime = await setup();
  try {
    const created = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", demoOrder, { "Idempotency-Key": randomUUID() });
    await runtime.tick();
    await runtime.tick();
    const partial = await request(runtime.app, runtime.tokens, "picker", "POST", `/v1/orders/${created.json().orderId}/ready`, {
      partial: true,
      missingSkus: ["SKU-005546"]
    });
    assert.equal(partial.statusCode, 200);
    assert.equal(partial.json().status, "PARTIAL");
    assert.equal(partial.json().total, 60000);
    assert.deepEqual(partial.json().unavailableLines, [{
      sku: "SKU-005546", name: "Minyak Goreng 1 L", qty: 1, price: 28626
    }]);
    await runtime.tick();
    assert.equal(runtime.omni.prepare("SELECT COUNT(*) AS count FROM ord_order_lines WHERE order_id = ?").get(created.json().orderId)?.count, 1);
    assert.equal(runtime.omni.prepare("SELECT qty_reserved FROM inv_stock WHERE store_id = 'MK5' AND sku = 'SKU-005546'").get()?.qty_reserved, 0);
    assert.equal(runtime.legacyPos.prepare("SELECT COUNT(*) AS count FROM TRX_HOLD WHERE KD_PESANAN = ?").get(created.json().orderId)?.count, 1);
    const decision = await request(runtime.app, runtime.tokens, "customer", "POST", `/v1/orders/${created.json().orderId}/partial-decision`, { decision: "continue" });
    assert.equal(decision.json().order.status, "READY");
    assert.equal(decision.json().refundAmount, 0);
    const qr = await request(runtime.app, runtime.tokens, "pos-adapter", "GET", `/v1/pickups/${created.json().pickupCode}/qr`);
    assert.equal(qr.statusCode, 200);
    assert.match(String(qr.headers["content-type"]), /image\/svg\+xml/);
    assert.match(qr.body, /<svg/);
    const customerOrders = await request(runtime.app, runtime.tokens, "customer", "GET", "/v1/orders?customerRef=M-000001");
    assert.deepEqual(customerOrders.json().orders[0].unavailableLines, partial.json().unavailableLines);
    const basket = await request(runtime.app, runtime.tokens, "pos-adapter", "GET", `/v1/pickups/${created.json().pickupCode}`);
    assert.equal(basket.json().items.length, 1);
    assert.equal(basket.json().total, 60000);
  } finally { await runtime.close(); }
});

test("customer can request a simulated refund after partial picking", async () => {
  const runtime = await setup();
  try {
    const created = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/orders", {
      ...demoOrder, paymentMethod: "qris"
    }, { "Idempotency-Key": randomUUID() });
    await runtime.tick();
    await runtime.tick();
    const partial = await request(runtime.app, runtime.tokens, "picker", "POST", `/v1/orders/${created.json().orderId}/ready`, {
      partial: true, missingSkus: ["SKU-005546"]
    });
    assert.equal(partial.json().status, "PARTIAL");
    const resolution = await request(runtime.app, runtime.tokens, "customer", "POST",
      `/v1/orders/${created.json().orderId}/partial-decision`, { decision: "refund" });
    assert.equal(resolution.statusCode, 200);
    assert.equal(resolution.json().order.status, "REFUND");
    assert.equal(resolution.json().refundAmount, created.json().total);
    assert.equal(runtime.omni.prepare("SELECT payment_status AS status, refund_amount AS amount FROM ord_orders WHERE order_id = ?")
      .get(created.json().orderId)?.status, "REFUNDED");
    assert.equal(runtime.omni.prepare("SELECT qty_reserved FROM inv_stock WHERE store_id = 'MK5' AND sku = 'SKU-023057'")
      .get()?.qty_reserved, 0);
  } finally { await runtime.close(); }
});

test("privacy requests can be created, listed, and resolved in the demo workflow", async () => {
  const runtime = await setup();
  try {
    const created = await request(runtime.app, runtime.tokens, "customer", "POST", "/v1/privacy/requests", {
      memberRef: "M-000001", requestType: "ACCESS"
    });
    assert.equal(created.statusCode, 201);
    assert.equal(created.json().status, "OPEN");
    const listed = await request(runtime.app, runtime.tokens, "customer", "GET", "/v1/privacy/requests?memberRef=M-000001");
    assert.equal(listed.json().requests[0].requestId, created.json().requestId);
    const adminList = await request(runtime.app, runtime.tokens, "admin", "GET", "/admin/privacy/requests");
    assert.equal(adminList.json().requests.length, 1);
    const resolved = await request(runtime.app, runtime.tokens, "admin", "POST",
      `/admin/privacy/requests/${created.json().requestId}/resolve`, { decision: "COMPLETED" });
    assert.equal(resolved.json().status, "COMPLETED");
    const shadow = await request(runtime.app, runtime.tokens, "admin", "POST", "/admin/toggles", { shadowMode: true });
    assert.equal(shadow.json().toggles.find((toggle: { name: string }) => toggle.name === "shadow-mode").enabled, 1);
    const closed = await request(runtime.app, runtime.tokens, "admin", "POST",
      `/admin/privacy/requests/${created.json().requestId}/resolve`, { decision: "REJECTED" });
    assert.equal(closed.statusCode, 409);
  } finally { await runtime.close(); }
});
