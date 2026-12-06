/**
 * Regression tests for the shared commerce-client storage paths
 * (jill/shared/commerce-client.js — wishlist hearts, orders, sync queue).
 *
 * Every localStorage read path adopted the persisted row verbatim whenever
 * it was a JSON array: hearts became a Set of unchecked elements (numbers,
 * nulls, objects, duplicates), orders were returned element-for-element
 * including nulls (which crash the `o.id` lookups in _applyLocalOperation /
 * updateOrderStatus), and sync-queue ops were replayed with whatever
 * `data` they carried — nested objects and __proto__ keys included.
 * Backend rows (initialize / hydrateFromBackend / getOrders) were adopted
 * the same way. The write paths re-persisted whatever they were handed.
 *
 * The read paths now accept only non-empty string ids (deduplicated),
 * plain-object orders with a string id and whitelisted string fields, and
 * queue ops with a known action and scalar-only data; the write paths only
 * ever persist those clean views. Well-formed rows round-trip unchanged.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { loadBrowserLib } from "./load-browser-lib.mjs";

function makeStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    dump: (k) => store.get(k),
  };
}

/** Re-home vm-realm values into this realm so deepStrictEqual can compare them. */
const clean = (v) => JSON.parse(JSON.stringify(v));

function loadClient(storage, extra = {}) {
  const win = loadBrowserLib("jill/shared/commerce-client.js", {
    localStorage: storage,
    fetch: () => Promise.reject(new Error("no network in tests")),
    AbortController,
    setTimeout,
    clearTimeout,
    ...extra,
  });
  // When a custom window is supplied, loadBrowserLib's own window is shadowed
  // in the sandbox; the client attaches to the supplied one instead.
  const client = extra.window ? extra.window.CommerceClient : win.CommerceClient;
  assert.ok(client, "commerce-client must attach CommerceClient to window");
  return client;
}

const HEARTS = "jill_hearts_v2";
const ORDERS = "jill_orders_v3";
const QUEUE = "jill_sync_queue";

test("initialize drops non-string, empty, and duplicate hearts from a polluted row", async () => {
  const storage = makeStorage({
    [HEARTS]: JSON.stringify(["coat-1", 42, null, true, { x: 1 }, ["nested"], "", "coat-1", "scarf-2"]),
  });
  const client = loadClient(storage);
  await client.initialize();
  assert.deepEqual(clean(client.getWishlist()), ["coat-1", "scarf-2"]);
});

test("initialize falls back to empty state for non-array rows and malformed JSON", async () => {
  for (const raw of ['{"a":1}', '"coat-1"', "42", "null", "[unclosed"]) {
    const storage = makeStorage({ [HEARTS]: raw, [ORDERS]: raw, [QUEUE]: raw });
    const client = loadClient(storage);
    await client.initialize();
    assert.deepEqual(clean(client.getWishlist()), [], `hearts row ${raw} must fall back to []`);
    assert.deepEqual(clean(client.getState().orders), [], `orders row ${raw} must fall back to []`);
  }
});

test("initialize drops non-object, id-less, and extra-field order rows", async () => {
  const storage = makeStorage({
    [ORDERS]: JSON.stringify([
      null,
      42,
      "order-1",
      ["nested"],
      { status: "shipped" },
      { id: 42, status: "shipped" },
      { id: "", status: "shipped" },
      { id: "order-1", status: "shipped", updated_at: "2026-01-01T00:00:00.000Z", tracking_number: "1Z", carrier: "UPS" },
      { id: "order-2", status: { nested: true }, total: 9999, __proto__: { polluted: true } },
    ]),
  });
  const client = loadClient(storage);
  await client.initialize();
  assert.deepEqual(clean(client.getState().orders), [
    { id: "order-1", status: "shipped", updated_at: "2026-01-01T00:00:00.000Z", tracking_number: "1Z", carrier: "UPS" },
    { id: "order-2" },
  ]);
  assert.equal({}.polluted, undefined, "Object.prototype must stay clean");
});

