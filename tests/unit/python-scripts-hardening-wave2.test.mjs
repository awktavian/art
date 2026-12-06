/**
 * Node-side offline pinning runner for Wave-2 hardened Python curation/audit scripts:
 * - tim/wardrobe/scripts/download_images.py
 * - jill/wardrobe/scripts/download_images.py
 * - jill/wardrobe/scripts/curate_wardrobe.py
 * - mugs/scripts/validate_and_fix.py
 * - audits/shoot.py
 * - style/scripts/shopping_curator.py
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const HARDENED_PY_SCRIPTS = [
  "tim/wardrobe/scripts/download_images.py",
  "jill/wardrobe/scripts/download_images.py",
  "jill/wardrobe/scripts/curate_wardrobe.py",
  "jill/spring/curate_spring.py",
  "mugs/scripts/curate_gallery.py",
  "mugs/scripts/validate_and_fix.py",
  "audits/shoot.py",
  "style/scripts/shopping_curator.py",
  "patent-portfolio/demos/zke8-omnibus/tools/dump_estate_e8.py",
  "patent-portfolio/demos/zke8-omnibus/tools/gen-estate-seed-vectors.py",
];

test("Hardened Python scripts compile cleanly with py_compile", () => {
  const res = spawnSync(
    "python3",
    ["-m", "py_compile", ...HARDENED_PY_SCRIPTS.map((p) => join(REPO, p))],
    { cwd: REPO, encoding: "utf8" },
  );
  assert.equal(res.status, 0, `py_compile failed:\n${res.stderr}`);
});

test("Offline Python pytest suite passes", () => {
  const res = spawnSync(
    "python3",
    [
      "-m",
      "pytest",
      "-q",
      join(REPO, "tests"),
    ],
    { cwd: REPO, encoding: "utf8" },
  );
  assert.equal(res.status, 0, `pytest failed:\n${res.stdout}\n${res.stderr}`);
});
