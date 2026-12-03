/**
 * Deterministic unit tests for audio, WebXR, and MIDI orchestra engines:
 *   - lib/steamboat-audio.js
 *   - lib/kagami-xr.js
 *   - mop/orchestra.js
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { loadBrowserLib } from "./load-browser-lib.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Shim bare 'three' and 'three/addons/...' specifiers for lib/kagami-xr.js in headless Node.
const THREE_SHIM = `
export class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  applyMatrix4() { return this; }
  applyQuaternion() { return this; }
  setFromMatrixPosition() { return this; }
  distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
}
export class Matrix4 {
  identity() { return this; }
  extractRotation() { return this; }
}
export class Raycaster {
  constructor() {
    this.ray = { origin: new Vector3(), direction: new Vector3(0, 0, -1) };
  }
  intersectObjects(objs) {
    return globalThis.__XR_TEST_INTERSECTIONS__ || [];
  }
}
export class BufferGeometry { setAttribute() {} }
export class Float32BufferAttribute {}
export class LineBasicMaterial {}
export class Line {
  constructor() { this.name = ""; this.scale = { z: 1 }; }
}
export const AdditiveBlending = 2;
export class AudioListener {}
export class PositionalAudio {
  constructor(listener) {
    this.listener = listener;
    this.buffer = null;
    this.refDistance = null;
    this.rolloff = null;
    this.distanceModel = null;
    this.loop = null;
    this.volume = null;
    this.played = false;
  }
  setBuffer(b) { this.buffer = b; }
  setRefDistance(v) { this.refDistance = v; }
  setRolloffFactor(v) { this.rolloff = v; }
  setDistanceModel(v) { this.distanceModel = v; }
  setLoop(v) { this.loop = v; }
  setVolume(v) { this.volume = v; }
  play() { this.played = true; }
}
export class AudioLoader {
  load(_url, onLoad) {
    onLoad({ duration: 1.0 });
  }
}
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "three") {
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(THREE_SHIM)}`,
      };
    }
    if (specifier === "three/addons/webxr/XRControllerModelFactory.js") {
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(
          "export class XRControllerModelFactory { createControllerModel() { return {}; } }",
        )}`,
      };
    }
    if (specifier === "three/addons/webxr/XRHandModelFactory.js") {
      return {
        shortCircuit: true,
        url: `data:text/javascript,${encodeURIComponent(
          "export class XRHandModelFactory { createHandModel() { return {}; } }",
        )}`,
      };
    }
    return nextResolve(specifier, context);
  },
});

test("SteamboatAudio deduplicates concurrent init(), recovers after dispose(), and guards non-positive/short durations", async () => {
  let createdContexts = 0;
  const createdBufferLengths = [];
  const scheduledTimes = [];

  function makeAudioParam(initial = 0) {
    return {
      value: initial,
      setValueAtTime(_v, t) {
        if (!Number.isFinite(t) || t < 0) throw new RangeError(`invalid time ${t}`);
        scheduledTimes.push(t);
      },
      linearRampToValueAtTime(_v, t) {
        if (!Number.isFinite(t) || t < 0) throw new RangeError(`invalid time ${t}`);
        scheduledTimes.push(t);
      },
      exponentialRampToValueAtTime(v, t) {
        if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(t) || t < 0) {
          throw new RangeError(`invalid exp ramp (${v}, ${t})`);
        }
        scheduledTimes.push(t);
      },
    };
  }

  class FakeAudioContext {
    constructor() {
      createdContexts += 1;
      this.state = "suspended";
      this.currentTime = 1.0;
      this.sampleRate = 44100;
      this.destination = {};
    }
    async resume() {
      await new Promise((r) => setTimeout(r, 5));
      this.state = "running";
    }
    async close() {
      this.state = "closed";
    }
    createGain() {
      return { gain: makeAudioParam(1), connect() {} };
    }
    createOscillator() {
      return {
        type: "sine",
        frequency: makeAudioParam(440),
        connect() {},
        start(t) {
          scheduledTimes.push(t);
        },
        stop(t) {
          scheduledTimes.push(t);
        },
      };
    }
    createBiquadFilter() {
      return {
        type: "lowpass",
        frequency: makeAudioParam(1000),
        Q: makeAudioParam(1),
        connect() {},
      };
    }
    createBuffer(_channels, length) {
      if (!Number.isInteger(length) || length < 1) {
        throw new RangeError(`AudioBuffer length must be >= 1, got ${length}`);
      }
      createdBufferLengths.push(length);
      return {
        getChannelData: () => new Float32Array(length),
      };
    }
    createBufferSource() {
      return {
        buffer: null,
        connect() {},
        start(t) {
          scheduledTimes.push(t);
        },
      };
    }
  }

  const win = loadBrowserLib("lib/steamboat-audio.js", {
    AudioContext: FakeAudioContext,
  });

  const audio = new win.SteamboatAudio();
  await Promise.all([audio.init(), audio.init(), audio.init()]);
  assert.equal(createdContexts, 1, "concurrent init() calls must share one AudioContext");

  const countBeforeInvalid = scheduledTimes.length;
  audio.playWhistle({ duration: 0 });
  audio.playWhistle({ duration: -1 });
  audio.playGrumble({ duration: Number.NaN });
  audio.playSquawk({ duration: 0 });
  audio._playNoise(0, 0.2, 800);
  assert.equal(scheduledTimes.length, countBeforeInvalid, "non-positive/NaN durations must be ignored");
  assert.equal(createdBufferLengths.length, 0);

  // Very short positive duration must still allocate >= 1 sample and monotonic envelope ramps.
  audio.playWhistle({ duration: 0.005 });
  audio.playGrumble({ duration: 0.005 });
  audio.playSquawk({ duration: 0.005 });
  audio._playNoise(0.000001, 0.1, 800);
  assert.ok(createdBufferLengths.every((len) => len >= 1));

  // Disposing closes the context, and a subsequent init() creates a fresh context.
  audio.dispose();
  assert.equal(audio.ctx, null);
  assert.equal(audio.masterGain, null);
  await audio.init();
  assert.equal(createdContexts, 2, "init() after dispose() must allocate a fresh AudioContext");
});

test("KagamiXR guards missing navigator.xr, fires onSelectEnd on pinch release, tracks XR button state honestly, and preserves 0 in createSpatialAudio", async () => {
  const { KagamiXR, createXRButtons, createSpatialAudio } = await import("../../lib/kagami-xr.js");

  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevDocument = globalThis.document;

  try {
    // 1) Missing navigator.xr does not throw even when renderer.xr is null.
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    });
    const noXr = new KagamiXR({ xr: null });
    await noXr.init();
    assert.equal(noXr.isVRSupported, false);
    assert.equal(noXr.isARSupported, false);

    // 2) Full XR lifecycle: pinch selectEnd, startVR failure vs success button labels, and 0-valued spatial audio options.
    let allowSession = false;
    let lastSession = null;
    Object.defineProperty(globalThis, "navigator", {
      value: {
        xr: {
          isSessionSupported: async (mode) => mode === "immersive-vr",
          requestSession: async () => {
            if (!allowSession) throw new Error("NotAllowedError");
            const listeners = new Map();
            lastSession = {
              addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(fn);
              },
              emit(type) {
                for (const fn of listeners.get(type) || []) fn();
              },
              end: async () => {
                lastSession.emit("end");
              },
            };
            return lastSession;
          },
        },
      },
      configurable: true,
      writable: true,
    });

    let capturedVrBtn = null;
    globalThis.document = {
      body: { appendChild() {} },
      createElement(tag) {
        const listeners = new Map();
        const el = {
          tagName: tag.toUpperCase(),
          textContent: "",
          style: { cssText: "" },
          children: [],
          appendChild(c) {
            this.children.push(c);
            return c;
          },
          addEventListener(type, fn) {
            listeners.set(type, fn);
          },
          async click() {
            const fn = listeners.get("click");
            if (fn) await fn();
          },
        };
        if (tag === "button" && !capturedVrBtn) capturedVrBtn = el;
        return el;
      },
    };

    const selectEvents = [];
    const renderer = {
      xr: {
        enabled: false,
        setSession: async () => {},
        getController: () => ({ userData: {}, addEventListener() {}, add() {} }),
        getControllerGrip: () => ({ add() {} }),
        getHand: () => ({
          joints: {
            "index-finger-tip": { position: { x: 0, y: 0, z: 0 }, quaternion: {} },
          },
          addEventListener() {},
          add() {},
        }),
      },
    };

    const xr = new KagamiXR(renderer, {
      onSelect: (obj, _hand, idx) => selectEvents.push(["select", obj, idx]),
      onSelectEnd: (obj, _hand, idx) => selectEvents.push(["selectEnd", obj, idx]),
    });
    await xr.init();
    assert.equal(xr.isVRSupported, true);
    assert.equal(renderer.xr.enabled, true);

    // Pinch start -> pinch end must invoke BOTH onSelect and onSelectEnd, then clear selectedObject.
    const targetMesh = { name: "ExhibitPedestal" };
    xr.hands[1] = {
      joints: {
        "index-finger-tip": { position: { x: 0, y: 0, z: 0 }, quaternion: {} },
      },
    };
    globalThis.__XR_TEST_INTERSECTIONS__ = [{ object: targetMesh, distance: 1.2 }];
    xr.handlePinchStart({}, 1);
    assert.equal(xr.selectedObject, targetMesh);
    xr.handlePinchEnd({}, 1);
    assert.equal(xr.selectedObject, null);
    assert.deepEqual(selectEvents, [
      ["select", targetMesh, 1],
      ["selectEnd", targetMesh, 1],
    ]);

    // createXRButtons: failed startVR keeps "ENTER VR"; succeeded startVR sets "EXIT VR"; session 'end' resets to "ENTER VR".
    createXRButtons(xr);
    assert.ok(capturedVrBtn);
    assert.equal(capturedVrBtn.textContent, "ENTER VR");

    allowSession = false;
    await capturedVrBtn.click();
    assert.equal(capturedVrBtn.textContent, "ENTER VR", "failed startVR must not flip label to EXIT VR");

    allowSession = true;
    await capturedVrBtn.click();
    assert.equal(capturedVrBtn.textContent, "EXIT VR");

    lastSession.emit("end");
    assert.equal(capturedVrBtn.textContent, "ENTER VR", "session end must reset label to ENTER VR");

    // createSpatialAudio preserves explicit 0 for volume, rolloff, and refDistance.
    const sound = createSpatialAudio({}, "ambient.mp3", {
      volume: 0,
      rolloff: 0,
      refDistance: 0,
      loop: false,
    });
    assert.equal(sound.volume, 0);
    assert.equal(sound.rolloff, 0);
    assert.equal(sound.refDistance, 0);
    assert.equal(sound.loop, false);
  } finally {
    delete globalThis.__XR_TEST_INTERSECTIONS__;
    globalThis.document = prevDocument;
    if (prevNavigator) {
      Object.defineProperty(globalThis, "navigator", prevNavigator);
    }
  }
});

test("OrchestraVisualization preserves long sustained notes across seekTo and >50-note dense passages, and clamps >127 velocity", () => {
  const makeInstEl = (id) => {
    const classes = new Set();
    const props = new Map();
    return {
      dataset: { id },
      style: {
        setProperty: (k, v) => props.set(k, v),
        removeProperty: (k) => props.delete(k),
        getProperty: (k) => props.get(k),
      },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
    };
  };

  const stringsFill = { style: { width: "", opacity: "" } };
  const stringsMeter = {
    dataset: { section: "strings" },
    querySelector: (sel) => (sel === ".section-meter-fill" ? stringsFill : null),
  };

  const celloEl = makeInstEl("cello");
  const audioEl = {
    currentTime: 0,
    paused: true,
    addEventListener() {},
  };

  // Note 0 is a 30-second sustained pedal ([startMs, durMs, vel]);
  // notes 1..69 are short staccato notes between 100ms and 3500ms;
  // note 70 is an accented note at 10,000ms with vel=180 (>127) while note 0 is still sounding.
  const celloNotes = [
    [0, 30000, 96],
    ...Array.from({ length: 69 }, (_, i) => [100 + i * 50, 20, 70]),
    [9980, 400, 180],
  ];

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    window: {
      ORCHESTRA_NOTES: { cello: celloNotes },
      INSTRUMENT_SECTIONS: { cello: "strings" },
    },
    document: {
      getElementById: (id) => (id === "audio" ? audioEl : null),
      querySelectorAll: (sel) => {
        if (sel === ".section-meter") return [stringsMeter];
        if (sel === ".instrument") return [celloEl];
        return [];
      },
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  sandbox.globalThis = sandbox;

  vm.runInContext(
    readFileSync(resolve(REPO, "mop/orchestra.js"), "utf8"),
    vm.createContext(sandbox),
    { filename: "mop/orchestra.js" },
  );

  const orch = sandbox.window.__orchestra;
  assert.ok(orch, "window.__orchestra should be exposed");

  // Seeking to 10,000ms must rewind noteIndices.cello all the way back to 0 (the 30s sustained pedal),
  // AND updateVisualizationFrame must scan past the 69 intermediate notes to reach note 70 and clamp vel 180 -> 1.0.
  audioEl.currentTime = 10;
  orch.seekTo(10000);
  assert.equal(orch.noteIndices.cello, 0, "seekTo must keep earlier sustained note active");

  orch.updateVisualizationFrame();
  assert.equal(orch.instrumentActivity.cello, 1, "velocity >127 must clamp normalizedActivity to 1");
  assert.equal(celloEl.classList.contains("playing"), true);
  assert.equal(stringsFill.style.width, "100%");
});
