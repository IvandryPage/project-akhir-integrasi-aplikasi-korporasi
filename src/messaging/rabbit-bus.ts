import { randomUUID } from "node:crypto";
import amqp, {
  type Channel,
  type ChannelModel,
  type ConfirmChannel,
  type ConsumeMessage,
} from "amqplib";
import type { Store } from "../db/store.js";
import { retryDelayMs } from "./retry.js";
import type { CloudEvent, MessageBus, MessageHandler } from "./bus.js";

const exchangeName = "omni.events";
const retryExchangeName = "omni.retry";
const deadLetterTable = "integration.dead_letters";
const retryTable = "integration.retry_messages";

export class RabbitBus implements MessageBus {
  private readonly consumers: string[] = [];
  private closed = false;

  private constructor(
    private readonly connection: ChannelModel,
    private readonly channel: ConfirmChannel,
    private readonly db: Store,
    private readonly retryMax: number,
    private readonly timeScale: number,
    private readonly stores: string[]
  ) {}

  static async connect(
    url: string,
    db: Store,
    retryMax: number,
    timeScale: number
  ): Promise<RabbitBus> {
    const connection = await amqp.connect(url);
    try {
      const channel = await connection.createConfirmChannel();
      await channel.assertExchange(exchangeName, "topic", { durable: true });
      await channel.assertExchange(retryExchangeName, "topic", { durable: true });
      const stores = (await db.query<{ store_id: string }>("SELECT store_id FROM ref_stores")).rows
        .map(({ store_id }) => store_id);
      if (stores.length === 0) throw new Error("No stores were found for RabbitMQ queue setup.");
      const bus = new RabbitBus(connection, channel, db, retryMax, timeScale, stores);
      await bus.assertTopology(channel);
      return bus;
    } catch (error) {
      await connection.close();
      throw error;
    }
  }

  async publish(routingKey: string, event: CloudEvent): Promise<void> {
    this.assertOpen();
    await publishConfirmed(this.channel, exchangeName, routingKey, Buffer.from(JSON.stringify(event)), {
      contentType: "application/cloudevents+json",
      persistent: true,
      messageId: event.id,
      timestamp: Math.floor(Date.parse(event.time) / 1000),
      headers: { "x-attempts": 0 }
    });
  }

  async relayOutbox(): Promise<number> {
    this.assertOpen();
    const enabled = (await this.db.query<{ enabled: number }>(
      "SELECT enabled FROM app_toggles WHERE name = 'outbox-relay'"
    )).rows[0];
    if (!enabled?.enabled) return 0;

    return this.db.transaction(async (tx) => {
      const rows = (await tx.query<{
        event_id: string; routing_key: string; payload: unknown
      }>(`
        SELECT event_id, routing_key, payload FROM outbox
        WHERE published_at IS NULL ORDER BY created_at LIMIT 100
        FOR UPDATE SKIP LOCKED
      `)).rows;
      for (const row of rows) {
        const event = parseEvent(row.payload);
        await publishConfirmed(this.channel, exchangeName, row.routing_key, Buffer.from(JSON.stringify(event)), {
          contentType: "application/cloudevents+json",
          persistent: true,
          messageId: event.id,
          timestamp: Math.floor(Date.parse(event.time) / 1000),
          headers: { "x-attempts": 0 }
        });
        await tx.query("UPDATE outbox SET published_at = ? WHERE event_id = ?",
          [new Date().toISOString(), row.event_id]);
      }
      return rows.length;
    });
  }

  async processDue(handler: MessageHandler): Promise<void> {
    this.assertOpen();
    if (this.consumers.length > 0) return;
    for (const storeId of this.stores) {
      const queue = `omni.worker.${storeId}`;
      await this.channel.consume(queue, (message) => {
        if (message) {
          void this.handleDelivery(message, handler).catch((error: unknown) => {
            console.error(JSON.stringify({
              level: "error",
              component: "rabbit-consumer",
              error: error instanceof Error ? error.message : String(error)
            }));
            this.channel.nack(message, false, true);
          });
        }
      }, { noAck: false });
      this.consumers.push(queue);
    }
  }

