"""Offline regressor for the CFSG group-atlas extractor and its sidecar.

Lane KGF-ART-RISK-809a9a (campaign KG-FEED-1120).

The DONE predicate names this file. It pins the property the downstream reader
actually needs: the provenance sidecar must resolve the pointer that
``modules/describe.js`` calls ``prov.at(node.pointer)`` on for every node the
layout hands it.

Measured before this test existed: the extractor cited only the
``/lieFamilies/<id>/formula`` child of each family. The 16 Lie nodes point at
``/lieFamilies/<id>`` itself (``layout.js`` ``pointer: `/lieFamilies/${id}```),
which the sidecar never cited, so ``describeNode()`` returned
``provenanceCite: null`` for every Lie panel — the "number is never a lie"
module confessed an absence it did not have to. The earlier node test only
required a node pointer to resolve *or to have children*, which masked this.

This file stays offline and host-independent: it reads the committed data
artifacts, never the mutable cfsg checkout, so cfsg's ordinary evolution
cannot make it flaky.
"""
from __future__ import annotations

import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
GROUPS_DIR = REPO_ROOT / "patent-portfolio" / "demos" / "groups"
FAMILIES_PATH = GROUPS_DIR / "data" / "cfsg-families.json"
PROVENANCE_PATH = GROUPS_DIR / "data" / "provenance.json"

# layout.js buildLieNodes skips these non-family keys in data.lieFamilies and
# then points one node per remaining key at "/lieFamilies/<key>".
LIE_POINTER_EXCLUSIONS = {"characteristicRule", "familySet", "tags"}


def _load_json(path: Path):
    assert path.is_file(), f"expected committed artifact, missing: {path}"
    return json.loads(path.read_text(encoding="utf-8"))


def _lie_node_pointers(families) -> list[str]:
    return [
        f"/lieFamilies/{key}"
        for key, family in families["lieFamilies"].items()
        if key not in LIE_POINTER_EXCLUSIONS and isinstance(family, dict)
    ]


def _sporadic_node_pointers(families) -> list[str]:
    """layout.js buildSporadicNodes: names = _carrierEnumeration[i].carrier."""
    carriers = families["sporadics"]
    enumeration = carriers.get("_carrierEnumeration") or []
    names = [row["carrier"] for row in enumeration] or [
        name for name in carriers if not name.startswith("_")
    ]
    return [f"/sporadics/{name}" for name in names]


def test_every_node_pointer_describe_js_asks_for_resolves():
    families = _load_json(FAMILIES_PATH)
    provenance = _load_json(PROVENANCE_PATH)

    assert provenance["source"]["repo"] == "cfsg"
    assert provenance["source"]["commit"] == families["meta"]["sourceCommit"]

    pointers = provenance["pointers"]
    node_pointers = _lie_node_pointers(families) + _sporadic_node_pointers(families)
    # 16 Lie polynomials (incl. Tits) + 26 sporadic carriers, as layout.js
    # builds them. The count is derived from both producers, so this cannot
    # pass by shrinking silently.
    assert len(node_pointers) == 16 + 26, f"node pointer set drifted: {len(node_pointers)}"

    unresolved = [pointer for pointer in node_pointers if pointer not in pointers]
    assert unresolved == [], (
        "every node pointer must resolve in the provenance sidecar; "
        f"unresolved (describeNode would return provenanceCite: null): {unresolved}"
    )

    for pointer in node_pointers:
        row = pointers[pointer]
        assert row["file"].startswith("cfsg/"), f"{pointer}: not a cfsg source cite"
        assert row["line"] >= 1, f"{pointer}: line must be a real source line"
        assert len(row["sha256"]) == 64, f"{pointer}: missing pinned file sha256"
        assert row["quoteKind"] in ("verbatim", "derived"), f"{pointer}: unknown quoteKind"


def test_shipped_carriers_stay_bound_to_one_cfsg_commit():
    families = _load_json(FAMILIES_PATH)
    provenance = _load_json(PROVENANCE_PATH)

    assert families["meta"]["schema"] == "v6-cfsg-atlas-1"
    assert families["meta"]["sourceRepo"] == "cfsg"
    assert families["meta"]["generator"].endswith("extract_cfsg_families.py")

    sha_set = families["meta"]["namedSourceFiles"]
    source_files = provenance["source"]["files"]
    assert sha_set, "namedSourceFiles must anchor the sidecar"
    # main() snapshots namedSourceFiles BEFORE citing /meta in
    # CFSG/Statement.lean, so the sidecar's file set is the data payload's set
    # plus exactly that one late cite. sha equality is asserted for every
    # file both sides name.
    extra = set(source_files) - set(sha_set)
    assert extra == {"CFSG/Statement.lean"}, f"unexpected sha-set drift: {extra}"
    assert set(sha_set) <= set(source_files), "a pinned file vanished from the sidecar"
    for rel in sha_set:
        assert sha_set[rel] == source_files[rel], f"sha mismatch for {rel}"
        assert len(sha_set[rel]) == 64, f"{rel}: sha256 truncated"

    checks = families["meta"]["selfChecks"]
    assert len(checks) >= 15, "internal consistency checks were dropped"
    failing = [c["name"] for c in checks if not c.get("pass")]
    assert failing == [], f"generator self-checks failed: {failing}"


def test_extractor_resolves_commit_without_shell_and_checks_simple_basis(tmp_path: Path):
    import copy
    import importlib.util
    import subprocess

    spec = importlib.util.spec_from_file_location(
        "extract_cfsg_families",
        GROUPS_DIR / "tools" / "extract_cfsg_families.py",
    )
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    tricky = tmp_path / "repo with spaces; $(exit 99)"
    tricky.mkdir()
    assert mod.resolve_source_commit(str(tricky)) is None

    subprocess.run(["git", "-C", str(tricky), "init", "-q"], check=True)
    subprocess.run(
        [
            "git",
            "-C",
            str(tricky),
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "--allow-empty",
            "-q",
            "-m",
            "init",
        ],
        check=True,
    )
    sha = mod.resolve_source_commit(str(tricky))
    assert sha is not None and len(sha) == 40

    families = _load_json(FAMILIES_PATH)
    assert all(c["pass"] for c in mod._self_checks(families))

    broken = copy.deepcopy(families)
    broken["exceptional"]["G2"]["roots"] = [
        r for r in broken["exceptional"]["G2"]["roots"] if r not in ([1, 0], [-1, 0])
    ]
    try:
        mod._self_checks(broken)
    except ValueError as exc:
        assert "G2 root closure" in str(exc)
    else:
        raise AssertionError("expected ValueError when G2 simple basis root is missing")

