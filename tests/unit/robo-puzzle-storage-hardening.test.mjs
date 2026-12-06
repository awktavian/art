/**
 * Regression tests for robo-skip/main.js puzzle / game-state storage — the
 * carrier ART-H8 filed as the next target after robo-skip/data.js and
 * mesh-dry/main.js.
 *
 * The same verbatim-adoption class sat in the writes/reads around
 * lsGet/lsSet and the direct localStorage puzzle rows:
 *
 * - restoreGameState() adopted the game-state row verbatim. A non-numeric
 *   savedAt makes `Date.now() - savedAt` NaN, so the 24h expiry never fires
 *   (the ART-H8 timestamp class); scores/ends/teams/stone coordinates were
 *   then adopted unchecked, and a non-array stones field throws on .map.
 * - Preferences adopted any truthy activeTeam; addRecentGame() called
 *   .unshift on whatever row was stored; bumpStat()/getStats() did
 *   `(stats[key] || 0) + 1` on whatever row was stored (a string counter
 *   concatenates, an array row is re-saved as the new stats object).
 * - The puzzle rows (roboskip_puzzle / roboskip_puzzle_stats) were parsed
 *   with unguarded JSON.parse at five sites: a malformed row throws out of
 *   initDailyPuzzle / getPuzzleShareText / handlePuzzleShot; a truthy
 *   non-true `solved` counted as solved; counters/skill/ratings/history
 *   were adopted unchecked on the stats write path; and
 *   getPuzzleShareText() fed the stored rating straight into
 *   `'🟩'.repeat(data.rating)` and `ratingNames[data.rating]` — a rating of
 *   999999 builds a megabyte string and an out-of-range rating prints
 *   "undefined".
 *
 * Every path now accepts only well-formed rows: plain-object rows, finite
 * numbers in range, literal teams, a literal boolean solved flag, and an
 * integer 0..5 rating. Well-formed rows round-trip unchanged (no
 * over-refusal), pinned below.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const GAME_STATE = "roboskip_game_state";
const PREFS = "roboskip_preferences";
const RECENT = "roboskip_recent_games";
const STATS = "roboskip_stats";
const PUZZLE = "roboskip_puzzle";
const PUZZLE_STATS = "roboskip_puzzle_stats";
const FIRST_VISIT = "roboskip_first_visit";

function makeStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    dump: (k) => store.get(k),
  };
}

/** Universal element stub: any method/property access is tolerated. */
function makeElement() {
  const target = {
    textContent: "", innerHTML: "", value: "", disabled: false,
    style: {}, dataset: {}, clientWidth: 800, clientHeight: 600,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  };
  return new Proxy(target, {
    get(t, p) {
      if (p in t) return t[p];
      if (p === "getBoundingClientRect") return () => ({ width: 800, height: 600, left: 0, top: 0 });
      if (p === "getTotalLength") return () => 100;
      if (p === "getContext") {
        return () => new Proxy({ canvas: {} }, {
          get: (ct, cp) => (cp in ct ? ct[cp] : () => ({ addColorStop() {}, width: 0 })),
          set: () => true,
        });
      }
      if (p === "querySelector") return () => makeElement();
      if (p === "querySelectorAll") return () => [];
      if (p === "getAttribute") return () => null;
      return () => makeElement();
    },
    set(t, p, v) { t[p] = v; return true; },
  });
}

/**
 * Load engine.js + main.js into a vm sandbox with a seeded localStorage.
 * main.js runs init() at load, so storage seeded before the call exercises
 * the real init read paths; __shipped exposes the storage functions for
 * direct post-load calls.
 */
