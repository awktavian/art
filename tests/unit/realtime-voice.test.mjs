/**
 * lib/realtime-voice.js — unified Torus full-duplex voice client tests.
 *
 * Verifies:
 *   - No silent endpoint or persona defaults.
 *   - External model hosts rejected fail-closed in proxyUrl.
 *   - Outbound frames carry torus.llm-duplex/1 framing with no external models (no whisper-1).
 *   - Fail-closed CBF safety barrier enforcement (h < 0 / torus.cbf.refused disconnects).
 *   - Lifecycle, PCM16 validation, function calls, and mic/audio cleanup.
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

test("a missing proxyUrl throws and names realtime-endpoint.js and port 8791", () => {
  const err = caught(() => new (RealtimeVoice())({ voice: "echo" }));
  assert.equal(err.name, "TypeError");
  assert.match(err.message, /proxyUrl is required/);
  assert.match(err.message, /resolveRealtimeEndpoint/);
  assert.match(err.message, /8791/);
});

test("external model hosts in proxyUrl are rejected fail-closed", () => {
  for (const external of [
    "wss://api.openai.com/v1/realtime",
    "wss://api.anthropic.com/v1/messages",
    "wss://openrouter.ai/v1/realtime",
  ]) {
    const err = caught(() => new (RealtimeVoice())({ proxyUrl: external, voice: "echo" }));
    assert.equal(err.name, "TypeError");
    assert.match(err.message, /external model/i);
  }
});

test("a missing voice throws and names kagami-voices.js", () => {
  const err = caught(() => new (RealtimeVoice())({ proxyUrl: "wss://p.example/v1/realtime" }));
  assert.equal(err.name, "TypeError");
  assert.match(err.message, /voice is required/);
  assert.match(err.message, /kagami-voices\.js/);
});

test("an empty-string proxyUrl is rejected, not treated as present", () => {
  const err = caught(() => new (RealtimeVoice())({ proxyUrl: "", voice: "echo" }));
  assert.match(err.message, /proxyUrl is required/);
});

test("both supplied constructs and keeps them verbatim with Torus duplex protocol", () => {
  const v = new (RealtimeVoice())({ proxyUrl: "wss://p.example/v1/realtime?project=clue", voice: "onyx" });
  assert.equal(v.proxyUrl, "wss://p.example/v1/realtime?project=clue");
  assert.equal(v.voice, "onyx");
  assert.equal(v.protocol, "torus.llm-duplex/1");
  assert.equal(v.state, "disconnected");
});

test("whitespace-only proxyUrl or voice is rejected", () => {
  assert.match(caught(() => new (RealtimeVoice())({ proxyUrl: "   ", voice: "echo" })).message, /proxyUrl is required/);
  assert.match(caught(() => new (RealtimeVoice())({ proxyUrl: "wss://p.example/v1/realtime", voice: " \t " })).message, /voice is required/);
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

test("connect() sends torus.llm-duplex/1 session.update without whisper-1 and clears ws on pre-ready close", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { RealtimeVoice: RV } = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const v = new RV({ proxyUrl: "wss://p.example/v1/realtime?project=clue&colony=kagami", voice: "alloy" });

  const p1 = v.connect();
  assert.equal(instances.length, 1);
  instances[0].onclose({ code: 4400, reason: "Missing required query parameter(s): colony" });
  await assert.rejects(p1, /4400.*Missing required query parameter/);
  assert.equal(v.ws, null);
  assert.equal(v.state, "disconnected");

  const p2 = v.connect();
  assert.equal(instances.length, 2);
  instances[1].onmessage({
    data: JSON.stringify({ type: "proxy.session.created", protocol: "torus.llm-duplex/1", session_id: "s-2" }),
  });
  await p2;
  assert.equal(v.state, "ready");
  assert.equal(v.sessionId, "s-2");
  assert.equal(instances[1].sent.length, 1);
  assert.equal(instances[1].sent[0].type, "session.update");
  assert.equal(instances[1].sent[0].protocol, "torus.llm-duplex/1");
  assert.equal(instances[1].sent[0].torus.slots, "16:12-16");
  assert.equal(instances[1].sent[0].session.input_audio_transcription.enabled, true);
  assert.equal("model" in instances[1].sent[0].session.input_audio_transcription, false);
  v.disconnect();
});

test("fail-closed CBF barrier violation (h < 0 or torus.cbf.refused) reports error and disconnects", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { RealtimeVoice: RV } = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const errors = [];
  const v = new RV({
    proxyUrl: "wss://p.example/v1/realtime?project=clue&colony=kagami",
    voice: "alloy",
    onError: (e) => errors.push(e),
  });

  const conn = v.connect();
  const ws = instances[0];
  ws.onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-cbf" }) });
  await conn;

  ws.onmessage({ data: JSON.stringify({ type: "response.audio.delta", torus: { cbf_h: -0.25 }, delta: "AAAA" }) });
  assert.equal(v.state, "disconnected");
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /CBF barrier/i);

  // Also test explicit torus.cbf.refused frame.
  const conn2 = v.connect();
  const ws2 = instances[1];
  ws2.onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-cbf2" }) });
  await conn2;
  ws2.onmessage({ data: JSON.stringify({ type: "torus.cbf.refused", reason: "barrier breach", h: -0.1 }) });
  assert.equal(v.state, "disconnected");
  assert.equal(errors.length, 2);
  assert.match(errors[1].message, /CBF barrier/i);
});

test("malformed JSON routes to onError", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  const { RealtimeVoice: RV } = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
  });
  const errors = [];
  const v = new RV({
    proxyUrl: "wss://p.example/v1/realtime?project=clue&colony=kagami",
    voice: "alloy",
    onError: (e) => errors.push(e),
  });

  const conn = v.connect();
  const ws = instances[0];
  ws.onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-1" }) });
  await conn;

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
    proxyUrl: "wss://p.example/v1/realtime?project=clue&colony=kagami",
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
  assert.equal(ws.sent[0].protocol, "torus.llm-duplex/1");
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
  const v = new w.RealtimeVoice({ proxyUrl: "wss://p.example/v1/realtime?project=clue&colony=kagami", voice: "alloy" });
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

test("_queueAudio rejects odd-byte PCM16 deltas via onError and ignores empty deltas without throwing", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  let createBufferCalls = 0;
  class MockAudioContext {
    destination = {};
    createBuffer(_ch, len) {
      createBufferCalls++;
      if (len <= 0) throw new RangeError("NotSupportedError: length must be > 0");
      const data = new Float32Array(len);
      return { getChannelData: () => data };
    }
    createBufferSource() {
      return { connect() {}, start() { this.onended && this.onended(); } };
    }
    async close() {}
  }
  const atobStub = (s) => Buffer.from(s, "base64").toString("binary");
  const w = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
    atob: atobStub,
  });
  w.AudioContext = MockAudioContext;

  const errors = [];
  const v = new w.RealtimeVoice({
    proxyUrl: "wss://p.example/v1/realtime?project=clue&colony=kagami",
    voice: "alloy",
    onError: (e) => errors.push(e),
  });
  const conn = v.connect();
  const ws = instances[0];
  ws.onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-pcm" }) });
  await conn;

  assert.doesNotThrow(() => {
    ws.onmessage({ data: JSON.stringify({ type: "response.audio.delta", delta: "" }) });
  });
  assert.equal(errors.length, 0);
  assert.equal(createBufferCalls, 0);

  assert.doesNotThrow(() => {
    ws.onmessage({ data: JSON.stringify({ type: "response.audio.delta", delta: "AA==" }) });
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /Malformed audio delta/);
  assert.equal(createBufferCalls, 0);
  v.disconnect();
});

test("startListening() cancelled by stopListening() or disconnect() mid-getUserMedia stops tracks and stays out of listening", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  let resolveGUM;
  let gumCalls = 0;
  let audioCtxCalls = 0;

  class MockAudioContext {
    constructor() {
      audioCtxCalls++;
    }
  }

  const w = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
    navigator: {
      mediaDevices: {
        getUserMedia() {
          gumCalls++;
          return new Promise((resolve) => {
            resolveGUM = resolve;
          });
        },
      },
    },
  });
  w.AudioContext = MockAudioContext;

  const v = new w.RealtimeVoice({ proxyUrl: "wss://p.example/v1/realtime?project=clue&colony=kagami", voice: "alloy" });
  const conn = v.connect();
  const ws = instances[0];
  ws.onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-mic" }) });
  await conn;
  ws.sent.length = 0;

  const p1 = v.startListening();
  const p2 = v.startListening();
  assert.equal(gumCalls, 1);

  v.stopListening();
  assert.equal(ws.sent.length, 0, "must not commit an empty buffer when capture never started");

  let stoppedTracks = 0;
  resolveGUM({ getTracks: () => [{ stop() { stoppedTracks++; } }] });
  await Promise.all([p1, p2]);

  assert.equal(stoppedTracks, 1, "resolved MediaStream tracks must be stopped immediately");
  assert.equal(audioCtxCalls, 0, "must not allocate an AudioContext after cancellation");
  assert.equal(v.state, "ready");
  assert.equal(v.mediaStream, null);

  const p3 = v.startListening();
  assert.equal(gumCalls, 2);
  v.disconnect();
  assert.equal(v.state, "disconnected");

  let stoppedTracks2 = 0;
  resolveGUM({ getTracks: () => [{ stop() { stoppedTracks2++; } }] });
  await p3;

  assert.equal(stoppedTracks2, 1, "resolved MediaStream tracks after disconnect must be stopped");
  assert.equal(audioCtxCalls, 0);
  assert.equal(v.state, "disconnected");
});

test("startListening() stops acquired MediaStream tracks if AudioContext setup throws", async () => {
  const { MockWebSocket, instances } = makeMockWsClass();
  let stoppedTracks = 0;
  class FailingAudioContext {
    constructor() {
      throw new Error("AudioContext blocked");
    }
  }
  const w = loadBrowserLib("lib/realtime-voice.js", {
    WebSocket: MockWebSocket,
    setTimeout,
    clearTimeout,
    navigator: {
      mediaDevices: {
        async getUserMedia() {
          return { getTracks: () => [{ stop() { stoppedTracks++; } }] };
        },
      },
    },
  });
  w.AudioContext = FailingAudioContext;

  const errors = [];
  const v = new w.RealtimeVoice({
    proxyUrl: "wss://p.example/v1/realtime?project=clue&colony=kagami",
    voice: "alloy",
    onError: (e) => errors.push(e),
  });
  const conn = v.connect();
  instances[0].onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-err" }) });
  await conn;

  await v.startListening();
  assert.equal(stoppedTracks, 1, "mic tracks must be stopped when AudioContext creation fails");
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /AudioContext blocked/);
  assert.equal(v.state, "ready");
  assert.equal(v.mediaStream, null);
  v.disconnect();
});

test("disconnect() during _playNext stops active BufferSourceNode immediately", async () => {
  let stoppedSource = false;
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
        start() {},
        stop() {
          stoppedSource = true;
          if (src.onended) src.onended();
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

  const v = new w.RealtimeVoice({ proxyUrl: "wss://p.example/v1/realtime?project=clue&colony=kagami", voice: "alloy" });
  v._audioQueue.push(new Int16Array([0, 1000]));
  const playPromise = v._playNext();
  assert.equal(v.state, "speaking");
  v.disconnect();
  await playPromise;
  assert.equal(stoppedSource, true, "disconnect() must stop active playback source");
  assert.equal(closed, true);
  assert.equal(v.state, "disconnected");
});
