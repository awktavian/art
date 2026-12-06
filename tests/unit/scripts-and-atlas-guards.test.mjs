/**
 * Pinning tests for scripts/pages-server.mjs, scripts/complete-metadata.mjs,
 * patent-portfolio/demos/groups/modules/describe.js, and
 * patent-portfolio/demos/groups/tools/extract_cfsg_families.py.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  isNoIndex,
  missingTags,
  pageDescription,
  pathForUrl,
  resolveRelative,
} from "../../scripts/complete-metadata.mjs";
import { gradeArtLegs } from "../../scripts/twin-register.mjs";
import {
  createPagesServer,
  mimeTypes,
  resolvePublishedPath,
} from "../../scripts/pages-server.mjs";
import { makeProvenanceReader } from "../../patent-portfolio/demos/groups/modules/describe.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("pages-server serves .mjs as text/javascript, handles HEAD/405, and returns 400 on malformed URI encoding", async () => {
  assert.equal(mimeTypes[".mjs"], "text/javascript; charset=utf-8");

  const malformed = await resolvePublishedPath("/art/%E0%A4%A");
  assert.equal(malformed.status, 400);
  assert.equal(malformed.filePath, null);

  const traversal = await resolvePublishedPath("/art/%2e%2e/package.json");
  assert.equal(traversal.status, 404);
  assert.equal(traversal.filePath, null);

  const dir = mkdtempSync(join(tmpdir(), "pages-srv-test-"));
  try {
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>ok</title>\n", "utf8");
    writeFileSync(join(dir, "mod.mjs"), "export const x = 1;\n", "utf8");

    const server = createPagesServer({ rootDir: dir, prefix: "/art" });
    await new Promise((res) => server.listen(0, "127.0.0.1", res));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
      const mjsRes = await fetch(`${base}/art/mod.mjs`);
      assert.equal(mjsRes.status, 200);
      assert.equal(mjsRes.headers.get("content-type"), "text/javascript; charset=utf-8");
      assert.equal(await mjsRes.text(), "export const x = 1;\n");

      const headRes = await fetch(`${base}/art/`, { method: "HEAD" });
      assert.equal(headRes.status, 200);
      assert.equal(await headRes.text(), "");
      assert.ok(Number(headRes.headers.get("content-length")) > 0);

      const badUri = await fetch(`${base}/art/%E0%A4%A`);
      assert.equal(badUri.status, 400);
      assert.equal(await badUri.text(), "Bad Request");

      const postRes = await fetch(`${base}/art/`, { method: "POST" });
      assert.equal(postRes.status, 405);
      assert.equal(postRes.headers.get("allow"), "GET, HEAD");
    } finally {
      await new Promise((res) => server.close(res));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("complete-metadata bounds path resolution to repo root, strips query/hash, and parses robots noindex order-independently", () => {
  const fileSet = new Set(["favicon.svg", "orb/hero.png", "s/outside.png", "ers/outside.png"]);

  // Relative traversal above repo root must return null, never slice mid-path.
  assert.equal(resolveRelative("../../../../outside.png", "orb/index.html", fileSet), null);

  // Absolute site URLs strip ?query and #hash and tolerate malformed % without throwing.
  assert.equal(
    resolveRelative("https://awktavian.github.io/art/orb/hero.png?v=2#card", "orb/index.html", fileSet),
    "orb/hero.png",
  );
  assert.equal(
    resolveRelative("https://awktavian.github.io/art/%E0%A4%A", "orb/index.html", fileSet),
    null,
  );
  assert.equal(
    resolveRelative("https://awktavian.github.io/art/../../outside.png", "orb/index.html", fileSet),
    null,
  );

  // pathForUrl handles query/hash, malformed %, and blocks traversal above root.
  assert.equal(pathForUrl("https://awktavian.github.io/art/home/?x=1#top"), "home/index.html");
  assert.equal(pathForUrl("https://awktavian.github.io/art/%E0%A4%A"), null);
  assert.equal(pathForUrl("https://awktavian.github.io/art/../../etc/passwd"), null);

  // isNoIndex matches regardless of attribute order and ignores HTML comments.
  assert.equal(isNoIndex('<meta name="robots" content="noindex">'), true);
  assert.equal(isNoIndex('<meta content="noindex, nofollow" name="robots">'), true);
  assert.equal(isNoIndex('<!-- <meta name="robots" content="noindex"> -->'), false);
  assert.equal(isNoIndex('<meta name="robots" content="index, follow">'), false);

  // Attribute parsing matches quote pairs strictly, ignores comments and data-* attributes,
  // and escapes quotes when emitting og:description.
  const apostropheHtml = [
    "<!doctype html><head>",
    "<title>Estate's Codec</title>",
    '<!-- <meta name="description" content="commented out"> -->',
    '<meta data-name="description" data-content="fake" name="description" content="Ported from the Kagami estate\'s zke8 codec.">',
    '<!-- <link rel="canonical" href="https://awktavian.github.io/art/wrong/"> -->',
    "</head><body></body>",
  ].join("\n");
  assert.equal(pageDescription(apostropheHtml), "Ported from the Kagami estate's zke8 codec.");
  const plan = missingTags({ file: "orb/index.html", source: apostropheHtml, fileSet });
  assert.ok(
    plan.lines.includes(
      '<meta property="og:description" content="Ported from the Kagami estate\'s zke8 codec.">',
    ),
    `og:description must not truncate at apostrophe: ${JSON.stringify(plan.lines)}`,
  );
  assert.ok(
    plan.lines.some((line) => line.includes('rel="canonical"')),
    "commented-out canonical link must not suppress real canonical generation",
  );

  const singleQuotedHtml =
    '<title>Demo</title><meta name="description" content=\'He said "hi" & left.\'>';
  assert.equal(pageDescription(singleQuotedHtml), 'He said "hi" & left.');
  const escapedPlan = missingTags({ file: "orb/index.html", source: singleQuotedHtml, fileSet });
  assert.ok(
    escapedPlan.lines.includes(
      '<meta property="og:description" content="He said &quot;hi&quot; &amp; left.">',
    ),
    `og:description must escape double quotes and bare ampersands: ${JSON.stringify(escapedPlan.lines)}`,
  );
});

test("twin-register honors honest-degradation contract when patents mirror checkout is absent", () => {
  const registerPath = join(REPO, "patent-portfolio", "NEAR-DUPLICATE-TWINS.json");
  const beforeBytes = readFileSync(registerPath, "utf8");
  const missingMirror = join(tmpdir(), `missing-patents-mirror-${process.pid}`);
  const env = { ...process.env, ART_TWIN_MIRROR_REPO: missingMirror };

  const writeRes = spawnSync("node", [join(REPO, "scripts/twin-register.mjs"), "--write"], {
    cwd: REPO,
    env,
    encoding: "utf8",
  });
  assert.notEqual(writeRes.status, 0, "--write must refuse when mirror repo is absent");
  assert.match(writeRes.stderr, /REFUSED --write/);
  assert.doesNotMatch(writeRes.stderr, /fatal: cannot change to/);
  assert.equal(readFileSync(registerPath, "utf8"), beforeBytes, "--write refusal must not clobber register");

  const checkRes = spawnSync("node", [join(REPO, "scripts/twin-register.mjs"), "--check"], {
    cwd: REPO,
    env,
    encoding: "utf8",
  });
  assert.equal(
    checkRes.status,
    0,
    `--check must grade art legs honestly when mirror is absent:\nstdout=${checkRes.stdout}\nstderr=${checkRes.stderr}`,
  );
  assert.match(checkRes.stdout, /UNMEASURED/);
  assert.doesNotMatch(checkRes.stderr, /fatal: cannot change to/);

  // gradeArtLegs still catches drifted art pins even when mirror is unavailable.
  const committed = JSON.parse(beforeBytes);
  const tampered = structuredClone(committed);
  tampered.pairs[0].art.sha256 = "0".repeat(64);
  const issues = gradeArtLegs(tampered, committed);
  assert.ok(issues.length > 0, "gradeArtLegs must reject drifted art sha256");
});

test("site-quality workflow keys push concurrency by sha and gates all tracked Python scripts and pytest", () => {
  const workflow = readFileSync(join(REPO, ".github/workflows/site-quality.yml"), "utf8");
  assert.match(
    workflow,
    /group:\s*art-site-quality-\$\{\{\s*github\.event_name == 'push' && github\.sha \|\| github\.ref\s*\}\}/,
    "main push verdicts must be sha-keyed to prevent concurrency eviction",
  );
  assert.match(workflow, /python3 -m py_compile/, "CI must py_compile tracked Python scripts");
  assert.match(workflow, /python3 -m pytest -q tests\//, "CI must execute full tests/ pytest suite");
});

test("describe.js makeProvenanceReader rejects Object.prototype keys across has/at/cite", () => {
  const prov = makeProvenanceReader({
    source: { repo: "cfsg", commit: "deadbeef" },
    pointers: {
      "/lieFamilies/ordA": { file: "cfsg/CFSG/OrderDefs.lean", line: 42, attribution: "asserted" },
    },
  });

  assert.equal(prov.has("/lieFamilies/ordA"), true);
  assert.equal(prov.cite("/lieFamilies/ordA"), "cfsg/CFSG/OrderDefs.lean:42");

  for (const protoKey of ["toString", "constructor", "__proto__", "valueOf", "hasOwnProperty"]) {
    assert.equal(prov.has(protoKey), false, `has(${protoKey}) must be false`);
    assert.equal(prov.at(protoKey), null, `at(${protoKey}) must be null`);
    assert.equal(prov.cite(protoKey), null, `cite(${protoKey}) must be null`);
  }
});

test("extract_cfsg_families.py resolves git HEAD without a shell and enforces simple-basis presence in _self_checks", () => {
  const py = spawnSync(
    "python3",
    [
      "-I",
      "-c",
      [
        "import copy, importlib.util, json, pathlib, subprocess, tempfile",
        `repo = pathlib.Path(${JSON.stringify(REPO)})`,
        "mod_path = repo / 'patent-portfolio/demos/groups/tools/extract_cfsg_families.py'",
        "spec = importlib.util.spec_from_file_location('extract_cfsg_families', mod_path)",
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "with tempfile.TemporaryDirectory() as tmp:",
        "    tricky = pathlib.Path(tmp) / 'dir with spaces; $(exit 99)'",
        "    tricky.mkdir()",
        "    assert mod.resolve_source_commit(str(tricky)) is None",
        "    subprocess.run(['git', '-C', str(tricky), 'init', '-q'], check=True)",
        "    subprocess.run(['git', '-C', str(tricky), '-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '--allow-empty', '-q', '-m', 'init'], check=True)",
        "    sha = mod.resolve_source_commit(str(tricky))",
        "    assert sha is not None and len(sha) == 40, f'unexpected sha: {sha}'",
        "families = json.loads((repo / 'patent-portfolio/demos/groups/data/cfsg-families.json').read_text(encoding='utf-8'))",
        "checks = mod._self_checks(families)",
        "assert all(c['pass'] for c in checks)",
        "broken = copy.deepcopy(families)",
        "broken['exceptional']['G2']['roots'] = [r for r in broken['exceptional']['G2']['roots'] if r not in ([1, 0], [-1, 0])]",
        "raised = False",
        "try:",
        "    mod._self_checks(broken)",
        "except ValueError:",
        "    raised = True",
        "assert raised, '_self_checks must fail when a simple basis root pair is missing'",
      ].join("\n"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(py.status, 0, `python regressor failed:\n${py.stderr}\n${py.stdout}`);
});
