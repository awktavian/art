/**
 * Unified Torus Full-Duplex Realtime Relay — Frame Doors, Admission, CBF Safety
 * Barrier, Refusal Census, Virtual-Clock Rate Throttling, and Zero-External-Model
 * Standing Fences (ART-H23..H33 + Directive 54).
 *
 * Census of the server-side WebSocket relay in realtime-proxy/:
 *   - realtime-proxy/server.js is the SINGLE WebSocketServer in the repository.
 *     External model proxies/wrappers (claude-proxy.js, cost-meter.js) and
 *     external provider APIs (api.openai.com, api.anthropic.com, @anthropic-ai/sdk)
 *     have been deleted and are fenced out permanently.
 *   - Upstream connects exclusively to the unified Kagami Torus full-duplex
 *     interface (TORUS_DUPLEX_URL, default ws://127.0.0.1:8791/v1/realtime) with
 *     canonical X-Z8-Torus-* handshake headers and /app/v1/torus/duplex HTTP
 *     control surface.
 *   - All security & hardening doors remain strictly enforced:
 *       * Required project + colony query params (close 4400 + [reject] census)
 *       * Origin allowlist on HTTP (silent 403) and WS (close 4003 + [reject])
 *       * Max concurrent sessions (close 4029 + [reject])
 *       * Per-frame door evaluateRelayFrame + ws maxPayload on both sockets
 *         (binary / oversize 4413 / non-JSON / non-object / no-type / protocol-mismatch)
 *       * Fail-closed CBF barrier h >= 0 on client→upstream (4403) and
 *         upstream→client (4503), answering torus.cbf.refused before closing
 *       * Per-session TokenBucket rate limiting with ART-H32 throttled stdout
 *         census and ART-H33 explicit Date.now virtual-clock seam
 *       * Clean one-shot cleanup and SIGINT/SIGTERM 1001 shutdown walk
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROXY_DIR = join(REPO, "realtime-proxy");

const Guards = await import("../../realtime-proxy/proxy-guards.js");

const BASE_ENV = Object.freeze({
  TORUS_DUPLEX_URL: "ws://127.0.0.1:8791/v1/realtime",
  TORUS_DUPLEX_PROTOCOL: "torus.llm-duplex/1",
});

// ---------------------------------------------------------------- harness

function esmBodyToVmSource(src) {
  return src
    .replace(
      /import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]\s*;?/g,
      (_m, names, mod) => `const {${names}} = __deps[${JSON.stringify(mod)}];`,
    )
    .replace(
      /import\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]\s*;?/g,
      (_m, name, mod) =>
        `const ${name} = __deps[${JSON.stringify(mod)}]?.default ?? __deps[${JSON.stringify(mod)}];`,
    );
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
    on(event, fn) {
      (this.handlers[event] ||= []).push(fn);
      return this;
    }
    send(payload) {
      this.sent.push(typeof payload === "string" ? payload : String(payload));
    }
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
    on(event, fn) {
      (this.handlers[event] ||= []).push(fn);
      return this;
    }
    close() {
      this.closed = true;
    }
    connect(req) {
      const client = new FakeWebSocket("client://test");
      for (const fn of this.handlers.connection || []) fn(client, req);
      return client;
    }
  }
  return { FakeWebSocket, FakeWebSocketServer, instances, servers };
}

function loadProxy(relPath = "realtime-proxy/server.js", { env = {}, clock = null } = {}) {
  const src = readFileSync(resolve(REPO, relPath), "utf8");
  const logs = { log: [], warn: [], error: [] };
  const { FakeWebSocket, FakeWebSocketServer, instances, servers } = makeWsMocks();
  const httpServer = {
    listen: () => {},
    close: (cb) => {
      if (cb) cb();
    },
  };
  let httpHandler = null;
  const signals = {};
  const context = vm.createContext({
    ...(clock ? { Date: { now: () => clock.now() } } : null),
    __deps: {
      http: {
        createServer: (fn) => {
          httpHandler = fn;
          return httpServer;
        },
      },
      ws: { WebSocketServer: FakeWebSocketServer, WebSocket: FakeWebSocket },
      "./proxy-guards.js": Guards,
    },
    console: {
      log: (...a) => logs.log.push(a.join(" ")),
      warn: (...a) => logs.warn.push(a.join(" ")),
      error: (...a) => logs.error.push(a.join(" ")),
    },
    process: {
      env: { ...BASE_ENV, ...env },
      exit: (code) => {
        throw new Error(`process.exit(${code})`);
      },
      uptime: () => 1,
      on: (ev, fn) => {
        signals[ev] = fn;
      },
    },
    Buffer,
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
  });
  vm.runInContext(esmBodyToVmSource(src), context, { filename: relPath });

  const wss = servers[0];
  const isUpstream = (w) => {
    const u = String(w.url);
    return u.startsWith("ws://") || u.startsWith("wss://");
  };
  return {
    logs,
    wss,
    clock,
    signals,
    upstreams: () => instances.filter(isUpstream),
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
      const upstream = instances.filter(isUpstream).at(-1);
      return { client, upstream };
    },
    request(overrides = {}) {
      if (!httpHandler) throw new Error("proxy registered no HTTP request handler");
      const res = {
        statusCode: null,
        headers: {},
        body: "",
        setHeader(k, v) {
          this.headers[k] = v;
        },
        writeHead(code, hdrs) {
          this.statusCode = code;
          for (const [k, v] of Object.entries(hdrs || {})) this.headers[k] = v;
          return this;
        },
        end(chunk) {
          if (chunk !== undefined && chunk !== null) this.body += String(chunk);
        },
      };
      const { headers = {}, ...rest } = overrides;
      httpHandler(
        { method: "GET", url: "/stats", socket: { remoteAddress: "203.0.113.7" }, ...rest, headers },
        res,
      );
      let json = null;
      try {
        json = JSON.parse(res.body);
      } catch {
        /* non-JSON body stays null */
      }
      return { status: res.statusCode, headers: res.headers, body: res.body, json };
    },
  };
}

