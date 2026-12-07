/**
 * ART-H23 — realtime-proxy inbound frame doors (the class ART-H22 named next).
 *
 * Census of the server-side WebSocket message paths in realtime-proxy/ (the
 * relay family), done the same way the sw.js family was censused in H21/H22:
 *   realtime-proxy/server.js       — clientWs 'message': NO per-frame door.
 *     Binary frames, non-JSON text, and frames up to the ws default transport
 *     ceiling (100 MiB) were relayed verbatim to api.openai.com under the
 *     operator's own API key; the token bucket counts frames, not bytes, so a
 *     byte-flood under the message cap was fully adoptable. upstreamWs
 *     'message': same — unbounded buffering, JSON.parse of every frame, and
 *     pass-through to the browser, on a shared-cpu-1x/256mb Fly machine (see
 *     realtime-proxy/fly.toml) whose ws default buffer dwarfs its entire RAM.
 *     CURED: evaluateRelayFrame at both doors + maxPayload at both sockets.
 *   realtime-proxy/claude-proxy.js — ws 'message': NO transport ceiling either;
 *     an oversized scene_tick was JSON.parse'd and its events array adopted
 *     into director history, which is re-sent to the Anthropic API (a paid
 *     sink) on every subsequent tick. CURED: maxPayload + same frame door.
 *   CostMeter.record — already schema-doored (type must be 'response.done',
 *     usage must be a plain object, token numbers via num() finite/non-negative);
 *     pinned here as a clean-site pin, no cure needed.
 *   The metering values adopted from upstream (`usage` fields) never reach any
 *     sink unclamped: they flow only into meter.cents/responses/tokens, which
 *     /stats and the cost cap read — bounded by construction.
 *
 * Client-side (lib/realtime-voice.js) message handling was fenced in ART-H20;
 * this file censuses the SERVER side, which H20's browser-listener census
 * never covered. Browser clients of this proxy (realtime-voice.js,
 * scene-director.js) send only JSON.stringify'd text objects — the door's
 * 256 KiB client ceiling is the same figure realtime-voice.js pins for a
 * legitimate audio delta (AUDIO_DELTA_MAX = 262144), and the 1 MiB upstream
 * ceiling is ~4x that, far above any real protocol frame while ~100x below
 * the ws default.
 *
 * Harness: the ESM server bodies are loaded via node:vm with mock 'http' and
 * 'ws' modules (the H21/H22 node:vm mock technique adapted to ws frames —
 * import statements are rewritten to injected deps so the REAL handler bodies
 * run offline, matching the realtime-proxy-guards.test.mjs rule that this
 * suite never needs Docker-only npm deps). Hostile legs were RED against
 * 95214982 (the ART-H22 head) before the doors existed; pins are the pre-
 * existing real-traffic behavior the cure must not break.
 *
 * ART-H24 extended the census to what the frame door cannot see in
 * claude-proxy.js: admission. server.js carries the trio between a client and
 * its paid sink — an origin check (close 4003), a session capacity
 * (MAX_SESSIONS, close 4029) and a per-session token bucket; claude-proxy
 * carried none of the three, so a single session could fan out scene_ticks
 * without bound into api.anthropic.com on the operator's key, from any origin,
 * with any number of concurrent director sessions admitted. The trio legs
 * below were RED against 1ca3610 (the ART-H23 head). The frame-door legs above
 * are pins the trio must not disturb, and MAX_FRAME_BYTES stays pinned to
 * AUDIO_DELTA_MAX = 262144 (H23 rec 2 — the door does not widen here).
 *
 * Filed by lane OMNIRATCHET-ART-H23 (frame doors) and extended by lane
 * OMNIRATCHET-ART-H24 (admission trio), 2026-12-06, campaign OMNIRATCHET-1205.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROXY_DIR = join(REPO, "realtime-proxy");

// Real, dependency-free modules (same rule as realtime-proxy-guards.test.mjs).
const Guards = await import("../../realtime-proxy/proxy-guards.js");
const CostMeterModule = await import("../../realtime-proxy/cost-meter.js");

const BASE_ENV = Object.freeze({
  OPENAI_API_KEY: "sk-test-key",
  REALTIME_MODEL: "gpt-realtime",
  REALTIME_PRICE_TEXT_IN_PER_MTOK: "4",
  REALTIME_PRICE_TEXT_OUT_PER_MTOK: "24",
  REALTIME_PRICE_AUDIO_IN_PER_MTOK: "32",
  REALTIME_PRICE_AUDIO_OUT_PER_MTOK: "64",
});

const CLAUDE_ENV = Object.freeze({
  ANTHROPIC_API_KEY: "sk-ant-test",
  CLAUDE_DIRECTOR_MODEL: "claude-opus-5-5",
});

// ---------------------------------------------------------------- harness

/** Rewrite `import {A, B} from 'x'` / `import D from 'x'` into __deps lookups. */
function esmBodyToVmSource(src) {
  return src
    .replace(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]\s*;?/g,
      (_m, names, mod) => `const {${names}} = __deps[${JSON.stringify(mod)}];`)
    .replace(/import\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]\s*;?/g,
      (_m, name, mod) =>
        `const ${name} = __deps[${JSON.stringify(mod)}]?.default ?? __deps[${JSON.stringify(mod)}];`);
}

