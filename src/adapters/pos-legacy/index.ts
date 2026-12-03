import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Store } from "../../db/store.js";
import type { CloudEvent, MessageBus } from "../../messaging/bus.js";
import type { OrderLine } from "../../modules/orders/index.js";
import type { Observability } from "../../observability/index.js";

export class PosLegacyAdapter {
  constructor(
    private readonly pos: DatabaseSync,
    private readonly omni: Store,
    private readonly bus: MessageBus,
    private readonly observability: Observability
  ) {}

  async receiveOrderCreated(event: CloudEvent): Promise<void> {
    const data = event.data as { orderId: string; storeId: string };
    const toggle = (await this.omni.query<{ enabled: number }>(
      "SELECT enabled FROM app_toggles WHERE name = ?", [`pos-${data.storeId}`]
    )).rows[0];
    if (toggle && !toggle.enabled) throw new Error(`POS adapter ${data.storeId} is unavailable`);
    if (event.type === "order.partial") {
      await this.receivePartialOrder(event);
      return;
    }
    const orderData = event.data as {
      orderId: string; storeId: string; lines: Array<{ sku: string; qty: number; price: number }>;
    };
    const postedEvent: CloudEvent = {
      id: `posted-${event.id}`,
      type: "order.posted_to_pos",
      source: "/adapters/pos-legacy",
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      traceparent: event.traceparent,
      data: { orderId: orderData.orderId, storeId: orderData.storeId }
    };

    let duplicate = false;
    this.pos.exec("BEGIN IMMEDIATE");
    try {
      const received = this.pos.prepare("SELECT EVENT_ID FROM INBOX_EVENT WHERE EVENT_ID = ?").get(event.id);
      if (received) {
        duplicate = true;
        this.enqueueEvent(postedEvent, `order.posted.${orderData.storeId}`);
        this.pos.exec("COMMIT");
      } else {
        const mapSku = this.pos.prepare("SELECT plu FROM POS_SKU_MAP WHERE sku = ?");
        const insertHold = this.pos.prepare(`
          INSERT INTO TRX_HOLD (NO_HOLD, KD_PESANAN, KD_BRG, QTY, STATUS)
          VALUES (?, ?, ?, ?, 'HELD')
        `);
        const holdId = `H-${orderData.orderId}`;
        for (const line of orderData.lines) {
          const mapping = mapSku.get(line.sku) as { plu: string } | undefined;
          if (!mapping) throw new Error(`POS product mapping missing for ${line.sku}`);
          insertHold.run(holdId, orderData.orderId, mapping.plu, line.qty);
        }
        this.pos.prepare("INSERT INTO INBOX_EVENT VALUES (?, ?)").run(event.id, new Date().toISOString());
        this.enqueueEvent(postedEvent, `order.posted.${orderData.storeId}`);
        this.pos.exec("COMMIT");
      }
    } catch (error) {
      this.pos.exec("ROLLBACK");
      throw error;
    }

    const traceId = event.traceparent.split("-")[1] ?? "";
    if (!duplicate) {
      await this.observability.trace(traceId, orderData.orderId, "pos-adapter", "order.created.received");
    }
    await this.relayOutbox();
  }

