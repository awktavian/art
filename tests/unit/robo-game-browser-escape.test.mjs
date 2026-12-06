/**
 * Robo-skip game-browser HTML injection — team names fetched from the
 * CurlingIO API (or served from the localStorage event cache) were
 * interpolated into innerHTML without escaping.
 *
 * Data flow: apiFetch -> fetchEvent -> extractGames() builds
 * `team.name` from `team.short_name || team.name` of the remote
 * payload -> loadTournamentGames() / showGameDetail() /
 * renderEndSummary() in main.js render that name (and the scores)
 * into innerHTML template strings, including inside an aria-label
 * attribute. A team name carrying markup (e.g.
 * `<img src=x onerror=alert(1)>` or `" onclick="alert(2)`) executed
 * as HTML in the visitor's page. The same fields are persisted by
 * cacheSet(), so a poisoned cache row served it back the same way.
 *
 * Every untrusted interpolation in these renderers now passes
 * through escapeHtml(). Well-formed names and numeric scores render
 * unchanged (no over-refusal), pinned below.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// --- vm world for robo-skip/main.js (plain script, attaches to window) ---
function makeCtx2d() {
  const p = new Proxy(
    {},
    {
      get: (t, k) => {
        if (k === "canvas") return {};
        return () => p;
      },
      set: () => true,
    },
  );
  return p;
}

function makeEl(id) {
  return {
    id,
    innerHTML: "",
    textContent: "",
    value: "",
    width: 800,
    height: 600,
    style: {},
    dataset: {},
    classList: {
      add() {},
      remove() {},
      toggle: () => false,
      contains: () => false,
    },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    appendChild() {},
    remove() {},
    click() {},
    focus() {},
    querySelector: () => makeEl("qs"),
    querySelectorAll: () => [],
    getContext: () => makeCtx2d(),
    getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }),
    getTotalLength: () => 0,
    offsetWidth: 800,
    offsetHeight: 600,
    clientWidth: 800,
    clientHeight: 600,
    scrollWidth: 0,
    scrollHeight: 0,
    scrollTop: 0,
    disabled: false,
    checked: false,
    parentElement: null,
    children: [],
    firstChild: null,
  };
}

function makeWorld() {
  const elements = new Map();
  const documentStub = {
    getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    },
    createElement: (tag) => makeEl(tag),
    querySelector: (s) => makeEl("qs:" + s),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    body: makeEl("body"),
    head: makeEl("head"),
    documentElement: makeEl("html"),
  };
  const store = new Map();
  const localStorageStub = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const windowStub = {
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    location: { hash: "", href: "", origin: "http://localhost" },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };
  const context = vm.createContext({
    window: windowStub,
    document: documentStub,
    localStorage: localStorageStub,
    navigator: {
      hardwareConcurrency: 4,
      userAgent: "node",
      clipboard: { writeText: async () => {} },
    },
    console: { log() {}, warn() {}, error() {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ fontFamily: "sans-serif" }),
    history: { replaceState() {}, pushState() {} },
    URL,
    URLSearchParams,
    fetch: async () => {
      throw new Error("offline");
    },
    performance: { now: () => 0 },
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
    Promise,
    Symbol,
    RegExp,
    Error,
    isNaN,
    parseInt,
    parseFloat,
    encodeURIComponent,
    decodeURIComponent,
  });
  context.globalThis = context;
  context.self = context;
  vm.runInContext(readFileSync(resolve(REPO, "robo-skip/engine.js"), "utf8"), context, {
    filename: "engine.js",
  });
  vm.runInContext(readFileSync(resolve(REPO, "robo-skip/data.js"), "utf8"), context, {
    filename: "data.js",
  });
  vm.runInContext(
    readFileSync(resolve(REPO, "robo-skip/main.js"), "utf8") +
      "\n;globalThis.__shipped = { loadTournamentGames, showGameDetail, gameBrowser };",
    context,
    { filename: "main.js" },
  );
  return { elements, windowStub, ...context.__shipped };
}

const HTML_NAME = "<img src=x onerror=alert(1)>";
const ATTR_NAME = 'B" onclick="alert(2)';

function hostileGame() {
  return {
    id: 1,
    name: "Game",
    numberOfEnds: 10,
    team1: {
      id: 1,
      name: HTML_NAME,
      score: 5,
      endScores: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      firstHammer: true,
      result: "won",
    },
    team2: {
      id: 2,
      name: ATTR_NAME,
      score: 3,
      endScores: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      firstHammer: false,
      result: "lost",
    },
  };
}

function assertNoRawInjection(html, where) {
  assert.ok(!html.includes("<img"), `${where}: raw <img tag reached innerHTML: ${html.slice(0, 160)}`);
  assert.ok(!html.includes('onclick="alert'), `${where}: attribute breakout reached innerHTML`);
  assert.ok(html.includes("&lt;img"), `${where}: hostile name must be HTML-escaped`);
}

test("game cards: hostile team names are escaped, scores render unchanged", async () => {
  const { elements, windowStub, loadTournamentGames } = makeWorld();
  windowStub.RoboSkipData = {
    browseTournament: async () => ({ games: [hostileGame()] }),
  };
  await loadTournamentGames({ name: "T", subdomain: "test", id: 1 });
  const html = elements.get("game-cards").innerHTML;
  assertNoRawInjection(html, "game cards");
  assert.ok(html.includes("5 - 3"), `numeric scores must still render as-is: ${html.slice(0, 160)}`);
});

test("game detail: hostile team names are escaped in header, linescore, WP chart and end summary", async () => {
  const { elements, windowStub, showGameDetail, gameBrowser } = makeWorld();
  // Keep the real reconstruction from data.js, stub only the network leg.
  windowStub.RoboSkipData = {
    browseTournament: async () => ({ games: [hostileGame()] }),
    reconstructHammerProgression: windowStub.RoboSkipData.reconstructHammerProgression,
  };
  gameBrowser.currentGames = [hostileGame()];
  showGameDetail(gameBrowser.currentGames[0]);
  assertNoRawInjection(elements.get("game-detail-header").innerHTML, "detail header");
  assertNoRawInjection(elements.get("game-linescore").innerHTML, "linescore");
  assertNoRawInjection(elements.get("game-wp-chart").innerHTML, "WP chart");
  assertNoRawInjection(elements.get("end-summary").innerHTML, "end summary");
});

test("string scores from the payload are escaped, not adopted as HTML", async () => {
  const { elements, windowStub, showGameDetail, gameBrowser } = makeWorld();
  windowStub.RoboSkipData = {
    browseTournament: async () => ({ games: [hostileGame()] }),
    reconstructHammerProgression: windowStub.RoboSkipData.reconstructHammerProgression,
  };
  const game = hostileGame();
  game.team1.score = "<svg onload=alert(3)>";
  gameBrowser.currentGames = [game];
  showGameDetail(game);
  const header = elements.get("game-detail-header").innerHTML;
  assert.ok(!header.includes("<svg"), `string score reached innerHTML raw: ${header.slice(0, 160)}`);
  assert.ok(header.includes("&lt;svg"), "string score must be HTML-escaped");
});

test("well-formed names render unchanged (no over-refusal)", async () => {
  const { elements, windowStub, loadTournamentGames } = makeWorld();
  windowStub.RoboSkipData = {
    browseTournament: async () => ({
      games: [
        {
          ...hostileGame(),
          team1: { ...hostileGame().team1, name: "Team Canada" },
          team2: { ...hostileGame().team2, name: "Café O'Neil" },
        },
      ],
    }),
  };
  await loadTournamentGames({ name: "T", subdomain: "test", id: 1 });
  const html = elements.get("game-cards").innerHTML;
  assert.ok(html.includes("Team Canada"), `plain name must render verbatim: ${html.slice(0, 160)}`);
  assert.ok(html.includes("Café O&#39;Neil"), `apostrophe name must be escaped, not dropped: ${html.slice(0, 160)}`);
});
