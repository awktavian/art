/**
 * zke8-omnibus shell.js parseHash(): URL hash is the reproduction recipe, so
 * a hostile hash must not render a garbage picture. parseHash clamped levels,
 * frame (non-negative only), threshold and epsDraw, but left amplitude
 * unclamped above (1e308), frame unbounded above (999999999 loses float
 * precision in the carrier's t*omega term), and seed unbounded in length.
 *
 * parseHash now clamps amplitude to the UI control envelope, caps frame, and
 * truncates overlong seeds (with a note, since a truncated seed names a
 * different picture than the URL spells out).
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  AMPLITUDE_MAX,
  AMPLITUDE_MIN,
  FRAME_MAX,
  SEED_MAX_LENGTH,
  parseHash,
} from "../../patent-portfolio/demos/zke8-omnibus/js/shell.js";

test("amplitude is clamped to the UI envelope", () => {
  assert.equal(parseHash("#amplitude=1e308").values.amplitude, AMPLITUDE_MAX);
  assert.equal(parseHash("#amplitude=100").values.amplitude, AMPLITUDE_MAX);
  assert.equal(parseHash("#amplitude=-5").values.amplitude, AMPLITUDE_MIN);
  assert.equal(parseHash("#amplitude=0.1").values.amplitude, AMPLITUDE_MIN);
  // In-envelope values pass through untouched.
  assert.equal(parseHash("#amplitude=1.5").values.amplitude, 1.5);
  assert.equal(parseHash("#amplitude=3").values.amplitude, 3);
  assert.equal(AMPLITUDE_MIN, 0.25, "the floor is the UI control's own min");
});

test("frame is capped above as well as floored at zero", () => {
  assert.equal(parseHash("#frame=999999999").values.frame, FRAME_MAX);
  assert.equal(parseHash("#frame=-10").values.frame, 0);
  assert.equal(parseHash("#frame=144").values.frame, 144);
  assert.ok(FRAME_MAX <= 1_000_000, "frame cap must keep t*omega in float range");
});

test("an overlong seed is truncated and reported, short seeds are untouched", () => {
  const long = "a".repeat(SEED_MAX_LENGTH + 100);
  const truncated = parseHash("#seed=" + long);
  assert.equal(truncated.values.seed.length, SEED_MAX_LENGTH);
  assert.ok(
    truncated.notes.some((n) => n.includes("seed") && n.includes(String(SEED_MAX_LENGTH))),
    "the truncation must be reported, not silent: " + truncated.notes.join("; ")
  );
  const short = parseHash("#seed=butterfly");
  assert.equal(short.values.seed, "butterfly");
  assert.deepEqual(short.notes, []);
  assert.ok(SEED_MAX_LENGTH <= 256, "seed budget must stay URL-friendly");
});

test("hashFor round-trips the clamped values", () => {
  const clamped = parseHash("#amplitude=1e308&frame=999999999").values;
  const again = parseHash("#amplitude=" + clamped.amplitude + "&frame=" + clamped.frame);
  assert.equal(again.values.amplitude, clamped.amplitude);
  assert.equal(again.values.frame, clamped.frame);
});
