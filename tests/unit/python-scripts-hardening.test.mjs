/**
 * Pinning tests for hardened Python curation and analysis scripts:
 * - arch/analyze.py
 * - amelie/scripts/curate_amelie.py
 * - disciplines/create_industry_model.py
 * - disciplines/create_rubric.py
 * - disciplines/upload_to_gsheets.py
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function runPy(code, envExtra = {}) {
  const res = spawnSync("python3", ["-c", code], {
    cwd: REPO,
    encoding: "utf8",
    env: { ...process.env, ...envExtra },
  });
  return res;
}

test("arch/analyze.py fixes single-line docstring LOC counting, ancestor path exclusion, Swift/core imports, RNG isolation, and CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "arch-analyze-build-test-"));
  try {
    // Note: dir name intentionally contains "build" to verify ancestor path names don't falsely skip files!
    const pkgKagamiCore = join(dir, "packages", "kagami", "core");
    const modA = join(pkgKagamiCore, "alpha");
    const modB = join(pkgKagamiCore, "beta");
    const nestedBuild = join(modA, "build");
    const swiftPkg = join(dir, "packages", "kagami-swift");
    mkdirSync(modA, { recursive: true });
    mkdirSync(modB, { recursive: true });
    mkdirSync(nestedBuild, { recursive: true });
    mkdirSync(swiftPkg, { recursive: true });

    writeFileSync(
      join(modA, "worker.py"),
      [
        '"""Single-line module docstring."""',
        "from kagami.core.beta import helper",
        "x = 1",
        '"""',
        "multi-line",
        "comment block",
        '"""',
        "y = 2",
        "",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(join(nestedBuild, "generated.py"), "z = 999\n".repeat(50), "utf8");
    writeFileSync(join(modB, "helper.py"), "def helper():\n    return 42\n", "utf8");
    writeFileSync(
      join(swiftPkg, "App.swift"),
      "import Kagami\nimport KagamiCore\nlet ok = true\n",
      "utf8",
    );

    const outJson = join(dir, "nested", "out.json");
    const cli = spawnSync(
      "python3",
      [join(REPO, "arch/analyze.py"), "--root", dir, "--output", outJson],
      { encoding: "utf8" },
    );
    assert.equal(cli.status, 0, `analyze.py failed: ${cli.stderr}`);
    const parsed = JSON.parse(readFileSync(outJson, "utf8"));

    // alpha must count 3 real lines (not 0 after single-line docstring, and excluding nested build/generated.py).
    const alphaMod = parsed.coreModules.find((m) => m.id === "alpha");
    assert.ok(alphaMod, "alpha core module missing (ancestor 'build' path may have wrongly excluded it)");
    assert.equal(alphaMod.loc, 3);
    assert.equal(alphaMod.files, 1);

    // Core dependency alpha -> beta must be detected from `from kagami.core.beta import helper`.
    assert.ok(
      parsed.coreDeps.some((d) => d.source === "alpha" && d.target === "beta" && d.count >= 1),
      `expected alpha->beta core dependency, got: ${JSON.stringify(parsed.coreDeps)}`,
    );

    // Missing --root exits non-zero.
    const missing = spawnSync(
      "python3",
      [join(REPO, "arch/analyze.py"), "--root", join(dir, "does-not-exist")],
      { encoding: "utf8" },
    );
    assert.notEqual(missing.status, 0, "missing --root must return nonzero exit code");

    // Unit-check Swift import normalization and compute_hierarchical_layout edge cases + RNG non-mutation.
    const check = runPy(`
import json, math, random, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(join(REPO, "arch"))})
import analyze

swift_file = Path(${JSON.stringify(join(swiftPkg, "App.swift"))})
imports = analyze.extract_swift_imports(swift_file)
assert imports == ["kagami", "kagami_core"], f"bad swift imports: {imports}"

assert analyze.compute_hierarchical_layout([], [], 0, 0) == {}
random.seed(12345)
before = random.getstate()
pos = analyze.compute_hierarchical_layout([{"id": "a", "loc": 10}, {"id": "b", "loc": 5}], [{"source": "a", "target": "b"}], 0, 0)
after = random.getstate()
assert before == after, "compute_hierarchical_layout mutated global random state"
for v in pos.values():
    assert math.isfinite(v["x"]) and math.isfinite(v["y"])
print("OK")
`);
    assert.equal(check.status, 0, check.stderr);
    assert.equal(check.stdout.trim(), "OK");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("amelie/scripts/curate_amelie.py supports --help standalone, validates gallery JSON, and saves atomically in UTF-8", () => {
  const help = spawnSync("python3", [join(REPO, "amelie/scripts/curate_amelie.py"), "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0, `curate_amelie.py --help failed: ${help.stderr}`);
  assert.ok(help.stdout.includes("verify") && help.stdout.includes("--gallery"));

  const dir = mkdtempSync(join(tmpdir(), "amelie-curate-test-"));
  try {
    const galleryPath = join(dir, "nested", "gallery.json");
    const badPath = join(dir, "bad.json");
    writeFileSync(badPath, JSON.stringify({ not_products: true }), "utf8");

    const check = runPy(`
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(join(REPO, "amelie/scripts"))})
import curate_amelie

gp = Path(${JSON.stringify(galleryPath)})
curate_amelie.save_gallery({"meta": {"name": "Amélie"}, "products": [{"id": "1", "name": "Béret"}]}, gp)
loaded = curate_amelie.load_gallery(gp)
assert loaded["meta"]["name"] == "Amélie"
assert loaded["products"][0]["name"] == "Béret"
assert "Amélie" in gp.read_text(encoding="utf-8")

# No leftover temp files in directory
extras = [p.name for p in gp.parent.iterdir() if p.name != "gallery.json"]
assert extras == [], f"stray temp files left behind: {extras}"

try:
    curate_amelie.load_gallery(Path(${JSON.stringify(badPath)}))
    raise AssertionError("expected ValueError for missing products list")
except ValueError:
    pass
print("OK")
`);
    assert.equal(check.status, 0, check.stderr);
    assert.equal(check.stdout.trim(), "OK");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("disciplines scripts support --help standalone, guard curve math, fix average %, and carry no hardcoded user paths", () => {
  for (const script of [
    "disciplines/create_industry_model.py",
    "disciplines/create_rubric.py",
    "disciplines/upload_to_gsheets.py",
  ]) {
    const src = readFileSync(join(REPO, script), "utf8");
    assert.ok(!src.includes("/Users/schizodactyl"), `${script} still contains hardcoded user path`);

    const help = spawnSync("python3", [join(REPO, script), "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0, `${script} --help failed: ${help.stderr}`);
  }

  // upload_to_gsheets --dry-run succeeds offline and reports accurate 70.5% mean.
  const dryRun = spawnSync(
    "python3",
    [join(REPO, "disciplines/upload_to_gsheets.py"), "--dry-run"],
    { encoding: "utf8" },
  );
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.ok(dryRun.stdout.includes("[dry-run]"));

  const check = runPy(`
import math, sys
sys.path.insert(0, ${JSON.stringify(join(REPO, "disciplines"))})
import create_industry_model as cim
import upload_to_gsheets as utg

# Average of [85, 80, 75, 75, 70, 70, 70, 65, 60, 55] is 70.5% (was hardcoded 68%).
assert utg.SUMMARY_DATA[-1][3] == "70.5%", f"unexpected average: {utg.SUMMARY_DATA[-1][3]}"
assert utg.compute_average_pct([]) == "0%"

# Guard speed <= 0, extreme years (no OverflowError), and negative automation deltas.
d_zero = {"current_automation": 0.2, "peak_automation": 0.9, "automation_ceiling": 0.8, "adoption_speed": 0.0}
scen = {"annual_acceleration": 0.5, "adoption_lag_years": 0.0, "economic_friction": 0.9}
val_zero = cim.calculate_automation_curve(d_zero, scen, 2030)
assert math.isfinite(val_zero) and 0.0 <= val_zero <= 1.0

d_fast = {"current_automation": 0.2, "peak_automation": 0.9, "automation_ceiling": 0.85, "adoption_speed": 50.0}
for yr in (1900, 2025, 2030, 99999):
    v = cim.calculate_automation_curve(d_fast, scen, yr)
    assert math.isfinite(v) and 0.0 <= v <= 1.0

assert cim.calculate_headcount_impact(1000, 0.5, 0.2) == 0.0
assert cim.calculate_headcount_impact(-50, 0.2, 0.8) == 0.0
print("OK")
`);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout.trim(), "OK");
});
