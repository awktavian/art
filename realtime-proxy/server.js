/**
 * OpenAI Realtime API — WebSocket Relay Proxy
 * ============================================
 * Proxies client WebSocket connections to wss://api.openai.com/v1/realtime
 *
 * Features:
 *   - Token bucket rate limiting (per-IP, per-session)
 *   - Per-session cost tracking with configurable caps
 *   - Connection pool with max concurrent sessions
 *   - Health / stats HTTP endpoint
 *   - CORS-safe upgrade handling
 *   - Graceful shutdown
 *   - Refusal census on stdout (ART-H31): every session-scoped refusal prints
 *     one shared '[reject] <who> <reason> (<code>, <knob>)' line. ART-H32: the
 *     rate door joins it — '[reject] <id> rate limited (retry <N>ms,
 *     RATE_TOKENS_PER_SEC)' — printed at most once per refill window per
 *     session, so a chatty client cannot flood stdout; the disallowed-Origin
 *     HTTP 403 stays deliberately silent (a probe has no per-client state to
 *     throttle fairly, and the pinned 403 body is the refusal's record —
 *     ART-H32 fence).
 *   - ART-H33: the rate bucket's clock seam is explicit — the guards
 *     TokenBucket takes its nowFn third arg here, and Date.now is that
 *     parameter's own default, so shipped runtime behavior is unchanged.
 *     The node:vm harness swaps its context Date, so the refill window and
 *     the census window run on one virtual clock in tests.
 *
 * Environment:
 *   OPENAI_API_KEY       — required
 *   PROXY_PORT           — default 8766
 *   MAX_SESSIONS         — default 5
 *   SESSION_COST_CAP     — default $2.00 per session (in cents: 200)
 *   RATE_TOKENS_PER_SEC  — token bucket refill rate (default 10)
 *   RATE_BUCKET_MAX      — max burst tokens (default 30)
 *   MAX_CLIENT_FRAME_BYTES    — per-frame door for client→upstream frames and
 *                               the server's transport maxPayload (default 262144,
 *                               the size lib/realtime-voice.js pins for one audio
 *                               delta; hard max 8388608)
 *   MAX_UPSTREAM_FRAME_BYTES  — same for upstream→client frames and the outbound
 *                               socket's maxPayload (default 1048576; hard max
 *                               16777216). The ws default is 100 MiB per frame —
 *                               several times the RAM of the 256 MB fly machine.
 *   ALLOWED_ORIGINS      — comma-separated origins (default: all)
 *   REALTIME_MODEL       — required; the exact OpenAI Realtime model id
 *   REALTIME_PRICE_*     — required; USD per 1M tokens for that model, four
 *                          values: TEXT_IN, TEXT_OUT, AUDIO_IN, AUDIO_OUT.
 *                          Set from OpenAI's published price for REALTIME_MODEL.
 *
 * Cost accounting is metered from the `usage` block OpenAI returns on
 * `response.done`, never estimated per message. See CostMeter below.
 */

import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { CostMeter } from './cost-meter.js';
import {
  TokenBucket,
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
  openAiApiKey: OPENAI_API_KEY,
  maxSessions: MAX_SESSIONS,
  sessionCostCap: SESSION_COST_CAP,
  rateTokensPerSec: RATE_TOKENS_PER_SEC,
  rateBucketMax: RATE_BUCKET_MAX,
  maxClientFrameBytes: MAX_CLIENT_FRAME_BYTES,
  maxUpstreamFrameBytes: MAX_UPSTREAM_FRAME_BYTES,
  allowedOrigins: ALLOWED_ORIGINS,
  realtimeModel: REALTIME_MODEL,
  openAiRealtimeUrl: OPENAI_REALTIME_URL,
  prices: PRICES,
} = CONFIG;

// ═══════════════════════════════════════════════════════════════════════════
// SESSION TRACKER
// ═══════════════════════════════════════════════════════════════════════════

const sessions = new Map(); // sessionId -> { clientWs, upstreamWs, bucket, cost, created, ip, origin }
let sessionCounter = 0;

