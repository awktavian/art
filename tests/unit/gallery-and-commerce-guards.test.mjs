/**
 * Deterministic unit tests for shared gallery core, commerce client, and gallery exhibits:
 *   - shared/gallery/gallery-core.js
 *   - jill/shared/commerce-client.js
 *   - tim/wardrobe/script.js
 *   - jill/narnia/script.js
 *   - jill/navy/script.js
 *   - style/script.js
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { loadBrowserLib } from "./load-browser-lib.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function makeStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

test("KagamiGallery escapes XSS payloads, blocks unsafe URLs, clears stale modal links, and wires heart clicks", () => {
  const storage = makeStorage({ "test-liked": '{"corrupt":"not-an-array"}' });
  const docListeners = new Map();
  const modalFields = new Map();

  const getModalPart = (sel) => {
    if (!modalFields.has(sel)) {
      const attrs = {};
      const classes = new Set();
      modalFields.set(sel, {
        textContent: "",
        innerHTML: "",
        href: "",
        src: "",
        alt: "",
        hidden: false,
        dataset: {},
        style: {},
        attrs,
        setAttribute(k, v) {
          attrs[k] = v;
          if (k === "href") this.href = v;
        },
        removeAttribute(k) {
          delete attrs[k];
          if (k === "href") this.href = "";
        },
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
          contains: (c) => classes.has(c),
        },
      });
    }
    return modalFields.get(sel);
  };

  const modalEl = {
    dataset: {},
    attrs: {},
    classList: { add() {}, remove() {} },
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    querySelector: (sel) => getModalPart(sel),
  };

  const heartBtn = {
    dataset: { productId: `coat"x'1` },
    attrs: {},
    classList: {
      set: new Set(),
      add(c) {
        this.set.add(c);
      },
      remove(c) {
        this.set.delete(c);
      },
      toggle(c, f) {
        if (f) this.set.add(c);
        else this.set.delete(c);
      },
      contains(c) {
        return this.set.has(c);
      },
    },
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    closest(sel) {
      return sel === ".heart-btn" ? heartBtn : null;
    },
  };

  const productCardEl = {
    dataset: { productId: `coat"x'1` },
    classList: {
      set: new Set(),
      add(c) {
        this.set.add(c);
      },
      remove(c) {
        this.set.delete(c);
      },
      contains(c) {
        return this.set.has(c);
      },
    },
    querySelector: (sel) => (sel === ".heart-btn" ? heartBtn : null),
  };

  const cjs = { exports: {} };
  const win = loadBrowserLib("shared/gallery/gallery-core.js", {
    module: cjs,
    localStorage: storage,
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    document: {
      body: { style: {} },
      querySelector: (sel) => (sel === "#product-modal" ? modalEl : null),
      querySelectorAll: (sel) => {
        if (sel === ".heart-btn") return [heartBtn];
        if (sel === ".product-card") return [productCardEl];
        return [];
      },
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
    },
  });
  win.location = { origin: "https://awktavian.github.io" };
  win.dispatchEvent = () => {};

  const { KagamiGallery, escapeHtml, safeProductUrl } = cjs.exports;
  assert.equal(
    escapeHtml(`<img src=x onerror="alert('1')">&`),
    "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;",
  );
  assert.equal(safeProductUrl("javascript:alert(1)"), null);
  assert.equal(safeProductUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(safeProductUrl("https://example.com/coat"), "https://example.com/coat");

  const core = new KagamiGallery({ storageKey: "test-liked", enableParticles: false });
  assert.deepEqual(Array.from(core.getLikedItems()), [], "non-array JSON in localStorage must fall back to []");

  const safeProd = {
    id: "clean-1",
    name: "Wool Coat",
    brand: "Lemaire",
    price_display: "$1,200",
    description: "Warm coat",
    local_image: "coat.jpg",
    product_url: "https://example.com/coat",
  };
  const evilProd = {
    id: `coat"x'1`,
    name: `<script>alert(1)</script>`,
    brand: `"><img src=x onerror=alert(2)>`,
    price_display: `<b>$9</b>`,
    description: `</p><svg onload=alert(3)>`,
    badge: `</span><script>alert(4)</script>`,
    local_image: `bad.jpg" onerror="alert(5)`,
    product_url: "javascript:alert(6)",
    maker: `<i>Maker</i>`,
  };

  core.data = { products: [safeProd, evilProd], outfit_formulas: [], meta: {} };
  const evilCard = core.createProductCard(evilProd);
  assert.ok(!evilCard.includes("<script>"));
  assert.ok(!evilCard.includes("javascript:"));
  assert.ok(!evilCard.includes("<a href="), "unsafe product_url must not emit an anchor");
  assert.ok(core.createProductCard(safeProd).includes('<a href="https://example.com/coat"'));

  // Opening safeProd sets .modal-link href; opening evilProd right after must clear stale href.
  core.openModal("clean-1");
  assert.equal(getModalPart(".modal-link").href, "https://example.com/coat");
  core.openModal(evilProd.id);
  assert.equal(getModalPart(".modal-link").href, "");
  assert.equal(getModalPart(".modal-link").hidden, true);
  assert.ok(!getModalPart(".modal-maker").innerHTML.includes("<i>Maker</i>"));

  // initializeHearts wires .heart-btn clicks and handles quotes in productId without selector errors.
  core.initializeHearts();
  for (const fn of docListeners.get("click") || []) {
    fn({ target: heartBtn, preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(Array.from(core.getLikedItems()).includes(evilProd.id), true);
  assert.equal(productCardEl.classList.contains("is-liked"), true);
  assert.equal(heartBtn.classList.contains("active"), true);
});

test("CommerceClient preserves offline syncQueue across initialize(), rounds float cents, and encodes orderId", async () => {
  const storage = makeStorage({
    jill_hearts_v2: JSON.stringify(["offline-coat"]),
    jill_orders_v3: JSON.stringify([]),
    jill_sync_queue: JSON.stringify([
      {
        action: "wishlist_add",
        data: { product_id: "offline-coat", name: "Coat", price: 19.99 },
        queued_at: 1000,
      },
    ]),
  });

  const fetchCalls = [];
  let failWrites = false;
  const fakeFetch = async (url, opts = {}) => {
    const method = opts.method || "GET";
    const body = opts.body ? JSON.parse(opts.body) : null;
    fetchCalls.push({ url: String(url), method, body });
    if (String(url).includes("/sync/state")) {
      return {
        ok: true,
        json: async () => ({
          wishlist: [{ product_id: "server-hat" }],
          orders: [{ id: "ord/123?x=1#frag", status: "in_transit" }],
        }),
      };
    }
    if (failWrites) throw new Error("network down");
    return { ok: true, json: async () => ({ ok: true }) };
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    localStorage: storage,
    fetch: fakeFetch,
    AbortController,
    setTimeout,
    clearTimeout,
    module: { exports: {} },
    window: {
      KAGAMI_COMMERCE_API: "https://api.example.test/v1",
      location: { pathname: "/art/jill/narnia/" },
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(resolve(REPO, "jill/shared/commerce-client.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "jill/shared/commerce-client.js" },
  );

  const client = sandbox.window.CommerceClient;
  await client.initialize();

  // Both server wishlist and offline-queued wishlist_add must be preserved locally!
  assert.equal(client.isWishlisted("server-hat"), true);
  assert.equal(client.isWishlisted("offline-coat"), true);
  assert.deepEqual(JSON.parse(storage.getItem("jill_sync_queue")), []);

  // 19.99 * 100 = 1998.9999999999998 in IEEE-754 -> must round to 1999.
  const wishlistPost = fetchCalls.find((c) => c.url.endsWith("/v1/wishlist") && c.method === "POST");
  assert.ok(wishlistPost, "queued wishlist_add must flush to /wishlist");
  assert.equal(wishlistPost.body.price_cents, 1999);

  // Failed write queues once; a second failed sync must not duplicate the queued entry.
  failWrites = true;
  await client.addToWishlist({ id: "free-swatch", name: "Swatch", price: 0 });
  assert.equal(JSON.parse(storage.getItem("jill_sync_queue")).length, 1);
  await client.syncToBackend();
  assert.equal(
    JSON.parse(storage.getItem("jill_sync_queue")).length,
    1,
    "failed _processQueue must not duplicate queued operations",
  );

  // Recover writes: price 0 preserves price_cents === 0 (not null), and orderId is URL-encoded.
  failWrites = false;
  await client.syncToBackend();
  const swatchPost = fetchCalls.find((c) => c.body?.product_id === "free-swatch");
  assert.ok(swatchPost);
  assert.equal(swatchPost.body.price_cents, 0);

  await client.updateOrderStatus("ord/123?x=1#frag", "delivered");
  const patchCall = fetchCalls.find((c) => c.method === "PATCH");
  assert.ok(patchCall);
  assert.ok(patchCall.url.endsWith("/v1/orders/ord%2F123%3Fx%3D1%23frag"));
});

test("tim/wardrobe/script.js handles apostrophe brands in image fallback without broken inline JS and blocks unsafe URLs", async () => {
  const collectionsContainer = { innerHTML: "" };
  const navLinks = { innerHTML: "" };
  const heroStats = { innerHTML: "" };
  const budgetGrid = { innerHTML: "" };
  const docListeners = new Map();
  let openedUrl = null;

  const galleryFixture = {
    categories: ["knitwear"],
    products: [
      {
        id: "drakes-cardigan",
        category: "knitwear",
        brand: "Drake's",
        name: `Shawl Cardigan <script>alert(1)</script>`,
        price: 995,
        price_display: "$995",
        local_image: "drakes-cardigan.jpg",
        product_url: "javascript:alert(1)",
      },
      {
        id: "sunspel-polo",
        category: "knitwear",
        brand: "Sunspel",
        name: "Riviera Polo",
        price: 165,
        price_display: "$165",
        local_image: "sunspel.jpg",
        product_url: "https://example.com/sunspel",
      },
    ],
    outfits: {},
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    localStorage: makeStorage({ "gs-hearted": "not-valid-json{" }),
    fetch: async () => ({ ok: true, json: async () => galleryFixture }),
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    performance: { now: () => 0 },
    URL,
    window: {
      location: { origin: "https://awktavian.github.io" },
      scrollY: 0,
      scrollTo() {},
      open: (url) => {
        openedUrl = url;
      },
    },
    document: {
      readyState: "complete",
      getElementById: (id) => {
        if (id === "collections-container") return collectionsContainer;
        if (id === "nav-links") return navLinks;
        if (id === "hero-stats") return heroStats;
        if (id === "budget-grid") return budgetGrid;
        return null;
      },
      querySelector: (sel) => {
        if (sel === "#") throw new SyntaxError("Invalid selector '#'");
        return null;
      },
      querySelectorAll: () => [],
      createElement: () => ({ className: "", textContent: "", style: {}, addEventListener() {} }),
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
    },
  };
  sandbox.window.document = sandbox.document;
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(resolve(REPO, "tim/wardrobe/script.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "tim/wardrobe/script.js" },
  );
  await new Promise((r) => setTimeout(r, 10));

  const html = collectionsContainer.innerHTML;
  assert.ok(html.includes("Drake&#39;s"), "brand apostrophe must be HTML-escaped");
  assert.ok(!html.includes("<script>alert(1)</script>"), "product name must be HTML-escaped");
  assert.ok(!html.includes("javascript:"), "javascript: URL must be stripped");
  assert.ok(html.includes('href="https://example.com/sunspel"'), "valid https URL must render");

  const appended = [];
  const fakeImg = {
    src: "images/drakes-cardigan.jpg",
    dataset: { svgFallback: "images/drakes-cardigan.svg", brand: "Drake's <img onerror=alert(1)>" },
    style: { display: "" },
    onerror: () => {},
    parentElement: { appendChild: (el) => appended.push(el) },
    getAttribute(k) {
      return k === "src" ? this.src : null;
    },
    setAttribute(k, v) {
      if (k === "src") this.src = v;
    },
  };
  sandbox.window.handleWardrobeImageError(fakeImg);
  assert.equal(fakeImg.src, "images/drakes-cardigan.svg");
  sandbox.window.handleWardrobeImageError(fakeImg);
  assert.equal(fakeImg.style.display, "none");
  assert.equal(appended.length, 1);
  assert.equal(appended[0].textContent, "Drake's <img onerror=alert(1)>");

  for (const fn of docListeners.get("click") || []) {
    fn({
      target: {
        closest: (sel) =>
          sel === ".nav-links a" ? { getAttribute: () => "#" } : null,
      },
      preventDefault() {},
    });
  }
  assert.equal(openedUrl, null);
});

test("jill/navy/script.js escapes XSS payloads and never opens ./undefined or javascript: URLs on card activation", async () => {
  const elements = new Map();
  const containerListeners = new Map();
  const openedUrls = [];

  const makeEl = (id = "") => ({
    id,
    innerHTML: "",
    textContent: "",
    hidden: false,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(type, fn) {
      if (!containerListeners.has(type)) containerListeners.set(type, []);
      containerListeners.get(type).push(fn);
    },
    setAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  });

  for (const id of [
    "philosophy-grid",
    "dresses-grid",
    "tops-grid",
    "knitwear-grid",
    "skirts-grid",
    "outerwear-grid",
    "accessories-grid",
    "outfits-grid",
    "orders-content",
    "drawer-content",
  ]) {
    elements.set(id, makeEl(id));
  }

  const navyFixture = {
    philosophy: [{ icon: "<b>*</b>", title: "<script>p()</script>", description: "ok" }],
    products: [
      {
        id: "missing-url-dress",
        category: "dresses",
        brand: "Toteme",
        name: `<img src=x onerror=alert(1)>`,
        description: "Silk dress",
        price_display: "$790",
        local_image: "dress.jpg",
      },
      {
        id: "js-url-dress",
        category: "dresses",
        brand: "Khaite",
        name: "Knit Dress",
        description: "Ribbed",
        price_display: "$1,100",
        local_image: "knit.jpg",
        product_url: "javascript:alert(9)",
      },
    ],
    outfits: [{ name: "<i>Evening</i>", description: " Navy ", products: ["missing-url-dress"] }],
    orders: {
      in_transit: [{ brand: "<b>Row</b>", item: "Coat", size: "XS", total: "$900" }],
      custom_pending: [],
    },
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    localStorage: makeStorage({ "navy-hearted": JSON.stringify(["missing-url-dress"]) }),
    fetch: async () => ({ ok: true, json: async () => navyFixture }),
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    URL,
    window: {
      location: { origin: "https://awktavian.github.io" },
      matchMedia: () => ({ matches: false }),
      open: (url) => openedUrls.push(url),
      addEventListener() {},
    },
    document: {
      readyState: "complete",
      body: makeEl("body"),
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(resolve(REPO, "jill/navy/script.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "jill/navy/script.js" },
  );
  await new Promise((r) => setTimeout(r, 10));

  const dressesHtml = elements.get("dresses-grid").innerHTML;
  assert.ok(!dressesHtml.includes("<img src=x onerror"), "product name must be escaped");
  assert.ok(!dressesHtml.includes("javascript:"), "javascript: URL must not render");
  assert.ok(!dressesHtml.includes("data-product-url"), "missing/unsafe URLs must omit data-product-url");
  assert.ok(!elements.get("philosophy-grid").innerHTML.includes("<script>"));
  assert.ok(!elements.get("outfits-grid").innerHTML.includes("<i>Evening</i>"));
  assert.ok(!elements.get("orders-content").innerHTML.includes("<b>Row</b>"));

  for (const fn of containerListeners.get("click") || []) {
    fn({
      target: {
        closest: (sel) => (sel === ".product-card" ? { dataset: {} } : null),
      },
      stopPropagation() {},
    });
    fn({
      target: {
        closest: (sel) =>
          sel === ".product-card"
            ? { dataset: { productUrl: encodeURIComponent("javascript:alert(1)") } }
            : null,
      },
      stopPropagation() {},
    });
  }
  assert.deepEqual(openedUrls, []);
});

test("style/script.js ignores bare '#' nav anchors and unknown outfit names without throwing", () => {
  const navAnchorListeners = [];
  const navAnchor = {
    getAttribute: (attr) => (attr === "href" ? "#" : null),
    addEventListener: (_type, fn) => navAnchorListeners.push(fn),
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    requestAnimationFrame: () => 1,
    performance: { now: () => 0 },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    window: {
      pageYOffset: 0,
      innerHeight: 800,
      addEventListener() {},
    },
    document: {
      getElementById: () => ({ innerHTML: "", textContent: "$0", appendChild() {} }),
      createElement: () => ({ className: "", style: {}, innerHTML: "" }),
      querySelector: (sel) => {
        if (sel === "#") throw new SyntaxError("Invalid selector '#'");
        return null;
      },
      querySelectorAll: (sel) => (sel === ".nav-links a" ? [navAnchor] : []),
      addEventListener() {},
    },
  };
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(
    readFileSync(resolve(REPO, "style/script.js"), "utf8"),
    ctx,
    { filename: "style/script.js" },
  );

  assert.equal(navAnchorListeners.length, 1);
  assert.doesNotThrow(() => {
    navAnchorListeners[0]({ preventDefault() {} });
    vm.runInContext("renderOutfit('nonexistent')", ctx);
  });
});

test("jill/narnia/script.js escapes XSS payloads, omits unsafe/missing links, and guards bare '#' smooth scroll", async () => {
  const dressesGrid = { innerHTML: "" };
  const favDrawerContent = { innerHTML: "" };
  const hashLinkListeners = [];
  const hashLink = {
    getAttribute: (k) => (k === "href" ? "#" : null),
    addEventListener: (_t, fn) => hashLinkListeners.push(fn),
  };
  const favBtnListeners = [];
  const favActionBtn = {
    dataset: { panel: "favorites" },
    addEventListener: (_t, fn) => favBtnListeners.push(fn),
  };

  const makeStub = () => ({
    innerHTML: "",
    textContent: "",
    hidden: true,
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    addEventListener() {},
  });

  const narniaFixture = {
    products: [
      {
        id: `gown"x'1`,
        category: "dresses",
        brand: `"><img src=x onerror=alert(1)>`,
        name: `<script>alert(2)</script>`,
        description: `</p><svg onload=alert(3)>`,
        price_display: "$1,450",
        local_image: `gown.jpg" onerror="alert(4)`,
        product_url: "javascript:alert(5)",
      },
    ],
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    localStorage: makeStorage({
      "evening-edit-hearts": JSON.stringify([`gown"x'1`]),
    }),
    fetch: async () => ({ ok: true, json: async () => narniaFixture }),
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
    URL,
    window: {
      location: { origin: "https://awktavian.github.io" },
      matchMedia: () => ({ matches: true }),
      scrollY: 0,
      scrollTo() {},
      addEventListener() {},
      dispatchEvent() {},
    },
    document: {
      readyState: "complete",
      documentElement: makeStub(),
      head: { appendChild() {} },
      body: { style: {}, appendChild() {} },
      createElement: () => makeStub(),
      getElementById: (id) => {
        if (id === "dresses-grid") return dressesGrid;
        if (id === "drawer-favorites") return makeStub();
        return null;
      },
      querySelector: (sel) => {
        if (sel === "#") throw new SyntaxError("Invalid selector '#'");
        if (sel === ".drawer-overlay") return makeStub();
        if (sel === '[data-drawer-content="favorites"]') return favDrawerContent;
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel === 'a[href^="#"]') return [hashLink];
        if (sel === ".nav-action") return [favActionBtn];
        return [];
      },
      addEventListener() {},
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(resolve(REPO, "jill/narnia/script.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "jill/narnia/script.js" },
  );
  await new Promise((r) => setTimeout(r, 15));

  assert.ok(!dressesGrid.innerHTML.includes("<script>"), "product name must be escaped");
  assert.ok(!dressesGrid.innerHTML.includes("<img src=x onerror"), "brand must be escaped");
  assert.ok(!dressesGrid.innerHTML.includes("javascript:"), "javascript: URL must not render");
  assert.ok(!dressesGrid.innerHTML.includes("<a "), "unsafe product_url must omit anchor tags");

  assert.equal(favBtnListeners.length, 1);
  favBtnListeners[0]({ preventDefault() {} });
  assert.ok(!favDrawerContent.innerHTML.includes("<script>"));
  assert.ok(!favDrawerContent.innerHTML.includes("javascript:"));

  assert.equal(hashLinkListeners.length, 1);
  assert.doesNotThrow(() => hashLinkListeners[0]({ preventDefault() {} }));
});
