/**
 * Realtime Endpoint Resolution — one unified Torus full-duplex authority
 * ======================================================================
 * Single place every realtime voice and scene-director surface resolves its
 * WebSocket and HTTP control endpoint. All external model wrappers and separate
 * provider proxies have been retired; every surface speaks the unified
 * `torus.llm-duplex/1` full-duplex Torus interface:
 *
 *   Local WS:      ws://127.0.0.1:8791/v1/realtime  (or ws://<localHost>:8791/v1/realtime)
 *   Control HTTP:  /app/v1/torus/duplex
 *   Published WS:  wss://kagami-realtime-proxy.fly.dev  (voice relay on Fly.io)
 *
 * There is no silent default. A service with no reachable endpoint for the
 * current origin throws `RealtimeEndpointUnavailable`, which NAMES the service,
 * the origin it was asked for, and the override that would fix it. Direct
 * external model provider hosts (`api.openai.com`, `api.anthropic.com`, etc.)
 * are rejected fail-closed.
 *
 * Override for a private/self-hosted Torus gateway, before this script loads:
 *   <script>window.KAGAMI_REALTIME_ENDPOINTS = { torus: 'wss://torus.example/v1/realtime' };</script>
 */

'use strict';

const TORUS_DUPLEX_PROTOCOL = 'torus.llm-duplex/1';
const TORUS_DUPLEX_PORT = 8791;
const TORUS_DUPLEX_WS_PATH = '/v1/realtime';
const TORUS_DUPLEX_CONTROL_PATH = '/app/v1/torus/duplex';

