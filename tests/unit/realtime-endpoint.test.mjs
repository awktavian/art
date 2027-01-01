/**
 * lib/realtime-endpoint.js — the single unified Torus full-duplex endpoint authority.
 *
 * The property under test is that there is NO silent default and NO external
 * model endpoint: both voice and director resolve to the unified Torus duplex
 * interface (`ws://<localHost>:8791/v1/realtime` + `/app/v1/torus/duplex`),
 * external model hosts are rejected fail-closed, and a service with no endpoint
 * for the current origin throws a named error.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadBrowserLib, loadBrowserLibs } from "./load-browser-lib.mjs";

function caught(fn) {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return assert.fail("expected a throw, got a value — a silent default is exactly the bug under test");
}

function fresh() {
  return loadBrowserLib("lib/realtime-endpoint.js");
}

test("voice resolves to the unified local Torus full-duplex interface on localhost", () => {
  const { resolveRealtimeEndpoint, TORUS_DUPLEX_PROTOCOL } = fresh();
  assert.equal(TORUS_DUPLEX_PROTOCOL, "torus.llm-duplex/1");
  const url = resolveRealtimeEndpoint("voice", {
    hostname: "localhost",
    params: { project: "clue", colony: "kagami" },
  });
  assert.equal(url, "ws://localhost:8791/v1/realtime?project=clue&colony=kagami");
});

test("voice resolves to the deployed Torus relay on a published origin", () => {
  const { resolveRealtimeEndpoint } = fresh();
  const url = resolveRealtimeEndpoint("voice", {
    hostname: "awktavian.github.io",
    params: { project: "steamboat-willie" },
  });
  assert.equal(url, "wss://kagami-realtime-proxy.fly.dev/v1/realtime?project=steamboat-willie");
});

test("director resolves to the unified local Torus interface and throws a NAMED error when published", () => {
  const { resolveRealtimeEndpoint, RealtimeEndpointUnavailable } = fresh();
  assert.equal(
    resolveRealtimeEndpoint("director", { hostname: "127.0.0.1" }),
    "ws://127.0.0.1:8791/v1/realtime",
  );
  const err = caught(() => resolveRealtimeEndpoint("director", { hostname: "awktavian.github.io" }));
  assert.ok(err instanceof RealtimeEndpointUnavailable);
  assert.match(err.message, /"director"/);
  assert.match(err.message, /awktavian\.github\.io/);
  assert.match(err.message, /torus\.llm-duplex\/1/);
  assert.match(err.message, /KAGAMI_REALTIME_ENDPOINTS/);
  assert.doesNotMatch(err.message, /claude-proxy/i);
  assert.equal(err.service, "director");
});

test("resolveTorusDuplexControlEndpoint resolves the canonical /app/v1/torus/duplex HTTP control URL", () => {
  const { resolveTorusDuplexControlEndpoint } = fresh();
  assert.equal(
    resolveTorusDuplexControlEndpoint({ hostname: "127.0.0.1" }),
    "http://127.0.0.1:8791/app/v1/torus/duplex",
  );
  assert.equal(
    resolveTorusDuplexControlEndpoint({ hostname: "awktavian.github.io" }),
    "https://kagami-realtime-proxy.fly.dev/app/v1/torus/duplex",
  );
});

test("an unknown service is a RangeError, never a guessed URL", () => {
  const { resolveRealtimeEndpoint } = fresh();
  const err = caught(() => resolveRealtimeEndpoint("gpt", { hostname: "localhost" }));
  assert.equal(err.name, "RangeError");
  assert.match(err.message, /known services: voice, director/);
});

test("window.KAGAMI_REALTIME_ENDPOINTS overrides both branches and supports shared torus key", () => {
  const w = fresh();
  w.KAGAMI_REALTIME_ENDPOINTS = { director: "wss://torus.example/v1/realtime" };
  assert.equal(
    w.resolveRealtimeEndpoint("director", { hostname: "awktavian.github.io", params: { project: "x" } }),
    "wss://torus.example/v1/realtime?project=x",
  );

  const w2 = fresh();
  w2.KAGAMI_REALTIME_ENDPOINTS = { torus: "wss://unified-torus.example/v1/realtime" };
  assert.equal(
    w2.resolveRealtimeEndpoint("voice", { hostname: "awktavian.github.io", params: { project: "clue" } }),
    "wss://unified-torus.example/v1/realtime?project=clue",
  );
  assert.equal(
    w2.resolveRealtimeEndpoint("director", { hostname: "awktavian.github.io" }),
    "wss://unified-torus.example/v1/realtime",
  );
});

test("empty query params are dropped rather than sent as empty strings", () => {
  const { resolveRealtimeEndpoint } = fresh();
  assert.equal(
    resolveRealtimeEndpoint("voice", {
      hostname: "localhost",
      params: { project: "clue", colony: undefined, extra: "" },
    }),
    "ws://localhost:8791/v1/realtime?project=clue",
  );
});

test("describeRealtimeEndpoint never throws — it returns the reason as text", () => {
  const { describeRealtimeEndpoint } = fresh();
  const text = describeRealtimeEndpoint("director", { hostname: "awktavian.github.io" });
  assert.match(text, /realtime endpoint unavailable/);
});

test("IPv6 loopback ::1 is bracketed in the resolved unified Torus ws:// URL", () => {
  const { resolveRealtimeEndpoint } = fresh();
  assert.equal(
    resolveRealtimeEndpoint("voice", { hostname: "::1", params: { project: "clue", colony: "kagami" } }),
    "ws://[::1]:8791/v1/realtime?project=clue&colony=kagami",
  );
  assert.equal(
    resolveRealtimeEndpoint("director", { hostname: "[::1]" }),
    "ws://[::1]:8791/v1/realtime",
  );
});

test("non-WebSocket override protocols, non-string overrides, and external model hosts are rejected fail-closed", () => {
  const { resolveRealtimeEndpoint } = fresh();
  for (const bad of ["https://proxy.example", "http://localhost:8791", "javascript:alert(1)"]) {
    const err = caught(() => resolveRealtimeEndpoint("voice", { override: bad }));
    assert.equal(err.name, "TypeError");
    assert.match(err.message, /must use ws:\/\/ or wss:\/\//);
  }
  for (const external of [
    "wss://api.openai.com/v1/realtime",
    "wss://api.anthropic.com/v1/messages",
    "wss://openrouter.ai/api/v1",
    "wss://generativelanguage.googleapis.com/v1",
  ]) {
    const err = caught(() => resolveRealtimeEndpoint("voice", { override: external }));
    assert.equal(err.name, "TypeError");
    assert.match(err.message, /external model host/i);
  }
  const typeErr = caught(() => resolveRealtimeEndpoint("voice", { override: 8791 }));
  assert.equal(typeErr.name, "TypeError");
  assert.equal(
    resolveRealtimeEndpoint("voice", { hostname: "localhost", override: "   " }),
    "ws://localhost:8791/v1/realtime",
  );
  assert.equal(
    resolveRealtimeEndpoint("voice", null),
    "ws://localhost:8791/v1/realtime",
  );
});

test("classic script clients coexist with the endpoint authority", () => {
  for (const clients of [
    ["lib/realtime-voice.js", "lib/scene-director.js"],
    ["lib/scene-director.js", "lib/realtime-voice.js"],
  ]) {
    const w = loadBrowserLibs(["lib/realtime-endpoint.js", ...clients]);
    assert.equal(w.TORUS_DUPLEX_PROTOCOL, "torus.llm-duplex/1");
    assert.equal(typeof w.RealtimeVoice, "function");
    assert.equal(typeof w.SceneDirector, "function");
    const url = w.resolveRealtimeEndpoint("voice", { hostname: "localhost" });
    assert.equal(url, "ws://localhost:8791/v1/realtime");
    assert.ok(new w.RealtimeVoice({ proxyUrl: url, voice: "echo" }));
    assert.ok(new w.SceneDirector({ proxyUrl: url }));
    for (const Client of [w.RealtimeVoice, w.SceneDirector]) {
      assert.throws(
        () => new Client({ proxyUrl: "wss://api.openai.com/v1/realtime", voice: "echo" }),
        /direct external model endpoints are forbidden/,
      );
    }
  }
});
