/**
 * Museum write-path hardening — unsanitised input must never reach the store.
 *
 * The read sides were hardened in museum-storage-hardening.test.mjs (load /
 * detectPreferences adopt only whitelisted, correctly-typed fields) and the
 * settings-menu write side in settings-menu-write-hardening.test.mjs. But the
 * two remaining museum storage modules still hand whatever they are told
 * straight to localStorage:
 *   - JourneyTracker._doSave persists `this.state` verbatim, so a direct
 *     state assignment (or a hostile in-memory field) reaches the store;
 *   - JourneyTracker.viewPatent / discoverSecret accept any truthy value as
 *     an id (a number or object lands in viewedPatents and later crashes
 *     getWingProgress, which calls id.match);
 *   - JourneyTracker.recordInteraction accepts any key that is not
 *     `undefined` on the interactions map — including `__proto__` and
 *     `constructor`;
 *   - JourneyTracker.updatePosition persists NaN / Infinity / string camera
 *     coordinates verbatim;
 *   - AccessibilityManager.savePreferences persists `this.settings`
 *     verbatim, so unknown keys, prototype keys and non-boolean flags a
 *     caller assigned directly reach the store.
 * Measured against the real modules before the fix (see findings).
 *
 * Each leg below drives the public write methods (or _doSave /
 * savePreferences directly, bypassing the throttle) and asserts the stored
 * row stays clean — or, for well-formed writes, still works.
 */
import assert from "node:assert/strict";
import test from "node:test";

// --- browser-global mocks, installed before the modules are imported ------
function makeLocalStorage(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    _store: store,
  };
}
function makeWindow() {
  const mq = { matches: false, addEventListener() {} };
  return { matchMedia: () => mq, addEventListener() {} };
}

globalThis.window = makeWindow();
globalThis.document = { addEventListener() {}, createElement: () => ({}) };
globalThis.localStorage = makeLocalStorage();

const { JourneyTracker } = await import(
  "../../patent-portfolio/lib/journey-tracker.js"
);
const { AccessibilityManager } = await import(
  "../../patent-portfolio/lib/accessibility.js"
);

function freshTracker() {
  globalThis.localStorage = makeLocalStorage();
  return new JourneyTracker();
}
function storedJourneyRow() {
  const raw = globalThis.localStorage.getItem("kagami-museum");
  return raw === null ? null : JSON.parse(raw);
}
function freshA11y() {
  globalThis.localStorage = makeLocalStorage();
  return new AccessibilityManager();
}
function storedA11yRow() {
  const raw = globalThis.localStorage.getItem("museum-accessibility");
  return raw === null ? null : JSON.parse(raw);
}

const KNOWN_INTERACTIONS = ["click", "dwell", "gesture", "teleport"].sort();
const A11Y_KEYS = [
  "highContrast",
  "reducedMotion",
  "largeText",
  "screenReaderMode",
  "keyboardOnly",
  "voiceNavigation",
].sort();

// ---------------------------------------------------------------------------
// JourneyTracker: public write methods refuse non-string / unknown input
// ---------------------------------------------------------------------------

test("journey-write: viewPatent refuses non-string ids and they reach no store", () => {
  for (const hostile of [42, null, undefined, {}, ["P1-001"], true, ""]) {
    const t = freshTracker();
    t.viewPatent(hostile);
    assert.deepEqual(
      t.state.viewedPatents,
      [],
      `id ${JSON.stringify(hostile)} must not be adopted`,
    );
    assert.doesNotThrow(
      () => t.getWingProgress(),
      `id ${JSON.stringify(hostile)} must not crash getWingProgress`,
    );
  }
});

test("journey-write: discoverSecret refuses non-string ids", () => {
  for (const hostile of [7, null, undefined, {}, ["secret-1"], false, ""]) {
    const t = freshTracker();
    t.discoverSecret(hostile);
    assert.deepEqual(
      t.state.discoveredSecrets,
      [],
      `id ${JSON.stringify(hostile)} must not be adopted`,
    );
  }
});

test("journey-write: recordInteraction refuses prototype and unknown keys", () => {
  for (const hostile of ["__proto__", "constructor", "toString", "evil", 42, null, ""]) {
    const t = freshTracker();
    t.recordInteraction(hostile);
    assert.deepEqual(
      Object.keys(t.state.interactions).sort(),
      KNOWN_INTERACTIONS,
      `type ${JSON.stringify(hostile)} must not be adopted`,
    );
    assert.equal({}.polluted, undefined, "Object.prototype must stay clean");
  }
});

test("journey-write: updatePosition refuses non-finite / non-numeric coordinates", () => {
  const t = freshTracker();
  const before = { ...t.state.currentPosition };
  for (const hostile of [
    { position: { x: NaN, y: 1, z: 1 }, rotation: { x: 0, y: 0 } },
    { position: { x: Infinity, y: 1, z: 1 }, rotation: { x: 0, y: 0 } },
    { position: { x: "5", y: 1, z: 1 }, rotation: { x: 0, y: 0 } },
    { position: { x: 1, y: 1, z: 1 }, rotation: { x: null, y: 0 } },
    { position: null, rotation: { x: 0, y: 0 } },
    null,
  ]) {
    assert.doesNotThrow(() => t.updatePosition(hostile));
  }
  assert.deepEqual(t.state.currentPosition, before);
  for (const v of Object.values(t.state.currentPosition)) {
    assert.ok(Number.isFinite(v), "position must stay finite");
  }
});

