import { createHash, randomUUID } from "node:crypto";
import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { DatabaseSync } from "node:sqlite";
import { initializeDatabases } from "./db/index.js";
import { CatalogModule } from "./modules/catalog/index.js";
import { InventoryModule } from "./modules/inventory/index.js";
import { OrderError, OrderHub, type OrderRequest } from "./modules/orders/index.js";
import { LoyaltyModule } from "./modules/loyalty/index.js";
import { SqliteBus, type CloudEvent } from "./messaging/bus.js";
import { PosLegacyAdapter } from "./adapters/pos-legacy/index.js";
import { WhatsAppTranslator } from "./adapters/whatsapp/index.js";
import { Observability } from "./observability/index.js";
import QRCode from "qrcode";

const envFile = resolve(process.cwd(), ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export type PortalName = "customer" | "cs" | "picker" | "pos" | "admin";
interface ApplicationOptions {
  databasePath?: string;
  posDatabasePath?: string;
  timeScale?: number;
  retryMax?: number;
  breakerOpenSeconds?: number;
  corsOrigins?: string[];
  startWorkers?: boolean;
}

export interface ServerConfig {
  host: string;
  apiPort: number;
  portalPorts: Record<PortalName, number>;
}

const portalNames: PortalName[] = ["customer", "cs", "picker", "pos", "admin"];
const disclaimer = "Prototype akademik IAK — bukan aplikasi resmi Manna Kampus";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schema = JSON.parse(readFileSync(join(root, "contracts", "schemas", "order.v1.json"), "utf8")) as object;
const validator = new Ajv2020({ allErrors: true, strict: false }).compile(schema);

export async function createApplication(options: ApplicationOptions = {}): Promise<{
  app: FastifyInstance;
  tick: () => Promise<void>;
  close: () => Promise<void>;
  omni: DatabaseSync;
  legacyPos: DatabaseSync;
  bus: SqliteBus;
  pos: PosLegacyAdapter;
}> {
  const databasePath = options.databasePath ?? process.env.DATABASE_PATH ?? "./data/omni.db";
  const posDatabasePath = options.posDatabasePath ?? (
    databasePath === ":memory:" ? ":memory:" : join(dirname(resolve(databasePath)), "legacy_pos.db")
  );
  const databases = initializeDatabases(databasePath, posDatabasePath);
  const { omni, legacyPos } = databases;
  const timeScale = options.timeScale ?? Number(process.env.TIME_SCALE ?? 1);
  const retryMax = options.retryMax ?? Number(process.env.RETRY_MAX ?? 6);
  const breakerOpenSeconds = options.breakerOpenSeconds ?? Number(process.env.CB_OPEN_SECONDS ?? 30);
  const busName = process.env.BUS ?? "sqlite";
  if (busName === "rabbit") throw new Error("BUS=rabbit is optional and not implemented; use BUS=sqlite for this prototype.");
  if (busName !== "sqlite") throw new Error(`Unsupported BUS value: ${busName}`);

  const observability = new Observability(omni);
  const catalog = new CatalogModule(omni);
  const inventory = new InventoryModule(
    omni,
    timeScale,
    breakerOpenSeconds,
    Number(process.env.CB_FAILURE_RATE ?? 0.5)
  );
  const bus = new SqliteBus(omni, retryMax, timeScale);
  const orders = new OrderHub(omni, catalog, inventory, bus, observability);
  const loyalty = new LoyaltyModule(omni);
  const pos = new PosLegacyAdapter(legacyPos, omni, bus, observability);
  const whatsapp = new WhatsAppTranslator(catalog);
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  const serverConfig = getServerConfig();
  await app.register(cors, {
    origin: options.corsOrigins ?? getPortalOrigins(serverConfig),
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["content-type", "idempotency-key", "traceparent"],
    maxAge: 600
  });
  let timer: ReturnType<typeof setInterval> | undefined;
  let tickRunning = false;

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiProblem) {
      return reply.code(error.status).type("application/problem+json").send(problemBody(error, request.url));
    }
    if (error instanceof OrderError) {
      return reply.code(error.status).type("application/problem+json").send(problemBody(error, request.url));
    }
    const statusCode = error instanceof Error && "statusCode" in error && typeof error.statusCode === "number"
      ? error.statusCode
      : 500;
    if (statusCode < 500) {
      return reply.code(statusCode).type("application/problem+json").send({
        type: "about:blank",
        title: statusCode === 404 ? "Not Found" : "Bad Request",
        status: statusCode,
        detail: error instanceof Error ? error.message : String(error),
        instance: request.url
      });
    }
    request.log.error(error);
    return reply.code(500).type("application/problem+json").send({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      detail: "Terjadi kesalahan internal.",
      instance: request.url
    });
  });

  app.get("/", async () => ({
    service: "Order-to-POS API Gateway",
    status: "ok",
    portals: Object.fromEntries(portalNames.map((name) => [name, `http://${serverConfig.host}:${serverConfig.portalPorts[name]}`])),
    disclaimer
  }));
  app.get("/health", async () => ({ status: "ok", disclaimer }));

  app.get("/v1/products", async (request) => {
    const storeId = String((request.query as { store?: string }).store ?? "MK5");
    ensureStore(omni, storeId);
    return { products: catalog.list(storeId), storeId };
  });

  app.get("/v1/products/:sku/availability", async (request) => {
    const { sku } = request.params as { sku: string };
    const product = catalog.get(sku);
    if (!product) throw new ApiProblem(404, "product-not-found", "Produk tidak ditemukan.");
    const query = request.query as { stores?: string };
    const stores = (query.stores ?? "MK1,MK5").split(",").map((store) => store.trim());
    for (const store of stores) ensureStore(omni, store);
    return { sku, stores: catalog.availability(sku, stores) };
  });

  app.post("/v1/orders", async (request, reply) => {
    enforceRateLimit(request);
    const key = request.headers["idempotency-key"];
    if (typeof key !== "string") throw new ApiProblem(400, "idempotency-key-required", "Header Idempotency-Key wajib diisi.");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
      throw new ApiProblem(400, "invalid-idempotency-key", "Idempotency-Key harus berupa UUID.");
    }
    const body = request.body as OrderRequest;
    if (!validator(body)) {
      throw new ApiProblem(422, "invalid-order", "Payload tidak sesuai order.v1.json.", validator.errors);
    }
    ensureStore(omni, body.storeId);
    const traceparent = getTraceparent(request);
    const result = orders.create(body, key, traceparent);
    reply.header("traceparent", traceparent);
    if (result.body.status === "PENDING_STOCK") {
      return reply.code(202).send(result.body);
    }
    if (result.statusCode === 201) reply.header("Location", `/v1/orders/${result.body.orderId}`);
    return reply.code(result.statusCode).send(result.body);
  });

  app.get("/v1/orders", async (request) => {
    const customerRef = String((request.query as { customerRef?: string }).customerRef ?? "");
    if (!customerRef) throw new ApiProblem(400, "customer-reference-required", "Parameter customerRef wajib diisi.");
    const member = omni.prepare("SELECT member_id FROM loy_members WHERE member_id = ?").get(customerRef);
    if (!member) throw new ApiProblem(404, "member-not-found", "Anggota demo tidak ditemukan.");
    return { orders: orders.listForCustomer(customerRef) };
  });

  app.patch("/v1/orders/:orderId", async (request) => {
    const orderId = (request.params as { orderId: string }).orderId;
    const existing = orders.get(orderId);
    if (!existing) throw new ApiProblem(404, "order-not-found", "Pesanan tidak ditemukan.");
    const body = request.body as { lines?: Array<{ sku: string; qty: number }> } | undefined;
    if (!body || Object.keys(body).length !== 1 || !Object.hasOwn(body, "lines")) {
      throw new ApiProblem(422, "invalid-order-update", "Payload perubahan hanya boleh berisi lines.");
    }
    const candidate: OrderRequest = {
      channel: existing.channel,
      storeId: existing.storeId,
      ...(existing.customerRef ? { customerRef: existing.customerRef } : {}),
      lines: body.lines as Array<{ sku: string; qty: number }>,
      paymentMethod: existing.paymentMethod
    };
    if (!validator(candidate)) {
      throw new ApiProblem(422, "invalid-order", "Payload tidak sesuai order.v1.json.", validator.errors);
    }
    return orders.updateLines(orderId, candidate.lines);
  });

  app.get("/v1/orders/:orderId", async (request) => {
    const order = orders.get((request.params as { orderId: string }).orderId);
    if (!order) throw new ApiProblem(404, "order-not-found", "Pesanan tidak ditemukan.");
    return order;
  });

  app.get("/v1/stores/:storeId/orders", async (request) => {
    const { storeId } = request.params as { storeId: string };
    ensureStore(omni, storeId);
    const statuses = String((request.query as { status?: string }).status ?? "PAY_AT_STORE,PAID,PICKING,PARTIAL,READY")
      .split(",").map((status) => status.trim());
    return { orders: orders.listForStore(storeId, statuses) };
  });

  app.post("/v1/orders/:orderId/ready", async (request) => {
    const body = request.body as { partial?: boolean; missingSkus?: string[] } | undefined;
    return orders.markReady(
      (request.params as { orderId: string }).orderId,
      Boolean(body?.partial),
      body?.missingSkus ?? []
    );
  });

  app.get("/v1/pickups/:pickupCode", async (request) => {
    const { pickupCode } = request.params as { pickupCode: string };
    const order = orders.getPickup(pickupCode);
    const items = pos.loadBasket(order.orderId);
    const updated = orders.markPickupScanned(order.orderId);
    return { orderId: order.orderId, storeId: order.storeId, status: updated.status, total: order.total, items };
  });

  app.post("/v1/orders/:orderId/pay", async (request) => {
    const order = orders.get((request.params as { orderId: string }).orderId);
    if (!order) throw new ApiProblem(404, "order-not-found", "Pesanan tidak ditemukan.");
    if (order.status !== "POSTED_TO_POS" && order.status !== "COMPLETED") {
      throw new ApiProblem(409, "invalid-order-state", "Pesanan belum dimuat ke POS.");
    }
    const rawBody = request.body;
    if (rawBody !== undefined && (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody))) {
      throw new ApiProblem(422, "invalid-payment", "Rincian pembayaran harus berupa objek.");
    }
    const body = rawBody as { method?: string; amountPaid?: number } | undefined;
    if (body && Object.keys(body).some((key) => !["method", "amountPaid"].includes(key))) {
      throw new ApiProblem(422, "invalid-payment", "Rincian pembayaran tidak valid.");
    }
    const method = body && Object.hasOwn(body, "method") ? body.method : "cash";
    if (typeof method !== "string" || (method !== "cash" && method !== "card" && method !== "qris")) {
      throw new ApiProblem(422, "invalid-payment-method", "Metode pembayaran POS harus cash, card, atau qris.");
    }
    const amountPaid = body && Object.hasOwn(body, "amountPaid") ? body.amountPaid : order.total;
    if (typeof amountPaid !== "number" || !Number.isSafeInteger(amountPaid) || amountPaid < order.total ||
      (method !== "cash" && amountPaid !== order.total)) {
      throw new ApiProblem(422, "invalid-payment-amount", "Nominal pembayaran tidak sesuai total pesanan.");
    }
    const receiptNo = pos.createSale(
      order.orderId,
      order.total,
      order.customerRef,
      makeTraceparent(order.traceId),
      { method, paid: amountPaid }
    );
    orders.recordPayment(order.orderId);
    return { receiptNo, orderId: order.orderId, total: order.total, method, amountPaid, changeDue: amountPaid - order.total };
  });

  app.get("/v1/orders/:orderId/rewards", async (request) => {
    const order = orders.get((request.params as { orderId: string }).orderId);
    if (!order) throw new ApiProblem(404, "order-not-found", "Pesanan tidak ditemukan.");
    const rewards = order.customerRef ? loyalty.getMember(order.customerRef) : undefined;
    return { orderId: order.orderId, status: order.status, rewards: rewards ?? null };
  });

  app.post("/v1/orders/:orderId/partial-decision", async (request) => {
    const body = request.body as { decision?: string } | undefined;
    const decision = body?.decision;
    if (!body || Object.keys(body).length !== 1 || (decision !== "continue" && decision !== "refund")) {
      throw new ApiProblem(422, "invalid-partial-decision", "Pilihan harus berupa continue atau refund.");
    }
    return orders.resolvePartial(
      (request.params as { orderId: string }).orderId,
      decision
    );
  });

  app.get("/v1/pickups/:pickupCode/qr", async (request, reply) => {
    const { pickupCode } = request.params as { pickupCode: string };
    orders.getPickup(pickupCode);
    const svg = await QRCode.toString(pickupCode, {
      type: "svg",
      margin: 1,
      color: { dark: "#10212c", light: "#ffffff" }
    });
    return reply.type("image/svg+xml; charset=utf-8").send(svg);
  });

  app.get("/v1/privacy/requests", async (request) => {
    const memberRef = String((request.query as { memberRef?: string }).memberRef ?? "");
    if (!memberRef) throw new ApiProblem(400, "member-reference-required", "Parameter memberRef wajib diisi.");
    const member = omni.prepare("SELECT member_id FROM loy_members WHERE member_id = ?").get(memberRef);
    if (!member) throw new ApiProblem(404, "member-not-found", "Anggota demo tidak ditemukan.");
    return {
      requests: omni.prepare(`
        SELECT request_id AS requestId, member_id AS memberRef, request_type AS requestType,
          status, created_at AS createdAt, resolved_at AS resolvedAt
        FROM privacy_requests WHERE member_id = ? ORDER BY created_at DESC
      `).all(memberRef)
    };
  });

  app.post("/v1/privacy/requests", async (request, reply) => {
    const body = request.body as { memberRef?: string; requestType?: string } | undefined;
    if (!body || Object.keys(body).length !== 2 ||
      typeof body.memberRef !== "string" || !body.memberRef.trim() ||
      typeof body.requestType !== "string" ||
      !["ACCESS", "CORRECT", "DELETE"].includes(body.requestType)) {
      throw new ApiProblem(422, "invalid-privacy-request", "Jenis permintaan atau anggota tidak valid.");
    }
    const member = omni.prepare("SELECT member_id FROM loy_members WHERE member_id = ?").get(body.memberRef);
    if (!member) throw new ApiProblem(404, "member-not-found", "Anggota demo tidak ditemukan.");
    const requestId = `DSR-${randomUUID().slice(0, 8).toUpperCase()}`;
    const createdAt = new Date().toISOString();
    omni.prepare(`
      INSERT INTO privacy_requests (request_id, member_id, request_type, status, created_at)
      VALUES (?, ?, ?, 'OPEN', ?)
    `).run(requestId, body.memberRef, body.requestType, createdAt);
    return reply.code(201).send({ requestId, memberRef: body.memberRef, requestType: body.requestType, status: "OPEN", createdAt });
  });

  const cancelOrder = (orderId: string, suppliedKey: unknown, reply: FastifyReply) => {
    const key = suppliedKey;
    if (typeof key !== "string") throw new ApiProblem(400, "idempotency-key-required", "Header Idempotency-Key wajib diisi.");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
      throw new ApiProblem(400, "invalid-idempotency-key", "Idempotency-Key harus berupa UUID.");
    }
    const scopedKey = `cancel:${key}`;
    const requestHash = createHash("sha256").update(orderId).digest("hex");
    const existing = omni.prepare(`
      SELECT request_hash, response_status, response_body, created_at
      FROM gw_idempotency_keys WHERE key = ?
    `).get(scopedKey) as { request_hash: string; response_status: number; response_body: string; created_at: string } | undefined;
    if (existing && Date.now() - Date.parse(existing.created_at) <= 24 * 60 * 60 * 1000) {
      if (existing.request_hash !== requestHash) {
        throw new ApiProblem(422, "idempotency-key-reused", "Idempotency-Key sudah digunakan dengan isi berbeda.");
      }
      return reply.code(202).send(JSON.parse(existing.response_body));
    }
    if (existing) omni.prepare("DELETE FROM gw_idempotency_keys WHERE key = ?").run(scopedKey);
    const order = orders.cancel(orderId);
    const response = { orderId: order.orderId, status: order.status };
    omni.prepare(`
      INSERT INTO gw_idempotency_keys (key, request_hash, response_status, response_body, created_at)
      VALUES (?, ?, 202, ?, ?)
    `).run(scopedKey, requestHash, JSON.stringify(response), new Date().toISOString());
    return reply.code(202).send(response);
  };

  app.post("/v1/orders/:orderId/cancellations", async (request, reply) =>
    cancelOrder((request.params as { orderId: string }).orderId, request.headers["idempotency-key"], reply));
  app.delete("/v1/orders/:orderId", async (request, reply) =>
    cancelOrder((request.params as { orderId: string }).orderId, request.headers["idempotency-key"], reply));

  app.post("/v1/whatsapp/suggestions", async (request) => {
    const body = request.body as { text?: string } | undefined;
    if (typeof body?.text !== "string") throw new ApiProblem(422, "invalid-message", "Isi pesan wajib berupa teks.");
    return { suggestions: whatsapp.suggest(body.text) };
  });

  app.get("/admin/state", async (request) => {
    return { ...orders.getDashboard(), pos: pos.summary(), disclaimer };
  });

  app.get("/admin/reports/sales", async (request) => {
    const date = String((request.query as { date?: string }).date ?? new Date().toISOString().slice(0, 10));
    const parsedDate = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== date) {
      throw new ApiProblem(422, "invalid-report-date", "Tanggal laporan harus menggunakan YYYY-MM-DD.");
    }
    return pos.dailySales(date);
  });

  app.get("/admin/privacy/requests", async () => ({
    requests: omni.prepare(`
      SELECT request_id AS requestId, member_id AS memberRef, request_type AS requestType,
        status, created_at AS createdAt, resolved_at AS resolvedAt
      FROM privacy_requests ORDER BY created_at DESC
    `).all()
  }));

  app.post("/admin/privacy/requests/:requestId/resolve", async (request) => {
    const { requestId } = request.params as { requestId: string };
    const body = request.body as { decision?: string } | undefined;
    if (!body || Object.keys(body).length !== 1 || typeof body.decision !== "string" ||
      !["COMPLETED", "REJECTED"].includes(body.decision)) {
      throw new ApiProblem(422, "invalid-privacy-resolution", "Keputusan harus COMPLETED atau REJECTED.");
    }
    const result = omni.prepare(`
      UPDATE privacy_requests SET status = ?, resolved_at = ?
      WHERE request_id = ? AND status = 'OPEN'
    `).run(body.decision, new Date().toISOString(), requestId);
    if (result.changes === 0) {
      const exists = omni.prepare("SELECT status FROM privacy_requests WHERE request_id = ?").get(requestId);
      if (!exists) throw new ApiProblem(404, "privacy-request-not-found", "Permintaan privasi tidak ditemukan.");
      throw new ApiProblem(409, "privacy-request-closed", "Permintaan ini sudah diselesaikan.");
    }
    return { requestId, status: body.decision };
  });

  app.get("/admin/orders/:orderId/trace", async (request) => {
    const orderId = (request.params as { orderId: string }).orderId;
    const order = orders.get(orderId);
    if (!order) throw new ApiProblem(404, "order-not-found", "Pesanan tidak ditemukan.");
    const traceEvents = omni.prepare(`
      SELECT trace_id AS traceId, order_id AS orderId, component, event, at, detail
      FROM trace_events WHERE order_id = ? ORDER BY id
    `).all(orderId);
    return { orderId, traceId: order.traceId, statusHistory: orders.getTimeline(orderId), traceEvents };
  });

  app.post("/admin/toggles", async (request) => {
    const body = request.body as {
      inventory?: boolean; posMK5?: boolean; outboxRelay?: boolean; shadowMode?: boolean
    } | undefined;
    const toggleKeys = ["inventory", "posMK5", "outboxRelay", "shadowMode"];
    if (!body || Object.keys(body).length === 0 ||
      Object.keys(body).some((key) => !toggleKeys.includes(key)) ||
      Object.values(body).some((value) => typeof value !== "boolean")) {
      throw new ApiProblem(422, "invalid-toggles", "Toggle harus berisi satu atau lebih pilihan boolean yang dikenal.");
    }
    if (body.inventory !== undefined) inventory.setEnabled(Boolean(body.inventory));
    if (body.posMK5 !== undefined) {
      omni.prepare("UPDATE app_toggles SET enabled = ? WHERE name = 'pos-MK5'").run(body.posMK5 ? 1 : 0);
    }
    if (body.outboxRelay !== undefined) {
      omni.prepare("UPDATE app_toggles SET enabled = ? WHERE name = 'outbox-relay'").run(body.outboxRelay ? 1 : 0);
    }
    if (body.shadowMode !== undefined) {
      omni.prepare("UPDATE app_toggles SET enabled = ? WHERE name = 'shadow-mode'").run(body.shadowMode ? 1 : 0);
    }
    return { toggles: omni.prepare("SELECT name, enabled FROM app_toggles").all() };
  });

  app.post("/admin/dlq/:id/replay", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!bus.replayDlq(id)) throw new ApiProblem(404, "dlq-message-not-found", "Pesan DLQ tidak ditemukan.");
    return reply.code(202).send({ id, status: "REPLAY_QUEUED" });
  });

  const tick = async (): Promise<void> => {
    if (tickRunning) return;
    tickRunning = true;
    try {
      orders.retryPendingOrders();
      bus.relayOutbox();
      await bus.processDue(async (event: CloudEvent) => {
        if (event.type === "order.created") {
          pos.receiveOrderCreated(event);
        } else if (event.type === "order.updated") {
          pos.receiveOrderUpdated(event);
        } else if (event.type === "order.cancelled") {
          pos.receiveOrderCancelled(event);
        } else if (event.type === "order.partial") {
          pos.receiveOrderCreated(event);
        } else if (event.type === "order.posted_to_pos") {
          orders.recordPostedToPos(event);
        } else if (event.type === "sale.completed") {
          orders.completeSale(event);
          loyalty.processSale(event);
        } else if (event.type === "stock.reserved" || event.type === "stock.released") {
          orders.recordStockEvent(event);
        } else if (event.type !== "order.ready") {
          throw new Error(`No message handler registered for ${event.type}`);
        }
      });
    } finally {
      tickRunning = false;
    }
  };
  if (options.startWorkers !== false) {
    timer = setInterval(() => {
      void tick().catch((error: unknown) => {
        console.error(JSON.stringify({
          level: "error",
          component: "message-worker",
          error: error instanceof Error ? error.message : String(error)
        }));
      });
    }, 100);
    timer.unref();
  }

  return {
    app,
    tick,
    omni,
    legacyPos,
    bus,
    pos,
    close: async () => {
      if (timer) clearInterval(timer);
      await app.close();
      omni.close();
      legacyPos.close();
    }
  };
}