  async receiveOrderUpdated(event: CloudEvent): Promise<void> {
    const data = event.data as {
      orderId: string; storeId: string; lines: Array<{ sku: string; qty: number }>;
    };
    const toggle = (await this.omni.query<{ enabled: number }>(
      "SELECT enabled FROM app_toggles WHERE name = ?", [`pos-${data.storeId}`]
    )).rows[0];
    if (toggle && !toggle.enabled) throw new Error(`POS adapter ${data.storeId} is unavailable`);

    this.pos.exec("BEGIN IMMEDIATE");
    try {
      if (this.pos.prepare("SELECT EVENT_ID FROM INBOX_EVENT WHERE EVENT_ID = ?").get(event.id)) {
        this.pos.exec("COMMIT");
        return;
      }
      this.pos.prepare("DELETE FROM TRX_HOLD WHERE KD_PESANAN = ? AND STATUS = 'HELD'").run(data.orderId);
      const getPlu = this.pos.prepare("SELECT plu FROM POS_SKU_MAP WHERE sku = ?");
      const insertHold = this.pos.prepare(`
        INSERT INTO TRX_HOLD (NO_HOLD, KD_PESANAN, KD_BRG, QTY, STATUS)
        VALUES (?, ?, ?, ?, 'HELD')
      `);
      for (const line of data.lines) {
        const mapping = getPlu.get(line.sku) as { plu: string } | undefined;
        if (!mapping) throw new Error(`POS product mapping missing for ${line.sku}`);
        insertHold.run(`H-${data.orderId}`, data.orderId, mapping.plu, line.qty);
      }
      this.pos.prepare("INSERT INTO INBOX_EVENT VALUES (?, ?)").run(event.id, new Date().toISOString());
      this.pos.exec("COMMIT");
    } catch (error) {
      this.pos.exec("ROLLBACK");
      throw error;
    }

    const traceId = event.traceparent.split("-")[1] ?? "";
    await this.observability.trace(traceId, data.orderId, "pos-adapter", "order.updated.received");
  }

  async receiveOrderCancelled(event: CloudEvent): Promise<void> {
    const data = event.data as { orderId: string; storeId: string };
    const toggle = (await this.omni.query<{ enabled: number }>(
      "SELECT enabled FROM app_toggles WHERE name = ?", [`pos-${data.storeId}`]
    )).rows[0];
    if (toggle && !toggle.enabled) throw new Error(`POS adapter ${data.storeId} is unavailable`);

    this.pos.exec("BEGIN IMMEDIATE");
    try {
      if (this.pos.prepare("SELECT EVENT_ID FROM INBOX_EVENT WHERE EVENT_ID = ?").get(event.id)) {
        this.pos.exec("COMMIT");
        return;
      }
      this.pos.prepare("DELETE FROM TRX_HOLD WHERE KD_PESANAN = ? AND STATUS = 'HELD'").run(data.orderId);
      this.pos.prepare("INSERT INTO INBOX_EVENT VALUES (?, ?)").run(event.id, new Date().toISOString());
      this.pos.exec("COMMIT");
    } catch (error) {
      this.pos.exec("ROLLBACK");
      throw error;
    }

    const traceId = event.traceparent.split("-")[1] ?? "";
    await this.observability.trace(traceId, data.orderId, "pos-adapter", "order.cancelled.received");
  }

  private async receivePartialOrder(event: CloudEvent): Promise<void> {
    const data = event.data as { orderId: string; missingSkus: string[] };
    this.pos.exec("BEGIN IMMEDIATE");
    try {
      if (this.pos.prepare("SELECT EVENT_ID FROM INBOX_EVENT WHERE EVENT_ID = ?").get(event.id)) {
        this.pos.exec("COMMIT");
        return;
      }
      const getPlu = this.pos.prepare("SELECT plu FROM POS_SKU_MAP WHERE sku = ?");
      const removeHold = this.pos.prepare(`
        DELETE FROM TRX_HOLD WHERE KD_PESANAN = ? AND KD_BRG = ? AND STATUS = 'HELD'
      `);
      for (const sku of data.missingSkus) {
        const mapping = getPlu.get(sku) as { plu: string } | undefined;
        if (!mapping) throw new Error(`POS product mapping missing for ${sku}`);
        removeHold.run(data.orderId, mapping.plu);
      }
      this.pos.prepare("INSERT INTO INBOX_EVENT VALUES (?, ?)").run(event.id, new Date().toISOString());
      this.pos.exec("COMMIT");
    } catch (error) {
      this.pos.exec("ROLLBACK");
      throw error;
    }
    const traceId = event.traceparent.split("-")[1] ?? "";
    await this.observability.trace(traceId, data.orderId, "pos-adapter", "order.partial.received");
  }