const VIRTUAL_EPOCH_MS = 1_000_000_000_000;

function makeVirtualClock(startMs = VIRTUAL_EPOCH_MS) {
  let ms = startMs;
  return {
    now: () => ms,
    advance: (deltaMs) => {
      ms += deltaMs;
    },
  };
}

// ---------------------------------------------------------------- standing fences (source-level)

function proxyServerSources() {
  return readdirSync(PROXY_DIR)
    .filter((f) => f.endsWith(".js") && !f.startsWith("test-"))
    .map((f) => [f, readFileSync(join(PROXY_DIR, f), "utf8")])
    .filter(([, src]) => /\.on\(\s*['"]message['"]\s*,/.test(src));
}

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
        if (depth === 0) {
          bodies.push(src.slice(i, j + 1));
          break;
        }
      }
    }
  }
  return bodies;
}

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
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1 || at > end) continue;
    const raw = src.slice(start, end + 1);
    if (seen.has(raw)) continue;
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

function corsRejectBlock(src, name) {
  const marker = "if (!cors.allowed) {";
  const at = src.indexOf(marker);
  assert.notEqual(at, -1, `${name}: the shared evaluateHttpCors 403 door vanished`);
  assert.equal(src.indexOf(marker, at + 1), -1, `${name}: a second disallowed-Origin 403 door appeared`);
  let depth = 0;
  for (let i = at + marker.length - 1; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(at, i + 1);
    }
  }
  assert.fail(`${name}: unbalanced braces at the 403 door`);
}

