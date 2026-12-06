/**
 * InfoPanel._highlightGlossaryTerms() built an HTML string from an
 * unescaped input and raw GLOSSARY definitions, then fed it to innerHTML at
 * five call sites (patent.description, keyFeatures, educational content).
 * First-party constants are safe today, but the helper treated its argument
 * as HTML: `<img src=x onerror=alert(1)>` passed through verbatim, and a
 * GLOSSARY definition containing `"` broke out of the aria-label attribute.
 *
 * The helper now escapes non-term text and the aria-label term/definition at
 * the helper itself (defense in depth at the sink's door), so a hostile
 * input renders as inert text and glossary highlights are unchanged.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { glossaryDefinition, highlightGlossaryTerms } from "../../patent-portfolio/components/info-panel.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("hostile markup in the input text is escaped, never emitted raw", () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const out = highlightGlossaryTerms(hostile);
  assert.ok(!out.includes(hostile), "raw hostile markup reached the HTML string");
  assert.ok(!out.includes("<img"), "a live <img tag reached the HTML string");
  assert.ok(out.includes("&lt;img"), "hostile markup should appear as inert text");
});

test("a hostile glossary definition cannot break out of the aria-label attribute", () => {
  const hostileGlossary = {
    EFE: 'def " onmouseover="alert(2) <script>alert(3)</script>',
  };
  const out = highlightGlossaryTerms("EFE", hostileGlossary);
  assert.ok(!out.includes('onmouseover="alert(2)'), "attribute breakout reached the HTML string");
  assert.ok(!out.includes("<script>"), "a live <script> tag reached the HTML string");
  assert.ok(out.includes("&quot;"), "the quote should be escaped inside the attribute");
  assert.ok(out.includes("&lt;script&gt;"), "markup in the definition should be inert text");
});

test("well-formed text renders glossary highlights unchanged (no over-refusal)", () => {
  const out = highlightGlossaryTerms("EFE guides the agent while CBF keeps h(x) safe");
  assert.match(out, /<span class="glossary-highlight" data-term="EFE"/);
  assert.match(out, /<span class="glossary-highlight" data-term="CBF"/);
  assert.ok(out.endsWith(" safe"), "non-term text must pass through verbatim");
});

test("text without glossary terms is escaped but otherwise untouched", () => {
  const out = highlightGlossaryTerms('Tom & Jerry <3 "quoted"');
  assert.equal(out, "Tom &amp; Jerry &lt;3 &quot;quoted&quot;");
});

test("inserted highlight markup is not re-matched (no nested spans)", () => {
  const out = highlightGlossaryTerms("EFE-CBF safety");
  const spans = out.match(/glossary-highlight/g) || [];
  assert.equal(spans.length, 1, "one term, one span: " + out);
});

test("inherited prototype keys are not glossary definitions (own-key guard)", () => {
  // The tooltip reads data-term back off the DOM and looks it up; an injected
  // .glossary-highlight node can name 'constructor'/'toString'. Without an
  // own-key check GLOSSARY['constructor'] is an inherited function the old
  // `if (!def) return` let through (a function is truthy).
  assert.equal(glossaryDefinition("constructor"), undefined);
  assert.equal(glossaryDefinition("toString"), undefined);
  assert.equal(glossaryDefinition("__proto__"), undefined);
  assert.match(glossaryDefinition("EFE"), /Expected Free Energy/);
  assert.equal(glossaryDefinition(null), undefined);
  assert.equal(glossaryDefinition(123), undefined);
});

test("highlight ignores non-string prototype/inherited members", () => {
  const hostileGlossary = Object.create({ evil: "<script>alert(1)</script>" });
  hostileGlossary.GOOD = "a real definition";
  const out = highlightGlossaryTerms("evil and GOOD", hostileGlossary);
  assert.ok(out.includes("evil"), "inherited key must not be highlighted");
  assert.match(out, /data-term="GOOD"/);
  assert.ok(!out.toLowerCase().includes("<script"), "inherited definition markup never emitted");
});

test("static leg: every innerHTML call site still routes through the helper", () => {
  const src = readFileSync(resolve(REPO, "patent-portfolio/components/info-panel.js"), "utf8");
  const sites = src.match(/innerHTML = this\._highlightGlossaryTerms/g) || [];
  assert.equal(sites.length, 5, "expected the 5 known call sites, found " + sites.length);
  assert.match(src, /export function highlightGlossaryTerms/);
});
