/**
 * Scene Director Client — AI-Driven Scene Control
 * ================================================
 * Connects to the Claude proxy and drives autonomous character behavior.
 *
 * Usage:
 *   const director = new SceneDirector({
 *     proxyUrl: resolveRealtimeEndpoint('director'),   // lib/realtime-endpoint.js
 *     onAction: (action) => { ... },
 *     onTitleCard: (text, speaker) => { ... },
 *     onAudioCue: (cue) => { ... },
 *     onBeatComplete: (beat) => { ... },
 *   });
 *   await director.connect();
 *   director.start(sceneState);  // begin autonomous loop
 *   director.addEvent({ type: 'user_click', target: 'willie' });
 *   director.stop();
 */

'use strict';

// ART-H20 door budgets for wire frames — see _handleMessage.
const STR_MAX = 256;
const DIALOGUE_MAX = 10000;
const CUES_MAX = 64;

function _boundedStr(v, max) {
  return typeof v === 'string' && v.length <= max ? v : null;
}

function _finiteOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;}

class SceneDirector {
  constructor(opts = {}) {
    const options = opts && typeof opts === 'object' ? opts : {};
    // The scene director has no deployed proxy — realtime-proxy/fly.toml
    // publishes only the voice relay on 8766. A `ws://localhost:8767` default
    // therefore pointed a published page at a port that cannot exist there.
    // Resolve it with resolveRealtimeEndpoint('director'), which throws
    // RealtimeEndpointUnavailable naming the service instead.
    if (typeof options.proxyUrl !== 'string' || !options.proxyUrl.trim()) {
      throw new TypeError(
        'SceneDirector: opts.proxyUrl is required — resolve it with ' +
          "resolveRealtimeEndpoint('director') from lib/realtime-endpoint.js. " +
          'realtime-proxy/claude-proxy.js (port 8767) has no deployed endpoint, ' +
          'so there is no default that works off localhost.'
      );
    }
    this.proxyUrl = options.proxyUrl;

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
        console.log('[SceneDirector] Connected to proxy');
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

    // Build tick message
    const tickMsg = {
      type: 'scene_tick',
      tick_number: this.tickNumber,
      elapsed_ms: elapsed,
      scene_state: this._currentSceneState,
      events: [...this.pendingEvents]
    };

    // Clear pending events
    this.pendingEvents = [];

    // Send to proxy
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
    // ART-H20 event-channel door: nothing is adopted from a non-object frame,
    // and every field is type- and length-checked before it reaches a page
    // callback or DOM sink. Frames arrive through JSON.parse, so the only
    // shapes here are plain data — bound the strings, keep numbers finite.
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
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
  module.exports = { SceneDirector };
}