test("census: server.js is the single tracked WebSocketServer and external model wrappers/SDKs are absent (Directive 54 + ART-H23)", () => {
  assert.equal(existsSync(join(PROXY_DIR, "claude-proxy.js")), false, "external claude-proxy.js wrapper must be deleted");
  assert.equal(existsSync(join(PROXY_DIR, "cost-meter.js")), false, "external USD cost-meter.js must be deleted");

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
  assert.deepEqual(constructing.sort(), ["realtime-proxy/server.js"]);

  // Zero external model provider SDKs, API keys, or external endpoints across realtime-proxy/ and lib/.
  const pkg = JSON.parse(readFileSync(join(PROXY_DIR, "package.json"), "utf8"));
  assert.equal("@anthropic-ai/sdk" in (pkg.dependencies || {}), false);
  assert.equal("openai" in (pkg.dependencies || {}), false);

  const bannedRuntimeTokens = [
    /wss?:\/\/api\.openai\.com/i,
    /https?:\/\/api\.anthropic\.com/i,
    /\bOPENAI_API_KEY\b/,
    /\bANTHROPIC_API_KEY\b/,
    /@anthropic-ai\/sdk/,
    /OpenAI-Beta/,
    /\bwhisper-1\b/,
    /\bgpt-realtime\b/,
    /\bclaude-proxy\.js\b/,
  ];
  const filesToAudit = [
    join(PROXY_DIR, "server.js"),
    join(PROXY_DIR, "proxy-guards.js"),
    join(PROXY_DIR, "package.json"),
    join(PROXY_DIR, "fly.toml"),
    join(PROXY_DIR, "Dockerfile"),
    join(REPO, "lib", "realtime-endpoint.js"),
    join(REPO, "lib", "realtime-voice.js"),
    join(REPO, "lib", "scene-director.js"),
    join(REPO, "lib", "kagami-voices.js"),
  ];
  for (const abs of filesToAudit) {
    const src = readFileSync(abs, "utf8");
    for (const pat of bannedRuntimeTokens) {
      assert.equal(pat.test(src), false, `${abs.slice(REPO.length + 1)} still matches banned external-model token ${pat}`);
    }
  }
});

test("every server-side message handler in realtime-proxy runs evaluateRelayFrame before touching any sink (standing fence, ART-H23)", () => {
  const files = proxyServerSources();
  assert.equal(files.length, 1, `expected unified server.js only, got ${JSON.stringify(files.map(([f]) => f))}`);
  for (const [name, src] of files) {
    const bodies = messageHandlerBodies(src);
    assert.equal(bodies.length, 2, `${name}: expected both clientWs and upstreamWs message handlers`);
    for (const body of bodies) {
      assert.ok(body.includes("evaluateRelayFrame"), `${name}: message handler lacks per-frame door`);
    }
    for (const m of src.matchAll(/new WebSocketServer\((\{[\s\S]*?\})\)/g)) {
      assert.match(m[1], /maxPayload/, `${name}: WebSocketServer without transport maxPayload ceiling`);
    }
    for (const m of src.matchAll(/new WebSocket\(([\s\S]*?)\)\s*;/g)) {
      assert.match(m[1], /maxPayload/, `${name}: outbound WebSocket without transport maxPayload ceiling`);
    }
    assert.ok(!/send\(\s*data\.toString\(\)\s*\)/.test(src), `${name}: raw data.toString() relay reintroduced`);
  }
});

// ---------------------------------------------------------------- config & door unit

test("parseProxyConfig mints per-frame ceilings sized to the real client and rejects junk bounds", () => {
  const good = Guards.parseProxyConfig(BASE_ENV);
  assert.equal(good.ok, true);
  assert.equal(good.config.maxClientFrameBytes, 262144);
  assert.equal(good.config.maxUpstreamFrameBytes, 1048576);

  for (const [key, bad] of [
    ["MAX_CLIENT_FRAME_BYTES", "0"],
    ["MAX_CLIENT_FRAME_BYTES", "-5"],
    ["MAX_CLIENT_FRAME_BYTES", "12.5"],
    ["MAX_CLIENT_FRAME_BYTES", "1e9"],
    ["MAX_UPSTREAM_FRAME_BYTES", "nope"],
    ["MAX_UPSTREAM_FRAME_BYTES", "67108864"],
  ]) {
    const res = Guards.parseProxyConfig({ ...BASE_ENV, [key]: bad });
    assert.equal(res.ok, false, `${key}=${bad} must fail validation`);
    assert.ok(res.missing.some((e) => e.startsWith(key)), `${key}=${bad} not named in missing list`);
  }

  const tuned = Guards.parseProxyConfig({
    ...BASE_ENV,
    MAX_CLIENT_FRAME_BYTES: "65536",
    MAX_UPSTREAM_FRAME_BYTES: "2097152",
  });
  assert.equal(tuned.ok, true);
  assert.equal(tuned.config.maxClientFrameBytes, 65536);
  assert.equal(tuned.config.maxUpstreamFrameBytes, 2097152);
});

