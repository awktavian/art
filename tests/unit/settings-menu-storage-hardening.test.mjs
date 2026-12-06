/**
 * Settings-menu storage hardening — corrupt / hostile `museum-settings` and
 * `kagami-museum` rows must not crash the settings manager or be adopted
 * verbatim.
 *
 * SettingsManager.loadSettings used to adopt whatever JSON was in
 * localStorage: `this.currentPreset = parsed.preset`, `this.settings =
 * parsed.settings`. Measured against the real module before the fix:
 *   - a `null` row threw on `parsed.preset` and left `settings` as `{}`,
 *     not the device defaults;
 *   - an HTML-string preset was adopted verbatim and later interpolated
 *     into `createPerfOverlay`'s innerHTML (HTML injection);
 *   - a string `settings` value made every subsequent `setSetting()` throw
 *     "Cannot create property ... on string";
 *   - `__proto__` / unknown / non-boolean keys inside `settings` were
 *     adopted as-is.
 * And fetchJourneyStats read `data.viewedPatents?.length` /
 * `Object.values(data.visitedWings)` unguarded, so a string
 * `viewedPatents` counted its characters as patents viewed, a string
 * `visitedWings` counted its characters as wings, and a string
 * `totalTimeSeconds` rendered as "NaNh NaNm".
 *
 * Each leg below seeds localStorage, constructs the real manager, and
 * asserts sane defaults (or a full restore of a well-formed row).
 */
import assert from "node:assert/strict";
import test from "node:test";

// --- browser-global mocks, installed before the module is imported ---------
function makeLocalStorage(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    _store: store,
  };
}
Object.defineProperty(globalThis, "navigator", {
  value: {
    userAgent: "node",
    deviceMemory: 8,
    hardwareConcurrency: 4,
    xr: undefined,
  },
  configurable: true,
});
globalThis.window = { innerWidth: 1280 };
globalThis.document = {
  addEventListener() {},
  dispatchEvent() {},
  createElement: () => ({ getContext: () => null }),
  getElementById: () => null,
  body: { appendChild() {} },
  head: { appendChild() {} },
};
globalThis.localStorage = makeLocalStorage();

const { SettingsManager } = await import(
  "../../patent-portfolio/lib/settings-menu.js"
);

function seedSettings(row) {
  globalThis.localStorage = makeLocalStorage(
    row === undefined
      ? {}
      : {
          "museum-settings":
            typeof row === "string" ? row : JSON.stringify(row),
        },
  );
}
function cleanDefaults() {
  seedSettings(undefined);
  const m = new SettingsManager();
  return {
    preset: m.deviceProfile.defaultPreset,
    adaptive: m.adaptiveEnabled,
    settings: { ...m.settings },
  };
}
const KNOWN_SETTINGS_KEYS = [
  "postProcessing",
  "particles",
  "shadows",
  "audio",
];

// ---------------------------------------------------------------------------
// loadSettings
// ---------------------------------------------------------------------------

test("settings-menu: non-object persisted rows leave device defaults intact", () => {
  const defaults = cleanDefaults();
  for (const row of ["null", '"oops"', "42", '["low"]']) {
    seedSettings(row);
    const m = new SettingsManager();
    assert.equal(m.currentPreset, defaults.preset, `row ${row}`);
    assert.equal(m.adaptiveEnabled, defaults.adaptive, `row ${row}`);
    assert.deepEqual(m.settings, defaults.settings, `row ${row}`);
  }
});

test("settings-menu: unknown / non-string presets fall back to the device default", () => {
  const defaults = cleanDefaults();
  for (const preset of [
    42,
    { toString: () => "low" },
    ["low"],
    null,
    "<img src=x onerror=alert(1)>",
    "HIGH",
    "",
  ]) {
    seedSettings({ preset, adaptive: true, settings: {} });
    const m = new SettingsManager();
    assert.equal(
      m.currentPreset,
      defaults.preset,
      `preset ${JSON.stringify(preset)} must not be adopted`,
    );
  }
});

test("settings-menu: a well-formed row still restores preset, adaptive and settings (no over-refusal)", () => {
  seedSettings({
    preset: "high",
    adaptive: false,
    settings: {
      postProcessing: false,
      particles: true,
      shadows: false,
      audio: true,
    },
  });
  const m = new SettingsManager();
  assert.equal(m.currentPreset, "high");
  assert.equal(m.adaptiveEnabled, false);
  assert.deepEqual(m.settings, {
    postProcessing: false,
    particles: true,
    shadows: false,
    audio: true,
  });
});

