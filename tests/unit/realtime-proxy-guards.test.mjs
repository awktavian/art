/**
 * Pinning tests for realtime-proxy/proxy-guards.js, unified Torus full-duplex
 * config/headers/CBF barrier enforcement, and Dockerfile module completeness.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_TORUS_DUPLEX_URL,
  TORUS_DUPLEX_CONTROL_PATH,
  TORUS_DUPLEX_PROTOCOL,
  TORUS_GENESIS_RECEIPT,
  TORUS_SLOTS_HEADER,
  TokenBucket,
  buildTorusDuplexHeaders,
  evaluateCbfBarrier,
  evaluateHttpCors,
  evaluateRelayFrame,
  isExternalModelHost,
  isWsOriginAllowed,
  parseAllowedOrigins,
  parseProxyConfig,
  parseRequestUrl,
  parseTorusDuplexUrl,
} from "../../realtime-proxy/proxy-guards.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROXY_DIR = join(REPO, "realtime-proxy");

test("parseProxyConfig defaults cleanly to unified Torus full-duplex interface and rejects bad bounds", () => {
  const good = parseProxyConfig({});
  assert.equal(good.ok, true);
  assert.equal(good.config.torusDuplexUrl, DEFAULT_TORUS_DUPLEX_URL);
  assert.equal(good.config.torusProtocol, TORUS_DUPLEX_PROTOCOL);
  assert.equal(good.config.port, 8766);
  assert.equal(good.config.maxSessions, 5);
  assert.equal(good.config.rateTokensPerSec, 10);
  assert.equal(good.config.rateBucketMax, 30);
  assert.equal(good.config.maxClientFrameBytes, 262144);
  assert.equal(good.config.maxUpstreamFrameBytes, 1048576);
  assert.equal(good.config.allowedOrigins, null);

  for (const [key, badValue] of [
    ["MAX_SESSIONS", "NaN"],
    ["MAX_SESSIONS", "0"],
    ["RATE_TOKENS_PER_SEC", "0"],
    ["RATE_BUCKET_MAX", "-1"],
    ["PROXY_PORT", "0"],
    ["PROXY_PORT", "70000"],
    ["PROXY_PORT", "abc"],
    ["TORUS_DUPLEX_PROTOCOL", "openai.realtime/1"],
    ["TORUS_DUPLEX_URL", "https://127.0.0.1:8791/v1/realtime"],
    ["TORUS_DUPLEX_URL", "wss://api.openai.com/v1/realtime"],
    ["TORUS_DUPLEX_URL", "wss://api.anthropic.com/v1/messages"],
    ["TORUS_DUPLEX_URL", "wss://openrouter.ai/api/v1"],
  ]) {
    const res = parseProxyConfig({ [key]: badValue });
    assert.equal(res.ok, false, `${key}=${badValue} must fail validation`);
    assert.ok(
      res.missing.some((entry) => entry.startsWith(key)),
      `expected ${key} in missing list, got: ${res.missing.join("; ")}`,
    );
  }
});

test("parseProxyConfig normalizes TORUS_DUPLEX_URL and strips empty ALLOWED_ORIGINS entries", () => {
  const res = parseProxyConfig({
    TORUS_DUPLEX_URL: "wss://torus.kagami.internal:8791/v1/realtime",
    ALLOWED_ORIGINS: " https://awktavian.github.io , , https://localhost:4173 , ",
  });
  assert.equal(res.ok, true);
  assert.equal(res.config.torusDuplexUrl, "wss://torus.kagami.internal:8791/v1/realtime");
  assert.deepEqual(res.config.allowedOrigins, [
    "https://awktavian.github.io",
    "https://localhost:4173",
  ]);
  assert.equal(parseAllowedOrigins(" , , "), null);
});

test("parseTorusDuplexUrl and isExternalModelHost reject external model provider endpoints fail-closed", () => {
  for (const externalUrl of [
    "wss://api.openai.com/v1/realtime",
    "wss://realtime.openai.com/v1/realtime",
    "wss://api.anthropic.com/v1/messages",
    "wss://api.openrouter.ai/v1/realtime",
    "wss://generativelanguage.googleapis.com/v1/realtime",
    "wss://api.groq.com/openai/v1/realtime",
    "wss://api.cohere.ai/v1",
    "wss://api.mistral.ai/v1",
    "wss://api.perplexity.ai/v1",
    "wss://api.x.ai/v1",
  ]) {
    const parsed = parseTorusDuplexUrl(externalUrl);
    assert.equal(parsed.ok, false, `external model URL ${externalUrl} must be refused`);
    assert.match(parsed.error, /external model host/i);
    assert.equal(isExternalModelHost(new URL(externalUrl).hostname), true);
  }

  for (const localUrl of [
    "ws://127.0.0.1:8791/v1/realtime",
    "ws://localhost:8791/v1/realtime",
    "wss://torus.awkronos.internal/v1/realtime",
  ]) {
    const parsed = parseTorusDuplexUrl(localUrl);
    assert.equal(parsed.ok, true, `Torus URL ${localUrl} must be allowed`);
  }
});

test("buildTorusDuplexHeaders emits canonical X-Z8-Torus-* headers and refuses h < 0 fail-closed", () => {
  const headers = buildTorusDuplexHeaders({
    sessionId: "s-42",
    stepSeq: 3,
    cbfH: 0.75,
    modality: "audio+text",
  });
  assert.equal(headers["X-Z8-Torus-Protocol"], TORUS_DUPLEX_PROTOCOL);
  assert.equal(headers["X-Z8-Torus-Session-Id"], "s-42");
  assert.equal(headers["X-Z8-Torus-Step-Seq"], "3");
  assert.equal(headers["X-Z8-Torus-Receipt"], TORUS_GENESIS_RECEIPT);
  assert.equal(headers["X-Z8-Torus-Prev-Receipt"], TORUS_GENESIS_RECEIPT);
  assert.equal(headers["X-Z8-Torus-Cbf-H"], "0.75");
  assert.equal(headers["X-Z8-Torus-Slots"], TORUS_SLOTS_HEADER);
  assert.equal(headers["X-Z8-Torus-Damping"], "1");
  assert.equal(headers["X-Z8-Torus-Shadow-Only"], "false");
  assert.equal(headers["X-Z8-Torus-Hodge-Weld"], "true");
  assert.equal(headers["X-Z8-Torus-Modality"], "audio+text");

  assert.throws(() => buildTorusDuplexHeaders({ sessionId: "s-1", cbfH: -0.001 }), RangeError);
  assert.throws(() => buildTorusDuplexHeaders({ sessionId: "s-1", cbfH: Number.NaN }), RangeError);
  assert.throws(() => buildTorusDuplexHeaders({ sessionId: "s-1", cbfH: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => buildTorusDuplexHeaders({ sessionId: "" }), RangeError);
});

test("evaluateCbfBarrier and evaluateRelayFrame enforce fail-closed CBF h >= 0 and Torus protocol", () => {
  assert.deepEqual(evaluateCbfBarrier({ type: "response.audio.delta" }), { ok: true, h: null });
  assert.deepEqual(evaluateCbfBarrier({ type: "torus.step", cbf_h: 0 }), { ok: true, h: 0 });
  assert.deepEqual(evaluateCbfBarrier({ type: "torus.step", torus: { cbf_h: 0.96 } }), { ok: true, h: 0.96 });

  for (const hostile of [
    { type: "torus.step", cbf_h: -0.01 },
    { type: "torus.step", h: -1 },
    { type: "torus.step", barrier_h: -0.5 },
    { type: "torus.step", torus: { cbf_h: -0.1 } },
    { type: "torus.step", torus: { h: "nan" } },
    { type: "torus.step", cbf: { h: -0.2 } },
    { type: "torus.step", cbf_ok: false },
    { type: "torus.cbf.refused", h: -0.2 },
  ]) {
    assert.equal(evaluateCbfBarrier(hostile).ok, false, `must refuse ${JSON.stringify(hostile)}`);
    const res = evaluateRelayFrame(JSON.stringify(hostile), { maxBytes: 4096 });
    assert.equal(res.adopt, false);
    assert.equal(res.violation, "cbf-barrier");
  }

  // Foreign protocol tag fails closed while canonical torus.llm-duplex/1 passes.
  assert.equal(
    evaluateRelayFrame(JSON.stringify({ type: "session.update", protocol: "openai.realtime/1" }), { maxBytes: 4096 }).violation,
    "protocol-mismatch",
  );
  const ok = evaluateRelayFrame(
    JSON.stringify({ type: "session.update", protocol: TORUS_DUPLEX_PROTOCOL, torus: { cbf_h: 1.0 } }),
    { maxBytes: 4096 },
  );
  assert.equal(ok.adopt, true);
  assert.equal(ok.cbfH, 1.0);
  assert.equal(TORUS_DUPLEX_CONTROL_PATH, "/app/v1/torus/duplex");
});

test("evaluateHttpCors allows Origin-less health probes while blocking disallowed cross-origin callers", () => {
  const allowed = ["https://awktavian.github.io"];

  const probe = evaluateHttpCors(undefined, allowed);
  assert.deepEqual(probe, {
    allowed: true,
    allowOriginHeader: null,
    varyOrigin: true,
  });

  assert.deepEqual(evaluateHttpCors("https://awktavian.github.io", allowed), {
    allowed: true,
    allowOriginHeader: "https://awktavian.github.io",
    varyOrigin: true,
  });

  assert.equal(evaluateHttpCors("https://evil.example", allowed).allowed, false);

  assert.equal(isWsOriginAllowed(null, allowed), false);
  assert.equal(isWsOriginAllowed("", allowed), false);
  assert.equal(isWsOriginAllowed("https://awktavian.github.io", allowed), true);
  assert.equal(isWsOriginAllowed(null, null), true);
});

test("parseRequestUrl handles missing Host safely and rejects non-path targets", () => {
  const u = parseRequestUrl("/?project=robo-skip&colony=forge");
  assert.ok(u);
  assert.equal(u.searchParams.get("project"), "robo-skip");
  assert.equal(u.searchParams.get("colony"), "forge");

  for (const bad of [null, undefined, "", "http://evil.example/health", "//evil.example/x"]) {
    assert.equal(parseRequestUrl(bad), null, `expected null for ${String(bad)}`);
  }
});

test("TokenBucket enforces positive parameters and handles backwards clock skew", () => {
  assert.throws(() => new TokenBucket(0, 10), RangeError);
  assert.throws(() => new TokenBucket(Number.NaN, 10), RangeError);
  assert.throws(() => new TokenBucket(10, -5), RangeError);

  let now = 1_000;
  const bucket = new TokenBucket(10, 2, () => now);
  assert.equal(bucket.consume(), true);
  assert.equal(bucket.consume(), true);
  assert.equal(bucket.consume(), false);

  now = 500;
  assert.equal(bucket.consume(), false);
  assert.ok(bucket.tokens >= 0);

  now = 600;
  assert.equal(bucket.consume(), true);
});

test("realtime-proxy Dockerfile copies every local JS module imported by server.js and omits deleted external proxies", () => {
  assert.equal(existsSync(join(PROXY_DIR, "claude-proxy.js")), false, "claude-proxy.js must remain deleted");
  assert.equal(existsSync(join(PROXY_DIR, "cost-meter.js")), false, "cost-meter.js must remain deleted");

  const dockerfile = readFileSync(join(PROXY_DIR, "Dockerfile"), "utf8");
  const copied = new Set();
  for (const line of dockerfile.split("\n")) {
    const m = line.trim().match(/^COPY\s+(.+?)\s+(?:\.\/|\.)\s*$/i);
    if (!m) continue;
    for (const token of m[1].trim().split(/\s+/)) copied.add(token);
  }

  const required = new Set(["server.js"]);
  const queue = [...required];
  while (queue.length > 0) {
    const file = queue.pop();
    const abs = join(PROXY_DIR, file);
    assert.ok(existsSync(abs), `missing realtime-proxy module: ${file}`);
    const src = readFileSync(abs, "utf8");
    for (const m of src.matchAll(/\bfrom\s+['"]\.\/([^'"]+\.js)['"]/g)) {
      if (!required.has(m[1])) {
        required.add(m[1]);
        queue.push(m[1]);
      }
    }
  }

  for (const mod of required) {
    assert.ok(
      copied.has(mod),
      `realtime-proxy/Dockerfile omits ${mod} (container startup would fail with ERR_MODULE_NOT_FOUND)`,
    );
  }
});
