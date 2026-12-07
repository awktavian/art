/**
 * Pure configuration, CORS/upgrade, rate-limit, frame-door, and session-history
 * guards for realtime-proxy/server.js and realtime-proxy/claude-proxy.js.
 *
 * Kept free of external npm imports so the root `npm run test:unit` suite
 * exercises these invariants offline without installing Docker-only proxy deps,
 * matching realtime-proxy/cost-meter.js.
 */

export const PRICE_ENV = Object.freeze({
  textIn: 'REALTIME_PRICE_TEXT_IN_PER_MTOK',
  textOut: 'REALTIME_PRICE_TEXT_OUT_PER_MTOK',
  audioIn: 'REALTIME_PRICE_AUDIO_IN_PER_MTOK',
  audioOut: 'REALTIME_PRICE_AUDIO_OUT_PER_MTOK',
});

export function parsePositiveIntEnv(env, name, fallback, { max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env?.[name];
  if (raw === undefined || raw === '') return { ok: true, value: fallback };
  const trimmed = String(raw).trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return {
      ok: false,
      error: `${name} (must be a positive integer, got ${JSON.stringify(raw)})`,
    };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    return {
      ok: false,
      error: `${name} (must be an integer in 1..${max}, got ${JSON.stringify(raw)})`,
    };
  }
  return { ok: true, value };
}

export function parseAllowedOrigins(raw) {
  if (typeof raw !== 'string') return null;
  const origins = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return origins.length > 0 ? origins : null;
}