function makeWsMocks() {
  const instances = [];
  class FakeWebSocket {
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url, options = {}) {
      this.url = url;
      this.options = options;
      this.handlers = {};
      this.sent = [];
      this.closed = null;
      this.readyState = FakeWebSocket.OPEN;
      instances.push(this);
    }
    on(event, fn) { (this.handlers[event] ||= []).push(fn); return this; }
    send(payload) { this.sent.push(typeof payload === "string" ? payload : String(payload)); }
    close(code, reason) {
      this.closed = { code: code ?? 1005, reason: reason ?? "" };
      this.readyState = FakeWebSocket.CLOSED;
    }
    fire(event, ...args) {
      for (const fn of this.handlers[event] || []) fn(...args);
    }
  }
  const servers = [];
  class FakeWebSocketServer {
    constructor(options = {}) {
      this.options = options;
      this.handlers = {};
      servers.push(this);
    }
    on(event, fn) { (this.handlers[event] ||= []).push(fn); return this; }
    close() { this.closed = true; }
    connect(req) {
      const client = new FakeWebSocket("client://test");
      for (const fn of this.handlers.connection || []) fn(client, req);
      return client;
    }
  }
  return { FakeWebSocket, FakeWebSocketServer, instances, servers };
}

/**
 * Load realtime-proxy/server.js or claude-proxy.js in a vm with mock network
 * modules and the REAL cost-meter/proxy-guards. Returns the wiring handles.
 */
