/**
 * lib/scene-director.js — unified Torus full-duplex scene director client tests.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadBrowserLib } from "./load-browser-lib.mjs";

function makeMockWsClass() {
  const instances = [];
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.OPEN;
      this.sent = [];
      instances.push(this);
    }
    send(payload) {
      this.sent.push(JSON.parse(payload));
    }
    close(code, reason) {
      this.readyState = MockWebSocket.CLOSED;
      if (this.onclose) this.onclose({ code, reason });
    }
  }
  return { MockWebSocket, instances };
}

test("SceneDirector requires a non-empty proxyUrl and rejects external model hosts fail-closed", () => {
  const { MockWebSocket } = makeMockWsClass();
  const { SceneDirector } = loadBrowserLib("lib/scene-director.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  for (const opts of [undefined, null, {}, { proxyUrl: "" }, { proxyUrl: "   " }]) {
    assert.throws(() => new SceneDirector(opts), /proxyUrl is required/);
  }
  for (const external of ["wss://api.anthropic.com/v1/messages", "wss://api.openai.com/v1/realtime"]) {
    assert.throws(() => new SceneDirector({ proxyUrl: external }), /external model/i);
  }
});

test("SceneDirector connect() rejects on pre-open close, clears ws for reconnect, and tags ticks with torus.llm-duplex/1", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { SceneDirector } = loadBrowserLib("lib/scene-director.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const d = new SceneDirector({ proxyUrl: "ws://127.0.0.1:8791/v1/realtime" });

  const p1 = d.connect();
  assert.equal(instances.length, 1);
  instances[0].onclose({ code: 1006, reason: "connection refused" });
  await assert.rejects(p1, /1006.*connection refused/);
  assert.equal(d.ws, null);
  assert.equal(d.state, "disconnected");

  const p2 = d.connect();
  assert.equal(instances.length, 2);
  instances[1].onopen();
  await p2;
  assert.equal(d.state, "ready");
  assert.equal(d.protocol, "torus.llm-duplex/1");

  d.start({ beat: 1 });
  assert.equal(instances[1].sent.length, 1);
  assert.equal(instances[1].sent[0].type, "scene_tick");
  assert.equal(instances[1].sent[0].protocol, "torus.llm-duplex/1");
  assert.equal(instances[1].sent[0].torus.slots, "16:12-16");

  d.disconnect();
  assert.equal(d.ws, null);
});

test("SceneDirector routes malformed JSON frames to onError, enforces fail-closed CBF h >= 0, and rejects on disconnect mid-connect", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { SceneDirector } = loadBrowserLib("lib/scene-director.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const errors = [];
  const d = new SceneDirector({
    proxyUrl: "ws://127.0.0.1:8791/v1/realtime",
    onError: (e) => errors.push(e),
  });

  const p1 = d.connect();
  d.disconnect();
  await assert.rejects(p1, /Disconnected while connecting/);

  const p2 = d.connect();
  instances[1].onopen();
  await p2;
  instances[1].onmessage({ data: "not-valid-json" });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].name, "SyntaxError");

  // Fail-closed CBF barrier violation disconnects the director immediately.
  instances[1].onmessage({ data: JSON.stringify({ type: "beat_complete", torus: { cbf_h: -0.05 }, beat: {} }) });
  assert.equal(d.state, "disconnected");
  assert.equal(errors.length, 2);
  assert.match(errors[1].message, /CBF barrier/i);
});
