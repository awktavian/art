/**
 * Pure configuration, Torus duplex framing, fail-closed CBF safety barrier,
 * CORS/upgrade, rate-limit, and per-frame relay guards for
 * realtime-proxy/server.js.
 *
 * Kept free of external npm imports so the root `npm run test:unit` suite
 * exercises these invariants offline without installing Docker-only proxy deps.
 */

export const TORUS_DUPLEX_PROTOCOL = 'torus.llm-duplex/1';
export const DEFAULT_TORUS_DUPLEX_URL = 'ws://127.0.0.1:8791/v1/realtime';
export const TORUS_DUPLEX_CONTROL_PATH = '/app/v1/torus/duplex';
export const TORUS_RESIDENT_SLOTS = 16;
export const TORUS_FREY_SLOTS = Object.freeze([12, 13, 14, 15]);
export const TORUS_SLOTS_HEADER = '16:12-16';
export const TORUS_GENESIS_RECEIPT = '0'.repeat(64);

export const EXTERNAL_MODEL_HOSTS = Object.freeze([
  'openai.com',
  'anthropic.com',
  'openrouter.ai',
  'generativelanguage.googleapis.com',
  'api.groq.com',
  'api.together.xyz',
  'api.mistral.ai',
  'api.cohere.ai',
  'api.cohere.com',
  'api.deepseek.com',
  'api.perplexity.ai',
  'api.x.ai',
]);

export function isExternalModelHost(hostname) {
  if (typeof hostname !== 'string') return false;
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  return EXTERNAL_MODEL_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
}

export function parseTorusDuplexUrl(raw) {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: true, value: DEFAULT_TORUS_DUPLEX_URL };
  }
  if (typeof raw !== 'string') {
    return {
      ok: false,
      error: `TORUS_DUPLEX_URL (must be a ws:// or wss:// URL string, got ${typeof raw})`,
    };
  }
  const trimmed = raw.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: `TORUS_DUPLEX_URL (must be a valid ws:// or wss:// URL, got ${JSON.stringify(raw)})`,
    };
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return {
      ok: false,
      error: `TORUS_DUPLEX_URL (must use ws:// or wss://, got ${JSON.stringify(parsed.protocol)})`,
    };
  }
  if (isExternalModelHost(parsed.hostname)) {
    return {
      ok: false,
      error: `TORUS_DUPLEX_URL (external model host ${JSON.stringify(parsed.hostname)} is forbidden — route through unified Torus duplex interface)`,
    };
  }
  return { ok: true, value: parsed.toString() };
}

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

  const torusUrl = parseTorusDuplexUrl(env?.TORUS_DUPLEX_URL);
  if (!torusUrl.ok) missing.push(torusUrl.error);

  const rawProtocol = env?.TORUS_DUPLEX_PROTOCOL;
  const protocol =
    rawProtocol === undefined || (typeof rawProtocol === 'string' && rawProtocol.trim() === '')
      ? TORUS_DUPLEX_PROTOCOL
      : String(rawProtocol).trim();
  if (protocol !== TORUS_DUPLEX_PROTOCOL) {
    missing.push(
      `TORUS_DUPLEX_PROTOCOL (must be ${JSON.stringify(TORUS_DUPLEX_PROTOCOL)}, got ${JSON.stringify(rawProtocol)})`,
    );
  }

  const port = parsePositiveIntEnv(env, 'PROXY_PORT', 8766, { max: 65535 });
  const maxSessions = parsePositiveIntEnv(env, 'MAX_SESSIONS', 5);
  const rateTokensPerSec = parsePositiveIntEnv(env, 'RATE_TOKENS_PER_SEC', 10);
  const rateBucketMax = parsePositiveIntEnv(env, 'RATE_BUCKET_MAX', 30);
  // ART-H23 per-frame ceilings. The token bucket counts frames, not bytes, and
  // the ws library buffers a whole frame before any handler sees it, so without
  // these the default 100 MiB/frame applies — several times the RAM of the
  // 256 MB fly machine this runs on. Client default = the size lib/realtime-voice.js
  // itself pins for one legitimate audio delta (AUDIO_DELTA_MAX = 262144).
  const maxClientFrameBytes = parsePositiveIntEnv(env, 'MAX_CLIENT_FRAME_BYTES', 262144, { max: 8388608 });
  const maxUpstreamFrameBytes = parsePositiveIntEnv(env, 'MAX_UPSTREAM_FRAME_BYTES', 1048576, { max: 16777216 });

  for (const check of [port, maxSessions, rateTokensPerSec, rateBucketMax, maxClientFrameBytes, maxUpstreamFrameBytes]) {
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
      torusDuplexUrl: torusUrl.value,
      torusProtocol: protocol,
      torusControlPath: TORUS_DUPLEX_CONTROL_PATH,
      maxSessions: maxSessions.value,
      rateTokensPerSec: rateTokensPerSec.value,
      rateBucketMax: rateBucketMax.value,
      maxClientFrameBytes: maxClientFrameBytes.value,
      maxUpstreamFrameBytes: maxUpstreamFrameBytes.value,
      allowedOrigins: parseAllowedOrigins(env?.ALLOWED_ORIGINS),
    },
  };
}

/**
 * Fail-closed CBF safety barrier check (h(x) >= 0).
 *
 * Accepts either a scalar h value (must be a finite number >= 0) or a decoded
 * JSON frame object (any explicit cbf_h / h / barrier_h / torus.cbf_h / cbf.h
 * field must be finite and >= 0, and any explicit cbf_ok / cbf.ok flag must
 * not be false). Returns `{ ok: false, violation: 'cbf-barrier', h }` on any
 * violation so callers refuse actuation fail-closed.
 */
