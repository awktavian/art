/**
 * Patent-portfolio debug system: ?teleport= URL parameter and the
 * debug-quality-change listener.
 *
 * (1) teleport: DebugManager.teleport() adopted coordinates from the URL
 *     query string (?teleport=x,y,z) and the debug console with only an
 *     isNaN check. parseFloat('Infinity') and absurd finite magnitudes
 *     (1e9, 1e308) passed that check, so camera.position.set() swallowed
 *     non-finite / world-breaker values — a shared debug link could park
 *     the camera at Infinity (permanent blank scene until reload) or
 *     beyond the museum's float-precision envelope. teleport() now
 *     refuses non-finite or out-of-range coordinates and in-range
 *     teleports (rotunda center, wing entrances, noclip overview) still
 *     land exactly.
 *
 * (2) quality: main.js routed the debug 'debug-quality-change' event —
 *     and the memory-pressure reduceQualityForMemory() path — to
 *     performanceManager.setQuality / setPreset, methods that do not
 *     exist on PerformanceManager (TypeError on any quality change).
 *     Both call sites now route to applyPreset(), which validates the
 *     preset name against QUALITY_PRESETS and warns-and-returns on
 *     unknown names.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// --- vm world for patent-portfolio/lib/debug-system.js (ESM, THREE-backed) ---
function makeDebugWorld() {
  const warnings = [];
  const documentStub = {
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {} }),
    head: { appendChild() {} },
    body: { appendChild() {} },
  };
  const THREEStub = {
    Group: class { constructor() { this.children = []; } add() {} remove() {} },
    PointLightHelper: class { dispose() {} },
    SpotLightHelper: class { dispose() {} },
    DirectionalLightHelper: class { dispose() {} },
    Box3Helper: class { dispose() {} },
    AxesHelper: class { dispose() {} },
    GridHelper: class { dispose() {} },
  };
  const context = vm.createContext({
    window: { location: { search: "" } },
    document: documentStub,
    console: { log() {}, warn(...a) { warnings.push(a.join(" ")); }, error() {} },
    performance: { now: () => 0 },
    URL,
    URLSearchParams,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    __THREE__: THREEStub,
    Number,
    Math,
    Object,
    Array,
    String,
    Boolean,
    isNaN,
    parseFloat,
  });
  context.globalThis = context;
  let src = readFileSync(resolve(REPO, "patent-portfolio/lib/debug-system.js"), "utf8");
  src = src
    .replace("import * as THREE from 'three';", "const THREE = __THREE__;")
    .replace("export class DebugManager", "class DebugManager")
    .replace("export function getDebugManager", "function getDebugManager")
    .replace("export { parseDebugParams };", "");
  src += "\n;globalThis.__DebugManager = DebugManager;";
  vm.runInContext(src, context, { filename: "debug-system.js" });
  return { DebugManager: context.__DebugManager, warnings };
}

function makeCamera() {
  return {
    position: {
      x: 0,
      y: 1.7,
      z: 0,
      set(x, y, z) { this.x = x; this.y = y; this.z = z; },
    },
  };
}

const START = { x: 0, y: 1.7, z: 0 };

test("teleport refuses non-finite coordinates and leaves the camera put", () => {
  const { DebugManager } = makeDebugWorld();
  for (const [x, y, z] of [
    [Infinity, 1.7, 0],
    [-Infinity, 1.7, 0],
    [0, Infinity, 0],
    [0, 1.7, NaN],
    [NaN, 1.7, 0],
  ]) {
    const dm = new DebugManager();
    const camera = makeCamera();
    dm.camera = camera;
    dm.teleport(x, y, z);
    assert.deepEqual(
      { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      START,
      `teleport(${x}, ${y}, ${z}) must not move the camera`,
    );
  }
});

test("teleport refuses out-of-range coordinates (beyond the museum envelope)", () => {
  const { DebugManager } = makeDebugWorld();
  for (const [x, y, z] of [
    [1e9, 1.7, 0],
    [0, 1.7, -1e308],
    [0, 1e9, 0],
    [0, -5, 0],
    [500, 1.7, 0],
  ]) {
    const dm = new DebugManager();
    const camera = makeCamera();
    dm.camera = camera;
    dm.teleport(x, y, z);
    assert.deepEqual(
      { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      START,
      `teleport(${x}, ${y}, ${z}) must not move the camera`,
    );
  }
});

test("in-range teleports still land: rotunda center, wing entrance, noclip overview", () => {
  const { DebugManager } = makeDebugWorld();
  const cases = [
    [[0, 1.7, 0], { x: 0, y: 1.7, z: 0 }],
    [[0, 1.7, -5], { x: 0, y: 1.7, z: -5 }],
    [[25, 1.7, 0], { x: 25, y: 1.7, z: 0 }],
    [[-65, 1.7, 65], { x: -65, y: 1.7, z: 65 }],
    [[150, 60, -150], { x: 150, y: 60, z: -150 }],
  ];
  for (const [[x, y, z], expected] of cases) {
    const dm = new DebugManager();
    const camera = makeCamera();
    dm.camera = camera;
    dm.teleport(x, y, z);
    assert.deepEqual(
      { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      expected,
      `teleport(${x}, ${y}, ${z}) must land exactly`,
    );
  }
});

test("main.js routes debug quality changes to PerformanceManager.applyPreset, never a missing method", () => {
  const main = readFileSync(resolve(REPO, "patent-portfolio/main.js"), "utf8");
  assert.ok(!main.includes("performanceManager.setQuality"), "performanceManager.setQuality must be gone");
  assert.ok(!main.includes("performanceManager.setPreset"), "performanceManager.setPreset must be gone");
  const handler = main.match(/addEventListener\('debug-quality-change',[\s\S]{0,400}/);
  assert.ok(handler, "debug-quality-change listener must exist");
  assert.ok(handler[0].includes("applyPreset"), "debug-quality-change handler must call applyPreset");
  const perf = readFileSync(resolve(REPO, "patent-portfolio/lib/performance.js"), "utf8");
  assert.ok(perf.includes("applyPreset(presetName)"), "PerformanceManager.applyPreset must exist");
  assert.ok(perf.includes("QUALITY_PRESETS[presetName]"), "applyPreset must validate against QUALITY_PRESETS");
});
