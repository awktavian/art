/**
 * URL-state surface audit fence (ART-H19, probe 2 of the hash-state class
 * hunt ART-H18 opened). The audited surface: every file under
 * patent-portfolio/demos/ and gen/ that reads location.hash or parses URL
 * query params into render state. Walked clean at 03acac89:
 *
 *   - patent-portfolio/demos/zke8-omnibus/js/shell.js — parseHash clamps
 *     amplitude to the UI envelope, caps frame, budgets seed (ART-H18);
 *     functional legs live in zke8-shell-hash-hardening.test.mjs.
 *   - patent-portfolio/demos/groups/modules/atlas.js — the hash seed is
 *     collapsed through hashSeedToUint (FNV-1a → uint32) before anything
 *     consumes it, and the module contains no innerHTML at all, so an
 *     unbounded hostile seed string can never reach a DOM sink.
 *   - gen/algorithms/spark/index.html — the `?seed=` query value is adopted
 *     without a length budget, but its only sinks are textContent, an input
 *     value, and the PRNG; the page's one innerHTML template (metadata) never
 *     interpolates the seed.
 *
 * This fence fails when a NEW URL-state surface appears in scope (so it gets
 * audited like these three were), or when one of the three pins below rots.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const AUDITED = new Set([
  join("patent-portfolio", "demos", "zke8-omnibus", "js", "shell.js"),
  join("patent-portfolio", "demos", "groups", "modules", "atlas.js"),
]);

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(js|html|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

test("only the audited files in demos/ and gen/ read location.hash", () => {
  const found = [];
  for (const root of ["patent-portfolio/demos", "gen"]) {
    for (const file of walk(join(REPO, root))) {
      if (readFileSync(file, "utf8").includes("location.hash")) {
        found.push(relative(REPO, file).split(sep).join("/"));
      }
    }
  }
  assert.deepEqual(
    found.sort(),
    [...AUDITED].map((p) => p.split(sep).join("/")).sort(),
    "a new location.hash reader appeared in scope — audit it (clamp numeric knobs to their UI min/max, length-budget string knobs) and add it to AUDITED, or cure it first"
  );
});

test("shell.js keeps its ART-H18 clamps (pin; functional legs elsewhere)", () => {
  const src = readFileSync(
    resolve(REPO, "patent-portfolio/demos/zke8-omnibus/js/shell.js"),
    "utf8"
  );
  assert.match(src, /out\.values\.amplitude = Math\.min\(AMPLITUDE_MAX, Math\.max\(AMPLITUDE_MIN,/);
  assert.match(src, /out\.values\.frame = Math\.min\(FRAME_MAX, Math\.max\(0,/);
  assert.match(src, /out\.values\.seed = raw\.slice\(0, SEED_MAX_LENGTH\)/);
  assert.match(src, /export const AMPLITUDE_MIN = 0\.25/);
  assert.match(src, /export const AMPLITUDE_MAX = 10/);
});

test("atlas.js hash seed is hashed before use and never reaches innerHTML", () => {
  const src = readFileSync(
    resolve(REPO, "patent-portfolio/demos/groups/modules/atlas.js"),
    "utf8"
  );
  // Zero innerHTML anywhere in the module: the raw seed string has no HTML
  // sink to escape into, whatever its length or content.
  assert.equal(src.match(/innerHTML/g), null, "atlas.js must stay innerHTML-free");
  // The one consumption site of the raw URL seed is the FNV-1a hash — the
  // render state only ever sees a uint32 (api.seed >>> 0 at every use).
  const rawSeedSites = src.match(/opts\.seed/g) || [];
  assert.equal(rawSeedSites.length, 1, "exactly one raw-seed consumption site expected, found " + rawSeedSites.length);
  assert.match(src, /hashSeedToUint\(opts\.seed \?\? "cfsg-atlas"\)/);
  assert.match(src, /if \(typeof location === "undefined" \|\| !location\.hash\) return null;/);
});

test("spark page adopts ?seed= only into inert sinks, never the metadata template", () => {
  const src = readFileSync(
    resolve(REPO, "gen/algorithms/spark/index.html"),
    "utf8"
  );
  // Raw seed sinks: textContent (display), input.value, the PRNG argument.
  assert.match(src, /seedDisplay\.textContent = seed;/);
  // The page's single innerHTML template must not interpolate the seed —
  // only generator-derived numbers (burst count, particle count, energy).
  const m = src.match(/metadataEl\.innerHTML = `([\s\S]*?)`;/);
  assert.ok(m, "metadata template not found");
  assert.ok(!m[1].includes("${seed}"), "raw ?seed= reached the innerHTML template");
  assert.ok(!m[1].includes("${params.get"), "raw query read reached the innerHTML template");
});

// ═══════════════════════════════════════════════════════════════════════
// ART-H20 fence upgrade: functional legs. The seed helpers are now exported
// (shell.js exports parseHash for exactly this reason), so the uint32
// collapse and the hash read are PROVED by running them — a 10k-char or
// '__proto__'-shaped hostile seed must collapse into [0, 2^32) — instead of
// only pinning the source text above.
// ═══════════════════════════════════════════════════════════════════════

const atlasModule = () =>
  import(pathToFileURL(resolve(REPO, "patent-portfolio", "demos", "groups", "modules", "atlas.js")).href);

test("atlas.js hashSeedToUint collapses every hostile seed to a uint32 (functional)", async () => {
  const mod = await atlasModule();
  assert.equal(typeof mod.hashSeedToUint, "function", "hashSeedToUint is not exported — functional leg cannot run");
  const hostile = [
    "x".repeat(10_000),
    "constructor",
    "__proto__",
    "toString",
    "",
    "cfsg-atlas",
    "#seed=../../etc/passwd",
    "\u0000nul\u0000",
    "🜁".repeat(512),
  ];
  for (const seed of hostile) {
    const u = mod.hashSeedToUint(seed);
    assert.ok(
      Number.isInteger(u) && u >= 0 && u < 2 ** 32,
      `seed(${JSON.stringify(seed.slice(0, 24))}…) collapsed to ${u}, outside [0, 2^32)`,
    );
  }
  // Determinism: the piece must stay reproducible from its seed.
  assert.equal(mod.hashSeedToUint("cfsg-atlas"), mod.hashSeedToUint("cfsg-atlas"));
  // Non-string inputs are String()-coerced by the function itself, never adopted.
  assert.ok(Number.isInteger(mod.hashSeedToUint(42)) && mod.hashSeedToUint(42) >= 0);
});

test("atlas.js seedFromLocation reads only a hash seed, and collapses onward (functional)", async () => {
  const mod = await atlasModule();
  assert.equal(typeof mod.seedFromLocation, "function", "seedFromLocation is not exported — functional leg cannot run");
  const prior = Object.getOwnPropertyDescriptor(globalThis, "location");
  try {
    // Node reality: no location at all → null (boot uses the default seed).
    delete globalThis.location;
    assert.equal(mod.seedFromLocation(), null);
    // Hash without a seed parameter → null.
    globalThis.location = { hash: "#panel=atlas" };
    assert.equal(mod.seedFromLocation(), null);
    // Hostile seeds come back as strings and collapse to uint32 downstream.
    for (const poison of ["constructor", "__proto__", "x".repeat(10_000)]) {
      globalThis.location = { hash: "#seed=" + encodeURIComponent(poison) };
      const s = mod.seedFromLocation();
      assert.equal(typeof s, "string", `seedFromLocation returned ${typeof s} for ${poison.slice(0, 16)}`);
      assert.equal(s, poison);
      const u = mod.hashSeedToUint(s);
      assert.ok(Number.isInteger(u) && u >= 0 && u < 2 ** 32, "hostile hash seed escaped the uint32 collapse");
    }
    // Percent-decoding is applied, so "#seed=a%20b" yields "a b".
    globalThis.location = { hash: "#seed=a%20b" };
    assert.equal(mod.seedFromLocation(), "a b");
  } finally {
    if (prior) Object.defineProperty(globalThis, "location", prior);
    else delete globalThis.location;
  }
});
