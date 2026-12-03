import assert from "node:assert/strict";
import test from "node:test";
import { initializeDatabases } from "../../src/db/index.js";
import { SqliteStore } from "../../src/db/store.js";
import { InventoryModule } from "../../src/modules/inventory/index.js";

test("inventory breaker opens after 20 calls at the configured 50 percent failure threshold and half-opens for recovery", async () => {
  const databases = initializeDatabases();
  try {
    const inventory = new InventoryModule(new SqliteStore(databases.omni), 0.1, 1, 0.5);
    await inventory.setEnabled(false);
    for (let attempt = 1; attempt < 20; attempt += 1) {
      assert.equal((await inventory.reserve(`order-${attempt}`, "MK5", [{ sku: "SKU-023057", qty: 1 }])).kind, "unavailable");
    }
    assert.equal(inventory.breakerState("MK5"), "CLOSED");
    assert.equal((await inventory.reserve("order-20", "MK5", [{ sku: "SKU-023057", qty: 1 }])).kind, "unavailable");
    assert.equal(inventory.breakerState("MK5"), "OPEN");
    await inventory.setEnabled(true);
    await new Promise((resolve) => setTimeout(resolve, 110));
    assert.equal(inventory.breakerState("MK5"), "HALF_OPEN");
    assert.equal((await inventory.reserve("recovered-order", "MK5", [{ sku: "SKU-023057", qty: 1 }])).kind, "reserved");
    assert.equal(inventory.breakerState("MK5"), "CLOSED");
  } finally {
    databases.omni.close();
    databases.legacyPos.close();
  }
});