test("evaluateRelayFrame normalizes frame inputs and fails closed on bad limits, UTF-8, event shape, protocol, and CBF barrier", () => {
  const door = Guards.evaluateRelayFrame;
  assert.equal(door(Buffer.from("{}"), { maxBytes: Number.NaN }).adopt, false);
  assert.equal(door(Buffer.from("{}"), { maxBytes: 0 }).adopt, false);
  assert.equal(door(Buffer.from("{}"), {}).adopt, false);

  const ok = door(JSON.stringify({ type: "session.update", protocol: "torus.llm-duplex/1" }), { maxBytes: 1024 });
  assert.equal(ok.adopt, true);
  assert.equal(ok.event.type, "session.update");
  assert.equal(typeof ok.text, "string");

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
  assert.equal(door(JSON.stringify({ type: "x", protocol: "openai.realtime/1" }), { maxBytes: 1024 }).violation, "protocol-mismatch");
  assert.equal(door(JSON.stringify({ type: "x", cbf_h: -0.01 }), { maxBytes: 1024 }).violation, "cbf-barrier");
  assert.equal(door(JSON.stringify({ type: "torus.cbf.refused", h: -0.1 }), { maxBytes: 1024 }).violation, "cbf-barrier");

  const raw = door(Buffer.from("hello"), { maxBytes: 1024, requireEventObject: false });
  assert.equal(raw.adopt, true);
  assert.equal(raw.event, undefined);
});

// ---------------------------------------------------------------- Torus full-duplex handshake & HTTP control

test("upstream connects to TORUS_DUPLEX_URL with canonical X-Z8-Torus-* headers and emits torus.llm-duplex/1 session.created", () => {
  const h = loadProxy();
  const { client, upstream } = h.connect();

  assert.equal(upstream.url, "ws://127.0.0.1:8791/v1/realtime");
  assert.equal(upstream.options.maxPayload, 1048576);
  const hdrs = upstream.options.headers;
  assert.equal(hdrs["X-Z8-Torus-Protocol"], "torus.llm-duplex/1");
  assert.equal(hdrs["X-Z8-Torus-Session-Id"], "s-1");
  assert.equal(hdrs["X-Z8-Torus-Step-Seq"], "0");
  assert.equal(hdrs["X-Z8-Torus-Cbf-H"], "1");
  assert.equal(hdrs["X-Z8-Torus-Slots"], "16:12-16");
  assert.equal(hdrs["X-Z8-Torus-Hodge-Weld"], "true");
  assert.equal(hdrs["X-Z8-Torus-Modality"], "audio+text");
  assert.equal("Authorization" in hdrs, false, "no external provider Authorization header");
  assert.equal("OpenAI-Beta" in hdrs, false, "no OpenAI-Beta header");

  upstream.fire("open");
  assert.equal(client.sent.length, 1);
  const created = JSON.parse(client.sent[0]);
  assert.equal(created.type, "proxy.session.created");
  assert.equal(created.protocol, "torus.llm-duplex/1");
  assert.equal(created.session_id, "s-1");
  assert.equal(created.torus.slots, "16:12-16");
  assert.equal(created.torus.cbf_h, 1);
});

test("HTTP /health, /stats, and /app/v1/torus/duplex sit behind evaluateHttpCors with silent 403", () => {
  const OK_ORIGIN = "https://awktavian.github.io";
  const EVIL_ORIGIN = "https://evil.example";
  const h = loadProxy("realtime-proxy/server.js", { env: { ALLOWED_ORIGINS: OK_ORIGIN } });
  const marks = { log: h.logs.log.length, warn: h.logs.warn.length, error: h.logs.error.length };

  for (const url of ["/health", "/stats", "/app/v1/torus/duplex"]) {
    const refused = h.request({ url, headers: { origin: EVIL_ORIGIN } });
    assert.equal(refused.status, 403, `disallowed Origin on ${url} must 403`);
    assert.equal(refused.body, '{"error":"Origin not allowed"}');
    assert.equal(refused.headers.Vary, "Origin");
  }
  // ART-H32: HTTP 403 probe door is pinned silent.
  assert.equal(h.logs.warn.length, marks.warn);
  assert.equal(h.logs.log.length, marks.log);
  assert.equal(h.logs.error.length, marks.error);

  const health = h.request({ url: "/health", headers: { origin: OK_ORIGIN } });
  assert.equal(health.status, 200);
  assert.equal(health.headers["Access-Control-Allow-Origin"], OK_ORIGIN);
  assert.equal(health.json.status, "ok");
  assert.equal(health.json.protocol, "torus.llm-duplex/1");
  assert.equal(health.json.sessions, 0);
  assert.equal(health.json.maxSessions, 5);

  const duplex = h.request({ url: "/app/v1/torus/duplex" });
  assert.equal(duplex.status, 200);
  assert.ok(!("Access-Control-Allow-Origin" in duplex.headers));
  assert.equal(duplex.json.protocol, "torus.llm-duplex/1");
  assert.equal(duplex.json.upstream, "ws://127.0.0.1:8791/v1/realtime");
  assert.equal(duplex.json.slots, "16:12-16");
  assert.equal(duplex.json.residentSlots, 16);
  assert.deepEqual(duplex.json.freySlots, [12, 13, 14, 15]);
  assert.equal(duplex.json.cbf.policy, "fail-closed");

  h.connect();
  const stats = h.request({ url: "/stats" });
  assert.equal(stats.status, 200);
  assert.equal(stats.json.protocol, "torus.llm-duplex/1");
  assert.equal(stats.json.duplexPath, "/app/v1/torus/duplex");
  assert.equal(stats.json.active.length, 1);
  assert.equal(stats.json.active[0].project, "robo-skip");
  assert.equal(stats.json.active[0].colony, "forge");
  assert.equal(stats.json.active[0].cbfH, 1);
});

