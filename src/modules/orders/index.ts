import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CatalogModule } from "../catalog/index.js";
import type { InventoryModule } from "../inventory/index.js";
import type { CloudEvent, MessageBus } from "../../messaging/bus.js";
import { canTransition, type OrderStatus } from "./state-machine.js";
import type { Observability } from "../../observability/index.js";

export interface OrderRequest {
  channel: string;
  storeId: string;
  customerRef?: string;
  lines: Array<{ sku: string; qty: number }>;
  paymentMethod: string;
}

export interface OrderResponse {
  orderId: string;
  status: OrderStatus;
  pickupCode?: string;
  total: number;
}

export interface OrderLine {
  sku: string;
  name: string;
  qty: number;
  price: number;
}

export interface OrderRecord extends OrderResponse {
  channel: string;
  storeId: string;
  customerRef?: string;
  paymentMethod: string;
  traceId: string;
  createdAt: string;
  lines: OrderLine[];
  unavailableLines?: OrderLine[];
  refundAmount?: number;
}

export class OrderHub {
  constructor(
    private readonly db: DatabaseSync,
    private readonly catalog: CatalogModule,
    private readonly inventory: InventoryModule,
    private readonly bus: MessageBus,
    private readonly observability: Observability
  ) {}

  create(request: OrderRequest, key: string, traceparent: string): { statusCode: number; body: OrderResponse; replayed: boolean } {
    const requestHash = createHash("sha256").update(stableStringify(request)).digest("hex");
    const existing = this.db.prepare(
      "SELECT request_hash, response_status, response_body, created_at FROM gw_idempotency_keys WHERE key = ?"
    ).get(key) as { request_hash: string; response_status: number; response_body: string; created_at: string } | undefined;
    if (existing) {
      const createdAt = Date.parse(existing.created_at);
      if (Number.isFinite(createdAt) && Date.now() - createdAt <= 24 * 60 * 60 * 1000) {
        if (existing.request_hash !== requestHash) throw new OrderError(422, "idempotency-key-reused", "Idempotency-Key sudah digunakan dengan isi berbeda.");
        return { statusCode: existing.response_status, body: JSON.parse(existing.response_body) as OrderResponse, replayed: true };
      }
      this.db.prepare("DELETE FROM gw_idempotency_keys WHERE key = ?").run(key);
    }

    const aggregatedLines = aggregateLines(request.lines);
    const pricedLines = aggregatedLines.map((line) => {
      const product = this.catalog.get(line.sku);
      if (!product) throw new OrderError(422, "unknown-sku", `SKU ${line.sku} tidak ditemukan.`);
      return { ...line, price: product.price, name: product.name };
    });
    const total = pricedLines.reduce((sum, line) => sum + line.qty * line.price, 0);
    const orderId = `ORD-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString("hex").toUpperCase()}`;
    const traceId = parseTraceId(traceparent);
    const reservation = this.inventory.reserve(orderId, request.storeId, aggregatedLines);
    if (reservation.kind === "out-of-stock") {
      throw new OrderError(
        409,
        "out-of-stock",
        `SKU ${reservation.sku} tersisa ${reservation.available} di gerai ${request.storeId}, diminta ${reservation.requested}.`
      );
    }
    const pending = reservation.kind === "unavailable";
    const initialStatus: OrderStatus = pending
      ? "PENDING_STOCK"
      : request.paymentMethod === "pay_at_store" || request.paymentMethod === "cod" ? "PAY_AT_STORE" : "PAID";
    const pickupCode = pending ? null : `${randomBytes(2).toString("hex").toUpperCase()}-${request.storeId}`;
    const body: OrderResponse = {
      orderId,
      status: initialStatus,
      ...(pickupCode ? { pickupCode } : {}),
      total
    };
    const now = new Date().toISOString();
    const event = this.orderCreatedEvent(orderId, request, pricedLines, traceId, traceparent);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`
        INSERT INTO ord_orders
          (order_id, channel, store_id, customer_ref, payment_method, status, pickup_code, total, created_at, trace_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(orderId, request.channel, request.storeId, request.customerRef ?? null, request.paymentMethod, initialStatus, pickupCode, total, now, traceId);
      for (const line of pricedLines) {
        this.db.prepare("INSERT INTO ord_order_lines VALUES (?, ?, ?, ?)")
          .run(orderId, line.sku, line.qty, line.price);
      }
      this.recordStatus(orderId, null, initialStatus, pending ? "inventory-unavailable" : "order-created");
      this.observability.trace(traceId, orderId, "order-hub", "order.accepted");
      if (!pending) {
        this.writeOutbox(event, `order.created.${request.storeId}`);
        this.writeStockEvent("stock.reserved", orderId, request.storeId, traceId, traceparent);
      }
      this.db.prepare(`
        INSERT INTO gw_idempotency_keys (key, request_hash, response_status, response_body, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(key, requestHash, pending ? 202 : 201, JSON.stringify(body), now);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (!pending) this.inventory.release(orderId);
      throw error;
    }
    return { statusCode: pending ? 202 : 201, body, replayed: false };
  }

