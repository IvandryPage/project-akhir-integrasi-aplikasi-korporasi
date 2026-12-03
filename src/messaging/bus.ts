import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { retryDelayMs } from "./retry.js";

export interface CloudEvent<T = Record<string, unknown>> {
  id: string;
  type: string;
  source: string;
  time: string;
  datacontenttype: "application/json";
  traceparent: string;
  data: T;
}

export type MessageHandler = (event: CloudEvent) => Promise<void>;

export interface MessageBus {
  publish(routingKey: string, event: CloudEvent): void | Promise<void>;
  relayOutbox(): number | Promise<number>;
  processDue(handler: MessageHandler): Promise<void>;
  replayDlq(id: string): boolean | Promise<boolean>;
  close?(): Promise<void>;
}

interface QueuedMessage {
  id: string;
  queue: string;
  event_id: string;
  payload: string;
  attempts: number;
}

export class SqliteBus implements MessageBus {
  private readonly activeQueues = new Set<string>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly retryMax: number,
    private readonly timeScale: number
  ) {}

  publish(routingKey: string, event: CloudEvent): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO bus_messages
        (id, queue, event_id, payload, attempts, next_attempt_at, status)
      VALUES (?, ?, ?, ?, 0, ?, 'pending')
    `).run(randomUUID(), routingKey, event.id, JSON.stringify(event), Date.now());
  }

  relayOutbox(): number {
    const enabled = this.db.prepare(
      "SELECT enabled FROM app_toggles WHERE name = 'outbox-relay'"
    ).get() as { enabled: number } | undefined;
    if (!enabled?.enabled) return 0;
    const rows = this.db.prepare(`
      SELECT event_id, routing_key, payload FROM outbox
      WHERE published_at IS NULL ORDER BY created_at LIMIT 100
    `).all() as Array<{ event_id: string; routing_key: string; payload: string }>;
    if (rows.length === 0) return 0;

    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of rows) {
        this.publish(row.routing_key, JSON.parse(row.payload) as CloudEvent);
        this.db.prepare("UPDATE outbox SET published_at = ? WHERE event_id = ?")
          .run(new Date().toISOString(), row.event_id);
      }
      this.db.exec("COMMIT");
      return rows.length;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async processDue(handler: MessageHandler): Promise<void> {
    const rows = this.db.prepare(`
      SELECT id, queue, event_id, payload, attempts FROM bus_messages
      WHERE status = 'pending' AND next_attempt_at <= ?
      ORDER BY next_attempt_at LIMIT 100
    `).all(Date.now());
    const messages: QueuedMessage[] = rows.map((row) => ({
      id: String(row.id),
      queue: String(row.queue),
      event_id: String(row.event_id),
      payload: String(row.payload),
      attempts: Number(row.attempts)
    }));
    const byQueue = new Map<string, QueuedMessage[]>();
    for (const message of messages) {
      const current = byQueue.get(message.queue) ?? [];
      current.push(message);
      byQueue.set(message.queue, current);
    }

    await Promise.all([...byQueue.entries()].map(async ([queue, queueMessages]) => {
      if (this.activeQueues.has(queue)) return;
      this.activeQueues.add(queue);
      try {
        for (const message of queueMessages) {
          try {
            await handler(JSON.parse(message.payload) as CloudEvent);
            this.db.prepare("DELETE FROM bus_messages WHERE id = ?").run(message.id);
          } catch (error) {
            const attempts = message.attempts + 1;
            const reason = error instanceof Error ? error.message : String(error);
            if (attempts >= this.retryMax) {
              this.db.exec("BEGIN IMMEDIATE");
              try {
                this.db.prepare(`
                  INSERT INTO bus_dlq (id, queue, event_id, payload, last_error, moved_at, attempts)
                  VALUES (?, ?, ?, ?, ?, ?, ?)
                `).run(randomUUID(), queue, message.event_id, message.payload, reason, new Date().toISOString(), attempts);
                this.db.prepare("DELETE FROM bus_messages WHERE id = ?").run(message.id);
                this.db.exec("COMMIT");
              } catch (dbError) {
                this.db.exec("ROLLBACK");
                throw dbError;
              }
            } else {
              this.db.prepare(`
                UPDATE bus_messages SET attempts = ?, next_attempt_at = ?, last_error = ?
                WHERE id = ?
              `).run(
                attempts,
                Date.now() + retryDelayMs(attempts, Math.random, this.timeScale),
                reason,
                message.id
              );
            }
          }
        }
      } finally {
        this.activeQueues.delete(queue);
      }
    }));
  }

  replayDlq(id: string): boolean {
    const row = this.db.prepare(
      "SELECT queue, event_id, payload FROM bus_dlq WHERE id = ?"
    ).get(id) as { queue: string; event_id: string; payload: string } | undefined;
    if (!row) return false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`
        INSERT OR IGNORE INTO bus_messages
          (id, queue, event_id, payload, attempts, next_attempt_at, status)
        VALUES (?, ?, ?, ?, 0, ?, 'pending')
      `).run(randomUUID(), row.queue, row.event_id, row.payload, Date.now());
      this.db.prepare("DELETE FROM bus_dlq WHERE id = ?").run(id);
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
