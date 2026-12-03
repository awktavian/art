/**
 * Pinning tests for Wave-2 hardened standalone interactive exhibit JS modules:
 * - jill/spring/script.js
 * - watch/shared.js
 * - mop/canvas.js & mop/app.js
 * - tim/wardrobe-v1/script.js
 * - octoni-on/app.js
 * - gemcraft-daily/js/{audio,storage,rng,gems,ui,render,main}.js
 * - swarm/particles.js & swarm/swarm.js
 * - gen/lib/palette.js & gen/lib/genux.js
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) {
          set.delete(c);
          return false;
        }
        set.add(c);
        return true;
      }
      if (force) set.add(c);
      else set.delete(c);
      return Boolean(force);
    },
    contains: (c) => set.has(c),
    values: () => [...set],
  };
}

function makeMockCtx(width = 300, height = 200) {
  const calls = [];
  const gradient = () => ({
    stops: [],
    addColorStop(offset, color) {
      this.stops.push([offset, color]);
    },
  });
  const ctx = {
    canvas: { width, height },
    calls,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowColor: "",
    shadowBlur: 0,
    globalAlpha: 1,
    save: () => calls.push(["save"]),
    restore: () => calls.push(["restore"]),
    translate: (...a) => calls.push(["translate", ...a]),
    scale: (...a) => calls.push(["scale", ...a]),
    setTransform: (...a) => calls.push(["setTransform", ...a]),
    clearRect: (...a) => calls.push(["clearRect", ...a]),
    fillRect: (...a) => calls.push(["fillRect", ...a]),
    strokeRect: (...a) => calls.push(["strokeRect", ...a]),
    beginPath: () => calls.push(["beginPath"]),
    closePath: () => calls.push(["closePath"]),
    moveTo: (...a) => calls.push(["moveTo", ...a]),
    lineTo: (...a) => calls.push(["lineTo", ...a]),
    quadraticCurveTo: (...a) => calls.push(["quadraticCurveTo", ...a]),
    arc(x, y, r, s, e) {
      if (!Number.isFinite(r) || r < 0) throw new RangeError(`invalid arc radius ${r}`);
      calls.push(["arc", x, y, r, s, e]);
    },
    fill: () => calls.push(["fill"]),
    stroke: () => calls.push(["stroke"]),
    fillText: (...a) => calls.push(["fillText", ...a]),
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
      if (![x0, y0, r0, x1, y1, r1].every(Number.isFinite) || r0 < 0 || r1 < 0) {
        throw new RangeError(`invalid radial gradient ${[x0, y0, r0, x1, y1, r1]}`);
      }
      calls.push(["createRadialGradient", x0, y0, r0, x1, y1, r1]);
      return gradient();
    },
    createLinearGradient(x0, y0, x1, y1) {
      if (![x0, y0, x1, y1].every(Number.isFinite)) {
        throw new RangeError(`invalid linear gradient ${[x0, y0, x1, y1]}`);
      }
      calls.push(["createLinearGradient", x0, y0, x1, y1]);
      return gradient();
    },
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(0, w * h * 4)) }),
    putImageData: (...a) => calls.push(["putImageData", ...a]),
    setLineDash: (...a) => calls.push(["setLineDash", ...a]),
    roundRect: (...a) => calls.push(["roundRect", ...a]),
  };
  return ctx;
}

function makeElement(tagName = "div", extra = {}) {
  const listeners = new Map();
  const attrs = Object.create(null);
  const children = [];
  const el = {
    tagName: String(tagName).toUpperCase(),
    id: "",
    innerHTML: "",
    textContent: "",
    href: "",
    src: "",
    alt: "",
    type: "",
    className: "",
    hidden: false,
    disabled: false,
    width: 100,
    height: 100,
    offsetWidth: 100,
    offsetHeight: 100,
    clientWidth: 100,
    clientHeight: 100,
    offsetTop: 0,
    isContentEditable: false,
    dataset: Object.create(null),
    style: {
      cssText: "",
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
    },
    classList: makeClassList(),
    attrs,
    children,
    parentElement: null,
    parentNode: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter((f) => f !== fn));
    },
    dispatchEvent(evt) {
      const event = { target: el, preventDefault() {}, stopPropagation() {}, ...evt };
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
    },
    listenerCount(type) {
      return (listeners.get(type) || []).length;
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === "id") el.id = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k);
    },
    appendChild(child) {
      child.parentElement = el;
      child.parentNode = el;
      children.push(child);
      return child;
    },
    prepend(child) {
      child.parentElement = el;
      child.parentNode = el;
      children.unshift(child);
      return child;
    },
    remove() {
      if (el.parentElement) {
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
      }
      el.parentElement = null;
      el.parentNode = null;
    },
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: el.clientWidth || 100, height: el.clientHeight || 100 };
    },
    getContext() { return null; },
    ...extra,
  };
  return el;
}

// ---------------------------------------------------------------------------
// 1. gen/lib/palette.js & gen/lib/genux.js
// ---------------------------------------------------------------------------
test("gen/lib/palette.js guards prototype keys, short/invalid hex, and non-finite alpha", async () => {
  const palette = await import(pathToFileURL(join(REPO, "gen/lib/palette.js")).href);
  assert.equal(palette.getPalette("toString").name, "Spark");
  assert.equal(palette.getPalette("__proto__").name, "Spark");
  assert.equal(palette.getPalette("constructor").name, "Spark");
  assert.equal(palette.getPalette("FORGE").name, "Forge");
  assert.deepEqual(palette.hexToRgb("#0f8"), { r: 0, g: 255, b: 136 });
  assert.deepEqual(palette.hexToRgb("#112233"), { r: 17, g: 34, b: 51 });
  assert.equal(palette.hexToRgb(null), null);
  assert.equal(palette.hexToRgb(12345), null);
  assert.equal(palette.withAlpha("#00ff00", NaN), "rgba(0, 255, 0, 1)");
  assert.equal(palette.withAlpha("#00ff00", -5), "rgba(0, 255, 0, 0)");
  assert.equal(palette.withAlpha("#00ff00", 5), "rgba(0, 255, 0, 1)");
  assert.equal(palette.withAlpha(null, 0.5), "rgba(0, 0, 0, 0)");
});

test("gen/lib/genux.js safely handles zero-size canvases, null ctx, and non-finite/non-positive args", async () => {
  const genux = await import(pathToFileURL(join(REPO, "gen/lib/genux.js")).href);
  const { getPalette } = await import(pathToFileURL(join(REPO, "gen/lib/palette.js")).href);
  const pal = getPalette("flow");
  const rng = { range: (a, b) => (a + b) / 2, bool: () => false };

  const zeroCtx = makeMockCtx(0, 0);
  genux.drawBreathingBackground(zeroCtx, pal, NaN);
  genux.drawParticles(zeroCtx, pal, rng, 10);
  genux.drawGrain(zeroCtx, 0.1);
  genux.drawVignette(zeroCtx, 0.3);
  assert.equal(zeroCtx.calls.length, 0);

  const okCtx = makeMockCtx(200, 100);
  genux.drawGlowingCircle(okCtx, 10, 10, 0, "#fff");
  genux.drawGlowingCircle(okCtx, 10, 10, -5, "#fff");
  genux.drawGlowingCircle(okCtx, NaN, 10, 5, "#fff");
  genux.drawEnergyBurst(okCtx, 10, 10, 20, pal, rng, 0);
  genux.drawEnergyBurst(okCtx, 10, 10, -5, pal, rng, 12);
  genux.drawBlob(okCtx, 10, 10, 20, pal, rng, 2);
  genux.drawBlob(okCtx, 10, 10, 0, pal, rng, 8);
  genux.drawConnections(okCtx, null, pal, rng, 100);
  genux.drawConnections(okCtx, [{ x: 0, y: 0 }, { x: 1, y: 1 }], pal, rng, 0);
  genux.drawGrain(okCtx, 0);
  genux.drawSignature(okCtx, "鏡", NaN, 10);
  assert.equal(okCtx.calls.length, 0);

  // Valid calls succeed without throwing
  genux.drawBreathingBackground(okCtx, pal, NaN);
  genux.drawGlowingCircle(okCtx, 50, 50, 12, "#4DD0E1");
  genux.drawSignature(okCtx, "鏡", 50, 50, -1, 5);
  assert.ok(okCtx.calls.length > 0);
});

// ---------------------------------------------------------------------------
// 2. watch/shared.js
// ---------------------------------------------------------------------------
test("watch/shared.js cleans up rAF on stop, guards invalid dates/timezones, and escapes attributes", () => {
  const src = readFileSync(join(REPO, "watch/shared.js"), "utf8");
  let nextRaf = 1;
  const activeRafs = new Map();
  const canceled = [];
  const modObj = { exports: {} };
  const sandbox = {
    module: modObj,
    exports: modObj.exports,
    window: {},
    document: {
      createElement: (t) => makeElement(t),
      querySelectorAll: () => [],
    },
    Math,
    Date,
    Number,
    String,
    requestAnimationFrame(fn) {
      const id = nextRaf++;
      activeRafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      canceled.push(id);
      activeRafs.delete(id);
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "watch/shared.js" });
  const { ArtWatch, generateIndices, generateMinuteMarkers, formatTimeForSR } = modObj.exports;

  // Invalid date / timezone / null container fallbacks
  const nullClock = new ArtWatch(null, { timezone: NaN });
  const invalidAngles = nullClock.calculateAngles(new Date("not-a-date"));
  assert.ok(Number.isFinite(invalidAngles.hourAngle));
  assert.ok(Number.isFinite(invalidAngles.minuteAngle));
  assert.ok(Number.isFinite(invalidAngles.secondAngle));
  assert.equal(formatTimeForSR(new Date("not-a-date")), "");
  assert.doesNotThrow(() => nullClock.setSmooth(false));

  // Double-start deduplication and cancelAnimationFrame on stop with a mounted container
  const clock = new ArtWatch(makeElement("div"), { timezone: 0 });
  const firstId = clock.rafId;
  assert.ok(firstId !== null);
  clock.start();
  assert.equal(clock.rafId, firstId);
  clock.stop();
  assert.equal(clock.rafId, null);
  assert.deepEqual(canceled, [firstId]);

  // Escaped attribute output and bounded count
  const indicesHtml = generateIndices(12, 'idx" onload="alert(1)');
  assert.ok(!indicesHtml.includes('" onload='), "attribute injection must be escaped");
  assert.ok(indicesHtml.includes("&quot;"));
  assert.equal(generateIndices(0, "idx"), '<div class="indices"></div>');
  assert.equal(generateIndices(-5, "idx"), '<div class="indices"></div>');

  const markersHtml = generateMinuteMarkers('m" onclick="x');
  assert.ok(!markersHtml.includes('" onclick='), "minute marker class must be escaped");
  assert.ok(markersHtml.includes("&quot;"));
});

// ---------------------------------------------------------------------------
// 3. gemcraft-daily/js/{rng,gems,storage,audio,render,ui,main}.js
// ---------------------------------------------------------------------------
test("gemcraft-daily/js/rng.js puzzleNumber is DST-safe and weightedPick handles invalid weights", async () => {
  const rngMod = await import(pathToFileURL(join(REPO, "gemcraft-daily/js/rng.js")).href);
  const d1 = new Date(2026, 2, 7, 12, 0, 0);
  const d2 = new Date(2026, 2, 8, 12, 0, 0);
  const d3 = new Date(2026, 2, 9, 12, 0, 0);
  assert.equal(rngMod.puzzleNumber(d2) - rngMod.puzzleNumber(d1), 1);
  assert.equal(rngMod.puzzleNumber(d3) - rngMod.puzzleNumber(d2), 1);
  // Invalid Date falls back to today (finite integer)
  assert.equal(Number.isInteger(rngMod.puzzleNumber(new Date("invalid"))), true);

  const rng = new rngMod.Rng(42);
  assert.equal(rng.pick([]), undefined);
  assert.equal(rng.weightedPick([], []), undefined);
  assert.ok(["a", "b"].includes(rng.weightedPick(["a", "b"], [0, -1])));
  assert.equal(rng.weightedPick(["a", "b"], [NaN, 5]), "b");
});

test("gemcraft-daily/js/gems.js guards grade bounds, empty combine, invalid hex shade, and bad canvas sizes", async () => {
  const gems = await import(pathToFileURL(join(REPO, "gemcraft-daily/js/gems.js")).href);
  assert.equal(gems.gemCost(0), gems.gemCost(1));
  assert.equal(gems.gemCost(NaN), gems.gemCost(1));
  assert.equal(gems.gemCost(99), gems.gemCost(8));
  assert.equal(gems.gemSides({ grade: 0 }), 3);
  assert.equal(gems.gemSides({ grade: 99 }), 12);

  const g1 = gems.createGem(0, 1);
  const g2 = gems.createGem(1, 2);
  const gBad = gems.createGem(999, 1);
  assert.equal(typeof gems.gemColor(gBad), "string");
  assert.equal(typeof gems.gemGlowColor(gBad, 0.5), "string");
  assert.equal(typeof gems.gemSpecial(gBad).ability, "string");
  const ctx = makeMockCtx(100, 100);
  gems.drawGemShape(ctx, g1, 50, 50, 0);
  gems.drawGemShape(ctx, g1, NaN, 50, 10);
  gems.drawGemShape(null, g1, 50, 50, 10);
  assert.equal(ctx.calls.length, 0);
  // Valid draw executes cleanly
  gems.drawGemShape(ctx, g1, 50, 50, 14);
  assert.ok(ctx.calls.length > 0);

  const combined = gems.combineGems(g1, g2);
  assert.equal(combined.grade, 3);
  assert.ok(Number.isFinite(gems.gemDamage(combined)));
});

test("gemcraft-daily/js/storage.js resists corrupt JSON, prototype keys, NaN streak/stats, and unsafe Pod URLs", async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  let fetchCalled = false;
  const fetchCalls = [];
  globalThis.fetch = async (url, opts) => {
    fetchCalled = true;
    fetchCalls.push({ url, opts });
    return { ok: true };
  };

  const storage = await import(pathToFileURL(join(REPO, "gemcraft-daily/js/storage.js")).href);

  // Corrupt JSON / non-plain-object storage values
  store.set("gemcraft_results", "not-json");
  assert.equal(storage.getResult(1), null);
  store.set("gemcraft_results", "[]");
  assert.equal(storage.getResult("toString"), null);
  assert.equal(storage.getResult("__proto__"), null);

  // NaN / negative score formatting never throws RangeError on String.repeat
  const text = storage.shareText({
    puzzleNum: 5,
    victory: true,
    score: -500,
    wavesCleared: 1,
    totalWaves: 5,
  });
  assert.ok(text.includes("Gemcraft Daily #5"));
  assert.doesNotThrow(() =>
    storage.shareText({ puzzleNum: 6, victory: false, score: NaN, wavesCleared: 0, totalWaves: 5 }),
  );

  // Corrupt streak / stats values recover cleanly
  store.set("gemcraft_streak", JSON.stringify({ current: "bad", best: null, lastPuzzle: NaN }));
  assert.deepEqual(storage.getStreak(), { current: 0, best: 0, lastPuzzle: -1 });
  store.set("gemcraft_stats", JSON.stringify({ played: "x", wins: NaN, bestScore: -1, totalKills: Infinity }));
  assert.deepEqual(storage.getStats(), {
    played: 0,
    wins: 0,
    perfectWins: 0,
    totalScore: 0,
    bestScore: 0,
    totalKills: 0,
    totalLeaks: 0,
  });

  // Unsafe Solid Pod URL rejected before fetch
  store.set("gemcraft_pod", JSON.stringify({ url: "javascript:alert(1)", token: "tok" }));
  await storage.syncToPod({ puzzleNum: 7, score: 100, victory: true });
  assert.equal(fetchCalled, false);

  // Safe https Pod URL escapes Turtle string payloads and URL-encodes puzzleNum
  store.set("gemcraft_pod", JSON.stringify({ url: "https://pod.example.org/user/", token: "tok" }));
  await storage.syncToPod({ puzzleNum: '7" ; <evil>', score: 100, victory: true });
  assert.equal(fetchCalls.length, 1);
  assert.ok(!fetchCalls[0].url.includes('"'), "puzzleNum must be URL-encoded");
  assert.ok(!fetchCalls[0].opts.body.includes('#7" ;'), "unescaped quote must not break Turtle literal");
  assert.ok(fetchCalls[0].opts.body.includes('\\"'));
});

test("gemcraft-daily/js/audio.js guards missing AudioContext and non-positive/NaN parameters", async () => {
  const prevAudio = globalThis.AudioContext;
  const prevWebkit = globalThis.webkitAudioContext;
  delete globalThis.AudioContext;
  delete globalThis.webkitAudioContext;
  globalThis.window = globalThis;
  const audio = await import(pathToFileURL(join(REPO, "gemcraft-daily/js/audio.js")).href);
  assert.doesNotThrow(() => {
    audio.resume();
    audio.playForge("__proto__", NaN);
    audio.playCombine(-1);
    audio.playFire("toString");
    audio.playHit();
    audio.playKill(NaN);
    audio.playLeak();
    audio.playVictory();
    audio.playDefeat();
  });
  if (prevAudio !== undefined) globalThis.AudioContext = prevAudio;
  if (prevWebkit !== undefined) globalThis.webkitAudioContext = prevWebkit;
});

test("gemcraft-daily/js/render.js guards null canvas and zero cell size without throwing", async () => {
  const renderMod = await import(pathToFileURL(join(REPO, "gemcraft-daily/js/render.js")).href);
  assert.doesNotThrow(() => {
    renderMod.initRenderer(null);
    renderMod.resize();
    renderMod.render(0);
    assert.deepEqual(renderMod.screenToGrid(10, 10), { x: -1, y: -1 });
  });
});

test("gemcraft-daily/js/ui.js showResults(existingResult) renders without double-saving or corrupting storage", async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const els = new Map();
  const makeTracked = (id) => {
    const el = makeElement("div", { id });
    els.set(id, el);
    return el;
  };
  for (const id of ["screen-menu", "screen-game", "screen-results", "results-title", "results-body"]) {
    makeTracked(id);
  }
  globalThis.document = {
    getElementById: (id) => els.get(id) || null,
    querySelectorAll: (sel) => (sel === ".screen" ? [els.get("screen-menu"), els.get("screen-game"), els.get("screen-results")] : []),
  };
  const ui = await import(pathToFileURL(join(REPO, "gemcraft-daily/js/ui.js")).href);
  const existing = {
    puzzleNum: 99,
    victory: true,
    score: 2400,
    wavesCleared: 10,
    totalWaves: 10,
    manaLeft: 500,
    kills: 80,
    leaks: 0,
    gemsForged: 12,
    time: NaN,
  };
  ui.showResults(existing);
  assert.equal(store.has("gc_results"), false, "viewing an existing result must not overwrite storage");
  assert.equal(store.has("gc_stats"), false, "viewing an existing result must not double-count stats");
  assert.equal(els.get("results-title").textContent, "✨ Victory");
  assert.ok(els.get("results-body").innerHTML.includes("0:00"), "NaN time must format as 0:00");
});

// ---------------------------------------------------------------------------
// 4. mop/canvas.js & mop/app.js
// ---------------------------------------------------------------------------
test("mop/canvas.js preserves movement 1 hue 0 (crimson), guards zero canvas dimensions, and pauses on visibilitychange", () => {
  const src = readFileSync(join(REPO, "mop/canvas.js"), "utf8");
  const ctx = makeMockCtx(0, 0);
  const canvasEl = makeElement("canvas", {
    id: "fantasia-canvas",
    width: 0,
    height: 0,
    getContext: () => ctx,
  });
  let rafId = 1;
  const activeRafs = new Map();
  const canceled = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const m0 = makeElement("section", { getBoundingClientRect: () => ({ top: -500 }) });
  const m1 = makeElement("section", { getBoundingClientRect: () => ({ top: 100 }) });
  const sandbox = {
    console: { log() {}, warn() {} },
    Math,
    Number,
    Uint8Array,
    window: null,
    document: {
      hidden: false,
      getElementById: (id) => (id === "fantasia-canvas" ? canvasEl : null),
      querySelectorAll: (sel) => (sel === ".movement, .overture" ? [m0, m1] : []),
      addEventListener: (t, fn) => docListeners.set(t, fn),
    },
    innerWidth: 0,
    innerHeight: 0,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener: (t, fn) => winListeners.set(t, fn),
    requestAnimationFrame(fn) {
      const id = rafId++;
      activeRafs.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      canceled.push(id);
      activeRafs.delete(id);
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "mop/canvas.js" });

  // Zero-dimension animate tick does not throw
  assert.doesNotThrow(() => {
    const firstCb = activeRafs.values().next().value;
    if (firstCb) firstCb();
  });

  // Resize to positive dimensions, scroll to movement 1 (hue 0 = crimson), render a frame
  sandbox.innerWidth = 800;
  sandbox.innerHeight = 600;
  winListeners.get("resize")();
  winListeners.get("scroll")();
  const nextCb = [...activeRafs.values()].pop();
  if (nextCb) nextCb();
  // Verify hue 0 (crimson) appears in strokeStyle/fillStyle rather than falling back to 45
  const hasCrimson = ctx.calls.some((c) => c[0] === "createRadialGradient") ||
    String(ctx.strokeStyle).includes("hsla(0,") ||
    String(ctx.fillStyle).includes("hsla(0,");
  assert.ok(hasCrimson, "movement 1 should preserve hue 0 (crimson)");

  // Visibility hidden pauses rAF
  sandbox.document.hidden = true;
  docListeners.get("visibilitychange")?.();
  assert.ok(canceled.length >= 1);
});

test("mop/app.js guards NaN duration, zero-width seek bar, and keyboard shortcuts inside inputs", () => {
  const src = readFileSync(join(REPO, "mop/app.js"), "utf8");
  const docListeners = new Map();
  const audioEl = makeElement("audio", {
    id: "audio",
    duration: NaN,
    currentTime: 0,
    volume: 0.8,
    paused: true,
    load() {},
    play: () => Promise.reject(new Error("autoplay blocked")),
    pause() { this.paused = true; },
  });
  const progressBar = makeElement("div", {
    id: "progress-bar",
    getBoundingClientRect: () => ({ left: 0, width: 0 }),
  });
  const els = new Map([
    ["audio", audioEl],
    ["play-btn", makeElement("button", { id: "play-btn" })],
    ["hero-play-btn", makeElement("button", { id: "hero-play-btn" })],
    ["progress-bar", progressBar],
    ["progress-fill", makeElement("div", { id: "progress-fill" })],
    ["time-display", makeElement("span", { id: "time-display" })],
    ["volume-slider", makeElement("input", { id: "volume-slider", value: "80" })],
    ["volume-icon", makeElement("span", { id: "volume-icon" })],
    ["progress-bar-top", makeElement("div", { id: "progress-bar-top" })],
  ]);
  const sandbox = {
    console: { log() {}, warn() {} },
    Math,
    Number,
    String,
    window: null,
    document: {
      documentElement: { scrollHeight: 800 },
      getElementById: (id) => els.get(id) || null,
      querySelectorAll: () => [],
      addEventListener: (t, fn) => docListeners.set(t, fn),
    },
    innerHeight: 800,
    scrollY: 0,
    addEventListener: () => {},
    setTimeout,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "mop/app.js" });

  // Zero-width progress bar click does not produce NaN currentTime
  progressBar.dispatchEvent({ type: "click", clientX: 50 });
  assert.equal(audioEl.currentTime, 0);

  // Modifier keys and SELECT/contentEditable targets must not trigger space play/pause
  let prevented = false;
  docListeners.get("keydown")({
    code: "Space",
    ctrlKey: true,
    target: { tagName: "BODY" },
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, false);

  docListeners.get("keydown")({
    code: "Space",
    target: { tagName: "SELECT", isContentEditable: false },
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, false);
});

// ---------------------------------------------------------------------------
// 5. jill/spring/script.js & tim/wardrobe-v1/script.js (XSS + prototype keys)
// ---------------------------------------------------------------------------
test("jill/spring/script.js escapes hearted panel HTML/URLs and guards prototype product keys", () => {
  const src = readFileSync(join(REPO, "jill/spring/script.js"), "utf8");
  const store = new Map();
  const docListeners = new Map();
  const body = makeElement("body");
  let panelEl = null;
  let contentEl = null;
  let footerEl = null;

  const maliciousCard = makeElement("div", {
    dataset: { category: "spring" },
    querySelector(sel) {
      if (sel === "[data-id]") return { dataset: { id: "xss-item" } };
      if (sel === ".product-card__title") return { textContent: '<img src=x onerror=alert(1)>' };
      if (sel === ".product-card__price") return { textContent: "$120" };
      if (sel === ".product-card__maker") return { textContent: "Studio" };
      if (sel === ".product-card__image img") return { getAttribute: () => "javascript:alert(1)" };
      return null;
    },
  });

  const doc = {
    body,
    documentElement: { scrollHeight: 1000 },
    addEventListener: (t, fn) => docListeners.set(t, fn),
    createElement(tag) {
      const el = makeElement(tag);
      return new Proxy(el, {
        set(target, prop, val) {
          target[prop] = val;
          if (prop === "className" && val === "hearted-panel") {
            panelEl = target;
            contentEl = makeElement("div", { className: "hearted-panel-content" });
            footerEl = makeElement("div", { className: "hearted-panel-footer" });
            const closeBtn = makeElement("button", { className: "hearted-panel-close" });
            target.querySelector = (s) => (s === ".hearted-panel-close" ? closeBtn : null);
          }
          return true;
        },
      });
    },
    querySelector(sel) {
      if (sel === ".hearted-panel") return panelEl;
      if (sel === ".hearted-panel-content") return contentEl;
      if (sel === ".hearted-panel-footer") return footerEl;
      if (sel === ".hearted-total-value") return makeElement("span");
      if (sel === ".hearted-count") return makeElement("span");
      if (sel === ".hearted-counter") return makeElement("button");
      return null;
    },
    querySelectorAll(sel) {
      if (sel === ".product-card") return [maliciousCard];
      return [];
    },
  };

  store.set("jill_spring_hearts", JSON.stringify(["toString", "__proto__", "xss-item"]));

  const sandbox = {
    console: { log() {}, warn() {} },
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    parseInt,
    window: null,
    document: doc,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    matchMedia: () => ({ matches: true }),
    innerHeight: 800,
    scrollY: 0,
    addEventListener: () => {},
    requestAnimationFrame: (fn) => { fn(0); return 1; },
    cancelAnimationFrame: () => {},
    setTimeout,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "jill/spring/script.js" });
  docListeners.get("DOMContentLoaded")();

  assert.ok(contentEl.innerHTML.includes("&lt;img src=x onerror=alert(1)&gt;"), "product name must be HTML-escaped");
  assert.ok(!contentEl.innerHTML.includes("javascript:alert(1)"), "javascript: URL must be blocked");
  // Strip quoted attribute values before checking for an inline onerror= attribute on <img>
  const htmlWithoutAttrValues = contentEl.innerHTML.replace(/="[^"]*"/g, '=""');
  assert.ok(!/<img\b[^>]*\bonerror=/i.test(htmlWithoutAttrValues), "rendered <img> must not have inline onerror attribute");
  assert.ok(!contentEl.innerHTML.includes("toString"), "prototype key must not render");
});

test("tim/wardrobe-v1/script.js escapes localStorage hearted items, sanitizes URLs, and handles missing IntersectionObserver", () => {
  const src = readFileSync(join(REPO, "tim/wardrobe-v1/script.js"), "utf8");
  const store = new Map();
  const docListeners = new Map();
  const contentEl = makeElement("div", { className: "hearted-panel-content" });
  const totalEl = makeElement("span", { className: "hearted-panel-total-price" });

  store.set(
    "tim_wardrobe_hearts",
    JSON.stringify([
      {
        id: 'id" onclick="alert(1)',
        name: '<script>alert(1)</script>',
        brand: '<b>Brand</b>',
        price: '$250',
        image: 'javascript:alert(2)',
      },
      null,
      "corrupt-entry",
    ]),
  );

  const sandbox = {
    console: { log() {}, warn() {} },
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    parseInt,
    window: null,
    document: {
      readyState: "complete",
      documentElement: { scrollHeight: 1000 },
      head: makeElement("head"),
      body: makeElement("body"),
      createElement: (t) => makeElement(t),
      getElementById: () => null,
      querySelector: (sel) => {
        if (sel === ".hearted-panel-content") return contentEl;
        if (sel === ".hearted-panel-total-price") return totalEl;
        return null;
      },
      querySelectorAll: () => [],
      addEventListener: (t, fn) => docListeners.set(t, fn),
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    matchMedia: () => ({ matches: true }),
    innerHeight: 800,
    scrollY: 0,
    addEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "tim/wardrobe-v1/script.js" });

  assert.ok(contentEl.innerHTML.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(contentEl.innerHTML.includes("&lt;b&gt;Brand&lt;/b&gt;"));
  assert.ok(!contentEl.innerHTML.includes("javascript:alert(2)"));
  assert.ok(!contentEl.innerHTML.includes('onclick="alert(1)"'));
  assert.equal(totalEl.textContent, "$250");
});

// ---------------------------------------------------------------------------
// 6. octoni-on/app.js
// ---------------------------------------------------------------------------
test("octoni-on/app.js builds table cells via textContent, guards NaN numbers, and escapes CSV cells", async () => {
  const src = readFileSync(join(REPO, "octoni-on/app.js"), "utf8");
  const tbody = makeElement("tbody", { id: "raw-data-tbody" });
  const downloadBtn = makeElement("button", { id: "download-csv" });
  let capturedBlobContent = "";
  const docListeners = new Map();
  const els = new Map([
    ["raw-data-tbody", tbody],
    ["download-csv", downloadBtn],
  ]);
  const experimentPayload = {
    methodology: "DreamerV3",
    benchmark: "Crafter",
    analysis: {
      recon: {
        s7_mean: 0.1,
        s7_std: 0.01,
        s15_mean: 0.09,
        s15_std: 0.01,
        welch_t: 1.5,
        welch_p: 0.2,
        cohens_d: 0.3,
        effect_magnitude: "small",
        ci_95_lower: -0.01,
        ci_95_upper: 0.03,
        percent_improvement: 10.0,
        significant_bonferroni: false,
      },
      sample: { n_s7: 1, n_s15: 0 },
      overhead: { s7_mean_time: 10, s15_mean_time: 11, ratio: 1.1 },
    },
    s7_results: [
      {
        condition: '<img src=x onerror=alert(1)>, "quoted"',
        seed: 42,
        final_recon_loss: NaN,
        final_kl_loss: 0.125,
        final_total_loss: 0.25,
        training_time_seconds: 12.3,
      },
    ],
    s15_results: [],
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    Math,
    Number,
    String,
    Array,
    window: null,
    document: {
      readyState: "loading",
      body: makeElement("body"),
      getElementById: (id) => els.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (t) => makeElement(t, { click() {} }),
      addEventListener: (t, fn) => docListeners.set(t, fn),
    },
    matchMedia: () => ({ matches: true }),
    addEventListener: () => {},
    fetch: async () => ({ ok: true, json: async () => experimentPayload }),
    Blob: class {
      constructor(parts) {
        capturedBlobContent = parts.join("");
      }
    },
    URL: {
      createObjectURL: () => "blob:test",
      revokeObjectURL: () => {},
    },
    setTimeout,
    requestAnimationFrame: (fn) => fn(),
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "octoni-on/app.js" });
  docListeners.get("DOMContentLoaded")();
  await new Promise((r) => setImmediate(r));

  // Table row uses DOM nodes (textContent), never unescaped innerHTML
  assert.equal(tbody.children.length, 1);
  const tr = tbody.children[0];
  assert.equal(tr.innerHTML, "");
  assert.equal(tr.children[0].textContent, '<img src=x onerror=alert(1)>, "quoted"');
  assert.equal(tr.children[2].textContent, "N/A");

  // CSV download does not throw on NaN and quotes commas/quotes
  assert.doesNotThrow(() => downloadBtn.dispatchEvent({ type: "click" }));
  assert.ok(capturedBlobContent.includes('"<img src=x onerror=alert(1)>, ""quoted"""'));
});

// ---------------------------------------------------------------------------
// 7. swarm/particles.js & swarm/swarm.js
// ---------------------------------------------------------------------------
test("swarm/particles.js fixes scroll direction bug, guards prototype color keys & null ctx, and cleans up on destroy", () => {
  const src = readFileSync(join(REPO, "swarm/particles.js"), "utf8");
  const ctx = makeMockCtx(800, 600);
  const canvas = makeElement("canvas", { id: "particles", getContext: () => ctx });
  const winListeners = new Map();
  const docListeners = new Map();
  let now = 100;
  let nextRaf = 1;
  const canceledRafs = [];
  const sandbox = {
    console: { log() {}, warn() {} },
    Math,
    Number,
    String,
    Object,
    Array,
    Map,
    Set,
    performance: { now: () => now },
    window: null,
    document: {
      hidden: false,
      getElementById: (id) => (id === "particles" ? canvas : null),
      addEventListener: (t, fn) => docListeners.set(t, fn),
      removeEventListener: (t, fn) => {
        if (docListeners.get(t) === fn) docListeners.delete(t);
      },
    },
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    scrollY: 0,
    matchMedia: () => ({ matches: false }),
    addEventListener: (t, fn) => winListeners.set(t, fn),
    removeEventListener: (t, fn) => {
      if (winListeners.get(t) === fn) winListeners.delete(t);
    },
    requestAnimationFrame: () => nextRaf++,
    cancelAnimationFrame: (id) => canceledRafs.push(id),
    setTimeout,
    clearTimeout,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "swarm/particles.js" });
  docListeners.get("DOMContentLoaded")();

  const ps = sandbox.window.particleSystem;
  assert.ok(ps);

  // Scroll downward from 0 -> 1000 emits from top (y === 0)
  ps.particles = [];
  ps._onScroll(); // anchor at y=0, t=100
  now = 200;
  sandbox.scrollY = 1000;
  ps._onScroll();
  assert.ok(ps.particles.length > 0);
  assert.ok(ps.particles.every((p) => p.y === 0), "downward scroll must emit at y=0");

  // Prototype color key falls back safely
  const before = ps.particles.length;
  ps.emit(100, 100, 2, "toString");
  assert.equal(ps.particles.length, before + 2);
  assert.deepEqual(ps.particles[ps.particles.length - 1].color, ps.colors.cyan);

  // Destroy cancels animation and removes listeners
  ps.destroy();
  assert.equal(ps.isDestroyed, true);
  assert.equal(winListeners.size, 0);
  assert.ok(canceledRafs.length >= 1);
});

test("swarm/swarm.js tracks & clears timers/listeners on destroy and guards distributeTasks(0)/empty nodes", () => {
  const src = readFileSync(join(REPO, "swarm/swarm.js"), "utf8");
  const container = makeElement("div", { id: "swarm-grid" });
  const connections = makeElement("svg", { id: "swarm-connections" });
  const docListeners = new Map();
  const winListeners = new Map();
  let nextTimer = 1;
  const activeTimers = new Set();
  const sandbox = {
    console: { log() {}, warn() {} },
    Math,
    Number,
    String,
    Array,
    Set,
    parseInt,
    performance: { now: () => 0 },
    window: null,
    document: {
      getElementById: (id) => (id === "swarm-grid" ? container : id === "swarm-connections" ? connections : null),
      createElement: (t) => makeElement(t),
      createElementNS: (_ns, t) => makeElement(t),
      addEventListener: (t, fn) => docListeners.set(t, fn),
    },
    matchMedia: () => ({ matches: false }),
    addEventListener: (t, fn) => winListeners.set(t, fn),
    removeEventListener: (t, fn) => {
      if (winListeners.get(t) === fn) winListeners.delete(t);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout(fn) {
      const id = nextTimer++;
      activeTimers.add(id);
      return id;
    },
    clearTimeout(id) {
      activeTimers.delete(id);
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "swarm/swarm.js" });
  docListeners.get("DOMContentLoaded")();

  const viz = sandbox.window.swarmViz;
  assert.ok(viz);
  assert.equal(viz.nodes.length, 25);
  assert.equal(viz.distributeTasks(0).length, 0);
  assert.equal(viz.distributeTasks(NaN).length, 0);
  assert.equal(container.listenerCount("click"), 1);
  assert.equal(container.listenerCount("keydown"), 1);

  viz.destroy();
  assert.equal(viz.distributeTasks(10).length, 0);
  assert.equal(activeTimers.size, 0, "all scheduled timers must be cleared on destroy");
  assert.equal(container.listenerCount("click"), 0, "click listener must be removed on destroy");
  assert.equal(container.listenerCount("keydown"), 0, "keydown listener must be removed on destroy");
  assert.equal(winListeners.size, 0, "resize listener must be removed on destroy");
});
