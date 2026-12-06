/**
 * Regression tests for the robo-skip API cache and the mesh-dry discovery
 * store — the two remaining storage paths named by ART-H6/ART-H7 still raw
 * at HEAD.
 *
 * robo-skip/data.js cacheGet() adopted whatever was in localStorage:
 *   const { data, ts } = JSON.parse(raw);
 *   if (Date.now() - ts > CACHE_TTL_MS) return null;   // NaN ts never expires
 *   return data;                                       // adopted verbatim
 * A polluted row (a non-numeric / missing / future timestamp, or a
 * non-object payload) was therefore served as a cached event, and
 * cacheSet() persisted whatever apiFetch returned, verbatim.
 *
 * mesh-dry/main.js DiscoverySystem.init() adopted the discoveries row
 * verbatim:
 *   Object.keys(parsed).forEach(key => {
 *     if (this.discoveries[key]) { this.discoveries[key].found = parsed[key]; ... }
 *   });
 * Any truthy value counted as found (1, "true", {}, ...), and a
 * "__proto__"/"constructor" key resolves through the prototype chain, so
 * the assignment wrote Object.prototype.found. discover() then re-saved
 * those adopted values as the new row.
 *
 * Both paths now accept only well-formed rows: a plain-object event payload
 * with a finite, non-future, unexpired timestamp (robo-skip), and only
 * literal boolean true under a known discovery key (mesh-dry). Well-formed
 * rows round-trip unchanged (no over-refusal), pinned below.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { loadBrowserLib } from "./load-browser-lib.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CACHE_KEY = "roboskip_event_canada_15210";

function makeStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    dump: (k) => store.get(k),
  };
}

/** Load robo-skip/data.js with a stub fetch that records calls. */
function loadRoboSkip(storage, fetchImpl) {
  const calls = [];
  const win = loadBrowserLib("robo-skip/data.js", {
    localStorage: storage,
    fetch: async (url) => {
      calls.push(url);
      if (fetchImpl) return fetchImpl(url, calls.length);
      return { ok: true, json: async () => ({ id: "fresh", teams: [], stages: [] }) };
    },
  });
  return { data: win.RoboSkipData, calls };
}

const EVENT = { id: 15210, name: "2024 Tim Hortons Brier", teams: [], stages: [] };

// ---------------------------------------------------------------------------
// robo-skip/data.js cacheGet: only a plain-object event with a finite,
// non-future, unexpired timestamp is served from the cache.
// ---------------------------------------------------------------------------

test("robo-skip: a well-formed cached event is served without a fetch (no over-refusal)", async () => {
  const storage = makeStorage({
    [CACHE_KEY]: JSON.stringify({ data: EVENT, ts: Date.now() }),
  });
  const { data, calls } = loadRoboSkip(storage, () => {
    throw new Error("fetch must not run on a cache hit");
  });
  const event = await data.fetchEvent("canada", 15210);
  assert.equal(JSON.stringify(event), JSON.stringify(EVENT));
  assert.equal(calls.length, 0);
});

test("robo-skip: corrupt timestamps are never served from the cache", async () => {
  const badTimestamps = ["not-a-time", null, true, {}, [], 0];
  for (const ts of badTimestamps) {
    const storage = makeStorage({
      [CACHE_KEY]: JSON.stringify({ data: EVENT, ts }),
    });
    const { data, calls } = loadRoboSkip(storage);
    const event = await data.fetchEvent("canada", 15210);
    assert.equal(event.id, "fresh", `ts ${JSON.stringify(ts)} must miss the cache and fetch`);
    assert.equal(calls.length, 1, `ts ${JSON.stringify(ts)} must fall through to fetch`);
  }
  // Missing ts entirely.
  const storage = makeStorage({ [CACHE_KEY]: JSON.stringify({ data: EVENT }) });
  const { data, calls } = loadRoboSkip(storage);
  const event = await data.fetchEvent("canada", 15210);
  assert.equal(event.id, "fresh");
  assert.equal(calls.length, 1);
});

test("robo-skip: a future timestamp is never served from the cache", async () => {
  const storage = makeStorage({
    [CACHE_KEY]: JSON.stringify({ data: EVENT, ts: Date.now() + 3600000 }),
  });
  const { data, calls } = loadRoboSkip(storage);
  const event = await data.fetchEvent("canada", 15210);
  assert.equal(event.id, "fresh");
  assert.equal(calls.length, 1);
});

