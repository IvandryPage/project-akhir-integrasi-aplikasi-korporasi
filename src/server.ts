import { createHash, randomUUID } from "node:crypto";
import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { DatabaseSync } from "node:sqlite";
import { Pool } from "pg";
import { initializeDatabases } from "./db/index.js";
import { PostgresStore, SqliteStore, type Store } from "./db/store.js";
import { runPostgresMigrations } from "./db/postgres-migrations.js";
import { CatalogModule } from "./modules/catalog/index.js";
import { InventoryModule } from "./modules/inventory/index.js";
import { OrderError, OrderHub, type OrderRequest } from "./modules/orders/index.js";
import { LoyaltyModule } from "./modules/loyalty/index.js";
import { SqliteBus, type CloudEvent, type MessageBus } from "./messaging/bus.js";
import { RabbitBus } from "./messaging/rabbit-bus.js";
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
  databaseUrl?: string;
  rabbitUrl?: string;
}

interface ApplicationRuntime {
  app: FastifyInstance;
  tick: () => Promise<void>;
  close: () => Promise<void>;
  omni: Store;
  legacyPos: DatabaseSync;
  bus: MessageBus;
  pos: PosLegacyAdapter;
}

interface SqliteTestRuntime extends Omit<ApplicationRuntime, "omni" | "bus"> {
  omni: DatabaseSync;
  bus: SqliteBus;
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

export function createApplication(options: ApplicationOptions & { databasePath: string }): Promise<SqliteTestRuntime>;
export function createApplication(options?: ApplicationOptions): Promise<ApplicationRuntime>;
export async function createApplication(options: ApplicationOptions = {}): Promise<ApplicationRuntime | SqliteTestRuntime> {
  const useSqliteTestStore = options.databasePath !== undefined;
  const databasePath = options.databasePath ?? process.env.DATABASE_PATH ?? "./data/omni.db";
  const posDatabasePath = options.posDatabasePath ?? (
    useSqliteTestStore && databasePath === ":memory:"
      ? ":memory:"
      : process.env.POS_DATABASE_PATH ?? "./data/legacy_pos.db"
  );
  let sqliteOmni: DatabaseSync | undefined;
  let legacyPos: DatabaseSync;
  let omni: Store;
  let bus: MessageBus;
  let closeBus: (() => Promise<void>) | undefined;

  if (useSqliteTestStore) {
    const databases = initializeDatabases(databasePath, posDatabasePath);
    sqliteOmni = databases.omni;
    legacyPos = databases.legacyPos;
    omni = new SqliteStore(sqliteOmni);
    const sqliteBus = new SqliteBus(sqliteOmni, options.retryMax ?? Number(process.env.RETRY_MAX ?? 6),
      options.timeScale ?? Number(process.env.TIME_SCALE ?? 1));
    bus = sqliteBus;
  } else {
    const connectionString = options.databaseUrl ?? process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL must be set to run PostgreSQL persistence.");
    const pool = new Pool({ connectionString });
    const postgresStore = new PostgresStore(pool);
    try {
      await runPostgresMigrations(pool);
      const databases = initializeDatabases(":memory:", posDatabasePath);
      databases.omni.close();
      legacyPos = databases.legacyPos;
      omni = postgresStore;
      const busName = process.env.BUS ?? "rabbit";
      if (busName !== "rabbit") {
        throw new Error(`Production runtime requires BUS=rabbit; received ${busName}.`);
      }
      const rabbitUrl = options.rabbitUrl ?? process.env.RABBITMQ_URL ??
        "amqp://omni_demo:omni_demo_only@127.0.0.1:5672";
      const rabbitBus = await RabbitBus.connect(
        rabbitUrl,
        omni,
        options.retryMax ?? Number(process.env.RETRY_MAX ?? 6),
        options.timeScale ?? Number(process.env.TIME_SCALE ?? 1)
      );
      bus = rabbitBus;
      closeBus = () => rabbitBus.close();
    } catch (error) {
      await postgresStore.close();
      throw error;
    }
  }

  const timeScale = options.timeScale ?? Number(process.env.TIME_SCALE ?? 1);
  const retryMax = options.retryMax ?? Number(process.env.RETRY_MAX ?? 6);
  const breakerOpenSeconds = options.breakerOpenSeconds ?? Number(process.env.CB_OPEN_SECONDS ?? 30);
  const storeDb = omni;
  const observability = new Observability(storeDb);
  const catalog = new CatalogModule(storeDb);
  const inventory = new InventoryModule(
    storeDb,
    timeScale,
    breakerOpenSeconds,
    Number(process.env.CB_FAILURE_RATE ?? 0.5)
  );
  const orders = new OrderHub(storeDb, catalog, inventory, observability);
  const loyalty = new LoyaltyModule(storeDb);
  const pos = new PosLegacyAdapter(legacyPos, storeDb, bus, observability);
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
  app.get("/demo", async (_request, reply) =>
    reply.type("text/html; charset=utf-8").send(readFileSync(join(root, "public", "pilihan-sistem.html")))
  );
  app.get("/demo/sistem-lama", async (_request, reply) =>
    reply.type("text/html; charset=utf-8").send(readFileSync(join(root, "public", "sistem-lama.html")))
  );
  app.get("/demo/sistem-baru", async (_request, reply) => {
    const html = readFileSync(join(root, "public", "sistem-baru.html"), "utf8")
      .replaceAll("__CUSTOMER_URL__", `http://${serverConfig.host}:${serverConfig.portalPorts.customer}`)
      .replaceAll("__CS_URL__", `http://${serverConfig.host}:${serverConfig.portalPorts.cs}`)
      .replaceAll("__PICKER_URL__", `http://${serverConfig.host}:${serverConfig.portalPorts.picker}`)
      .replaceAll("__POS_URL__", `http://${serverConfig.host}:${serverConfig.portalPorts.pos}`)
      .replaceAll("__ADMIN_URL__", `http://${serverConfig.host}:${serverConfig.portalPorts.admin}`);
    return reply.type("text/html; charset=utf-8").send(html);
  });

  app.get("/v1/products", async (request) => {
    const storeId = String((request.query as { store?: string }).store ?? "MK5");
    await ensureStore(storeDb, storeId);
    return { products: await catalog.list(storeId), storeId };
  });

  app.get("/v1/products/:sku/availability", async (request) => {
    const { sku } = request.params as { sku: string };
    const product = await catalog.get(sku);
    if (!product) throw new ApiProblem(404, "product-not-found", "Produk tidak ditemukan.");
    const query = request.query as { stores?: string };
    const stores = (query.stores ?? "MK1,MK5").split(",").map((store) => store.trim());
    for (const store of stores) await ensureStore(storeDb, store);
    return { sku, stores: await catalog.availability(sku, stores) };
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
    await ensureStore(storeDb, body.storeId);
    const traceparent = getTraceparent(request);
    const result = await orders.create(body, key, traceparent);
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
    const member = (await storeDb.query("SELECT member_id FROM loy_members WHERE member_id = ?", [customerRef])).rows[0];
    if (!member) throw new ApiProblem(404, "member-not-found", "Anggota demo tidak ditemukan.");
    return { orders: await orders.listForCustomer(customerRef) };
  });

  app.patch("/v1/orders/:orderId", async (request) => {
    const orderId = (request.params as { orderId: string }).orderId;
    const existing = await orders.get(orderId);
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
    const order = await orders.get((request.params as { orderId: string }).orderId);
    if (!order) throw new ApiProblem(404, "order-not-found", "Pesanan tidak ditemukan.");
    return order;
  });

  app.get("/v1/stores/:storeId/orders", async (request) => {
    const { storeId } = request.params as { storeId: string };
    await ensureStore(storeDb, storeId);
    const statuses = String((request.query as { status?: string }).status ??
      "PAY_AT_STORE,PAID,PICKING,PARTIAL,READY").split(",").map((status) => status.trim());
    return { orders: await orders.listForStore(storeId, statuses) };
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
    const order = await orders.getPickup(pickupCode);
    const items = pos.loadBasket(order.orderId);
    const updated = await orders.markPickupScanned(order.orderId);
    return { orderId: order.orderId, storeId: order.storeId, status: updated.status, total: order.total, items };
  });

  app.post("/v1/orders/:orderId/pay", async (request) => {
    const order = await orders.get((request.params as { orderId: string }).orderId);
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
    const receiptNo = await pos.createSale(
      order.orderId,
      order.total,
      order.customerRef,
      makeTraceparent(order.traceId),
      { method, paid: amountPaid },
      order.storeId
    );
    await orders.recordPayment(order.orderId);
    return {
      receiptNo, orderId: order.orderId, total: order.total, method, amountPaid,
      changeDue: amountPaid - order.total
    };
  });

  app.get("/v1/orders/:orderId/rewards", async (request) => {
    const order = await orders.get((request.params as { orderId: string }).orderId);
    if (!order) throw new ApiProblem(404, "order-not-found", "Pesanan tidak ditemukan.");
    const rewards = order.customerRef ? await loyalty.getMember(order.customerRef) : undefined;
    return { orderId: order.orderId, status: order.status, rewards: rewards ?? null };
  });

  app.post("/v1/orders/:orderId/partial-decision", async (request) => {
    const body = request.body as { decision?: string } | undefined;
    const decision = body?.decision;
    if (!body || Object.keys(body).length !== 1 || (decision !== "continue" && decision !== "refund")) {
      throw new ApiProblem(422, "invalid-partial-decision", "Pilihan harus berupa continue atau refund.");
    }
    return orders.resolvePartial((request.params as { orderId: string }).orderId, decision);
  });

  app.get("/v1/pickups/:pickupCode/qr", async (request, reply) => {
    const { pickupCode } = request.params as { pickupCode: string };
    await orders.getPickup(pickupCode);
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
    const member = (await storeDb.query("SELECT member_id FROM loy_members WHERE member_id = ?", [memberRef])).rows[0];
    if (!member) throw new ApiProblem(404, "member-not-found", "Anggota demo tidak ditemukan.");
    return {
      requests: (await storeDb.query(`
        SELECT request_id AS "requestId", member_id AS "memberRef", request_type AS "requestType",
          status, created_at AS "createdAt", resolved_at AS "resolvedAt"
        FROM privacy_requests WHERE member_id = ? ORDER BY created_at DESC
      `, [memberRef])).rows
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
    const member = (await storeDb.query("SELECT member_id FROM loy_members WHERE member_id = ?", [body.memberRef])).rows[0];
    if (!member) throw new ApiProblem(404, "member-not-found", "Anggota demo tidak ditemukan.");
    const requestId = `DSR-${randomUUID().slice(0, 8).toUpperCase()}`;
    const createdAt = new Date().toISOString();
    await storeDb.query(`
      INSERT INTO privacy_requests (request_id, member_id, request_type, status, created_at)
      VALUES (?, ?, ?, 'OPEN', ?)
    `, [requestId, body.memberRef, body.requestType, createdAt]);
    return reply.code(201).send({
      requestId, memberRef: body.memberRef, requestType: body.requestType, status: "OPEN", createdAt
    });
  });

  const cancelOrder = async (orderId: string, suppliedKey: unknown, reply: FastifyReply) => {
    if (typeof suppliedKey !== "string") {
      throw new ApiProblem(400, "idempotency-key-required", "Header Idempotency-Key wajib diisi.");
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(suppliedKey)) {
      throw new ApiProblem(400, "invalid-idempotency-key", "Idempotency-Key harus berupa UUID.");
    }
    const scopedKey = `cancel:${suppliedKey}`;
    const requestHash = createHash("sha256").update(orderId).digest("hex");
    const existing = (await storeDb.query<{
      request_hash: string; response_status: number; response_body: unknown; created_at: string
    }>(`
      SELECT request_hash, response_status, response_body, created_at
      FROM gw_idempotency_keys WHERE key = ?
    `, [scopedKey])).rows[0];
    if (existing && Date.now() - Date.parse(existing.created_at) <= 24 * 60 * 60 * 1000) {
      if (existing.request_hash !== requestHash) {
        throw new ApiProblem(422, "idempotency-key-reused", "Idempotency-Key sudah digunakan dengan isi berbeda.");
      }
      return reply.code(202).send(parseJsonValue(existing.response_body));
    }
    if (existing) await storeDb.query("DELETE FROM gw_idempotency_keys WHERE key = ?", [scopedKey]);
    const order = await orders.cancel(orderId);
    const response = { orderId: order.orderId, status: order.status };
    await storeDb.query(`
      INSERT INTO gw_idempotency_keys (key, request_hash, response_status, response_body, created_at)
      VALUES (?, ?, 202, ?, ?)
    `, [scopedKey, requestHash, JSON.stringify(response), new Date().toISOString()]);
    return reply.code(202).send(response);
  };

  app.post("/v1/orders/:orderId/cancellations", async (request, reply) =>
    cancelOrder((request.params as { orderId: string }).orderId, request.headers["idempotency-key"], reply));
  app.delete("/v1/orders/:orderId", async (request, reply) =>
    cancelOrder((request.params as { orderId: string }).orderId, request.headers["idempotency-key"], reply));

  app.post("/v1/whatsapp/suggestions", async (request) => {
    const body = request.body as { text?: string } | undefined;
    if (typeof body?.text !== "string") throw new ApiProblem(422, "invalid-message", "Isi pesan wajib berupa teks.");
    return { suggestions: await whatsapp.suggest(body.text) };
  });

  app.get("/admin/state", async () => {
    const activePhaseResult = await storeDb.query<{ value: string }>(
      "SELECT value FROM app_settings WHERE name = 'active-phase'"
    );
    const activePhase = Number(activePhaseResult.rows[0]?.value);
    if (!Number.isInteger(activePhase) || activePhase < 1 || activePhase > 4) {
      throw new Error("Konfigurasi fase aktif tidak valid.");
    }
    return {
      ...await orders.getDashboard(), pos: pos.summary(), activePhase, disclaimer
    };
  });

  app.post("/admin/phase", async (request) => {
    const body = request.body as { phase?: unknown } | undefined;
    if (!body || Object.keys(body).length !== 1 || !Number.isInteger(body.phase) ||
      Number(body.phase) < 1 || Number(body.phase) > 4) {
      throw new ApiProblem(422, "invalid-phase", "Fase aktif harus berupa angka bulat dari 1 sampai 4.");
    }
    const phase = Number(body.phase);
    await storeDb.transaction(async (connection) => {
      const result = await connection.query(
        "UPDATE app_settings SET value = ? WHERE name = 'active-phase'",
        [String(phase)]
      );
      if (result.rowCount !== 1) throw new Error("Konfigurasi fase aktif tidak ditemukan.");
    });
    return { activePhase: phase };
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
    requests: (await storeDb.query(`
      SELECT request_id AS "requestId", member_id AS "memberRef", request_type AS "requestType",
        status, created_at AS "createdAt", resolved_at AS "resolvedAt"
      FROM privacy_requests ORDER BY created_at DESC
    `)).rows
  }));

  app.post("/admin/privacy/requests/:requestId/resolve", async (request) => {
    const { requestId } = request.params as { requestId: string };
    const body = request.body as { decision?: string } | undefined;
    if (!body || Object.keys(body).length !== 1 || typeof body.decision !== "string" ||
      !["COMPLETED", "REJECTED"].includes(body.decision)) {
      throw new ApiProblem(422, "invalid-privacy-resolution", "Keputusan harus COMPLETED atau REJECTED.");
    }
    const result = await storeDb.query(`
      UPDATE privacy_requests SET status = ?, resolved_at = ?
      WHERE request_id = ? AND status = 'OPEN'
    `, [body.decision, new Date().toISOString(), requestId]);
    if (result.rowCount === 0) {
      const exists = (await storeDb.query("SELECT status FROM privacy_requests WHERE request_id = ?", [requestId])).rows[0];
      if (!exists) throw new ApiProblem(404, "privacy-request-not-found", "Permintaan privasi tidak ditemukan.");
      throw new ApiProblem(409, "privacy-request-closed", "Permintaan ini sudah diselesaikan.");
    }
    return { requestId, status: body.decision };
  });

  app.get("/admin/orders/:orderId/trace", async (request) => {
    const orderId = (request.params as { orderId: string }).orderId;
    const order = await orders.get(orderId);
    if (!order) throw new ApiProblem(404, "order-not-found", "Pesanan tidak ditemukan.");
    const traceEvents = (await storeDb.query(`
      SELECT trace_id AS "traceId", order_id AS "orderId", component, event, at, detail
      FROM trace_events WHERE order_id = ? ORDER BY id
    `, [orderId])).rows;
    return { orderId, traceId: order.traceId, statusHistory: await orders.getTimeline(orderId), traceEvents };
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
    if (body.inventory !== undefined) await inventory.setEnabled(body.inventory);
    if (body.posMK5 !== undefined) {
      await storeDb.query("UPDATE app_toggles SET enabled = ? WHERE name = 'pos-MK5'", [body.posMK5]);
    }
    if (body.outboxRelay !== undefined) {
      await storeDb.query("UPDATE app_toggles SET enabled = ? WHERE name = 'outbox-relay'", [body.outboxRelay]);
    }
    if (body.shadowMode !== undefined) {
      await storeDb.query("UPDATE app_toggles SET enabled = ? WHERE name = 'shadow-mode'", [body.shadowMode]);
    }
    return { toggles: (await storeDb.query("SELECT name, enabled FROM app_toggles")).rows };
  });

  app.post("/admin/dlq/:id/replay", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!await bus.replayDlq(id)) {
      throw new ApiProblem(404, "dlq-message-not-found", "Pesan DLQ tidak ditemukan.");
    }
    return reply.code(202).send({ id, status: "REPLAY_QUEUED" });
  });

  const tick = async (): Promise<void> => {
    if (tickRunning) return;
    tickRunning = true;
    try {
      await orders.retryPendingOrders();
      await pos.relayOutbox();
      await bus.relayOutbox();
      await bus.processDue(async (event: CloudEvent) => {
        if (event.type === "order.created" || event.type === "order.partial") {
          await pos.receiveOrderCreated(event);
        } else if (event.type === "order.updated") {
          await pos.receiveOrderUpdated(event);
        } else if (event.type === "order.cancelled") {
          await pos.receiveOrderCancelled(event);
        } else if (event.type === "order.posted_to_pos") {
          await orders.recordPostedToPos(event);
        } else if (event.type === "sale.completed") {
          await orders.completeSale(event);
          await loyalty.processSale(event);
        } else if (event.type === "stock.reserved" || event.type === "stock.released") {
          await orders.recordStockEvent(event);
        } else if (event.type !== "order.ready") {
          throw new Error(`No message handler registered for ${event.type}`);
        }
      });
      await pos.relayOutbox();
    } finally {
      tickRunning = false;
    }
  };
  if (options.startWorkers !== false) {
    timer = setInterval(() => {
      void tick().catch((error: unknown) => {
        console.error(JSON.stringify({
          level: "error", component: "message-worker",
          error: error instanceof Error ? error.message : String(error)
        }));
      });
    }, 100);
    timer.unref();
  }

  const runtime: ApplicationRuntime = {
    app,
    tick,
    omni: storeDb,
    legacyPos,
    bus,
    pos,
    close: async () => {
      if (timer) clearInterval(timer);
      await app.close();
      if (closeBus) await closeBus();
      await storeDb.close();
      legacyPos.close();
    }
  };
  if (sqliteOmni) return { ...runtime, omni: sqliteOmni, bus: bus as SqliteBus };
  return runtime;
}

function parseJsonValue<T = unknown>(value: unknown): T {
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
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

async function ensureStore(db: Store, storeId: string): Promise<void> {
  const exists = (await db.query("SELECT store_id FROM ref_stores WHERE store_id = ?", [storeId])).rows[0];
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
  const demoUrls = Object.fromEntries(
    portalNames.map((name) => [name, `http://${config.host}:${config.portalPorts[name]}`])
  );
  const attributes = [
    `data-app-view="${portal}"`,
    `data-api-base="${apiBase.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`,
    `data-demo-urls="${encodeURIComponent(JSON.stringify(demoUrls))}"`
  ];
  html = html.replace("<body>", `<body ${attributes.join(" ")}>`);
  const app = Fastify({ logger: false });
  app.register(cors, {
    origin: getPortalOrigins(config),
    methods: ["GET", "OPTIONS"],
    maxAge: 600
  });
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
