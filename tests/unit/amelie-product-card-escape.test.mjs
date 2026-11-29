/**
 * KGF-ART-RISK-15c570 — amelie/script.js createProductCard XSS escape.
 *
 * gallery.json is the data source (amelie/scripts/curate_amelie.py writes it);
 * live values are https today, but nothing in the pipeline constrains them.
 * Before this lane, product.name/description/price_display/brand/badge and
 * product.local_image were interpolated raw into innerHTML, and
 * product.product_url raw into href (card link + modal `.href =`), with no
 * scheme check — a `javascript:` url or a `<script>` in a name executed.
 * The images `src` path built from local_image was likewise unescaped inside
 * an attribute.
 *
 * THE LAW NOW: every product/formula field interpolated into HTML passes
 * escapeHtml(); a product_url is emitted only when new URL() parses it and
 * its protocol is exactly http:/https:, otherwise the link is omitted (card)
 * or its href removed (modal) — never an empty <a href="">.
 *
 * HARNESS (same convention as amelie-category-source.test.mjs): the shipped
 * script is a plain <script>, run in a vm with stub document/fetch; then
 * createProductCard / renderOutfitFormulas / openProductModal are driven
 * directly off the vm context. AMELIE_SCRIPT_PATH overrides the script under
 * test for the fails-before control (base bytes from `git show 9cf69a2:...`).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const SCRIPT_PATH = process.env.AMELIE_SCRIPT_PATH
  ? resolve(repo, process.env.AMELIE_SCRIPT_PATH)
  : join(repo, "amelie/script.js");

function elementStub(extra = {}) {
  const classes = new Set();
  const el = {
    innerHTML: "",
    textContent: "",
    href: "",
    src: "",
    alt: "",
    hidden: false,
    dataset: {},
    style: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    remove() {},
    scrollIntoView() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    attrs: {},
    querySelector: () => elementStub(),
    querySelectorAll: () => [],
    closest: () => null,
    ...extra,
  };
  return el;
}

async function loadScript(data) {
  const grids = new Map();
  const formulasGrid = elementStub();
  const likedGrid = elementStub();
  const likedSection = elementStub();
  const modalParts = new Map();
  const modal = elementStub({
    dataset: {},
    querySelector: (sel) => {
      if (!modalParts.has(sel)) modalParts.set(sel, elementStub());
      return modalParts.get(sel);
    },
  });
  const documentStub = {
    readyState: "complete",
    addEventListener() {},
    createElement: () => elementStub(),
    getElementById: (id) => (id === "product-modal" ? modal : elementStub()),
    body: elementStub(),
    querySelector: (sel) => {
      if (sel === ".formulas-grid") return formulasGrid;
      if (sel === ".liked-grid") return likedGrid;
      if (sel === ".liked-section") return likedSection;
      if (sel === "#product-modal") return modal;
      if (sel === ".products-grid" || sel.startsWith(".products-grid[")) {
        const m = sel.match(/data-category="([^"]+)"/);
        const cat = m ? m[1] : "le-style-parisien";
        if (!grids.has(cat)) grids.set(cat, elementStub({ dataset: { category: cat } }));
        return grids.get(cat);
      }
      return elementStub();
    },
    querySelectorAll: (sel) => {
      if (sel === ".products-grid[data-category]") return [...grids.values()];
      return [];
    },
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document: documentStub,
    window: {},
    navigator: { userAgent: "node" },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {}, clear() {} },
    fetch: async () => ({ ok: true, json: async () => structuredClone(data) }),
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    setTimeout: () => 0,
    clearTimeout() {},
    URL,
    URLSearchParams,
    structuredClone,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.runInContext(readFileSync(SCRIPT_PATH, "utf8"), vm.createContext(sandbox), {
    filename: "amelie/script.js",
  });
  await sandbox.loadGalleryData();
  return { sandbox, formulasGrid, modalParts };
}

const evilProduct = {
  id: `x' onclick='alert(1)`,
  name: `<script>alert(1)</script>`,
  brand: `"><img src=x onerror=alert(1)>`,
  category: "le-style-parisien",
  price_display: `<b>$9</b>`,
  description: `</p><svg onload=alert(1)>`,
  badge: `</span><script>alert(2)</script>`,
  local_image: `a.jpg" onerror="alert(3)`,
  product_url: "javascript:alert(4)",
  maker: `<i>Maker</i>`,
  material: `x & y`,
  size_required: `L`,
};

const cleanProduct = {
  id: "repetto-ballerina",
  name: "Repetto Ballerina",
  brand: "Repetto",
  category: "les-pantalons",
  price_display: "$195",
  description: "Soft leather",
  badge: "Jill's Pick",
  local_image: "repetto.jpg",
  product_url: "https://example.com/x",
};

test("X1 product text fields are escaped in the card HTML", async () => {
  const { sandbox } = await loadScript({ products: [], outfit_formulas: [], meta: {} });
  const html = sandbox.createProductCard(evilProduct);
  assert.ok(!html.includes("<script>"), "raw <script> reached the card HTML");
  assert.ok(html.includes("&lt;script&gt;"), "escaped script tag missing");
  assert.ok(!html.includes("<img src=x onerror"), "raw brand/img reached the card HTML");
  assert.ok(html.includes("&lt;img"), "escaped brand missing");
  assert.ok(!html.includes("<svg onload"), "raw description/svg reached the card HTML");
  assert.ok(html.includes("&lt;/p&gt;"), "escaped description missing");
  assert.ok(!html.includes("<b>$9</b>"), "raw price reached the card HTML");
  assert.ok(html.includes("&lt;b&gt;$9&lt;/b&gt;"), "escaped price missing");
  assert.ok(!html.includes(`onerror="alert(3)"`), "raw local_image broke out of src attribute");
  assert.ok(html.includes("&quot;"), "escaped quote missing from attribute interpolation");
  assert.ok(!html.includes(`onclick='alert(1)'`), "raw id broke out of the onclick attribute");
});

test("X2 a javascript: product_url is not emitted as a link; https is", async () => {
  const { sandbox } = await loadScript({ products: [], outfit_formulas: [], meta: {} });
  const evilHtml = sandbox.createProductCard(evilProduct);
  assert.ok(!evilHtml.includes("javascript:"), "javascript: url reached the card HTML");
  assert.ok(!evilHtml.includes("<a href="), "a link was emitted for a javascript: url");
  const cleanHtml = sandbox.createProductCard(cleanProduct);
  assert.ok(
    cleanHtml.includes(`<a href="https://example.com/x"`),
    "an allowlisted https url must still render as a link",
  );
});

test("X3 data:, protocol-relative and garbage urls are also refused", async () => {
  const { sandbox } = await loadScript({ products: [], outfit_formulas: [], meta: {} });
  for (const url of ["data:text/html,<script>alert(1)</script>", "//evil.example/x", "not a url", "", "vbscript:msgbox(1)", "http:"]) {
    const html = sandbox.createProductCard({ ...cleanProduct, product_url: url });
    assert.ok(!html.includes("<a href="), `url ${JSON.stringify(url)} produced a link`);
  }
});

test("X4 outfit formula fields are escaped", async () => {
  const data = {
    products: [evilProduct],
    outfit_formulas: [
      {
        name: `<script>f()</script>`,
        description: `d <b>`,
        mood: `</div><svg onload=alert(1)>`,
        products: [evilProduct.id],
      },
    ],
    meta: {},
  };
  const { sandbox, formulasGrid } = await loadScript(data);
  sandbox.renderOutfitFormulas();
  const html = formulasGrid.innerHTML;
  assert.ok(!html.includes("<script>"), "raw formula name reached the HTML");
  assert.ok(html.includes("&lt;script&gt;"), "escaped formula name missing");
  assert.ok(!html.includes("<svg onload"), "raw formula mood reached the HTML");
  assert.ok(!html.includes("<script>alert(1)</script>"), "raw product name in formula items");
});

test("X5 the modal never assigns a javascript: href and escapes meta", async () => {
  const data = {
    products: [evilProduct, cleanProduct],
    outfit_formulas: [],
    meta: {},
  };
  const { sandbox, modalParts } = await loadScript(data);
  sandbox.openProductModal(evilProduct.id);
  const link = modalParts.get(".modal-link");
  assert.ok(link, "modal link element was never queried");
  assert.ok(
    !String(link.href ?? "").startsWith("javascript:"),
    `modal href was set to ${JSON.stringify(link.href)}`,
  );
  const maker = modalParts.get(".modal-maker");
  assert.ok(!maker.innerHTML.includes("<i>Maker</i>"), "raw maker reached modal innerHTML");
  assert.ok(maker.innerHTML.includes("&lt;i&gt;"), "escaped maker missing");
  assert.ok(maker.innerHTML.includes("x &amp; y") || modalParts.get(".modal-material").innerHTML.includes("&amp;"), "escaped material missing");
});

test("X6 clean data still renders verbatim (no over-escaping)", async () => {
  const { sandbox } = await loadScript({ products: [], outfit_formulas: [], meta: {} });
  const html = sandbox.createProductCard(cleanProduct);
  assert.ok(html.includes("Repetto Ballerina"));
  assert.ok(html.includes("Soft leather"));
  assert.ok(html.includes("$195"));
  assert.ok(html.includes("./images/repetto.jpg"));
});