// ---------------------------------------------------------------- server.js behavior (client → upstream)

test("client→upstream: oversized frame is NOT relayed and closes 4413", () => {
  const h = loadProxy();
  const { client, upstream } = h.connect();
  client.fire("message", Buffer.from("x".repeat(1_000_000)), false);
  assert.equal(upstream.sent.length, 0);
  assert.equal(client.closed?.code, 4413);
  assert.equal(h.logs.warn[0], "[s-1] Client frame rejected (oversize)");
});

test("client→upstream: binary, non-JSON, non-object, and foreign-protocol frames are NOT relayed; close 4400", () => {
  const hBin = loadProxy();
  const { client: cBin, upstream: uBin } = hBin.connect();
  cBin.fire("message", Buffer.from([0xff, 0xfe, 0x00, 0x01]), true);
  assert.equal(uBin.sent.length, 0);
  assert.equal(cBin.closed?.code, 4400);

  for (const junk of [
    "}{ not json",
    "42",
    "[1,2]",
    '"hello"',
    "{}",
    JSON.stringify({ type: 42 }),
    JSON.stringify({ type: "session.update", protocol: "openai.realtime/1" }),
  ]) {
    const h = loadProxy();
    const { client, upstream } = h.connect();
    client.fire("message", Buffer.from(junk), false);
    assert.equal(upstream.sent.length, 0, `relay adopted junk frame: ${junk}`);
    assert.equal(client.closed?.code, 4400, `junk frame ${junk} must close 4400`);
  }
});

test("client→upstream: fail-closed CBF barrier violation (h < 0) refuses actuation, sends torus.cbf.refused, and closes 4403", () => {
  const h = loadProxy();
  const { client, upstream } = h.connect();
  client.fire(
    "message",
    Buffer.from(JSON.stringify({ type: "input_audio_buffer.append", protocol: "torus.llm-duplex/1", torus: { cbf_h: -0.2 } })),
    false,
  );
  assert.equal(upstream.sent.length, 0, "negative CBF frame must never reach upstream Torus");
  assert.equal(client.closed?.code, 4403);
  assert.ok(client.sent.some((s) => s.includes('"torus.cbf.refused"')));
  assert.equal(h.logs.warn[0], "[reject] s-1 cbf barrier violation (4403, TORUS_CBF_H)");
});

test("client→upstream: the door runs even while upstream is still connecting", () => {
  const h = loadProxy();
  const { client, upstream } = h.connect();
  upstream.readyState = 0;
  client.fire("message", Buffer.from("x".repeat(1_000_000)), false);
  assert.equal(client.closed?.code, 4413);
});