test("robo-skip: an expired row is still evicted and re-fetched", async () => {
  const storage = makeStorage({
    [CACHE_KEY]: JSON.stringify({ data: EVENT, ts: Date.now() - 3600001 }),
  });
  const { data, calls } = loadRoboSkip(storage);
  const event = await data.fetchEvent("canada", 15210);
  assert.equal(event.id, "fresh");
  assert.equal(calls.length, 1);
});

test("robo-skip: non-object payloads and non-object rows are never served", async () => {
  const badPayloads = ["event", 42, true, null, [1, 2, 3]];
  for (const payload of badPayloads) {
    const storage = makeStorage({
      [CACHE_KEY]: JSON.stringify({ data: payload, ts: Date.now() }),
    });
    const { data, calls } = loadRoboSkip(storage);
    const event = await data.fetchEvent("canada", 15210);
    assert.equal(event.id, "fresh", `payload ${JSON.stringify(payload)} must miss the cache`);
    assert.equal(calls.length, 1);
  }
  for (const raw of ['[1,2,3]', '"event"', "42", "null", "true", "[unclosed", "{"]) {
    const storage = makeStorage({ [CACHE_KEY]: raw });
    const { data, calls } = loadRoboSkip(storage);
    const event = await data.fetchEvent("canada", 15210);
    assert.equal(event.id, "fresh", `row ${raw} must miss the cache`);
    assert.equal(calls.length, 1, `row ${raw} must fall through to fetch`);
  }
});

test("robo-skip: a __proto__ row does not pollute Object.prototype", async () => {
  const storage = makeStorage({
    [CACHE_KEY]:
      '{"data":{"__proto__":{"polluted":"yes"},"id":15210,"teams":[],"stages":[]},' +
      `"ts":${Date.now()}}`,
  });
  const { data, calls } = loadRoboSkip(storage);
  const event = await data.fetchEvent("canada", 15210);
  assert.equal(calls.length, 0, "a well-formed event payload is still a cache hit");
  assert.equal(event.id, 15210);
  assert.equal({}.polluted, undefined, "the cached row must not pollute Object.prototype");
  assert.equal(Object.prototype.polluted, undefined);
});

test("robo-skip: cacheSet never persists a non-object API payload", async () => {
  const storage = makeStorage();
  const { data, calls } = loadRoboSkip(storage, () => ({
    ok: true,
    json: async () => [1, 2, 3],
  }));
  assert.deepEqual(await data.fetchEvent("canada", 15210), [1, 2, 3]);
  assert.equal(storage.dump(CACHE_KEY), undefined, "an array payload must not be cached");
  assert.deepEqual(await data.fetchEvent("canada", 15210), [1, 2, 3]);
  assert.equal(calls.length, 2, "an uncached payload must be re-fetched, not served stale");
});

test("robo-skip: a well-formed API payload is cached and re-served", async () => {
  const storage = makeStorage();
  const { data, calls } = loadRoboSkip(storage);
  assert.equal((await data.fetchEvent("canada", 15210)).id, "fresh");
  assert.equal((await data.fetchEvent("canada", 15210)).id, "fresh");
  assert.equal(calls.length, 1, "the second call must come from the cache");
});

// ---------------------------------------------------------------------------
// mesh-dry/main.js DiscoverySystem.init: only literal true under a known
// discovery key counts, and prototype keys can never be written through.
// ---------------------------------------------------------------------------