function loadMain(storage) {
  const elements = new Map();
  const documentStub = {
    body: makeElement(),
    documentElement: makeElement(),
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, makeElement());
      return elements.get(id);
    },
    querySelector: () => makeElement(),
    querySelectorAll: () => [],
    createElement: () => makeElement(),
    addEventListener() {},
  };
  const windowStub = {
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    devicePixelRatio: 1,
    location: { hash: "", href: "" },
    RoboSkipData: { decodeHashToState: () => null, loadLiveData: async () => ({}), encodeStateToHash: () => "" },
  };
  const context = vm.createContext({
    window: windowStub,
    document: documentStub,
    localStorage: storage,
    navigator: {},
    console: { log() {}, warn() {}, error() {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    Date, Math, JSON, Object, Array, String, Number, Boolean, Set, Map,
    Promise, Error, TypeError, Reflect, isNaN, parseInt, parseFloat, Infinity, NaN,
    IntersectionObserver: class { observe() {} disconnect() {} },
    Worker: class { constructor() {} postMessage() {} terminate() {} addEventListener() {} },
    URL, URLSearchParams,
    getComputedStyle: () => ({ fontFamily: "sans-serif" }),
    performance: { now: () => 0 },
  });
  context.globalThis = context;
  windowStub.localStorage = storage;
  vm.runInContext(readFileSync(resolve(REPO, "robo-skip/engine.js"), "utf8"), context, { filename: "engine.js" });
  // init() auto-analyzes the daily puzzle; the real Monte Carlo fallback
  // costs ~25s per load. The storage paths under test do not depend on it.
  context.window.CurlingEngine.WorkerPool = {
    init() {},
    evaluateParallel: async () => [],
  };
  const mainSrc = readFileSync(resolve(REPO, "robo-skip/main.js"), "utf8");
  vm.runInContext(
    mainSrc +
      "\n;globalThis.__shipped = { get state(){return state;}, restoreGameState, getPuzzleShareText, bumpStat, getStats, addRecentGame, initDailyPuzzle };",
    context,
    { filename: "main.js" },
  );
  return context;
}

function todayStr() {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}

function freshWorld(initial = {}) {
  const storage = makeStorage(initial);
  const context = loadMain(storage);
  return { storage, shipped: context.__shipped };
}

const GOOD_STATE = {
  savedAt: Date.now(),
  scoreRed: 3,
  scoreYellow: 2,
  currentEnd: 4,
  hammerTeam: "yellow",
  activeTeam: "red",
  nextStoneId: 9,
  stones: [
    { x: 0.1, y: 0.2, team: "red" },
    { x: -0.3, y: 1.0, team: "yellow" },
  ],
};

// ---------------------------------------------------------------------------
// restoreGameState: only a well-formed, unexpired row restores.
// ---------------------------------------------------------------------------

test("game-state: a well-formed row restores unchanged (no over-refusal)", () => {
  const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
  storage.setItem(GAME_STATE, JSON.stringify(GOOD_STATE));
  assert.equal(shipped.restoreGameState(), true);
  const s = shipped.state;
  assert.equal(s.scoreRed, 3);
  assert.equal(s.scoreYellow, 2);
  assert.equal(s.currentEnd, 4);
  assert.equal(s.hammerTeam, "yellow");
  assert.equal(s.activeTeam, "red");
  assert.equal(s.stones.length, 2);
  assert.equal(s.stones[0].x, 0.1);
  assert.equal(s.stones[0].y, 0.2);
  assert.equal(s.stones[0].team, "red");
  assert.equal(s.stones[1].team, "yellow");
});

test("game-state: a non-numeric or future savedAt never restores", () => {
  for (const savedAt of ["not-a-time", null, true, {}, [], Date.now() + 3600000]) {
    const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
    const before = { ...shipped.state };
    storage.setItem(GAME_STATE, JSON.stringify({ ...GOOD_STATE, savedAt }));
    assert.equal(shipped.restoreGameState(), false, `savedAt ${JSON.stringify(savedAt)} must not restore`);
    assert.equal(shipped.state.scoreRed, before.scoreRed);
    assert.equal(shipped.state.currentEnd, before.currentEnd);
  }
  // Expired rows still do not restore.
  const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
  storage.setItem(GAME_STATE, JSON.stringify({ ...GOOD_STATE, savedAt: Date.now() - 86400001 }));
  assert.equal(shipped.restoreGameState(), false);
});

test("game-state: non-object rows and malformed JSON never restore and never throw", () => {
  for (const raw of ['[1,2,3]', '"state"', "42", "null", "true", "[unclosed", "not json"]) {
    const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
    storage.setItem(GAME_STATE, raw);
    assert.equal(shipped.restoreGameState(), false, `row ${raw} must not restore`);
  }
});

test("game-state: corrupt scalar fields fall back instead of being adopted", () => {
  const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
  storage.setItem(GAME_STATE, JSON.stringify({
    ...GOOD_STATE,
    scoreRed: "999",
    scoreYellow: -5,
    currentEnd: 99,
    hammerTeam: "bogus",
    activeTeam: "bogus",
    nextStoneId: "x",
    stones: [
      { x: "a", y: null, team: "bogus" },
      { x: 0.5, y: 0.5, team: "red" },
      null,
      { x: 9999, y: 9999, team: "yellow" },
    ],
  }));
  assert.equal(shipped.restoreGameState(), true);
  const s = shipped.state;
  assert.equal(s.scoreRed, 0, "a string score must fall back, not be adopted");
  assert.equal(s.scoreYellow, 0, "a negative score must fall back");
  assert.ok(Number.isInteger(s.currentEnd) && s.currentEnd >= 1 && s.currentEnd <= 10, "currentEnd must be in range");
  assert.ok(s.hammerTeam === "red" || s.hammerTeam === "yellow");
  assert.ok(s.activeTeam === "red" || s.activeTeam === "yellow");
  assert.ok(Number.isInteger(s.nextStoneId) && s.nextStoneId >= 1);
  assert.equal(s.stones.length, 1, "only the valid stone survives");
  assert.equal(s.stones[0].x, 0.5);
  assert.equal(s.stones[0].team, "red");
  for (const stone of s.stones) {
    assert.ok(Number.isFinite(stone.x) && Number.isFinite(stone.y));
  }
});

test("game-state: a non-array stones field never throws", () => {
  for (const stones of ["stones", 42, {}, true]) {
    const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
    storage.setItem(GAME_STATE, JSON.stringify({ ...GOOD_STATE, stones }));
    assert.equal(shipped.restoreGameState(), false, `stones ${JSON.stringify(stones)} must not restore`);
  }
});

test("game-state: a __proto__ row does not pollute Object.prototype", () => {
  const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
  storage.setItem(
    GAME_STATE,
    `{"__proto__":{"polluted":"yes"},"savedAt":${Date.now()},"stones":[{"__proto__":{"polluted":"yes"},"x":0,"y":0,"team":"red"}]}`,
  );
  shipped.restoreGameState();
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

// ---------------------------------------------------------------------------
// Preferences / recent games / progression stats: plain-object/array rows only.
// ---------------------------------------------------------------------------

test("stats: a poisoned stats row is replaced by a numeric object, never concatenated", () => {
  const { storage, shipped } = freshWorld({
    [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }),
    [STATS]: JSON.stringify({ positionsAnalyzed: "5", streak: "x", lastDay: 42 }),
  });
  const stats = shipped.bumpStat("positionsAnalyzed");
  assert.equal(typeof stats.positionsAnalyzed, "number");
  assert.ok(Number.isFinite(stats.positionsAnalyzed));
  assert.ok(Number.isFinite(stats.streak));
  const saved = JSON.parse(storage.dump(STATS));
  assert.equal(typeof saved, "object");
  assert.ok(!Array.isArray(saved));
  assert.equal(typeof saved.positionsAnalyzed, "number");
});

test("stats: getStats on a non-object row returns the defaults object", () => {
  for (const raw of ['[1,2,3]', '"stats"', "42", "null", "[unclosed"]) {
    const { storage, shipped } = freshWorld();
    // Seed after load: init() itself bumps 'sessions' at startup.
    storage.setItem(STATS, raw);
    const stats = shipped.getStats();
    assert.equal(typeof stats, "object");
    assert.ok(!Array.isArray(stats), `row ${raw} must not be returned verbatim`);
    assert.equal(stats.positionsAnalyzed, 0);
    assert.equal(stats.streak, 0);
  }
});

test("recent-games: a non-array row never throws and is replaced by an array", () => {
  const { storage, shipped } = freshWorld({
    [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }),
    [RECENT]: JSON.stringify({ team1: "junk" }),
  });
  shipped.addRecentGame(
    { team1: { name: "A", score: 1 }, team2: { name: "B", score: 2 } },
    "Brier",
  );
  const saved = JSON.parse(storage.dump(RECENT));
  assert.ok(Array.isArray(saved), "the saved recent-games row must be an array");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].team1, "A");
});

