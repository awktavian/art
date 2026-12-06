/**
 * InfoPanel.show() cross-reference builder built each related-patent item's
 * innerHTML from a template literal interpolating rel.name and rel.colony
 * raw. The related rows come from the frozen first-party PATENTS constants
 * today, but the helper treated its argument as HTML exactly like the
 * _highlightGlossaryTerms sink cured in ART-H18: `<img src=x onerror=…>` in a
 * name passed through verbatim, and the colony dot looked `colonyHexMap[rel.colony]`
 * up through the prototype chain, so a `constructor`/`toString` colony value
 * stringified an inherited function into the style attribute instead of
 * falling back to the default hex (same edge as the GLOSSARY['constructor']
 * leg in ART-H18).
 *
 * The builder is now the exported pure helper crossRefItemHtml(): name and
 * wing text through escapeHtml, colony hex via own-key lookup against the
 * allowlist with the crystal default as fallback.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { crossRefItemHtml } from "../../patent-portfolio/components/info-panel.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = readFileSync(resolve(REPO, "patent-portfolio/components/info-panel.js"), "utf8");

test("hostile rel.name cannot reach the HTML string raw", () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const out = crossRefItemHtml({ name: hostile, colony: 'forge' });
  assert.ok(!out.includes(hostile), "raw hostile markup reached the HTML string");
  assert.ok(!out.includes("<img"), "a live <img tag reached the HTML string");
  assert.ok(out.includes("&lt;img"), "hostile name should appear as inert text");
});

test("a quote-bearing name cannot break out of the span", () => {
  const breakout = '</span><script>alert(1)</script>';
  const out = crossRefItemHtml({ name: breakout, colony: 'spark' });
  assert.ok(!out.includes("<script>"), "tag breakout reached the HTML string");
  assert.match(out, /&lt;\/span&gt;&lt;script&gt;/);
});

test("allowlisted colony hexes still render (no over-refusal)", () => {
  const out = crossRefItemHtml({ name: 'Wave Collapse Engine', colony: 'forge' });
  assert.match(out, /style="background:#D4AF37"/);
  assert.match(out, /<span class="cross-ref-name">Wave Collapse Engine<\/span>/);
  assert.match(out, /<span class="cross-ref-wing">forge<\/span>/);
});

test("prototype keys are not colony hexes (own-key guard)", () => {
  // Same edge ART-H18 closed for GLOSSARY: map['constructor'] is an inherited
  // function, truthy, so the old `|| fallback` never fired and the function
  // source landed in the style attribute.
  for (const colony of ['constructor', 'toString', '__proto__', 'valueOf']) {
    const out = crossRefItemHtml({ name: 'X', colony });
    assert.match(out, /style="background:#67D4E4"/, `${colony} must fall back to the default hex`);
    assert.ok(!out.includes("function"), "inherited function must never be stringified: " + colony);
    assert.ok(!out.includes("[native code]"), "native function source leaked into the item");
  }
});

test("unknown colony falls back, hostile colony text is escaped", () => {
  const out = crossRefItemHtml({ name: 'X', colony: '<b>nexus</b>' });
  assert.match(out, /style="background:#67D4E4"/, "unknown colony takes the default hex");
  assert.ok(!out.includes("<b>nexus</b>"), "raw colony markup reached the wing span");
  assert.match(out, /<span class="cross-ref-wing">&lt;b&gt;nexus&lt;\/b&gt;<\/span>/);
});

test("non-string name/colony values do not crash and cannot inject", () => {
  const out = crossRefItemHtml({ name: 12345, colony: null });
  assert.match(out, /cross-ref-name">12345</);
  assert.match(out, /style="background:#67D4E4"/);
  assert.match(out, /<span class="cross-ref-wing"><\/span>/);
});

test("static leg: show() builds items through the helper, no raw rel interpolation", () => {
  assert.match(SRC, /item\.innerHTML = crossRefItemHtml\(rel\);/, "show() must route through the helper");
  assert.ok(
    !/<span class="cross-ref-name">\$\{rel\.name\}<\/span>/.test(SRC),
    "a raw ${rel.name} interpolation still exists in the source"
  );
  assert.match(SRC, /export function crossRefItemHtml/);
});
