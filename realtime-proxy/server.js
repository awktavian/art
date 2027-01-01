/**
 * Unified Torus Full-Duplex Realtime WebSocket Relay (`torus.llm-duplex/1`)
 * =========================================================================
 * Relays client WebSocket connections (voice + scene director) directly to the
 * unified Kagami Torus full-duplex realtime interface
 * (`TORUS_DUPLEX_URL`, default `ws://127.0.0.1:8791/v1/realtime`) and exposes
 * the `/app/v1/torus/duplex`, `/health`, and `/stats` HTTP surfaces behind the
 * shared CORS origin gate.
 *
 * Security & hardening invariants preserved:
 *   - Zero external model endpoints, SDKs, or API keys (external hosts rejected
 *     fail-closed by `parseTorusDuplexUrl`).
 *   - Canonical `X-Z8-Torus-*` handshake headers on every upstream Torus socket.
 *   - Fail-closed CBF safety barrier (`h >= 0`) enforced on both client→upstream
 *     and upstream→client frames before forwarding any actuation.
 *   - Token bucket rate limiting (per-session) with ART-H32 per-session stdout
 *     census throttle and ART-H33 explicit `Date.now` clock seam.
 *   - Per-frame door (ART-H23) + ws `maxPayload` on both sockets.
 *   - Connection pool with max concurrent sessions (close 4029).
 *   - Origin allowlist on HTTP (silent 403) and WebSocket upgrade (close 4003).
 *   - Required `project` and `colony` query params (close 4400).
 *   - Refusal census on stdout (ART-H31/H32): `[reject] <who> <reason> (<code>, <knob>)`.
 *   - Clean one-shot teardown (`cleanup`) and graceful `SIGINT`/`SIGTERM` shutdown.
 *
 * Environment:
 *   TORUS_DUPLEX_URL          — default `ws://127.0.0.1:8791/v1/realtime`
 *   TORUS_DUPLEX_PROTOCOL     — default `torus.llm-duplex/1` (must match)
 *   PROXY_PORT                — default 8766
 *   MAX_SESSIONS              — default 5
 *   RATE_TOKENS_PER_SEC       — token bucket refill rate (default 10)
 *   RATE_BUCKET_MAX           — max burst tokens (default 30)
 *   MAX_CLIENT_FRAME_BYTES    — per-frame door + ws maxPayload (default 262144; hard max 8388608)
 *   MAX_UPSTREAM_FRAME_BYTES  — per-frame door + ws maxPayload (default 1048576; hard max 16777216)
 *   ALLOWED_ORIGINS           — comma-separated origins (default: all)
 */

import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import {
  TORUS_DUPLEX_CONTROL_PATH,
  TORUS_DUPLEX_PROTOCOL,
  TORUS_FREY_SLOTS,
  TORUS_GENESIS_RECEIPT,
  TORUS_RESIDENT_SLOTS,
  TORUS_SLOTS_HEADER,
  TokenBucket,
  buildTorusDuplexHeaders,
  evaluateHttpCors,
  evaluateRelayFrame,
  isWsOriginAllowed,
  parseProxyConfig,
  parseRequestUrl,
} from './proxy-guards.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONFIG
// ═══════════════════════════════════════════════════════════════════════════

function requireConfig() {
  const parsed = parseProxyConfig(process.env);
  if (!parsed.ok) {
    console.error('realtime-proxy: refusing to start — invalid or missing configuration:');
    for (const m of parsed.missing) console.error(`  - ${m}`);
    process.exit(1);
  }
  return parsed.config;
}

const CONFIG = requireConfig();
const {
  port: PORT,
  torusDuplexUrl: TORUS_DUPLEX_URL,
  torusProtocol: TORUS_PROTOCOL,
  maxSessions: MAX_SESSIONS,
  rateTokensPerSec: RATE_TOKENS_PER_SEC,
  rateBucketMax: RATE_BUCKET_MAX,
  maxClientFrameBytes: MAX_CLIENT_FRAME_BYTES,
  maxUpstreamFrameBytes: MAX_UPSTREAM_FRAME_BYTES,
  allowedOrigins: ALLOWED_ORIGINS,
} = CONFIG;

// ═══════════════════════════════════════════════════════════════════════════
// SESSION TRACKER
// ═══════════════════════════════════════════════════════════════════════════

const sessions = new Map();
let sessionCounter = 0;

