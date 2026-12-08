/**
 * Realtime Voice Client — Shared library for voice interaction
 * =============================================================
 * Connects to the OpenAI Realtime proxy resolved by lib/realtime-endpoint.js
 * and provides a clean API for:
 *   - Push-to-talk microphone capture
 *   - Audio playback of AI responses
 *   - Text transcript callbacks
 *   - Function call routing (for tool integration)
 *
 * Used by: Robo-Skip (voice coaching), Kagami Code Map (voice exploration)
 *
 * Usage:
 *   const voice = new RealtimeVoice({
 *     proxyUrl: resolveRealtimeEndpoint('voice', { params: { project: 'robo-skip' } }),
 *     onTranscript: (text, role) => { ... },
 *     onFunctionCall: (name, args) => { ... },
 *     tools: [{ name, description, parameters }],
 *     instructions: 'You are a curling strategy coach...',
 *   });
 *   await voice.connect();
 *   voice.startListening();   // begin mic capture
 *   voice.stopListening();    // commit audio buffer
 *   voice.disconnect();
 */

'use strict';

// ART-H20 door budgets for realtime wire frames — see _handleMessage.
const STR_MAX = 256;
const TRANSCRIPT_MAX = 65536;
const AUDIO_DELTA_MAX = 262144;   // base64 chars (~192 KiB of PCM16 per delta)
const FN_ARGS_MAX = 65536;

class RealtimeVoice {
  constructor(opts = {}) {
    const options = opts && typeof opts === 'object' ? opts : {};
    // No defaults for the two options that decide WHO you are talking to.
    // `ws://localhost:8766` as a fallback proxyUrl meant a published page
    // silently dialled a port that only exists on a developer's laptop, and
    // reported "Connection failed" rather than "no endpoint configured".
    // `alloy` as a fallback voice silently replaced the project's colony voice
    // (lib/kagami-voices.js) whenever that config failed to load, so a missing
    // persona was indistinguishable from Kagami's own.
    if (typeof options.proxyUrl !== 'string' || !options.proxyUrl.trim()) {
      throw new TypeError(
        'RealtimeVoice: opts.proxyUrl is required — resolve it with ' +
          "resolveRealtimeEndpoint('voice', ...) from lib/realtime-endpoint.js. " +
          'There is no localhost default: a published page cannot reach :8766.'
      );
    }
    if (typeof options.voice !== 'string' || !options.voice.trim()) {
      throw new TypeError(
        'RealtimeVoice: opts.voice is required — it comes from the project entry in ' +
          'lib/kagami-voices.js (PROJECT_VOICES → colony → voice). Refusing to ' +
          'substitute a default persona for a missing one.'
      );
    }
    this.proxyUrl = options.proxyUrl;
    this.instructions = options.instructions || '';
    this.tools = options.tools || [];
    this.voice = options.voice;

    // Callbacks
    this.onTranscript = options.onTranscript || (() => {});
    this.onFunctionCall = options.onFunctionCall || (() => {});
    this.onStateChange = options.onStateChange || (() => {});
    this.onError = options.onError || ((e) => console.error('[RealtimeVoice]', e));
    this.onCostUpdate = options.onCostUpdate || (() => {});

    // State
    this.ws = null;
    this.audioCtx = null;
    this.mediaStream = null;
    this.processor = null;
    this.state = 'disconnected'; // disconnected | connecting | ready | listening | speaking
    this.sessionId = null;
    this._audioQueue = [];
    this._playing = false;
    this._playbackCtx = null;
    this._playbackSource = null;
    this._startingMic = false;
    this._micRequestId = 0;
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
        console.log('[RealtimeVoice] Connected to proxy');
      };

      ws.onmessage = (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch (err) {
          this.onError(err);
          return;
        }
        this._handleMessage(msg, () => settle(resolve));
      };

      ws.onclose = (e) => {
        const code = e?.code ?? 'unknown';
        const reason = e?.reason || '';
        console.log(`[RealtimeVoice] Disconnected: ${code} ${reason}`);
        if (this.ws === ws) this.ws = null;
        this._setState('disconnected');
        this._cleanup();
        if (!settled) {
          const detail = reason ? `${code}: ${reason}` : String(code);
          settle(reject, new Error(`Connection closed before ready (${detail})`));
        }
      };

      ws.onerror = (e) => {
        this.onError(e);
        if (this.ws === ws && !settled) {
          this.ws = null;
          this._setState('disconnected');
          this._cleanup();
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
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.close(1000, 'Client disconnect');
    }
    this._cleanup();
    this._setState('disconnected');
  }

  // ═══════════════════════════════════════════════════════════════════════
  // MICROPHONE CAPTURE
  // ═══════════════════════════════════════════════════════════════════════

