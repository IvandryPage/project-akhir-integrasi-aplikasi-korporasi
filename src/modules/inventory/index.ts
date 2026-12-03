import { randomUUID } from "node:crypto";
import type { Store, StoreConnection } from "../../db/store.js";

export type ReservationResult =
  | { kind: "reserved"; reservationIds: string[] }
  | { kind: "out-of-stock"; sku: string; available: number; requested: number }
  | { kind: "unavailable" };

export class InventoryModule {
  private readonly breakers = new Map<string, { state: "CLOSED" | "OPEN" | "HALF_OPEN"; openUntil: number }>();
  private readonly recentFailures = new Map<string, boolean[]>();

  constructor(
    private readonly db: Store,
    private readonly timeScale: number,
    private readonly openSeconds: number,
    private readonly failureRateThreshold = 0.5
  ) {}

  async isEnabled(): Promise<boolean> {
    const row = (await this.db.query<{ enabled: number }>(
      "SELECT enabled FROM app_toggles WHERE name = 'inventory'"
    )).rows[0];
    return Boolean(row?.enabled);
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.db.query("UPDATE app_toggles SET enabled = ? WHERE name = 'inventory'", [enabled]);
  }

  breakerState(storeId: string): "CLOSED" | "OPEN" | "HALF_OPEN" {
    const breaker = this.breakers.get(storeId);
    if (!breaker) return "CLOSED";
    if (breaker.state === "OPEN" && Date.now() >= breaker.openUntil) breaker.state = "HALF_OPEN";
    return breaker.state;
  }

  async reserve(
    orderId: string,
    storeId: string,
    lines: Array<{ sku: string; qty: number }>
  ): Promise<ReservationResult> {
    return this.db.transaction((tx) => this.reserveInTransaction(tx, orderId, storeId, lines));
  }

  async reserveInTransaction(
    tx: StoreConnection,
    orderId: string,
    storeId: string,
    lines: Array<{ sku: string; qty: number }>
  ): Promise<ReservationResult> {
    const state = this.breakerState(storeId);
    if (state === "OPEN") return { kind: "unavailable" };
    if (!await this.isEnabled()) {
      this.recordFailure(storeId, true);
      return { kind: "unavailable" };
    }

    const reservationIds: string[] = [];
    for (const line of lines) {
      const result = await tx.query(`
        UPDATE inv_stock
        SET qty_reserved = qty_reserved + ?
        WHERE store_id = ? AND sku = ? AND qty_on_hand - qty_reserved >= ?
      `, [line.qty, storeId, line.sku, line.qty]);
      if (result.rowCount !== 1) {
        const row = (await tx.query<{ available: number }>(`
          SELECT qty_on_hand - qty_reserved AS available FROM inv_stock
          WHERE store_id = ? AND sku = ?
        `, [storeId, line.sku])).rows[0];
        this.recordFailure(storeId, false);
        await this.releaseInTransaction(tx, orderId);
        return {
          kind: "out-of-stock",
          sku: line.sku,
          available: Number(row?.available ?? 0),
          requested: line.qty
        };
      }
      const reservationId = randomUUID();
      reservationIds.push(reservationId);
      await tx.query("INSERT INTO inv_reservations VALUES (?, ?, ?, ?, ?, 'reserved')",
        [reservationId, orderId, storeId, line.sku, line.qty]);
    }
    this.recordFailure(storeId, false);
    return { kind: "reserved", reservationIds };
  }

  async replaceReservationInTransaction(
    tx: StoreConnection,
    orderId: string,
    storeId: string,
    lines: Array<{ sku: string; qty: number }>
  ): Promise<ReservationResult> {
    const state = this.breakerState(storeId);
    if (state === "OPEN") return { kind: "unavailable" };
    if (!await this.isEnabled()) {
      this.recordFailure(storeId, true);
      return { kind: "unavailable" };
    }

    await this.releaseInTransaction(tx, orderId);
    const reservationIds: string[] = [];
    for (const line of lines) {
      const result = await tx.query(`
        UPDATE inv_stock
        SET qty_reserved = qty_reserved + ?
        WHERE store_id = ? AND sku = ? AND qty_on_hand - qty_reserved >= ?
      `, [line.qty, storeId, line.sku, line.qty]);
      if (result.rowCount !== 1) {
        const row = (await tx.query<{ available: number }>(`
          SELECT qty_on_hand - qty_reserved AS available FROM inv_stock
          WHERE store_id = ? AND sku = ?
        `, [storeId, line.sku])).rows[0];
        this.recordFailure(storeId, false);
        return {
          kind: "out-of-stock",
          sku: line.sku,
          available: Number(row?.available ?? 0),
          requested: line.qty
        };
      }
      const reservationId = randomUUID();
      reservationIds.push(reservationId);
      await tx.query("INSERT INTO inv_reservations VALUES (?, ?, ?, ?, ?, 'reserved')",
        [reservationId, orderId, storeId, line.sku, line.qty]);
    }
    this.recordFailure(storeId, false);
    return { kind: "reserved", reservationIds };
  }

  async release(orderId: string): Promise<void> {
    await this.db.transaction((tx) => this.releaseInTransaction(tx, orderId));
  }

  async releaseLines(orderId: string, skus: string[]): Promise<void> {
    await this.db.transaction((tx) => this.releaseInTransaction(tx, orderId, skus));
  }

  async releaseInTransaction(tx: StoreConnection, orderId: string, skus?: string[]): Promise<void> {
    const skuFilter = skus && skus.length > 0 ? `AND sku IN (${skus.map(() => "?").join(",")})` : "";
    const reservations = (await tx.query<{ store_id: string; sku: string; qty: number }>(`
      SELECT store_id, sku, qty FROM inv_reservations
      WHERE order_id = ? AND status = 'reserved' ${skuFilter}
    `, [orderId, ...(skus ?? [])])).rows;
    for (const item of reservations) {
      await tx.query(`
        UPDATE inv_stock SET qty_reserved = qty_reserved - ?
        WHERE store_id = ? AND sku = ?
      `, [item.qty, item.store_id, item.sku]);
    }
    await tx.query(`
      UPDATE inv_reservations SET status = 'released'
      WHERE order_id = ? AND status = 'reserved' ${skuFilter}
    `, [orderId, ...(skus ?? [])]);
  }

  async commitSaleInTransaction(tx: StoreConnection, orderId: string): Promise<void> {
    const reservations = (await tx.query<{ store_id: string; sku: string; qty: number }>(`
      SELECT store_id, sku, qty FROM inv_reservations
      WHERE order_id = ? AND status = 'reserved'
    `, [orderId])).rows;
    for (const item of reservations) {
      const result = await tx.query(`
        UPDATE inv_stock
        SET qty_on_hand = qty_on_hand - ?, qty_reserved = qty_reserved - ?
        WHERE store_id = ? AND sku = ? AND qty_on_hand >= ? AND qty_reserved >= ?
      `, [item.qty, item.qty, item.store_id, item.sku, item.qty, item.qty]);
      if (result.rowCount !== 1) throw new Error(`Cannot finalize inventory reservation for ${orderId}`);
    }
    await tx.query("UPDATE inv_reservations SET status = 'consumed' WHERE order_id = ? AND status = 'reserved'",
      [orderId]);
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
