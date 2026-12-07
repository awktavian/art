/**
 * CostMeter — session cost from the provider's own usage block.
 *
 * Extracted from server.js so it can be exercised without a live upstream, an
 * API key, or a listening socket. Both proxies import it (server.js via
 * record() on OpenAI `response.done` events, claude-proxy.js via recordUsage()
 * on the usage block the Anthropic SDK reports on a stream's final message);
 * there is no second copy and no second meter.
 */

// ═══════════════════════════════════════════════════════════════════════════
// COST METERING — from the provider's own usage block, never estimated
// ═══════════════════════════════════════════════════════════════════════════
//
// This used to be `estimateCostCents(msg)`: 0.3¢ per audio delta, 0.1¢ per
// input chunk, 0.02¢ for anything unrecognised — invented numbers with no
// relationship to what the session actually cost, published through /stats as
// `totalCostCents` and used to enforce SESSION_COST_CAP. A cap enforced on a
// fabricated number caps nothing.
//
// The OpenAI Realtime API reports real token counts on `response.done`:
//
//   response.usage = {
//     input_tokens, output_tokens, total_tokens,
//     input_token_details:  { text_tokens, audio_tokens, cached_tokens },
//     output_token_details: { text_tokens, audio_tokens },
//   }
//
// CostMeter accumulates those, priced by the REALTIME_PRICE_* environment for
// the configured model. The Anthropic Messages API reports the same two
// aggregate fields (input_tokens / output_tokens, no modality split) on the
// final message of a stream; claude-proxy.js feeds that block to recordUsage()
// directly, priced by the CLAUDE_PRICE_* environment — one accumulation path,
// one price model, two event shapes. Until the first billed usage arrives a
// session's metered cost is 0 because nothing has been billed yet — that is a
// fact, not a placeholder, and `metered` on each stats row says so explicitly.

const PRICE_KEYS = ['textIn', 'textOut', 'audioIn', 'audioOut'];

function validatePrices(prices) {
  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) {
    throw new TypeError('CostMeter: prices must be an object with textIn, textOut, audioIn, audioOut');
  }
  const clean = {};
  for (const key of PRICE_KEYS) {
    const v = prices[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new TypeError(`CostMeter: prices.${key} must be a finite non-negative number (got ${String(v)})`);
    }
    clean[key] = v;
  }
  return Object.freeze(clean);
}

function splitModalityTokens(details, aggregate) {
  const detailsObj = details && typeof details === 'object' && !Array.isArray(details) ? details : null;
  const rawText = detailsObj ? num(detailsObj.text_tokens, null) : null;
  const rawAudio = detailsObj ? num(detailsObj.audio_tokens, null) : null;
  const agg = num(aggregate, null);
  const measured = rawText !== null || rawAudio !== null || agg !== null;

  if (!measured) return { text: 0, audio: 0, measured: false };
  if (rawText !== null && rawAudio !== null) return { text: rawText, audio: rawAudio, measured: true };
  if (rawAudio !== null) {
    // Only audio_tokens was reported in the split: never also bill the full
    // aggregate as text (which would double-count the audio tokens).
    return { text: agg !== null ? Math.max(0, agg - rawAudio) : 0, audio: rawAudio, measured: true };
  }
  if (rawText !== null) return { text: rawText, audio: 0, measured: true };
  // Neither split field was reported: fall back to the aggregate, priced as text.
  return { text: agg, audio: 0, measured: true };
}

class CostMeter {
  constructor(prices) {
    this.prices = validatePrices(prices);
    this.cents = 0;
    this.responses = 0;
    this.tokens = { textIn: 0, textOut: 0, audioIn: 0, audioOut: 0 };
  }

  /** True when at least one billed response has been metered. */
  get metered() {
    return this.responses > 0;
  }

  /**
   * Record an upstream OpenAI message. Returns true when it carried real usage.
   * Anything without a `response.done` event or a usage block contributes
   * nothing — no invented charge. The arithmetic lives in recordUsage().
   */
  record(parsed) {
    if (!parsed || typeof parsed !== 'object' || parsed.type !== 'response.done') return false;
    return this.recordUsage(parsed.response?.usage ?? parsed.usage);
  }

  /**
   * Record a bare usage block — the shape the Anthropic Messages SDK reports on
   * a stream's final message ({ input_tokens, output_tokens }, no modality
   * split, so both aggregates price as text). Fails closed like record(): a
   * non-object, an empty block, or one whose token fields are all missing,
   * non-numeric or negative bills nothing.
   */
  recordUsage(usage) {
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return false;

    const input = splitModalityTokens(usage.input_token_details, usage.input_tokens);
    const output = splitModalityTokens(usage.output_token_details, usage.output_tokens);
    if (!input.measured && !output.measured) return false;

    const textIn = input.text;
    const audioIn = input.audio;
    const textOut = output.text;
    const audioOut = output.audio;

    this.tokens.textIn += textIn;
    this.tokens.audioIn += audioIn;
    this.tokens.textOut += textOut;
    this.tokens.audioOut += audioOut;
    this.responses++;

    const usd =
      (textIn * this.prices.textIn +
        audioIn * this.prices.audioIn +
        textOut * this.prices.textOut +
        audioOut * this.prices.audioOut) /
      1_000_000;
    this.cents += usd * 100;
    return true;
  }
}

function num(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export { CostMeter, num };
