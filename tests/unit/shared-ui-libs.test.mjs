/**
 * Pinning tests for shared browser UI/audio libraries in lib/:
 *   - lib/voice-overlay.js
 *   - lib/slide-controls.js
 *   - lib/kagami-sounds.js
 */
import assert from "node:assert/strict";
import test from "node:test";

import { loadBrowserLib } from "./load-browser-lib.mjs";

function makeMiniDom({ slideCount = 0, rectWidth = 200 } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const byId = new Map();
  const slides = Array.from({ length: slideCount }, (_, i) => {
    const classes = new Set();
    return {
      index: i,
      classList: {
        toggle(cls, force) {
          if (force) classes.add(cls);
          else classes.delete(cls);
        },
        contains(cls) {
          return classes.has(cls);
        },
      },
    };
  });

  function makeElement(tag, id = "") {
    const listeners = new Map();
    const classes = new Set();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id,
      dataset: {},
      style: { cssText: "", borderColor: "", boxShadow: "", display: "", width: "" },
      textContent: "",
      _innerHTML: "",
      parentNode: null,
      children,
      get firstChild() {
        return children[0] || null;
      },
      scrollTop: 0,
      scrollHeight: 100,
      setAttribute() {},
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        child.parentNode = null;
        if (child.id && byId.get(child.id) === child) byId.delete(child.id);
        return child;
      },
      querySelector(sel) {
        if (sel === "#voice-status") return byId.get("voice-status") || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === "div") return children.filter((c) => c.tagName === "DIV");
        return [];
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      async click() {
        const fns = [...(listeners.get("click") || [])];
        for (const fn of fns) await fn({ type: "click", target: el, preventDefault() {} });
      },
      dispatch(type, event) {
        for (const fn of [...(listeners.get(type) || [])]) fn(event);
      },
      getBoundingClientRect() {
        return { left: 0, width: rectWidth };
      },
      classList: {
        add(cls) {
          classes.add(cls);
        },
        remove(cls) {
          classes.delete(cls);
        },
        contains(cls) {
          return classes.has(cls);
        },
      },
    };
    Object.defineProperty(el, "innerHTML", {
      get() {
        return el._innerHTML;
      },
      set(val) {
        el._innerHTML = val;
        if (String(val).includes('id="voice-status"')) {
          const statusSpan = makeElement("span", "voice-status");
          statusSpan.textContent = "Voice";
          byId.set("voice-status", statusSpan);
        }
      },
    });
    if (id) byId.set(id, el);
    return el;
  }

  const head = makeElement("head");
  const body = makeElement("body");
  body.insertAdjacentHTML = (_pos, html) => {
    for (const m of String(html).matchAll(/\bid="([^"]+)"/g)) {
      const id = m[1];
      const el = makeElement("div", id);
      body.appendChild(el);
    }
  };

  const document = {
    head,
    body,
    documentElement: {
      requestFullscreenCalled: 0,
      requestFullscreen() {
        this.requestFullscreenCalled += 1;
      },
    },
    fullscreenElement: null,
    createElement: (tag) => makeElement(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => (sel === ".slide" ? slides : []),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of [...(docListeners.get(type) || [])]) fn(event);
    },
    listenerCount(type) {
      return docListeners.get(type)?.size || 0;
    },
  };

  const winExtras = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(winListeners.get(type) || [])]) fn(event);
    },
  };

  return { document, winExtras, byId, slides };
}

