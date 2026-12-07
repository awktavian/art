/**
 * Pinning tests for realtime-proxy/proxy-guards.js, server.js, claude-proxy.js,
 * and Dockerfile module completeness.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  TokenBucket,
  buildSceneTickUserContent,
  createDirectorSession,
  evaluateHttpCors,
  isWsOriginAllowed,
  parseAllowedOrigins,
  parseClaudeProxyConfig,
  parseProxyConfig,
  parseRequestUrl,
} from "../../realtime-proxy/proxy-guards.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROXY_DIR = join(REPO, "realtime-proxy");

const BASE_ENV = Object.freeze({
  OPENAI_API_KEY: "sk-test-key",
  REALTIME_MODEL: "gpt-realtime",
  REALTIME_PRICE_TEXT_IN_PER_MTOK: "4",
  REALTIME_PRICE_TEXT_OUT_PER_MTOK: "24",
  REALTIME_PRICE_AUDIO_IN_PER_MTOK: "32",
  REALTIME_PRICE_AUDIO_OUT_PER_MTOK: "64",
});

test("parseProxyConfig rejects non-positive or non-integer caps and rates so NaN cannot disable limits", () => {
  const good = parseProxyConfig(BASE_ENV);
  assert.equal(good.ok, true);
  assert.equal(good.config.sessionCostCap, 200);
  assert.equal(good.config.maxSessions, 5);
  assert.equal(good.config.rateTokensPerSec, 10);
  assert.equal(good.config.rateBucketMax, 30);

  for (const [key, badValue] of [
    ["SESSION_COST_CAP", "invalid"],
    ["SESSION_COST_CAP", "0"],
    ["SESSION_COST_CAP", "-10"],
    ["SESSION_COST_CAP", "12.5"],
    ["MAX_SESSIONS", "NaN"],
    ["MAX_SESSIONS", "0"],
    ["RATE_TOKENS_PER_SEC", "0"],
    ["RATE_BUCKET_MAX", "-1"],
    ["PROXY_PORT", "0"],
    ["PROXY_PORT", "70000"],
    ["PROXY_PORT", "abc"],
  ]) {
    const res = parseProxyConfig({ ...BASE_ENV, [key]: badValue });
    assert.equal(res.ok, false, `${key}=${badValue} must fail validation`);
    assert.ok(
      res.missing.some((entry) => entry.startsWith(key)),
      `expected ${key} in missing list, got: ${res.missing.join("; ")}`,
    );
  }
});

test("parseProxyConfig URL-encodes REALTIME_MODEL and strips empty ALLOWED_ORIGINS entries", () => {
  const res = parseProxyConfig({
    ...BASE_ENV,
    REALTIME_MODEL: "gpt-realtime&foo=bar#baz",
    ALLOWED_ORIGINS: " https://awktavian.github.io , , https://localhost:4173 , ",
  });
  assert.equal(res.ok, true);
  assert.equal(
    res.config.openAiRealtimeUrl,
    "wss://api.openai.com/v1/realtime?model=gpt-realtime%26foo%3Dbar%23baz",
  );
  assert.deepEqual(res.config.allowedOrigins, [
    "https://awktavian.github.io",
    "https://localhost:4173",
  ]);
  assert.equal(parseAllowedOrigins(" , , "), null);
});

test("evaluateHttpCors allows Origin-less health probes while blocking disallowed cross-origin callers", () => {
  const allowed = ["https://awktavian.github.io"];

  // Non-browser probe (Fly.io health check / curl): no Origin header.
  const probe = evaluateHttpCors(undefined, allowed);
  assert.deepEqual(probe, {
    allowed: true,
    allowOriginHeader: null,
    varyOrigin: true,
  });

  // Allowed browser cross-origin request.
  assert.deepEqual(evaluateHttpCors("https://awktavian.github.io", allowed), {
    allowed: true,
    allowOriginHeader: "https://awktavian.github.io",
    varyOrigin: true,
  });

  // Disallowed browser cross-origin request -> 403.
  assert.equal(evaluateHttpCors("https://evil.example", allowed).allowed, false);

  // WebSocket upgrade still requires an explicit matching Origin when allowlist is set.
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

  // Backwards clock jump must not drive tokens negative.
  now = 500;
  assert.equal(bucket.consume(), false);
  assert.ok(bucket.tokens >= 0);

  now = 600; // +100ms at 10 tok/s => 1 token
  assert.equal(bucket.consume(), true);
});

test("parseClaudeProxyConfig validates required env and port bounds", () => {
  assert.equal(parseClaudeProxyConfig({}).ok, false);
  assert.equal(
    parseClaudeProxyConfig({
      ANTHROPIC_API_KEY: "sk-ant-test",
      CLAUDE_DIRECTOR_MODEL: "claude-opus-5-5",
      CLAUDE_PROXY_PORT: "not-a-port",
    }).ok,
    false,
  );
  const valid = parseClaudeProxyConfig({
    ANTHROPIC_API_KEY: "sk-ant-test",
    CLAUDE_DIRECTOR_MODEL: "claude-opus-5-5",
    // ART-H25: the director's prices join the required set — the same
    // no-default env-price pattern as the OpenAI relay above.
    CLAUDE_PRICE_TEXT_IN_PER_MTOK: "3",
    CLAUDE_PRICE_TEXT_OUT_PER_MTOK: "15",
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.config.port, 8767);

  const noPrices = parseClaudeProxyConfig({
    ANTHROPIC_API_KEY: "sk-ant-test",
    CLAUDE_DIRECTOR_MODEL: "claude-opus-5-5",
  });
  assert.equal(noPrices.ok, false, "claude-proxy must not boot on an unmetered cap");
  assert.ok(
    noPrices.missing.some((e) => e.startsWith("CLAUDE_PRICE_TEXT_IN_PER_MTOK")) &&
      noPrices.missing.some((e) => e.startsWith("CLAUDE_PRICE_TEXT_OUT_PER_MTOK")),
    "missing director prices must name themselves, like REALTIME_PRICE_*",
  );
});

test("createDirectorSession preserves strict user/assistant alternation across API errors, bad JSON, and history eviction", async () => {
  const sent = [];
  const seenMessages = [];
  let callCount = 0;

  const session = createDirectorSession({
    maxExchanges: 2,
    send: (msg) => sent.push(msg),
    streamTurn: async ({ messages }) => {
      seenMessages.push(messages.map((m) => m.role));
      callCount += 1;
      if (callCount === 2) {
        throw new Error("overloaded_error");
      }
      if (callCount === 3) {
        return "not valid json";
      }
      return JSON.stringify({
        scene_beat: `beat-${callCount}`,
        actions: [{ character: "willie", action: "whistle", emotion: "happy", dialogue: null }],
        audio_cues: ["whistle"],
      });
    },
  });

  // Tick 1 succeeds -> 1 exchange in history.
  await session.enqueueTick({ tick_number: 1, elapsed_ms: 1000, scene_state: { characters: {} } });
  // Tick 2 throws API error -> history must NOT keep an unpaired user message.
  await session.enqueueTick({ tick_number: 2, elapsed_ms: 2000 });
  // Tick 3 returns invalid JSON -> history must still stay clean.
  await session.enqueueTick({ tick_number: 3, elapsed_ms: Number.NaN, scene_state: null });
  // Ticks 4 and 5 succeed -> maxExchanges=2 trims oldest pair cleanly without shifting assistant to index 0.
  await session.enqueueTick({ tick_number: 4, elapsed_ms: 4000, scene_state: {} });
  await session.enqueueTick({ tick_number: 5, elapsed_ms: 5000, scene_state: {} });

  for (const roles of seenMessages) {
    assert.equal(roles[0], "user", `first message role must always be user, got ${roles.join(",")}`);
    assert.equal(roles.at(-1), "user", `last message role must always be user, got ${roles.join(",")}`);
    for (let i = 1; i < roles.length; i += 1) {
      assert.notEqual(roles[i], roles[i - 1], `roles failed to alternate: ${roles.join(",")}`);
    }
  }

  const snap = session.getHistorySnapshot();
  assert.equal(snap.length, 4);
  assert.deepEqual(
    snap.map((m) => m.role),
    ["user", "assistant", "user", "assistant"],
  );
  assert.ok(sent.some((m) => m.type === "error" && m.message === "overloaded_error"));
  assert.ok(sent.some((m) => m.type === "error" && m.message === "Invalid JSON from AI"));
  assert.equal(sent.filter((m) => m.type === "beat_complete").length, 3);
});

test("createDirectorSession serializes concurrent ticks and aborts active stream on disconnect", async () => {
  const order = [];
  let aborted = 0;
  let releaseFirst;
  const firstGate = new Promise((resolveGate) => {
    releaseFirst = resolveGate;
  });

  const session = createDirectorSession({
    send: (msg) => order.push(`send:${msg.type}`),
    streamTurn: async ({ messages, registerStream }) => {
      const n = JSON.parse(messages.at(-1).content).tick;
      order.push(`start:${n}`);
      registerStream({
        abort() {
          aborted += 1;
        },
      });
      if (n === 1) await firstGate;
      order.push(`finish:${n}`);
      return JSON.stringify({ scene_beat: `b${n}`, actions: [] });
    },
  });

  const p1 = session.enqueueTick({ tick_number: 1 });
  const p2 = session.enqueueTick({ tick_number: 2 });

  // Tick 2 must not start before tick 1 finishes.
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(order, ["start:1"]);

  session.close();
  assert.equal(aborted, 1, "closing the session must abort the in-flight stream");

  releaseFirst();
  await Promise.all([p1, p2]);
  // After close(), neither tick 1's send nor tick 2's API call should run.
  assert.ok(!order.includes("start:2"), "queued tick must not fire after client disconnect");
  assert.ok(!order.some((x) => x.startsWith("send:")), "no frames may be sent after close()");

  // Missing scene_state serializes safely without throwing.
  const payload = JSON.parse(buildSceneTickUserContent({ tick_number: 7 }));
  assert.equal(payload.tick, 7);
  assert.equal(payload.elapsed_seconds, 0);
  assert.deepEqual(payload.recent_events, []);
});

test("realtime-proxy Dockerfile copies every local JS module imported by server.js and claude-proxy.js", () => {
  const dockerfile = readFileSync(join(PROXY_DIR, "Dockerfile"), "utf8");
  const copied = new Set();
  for (const line of dockerfile.split("\n")) {
    const m = line.trim().match(/^COPY\s+(.+?)\s+(?:\.\/|\.)\s*$/i);
    if (!m) continue;
    for (const token of m[1].trim().split(/\s+/)) copied.add(token);
  }

  const required = new Set(["server.js", "claude-proxy.js"]);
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