test("client→upstream: well-formed torus.llm-duplex/1 voice and scene_tick frames relay byte-exactly", () => {
  const h = loadProxy();
  const { client, upstream } = h.connect();
  const frame = JSON.stringify({
    type: "input_audio_buffer.append",
    protocol: "torus.llm-duplex/1",
    torus: { slots: "16:12-16", cbf_h: 0.92 },
    audio: "AAAA",
  });
  client.fire("message", Buffer.from(frame), false);
  assert.deepEqual(upstream.sent, [frame]);
  assert.equal(client.closed, null);
  assert.equal(h.request({ url: "/stats" }).json.active[0].cbfH, 0.92);
  assert.equal(h.request({ url: "/stats" }).json.active[0].stepSeq, 1);
});

// ---------------------------------------------------------------- server.js behavior (upstream → client)

test("upstream→client: oversized, binary, and non-JSON frames drop and close 4503", () => {
  const hOver = loadProxy();
  const { client: cOver, upstream: uOver } = hOver.connect();
  uOver.fire("message", Buffer.from(JSON.stringify({ type: "x", blob: "y".repeat(2_000_000) })), false);
  assert.equal(cOver.sent.length, 0);
  assert.equal(cOver.closed?.code, 4503);

  for (const [payload, isBinary] of [
    [Buffer.from([0xff, 0xd8, 0xff]), true],
    [Buffer.from("not json at all"), false],
  ]) {
    const h = loadProxy();
    const { client, upstream } = h.connect();
    upstream.fire("message", payload, isBinary);
    assert.equal(client.sent.length, 0);
    assert.equal(client.closed?.code, 4503);
  }
});

test("upstream→client: fail-closed CBF barrier violation (h < 0) sends torus.cbf.refused and closes 4503", () => {
  const h = loadProxy();
  const { client, upstream } = h.connect();
  const hostile = JSON.stringify({ type: "response.audio.delta", torus: { cbf_h: -0.05 }, delta: "QUJD" });
  upstream.fire("message", Buffer.from(hostile), false);
  assert.ok(!client.sent.includes(hostile), "negative CBF upstream frame must never be forwarded");
  assert.ok(client.sent.some((s) => s.includes('"torus.cbf.refused"')));
  assert.equal(client.closed?.code, 4503);
  assert.equal(h.logs.warn[0], "[reject] s-1 upstream cbf barrier violation (4503, TORUS_CBF_H)");
});

test("upstream→client: valid Torus duplex event passes through verbatim and updates receipt/cbfH", () => {
  const h = loadProxy();
  const { client, upstream } = h.connect();
  const frame = JSON.stringify({
    type: "response.audio.delta",
    protocol: "torus.llm-duplex/1",
    torus: { cbf_h: 0.88, receipt: "a".repeat(64) },
    delta: "QUJD",
  });
  upstream.fire("message", Buffer.from(frame), false);
  assert.deepEqual(client.sent, [frame]);
  assert.equal(client.closed, null);
  const row = h.request({ url: "/stats" }).json.active[0];
  assert.equal(row.cbfH, 0.88);
  assert.equal(row.receipt, "a".repeat(64));
});

// ---------------------------------------------------------------- admission census & virtual-clock rate throttle

test("admission doors emit pinned [reject] census lines for 4400, 4003, and 4029", () => {
  const OK_ORIGIN = "https://awktavian.github.io";
  const EVIL_ORIGIN = "https://evil.example";

  const sv44 = loadProxy();
  const sv44c = sv44.connect({ url: "/?project=robo-skip" }).client;
  assert.equal(sv44c.closed?.code, 4400);
  assert.equal(sv44.logs.warn[0], `[reject] 203.0.113.7 (${OK_ORIGIN}) omitted required query param(s): colony`);

  const sv3 = loadProxy("realtime-proxy/server.js", { env: { ALLOWED_ORIGINS: OK_ORIGIN } });
  const sv3c = sv3.connect({ headers: { origin: EVIL_ORIGIN } }).client;
  assert.equal(sv3c.closed?.code, 4003);
  assert.equal(sv3.logs.warn[0], `[reject] 203.0.113.7 (${EVIL_ORIGIN}) origin not allowed (4003, ALLOWED_ORIGINS)`);

  const sv29 = loadProxy("realtime-proxy/server.js", { env: { MAX_SESSIONS: "1" } });
  const sv29a = sv29.connect().client;
  const sv29b = sv29.connect().client;
  assert.equal(sv29a.closed, null);
  assert.equal(sv29b.closed?.code, 4029);
  assert.equal(sv29.logs.warn[0], `[reject] 203.0.113.7 (${OK_ORIGIN}) at capacity 1/1 (4029, MAX_SESSIONS)`);
});

