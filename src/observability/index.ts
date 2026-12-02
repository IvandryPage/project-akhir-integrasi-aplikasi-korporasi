import type { DatabaseSync } from "node:sqlite";

export class Observability {
  constructor(private readonly db: DatabaseSync) {}

  trace(traceId: string, orderId: string, component: string, event: string, detail?: string): void {
    this.db.prepare(`
      INSERT INTO trace_events (trace_id, order_id, component, event, at, detail)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(traceId, orderId, component, event, new Date().toISOString(), detail ?? null);
    console.log(JSON.stringify({ level: "info", trace_id: traceId, order_id: orderId, component, event }));
  }
}
