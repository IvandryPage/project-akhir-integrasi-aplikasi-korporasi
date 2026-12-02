import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { parse } from "yaml";

const root = process.cwd();
const ajv = new Ajv2020({ allErrors: true, strict: false });
const loadJson = (path: string) => JSON.parse(readFileSync(resolve(root, path), "utf8")) as object;

test("D1 order request, accepted response, and order.created event conform to JSON Schema 2020-12", () => {
  const request = loadJson("contracts/schemas/order.v1.json");
  const response = loadJson("contracts/schemas/order-response.v1.json");
  const event = loadJson("contracts/schemas/order-created.v1.json");
  const validateRequest = ajv.compile(request);
  const validateResponse = ajv.compile(response);
  const validateEvent = ajv.compile(event);
  const orderRequest = {
    channel: "app", storeId: "MK5", customerRef: "M-000001",
    lines: [{ sku: "SKU-023057", qty: 2 }, { sku: "SKU-005546", qty: 1 }],
    paymentMethod: "pay_at_store"
  };
  const orderResponse = { orderId: "ORD-DEMO-0001", status: "PAY_AT_STORE", pickupCode: "A1B2-MK5", total: 88626 };
  const orderEvent = {
    id: "c04fb6d3-b9a2-4116-a5a2-f245b0f14049",
    type: "order.created",
    source: "/order-hub",
    time: "2026-12-02T12:00:00.000Z",
    datacontenttype: "application/json",
    traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    data: {
      orderId: "ORD-DEMO-0001", storeId: "MK5", channel: "app", customerRef: "M-000001",
      total: 88626, lines: [{ sku: "SKU-023057", qty: 2, price: 30000 }, { sku: "SKU-005546", qty: 1, price: 28626 }]
    }
  };
  assert.equal(validateRequest(orderRequest), true, JSON.stringify(validateRequest.errors));
  assert.equal(validateResponse(orderResponse), true, JSON.stringify(validateResponse.errors));
  assert.equal(validateEvent(orderEvent), true, JSON.stringify(validateEvent.errors));
  assert.equal(validateRequest({ ...orderRequest, lines: [{ sku: "SKU-023057", qty: 0 }] }), false);
});

test("OpenAPI and AsyncAPI documents parse and declare the demo contract endpoints and events", () => {
  const openapi = parse(readFileSync(resolve(root, "contracts/openapi.yaml"), "utf8")) as {
    openapi: string;
    paths: Record<string, {
      get?: unknown;
      post?: {
        requestBody?: { content?: Record<string, { examples?: Record<string, { value: unknown }> }> };
        responses?: Record<string, { content?: Record<string, { examples?: Record<string, { value: unknown }> }> }>;
      };
      patch?: unknown;
      delete?: unknown;
    }>;
  };
  const asyncapi = parse(readFileSync(resolve(root, "contracts/asyncapi.yaml"), "utf8")) as {
    asyncapi: string;
    channels: Record<string, unknown>;
    components: { messages: Record<string, { examples?: Array<{ payload: unknown }> }> };
  };
  assert.equal(openapi.openapi, "3.1.0");
  assert.ok(openapi.paths["/v1/orders"]?.get, "Order history endpoint is missing");
  assert.ok(openapi.paths["/v1/orders/{orderId}"]?.patch, "Order update endpoint is missing");
  assert.ok(openapi.paths["/v1/orders/{orderId}"]?.delete, "Order cancellation endpoint is missing");
  for (const path of ["/v1/orders", "/v1/pickups/{pickupCode}", "/admin/dlq/{id}/replay"]) {
    assert.ok(openapi.paths[path], `OpenAPI path ${path} is missing`);
  }
  assert.equal(asyncapi.asyncapi, "3.0.0");
  assert.ok(asyncapi.channels.orderCreated);
  assert.ok(asyncapi.channels.orderPosted);
  assert.ok(asyncapi.channels.orderUpdated);
  assert.ok(asyncapi.channels.orderCancelled);
  const exampleAjv = new Ajv2020({ allErrors: true, strict: false });
  const validateOrder = exampleAjv.compile(loadJson("contracts/schemas/order.v1.json"));
  const validateResponse = exampleAjv.compile(loadJson("contracts/schemas/order-response.v1.json"));
  const validateEvent = exampleAjv.compile(loadJson("contracts/schemas/order-created.v1.json"));
  const createOrder = openapi.paths["/v1/orders"]?.post;
  assert.ok(createOrder);
  const requestExample = createOrder.requestBody?.content?.["application/json"]?.examples?.d1?.value;
  const createdExample = createOrder.responses?.["201"]?.content?.["application/json"]?.examples?.created?.value;
  const pendingExample = createOrder.responses?.["202"]?.content?.["application/json"]?.examples?.pending?.value;
  const eventExample = asyncapi.components.messages.orderCreated.examples?.[0]?.payload;
  assert.equal(validateOrder(requestExample), true, JSON.stringify(validateOrder.errors));
  assert.equal(validateResponse(createdExample), true, JSON.stringify(validateResponse.errors));
  assert.equal(validateResponse(pendingExample), true, JSON.stringify(validateResponse.errors));
  assert.equal(validateEvent(eventExample), true, JSON.stringify(validateEvent.errors));
});
