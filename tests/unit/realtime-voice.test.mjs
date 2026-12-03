/**
 * lib/realtime-voice.js — the client must not invent an endpoint or a persona.
 *
 * Both defaults removed here were silent substitutions on a product path:
 * `ws://localhost:8766` sent a published page at a developer's laptop, and
 * `alloy` replaced a project's colony voice whenever kagami-voices.js failed
 * to load, making a missing persona indistinguishable from Kagami's own.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadBrowserLib } from "./load-browser-lib.mjs";

function RealtimeVoice() {
  return loadBrowserLib("lib/realtime-voice.js", { WebSocket: class {} }).RealtimeVoice;
}

function caught(fn) {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return assert.fail("expected a throw — a silent default is the bug under test");
}

test("a missing proxyUrl throws and names realtime-endpoint.js", () => {
  const err = caught(() => new (RealtimeVoice())({ voice: "echo" }));
  assert.equal(err.name, "TypeError");
  assert.match(err.message, /proxyUrl is required/);
  assert.match(err.message, /resolveRealtimeEndpoint/);
  assert.match(err.message, /8766/);
});

test("a missing voice throws and names kagami-voices.js", () => {
  const err = caught(() => new (RealtimeVoice())({ proxyUrl: "wss://p.example" }));
  assert.equal(err.name, "TypeError");
  assert.match(err.message, /voice is required/);
  assert.match(err.message, /kagami-voices\.js/);
});

test("an empty-string proxyUrl is rejected, not treated as present", () => {
  const err = caught(() => new (RealtimeVoice())({ proxyUrl: "", voice: "echo" }));
  assert.match(err.message, /proxyUrl is required/);
});

test("both supplied constructs and keeps them verbatim", () => {
  const v = new (RealtimeVoice())({ proxyUrl: "wss://p.example/?project=clue", voice: "onyx" });
  assert.equal(v.proxyUrl, "wss://p.example/?project=clue");
  assert.equal(v.voice, "onyx");
  assert.equal(v.state, "disconnected");
});

test("whitespace-only proxyUrl or voice is rejected", () => {
  assert.match(caught(() => new (RealtimeVoice())({ proxyUrl: "   ", voice: "echo" })).message, /proxyUrl is required/);
  assert.match(caught(() => new (RealtimeVoice())({ proxyUrl: "wss://p.example", voice: " \t " })).message, /voice is required/);
});

function makeMockWsClass() {
  const instances = [];
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.OPEN;
      this.sent = [];
      this.closedWith = null;
      instances.push(this);
    }
    send(payload) {
      this.sent.push(JSON.parse(payload));
    }
    close(code, reason) {
      this.readyState = MockWebSocket.CLOSED;
      this.closedWith = { code, reason };
      if (this.onclose) this.onclose({ code, reason });
    }
  }
  return { MockWebSocket, instances };
}

test("connect() rejects on pre-ready close (e.g. 4400) and clears ws so reconnect works", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { RealtimeVoice: RV } = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const v = new RV({ proxyUrl: "wss://p.example/?project=clue&colony=kagami", voice: "alloy" });

  const p1 = v.connect();
  assert.equal(instances.length, 1);
  instances[0].onclose({ code: 4400, reason: "Missing required query parameter(s): colony" });
  await assert.rejects(p1, /4400.*Missing required query parameter/);
  assert.equal(v.ws, null);
  assert.equal(v.state, "disconnected");

  // Reconnecting after server close must open a fresh socket rather than no-oping.
  const p2 = v.connect();
  assert.equal(instances.length, 2);
  instances[1].onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-2" }) });
  await p2;
  assert.equal(v.state, "ready");
  assert.equal(v.sessionId, "s-2");
  v.disconnect();
});

test("proxy.session.cost routes to onCostUpdate and malformed JSON routes to onError", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { RealtimeVoice: RV } = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const costs = [];
  const errors = [];
  const v = new RV({
    proxyUrl: "wss://p.example/?project=clue&colony=kagami",
    voice: "alloy",
    onCostUpdate: (c) => costs.push(c),
    onError: (e) => errors.push(e),
  });

  const conn = v.connect();
  const ws = instances[0];
  ws.onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-1" }) });
  await conn;

  const costMsg = {
    type: "proxy.session.cost",
    cost_cents: 12.5,
    limit_cents: 200,
    billed_responses: 1,
    tokens: { textIn: 100, textOut: 50, audioIn: 0, audioOut: 0 },
  };
  ws.onmessage({ data: JSON.stringify(costMsg) });
  assert.deepEqual(JSON.parse(JSON.stringify(costs)), [costMsg]);

  // Malformed JSON must not throw uncaught out of onmessage.
  ws.onmessage({ data: "{not-json" });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].name, "SyntaxError");
  v.disconnect();
});

test("throwing onFunctionCall reports via onError and still returns function_call_output", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { RealtimeVoice: RV } = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const errors = [];
  const v = new RV({
    proxyUrl: "wss://p.example/?project=clue&colony=kagami",
    voice: "alloy",
    onFunctionCall: async () => {
      throw new Error("boom in tool");
    },
    onError: (e) => errors.push(e),
  });

  const conn = v.connect();
  const ws = instances[0];
  ws.onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-1" }) });
  await conn;
  ws.sent.length = 0;

  await v._handleFunctionCall({ call_id: "call_42", name: "broken_tool", arguments: "{}" });
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /boom in tool/);
  assert.equal(ws.sent.length, 2);
  assert.equal(ws.sent[0].type, "conversation.item.create");
  assert.equal(ws.sent[0].item.call_id, "call_42");
  assert.deepEqual(JSON.parse(ws.sent[0].item.output), { ok: false, error: "boom in tool" });
  assert.equal(ws.sent[1].type, "response.create");
  v.disconnect();
});

test("_playNext after disconnect stays disconnected rather than reverting to ready", async () => {
  let finishChunk;
  let closed = false;
  class MockAudioContext {
    destination = {};
    createBuffer(_ch, len) {
      const data = new Float32Array(len);
      return { getChannelData: () => data };
    }
    createBufferSource() {
      const src = {
        connect() {},
        start() {
          finishChunk = () => src.onended && src.onended();
        },
      };
      return src;
    }
    async close() {
      closed = true;
    }
  }
  const { MockWebSocket } = makeMockWsClass();
  const w = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  w.AudioContext = MockAudioContext;
  const v = new w.RealtimeVoice({ proxyUrl: "wss://p.example/?project=clue&colony=kagami", voice: "alloy" });
  v._audioQueue.push(new Int16Array([0, 1000]));
  const playPromise = v._playNext();
  assert.equal(v.state, "speaking");
  v.disconnect();
  assert.equal(v.state, "disconnected");
  finishChunk();
  await playPromise;
  assert.equal(v.state, "disconnected");
  assert.equal(v._playing, false);
  assert.equal(closed, true);
});
