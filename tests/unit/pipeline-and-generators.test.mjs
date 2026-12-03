/**
 * Deterministic unit tests for pipeline validators, generators, PRNG edge cases,
 * exhale commit-log parser, and zke8-omnibus disagreement-triage estate-law variants.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PRNG } from "../../gen/lib/prng.js";
import {
  evaluateParams,
  generateSeeds,
  generateSparkParams,
} from "../../gen/test-10-seeds.mjs";
import { makeScene } from "../../patent-portfolio/demos/zke8-omnibus/js/ref-render.js";
import { buildSitemap, escapeXml } from "../../scripts/build-discovery.mjs";
import { parseArgv } from "../../scripts/pages-deploy-invariants.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEMO = join(REPO, "patent-portfolio", "demos", "zke8-omnibus");

test("PRNG.int clamps exact 1.0 upper boundary, uniqueInts guards n<=0 and pool cap, and weighted skips non-positive weights", () => {
  const rng = new PRNG("prng-edge-pin");

  for (let i = 0; i < 200; i++) {
    const v = rng.int(4, 8);
    assert.ok(Number.isInteger(v) && v >= 4 && v <= 8, `out of range: ${v}`);
  }
  assert.equal(rng.int(7, 7), 7);

  // Even if a subclass or boundary stream yields next() === 1.0, int(min, max) stays <= max.
  const maxBoundaryRng = Object.create(PRNG.prototype);
  maxBoundaryRng.next = () => 1.0;
  maxBoundaryRng.range = PRNG.prototype.range;
  assert.equal(maxBoundaryRng.int(4, 8), 8);

  // uniqueInts returns [] for non-positive counts or inverted ranges, and caps n at pool size instead of hanging.
  assert.deepEqual(rng.uniqueInts(0, 1, 5), []);
  assert.deepEqual(rng.uniqueInts(-3, 1, 5), []);
  assert.deepEqual(rng.uniqueInts(3, 10, 5), []);
  const uniq = rng.uniqueInts(10, 1, 5);
  assert.equal(uniq.length, 5);
  assert.equal(new Set(uniq).size, 5);
  assert.deepEqual([...uniq].sort((a, b) => a - b), [1, 2, 3, 4, 5]);

  // weighted() must never select zero or negative weights, even when next() === 0 or ~1.
  const zeroStreamRng = Object.create(PRNG.prototype);
  zeroStreamRng.next = () => 0;
  assert.equal(zeroStreamRng.weighted(["zero", "pos", "neg"], [0, 5, -2]), "pos");

  const nearOneRng = Object.create(PRNG.prototype);
  nearOneRng.next = () => 0.9999999999999999;
  assert.equal(nearOneRng.weighted(["a", "b", "zeroTail"], [2, 3, 0]), "b");

  assert.equal(rng.weighted(["a", "b"], [0, -1]), "b");
  assert.equal(rng.weighted([], []), undefined);
});

test("gen/test-10-seeds.mjs generates deterministic in-range Spark seeds and flags sparse parameters", () => {
  const runA = generateSeeds(10, { masterSeed: "spark-10-seed-audit" });
  const runB = generateSeeds(10, { masterSeed: "spark-10-seed-audit" });
  assert.deepEqual(runA, runB, "generateSeeds must be deterministic for a fixed masterSeed");
  assert.equal(runA.length, 10);

  for (const seed of runA) {
    const params = generateSparkParams(seed);
    assert.ok(params.burstCount >= 4 && params.burstCount <= 8);
    assert.ok(params.particleCount >= 100 && params.particleCount <= 200);
    assert.ok(params.energyIntensity >= 0.65 && params.energyIntensity <= 1.0);
    assert.ok(params.trailLength >= 4 && params.trailLength <= 8);
    const evalResult = evaluateParams(params);
    assert.ok(evalResult.score >= 0 && evalResult.score <= 100);
    assert.ok(Array.isArray(evalResult.issues));
  }

  const sparse = evaluateParams({
    burstCount: 2,
    particleCount: 50,
    energyIntensity: 0.4,
    trailLength: 2,
    asymmetry: 0.5,
  });
  assert.equal(sparse.issues.length, 4);
  assert.equal(sparse.score, 60);
});

test("pages-deploy-invariants parseArgv rejects missing or flag-valued --repo and exits 2 on CLI misuse", () => {
  assert.deepEqual(parseArgv([]), { repoDir: REPO });
  assert.deepEqual(parseArgv(["--repo", "/tmp/example"]), { repoDir: resolve("/tmp/example") });
  assert.deepEqual(parseArgv(["--repo=/tmp/example"]), { repoDir: resolve("/tmp/example") });

  for (const bad of [["--repo"], ["--repo", ""], ["--repo", "--check"], ["--repo="]]) {
    assert.throws(() => parseArgv(bad), /--repo/);
  }

  const cli = spawnSync(
    process.execPath,
    [join(REPO, "scripts/pages-deploy-invariants.mjs"), "--repo"],
    { encoding: "utf8" },
  );
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /requires a directory path argument/);
});

test("build-discovery escapeXml escapes special XML characters in sitemap <loc>", () => {
  assert.equal(
    escapeXml(`https://example.com/?a=1&b=<2>"'`),
    "https://example.com/?a=1&amp;b=&lt;2&gt;&quot;&apos;",
  );

  const pagePath = "demo-a'b/index.html";
  const xml = buildSitemap({
    pages: [pagePath],
    fileSet: new Set([pagePath]),
    read: () => "<!doctype html><html><head><title>Demo</title></head><body></body></html>",
  });
  assert.ok(xml.includes("<loc>https://awktavian.github.io/art/demo-a&apos;b/</loc>"));
  assert.ok(!xml.includes("demo-a'b/"), "unescaped apostrophe must not appear in XML <loc>");
});

test("exhale/scripts/generate_data.py parses pipe characters in commit subjects and raises on git errors", () => {
  const py = spawnSync(
    "python3",
    [
      "-I",
      "-c",
      [
        "import importlib.util, pathlib, tempfile",
        `repo = pathlib.Path(${JSON.stringify(REPO)})`,
        "mod_path = repo / 'exhale/scripts/generate_data.py'",
        "spec = importlib.util.spec_from_file_location('exhale_generate_data', mod_path)",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "sep = mod.FIELD_SEP",
        "raw = (",
        "    f'0123456789abcdef0123456789abcdef01234567{sep}01234567{sep}'",
        "    f'feat(router): support A | B | C fallback{sep}2026-11-15 14:30:00 -0800{sep}Tim Jacoby\\n'",
        "    '10\\t2\\tsrc/router.py\\n'",
        "    f'fedcba9876543210fedcba9876543210fedcba98{sep}fedcba98{sep}'",
        "    f'fix: clean edge{sep}2026-11-16 09:05:00 +0000{sep}Bot'",
        ")",
        "commits = mod.parse_commits_from_log(raw)",
        "assert len(commits) == 2, f'expected 2 commits, got {len(commits)}'",
        "assert commits[0]['subject'] == 'feat(router): support A | B | C fallback'",
        "assert commits[0]['timestamp'] == '2026-11-15T14:30:00'",
        "assert commits[0]['type'] == 'feature'",
        "assert commits[0]['additions'] == 10 and commits[0]['deletions'] == 2",
        "with tempfile.TemporaryDirectory() as non_repo:",
        "    raised = False",
        "    try:",
        "        mod.run_git_command(['rev-parse', 'HEAD'], repo_path=pathlib.Path(non_repo))",
        "    except RuntimeError:",
        "        raised = True",
        "    assert raised, 'run_git_command must raise RuntimeError when git exits non-zero'",
      ].join("\n"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(py.status, 0, `python test failed:\n${py.stderr}\n${py.stdout}`);
});

test("disagreement-triage renders variant buffers with estate law when triaging an estate dump", () => {
  const size = 16;
  const seed = "e8-omnibus-1102";
  const estateScene = makeScene("ladder", seed, { field: { amplitude: 1.5, law: "estate" } });
  const houseScene = makeScene("ladder", seed, { field: { amplitude: 1.5, law: "house" } });

  const estateCpu = estateScene.alloc(size, size);
  const estateAll = estateScene.alloc(size, size);
  const houseAll = houseScene.alloc(size, size);

  estateScene.render(size, size, 0, { levels: 4, threshold: 1e-3, epsDraw: 0.02 }, estateCpu);
  estateScene.render(size, size, 0, { levels: 4, threshold: 0, epsDraw: 0.02 }, estateAll);
  houseScene.render(size, size, 0, { levels: 4, threshold: 0, epsDraw: 0.02 }, houseAll);

  // Pick a pixel where estate allLevels differs from house allLevels so a house-law
  // makeScene bug cannot match the estate variant bytes.
  let chosenIdx = -1;
  for (let i = 0; i < size * size; i++) {
    const diffFromHouse =
      estateAll[i * 4] !== houseAll[i * 4] ||
      estateAll[i * 4 + 1] !== houseAll[i * 4 + 1] ||
      estateAll[i * 4 + 2] !== houseAll[i * 4 + 2];
    if (diffFromHouse) {
      chosenIdx = i;
      break;
    }
  }
  assert.ok(chosenIdx >= 0, "expected at least one pixel where estate and house carrier differ");

  const px = chosenIdx % size;
  const py = Math.floor(chosenIdx / size);
  const dir = mkdtempSync(join(tmpdir(), "zke8-estate-law-"));
  try {
    writeFileSync(
      join(dir, "v7-gpu-detail-ladder-estate.json"),
      JSON.stringify({
        kind: "ladder",
        law: "estate",
        seed,
        frame: 0,
        size,
        state: { levels: 4, threshold: 1e-3, epsDraw: 0.02, amplitude: 1.5 },
        detail: [
          {
            idx: chosenIdx,
            px,
            py,
            cpu: [estateCpu[chosenIdx * 4], estateCpu[chosenIdx * 4 + 1], estateCpu[chosenIdx * 4 + 2]],
            gpu: [estateAll[chosenIdx * 4], estateAll[chosenIdx * 4 + 1], estateAll[chosenIdx * 4 + 2]],
          },
        ],
      }),
    );

    const res = spawnSync(
      process.execPath,
      ["tools/disagreement-triage.mjs", "ladder", "estate"],
      {
        cwd: DEMO,
        encoding: "utf8",
        env: { ...process.env, V7_GPU_DETAIL_DIR: dir },
      },
    );
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /\ballLevels\b/, `estate variant should match allLevels:\n${res.stdout}`);
    assert.match(res.stdout, /1\/1 pixels reproduced EXACTLY by a named variant; 0 UNEXPLAINED\./, res.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