test("VoiceOverlay prevents concurrent connect() races, syncs server-initiated disconnects, and releases mic on blur", async () => {
  const { document, winExtras, byId } = makeMiniDom();
  const instances = [];
  let resolveConnect;

  class FakeRealtimeVoice {
    constructor(opts) {
      this.opts = opts;
      this.started = 0;
      this.stopped = 0;
      this.disconnected = 0;
      instances.push(this);
    }
    connect() {
      return new Promise((res) => {
        resolveConnect = res;
      });
    }
    startListening() {
      this.started += 1;
    }
    stopListening() {
      this.stopped += 1;
    }
    disconnect() {
      this.disconnected += 1;
    }
  }

  const win = loadBrowserLib("lib/voice-overlay.js", {
    document,
    setTimeout,
    clearTimeout,
    RealtimeVoice: FakeRealtimeVoice,
  });
  Object.assign(win, winExtras, {
    resolveRealtimeEndpoint: () => "ws://localhost:8766?project=skippy&colony=spark",
    describeRealtimeEndpoint: () => "ws://localhost:8766",
    buildVoiceConfig: () => ({
      voice: "alloy",
      instructions: "Test persona",
      colony: { colony: "Spark", character: "Miss Scarlet", color: "#dc143c" },
    }),
  });

  win.VoiceOverlay.init({ project: "skippy" });
  const btn = byId.get("voice-toggle");

  // Rapid double-click while connect() is still awaiting must create only 1 RealtimeVoice.
  const firstClick = btn.click();
  const secondClick = btn.click();
  assert.equal(instances.length, 1);
  assert.equal(win.VoiceOverlay.connecting, true);

  resolveConnect();
  await Promise.all([firstClick, secondClick]);
  assert.equal(win.VoiceOverlay.connected, true);
  assert.equal(win.VoiceOverlay.connecting, false);

  // Editable targets (SELECT, contentEditable) and modifier keys must not trigger shortcuts.
  let prevented = false;
  document.dispatch("keydown", {
    key: " ",
    target: { tagName: "DIV", isContentEditable: true },
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  assert.equal(instances[0].started, 0);

  // Space push-to-talk starts listening, and window blur releases stuck hold.
  document.dispatch("keydown", {
    key: " ",
    target: { tagName: "BODY" },
    preventDefault() {},
  });
  assert.equal(instances[0].started, 1);
  win.dispatch("blur");
  assert.equal(instances[0].stopped, 1);

  // Underlying socket closing (e.g. cost cap 4028) resets connected=false so next click reconnects.
  instances[0].opts.onStateChange("disconnected");
  assert.equal(win.VoiceOverlay.connected, false);

  // Re-initializing cleans up old listeners instead of stacking duplicates.
  win.VoiceOverlay.init({ project: "skippy" });
  assert.equal(document.listenerCount("keydown"), 1);
});

test("initSlideControls handles 0 slides without NaN%, preserves Cmd+F / editable inputs, and cleans up on re-init", () => {
  const emptyDom = makeMiniDom({ slideCount: 0 });
  const emptyWin = loadBrowserLib("lib/slide-controls.js", {
    document: emptyDom.document,
    setTimeout: () => 1,
    clearTimeout() {},
  });
  emptyWin.initSlideControls();
  assert.equal(emptyDom.byId.get("kagami-progress").style.width, "0%");
  assert.equal(emptyDom.byId.get("kagami-current").textContent, "0");
  assert.equal(emptyDom.byId.get("kagami-total").textContent, "0");

  const dom = makeMiniDom({ slideCount: 3, rectWidth: 300 });
  const win = loadBrowserLib("lib/slide-controls.js", {
    document: dom.document,
    setTimeout: () => 1,
    clearTimeout() {},
  });
  win.initSlideControls();
  // Re-init must replace listeners cleanly so ArrowRight advances by 1, not 2.
  win.initSlideControls();
  assert.equal(dom.document.listenerCount("keydown"), 1);

  // Cmd+F (browser Find) must NOT be intercepted or preventDefault'd.
  let cmdFPrevented = false;
  dom.document.dispatch("keydown", {
    key: "f",
    metaKey: true,
    target: { tagName: "BODY" },
    preventDefault() {
      cmdFPrevented = true;
    },
  });
  assert.equal(cmdFPrevented, false);
  assert.equal(dom.document.documentElement.requestFullscreenCalled, 0);

  // Space inside an INPUT or contentEditable element must NOT advance slides.
  dom.document.dispatch("keydown", {
    key: " ",
    target: { tagName: "INPUT" },
    preventDefault() {},
  });
  assert.equal(win.kagamiSlides.getCurrentSlide(), 0);

  // Unmodified ArrowRight advances exactly one slide.
  dom.document.dispatch("keydown", {
    key: "ArrowRight",
    target: { tagName: "BODY" },
    preventDefault() {},
  });
  assert.equal(win.kagamiSlides.getCurrentSlide(), 1);

  // Clicking at the exact right edge (clientX === rect.width) clamps to the last slide.
  dom.byId.get("kagami-progress-wrap").dispatch("click", { clientX: 300 });
  assert.equal(win.kagamiSlides.getCurrentSlide(), 2);
});

test("KagamiSounds rejects prototype keys, ignores non-finite volume, and removes unlock listeners when already running", async () => {
  const { document } = makeMiniDom();

  class FakeAudioContext {
    constructor() {
      this.state = "running";
      this.destination = {};
    }
    createGain() {
      let val = 1;
      return {
        gain: {
          get value() {
            return val;
          },
          set value(next) {
            if (!Number.isFinite(next)) {
              throw new TypeError("The provided float value is non-finite");
            }
            val = next;
          },
        },
        connect() {},
      };
    }
    async decodeAudioData() {
      return { duration: 0.25 };
    }
  }

  const win = loadBrowserLib("lib/kagami-sounds.js", {
    document,
    SOUND_DATA: {},
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
  });
  win.AudioContext = FakeAudioContext;

  const sounds = new win.KagamiSounds({
    masterVolume: Number.NaN,
    sounds: { hover: { file: "hover.mp3", volume: 0.4 } },
  });
  await sounds.init();
  assert.equal(sounds.config.masterVolume, 0.8);

  // Non-finite setVolume must be ignored without throwing or poisoning masterGain.
  sounds.setVolume(Number.NaN);
  sounds.setVolume(Number.POSITIVE_INFINITY);
  assert.equal(sounds.config.masterVolume, 0.8);
  sounds.setVolume(0.5);
  assert.equal(sounds.config.masterVolume, 0.5);

  // Prototype keys on sounds config must not resolve Object.prototype methods.
  for (const protoKey of ["toString", "constructor", "__proto__", "valueOf"]) {
    const handle = sounds.play(protoKey);
    assert.equal(typeof handle.stop, "function");
    assert.equal(handle.source, undefined);
  }

  // Unlock on an already-running AudioContext must still remove all 5 gesture listeners.
  assert.equal(document.listenerCount("click"), 1);
  document.dispatch("click", {});
  assert.equal(sounds.unlocked, true);
  for (const ev of ["touchstart", "touchend", "mousedown", "keydown", "click"]) {
    assert.equal(document.listenerCount(ev), 0, `${ev} listener leaked after unlock`);
  }
});
