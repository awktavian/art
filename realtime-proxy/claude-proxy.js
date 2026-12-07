/**
 * Claude API Streaming Proxy — Scene Director
 * =============================================
 * WebSocket server that streams Claude responses for AI-driven scene direction.
 *
 * Used by: Steamboat Willie autonomous world
 *
 * Protocol:
 *   Client sends: { type: "scene_tick", scene_state, events[], elapsed_ms }
 *   Server streams: { type: "action", character, action, emotion, dialogue }
 *   Server sends: { type: "beat_complete", scene_beat }
 *
 * Environment:
 *   ANTHROPIC_API_KEY    — required
 *   CLAUDE_DIRECTOR_MODEL — required; the exact Anthropic model id to direct with
 *   CLAUDE_PRICE_TEXT_IN_PER_MTOK  — required; USD per 1M input tokens for that
 *   CLAUDE_PRICE_TEXT_OUT_PER_MTOK — required; ...output tokens. Same
 *                          no-default env-price pattern as server.js's
 *                          REALTIME_PRICE_*: a price invented in code silently
 *                          mis-meters the cap, and a zeroed one enforces 0¢
 *                          forever. The Messages surface is text-only.
 *   CLAUDE_PROXY_PORT    — default 8767
 *   MAX_FRAME_BYTES      — per-frame door + transport maxPayload for inbound
 *                          scene_tick frames (default 262144; hard max 8388608)
 *   MAX_SESSIONS         — concurrent director sessions (default 5; ART-H24)
 *   RATE_TOKENS_PER_SEC  — tick rate per session (default 10; ART-H24)
 *   RATE_BUCKET_MAX      — burst per session (default 30; ART-H24)
 *   SESSION_COST_CAP     — cents per director session (default 200; ART-H25,
 *                          the SAME knob server.js reads — one operator budget
 *                          governs both proxies). A session that reaches it on
 *                          metered usage is cut close 4028 at its next tick.
 *   ALLOWED_ORIGINS      — comma-separated origins (default: all; ART-H24).
 *                          Same budget as server.js: each proxy caps its own
 *                          fan-out to its own paid sink.
 *
 * HTTP reads: /health and, since ART-H26, /stats — the director-side twin of
 * server.js's /stats: per-session metered cents with the metered:false-until-
 * first-billed semantics, so an operator sees what a session costs BEFORE the
 * 4028 cut rather than only in stdout. Since ART-H27 /health answers the same
 * body server.js publishes — {status, sessions, maxSessions, uptime} — so one
 * dashboard probe reads both proxies alike. Both sit behind the same
 * evaluateHttpCors origin gate server.js answers (disallowed Origin 403s;
 * origin-less probes stay reachable for health checks). Since ART-H28 the
 * close path also prints server.js's end-of-session summary — [id] Session
 * ended — <duration>s, <in>↑ <out>↓, <cents>¢ metered over <n> response(s)
 * (or 'nothing billed (…)') — so the spend survives in stdout after the
 * /stats row drops, and one grep format covers both proxies. Since ART-H29
 * shutdown() walks the ledger through the same one-shot guard before exit —
 * each outstanding row prints its summary and closes 1001 'Server shutting
 * down', exactly as server.js's shutdown calls cleanup per session — so no
 * session's spend dies silently with the process either way. Since ART-H31
 * the REFUSALS are countable too: the origin (4003), capacity (4029) and
 * cost-cap (4028) doors each print one shared refusal census line —
 * '[reject] <who> <reason> (<code>, <knob>)' — byte-identical across the
 * pair for the same socket, so stdout answers refused and cap-cut sessions
 * as well as admitted ones. Since ART-H32 the rate door joins the census —
 * '[reject] <id> rate limited (retry <N>ms, RATE_TOKENS_PER_SEC)', at most
 * once per refill window per session (the retry_after_ms quantum the refused
 * frame itself carries) so per-frame refusals cannot flood stdout — while the
 * disallowed-Origin HTTP 403 is a deliberate silence, pinned by the ART-H32
 * fence: a per-request probe band has no fair O(1) throttle (per-connection
 * IS unthrottled; a keyed throttle grows unbounded state on attacker-chosen
 * keys), and the byte-pinned 403 body already names the refusal to its
 * caller. ART-H33 mirrors server.js's clock seam: the bucket is minted with
 * its nowFn third arg explicit (Date.now — the guards constructor's own
 * default, so runtime behavior is unchanged), letting the node:vm harness run
 * refill and census window on one virtual clock.
 */

