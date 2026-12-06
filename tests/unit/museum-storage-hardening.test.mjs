/**
 * Museum storage hardening — corrupt / prototype localStorage must not crash
 * the render path.
 *
 * patent-portfolio/lib/journey-tracker.js used to merge persisted state with
 * a wholesale spread (`{ ...getDefaultState(), ...parsed }`), and
 * patent-portfolio/lib/accessibility.js used `Object.assign(this.settings,
 * parsed)`. A single corrupt row (a string where an array belongs, a null
 * where an object belongs, a `__proto__` key, a non-boolean where a flag
 * belongs) then crashed the museum render loop: `viewedPatents.filter`,
 * `Object.entries(wingTime)`, `viewedPatents.push`, `sessions.push`, … — or
 * silently changed the settings object's prototype.
 *
 * Each leg below is measured against the real module: seed localStorage with
 * the corrupt row, construct the manager, then exercise the exact methods
 * the render loop calls and assert they return sane defaults instead of
 * throwing, and that no prototype was adopted.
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

function seedJourney(row) {
  globalThis.localStorage = makeLocalStorage(
    row === undefined ? {} : { "kagami-museum": JSON.stringify(row) },
  );
}
function seedA11y(row) {
  globalThis.localStorage = makeLocalStorage(
    row === undefined ? {} : { "museum-accessibility": JSON.stringify(row) },
  );
}

// --------------------------------------------------------------------------
// JourneyTracker
// --------------------------------------------------------------------------

test("journey-tracker: non-array viewedPatents falls back to [] and render methods do not throw", () => {
  seedJourney({ viewedPatents: "not-an-array", totalVisits: 3 });
  const t = new JourneyTracker();
  assert.deepEqual(t.state.viewedPatents, []);
  assert.doesNotThrow(() => t.viewPatent("P1-001"));
  assert.deepEqual(t.state.viewedPatents, ["P1-001"]);
  assert.doesNotThrow(() => t.getWingProgress());
  assert.doesNotThrow(() => t.getPersonalization());
  assert.doesNotThrow(() => t.getStats());
});

test("journey-tracker: null wingTime / interactions / visitedWings fall back to default objects", () => {
  seedJourney({ wingTime: null, interactions: null, visitedWings: null });
  const t = new JourneyTracker();
  assert.equal(typeof t.state.wingTime, "object");
  assert.notEqual(t.state.wingTime, null);
  assert.doesNotThrow(() => t._updatePreferences());
  assert.doesNotThrow(() => t.recordInteraction("click"));
  assert.doesNotThrow(() => t._setCurrentZone("spark"));
  assert.doesNotThrow(() => t.getWingProgress());
});

test("journey-tracker: non-array sessions / viewedPatents entries are sanitised", () => {
  seedJourney({
    sessions: "oops",
    viewedPatents: [42, null, {}, "P2-A1"],
    discoveredSecrets: [7, "secret-1"],
  });
  const t = new JourneyTracker();
  assert.ok(Array.isArray(t.state.sessions));
  assert.deepEqual(t.state.viewedPatents, ["P2-A1"]);
  assert.deepEqual(t.state.discoveredSecrets, ["secret-1"]);
  assert.doesNotThrow(() => t.endSession());
});

test("journey-tracker: prototype keys in persisted rows are never adopted", () => {
  seedJourney(
    JSON.parse(
      '{"__proto__":{"polluted":true},"visitedWings":{"__proto__":{"polluted":true},"spark":true},"viewedPatents":["P1-001"]}',
    ),
  );
  const t = new JourneyTracker();
  assert.equal({}.polluted, undefined, "Object.prototype must stay clean");
  assert.equal(t.state.polluted, undefined);
  assert.equal(t.state.visitedWings.polluted, undefined);
  assert.equal(t.state.visitedWings.spark, true);
  assert.doesNotThrow(() => t.getWingProgress());
});

test("journey-tracker: non-finite / wrong-typed numbers fall back to defaults", () => {
  seedJourney({
    totalVisits: "many",
    totalTimeSeconds: "a while",
    firstVisit: "yesterday",
  });
  const t = new JourneyTracker();
  assert.equal(typeof t.state.totalVisits, "number");
  assert.ok(Number.isFinite(t.state.totalVisits));
  assert.equal(typeof t.state.totalTimeSeconds, "number");
  assert.ok(Number.isFinite(t.state.totalTimeSeconds));
  assert.doesNotThrow(() => t.getStats());
});

test("journey-tracker: a well-formed persisted row still restores (no over-refusal)", () => {
  seedJourney({
    totalVisits: 5,
    totalTimeSeconds: 120,
    viewedPatents: ["P1-001", "P2-A1"],
    visitedWings: {
      spark: true,
      forge: false,
      flow: false,
      nexus: false,
      beacon: false,
      grove: false,
      crystal: false,
      rotunda: true,
    },
  });
  const t = new JourneyTracker();
  // load() bumps totalVisits for the new session
  assert.equal(t.state.totalVisits, 6);
  assert.deepEqual(t.state.viewedPatents, ["P1-001", "P2-A1"]);
  assert.equal(t.state.visitedWings.spark, true);
  assert.equal(t.state.totalTimeSeconds, 120);
});

// --------------------------------------------------------------------------
// AccessibilityManager
// --------------------------------------------------------------------------

const A11Y_KEYS = [
  "highContrast",
  "reducedMotion",
  "largeText",
  "screenReaderMode",
  "keyboardOnly",
  "voiceNavigation",
];

test("accessibility: only known boolean keys are adopted from storage", () => {
  seedA11y({
    highContrast: true,
    reducedMotion: "yes", // non-boolean: must be refused
    largeText: 1, // non-boolean: must be refused
    screenReaderMode: false,
    evilKey: true,
    __proto__: { polluted: true },
  });
  const a = new AccessibilityManager();
  assert.equal(a.settings.highContrast, true);
  assert.equal(a.settings.reducedMotion, false, "string 'yes' is not a boolean");
  assert.equal(a.settings.largeText, false, "number 1 is not a boolean");
  assert.equal(a.settings.screenReaderMode, false);
  assert.equal(a.settings.evilKey, undefined);
  assert.equal({}.polluted, undefined, "Object.prototype must stay clean");
  assert.equal(Object.getPrototypeOf(a.settings), Object.prototype);
  for (const k of A11Y_KEYS) assert.equal(typeof a.settings[k], "boolean", k);
});

test("accessibility: constructor/prototype keys cannot shadow settings lookups", () => {
  seedA11y(
    JSON.parse(
      '{"constructor":{"prototype":{"polluted":true}},"toString":"x","highContrast":true}',
    ),
  );
  const a = new AccessibilityManager();
  assert.equal(a.settings.highContrast, true);
  assert.equal(typeof a.settings.toString, "function", "own toString must not be planted");
  assert.equal({}.polluted, undefined);
});

test("accessibility: non-object persisted rows (null, string, array) leave defaults intact", () => {
  for (const row of [null, "oops", 42, ["highContrast"]]) {
    seedA11y(row);
    const a = new AccessibilityManager();
    for (const k of A11Y_KEYS) {
      assert.equal(typeof a.settings[k], "boolean", `${k} for row ${JSON.stringify(row)}`);
    }
    assert.equal(Object.getPrototypeOf(a.settings), Object.prototype);
  }
});

test("accessibility: a well-formed row still applies (no over-refusal)", () => {
  seedA11y({ highContrast: true, largeText: true, reducedMotion: false });
  const a = new AccessibilityManager();
  assert.equal(a.settings.highContrast, true);
  assert.equal(a.settings.largeText, true);
  assert.equal(a.settings.reducedMotion, false);
});
