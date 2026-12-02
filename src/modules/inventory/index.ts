import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type ReservationResult =
  | { kind: "reserved"; reservationIds: string[] }
  | { kind: "out-of-stock"; sku: string; available: number; requested: number }
  | { kind: "unavailable" };

export class InventoryModule {
  private readonly breakers = new Map<string, { state: "CLOSED" | "OPEN" | "HALF_OPEN"; openUntil: number }>();
  private readonly recentFailures = new Map<string, boolean[]>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly timeScale: number,
    private readonly openSeconds: number,
    private readonly failureRateThreshold = 0.5
  ) {}

  isEnabled(): boolean {
    return Boolean(this.db.prepare("SELECT enabled FROM app_toggles WHERE name = 'inventory'").get()?.enabled);
  }

  setEnabled(enabled: boolean): void {
    this.db.prepare("UPDATE app_toggles SET enabled = ? WHERE name = 'inventory'").run(enabled ? 1 : 0);
  }

  breakerState(storeId: string): "CLOSED" | "OPEN" | "HALF_OPEN" {
    const breaker = this.breakers.get(storeId);
    if (!breaker) return "CLOSED";
    if (breaker.state === "OPEN" && Date.now() >= breaker.openUntil) {
      breaker.state = "HALF_OPEN";
    }
    return breaker.state;
  }

  reserve(orderId: string, storeId: string, lines: Array<{ sku: string; qty: number }>): ReservationResult {
    const state = this.breakerState(storeId);
    if (state === "OPEN") return { kind: "unavailable" };
    if (!this.isEnabled()) {
      this.recordFailure(storeId, true);
      return { kind: "unavailable" };
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const reservationIds: string[] = [];
      for (const line of lines) {
        const result = this.db.prepare(`
          UPDATE inv_stock
          SET qty_reserved = qty_reserved + ?
          WHERE store_id = ? AND sku = ? AND qty_on_hand - qty_reserved >= ?
        `).run(line.qty, storeId, line.sku, line.qty);
        if (result.changes !== 1) {
          const row = this.db.prepare(`
            SELECT qty_on_hand - qty_reserved AS available FROM inv_stock
            WHERE store_id = ? AND sku = ?
          `).get(storeId, line.sku) as { available: number } | undefined;
          this.db.exec("ROLLBACK");
          this.recordFailure(storeId, false);
          return {
            kind: "out-of-stock",
            sku: line.sku,
            available: row?.available ?? 0,
            requested: line.qty
          };
        }
        const reservationId = randomUUID();
        reservationIds.push(reservationId);
        this.db.prepare("INSERT INTO inv_reservations VALUES (?, ?, ?, ?, ?, 'reserved')")
          .run(reservationId, orderId, storeId, line.sku, line.qty);
      }
      this.db.exec("COMMIT");
      this.recordFailure(storeId, false);
      return { kind: "reserved", reservationIds };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  replaceReservationInTransaction(
    orderId: string,
    storeId: string,
    lines: Array<{ sku: string; qty: number }>
  ): ReservationResult {
    const state = this.breakerState(storeId);
    if (state === "OPEN") return { kind: "unavailable" };
    if (!this.isEnabled()) {
      this.recordFailure(storeId, true);
      return { kind: "unavailable" };
    }

    this.releaseInTransaction(orderId);
    const reservationIds: string[] = [];
    for (const line of lines) {
      const result = this.db.prepare(`
        UPDATE inv_stock
        SET qty_reserved = qty_reserved + ?
        WHERE store_id = ? AND sku = ? AND qty_on_hand - qty_reserved >= ?
      `).run(line.qty, storeId, line.sku, line.qty);
      if (result.changes !== 1) {
        const row = this.db.prepare(`
          SELECT qty_on_hand - qty_reserved AS available FROM inv_stock
          WHERE store_id = ? AND sku = ?
        `).get(storeId, line.sku) as { available: number } | undefined;
        this.recordFailure(storeId, false);
        return {
          kind: "out-of-stock",
          sku: line.sku,
          available: row?.available ?? 0,
          requested: line.qty
        };
      }
      const reservationId = randomUUID();
      reservationIds.push(reservationId);
      this.db.prepare("INSERT INTO inv_reservations VALUES (?, ?, ?, ?, ?, 'reserved')")
        .run(reservationId, orderId, storeId, line.sku, line.qty);
    }
    this.recordFailure(storeId, false);
    return { kind: "reserved", reservationIds };
  }

  release(orderId: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.releaseInTransaction(orderId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  releaseLines(orderId: string, skus: string[]): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.releaseInTransaction(orderId, skus);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  releaseInTransaction(orderId: string, skus?: string[]): void {
    const skuFilter = skus && skus.length > 0 ? `AND sku IN (${skus.map(() => "?").join(",")})` : "";
    const reservations = this.db.prepare(`
      SELECT store_id, sku, qty FROM inv_reservations
      WHERE order_id = ? AND status = 'reserved' ${skuFilter}
    `).all(orderId, ...(skus ?? [])) as Array<{ store_id: string; sku: string; qty: number }>;
    for (const item of reservations) {
      this.db.prepare(`
        UPDATE inv_stock SET qty_reserved = qty_reserved - ?
        WHERE store_id = ? AND sku = ?
      `).run(item.qty, item.store_id, item.sku);
    }
    this.db.prepare(`
      UPDATE inv_reservations SET status = 'released'
      WHERE order_id = ? AND status = 'reserved' ${skuFilter}
    `).run(orderId, ...(skus ?? []));
  }

  commitSaleInTransaction(orderId: string): void {
    const reservations = this.db.prepare(`
      SELECT store_id, sku, qty FROM inv_reservations
      WHERE order_id = ? AND status = 'reserved'
    `).all(orderId) as Array<{ store_id: string; sku: string; qty: number }>;
    for (const item of reservations) {
      const result = this.db.prepare(`
        UPDATE inv_stock
        SET qty_on_hand = qty_on_hand - ?, qty_reserved = qty_reserved - ?
        WHERE store_id = ? AND sku = ? AND qty_on_hand >= ? AND qty_reserved >= ?
      `).run(item.qty, item.qty, item.store_id, item.sku, item.qty, item.qty);
      if (result.changes !== 1) throw new Error(`Cannot finalize inventory reservation for ${orderId}`);
    }
    this.db.prepare("UPDATE inv_reservations SET status = 'consumed' WHERE order_id = ? AND status = 'reserved'")
      .run(orderId);
  }

  private recordFailure(storeId: string, failed: boolean): void {
    const breaker = this.breakers.get(storeId);
    if (breaker?.state === "HALF_OPEN" && failed) {
      breaker.state = "OPEN";
      breaker.openUntil = Date.now() + this.openSeconds * 1000 * this.timeScale;
      return;
    }
    if (!failed && breaker?.state === "HALF_OPEN") {
      this.breakers.delete(storeId);
      this.recentFailures.delete(storeId);
      return;
    }
    const samples = this.recentFailures.get(storeId) ?? [];
    samples.push(failed);
    if (samples.length > 20) samples.shift();
    this.recentFailures.set(storeId, samples);
    if (samples.length >= 20 && samples.filter(Boolean).length / samples.length >= this.failureRateThreshold) {
      this.breakers.set(storeId, {
        state: "OPEN",
        openUntil: Date.now() + this.openSeconds * 1000 * this.timeScale
      });
    } else if (!failed && breaker?.state !== "OPEN") {
      this.breakers.delete(storeId);
    }
  }
}