function getSessionStats() {
  const active = [];
  const byProject = {};
  const byColony = {};

  for (const [id, s] of sessions) {
    active.push({
      id,
      ip: s.ip,
      origin: s.origin,
      project: s.projectId,
      colony: s.colonyId,
      protocol: TORUS_PROTOCOL,
      modality: s.modality,
      slots: TORUS_SLOTS_HEADER,
      stepSeq: s.stepSeq,
      cbfH: s.cbfH,
      receipt: s.receipt,
      messagesIn: s.messagesIn,
      messagesOut: s.messagesOut,
      created: s.created,
      durationSec: Math.round((Date.now() - s.created) / 1000),
    });

    byProject[s.projectId] = (byProject[s.projectId] || 0) + 1;
    byColony[s.colonyId] = (byColony[s.colonyId] || 0) + 1;
  }

  return {
    protocol: TORUS_PROTOCOL,
    upstream: TORUS_DUPLEX_URL,
    duplexPath: TORUS_DUPLEX_CONTROL_PATH,
    slots: TORUS_SLOTS_HEADER,
    active,
    total: sessionCounter,
    maxSessions: MAX_SESSIONS,
    byProject,
    byColony,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// HTTP SERVER (health + stats + /app/v1/torus/duplex)
// ═══════════════════════════════════════════════════════════════════════════

const httpServer = createServer((req, res) => {
  // CORS — allow non-browser health/stats probes without an Origin header while
  // strictly enforcing ALLOWED_ORIGINS whenever an Origin header is present.
  // Disallowed-Origin HTTP 403 stays deliberately silent (ART-H32 fence).
  const cors = evaluateHttpCors(req.headers.origin, ALLOWED_ORIGINS);
  if (cors.varyOrigin) {
    res.setHeader('Vary', 'Origin');
  }
  if (!cors.allowed) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Origin not allowed' }));
    return;
  }
  if (cors.allowOriginHeader) {
    res.setHeader('Access-Control-Allow-Origin', cors.allowOriginHeader);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedReqUrl = parseRequestUrl(req.url ?? '/');
  const pathname = parsedReqUrl ? parsedReqUrl.pathname : null;

  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      protocol: TORUS_PROTOCOL,
      sessions: sessions.size,
      maxSessions: MAX_SESSIONS,
      uptime: process.uptime(),
    }));
    return;
  }

  if (pathname === '/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getSessionStats()));
    return;
  }

  if (pathname === TORUS_DUPLEX_CONTROL_PATH) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      protocol: TORUS_PROTOCOL,
      upstream: TORUS_DUPLEX_URL,
      slots: TORUS_SLOTS_HEADER,
      residentSlots: TORUS_RESIDENT_SLOTS,
      freySlots: TORUS_FREY_SLOTS,
      cbf: { h: 1.0, ok: true, policy: 'fail-closed' },
      sessions: sessions.size,
      maxSessions: MAX_SESSIONS,
      uptime: process.uptime(),
    }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: `Not found. Use /health, /stats, or ${TORUS_DUPLEX_CONTROL_PATH}, or connect via WebSocket.`,
  }));
});

// ═══════════════════════════════════════════════════════════════════════════
// WEBSOCKET SERVER
// ═══════════════════════════════════════════════════════════════════════════

// maxPayload is the transport half of the ART-H23 frame door: ws rejects an
// oversized frame at the socket (close 1009) instead of buffering it, so the
// handler below never sees a payload the relay cannot pay for. The handler
// re-checks with the same policy so the door survives a removed option.
const wss = new WebSocketServer({ server: httpServer, maxPayload: MAX_CLIENT_FRAME_BYTES });