  retryPendingOrders(): number {
    const pending = this.db.prepare(`
      SELECT order_id, store_id, channel, customer_ref, payment_method, trace_id
      FROM ord_orders WHERE status = 'PENDING_STOCK' ORDER BY created_at
    `).all() as Array<{
      order_id: string; store_id: string; channel: string; customer_ref: string | null;
      payment_method: string; trace_id: string
    }>;
    let updated = 0;
    for (const order of pending) {
      const lines = this.db.prepare("SELECT sku, qty FROM ord_order_lines WHERE order_id = ?")
        .all(order.order_id).map((row) => ({ sku: String(row.sku), qty: Number(row.qty) }));
      const reservation = this.inventory.reserve(order.order_id, order.store_id, lines);
      if (reservation.kind !== "reserved") continue;
      const target: OrderStatus = order.payment_method === "pay_at_store" || order.payment_method === "cod" ? "PAY_AT_STORE" : "PAID";
      const pickupCode = `${randomBytes(2).toString("hex").toUpperCase()}-${order.store_id}`;
      const request: OrderRequest = {
        channel: order.channel,
        storeId: order.store_id,
        customerRef: order.customer_ref ?? undefined,
        paymentMethod: order.payment_method,
        lines
      };
      const linesWithPrice = lines.map((line) => {
        const product = this.catalog.get(line.sku);
        if (!product) throw new Error(`Catalog product disappeared: ${line.sku}`);
        return { ...line, price: product.price, name: product.name };
      });
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.prepare("UPDATE ord_orders SET status = ?, pickup_code = ? WHERE order_id = ? AND status = 'PENDING_STOCK'")
          .run(target, pickupCode, order.order_id);
        this.recordStatus(order.order_id, "PENDING_STOCK", target, "inventory-reserved");
        this.writeOutbox(this.orderCreatedEvent(
          order.order_id,
          request,
          linesWithPrice,
          order.trace_id,
          makeTraceparent(order.trace_id)
        ), `order.created.${order.store_id}`);
        this.writeStockEvent(
          "stock.reserved", order.order_id, order.store_id, order.trace_id, makeTraceparent(order.trace_id)
        );
        this.db.exec("COMMIT");
        updated += 1;
      } catch (error) {
        this.db.exec("ROLLBACK");
        this.inventory.release(order.order_id);
        throw error;
      }
    }
    return updated;
  }

  get(orderId: string): OrderRecord | undefined {
    const row = this.db.prepare(`
      SELECT order_id AS orderId, channel, store_id AS storeId, customer_ref AS customerRef,
        payment_method AS paymentMethod, status, pickup_code AS pickupCode, total,
        trace_id AS traceId, created_at AS createdAt, unavailable_lines AS unavailableLines,
        refund_amount AS refundAmount
      FROM ord_orders WHERE order_id = ?
    `).get(orderId) as (Omit<OrderRecord, "lines" | "unavailableLines"> & { unavailableLines: string }) | undefined;
    if (!row) return undefined;
    const { unavailableLines: unavailableLinesJson, ...orderFields } = row;
    const lineRows = this.db.prepare(`
      SELECT l.sku, p.name, l.qty, l.price_at_order AS price
      FROM ord_order_lines l JOIN catalog_products p ON p.sku = l.sku
      WHERE l.order_id = ? ORDER BY l.sku
    `).all(orderId);
    const lines: OrderLine[] = lineRows.map((line) => ({
      sku: String(line.sku),
      name: String(line.name),
      qty: Number(line.qty),
      price: Number(line.price)
    }));
    const unavailableLines = JSON.parse(unavailableLinesJson) as OrderLine[];
    return {
      ...orderFields,
      lines,
      ...(unavailableLines.length ? { unavailableLines } : {}),
      customerRef: orderFields.customerRef ?? undefined
    };
  }

  listForCustomer(customerRef: string): OrderRecord[] {
    const orders = this.db.prepare(`
      SELECT order_id FROM ord_orders
      WHERE customer_ref = ? ORDER BY created_at DESC LIMIT 100
    `).all(customerRef) as Array<{ order_id: string }>;
    return orders.map(({ order_id }) => this.get(order_id)).filter((order): order is OrderRecord => Boolean(order));
  }

  updateLines(orderId: string, requestedLines: Array<{ sku: string; qty: number }>): OrderRecord {
    const order = this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (order.status !== "PAY_AT_STORE" && order.status !== "PAID") {
      throw new OrderError(409, "order-not-editable", "Item hanya dapat diubah sebelum picking dimulai.");
    }

    const lines = aggregateLines(requestedLines);
    if (lines.length === 0) throw new OrderError(422, "empty-order", "Pesanan harus memiliki minimal satu item.");
    const pricedLines = lines.map((line) => {
      const product = this.catalog.get(line.sku);
      if (!product) throw new OrderError(422, "unknown-sku", `SKU ${line.sku} tidak ditemukan.`);
      return { ...line, price: product.price, name: product.name };
    });
    const total = pricedLines.reduce((sum, line) => sum + line.qty * line.price, 0);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const current = this.db.prepare("SELECT status FROM ord_orders WHERE order_id = ?")
        .get(orderId) as { status: OrderStatus } | undefined;
      if (!current) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
      if (current.status !== "PAY_AT_STORE" && current.status !== "PAID") {
        throw new OrderError(409, "order-not-editable", "Item hanya dapat diubah sebelum picking dimulai.");
      }

      const reservation = this.inventory.replaceReservationInTransaction(orderId, order.storeId, lines);
      if (reservation.kind === "out-of-stock") {
        throw new OrderError(
          409,
          "out-of-stock",
          `SKU ${reservation.sku} tersisa ${reservation.available} di gerai ${order.storeId}, diminta ${reservation.requested}.`
        );
      }
      if (reservation.kind === "unavailable") {
        throw new OrderError(503, "inventory-unavailable", "Modul stok sedang tidak tersedia.");
      }

      this.db.prepare("DELETE FROM ord_order_lines WHERE order_id = ?").run(orderId);
      const insertLine = this.db.prepare("INSERT INTO ord_order_lines VALUES (?, ?, ?, ?)");
      for (const line of pricedLines) insertLine.run(orderId, line.sku, line.qty, line.price);
      this.db.prepare("UPDATE ord_orders SET total = ? WHERE order_id = ?").run(total, orderId);

      const event = this.event("order.updated", orderId, order.traceId, {
        orderId,
        storeId: order.storeId,
        total,
        lines: pricedLines.map(({ sku, qty, price }) => ({ sku, qty, price }))
      });
      this.writeOutbox(event, `order.created.${order.storeId}`);
      this.writeStockEvent("stock.reserved", orderId, order.storeId, order.traceId, event.traceparent);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }

    this.observability.trace(order.traceId, orderId, "order-hub", "order.updated");
    const updated = this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after update: ${orderId}`);
    return updated;
  }

  listForStore(storeId: string, statuses: string[]): OrderRecord[] {
    const allowed = statuses.filter((status) =>
      ["PENDING_STOCK", "CREATED", "PAY_AT_STORE", "PAID", "PICKING", "PARTIAL", "READY"].includes(status)
    );
    if (allowed.length === 0) return [];
    const orders = this.db.prepare(`
      SELECT order_id FROM ord_orders WHERE store_id = ?
        AND status IN (${allowed.map(() => "?").join(",")}) ORDER BY created_at
    `).all(storeId, ...allowed) as Array<{ order_id: string }>;
    return orders.map(({ order_id }) => this.get(order_id)).filter((order): order is OrderRecord => Boolean(order));
  }

  markReady(orderId: string, partial = false, missingSkus: string[] = []): OrderRecord {
    const order = this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    const uniqueMissing = [...new Set(missingSkus)];
    if (partial && uniqueMissing.length === 0) {
      throw new OrderError(422, "missing-lines-required", "Pilih minimal satu SKU yang tidak tersedia.");
    }
    if (!partial && uniqueMissing.length > 0) {
      throw new OrderError(422, "unexpected-missing-lines", "missingSkus hanya boleh dikirim untuk pesanan PARTIAL.");
    }
    if (uniqueMissing.some((sku) => !order.lines.some((line) => line.sku === sku))) {
      throw new OrderError(422, "unknown-missing-line", "SKU yang ditandai kosong tidak ada pada pesanan.");
    }
    const remainingLines = order.lines.filter((line) => !uniqueMissing.includes(line.sku));
    if (partial && remainingLines.length === 0) {
      throw new OrderError(422, "empty-partial-order", "Pesanan PARTIAL harus memiliki minimal satu barang.");
    }
    const next: OrderStatus = partial ? "PARTIAL" : "READY";
    let from = order.status;
    if (from === "PAY_AT_STORE" || from === "PAID" || from === "CREATED") {
      if (!canTransition(from, "PICKING")) {
        throw new OrderError(409, "invalid-order-state", `Status ${from} tidak dapat diproses picker.`);
      }
      from = "PICKING";
    }
    if (!canTransition(from, next)) throw new OrderError(409, "invalid-order-state", `Status ${from} tidak dapat diubah menjadi ${next}.`);
    const remainingTotal = remainingLines.reduce((sum, line) => sum + line.qty * line.price, 0);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (partial) {
        const unavailableLines = [
          ...(order.unavailableLines ?? []),
          ...order.lines.filter((line) => uniqueMissing.includes(line.sku))
        ];
        this.inventory.releaseInTransaction(orderId, uniqueMissing);
        const deleteLine = this.db.prepare("DELETE FROM ord_order_lines WHERE order_id = ? AND sku = ?");
        for (const sku of uniqueMissing) deleteLine.run(orderId, sku);
        this.db.prepare("UPDATE ord_orders SET total = ?, unavailable_lines = ? WHERE order_id = ?")
          .run(remainingTotal, JSON.stringify(unavailableLines), orderId);
      }
      if (from !== order.status) this.changeStatus(orderId, order.status, "PICKING", "picker-started");
      this.changeStatus(orderId, from, next, partial ? "picker-partial" : "picker-ready");
      if (partial) {
        const partialEvent = this.event("order.partial", orderId, order.traceId, {
          orderId, storeId: order.storeId, missingSkus: uniqueMissing
        });
        this.writeOutbox(partialEvent, `order.created.${order.storeId}`);
        this.writeStockEvent("stock.released", orderId, order.storeId, order.traceId, makeTraceparent(order.traceId), uniqueMissing);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    const updated = this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after update: ${orderId}`);
    if (partial) {
      this.observability.trace(updated.traceId, orderId, "inventory", "stock.released", uniqueMissing.join(","));
    } else {
      const event = this.event("order.ready", orderId, updated.traceId, {
        orderId, storeId: updated.storeId, pickupCode: updated.pickupCode
      });
      this.bus.publish(`order.ready.${updated.storeId}`, event);
      this.observability.trace(updated.traceId, orderId, "order-hub", "order.ready");
    }
    return updated;
  }

  resolvePartial(
    orderId: string,
    decision: "continue" | "refund"
  ): { order: OrderRecord; refundAmount: number } {
    const order = this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (order.status !== "PARTIAL") {
      throw new OrderError(409, "partial-decision-not-available", "Pesanan tidak menunggu keputusan barang kosong.");
    }
    if (decision === "continue") return { order: this.markReady(orderId), refundAmount: 0 };

    const unavailableTotal = (order.unavailableLines ?? [])
      .reduce((sum, line) => sum + line.qty * line.price, 0);
    const refundAmount = ["pay_at_store", "cod"].includes(order.paymentMethod)
      ? 0
      : order.total + unavailableTotal;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.changeStatus(orderId, "PARTIAL", "REFUND", "customer-partial-refund");
      this.db.prepare("UPDATE ord_orders SET payment_status = ?, refund_amount = ? WHERE order_id = ?")
        .run(refundAmount > 0 ? "REFUNDED" : "UNPAID", refundAmount, orderId);
      this.inventory.releaseInTransaction(orderId);
      this.writeStockEvent(
        "stock.released", orderId, order.storeId, order.traceId, makeTraceparent(order.traceId)
      );
      this.writeOutbox(this.event("order.cancelled", orderId, order.traceId, {
        orderId, storeId: order.storeId
      }), `order.created.${order.storeId}`);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.observability.trace(order.traceId, orderId, "order-hub", "customer.partial-refund");
    const updated = this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after partial refund: ${orderId}`);
    return { order: updated, refundAmount };
  }

  getPickup(pickupCode: string): OrderRecord {
    const row = this.db.prepare("SELECT order_id FROM ord_orders WHERE pickup_code = ?").get(pickupCode) as { order_id: string } | undefined;
    if (!row) throw new OrderError(404, "pickup-not-found", "Kode ambil tidak ditemukan.");
    const order = this.get(row.order_id);
    if (!order) throw new Error(`Order missing for pickup: ${pickupCode}`);
    if (order.status !== "READY") {
      const alreadyUsed = ["POSTED_TO_POS", "COMPLETED"].includes(order.status);
      throw new OrderError(409, alreadyUsed ? "pickup-already-used" : "pickup-not-ready",
        alreadyUsed ? "Kode ambil sudah digunakan." : "Pesanan belum READY.");
    }
    return order;
  }

  markPickupScanned(orderId: string): OrderRecord {
    const order = this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (order.status !== "READY") {
      throw new OrderError(409, "pickup-already-used", "Kode ambil sudah digunakan atau belum READY.");
    }
    this.changeStatus(order.orderId, "READY", "POSTED_TO_POS", "cashier-scanned-pickup");
    const updated = this.get(order.orderId);
    if (!updated) throw new Error(`Order disappeared after pickup: ${order.orderId}`);
    return updated;
  }

  recordPayment(orderId: string): OrderRecord {
    const order = this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (order.status !== "POSTED_TO_POS" && order.status !== "COMPLETED") {
      throw new OrderError(409, "invalid-order-state", "Pembayaran hanya dapat dicatat setelah pesanan dimuat ke POS.");
    }
    this.db.prepare("UPDATE ord_orders SET payment_status = 'PAID' WHERE order_id = ?").run(orderId);
    const updated = this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after payment: ${orderId}`);
    return updated;
  }

  recordPostedToPos(event: CloudEvent): void {
    const data = event.data as { orderId: string };
    const order = this.get(data.orderId);
    if (!order) return;
    this.observability.trace(order.traceId, order.orderId, "order-hub", "order.posted_to_pos-recorded");
  }

  recordStockEvent(event: CloudEvent): void {
    const data = event.data as { orderId: string };
    const order = this.get(data.orderId);
    if (!order) return;
    this.observability.trace(order.traceId, order.orderId, "inventory", event.type);
  }

  completeSale(event: CloudEvent): void {
    const data = event.data as { orderId: string; receiptNo: string; customerRef?: string; total: number };
    const order = this.get(data.orderId);
    if (!order || order.status === "COMPLETED") return;
    if (!canTransition(order.status, "COMPLETED")) {
      throw new Error(`Sale received for order ${order.orderId} in state ${order.status}`);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.changeStatus(order.orderId, order.status, "COMPLETED", `sale-${data.receiptNo}`);
      this.inventory.commitSaleInTransaction(order.orderId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.observability.trace(order.traceId, order.orderId, "order-hub", "sale.completed");
  }

  getTimeline(orderId: string): Array<Record<string, unknown>> {
    return this.db.prepare(`
      SELECT from_status AS from, to_status AS to, at, reason
      FROM ord_status_history WHERE order_id = ? ORDER BY id
    `).all(orderId) as Array<Record<string, unknown>>;
  }

  cancel(orderId: string): OrderRecord {
    const order = this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (!canTransition(order.status, "CANCELLED")) {
      throw new OrderError(409, "invalid-order-state", `Pesanan berstatus ${order.status} tidak dapat dibatalkan.`);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.changeStatus(orderId, order.status, "CANCELLED", "customer-cancelled");
      this.inventory.releaseInTransaction(orderId);
      this.writeStockEvent("stock.released", orderId, order.storeId, order.traceId, makeTraceparent(order.traceId));
      const event = this.event("order.cancelled", orderId, order.traceId, {
        orderId, storeId: order.storeId
      });
      this.writeOutbox(event, `order.created.${order.storeId}`);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.observability.trace(order.traceId, orderId, "inventory", "stock.released");
    const updated = this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after cancellation: ${orderId}`);
    return updated;
  }

  getDashboard(): Record<string, unknown> {
    const counts = this.db.prepare("SELECT status, COUNT(*) AS count FROM ord_orders GROUP BY status").all();
    const queues = this.db.prepare(`
      SELECT queue, COUNT(*) AS count FROM bus_messages GROUP BY queue ORDER BY queue
    `).all();
    const pendingMessages = this.db.prepare(`
      SELECT id, queue, event_id AS eventId, attempts,
        next_attempt_at AS nextAttemptAt, last_error AS lastError
      FROM bus_messages WHERE status = 'pending'
      ORDER BY next_attempt_at, queue LIMIT 100
    `).all();
    const dlq = this.db.prepare(`
      SELECT id, queue, event_id AS eventId, attempts, last_error AS lastError, moved_at AS movedAt
      FROM bus_dlq ORDER BY moved_at DESC
    `).all();
    const toggles = this.db.prepare("SELECT name, enabled FROM app_toggles").all();
    const outbox = this.db.prepare(`
      SELECT COUNT(*) AS pending FROM outbox WHERE published_at IS NULL
    `).get();
    const recentOrderIds = this.db.prepare(`
      SELECT order_id AS orderId FROM ord_orders ORDER BY created_at DESC LIMIT 50
    `).all() as Array<{ orderId: string }>;
    const recentOrders = recentOrderIds
      .map(({ orderId }) => this.get(orderId))
      .filter((order): order is OrderRecord => Boolean(order));
    return { counts, queues, pendingMessages, dlq, toggles, outbox, recentOrders, breakers: Object.fromEntries(
      (this.db.prepare("SELECT store_id FROM ref_stores").all() as Array<{ store_id: string }>)
        .map(({ store_id }) => [store_id, this.inventory.breakerState(store_id)])
    ) };
  }

  private orderCreatedEvent(
    orderId: string,
    request: OrderRequest,
    lines: Array<OrderLine>,
    traceId: string,
    traceparent: string
  ): CloudEvent {
    return this.event("order.created", orderId, traceId, {
      orderId,
      storeId: request.storeId,
      channel: request.channel,
      customerRef: request.customerRef ?? null,
      total: lines.reduce((sum, line) => sum + line.qty * line.price, 0),
      lines: lines.map(({ sku, qty, price }) => ({ sku, qty, price }))
    }, traceparent);
  }

  private event<T extends Record<string, unknown>>(
    type: string, orderId: string, traceId: string, data: T,
    traceparent = makeTraceparent(traceId)
  ): CloudEvent<T> {
    return {
      id: randomUUID(), type, source: "/order-hub", time: new Date().toISOString(),
      datacontenttype: "application/json", traceparent, data
    };
  }

  private writeOutbox(event: CloudEvent, routingKey: string): void {
    this.db.prepare(`
      INSERT INTO outbox (event_id, type, routing_key, payload, traceparent, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(event.id, event.type, routingKey, JSON.stringify(event), event.traceparent, event.time);
  }

  private writeStockEvent(
    type: "stock.reserved" | "stock.released",
    orderId: string,
    storeId: string,
    traceId: string,
    traceparent: string,
    releasedSkus?: string[]
  ): void {
    const event: CloudEvent = {
      id: randomUUID(), type, source: "/inventory", time: new Date().toISOString(),
      datacontenttype: "application/json", traceparent,
      data: { orderId, storeId, ...(releasedSkus ? { skus: releasedSkus } : {}) }
    };
    this.writeOutbox(event, `${type}.${storeId}`);
  }

  private recordStatus(orderId: string, from: OrderStatus | null, to: OrderStatus, reason: string): void {
    this.db.prepare(`
      INSERT INTO ord_status_history (order_id, from_status, to_status, at, reason)
      VALUES (?, ?, ?, ?, ?)
    `).run(orderId, from, to, new Date().toISOString(), reason);
  }

  private changeStatus(orderId: string, from: OrderStatus, to: OrderStatus, reason: string): void {
    if (!canTransition(from, to)) throw new OrderError(409, "invalid-order-state", `Status ${from} tidak dapat diubah menjadi ${to}.`);
    const result = this.db.prepare("UPDATE ord_orders SET status = ? WHERE order_id = ? AND status = ?")
      .run(to, orderId, from);
    if (result.changes !== 1) throw new OrderError(409, "invalid-order-state", "Status pesanan berubah oleh proses lain.");
    this.recordStatus(orderId, from, to, reason);
  }
}

export class OrderError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = "OrderError";
  }
}

function aggregateLines(lines: Array<{ sku: string; qty: number }>): Array<{ sku: string; qty: number }> {
  const grouped = new Map<string, number>();
  for (const line of lines) grouped.set(line.sku, (grouped.get(line.sku) ?? 0) + line.qty);
  return [...grouped.entries()].map(([sku, qty]) => ({ sku, qty }));
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function parseTraceId(traceparent: string): string {
  const match = /^00-([a-f0-9]{32})-[a-f0-9]{16}-[a-f0-9]{2}$/i.exec(traceparent);
  return match?.[1] ?? randomUUID().replaceAll("-", "");
}

function makeTraceparent(traceId: string): string {
  return `00-${traceId}-${randomUUID().replaceAll("-", "").slice(0, 16)}-01`;
}
