/**
 * Regression tests for the shared-gallery liked-items storage path
 * (shared/gallery/gallery-core.js).
 *
 * getLikedItems() adopted the persisted row verbatim whenever it was a JSON
 * array, so a polluted localStorage row (numbers, nulls, nested arrays,
 * objects, empty strings, duplicates) was returned as-is: the footer liked
 * count (getLikedItems().length) was inflated by junk entries, and
 * toggleHeart() re-saved the junk back to the store. saveLikedItems()
 * likewise persisted whatever it was handed, verbatim.
 *
 * The read path now returns only non-empty string ids (deduplicated), and
 * the write path only ever persists that clean view. Well-formed rows
 * round-trip unchanged (no over-refusal).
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

function loadGallery(storage) {
  const cjs = { exports: {} };
  const win = loadBrowserLib("shared/gallery/gallery-core.js", {
    module: cjs,
    localStorage: storage,
    document: {
      body: { style: {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
  });
  win.location = { origin: "https://awktavian.github.io" };
  const { KagamiGallery } = cjs.exports;
  return new KagamiGallery({ storageKey: "test-liked", enableParticles: false });
}

const coat = { id: "coat-1", name: "Wool Coat" };
const scarf = { id: "scarf-2", name: "Silk Scarf" };

test("getLikedItems drops non-string, empty, and duplicate entries from a polluted row", () => {
  const storage = makeStorage({
    "test-liked": JSON.stringify(["coat-1", 42, null, true, { x: 1 }, ["nested"], "", "coat-1", "scarf-2"]),
  });
  const core = loadGallery(storage);
  assert.deepEqual(Array.from(core.getLikedItems()), ["coat-1", "scarf-2"]);
});

test("getLikedItems still returns [] for non-array rows and malformed JSON", () => {
  for (const raw of ['{"a":1}', '"coat-1"', "42", "null", "[unclosed"]) {
    const core = loadGallery(makeStorage({ "test-liked": raw }));
    assert.deepEqual(Array.from(core.getLikedItems()), [], `row ${raw} must fall back to []`);
  }
});

test("getLikedItems preserves a well-formed row unchanged", () => {
  const core = loadGallery(makeStorage({ "test-liked": JSON.stringify(["coat-1", "scarf-2"]) }));
  assert.deepEqual(Array.from(core.getLikedItems()), ["coat-1", "scarf-2"]);
});

test("saveLikedItems persists only non-empty string ids", () => {
  const storage = makeStorage();
  const core = loadGallery(storage);
  core.saveLikedItems(["coat-1", 42, null, "", "coat-1"]);
  assert.deepEqual(JSON.parse(storage.dump("test-liked")), ["coat-1"]);
});

test("saveLikedItems refuses non-array input and persists []", () => {
  const storage = makeStorage({ "test-liked": JSON.stringify(["coat-1"]) });
  const core = loadGallery(storage);
  core.saveLikedItems("coat-1");
  assert.deepEqual(JSON.parse(storage.dump("test-liked")), []);
  core.saveLikedItems(null);
  assert.deepEqual(JSON.parse(storage.dump("test-liked")), []);
});

test("toggleHeart on a polluted row does not re-save the junk entries", () => {
  const storage = makeStorage({
    "test-liked": JSON.stringify(["coat-1", 42, null, { x: 1 }]),
  });
  const core = loadGallery(storage);
  core.data = { products: [coat, scarf], meta: {} };
  core.toggleHeart("scarf-2");
  assert.deepEqual(JSON.parse(storage.dump("test-liked")), ["coat-1", "scarf-2"]);
  core.toggleHeart("coat-1");
  assert.deepEqual(JSON.parse(storage.dump("test-liked")), ["scarf-2"]);
});

test("getLikedStatus is false for ids that were never well-formed entries", () => {
  const core = loadGallery(makeStorage({ "test-liked": JSON.stringify(["coat-1", 42, null]) }));
  assert.equal(core.getLikedStatus("coat-1"), true);
  assert.equal(core.getLikedStatus(42), false);
  assert.equal(core.getLikedStatus("scarf-2"), false);
});
