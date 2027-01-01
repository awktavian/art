/**
 * Scene Director Client — Unified Full-Duplex Torus Scene Control
 * ===============================================================
 * Connects to the unified full-duplex Torus realtime interface
 * (`torus.llm-duplex/1`, `ws://127.0.0.1:8791/v1/realtime`) and drives
 * autonomous character behavior with fail-closed CBF barrier checks (`h >= 0`).
 *
 * Usage:
 *   const director = new SceneDirector({
 *     proxyUrl: resolveRealtimeEndpoint('director'),   // lib/realtime-endpoint.js
 *     onAction: (action) => { ... },
 *     onTitleCard: (text, speaker) => { ... },
 *     onAudioCues: (cues) => { ... },
 *     onBeatComplete: (beat) => { ... },
 *   });
 *   await director.connect();
 *   director.start(sceneState);  // begin autonomous loop
 *   director.addEvent({ type: 'user_click', target: 'willie' });
 *   director.stop();
 */

// Private classic-script scope: pages load both realtime clients together.
// Keep documented window and CommonJS exports, not internal wire names.
;(function () {
'use strict';

// ART-H20 door budgets for wire frames — see _handleMessage.
const STR_MAX = 256;
const DIALOGUE_MAX = 10000;
const CUES_MAX = 64;
const TORUS_DUPLEX_PROTOCOL = 'torus.llm-duplex/1';
const TORUS_SLOTS_HEADER = '16:12-16';
const FORBIDDEN_EXTERNAL_HOSTS = Object.freeze([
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

function _boundedStr(v, max) {
  return typeof v === 'string' && v.length <= max ? v : null;
}

function _finiteOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function _isForbiddenExternalHost(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    return FORBIDDEN_EXTERNAL_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
  } catch {
    return false;
  }
}

function _checkCbfBarrier(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return { ok: false, h: null };
  if (msg.cbf_ok === false || msg.torus?.cbf_ok === false || msg.cbf?.ok === false) {
    return { ok: false, h: typeof msg.cbf_h === 'number' ? msg.cbf_h : null };
  }
  const vals = [];
  if (Object.prototype.hasOwnProperty.call(msg, 'cbf_h')) vals.push(msg.cbf_h);
  if (Object.prototype.hasOwnProperty.call(msg, 'h')) vals.push(msg.h);
  if (Object.prototype.hasOwnProperty.call(msg, 'barrier_h')) vals.push(msg.barrier_h);
  if (msg.torus && typeof msg.torus === 'object' && !Array.isArray(msg.torus)) {
    if (Object.prototype.hasOwnProperty.call(msg.torus, 'cbf_h')) vals.push(msg.torus.cbf_h);
    if (Object.prototype.hasOwnProperty.call(msg.torus, 'h')) vals.push(msg.torus.h);
  }
  if (msg.cbf && typeof msg.cbf === 'object' && !Array.isArray(msg.cbf)) {
    if (Object.prototype.hasOwnProperty.call(msg.cbf, 'h')) vals.push(msg.cbf.h);
    if (Object.prototype.hasOwnProperty.call(msg.cbf, 'cbf_h')) vals.push(msg.cbf.cbf_h);
  }
  for (const v of vals) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      return { ok: false, h: typeof v === 'number' ? v : null };
    }
  }
  return { ok: true, h: vals.length > 0 ? vals[vals.length - 1] : null };
}

class SceneDirector {
  constructor(opts = {}) {
    const options = opts && typeof opts === 'object' ? opts : {};
    // Resolve via resolveRealtimeEndpoint('director'), which targets the
    // unified local Torus full-duplex interface (ws://127.0.0.1:8791/v1/realtime)
    // and throws RealtimeEndpointUnavailable off localhost unless configured.
    if (typeof options.proxyUrl !== 'string' || !options.proxyUrl.trim()) {
      throw new TypeError(
        'SceneDirector: opts.proxyUrl is required — resolve it with ' +
          "resolveRealtimeEndpoint('director') from lib/realtime-endpoint.js. " +
          'The unified Torus scene director channel (ws://127.0.0.1:8791/v1/realtime) ' +
          'has no deployed public endpoint, so there is no default that works off localhost.'
      );
    }
    if (_isForbiddenExternalHost(options.proxyUrl)) {
      throw new TypeError(
        'SceneDirector: direct external model endpoints are forbidden — ' +
          `route through the unified Torus full-duplex interface (${TORUS_DUPLEX_PROTOCOL})`
      );
    }
    this.proxyUrl = options.proxyUrl;
    this.protocol = TORUS_DUPLEX_PROTOCOL;

    // Callbacks
    this.onAction = options.onAction || (() => {});
    this.onTitleCard = options.onTitleCard || (() => {});
    this.onAudioCues = options.onAudioCues || (() => {});
    this.onCamera = options.onCamera || (() => {});
    this.onBeatComplete = options.onBeatComplete || (() => {});
    this.onError = options.onError || ((e) => console.error('[SceneDirector]', e));
    this.onStateChange = options.onStateChange || (() => {});

    // Timing
    this.tickIntervalMs = options.tickIntervalMs || 4000; // AI decides every 4 seconds
    this.minTickMs = 2000; // Don't tick faster than this

    // State
    this.ws = null;
    this.state = 'disconnected'; // disconnected | connecting | ready | running
    this.tickNumber = 0;
    this.startTime = 0;
    this.pendingEvents = [];
    this._tickTimer = null;
    this._lastTickTime = 0;
    this._currentSceneState = null;
    this._connectTimeout = null;
    this._rejectConnect = null;
  }

  // ═══════════════════════════════════════════════════════════════════════
  // CONNECTION
  // ═══════════════════════════════════════════════════════════════════════

  async connect() {
    if (this.ws) return;
    this._setState('connecting');

    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        if (this._connectTimeout !== null) {
          clearTimeout(this._connectTimeout);
          this._connectTimeout = null;
        }
        this._rejectConnect = null;
        fn(value);
      };
      this._rejectConnect = (err) => settle(reject, err);

      const ws = new WebSocket(this.proxyUrl);
      this.ws = ws;

      ws.onopen = () => {
        console.log('[SceneDirector] Connected to Torus duplex relay');
        this._setState('ready');
        settle(resolve);
      };

      ws.onmessage = (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch (err) {
          this.onError(err);
          return;
        }
        this._handleMessage(msg);
      };

      ws.onclose = (e) => {
        const code = e?.code ?? 'unknown';
        const reason = e?.reason || '';
        console.log('[SceneDirector] Disconnected');
        if (this.ws === ws) this.ws = null;
        this._setState('disconnected');
        this.stop();
        if (!settled) {
          const detail = reason ? `${code}: ${reason}` : String(code);
          settle(reject, new Error(`Connection closed before open (${detail})`));
        }
      };

      ws.onerror = (e) => {
        this.onError(e);
        if (this.ws === ws && !settled) {
          this.ws = null;
          this._setState('disconnected');
          this.stop();
        }
        settle(reject, e);
      };

      // Timeout
      this._connectTimeout = setTimeout(() => {
        if (!settled && this.state === 'connecting') {
          settle(reject, new Error('Connection timeout'));
          this.disconnect();
        }
      }, 10000);
    });
  }

  disconnect() {
    if (this._connectTimeout !== null) {
      clearTimeout(this._connectTimeout);
      this._connectTimeout = null;
    }
    if (this._rejectConnect) {
      const rejectPending = this._rejectConnect;
      this._rejectConnect = null;
      rejectPending(new Error('Disconnected while connecting'));
    }
    this.stop();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.close(1000, 'Client disconnect');
    }
    this._setState('disconnected');
  }

  // ═══════════════════════════════════════════════════════════════════════
  // SCENE CONTROL
  // ═══════════════════════════════════════════════════════════════════════

  start(initialSceneState) {
    if (this.state !== 'ready') {
      console.warn('[SceneDirector] Cannot start - not ready');
      return;
    }

    this._currentSceneState = initialSceneState;
    this.startTime = Date.now();
    this.tickNumber = 0;
    this._setState('running');

    // First tick immediately
    this._doTick();
  }

  stop() {
    if (this._tickTimer) {
      clearTimeout(this._tickTimer);
      this._tickTimer = null;
    }
    if (this.state === 'running') {
      this._setState('ready');
    }
  }

  pause() {
    if (this._tickTimer) {
      clearTimeout(this._tickTimer);
      this._tickTimer = null;
    }
  }

  resume() {
    if (this.state === 'running' && !this._tickTimer) {
      this._scheduleNextTick();
    }
  }

  // Update scene state from renderer
  updateSceneState(newState) {
    this._currentSceneState = newState;
  }

  // Add an event to be sent with next tick
  addEvent(event) {
    this.pendingEvents.push({
      ...event,
      timestamp: Date.now()
    });
  }

  // ═══════════════════════════════════════════════════════════════════════
  // TICK LOOP
  // ═══════════════════════════════════════════════════════════════════════

  _doTick() {
    if (this.state !== 'running' || !this.ws) return;

    const now = Date.now();
    const elapsed = now - this.startTime;

    // Don't tick too fast
    if (now - this._lastTickTime < this.minTickMs) {
      this._scheduleNextTick();
      return;
    }

    this.tickNumber++;
    this._lastTickTime = now;

    // Build unified Torus duplex tick message
    const tickMsg = {
      type: 'scene_tick',
      protocol: this.protocol,
      torus: {
        protocol: this.protocol,
        slots: TORUS_SLOTS_HEADER,
        cbf_h: 1.0,
      },
      tick_number: this.tickNumber,
      elapsed_ms: elapsed,
      scene_state: this._currentSceneState,
      events: [...this.pendingEvents]
    };

    // Clear pending events
    this.pendingEvents = [];

    // Send to Torus duplex relay
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(tickMsg));
    }

    // Note: next tick is scheduled when beat_complete is received
    // This ensures we wait for AI to finish before asking for more
  }

  _scheduleNextTick() {
    if (this._tickTimer) clearTimeout(this._tickTimer);
    this._tickTimer = setTimeout(() => this._doTick(), this.tickIntervalMs);
  }

  // ═══════════════════════════════════════════════════════════════════════
  // MESSAGE HANDLING
  // ═══════════════════════════════════════════════════════════════════════

  _handleMessage(msg) {
    // ART-H20 event-channel door + fail-closed Torus CBF barrier (h >= 0).
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (typeof msg.protocol === 'string' && msg.protocol !== this.protocol) {
      this.onError(new Error(`Protocol mismatch: expected ${this.protocol}, got ${msg.protocol.slice(0, STR_MAX)}`));
      return;
    }
    const cbf = _checkCbfBarrier(msg);
    if (!cbf.ok || msg.type === 'torus.cbf.refused') {
      this.onError(new Error(`Torus CBF barrier violation (h=${cbf.h}): scene actuation refused`));
      this.disconnect();
      return;
    }

    switch (msg.type) {
      case 'action': {
        const character = _boundedStr(msg.character, STR_MAX);
        const action = _boundedStr(msg.action, STR_MAX);
        if (character === null || action === null) break; // not actionable
        this.onAction({
          character,
          action,
          emotion: _boundedStr(msg.emotion, STR_MAX),
          dialogue: typeof msg.dialogue === 'string' ? msg.dialogue.slice(0, DIALOGUE_MAX) : null,
          targetX: _finiteOrNull(msg.target_x),
          targetY: _finiteOrNull(msg.target_y)
        });
        break;
      }

      case 'audio_cues':
        if (Array.isArray(msg.cues)) {
          const cues = msg.cues
            .slice(0, CUES_MAX)
            .filter((c) => c && typeof c === 'object' && !Array.isArray(c));
          if (cues.length > 0) {
            this.onAudioCues(cues);
          }
        }
        break;

      case 'title_card': {
        const text = _boundedStr(msg.text, STR_MAX);
        if (text === null) break;
        this.onTitleCard(text, _boundedStr(msg.speaker, STR_MAX));
        break;
      }

      case 'camera':
        this.onCamera({
          focus: _boundedStr(msg.focus, STR_MAX),
          shake: typeof msg.shake === 'boolean' ? msg.shake : _finiteOrNull(msg.shake)
        });
        break;

      case 'beat_complete':
        this.onBeatComplete(_boundedStr(msg.scene_beat, STR_MAX), _finiteOrNull(msg.tick));
        // Schedule next tick now that this one is done
        if (this.state === 'running') {
          this._scheduleNextTick();
        }
        break;

      case 'error': {
        const message = _boundedStr(msg.message, STR_MAX);
        this.onError(new Error(message === null ? 'Unknown director error' : message));
        // Still schedule next tick to keep going
        if (this.state === 'running') {
          this._scheduleNextTick();
        }
        break;
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // STATE
  // ═══════════════════════════════════════════════════════════════════════

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.onStateChange(s);
  }
}

// Export
if (typeof window !== 'undefined') {
  window.SceneDirector = SceneDirector;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SceneDirector, TORUS_DUPLEX_PROTOCOL };
}
})();
