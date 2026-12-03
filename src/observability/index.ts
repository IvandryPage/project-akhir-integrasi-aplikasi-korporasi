import type { Store } from "../db/store.js";

export class Observability {
  constructor(private readonly db: Store) {}

  async trace(traceId: string, orderId: string, component: string, event: string, detail?: string): Promise<void> {
    await this.db.query(`
      INSERT INTO trace_events (trace_id, order_id, component, event, at, detail)
      VALUES (?, ?, ?, ?, ?, ?)
    `, [traceId, orderId, component, event, new Date().toISOString(), detail ?? null]);
    console.log(JSON.stringify({ level: "info", trace_id: traceId, order_id: orderId, component, event }));
  }
}
