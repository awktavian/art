/**
 * Regression tests for the robo-skip URL-hash state (decodeHashToState).
 *
 * The hash is the one untrusted input channel left once the localStorage /
 * sessionStorage surface was exhausted by ART-H1..H13: a crafted share link
 * (`#s=...&e=...&h=...&stones=...`) is parsed by decodeHashToState() in
 * robo-skip/data.js and adopted verbatim by init() in robo-skip/main.js:
 *   state.scoreRed = hashState.scoreRed; ... state.stones = hashState.stones
 *     .map(s => new E.Stone(s.x, s.y, s.team, ...));
 * The old decoder did score.split('-').map(Number), parseInt(end),
 * parseFloat(x/y) with no validation at all, so:
 *   - `#s=abc-xyz&e=99&h=r`        -> NaN scores / end 99 / NaN stone coords
 *     (NaN propagates into WinProbability.get / physics / saved state)
 *   - `#s=-50-999&e=-3&h=bogus`    -> absurd negative/huge scores, a hammer
 *     value that is neither r nor y silently becoming 'yellow'
 *   - `#...&stones=` + 100k rows   -> unbounded stone count (memory/render DoS)
 *   - `#...&stones=r,1e9,-1e9;...` -> off-sheet / non-finite coordinates
 *
 * The decoder now returns null for a hash whose score, end or hammer is not
 * a well-formed in-range value, and drops (never adopts) any stone that is
 * not a finite, on-sheet coordinate under a real team, capped at the
 * 16 stones a curling end can hold. Well-formed hashes round-trip unchanged
 * (no over-refusal), pinned below.
 */
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadBrowserLib } from "./load-browser-lib.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function loadData() {
  return loadBrowserLib("robo-skip/data.js", {
    localStorage: null,
    fetch: async () => ({ ok: true, json: async () => ({}) }),
  }).RoboSkipData;
}

function hash({ s = "3-2", e = "4", h = "r", stones } = {}) {
  const parts = [`s=${s}`, `e=${e}`, `h=${h}`];
  if (stones !== undefined) parts.push(`stones=${encodeURIComponent(stones)}`);
  return `#${parts.join("&")}`;
}

// ---------------------------------------------------------------------------
// Well-formed hashes round-trip unchanged (no over-refusal).
// ---------------------------------------------------------------------------

test("robo-hash: a well-formed hash decodes to its exact state", () => {
  const data = loadData();
  const state = data.decodeHashToState(
    hash({ stones: "r,0.100,-0.200;y,1.500,0.250" }),
  );
  // JSON comparison: vm-realm objects fail deepEqual's prototype check.
  assert.equal(
    JSON.stringify(state),
    JSON.stringify({
      scoreRed: 3,
      scoreYellow: 2,
      currentEnd: 4,
      hammerTeam: "red",
      stones: [
        { team: "red", x: 0.1, y: -0.2 },
        { team: "yellow", x: 1.5, y: 0.25 },
      ],
    }),
  );
});

test("robo-hash: encodeStateToHash output decodes back (round-trip)", () => {
  const data = loadData();
  const original = {
    scoreRed: 5,
    scoreYellow: 5,
    currentEnd: 7,
    hammerTeam: "yellow",
    stones: [{ team: "red", x: 0, y: 0, active: true }],
  };
  const decoded = data.decodeHashToState(data.encodeStateToHash(original));
  assert.equal(decoded.scoreRed, 5);
  assert.equal(decoded.scoreYellow, 5);
  assert.equal(decoded.currentEnd, 7);
  assert.equal(decoded.hammerTeam, "yellow");
  assert.equal(JSON.stringify(decoded.stones), JSON.stringify([{ team: "red", x: 0, y: 0 }]));
});

// ---------------------------------------------------------------------------
// Malformed score / end / hammer: the whole hash is refused (null).
// ---------------------------------------------------------------------------

test("robo-hash: non-numeric scores are refused, not adopted as NaN", () => {
  const data = loadData();
  assert.equal(data.decodeHashToState(hash({ s: "abc-xyz" })), null);
  assert.equal(data.decodeHashToState(hash({ s: "3" })), null);
  assert.equal(data.decodeHashToState(hash({ s: "3-2-1" })), null);
  assert.equal(data.decodeHashToState(hash({ s: "1e999-2" })), null);
  assert.equal(data.decodeHashToState(hash({ s: "NaN-Infinity" })), null);
});

test("robo-hash: out-of-range scores and ends are refused", () => {
  const data = loadData();
  assert.equal(data.decodeHashToState(hash({ s: "-50-2" })), null);
  assert.equal(data.decodeHashToState(hash({ s: "3-999" })), null);
  // 10 ends x 8 stones max per end is the curling ceiling.
  assert.equal(data.decodeHashToState(hash({ s: "81-0" })), null);
  assert.equal(data.decodeHashToState(hash({ e: "0" })), null);
  assert.equal(data.decodeHashToState(hash({ e: "11" })), null);
  assert.equal(data.decodeHashToState(hash({ e: "abc" })), null);
  assert.equal(data.decodeHashToState(hash({ e: "4.5" })), null);
});

test("robo-hash: a hammer that is neither r nor y is refused, not defaulted", () => {
  const data = loadData();
  assert.equal(data.decodeHashToState(hash({ h: "bogus" })), null);
  assert.equal(data.decodeHashToState(hash({ h: "" })), null);
  assert.equal(data.decodeHashToState(hash({ h: "red" })), null);
  assert.equal(data.decodeHashToState(hash({ h: "y" })).hammerTeam, "yellow");
});

test("robo-hash: missing or empty hashes are refused", () => {
  const data = loadData();
  assert.equal(data.decodeHashToState(""), null);
  assert.equal(data.decodeHashToState("#"), null);
  assert.equal(data.decodeHashToState("#s=1-2" ), null);
  assert.equal(data.decodeHashToState(null), null);
  assert.equal(data.decodeHashToState(undefined), null);
});

// ---------------------------------------------------------------------------
// Stones: only finite, on-sheet coordinates under a real team survive,
// and never more than a curling end can hold (16).
// ---------------------------------------------------------------------------

test("robo-hash: non-finite / junk stone coordinates are dropped, valid ones kept", () => {
  const data = loadData();
  const state = data.decodeHashToState(
    hash({
      stones: "r,NaN,0;y,Infinity,0;r,0,abc;r,0.5,0.5;bogus,0,0;r,1e9,0",
    }),
  );
  assert.equal(JSON.stringify(state.stones), JSON.stringify([{ team: "red", x: 0.5, y: 0.5 }]));
});

test("robo-hash: off-sheet stone coordinates are dropped", () => {
  const data = loadData();
  const state = data.decodeHashToState(
    hash({ stones: "r,100,100;y,-100,-100;r,0,0" }),
  );
  assert.equal(JSON.stringify(state.stones), JSON.stringify([{ team: "red", x: 0, y: 0 }]));
});

test("robo-hash: the stone count is capped at 16 (8 per team)", () => {
  const data = loadData();
  const many = Array.from({ length: 500 }, (_, i) =>
    `${i % 2 ? "y" : "r"},${(i % 10) / 10},${(i % 5) / 10}`,
  ).join(";");
  const state = data.decodeHashToState(hash({ stones: many }));
  assert.equal(state.stones.length, 16);
});

test("robo-hash: an absurdly long hash is refused outright", () => {
  const data = loadData();
  const huge = `#s=1-2&e=3&h=r&stones=${"r,0,0;".repeat(5000)}`;
  assert.equal(data.decodeHashToState(huge), null);
});
