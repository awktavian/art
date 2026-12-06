// ART-H20 storage class — weather/i18n.js language adoption behind an
// inherited-member check.
//
// detectLanguage() read localStorage.getItem('preferredLanguage') and then
// tested `this.translations[storedLang]` — a bare inherited-member probe.
// Object.prototype is reachable: translations['constructor'] is the Object
// constructor function — truthy — so a hostile or corrupted row storing
// 'constructor' (or '__proto__') became currentLang. From there get() looked
// up this.translations['constructor']?.[key] — stringifying a function into
// the page — and setLang() would happily persist the same poison back.
//
// Cure, exactly the ART-H18 GLOSSARY precedent: one isSupportedLang() helper
// behind Object.prototype.hasOwnProperty.call(this.translations, lang),
// applied to BOTH detectLanguage branches, setLang, and the get() inner
// lookups. The language short-codes are an own-key map; nothing inherited
// counts as supported.
//
// Harness: weather/i18n.js is a browser script that boots itself
// (`new I18n()` + DOM-ready init). It is loaded in a node:vm context with
// navigator / localStorage / document / window stubs, and the instance is
// grabbed through an appended `globalThis.__i18n` export line (suffix only —
// shipped bytes untouched). Same loadBrowserLib technique as the sibling
// storage-hardening suites.

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");

function loadI18n({ storage = new Map(), browserLang = "en-US" } = {}) {
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const el = () => ({
    classList: { toggle() {}, add() {}, remove() {} },
    appendChild() {},
    setAttribute() {},
    querySelector: () => el(),
    addEventListener() {},
    style: {},
    textContent: "",
    innerHTML: "",
    options: [],
    value: "",
  });
  const documentStub = {
    readyState: "complete",
    addEventListener() {},
    documentElement: el(),
    body: el(),
    head: el(),
    createElement: () => el(),
    querySelector: () => null, // no .nav-links → no selector build
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  const context = vm.createContext({
    navigator: { language: browserLang },
    localStorage,
    document: documentStub,
    console,
    setTimeout,
    clearTimeout,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } },
    dispatchEvent: () => true,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Math,
    JSON,
    RegExp,
    Map,
    Set,
    Error,
    Promise,
    isNaN,
    isFinite,
    parseInt,
    parseFloat,
  });
  context.window = context;
  context.globalThis = context;
  const src = readFileSync(resolve(REPO, "weather/i18n.js"), "utf8");
  vm.runInContext(src + "\n;globalThis.__i18n = i18n;\n", context, { filename: "weather/i18n.js" });
  return { i18n: context.__i18n, storage, localStorage };
}

test("i18n door is present (STORAGE HELPERS marker)", () => {
  const src = readFileSync(resolve(REPO, "weather/i18n.js"), "utf8");
  assert.match(src, /isSupportedLang/, "the own-key helper is gone — the inherited-member probe is back");
});

test("detectLanguage never adopts a stored language that is only an inherited member", () => {
  for (const poison of ["constructor", "__proto__", "toString", "valueOf"]) {
    const { i18n } = loadI18n({ storage: new Map([["preferredLanguage", poison]]) });
    assert.ok(!i18n.isSupportedLang(poison), `${poison} claims to be supported`);
    assert.equal(
      i18n.currentLang,
      i18n.fallbackLang,
      `stored '${poison}' became currentLang via the prototype chain`,
    );
    const v = i18n.get("app_title");
    assert.equal(typeof v, "string");
    assert.ok(!v.includes("function"), `get() stringified an inherited member: ${v.slice(0, 60)}`);
  }
});

test("a legitimate stored preference is still adopted verbatim", () => {
  const own = Object.keys(loadI18n().i18n.translations).find((l) => l !== "en");
  assert.ok(own, "fixture: i18n ships at least one non-fallback language");
  const { i18n } = loadI18n({ storage: new Map([["preferredLanguage", own]]) });
  assert.equal(i18n.currentLang, own, "own-key stored language was refused");
});

test("detectLanguage's browser-language branch is own-key too", () => {
  // navigator.language "constructor-US" shortens to 'constructor' — the same
  // inherited-member probe guards the browser branch after the cure.
  const { i18n } = loadI18n({ browserLang: "constructor-US" });
  assert.equal(i18n.currentLang, i18n.fallbackLang, "navigator shortLang rode the prototype chain");
});

test("setLang refuses inherited-member languages and persists nothing", () => {
  const { i18n, storage } = loadI18n();
  const before = i18n.currentLang;
  assert.equal(i18n.setLang("constructor"), false, "setLang accepted an inherited member");
  assert.equal(i18n.currentLang, before, "currentLang moved despite the refusal");
  assert.notEqual(storage.get("preferredLanguage"), "constructor", "the poison was written back to storage");
  // Own-key language still works end-to-end.
  const own = Object.keys(i18n.translations).find((l) => l !== before);
  assert.equal(i18n.setLang(own), true, "setLang refused a legitimate own-key language");
  assert.equal(i18n.currentLang, own);
  assert.equal(storage.get("preferredLanguage"), own);
});

test("get() inner lookups stay on own keys even if currentLang is spoofed", () => {
  const { i18n } = loadI18n();
  i18n.currentLang = "constructor"; // simulate a state written by another path
  const v = i18n.get("app_title");
  assert.equal(typeof v, "string");
  assert.ok(!String(v).includes("function"), `spoofed lang leaked a function body: ${String(v).slice(0, 60)}`);
});