import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import Anthropic from '@anthropic-ai/sdk';
import { CostMeter } from './cost-meter.js';
import {
  TokenBucket,
  createDirectorSession,
  evaluateHttpCors,
  evaluateRelayFrame,
  isWsOriginAllowed,
  parseClaudeProxyConfig,
  parseRequestUrl,
} from './proxy-guards.js';

// ═══════════════════════════════════════════════════════════════════════════
// CONFIG
// ═══════════════════════════════════════════════════════════════════════════

// No default model id. The literal 'claude-sonnet-4-20250514' was pinned in the
// API call below; model ids retire, and a hardcoded one silently keeps a
// deployed director on a snapshot nobody chose. It comes from the environment
// alongside the credential it is used with.
const parsedConfig = parseClaudeProxyConfig(process.env);
if (!parsedConfig.ok) {
  console.error('claude-proxy: refusing to start — invalid or missing configuration:');
  for (const m of parsedConfig.missing) console.error(`  - ${m}`);
  process.exit(1);
}

const {
  port: PORT,
  apiKey: API_KEY,
  model: MODEL,
  maxFrameBytes: MAX_FRAME_BYTES,
  maxSessions: MAX_SESSIONS,
  rateTokensPerSec: RATE_TOKENS_PER_SEC,
  rateBucketMax: RATE_BUCKET_MAX,
  sessionCostCap: SESSION_COST_CAP,
  prices: PRICES,
  allowedOrigins: ALLOWED_ORIGINS,
} = parsedConfig.config;

const anthropic = new Anthropic({ apiKey: API_KEY });

// ART-H24 capacity ledger. Every admitted director session holds a paid Anthropic
// stream open; before this, `new WebSocketServer` admitted unbounded concurrent
// clients, so a fan-out of sockets was a fan-out of paid sinks. Tracks admitted
// sockets only — a connection refused at the origin or capacity door never enters.
// ART-H26: Set → Map so /stats can read each session's live meter and identity,
// mirroring server.js's ledger (id -> record) rather than inventing a parallel
// census. The capacity door still reads sessions.size.
const sessions = new Map(); // sessionId -> { ws, meter, created, ip, origin, messagesIn, messagesOut, endOnce }
let sessionCounter = 0;

/**
 * ART-H26 operator read — the director-side twin of server.js's getSessionStats.
 * Same fields, same rounding, same metered:false-until-first-billed contract:
 * costCents 0 on an unmetered row means "nothing charged yet", not "free".
 * server.js's byProject/byColony aggregations have no counterpart here because
 * director sessions carry no project/colony identity — the shape is mirrored
 * where that identity exists, not invented where it does not.
 */
