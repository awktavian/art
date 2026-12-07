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
 * ART-H25 closes the dimension the trio still cannot see: WHAT A SESSION
 * SPENDS. server.js cuts every session at SESSION_COST_CAP on metered
 * `response.done` usage (close 4028); claude-proxy carried no cost meter at
 * all, so an admitted director session could stream Anthropic turns forever.
 * The cure reuses the existing module — CostMeter gains a recordUsage() door
 * for a bare usage block (Anthropic reports it on the final message, not on an
 * OpenAI-named event), fed by operator-set CLAUDE_PRICE_TEXT_{IN,OUT}_PER_MTOK
 * on the same no-default env-price pattern as REALTIME_PRICE_*, capped by the
 * SAME SESSION_COST_CAP knob (H24 rec 2: one operator knob governs both
 * proxies — prices are per-provider facts, budgets are not). A session at the
 * cap is cut close 4028 at the tick door BEFORE its next scene_tick enqueues,
 * answered on the error channel scene-director.js already reads first. The
 * meter legs below were RED against a032d28 (the ART-H24 head); the legit-
 * beat pin is green before and after.
 *
 * Filed by lane OMNIRATCHET-ART-H23 (frame doors), extended by lanes
 * OMNIRATCHET-ART-H24 (admission trio) and OMNIRATCHET-ART-H25 (cost meter),
 * 2026-12-07, campaign OMNIRATCHET-1205.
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
  // ART-H25: operator-set prices, the CLAUDE_* siblings of REALTIME_PRICE_*.
  // Every claude-proxy leg runs with these present; the config leg below is
  // the one that pins they are REQUIRED to start.
  CLAUDE_PRICE_TEXT_IN_PER_MTOK: "3",
  CLAUDE_PRICE_TEXT_OUT_PER_MTOK: "15",
});

// A well-formed director beat: what streamTurn must hand back for runTick to
// commit history and answer beat_complete (the mock below injects it as the
// stream's text). The H23/H24 pins never needed a parseable beat; the cost-
// meter pins do — "a normal beat still completes under the cap".
const BEAT_JSON = JSON.stringify({
  scene_beat: "Willie whistles at the helm; Pete glares from the wheelhouse.",
  actions: [{ character: "willie", action: "whistle", emotion: "happy", dialogue: null }],
  audio_cues: ["whistle"],
  title_card: null,
  camera: null,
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
 * `turnUsage` (ART-H25) is the usage block the mocked Anthropic stream reports
 * on its final message; null keeps turns unmetered, exactly as the SDK reports
 * for a stream that never finished. `beatJson` is what the stream emits as
 * text, so runTick can complete a beat end to end.
 * `clock` (ART-H33) replaces the context's Date with a controllable virtual
 * clock (makeVirtualClock): proxy bodies run inside the vm, so their Date.now
 * reads — the rate census window included — and the TokenBucket minted with an
 * explicit Date.now seam argument all take the virtual time, which the leg
 * advances at will. Without `clock` the context keeps its own real Date and
 * every prior leg runs exactly as before (production loads are native Node,
 * where Date.now is the wall clock — the seam arg is the guards default there,
 * so shipped behavior is unchanged by construction).
 */
function loadProxy(relPath, { env = {}, turnUsage = null, beatJson = null, clock = null } = {}) {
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
          return {
            on(event, handler) {
              // Synchronous text emission: the proxy accumulates the beat in
              // the 'text' handler, like the real SDK streaming does.
              if (event === "text" && typeof beatJson === "string") handler(beatJson);
            },
            finalMessage: async () => ({
              id: "msg_test",
              ...(turnUsage ? { usage: turnUsage } : {}),
            }),
          };
        },
      };
    }
  }
  const httpServer = {
    listen: () => {},
    close: (cb) => { if (cb) cb(); },
  };
  // ART-H26: keep the request handler the proxy registers so /health and /stats
  // legs can knock on the HTTP door without a listening socket.
  let httpHandler = null;
  const signals = {};
  const context = vm.createContext({
    // ART-H33: a leg that passes `clock` runs the proxy on virtual time — the
    // proxy's own Date.now reads and the bucket's explicitly passed seam arg
    // all resolve to this context object (an own Date property shadows the
    // vm's built-in Date; proxies use only Date.now, verified by the ART-H33
    // fence leg's site census).
    ...(clock ? { Date: { now: () => clock.now() } } : null),
    __deps: {
      http: {
        createServer: (fn) => { httpHandler = fn; return httpServer; },
      },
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
    // ART-H33: the leg's virtual clock (null when the load runs on real time),
    // so rate legs can advance the window instead of sleeping through it.
    clock,
    // ART-H29: the SIGINT/SIGTERM handlers the proxy registers (the shutdown
    // walk legs drive them in-process; the mock process.exit throws, which is
    // itself the proof the walk completed before httpServer.close).
    signals,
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
    // ART-H26: drive the proxy's HTTP handler in-process (no socket): a fake
    // res records writeHead/setHeader/end the way both proxies use them.
    request(overrides = {}) {
      if (!httpHandler) throw new Error("proxy registered no HTTP request handler — /stats leg cannot run");
      const res = {
        statusCode: null,
        headers: {},
        body: "",
        setHeader(k, v) { this.headers[k] = v; },
        writeHead(code, hdrs) {
          this.statusCode = code;
          for (const [k, v] of Object.entries(hdrs || {})) this.headers[k] = v;
          return this;
        },
        end(chunk) { if (chunk !== undefined && chunk !== null) this.body += String(chunk); },
      };
      const { headers = {}, ...rest } = overrides;
      httpHandler({ method: "GET", url: "/stats", socket: { remoteAddress: "203.0.113.7" }, ...rest, headers }, res);
      let json = null;
      try { json = JSON.parse(res.body); } catch { /* non-JSON body stays unreachable via json */ }
      return { status: res.statusCode, headers: res.headers, body: res.body, json };
    },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

// ART-H33: the harness clock seam. makeVirtualClock mints a controllable Date
// for loadProxy's `clock` option. The start value is epoch-like ON PURPOSE:
// the rate door's throttle state begins at `let rateRejectPrintedAt = 0`, and
// the first refusal must sit past the window exactly as a real wall clock
// always does — a zero start would swallow the first census line. Advances are
// integer ms, so the guard comparisons (now - printedAt >= retryAfterMs) are
// exact; bucket token amounts are only ever asserted at the cap-saturation
// point, where the float residue cannot move the admitted count.
const VIRTUAL_EPOCH_MS = 1_000_000_000_000;

function makeVirtualClock(startMs = VIRTUAL_EPOCH_MS) {
  let ms = startMs;
  return {
    now: () => ms,
    advance: (deltaMs) => { ms += deltaMs; },
  };
}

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
  const base = { ...CLAUDE_ENV };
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

// ------------------------------------------- claude-proxy cost meter (ART-H25)

test("CostMeter.recordUsage meters a bare provider usage block — the shape Anthropic reports on its final message (red before the meter)", () => {
  const { CostMeter } = CostMeterModule;
  assert.equal(typeof CostMeter.prototype.recordUsage, "function",
    "cost-meter exposes recordUsage — claude-proxy must feed the SAME module, not a parallel meter");

  const m = new CostMeter({ textIn: 3, textOut: 15, audioIn: 0, audioOut: 0 });
  assert.equal(m.metered, false, "recordUsage is absent or the meter is not inert at zero");

  // 100k in at $3/1M = 30¢; 10k out at $15/1M = 15¢ → 45¢ metered, real numbers only.
  assert.equal(m.recordUsage({ input_tokens: 100_000, output_tokens: 10_000 }), true);
  assert.equal(m.metered, true);
  assert.equal(m.responses, 1);
  assert.equal(Math.round(m.cents * 100) / 100, 45);
  assert.deepEqual(m.tokens, { textIn: 100_000, textOut: 10_000, audioIn: 0, audioOut: 0 });

  // accumulate across turns — a session spends, it is not re-priced from zero
  assert.equal(m.recordUsage({ input_tokens: 100_000, output_tokens: 10_000 }), true);
  assert.equal(Math.round(m.cents * 100) / 100, 90);

  // junk usage blocks are inert, never charged a default (same door record() runs)
  for (const junk of [null, undefined, {}, [], "usage", 42,
    { input_tokens: "many" }, { output_tokens: -5 }, {}]) {
    const m2 = new CostMeter({ textIn: 3, textOut: 15, audioIn: 0, audioOut: 0 });
    assert.equal(m2.recordUsage(junk), false, `recordUsage must ignore ${JSON.stringify(junk)}`);
    assert.equal(m2.cents, 0);
    assert.equal(m2.metered, false);
  }

  // record() (the OpenAI event door) now delegates: unchanged behavior, one path
  const viaEvent = new CostMeter({ textIn: 3, textOut: 15, audioIn: 0, audioOut: 0 });
  assert.equal(viaEvent.record({ type: "response.done", usage: { input_tokens: 100_000 } }), true);
  assert.equal(Math.round(viaEvent.cents * 100) / 100, 30);
  assert.equal(viaEvent.record({ type: "message_delta", usage: { output_tokens: 999_999 } }), false,
    "the event door stays: only response.done bills through record()");
});

test("claude-proxy: parseClaudeProxyConfig requires CLAUDE_* prices and mints the cap from the SHARED SESSION_COST_CAP knob (red before the meter)", () => {
  const good = Guards.parseClaudeProxyConfig(CLAUDE_ENV);
  assert.equal(good.ok, true);
  assert.equal(good.config.sessionCostCap, 200,
    "director sessions must default to the server.js SESSION_COST_CAP budget");
  // H24 rec 2: one operator knob governs both proxies — same name, same default.
  assert.equal(Guards.parseProxyConfig(BASE_ENV).config.sessionCostCap, good.config.sessionCostCap);
  assert.deepEqual(good.config.prices, { textIn: 3, textOut: 15, audioIn: 0, audioOut: 0 },
    "prices reach the meter in CostMeter shape; the director has no audio modality, so those legs are 0");

  const tuned = Guards.parseClaudeProxyConfig({ ...CLAUDE_ENV, SESSION_COST_CAP: "5" });
  assert.equal(tuned.ok, true);
  assert.equal(tuned.config.sessionCostCap, 5);

  // prices are required, like REALTIME_PRICE_*: a zero-price meter would
  // "enforce" a cap at 0¢ forever and call it metered.
  for (const key of ["CLAUDE_PRICE_TEXT_IN_PER_MTOK", "CLAUDE_PRICE_TEXT_OUT_PER_MTOK"]) {
    const absent = Guards.parseClaudeProxyConfig({
      ANTHROPIC_API_KEY: "sk-ant-test",
      CLAUDE_DIRECTOR_MODEL: "claude-opus-5-5",
      ...(key === "CLAUDE_PRICE_TEXT_OUT_PER_MTOK" ? { CLAUDE_PRICE_TEXT_IN_PER_MTOK: "3" } : {}),
    });
    assert.equal(absent.ok, false, `${key} unset must refuse startup`);
    assert.ok(absent.missing.some((e) => e.startsWith(key)), `${key} not named in missing list`);

    for (const badVal of ["-1", "abc", ""]) {
      const junk = Guards.parseClaudeProxyConfig({ ...CLAUDE_ENV, [key]: badVal });
      assert.equal(junk.ok, false, `${key}=${badVal} must fail validation`);
      assert.ok(junk.missing.some((e) => e.startsWith(key)), `${key}=${badVal} not named in missing list`);
    }
  }

  const junkCap = Guards.parseClaudeProxyConfig({ ...CLAUDE_ENV, SESSION_COST_CAP: "nope" });
  assert.equal(junkCap.ok, false);
  assert.ok(junkCap.missing.some((e) => e.startsWith("SESSION_COST_CAP")));
});

test("claude-proxy: a session at the metered cap is cut close 4028 BEFORE the next tick enqueues (red before the meter)", async () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", {
    env: { ...CLAUDE_ENV, SESSION_COST_CAP: "1" },
    turnUsage: { input_tokens: 100_000, output_tokens: 10_000 }, // 45¢ metered ≥ 1¢ cap
    beatJson: BEAT_JSON,
  });
  const { client } = h.connect();

  // The beat that crossed the cap COMPLETS — the cap cuts the next tick, it
  // never beheads the turn already paid for.
  client.fire("message", Buffer.from(SCENE_TICK(1)), false);
  await flush();
  assert.equal(h.anthropic.turns.length, 1);
  assert.ok(client.sent.some((s) => s.includes("beat_complete")), "the crossing beat was truncated");
  assert.equal(client.closed, null);

  // The NEXT tick dies at the door: answered on the error channel, closed 4028,
  // and the Anthropic request builder never sees it.
  client.fire("message", Buffer.from(SCENE_TICK(2)), false);
  await flush();
  assert.equal(client.closed?.code, 4028, "an over-cap director session kept streaming on the operator's key");
  assert.equal(h.anthropic.turns.length, 1, "an over-cap tick reached the paid sink");
  const notice = client.sent.map((s) => { try { return JSON.parse(s); } catch { return null; } })
    .find((m) => m && m.type === "error" && m.message.includes("cost limit"));
  assert.ok(notice, "the cap must answer on the error channel scene-director.js reschedules from");
  assert.ok(notice.cost_cents >= notice.limit_cents, "the refusal must carry the metered numbers");
});

