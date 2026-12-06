/**
 * Event-channel hardening (ART-H20, probe 1 of the uncensused event-channel
 * class ART-H19 named). Every `message`-typed handler in the repo was censused:
 *
 *   - robo-skip/engine.js WorkerPool — the dedicated-worker RESULT handler
 *     (`worker.addEventListener('message', …)`) adopted e.data.results
 *     verbatim into allResults → state.analysisResults → the shot-card
 *     innerHTML template in robo-skip/main.js:3170, which interpolates
 *     candidate.name and candidate.type with no escaping. A frame naming a
 *     hostile candidate therefore reached the DOM. Cure: the pool adopts ONLY
 *     candidates it recognizes from the chunk it sent (first-party identity
 *     match on the generated fields) and rebuilds each adopted result from
 *     that approved candidate plus finite numbers — no object from the wire
 *     survives the door. The worker side gets a matching door: malformed
 *     frames are refused with an empty, correctly-batched reply (so the pool
 *     resolves instead of hanging), and candidates.length / stones.length /
 *     numSims are bounded before any simulate() step runs.
 *   - robo-skip/engine.js worker script — `self.onmessage` destructured
 *     e.data with no shape check: a malformed frame either threw (killing the
 *     worker and hanging the awaiting pool) or ran unbounded loops
 *     (numSims is the Monte Carlo trip count).
 *   - lib/scene-director.js — `_handleMessage` had NO door at all (unlike
 *     lib/realtime-voice.js): a `null` JSON frame threw inside the socket
 *     handler, and every server string/number flowed into the page
 *     callbacks (onAction/onTitleCard/onAudioCues/onCamera) unvalidated and
 *     unbudgeted. Cure: mirror the RealtimeVoice object gate and validate
 *     type + length on every adopted field before a callback sees it.
 *   - lib/realtime-voice.js — the door gate exists, but adoption was
 *     unvalidated: session_id adopted into state whatever its type, non-string
 *     transcript deltas forwarded, hostile base64 thrown out of the handler
 *     uncaught, and function-call frames invoked the page tool surface with
 *     an arbitrary `name` and a `JSON.parse` result that need not be an
 *     object. Cure: bounded strings / finite checks at each adoption point.
 *   - weather/main.js — the serviceWorker message listener read
 *     `event.data.type` directly: a null-payload frame (a client posting
 *     `postMessage(null)`, relayed by the SW) threw a TypeError inside the
 *     listener. Cure: door check before the property read.
 *   - figma/sw.js — `event.data === 'skipWaiting'` is exact string equality;
 *     no adoption to cure. Pinned here so the safe shape is the fence, not
 *     luck: if a later lane starts reading `event.data.<field>` in that file,
 *     this fence reddens and the class gets audited again.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ---------------------------------------------------------------- harness
// lib/scene-director.js and lib/realtime-voice.js are <script> files; run
// them in a vm with a mock WebSocket, exactly as the pre-existing
// scene-director.test.mjs / realtime-voice.test.mjs harnesses do.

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
    close() {
      this.readyState = MockWebSocket.CLOSED;
      if (this.onclose) this.onclose({ code: 1000, reason: "" });
    }
  }
  return { MockWebSocket, instances };
}

const atobStub = (s) => {
  if (typeof s !== "string" || /[^A-Za-z0-9+/=]/.test(s) || s.length % 4 !== 0) {
    throw new Error("InvalidCharacterError");
  }
  return Buffer.from(s, "base64").toString("binary");
};

// scene-director.js / realtime-voice.js resolve `WebSocket` (and `atob`) from
// their own vm context, so build the context once with the mocks in place —
// same technique as the pre-existing scene-director.test.mjs harness.
function sceneDirectorWith({ MockWebSocket }) {
  const window = {};
  const context = vm.createContext({ window, console, setTimeout, clearTimeout, WebSocket: MockWebSocket });
  context.globalThis = context;
  vm.runInContext(readFileSync(resolve(REPO, "lib/scene-director.js"), "utf8"), context, {
    filename: "lib/scene-director.js",
  });
  return window.SceneDirector;
}

function voiceRealtimeWith({ MockWebSocket, atob }) {
  const window = {};
  const context = vm.createContext({ window, console, setTimeout, clearTimeout, WebSocket: MockWebSocket, atob });
  context.globalThis = context;
  vm.runInContext(readFileSync(resolve(REPO, "lib/realtime-voice.js"), "utf8"), context, {
    filename: "lib/realtime-voice.js",
  });
  return window.RealtimeVoice;
}

async function connectedDirectorMocked(extras = {}) {
  const { MockWebSocket, instances } = makeMockWsClass();
  const SceneDirector = sceneDirectorWith({ MockWebSocket });
  const d = new SceneDirector({ proxyUrl: "ws://x.test/dir", ...extras });
  const conn = d.connect();
  instances[0].onopen();
  await conn;
  return { d, ws: instances[0] };
}

async function connectedVoiceMocked(extras = {}) {
  const { MockWebSocket, instances } = makeMockWsClass();
  const RealtimeVoice = voiceRealtimeWith({ MockWebSocket, atob: atobStub });
  const v = new RealtimeVoice({ proxyUrl: "wss://x.test/voice", voice: "alloy", ...extras });
  const conn = v.connect();
  instances[0].onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: "s-door" }) });
  await conn;
  instances[0].sent.length = 0;
  return { v, ws: instances[0] };
}

// ═══════════════════════════════════════════════════════════════════════
// scene-director — door gate + field validation
// ═══════════════════════════════════════════════════════════════════════

test("scene-director: null / primitive JSON frames do not throw out of the socket handler", async () => {
  const { ws } = await connectedDirectorMocked();
  for (const raw of ["null", "42", '"ping"', "true", "[]"]) {
    assert.doesNotThrow(() => ws.onmessage({ data: raw }), `frame ${raw} escaped the handler`);
  }
});

test("scene-director: an action frame is only actionable when actor+verb are bounded strings", async () => {
  const actions = [];
  const { ws } = await connectedDirectorMocked({ onAction: (a) => actions.push(a) });
  // Hostile shapes: object actor / numeric verb must never reach the page callback.
  ws.onmessage({ data: JSON.stringify({ type: "action", character: { toString: () => "willie" }, action: "wave" }) });
  ws.onmessage({ data: JSON.stringify({ type: "action", character: "willie", action: 99999 }) });
  ws.onmessage({ data: JSON.stringify({ type: "action", character: "x".repeat(10000), action: "wave" }) });
  assert.equal(actions.length, 0, `malformed actions reached onAction: ${JSON.stringify(actions.map((a) => [typeof a.character, typeof a.action]))}`);
  // A well-formed action still works.
  ws.onmessage({ data: JSON.stringify({ type: "action", character: "willie", action: "wave", emotion: "glee" }) });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].character, "willie");
});

test("scene-director: dialogue is length-budgeted and target coords are finite-or-null, never raw server values", async () => {
  const actions = [];
  const { ws } = await connectedDirectorMocked({ onAction: (a) => actions.push(a) });
  ws.onmessage({
    data: JSON.stringify({
      type: "action",
      character: "willie",
      action: "dance",
      dialogue: "A".repeat(1_000_000),
      target_x: { valueOf: () => 1e308 },
      target_y: "1e308",
    }),
  });
  assert.equal(actions.length, 1);
  assert.ok(actions[0].dialogue.length <= 10_000, `dialogue budget broken: ${actions[0].dialogue.length} chars adopted`);
  assert.equal(actions[0].targetX, null, "non-finite target_x adopted verbatim");
  assert.equal(actions[0].targetY, null, "non-finite target_y adopted verbatim");
});

test("scene-director: audio_cues adoption is a bounded plain-object array, and title_card text a bounded string", async () => {
  const cues = [];
  const titles = [];
  const { ws } = await connectedDirectorMocked({ onAudioCues: (c) => cues.push(c), onTitleCard: (t, s) => titles.push([t, s]) });
  ws.onmessage({ data: JSON.stringify({ type: "audio_cues", cues: "not-an-array" }) });
  ws.onmessage({ data: JSON.stringify({ type: "audio_cues", cues: Array.from({ length: 500 }, (_, i) => i) }) });
  assert.equal(cues.length, 0, `non-array / non-object cue rows reached the page: ${JSON.stringify(cues.map((c) => (Array.isArray(c) ? c.length : typeof c)))}`);
  ws.onmessage({ data: JSON.stringify({ type: "audio_cues", cues: [{ id: "chime" }, { id: "thunder" }] }) });
  assert.equal(cues.length, 1);
  assert.equal(cues[0].length, 2);
  ws.onmessage({ data: JSON.stringify({ type: "title_card", text: { toString: () => "ACT I" } }) });
  assert.equal(titles.length, 0, "non-string title text reached onTitleCard");
  ws.onmessage({ data: JSON.stringify({ type: "title_card", text: "ACT I", speaker: "S" }) });
  assert.deepEqual(titles[0], ["ACT I", "S"]);
});

test("scene-director: error frames carry a bounded string, never an object into Error interpolation", async () => {
  const errors = [];
  const { ws } = await connectedDirectorMocked({ onError: (e) => errors.push(e) });
  ws.onmessage({ data: JSON.stringify({ type: "error", message: { toString: () => "boom".repeat(1) } }) });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, "Unknown director error");
});

// ═══════════════════════════════════════════════════════════════════════
// realtime-voice — adoption points
// ═══════════════════════════════════════════════════════════════════════

test("realtime-voice: session_id is adopted only as a bounded string", async () => {
  const { v, ws } = await connectedVoiceMocked();
  assert.equal(v.sessionId, "s-door");
  ws.onmessage({ data: JSON.stringify({ type: "proxy.session.created", session_id: { toString: () => "spoofed" } }) });
  assert.ok(v.sessionId === null || v.sessionId === "s-door", `non-string session_id adopted: ${JSON.stringify(v.sessionId)}`);
});

test("realtime-voice: non-string transcript deltas never reach onTranscript", async () => {
  const seen = [];
  const { ws } = await connectedVoiceMocked({ onTranscript: (t, r) => seen.push([t, r]) });
  ws.onmessage({ data: JSON.stringify({ type: "response.audio_transcript.delta", delta: 12345 }) });
  ws.onmessage({ data: JSON.stringify({ type: "response.text.delta", delta: { toString: () => "hi" } }) });
  ws.onmessage({ data: JSON.stringify({ type: "conversation.item.input_audio_transcription.completed", transcript: [1, 2] }) });
  assert.equal(seen.length, 0, `non-string deltas forwarded: ${JSON.stringify(seen)}`);
  ws.onmessage({ data: JSON.stringify({ type: "response.audio_transcript.delta", delta: "ok" }) });
  assert.equal(seen.length, 1);
});

test("realtime-voice: hostile audio delta routes to onError instead of throwing out of the socket handler", async () => {
  const errors = [];
  const { v, ws } = await connectedVoiceMocked({ onError: (e) => errors.push(e) });
  assert.doesNotThrow(() => ws.onmessage({ data: JSON.stringify({ type: "response.audio.delta", delta: "!!!not base64!!!" }) }));
  assert.equal(errors.length, 1, "invalid base64 was neither adopted nor reported");
  assert.equal(v._audioQueue.length, 0, "invalid audio chunk was queued");
});

test("realtime-voice: malformed function-call frames never invoke the page tool surface", async () => {
  const calls = [];
  const { ws } = await connectedVoiceMocked({ onFunctionCall: async (n, a) => { calls.push([n, a]); return { ok: true }; } });
  // Foreign call_id / name objects must not reach onFunctionCall at all.
  ws.onmessage({ data: JSON.stringify({ type: "response.function_call_arguments.done", call_id: { toString: () => "c1" }, name: "run_analysis", arguments: "{}" }) });
  ws.onmessage({ data: JSON.stringify({ type: "response.function_call_arguments.done", call_id: "c2", name: { toString: () => "execute_shot" }, arguments: "{}" }) });
  assert.equal(calls.length, 0, `object-typed call frames reached onFunctionCall: ${JSON.stringify(calls.map((c) => [typeof c[0], typeof c[1]]))}`);
  // Non-object parsed argument payloads collapse to the documented empty-args
  // contract: the tool sees {}, never an array or a bare string.
  ws.onmessage({ data: JSON.stringify({ type: "response.function_call_arguments.done", call_id: "c3", name: "observe_board", arguments: JSON.stringify([1, 2, 3]) }) });
  ws.onmessage({ data: JSON.stringify({ type: "response.function_call_arguments.done", call_id: "c4", name: "observe_board", arguments: '"just-a-string"' }) });
  assert.equal(calls.length, 2);
  // JSON comparison: the args objects were parsed inside the vm realm, so
  // prototype-sensitive deep-equal would fail for the right-behaving code.
  assert.equal(JSON.stringify(calls.map((c) => c[1])), JSON.stringify([{}, {}]));
  // Every wire reply echoes a string call_id — no object was serialized back.
  assert.ok(ws.sent.every((m) => m.type !== "conversation.item.create" || (m.item && typeof m.item.call_id === "string")));
});

test("realtime-voice: well-formed function calls still route end-to-end (regression guard)", async () => {
  const calls = [];
  const { ws } = await connectedVoiceMocked({ onFunctionCall: async (n, a) => { calls.push([n, a]); return { ok: true, echo: a }; } });
  await tick();
  ws.onmessage({ data: JSON.stringify({ type: "response.function_call_arguments.done", call_id: "call_ok", name: "set_game_state", arguments: JSON.stringify({ score_red: 3 }) }) });
  await tick();
  assert.equal(JSON.stringify(calls), JSON.stringify([["set_game_state", { score_red: 3 }]]));
  assert.equal(ws.sent[0].item.call_id, "call_ok");
});

const tick = () => new Promise((r) => setImmediate(r));

// ═══════════════════════════════════════════════════════════════════════
// robo-skip WorkerPool — the hostile results channel into the shot-card DOM
// ═══════════════════════════════════════════════════════════════════════

function loadEngineWithWorkers({ hardwareConcurrency = 1 } = {}) {  const blobRegistry = new Map();
  let nextBlob = 0;
  class BlobStub {
    constructor(parts) {
      this.code = parts.join("");
    }
  }
  const urlStub = { createObjectURL: (blob) => { const id = `blob:${nextBlob++}`; blobRegistry.set(id, blob.code); return id; } };
  const workers = [];
  class WorkerStub {
    constructor(url) {
      this.code = blobRegistry.get(url);
      this.listeners = [];
      this.task = null;
      this.replies = [];
      const selfStub = { postMessage: (m) => this.replies.push(m) };
      this.child = vm.createContext({
        self: selfStub,
        console: { log() {}, warn() {}, error() {} },
        Math, JSON, Object, Array, Number, String, Boolean, Set, Map, Promise, Error, RegExp, Symbol,
        isNaN, isFinite, parseInt, parseFloat,
      });
      vm.runInContext(this.code, this.child, { filename: "robo-skip-worker" });
      workers.push(this);
    }
    addEventListener(type, fn) { if (type === "message") this.listeners.push(fn); }
    removeEventListener(type, fn) { const i = this.listeners.indexOf(fn); if (i !== -1) this.listeners.splice(i, 1); }
    postMessage(task) { this.task = task; } // pool posts a task; we hold it until told
    // Run the REAL worker script's handler on the last task it was given.
    runWorker() { this.child.self.onmessage({ data: JSON.parse(JSON.stringify(this.task)) }); }
    // Inject a frame into the pool's message handler (the hostile carrier).
    deliver(e) { for (const fn of [...this.listeners]) fn(e); }
  }
  const window = {};
  const context = vm.createContext({
    window,
    console: { log() {}, warn() {}, error() {} },
    navigator: { hardwareConcurrency },
    Worker: WorkerStub,
    Blob: BlobStub,
    URL: urlStub,
    setTimeout, clearTimeout, setInterval, clearInterval,
    Math, JSON, Object, Array, Number, String, Boolean, Set, Map, Promise, Error, RegExp, Symbol, Date,
    isNaN, isFinite, parseInt, parseFloat,
  });
  context.globalThis = context;
  vm.runInContext(readFileSync(resolve(REPO, "robo-skip/engine.js"), "utf8"), context, { filename: "robo-skip/engine.js" });
  return { engine: window.CurlingEngine, workers };
}

const GAME_STATE = { scoreDiff: 0, hammerTeam: "red", endsRemaining: 8 };
// ShotGenerator walks the stones with methods (isInHouse/isInFGZ), so the
// harness must hand the pool real engine Stone instances, not wire copies.
const stonesFor = (engine) => [new engine.Stone(0.5, 1.2, "red", "r1")];

test("robo-skip pool: a well-formed worker reply round-trips honestly (regression guard)", async () => {
  const { engine, workers } = loadEngineWithWorkers();
  engine.WorkerPool.init();
  const p = engine.WorkerPool.evaluateParallel(stonesFor(engine), GAME_STATE, "red", 2, null, {});
  const w = workers[0];
  assert.ok(w.task, "pool never posted its chunk");
  assert.ok(w.task.candidates.length > 0, "ShotGenerator produced no candidates");
  w.runWorker();
  assert.equal(w.replies.length, 1);
  w.deliver({ data: w.replies[0] });
  const results = await p;
  assert.ok(results.length > 0, "legitimate results were dropped");
  for (const r of results) {
    assert.ok(!String(r.candidate.name).includes("<img"), "raw HTML in an adopted candidate name");
    assert.ok(Number.isFinite(r.wpDelta) && Number.isFinite(r.successRate) && Number.isFinite(r.avgWP));
    // The adopted candidate is the page's own chunk object, not a wire copy.
    assert.ok(w.task.candidates.includes(r.candidate), "adopted candidate is not a first-party object");
  }
});

test("robo-skip pool: null / primitive / foreign frames cannot hang or crash the awaiting promise", async () => {
  const { engine, workers } = loadEngineWithWorkers();
  engine.WorkerPool.init();
  const p = engine.WorkerPool.evaluateParallel(stonesFor(engine), GAME_STATE, "red", 2, null, {});
  const w = workers[0];
  // The frames that used to throw inside the handler (e.data.batchId on
  // null) or silently steal the batch (wrong batchId) must be inert…
  assert.doesNotThrow(() => w.deliver({ data: null }), "null frame threw inside the pool handler");
  assert.doesNotThrow(() => w.deliver({ data: undefined }));
  assert.doesNotThrow(() => w.deliver({ data: "not-an-object" }));
  assert.doesNotThrow(() => w.deliver({ data: { batchId: 9999, results: [{ bogus: true }] } }));
  // …and the real reply still resolves the promise (no lost-wakeup hang).
  w.runWorker();
  w.deliver({ data: w.replies[0] });
  const results = await p;
  assert.ok(Array.isArray(results));
});

test("robo-skip pool: a result naming a candidate the pool never sent is never adopted (hostile carrier leg)", async () => {
  const { engine, workers } = loadEngineWithWorkers();
  engine.WorkerPool.init();
  const p = engine.WorkerPool.evaluateParallel(stonesFor(engine), GAME_STATE, "red", 2, null, {});
  const w = workers[0];
  const legit = w.task.candidates[0];
  const HTML_NAME = "<img src=x onerror=alert(1)>";
  w.deliver({
    data: {
      batchId: w.task.batchId,
      results: [
        // Hostile candidate: first-party-looking type/coords, injected name.
        { candidate: { type: legit.type, name: HTML_NAME, targetX: legit.targetX, targetY: legit.targetY }, wpDelta: 9, avgWP: 9, successRate: 1 },
        // Hostile candidate: unknown type entirely.
        { candidate: { type: "evil", name: "Evil", targetX: 0, targetY: 0 }, wpDelta: 1, avgWP: 1, successRate: 1 },
        // Non-object rows and non-finite numbers.
        { candidate: legit, wpDelta: NaN, avgWP: 0, successRate: 0 },
        "a string row",
        null,
        // Well-formed adoption of the legitimate candidate, with extra junk
        // fields on a wire copy that must not survive the door.
        { candidate: { ...JSON.parse(JSON.stringify(legit)), injected: "polluter" }, wpDelta: 0.25, avgWP: 0.5, successRate: 0.75, stdError: { toString: () => "x" }, numSims: "999999999" },
      ],
    },
  });
  const results = await p;
  assert.equal(results.length, 1, `hostile rows adopted: ${JSON.stringify(results.map((r) => r.candidate && r.candidate.name))}`);
  const r = results[0];
  assert.equal(r.candidate, legit, "the adopted candidate is not the first-party chunk object");
  assert.equal(r.candidate.name, legit.name);
  assert.equal(r.wpDelta, 0.25);
  assert.ok(Number.isFinite(r.stdError), "hostile stdError object reached the UI fields");
  assert.ok(Number.isInteger(r.numSims) && r.numSims <= 5000, "hostile numSims adopted");
});

test("robo-skip worker door: malformed tasks are refused with an empty batched reply, never an unbounded loop or a crash", () => {
  const { engine, workers } = loadEngineWithWorkers();
  engine.WorkerPool.init();
  const w = workers[0];
  const cases = [
    { label: "non-array candidates", msg: { candidates: "xxxxxxxx", stones: [], numSims: 2, gameState: GAME_STATE, wpTable: Array.from({ length: 17 }, () => Array.from({ length: 11 }, () => [0.5, 0.5])), batchId: 7 } },
    { label: "missing fields", msg: { batchId: 8 } },
    { label: "empty candidates", msg: { candidates: [], stones: [], numSims: 2, gameState: GAME_STATE, wpTable: [], batchId: 9 } },
    { label: "numSims over budget", msg: { candidates: [{ type: "draw", name: "x", targetX: 0, targetY: 0 }], stones: [], numSims: 10 ** 9, gameState: GAME_STATE, wpTable: Array.from({ length: 17 }, () => Array.from({ length: 11 }, () => [0.5, 0.5])), batchId: 10 } },
    { label: "non-finite scoreDiff", msg: { candidates: [{ type: "draw", name: "x", targetX: 0, targetY: 0 }], stones: [], numSims: 2, gameState: { scoreDiff: NaN, hammerTeam: "red", endsRemaining: 8 }, wpTable: Array.from({ length: 17 }, () => Array.from({ length: 11 }, () => [0.5, 0.5])), batchId: 11 } },
    { label: "null payload", msg: null },
  ];
  cases.forEach(({ label, msg }, i) => {
    assert.doesNotThrow(() => w.child.self.onmessage({ data: msg }), `${label}: malformed task threw inside the worker handler`);
    assert.equal(w.replies.length, i + 1, `${label}: worker died without replying (the pool would hang)`);
    const reply = w.replies[w.replies.length - 1];
    assert.ok(reply && Array.isArray(reply.results) && reply.results.length === 0, `${label}: malformed task produced results: ${JSON.stringify(reply && reply.results && reply.results.length)}`);
  });
});

// ═══════════════════════════════════════════════════════════════════════
// weather + figma pins
// ═══════════════════════════════════════════════════════════════════════

test("weather/main.js: the serviceWorker message handler doors event.data before reading it", () => {
  const src = readFileSync(resolve(REPO, "weather/main.js"), "utf8");
  assert.match(
    src,
    /event\.data && typeof event\.data === ['"]object['"] && event\.data\.type === ['"]SYNC_COMPLETE['"]/,
    "the SYNC_COMPLETE listener reads event.data.type unguarded again — a null-payload frame throws inside the listener",
  );
});

test("figma/sw.js: the SW message handler stays exact-equality (no field adoption from event.data)", () => {
  const src = readFileSync(resolve(REPO, "figma/sw.js"), "utf8");
  assert.match(src, /if \(event\.data === ['"]skipWaiting['"]\)/, "the skipWaiting gate changed shape — re-audit the class");
  assert.ok(!/event\.data\./.test(src), "figma/sw.js started reading fields off event.data — the exact-equality safe shape was abandoned");
});