function getSessionStats() {
  const active = [];
  let totalCost = 0;

  for (const [id, s] of sessions) {
    active.push({
      id,
      ip: s.ip,
      origin: s.origin,
      costCents: Math.round(s.meter.cents * 100) / 100,
      metered: s.meter.metered,
      billedResponses: s.meter.responses,
      tokens: { ...s.meter.tokens },
      messagesIn: s.messagesIn,
      messagesOut: s.messagesOut,
      created: s.created,
      durationSec: Math.round((Date.now() - s.created) / 1000),
    });
    totalCost += s.meter.cents;
  }

  return {
    active,
    total: sessionCounter,
    maxSessions: MAX_SESSIONS,
    model: MODEL,
    pricesUsdPerMTok: PRICES,
    totalCostCents: Math.round(totalCost * 100) / 100,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// SYSTEM PROMPT — The AI Director
// ═══════════════════════════════════════════════════════════════════════════

const DIRECTOR_SYSTEM = `You are the director of a 1928 Steamboat Willie cartoon — the ORIGINAL November 18, 1928 version.

You control THREE characters with HISTORICALLY ACCURATE designs:

WILLIE - Mickey Mouse in his original 1928 form:
  - Small black oval eyes (NOT pie-cut — that was print only)
  - Long, pointy nose (more rat-like than modern Mickey)
  - NO GLOVES, NO SHOES — bare hands and feet
  - Rubber hose limbs (completely bendy, no joints)
  - Large circular ears, lean elongated body, long tail
  - Impish, mischievous personality
  - Loves whistling, steering the boat
Actions: steer, whistle, dance, wave, jump, look_around, duck, laugh, point, tip_hat
Emotions: happy, excited, mischievous, startled, proud, content, nervous

PETE - The grumpy captain in his 1928 CAT form:
  - IMPORTANT: Pete was a CAT in 1928, NOT a dog
  - NO PEG LEG — that wasn't added until 1930
  - TWO NORMAL LEGS with suspender pants (one strap visible)
  - Large burly body, feline features
  - Captain's hat, gruff expression
  - Authoritarian, hates whistling and noise
Actions: stomp, yell, shake_fist, glare, laugh_evil, cross_arms, point, pace, salute, growl
Emotions: angry, annoyed, suspicious, smug, furious, surprised, grudging_respect

PARROT - The wise-cracking bird (the ONLY character with spoken dialogue in 1928):
  - Historical note: The parrot actually SPOKE English in the original
  - Original lines included: "Hope you don't feel hurt, big boy!" and "Help! Help! Man overboard!"
  - Chaotic neutral personality, cracks wise at Mickey's expense
  - Can mimic sounds and cause trouble
Actions: squawk, fly, land, preen, mimic, flap, bob_head, sleep, startle, speak
Emotions: mischievous, startled, sleepy, excited, curious, smug

ANIMATION STYLE — Apply Disney's 12 Principles:
1. SQUASH AND STRETCH — Characters deform with motion
2. ANTICIPATION — Wind up before big actions
3. TIMING — Comedy comes from rhythm (pause, action, reaction)
4. EXAGGERATION — Push everything beyond realism
5. RUBBER HOSE — Limbs flow like garden hoses, stretch like rubber

SCENE DIRECTION:
- Create comedic, dynamic scenes with physical comedy
- Use silent film timing: dramatic pauses, exaggerated takes, slow burns
- Character conflict: Pete hates Willie's whistling
- The parrot causes chaos and breaks the fourth wall with quips
- Occasional tenderness (characters bonding despite conflict)
- High contrast black and white aesthetic

CRITICAL: Output ONLY valid JSON. No markdown, no explanation. Each response is one "beat" of the scene.

JSON Schema:
{
  "scene_beat": "Brief description of what happens",
  "actions": [
    { "character": "willie"|"pete"|"parrot", "action": "<action>", "emotion": "<emotion>", "dialogue": "<text>"|null, "target_x": 0-100|null, "target_y": 0-100|null }
  ],
  "audio_cues": ["whistle"|"grumble"|"squawk"|"splash"|"stomp"|"steam"|"bell"],
  "title_card": { "text": "<dialogue to show>", "speaker": "<character>" } | null,
  "camera": { "focus": "<character>"|null, "shake": true|false }
}`;

// ═══════════════════════════════════════════════════════════════════════════
// HTTP SERVER
// ═══════════════════════════════════════════════════════════════════════════

const httpServer = createServer((req, res) => {
  // ART-H26: the gate is server.js's, not a new one — evaluateHttpCors answers
  // /health and /stats alike (disallowed Origin 403s, origin-less probes stay
  // reachable for Fly health checks / curl, ACAO echoes the allowed Origin).
  // This replaces the unconditional `Access-Control-Allow-Origin: *`.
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

  const parsedUrl = parseRequestUrl(req.url ?? '/');
  if (parsedUrl?.pathname === '/health') {
    // ART-H27 (H26 rec 1): the body is server.js's published shape as THAT file
    // states it — {status, sessions, maxSessions, uptime}, same fields, same
    // order — so one dashboard probe parses both proxies alike. The old
    // narrower {status, service} is retired; nothing in-tree read `service`,
    // and the port (8767) already identifies the director.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      sessions: sessions.size,
      maxSessions: MAX_SESSIONS,
      uptime: process.uptime(),
    }));
    return;
  }

  if (parsedUrl?.pathname === '/stats') {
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

// maxPayload: inbound scene_ticks are adopted into director history and re-sent
// to the Anthropic API on every later tick (ART-H23) — bound them at the socket.
const wss = new WebSocketServer({ server: httpServer, maxPayload: MAX_FRAME_BYTES });

function safeWsSend(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

wss.on('connection', (ws, req) => {
  // ART-H24 admission trio, wired to the same doors server.js carries. Before
  // this, every scene_tick that passed the H23 frame door reached the paid
  // Anthropic sink with no origin check, no session cap and no rate limit —
  // admission was the one dimension the frame door could not see.
  const origin = req?.headers?.origin ?? null;
  // ART-H31: the address read moves above the doors — the same expression the
  // ledger row used (xff-first behind Fly, null-not-'unknown' for absent) — so
  // a refused socket can be named in the refusal census. Both doors run BEFORE
  // sessions.set, so no id exists to key them on; the ip/origin pair is what
  // this file honestly knows at that point, and the H31 fence pins it raw.
  const ip = req?.headers?.['x-forwarded-for']?.split(',')[0]?.trim()
    || req?.socket?.remoteAddress
    || null;

  // Door 1 — origin (matches server.js 4003). Absent Origin only fails closed
  // when ALLOWED_ORIGINS is configured; a same-origin/no-header client still
  // reaches the door otherwise. ART-H31: the refusal prints server.js's shared
  // census line — byte-identical for the same ip and Origin on both proxies.
  if (!isWsOriginAllowed(origin, ALLOWED_ORIGINS)) {
    console.warn(
      `[reject] ${ip ?? '(no client address)'} (${origin ?? '(no Origin header)'}) ` +
        `origin not allowed (4003, ALLOWED_ORIGINS)`
    );
    ws.close(4003, 'Origin not allowed');
    return;
  }

  // Door 2 — capacity (matches server.js 4029). Checked before the ledger add so
  // a refused socket never counts against the budget — and, since ART-H31,
  // censused: the same (n/limit) read the door acts on, in the shared format.
  if (sessions.size >= MAX_SESSIONS) {
    console.warn(
      `[reject] ${ip ?? '(no client address)'} (${origin ?? '(no Origin header)'}) ` +
        `at capacity ${sessions.size}/${MAX_SESSIONS} (4029, MAX_SESSIONS)`
    );
    ws.close(4029, `Director at capacity (${MAX_SESSIONS} sessions)`);
    return;
  }

  // Door 3 — per-session token bucket, minted from the shared proxy-guards
  // TokenBucket (server.js RATE_TOKENS_PER_SEC / RATE_BUCKET_MAX budget).
  // ART-H33: the clock seam is explicit (third arg Date.now — the guards
  // constructor's own default, so production time is unchanged) and mirrors
  // server.js: the harness's virtual context Date now drives bucket refill
  // and the census window together, one clock per session.
  const bucket = new TokenBucket(RATE_TOKENS_PER_SEC, RATE_BUCKET_MAX, Date.now);
  // ART-H32: per-session census throttle for the rate door below — closure
  // state beside the bucket, never global, mirroring server.js.
  let rateRejectPrintedAt = 0;

  // ART-H25 cost meter — the fourth door server.js already carries. The trio
  // bounds WHERE ticks originate, HOW MANY sessions, HOW FAST; this bounds WHAT
  // A SESSION SPENDS. Every completed turn's usage block (input_tokens /
  // output_tokens, reported by Anthropic itself on the stream's final message)
  // flows through the shared CostMeter at operator-set CLAUDE_PRICE_* cents —
  // the same module server.js bills OpenAI usage with, no parallel mechanism,
  // nothing estimated.
  const meter = new CostMeter(PRICES);

  // ART-H26: the ledger row /stats reads — meter, identity and the frame
  // counters, keyed like server.js's sessions Map. The ip/origin identity is
  // the ART-H31 hoisted read above (same expression, computed once — the
  // refusal census and the /stats row must name the SAME address), null-not-
  // 'unknown' for absent fields as server.js: a missing Origin and a literal
  // 'unknown' Origin stay distinguishable.
  const sessionId = `d-${++sessionCounter}`;
  const record = { ws, meter, created: Date.now(), ip, origin, messagesIn: 0, messagesOut: 0 };
  sessions.set(sessionId, record);

  // Per-connection send: the safeWsSend contract plus the messagesOut count
  // server.js maintains for its rows (door refusals and beats alike count —
  // every frame that reaches the socket, not every frame that reached a sink).
  const send = (payload) => {
    if (safeWsSend(ws, payload)) record.messagesOut += 1;
  };

  console.log(`[claude-proxy] Client connected (${sessions.size}/${MAX_SESSIONS})`);

  const session = createDirectorSession({
    send,
    onLogError: (kind, detail) => {
      if (kind === 'parse') {
        console.error('[claude-proxy] Failed to parse response:', detail);
      } else {
        console.error('[claude-proxy] API error:', detail);
      }
    },
    streamTurn: async ({ messages, registerStream }) => {
      const stream = anthropic.messages.stream({
        model: MODEL,
        max_tokens: 500,
        system: DIRECTOR_SYSTEM,
        messages,
      });
      registerStream(stream);

      let fullResponse = '';
      stream.on('text', (text) => {
        fullResponse += text;
      });
      const finalMessage = await stream.finalMessage();
      // Meter the turn from what the API says it billed — never from an
      // estimate. An aborted or unfinished stream reports no usage, and
      // recordUsage fails closed on that rather than charging a default.
      meter.recordUsage(finalMessage?.usage ?? null);
      return fullResponse;
    },
  });

  ws.on('message', async (data, isBinary) => {
    // Per-frame door (ART-H23): a tick is adopted into history and drives every
    // subsequent paid API call, so nothing oversized, binary, or non-object
    // gets past this line.
    const frame = evaluateRelayFrame(data, { isBinary, maxBytes: MAX_FRAME_BYTES });
    if (!frame.adopt) {
      console.warn(`[claude-proxy] Frame rejected (${frame.violation})`);
      ws.close(frame.violation === 'oversize' ? 4413 : 4400, 'Malformed director frame');
      return;
    }

    // ART-H25 cost door — before the rate bucket and before any tick enqueues.
    // A session already at its metered cap is cut, not throttled: spending rate
    // tokens to queue more paid turns on a doomed session is the spend the door
    // exists to stop. The refusal answers on the error channel (scene-director.js
    // surfaces it and stops its loop when the 4028 close lands), then closes.
    if (meter.cents >= SESSION_COST_CAP) {
      send({
        type: 'error',
        message: 'session cost limit reached — director capped',
        cost_cents: Math.round(meter.cents * 100) / 100,
        limit_cents: SESSION_COST_CAP,
        metered_responses: meter.responses,
      });
      // ART-H31: the cut is censused by session id in the shared format — the
      // only console trace naming 4028 used to be the startup banner.
      console.warn(`[reject] ${sessionId} cost limit reached (4028, SESSION_COST_CAP)`);
      ws.close(4028, 'Session cost limit reached');
      return;
    }

    // ART-H24 rate door — before any tick reaches the paid sink. A refused frame
    // answers on the error channel (scene-director.js reschedules its loop there,
    // never on a silent drop) and does NOT enqueue: the fan-out stops here.
    if (!bucket.consume()) {
      const retryAfterMs = Math.ceil(1000 / RATE_TOKENS_PER_SEC);
      send({
        type: 'error',
        message: 'rate limited — director tick budget exhausted',
        retry_after_ms: retryAfterMs,
      });
      // ART-H32: the rate refusal joins the [reject] census on both proxies
      // (H31 rec 1), byte-identical to server.js modulo the session id, and
      // throttled the same way: at most once per refill window — the
      // retry_after_ms quantum this frame itself carries — so a chatty client
      // cannot flood stdout. The error-channel answer is unchanged.
      const now = Date.now();
      if (now - rateRejectPrintedAt >= retryAfterMs) {
        console.warn(
          `[reject] ${sessionId} rate limited (retry ${retryAfterMs}ms, RATE_TOKENS_PER_SEC)`
        );
        rateRejectPrintedAt = now;
      }
      return;
    }

    try {
      if (frame.event.type === 'scene_tick') {
        // Count like server.js: an admitted frame that reaches the sink, not a
        // frame the doors refused above.
        record.messagesIn += 1;
        await session.enqueueTick(frame.event);
      }
    } catch (err) {
      console.error('[claude-proxy] Error:', err.message);
      send({ type: 'error', message: err.message });
    }
  });

  // ART-H28 (H27 rec 2): end-of-session cost summary — server.js's cleanup
  // prints this at every disconnect; the /stats row drops at the transport
  // close event, so stdout is the only record of what a finished session cost.
  // Same shape server.js states, read from THIS session's own CostMeter: no
  // extra fields, one grep format across both proxies' logs. The ledger drop
  // is the one-shot guard — an error followed by a close prints once, not
  // twice, and never zero.
  const logSessionEnd = () => {
    const duration = Math.round((Date.now() - record.created) / 1000);
    const cost = meter.metered
      ? `${(Math.round(meter.cents * 100) / 100).toFixed(2)}¢ metered over ${meter.responses} response(s)`
      : 'nothing billed (no final-message usage received)';
    console.log(`[${sessionId}] Session ended — ${duration}s, ${record.messagesIn}↑ ${record.messagesOut}↓, ${cost}`);
  };

  // ART-H29 (H28 rec 1): the same one-shot guard, walked at process shutdown.
  // server.js's shutdown() calls cleanup(id, 1001, 'Server shutting down') per
  // session so every row's spend lands in stdout before exit; this routes an
  // outstanding row's end through the SAME ledger-drop guard (an
  // error→close→shutdown triple still prints exactly once — a row the ledger
  // already dropped prints nothing here) and closes the socket at the code and
  // reason server.js's walk passes. No new line shape: shutdown adds the walk,
  // never a second summary template.
  const endOnce = (code, reason) => {
    const wasLedgered = sessions.delete(sessionId);
    if (wasLedgered) logSessionEnd();
    try {
      if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
    } catch { /* ignore */ }
  };
  record.endOnce = endOnce;

  ws.on('close', () => {
    const wasLedgered = sessions.delete(sessionId);
    session.close();
    console.log(`[claude-proxy] Client disconnected (${sessions.size}/${MAX_SESSIONS})`);
    if (wasLedgered) logSessionEnd();
  });

  ws.on('error', (err) => {
    const wasLedgered = sessions.delete(sessionId);
    session.close();
    console.error('[claude-proxy] Socket error:', err.message);
    if (wasLedgered) logSessionEnd();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// GRACEFUL SHUTDOWN
// ═══════════════════════════════════════════════════════════════════════════

function shutdown() {
  console.log('\nShutting down...');
  // ART-H29: mirror of server.js's per-session walk above — every outstanding
  // ledger row gets its pinned summary line through the one-shot guard before
  // the process exits, so the census log is complete on the signal path too.
  for (const [, record] of sessions) {
    record.endOnce(1001, 'Server shutting down');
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
  console.log(`Claude Scene Director Proxy listening on :${PORT}`);
  console.log(`  Model: ${MODEL}`);
  console.log(`  Prices (USD/1M tok): text in ${PRICES.textIn} / out ${PRICES.textOut}`);
  console.log(`  Cost cap: ${SESSION_COST_CAP}¢/session (metered from Anthropic usage, close 4028)`);
  console.log(`  Max sessions: ${MAX_SESSIONS} · rate ${RATE_TOKENS_PER_SEC}/s (burst ${RATE_BUCKET_MAX})`);
  console.log(`  Health: http://localhost:${PORT}/health`);
  console.log(`  Stats:  http://localhost:${PORT}/stats (metered cents per session, metered:false until billed)`);
  console.log(`  Connect via WebSocket for scene direction`);
});