class ApiProblem extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly errors?: unknown
  ) {
    super(message);
  }
}

function problemBody(error: ApiProblem | OrderError, instance: string): Record<string, unknown> {
  return {
    type: `https://api.mannakampus.example/problems/${error instanceof ApiProblem ? error.code : error.code}`,
    title: error.message,
    status: error.status,
    detail: error.message,
    instance,
    ...(error instanceof ApiProblem && error.errors ? { errors: error.errors } : {})
  };
}

const rateCounts = new Map<string, { startedAt: number; count: number }>();
function enforceRateLimit(request: FastifyRequest): void {
  const bucketKey = request.ip;
  const now = Date.now();
  const current = rateCounts.get(bucketKey);
  if (!current || now - current.startedAt >= 60_000) {
    rateCounts.set(bucketKey, { startedAt: now, count: 1 });
    return;
  }
  current.count += 1;
  if (current.count > 120) throw new ApiProblem(429, "rate-limit-exceeded", "Batas permintaan terlampaui.");
}

function ensureStore(db: DatabaseSync, storeId: string): void {
  const exists = db.prepare("SELECT store_id FROM ref_stores WHERE store_id = ?").get(storeId);
  if (!exists) throw new ApiProblem(404, "store-not-found", "Gerai tidak ditemukan.");
}

