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
    switch (msg.type) {
      case 'action':
        this.onAction({
          character: msg.character,
          action: msg.action,
          emotion: msg.emotion,
          dialogue: msg.dialogue,
          targetX: msg.target_x,
          targetY: msg.target_y
        });
        break;

      case 'audio_cues':
        if (msg.cues && msg.cues.length > 0) {
          this.onAudioCues(msg.cues);
        }
        break;

      case 'title_card':
        this.onTitleCard(msg.text, msg.speaker);
        break;

      case 'camera':
        this.onCamera({
          focus: msg.focus,
          shake: msg.shake
        });
        break;

      case 'beat_complete':
        this.onBeatComplete(msg.scene_beat, msg.tick);
        // Schedule next tick now that this one is done
        if (this.state === 'running') {
          this._scheduleNextTick();
        }
        break;

      case 'error':
        this.onError(new Error(msg.message));
        // Still schedule next tick to keep going
        if (this.state === 'running') {
          this._scheduleNextTick();
        }
        break;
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