test("well-formed rows round-trip unchanged", async () => {
  const storage = makeStorage({
    [HEARTS]: JSON.stringify(["coat-1", "scarf-2"]),
    [ORDERS]: JSON.stringify([
      { id: "order-1", status: "shipped", updated_at: "2026-01-01T00:00:00.000Z", tracking_number: "1Z", carrier: "UPS" },
    ]),
  });
  const client = loadClient(storage);
  await client.initialize();
  assert.deepEqual(clean(client.getWishlist()), ["coat-1", "scarf-2"]);
  assert.deepEqual(clean(client.getState().orders), [
    { id: "order-1", status: "shipped", updated_at: "2026-01-01T00:00:00.000Z", tracking_number: "1Z", carrier: "UPS" },
  ]);
});

test("addToWishlist persists only clean hearts and a scalar-only queued op", async () => {
  const storage = makeStorage({
    [HEARTS]: JSON.stringify([42, null, "coat-1"]),
    [QUEUE]: JSON.stringify([
      { action: "explode", data: { x: 1 } },
      { action: "wishlist_add", data: { product_id: "scarf-2", nested: { deep: true }, __proto__: { polluted: true } }, queued_at: 1700000000000 },
      "junk",
      null,
    ]),
  });
  const client = loadClient(storage, {
    window: { KAGAMI_COMMERCE_API: "https://commerce.example/api/commerce" },
  });
  await client.initialize();
  await client.addToWishlist({ id: "hat-3", name: "Hat", price: 25, extra: { nested: true } });

  assert.deepEqual(clean(JSON.parse(storage.dump(HEARTS))), ["coat-1", "hat-3"]);
  const queue = clean(JSON.parse(storage.dump(QUEUE)));
  assert.equal(queue.length, 2, "unknown-action and non-object queue rows must be dropped");
  const polluted = queue.find((op) => op.action === "wishlist_add" && op.data.product_id === "scarf-2");
  assert.deepEqual(polluted.data, { product_id: "scarf-2" });
  assert.equal(polluted.queued_at, 1700000000000);
  const added = queue.find((op) => op.data.product_id === "hat-3");
  assert.deepEqual(added.data, { id: "hat-3", name: "Hat", price: 25, product_id: "hat-3" });
  assert.equal({}.polluted, undefined, "Object.prototype must stay clean");
});

test("addToWishlist refuses non-string product ids", async () => {
  const storage = makeStorage();
  const client = loadClient(storage);
  await client.initialize();
  for (const bad of [{ id: 42 }, { id: { x: 1 } }, { id: "" }, { product_id: null }, "coat-1", 42, null]) {
    assert.equal(await client.addToWishlist(bad), false, `product ${JSON.stringify(bad)} must be refused`);
  }
  assert.deepEqual(clean(client.getWishlist()), []);
});

test("updateOrderStatus refuses non-string statuses and keeps the stored order", async () => {
  const storage = makeStorage({
    [ORDERS]: JSON.stringify([{ id: "order-1", status: "pending" }]),
  });
  const client = loadClient(storage);
  await client.initialize();
  for (const bad of [42, { x: 1 }, null, ""]) {
    await client.updateOrderStatus("order-1", bad);
  }
  assert.deepEqual(clean(client.getState().orders), [{ id: "order-1", status: "pending" }]);
  await client.updateOrderStatus("order-1", "shipped", { tracking_number: "1Z" });
  const [order] = clean(client.getState().orders);
  assert.equal(order.id, "order-1");
  assert.equal(order.status, "shipped");
  assert.equal(order.tracking_number, "1Z");
  assert.equal(typeof order.updated_at, "string");
});

test("backend rows adopted by initialize are cleaned the same way", async () => {
  const storage = makeStorage();
  const client = loadClient(storage, {
    window: { KAGAMI_COMMERCE_API: "https://commerce.example/api/commerce" },
    fetch: () =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            wishlist: [{ product_id: "coat-1" }, { product_id: 42 }, null, "junk", {}],
            orders: [null, { id: "order-9", status: "pending", junk: [1] }],
          }),
      }),
  });
  await client.initialize();
  assert.deepEqual(clean(client.getWishlist()), ["coat-1"]);
  assert.deepEqual(clean(client.getState().orders), [{ id: "order-9", status: "pending" }]);
});
