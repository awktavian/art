/**
 * Settings-menu write-path hardening — unsanitised input must never reach the
 * `museum-settings` store.
 *
 * SettingsManager hardened the *read* side in
 * settings-menu-storage-hardening.test.mjs: loadSettings adopts only a
 * whitelisted preset, a boolean adaptive flag, and known boolean settings
 * keys. But the *write* side still handed whatever it was told straight to
 * the store and to the DOM:
 *   - setPreset(presetName) adopted and persisted any value — including an
 *     HTML string, which createPerfOverlay later interpolates into innerHTML;
 *   - setSetting(key, value) adopted and persisted any key/value — including
 *     `__proto__` (replacing the settings object's prototype), shadow keys
 *     like `constructor`/`toString`, unknown keys, and non-boolean values;
 *   - saveSettings persisted the in-memory fields verbatim, so even a caller
 *     that assigns sm.currentPreset directly could put hostile bytes in the
 *     store;
 *   - syncWithPerformanceManager adopted whatever getPresetName() returned.
 * Measured against the real module before the fix (see findings).
 *
 * Each leg below drives the public write methods and asserts the store and
 * the live fields stay clean — or, for well-formed writes, still work.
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

function freshManager() {
  globalThis.localStorage = makeLocalStorage();
  return new SettingsManager();
}

function storedRow() {
  const raw = globalThis.localStorage.getItem("museum-settings");
  return raw === null ? null : JSON.parse(raw);
}

const KNOWN_SETTINGS_KEYS = [
  "postProcessing",
  "particles",
  "shadows",
  "audio",
].sort();

// ---------------------------------------------------------------------------
// setPreset
// ---------------------------------------------------------------------------

test("settings-write: hostile setPreset values are rejected and reach no store", () => {
  for (const hostile of [
    "<img src=x onerror=alert(1)>",
    "<script>alert(1)</script>",
    "HIGH",
    "",
    42,
    null,
    undefined,
    ["low"],
    { toString: () => "low" },
  ]) {
    const m = freshManager();
    const before = m.currentPreset;
    m.setPreset(hostile);
    assert.equal(
      m.currentPreset,
      before,
      `preset ${JSON.stringify(hostile)} must not be adopted`,
    );
    assert.equal(
      globalThis.localStorage.getItem("museum-settings"),
      null,
      `preset ${JSON.stringify(hostile)} must not be persisted`,
    );
  }
});

test("settings-write: a valid setPreset still applies and persists (no over-refusal)", () => {
  const m = freshManager();
  m.setPreset("low");
  assert.equal(m.currentPreset, "low");
  assert.equal(storedRow().preset, "low");
});

// ---------------------------------------------------------------------------
// setSetting
// ---------------------------------------------------------------------------

test("settings-write: unknown keys are declined by setSetting", () => {
  const m = freshManager();
  m.setSetting("evilKey", true);
  m.setSetting("flatShading", false);
  assert.equal(m.settings.evilKey, undefined);
  assert.equal(m.settings.flatShading, undefined);
  assert.deepEqual(Object.keys(m.settings).sort(), KNOWN_SETTINGS_KEYS);
});

test("settings-write: __proto__ cannot replace the settings prototype", () => {
  const m = freshManager();
  m.setSetting("__proto__", { polluted: true });
  assert.equal(Object.getPrototypeOf(m.settings), Object.prototype);
  assert.equal({}.polluted, undefined, "Object.prototype must stay clean");
  assert.deepEqual(Object.keys(m.settings).sort(), KNOWN_SETTINGS_KEYS);
});

test("settings-write: shadow keys cannot plant own constructor/toString", () => {
  const m = freshManager();
  m.setSetting("constructor", false);
  m.setSetting("toString", false);
  assert.deepEqual(Object.keys(m.settings).sort(), KNOWN_SETTINGS_KEYS);
  assert.equal(typeof m.settings.toString, "function");
});

test("settings-write: non-boolean values are declined by setSetting", () => {
  for (const value of ["yes", 1, 0, null, {}, [true]]) {
    const m = freshManager();
    m.setSetting("audio", value);
    assert.equal(
      typeof m.settings.audio,
      "boolean",
      `value ${JSON.stringify(value)} must not be adopted`,
    );
    const row = storedRow();
    assert.ok(
      row === null || typeof row.settings.audio === "boolean",
      `value ${JSON.stringify(value)} must not be persisted`,
    );
  }
});

test("settings-write: a known boolean setSetting still applies and persists (no over-refusal)", () => {
  const m = freshManager();
  m.setSetting("audio", false);
  assert.equal(m.settings.audio, false);
  assert.equal(storedRow().settings.audio, false);
});

// ---------------------------------------------------------------------------
// saveSettings / syncWithPerformanceManager
// ---------------------------------------------------------------------------

test("settings-write: saveSettings sanitises directly-polluted fields before storing", () => {
  const m = freshManager();
  const deviceDefault = m.deviceProfile.defaultPreset;
  m.currentPreset = "<script>alert(1)</script>";
  m.adaptiveEnabled = "yes";
  m.settings = { audio: "oops", particles: false, evil: true };
  m.saveSettings();
  const row = storedRow();
  assert.equal(row.preset, deviceDefault);
  assert.equal(typeof row.adaptive, "boolean");
  assert.equal(row.settings.particles, false);
  assert.equal(row.settings.audio, undefined);
  assert.equal(row.settings.evil, undefined);
});

test("settings-write: syncWithPerformanceManager refuses hostile preset names", () => {
  const m = freshManager();
  const before = m.currentPreset;
  m.syncWithPerformanceManager({
    getPresetName: () => "<script>alert(1)</script>",
  });
  assert.equal(m.currentPreset, before);
});

test("settings-write: syncWithPerformanceManager still syncs a valid preset (no over-refusal)", () => {
  const m = freshManager();
  m.syncWithPerformanceManager({ getPresetName: () => "high" });
  assert.equal(m.currentPreset, "high");
});

// ---------------------------------------------------------------------------
// Round-trip
// ---------------------------------------------------------------------------

test("settings-write: rows written by the hardened write path reload cleanly", () => {
  const m = freshManager();
  m.setPreset("high");
  m.setSetting("audio", false);
  const reloaded = new SettingsManager();
  assert.equal(reloaded.currentPreset, "high");
  assert.equal(reloaded.settings.audio, false);
});
