/**
 * Regression tests for rogue/index.html persisted-state hardening (ART-H11).
 *
 * The page adopted every localStorage row verbatim:
 *   loadRun:  Object.assign(this.player, s.player); this.deck=s.deck; ...
 *   loadMeta: JSON.parse(...) || {}          saveMeta: Object.assign(m, data)
 *   wallet:   this.shards=d.shards||0; this.cosmetics=d.cosmetics||[]
 *   episodes: const ex=JSON.parse(...); ex.push(ep); setItem(ex)
 *
 * A polluted row could therefore (a) inject arbitrary player fields
 * (hp:1e9, gold:1e9, nextCardFree:true, plus __proto__ pollution via
 * Object.assign), (b) install deck cards whose id is not in CARDS — their
 * effect/validTargets are undefined and crash combat — or fusedData with
 * attacker-chosen cost/desc, (c) grant unknown relics/potions, (d) mint
 * wallet shards as a string that concatenates, or a cosmetics array of
 * junk, and (e) keep a polluted episodes row alive forever by re-saving it.
 *
 * Every read path now rebuilds a clean view through the marker-delimited
 * helpers (cleanSaveState / cleanMeta / cleanWallet / cleanEpisodes), and
 * every write path persists only that clean view. Well-formed rows
 * round-trip unchanged (no over-refusal), pinned below.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const START = "// === STORAGE HELPERS (ART-H11) START ===";
const END = "// === STORAGE HELPERS END ===";
const PAGE = "rogue/index.html";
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

function loadHelpers(storage = makeStorage()) {
  const html = readFileSync(resolve(REPO, PAGE), "utf8");
  const start = html.indexOf(START);
  const end = html.indexOf(END);
  assert.ok(start !== -1 && end !== -1 && end > start, `${PAGE} must contain the STORAGE HELPERS block`);
  const block = html.slice(start, end);
  const context = vm.createContext({ localStorage: storage, console });
  vm.runInContext(block, context, { filename: PAGE });
  return { html, context };
}

// Minimal registries mirroring rogue's real shape for the helper calls.
const REG = {
  cardIds: ["strike", "defend", "advance", "ignite"],
  fused: {
    "advance,strike": { name: "Lunge", cost: 1, colony: "spark", type: "attack", desc: "Move 1. Deal 8." },
    "defend,reflect": { name: "Aegis", cost: 1, colony: "grove", type: "skill", desc: "Gain 10 Block." },
  },
  relicIds: ["spark_shard", "anchor", "crown"],
  potionIds: ["health", "fire", "fairy"],
};

function goodSave() {
  return {
    player: { q: 1, r: -1, hp: 42, maxHp: 60, block: 3, energy: 2, maxEnergy: 3, gold: 99, strength: 1, dexterity: 0, thorn: 0, artifact: 0, vulnerable: 0, weak: 0, frail: 0, nextAttackBonus: 0, attacksWithBonus: 0, attackBonus: 0, cardsPlayedThisTurn: 0, hexesMovedThisTurn: 0, nextCardFree: false, nextCardDouble: false, retainAllBlock: false, canopyActive: 0, nextTurnBlock: 0, extraDrawNext: 0 },
    deck: [
      { id: "strike", upgraded: false, fused: false, fusedData: null },
      { id: "defend", upgraded: true, fused: false, fusedData: null },
    ],
    relics: ["spark_shard", "anchor"],
    potions: ["health", null],
    act: 2, floor: 5, mapRow: 3, mapCol: 1,
    visited: ["0,0", "1,-1"],
    score: 120, totalDamageDealt: 40, cardsPlayed: 10, turnsPlayed: 7,
    ascension: 3, removals: 1, isDaily: true, dailySeed: 20260101,
  };
}

test("rogue: read/write paths go through the clean helpers, not verbatim adoption", () => {
  const { html } = loadHelpers();
  for (const gone of [
    "Object.assign(this.player,s.player)",
    "Object.assign(m,data)",
    "this.shards=d.shards||0",
    "this.cosmetics=d.cosmetics||[]",
    "const ex=JSON.parse(localStorage.getItem(EP_KEY)",
  ]) assert.ok(!html.includes(gone), `verbatim path must be gone: ${gone}`);
  for (const used of ["cleanSaveState(", "cleanMeta(", "cleanWallet(", "cleanEpisodes("]) {
    assert.ok(html.includes(used), `clean helper must be wired in: ${used}`);
  }
});

test("rogue: cleanSaveState round-trips a well-formed save unchanged", () => {
  const { context } = loadHelpers();
  const save = goodSave();
  assert.deepEqual(norm(context.cleanSaveState(save, REG)), save);
});

test("rogue: cleanSaveState rejects non-object rows", () => {
  const { context } = loadHelpers();
  for (const raw of [null, 42, "x", [], true]) assert.equal(context.cleanSaveState(raw, REG), null);
});

test("rogue: player fields are whitelisted to finite numbers/booleans, no proto pollution", () => {
  const { context } = loadHelpers();
  const clean = context.cleanSaveState(JSON.parse(JSON.stringify({
    ...goodSave(),
    player: { ...goodSave().player, hp: "9999", gold: 1e9, hacked: true, nextCardFree: "yes", q: 99, nested: { x: 1 } },
  })), REG);
  assert.equal(clean.player.hp, 60, "string hp falls back to the default, not 9999");
  assert.equal(clean.player.gold, 999999999, "a finite numeric gold survives, clamped to the wallet-scale cap");
  assert.ok(!("hacked" in clean.player) && !("nested" in clean.player), "unknown player fields are dropped");
  assert.equal(clean.player.nextCardFree, false, "string bool falls back to false");
  assert.equal(clean.player.q, 2, "out-of-board q clamps to the board edge");
  assert.equal({}.polluted, undefined);
});

test("rogue: deck keeps only known cards and rebuildable fused cards", () => {
  const { context } = loadHelpers();
  const save = goodSave();
  save.deck = [
    { id: "strike", upgraded: 1, fused: 0, fusedData: null },
    { id: "bogus_card", upgraded: false, fused: false, fusedData: null },
    { id: 42, upgraded: false, fused: false, fusedData: null },
    null, "strike",
    { id: "fused_advance,strike", upgraded: false, fused: true, fusedData: { name: "PWNED", cost: 0, colony: "x", type: "attack", desc: "evil" } },
    { id: "fused_bogus", upgraded: false, fused: true, fusedData: { name: "PWNED", cost: 0 } },
  ];
  const clean = context.cleanSaveState(save, REG);
  assert.deepEqual(norm(clean.deck.map((c) => c.id)), ["strike", "fused_advance,strike"]);
  assert.equal(clean.deck[0].upgraded, false, "non-boolean upgraded does not upgrade the card");
  assert.equal(clean.deck[1].fusedData.name, "Lunge", "fusedData is rebuilt from the recipe, not adopted");
  assert.equal(clean.deck[1].fusedData.cost, 1);
});

test("rogue: relics/potions/visited keep only known, well-formed entries", () => {
  const { context } = loadHelpers();
  const save = goodSave();
  save.relics = ["anchor", "unknown_relic", 42, null, "anchor", "__proto__"];
  save.potions = ["fire", "unknown_potion", 42, null, "health", "fire"];
  save.visited = ["0,0", "bogus", 42, null, "0,0", "9,9", "-1,1"];
  const clean = context.cleanSaveState(save, REG);
  assert.deepEqual(norm(clean.relics), ["anchor"]);
  assert.deepEqual(norm(clean.potions), ["fire", null]);
  assert.deepEqual(norm(clean.visited), ["0,0", "-1,1"]);
});

test("rogue: scalar save fields are finite numbers in range, booleans literal", () => {
  const { context } = loadHelpers();
  const save = { ...goodSave(), act: 99, floor: -3, score: "lots", isDaily: "yes", dailySeed: 1.5, ascension: 999 };
  const clean = context.cleanSaveState(save, REG);
  assert.equal(clean.act, 3, "out-of-range act clamps to the final act");
  assert.equal(clean.floor, 0);
  assert.equal(clean.score, 0);
  assert.equal(clean.isDaily, false);
  assert.equal(clean.dailySeed, 1, "fractional dailySeed floors to an integer");
  assert.equal(clean.ascension, 20, "ascension clamps to the 0..20 ladder");
});

test("rogue: cleanMeta keeps only the numeric meta ladder", () => {
  const { context } = loadHelpers();
  assert.deepEqual(norm(context.cleanMeta({ ascension: 5, bestScore: 900, wins: 2, hacked: 1 })), { ascension: 5, bestScore: 900, wins: 2 });
  assert.deepEqual(norm(context.cleanMeta({ ascension: "5", bestScore: -9, wins: 1.5 })), { ascension: 0, bestScore: 0, wins: 1 });
  assert.deepEqual(norm(context.cleanMeta({ ascension: 999 })), { ascension: 20, bestScore: 0, wins: 0 });
  for (const raw of [null, 42, "x", []]) assert.deepEqual(norm(context.cleanMeta(raw)), { ascension: 0, bestScore: 0, wins: 0 });
});

test("rogue: cleanWallet mints only finite shards and string cosmetics", () => {
  const { context } = loadHelpers();
  assert.deepEqual(norm(context.cleanWallet({ shards: 25, cosmetics: ["cape", "cape", 42, "", null] })), { shards: 25, cosmetics: ["cape"] });
  assert.deepEqual(norm(context.cleanWallet({ shards: "25", cosmetics: "cape" })), { shards: 0, cosmetics: [] });
  assert.deepEqual(norm(context.cleanWallet({ shards: -4 })), { shards: 0, cosmetics: [] });
  assert.deepEqual(norm(context.cleanWallet(null)), { shards: 0, cosmetics: [] });
});

test("rogue: cleanEpisodes keeps only well-formed episode rows, capped", () => {
  const { context } = loadHelpers();
  const rows = [
    { "@type": "MemoryEpisode", content: "Game victory", created: "2026-01-01T00:00:00.000Z", data: { score: 10 } },
    { content: 42 }, null, "x", { "@type": 1, content: "Game defeat", created: "2026-01-01T00:00:00.000Z", data: null },
  ];
  const clean = context.cleanEpisodes(rows);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].content, "Game victory");
  assert.deepEqual(norm(clean[1].data), {});
  assert.deepEqual(norm(context.cleanEpisodes("not an array")), []);
  assert.equal(context.cleanEpisodes(Array.from({ length: 80 }, () => rows[0])).length, 50, "episodes cap at 50");
});

test("rogue: a polluted save row cannot reach the store on the next saveRun", () => {
  const { context } = loadHelpers();
  const polluted = JSON.parse('{"player":{"hp":"x","evil":1},"deck":[{"id":"bogus"}],"relics":["bogus"],"potions":["bogus"],"act":"x","visited":"x"}');
  const clean = context.cleanSaveState(polluted, REG);
  // saveRun persists the clean view; the clean view must carry none of the junk.
  assert.ok(!JSON.stringify(clean).includes("bogus"));
  assert.ok(!("evil" in clean.player));
  assert.deepEqual(norm(clean.deck), []);
  assert.deepEqual(norm(clean.relics), []);
  assert.deepEqual(norm(clean.potions), []);
});
