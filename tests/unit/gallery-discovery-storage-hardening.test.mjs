/**
 * Regression tests for the per-gallery hearts/order/badge stores and the
 * amelie / gifts / figma discovery stores (ART-H12).
 *
 * The stores named by ART-H11 adopted persisted rows verbatim:
 *   amelie/script.js        getLikedItems kept every string (incl. "" and
 *                           duplicates) and saveLikedItems persisted any
 *                           array it was handed, unvalidated.
 *   jill/narnia/script.js   getHeartedItems merged evening/wardrobe rows
 *                           with no type check at all (numbers/objects
 *                           entered the Set and were re-saved forever);
 *                           loadOrderState returned the row object
 *                           verbatim, so a string row later crashed
 *                           setItemStatus in strict mode; loadBadges kept
 *                           string counts ('3' + 1 = '31'); ORDERS_LIST
 *                           and hearts-history rows were adopted whole.
 *   jill/navy/script.js     getHeartedItems added any-typed entries to the
 *                           union Set; order-state and badge rows verbatim.
 *   jill/spring/script.js   getHearts filtered strings but kept duplicates
 *                           and empty strings; saveHearts wrote verbatim.
 *   jill/wardrobe/script.js _migrateOldHearts called .forEach on whatever
 *                           JSON.parse returned (a non-array row killed the
 *                           migration inside the try); getHeartedItems /
 *                           history reads adopted rows verbatim; the write
 *                           persisted whatever it was handed.
 *   tim/wardrobe/script.js  readHearted returned any array, junk and all,
 *                           and the click handler re-saved it.
 *   tim/wardrobe-v1/script.js  stored product OBJECTS, not id strings:
 *                           duplicates inflated the wishlist count and the
 *                           panel total, and non-string fields were
 *                           re-saved forever.
 *   gifts/robert.html       DiscoverySystem built
 *                           new Set(JSON.parse(...)) with no try/catch (a
 *                           corrupt row crashed the whole page script at
 *                           object-literal evaluation) and no whitelist, so
 *                           junk ids counted toward discovery-counter and
 *                           could fake Master Builder (size === 7).
 *   figma/app.js            loadEasterEggs did new Set(JSON.parse(saved)):
 *                           a string row spread into a Set of characters,
 *                           junk ids entered the egg set and were re-saved.
 *
 * Every read/write path now rebuilds a clean view through the
 * marker-delimited helpers. Well-formed rows round-trip unchanged.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const START = "// === STORAGE HELPERS (ART-H12) START ===";
const END = "// === STORAGE HELPERS END ===";
// vm-context objects carry a different realm prototype; normalize before comparing.
const norm = (v) => JSON.parse(JSON.stringify(v));

function makeStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    dump: (k) => store.get(k),
  };
}

function loadHelpers(page, storage = makeStorage()) {
  const html = readFileSync(resolve(REPO, page), "utf8");
  const start = html.indexOf(START);
  const end = html.indexOf(END);
  assert.ok(start !== -1 && end !== -1 && end > start, `${page} must contain the STORAGE HELPERS block`);
  const context = vm.createContext({ localStorage: storage, console });
  vm.runInContext(html.slice(start, end), context, { filename: page });
  return { html, context };
}

// ---------------------------------------------------------------- amelie
const AMELIE = "amelie/script.js";

test("amelie: cleanLikedIds drops non-strings, empties, and duplicates", () => {
  const { context } = loadHelpers(AMELIE);
  assert.deepEqual(norm(context.cleanLikedIds(["coat-1", 42, null, "", "coat-1", { x: 1 }, "scarf-2"])), ["coat-1", "scarf-2"]);
  assert.deepEqual(norm(context.cleanLikedIds("coat-1")), []);
  assert.deepEqual(norm(context.cleanLikedIds(null)), []);
});

test("amelie: cleanLikedIds round-trips a well-formed row", () => {
  const { context } = loadHelpers(AMELIE);
  assert.deepEqual(norm(context.cleanLikedIds(["coat-1", "scarf-2"])), ["coat-1", "scarf-2"]);
});

test("amelie: read/write paths go through cleanLikedIds, not verbatim adoption", () => {
  const { html } = loadHelpers(AMELIE);
  assert.ok(!html.includes("parsed.filter(id => typeof id === 'string')"), "partial read path must be gone");
  assert.ok(!html.includes("JSON.stringify(Array.isArray(likedIds) ? likedIds : [])"), "verbatim write path must be gone");
  assert.ok((html.match(/cleanLikedIds\(/g) || []).length >= 3, "cleanLikedIds must be wired into read and write");
});

// ---------------------------------------------------------------- figma
const FIGMA = "figma/app.js";

test("figma: cleanEasterEggs keeps only the five known eggs", () => {
  const { context } = loadHelpers(FIGMA);
  assert.deepEqual(norm(context.cleanEasterEggs(["konami", "nightMode", "junk", 42, "", "konami", "grain"])), ["konami", "nightMode", "grain"]);
});

test("figma: cleanEasterEggs refuses string/object rows (no char-spread from a string row)", () => {
  const { context } = loadHelpers(FIGMA);
  assert.deepEqual(norm(context.cleanEasterEggs("konami")), []);
  assert.deepEqual(norm(context.cleanEasterEggs({ konami: true })), []);
  assert.deepEqual(norm(context.cleanEasterEggs(null)), []);
});

test("figma: loadEasterEggs goes through cleanEasterEggs, not new Set(JSON.parse(saved))", () => {
  const { html } = loadHelpers(FIGMA);
  assert.ok(!html.includes("new Set(JSON.parse(saved))"), "verbatim set construction must be gone");
  assert.ok(html.includes("cleanEasterEggs(JSON.parse(saved))"), "load path must clean the parsed row");
});

// ---------------------------------------------------------------- gifts/robert
const ROBERT = "gifts/robert.html";

test("robert: cleanDiscoveryIds keeps only the seven known discovery ids", () => {
  const { context } = loadHelpers(ROBERT);
  assert.deepEqual(norm(context.cleanDiscoveryIds(["konami", "robot-spin", "junk", 42, "", "konami"])), ["konami", "robot-spin"]);
  assert.deepEqual(norm(context.cleanDiscoveryIds("konami")), []);
});

test("robert: loadDiscoveryStore never throws, even on corrupt rows", () => {
  for (const raw of ["[unclosed", '{"a":1}', '"konami"', "42", "", null]) {
    const storage = raw === null ? makeStorage() : makeStorage({ robert_discoveries: raw });
    const { context } = loadHelpers(ROBERT, storage);
    assert.deepEqual(norm(context.loadDiscoveryStore()), [], `row ${JSON.stringify(raw)} must fall back to []`);
  }
});

test("robert: junk ids cannot inflate the counter or fake Master Builder", () => {
  const storage = makeStorage({ robert_discoveries: JSON.stringify(["a", "b", "c", "d", "e", "f", "g", "h"]) });
  const { context } = loadHelpers(ROBERT, storage);
  assert.deepEqual(norm(context.loadDiscoveryStore()), []);
});

test("robert: read/write paths go through the clean helpers", () => {
  const { html } = loadHelpers(ROBERT);
  assert.ok(!html.includes("new Set(JSON.parse(localStorage.getItem('robert_discoveries')"), "verbatim set construction must be gone");
  assert.ok(html.includes("new Set(loadDiscoveryStore())"), "init must load the cleaned store");
});

// ---------------------------------------------------------------- jill hearts
const NARNIA = "jill/narnia/script.js";
const NAVY = "jill/navy/script.js";
const SPRING = "jill/spring/script.js";
const JILL_WARDROBE = "jill/wardrobe/script.js";
const TIM_WARDROBE = "tim/wardrobe/script.js";
const TIM_WARDROBE_V1 = "tim/wardrobe-v1/script.js";

for (const page of [NARNIA, NAVY, SPRING, JILL_WARDROBE, TIM_WARDROBE]) {
  test(`${page}: cleanHeartIds drops junk, empties, and duplicates`, () => {
    const { context } = loadHelpers(page);
    assert.deepEqual(norm(context.cleanHeartIds(["coat-1", 42, null, "", "coat-1", { x: 1 }, "scarf-2"])), ["coat-1", "scarf-2"]);
    assert.deepEqual(norm(context.cleanHeartIds('{"a":1}')), []);
    assert.deepEqual(norm(context.cleanHeartIds(["coat-1", "scarf-2"])), ["coat-1", "scarf-2"]);
  });
}

// ---------------------------------------------------------------- narnia order state
test("narnia: cleanOrderState whitelists statuses and drops junk entries", () => {
  const { context } = loadHelpers(NARNIA);
  const raw = {
    "coat-1": { status: "ordered", updated_at: 1768600000000 },
    "scarf-2": { status: "bogus-status", updated_at: 1768600000000 },
    "hat-3": { status: "wishlisted", updated_at: "yesterday" },
    "junk-4": 42,
    "junk-5": null,
    "junk-6": "ordered",
    "": { status: "owned", updated_at: 1 },
  };
  assert.deepEqual(norm(context.cleanOrderState(raw)), {
    "coat-1": { status: "ordered", updated_at: 1768600000000 },
    "hat-3": { status: "wishlisted", updated_at: 0 },
  });
});

test("narnia: cleanOrderState refuses non-object rows and never pollutes Object.prototype", () => {
  const { context } = loadHelpers(NARNIA);
  assert.deepEqual(norm(context.cleanOrderState("row")), {});
  assert.deepEqual(norm(context.cleanOrderState(["coat-1"])), {});
  context.cleanOrderState(JSON.parse('{"__proto__":{"polluted":true},"coat-1":{"status":"ordered","updated_at":1}}'));
  assert.equal({}.polluted, undefined);
});

test("narnia: cleanOrderState round-trips a well-formed row", () => {
  const { context } = loadHelpers(NARNIA);
  const row = {
    "coat-1": { status: "purchased", updated_at: 1768600000000 },
    "scarf-2": { status: "owned", updated_at: 1768600000001 },
  };
  assert.deepEqual(norm(context.cleanOrderState(row)), row);
});

// ---------------------------------------------------------------- badges
for (const page of [NARNIA, NAVY]) {
  test(`${page}: cleanBadges coerces junk counts to 0 and drops extra keys`, () => {
    const { context } = loadHelpers(page);
    assert.deepEqual(norm(context.cleanBadges({ favorites: "3", orders: -1, extra: 9 })), { favorites: 0, orders: 0 });
    assert.deepEqual(norm(context.cleanBadges([1, 2])), { favorites: 0, orders: 0 });
    assert.deepEqual(norm(context.cleanBadges(null)), { favorites: 0, orders: 0 });
    assert.deepEqual(norm(context.cleanBadges({ favorites: 3, orders: 2 })), { favorites: 3, orders: 2 });
  });
}

// ---------------------------------------------------------------- narnia orders list + history
test("narnia: cleanOrdersList drops entries without a string id and types the fields", () => {
  const { context } = loadHelpers(NARNIA);
  const raw = [
    { id: "jk-bundle-2026-01-19", kind: "confirmed", active: true, brand: "Jenni Kayne", item: "Brentwood Blazer", size: "2 / XS", total: "$765.56", status: "confirmed", product_ids: ["jenni-kayne-blazer"], local_images: ["../wardrobe/images/x.jpg"], details: { color: "Ivory", junk: 42 }, updated_at: 1768600000000 },
    { id: "", kind: "confirmed" },
    { brand: "no id" },
    "junk",
    42,
  ];
  assert.deepEqual(norm(context.cleanOrdersList(raw)), [{
    id: "jk-bundle-2026-01-19", kind: "confirmed", active: true, brand: "Jenni Kayne", item: "Brentwood Blazer", size: "2 / XS", total: "$765.56", status: "confirmed", product_ids: ["jenni-kayne-blazer"], local_images: ["../wardrobe/images/x.jpg"], details: { color: "Ivory" }, updated_at: 1768600000000,
  }]);
  assert.deepEqual(norm(context.cleanOrdersList('{"a":1}')), []);
});

test("narnia: cleanHeartsHistory rebuilds each entry's clean view", () => {
  const { context } = loadHelpers(NARNIA);
  const raw = [
    { gallery: "evening", items: ["coat-1", 42, "", "coat-1"], timestamp: 1768600000000 },
    { items: ["scarf-2"], timestamp: "x" },
    "junk",
    { items: "coat-1", timestamp: 1 },
  ];
  assert.deepEqual(norm(context.cleanHeartsHistory(raw)), [
    { gallery: "evening", items: ["coat-1"], timestamp: 1768600000000 },
    { items: ["scarf-2"], timestamp: 0 },
    { items: [], timestamp: 1 },
  ]);
});

// ---------------------------------------------------------------- wardrobe-v1 objects
test("tim/wardrobe-v1: cleanHeartedItems dedupes by id and types the rendered fields", () => {
  const { context } = loadHelpers(TIM_WARDROBE_V1);
  const raw = [
    { id: "wool-coat", brand: "Jenni Kayne", name: "Wool Coat", price: "$300", image: "a.jpg", href: "/x", heartedAt: 1768600000000 },
    { id: "wool-coat", brand: "Jenni Kayne", name: "Wool Coat", price: "$300", image: "a.jpg", href: "/x", heartedAt: 1768600000001 },
    { id: "silk-scarf", brand: 42, name: "Silk Scarf", price: { price: 1 }, image: "b.jpg", href: "/y", heartedAt: "x" },
    { id: "", name: "empty" },
    { name: "no id" },
    "junk",
  ];
  assert.deepEqual(norm(context.cleanHeartedItems(raw)), [
    { id: "wool-coat", brand: "Jenni Kayne", name: "Wool Coat", price: "$300", image: "a.jpg", href: "/x", heartedAt: 1768600000000 },
    { id: "silk-scarf", brand: "", name: "Silk Scarf", price: "", image: "b.jpg", href: "/y", heartedAt: 0 },
  ]);
  assert.deepEqual(norm(context.cleanHeartedItems('{"a":1}')), []);
});

// ---------------------------------------------------------------- wiring
test("jill stores: read/write paths go through the clean helpers, not verbatim adoption", () => {
  const gone = [
    [NARNIA, "const evening = JSON.parse(localStorage.getItem(HEARTS_KEYS.evening)"],
    [NARNIA, "const oldEvening = JSON.parse(localStorage.getItem(HEARTS_KEYS.evening)"],
    [NARNIA, "return JSON.parse(localStorage.getItem(ORDER_STATE_KEY)"],
    [NARNIA, "localStorage.setItem(ORDER_STATE_KEY, JSON.stringify(state))"],
    [NARNIA, "return JSON.parse(localStorage.getItem(BADGE_KEY)"],
    [NARNIA, "localStorage.setItem(BADGE_KEY, JSON.stringify(b))"],
    [NARNIA, "return JSON.parse(localStorage.getItem(ORDERS_LIST_KEY)"],
    [NARNIA, "localStorage.setItem(ORDERS_LIST_KEY, JSON.stringify(list))"],
    [NARNIA, "const history = JSON.parse(localStorage.getItem(HEARTS_KEYS.history)"],
    [NAVY, "const hearts = JSON.parse(localStorage.getItem(key)"],
    [NAVY, "return Array.isArray(hearts) ? hearts : []"],
    [NAVY, "try { return JSON.parse(localStorage.getItem(ORDER_STATE_KEY)"],
    [NAVY, "try { return JSON.parse(localStorage.getItem(BADGE_KEY)"],
    [SPRING, "return Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string') : [];"],
    [SPRING, "localStorage.setItem(HEARTS_KEY, JSON.stringify(hearts))"],
    [JILL_WARDROBE, "const hearts = JSON.parse(oldHearts);"],
    [JILL_WARDROBE, "return stored ? JSON.parse(stored) : [];"],
    [JILL_WARDROBE, "localStorage.setItem(HEARTS_KEY, JSON.stringify(items))"],
    [TIM_WARDROBE, "return Array.isArray(parsed) ? parsed : [];"],
    [TIM_WARDROBE, "localStorage.setItem('gs-hearted', JSON.stringify(hearted))"],
    [TIM_WARDROBE_V1, "localStorage.setItem(HEARTS_KEY, JSON.stringify(items))"],
  ];
  for (const [page, old] of gone) {
    const html = readFileSync(resolve(REPO, page), "utf8");
    assert.ok(!html.includes(old), `${page} must not contain verbatim path: ${old}`);
  }
  for (const page of [NARNIA, NAVY, SPRING, JILL_WARDROBE, TIM_WARDROBE]) {
    const html = readFileSync(resolve(REPO, page), "utf8");
    assert.ok((html.match(/cleanHeartIds\(/g) || []).length >= 3, `${page} must wire cleanHeartIds into read and write`);
  }
  const narnia = readFileSync(resolve(REPO, NARNIA), "utf8");
  for (const h of ["cleanOrderState(", "cleanBadges(", "cleanOrdersList("]) {
    assert.ok(narnia.split(h).length - 1 >= 3, `narnia must wire ${h} into read and write`);
  }
  // history is cleaned on read; the write then persists that clean array
  // plus a clean-by-construction entry, so def + read is the full wiring.
  assert.ok(narnia.split("cleanHeartsHistory(").length - 1 >= 2, "narnia must wire cleanHeartsHistory( into read");
});