const EXTERNAL_MODEL_HOSTS = Object.freeze([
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

function isExternalModelHost(hostname) {
  if (typeof hostname !== 'string') return false;
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  return EXTERNAL_MODEL_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
}

class RealtimeEndpointUnavailable extends Error {
  constructor(service, origin, detail) {
    super(
      `realtime endpoint unavailable: service "${service}" has no reachable proxy for origin ` +
        `${origin}. ${detail} Set window.KAGAMI_REALTIME_ENDPOINTS[${JSON.stringify(service)}] ` +
        `(or window.KAGAMI_REALTIME_ENDPOINTS.torus) to a ws:// or wss:// Torus duplex URL to wire one.`
    );
    this.name = 'RealtimeEndpointUnavailable';
    this.service = service;
    this.origin = origin;
  }
}

const REALTIME_SERVICES = {
  // Unified Torus full-duplex realtime relay — realtime-proxy/server.js
  // (local Torus interface on :8791/v1/realtime, published relay on Fly.io).
  voice: {
    localPort: TORUS_DUPLEX_PORT,
    localPath: TORUS_DUPLEX_WS_PATH,
    controlPath: TORUS_DUPLEX_CONTROL_PATH,
    protocol: TORUS_DUPLEX_PROTOCOL,
    deployed: 'wss://kagami-realtime-proxy.fly.dev/v1/realtime',
    detail:
      'The unified Torus full-duplex realtime relay (realtime-proxy/server.js, torus.llm-duplex/1) ' +
      'is deployed as the Fly app "kagami-realtime-proxy".',
  },
  // Unified Torus full-duplex scene director channel — runs on the same
  // local Torus duplex endpoint (:8791/v1/realtime); not exposed publicly on Fly.
  director: {
    localPort: TORUS_DUPLEX_PORT,
    localPath: TORUS_DUPLEX_WS_PATH,
    controlPath: TORUS_DUPLEX_CONTROL_PATH,
    protocol: TORUS_DUPLEX_PROTOCOL,
    deployed: null,
    detail:
      'The unified Torus scene director channel (ws://127.0.0.1:8791/v1/realtime, torus.llm-duplex/1) ' +
      'has no deployed Fly app — realtime-proxy/fly.toml publishes only the voice relay, so it is ' +
      'reachable from localhost only.',
  },
};

function isLocalOrigin(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

/**
 * Resolve the WebSocket URL for a realtime service on the unified Torus
 * full-duplex interface (`torus.llm-duplex/1`).
 *
 * @param {'voice'|'director'} service
 * @param {{ params?: Record<string,string|undefined>, hostname?: string, override?: string }} [opts]
 * @returns {string} an absolute ws:// or wss:// URL
 * @throws {RealtimeEndpointUnavailable} when no endpoint exists for this origin
 * @throws {RangeError} when `service` is not a known service
 * @throws {TypeError} when override is invalid, non-WS, or targets a forbidden external model host
 */
function resolveRealtimeEndpoint(service, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const spec = REALTIME_SERVICES[service];
  if (!spec) {
    throw new RangeError(
      `unknown realtime service ${JSON.stringify(service)} — known services: ${Object.keys(REALTIME_SERVICES).join(', ')}`
    );
  }

  const hostname = options.hostname ?? (typeof location !== 'undefined' ? location.hostname : '');
  const rawConfigured =
    options.override ??
    (typeof window !== 'undefined'
      ? window.KAGAMI_REALTIME_ENDPOINTS?.[service] ?? window.KAGAMI_REALTIME_ENDPOINTS?.torus
      : undefined);

  if (rawConfigured !== undefined && rawConfigured !== null && typeof rawConfigured !== 'string') {
    throw new TypeError(
      `realtime endpoint override for service "${service}" must be a ws:// or wss:// URL string`
    );
  }
  const configured = typeof rawConfigured === 'string' ? rawConfigured.trim() : '';

  let base = configured;
  if (!base) {
    if (isLocalOrigin(hostname)) {
      const localHost = hostname || '127.0.0.1';
      const urlHost = localHost.includes(':') && !localHost.startsWith('[') ? `[${localHost}]` : localHost;
      base = `ws://${urlHost}:${spec.localPort}${spec.localPath}`;
    } else {
      base = spec.deployed;
    }
  }
  if (!base) {
    throw new RealtimeEndpointUnavailable(service, hostname || '(unknown origin)', spec.detail);
  }

  const url = new URL(base);
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new TypeError(
      `realtime endpoint for service "${service}" must use ws:// or wss:// (got "${url.protocol}")`
    );
  }
  if (isExternalModelHost(url.hostname)) {
    throw new TypeError(
      `realtime endpoint for service "${service}" cannot target external model host "${url.hostname}" — ` +
        `route through the unified Torus full-duplex interface (${TORUS_DUPLEX_PROTOCOL})`
    );
  }
  for (const [key, value] of Object.entries(options.params || {})) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  return url.toString();
}

/**
 * Resolve the HTTP(S) `/app/v1/torus/duplex` control/status URL paired with
 * the resolved Torus full-duplex WebSocket endpoint.
 */
function resolveTorusDuplexControlEndpoint(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const service = options.service || 'voice';
  const wsUrl = new URL(resolveRealtimeEndpoint(service, { ...options, params: undefined }));
  wsUrl.protocol = wsUrl.protocol === 'wss:' ? 'https:' : 'http:';
  wsUrl.pathname = TORUS_DUPLEX_CONTROL_PATH;
  wsUrl.search = '';
  return wsUrl.toString();
}

/** Human-readable endpoint description, for status/error UI. Never throws. */
function describeRealtimeEndpoint(service, opts = {}) {
  try {
    return resolveRealtimeEndpoint(service, opts);
  } catch (e) {
    return `(${e.message})`;
  }
}

if (typeof window !== 'undefined') {
  window.resolveRealtimeEndpoint = resolveRealtimeEndpoint;
  window.resolveTorusDuplexControlEndpoint = resolveTorusDuplexControlEndpoint;
  window.describeRealtimeEndpoint = describeRealtimeEndpoint;
  window.RealtimeEndpointUnavailable = RealtimeEndpointUnavailable;
  window.REALTIME_SERVICES = REALTIME_SERVICES;
  window.TORUS_DUPLEX_PROTOCOL = TORUS_DUPLEX_PROTOCOL;
  window.TORUS_DUPLEX_CONTROL_PATH = TORUS_DUPLEX_CONTROL_PATH;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    resolveRealtimeEndpoint,
    resolveTorusDuplexControlEndpoint,
    describeRealtimeEndpoint,
    RealtimeEndpointUnavailable,
    REALTIME_SERVICES,
    TORUS_DUPLEX_PROTOCOL,
    TORUS_DUPLEX_PORT,
    TORUS_DUPLEX_WS_PATH,
    TORUS_DUPLEX_CONTROL_PATH,
    EXTERNAL_MODEL_HOSTS,
    isExternalModelHost,
  };
}