test("claude-proxy: a normal beat under the cap still completes, and the next tick still directs (pin)", async () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", {
    env: CLAUDE_ENV, // default cap 200¢
    turnUsage: { input_tokens: 5_000, output_tokens: 800 }, // 2.7¢ per turn
    beatJson: BEAT_JSON,
  });
  const { client } = h.connect();
  for (const n of [1, 2]) {
    client.fire("message", Buffer.from(SCENE_TICK(n)), false);
    await flush();
  }
  assert.equal(h.anthropic.turns.length, 2, "a session 1.35¢ into a 200¢ cap was cut");
  assert.ok(client.sent.some((s) => s.includes("beat_complete")));
  assert.equal(client.closed, null);
});

test("claude-proxy.js meters through the shared CostMeter and doors the cap before the sink (standing fence, ART-H25)", () => {
  const src = readFileSync(join(PROXY_DIR, "claude-proxy.js"), "utf8");
  assert.match(src, /import\s*\{[^}]*\bCostMeter\b[^}]*\}\s*from\s*['"]\.\/cost-meter\.js['"]/,
    "claude-proxy does not import the shared CostMeter — a second meter is a parallel mechanism");
  assert.match(src, /new CostMeter\(/, "claude-proxy has no cost meter");
  assert.match(src, /\.recordUsage\(/, "claude-proxy does not meter the usage block its turns report");
  assert.match(src, /close\(4028/, "claude-proxy has no cost-cap refusal");
  // no invented numbers in the proxy itself (the H22 estimateCostCents class)
  assert.ok(!/estimateCost|0\.3\b.*cent|cents\s*=\s*[^=]*\+\s*0\./.test(src),
    "claude-proxy re-introduces an estimated-cost mechanism");

  const bodies = messageHandlerBodies(src);
  const sink = bodies.find((b) => b.includes("enqueueTick"));
  assert.ok(sink, "no message handler reaches the director sink — fence cannot verify");
  const cap = sink.search(/meter\.cents\s*>=/);
  assert.notEqual(cap, -1, "the sink is reachable without a cost-cap check");
  assert.ok(cap < sink.indexOf("consume("), "the cost door must run before a doomed tick spends a rate token");
  assert.ok(cap < sink.indexOf("enqueueTick"), "the cost door must run BEFORE the tick enqueues to the paid sink");
});

// ------------------------------------------- claude-proxy /stats read (ART-H26)
//
// H25 rec 2, taken verbatim: server.js publishes /stats with per-session
// metered cents and metered:false-until-first-billed semantics; claude-proxy
// carried the cost cap but no operator read — the metered spend that fires
// 4028 lived only in stdout. These legs give the director the SAME read,
// behind the SAME origin gate, and pair it with the red pattern this family
// established: an over-cap session must be visible in /stats BEFORE the cut.

test("claude-proxy: /stats publishes metered per-session rows with metered:false until the first bill (red before the stats read)", async () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", {
    env: CLAUDE_ENV, // default 200¢ cap
    turnUsage: { input_tokens: 5_000, output_tokens: 800 }, // 2.7¢ per turn
    beatJson: BEAT_JSON,
  });
  const { client } = h.connect();

  const first = h.request({ url: "/stats" });
  assert.equal(first.status, 200, "claude-proxy has no /stats read — director spend lives only in stdout");
  assert.equal(first.json.active.length, 1);
  const r0 = first.json.active[0];
  assert.equal(r0.metered, false, "a session with no billed turn must read metered:false, not measured-free");
  assert.equal(r0.costCents, 0);
  assert.equal(r0.billedResponses, 0);
  assert.deepEqual(r0.tokens, { textIn: 0, textOut: 0, audioIn: 0, audioOut: 0 });
  assert.equal(r0.origin, "https://awktavian.github.io");
  assert.equal(r0.ip, "203.0.113.7");
  assert.equal(typeof r0.created, "number");
  assert.equal(typeof r0.durationSec, "number");
  assert.equal(first.json.total, 1);
  assert.equal(first.json.maxSessions, 5);
  assert.equal(first.json.model, "claude-opus-5-5");
  assert.deepEqual(first.json.pricesUsdPerMTok, { textIn: 3, textOut: 15, audioIn: 0, audioOut: 0 });
  assert.equal(first.json.totalCostCents, 0);

  // One completed beat makes the row metered — the number the cap acts on.
  client.fire("message", Buffer.from(SCENE_TICK(1)), false);
  await flush();
  const r1 = h.request({ url: "/stats" }).json.active[0];
  assert.equal(r1.metered, true);
  assert.equal(r1.billedResponses, 1);
  assert.equal(r1.costCents, 2.7);
  assert.equal(r1.messagesIn, 1, "an admitted tick must count on the stats row");
  assert.equal(r1.messagesOut >= 1, true, "beats sent to the client must count on the stats row");

  // Disconnect drops the active row but not the lifetime total (server.js semantics).
  client.fire("close");
  const third = h.request({ url: "/stats" }).json;
  assert.equal(third.active.length, 0);
  assert.equal(third.total, 1, "total counts sessions served, not only active ones");
});

test("claude-proxy: an over-cap session shows its metered row in /stats BEFORE the 4028 cut (red first, H25 rec 2 pair)", async () => {
  const h = loadProxy("realtime-proxy/claude-proxy.js", {
    env: { ...CLAUDE_ENV, SESSION_COST_CAP: "1" },
    turnUsage: { input_tokens: 100_000, output_tokens: 10_000 }, // 45¢ ≥ 1¢ cap
    beatJson: BEAT_JSON,
  });
  const { client } = h.connect();

  // The crossing beat completes (H25: the cap never beheads a paid turn)…
  client.fire("message", Buffer.from(SCENE_TICK(1)), false);
  await flush();
  assert.ok(client.sent.some((s) => s.includes("beat_complete")));
  assert.equal(client.closed, null);

  // …and while the session is still open the operator sees it over cap —
  // the spend that fires 4028 is readable BEFORE the cut, not only in stdout.
  const seen = h.request({ url: "/stats" });
  assert.equal(seen.status, 200);
  const row = seen.json.active[0];
  assert.equal(row.metered, true);
  assert.ok(row.costCents >= 1, `over-cap session read ${row.costCents}¢ against a 1¢ cap`);
  assert.equal(row.billedResponses, 1);
  assert.equal(seen.json.totalCostCents >= 1, true);

  // The cap door still cuts the next tick — the read does not replace the door.
  client.fire("message", Buffer.from(SCENE_TICK(2)), false);
  await flush();
  assert.equal(client.closed?.code, 4028, "the /stats read must not weaken the 4028 door");
});

// ART-H27 (H26 rec 1, taken verbatim): with the /stats census landed, an
// operator dashboard-probing /health across both proxies is the completion of
// that same read — so the gate leg below stops answering "same status" alone
// and pins the response BODIES too. HEALTH_KEYS is server.js's published
// /health shape as that file states it (realtime-proxy/server.js, the
// pathname === '/health' branch): nothing invented, nothing carried over from
// claude-proxy's old narrower {status, service} body.
const HEALTH_KEYS = ["status", "sessions", "maxSessions", "uptime"];

test("claude-proxy /health and /stats answer the origin gate server.js answers (behavioral equivalence, red before)", () => {
  const gateEnv = { ALLOWED_ORIGINS: "https://allowed.test" };
  const sv = loadProxy("realtime-proxy/server.js", { env: { ...BASE_ENV, ...gateEnv } });
  const cl = loadProxy("realtime-proxy/claude-proxy.js", { env: { ...CLAUDE_ENV, ...gateEnv } });
  const results = {};
  for (const [name, h] of [["server", sv], ["claude", cl]]) {
    const stats = h.request({ url: "/stats", headers: { origin: "https://evil.test" } });
    assert.equal(stats.status, 403, `${name}: /stats answers a disallowed Origin`);
    assert.deepEqual(stats.json, { error: "Origin not allowed" }, `${name}: /stats refusal shape drifted from server.js`);
    assert.equal(stats.headers.Vary, "Origin", `${name}: cached refusal must Vary when origins are configured`);

    const health = h.request({ url: "/health", headers: { origin: "https://evil.test" } });
    assert.equal(health.status, 403, `${name}: /health is not behind the same gate as /stats`);
    assert.deepEqual(health.json, { error: "Origin not allowed" },
      `${name}: /health refusal body drifted from /stats's — the gate speaks one body`);

    const ok = h.request({ url: "/health", headers: { origin: "https://allowed.test" } });
    assert.equal(ok.status, 200, `${name}: allowed Origin refused`);
    assert.equal(ok.headers["Access-Control-Allow-Origin"], "https://allowed.test",
      `${name}: allowed-Origin response must echo the Origin, not '*'/absent like server.js does not`);
    // ART-H27: the body behind the 200 is pinned too — same published shape on
    // both sides, or a unified dashboard probe forks per proxy and the census lies.
    assert.deepEqual(Object.keys(ok.json).sort(), HEALTH_KEYS.slice().sort(),
      `${name}: /health body shape drifted from server.js's published {status, sessions, maxSessions, uptime}`);
    assert.equal(ok.json.status, "ok", `${name}: /health status field drifted`);
    assert.equal(typeof ok.json.sessions, "number", `${name}: /health must publish the live session count`);
    assert.equal(typeof ok.json.uptime, "number", `${name}: /health must publish uptime`);

    // Origin-less probes (Fly health checks, curl) stay reachable on both.
    const probe = h.request({ url: "/stats" });
    assert.equal(probe.status, 200, `${name}: origin-less probe refused — gates probes server.js still answers`);
    assert.ok(!("Access-Control-Allow-Origin" in probe.headers),
      `${name}: origin-less probe must not get a wildcard ACAO while origins are configured`);

    results[name] = { stats, health, ok, probe };
  }
  // The mirror claim, stated as equality of the gate's answers, not prose:
  assert.equal(results.claude.stats.status, results.server.stats.status);
  assert.equal(results.claude.probe.status, results.server.probe.status);
  // ART-H27: and equality of the bodies behind them — allowed-Origin /health
  // answers the identical published shape on both proxies.
  assert.deepEqual(Object.keys(results.claude.ok.json).sort(),
    Object.keys(results.server.ok.json).sort(),
    "/health response bodies differ in shape across the two proxies");
  assert.equal(results.claude.ok.json.maxSessions, results.server.ok.json.maxSessions,
    "maxSessions must read the same shared MAX_SESSIONS knob on both proxies");
});