export function parseProxyConfig(env = process.env) {
  const missing = [];
  const apiKey = typeof env?.OPENAI_API_KEY === 'string' ? env.OPENAI_API_KEY.trim() : '';
  const model = typeof env?.REALTIME_MODEL === 'string' ? env.REALTIME_MODEL.trim() : '';

  if (!apiKey) missing.push('OPENAI_API_KEY (the upstream credential)');
  if (!model) {
    missing.push(
      'REALTIME_MODEL (the exact OpenAI Realtime model id; no default — a stale ' +
        'built-in name silently pins every session to a retired model)'
    );
  }

  const prices = {};
  for (const [key, envName] of Object.entries(PRICE_ENV)) {
    const raw = env?.[envName];
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    const value = Number(trimmed);
    if (raw === undefined || trimmed === '' || !Number.isFinite(value) || value < 0) {
      missing.push(`${envName} (USD per 1M tokens for ${model || 'REALTIME_MODEL'})`);
      continue;
    }
    prices[key] = value;
  }

  const port = parsePositiveIntEnv(env, 'PROXY_PORT', 8766, { max: 65535 });
  const maxSessions = parsePositiveIntEnv(env, 'MAX_SESSIONS', 5);
  const sessionCostCap = parsePositiveIntEnv(env, 'SESSION_COST_CAP', 200);
  const rateTokensPerSec = parsePositiveIntEnv(env, 'RATE_TOKENS_PER_SEC', 10);
  const rateBucketMax = parsePositiveIntEnv(env, 'RATE_BUCKET_MAX', 30);
  // ART-H23 per-frame ceilings. The token bucket counts frames, not bytes, and
  // the ws library buffers a whole frame before any handler sees it, so without
  // these the default 100 MiB/frame applies — several times the RAM of the
  // 256 MB fly machine this runs on. Client default = the size lib/realtime-voice.js
  // itself pins for one legitimate audio delta (AUDIO_DELTA_MAX = 262144).
  const maxClientFrameBytes = parsePositiveIntEnv(env, 'MAX_CLIENT_FRAME_BYTES', 262144, { max: 8388608 });
  const maxUpstreamFrameBytes = parsePositiveIntEnv(env, 'MAX_UPSTREAM_FRAME_BYTES', 1048576, { max: 16777216 });

  for (const check of [port, maxSessions, sessionCostCap, rateTokensPerSec, rateBucketMax, maxClientFrameBytes, maxUpstreamFrameBytes]) {
    if (!check.ok) missing.push(check.error);
  }

  if (missing.length > 0) {
    return { ok: false, missing, config: null };
  }

  return {
    ok: true,
    missing: [],
    config: {
      port: port.value,
      openAiApiKey: apiKey,
      maxSessions: maxSessions.value,
      sessionCostCap: sessionCostCap.value,
      rateTokensPerSec: rateTokensPerSec.value,
      rateBucketMax: rateBucketMax.value,
      maxClientFrameBytes: maxClientFrameBytes.value,
      maxUpstreamFrameBytes: maxUpstreamFrameBytes.value,
      allowedOrigins: parseAllowedOrigins(env?.ALLOWED_ORIGINS),
      realtimeModel: model,
      openAiRealtimeUrl: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`,
      prices,
    },
  };
}

export function parseClaudeProxyConfig(env = process.env) {
  const missing = [];
  const apiKey = typeof env?.ANTHROPIC_API_KEY === 'string' ? env.ANTHROPIC_API_KEY.trim() : '';
  const model = typeof env?.CLAUDE_DIRECTOR_MODEL === 'string' ? env.CLAUDE_DIRECTOR_MODEL.trim() : '';
  const port = parsePositiveIntEnv(env, 'CLAUDE_PROXY_PORT', 8767, { max: 65535 });
  const maxFrameBytes = parsePositiveIntEnv(env, 'MAX_FRAME_BYTES', 262144, { max: 8388608 });
  // ART-H24 admission trio, on the same env budget as server.js: MAX_SESSIONS,
  // RATE_TOKENS_PER_SEC, RATE_BUCKET_MAX, ALLOWED_ORIGINS. Each proxy caps its
  // own fan-out to its own paid sink; an operator running both shares one knob
  // deliberately. Before this, claude-proxy admitted unlimited director
  // sessions and every scene_tick fanned straight into api.anthropic.com.
  const maxSessions = parsePositiveIntEnv(env, 'MAX_SESSIONS', 5);
  const rateTokensPerSec = parsePositiveIntEnv(env, 'RATE_TOKENS_PER_SEC', 10);
  const rateBucketMax = parsePositiveIntEnv(env, 'RATE_BUCKET_MAX', 30);

  if (!apiKey) missing.push('ANTHROPIC_API_KEY');
  if (!model) {
    missing.push('CLAUDE_DIRECTOR_MODEL (exact Anthropic model id, e.g. from the Anthropic models API)');
  }
  for (const check of [port, maxFrameBytes, maxSessions, rateTokensPerSec, rateBucketMax]) {
    if (!check.ok) missing.push(check.error);
  }

  if (missing.length > 0) {
    return { ok: false, missing, config: null };
  }
  return {
    ok: true,
    missing: [],
    config: {
      port: port.value,
      apiKey,
      model,
      maxFrameBytes: maxFrameBytes.value,
      maxSessions: maxSessions.value,
      rateTokensPerSec: rateTokensPerSec.value,
      rateBucketMax: rateBucketMax.value,
      allowedOrigins: parseAllowedOrigins(env?.ALLOWED_ORIGINS),
    },
  };
}

/**
 * Evaluate HTTP CORS policy without rejecting non-CORS health/stats probes that
 * carry no `Origin` header (e.g. Fly.io health checks, curl, same-origin GET).
 */
export function evaluateHttpCors(reqOrigin, allowedOrigins) {
  const origin = typeof reqOrigin === 'string' ? reqOrigin.trim() : '';
  if (!origin) {
    return {
      allowed: true,
      allowOriginHeader: allowedOrigins ? null : '*',
      varyOrigin: Boolean(allowedOrigins),
    };
  }
  if (allowedOrigins && !allowedOrigins.includes(origin)) {
    return {
      allowed: false,
      allowOriginHeader: null,
      varyOrigin: true,
    };
  }
  return {
    allowed: true,
    allowOriginHeader: origin,
    varyOrigin: Boolean(allowedOrigins),
  };
}

export function isWsOriginAllowed(origin, allowedOrigins) {
  if (!allowedOrigins) return true;
  return typeof origin === 'string' && origin.length > 0 && allowedOrigins.includes(origin);
}

/**
 * Parse a relative HTTP/WebSocket request target independent of `req.headers.host`
 * so a missing or malformed Host header cannot crash the process with TypeError.
 */
export function parseRequestUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/')) return null;
  // Reject scheme-relative `//host/...` targets that `new URL` would treat as a host.
  if (rawUrl.startsWith('//')) return null;
  try {
    return new URL(rawUrl, 'http://localhost');
  } catch {
    return null;
  }
}

/**
 * The per-frame door (ART-H23), applied to every WebSocket message handler in
 * the realtime-proxy family BEFORE the frame reaches any sink — upstream on
 * the operator's API key, the browser client, director history, or the cost
 * meter. Census: before this existed, server.js relayed `data.toString()` of
 * anything a client sent (binary, non-JSON, non-object, up to the ws default
 * 100 MiB transport buffer) and forwarded whatever OpenAI sent back the same
 * unbounded way.
 *
 * Policy, per hostile-frame class:
 *   binary          → reject (the Realtime protocol is JSON text events)
 *   > maxBytes      → reject 'oversize' (bounded read before any parse/alloc)
 *   invalid UTF-8   → reject 'not-utf8'
 *   not JSON object → reject 'not-json' / 'not-object'
 *   missing/insane `type` → reject 'no-type' (every protocol event carries a
 *     short string type; the caller still routes on the value, this is not an
 *     allowlist — a new legitimate event type passes)
 *   flood           → the caller's TokenBucket counts frames; maxBytes closes
 *     the byte dimension the count cap could not see
 *
 * Fails closed on an insane ceiling: an unset or garbage maxBytes rejects
 * rather than adopting. `requireEventObject: false` keeps the transport doors
 * (binary/size/UTF-8) for pass-through legs that must not re-serialize frames.
 */
export function evaluateRelayFrame(data, { isBinary = false, maxBytes, requireEventObject = true } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    return { adopt: false, violation: 'invalid-limit' };
  }
  if (isBinary) {
    return { adopt: false, violation: 'binary' };
  }
  let view;
  if (typeof data === 'string') view = Buffer.from(data, 'utf8');
  else if (data instanceof ArrayBuffer) view = new Uint8Array(data);
  else if (ArrayBuffer.isView(data)) view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  else return { adopt: false, violation: 'unframed' };

  if (view.byteLength > maxBytes) {
    return { adopt: false, violation: 'oversize' };
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(view);
  } catch {
    return { adopt: false, violation: 'not-utf8' };
  }
  if (!requireEventObject) {
    return { adopt: true, text, event: undefined, byteLength: view.byteLength };
  }
  let event;
  try {
    event = JSON.parse(text);
  } catch {
    return { adopt: false, violation: 'not-json' };
  }
  if (!isPlainObject(event)) {
    return { adopt: false, violation: 'not-object' };
  }
  if (typeof event.type !== 'string' || event.type.length === 0 || event.type.length > 128) {
    return { adopt: false, violation: 'no-type' };
  }
  return { adopt: true, text, event, byteLength: view.byteLength };
}

export class TokenBucket {
  constructor(tokensPerSec = 10, maxTokens = 30, nowFn = Date.now) {
    if (!Number.isFinite(tokensPerSec) || tokensPerSec <= 0) {
      throw new RangeError(`TokenBucket: tokensPerSec must be > 0, got ${tokensPerSec}`);
    }
    if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
      throw new RangeError(`TokenBucket: maxTokens must be > 0, got ${maxTokens}`);
    }
    this.tokensPerSec = tokensPerSec;
    this.maxTokens = maxTokens;
    this.tokens = maxTokens;
    this.nowFn = nowFn;
    this.lastRefill = nowFn();
  }

  consume(n = 1) {
    if (!Number.isFinite(n) || n <= 0) return false;
    this._refill();
    if (this.tokens >= n) {
      this.tokens -= n;
      return true;
    }
    return false;
  }

  _refill() {
    const now = this.nowFn();
    const elapsed = Math.max(0, (now - this.lastRefill) / 1000);
    this.tokens = Math.min(this.maxTokens, this.tokens + elapsed * this.tokensPerSec);
    this.lastRefill = now;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function buildSceneTickUserContent(msg) {
  const safeMsg = isPlainObject(msg) ? msg : {};
  const state = isPlainObject(safeMsg.scene_state) ? safeMsg.scene_state : {};
  const elapsedMs = Number(safeMsg.elapsed_ms);
  return JSON.stringify({
    tick: safeMsg.tick_number ?? null,
    elapsed_seconds: Number.isFinite(elapsedMs) ? Math.round(elapsedMs / 1000) : 0,
    characters: state.characters ?? null,
    recent_events: Array.isArray(safeMsg.events) ? safeMsg.events : [],
    world: state.world ?? null,
  });
}

/**
 * Stateful per-connection coordinator for Claude Scene Director ticks:
 *   - Serializes concurrent `scene_tick` frames so `history` never interleaves.
 *   - Commits `(user, assistant)` pairs atomically ONLY after a valid JSON beat
 *     arrives, keeping `history` strictly alternating `[user, assistant, ...]`
 *     even across transient API errors or malformed responses.
 *   - Aborts any in-flight stream immediately when the client disconnects.
 */
export function createDirectorSession({ streamTurn, send, onLogError = () => {}, maxExchanges = 10 }) {
  const history = [];
  let closed = false;
  let activeStream = null;
  let queue = Promise.resolve();

  function safeSend(payload) {
    if (closed) return;
    send(payload);
  }

  async function runTick(msg) {
    if (closed) return;
    const safeMsg = isPlainObject(msg) ? msg : {};
    const userContent = buildSceneTickUserContent(safeMsg);
    const messages = [...history, { role: 'user', content: userContent }];

    try {
      const fullResponse = await streamTurn({
        messages,
        registerStream(stream) {
          activeStream = stream;
          if (closed && stream && typeof stream.abort === 'function') {
            stream.abort();
          }
        },
      });
      activeStream = null;
      if (closed) return;

      let parsed;
      try {
        parsed = JSON.parse(fullResponse);
      } catch {
        parsed = null;
      }
      if (!isPlainObject(parsed)) {
        onLogError('parse', String(fullResponse).slice(0, 200));
        safeSend({ type: 'error', message: 'Invalid JSON from AI' });
        return;
      }

      history.push(
        { role: 'user', content: userContent },
        { role: 'assistant', content: fullResponse },
      );
      while (history.length > maxExchanges * 2) {
        history.splice(0, 2);
      }

      if (Array.isArray(parsed.actions)) {
        for (const action of parsed.actions) {
          if (isPlainObject(action)) {
            safeSend({ type: 'action', ...action });
          }
        }
      }
      if (Array.isArray(parsed.audio_cues)) {
        safeSend({ type: 'audio_cues', cues: parsed.audio_cues });
      }
      if (isPlainObject(parsed.title_card)) {
        safeSend({ type: 'title_card', ...parsed.title_card });
      }
      if (isPlainObject(parsed.camera)) {
        safeSend({ type: 'camera', ...parsed.camera });
      }
      safeSend({
        type: 'beat_complete',
        scene_beat: parsed.scene_beat ?? null,
        tick: safeMsg.tick_number ?? null,
      });
    } catch (apiErr) {
      activeStream = null;
      if (closed) return;
      const message = apiErr instanceof Error ? apiErr.message : String(apiErr);
      onLogError('api', message);
      safeSend({ type: 'error', message });
    }
  }

  return {
    enqueueTick(msg) {
      queue = queue.then(() => runTick(msg));
      return queue;
    },
    close() {
      closed = true;
      if (activeStream && typeof activeStream.abort === 'function') {
        try {
          activeStream.abort();
        } catch {
          // Ignore abort races on already-settled streams.
        }
      }
      activeStream = null;
    },
    getHistorySnapshot() {
      return history.map((entry) => ({ ...entry }));
    },
  };
}
