/**
 * Voice Overlay — Drop-in voice UI for any art project
 * =====================================================
 * Injects a minimal floating voice toggle + transcript panel.
 * Uses RealtimeVoice + KAGAMI_VOICES for personality.
 *
 * Usage:
 *   <script src="../lib/realtime-endpoint.js"></script>
 *   <script src="../lib/realtime-voice.js"></script>
 *   <script src="../lib/kagami-voices.js"></script>
 *   <script src="../lib/voice-overlay.js"></script>
 *   <script>
 *     VoiceOverlay.init({
 *       project: 'skippy',         // key from PROJECT_VOICES
 *       tools: [...],              // optional function tools
 *       onFunctionCall: (n,a)=>{}, // tool handler
 *     });
 *   </script>
 */

'use strict';

const VoiceOverlay = (() => {
  let voice = null;
  let connected = false;
  let connecting = false;
  let holding = false;
  let elements = {};
  let opts = {};
  let cleanupGlobals = null;

  function isEditableTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target.isContentEditable);
  }

  function createUI() {
    const overlay = document.createElement('div');
    overlay.id = 'voice-overlay';
    overlay.setAttribute('aria-label', 'Voice interaction');
    overlay.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:10000;display:flex;flex-direction:column;align-items:flex-end;gap:8px;pointer-events:none;font-family:system-ui,sans-serif;';

    const btn = document.createElement('button');
    btn.id = 'voice-toggle';
    btn.setAttribute('aria-label', 'Toggle voice (V)');
    btn.style.cssText = 'pointer-events:auto;display:flex;align-items:center;gap:8px;padding:8px 14px;background:rgba(5,5,5,0.85);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,0.08);border-radius:999px;color:rgba(255,255,255,0.5);cursor:pointer;font-family:inherit;font-size:12px;transition:all 233ms;';
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0014 0"/><line x1="12" y1="17" x2="12" y2="21"/><line x1="8" y1="21" x2="16" y2="21"/></svg><span id="voice-status">Voice</span>';

    const transcript = document.createElement('div');
    transcript.id = 'voice-transcript';
    transcript.style.cssText = 'pointer-events:auto;max-width:340px;max-height:180px;overflow-y:auto;background:rgba(5,5,5,0.9);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,0.06);border-radius:8px;padding:8px;display:none;font-size:11px;line-height:1.4;color:rgba(255,255,255,0.5);';

    overlay.appendChild(btn);
    overlay.appendChild(transcript);
    document.body.appendChild(overlay);

    return {
      overlay,
      btn,
      status: btn.querySelector('#voice-status'),
      transcript,
    };
  }

  let transcriptBuffer = '';

  function addLine(text, color) {
    const div = document.createElement('div');
    div.style.cssText = `padding:2px 0;color:${color || 'rgba(255,255,255,0.5)'}`;
    div.textContent = text;
    elements.transcript.appendChild(div);
    elements.transcript.scrollTop = elements.transcript.scrollHeight;
    while (elements.transcript.children.length > 8) elements.transcript.removeChild(elements.transcript.firstChild);
  }

  function updateLast(text) {
    const lines = elements.transcript.querySelectorAll('div');
    const last = lines[lines.length - 1];
    if (last && !last.textContent.startsWith('You:') && !last.textContent.includes('connected')) {
      last.textContent = text;
    } else {
      const div = document.createElement('div');
      div.style.cssText = 'padding:2px 0;color:#ffd878';
      div.textContent = text;
      elements.transcript.appendChild(div);
    }
    elements.transcript.scrollTop = elements.transcript.scrollHeight;
  }

  function onTranscript(text, role) {
    if (role === 'user') { transcriptBuffer = ''; addLine('You: ' + text, '#f0c860'); }
    else { transcriptBuffer += text; updateLast(transcriptBuffer); }
  }

  async function connect() {
    if (typeof window.resolveRealtimeEndpoint !== 'function') {
      throw new Error(
        'VoiceOverlay: lib/realtime-endpoint.js is not loaded. Add ' +
          '<script src="../lib/realtime-endpoint.js"></script> before voice-overlay.js — ' +
          'the overlay will not guess a proxy URL.'
      );
    }
    if (typeof window.buildVoiceConfig !== 'function') {
      throw new Error(
        'VoiceOverlay: lib/kagami-voices.js is not loaded, so no colony persona can be ' +
          'resolved for project "' + opts.project + '". Add ' +
          '<script src="../lib/kagami-voices.js"></script> before voice-overlay.js.'
      );
    }

    const config = window.buildVoiceConfig(opts.project);
    // A generic "helpful voice assistant" default silently replaced the whole
    // colony persona whenever a project key was absent from PROJECT_VOICES, and
    // the page looked like it had connected correctly. Name the gap instead.
    if (!config || !config.voice || !config.instructions) {
      throw new Error(
        'VoiceOverlay: project "' + opts.project + '" has no voice persona in ' +
          'lib/kagami-voices.js (PROJECT_VOICES). Refusing to substitute a generic assistant.'
      );
    }
    const colony = config.colony;

    const proxyUrl = window.resolveRealtimeEndpoint('voice', {
      override: opts.proxyUrl,
      params: { project: opts.project, colony: colony?.colony?.toLowerCase() },
    });

    const currentVoice = new RealtimeVoice({
      proxyUrl,
      voice: config.voice,
      instructions: config.instructions + (opts.extraInstructions ? '\n' + opts.extraInstructions : ''),
      tools: opts.tools || [],
      onTranscript,
      onFunctionCall: opts.onFunctionCall || (() => ({ ok: true })),
      onStateChange: (s) => {
        if (voice !== currentVoice) return;
        if (s === 'disconnected') {
          connected = false;
          connecting = false;
          holding = false;
        }
        elements.overlay.dataset.state = s;
        elements.status.textContent = s === 'ready' ? (colony?.colony || 'Ready')
          : s === 'listening' ? 'Listening...' : s === 'speaking' ? 'Speaking' : 'Voice';
        elements.btn.style.borderColor = s === 'listening' ? (colony?.color || '#f0c860')
          : s === 'speaking' ? '#ffd878' : connected ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.08)';
        elements.btn.style.boxShadow = s === 'listening'
          ? `0 0 16px ${colony?.color || '#f0c860'}40` : 'none';
        elements.transcript.style.display = (s === 'ready' || s === 'listening' || s === 'speaking') ? 'block' : 'none';
      },
      onError: (e) => { addLine('Error: ' + (e.message || e), '#f87171'); },
    });
    voice = currentVoice;

    try {
      await currentVoice.connect();
    } catch (err) {
      if (voice === currentVoice) voice = null;
      throw err;
    }
    connected = true;
    const colony2 = config?.colony;
    addLine(colony2 ? `${colony2.character} (${colony2.colony}) connected. Hold Space to talk.` : 'Connected. Hold Space to talk.', 'rgba(255,255,255,0.35)');
  }

  function releaseHold() {
    if (!holding) return;
    holding = false;
    if (voice) voice.stopListening();
  }

  function disconnect() {
    connecting = false;
    holding = false;
    connected = false;
    if (voice) {
      const active = voice;
      voice = null;
      active.disconnect();
    }
    if (elements.status) elements.status.textContent = 'Voice';
    if (elements.btn) {
      elements.btn.style.borderColor = 'rgba(255,255,255,0.08)';
      elements.btn.style.boxShadow = 'none';
    }
    if (elements.transcript) elements.transcript.style.display = 'none';
  }

  return {
    init(options = {}) {
      if (cleanupGlobals) {
        cleanupGlobals();
        cleanupGlobals = null;
      }
      disconnect();
      const prior = document.getElementById('voice-overlay');
      if (prior && prior.parentNode) prior.parentNode.removeChild(prior);

      opts = options;
      transcriptBuffer = '';
      elements = createUI();

      elements.btn.addEventListener('click', async () => {
        if (connecting) return;
        if (connected) { disconnect(); }
        else {
          connecting = true;
          elements.status.textContent = 'Connecting...';
          try { await connect(); } catch (err) {
            connected = false;
            elements.status.textContent = 'Failed';
            // The old text named :8766 unconditionally, which is wrong on every
            // published page. Report the endpoint that was actually attempted.
            const where = window.describeRealtimeEndpoint
              ? window.describeRealtimeEndpoint('voice', { override: opts.proxyUrl })
              : '(lib/realtime-endpoint.js not loaded)';
            addLine((err?.message || 'Connection failed') + ' — endpoint: ' + where, '#f87171');
          } finally {
            connecting = false;
          }
        }
      });

      const onKeyDown = (e) => {
        if (isEditableTarget(e.target)) return;
        if ((e.key === 'v' || e.key === 'V') && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault(); elements.btn.click(); return;
        }
        if (e.key === ' ' && connected && !holding && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault(); holding = true; if (voice) voice.startListening();
        }
      };

      const onKeyUp = (e) => {
        if (e.key === ' ' && holding) { e.preventDefault(); releaseHold(); }
      };

      const onBlur = () => {
        releaseHold();
      };

      document.addEventListener('keydown', onKeyDown);
      document.addEventListener('keyup', onKeyUp);
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('blur', onBlur);
      }
      cleanupGlobals = () => {
        document.removeEventListener('keydown', onKeyDown);
        document.removeEventListener('keyup', onKeyUp);
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('blur', onBlur);
        }
      };
    },

    get connected() { return connected; },
    get connecting() { return connecting; },
    get voice() { return voice; },
    disconnect,
    sendText(text) { if (connected && voice) voice.sendText(text); },
  };
})();

if (typeof window !== 'undefined') window.VoiceOverlay = VoiceOverlay;
