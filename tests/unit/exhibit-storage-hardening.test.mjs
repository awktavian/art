/**
 * Regression tests for the standalone-exhibit localStorage read paths:
 * the-attic.html, kagami-memo-dec28.html, obs-studio.html, kagami-setup.html.
 *
 * These pages adopted their persisted rows verbatim:
 *   visits: parseInt(localStorage.getItem('..._visits') || '0') + 1
 *   secrets: JSON.parse(localStorage.getItem('..._secrets') || '[]')
 *   saved = JSON.parse(localStorage.getItem(key) || '[]')   (checklist)
 *
 * A polluted row therefore (a) threw on malformed JSON and killed the whole
 * inline script, (b) crashed .includes/.push when the row was a JSON
 * non-array, (c) inflated the displayed secrets count with junk entries that
 * were then re-saved verbatim on the next unlock, and (d) turned the visit
 * counter into NaN or a negative number that was written straight back.
 *
 * The read paths now go through readStoredVisits / readStoredSecrets /
 * readStoredChecklist helpers (between the STORAGE HELPERS markers in each
 * page): only known secret keys / in-range checklist indices survive, and
 * only a digits-only safe-integer visit count is adopted. Well-formed rows
 * round-trip unchanged (no over-refusal), pinned below.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const START = "// === STORAGE HELPERS (ART-H7) START ===";
const END = "// === STORAGE HELPERS END ===";

function makeStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    dump: (k) => store.get(k),
  };
}

/** Run the page's marker-delimited helper block in a vm with stub storage. */
function loadHelpers(pageFile, storage) {
  const html = readFileSync(resolve(REPO, pageFile), "utf8");
  const start = html.indexOf(START);
  const end = html.indexOf(END);
  assert.ok(start !== -1 && end !== -1 && end > start, `${pageFile} must contain the STORAGE HELPERS block`);
  const block = html.slice(start, end);
  const context = vm.createContext({ localStorage: storage, console });
  vm.runInContext(block, context, { filename: pageFile });
  return { html, context };
}

const SECRETS_PAGES = [
  { file: "the-attic.html", visitsKey: "attic_visits", secretsKey: "attic_secrets", stateKey: "secretsFound", known: ["watch", "konami"] },
  { file: "kagami-memo-dec28.html", visitsKey: "kagami_memo_visits", secretsKey: "kagami_memo_secrets", stateKey: "secrets", known: ["kanji_cycle", "konami"] },
  { file: "obs-studio.html", visitsKey: "kagami_obs_visits", secretsKey: "kagami_obs_secrets", stateKey: "secrets", known: ["kanji_cycle", "robert", "family"] },
];