function getSessionStats() {
  const active = [];
  const byProject = {};
  const byColony = {};
  let totalCost = 0;

  for (const [id, s] of sessions) {
    const info = {
      id,
      ip: s.ip,
      origin: s.origin,
      project: s.projectId,
      colony: s.colonyId,
      costCents: Math.round(s.meter.cents * 100) / 100,
      // `metered: false` means no response has been billed yet, so costCents 0
      // is "nothing charged", NOT "measured as free". Consumers must not read
      // an unmetered zero as a measurement.
      metered: s.meter.metered,
      billedResponses: s.meter.responses,
      tokens: { ...s.meter.tokens },
      messagesIn: s.messagesIn,
      messagesOut: s.messagesOut,
      created: s.created,
      durationSec: Math.round((Date.now() - s.created) / 1000),
    };
    active.push(info);
    totalCost += s.meter.cents;

    byProject[s.projectId] = (byProject[s.projectId] || 0) + 1;
    byColony[s.colonyId] = (byColony[s.colonyId] || 0) + 1;
  }

  return {
    active,
    total: sessionCounter,
    maxSessions: MAX_SESSIONS,
    model: REALTIME_MODEL,
    pricesUsdPerMTok: PRICES,
    totalCostCents: Math.round(totalCost * 100) / 100,
    byProject,
    byColony,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// HTTP SERVER (health + stats)
// ═══════════════════════════════════════════════════════════════════════════

const httpServer = createServer((req, res) => {
  // CORS — allow non-browser health/stats probes without an Origin header while
  // strictly enforcing ALLOWED_ORIGINS whenever an Origin header is present.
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

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found. Use /health or /stats, or connect via WebSocket.' }));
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
  // `null`, not the string 'unknown': a session with no Origin header and one
  // from a client that literally sent Origin: unknown must stay distinguishable
  // in /stats. Absent is a value; a stand-in string is not.
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress || null;
  const origin = req.headers.origin ?? null;

  // Parse project/colony metadata from query params
  // (e.g., ws://localhost:8766?project=robo-skip&colony=forge)
  //
  // These used to default to 'unknown' and 'kagami'. Both are lies in the stats
  // table: 'unknown' is a project name no page ever sends, and 'kagami' silently
  // attributed every unlabelled session to the orchestrator colony, inflating
  // its byColony count with sessions that belong to someone else. The client
  // always has both values (lib/realtime-endpoint.js sets them), so a missing
  // one is a client bug and is reported as such rather than papered over.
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
        `omitted required query param(s): ${absent}`
    );
    clientWs.close(4400, `Missing required query parameter(s): ${absent}`);
    return;
  }

  // Origin check — ART-H31: the refusal is censused, not silent. Every door in
  // this pair that refuses or cuts a session prints the shared census shape
  // (identical in claude-proxy.js): the bracketed reject noun, who was refused,
  // why, the close code, and the env knob an operator would turn. Admitted
  // sessions were always countable in stdout; refused ones now are too.
  if (!isWsOriginAllowed(origin, ALLOWED_ORIGINS)) {
    console.warn(
      `[reject] ${ip ?? '(no client address)'} (${origin ?? '(no Origin header)'}) ` +
        `origin not allowed (4003, ALLOWED_ORIGINS)`
    );
    clientWs.close(4003, 'Origin not allowed');
    return;
  }

  // Capacity check — the size read is pre-add here, exactly as in claude-proxy,
  // so the shared (n/limit) census read is honest on both sides (the H30
  // inclusion asymmetry lives at the accept line, not this door).
  if (sessions.size >= MAX_SESSIONS) {
    console.warn(
      `[reject] ${ip ?? '(no client address)'} (${origin ?? '(no Origin header)'}) ` +
        `at capacity ${sessions.size}/${MAX_SESSIONS} (4029, MAX_SESSIONS)`
    );
    clientWs.close(4029, `Server at capacity (${MAX_SESSIONS} sessions)`);
    return;
  }

  const sessionId = `s-${++sessionCounter}`;
  // ART-H33: the bucket is minted with its clock seam EXPLICIT — the shared
  // guards constructor takes nowFn as its third argument, and Date.now is
  // that parameter's own default, so the shipped runtime is byte-for-byte
  // the same clock. The node:vm harness replaces its context Date, which
  // this call site resolves against, so the harness runs the refill and the
  // census window below on ONE virtual clock and the rate legs can advance
  // time instead of sleeping through it (timing-flake class, estate law).
  const bucket = new TokenBucket(RATE_TOKENS_PER_SEC, RATE_BUCKET_MAX, Date.now);
  // ART-H32: per-session census throttle for the rate door below. The state
  // lives in this closure beside the bucket — never global — so one abusive
  // client cannot silence another session's refusals.
  let rateRejectPrintedAt = 0;
  const meter = new CostMeter(PRICES);

  console.log(
    `[${sessionId}] Client connected from ${ip ?? '(no client address)'} ` +
      `(${origin ?? '(no Origin header)'}) — project:${projectId} colony:${colonyId}`
  );

  // Open upstream connection to OpenAI
  const upstreamWs = new WebSocket(OPENAI_REALTIME_URL, {
    maxPayload: MAX_UPSTREAM_FRAME_BYTES,
    headers: {
      'Authorization': `Bearer ${OPENAI_API_KEY}`,
      'OpenAI-Beta': 'realtime=v1',
    },
  });

  const session = {
    clientWs,
    upstreamWs,
    bucket,
    meter,
    messagesIn: 0,
    messagesOut: 0,
    created: Date.now(),
    ip,
    origin,
    projectId,
    colonyId,
  };
  sessions.set(sessionId, session);

  // ─── Upstream → Client ─────────────────────────────────────────────
  upstreamWs.on('open', () => {
    console.log(`[${sessionId}] Upstream connected to OpenAI Realtime`);
    // Send session ID to client
    clientWs.send(JSON.stringify({
      type: 'proxy.session.created',
      session_id: sessionId,
      model: REALTIME_MODEL,
      project: projectId,
      colony: colonyId,
    }));
  });

  upstreamWs.on('message', (data, isBinary) => {
    // Per-frame door first (ART-H23): text, valid JSON event, bounded — before
    // any allocation, parse, metering, or forward. Upstream is the pinned
    // OpenAI endpoint over TLS, but a frame that violates the protocol is
    // still junk at this boundary; the session ends rather than absorbs it.
    const frame = evaluateRelayFrame(data, { isBinary, maxBytes: MAX_UPSTREAM_FRAME_BYTES });
    if (!frame.adopt) {
      console.warn(`[${sessionId}] Upstream frame rejected (${frame.violation})`);
      cleanup(sessionId, 4503, 'Upstream frame rejected');
      return;
    }
    if (clientWs.readyState !== WebSocket.OPEN) return;

    const msg = frame.text;
    session.messagesOut++;

    // Meter from the upstream `response.done` usage block. Messages without
    // usage cost nothing here because nothing has been billed for them yet.
    if (meter.record(frame.event)) {
      clientWs.send(JSON.stringify({
        type: 'proxy.session.cost',
        cost_cents: Math.round(meter.cents * 100) / 100,
        limit_cents: SESSION_COST_CAP,
        billed_responses: meter.responses,
        tokens: { ...meter.tokens },
      }));

      // Cost cap check — now against a metered number, not an invented one.
      // ART-H31: the cut is censused by session id (this refusal HAS one) —
      // before this, a 4028 cut left no console trace naming the cap anywhere
      // in the pair; the Session ended summary records the spend, this line
      // records why the session was ended.
      if (meter.cents >= SESSION_COST_CAP) {
        clientWs.send(JSON.stringify({
          type: 'proxy.session.cost_limit',
          cost_cents: Math.round(meter.cents * 100) / 100,
          limit_cents: SESSION_COST_CAP,
        }));
        console.warn(`[reject] ${sessionId} cost limit reached (4028, SESSION_COST_CAP)`);
        cleanup(sessionId, 4028, 'Session cost limit reached');
        return;
      }
    }

    clientWs.send(msg);
  });

  upstreamWs.on('error', (err) => {
    console.error(`[${sessionId}] Upstream error:`, err.message);
    cleanup(sessionId, 4502, 'Upstream error');
  });

  upstreamWs.on('close', (code, reason) => {
    console.log(`[${sessionId}] Upstream closed: ${code} ${reason}`);
    cleanup(sessionId, 4500, 'Upstream closed');
  });

  // ─── Client → Upstream ─────────────────────────────────────────────
  clientWs.on('message', (data, isBinary) => {
    // Per-frame door (ART-H23): only a bounded text JSON event is relayed. The
    // token bucket counts frames; this is what caps the BYTES each frame may
    // cost on the operator's OpenAI key. A violation closes the connection —
    // real clients (lib/realtime-voice.js) send JSON.stringify'd objects only.
    const frame = evaluateRelayFrame(data, { isBinary, maxBytes: MAX_CLIENT_FRAME_BYTES });
    if (!frame.adopt) {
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
        retry_after_ms: retryAfterMs,
      }));
      // ART-H32: the rate refusal joins the [reject] census — the last silent
      // band in the pair (H31 rec 1). It is the one census event that repeats
      // per FRAME, so it prints at most once per refill window: the window IS
      // the retry_after_ms quantity handed to the client, the bucket's own
      // refill quantum. The wire answer is unchanged — the census supplements
      // the protocol, it does not replace it.
      const now = Date.now();
      if (now - rateRejectPrintedAt >= retryAfterMs) {
        console.warn(
          `[reject] ${sessionId} rate limited (retry ${retryAfterMs}ms, RATE_TOKENS_PER_SEC)`
        );
        rateRejectPrintedAt = now;
      }
      return;
    }

    session.messagesIn++;
    // Client frames are not billed here: the upstream `response.done` usage
    // block already accounts for the input tokens they produced.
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
  const cost = session.meter.metered
    ? `${(Math.round(session.meter.cents * 100) / 100).toFixed(2)}¢ metered over ${session.meter.responses} response(s)`
    : 'nothing billed (no response.done usage received)';
  console.log(`[${sessionId}] Session ended — ${duration}s, ${session.messagesIn}↑ ${session.messagesOut}↓, ${cost}`);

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
  console.log(`OpenAI Realtime Proxy listening on :${PORT}`);
  console.log(`  Model: ${REALTIME_MODEL}`);
  console.log(`  Prices (USD/1M tok): text ${PRICES.textIn}/${PRICES.textOut}, audio ${PRICES.audioIn}/${PRICES.audioOut}`);
  console.log(`  Max sessions: ${MAX_SESSIONS}`);
  console.log(`  Cost cap: ${SESSION_COST_CAP}¢/session`);
  console.log(`  Rate limit: ${RATE_TOKENS_PER_SEC} msg/s (burst: ${RATE_BUCKET_MAX})`);
  console.log(`  Origins: ${ALLOWED_ORIGINS ? ALLOWED_ORIGINS.join(', ') : 'all'}`);
  console.log(`  Health: http://localhost:${PORT}/health`);
  console.log(`  Stats:  http://localhost:${PORT}/stats`);
});