// ---------------------------------------------------------------------------
// Puzzle rows: literal solved flag, cleaned stats, bounded share text.
// ---------------------------------------------------------------------------

test("puzzle: init adopts only a literal true solved flag for today", () => {
  const today = todayStr();
  for (const solved of [1, "true", {}, [true]]) {
    const { shipped } = freshWorld({
      [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }),
      [PUZZLE]: JSON.stringify({ dateStr: today, solved }),
    });
    assert.equal(shipped.state.puzzle.solved, false, `solved ${JSON.stringify(solved)} must not count`);
  }
  const { shipped: ok } = freshWorld({
    [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }),
    [PUZZLE]: JSON.stringify({ dateStr: today, solved: true }),
  });
  assert.equal(ok.state.puzzle.solved, true, "a literal true still counts (no over-refusal)");
});

test("puzzle: a malformed puzzle row never throws out of init", () => {
  const { shipped } = freshWorld({
    [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }),
    [PUZZLE]: "[unclosed",
    [PUZZLE_STATS]: "[unclosed",
  });
  assert.equal(shipped.state.puzzle.solved, false);
});

test("share: a well-formed solved puzzle renders without undefined (no over-refusal)", () => {
  const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
  storage.setItem(PUZZLE, JSON.stringify({ dateStr: todayStr(), solved: true, rating: 4, playerWpDelta: 0.12 }));
  storage.setItem(PUZZLE_STATS, JSON.stringify({ skill: 1200, streak: 3 }));
  const text = shipped.getPuzzleShareText();
  assert.ok(text.includes("🟩🟩🟩🟩⬜"), "four blocks must render");
  assert.ok(!text.includes("undefined"));
  assert.ok(text.includes("Rating: 1200"));
});

