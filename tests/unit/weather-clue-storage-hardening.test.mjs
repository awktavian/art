/**
 * Regression tests for the weather unit-pref stores and the clue secrets
 * store (ART-H13).
 *
 * The stores named by ART-H12 adopted persisted rows verbatim:
 *   weather/main.js   `weatherUnit` was adopted as any string and rendered
 *                     verbatim (`${temp}°${unitPref}`), so a junk row
 *                     displayed e.g. "21°bogus". `tempUnit` was adopted
 *                     the same way by UnitToggle: a junk row became
 *                     currentUnit, was written straight back by setUnit(),
 *                     dispatched as unitChanged, and rendered by
 *                     UnitToggle.format() as "°bogus" — with no button
 *                     active. (`weather_temp_unit` needs no helper: every
 *                     read compares === 'celsius'.)
 *   clue/mansion.js   readSecrets kept every string, including "" and
 *                     duplicates, so a polluted mansion_secrets row
 *                     inflated the "N secrets found" counter and was
 *                     re-saved verbatim by recordSecret on every new
 *                     secret. The same partial read was duplicated inline
 *                     in clue/index.html (the perception tool's
 *                     secrets_found field).
 *
 * Every read/write path now rebuilds a clean view through the
 * marker-delimited helpers. Well-formed rows round-trip unchanged.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const START = "// === STORAGE HELPERS (ART-H13) START ===";
const END = "// === STORAGE HELPERS END ===";
// vm-context objects carry a different realm prototype; normalize before comparing.
const norm = (v) => JSON.parse(JSON.stringify(v));

function loadHelpers(page) {
  const html = readFileSync(resolve(REPO, page), "utf8");
  const start = html.indexOf(START);
  const end = html.indexOf(END);
  assert.ok(start !== -1 && end !== -1 && end > start, `${page} must contain the STORAGE HELPERS block`);
  const context = vm.createContext({ console });
  vm.runInContext(html.slice(start, end), context, { filename: page });
  return { html, context };
}

// ---------------------------------------------------------------- weather
const WEATHER = "weather/main.js";

test("weather: cleanUnitPref keeps only 'C' and 'F', defaulting junk to 'C'", () => {
  const { context } = loadHelpers(WEATHER);
  assert.equal(norm(context.cleanUnitPref("F")), "F");
  assert.equal(norm(context.cleanUnitPref("C")), "C");
  for (const junk of ["celsius", "fahrenheit", "bogus", "", "f", " c ", null, undefined, 42, {}, []]) {
    assert.equal(norm(context.cleanUnitPref(junk)), "C", `row ${JSON.stringify(junk)} must fall back to C`);
  }
});

test("weather: cleanUnitPref honors an explicit fallback", () => {
  const { context } = loadHelpers(WEATHER);
  assert.equal(norm(context.cleanUnitPref("junk", "F")), "F");
  assert.equal(norm(context.cleanUnitPref("bogus", "bogus")), "C");
});

test("weather: unit read/write paths go through cleanUnitPref, not verbatim adoption", () => {
  const { html } = loadHelpers(WEATHER);
  assert.ok(!html.includes("const unitPref = localStorage.getItem('weatherUnit') || 'C';"), "verbatim weatherUnit read must be gone");
  assert.ok(!html.includes("this.currentUnit = localStorage.getItem('tempUnit') || 'C';"), "verbatim tempUnit read must be gone");
  assert.ok(!html.includes("localStorage.setItem('tempUnit', unit);"), "verbatim tempUnit write must be gone");
  assert.ok(html.includes("cleanUnitPref(localStorage.getItem('weatherUnit'))"), "weatherUnit read must clean the row");
  assert.ok(html.includes("cleanUnitPref(localStorage.getItem('tempUnit'))"), "tempUnit read must clean the row");
  assert.ok((html.match(/cleanUnitPref\(/g) || []).length >= 4, "cleanUnitPref must be wired into read and write");
});

// ---------------------------------------------------------------- clue
const CLUE_JS = "clue/mansion.js";
const CLUE_HTML = "clue/index.html";

for (const page of [CLUE_JS, CLUE_HTML]) {
  test(`${page}: cleanSecretIds keeps only the four known secrets, deduped`, () => {
    const { context } = loadHelpers(page);
    assert.deepEqual(norm(context.cleanSecretIds(["konami", "flames", "junk", 42, "", "konami", "passages"])), ["konami", "flames", "passages"]);
    assert.deepEqual(norm(context.cleanSecretIds("konami")), []);
    assert.deepEqual(norm(context.cleanSecretIds(null)), []);
    assert.deepEqual(norm(context.cleanSecretIds(["wadsworth", "konami"])), ["wadsworth", "konami"]);
  });
}

test("clue/mansion.js: read/write paths go through cleanSecretIds", () => {
  const { html } = loadHelpers(CLUE_JS);
  assert.ok(!html.includes("return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : [];"), "partial read path must be gone");
  assert.ok(!html.includes("JSON.stringify(state.secretsFound)"), "verbatim write path must be gone");
  assert.ok(html.includes("cleanSecretIds(parsed)"), "read path must clean the parsed row");
  assert.ok(html.includes("cleanSecretIds(state.secretsFound)"), "write path must persist only the clean view");
});

test("clue/index.html: inline secrets read goes through cleanSecretIds", () => {
  const { html } = loadHelpers(CLUE_HTML);
  assert.ok(!html.includes("secrets = parsed.filter(s => typeof s === 'string')"), "partial read path must be gone");
  assert.ok(html.includes("cleanSecretIds(JSON.parse(localStorage.getItem('mansion_secrets')"), "inline read must clean the parsed row");
});
