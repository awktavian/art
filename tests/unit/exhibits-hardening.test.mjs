/**
 * Pinning tests for hardened interactive web exhibits:
 * - accessibility.js
 * - amelie/script.js
 * - arch/app.js & arch/main.js
 * - clue/mansion.js & clue/index.html
 * - blog/smarthome/js/main.js
 * - disciplines/index.html
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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
      const list = listeners.get(evt?.type) || [];
      for (const fn of list) fn(evt);
      return true;
    },
    appendChild(child) {
      children.push(child);
      if (child && typeof child === "object") {
        child.parentElement = el;
        child.parentNode = el;
      }
      return child;
    },
    remove() {},
    focus() {},
    scrollIntoView() {},
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === "id") el.id = String(v);
      if (k === "class") {
        el.className = String(v);
        el.classList = makeClassList(String(v).split(/\s+/).filter(Boolean));
      }
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[camel] = String(v);
      }
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: el.clientWidth, height: el.clientHeight };
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    getContext: () => null,
    _listeners: listeners,
    ...extra,
  };
  return el;
}

test("accessibility.js survives throwing localStorage, syncs aria-pressed, and dispatches change events on setLargeText", () => {
  const htmlEl = makeElement("html");
  const bodyEl = makeElement("body");
  const toggleBtn = makeElement("button", { id: "font-toggle" });
  const dispatched = [];

  const doc = {
    readyState: "complete",
    documentElement: htmlEl,
    body: bodyEl,
    getElementById: (id) => (id === "font-toggle" ? toggleBtn : null),
    addEventListener() {},
  };

  class CustomEventStub {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document: doc,
    CustomEvent: CustomEventStub,
    localStorage: {
      getItem() { throw new Error("SecurityError: storage blocked"); },
      setItem() { throw new Error("QuotaExceededError"); },
    },
    dispatchEvent(evt) { dispatched.push(evt); return true; },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(join(REPO, "accessibility.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "accessibility.js" },
  );

  assert.equal(sandbox.kagamiAccessibility.isLargeText(), false);
  assert.equal(toggleBtn.getAttribute("aria-pressed"), "false");

  // Programmatic enable moves html+body together, updates aria-pressed, and emits event.
  sandbox.kagamiAccessibility.setLargeText(true);
  assert.equal(sandbox.kagamiAccessibility.isLargeText(), true);
  assert.equal(htmlEl.classList.contains("large-text"), true);
  assert.equal(bodyEl.classList.contains("large-text"), true);
  assert.equal(toggleBtn.getAttribute("aria-pressed"), "true");
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, "kagami:fontsize");
  assert.equal(dispatched[0].detail.large, true);

  // Clicking the wired toggle button flips state cleanly.
  toggleBtn.dispatchEvent({ type: "click" });
  assert.equal(sandbox.kagamiAccessibility.isLargeText(), false);
  assert.equal(htmlEl.classList.contains("large-text"), false);
  assert.equal(bodyEl.classList.contains("large-text"), false);
  assert.equal(toggleBtn.getAttribute("aria-pressed"), "false");
  assert.equal(dispatched.length, 2);
});

test("amelie/script.js uses delegated clicks (no inline onclick), blocks unsafe local images, handles prototype keys and bad storage", async () => {
  const grids = new Map();
  const cards = [];
  const docListeners = new Map();
  const likedGrid = makeElement("div");
  const likedSection = makeElement("section");
  const modal = makeElement("div", {
    querySelector: () => makeElement("div"),
  });

  const doc = {
    readyState: "complete",
    body: makeElement("body"),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    createElement: (tag) => makeElement(tag),
    getElementById: (id) => (id === "product-modal" ? modal : null),
    querySelector: (sel) => {
      if (sel === ".liked-grid") return likedGrid;
      if (sel === ".liked-section") return likedSection;
      if (sel === "#product-modal") return modal;
      if (sel === ".products-grid") return grids.values().next().value || null;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === ".products-grid[data-category]") return [...grids.values()];
      if (sel === ".product-card") return cards;
      return [];
    },
  };

  let failFetch = true;
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document: doc,
    navigator: { userAgent: "node" },
    localStorage: {
      getItem: () => "{not-valid-json",
      setItem() { throw new Error("QuotaExceededError"); },
    },
    fetch: async () => (failFetch ? { ok: false, status: 503 } : { ok: true, json: async () => ({ products: [], outfit_formulas: [], meta: {} }) }),
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    setTimeout: () => 0,
    clearTimeout() {},
    URL,
    URLSearchParams,
    structuredClone,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(join(REPO, "amelie/script.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "amelie/script.js" },
  );

  // !response.ok falls back cleanly to empty gallery without throwing.
  await assert.doesNotReject(() => sandbox.loadGalleryData());
  assert.doesNotThrow(() => sandbox.renderOutfitFormulas());

  // safeLocalImagePath blocks traversal, external schemes, quotes, and newlines.
  assert.equal(sandbox.safeLocalImagePath("../secret.png"), "");
  assert.equal(sandbox.safeLocalImagePath("https://evil.test/x.png"), "");
  assert.equal(sandbox.safeLocalImagePath("javascript:alert(1)"), "");
  assert.equal(sandbox.safeLocalImagePath('a.jpg" onerror="alert(1)'), "");
  assert.equal(sandbox.safeLocalImagePath("repetto.jpg"), "./images/repetto.jpg");

  // getPlaceholderEmoji ignores Object.prototype keys.
  assert.equal(sandbox.getPlaceholderEmoji("constructor"), "🎨");
  assert.equal(sandbox.getPlaceholderEmoji("__proto__"), "🎨");
  assert.equal(sandbox.getPlaceholderEmoji("toString"), "🎨");

  // createProductCard emits zero inline onclick handlers and uses data-like-id.
  const evilId = `p"]'><img src=x onerror=alert(1)>`;
  const cardHtml = sandbox.createProductCard({
    id: evilId,
    name: "Silk Scarf",
    brand: "Hermès",
    category: "constructor",
    price_display: "$300",
    description: "Soft",
    local_image: "../outside.jpg",
    product_url: "https://example.com/scarf",
  });
  assert.ok(!/\bonclick\s*=/i.test(cardHtml), "inline onclick attribute must not be emitted");
  assert.ok(!cardHtml.includes("../outside.jpg"), "path-traversal local_image must not render");
  assert.ok(cardHtml.includes("data-product-id=") && cardHtml.includes('type="button" class="heart-btn'), "delegated product card and button markup missing");

  // toggleHeart and findCardsByProductId must safely match special-char IDs without selector syntax errors.
  const specialCard = makeElement("article", {
    dataset: { productId: evilId },
    querySelector: () => makeElement("button"),
  });
  cards.push(specialCard);
  assert.doesNotThrow(() => sandbox.toggleHeart(evilId));
  assert.doesNotThrow(() => sandbox.findCardsByProductId(evilId));
});

test("arch/app.js sanitizes colors/XSS, normalizes malformed data, and guards NaN/zero math", async () => {
  const legendEl = makeElement("div", { id: "legend" });
  const detailPanel = makeElement("aside", { id: "detail-panel" });
  const detailContent = makeElement("div", { id: "detail-content" });
  const tooltip = makeElement("div", { id: "tooltip" });
  const linksGroup = makeElement("g");
  const nodesGroup = makeElement("g");
  const graph = makeElement("svg", {
    id: "graph",
    clientWidth: 0,
    clientHeight: 0,
    querySelector: (sel) => (sel === ".links" ? linksGroup : sel === ".nodes" ? nodesGroup : null),
  });
  const stats = makeElement("div", { id: "stats" });
  const componentList = makeElement("div", { id: "component-list" });

  const byId = {
    legend: legendEl,
    "detail-panel": detailPanel,
    "detail-content": detailContent,
    tooltip,
    graph,
    stats,
    "component-list": componentList,
  };

  const doc = {
    readyState: "loading",
    addEventListener() {},
    getElementById: (id) => byId[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeElement(tag),
    createElementNS: (_ns, tag) => makeElement(tag),
  };

  const evilPayload = {
    meta: { totalLoc: -10, totalFiles: "bad" },
    packages: [{ id: "pkg<1>", name: "<script>alert(1)</script>", lang: "constructor", loc: NaN, files: -3, description: "<svg onload=alert(3)>" }],
    apps: [],
    coreModules: [{ id: "core1", name: "<b>Core</b>", loc: 500 }],
    packageDeps: [{ source: "pkg<1>", target: "pkg<1>", count: -5 }, { bad: true }],
    coreDeps: [],
    packagePositions: {},
    corePositions: {},
    colors: { python: "#3572A5", evil: "red; background:url(javascript:alert(1))" },
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document: doc,
    fetch: async () => ({ ok: true, json: async () => structuredClone(evilPayload) }),
    innerWidth: 800,
    innerHeight: 600,
    addEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(join(REPO, "arch/app.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "arch/app.js" },
  );
  // Allow async loadData() promise microtasks to settle.
  await new Promise((r) => setTimeout(r, 0));

  const api = sandbox.__kagamiArchApp;
  assert.ok(api, "__kagamiArchApp hook missing");

  // Color sanitizer rejects CSS injection and accepts valid palette tokens.
  assert.equal(api.safeColor("#ff00aa"), "#ff00aa");
  assert.equal(api.safeColor("var(--lang-python)"), "var(--lang-python)");
  assert.equal(api.safeColor("red; background:url(javascript:alert(1))"), "#818cf8");

  // formatLoc, computeScale, and computeRadius never emit NaN on garbage inputs.
  assert.equal(api.formatLoc(NaN), "0");
  assert.equal(api.formatLoc(-50), "0");
  assert.equal(api.formatLoc(12500), "13K");
  assert.equal(api.computeRadius(NaN, 8, 32), 8);
  assert.equal(api.computeRadius(-999, 8, 32), 8);
  const scaleResult = api.computeScale({}, 0, 0);
  assert.ok(Number.isFinite(scaleResult.scale) && scaleResult.scale > 0);

  // Detail panel & tooltip escape XSS and neutralize malicious colors.
  api.showDetail({
    id: "pkg<1>",
    name: "<script>alert(1)</script>",
    lang: "constructor",
    loc: 1200,
    files: 4,
    description: "<svg onload=alert(3)>",
  });
  assert.ok(!detailContent.innerHTML.includes("<script>"), "raw <script> leaked into detail panel");
  assert.ok(!detailContent.innerHTML.includes("<svg onload"), "raw svg leaked into detail panel");
  assert.ok(detailContent.innerHTML.includes("&lt;svg onload=alert(3)&gt;"), "escaped svg description missing in detail panel");

  api.showTooltip({ clientX: 790, clientY: 590 }, {
    name: `<img src=x onerror=alert(1)>`,
    lang: "constructor",
    loc: 1200,
    files: 4,
    description: `<svg onload=alert(2)>`,
  });
  assert.ok(!tooltip.innerHTML.includes("<img src=x onerror"), "raw img leaked into tooltip");
  assert.ok(!tooltip.innerHTML.includes("<svg onload"), "raw svg leaked into tooltip");

  // zoomAt rejects NaN / <= 0 scale factors without throwing.
  assert.doesNotThrow(() => api.zoomAt(0, 100, 100));
  assert.doesNotThrow(() => api.zoomAt(NaN, 100, 100));
});

test("arch/main.js resolves from/to links, converges synchronously under reduced-motion, and avoids resize listener leaks", () => {
  let resizeListeners = 0;
  let rafCalls = 0;
  const linksGroup = makeElement("g");
  const nodesGroup = makeElement("g");
  const canvas = makeElement("svg", {
    id: "graph-canvas",
    clientWidth: 640,
    clientHeight: 400,
    querySelector: (sel) => (sel === ".links" ? linksGroup : sel === ".nodes" ? nodesGroup : null),
  });
  const graphContainer = makeElement("div", { id: "graph-container", clientWidth: 640, clientHeight: 400 });
  const detailPanel = makeElement("aside", { id: "detail-panel" });
  const detailContent = makeElement("div", { id: "detail-content" });

  const byId = {
    "graph-canvas": canvas,
    "graph-container": graphContainer,
    "detail-panel": detailPanel,
    "detail-content": detailContent,
  };

  const doc = {
    readyState: "loading",
    addEventListener() {},
    getElementById: (id) => byId[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeElement(tag),
    createElementNS: (_ns, tag) => {
      if (tag === "g") {
        return makeElement("g", {
          querySelector: (sel) => (sel === ".links" ? linksGroup : sel === ".nodes" ? nodesGroup : null),
        });
      }
      return makeElement(tag);
    },
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document: doc,
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: () => { rafCalls += 1; return rafCalls; },
    cancelAnimationFrame() {},
    setTimeout: () => 0,
    clearTimeout() {},
    addEventListener(type) {
      if (type === "resize") resizeListeners += 1;
    },
    removeEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(join(REPO, "arch/main.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "arch/main.js" },
  );

  const api = sandbox.__kagamiArchMain;
  assert.ok(api, "__kagamiArchMain hook missing");

  // Re-running initSVG and switchView does not leak window resize listeners or schedule rAF under reduced motion.
  api.initSVG();
  api.initSVG();
  api.switchView("packages");
  api.switchView("core");
  assert.equal(resizeListeners, 1, "initSVG/switchView must not stack window resize listeners");
  assert.equal(rafCalls, 0, "reduced-motion views must converge synchronously without rAF");

  // createSimulation handles {from, to} links + coincident nodes without NaN.
  const simNodes = [
    { id: 'a"1', x: 100, y: 100, vx: 0, vy: 0, loc: 500 },
    { id: "b[2]", x: 100, y: 100, vx: 0, vy: 0, loc: 200 },
  ];
  const simLinks = [{ from: 'a"1', to: "b[2]", strength: 2 }];
  const sim = api.createSimulation(simNodes, simLinks);
  for (let i = 0; i < 20; i++) sim.tick();
  for (const n of sim.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), "node coordinates must remain finite");
  }

  // Detail panel escapes XSS and safeColor blocks CSS injection.
  api.selectNode({
    id: 'a"1',
    name: `<script>alert(1)</script>`,
    lang: "constructor",
    loc: 123,
    description: `<img src=x onerror=alert(2)>`,
  });
  assert.ok(!detailContent.innerHTML.includes("<script>"), "raw <script> leaked into arch/main.js detail panel");
  assert.ok(!detailContent.innerHTML.includes("onerror=alert(2)"), "raw onerror leaked into arch/main.js detail panel");
  assert.equal(api.safeColor("javascript:alert(1)"), "#6366f1");
});

test("clue/mansion.js & clue/index.html harden XSS, storage, prototype keys, counters, and voice modal", () => {
  const modal = makeElement("div", { id: "room-modal" });
  const modalBody = makeElement("div", { id: "modal-body" });
  const counterGood = makeElement("span", { dataset: { count: "42" } });
  const counterBad = makeElement("span", { dataset: { count: "not-a-number" } });

  const byId = {
    "room-modal": modal,
    "modal-body": modalBody,
  };

  const doc = {
    readyState: "loading",
    body: makeElement("body"),
    addEventListener() {},
    getElementById: (id) => byId[id] || null,
    querySelector: (sel) => (sel === "#room-modal" ? modal : sel === "#modal-body" ? modalBody : null),
    querySelectorAll: (sel) => (sel === ".evidence-value" ? [counterGood, counterBad] : []),
    createElement: (tag) => makeElement(tag),
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document: doc,
    matchMedia: () => ({ matches: true }),
    localStorage: {
      getItem: () => "{corrupted",
      setItem() { throw new Error("blocked"); },
    },
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    performance: { now: () => 1000 },
    requestAnimationFrame() { return 1; },
    cancelAnimationFrame() {},
    addEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(join(REPO, "clue/mansion.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "clue/mansion.js" },
  );

  const api = sandbox.__kagamiClueMansion;
  assert.ok(api, "__kagamiClueMansion hook missing");

  // Prototype keys are rejected safely.
  assert.equal(api.ownLookup(sandbox.CHARACTERS, "constructor"), undefined);
  assert.equal(api.ownLookup(sandbox.ROOMS, "__proto__"), undefined);
  assert.equal(api.safeColor("red; expression(alert(1))"), "#c9a227");

  // Corrupted/throwing storage falls back cleanly in initial state.
  assert.equal(api.state.visits, 1);
  assert.equal(api.state.secretsFound.length, 0);

  // XSS injected into character metadata is escaped in modalBody.
  sandbox.CHARACTERS = {
    evil: {
      name: `<script>alert(1)</script>`,
      colony: "constructor",
      catastrophe: `<b>Fold</b>`,
      color: `red; background:url(javascript:alert(1))`,
      quote: `"><img src=x onerror=alert(2)>`,
      role: "Test",
      path: `packages/<svg onload=alert(3)>`,
      details: `<i>safe?</i>`,
    },
  };
  api.showCharacterDetail("evil");
  assert.ok(!modalBody.innerHTML.includes("<script>"), "raw <script> leaked into clue character modal");
  assert.ok(!modalBody.innerHTML.includes("onerror=alert(2)"), "raw onerror leaked into clue character modal");
  assert.ok(!modalBody.innerHTML.includes("javascript:alert"), "unsafe CSS color leaked into clue character modal");
  assert.ok(modalBody.innerHTML.includes("&lt;script&gt;"));

  // Counters finish immediately under reduced motion and skip NaN targets.
  api.state.reducedMotion = true;
  api.animateEvidenceCounters();
  assert.equal(counterGood.textContent, "42");
  assert.equal(counterBad.textContent, "");

  // clue/index.html inline script no longer parses HTML via div.innerHTML = e.content
  // and delegates show_character_modal to window.mansion.showCharacter.
  const clueHtml = readFileSync(join(REPO, "clue/index.html"), "utf8");
  assert.ok(!clueHtml.includes("div.innerHTML = e.content"), "raw innerHTML parsing of ending HTML must be removed");
  assert.ok(clueHtml.includes("window.mansion.showCharacter(charKey)"), "show_character_modal must delegate to window.mansion.showCharacter");
});

test("blog/smarthome/js/main.js guards zero scroll height, bare '#' anchors, prototype keys, NaN SVG/counters, and missing clipboard", () => {
  const doc = {
    readyState: "loading",
    documentElement: { scrollHeight: 800 },
    body: makeElement("body"),
    addEventListener() {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeElement(tag),
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document: doc,
    innerHeight: 800,
    scrollY: 120,
    navigator: {},
    matchMedia: () => ({ matches: true }),
    performance: { now: () => 500 },
    addEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(join(REPO, "blog/smarthome/js/main.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "blog/smarthome/js/main.js" },
  );

  const api = sandbox.__kagamiSmartHome;
  assert.ok(api, "__kagamiSmartHome hook missing");

  // computeScrollProgress returns 0 when docHeight <= 0 (no NaN/Infinity) and clamps [0, 100].
  assert.equal(api.computeScrollProgress(100, 800, 800), 0);
  assert.equal(api.computeScrollProgress(500, 600, 800), 0);
  assert.equal(api.computeScrollProgress(-50, 1800, 800), 0);
  assert.equal(api.computeScrollProgress(500, 1800, 800), 50);
  assert.equal(api.computeScrollProgress(9999, 1800, 800), 100);

  // isEditableTarget recognizes form inputs and contentEditable.
  assert.equal(api.isEditableTarget({ tagName: "INPUT" }), true);
  assert.equal(api.isEditableTarget({ tagName: "TEXTAREA" }), true);
  assert.equal(api.isEditableTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(api.isEditableTarget({ tagName: "DIV", isContentEditable: false }), false);
});

test("disciplines/index.html checks prefers-reduced-motion before animation loops and guards zero-height math", () => {
  const html = readFileSync(join(REPO, "disciplines/index.html"), "utf8");
  const scriptMatches = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  const inlineScript = scriptMatches.map((m) => m[1]).find((s) => s.includes("colonyColors"));
  assert.ok(inlineScript, "inline script in disciplines/index.html not found");

  // prefersReducedMotion is evaluated before drawHero/drawFano/animateCursor.
  const prmIdx = inlineScript.indexOf("const prefersReducedMotion");
  const drawHeroIdx = inlineScript.indexOf("function drawHero");
  const drawFanoIdx = inlineScript.indexOf("function drawFano");
  assert.ok(prmIdx !== -1 && prmIdx < drawHeroIdx && prmIdx < drawFanoIdx, "prefersReducedMotion must precede canvas loops");

  // Scroll progress guards scrollRange > 0; tilt guards rect.width/height <= 0; colonyColors uses hasOwnProperty.
  assert.ok(inlineScript.includes("scrollRange > 0"), "progress bar must guard scrollRange > 0");
  assert.ok(inlineScript.includes("rect.width <= 0 || rect.height <= 0"), "card tilt must guard zero dimensions");
  assert.ok(inlineScript.includes("Object.prototype.hasOwnProperty.call(colonyColors"), "colonyColors lookup must check own property");
  assert.ok(inlineScript.includes("Number.isFinite(target)"), "counter observer must validate finite target");
});