export function evaluateCbfBarrier(input) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) {
      return { ok: false, violation: 'cbf-barrier', h: input };
    }
    return { ok: true, h: input };
  }
  if (!isPlainObject(input)) {
    return { ok: false, violation: 'cbf-barrier', h: null };
  }

  if (input.cbf_ok === false || input.torus?.cbf_ok === false || input.cbf?.ok === false) {
    return { ok: false, violation: 'cbf-barrier', h: extractFirstDefinedBarrier(input) };
  }

  const candidates = [];
  if (Object.hasOwn(input, 'cbf_h')) candidates.push(input.cbf_h);
  if (Object.hasOwn(input, 'h')) candidates.push(input.h);
  if (Object.hasOwn(input, 'barrier_h')) candidates.push(input.barrier_h);
  if (isPlainObject(input.torus)) {
    if (Object.hasOwn(input.torus, 'cbf_h')) candidates.push(input.torus.cbf_h);
    if (Object.hasOwn(input.torus, 'h')) candidates.push(input.torus.h);
  }
  if (isPlainObject(input.cbf)) {
    if (Object.hasOwn(input.cbf, 'h')) candidates.push(input.cbf.h);
    if (Object.hasOwn(input.cbf, 'cbf_h')) candidates.push(input.cbf.cbf_h);
  }

  let observedH = null;
  for (const val of candidates) {
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      return { ok: false, violation: 'cbf-barrier', h: typeof val === 'number' ? val : null };
    }
    observedH = val;
  }

  return { ok: true, h: observedH };
}

function extractFirstDefinedBarrier(frame) {
  for (const v of [frame.cbf_h, frame.h, frame.barrier_h, frame.torus?.cbf_h, frame.torus?.h, frame.cbf?.h]) {
    if (typeof v === 'number') return v;
  }
  return null;
}

/**
 * Construct canonical `X-Z8-Torus-*` handshake headers for the unified
 * full-duplex Torus realtime interface (`torus.llm-duplex/1`).
 *
 * Fails closed (throws RangeError) if `cbfH` violates `h >= 0` or if session
 * identity / step / damping metadata is malformed.
 */
export function buildTorusDuplexHeaders({
  sessionId,
  stepSeq = 0,
  receipt = TORUS_GENESIS_RECEIPT,
  prevReceipt = TORUS_GENESIS_RECEIPT,
  cbfH = 1.0,
  slots = TORUS_SLOTS_HEADER,
  damping = 1.0,
  shadowOnly = false,
  hodgeWeld = true,
  modality = 'audio+text',
} = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw new RangeError('buildTorusDuplexHeaders: sessionId must be a non-empty string');
  }
  if (!Number.isSafeInteger(stepSeq) || stepSeq < 0) {
    throw new RangeError(`buildTorusDuplexHeaders: stepSeq must be a non-negative integer, got ${stepSeq}`);
  }
  const barrier = evaluateCbfBarrier(cbfH);
  if (!barrier.ok) {
    throw new RangeError(`buildTorusDuplexHeaders: fail-closed CBF barrier violation (h=${cbfH} < 0)`);
  }
  if (typeof damping !== 'number' || !Number.isFinite(damping) || damping <= 0 || damping > 1) {
    throw new RangeError(`buildTorusDuplexHeaders: damping must be in (0, 1], got ${damping}`);
  }

  return Object.freeze({
    'X-Z8-Torus-Protocol': TORUS_DUPLEX_PROTOCOL,
    'X-Z8-Torus-Session-Id': sessionId.trim(),
    'X-Z8-Torus-Step-Seq': String(stepSeq),
    'X-Z8-Torus-Receipt': typeof receipt === 'string' && receipt.length > 0 ? receipt : TORUS_GENESIS_RECEIPT,
    'X-Z8-Torus-Prev-Receipt':
      typeof prevReceipt === 'string' && prevReceipt.length > 0 ? prevReceipt : TORUS_GENESIS_RECEIPT,
    'X-Z8-Torus-Cbf-H': String(cbfH),
    'X-Z8-Torus-Slots': typeof slots === 'string' && slots.length > 0 ? slots : TORUS_SLOTS_HEADER,
    'X-Z8-Torus-Damping': String(damping),
    'X-Z8-Torus-Shadow-Only': shadowOnly ? 'true' : 'false',
    'X-Z8-Torus-Hodge-Weld': hodgeWeld ? 'true' : 'false',
    'X-Z8-Torus-Modality': typeof modality === 'string' && modality.trim() ? modality.trim() : 'audio+text',
  });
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
 * The per-frame door (ART-H23 + Torus CBF gate), applied to every WebSocket
 * message handler in realtime-proxy/server.js BEFORE the frame reaches any
 * sink — upstream Torus duplex or the browser client.
 *
 * Policy, per hostile-frame class:
 *   binary              → reject (the Torus duplex realtime protocol is JSON text events)
 *   > maxBytes          → reject 'oversize' (bounded read before any parse/alloc)
 *   invalid UTF-8       → reject 'not-utf8'
 *   not JSON object     → reject 'not-json' / 'not-object'
 *   missing/insane type → reject 'no-type'
 *   foreign protocol    → reject 'protocol-mismatch' (when `protocol` is present and !== 'torus.llm-duplex/1')
 *   CBF h < 0 / NaN     → reject 'cbf-barrier' (fail-closed safety barrier)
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
  if (event.protocol !== undefined && event.protocol !== TORUS_DUPLEX_PROTOCOL) {
    return { adopt: false, violation: 'protocol-mismatch' };
  }
  const cbf = evaluateCbfBarrier(event);
  if (!cbf.ok) {
    return { adopt: false, violation: 'cbf-barrier', h: cbf.h };
  }
  return { adopt: true, text, event, byteLength: view.byteLength, cbfH: cbf.h };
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