for (const page of SECRETS_PAGES) {
  test(`${page.file}: state init reads visits/secrets through the helpers, not verbatim`, () => {
    const { html } = loadHelpers(page.file, makeStorage());
    assert.ok(html.includes(`visits: readStoredVisits('${page.visitsKey}') + 1`), "visits must come from readStoredVisits");
    assert.ok(html.includes(`${page.stateKey}: readStoredSecrets('${page.secretsKey}')`), "secrets must come from readStoredSecrets");
    assert.ok(!html.includes(`JSON.parse(localStorage.getItem('${page.secretsKey}')`), "raw JSON.parse of the secrets row must be gone");
    assert.ok(!html.includes(`parseInt(localStorage.getItem('${page.visitsKey}')`), "raw parseInt of the visits row must be gone");
  });

  test(`${page.file}: readStoredSecrets keeps only known keys, first-seen order`, () => {
    const storage = makeStorage({
      [page.secretsKey]: JSON.stringify([page.known[0], 42, null, true, { x: 1 }, ["nested"], "", "bogus-secret", page.known[0], ...page.known.slice(1)]),
    });
    const { context } = loadHelpers(page.file, storage);
    assert.deepEqual(Array.from(context.readStoredSecrets(page.secretsKey)), page.known);
  });

  test(`${page.file}: readStoredSecrets falls back to [] for non-array rows and malformed JSON`, () => {
    for (const raw of ['{"a":1}', '"kanji_cycle"', "42", "null", "[unclosed", "not json at all"]) {
      const { context } = loadHelpers(page.file, makeStorage({ [page.secretsKey]: raw }));
      assert.deepEqual(Array.from(context.readStoredSecrets(page.secretsKey)), [], `row ${raw} must fall back to []`);
    }
    const { context } = loadHelpers(page.file, makeStorage());
    assert.deepEqual(Array.from(context.readStoredSecrets(page.secretsKey)), []);
  });

  test(`${page.file}: readStoredSecrets preserves a well-formed row unchanged`, () => {
    const storage = makeStorage({ [page.secretsKey]: JSON.stringify(page.known) });
    const { context } = loadHelpers(page.file, storage);
    assert.deepEqual(Array.from(context.readStoredSecrets(page.secretsKey)), page.known);
  });

  test(`${page.file}: readStoredVisits adopts only digits-only safe integers`, () => {
    const cases = new Map([
      ["3", 3],
      ["0", 0],
      ["007", 7],
      ["abc", 0],
      ["-5", 0],
      ["3.5", 0],
      ["12abc", 0],
      ["", 0],
      ["99999999999999999999999999", 0],
      [null, 0],
    ]);
    for (const [raw, expected] of cases) {
      const storage = raw === null ? makeStorage() : makeStorage({ [page.visitsKey]: raw });
      const { context } = loadHelpers(page.file, storage);
      assert.equal(context.readStoredVisits(page.visitsKey), expected, `visits row ${JSON.stringify(raw)} must read as ${expected}`);
    }
  });

  test(`${page.file}: a polluted secrets row cannot inflate the count or be re-saved`, () => {
    const storage = makeStorage({
      [page.secretsKey]: JSON.stringify([page.known[0], 42, null, "bogus-secret", page.known[0]]),
    });
    const { context } = loadHelpers(page.file, storage);
    const clean = Array.from(context.readStoredSecrets(page.secretsKey));
    assert.equal(clean.length, 1, "only the one known key may be counted");
    // The page re-saves state.secrets verbatim on unlock; the clean view is
    // what must reach the store.
    storage.setItem(page.secretsKey, JSON.stringify(clean));
    assert.deepEqual(JSON.parse(storage.dump(page.secretsKey)), [page.known[0]]);
  });
}

test("kagami-setup.html: checklist read goes through readStoredChecklist", () => {
  const { html } = loadHelpers("kagami-setup.html", makeStorage());
  assert.ok(html.includes("const saved = readStoredChecklist(key, items.length);"), "saved must come from readStoredChecklist");
  assert.ok(!html.includes("JSON.parse(localStorage.getItem(key)"), "raw JSON.parse of the checklist row must be gone");
});

test("kagami-setup.html: readStoredChecklist keeps only in-range integer indices", () => {
  const storage = makeStorage({
    "claude-setup-checklist": JSON.stringify([0, 2, 2, -1, 5, 99, 1.5, "3", null, true, { x: 1 }, [1]]),
  });
  const { context } = loadHelpers("kagami-setup.html", storage);
  assert.deepEqual(Array.from(context.readStoredChecklist("claude-setup-checklist", 5)), [0, 2]);
});

test("kagami-setup.html: readStoredChecklist falls back to [] for non-array rows and malformed JSON", () => {
  for (const raw of ['{"a":1}', '"0"', "42", "null", "[unclosed"]) {
    const { context } = loadHelpers("kagami-setup.html", makeStorage({ "claude-setup-checklist": raw }));
    assert.deepEqual(Array.from(context.readStoredChecklist("claude-setup-checklist", 5)), [], `row ${raw} must fall back to []`);
  }
  const { context } = loadHelpers("kagami-setup.html", makeStorage());
  assert.deepEqual(Array.from(context.readStoredChecklist("claude-setup-checklist", 5)), []);
});

test("kagami-setup.html: readStoredChecklist preserves a well-formed row unchanged", () => {
  const storage = makeStorage({ "claude-setup-checklist": JSON.stringify([0, 1, 4]) });
  const { context } = loadHelpers("kagami-setup.html", storage);
  assert.deepEqual(Array.from(context.readStoredChecklist("claude-setup-checklist", 5)), [0, 1, 4]);
});