function getTraceparent(request: FastifyRequest): string {
  const supplied = request.headers.traceparent;
  if (typeof supplied === "string" && /^00-[a-f0-9]{32}-[a-f0-9]{16}-[a-f0-9]{2}$/i.test(supplied)) return supplied;
  const traceId = randomUUID().replaceAll("-", "");
  const spanId = randomUUID().replaceAll("-", "").slice(0, 16);
  return `00-${traceId}-${spanId}-01`;
}

function makeTraceparent(traceId: string): string {
  return `00-${traceId}-${randomUUID().replaceAll("-", "").slice(0, 16)}-01`;
}

export function getServerConfig(): ServerConfig {
  return {
    host: process.env.HOST ?? "127.0.0.1",
    apiPort: Number(process.env.API_PORT ?? process.env.PORT ?? 3000),
    portalPorts: {
      customer: Number(process.env.CUSTOMER_PORT ?? 3001),
      cs: Number(process.env.CS_PORT ?? 3002),
      picker: Number(process.env.PICKER_PORT ?? 3003),
      pos: Number(process.env.POS_PORT ?? 3004),
      admin: Number(process.env.ADMIN_PORT ?? 3005)
    }
  };
}

function getPortalOrigins(config: ServerConfig): string[] {
  return [
    ...portalNames.map((name) => `http://${config.host}:${config.portalPorts[name]}`),
    ...(config.host === "127.0.0.1" ? portalNames.map((name) => `http://localhost:${config.portalPorts[name]}`) : [])
  ];
}

