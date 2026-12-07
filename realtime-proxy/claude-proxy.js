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
 *   CLAUDE_PROXY_PORT    — default 8767
 *   MAX_FRAME_BYTES      — per-frame door + transport maxPayload for inbound
 *                          scene_tick frames (default 262144; hard max 8388608)
 */

import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import Anthropic from '@anthropic-ai/sdk';
import {
  createDirectorSession,
  evaluateRelayFrame,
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

const { port: PORT, apiKey: API_KEY, model: MODEL, maxFrameBytes: MAX_FRAME_BYTES } = parsedConfig.config;

const anthropic = new Anthropic({ apiKey: API_KEY });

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
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = parseRequestUrl(req.url ?? '/');
  if (parsedUrl?.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'claude-proxy' }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Connect via WebSocket' }));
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
  }
}

wss.on('connection', (ws) => {
  console.log('[claude-proxy] Client connected');

  const session = createDirectorSession({
    send: (payload) => safeWsSend(ws, payload),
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
      await stream.finalMessage();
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
    try {
      if (frame.event.type === 'scene_tick') {
        await session.enqueueTick(frame.event);
      }
    } catch (err) {
      console.error('[claude-proxy] Error:', err.message);
      safeWsSend(ws, { type: 'error', message: err.message });
    }
  });

  ws.on('close', () => {
    session.close();
    console.log('[claude-proxy] Client disconnected');
  });

  ws.on('error', (err) => {
    session.close();
    console.error('[claude-proxy] Socket error:', err.message);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// GRACEFUL SHUTDOWN
// ═══════════════════════════════════════════════════════════════════════════

function shutdown() {
  console.log('\nShutting down...');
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
  console.log(`  Health: http://localhost:${PORT}/health`);
  console.log(`  Connect via WebSocket for scene direction`);
});