test("claude-proxy.js serves /stats from the session meters behind the shared CORS gate (standing fence, ART-H26)", () => {
  const src = readFileSync(join(PROXY_DIR, "claude-proxy.js"), "utf8");
  assert.match(src, /['"]\/stats['"]/, "claude-proxy has no /stats route");
  assert.match(src, /evaluateHttpCors\(/,
    "claude-proxy /stats is not behind the shared evaluateHttpCors gate — a second CORS mechanism is a fork");
  // The stats row reads the live meters, not a re-estimate: cents via the same
  // round-to-2dp shape server.js publishes, metered/billedResponses/tokens fields.
  assert.match(src, /costCents:\s*Math\.round\(/, "stats row does not publish rounded metered cents");
  assert.match(src, /metered:\s*[\w.]+\.metered/, "stats row does not carry the metered:false-until-billed flag");
  assert.match(src, /billedResponses:\s*[\w.]+\.responses/, "stats row does not carry billedResponses");
  assert.match(src, /pricesUsdPerMTok:/, "stats payload does not publish the price table like server.js");
  // The gate must precede routing: a disallowed Origin 403s before any path match.
  const gate = src.search(/if\s*\(!cors\.allowed\)/);
  assert.notEqual(gate, -1, "claude-proxy does not branch on the CORS verdict");
  assert.ok(gate < src.indexOf("'/health'") && gate < src.indexOf("'/stats'"),
    "routes are reachable before the origin gate — /stats leaks past it");
  // Session ledger must carry per-connection meters for the rows to read from.
  assert.match(src, /sessions\s*=\s*new Map\(/,
    "claude-proxy has no keyed session ledger — /stats rows would have no per-session source");
  // One shared meter module still: the read must not introduce an estimator.
  assert.ok(!/estimateCost|priceFromStats|sessionCost\s*=/.test(src),
    "claude-proxy reintroduced an estimated-cost mechanism on the stats path");
});

// ------------------------------------------- /health body unification (ART-H27)
//
// H26 rec 1 named this lane: the family mirrored /stats and the gate and left
// /health's narrower {status, service} director shape open on purpose. With the
// census read landed, the unified /health body completes it — claude-proxy now
// answers server.js's published {status, sessions, maxSessions, uptime}. These
// legs were RED at b0a43b63 (claude-proxy answered /health {status, service}):
// the shapes below are read off realtime-proxy/server.js's own /health branch,
// nothing invented. The byProject/byColony identity server.js's /stats carries
// for voice sessions has no director counterpart (H26) and stays exactly there.

test("claude-proxy: /health answers server.js's full body shape across both proxies (red-first before the ART-H27 widening)", () => {
  const sv = loadProxy("realtime-proxy/server.js");
  const cl = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
  // One admitted session on each so `sessions` reads a live count, not a name.
  sv.connect();
  cl.connect();
  const bodies = {};
  for (const [name, h] of [["server", sv], ["claude", cl]]) {
    const health = h.request({ url: "/health" });
    assert.equal(health.status, 200, `${name}: no /health`);
    const json = health.json;
    assert.deepEqual(Object.keys(json).sort(), HEALTH_KEYS.slice().sort(),
      `${name}: /health body is not server.js's published {status, sessions, maxSessions, uptime}`);
    assert.equal(json.status, "ok");
    assert.equal(json.sessions, 1, `${name}: sessions must read the live ledger count`);
    assert.equal(json.maxSessions, 5, `${name}: maxSessions must read the shared MAX_SESSIONS knob`);
    assert.equal(typeof json.uptime, "number", `${name}: uptime missing`);
    assert.ok(Number.isFinite(json.uptime) && json.uptime >= 0, `${name}: uptime not a non-negative number`);
    bodies[name] = json;
  }
  // Field-for-field under the harness's fakes (vm process.uptime() -> 1 on
  // both): a unified operator probe parses and compares bodies with no
  // per-proxy special case.
  assert.deepEqual(bodies.claude, bodies.server,
    "crossed /health bodies must agree field-for-field under the same fake clock and shared knobs");

  // The census pin unification implies on /stats: the shared block is the
  // contract on both proxies; the voice-only byProject/byColony stay server.js
  // only, where H26 deliberately left them.
  const STATS_SHARED = ["active", "maxSessions", "model", "pricesUsdPerMTok", "total", "totalCostCents"];
  const ROW_SHARED = ["billedResponses", "costCents", "created", "durationSec", "id",
    "ip", "messagesIn", "messagesOut", "metered", "origin", "tokens"];
  const ss = sv.request({ url: "/stats" });
  const sc = cl.request({ url: "/stats" });
  assert.equal(ss.status, 200);
  assert.equal(sc.status, 200);
  assert.deepEqual(Object.keys(ss.json).sort(), STATS_SHARED.concat(["byColony", "byProject"]).sort(),
    "server.js /stats census drifted from the shape H26 mirrored — re-read server.js, do not fork the fence");
  assert.deepEqual(Object.keys(sc.json).sort(), STATS_SHARED.slice().sort(),
    "claude-proxy /stats grew a census server.js does not publish (fork) or lost the shared block");
  assert.deepEqual(Object.keys(ss.json.active[0]).sort(), ROW_SHARED.concat(["colony", "project"]).sort(),
    "server.js /stats row drifted from the metered contract");
  assert.deepEqual(Object.keys(sc.json.active[0]).sort(), ROW_SHARED.slice().sort(),
    "claude-proxy /stats row grew or lost a field of the shared metered contract");
  assert.equal(ss.json.active[0].metered, false, "unbilled voice session must read metered:false, not free");
  assert.equal(sc.json.active[0].metered, false, "unbilled director session must read metered:false, not free");
  assert.equal(ss.json.maxSessions, sc.json.maxSessions,
    "the shared MAX_SESSIONS knob must read alike in /stats too");
});

test("claude-proxy.js builds the /health body from server.js's four fields, in order (standing fence, ART-H27)", () => {
  // Source-level: the BEHAVIORAL leg above proves the answers; this fence keeps
  // them answer-equal when someone edits either file — the body is compared as
  // server.js states it, key by key, in construction order.
  const healthBodyKeys = (src) => {
    const route = src.search(/pathname === '\/health'/);
    assert.notEqual(route, -1, "no /health route found");
    const open = src.indexOf("JSON.stringify({", route);
    assert.notEqual(open, -1, "/health does not JSON.stringify a literal body");
    let depth = 0;
    let end = -1;
    for (let i = open + "JSON.stringify(".length; i < src.length; i++) {
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    assert.notEqual(end, -1, "unbalanced /health body literal");
    return [...src.slice(open, end).matchAll(/(\w+):/g)].map((m) => m[1]);
  };
  const svKeys = healthBodyKeys(readFileSync(join(PROXY_DIR, "server.js"), "utf8"));
  const clKeys = healthBodyKeys(readFileSync(join(PROXY_DIR, "claude-proxy.js"), "utf8"));
  assert.ok(svKeys.length === 4 && svKeys.includes("uptime"),
    "server.js /health shape moved — mirror its NEW shape in the same commit, do not fork the fence");
  assert.deepEqual(clKeys, svKeys,
    "claude-proxy's /health body must carry server.js's fields in server.js's order — the unified dashboard probe keys off this");
});

// ------------------------------------------- disconnect cost summary (ART-H28)
//
// H26 recorded and H27 left standing: server.js's cleanup path prints an
// end-of-session cost summary, claude-proxy's close path printed only the
// ledger size. /stats covers the census while a session is live; the row drops
// at the transport close event on both proxies, so the director's spend died
// with the socket. These legs mirror THAT line — the shape is read off
// server.js's own cleanup, nothing invented:
//   [s-N] Session ended — <duration>s, <in>↑ <out>↓, <cents>¢ metered over <n> response(s)
//   ... or, on an unbilled session: nothing billed (<provider reason>)

test("claude-proxy: the disconnect log carries server.js's metered cost summary, not just ledger size (red-first before ART-H28)", async () => {
  // Reference run: server.js's OWN cleanup, driven end to end under the same
  // harness — billed response.done under the default cap, then client close.
  const sv = loadProxy("realtime-proxy/server.js");
  const { client: svClient, upstream: svUpstream } = sv.connect();
  svUpstream.fire("message", Buffer.from(JSON.stringify({
    type: "response.done",
    response: { usage: { input_tokens: 100_000, input_token_details: { text_tokens: 100_000 } } } }),
  ), false); // 100k textIn @ $4/1M = 40¢ < 200¢ cap — no cut
  svClient.fire("close");
  const svLines = sv.logs.log.filter((l) => l.includes("Session ended"));
  assert.equal(svLines.length, 1,
    "server.js's cleanup no longer prints a Session ended summary — re-read THAT file and mirror its new line, do not fork the fence");

  // Director run: one completed 2.7¢ beat, then the transport close drops the
  // /stats row — stdout must still carry what the session cost.
  const cl = loadProxy("realtime-proxy/claude-proxy.js", {
    env: CLAUDE_ENV,
    turnUsage: { input_tokens: 5_000, output_tokens: 800 }, // 2.7¢ metered
    beatJson: BEAT_JSON,
  });
  const { client: clClient } = cl.connect();
  clClient.fire("message", Buffer.from(SCENE_TICK(1)), false);
  await flush();
  assert.equal(clClient.closed, null, "precondition: the beat session must reach the close path open");
  clClient.fire("close");

  const clLines = cl.logs.log.filter((l) => l.includes("Session ended"));
  assert.equal(clLines.length, 1,
    "claude-proxy's close path drops no end-of-session cost summary — spend lives only in the /stats row the same event deletes");
  assert.ok(cl.logs.log.some((l) => l.includes("Client disconnected")),
    "the ledger-size line stays too — ART-H28 mirrors the summary, it does not replace the capacity read");

  // One grep format across both proxies (s-N and d-N ids aside):
  const SUMMARY = /^\[[sd]-\d+\] Session ended — \d+s, \d+↑ \d+↓, .+ metered over \d+ response\(s\)$|^\[[sd]-\d+\] Session ended — \d+s, \d+↑ \d+↓, nothing billed \(.+\)$/;
  const COST = /, (\d+\.\d{2})¢ metered over (\d+) response\(s\)$/;
  assert.match(svLines[0], SUMMARY, "server.js's own summary moved off the pinned skeleton — re-read server.js, do not fork the fence");
  assert.match(clLines[0], SUMMARY,
    "the director's disconnect line is not server.js's format — operators must grep one shape across both proxies");

  const svCost = svLines[0].match(COST);
  const clCost = clLines[0].match(COST);
  assert.ok(svCost, "server.js metered branch drifted — fence re-reads server.js, it does not bend to the diff");
  assert.ok(clCost, "claude-proxy's summary does not print metered cents over billed-response counts like server.js");
  assert.equal(clCost[1], "2.70", "the summary must print this session's metered cents (one 2.7¢ beat)");
  assert.equal(clCost[2], "1", "one billed response");
  assert.equal(svCost[1], "40.00", "server.js reads its own 40¢ metered session — the reference line proves the shape");
  assert.match(clLines[0], /, 1↑ \d+↓, /, "the director summary counts frames like server.js rows: one admitted tick in");

  // Unbilled sessions: same skeleton, the nothing-billed branch — a zero that
  // says 'nothing charged yet', never 'measured as free'.
  const clU = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
  const u = clU.connect();
  u.client.fire("close");
  const uLine = clU.logs.log.filter((l) => l.includes("Session ended"));
  assert.equal(uLine.length, 1, "unbilled director disconnect also prints its summary");
  assert.match(uLine[0], /^\[d-\d+\] Session ended — \d+s, \d+↑ \d+↓, nothing billed \(.+\)$/,
    "the director's unbilled branch must be server.js's branch shape");
});

test("both cleanup paths print one pinned Session ended summary shape (standing fence, ART-H28; shutdown walk, ART-H29)", () => {
  // Source-level: the behavioral leg above proves the lines; this fence keeps
  // them one format when someone edits either file — the template is compared
  // with its expressions normalized away, so identical shape means identical
  // shape, not two regexes that happened to pass.
  const summaryShape = (src, name) => {
    const m = src.match(/console\.log\(`(\[[^`]*Session ended[^`]*)`\);/);
    assert.ok(m, `${name} prints no single-line Session ended summary — the cross-proxy grep format has no source here`);
    return m[1].replace(/\$\{[^}]*\}/g, "${}");
  };
  const svSrc = readFileSync(join(PROXY_DIR, "server.js"), "utf8");
  const clSrc = readFileSync(join(PROXY_DIR, "claude-proxy.js"), "utf8");
  const PINNED = "[${}] Session ended — ${}s, ${}↑ ${}↓, ${}";
  const svShape = summaryShape(svSrc, "server.js");
  assert.equal(svShape, PINNED,
    "server.js's summary shape moved — mirror its NEW shape in claude-proxy in the SAME commit, do not fork the fence");
  assert.equal(summaryShape(clSrc, "claude-proxy.js"), svShape,
    "claude-proxy's disconnect summary template is not server.js's — one grep format across both proxies");

  // The cost branch fields, per file, read from that file's own meter:
  for (const [name, src] of [["server.js", svSrc], ["claude-proxy.js", clSrc]]) {
    assert.match(src, /meter\.metered\b\s*\?/, `${name}: the summary branch does not read the shared meter's metered flag`);
    assert.match(src, /\(Math\.round\([\w.]+\.cents \* 100\) \/ 100\)\.toFixed\(2\)\}¢ metered over \$\{[\w.]+\.responses\} response\(s\)/,
      `${name}: metered branch drifted from '<2dp cents>¢ metered over <n> response(s)'`);
    assert.match(src, /: 'nothing billed \(/, `${name}: the nothing-billed fallback branch is gone`);
    assert.match(src, /Math\.round\(\(Date\.now\(\) - [\w.]+\.created\) \/ 1000\)/,
      `${name}: summary duration is no longer seconds from the session's created stamp`);
  }
  // Richer-than-asked fields stay out: the line carries duration, frame counts,
  // cents and response counts — nothing the server.js line does not print.
  const clTpl = clSrc.match(/console\.log\(`(\[[^`]*Session ended[^`]*)`\);/)[1];
  assert.equal((clTpl.match(/\$\{/g) || []).length, 5,
    "claude-proxy's summary invented or dropped a field — server.js's line interpolates exactly five expressions");
  // One summary per session: every ledger-drop path funnels through the guard,
  // so an error→close double event cannot print the spend twice (or zero).
  assert.ok(clSrc.includes("if (wasLedgered)"),
    "claude-proxy prints its summary without a one-shot ledger guard");

  // ART-H29 (H28 rec 1): the shutdown walks are the same contract. Both files'
  // shutdown() bodies are compared line-for-line with the per-row end call and
  // the loop binding normalized away — banner, walk-over-`sessions`, wss.close,
  // exit(0) on httpServer.close, and the 3000ms exit(1) fallback stay pinned
  // key-for-key — and each file's row-end call must carry server.js's own
  // close code and reason, pinned per file so drift in EITHER file reddens
  // here with "re-read it", not a bent pin. The director's walk must funnel
  // through the H28 one-shot guard, and neither file may grow a second
  // summary template: the shutdown path adds the walk, never a new shape.
  const shutdownBody = (src, name) => {
    const at = src.search(/^function shutdown\(\) \{/m);
    assert.notEqual(at, -1, `${name} has no shutdown() function`);
    let depth = 0;
    let end = -1;
    for (let i = src.indexOf("{", at); i < src.length; i += 1) {
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    assert.notEqual(end, -1, `${name}: unbalanced shutdown() body`);
    return src.slice(at, end + 1);
  };
  const normalizeShutdown = (body) => body
    .split("\n").map((l) => l.trim()).filter(Boolean).filter((l) => !l.startsWith("//"))
    .map((l) => l
      .replace(/^for \(const .+ of sessions\) \{$/, "WALK;")
      .replace(/^cleanup\(id, 1001, 'Server shutting down'\);$/, "END_ROW;")
      .replace(/^record\.endOnce\(1001, 'Server shutting down'\);$/, "END_ROW;"))
    .join("\n");
  const svShutdown = shutdownBody(svSrc, "server.js");
  const clShutdown = shutdownBody(clSrc, "claude-proxy.js");
  assert.match(svShutdown, /cleanup\(id, 1001, 'Server shutting down'\);/,
    "server.js's shutdown walk no longer ends rows at 1001 'Server shutting down' — re-read THAT file and mirror its NEW code/reason in the SAME commit, do not fork the fence");
  assert.equal(normalizeShutdown(clShutdown), normalizeShutdown(svShutdown),
    "claude-proxy's shutdown() body drifted from server.js's walk shape (banner, per-session walk, wss.close, exit(0), 3000ms fallback) — the two shutdown logging shapes stay pinned key-for-key");
  assert.match(clSrc, /const endOnce = \(code, reason\) => \{[\s\S]*?sessions\.delete\(sessionId\)[\s\S]*?if \(wasLedgered\) logSessionEnd\(\)[\s\S]*?ws\.close\(code, reason\)/,
    "claude-proxy's shutdown walk does not funnel each row through the one-shot ledger-drop guard before printing — an error→close→shutdown triple could reprint the spend");
  for (const [name, src] of [["server.js", svSrc], ["claude-proxy.js", clSrc]]) {
    assert.equal((src.match(/console\.log\(`\[[^`]*Session ended/g) || []).length, 1,
      `${name} prints the summary template from more than one site — the shutdown path must route through the guard, not add a shape`);
  }
});

// ------------------------------------------- shutdown cost summaries (ART-H29)
//
// ART-H28 rec 1, taken verbatim: claude-proxy's shutdown() exits without
// printing Session ended summaries for its ledger rows, while server.js's
// shutdown calls cleanup per session so every session's spend lands in stdout
// before exit. The cure mirrors THAT walk exactly as server.js states it —
// code 1001, reason 'Server shutting down' — through the SAME one-shot
// logSessionEnd guard (H28's ledger-drop), so the error→close→shutdown triple
// still prints exactly once per session. The behavioral legs below and the
// fence extension above were RED against bcc59a19 (the ART-H28 head): the
// director's shutdown printed its banner and dropped the ledger silently.

const fireShutdown = (h) => {
  assert.ok(h.signals.SIGTERM, "proxy registered no SIGTERM handler");
  let err = null;
  try { h.signals.SIGTERM(); } catch (e) { err = e; }
  // The mock's process.exit throws; reaching it proves the walk completed
  // before httpServer.close — a failure thrown earlier reddens this pin.
  assert.match(String(err?.message ?? ""), /process\.exit\(0\)/,
    "shutdown() never reached httpServer.close's process.exit(0) — the walk threw before completing");
};

test("claude-proxy: shutdown prints one pinned Session ended summary per ledger row (red-first before ART-H29)", async () => {
  // Reference run: server.js's OWN shutdown walk under the same harness — one
  // admitted session billed at 40¢, then SIGTERM. This pins what we mirror,
  // read off THAT file, so a drift there reddens the leg instead of bending it.
  const sv = loadProxy("realtime-proxy/server.js");
  const { client: svClient, upstream: svUpstream } = sv.connect();
  svUpstream.fire("message", Buffer.from(JSON.stringify({
    type: "response.done",
    response: { usage: { input_tokens: 100_000, input_token_details: { text_tokens: 100_000 } } } }),
  ), false); // 100k textIn @ $4/1M = 40¢ < 200¢ cap — a metered row
  fireShutdown(sv);
  const svLines = sv.logs.log.filter((l) => l.includes("Session ended"));
  assert.equal(svLines.length, 1,
    "server.js's shutdown no longer ends each session with its cost summary — re-read THAT file and mirror its NEW walk in the same commit, do not fork the fence");
  assert.equal(svClient.closed?.code, 1001, "server.js's shutdown walk no longer closes rows at 1001");
  assert.equal(svClient.closed?.reason, "Server shutting down", "server.js's shutdown close reason drifted");

  // Director run: two ledger rows outstanding at SIGTERM — one metered 2.7¢
  // beat, one unbilled. Each must print the pinned line exactly once, read
  // from its own CostMeter, and close the socket at server.js's code/reason.
  const cl = loadProxy("realtime-proxy/claude-proxy.js", {
    env: CLAUDE_ENV,
    turnUsage: { input_tokens: 5_000, output_tokens: 800 }, // 2.7¢ metered
    beatJson: BEAT_JSON,
  });
  const { client: metered } = cl.connect();
  metered.fire("message", Buffer.from(SCENE_TICK(1)), false);
  await flush();
  const { client: idle } = cl.connect();
  assert.equal(cl.request({ url: "/stats" }).json.active.length, 2,
    "precondition: two rows on the ledger when the signal lands");
  fireShutdown(cl);

  const clLines = cl.logs.log.filter((l) => l.includes("Session ended"));
  assert.equal(clLines.length, 2,
    "claude-proxy's shutdown drops its ledger rows silently — server.js prints one summary per session before exit; the director's spend must land in stdout there too");
  const SUMMARY = /^\[d-\d+\] Session ended — \d+s, \d+↑ \d+↓, \d+\.\d{2}¢ metered over \d+ response\(s\)$|^\[d-\d+\] Session ended — \d+s, \d+↑ \d+↓, nothing billed \(.+\)$/;
  for (const line of clLines) assert.match(line, SUMMARY,
    "the shutdown summary is not the pinned cross-proxy format — one grep covers both proxies' logs");
  assert.ok(clLines.some((l) => /2\.70¢ metered over 1 response\(s\)$/.test(l)),
    "the metered row's shutdown line must read its own CostMeter (2.7¢, one billed response)");
  assert.ok(clLines.some((l) => /, 1↑ \d+↓, /.test(l)), "the walk counts frames like every other summary row");
  assert.ok(clLines.some((l) => /nothing billed \(/.test(l)),
    "the unbilled row takes the nothing-billed branch — a zero that says 'nothing charged yet'");
  for (const c of [metered, idle]) {
    assert.equal(c.closed?.code, 1001,
      "the director's walk must close each row at the code server.js's walk passes");
    assert.equal(c.closed?.reason, "Server shutting down",
      "the director's walk close reason drifted from server.js's");
  }
  assert.ok(cl.logs.log.some((l) => l.includes("Shutting down")), "the banner line stays");
});

test("claude-proxy: the shutdown walk respects the one-shot guard — error→close→shutdown prints once, an empty ledger prints nothing", () => {
  const cl = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
  const a = cl.connect().client;
  const b = cl.connect().client;
  // Session a: the full triple. error prints once (H28's guard), the transport
  // close that follows prints nothing, and the shutdown walk must NOT print a
  // third time for a row the ledger already dropped.
  a.fire("error", new Error("boom"));
  a.fire("close");
  const before = cl.logs.log.filter((l) => l.includes("Session ended"));
  assert.equal(before.length, 1, "precondition: the error→close pair prints exactly one summary (H28 guard)");
  const idA = before[0].match(/^\[(d-\d+)\]/)[1];
  assert.ok(idA && b, "precondition: ids readable, session b still outstanding");

  fireShutdown(cl);
  const after = cl.logs.log.filter((l) => l.includes("Session ended"));
  assert.equal(after.length, 2,
    "shutdown adds exactly one summary — for the row still on the ledger, none for the dropped one");
  assert.equal(after.filter((l) => l.startsWith(`[${idA}]`)).length, 1,
    `session ${idA} printed its summary again at shutdown — the walk bypassed the one-shot guard`);
  const lineB = after.find((l) => !l.startsWith(`[${idA}]`));
  assert.match(lineB, /^\[d-\d+\] Session ended — \d+s, \d+↑ \d+↓, nothing billed \(.+\)$/,
    "the outstanding row prints the pinned nothing-billed line at shutdown");
  assert.equal(b.closed?.code, 1001, "the outstanding row is closed at 1001 by the walk");

  // Empty ledger: a shutdown with no sessions prints no summaries at all —
  // the walk iterates the ledger, it does not fabricate rows.
  const empty = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
  fireShutdown(empty);
  assert.equal(empty.logs.log.filter((l) => l.includes("Session ended")).length, 0,
    "an empty ledger printed summaries — the walk must iterate sessions, not mint lines");
  assert.ok(empty.logs.log.some((l) => l.includes("Shutting down")), "the banner still prints with no rows");
});

// --------------------------------- surrounding connect/disconnect lines (ART-H30)
//
// ART-H29 rec 1, taken verbatim: the SURROUNDING lines still differ per proxy —
// server.js prints '[s-N] Client connected from <ip> (<origin>) — project:P
// colony:C' and '[s-N] Client disconnected' (identity-bearing, no capacity
// read) while claude-proxy prints '[claude-proxy] Client connected (n/5)' /
// 'Client disconnected (n/5)' (capacity-bearing, no identity). This lane DECIDES
// the asymmetry deliberately: PIN, not unify. Reading the call sites (the rec's
// own step 1) shows each payload is the honest one for its proxy and neither
// side is accidental drift:
//   1. server.js logs its accept line at line 243 and adds the ledger row at
//      line 270 — sessions.size at print time EXCLUDES the session being
//      admitted, so a unified capacity-bearing line would print an off-by-one
//      fan-out on every relay accept. claude-proxy sets sessions at 329 and
//      prints at 338 — its (n/5) is the post-admission count. Unification would
//      force one proxy's line to lie about inclusion, or reorder a ledger add
//      across an upstream connect. Neither shape is an accident; each logs what
//      its file can honestly know at its print point.
//   2. The relay's identity payload is its accept-gate audit: ip, origin,
//      project and colony are exactly the fields its own reject paths weigh
//      ([reject] … omitted required query param(s), 4003, 4029), and project/
//      colony exist in the relay's protocol only — the director's client
//      (scene-director.js) sends no such params, so unifying onto identity
//      would print fields the director cannot compute.
//   3. The director's capacity read is its operational telemetry — the live
//      fan-out against MAX_SESSIONS, the value that precedes a 4029 refusal —
//      and ART-H28 landed it ON PURPOSE: "the ledger-size line stays too —
//      ART-H28 mirrors the summary, it does not replace the capacity read."
//      The H24–H29 family has been pinning honest shapes, not homogenizing
//      them; the summary template and shutdown walk are shared because they
//      SHOULD be, and these lines stay per-file because they should be that.
// The grep floor IS unified and pinned: both files answer 'Client connected'
// and 'Client disconnected' with exactly one console.log site each — one noun
// per event across both proxies, per-file honest payloads, no new shapes.

/**
 * Every console.log statement in `src` whose text contains `needle`, returned
 * as {raw, norm}: norm collapses ${expr} to ${}, joins backtick-concatenated
 * template pieces and folds whitespace, so the comparison is shape-for-shape
 * (the ART-H29 normalized-template technique).
 */
function surroundLogStatements(src, needle) {
  const seen = new Set();
  const out = [];
  let from = 0;
  for (;;) {
    const at = src.indexOf(needle, from);
    if (at === -1) break;
    from = at + needle.length;
    const start = src.lastIndexOf("console.log(", at);
    if (start === -1) continue;
    let depth = 0;
    let end = -1;
    for (let i = src.indexOf("(", start); i < src.length; i += 1) {
      if (src[i] === "(") depth += 1;
      else if (src[i] === ")") {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end === -1 || at > end) continue; // needle lives outside this statement
    const raw = src.slice(start, end + 1);
    if (seen.has(raw)) continue; // one statement, several needle hits
    seen.add(raw);
    const norm = raw
      .replace(/\$\{[^}]*\}/g, "${}")
      .replace(/`\s*\+\s*`/g, "")
      .replace(/\s+/g, " ");
    out.push({ raw, norm });
  }
  return out;
}

test("connect/disconnect surrounding lines are pinned honest per-proxy shapes (standing fence, ART-H30)", () => {
  const svSrc = readFileSync(join(PROXY_DIR, "server.js"), "utf8");
  const clSrc = readFileSync(join(PROXY_DIR, "claude-proxy.js"), "utf8");

  // No-new-shape clause: exactly ONE console.log site per event noun per file.
  for (const [name, src] of [["server.js", svSrc], ["claude-proxy.js", clSrc]]) {
    assert.equal(surroundLogStatements(src, "Client connected").length, 1,
      `${name} does not print 'Client connected' from exactly one console.log site — the noun must stay one greppable shape per proxy (ART-H30)`);
    assert.equal(surroundLogStatements(src, "Client disconnected").length, 1,
      `${name} does not print 'Client disconnected' from exactly one console.log site (ART-H30)`);
  }

  const svConn = surroundLogStatements(svSrc, "Client connected")[0];
  const svDisc = surroundLogStatements(svSrc, "Client disconnected")[0];
  const clConn = surroundLogStatements(clSrc, "Client connected")[0];
  const clDisc = surroundLogStatements(clSrc, "Client disconnected")[0];

  // Key-for-key shape pins. A change on EITHER side reddens here with "re-read
  // it": the H30 decision pins the DIFFERENCE as the honest shape, so unifying
  // is a deliberate update of all four pins in one commit, never drift.
  assert.equal(svConn.norm,
    'console.log( `[${}] Client connected from ${} (${}) — project:${} colony:${}` )',
    "server.js's accept line moved off the pinned identity shape — ART-H30 pinned it as the honest voice-relay form; re-read server.js, do not fork the fence");
  assert.equal(svDisc.norm, 'console.log(`[${}] Client disconnected`)',
    "server.js's disconnect line moved off the pinned bare form — re-read THAT file, do not bend the pin");
  assert.equal(clConn.norm, 'console.log(`[claude-proxy] Client connected (${}/${})`)',
    "claude-proxy's accept line moved off the pinned capacity shape — ART-H30 pinned it as the honest director form; re-read claude-proxy.js, do not fork the fence");
  assert.equal(clDisc.norm, 'console.log(`[claude-proxy] Client disconnected (${}/${})`)',
    "claude-proxy's disconnect line moved off the pinned capacity form — re-read THAT file, do not bend the pin");

  // Payload discipline, read from the RAW statements (the normalized pins above
  // already fixed the literals; these say WHICH fields belong to which proxy,
  // so a field crossing the fence reddens by name):
  for (const field of ["${ip", "${origin", "${projectId", "${colonyId",
    "'(no client address)'", "'(no Origin header)'"]) {
    assert.ok(svConn.raw.includes(field),
      `server.js's accept line no longer carries '${field}' — the identity payload is the relay's honest shape (ART-H30)`);
  }
  assert.ok(!/\bsessions\.size\b|MAX_SESSIONS/.test(svConn.raw + svDisc.raw),
    "a server.js surrounding line grew the director's capacity read — the two payloads stay per-file honest (ART-H30 PIN decision)");

  for (const st of [clConn, clDisc]) {
    assert.ok(st.raw.includes("${sessions.size}") && st.raw.includes("${MAX_SESSIONS}"),
      "a claude-proxy surrounding line lost its live/post-drop fan-out read — the capacity payload is the director's honest shape (ART-H30)");
    assert.ok(!st.raw.includes("${sessionId}") && !st.raw.includes("project:") && !st.raw.includes("colony:"),
      "a claude-proxy surrounding line grew the relay's identity payload — the director's client sends no project/colony; do not unify by accident");
  }
});

test("both proxies print their pinned surrounding lines end to end — identity on the relay, capacity on the director (ART-H30)", () => {
  // Reference run: server.js under the same harness. Accept prints the full
  // identity line (session id, address, Origin, project, colony) and NO
  // capacity read; close prints the bare session-id line.
  const sv = loadProxy("realtime-proxy/server.js");
  const { client: svA } = sv.connect();
  const svConn = sv.logs.log.filter((l) => l.includes("Client connected"));
  assert.equal(svConn.length, 1, "exactly one 'Client connected' line per relay accept");
  const svId = svConn[0].match(/^\[(s-\d+)\] Client connected from (\S+) \((\S+)\) — project:(\S+) colony:(\S+)$/);
  assert.ok(svId, `the relay's accept line is not the pinned identity shape: ${JSON.stringify(svConn[0])}`);
  assert.equal(svId[2], "203.0.113.7", "the line names the client address");
  assert.equal(svId[3], "https://awktavian.github.io", "the line names the Origin in parens");
  assert.equal(svId[4], "robo-skip");
  assert.equal(svId[5], "forge");
  assert.doesNotMatch(svConn[0], /\(\d+\/\d+\)\s*$/,
    "the relay's accept line grew the director's capacity tail — ART-H30 pinned the payloads per-file");

  // x-forwarded-for first entry wins (the same read as the /stats rows).
  sv.connect({ headers: { "x-forwarded-for": "198.51.100.4, 203.0.113.9" } });
  const svConn2 = sv.logs.log.filter((l) => l.includes("Client connected"))[1];
  assert.ok(svConn2.includes("Client connected from 198.51.100.4 "),
    "xff-first precedence (trimmed of its proxy chain) is part of the pinned accept line");

  svA.fire("close");
  const svDisc = sv.logs.log.filter((l) => l.includes("Client disconnected"));
  assert.equal(svDisc.length, 1, "one bare disconnect line per relay close");
  assert.equal(svDisc[0], `[${svId[1]}] Client disconnected`,
    "server.js's disconnect line is its session id and nothing else — no capacity read (ART-H30 pin); re-read server.js, do not bend the fence");

  // Director run: the capacity read counts the ledger, post-admission on
  // connect and post-drop on disconnect, with NO identity payload.
  const cl = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
  const a = cl.connect().client;
  const clConn1 = cl.logs.log.filter((l) => l.includes("Client connected"));
  assert.equal(clConn1.length, 1);
  assert.equal(clConn1[0], "[claude-proxy] Client connected (1/5)",
    "the director's accept line is the post-admission fan-out against MAX_SESSIONS — (1/5) INCLUDES the session just added (sessions.set precedes the print); ART-H30 pinned this shape");
  const b = cl.connect().client;
  const clConn2 = cl.logs.log.filter((l) => l.includes("Client connected"))[1];
  assert.equal(clConn2, "[claude-proxy] Client connected (2/5)", "the capacity read tracks the ledger");
  b.fire("close");
  const clDisc = cl.logs.log.filter((l) => l.includes("Client disconnected"));
  assert.equal(clDisc.length, 1, "one capacity disconnect line per director close");
  assert.equal(clDisc[0], "[claude-proxy] Client disconnected (1/5)",
    "the disconnect read is POST-drop: one row remains — the ART-H28 'capacity read stays' ruling, pinned");
  assert.doesNotMatch(clConn1[0] + clConn2 + clDisc[0], /\[d-\d+\]|project:|colony:|connected from/,
    "a director surrounding line grew the relay's identity payload — the PIN decision keeps these fields per-file");
  assert.ok(cl.logs.log.some((l) => /^\[d-\d+\] Session ended —/.test(l)),
    "the summary line (session-keyed, H28) still prints beside the capacity line — the surrounding pin does not touch the summary contract");
  a.fire("close"); // quiet the first director session (no assertion on it)

  // The unified floor: ONE greppable noun pair answers both proxies.
  for (const [name, logs] of [["server.js", sv.logs], ["claude-proxy", cl.logs]]) {
    assert.ok(logs.log.some((l) => l.includes("Client connected")),
      `${name} no longer answers the 'Client connected' grep — the shared noun is the one part of this surface that IS one format (ART-H30)`);
    assert.ok(logs.log.some((l) => l.includes("Client disconnected")),
      `${name} no longer answers the 'Client disconnected' grep (ART-H30)`);
  }
});

// --------------------------------- error/close/reject band (ART-H31)
//
// ART-H30 rec 1, verbatim-first: the next asymmetry on this surface is the
// ERROR/REJECT band, measured at 574031f — server.js prints '[s-N] Client error:
// <msg>' while claude-proxy prints '[claude-proxy] Socket error: <msg>' (different
// noun AND prefix for the same event), frame rejects differ only in prefix, and
// BOTH proxies refuse origin 4003 and capacity 4029 silently (the relay's
// '[reject] … omitted required query param(s)' is the only refusal line in the
// pair) while a 4028 cost-cap cut prints nothing in either file. This lane takes
// the H30 decision discipline on both halves:
//
// (A) PIN the error/frame-reject pairs as they exist at 574031f — each is an
// honest per-file shape, recorded with its rationale inside the fence:
//   • transport error pair: the relay keys EVERY per-session line '[s-N] …'
//     because it multiplexes up to MAX_SESSIONS sessions in one stdout — an
//     unkeyed relay error could not be attributed. The director's transport-
//     error line carries the H24-era process prefix; its census keying lives in
//     the '[d-N] Session ended' row the SAME one-shot guard prints beside it
//     (H28), so the pairing survives without a key on this line. sessionId IS in
//     scope there — keying it is a possible future unification, and that lane
//     must flip these pins and the behavioral legs in ONE commit, never a
//     drive-by (H30 rec 3's update-together set).
//   • frame rejects: the relay must qualify 'Client frame rejected' because it
//     keeps a SECOND 'Upstream frame rejected' site (different sockets,
//     different close codes: 4413/4400 vs 4503); the director has one inbound
//     socket, so its bare 'Frame rejected' needs no qualifier. The shapes are
//     otherwise identical — same verb, same (${violation}) payload.
//   • relay-only 'Upstream …' sites: the director has no upstream WebSocket —
//     its paid sink is the Anthropic SDK, whose failures answer on the
//     director-only 'API error:' / 'Failed to parse response:' / 'Error:'
//     channels. Absence on either side is structural, not drift; the fence
//     pins each family to its file.
//
// (B) UNIFY the refusal census: every silent refusal now prints ONE shared
// line on both proxies — '[reject] <who> <reason> (<close code>, <knob>)' —
// naming the code, the reason and the env knob (ALLOWED_ORIGINS / MAX_SESSIONS
// / SESSION_COST_CAP) behind each door. The operator-value argument (H30 rec 1,
// H28 rec): admitted sessions were countable in stdout, refused and cap-cut
// ones were not. Unlike H30's accept lines, BOTH files test the capacity door
// BEFORE their ledger add, so the '${sessions.size}/${MAX_SESSIONS}' read is
// honest in both directions and the capacity line can be shared byte-for-byte.
// Pre-admission refusals (4003, 4029) name the socket exactly like the relay's
// existing '[reject]' line does — ip + Origin with the same raw fallback
// literals — because no session id exists yet; the cap cut (4028) keys the
// session, since it HAS one. The relay's 4400 'omitted required query
// param(s)' line predates this format and stays untouched: its door is the
// relay's protocol (project/colony params the director's protocol never
// defines), not an env knob, so there is no knob to name — grepping 'reject'
// now counts every refusal the pair makes.
//
// ART-H32 extends this SAME band to the two refusals H31 left open (its recs
// 1+2, paired as one closure), deciding them separately:
//
// (C) CENSUS the rate door — with a throttle. A refused tick/frame answers on
// the wire (relay 'proxy.rate_limited', director the error channel) and printed
// nothing; the H31 operator-value argument extends (a rate-limited client was
// invisible in stdout). But rate refusals are per-FRAME, not per-session, so
// the line is guarded once per refill window per session: the window is the
// SAME quantity the client is handed (retry_after_ms = ceil(1000 /
// RATE_TOKENS_PER_SEC) — the bucket's own refill quantum), and the throttle
// state is a closure local beside each bucket, never a global — one abusive
// client cannot silence another's refusals. The flood bound is proven by
// execution (40 frames into a 2-token bucket print exactly one line) and the
// throttle mechanism is fence-visible (one declaration + one guard per file).
// ART-H33 converted that proof to the harness virtual clock: the leg advances
// one controllable Date instead of sleeping 150 ms against the 100 ms window,
// so it cannot time-flake under host load and can pin the guard CLOSED at
// window-1 ms — the seam is `new TokenBucket(..., Date.now)`, pinned by the
// ART-H33 fence leg; production behavior is unchanged (Date.now is the
// constructor's own default).
//
// (D) PIN the HTTP 403 probe door silent. It fails the census test on its own
// terms: the probe band has no session and no bucket, so per-connection
// throttling is impossible (one request IS one connection — that is an
// unthrottled line), a keyed throttle (per ip, per Origin) grows unbounded
// state on attacker-chosen keys, and an unthrottled line hands any GET /health
// with a bogus Origin a stdout-flood primitive on the deployed relay. The
// refusal already names itself to the caller — the 403 body
// '{"error":"Origin not allowed"}' is the ART-H26/H27 byte-pinned response —
// and probes are not the countable session population the census exists for.
// H30's PIN branch is the precedent. Flipping this pin means landing a fair
// throttle design AND both body pins AND this fence in ONE commit.

/**
 * Every console.log/warn/error statement in `src` whose text contains `needle`,
 * as {raw, canon}. canon collapses ${expr} to ${}, joins backtick-concatenated
 * template pieces, folds whitespace, and strips source wrapping after '(' and
 * before the closing ')' (the ART-H30 normalized-template technique generalized
 * to all three console methods — the error/reject band prints on each). Two
 * statements are canon-equal exactly when they print the same shape, whatever
 * wrap style each file uses.
 */
function bandConsoleStatements(src, needle) {
  const seen = new Set();
  const out = [];
  let from = 0;
  for (;;) {
    const at = src.indexOf(needle, from);
    if (at === -1) break;
    from = at + needle.length;
    const start = Math.max(
      src.lastIndexOf("console.log(", at),
      src.lastIndexOf("console.warn(", at),
      src.lastIndexOf("console.error(", at),
    );
    if (start === -1) continue;
    let depth = 0;
    let end = -1;
    for (let i = src.indexOf("(", start); i < src.length; i += 1) {
      if (src[i] === "(") depth += 1;
      else if (src[i] === ")") {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end === -1 || at > end) continue; // needle lives outside this statement
    const raw = src.slice(start, end + 1);
    if (seen.has(raw)) continue; // one statement, several needle hits
    seen.add(raw);
    const canon = raw
      .replace(/\$\{[^}]*\}/g, "${}")
      .replace(/`\s*\+\s*`/g, "")
      .replace(/\s+/g, " ")
      .replace(/(console\.\w+\()\s+/g, "$1")
      .replace(/\s+\)$/g, ")");
    out.push({ raw, canon });
  }
  return out;
}

/**
 * ART-H32: the disallowed-Origin 403 door, brace-matched from its single
 * marker in each file. Returned so the fence can pin the block's SILENCE
 * (no console token inside) and the door's uniqueness (evaluateHttpCors stays
 * the one gate — H26).
 */
function corsRejectBlock(src, name) {
  const marker = "if (!cors.allowed) {";
  const at = src.indexOf(marker);
  assert.notEqual(at, -1, `${name}: the shared evaluateHttpCors 403 door vanished — the single-gate shape is a fence (ART-H26/H32)`);
  assert.equal(src.indexOf(marker, at + 1), -1,
    `${name}: a second disallowed-Origin 403 door appeared — evaluateHttpCors must stay the one gate (ART-H26, pinned by ART-H32)`);
  let depth = 0;
  for (let i = at + marker.length - 1; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(at, i + 1);
    }
  }
  assert.fail(`${name}: unbalanced braces at the 403 door — the fence cannot read it`);
}

test("error/reject band shapes are pinned per-pair and the refusal census is one shared format (standing fence, ART-H31)", () => {
  const svSrc = readFileSync(join(PROXY_DIR, "server.js"), "utf8");
  const clSrc = readFileSync(join(PROXY_DIR, "claude-proxy.js"), "utf8");

  const pinSites = (src, needle, expected, name) => {
    const sites = bandConsoleStatements(src, needle);
    assert.equal(sites.length, expected.length,
      `${name}: '${needle}' prints from ${sites.length} console site(s), expected ${expected.length} — one site per pinned shape (ART-H31); re-read THAT file, updating every H31 pin in one commit is a decision, not an accident`);
    for (let i = 0; i < expected.length; i += 1) {
      assert.equal(sites[i].canon, expected[i],
        `${name}: the '${needle}' line moved off its pinned shape — re-read THAT file, do not fork the fence (ART-H31)`);
    }
    return sites;
  };

  // ── decisions B + C: the refusal census, shared byte-for-byte across the pair ──
  // Source order in both files: doors first, then the cap cut, then the rate
  // door (ART-H32 added it last, and it prints last in each message handler).
  const SV_REJECT = [
    'console.warn(`[reject] ${} (${}) omitted required query param(s): ${}`)',
    'console.warn(`[reject] ${} (${}) origin not allowed (4003, ALLOWED_ORIGINS)`)',
    'console.warn(`[reject] ${} (${}) at capacity ${}/${} (4029, MAX_SESSIONS)`)',
    'console.warn(`[reject] ${} cost limit reached (4028, SESSION_COST_CAP)`)',
    'console.warn(`[reject] ${} rate limited (retry ${}ms, RATE_TOKENS_PER_SEC)`)',
  ];
  const svReject = pinSites(svSrc, "[reject] ", SV_REJECT, "server.js");
  const clReject = pinSites(clSrc, "[reject] ", SV_REJECT.slice(1), "claude-proxy.js");
  // The director's four census lines are the relay's four unified lines,
  // canon-equal — one grep format counts every 4003/4029/4028/rate refusal on
  // both proxies (the rate door added by ART-H32, decision C). The relay's 4400
  // line has no director counterpart: its door is
  // the relay's required query params, which the director's protocol does not
  // define (the H30 identity-payload rationale, one door deeper).
  assert.deepEqual(clReject.map((s) => s.canon), SV_REJECT.slice(1),
    "the refusal census diverged across the pair — decision B unified it; re-read both files and update all pins in the SAME commit");
  assert.equal(bandConsoleStatements(clSrc, "omitted required query param").length, 0,
    "claude-proxy grew the relay's 4400 protocol door — project/colony params exist only in the relay protocol (ART-H30 rationale)");

  // Raw-field discipline (ART-H30 lineage) on the shared lines:
  for (const [name, sites] of [["server.js", svReject.slice(1)], ["claude-proxy.js", clReject]]) {
    const [originSite, capacitySite, costSite, rateSite] = sites;
    for (const st of [originSite, capacitySite]) {
      assert.ok(st.raw.includes("${ip ?? '(no client address)'}") && st.raw.includes("${origin ?? '(no Origin header)'}"),
        `${name}: a pre-admission census line dropped the raw fallback literals — refusals name the socket exactly like the relay's existing refusal line does (ART-H31)`);
      assert.ok(!st.raw.includes("${sessionId}"),
        `${name}: a pre-admission census line references a session id that does not exist at that door — both doors run BEFORE the ledger add (ART-H31)`);
    }
    assert.ok(capacitySite.raw.includes("${sessions.size}") && capacitySite.raw.includes("${MAX_SESSIONS}"),
      `${name}: the 4029 census lost its capacity read — both files check the door before the add, so this read is honest on each side (ART-H31)`);
    assert.ok(costSite.raw.includes("${sessionId}") && !/sessions\.size|project:|colony:/.test(costSite.raw),
      `${name}: the 4028 census keys the session it cut — nothing more, nothing less (ART-H31)`);
    // ART-H32 decision C: the rate census keys its session like the 4028 line
    // and names exactly one knob — the refill rate the window is computed from.
    assert.ok(rateSite.raw.includes("${sessionId}") && rateSite.raw.includes("RATE_TOKENS_PER_SEC"),
      `${name}: the rate census no longer keys its session and names its knob — one shared format with the other refusal lines (ART-H32)`);
    assert.ok(!/sessions\.size|ALLOWED_ORIGINS|SESSION_COST_CAP|MAX_SESSIONS|origin/i.test(rateSite.raw),
      `${name}: the rate census grew another door's fields — it names RATE_TOKENS_PER_SEC only (ART-H32)`);
  }

  // ── decision A: the error and frame-reject pairs, pinned as differing ──
  // Transport errors — same event, deliberately different nouns. Unifying this
  // pair (keying the director line '[d-N]', or renaming either noun) means
  // flipping BOTH pins below AND the behavioral capture in ONE commit.
  pinSites(svSrc, "Client error:", ['console.error(`[${}] Client error:`, err.message)'], "server.js");
  pinSites(svSrc, "Socket error:", [], "server.js");
  pinSites(clSrc, "Socket error:", ["console.error('[claude-proxy] Socket error:', err.message)"], "claude-proxy.js");
  pinSites(clSrc, "Client error:", [], "claude-proxy.js");

  // Frame rejects — identical verb+payload shape, prefix per file. The relay's
  // qualifier is load-bearing (two rejected-socket families); the director has
  // one inbound socket and says so bare.
  pinSites(svSrc, "Client frame rejected", ['console.warn(`[${}] Client frame rejected (${})`)'], "server.js");
  pinSites(svSrc, "Frame rejected (", [], "server.js"); // the relay never rejects a bare-noun frame line
  pinSites(clSrc, "Frame rejected (", ['console.warn(`[claude-proxy] Frame rejected (${})`)'], "claude-proxy.js");

  // Relay-only upstream lifecycle: the director has no upstream socket.
  pinSites(svSrc, "Upstream error:", ['console.error(`[${}] Upstream error:`, err.message)'], "server.js");
  pinSites(svSrc, "Upstream closed:", ['console.log(`[${}] Upstream closed: ${} ${}`)'], "server.js");
  pinSites(svSrc, "Upstream frame rejected", ['console.warn(`[${}] Upstream frame rejected (${})`)'], "server.js");
  assert.ok(!clSrc.includes("Upstream"),
    "claude-proxy grew an 'Upstream' console site — the director has no upstream WebSocket; its sink errors answer on the channels below (ART-H31)");

  // Director-only provider channels: the relay forwards OpenAI frames verbatim
  // and parses no model content.
  pinSites(clSrc, "API error:", ["console.error('[claude-proxy] API error:', detail)"], "claude-proxy.js");
  pinSites(clSrc, "Failed to parse response:", ["console.error('[claude-proxy] Failed to parse response:', detail)"], "claude-proxy.js");
  pinSites(clSrc, "] Error:", ["console.error('[claude-proxy] Error:', err.message)"], "claude-proxy.js");
  pinSites(svSrc, "API error:", [], "server.js");
  pinSites(svSrc, "] Error:", [], "server.js");

  // The wire close reasons stay per-file on purpose: 'Server at capacity'
  // names the relay, 'Director at capacity' names the sink the CLIENT chose —
  // what the client receives. The CENSUS reason ('at capacity n/m') is the
  // shared grep shape. Pinning the difference so neither side silently drifts.
  assert.match(svSrc, /close\(4029, `Server at capacity/,
    "server.js's 4029 wire reason moved — the per-file close reasons are the pinned-sameness-of-shape/difference-of-payload decision (ART-H31); update the behavioral legs in the SAME commit");
  assert.match(clSrc, /close\(4029, `Director at capacity/,
    "claude-proxy's 4029 wire reason moved (ART-H31)");

  // One census site per refusal code per file — a refusal re-added elsewhere
  // silently, or a census line duplicated, reddens here (H30's
  // exactly-one-print-site-per-noun clause, carried onto the refusal band).
  for (const [name, src] of [["server.js", svSrc], ["claude-proxy.js", clSrc]]) {
    for (const tag of ["(4003, ALLOWED_ORIGINS)", "(4029, MAX_SESSIONS)", "(4028, SESSION_COST_CAP)", "rate limited (retry "]) {
      assert.equal(bandConsoleStatements(src, tag).length, 1,
        `${name}: '${tag}' is not printed from exactly one census site — refusals stay countable and un-forked (ART-H31, rate tag carried by ART-H32)`);
    }
  }

  // ── ART-H32 decision C: the throttle mechanism itself, fence-visible ──
  // The rate line is the one census print that repeats per frame, so its
  // once-per-window guard is part of the pinned shape — deleting the guard
  // turns the census into a flood primitive, and that is a fence move, not a
  // drive-by. One declaration + one guard per file; the window rides on the
  // SAME retryAfterMs quantity the wire answer carries (no new knob, no fork).
  for (const [name, src] of [["server.js", svSrc], ["claude-proxy.js", clSrc]]) {
    assert.equal((src.match(/let rateRejectPrintedAt = 0;/g) || []).length, 1,
      `${name}: the per-session rate census throttle vanished or duplicated — the state lives in the connection closure beside the bucket so one abusive client cannot silence another's refusals (ART-H32)`);
    assert.equal((src.match(/if \(now - rateRejectPrintedAt >= retryAfterMs\) \{/g) || []).length, 1,
      `${name}: the rate census left its once-per-window guard — an unthrottled [reject] rate line floods stdout under a chatty client (ART-H32)`);
    assert.equal((src.match(/const retryAfterMs = Math\.ceil\(1000 \/ RATE_TOKENS_PER_SEC\);/g) || []).length, 1,
      `${name}: the rate window is no longer the one quantity shared with the wire answer — retry_after_ms and the census name the same bucket quantum (ART-H32)`);
  }

  // ── ART-H32 decision D: the HTTP 403 probe door is pinned SILENT ──
  // See the band comment above for the rationale (no fair O(1) throttle exists
  // for a per-request surface; the pinned 403 body is the refusal's record).
  // The silence is mechanical: zero console tokens inside the reject block,
  // exactly one reject block per file, and the behavioral leg proves a refused
  // probe prints nothing while its body stays byte-identical to H26/H27.
  for (const [name, src] of [["server.js", svSrc], ["claude-proxy.js", clSrc]]) {
    const block = corsRejectBlock(src, name);
    assert.ok(!block.includes("console."),
      `${name}: the disallowed-Origin 403 grew a console line — ART-H32 PINNED the probe band silent; flipping it means a fair throttle design AND the H26/H27 body pins AND this fence in ONE commit, re-read the band rationale, do not bend the pin`);
  }
});

test("both proxies answer every formerly silent refusal with one shared census line (ART-H31)", async () => {
  const OK_ORIGIN = "https://awktavian.github.io";
  const EVIL_ORIGIN = "https://evil.example";

  // ── 4003 origin refuse: byte-identical census lines across the pair ──
  const sv3 = loadProxy("realtime-proxy/server.js", { env: { ...BASE_ENV, ALLOWED_ORIGINS: OK_ORIGIN } });
  const sv3c = sv3.connect({ headers: { origin: EVIL_ORIGIN } }).client;
  assert.equal(sv3.logs.warn.length, 1, "a refused relay origin printed something other than exactly one census line");
  const sv3Line = sv3.logs.warn[0];
  assert.equal(sv3Line, `[reject] 203.0.113.7 (${EVIL_ORIGIN}) origin not allowed (4003, ALLOWED_ORIGINS)`,
    "the relay's 4003 census line moved off the shared format — re-read both files (ART-H31)");
  assert.equal(sv3c.closed?.code, 4003);
  assert.equal(sv3c.closed?.reason, "Origin not allowed");
  assert.ok(!sv3.logs.log.some((l) => l.includes("Client connected")),
    "a census-counted refusal must never also count as an admission");
  assert.equal(sv3.request({ url: "/stats" }).json.active.length, 0);

  const cl3 = loadProxy("realtime-proxy/claude-proxy.js", { env: { ...CLAUDE_ENV, ALLOWED_ORIGINS: OK_ORIGIN } });
  const cl3c = cl3.connect({ headers: { origin: EVIL_ORIGIN } }).client;
  assert.equal(cl3.logs.warn.length, 1, "a refused director origin printed something other than exactly one census line");
  assert.equal(cl3.logs.warn[0], sv3Line,
    "the same refusal (same ip, same Origin) reads DIFFERENTLY across the pair — decision B made it one grep format");
  assert.equal(cl3c.closed?.code, 4003);
  assert.equal(cl3c.closed?.reason, "Origin not allowed");
  assert.ok(!cl3.logs.log.some((l) => l.includes("Client connected")));
  assert.equal(cl3.request({ url: "/health" }).json.sessions, 0);

  // ── 4029 capacity refuse: the shared capacity read is honest pre-add in both ──
  const sv29 = loadProxy("realtime-proxy/server.js", { env: { ...BASE_ENV, MAX_SESSIONS: "1" } });
  const sv29a = sv29.connect().client;
  const sv29b = sv29.connect().client;
  assert.equal(sv29a.closed, null, "precondition: the first relay session is admitted");
  assert.equal(sv29b.closed?.code, 4029);
  assert.equal(sv29b.closed?.reason, "Server at capacity (1 sessions)",
    "the relay's WIRE reason stays relay's — the client named a server (ART-H31 pin)");
  assert.equal(sv29.logs.warn.length, 1);
  const sv29Line = sv29.logs.warn[0];
  assert.equal(sv29Line, `[reject] 203.0.113.7 (${OK_ORIGIN}) at capacity 1/1 (4029, MAX_SESSIONS)`,
    "the relay's 4029 census line moved off the shared format — the (n/limit) reads the door check, never the accept line (ART-H31)");
  assert.equal(sv29.logs.log.filter((l) => l.includes("Client connected")).length, 1);

  const cl29 = loadProxy("realtime-proxy/claude-proxy.js", { env: { ...CLAUDE_ENV, MAX_SESSIONS: "1" } });
  const cl29a = cl29.connect().client;
  const cl29b = cl29.connect().client;
  assert.equal(cl29a.closed, null, "precondition: the first director session is admitted");
  assert.equal(cl29b.closed?.code, 4029);
  assert.equal(cl29b.closed?.reason, "Director at capacity (1 sessions)",
    "the director's WIRE reason stays director's — the client named a director (ART-H31 pin)");
  assert.equal(cl29.logs.warn.length, 1);
  assert.equal(cl29.logs.warn[0], sv29Line,
    "the same capacity refusal reads DIFFERENTLY across the pair — the census line is one format; the H30 inclusion asymmetry does not reach this door (both check size before the ledger add)");

  // ── 4028 cost-cap cut: session-keyed census beside the H28 summary ──
  const sv28 = loadProxy("realtime-proxy/server.js");
  const { client: sv28c, upstream: sv28u } = sv28.connect();
  sv28u.fire("message", Buffer.from(JSON.stringify({
    type: "response.done",
    response: { usage: { input_tokens: 1_000_000, input_token_details: { text_tokens: 1_000_000 } } } }),
  ), false); // 1M textIn @ $4/1M = 400¢ ≥ 200¢ default cap — cut
  assert.equal(sv28.logs.warn.length, 1, "the cap cut printed something other than exactly one census line");
  const sv28Line = sv28.logs.warn[0];
  assert.equal(sv28Line, "[reject] s-1 cost limit reached (4028, SESSION_COST_CAP)",
    "the relay's 4028 census line moved off the shared format (ART-H31)");
  assert.equal(sv28c.closed?.code, 4028);
  assert.equal(sv28c.closed?.reason, "Session cost limit reached");
  assert.ok(sv28c.sent.some((s) => s.includes("proxy.session.cost_limit")),
    "the client-facing cost_limit frame stays — the census line supplements it, it does not replace the protocol");
  assert.equal(sv28.logs.log.filter((l) => l.includes("Session ended")).length, 1,
    "the cut session still prints its H28 summary — census and spend record are separate legs");

  const cl28 = loadProxy("realtime-proxy/claude-proxy.js", {
    env: { ...CLAUDE_ENV, SESSION_COST_CAP: "1" },
    turnUsage: { input_tokens: 100_000, output_tokens: 10_000 }, // 45¢ ≥ 1¢ cap
    beatJson: BEAT_JSON,
  });
  const { client: cl28c } = cl28.connect();
  cl28c.fire("message", Buffer.from(SCENE_TICK(1)), false);
  await flush();
  assert.equal(cl28.logs.warn.length, 0, "the crossing beat completes silently under the census — the cut is the next tick's door");
  cl28c.fire("message", Buffer.from(SCENE_TICK(2)), false);
  await flush();
  assert.equal(cl28.logs.warn.length, 1, "the director's cap cut printed something other than exactly one census line");
  const cl28Line = cl28.logs.warn[0];
  assert.equal(cl28Line, "[reject] d-1 cost limit reached (4028, SESSION_COST_CAP)",
    "the director's 4028 census line moved off the shared format (ART-H31)");
  assert.equal(cl28c.closed?.code, 4028);
  assert.equal(cl28Line.replace("[reject] d-1", "[reject] s-1"), sv28Line,
    "the same cap cut reads differently across the pair modulo the session id — one format");
  cl28c.fire("close");
  assert.equal(cl28.logs.log.filter((l) => l.includes("Session ended")).length, 1,
    "the cut director row still lands its H28 summary once (H29 guard intact)");

  // ── the pre-existing refusal line, captured end to end (relay-only) ──
  const sv44 = loadProxy("realtime-proxy/server.js");
  const sv44c = sv44.connect({ url: "/?project=robo-skip" }).client;
  assert.equal(sv44.logs.warn.length, 1);
  assert.equal(sv44.logs.warn[0], `[reject] 203.0.113.7 (${OK_ORIGIN}) omitted required query param(s): colony`,
    "the relay's protocol-param refusal is the pair's original census line — pinned unchanged by ART-H31 (its door is protocol, not an env knob)");
  assert.equal(sv44c.closed?.code, 4400);
  assert.equal(sv44c.closed?.reason, "Missing required query parameter(s): colony");
  assert.ok(!sv44.logs.log.some((l) => l.includes("Client connected")));

  // ── frame rejects and transport errors: the pinned per-file shapes, printed ──
  const svOS = loadProxy("realtime-proxy/server.js");
  const svOSC = svOS.connect().client;
  svOSC.fire("message", Buffer.from("x".repeat(1_000_000)), false);
  assert.equal(svOS.logs.warn.length, 1);
  assert.equal(svOS.logs.warn[0], "[s-1] Client frame rejected (oversize)",
    "the relay's client-reject line is session-keyed — the qualifier names WHICH socket (ART-H31 pin)");
  assert.equal(svOSC.closed?.code, 4413);
  assert.equal(svOSC.closed?.reason, "Frame too large");

  const clOS = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
  const clOSC = clOS.connect().client;
  const fat = JSON.stringify({ type: "scene_tick", tick_number: 1, events: Array.from({ length: 20000 }, (_, i) => ({ name: `e${i}`, detail: "d".repeat(50) })) });
  clOSC.fire("message", Buffer.from(fat), false);
  assert.equal(clOS.logs.warn.length, 1);
  assert.equal(clOS.logs.warn[0], "[claude-proxy] Frame rejected (oversize)",
    "the director's reject line carries the process prefix and the bare noun — one inbound socket needs no qualifier (ART-H31 pin)");
  assert.equal(clOSC.closed?.code, 4413);
  assert.equal(clOSC.closed?.reason, "Malformed director frame");

  const svE = loadProxy("realtime-proxy/server.js");
  const svEc = svE.connect().client;
  svEc.fire("error", new Error("kaboom"));
  assert.equal(svE.logs.error.length, 1);
  assert.equal(svE.logs.error[0], "[s-1] Client error: kaboom",
    "the relay's transport-error noun is 'Client error:', session-keyed (ART-H31 pinned difference — unifying is a decision, not drift)");
  assert.equal(svE.logs.log.filter((l) => l.includes("Session ended")).length, 1);

  const clE = loadProxy("realtime-proxy/claude-proxy.js", { env: CLAUDE_ENV });
  const clEc = clE.connect().client;
  clEc.fire("error", new Error("kaboom"));
  assert.equal(clE.logs.error.length, 1);
  assert.equal(clE.logs.error[0], "[claude-proxy] Socket error: kaboom",
    "the director's transport-error noun is 'Socket error:', process-prefixed and unkeyed — its spend pairing is the [d-N] Session ended line beside it (ART-H31 pinned difference)");
  assert.equal(clE.logs.log.filter((l) => l.includes("Session ended")).length, 1,
    "the one-shot guard still prints the error-path spend once (H28 contract)");

  // ── the relay-only upstream band, printed once each (director has none) ──
  const svU = loadProxy("realtime-proxy/server.js");
  const { client: svUc, upstream: svUu } = svU.connect();
  svUu.fire("error", new Error("up boom"));
  assert.equal(svU.logs.error.length, 1);
  assert.equal(svU.logs.error[0], "[s-1] Upstream error: up boom");
  assert.equal(svUc.closed?.code, 4502, "an upstream error still ends the session at the pinned relay code");
  const svU2 = loadProxy("realtime-proxy/server.js");
  const { client: svU2c, upstream: svU2u } = svU2.connect();
  svU2u.fire("close", 1006, Buffer.from("gone"));
  assert.ok(svU2.logs.log.some((l) => l === "[s-1] Upstream closed: 1006 gone"),
    "the relay-only upstream close line keeps its pinned shape (ART-H31)");
  assert.equal(svU2c.closed?.code, 4500);
});

test("the rate door prints one throttled census line per window; the 403 probe door stays silent (ART-H32)", async () => {
  const OK_ORIGIN = "https://awktavian.github.io";
  const EVIL_ORIGIN = "https://evil.example";

  // ART-H32 flood bound, converted by ART-H33 to the harness virtual clock:
  // every clause below rides a clock the LEG advances — no sleep, no real-time
  // assumption about how long a burst takes (the 150ms sleep against the 100ms
  // window this leg used is exactly the estate's known timing-flake class).
  // The quantities are named, not retyped: RATE_PER_SEC is the env the leg
  // pins explicitly, WINDOW_MS is the door's own retryAfterMs expression, and
  // the refill probe lands where the bucket cap saturates the float residue.
  const RATE_PER_SEC = 10;
  const WINDOW_MS = Math.ceil(1000 / RATE_PER_SEC);
  const BUCKET_MAX = 2;
  const rateLine = (id) => `[reject] ${id} rate limited (retry ${WINDOW_MS}ms, RATE_TOKENS_PER_SEC)`;

  // ── decision C: the rate refusal, censused and flood-bound by execution ──
  // RATE_BUCKET_MAX=2 (an env read both configs already honor — no new knob,
  // un-forked) at the default rate: the burst admits exactly the bucket, the
  // rest is refused inside one virtual window, and the flood prints ONE line.
  const clock = makeVirtualClock();
  const sv = loadProxy("realtime-proxy/server.js", {
    env: { ...BASE_ENV, RATE_BUCKET_MAX: String(BUCKET_MAX), RATE_TOKENS_PER_SEC: String(RATE_PER_SEC) },
    clock,
  });
  const { client: svc } = sv.connect();
  const frame = JSON.stringify({ type: "input_audio_buffer.append", audio: "AAAA" });
  const rateAnswers = () => svc.sent.filter((s) => s.includes('"proxy.rate_limited"')).length;
  for (let i = 0; i < 40; i += 1) svc.fire("message", Buffer.from(frame), false);
  // Virtual time is frozen for the whole burst, so the count is exact, not a
  // floor: 40 frames into a 2-token bucket refuse exactly 40-2 (ART-H33).
  assert.equal(rateAnswers(), 40 - BUCKET_MAX,
    "the burst did not admit exactly the bucket — under the virtual clock the flood is a single instant, so 40 into a 2-token bucket answer exactly 38");
  assert.equal(sv.logs.warn.length, 1,
    "40 frames into a 2-token bucket printed something other than exactly ONE rate census line — the once-per-window throttle is the whole reason the per-frame band could join the census (ART-H32)");
  const svRate = sv.logs.warn[0];
  assert.equal(svRate, rateLine("s-1"),
    "the relay's rate census line moved off the shared format — (retry <window>ms, RATE_TOKENS_PER_SEC) names what the client is told AND the knob that sets it (ART-H32, H31's format extended)");
  assert.equal(sv.logs.log.filter((l) => l.includes("Client connected")).length, 1,
    "a rate-refused client prints one accept line — refusing frames never counts as refusing (or duplicating) the session (ART-H31 floor)");

  // The throttle is once per WINDOW, and the window is now leg-controlled time:
  // one ms short of the boundary the guard is verifiably CLOSED (a real-clock
  // leg cannot test this — sleeping 99ms against a 100ms window is the flake
  // this conversion removes), and at exactly the boundary the next refusal
  // prints — the second line is the same pinned shape.
  clock.advance(WINDOW_MS - 1);
  svc.fire("message", Buffer.from(frame), false);
  assert.equal(sv.logs.warn.length, 1,
    `the census guard opened ${WINDOW_MS - 1}ms into a ${WINDOW_MS}ms window — once per refill window means NOT one ms early (ART-H32 guard, boundary clause by ART-H33)`);
  clock.advance(1);
  svc.fire("message", Buffer.from(frame), false);
  svc.fire("message", Buffer.from(frame), false);
  assert.equal(sv.logs.warn.length, 2,
    "the rate throttle silenced the SECOND window too — the guard is per refill window (ART-H32)");
  assert.equal(sv.logs.warn[1], svRate, "the second-window line is the same pinned shape");
  for (let i = 0; i < 20; i += 1) svc.fire("message", Buffer.from(frame), false);
  assert.equal(sv.logs.warn.length, 2, "the flood inside the second window still prints exactly one line (ART-H32 bound)");

  // The refill rides the SAME virtual clock — this is the clause the
  // sleep-based leg structurally could not have: advance the bucket's clock
  // past saturation (2 * window at RATE_TOKENS_PER_SEC=10 refills more than
  // BUCKET_MAX, so the cap decides and float residue cannot move the count)
  // and the next burst admits exactly BUCKET_MAX frames. A bucket still bound
  // to the host's wall clock (seam unwired or bypassed) admits none and this
  // reddens — witness: the ART-H33 red run.
  clock.advance(2 * WINDOW_MS);
  const answersBefore = rateAnswers();
  for (let i = 0; i < 10; i += 1) svc.fire("message", Buffer.from(frame), false);
  assert.equal(rateAnswers() - answersBefore, 10 - BUCKET_MAX,
    `the ${2 * WINDOW_MS}ms virtual advance did not refill the bucket — the census window moved on the harness clock while the bucket stayed on the host wall clock, the exact split ART-H33 wired shut (seam: new TokenBucket(..., Date.now))`);
  assert.equal(sv.logs.warn.length, 3, "the third window's first refusal prints, once (ART-H32 bound, virtual clock)");
  assert.equal(sv.logs.warn[2], svRate, "the third-window line is the same pinned shape");

  const clClock = makeVirtualClock();
  const cl = loadProxy("realtime-proxy/claude-proxy.js", {
    env: { ...CLAUDE_ENV, RATE_BUCKET_MAX: String(BUCKET_MAX), RATE_TOKENS_PER_SEC: String(RATE_PER_SEC) },
    beatJson: BEAT_JSON,
    clock: clClock,
  });
  const { client: clc } = cl.connect();
  const tickAnswers = () => clc.sent.filter((s) => s.includes("rate limited — director tick budget exhausted")).length;
  for (let n = 1; n <= 40; n += 1) clc.fire("message", Buffer.from(SCENE_TICK(n)), false);
  assert.equal(tickAnswers(), 40 - BUCKET_MAX,
    "the director's virtual-clock burst did not admit exactly the bucket (ART-H33)");
  assert.equal(cl.logs.warn.length, 1,
    "the director's rate flood printed something other than exactly one census line (ART-H32)");
  assert.equal(cl.logs.warn[0], rateLine("d-1"),
    "the director's rate census line moved off the shared format (ART-H32)");
  assert.equal(cl.logs.warn[0].replace("[reject] d-1", "[reject] s-1"), svRate,
    "the same rate refusal reads DIFFERENTLY across the pair — decision C extends H31's one grep format to the rate door, modulo the session id it keys");
  clClock.advance(WINDOW_MS - 1);
  clc.fire("message", Buffer.from(SCENE_TICK(41)), false);
  assert.equal(cl.logs.warn.length, 1, "the director's guard opened one ms short of the window (ART-H33 boundary clause)");
  clClock.advance(1);
  clc.fire("message", Buffer.from(SCENE_TICK(42)), false);
  clc.fire("message", Buffer.from(SCENE_TICK(43)), false);
  assert.equal(cl.logs.warn.length, 2, "the director's second window prints its one line (ART-H32, virtual clock)");
  for (let n = 44; n <= 63; n += 1) clc.fire("message", Buffer.from(SCENE_TICK(n)), false);
  assert.equal(cl.logs.warn.length, 2, "the director's flood inside the second window prints nothing more (ART-H32 bound)");
  clClock.advance(2 * WINDOW_MS);
  const clAnswersBefore = tickAnswers();
  for (let n = 64; n <= 73; n += 1) clc.fire("message", Buffer.from(SCENE_TICK(n)), false);
  assert.equal(tickAnswers() - clAnswersBefore, 10 - BUCKET_MAX,
    "the director's bucket did not refill on the harness clock — the seam is unwired on this side of the pair (ART-H33)");
  assert.equal(cl.logs.warn.length, 3, "the director's third window prints once too (ART-H32 bound, virtual clock)");
  await flush();
  clc.fire("close");

  // ── decision D: the 403 probe door refuses without a word ──
  for (const [name, rel, env] of [
    ["server.js", "realtime-proxy/server.js", { ...BASE_ENV, ALLOWED_ORIGINS: OK_ORIGIN }],
    ["claude-proxy.js", "realtime-proxy/claude-proxy.js", { ...CLAUDE_ENV, ALLOWED_ORIGINS: OK_ORIGIN }],
  ]) {
    const h = loadProxy(rel, { env });
    const marks = { log: h.logs.log.length, warn: h.logs.warn.length, error: h.logs.error.length };
    for (const url of ["/health", "/stats"]) {
      const r = h.request({ url, headers: { origin: EVIL_ORIGIN } });
      assert.equal(r.status, 403, `${name}: a disallowed-Origin ${url} probe did not hit the shared 403 door (H26 gate)`);
      assert.equal(r.body, '{"error":"Origin not allowed"}',
        `${name}: the 403 body moved — ART-H26/H27 pinned it and ART-H32 keeps the response the ONLY record of this refusal`);
    }
    assert.equal(h.logs.warn.length, marks.warn,
      `${name}: the disallowed-Origin 403 PRINTED — ART-H32 PINNED the probe band silent; a census here needs a fair per-victim throttle design, not a drive-by line (see the band rationale)`);
    assert.equal(h.logs.log.length, marks.log, `${name}: a refused probe printed to stdout — the 403 is deliberate silence (ART-H32)`);
    assert.equal(h.logs.error.length, marks.error, `${name}: a refused probe printed on the error channel (ART-H32)`);
    // the admitted doors are silent too — refusals and admissions differ by the
    // census bracket alone, and a probe earns neither.
    assert.equal(h.request({ url: "/health", headers: { origin: OK_ORIGIN } }).status, 200);
    assert.equal(h.request({ url: "/health" }).status, 200, "origin-less probes stay reachable — the H26 gate is untouched (ART-H32)");
    assert.equal(h.logs.warn.length, marks.warn, `${name}: an allowed probe printed`);
    assert.equal(h.logs.log.length, marks.log, `${name}: an allowed probe printed`);
    if (name === "server.js") {
      assert.equal(h.request({ url: "/stats", headers: { origin: OK_ORIGIN } }).json.active.length, 0,
        "no probe touched the session ledger — /stats stays 0 (ART-H31 floor)");
    } else {
      assert.equal(h.request({ url: "/health", headers: { origin: OK_ORIGIN } }).json.sessions, 0,
        "no probe touched the director ledger — /health stays 0 (ART-H31 floor)");
    }
  }
});

// ART-H33 (harness-clock modernization, H32 rec 3): the node:vm harness can
// now run the rate legs on ONE controllable clock (loadProxy `clock`), because
// the bucket is minted with its clock seam EXPLICIT — the third arg of the
// shared proxy-guards TokenBucket constructor. In production that arg is the
// constructor's own default (`nowFn = Date.now`), so shipped runtime output is
// unchanged byte-for-byte; inside the vm the same expression resolves to the
// context's Date, which the harness replaces — bucket refill and census window
// move together, so the ART-H32 flood leg advances time instead of sleeping
// through it. This leg makes the whole wall-clock surface of the pair
// fence-visible — the site census below IS the audit table this lane produced
// before editing (server.js: stats durationSec, ledger created stamp, rate
// census window, disconnect summary; claude-proxy.js: the same four sites).
// A future lane that reads time anywhere else — or that drops the seam arg and
// re-splits bucket from window — reddens here in the SAME commit's test run,
// not in a nightly flake at load 40.
test("the proxies read the wall clock only at the pinned sites and mint their buckets on the harness-visible seam (standing fence, ART-H33)", () => {
  const svSrc = readFileSync(join(PROXY_DIR, "server.js"), "utf8");
  const clSrc = readFileSync(join(PROXY_DIR, "claude-proxy.js"), "utf8");
  for (const [name, src] of [["server.js", svSrc], ["claude-proxy.js", clSrc]]) {
    assert.equal((src.match(/new TokenBucket\(/g) || []).length, 1,
      `${name}: not exactly one TokenBucket mint — one bucket per session, minted once in the connection scope (door history ART-H24, seam pinned by ART-H33)`);
    assert.equal((src.match(/new TokenBucket\(RATE_TOKENS_PER_SEC, RATE_BUCKET_MAX, Date\.now\)/g) || []).length, 1,
      `${name}: the rate bucket left its explicit clock seam — the third arg IS how the node:vm harness runs bucket refill and the census window on one virtual clock (in production Date.now is the proxy-guards default, so runtime output is unchanged). Dropping it re-splits the clocks and turns the ART-H32 window clauses back into sleeps: move the seam AND the harness clock handling AND this pin in the SAME commit (ART-H33)`);
    assert.equal((src.match(/Date\.now\(\)/g) || []).length, 4,
      `${name}: the wall clock is read at exactly four sites — /stats durationSec, the ledger created stamp, the rate census window, the disconnect summary duration (the ART-H33 audit table). A fifth Date.now() is a new time dependency: give it the same harness handle or flip this pin plus the band rationale in the SAME commit`);
    assert.equal((src.match(/setTimeout\(\(\) => process\.exit\(1\), 3000\)/g) || []).length, 1,
      `${name}: the shutdown kill timer moved shape or multiplied — exactly one per file, and loadProxy stubs setTimeout, so no leg rides it (ART-H33 audit)`);
  }
  // The seam itself lives in the shared guards module — read-only here (the
  // file is a fence); naming the constructor keeps the dependency greppable.
  const guardsSrc = readFileSync(join(PROXY_DIR, "proxy-guards.js"), "utf8");
  assert.match(guardsSrc, /constructor\(tokensPerSec = 10, maxTokens = 30, nowFn = Date\.now\) \{/,
    "proxy-guards TokenBucket lost the injectable nowFn default — that arg is ART-H33's seam; proxy-guards is a fence, so a signature move means moving the whole rate band and every pin above in ONE commit");
});