  async replayDlq(id: string): Promise<boolean> {
    this.assertOpen();
    const row = (await this.db.query<{ queue: string; payload: unknown }>(
      `SELECT queue, payload FROM ${deadLetterTable} WHERE id = ?`, [id]
    )).rows[0];
    if (!row) return false;
    const event = parseEvent(row.payload);
    await publishConfirmed(this.channel, exchangeName, row.queue, Buffer.from(JSON.stringify(event)), {
      contentType: "application/cloudevents+json",
      persistent: true,
      messageId: event.id,
      timestamp: Math.floor(Date.parse(event.time) / 1000),
      headers: { "x-attempts": 0 }
    });
    await this.db.query(`DELETE FROM ${deadLetterTable} WHERE id = ?`, [id]);
    return true;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.channel.close();
    await this.connection.close();
  }

  private async assertTopology(channel: Channel): Promise<void> {
    for (const storeId of this.stores) {
      const queue = `omni.worker.${storeId}`;
      await channel.assertQueue(queue, { durable: true });
      await channel.bindQueue(queue, exchangeName, `#.${storeId}`);
      for (let attempt = 1; attempt < this.retryMax; attempt += 1) {
        const retryQueue = this.retryQueue(storeId, attempt);
        await channel.assertQueue(retryQueue, {
          durable: true,
          arguments: {
            "x-message-ttl": retryDelayMs(attempt, () => 0.5, this.timeScale),
            "x-dead-letter-exchange": exchangeName
          }
        });
        await channel.bindQueue(retryQueue, retryExchangeName, `#.${storeId}`);
      }
    }
  }

  private async handleDelivery(message: ConsumeMessage, handler: MessageHandler): Promise<void> {
    const event = parseEvent(message.content.toString("utf8"));
    const routingKey = message.fields.routingKey;
    const attempts = Number(message.properties.headers?.["x-attempts"] ?? 0);
    try {
      await handler(event);
      await this.db.query(`DELETE FROM ${retryTable} WHERE event_id = ?`, [event.id]);
      this.channel.ack(message);
    } catch (error) {
      const nextAttempt = attempts + 1;
      const reason = error instanceof Error ? error.message : String(error);
      if (nextAttempt >= this.retryMax) {
        await this.db.query(`
          INSERT INTO ${deadLetterTable} (id, queue, event_id, payload, last_error, moved_at, attempts)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `, [randomUUID(), routingKey, event.id, JSON.stringify(event), reason, new Date().toISOString(), nextAttempt]);
        await this.db.query(`DELETE FROM ${retryTable} WHERE event_id = ?`, [event.id]);
        this.channel.ack(message);
        return;
      }

      const storeId = this.stores.find((store) => routingKey.endsWith(`.${store}`));
      if (!storeId) throw new Error(`No RabbitMQ store queue matches routing key ${routingKey}`);
      const retryQueue = this.retryQueue(storeId, nextAttempt);
      await this.db.query(`
        INSERT INTO ${retryTable} (event_id, queue, payload, attempts, next_attempt_at, last_error)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (event_id) DO UPDATE SET
          attempts = EXCLUDED.attempts,
          next_attempt_at = EXCLUDED.next_attempt_at,
          last_error = EXCLUDED.last_error
      `, [
        event.id, routingKey, JSON.stringify(event), nextAttempt,
        new Date(Date.now() + retryDelayMs(nextAttempt, () => 0.5, this.timeScale)).toISOString(), reason
      ]);
      await publishConfirmed(this.channel, retryExchangeName, routingKey, message.content, {
        contentType: message.properties.contentType,
        persistent: true,
        messageId: message.properties.messageId,
        timestamp: message.properties.timestamp,
        headers: { ...message.properties.headers, "x-attempts": nextAttempt }
      });
      this.channel.ack(message);
    }
  }

  private retryQueue(storeId: string, attempt: number): string {
    return `omni.retry.${storeId}.${attempt}`;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("RabbitMQ message bus is closed.");
  }
}

function parseEvent(value: unknown): CloudEvent {
  const parsed = typeof value === "string" ? JSON.parse(value) as unknown : value;
  if (!parsed || typeof parsed !== "object" || !("id" in parsed) || !("type" in parsed)) {
    throw new Error("Invalid CloudEvent payload received from the outbox or RabbitMQ.");
  }
  return parsed as CloudEvent;
}

function publishConfirmed(
  channel: ConfirmChannel,
  exchange: string,
  routingKey: string,
  content: Buffer,
  options: Parameters<ConfirmChannel["publish"]>[3]
): Promise<void> {
  return new Promise((resolve, reject) => {
    channel.publish(exchange, routingKey, content, options, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}