wss.on('connection', (clientWs, req) => {
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || null;
  const origin = req.headers.origin ?? null;

  // Parse project/colony metadata from query params
  // (e.g., ws://127.0.0.1:8791/v1/realtime?project=robo-skip&colony=forge)
  const url = parseRequestUrl(req.url);
  if (!url) {
    clientWs.close(4400, 'Malformed request URL');
    return;
  }
  const projectId = url.searchParams.get('project');
  const colonyId = url.searchParams.get('colony');
  if (!projectId || !colonyId) {
    const absent = [!projectId && 'project', !colonyId && 'colony'].filter(Boolean).join(' and ');
    console.warn(
      `[reject] ${ip ?? '(no client address)'} (${origin ?? '(no Origin header)'}) ` +
        `omitted required query param(s): ${absent}`,
    );
    clientWs.close(4400, `Missing required query parameter(s): ${absent}`);
    return;
  }

  // Origin check — ART-H31 shared refusal census shape.
  if (!isWsOriginAllowed(origin, ALLOWED_ORIGINS)) {
    console.warn(
      `[reject] ${ip ?? '(no client address)'} (${origin ?? '(no Origin header)'}) ` +
        `origin not allowed (4003, ALLOWED_ORIGINS)`,
    );
    clientWs.close(4003, 'Origin not allowed');
    return;
  }

  // Capacity check — pre-add size read so the census (n/limit) is honest.
  if (sessions.size >= MAX_SESSIONS) {
    console.warn(
      `[reject] ${ip ?? '(no client address)'} (${origin ?? '(no Origin header)'}) ` +
        `at capacity ${sessions.size}/${MAX_SESSIONS} (4029, MAX_SESSIONS)`,
    );
    clientWs.close(4029, `Server at capacity (${MAX_SESSIONS} sessions)`);
    return;
  }

  const sessionId = `s-${++sessionCounter}`;
  const serviceParam = url.searchParams.get('service');
  const modality = serviceParam === 'director' ? 'text+scene' : 'audio+text';
  // ART-H33: explicit Date.now clock seam so virtual-clock tests advance refill
  // and census windows deterministically without wall-clock sleeps.
  const bucket = new TokenBucket(RATE_TOKENS_PER_SEC, RATE_BUCKET_MAX, Date.now);
  // ART-H32: per-session census throttle beside the bucket, never global.
  let rateRejectPrintedAt = 0;

  console.log(
    `[${sessionId}] Client connected from ${ip ?? '(no client address)'} ` +
      `(${origin ?? '(no Origin header)'}) — project:${projectId} colony:${colonyId}`,
  );

  // Open upstream connection to unified full-duplex Torus realtime interface
  const upstreamHeaders = buildTorusDuplexHeaders({
    sessionId,
    stepSeq: 0,
    receipt: TORUS_GENESIS_RECEIPT,
    prevReceipt: TORUS_GENESIS_RECEIPT,
    cbfH: 1.0,
    slots: TORUS_SLOTS_HEADER,
    damping: 1.0,
    shadowOnly: false,
    hodgeWeld: true,
    modality,
  });

  const upstreamWs = new WebSocket(TORUS_DUPLEX_URL, {
    maxPayload: MAX_UPSTREAM_FRAME_BYTES,
    headers: upstreamHeaders,
  });

  const session = {
    clientWs,
    upstreamWs,
    bucket,
    modality,
    stepSeq: 0,
    cbfH: 1.0,
    receipt: TORUS_GENESIS_RECEIPT,
    prevReceipt: TORUS_GENESIS_RECEIPT,
    messagesIn: 0,
    messagesOut: 0,
    created: Date.now(),
    ip,
    origin,
    projectId,
    colonyId,
  };
  sessions.set(sessionId, session);

  // ─── Upstream (Torus Duplex) → Client ──────────────────────────────
  upstreamWs.on('open', () => {
    console.log(`[${sessionId}] Upstream connected to Torus duplex (${TORUS_DUPLEX_URL})`);
    if (clientWs.readyState !== WebSocket.OPEN) return;
    clientWs.send(JSON.stringify({
      type: 'proxy.session.created',
      protocol: TORUS_PROTOCOL,
      session_id: sessionId,
      project: projectId,
      colony: colonyId,
      torus: {
        protocol: TORUS_PROTOCOL,
        slots: TORUS_SLOTS_HEADER,
        cbf_h: session.cbfH,
        receipt: session.receipt,
        step_seq: session.stepSeq,
      },
    }));
  });

  upstreamWs.on('message', (data, isBinary) => {
    // Per-frame door + fail-closed CBF barrier check BEFORE forwarding.
    const frame = evaluateRelayFrame(data, { isBinary, maxBytes: MAX_UPSTREAM_FRAME_BYTES });
    if (!frame.adopt) {
      if (frame.violation === 'cbf-barrier') {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({
            type: 'torus.cbf.refused',
            protocol: TORUS_PROTOCOL,
            h: frame.h ?? null,
            reason: 'Upstream CBF barrier violation (h < 0)',
          }));
        }
        console.warn(`[reject] ${sessionId} upstream cbf barrier violation (4503, TORUS_CBF_H)`);
        cleanup(sessionId, 4503, 'Upstream CBF barrier violation');
        return;
      }
      console.warn(`[${sessionId}] Upstream frame rejected (${frame.violation})`);
      cleanup(sessionId, 4503, 'Upstream frame rejected');
      return;
    }
    if (clientWs.readyState !== WebSocket.OPEN) return;

    if (typeof frame.cbfH === 'number') {
      session.cbfH = frame.cbfH;
    }
    const nextReceipt = frame.event.torus?.receipt ?? frame.event.receipt;
    if (typeof nextReceipt === 'string' && nextReceipt.length > 0 && nextReceipt.length <= 128) {
      session.prevReceipt = session.receipt;
      session.receipt = nextReceipt;
    }
    session.messagesOut++;

    clientWs.send(frame.text);
  });

  upstreamWs.on('error', (err) => {
    console.error(`[${sessionId}] Upstream error:`, err.message);
    cleanup(sessionId, 4502, 'Upstream error');
  });

  upstreamWs.on('close', (code, reason) => {
    console.log(`[${sessionId}] Upstream closed: ${code} ${reason}`);
    cleanup(sessionId, 4500, 'Upstream closed');
  });

  // ─── Client → Upstream (Torus Duplex) ──────────────────────────────
  clientWs.on('message', (data, isBinary) => {
    // Per-frame door + fail-closed CBF barrier check BEFORE forwarding.
    const frame = evaluateRelayFrame(data, { isBinary, maxBytes: MAX_CLIENT_FRAME_BYTES });
    if (!frame.adopt) {
      if (frame.violation === 'cbf-barrier') {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({
            type: 'torus.cbf.refused',
            protocol: TORUS_PROTOCOL,
            h: frame.h ?? null,
            reason: 'Client CBF barrier violation (h < 0)',
          }));
        }
        console.warn(`[reject] ${sessionId} cbf barrier violation (4403, TORUS_CBF_H)`);
        cleanup(sessionId, 4403, 'CBF barrier violation');
        return;
      }
      console.warn(`[${sessionId}] Client frame rejected (${frame.violation})`);
      clientWs.close(
        frame.violation === 'oversize' ? 4413 : 4400,
        frame.violation === 'oversize' ? 'Frame too large' : 'Malformed relay frame',
      );
      return;
    }
    if (upstreamWs.readyState !== WebSocket.OPEN) return;

    // Rate limit check
    if (!bucket.consume()) {
      const retryAfterMs = Math.ceil(1000 / RATE_TOKENS_PER_SEC);
      clientWs.send(JSON.stringify({
        type: 'proxy.rate_limited',
        protocol: TORUS_PROTOCOL,
        retry_after_ms: retryAfterMs,
      }));
      // ART-H32: rate refusal census throttled once per refill window per session.
      const now = Date.now();
      if (now - rateRejectPrintedAt >= retryAfterMs) {
        console.warn(
          `[reject] ${sessionId} rate limited (retry ${retryAfterMs}ms, RATE_TOKENS_PER_SEC)`,
        );
        rateRejectPrintedAt = now;
      }
      return;
    }

    if (typeof frame.cbfH === 'number') {
      session.cbfH = frame.cbfH;
    }
    session.messagesIn++;
    session.stepSeq++;
    upstreamWs.send(frame.text);
  });

  clientWs.on('close', () => {
    console.log(`[${sessionId}] Client disconnected`);
    cleanup(sessionId, 1000, 'Client disconnected');
  });

  clientWs.on('error', (err) => {
    console.error(`[${sessionId}] Client error:`, err.message);
    cleanup(sessionId, 4500, 'Client error');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// CLEANUP
// ═══════════════════════════════════════════════════════════════════════════

function cleanup(sessionId, code = 1000, reason = 'Session ended') {
  const session = sessions.get(sessionId);
  if (!session) return;

  sessions.delete(sessionId);

  const duration = Math.round((Date.now() - session.created) / 1000);
  console.log(
    `[${sessionId}] Session ended — ${duration}s, ${session.messagesIn}↑ ${session.messagesOut}↓, ` +
      `torus:${TORUS_DUPLEX_PROTOCOL} h=${session.cbfH} steps=${session.stepSeq}`,
  );

  try {
    if (session.upstreamWs.readyState === WebSocket.OPEN) {
      session.upstreamWs.close(code, reason);
    }
  } catch { /* ignore */ }

  try {
    if (session.clientWs.readyState === WebSocket.OPEN) {
      session.clientWs.close(code, reason);
    }
  } catch { /* ignore */ }
}

// ═══════════════════════════════════════════════════════════════════════════
// GRACEFUL SHUTDOWN
// ═══════════════════════════════════════════════════════════════════════════

function shutdown() {
  console.log('\nShutting down...');
  for (const [id] of sessions) {
    cleanup(id, 1001, 'Server shutting down');
  }
  wss.close();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 3000);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// ═══════════════════════════════════════════════════════════════════════════
// START
// ═══════════════════════════════════════════════════════════════════════════

httpServer.listen(PORT, () => {
  console.log(`Torus Full-Duplex Realtime Relay (${TORUS_PROTOCOL}) listening on :${PORT}`);
  console.log(`  Upstream:     ${TORUS_DUPLEX_URL}`);
  console.log(`  Duplex ctrl:  http://localhost:${PORT}${TORUS_DUPLEX_CONTROL_PATH}`);
  console.log(`  Slots:        ${TORUS_SLOTS_HEADER} (CBF h >= 0 fail-closed)`);
  console.log(`  Max sessions: ${MAX_SESSIONS}`);
  console.log(`  Rate limit:   ${RATE_TOKENS_PER_SEC} msg/s (burst: ${RATE_BUCKET_MAX})`);
  console.log(`  Origins:      ${ALLOWED_ORIGINS ? ALLOWED_ORIGINS.join(', ') : 'all'}`);
  console.log(`  Health:       http://localhost:${PORT}/health`);
  console.log(`  Stats:        http://localhost:${PORT}/stats`);
});