test("journey-write: well-formed writes still apply (no over-refusal)", () => {
  const t = freshTracker();
  t.viewPatent("P1-001");
  assert.deepEqual(t.state.viewedPatents, ["P1-001"]);
  t.discoverSecret("secret-1");
  assert.deepEqual(t.state.discoveredSecrets, ["secret-1"]);
  t.recordInteraction("click");
  assert.equal(t.state.interactions.click, 1);
  t.updatePosition({
    position: { x: 1.234, y: 1.6, z: 8.999 },
    rotation: { x: 0.1, y: 0.2 },
  });
  assert.deepEqual(t.state.currentPosition, { x: 1.23, y: 1.6, z: 9 });
  assert.doesNotThrow(() => t.getWingProgress());
});

// ---------------------------------------------------------------------------
// JourneyTracker: _doSave sanitises at the store boundary
// ---------------------------------------------------------------------------

test("journey-write: _doSave sanitises directly-polluted state before storing", () => {
  const t = freshTracker();
  // Simulate a caller assigning hostile state directly, then saving.
  t.state = {
    ...t.state,
    totalVisits: "many",
    totalTimeSeconds: NaN,
    viewedPatents: [42, "P1-001", null],
    discoveredSecrets: "oops",
    visitedWings: { spark: "yes", __proto__: { polluted: true } },
    interactions: { click: "lots", evil: 1 },
    wingTime: null,
    favoriteWing: 42,
    interactionStyle: "<script>alert(1)</script>",
    preferredPace: "warp",
    sessions: "oops",
    currentSession: { start: "now", path: [42, "rotunda"], patentsViewed: "1", secretsFound: null },
    evilKey: true,
  };
  t._doSave();
  const row = storedJourneyRow();
  assert.notEqual(row, null);
  assert.equal(row.totalVisits, 1, "non-numeric totalVisits falls back to the default");
  assert.equal(row.totalTimeSeconds, 0);
  assert.deepEqual(row.viewedPatents, ["P1-001"]);
  assert.deepEqual(row.discoveredSecrets, []);
  assert.deepEqual(Object.keys(row.visitedWings).sort(), [
    "beacon", "crystal", "flow", "forge", "grove", "nexus", "rotunda", "spark",
  ]);
  assert.equal(row.visitedWings.spark, false, "non-boolean visitedWings value dropped");
  assert.deepEqual(Object.keys(row.interactions).sort(), KNOWN_INTERACTIONS);
  assert.equal(row.interactions.click, 0);
  assert.equal(row.favoriteWing, null);
  assert.equal(row.interactionStyle, "explorer");
  assert.equal(row.preferredPace, "medium");
  assert.ok(Array.isArray(row.sessions));
  assert.equal(row.evilKey, undefined, "unknown keys are never persisted");
  assert.equal({}.polluted, undefined, "Object.prototype must stay clean");
  // The persisted row must reload cleanly.
  const reloaded = new JourneyTracker();
  assert.deepEqual(reloaded.state.viewedPatents, ["P1-001"]);
  assert.doesNotThrow(() => reloaded.getWingProgress());
});

test("journey-write: rows written by the hardened write path round-trip (no over-refusal)", () => {
  const t = freshTracker();
  t.viewPatent("P2-A1");
  t.discoverSecret("secret-9");
  t.recordInteraction("dwell");
  t._doSave();
  const reloaded = new JourneyTracker();
  assert.deepEqual(reloaded.state.viewedPatents, ["P2-A1"]);
  assert.deepEqual(reloaded.state.discoveredSecrets, ["secret-9"]);
  assert.equal(reloaded.state.interactions.dwell, 1);
});

// ---------------------------------------------------------------------------
// AccessibilityManager: savePreferences sanitises at the store boundary
// ---------------------------------------------------------------------------

test("accessibility-write: savePreferences sanitises directly-polluted settings before storing", () => {
  const a = freshA11y();
  a.settings = {
    highContrast: "yes",
    largeText: true,
    reducedMotion: 1,
    evilKey: true,
    __proto__: { polluted: true },
  };
  a.savePreferences();
  const row = storedA11yRow();
  assert.notEqual(row, null);
  assert.deepEqual(Object.keys(row).sort(), ["largeText"]);
  assert.equal(row.largeText, true, "a well-formed boolean still persists");
  assert.equal({}.polluted, undefined, "Object.prototype must stay clean");
});

test("accessibility-write: a well-formed savePreferences still persists (no over-refusal)", () => {
  const a = freshA11y();
  a.settings.highContrast = true;
  a.settings.largeText = true;
  a.savePreferences();
  const row = storedA11yRow();
  assert.equal(row.highContrast, true);
  assert.equal(row.largeText, true);
  assert.equal(row.reducedMotion, false);
});

test("accessibility-write: rows written by the hardened write path reload cleanly", () => {
  const a = freshA11y();
  a.settings.highContrast = true;
  a.settings.voiceNavigation = true;
  a.savePreferences();
  const reloaded = new AccessibilityManager();
  assert.equal(reloaded.settings.highContrast, true);
  assert.equal(reloaded.settings.voiceNavigation, true);
});