  loadBasket(orderId: string): OrderLine[] {
    const rows = this.pos.prepare(`
      SELECT m.sku, b.QTY AS qty, p.NM_BRG AS name, p.HRG_JUAL AS price
      FROM TRX_HOLD b
      JOIN MST_BRG p ON p.KD_BRG = b.KD_BRG
      JOIN POS_SKU_MAP m ON m.plu = b.KD_BRG
      WHERE b.KD_PESANAN = ? AND b.STATUS = 'HELD'
      ORDER BY b.KD_BRG
    `).all(orderId);
    return rows.map((row) => ({
      sku: String(row.sku),
      name: String(row.name),
      qty: Number(row.qty),
      price: Number(row.price)
    }));
  }

  async createSale(
    orderId: string,
    total: number,
    customerRef: string | undefined,
    traceparent: string,
    payment: { method: "cash" | "card" | "qris"; paid: number } = { method: "cash", paid: total },
    storeId = "MK5"
  ): Promise<string> {
    if (!Number.isSafeInteger(payment.paid) || payment.paid < total ||
      (payment.method !== "cash" && payment.paid !== total)) {
      throw new Error("Invalid payment amount");
    }
    const existing = this.pos.prepare(`
      SELECT j.NO_STRUK AS receiptNo FROM TRX_JUAL j
      JOIN TRX_JUAL_DTL d ON d.NO_STRUK = j.NO_STRUK
      JOIN TRX_HOLD h ON h.KD_BRG = d.KD_BRG AND h.KD_PESANAN = ?
      LIMIT 1
    `).get(orderId) as { receiptNo: string } | undefined;
    if (existing) {
      const savedPayment = this.pos.prepare("SELECT METODE AS method, DIBAYAR AS paid FROM TRX_PAYMENT WHERE KD_PESANAN = ?")
        .get(orderId) as { method: string; paid: number } | undefined;
      if (savedPayment && (savedPayment.method !== payment.method || savedPayment.paid !== payment.paid)) {
        throw new Error("Payment details do not match the existing sale");
      }
      if (!savedPayment) {
        this.pos.prepare(`
          INSERT INTO TRX_PAYMENT (KD_PESANAN, NO_STRUK, METODE, DIBAYAR, KEMBALI, TGL)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(orderId, existing.receiptNo, payment.method, payment.paid, payment.paid - total, new Date().toISOString());
      }
      this.pos.exec("BEGIN IMMEDIATE");
      try {
        this.enqueueEvent(this.saleEvent(orderId, existing.receiptNo, customerRef, total, traceparent), `sale.completed.${storeId}`);
        this.pos.exec("COMMIT");
      } catch (error) {
        this.pos.exec("ROLLBACK");
        throw error;
      }
      await this.relayOutbox();
      return existing.receiptNo;
    }

    const holdLines = this.pos.prepare(`
      SELECT KD_BRG AS plu, QTY AS qty FROM TRX_HOLD
      WHERE KD_PESANAN = ? AND STATUS = 'HELD'
    `).all(orderId) as Array<{ plu: string; qty: number }>;
    if (holdLines.length === 0) throw new Error(`No held POS basket for ${orderId}`);
    const receiptNo = `R-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
    this.pos.exec("BEGIN IMMEDIATE");
    try {
      this.pos.prepare("INSERT INTO TRX_JUAL VALUES (?, ?, ?, ?)")
        .run(receiptNo, new Date().toISOString(), total, customerRef ?? null);
      const insertDetail = this.pos.prepare("INSERT INTO TRX_JUAL_DTL VALUES (?, ?, ?, ?)");
      const product = this.pos.prepare("SELECT HRG_JUAL FROM MST_BRG WHERE KD_BRG = ?");
      for (const line of holdLines) {
        const row = product.get(line.plu) as { HRG_JUAL: number };
        insertDetail.run(receiptNo, line.plu, line.qty, row.HRG_JUAL);
      }
      this.pos.prepare(`
        INSERT INTO TRX_PAYMENT (KD_PESANAN, NO_STRUK, METODE, DIBAYAR, KEMBALI, TGL)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(orderId, receiptNo, payment.method, payment.paid, payment.paid - total, new Date().toISOString());
      this.pos.prepare("UPDATE TRX_HOLD SET STATUS = 'PAID' WHERE KD_PESANAN = ? AND STATUS = 'HELD'").run(orderId);
      this.enqueueEvent(this.saleEvent(orderId, receiptNo, customerRef, total, traceparent), `sale.completed.${storeId}`);
      this.pos.exec("COMMIT");
    } catch (error) {
      this.pos.exec("ROLLBACK");
      throw error;
    }

    const traceId = traceparent.split("-")[1] ?? "";
    await this.observability.trace(traceId, orderId, "pos-adapter", "sale.completed");
    await this.relayOutbox();
    return receiptNo;
  }

  private saleEvent(
    orderId: string, receiptNo: string, customerRef: string | undefined, total: number, traceparent: string
  ): CloudEvent {
    const orderStore = this.pos.prepare(
      "SELECT KD_PESANAN AS orderId FROM TRX_HOLD WHERE KD_PESANAN = ? LIMIT 1"
    ).get(orderId);
    if (!orderStore) throw new Error(`POS basket not found for ${orderId}`);
    return {
      id: `sale-${orderId}`,
      type: "sale.completed",
      source: "/adapters/pos-legacy",
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      traceparent,
      data: { orderId, receiptNo, customerRef: customerRef ?? null, total }
    };
  }

  async relayOutbox(): Promise<number> {
    const rows = this.pos.prepare(`
      SELECT EVENT_ID AS eventId, ROUTING_KEY AS routingKey, PAYLOAD AS payload
      FROM POS_OUTBOX WHERE PUBLISHED_AT IS NULL ORDER BY CREATED_AT LIMIT 100
    `).all() as Array<{ eventId: string; routingKey: string; payload: string }>;
    let published = 0;
    for (const row of rows) {
      await this.bus.publish(row.routingKey, JSON.parse(row.payload) as CloudEvent);
      this.pos.prepare("UPDATE POS_OUTBOX SET PUBLISHED_AT = ? WHERE EVENT_ID = ?")
        .run(new Date().toISOString(), row.eventId);
      published += 1;
    }
    return published;
  }

  private enqueueEvent(event: CloudEvent, routingKey: string): void {
    this.pos.prepare(`
      INSERT OR IGNORE INTO POS_OUTBOX (EVENT_ID, ROUTING_KEY, PAYLOAD, CREATED_AT)
      VALUES (?, ?, ?, ?)
    `).run(event.id, routingKey, JSON.stringify(event), event.time);
  }

  summary(): { heldRows: number; saleCount: number; legacyRows: Array<Record<string, unknown>> } {
    const heldRows = this.pos.prepare("SELECT COUNT(*) AS count FROM TRX_HOLD").get() as { count: number };
    const saleCount = this.pos.prepare("SELECT COUNT(*) AS count FROM TRX_JUAL").get() as { count: number };
    const legacyRows = this.pos.prepare(`
      SELECT h.KD_PESANAN AS orderId, h.KD_BRG AS plu, p.NM_BRG AS name,
        h.QTY AS qty, h.STATUS AS status
      FROM TRX_HOLD h JOIN MST_BRG p ON p.KD_BRG = h.KD_BRG
      ORDER BY h.KD_PESANAN
    `).all() as Array<Record<string, unknown>>;
    return { heldRows: heldRows.count, saleCount: saleCount.count, legacyRows };
  }

  dailySales(date: string): {
    date: string;
    total: number;
    count: number;
    sales: Array<Record<string, unknown>>;
  } {
    const sales = this.pos.prepare(`
      SELECT j.NO_STRUK AS receiptNo, j.TGL AS createdAt, j.TOTAL AS total,
        j.KD_MEMBER AS customerRef, p.METODE AS paymentMethod,
        p.DIBAYAR AS amountPaid, p.KEMBALI AS changeDue
      FROM TRX_JUAL j LEFT JOIN TRX_PAYMENT p ON p.NO_STRUK = j.NO_STRUK
      WHERE substr(j.TGL, 1, 10) = ?
      ORDER BY j.TGL DESC
    `).all(date) as Array<Record<string, unknown>>;
    return {
      date,
      count: sales.length,
      total: sales.reduce((sum, sale) => sum + Number(sale.total), 0),
      sales
    };
  }
}