test("share: a corrupt rating is bounded and never prints undefined", () => {
  for (const rating of [999999, 42, -3, "x", null, {}, [4]]) {
    const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
    storage.setItem(PUZZLE, JSON.stringify({ dateStr: todayStr(), solved: true, rating, playerWpDelta: "junk" }));
    storage.setItem(PUZZLE_STATS, JSON.stringify({ skill: "junk", streak: "junk" }));
    const text = shipped.getPuzzleShareText();
    assert.ok(!text.includes("undefined"), `rating ${JSON.stringify(rating)} must not print undefined`);
    const blocks = (text.match(/🟩/g) || []).length;
    assert.ok(blocks <= 5, `rating ${JSON.stringify(rating)} must render at most 5 blocks, got ${blocks}`);
    assert.ok(!text.includes("NaN%"), `rating ${JSON.stringify(rating)} must not print NaN%`);
  }
});

test("share: a truthy non-true solved flag and malformed rows return null, never throw", () => {
  for (const solved of [1, "true", {}]) {
    const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
    storage.setItem(PUZZLE, JSON.stringify({ dateStr: todayStr(), solved, rating: 5, playerWpDelta: 0.1 }));
    assert.equal(shipped.getPuzzleShareText(), null, `solved ${JSON.stringify(solved)} must not share`);
  }
  const { storage, shipped } = freshWorld({ [FIRST_VISIT]: JSON.stringify({ ts: Date.now() }) });
  storage.setItem(PUZZLE, "[unclosed");
  assert.equal(shipped.getPuzzleShareText(), null);
  storage.setItem(PUZZLE, "[1,2,3]");
  assert.equal(shipped.getPuzzleShareText(), null);
});