function loadProxy(relPath, { env = {} } = {}) {
  const src = readFileSync(resolve(REPO, relPath), "utf8");
  const logs = { log: [], warn: [], error: [] };
  const { FakeWebSocket, FakeWebSocketServer, instances, servers } = makeWsMocks();
  const anthropic = { constructed: [], turns: [] };
  class AnthropicMock {
    constructor(opts) { anthropic.constructed.push(opts); }
    get messages() {
      return {
        stream: (opts) => {
          anthropic.turns.push(opts);
          return { on() {}, finalMessage: async () => ({ id: "msg_test" }) };
        },
      };
    }
  }
  const httpServer = {
    listen: () => {},
    close: (cb) => { if (cb) cb(); },
  };
  const signals = {};
  const context = vm.createContext({
    __deps: {
      http: { createServer: () => httpServer },
      ws: { WebSocketServer: FakeWebSocketServer, WebSocket: FakeWebSocket },
      "./cost-meter.js": CostMeterModule,
      "./proxy-guards.js": Guards,
      "@anthropic-ai/sdk": AnthropicMock,
    },
    console: {
      log: (...a) => logs.log.push(a.join(" ")),
      warn: (...a) => logs.warn.push(a.join(" ")),
      error: (...a) => logs.error.push(a.join(" ")),
    },
    process: {
      env: { ...BASE_ENV, ...env },
      exit: (code) => { throw new Error(`process.exit(${code})`); },
      uptime: () => 1,
      on: (ev, fn) => { signals[ev] = fn; },
    },
    Buffer,
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
  });
  vm.runInContext(esmBodyToVmSource(src), context, { filename: relPath });

  const wss = servers[0];
  return {
    logs,
    anthropic,
    wss,
    upstreams: () => instances.filter((w) => String(w.url).startsWith("wss://")),
    connect(overrides = {}) {
      const req = {
        socket: { remoteAddress: "203.0.113.7" },
        url: "/?project=robo-skip&colony=forge",
        ...overrides,
        headers: {
          origin: "https://awktavian.github.io",
          ...(overrides.headers || {}),
        },
      };
      const client = wss.connect(req);
      const upstream = instances.filter((w) => String(w.url).startsWith("wss://")).at(-1);
      return { client, upstream };
    },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

// ---------------------------------------------------------------- standing fence (source-level)

function proxyServerSources() {
  return readdirSync(PROXY_DIR)
    .filter((f) => f.endsWith(".js") && !f.startsWith("test-"))
    .map((f) => [f, readFileSync(join(PROXY_DIR, f), "utf8")])
    .filter(([, src]) => /\.on\(\s*['"]message['"]\s*,/.test(src));
}

/** Extract each .on('message', cb) callback body by brace matching. */
function messageHandlerBodies(src) {
  const bodies = [];
  const re = /\.on\(\s*['"]message['"]\s*,/g;
  let m;
  while ((m = re.exec(src))) {
    let i = re.lastIndex;
    while (i < src.length && src[i] !== "{") i += 1;
    let depth = 0;
    for (let j = i; j < src.length; j += 1) {
      if (src[j] === "{") depth += 1;
      else if (src[j] === "}") {
        depth -= 1;
        if (depth === 0) { bodies.push(src.slice(i, j + 1)); break; }
      }
    }
  }
  return bodies;
}

test("census: the tracked server-side ws family is exactly server.js + claude-proxy.js, and nothing outside realtime-proxy constructs a WebSocketServer (standing fence, ART-H23)", () => {
  const constructing = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === ".git" || entry === "medverify" || entry === "tests") continue;
      const p = join(dir, entry);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (entry.endsWith(".js") && readFileSync(p, "utf8").includes("new WebSocketServer")) {
        constructing.push(p.slice(REPO.length + 1));
      }
    }
  };
  walk(REPO);
  assert.deepEqual(constructing.sort(), ["realtime-proxy/claude-proxy.js", "realtime-proxy/server.js"]);
});

test("every server-side message handler in realtime-proxy runs the frame door before it touches any sink (standing fence, ART-H23)", () => {
  const files = proxyServerSources();
  assert.equal(files.length, 2, `expected the two censused servers, got ${JSON.stringify(files.map(([f]) => f))}`);
  for (const [name, src] of files) {
    const bodies = messageHandlerBodies(src);
    assert.ok(bodies.length >= 1, `${name}: message handler vanished — fence cannot verify`);
    for (const body of bodies) {
      assert.ok(
        body.includes("evaluateRelayFrame"),
        `${name}: a .on('message') handler adopts frames with no per-frame door`,
      );
    }
    // Transport ceiling must exist at every socket construction in the file.
    for (const m of src.matchAll(/new WebSocketServer\((\{[\s\S]*?\})\)/g)) {
      assert.match(m[1], /maxPayload/, `${name}: WebSocketServer without a transport maxPayload ceiling`);
    }
    for (const m of src.matchAll(/new WebSocket\(([\s\S]*?)\)\s*;/g)) {
      assert.match(m[1], /maxPayload/, `${name}: outbound WebSocket without a transport maxPayload ceiling`);
    }
    // Raw relay of an undecoded frame buffer is banned family-wide (H22 shape).
    assert.ok(
      !/send\(\s*data\.toString\(\)\s*\)/.test(src),
      `${name}: raw data.toString() relay reintroduced`,
    );
  }
});

// ---------------------------------------------------------------- config (proxy-guards)

test("parseProxyConfig mints per-frame ceilings sized to the real client, and rejects junk bounds (red before the door)", () => {
  const good = Guards.parseProxyConfig(BASE_ENV);
  assert.equal(good.ok, true);
  assert.equal(good.config.maxClientFrameBytes, 262144, "client ceiling must default to the pinned AUDIO_DELTA_MAX");
  assert.equal(good.config.maxUpstreamFrameBytes, 1048576);

  for (const [key, bad] of [
    ["MAX_CLIENT_FRAME_BYTES", "0"],
    ["MAX_CLIENT_FRAME_BYTES", "-5"],
    ["MAX_CLIENT_FRAME_BYTES", "12.5"],
    ["MAX_CLIENT_FRAME_BYTES", "1e9"],   // above the 8 MiB hard maximum
    ["MAX_UPSTREAM_FRAME_BYTES", "nope"],
    ["MAX_UPSTREAM_FRAME_BYTES", "67108864"], // above the 16 MiB hard maximum
  ]) {
    const res = Guards.parseProxyConfig({ ...BASE_ENV, [key]: bad });
    assert.equal(res.ok, false, `${key}=${bad} must fail validation`);
    assert.ok(res.missing.some((e) => e.startsWith(key)), `${key}=${bad} not named in missing list`);
  }

  const tuned = Guards.parseProxyConfig({ ...BASE_ENV, MAX_CLIENT_FRAME_BYTES: "65536", MAX_UPSTREAM_FRAME_BYTES: "2097152" });
  assert.equal(tuned.ok, true);
  assert.equal(tuned.config.maxClientFrameBytes, 65536);
  assert.equal(tuned.config.maxUpstreamFrameBytes, 2097152);
});

test("parseClaudeProxyConfig mints a director frame ceiling (red before the door)", () => {
  const base = { ANTHROPIC_API_KEY: "sk-ant-test", CLAUDE_DIRECTOR_MODEL: "claude-opus-5-5" };
  const good = Guards.parseClaudeProxyConfig(base);
  assert.equal(good.ok, true);
  assert.equal(good.config.maxFrameBytes, 262144);
  const bad = Guards.parseClaudeProxyConfig({ ...base, MAX_FRAME_BYTES: "0" });
  assert.equal(bad.ok, false);
  assert.ok(bad.missing.some((e) => e.startsWith("MAX_FRAME_BYTES")));
});

// ---------------------------------------------------------------- door unit

test("evaluateRelayFrame: normalizes frame inputs, fails closed on bad limits, UTF-8, and event shape (red before the door)", () => {
  const door = Guards.evaluateRelayFrame;
  assert.equal(typeof door, "function", "proxy-guards exports evaluateRelayFrame");

  // fail-closed on an insane ceiling
  assert.equal(door(Buffer.from("{}"), { maxBytes: Number.NaN }).adopt, false);
  assert.equal(door(Buffer.from("{}"), { maxBytes: 0 }).adopt, false);
  assert.equal(door(Buffer.from("{}"), {}).adopt, false);

  const ok = door(JSON.stringify({ type: "session.update" }), { maxBytes: 1024 });
  assert.equal(ok.adopt, true);
  assert.equal(ok.event.type, "session.update");
  assert.equal(typeof ok.text, "string");

  // 8 NUL bytes are valid UTF-8 but not JSON → the schema door answers, not a crash
  assert.equal(door(new ArrayBuffer(8), { maxBytes: 1024 }).violation, "not-json");
  assert.equal(door(new Uint8Array([0xff, 0xfe]).buffer, { isBinary: true, maxBytes: 1024 }).violation, "binary");
  assert.equal(door(Buffer.from([0xc3, 0x28]), { maxBytes: 1024 }).violation, "not-utf8");
  assert.equal(door(Buffer.from("}{"), { maxBytes: 1024 }).violation, "not-json");
  assert.equal(door(Buffer.from("42"), { maxBytes: 1024 }).violation, "not-object");
  assert.equal(door(Buffer.from("[1,2]"), { maxBytes: 1024 }).violation, "not-object");
  assert.equal(door(Buffer.from('{"x":1}'), { maxBytes: 1024 }).violation, "no-type");
  assert.equal(door(Buffer.from(JSON.stringify({ type: "t".repeat(129) })), { maxBytes: 1024 }).violation, "no-type");
  assert.equal(door(Buffer.from("x".repeat(1025)), { maxBytes: 1024 }).violation, "oversize");
  assert.equal(door(null, { maxBytes: 1024 }).violation, "unframed");

  // transport-only mode (no event schema required): plain text passes, binary does not
  const raw = door(Buffer.from("hello"), { maxBytes: 1024, requireEventObject: false });
  assert.equal(raw.adopt, true);
  assert.equal(raw.event, undefined);
});

// ---------------------------------------------------------------- server.js behavior (client → upstream)

test("client→upstream: oversized frame is NOT relayed to OpenAI and the connection closes 4413 (red before the door)", () => {
  const h = loadProxy("realtime-proxy/server.js");
  const { client, upstream } = h.connect();
  client.fire("message", Buffer.from("x".repeat(1_000_000)), false);
  assert.equal(upstream.sent.length, 0, "a 1 MB frame was relayed upstream on the operator's API key");
  assert.equal(client.closed?.code, 4413);
});

test("client→upstream: binary frame is NOT relayed; close 4400 (red before the door)", () => {
  const h = loadProxy("realtime-proxy/server.js");
  const { client, upstream } = h.connect();
  client.fire("message", Buffer.from([0xff, 0xfe, 0x00, 0x01]), true);
  assert.equal(upstream.sent.length, 0, "a binary frame was stringified and relayed as a text event");
  assert.equal(client.closed?.code, 4400);
});

test("client→upstream: non-JSON and non-object frames are NOT relayed; close 4400 (red before the door)", () => {
  for (const junk of ["}{ not json", "42", "[1,2]", '"hello"', "{}", JSON.stringify({ type: 42 })]) {
    const h = loadProxy("realtime-proxy/server.js");
    const { client, upstream } = h.connect();
    client.fire("message", Buffer.from(junk), false);
    assert.equal(upstream.sent.length, 0, `relay adopted junk frame: ${junk}`);
    assert.equal(client.closed?.code, 4400, `junk frame ${junk} must close the door, not the parser`);
  }
});

test("client→upstream: the door runs even while upstream is still connecting (red before the door)", () => {
  const h = loadProxy("realtime-proxy/server.js");
  const { client, upstream } = h.connect();
  upstream.readyState = 0; // CONNECTING — pre-door code returned silently and dropped the frame uncounted
  client.fire("message", Buffer.from("x".repeat(1_000_000)), false);
  assert.equal(client.closed?.code, 4413, "hostile frames must be answered at the door regardless of upstream state");
});

test("client→upstream: a well-formed Realtime event still relays byte-exactly (pin)", () => {
  const h = loadProxy("realtime-proxy/server.js");
  const { client, upstream } = h.connect();
  const frame = JSON.stringify({ type: "input_audio_buffer.append", audio: "AAAA" });
  client.fire("message", Buffer.from(frame), false);
  assert.deepEqual(upstream.sent, [frame], "legitimate voice traffic must survive the door");
  assert.equal(client.closed, null);
});

test("client→upstream: the token bucket still counts frames and answers rate_limited, not silent drops (pin)", () => {
  const h = loadProxy("realtime-proxy/server.js");
  const { client, upstream } = h.connect();
  const frame = JSON.stringify({ type: "input_audio_buffer.append", audio: "AAAA" });
  for (let i = 0; i < 31; i += 1) client.fire("message", Buffer.from(frame), false);
  assert.equal(upstream.sent.length, 30, "burst=30 must still be the relayable window");
  assert.ok(client.sent.some((s) => s.includes("proxy.rate_limited")), "the 31st frame must get the rate_limited reply");
});

// ---------------------------------------------------------------- server.js behavior (upstream → client)

test("upstream→client: oversized upstream frame is neither metered nor forwarded; session closes 4503 (red before the door)", () => {
  const h = loadProxy("realtime-proxy/server.js");
  const { client, upstream } = h.connect();
  upstream.fire("message", Buffer.from(JSON.stringify({ type: "x", blob: "y".repeat(2_000_000) })), false);
  assert.equal(client.sent.length, 0, "a 2 MB frame was allocated, parsed, and pushed at the browser");
  assert.equal(client.closed?.code, 4503);
});

test("upstream→client: binary and non-JSON frames are protocol breach — dropped and closed, not forwarded (red before the door)", () => {
  for (const [payload, isBinary] of [
    [Buffer.from([0xff, 0xd8, 0xff]), true],
    [Buffer.from("not json at all"), false],
  ]) {
    const h = loadProxy("realtime-proxy/server.js");
    const { client, upstream } = h.connect();
    upstream.fire("message", payload, isBinary);
    assert.equal(client.sent.length, 0, "raw junk was forwarded to the browser verbatim");
    assert.equal(client.closed?.code, 4503);
  }
});

test("upstream→client: a normal event frame still passes through verbatim (pin)", () => {
  const h = loadProxy("realtime-proxy/server.js");
  const { client, upstream } = h.connect();
  const frame = JSON.stringify({ type: "response.audio.delta", delta: "QUJD" });
  upstream.fire("message", Buffer.from(frame), false);
  assert.deepEqual(client.sent, [frame]);
  assert.equal(client.closed, null);
});

test("upstream→client: response.done usage metering and the cost cap still behave (pin, H22 regression)", () => {
  const h = loadProxy("realtime-proxy/server.js");
  const { client, upstream } = h.connect();
  // textIn = $4/1M tok; 1M input text tokens = 400¢ ≥ SESSION_COST_CAP 200¢ default.
  const done = JSON.stringify({
    type: "response.done",
    response: { usage: { input_tokens: 1_000_000, input_token_details: { text_tokens: 1_000_000 } } },
  });
  upstream.fire("message", Buffer.from(done), false);
  const cost = client.sent.find((s) => s.includes("proxy.session.cost"));
  const limit = client.sent.find((s) => s.includes("proxy.session.cost_limit"));
  assert.ok(cost, "usage block was not metered");
  assert.ok(limit, "cost cap did not fire");
  assert.equal(client.closed?.code, 4028);
  // cap reached ⇒ the done frame itself is NOT forwarded (cleanup returns first, as in H22)
  assert.ok(!client.sent.includes(done));
});

// ---------------------------------------------------------------- claude-proxy.js behavior

test("claude-proxy: oversized scene_tick is NOT adopted into director history/API sink (red before the door)", () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
  const { client } = h.connect();
  const fat = JSON.stringify({ type: "scene_tick", tick_number: 1, events: Array.from({ length: 20000 }, (_, i) => ({ name: `e${i}`, detail: "d".repeat(50) })) });
  assert.ok(fat.length > 262144);
  client.fire("message", Buffer.from(fat), false);
  assert.equal(h.anthropic.turns.length, 0, "a megabyte events array reached the Anthropic request builder");
  assert.equal(client.closed?.code, 4413);
});

test("claude-proxy: binary and malformed frames never enqueue a tick (red before the door)", () => {
  for (const [payload, isBinary] of [
    [Buffer.from([0x89, 0x50, 0x4e, 0x47]), true],
    [Buffer.from("}{ not json"), false],
  ]) {
    const h = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
    const { client } = h.connect();
    client.fire("message", payload, isBinary);
    assert.equal(h.anthropic.turns.length, 0);
    assert.equal(client.closed?.code, 4400);
  }
});

test("claude-proxy: a well-formed scene_tick still drives the director (pin)", async () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
  const { client } = h.connect();
  client.fire("message", Buffer.from(JSON.stringify({ type: "scene_tick", tick_number: 3, elapsed_ms: 900, scene_state: { characters: {}, world: null }, events: [{ name: "whistle" }] })), false);
  await flush();
  assert.equal(h.anthropic.turns.length, 1, "scene direction must survive the door");
  assert.equal(client.closed, null);
});

// ------------------------------------------------- claude-proxy admission trio (ART-H24)

const SCENE_TICK = (n) => JSON.stringify({
  type: "scene_tick",
  tick_number: n,
  elapsed_ms: n * 100,
  scene_state: { characters: {}, world: null },
  events: [{ name: "whistle" }],
});

test("claude-proxy: parseClaudeProxyConfig mints the admission trio from the server.js env budget, rejects junk bounds, and keeps the H23 frame door (red before the trio)", () => {
  const good = Guards.parseClaudeProxyConfig(CLAUDE_ENV);
  assert.equal(good.ok, true);
  assert.equal(good.config.maxSessions, 5, "director sessions must default to the server.js MAX_SESSIONS budget");
  assert.equal(good.config.rateTokensPerSec, 10);
  assert.equal(good.config.rateBucketMax, 30);
  assert.equal(good.config.allowedOrigins, null, "unset ALLOWED_ORIGINS must mean 'all', like server.js");
  // H23 rec 2: the frame door stays pinned to AUDIO_DELTA_MAX — this lane must not widen it.
  assert.equal(good.config.maxFrameBytes, 262144);

  const tuned = Guards.parseClaudeProxyConfig({
    ...CLAUDE_ENV,
    ALLOWED_ORIGINS: "https://a.test, https://b.test",
    MAX_SESSIONS: "1",
    RATE_BUCKET_MAX: "2",
  });
  assert.equal(tuned.ok, true);
  assert.deepEqual(tuned.config.allowedOrigins, ["https://a.test", "https://b.test"]);
  assert.equal(tuned.config.maxSessions, 1);
  assert.equal(tuned.config.rateBucketMax, 2);

  for (const [key, bad] of [["MAX_SESSIONS", "0"], ["RATE_TOKENS_PER_SEC", "-3"], ["RATE_BUCKET_MAX", "nope"]]) {
    const res = Guards.parseClaudeProxyConfig({ ...CLAUDE_ENV, [key]: bad });
    assert.equal(res.ok, false, `${key}=${bad} must fail validation`);
    assert.ok(res.missing.some((e) => e.startsWith(key)), `${key}=${bad} not named in missing list`);
  }
});

test("claude-proxy: a scene_tick from a disallowed Origin never reaches the paid sink — close 4003 at admission (red before the trio)", async () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", {
    env: { ...CLAUDE_ENV, ALLOWED_ORIGINS: "https://awktavian.github.io" },
  });
  const { client } = h.connect({ headers: { origin: "https://evil.example" } });
  client.fire("message", Buffer.from(SCENE_TICK(1)), false);
  await flush();
  assert.equal(client.closed?.code, 4003, "an Origin outside ALLOWED_ORIGINS was admitted to the director");
  assert.equal(h.anthropic.turns.length, 0, "a tick from a disallowed origin drove a paid Anthropic call");
});

