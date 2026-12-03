/**
 * lib/scene-director.js — connection lifecycle, reconnect, and frame validation.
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

test("SceneDirector requires a non-empty proxyUrl", () => {
  const { MockWebSocket } = makeMockWsClass();
  const { SceneDirector } = loadBrowserLib("lib/scene-director.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  for (const opts of [undefined, null, {}, { proxyUrl: "" }, { proxyUrl: "   " }]) {
    assert.throws(() => new SceneDirector(opts), /proxyUrl is required/);
  }
});

test("SceneDirector connect() rejects on pre-open close and clears ws for reconnect", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { SceneDirector } = loadBrowserLib("lib/scene-director.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const d = new SceneDirector({ proxyUrl: "ws://localhost:8767/" });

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
  d.disconnect();
  assert.equal(d.ws, null);
});

test("SceneDirector routes malformed JSON frames to onError and rejects on disconnect mid-connect", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { SceneDirector } = loadBrowserLib("lib/scene-director.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const errors = [];
  const d = new SceneDirector({
    proxyUrl: "ws://localhost:8767/",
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
  d.disconnect();
});