function makeMeshWorld(storage) {
  const elements = new Map();
  const documentStub = {
    body: {
      classList: { remove() {}, add() {} },
      appendChild() {},
      querySelector: () => null,
    },
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: (id) => elements.get(id) ?? null,
    createElement: () => ({
      className: "",
      innerHTML: "",
      style: {},
      classList: { add() {}, remove() {}, contains: () => false },
    }),
  };
  const windowStub = {
    matchMedia: () => ({ matches: true }),
    addEventListener() {},
  };
  const context = vm.createContext({
    window: windowStub,
    document: documentStub,
    localStorage: storage,
    navigator: {},
    console: { log() {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Set,
    Map,
  });
  context.globalThis = context;
  const source = readFileSync(resolve(REPO, "mesh-dry/main.js"), "utf8");
  const counter = {
    querySelector: () => ({ textContent: "" }),
    classList: { remove() {}, add() {} },
  };
  elements.set("discovery-counter", counter);
  vm.runInContext(
    source + "\n;globalThis.__shipped = { DiscoverySystem };",
    context,
    { filename: "mesh-dry/main.js" },
  );
  return { context, discovery: context.__shipped.DiscoverySystem };
}

function discoveredKeys(discovery) {
  return Object.keys(discovery.discoveries).filter((k) => discovery.discoveries[k].found);
}

test("mesh-dry: a well-formed discoveries row round-trips (no over-refusal)", () => {
  const storage = makeStorage({
    kagami_dry_discoveries: JSON.stringify({ "dry-keyword": true, konami: true, "wet-keyword": false }),
  });
  const { discovery } = makeMeshWorld(storage);
  discovery.init();
  assert.deepEqual(discoveredKeys(discovery).sort(), ["dry-keyword", "konami"]);
  assert.equal(discovery.foundCount, 2);
});

test("mesh-dry: only literal boolean true counts as found", () => {
  const storage = makeStorage({
    kagami_dry_discoveries: JSON.stringify({
      "dry-keyword": 1,
      konami: "true",
      "wet-keyword": {},
      "kagami-key": [true],
      "all-nodes": 0,
      "triple-copy": null,
    }),
  });
  const { discovery } = makeMeshWorld(storage);
  discovery.init();
  assert.equal(discovery.foundCount, 0, "truthy non-booleans must not count as found");
  assert.deepEqual(discoveredKeys(discovery), []);
  for (const key of Object.keys(discovery.discoveries)) {
    assert.equal(discovery.discoveries[key].found, false, `${key} must stay unfound`);
  }
});

test("mesh-dry: unknown keys are ignored", () => {
  const storage = makeStorage({
    kagami_dry_discoveries: JSON.stringify({ bogus: true, "dry-keyword": true }),
  });
  const { discovery } = makeMeshWorld(storage);
  discovery.init();
  assert.deepEqual(discoveredKeys(discovery), ["dry-keyword"]);
  assert.equal(discovery.foundCount, 1);
});

test("mesh-dry: __proto__ and constructor keys cannot pollute through init", () => {
  const storage = makeStorage({
    kagami_dry_discoveries:
      '{"__proto__":{"found":true,"polluted":"yes"},"constructor":true,"dry-keyword":true}',
  });
  const { context, discovery } = makeMeshWorld(storage);
  discovery.init();
  assert.deepEqual(discoveredKeys(discovery), ["dry-keyword"]);
  assert.equal(discovery.foundCount, 1);
  const polluted = vm.runInContext("({}).polluted", context);
  assert.equal(polluted, undefined, "init must not write Object.prototype.polluted");
  const found = vm.runInContext("({}).found", context);
  assert.equal(found, undefined, "init must not write Object.prototype.found");
  assert.equal({}.polluted, undefined);
});

test("mesh-dry: non-object rows and malformed JSON fall back to zero discoveries", () => {
  for (const raw of ['["dry-keyword"]', '"dry-keyword"', "42", "null", "true", "[unclosed", "not json"]) {
    const storage = makeStorage({ kagami_dry_discoveries: raw });
    const { discovery } = makeMeshWorld(storage);
    discovery.init();
    assert.equal(discovery.foundCount, 0, `row ${raw} must yield zero discoveries`);
    assert.deepEqual(discoveredKeys(discovery), []);
  }
  const { discovery } = makeMeshWorld(makeStorage());
  discovery.init();
  assert.equal(discovery.foundCount, 0);
});

test("mesh-dry: adopted junk is never re-saved by discover()", () => {
  const storage = makeStorage({
    kagami_dry_discoveries: JSON.stringify({ "dry-keyword": 1, konami: "true" }),
  });
  const { discovery } = makeMeshWorld(storage);
  discovery.init();
  discovery.discover("wet-keyword");
  const saved = JSON.parse(storage.dump("kagami_dry_discoveries"));
  assert.equal(saved["dry-keyword"], false, "a non-boolean row value must not be re-saved");
  assert.equal(saved.konami, false, "a non-boolean row value must not be re-saved");
  assert.equal(saved["wet-keyword"], true);
  for (const value of Object.values(saved)) {
    assert.equal(typeof value, "boolean", "the saved row must hold only booleans");
  }
});
