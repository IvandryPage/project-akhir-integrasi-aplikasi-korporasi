import assert from "node:assert/strict";
import test from "node:test";
import { createApplication, createPortalApplication, type PortalName, type ServerConfig } from "../../src/server.js";

const config: ServerConfig = {
  host: "127.0.0.1",
  apiPort: 3000,
  portalPorts: { customer: 3001, cs: 3002, picker: 3003, pos: 3004, admin: 3005 }
};

test("each app endpoint serves its own page without navigation or role login", async () => {
  const portals: PortalName[] = ["customer", "cs", "picker", "pos", "admin"];
  for (const name of portals) {
    const app = createPortalApplication(name, config);
    try {
      const response = await app.inject({ method: "GET", url: "/" });
      assert.equal(response.statusCode, 200);
      assert.match(response.body, new RegExp(`data-app-view="${name}"`));
      assert.ok(response.body.includes('data-api-base="http://127.0.0.1:3000"'));
      const demoUrlsAttribute = response.body.match(/data-demo-urls="([^"]+)"/)?.[1];
      assert.ok(demoUrlsAttribute);
      assert.deepEqual(JSON.parse(decodeURIComponent(demoUrlsAttribute)), {
        customer: "http://127.0.0.1:3001",
        cs: "http://127.0.0.1:3002",
        picker: "http://127.0.0.1:3003",
        pos: "http://127.0.0.1:3004",
        admin: "http://127.0.0.1:3005"
      });
      assert.doesNotMatch(response.body, /<nav\b|<a\b|data-portal/);
      assert.doesNotMatch(response.body, /role-select|v1\/auth\/login/);
      if (name === "customer") {
        assert.match(response.body, /id="customer-store"/);
        assert.match(response.body, /id="catalog-search"/);
        assert.match(response.body, /role="tablist" aria-label="Navigasi pelanggan"/);
        assert.match(response.body, /id="customer-flow" class="customer-flow hidden" role="dialog"/);
        assert.match(response.body, /id="continue-to-checkout"/);
        assert.match(response.body, /data-consent="marketing"/);
      }
      if (name === "cs") {
        assert.match(response.body, /id="cs-product"/);
        assert.match(response.body, /id="add-cs-line"/);
        assert.match(response.body, /id="create-cs-order"/);
        assert.match(response.body, /1\. Masukkan pesan pelanggan/);
        assert.match(response.body, /Kirim pesanan ke toko/);
        assert.doesNotMatch(response.body, /PESANAN LEWAT WHATSAPP/);
        assert.doesNotMatch(response.body, /chat-message|suggest-products/);
        assert.match(response.body, /id="parse-cs-message"/);
      }
      if (name === "picker") {
        assert.match(response.body, /id="picker-store"/);
        assert.match(response.body, /id="picker-ready-orders"/);
        assert.match(response.body, /id="picker-ready-count"/);
        assert.match(response.body, /Pesanan siap diambil/);
      }
      if (name === "pos") assert.match(response.body, /id="pos-payment-method"/);
      if (name === "admin") {
        assert.match(response.body, /id="load-sales-report"/);
        assert.match(response.body, /id="roadmap-phase-tab-1"/);
        assert.match(response.body, /data-roadmap-phase="4"/);
        assert.match(response.body, /role="tabpanel" aria-labelledby="roadmap-phase-tab-1"/);
        const script = await app.inject({ method: "GET", url: "/app.js" });
        assert.match(script.body, /Core Migration/);
        assert.match(script.body, /Target roadmap · belum aktif/);
      }
      const health = await app.inject({
        method: "GET",
        url: "/health",
        headers: { origin: "http://127.0.0.1:3005" }
      });
      assert.equal(health.json().portal, name);
      assert.equal(health.headers["access-control-allow-origin"], "http://127.0.0.1:3005");
    } finally {
      await app.close();
    }
  }
});

test("admin can activate a phase and read the shared phase selection", async () => {
  const runtime = await createApplication({
    databasePath: ":memory:",
    posDatabasePath: ":memory:",
    startWorkers: false
  });
  try {
    const initial = await runtime.app.inject({ method: "GET", url: "/admin/state" });
    assert.equal(initial.statusCode, 200);
    assert.equal(initial.json().activePhase, 1);

    const activated = await runtime.app.inject({
      method: "POST",
      url: "/admin/phase",
      payload: { phase: 2 }
    });
    assert.equal(activated.statusCode, 200);
    assert.deepEqual(activated.json(), { activePhase: 2 });
    assert.equal((await runtime.app.inject({ method: "GET", url: "/admin/state" })).json().activePhase, 2);

    const invalid = await runtime.app.inject({
      method: "POST",
      url: "/admin/phase",
      payload: { phase: 5 }
    });
    assert.equal(invalid.statusCode, 422);
    assert.equal((await runtime.app.inject({ method: "GET", url: "/admin/state" })).json().activePhase, 2);
  } finally {
    await runtime.close();
  }
});

test("API Gateway handles portal CORS preflight for order creation", async () => {
  const runtime = await createApplication({
    databasePath: ":memory:",
    posDatabasePath: ":memory:",
    corsOrigins: ["http://127.0.0.1:3001"],
    startWorkers: false
  });
  try {
    const response = await runtime.app.inject({
      method: "OPTIONS",
      url: "/v1/orders",
      headers: {
        origin: "http://127.0.0.1:3001",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type,idempotency-key"
      }
    });
    assert.equal(response.statusCode, 204);
    assert.equal(response.headers["access-control-allow-origin"], "http://127.0.0.1:3001");
    assert.match(String(response.headers["access-control-allow-headers"]), /idempotency-key/i);
    assert.match(String(response.headers["access-control-allow-methods"]), /PATCH/);
    assert.match(String(response.headers["access-control-allow-methods"]), /DELETE/);
  } finally {
    await runtime.close();
  }
});