test("claude-proxy: connections beyond MAX_SESSIONS are refused 4029 and their ticks never fan out (red before the trio)", async () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", { env: { ...CLAUDE_ENV, MAX_SESSIONS: "2" } });
  const a = h.connect();
  const b = h.connect();
  const c = h.connect();
  assert.equal(a.client.closed, null, "sessions inside capacity must be admitted");
  assert.equal(b.client.closed, null);
  assert.equal(c.client.closed?.code, 4029, "a third director session was admitted on MAX_SESSIONS=2");
  c.client.fire("message", Buffer.from(SCENE_TICK(1)), false);
  await flush();
  assert.equal(h.anthropic.turns.length, 0, "the over-capacity session fanned out to the paid sink anyway");
});

test("claude-proxy: a single session cannot fan out unbounded ticks into the paid sink — the bucket answers, not silence (red before the trio)", async () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", {
    env: { ...CLAUDE_ENV, RATE_BUCKET_MAX: "2", RATE_TOKENS_PER_SEC: "1" },
  });
  const { client } = h.connect();
  for (let n = 1; n <= 3; n += 1) client.fire("message", Buffer.from(SCENE_TICK(n)), false);
  await flush();
  assert.equal(h.anthropic.turns.length, 2, "the 3rd tick passed an absent rate check into the Anthropic request builder");
  assert.ok(
    client.sent.some((s) => s.includes("rate limited")),
    "a bucket-refused frame must answer the client (scene-director.js reschedules its loop on the error channel, never on silence)",
  );
  assert.equal(client.closed, null, "rate limiting answers, it does not evict — same policy as server.js");
});