  async startListening() {
    if (this.state !== 'ready' || this._startingMic) return;

    this._startingMic = true;
    const reqId = ++this._micRequestId;
    let stream = null;
    let audioCtx = null;
    let processor = null;

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { sampleRate: 24000, channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });

      // Cancel cleanly if stopListening() or disconnect() ran while getUserMedia was pending.
      if (reqId !== this._micRequestId || this.state !== 'ready' || !this.ws) {
        if (stream && typeof stream.getTracks === 'function') {
          stream.getTracks().forEach(t => t.stop());
        }
        return;
      }

      audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
      const source = audioCtx.createMediaStreamSource(stream);

      // ScriptProcessor for raw PCM (AudioWorklet would be ideal but this is simpler)
      processor = audioCtx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (e) => {
        if (this.state !== 'listening' || !this.ws) return;
        const float32 = e.inputBuffer.getChannelData(0);
        const int16 = this._float32ToInt16(float32);
        const base64 = this._arrayBufferToBase64(int16.buffer);
        this._send({ type: 'input_audio_buffer.append', audio: base64 });
      };

      source.connect(processor);
      processor.connect(audioCtx.destination);

      this.mediaStream = stream;
      this.audioCtx = audioCtx;
      this.processor = processor;
      this._setState('listening');
    } catch (err) {
      if (processor) {
        try { processor.disconnect(); } catch { /* ignore */ }
      }
      if (audioCtx) {
        audioCtx.close().catch(() => {});
      }
      if (stream && typeof stream.getTracks === 'function') {
        stream.getTracks().forEach(t => t.stop());
      }
      this.onError(err);
    } finally {
      if (reqId === this._micRequestId) {
        this._startingMic = false;
      }
    }
  }

  stopListening() {
    if (this._startingMic) {
      this._micRequestId++;
      this._startingMic = false;
      return;
    }
    if (this.state !== 'listening') return;

    this._micRequestId++;
    // Stop mic
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(t => t.stop());
      this.mediaStream = null;
    }
    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }

    // Commit the audio buffer and request a response
    this._send({ type: 'input_audio_buffer.commit' });
    this._send({ type: 'response.create' });

    this._setState('ready');
  }

  // Send a text message instead of audio
  sendText(text) {
    if (!this.ws || this.state === 'disconnected' || this.state === 'connecting') return;

    this._send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text }],
      },
    });
    this._send({ type: 'response.create' });
  }

  // ═══════════════════════════════════════════════════════════════════════
  // MESSAGE HANDLING
  // ═══════════════════════════════════════════════════════════════════════

  _handleMessage(msg, connectResolve) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    switch (msg.type) {
      // Proxy session created → configure the session
      case 'proxy.session.created':
        // ART-H20: adopt only a bounded string — a non-string id would be
        // interpolated into proxy URLs and logs downstream.
        this.sessionId = typeof msg.session_id === 'string' && msg.session_id.length <= STR_MAX
          ? msg.session_id : null;
        this._configureSession();
        this._setState('ready');
        if (connectResolve) connectResolve();
        break;

      // Metered cost update from proxy (after upstream response.done usage)
      case 'proxy.session.cost':
        this.onCostUpdate(msg);
        break;

      // Rate limited by proxy
      case 'proxy.rate_limited':
        console.warn(`[RealtimeVoice] Rate limited, retry in ${Number.isFinite(msg.retry_after_ms) ? msg.retry_after_ms : 0}ms`);
        break;

      // Cost limit hit
      case 'proxy.session.cost_limit':
        this.onError(new Error(`Session cost limit: ${Number.isFinite(msg.cost_cents) ? msg.cost_cents : 'unknown'}¢ / ${Number.isFinite(msg.limit_cents) ? msg.limit_cents : 'unknown'}¢`));
        this.disconnect();
        break;

      // Session created/updated by OpenAI
      case 'session.created':
      case 'session.updated':
        break;

      // Audio response
      case 'response.audio.delta':
        if (typeof msg.delta === 'string' && msg.delta.length <= AUDIO_DELTA_MAX) {
          this._queueAudio(msg.delta);
        }
        break;

      // Text transcript of AI response
      case 'response.audio_transcript.delta':
        if (typeof msg.delta === 'string' && msg.delta.length <= TRANSCRIPT_MAX) {
          this.onTranscript(msg.delta, 'assistant');
        }
        break;

      case 'response.text.delta':
        if (typeof msg.delta === 'string' && msg.delta.length <= TRANSCRIPT_MAX) {
          this.onTranscript(msg.delta, 'assistant');
        }
        break;

      // User speech transcript
      case 'conversation.item.input_audio_transcription.completed':
        if (typeof msg.transcript === 'string' && msg.transcript.length <= TRANSCRIPT_MAX) {
          this.onTranscript(msg.transcript, 'user');
        }
        break;

      // Function call
      case 'response.function_call_arguments.done':
        this._handleFunctionCall(msg);
        break;

      // Response done
      case 'response.done':
        if (this.state === 'speaking') {
          this._setState('ready');
        }
        break;

      // Error from OpenAI
      case 'error':
        this.onError(new Error(typeof msg.error?.message === 'string'
          ? msg.error.message.slice(0, STR_MAX) : 'Unknown error'));
        break;
    }
  }

  _configureSession() {
    const config = {
      type: 'session.update',
      session: {
        modalities: ['text', 'audio'],
        voice: this.voice,
        input_audio_format: 'pcm16',
        output_audio_format: 'pcm16',
        input_audio_transcription: { model: 'whisper-1' },
        turn_detection: null, // manual push-to-talk
      },
    };

    if (this.instructions) {
      config.session.instructions = this.instructions;
    }

    if (this.tools.length > 0) {
      config.session.tools = this.tools.map(t => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }));
    }

    this._send(config);
  }

  async _handleFunctionCall(msg) {
    // ART-H20 door: a tool frame is actionable only when its identity fields
    // are bounded strings; the page tool surface never sees wire objects, and
    // a non-object parsed payload collapses to {} (the documented contract).
    const m = msg && typeof msg === 'object' ? msg : {};
    const call_id = typeof m.call_id === 'string' && m.call_id.length <= STR_MAX ? m.call_id : null;
    const name = typeof m.name === 'string' && m.name.length <= STR_MAX ? m.name : null;
    if (call_id === null || name === null) return;
    const argsStr = typeof m.arguments === 'string' && m.arguments.length <= FN_ARGS_MAX ? m.arguments : '{}';
    let args = {};
    try {
      const parsed = JSON.parse(argsStr);
      args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { /* empty */ }

    let output;
    try {
      const result = await this.onFunctionCall(name, args);
      output = result ?? { ok: true };
    } catch (err) {
      this.onError(err);
      const message = err && typeof err.message === 'string' ? err.message : String(err);
      output = { ok: false, error: message };
    }

    // Return function result to the conversation
    this._send({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id,
        output: JSON.stringify(output),
      },
    });
    this._send({ type: 'response.create' });
  }

  // ═══════════════════════════════════════════════════════════════════════
  // AUDIO PLAYBACK
  // ═══════════════════════════════════════════════════════════════════════

  _queueAudio(base64) {
    let binary;
    try {
      binary = atob(base64);
    } catch (err) {
      // ART-H20: invalid base64 must surface as an error, never throw out of
      // the socket handler where the page sees an uncaught event-loop failure.
      this.onError(new Error('Malformed audio delta on realtime channel'));
      return;
    }
    if (binary.length === 0) return;
    if (binary.length % 2 !== 0) {
      this.onError(new Error('Malformed audio delta on realtime channel'));
      return;
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const int16 = new Int16Array(bytes.buffer);
    this._audioQueue.push(int16);
    this._playNext();
  }

  async _playNext() {
    if (this._playing || this._audioQueue.length === 0) return;
    this._playing = true;
    this._setState('speaking');

    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
    this._playbackCtx = ctx;

    try {
      while (this._audioQueue.length > 0 && this._playbackCtx === ctx && this.state !== 'disconnected') {
        const int16 = this._audioQueue.shift();
        if (!int16 || int16.length === 0) continue;
        const float32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;

        const buffer = ctx.createBuffer(1, float32.length, 24000);
        buffer.getChannelData(0).set(float32);

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        this._playbackSource = source;
        source.start();

        await new Promise(resolve => { source.onended = resolve; });
        if (this._playbackSource === source) this._playbackSource = null;
      }
    } finally {
      if (this._playbackCtx === ctx) {
        this._playbackCtx = null;
        this._playbackSource = null;
        this._playing = false;
      }
      await ctx.close().catch(() => {});
      if (this.state === 'speaking' && !this._playing) {
        this._setState('ready');
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // UTILS
  // ═══════════════════════════════════════════════════════════════════════

  _send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.onStateChange(s);
  }

  _cleanup() {
    this._micRequestId++;
    this._startingMic = false;
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(t => t.stop());
      this.mediaStream = null;
    }
    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this._playbackSource) {
      const src = this._playbackSource;
      this._playbackSource = null;
      try {
        if (typeof src.stop === 'function') src.stop();
      } catch { /* ignore */ }
    }
    if (this._playbackCtx) {
      const pctx = this._playbackCtx;
      this._playbackCtx = null;
      pctx.close().catch(() => {});
    }
    this._audioQueue = [];
    this._playing = false;
  }

  _float32ToInt16(float32) {
    const int16 = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    }
    return int16;
  }

  _arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }
}

// Export for both module and script contexts
if (typeof window !== 'undefined') {
  window.RealtimeVoice = RealtimeVoice;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { RealtimeVoice };
}