test("rate door prints one throttled census line per virtual-clock refill window (ART-H32 + ART-H33)", () => {
  const RATE_PER_SEC = 10;
  const WINDOW_MS = Math.ceil(1000 / RATE_PER_SEC);
  const BUCKET_MAX = 2;
  const clock = makeVirtualClock();
  const sv = loadProxy("realtime-proxy/server.js", {
    env: { RATE_BUCKET_MAX: String(BUCKET_MAX), RATE_TOKENS_PER_SEC: String(RATE_PER_SEC) },
    clock,
  });
  const { client: svc } = sv.connect();
  const frame = JSON.stringify({ type: "input_audio_buffer.append", audio: "AAAA" });
  const rateAnswers = () => svc.sent.filter((s) => s.includes('"proxy.rate_limited"')).length;

  for (let i = 0; i < 40; i += 1) svc.fire("message", Buffer.from(frame), false);
  assert.equal(rateAnswers(), 40 - BUCKET_MAX);
  assert.equal(sv.logs.warn.length, 1);
  assert.equal(sv.logs.warn[0], `[reject] s-1 rate limited (retry ${WINDOW_MS}ms, RATE_TOKENS_PER_SEC)`);

  clock.advance(WINDOW_MS - 1);
  svc.fire("message", Buffer.from(frame), false);
  assert.equal(sv.logs.warn.length, 1);

  clock.advance(1);
  svc.fire("message", Buffer.from(frame), false);
  svc.fire("message", Buffer.from(frame), false);
  assert.equal(sv.logs.warn.length, 2);

  clock.advance(2 * WINDOW_MS);
  const before = rateAnswers();
  for (let i = 0; i < 10; i += 1) svc.fire("message", Buffer.from(frame), false);
  assert.equal(rateAnswers() - before, 10 - BUCKET_MAX);
  assert.equal(sv.logs.warn.length, 3);
});

test("graceful SIGTERM shutdown closes all sessions with 1001 and prints one-shot Session ended summary", () => {
  const sv = loadProxy();
  const { client } = sv.connect();
  let err = null;
  try {
    sv.signals.SIGTERM();
  } catch (e) {
    err = e;
  }
  assert.match(String(err?.message ?? ""), /process\.exit\(0\)/);
  assert.equal(client.closed?.code, 1001);
  assert.equal(client.closed?.reason, "Server shutting down");
  const ended = sv.logs.log.filter((l) => l.includes("Session ended"));
  assert.equal(ended.length, 1);
  assert.match(ended[0], /^\[s-1\] Session ended — \d+s, \d+↑ \d+↓, torus:torus\.llm-duplex\/1 h=1 steps=0$/);
});

test("standing fences: silent HTTP 403, wall-clock seam (ART-H33), and single-site refusal census (ART-H31/H32)", () => {
  const svSrc = readFileSync(join(PROXY_DIR, "server.js"), "utf8");
  const block = corsRejectBlock(svSrc, "server.js");
  assert.ok(!block.includes("console."), "HTTP 403 probe door must remain silent");

  assert.equal((svSrc.match(/new TokenBucket\(/g) || []).length, 1);
  assert.equal((svSrc.match(/new TokenBucket\(RATE_TOKENS_PER_SEC, RATE_BUCKET_MAX, Date\.now\)/g) || []).length, 1);
  assert.equal((svSrc.match(/Date\.now\(\)/g) || []).length, 4);
  assert.equal((svSrc.match(/setTimeout\(\(\) => process\.exit\(1\), 3000\)/g) || []).length, 1);

  for (const tag of [
    "(4003, ALLOWED_ORIGINS)",
    "(4029, MAX_SESSIONS)",
    "(4403, TORUS_CBF_H)",
    "(4503, TORUS_CBF_H)",
    "rate limited (retry ",
  ]) {
    assert.equal(bandConsoleStatements(svSrc, tag).length, 1, `expected exactly one census site for ${tag}`);
  }

  const guardsSrc = readFileSync(join(PROXY_DIR, "proxy-guards.js"), "utf8");
  assert.match(guardsSrc, /constructor\(tokensPerSec = 10, maxTokens = 30, nowFn = Date\.now\) \{/);
});