test("claude-proxy: legit traffic still drives the director with the trio wired (pin)", async () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", {
    env: { ...CLAUDE_ENV, ALLOWED_ORIGINS: "https://awktavian.github.io", MAX_SESSIONS: "3" },
  });
  const first = h.connect();
  const second = h.connect();
  first.client.fire("message", Buffer.from(SCENE_TICK(1)), false);
  second.client.fire("message", Buffer.from(SCENE_TICK(1)), false);
  await flush();
  assert.equal(h.anthropic.turns.length, 2, "two allowed sessions within capacity must both direct");
  assert.equal(first.client.closed, null);
  assert.equal(second.client.closed, null);
});

test("claude-proxy.js carries all three admission doors between the frame door and the paid sink (standing fence, ART-H24)", () => {
  const src = readFileSync(join(PROXY_DIR, "claude-proxy.js"), "utf8");
  assert.match(src, /isWsOriginAllowed\(/, "claude-proxy has no origin door");
  assert.match(src, /new TokenBucket\(/, "claude-proxy has no rate bucket");
  assert.match(src, /close\(4029/, "claude-proxy has no capacity refusal");
  const bodies = messageHandlerBodies(src);
  const sink = bodies.find((b) => b.includes("enqueueTick"));
  assert.ok(sink, "no message handler reaches the director sink — fence cannot verify");
  const consume = sink.indexOf("consume(");
  assert.notEqual(consume, -1, "the sink is reachable without a rate check");
  assert.ok(consume < sink.indexOf("enqueueTick"), "the rate check must run BEFORE a tick is enqueued to the paid sink");
});