test("settings-menu: only known boolean settings keys are adopted", () => {
  const defaults = cleanDefaults();
  seedSettings({
    preset: "low",
    adaptive: true,
    settings: {
      audio: false,
      postProcessing: "yes", // non-boolean: must be refused
      particles: 1, // non-boolean: must be refused
      evilKey: true,
      __proto__: { polluted: true },
    },
  });
  const m = new SettingsManager();
  assert.equal(m.settings.audio, false);
  assert.equal(m.settings.postProcessing, defaults.settings.postProcessing);
  assert.equal(m.settings.particles, defaults.settings.particles);
  assert.equal(m.settings.evilKey, undefined);
  assert.deepEqual(Object.keys(m.settings).sort(), [...KNOWN_SETTINGS_KEYS].sort());
  assert.equal({}.polluted, undefined, "Object.prototype must stay clean");
  assert.equal(Object.getPrototypeOf(m.settings), Object.prototype);
});

test("settings-menu: non-object settings values fall back to defaults and setSetting does not throw", () => {
  const defaults = cleanDefaults();
  for (const settings of ["oops", 42, ["audio"], null]) {
    seedSettings({ preset: "low", adaptive: true, settings });
    const m = new SettingsManager();
    assert.deepEqual(
      m.settings,
      defaults.settings,
      `settings ${JSON.stringify(settings)} must fall back to defaults`,
    );
    assert.doesNotThrow(() => m.setSetting("audio", false));
    assert.equal(m.settings.audio, false);
  }
});

test("settings-menu: non-boolean adaptive falls back to the default", () => {
  const defaults = cleanDefaults();
  for (const adaptive of ["false", "no", 0, null, {}]) {
    seedSettings({ preset: "low", adaptive, settings: {} });
    const m = new SettingsManager();
    assert.equal(
      m.adaptiveEnabled,
      defaults.adaptive,
      `adaptive ${JSON.stringify(adaptive)} must not be adopted`,
    );
  }
});

test("settings-menu: saveSettings after a corrupt load round-trips sane JSON", () => {
  seedSettings(
    '{"preset":"<script>alert(1)</script>","adaptive":"yes","settings":"oops"}',
  );
  const m = new SettingsManager();
  m.saveSettings();
  const saved = JSON.parse(globalThis.localStorage.getItem("museum-settings"));
  assert.equal(saved.preset, m.currentPreset);
  assert.equal(typeof saved.adaptive, "boolean");
  assert.equal(typeof saved.settings, "object");
  assert.ok(!String(saved.preset).includes("<script>"));
});

// ---------------------------------------------------------------------------
// fetchJourneyStats
// ---------------------------------------------------------------------------

function statsForJourneyRow(row) {
  globalThis.localStorage = makeLocalStorage(
    row === undefined
      ? {}
      : { "kagami-museum": typeof row === "string" ? row : JSON.stringify(row) },
  );
  const m = new SettingsManager();
  let captured = null;
  m.updateJourneyStats = (s) => {
    captured = s;
  };
  m.fetchJourneyStats();
  return captured;
}

test("settings-menu: fetchJourneyStats with a null journey row reports no stats instead of throwing", () => {
  assert.equal(statsForJourneyRow("null"), null);
});

test("settings-menu: fetchJourneyStats ignores wrong-typed journey fields", () => {
  const captured = statsForJourneyRow({
    viewedPatents: "oops",
    visitedWings: "spark",
    totalTimeSeconds: "a while",
  });
  assert.equal(captured.patentsViewed, 0);
  assert.equal(captured.visitedWingCount, 0);
  assert.equal(captured.totalTime, "0s");
});

test("settings-menu: fetchJourneyStats still reports a well-formed journey row", () => {
  const captured = statsForJourneyRow({
    viewedPatents: ["P1-001", "P2-A1"],
    visitedWings: { spark: true, forge: true, flow: false },
    totalTimeSeconds: 3900,
  });
  assert.equal(captured.patentsViewed, 2);
  assert.equal(captured.visitedWingCount, 2);
  assert.equal(captured.totalTime, "1h 5m");
});