export function createPortalApplication(
  portal: PortalName,
  config: ServerConfig = getServerConfig()
): FastifyInstance {
  const htmlPath = join(root, "public", "index.html");
  let html = readFileSync(htmlPath, "utf8");
  const apiBase = `http://${config.host}:${config.apiPort}`;
  const attributes = [
    `data-app-view="${portal}"`,
    `data-api-base="${apiBase.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`
  ];
  html = html.replace("<body>", `<body ${attributes.join(" ")}>`);
  const app = Fastify({ logger: false });
  app.get("/", async (_request, reply) => reply.type("text/html; charset=utf-8").send(html));
  app.get("/styles.css", async (_request, reply) => reply.type("text/css; charset=utf-8").send(readFileSync(join(root, "public", "styles.css"))));
  app.get("/app.js", async (_request, reply) => reply.type("text/javascript; charset=utf-8").send(readFileSync(join(root, "public", "app.js"))));
  app.get("/health", async () => ({ status: "ok", portal }));
  return app;
}

export async function startServices(config: ServerConfig = getServerConfig()): Promise<{
  api: FastifyInstance;
  portals: Record<PortalName, FastifyInstance>;
  close: () => Promise<void>;
}> {
  const runtime = await createApplication({ corsOrigins: getPortalOrigins(config) });
  const portals = {} as Record<PortalName, FastifyInstance>;
  try {
    await runtime.app.listen({ port: config.apiPort, host: config.host });
    for (const name of portalNames) {
      const portal = createPortalApplication(name, config);
      portals[name] = portal;
      await portal.listen({ port: config.portalPorts[name], host: config.host });
    }
  } catch (error) {
    for (const portal of Object.values(portals)) await portal.close();
    await runtime.close();
    throw error;
  }
  return {
    api: runtime.app,
    portals,
    close: async () => {
      for (const portal of Object.values(portals)) await portal.close();
      await runtime.close();
    }
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = getServerConfig();
  mkdirSync("./data", { recursive: true });
  void startServices(config)
    .then(() => {
      console.log(`Order-to-POS API Gateway: http://${config.host}:${config.apiPort}`);
      for (const portal of portalNames) console.log(`${portal}: http://${config.host}:${config.portalPorts[portal]}`);
    })
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
