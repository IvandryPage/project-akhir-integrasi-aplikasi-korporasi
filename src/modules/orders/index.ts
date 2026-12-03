import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Store, StoreConnection } from "../../db/store.js";
import type { CatalogModule } from "../catalog/index.js";
import type { InventoryModule } from "../inventory/index.js";
import type { CloudEvent } from "../../messaging/bus.js";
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
    private readonly db: Store,
    private readonly catalog: CatalogModule,
    private readonly inventory: InventoryModule,
    private readonly observability: Observability
  ) {}

  async create(request: OrderRequest, key: string, traceparent: string): Promise<{ statusCode: number; body: OrderResponse; replayed: boolean }> {
    const requestHash = createHash("sha256").update(stableStringify(request)).digest("hex");
    const existing = (await this.db.query<{
      request_hash: string; response_status: number; response_body: unknown; created_at: string
    }>("SELECT request_hash, response_status, response_body, created_at FROM gw_idempotency_keys WHERE key = ?", [key])).rows[0];
    if (existing) {
      const createdAt = Date.parse(existing.created_at);
      if (Number.isFinite(createdAt) && Date.now() - createdAt <= 24 * 60 * 60 * 1000) {
        if (existing.request_hash !== requestHash) throw new OrderError(422, "idempotency-key-reused", "Idempotency-Key sudah digunakan dengan isi berbeda.");
        return { statusCode: existing.response_status, body: parseJsonValue<OrderResponse>(existing.response_body), replayed: true };
      }
      await this.db.query("DELETE FROM gw_idempotency_keys WHERE key = ?", [key]);
    }

    const aggregatedLines = aggregateLines(request.lines);
    const pricedLines = await Promise.all(aggregatedLines.map(async (line) => {
      const product = await this.catalog.get(line.sku);
      if (!product) throw new OrderError(422, "unknown-sku", `SKU ${line.sku} tidak ditemukan.`);
      return { ...line, price: product.price, name: product.name };
    }));
    const total = pricedLines.reduce((sum, line) => sum + line.qty * line.price, 0);
    const orderId = `ORD-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString("hex").toUpperCase()}`;
    const traceId = parseTraceId(traceparent);
    const now = new Date().toISOString();
    const event = this.orderCreatedEvent(orderId, request, pricedLines, traceId, traceparent);
    let result: { statusCode: number; body: OrderResponse; replayed: boolean };
    try {
      result = await this.db.transaction(async (tx) => {
        await tx.query(`
          INSERT INTO ord_orders
            (order_id, channel, store_id, customer_ref, payment_method, status, pickup_code, total, created_at, trace_id)
          VALUES (?, ?, ?, ?, ?, 'PENDING_STOCK', NULL, ?, ?, ?)
        `, [orderId, request.channel, request.storeId, request.customerRef ?? null,
          request.paymentMethod, total, now, traceId]);
        for (const line of pricedLines) {
          await tx.query("INSERT INTO ord_order_lines VALUES (?, ?, ?, ?)",
            [orderId, line.sku, line.qty, line.price]);
        }
        const reservation = await this.inventory.reserveInTransaction(tx, orderId, request.storeId, aggregatedLines);
        if (reservation.kind === "out-of-stock") {
          throw new OrderError(409, "out-of-stock",
            `SKU ${reservation.sku} tersisa ${reservation.available} di gerai ${request.storeId}, diminta ${reservation.requested}.`);
        }
        const pending = reservation.kind === "unavailable";
        const initialStatus: OrderStatus = pending
          ? "PENDING_STOCK"
          : request.paymentMethod === "pay_at_store" || request.paymentMethod === "cod" ? "PAY_AT_STORE" : "PAID";
        const pickupCode = pending ? null : `${randomBytes(2).toString("hex").toUpperCase()}-${request.storeId}`;
        const body: OrderResponse = {
          orderId, status: initialStatus, ...(pickupCode ? { pickupCode } : {}), total
        };
        if (!pending) {
          await tx.query("UPDATE ord_orders SET status = ?, pickup_code = ? WHERE order_id = ?",
            [initialStatus, pickupCode, orderId]);
        }
        await this.recordStatus(tx, orderId, null, initialStatus, pending ? "inventory-unavailable" : "order-created");
        if (!pending) {
          await this.writeOutbox(event, `order.created.${request.storeId}`, tx);
          await this.writeStockEvent("stock.reserved", orderId, request.storeId, traceId, traceparent, undefined, tx);
        }
        await tx.query(`
          INSERT INTO gw_idempotency_keys (key, request_hash, response_status, response_body, created_at)
          VALUES (?, ?, ?, ?, ?)
        `, [key, requestHash, pending ? 202 : 201, JSON.stringify(body), now]);
        return { statusCode: pending ? 202 : 201, body, replayed: false };
      });
    } catch (error) {
      const concurrent = (await this.db.query<{
        request_hash: string; response_status: number; response_body: unknown
      }>(`
        SELECT request_hash, response_status, response_body
        FROM gw_idempotency_keys WHERE key = ?
      `, [key])).rows[0];
      if (!concurrent) throw error;
      if (concurrent.request_hash !== requestHash) {
        throw new OrderError(422, "idempotency-key-reused", "Idempotency-Key sudah digunakan dengan isi berbeda.");
      }
      result = {
        statusCode: concurrent.response_status,
        body: parseJsonValue<OrderResponse>(concurrent.response_body),
        replayed: true
      };
    }
    if (!result.replayed) await this.observability.trace(traceId, orderId, "order-hub", "order.accepted");
    return result;
  }

  async retryPendingOrders(): Promise<number> {
    const pending = (await this.db.query<{
      order_id: string; store_id: string; channel: string; customer_ref: string | null;
      payment_method: string; trace_id: string
    }>(`
      SELECT order_id, store_id, channel, customer_ref, payment_method, trace_id
      FROM ord_orders WHERE status = 'PENDING_STOCK' ORDER BY created_at
    `)).rows;
    let updated = 0;
    for (const order of pending) {
      const lines = (await this.db.query<{ sku: string; qty: number }>(
        "SELECT sku, qty FROM ord_order_lines WHERE order_id = ?", [order.order_id]
      )).rows.map((row) => ({ sku: row.sku, qty: Number(row.qty) }));
      const target: OrderStatus = order.payment_method === "pay_at_store" || order.payment_method === "cod" ? "PAY_AT_STORE" : "PAID";
      const pickupCode = `${randomBytes(2).toString("hex").toUpperCase()}-${order.store_id}`;
      const request: OrderRequest = {
        channel: order.channel,
        storeId: order.store_id,
        customerRef: order.customer_ref ?? undefined,
        paymentMethod: order.payment_method,
        lines
      };
      const linesWithPrice = await Promise.all(lines.map(async (line) => {
        const product = await this.catalog.get(line.sku);
        if (!product) throw new Error(`Catalog product disappeared: ${line.sku}`);
        return { ...line, price: product.price, name: product.name };
      }));
      const reserved = await this.db.transaction(async (tx) => {
        const reservation = await this.inventory.reserveInTransaction(tx, order.order_id, order.store_id, lines);
        if (reservation.kind !== "reserved") return false;
        const changed = await tx.query("UPDATE ord_orders SET status = ?, pickup_code = ? WHERE order_id = ? AND status = 'PENDING_STOCK'",
          [target, pickupCode, order.order_id]);
        if (changed.rowCount !== 1) {
          await this.inventory.releaseInTransaction(tx, order.order_id);
          return false;
        }
        await this.recordStatus(tx, order.order_id, "PENDING_STOCK", target, "inventory-reserved");
        await this.writeOutbox(this.orderCreatedEvent(
          order.order_id,
          request,
          linesWithPrice,
          order.trace_id,
          makeTraceparent(order.trace_id)
        ), `order.created.${order.store_id}`, tx);
        await this.writeStockEvent("stock.reserved", order.order_id, order.store_id, order.trace_id,
          makeTraceparent(order.trace_id), undefined, tx);
        return true;
      });
      if (reserved) updated += 1;
    }
    return updated;
  }

  async get(orderId: string): Promise<OrderRecord | undefined> {
    const row = (await this.db.query<Omit<OrderRecord, "lines" | "unavailableLines"> & {
      unavailableLines: unknown
    }>(`
      SELECT order_id AS "orderId", channel, store_id AS "storeId", customer_ref AS "customerRef",
        payment_method AS "paymentMethod", status, pickup_code AS "pickupCode", total,
        trace_id AS "traceId", created_at AS "createdAt", unavailable_lines AS "unavailableLines",
        refund_amount AS "refundAmount"
      FROM ord_orders WHERE order_id = ?
    `, [orderId])).rows[0];
    if (!row) return undefined;
    const { unavailableLines: unavailableLinesValue, ...orderFields } = row;
    const lineRows = (await this.db.query(`
      SELECT l.sku, p.name, l.qty, l.price_at_order AS price
      FROM ord_order_lines l JOIN catalog_products p ON p.sku = l.sku
      WHERE l.order_id = ? ORDER BY l.sku
    `, [orderId])).rows;
    const lines: OrderLine[] = lineRows.map((line) => ({
      sku: String(line.sku),
      name: String(line.name),
      qty: Number(line.qty),
      price: Number(line.price)
    }));
    const unavailableLines = parseJsonValue<OrderLine[]>(unavailableLinesValue);
    return {
      ...orderFields,
      lines,
      ...(unavailableLines.length ? { unavailableLines } : {}),
      customerRef: orderFields.customerRef ?? undefined
    };
  }

  async listForCustomer(customerRef: string): Promise<OrderRecord[]> {
    const orders = (await this.db.query<{ order_id: string }>(`
      SELECT order_id FROM ord_orders
      WHERE customer_ref = ? ORDER BY created_at DESC LIMIT 100
    `, [customerRef])).rows;
    return (await Promise.all(orders.map(({ order_id }) => this.get(order_id))))
      .filter((order): order is OrderRecord => Boolean(order));
  }

  async updateLines(orderId: string, requestedLines: Array<{ sku: string; qty: number }>): Promise<OrderRecord> {
    const order = await this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (order.status !== "PAY_AT_STORE" && order.status !== "PAID") {
      throw new OrderError(409, "order-not-editable", "Item hanya dapat diubah sebelum picking dimulai.");
    }

    const lines = aggregateLines(requestedLines);
    if (lines.length === 0) throw new OrderError(422, "empty-order", "Pesanan harus memiliki minimal satu item.");
    const pricedLines = await Promise.all(lines.map(async (line) => {
      const product = await this.catalog.get(line.sku);
      if (!product) throw new OrderError(422, "unknown-sku", `SKU ${line.sku} tidak ditemukan.`);
      return { ...line, price: product.price, name: product.name };
    }));
    const total = pricedLines.reduce((sum, line) => sum + line.qty * line.price, 0);

    await this.db.transaction(async (tx) => {
      const current = (await tx.query<{ status: OrderStatus }>(
        "SELECT status FROM ord_orders WHERE order_id = ?", [orderId]
      )).rows[0];
      if (!current) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
      if (current.status !== "PAY_AT_STORE" && current.status !== "PAID") {
        throw new OrderError(409, "order-not-editable", "Item hanya dapat diubah sebelum picking dimulai.");
      }

      const reservation = await this.inventory.replaceReservationInTransaction(tx, orderId, order.storeId, lines);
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

      await tx.query("DELETE FROM ord_order_lines WHERE order_id = ?", [orderId]);
      for (const line of pricedLines) {
        await tx.query("INSERT INTO ord_order_lines VALUES (?, ?, ?, ?)",
          [orderId, line.sku, line.qty, line.price]);
      }
      await tx.query("UPDATE ord_orders SET total = ? WHERE order_id = ?", [total, orderId]);

      const event = this.event("order.updated", orderId, order.traceId, {
        orderId,
        storeId: order.storeId,
        total,
        lines: pricedLines.map(({ sku, qty, price }) => ({ sku, qty, price }))
      });
      await this.writeOutbox(event, `order.created.${order.storeId}`, tx);
      await this.writeStockEvent("stock.reserved", orderId, order.storeId, order.traceId, event.traceparent, undefined, tx);
    });

    await this.observability.trace(order.traceId, orderId, "order-hub", "order.updated");
    const updated = await this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after update: ${orderId}`);
    return updated;
  }

  async listForStore(storeId: string, statuses: string[]): Promise<OrderRecord[]> {
    const allowed = statuses.filter((status) =>
      ["PENDING_STOCK", "CREATED", "PAY_AT_STORE", "PAID", "PICKING", "PARTIAL", "READY"].includes(status)
    );
    if (allowed.length === 0) return [];
    const orders = (await this.db.query<{ order_id: string }>(`
      SELECT order_id FROM ord_orders WHERE store_id = ?
        AND status IN (${allowed.map(() => "?").join(",")}) ORDER BY created_at
    `, [storeId, ...allowed])).rows;
    return (await Promise.all(orders.map(({ order_id }) => this.get(order_id))))
      .filter((order): order is OrderRecord => Boolean(order));
  }

  async markReady(orderId: string, partial = false, missingSkus: string[] = []): Promise<OrderRecord> {
    const order = await this.get(orderId);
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
    let readyEvent: CloudEvent | undefined;
    await this.db.transaction(async (tx) => {
      if (partial) {
        const unavailableLines = [
          ...(order.unavailableLines ?? []),
          ...order.lines.filter((line) => uniqueMissing.includes(line.sku))
        ];
        await this.inventory.releaseInTransaction(tx, orderId, uniqueMissing);
        for (const sku of uniqueMissing) {
          await tx.query("DELETE FROM ord_order_lines WHERE order_id = ? AND sku = ?", [orderId, sku]);
        }
        await tx.query("UPDATE ord_orders SET total = ?, unavailable_lines = ? WHERE order_id = ?",
          [remainingTotal, JSON.stringify(unavailableLines), orderId]);
      }
      if (from !== order.status) await this.changeStatus(tx, orderId, order.status, "PICKING", "picker-started");
      await this.changeStatus(tx, orderId, from, next, partial ? "picker-partial" : "picker-ready");
      if (partial) {
        const partialEvent = this.event("order.partial", orderId, order.traceId, {
          orderId, storeId: order.storeId, missingSkus: uniqueMissing
        });
        await this.writeOutbox(partialEvent, `order.created.${order.storeId}`, tx);
        await this.writeStockEvent("stock.released", orderId, order.storeId, order.traceId,
          makeTraceparent(order.traceId), uniqueMissing, tx);
      } else {
        readyEvent = this.event("order.ready", orderId, order.traceId, {
          orderId, storeId: order.storeId, pickupCode: order.pickupCode
        });
        await this.writeOutbox(readyEvent, `order.ready.${order.storeId}`, tx);
      }
    });
    const updated = await this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after update: ${orderId}`);
    if (partial) {
      await this.observability.trace(updated.traceId, orderId, "inventory", "stock.released", uniqueMissing.join(","));
    } else if (readyEvent) {
      await this.observability.trace(updated.traceId, orderId, "order-hub", "order.ready");
    }
    return updated;
  }

  async resolvePartial(
    orderId: string,
    decision: "continue" | "refund"
  ): Promise<{ order: OrderRecord; refundAmount: number }> {
    const order = await this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (order.status !== "PARTIAL") {
      throw new OrderError(409, "partial-decision-not-available", "Pesanan tidak menunggu keputusan barang kosong.");
    }
    if (decision === "continue") return { order: await this.markReady(orderId), refundAmount: 0 };

    const unavailableTotal = (order.unavailableLines ?? [])
      .reduce((sum, line) => sum + line.qty * line.price, 0);
    const refundAmount = ["pay_at_store", "cod"].includes(order.paymentMethod)
      ? 0
      : order.total + unavailableTotal;
    await this.db.transaction(async (tx) => {
      await this.changeStatus(tx, orderId, "PARTIAL", "REFUND", "customer-partial-refund");
      await tx.query("UPDATE ord_orders SET payment_status = ?, refund_amount = ? WHERE order_id = ?",
        [refundAmount > 0 ? "REFUNDED" : "UNPAID", refundAmount, orderId]);
      await this.inventory.releaseInTransaction(tx, orderId);
      await this.writeStockEvent(
        "stock.released", orderId, order.storeId, order.traceId, makeTraceparent(order.traceId), undefined, tx
      );
      await this.writeOutbox(this.event("order.cancelled", orderId, order.traceId, {
        orderId, storeId: order.storeId
      }), `order.created.${order.storeId}`, tx);
    });
    await this.observability.trace(order.traceId, orderId, "order-hub", "customer.partial-refund");
    const updated = await this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after partial refund: ${orderId}`);
    return { order: updated, refundAmount };
  }

  async getPickup(pickupCode: string): Promise<OrderRecord> {
    const row = (await this.db.query<{ order_id: string }>(
      "SELECT order_id FROM ord_orders WHERE pickup_code = ?", [pickupCode]
    )).rows[0];
    if (!row) throw new OrderError(404, "pickup-not-found", "Kode ambil tidak ditemukan.");
    const order = await this.get(row.order_id);
    if (!order) throw new Error(`Order missing for pickup: ${pickupCode}`);
    if (order.status !== "READY") {
      const alreadyUsed = ["POSTED_TO_POS", "COMPLETED"].includes(order.status);
      throw new OrderError(409, alreadyUsed ? "pickup-already-used" : "pickup-not-ready",
        alreadyUsed ? "Kode ambil sudah digunakan." : "Pesanan belum READY.");
    }
    return order;
  }

  async markPickupScanned(orderId: string): Promise<OrderRecord> {
    const order = await this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (order.status !== "READY") {
      throw new OrderError(409, "pickup-already-used", "Kode ambil sudah digunakan atau belum READY.");
    }
    await this.db.transaction((tx) =>
      this.changeStatus(tx, order.orderId, "READY", "POSTED_TO_POS", "cashier-scanned-pickup")
    );
    const updated = await this.get(order.orderId);
    if (!updated) throw new Error(`Order disappeared after pickup: ${order.orderId}`);
    return updated;
  }

  async recordPayment(orderId: string): Promise<OrderRecord> {
    const order = await this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (order.status !== "POSTED_TO_POS" && order.status !== "COMPLETED") {
      throw new OrderError(409, "invalid-order-state", "Pembayaran hanya dapat dicatat setelah pesanan dimuat ke POS.");
    }
    await this.db.query("UPDATE ord_orders SET payment_status = 'PAID' WHERE order_id = ?", [orderId]);
    const updated = await this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after payment: ${orderId}`);
    return updated;
  }

  async recordPostedToPos(event: CloudEvent): Promise<void> {
    const data = event.data as { orderId: string };
    const order = await this.get(data.orderId);
    if (!order) return;
    await this.observability.trace(order.traceId, order.orderId, "order-hub", "order.posted_to_pos-recorded");
  }

  async recordStockEvent(event: CloudEvent): Promise<void> {
    const data = event.data as { orderId: string };
    const order = await this.get(data.orderId);
    if (!order) return;
    await this.observability.trace(order.traceId, order.orderId, "inventory", event.type);
  }

  async completeSale(event: CloudEvent): Promise<void> {
    const data = event.data as { orderId: string; receiptNo: string; customerRef?: string; total: number };
    const order = await this.get(data.orderId);
    if (!order || order.status === "COMPLETED") return;
    if (!canTransition(order.status, "COMPLETED")) {
      throw new Error(`Sale received for order ${order.orderId} in state ${order.status}`);
    }
    await this.db.transaction(async (tx) => {
      await this.changeStatus(tx, order.orderId, order.status, "COMPLETED", `sale-${data.receiptNo}`);
      await this.inventory.commitSaleInTransaction(tx, order.orderId);
    });
    await this.observability.trace(order.traceId, order.orderId, "order-hub", "sale.completed");
  }

  async getTimeline(orderId: string): Promise<Array<Record<string, unknown>>> {
    const { rows } = await this.db.query(`
      SELECT from_status AS "from", to_status AS "to", at, reason
      FROM ord_status_history WHERE order_id = ? ORDER BY id
    `, [orderId]);
    return rows;
  }

  async cancel(orderId: string): Promise<OrderRecord> {
    const order = await this.get(orderId);
    if (!order) throw new OrderError(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (!canTransition(order.status, "CANCELLED")) {
      throw new OrderError(409, "invalid-order-state", `Pesanan berstatus ${order.status} tidak dapat dibatalkan.`);
    }
    await this.db.transaction(async (tx) => {
      await this.changeStatus(tx, orderId, order.status, "CANCELLED", "customer-cancelled");
      await this.inventory.releaseInTransaction(tx, orderId);
      await this.writeStockEvent("stock.released", orderId, order.storeId, order.traceId,
        makeTraceparent(order.traceId), undefined, tx);
      const event = this.event("order.cancelled", orderId, order.traceId, {
        orderId, storeId: order.storeId
      });
      await this.writeOutbox(event, `order.created.${order.storeId}`, tx);
    });
    await this.observability.trace(order.traceId, orderId, "inventory", "stock.released");
    const updated = await this.get(orderId);
    if (!updated) throw new Error(`Order disappeared after cancellation: ${orderId}`);
    return updated;
  }

  async getDashboard(): Promise<Record<string, unknown>> {
    const counts = (await this.db.query("SELECT status, COUNT(*) AS count FROM ord_orders GROUP BY status")).rows;
    const queues = (await this.db.query(`
      SELECT queue, COUNT(*) AS count FROM bus_messages GROUP BY queue ORDER BY queue
    `)).rows;
    const pendingMessages = (await this.db.query(`
      SELECT id, queue, event_id AS "eventId", attempts,
        next_attempt_at AS "nextAttemptAt", last_error AS "lastError"
      FROM bus_messages WHERE status = 'pending'
      ORDER BY next_attempt_at, queue LIMIT 100
    `)).rows;
    const dlq = (await this.db.query(`
      SELECT id, queue, event_id AS "eventId", attempts,
        last_error AS "lastError", moved_at AS "movedAt"
      FROM bus_dlq ORDER BY moved_at DESC
    `)).rows;
    const toggles = (await this.db.query("SELECT name, enabled FROM app_toggles")).rows;
    const outbox = (await this.db.query(`
      SELECT COUNT(*) AS pending FROM outbox WHERE published_at IS NULL
    `)).rows[0];
    const recentOrderIds = (await this.db.query<{ orderId: string }>(`
      SELECT order_id AS "orderId" FROM ord_orders ORDER BY created_at DESC LIMIT 50
    `)).rows;
    const recentOrders = (await Promise.all(recentOrderIds.map(({ orderId }) => this.get(orderId))))
      .filter((order): order is OrderRecord => Boolean(order));
    const stores = (await this.db.query<{ store_id: string }>("SELECT store_id FROM ref_stores")).rows;
    return {
      counts, queues, pendingMessages, dlq, toggles, outbox, recentOrders,
      breakers: Object.fromEntries(stores.map(({ store_id }) => [store_id, this.inventory.breakerState(store_id)]))
    };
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

  private async writeOutbox(event: CloudEvent, routingKey: string, tx: StoreConnection = this.db): Promise<void> {
    await tx.query(`
      INSERT INTO outbox (event_id, type, routing_key, payload, traceparent, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `, [event.id, event.type, routingKey, JSON.stringify(event), event.traceparent, event.time]);
  }

  private async writeStockEvent(
    type: "stock.reserved" | "stock.released",
    orderId: string,
    storeId: string,
    traceId: string,
    traceparent: string,
    releasedSkus?: string[],
    tx: StoreConnection = this.db
  ): Promise<void> {
    const event: CloudEvent = {
      id: randomUUID(), type, source: "/inventory", time: new Date().toISOString(),
      datacontenttype: "application/json", traceparent,
      data: { orderId, storeId, ...(releasedSkus ? { skus: releasedSkus } : {}) }
    };
    await this.writeOutbox(event, `${type}.${storeId}`, tx);
  }

  private async recordStatus(
    tx: StoreConnection, orderId: string, from: OrderStatus | null, to: OrderStatus, reason: string
  ): Promise<void> {
    await tx.query(`
      INSERT INTO ord_status_history (order_id, from_status, to_status, at, reason)
      VALUES (?, ?, ?, ?, ?)
    `, [orderId, from, to, new Date().toISOString(), reason]);
  }

  private async changeStatus(
    tx: StoreConnection, orderId: string, from: OrderStatus, to: OrderStatus, reason: string
  ): Promise<void> {
    if (!canTransition(from, to)) throw new OrderError(409, "invalid-order-state", `Status ${from} tidak dapat diubah menjadi ${to}.`);
    const result = await tx.query("UPDATE ord_orders SET status = ? WHERE order_id = ? AND status = ?",
      [to, orderId, from]);
    if (result.rowCount !== 1) throw new OrderError(409, "invalid-order-state", "Status pesanan berubah oleh proses lain.");
    await this.recordStatus(tx, orderId, from, to, reason);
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

function parseJsonValue<T>(value: unknown): T {
  if (typeof value === "string") return JSON.parse(value) as T;
  return value as T;
}

function parseTraceId(traceparent: string): string {
  const match = /^00-([a-f0-9]{32})-[a-f0-9]{16}-[a-f0-9]{2}$/i.exec(traceparent);
  return match?.[1] ?? randomUUID().replaceAll("-", "");
}

function makeTraceparent(traceId: string): string {
  return `00-${traceId}-${randomUUID().replaceAll("-", "").slice(0, 16)}-01`;
}
