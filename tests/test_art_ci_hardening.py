"""Offline regression tests for CI and Python CLI hardening across art."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent


def _load_module(rel_path: str, module_name: str):
    path = REPO / rel_path
    spec = importlib.util.spec_from_file_location(module_name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = mod
    spec.loader.exec_module(mod)
    return mod


def test_curate_spring_path_resolution_and_standalone_cli(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    mod = _load_module("jill/spring/curate_spring.py", "art_ci_curate_spring")

    monkeypatch.delenv("KAGAMI_REPO", raising=False)
    default_pkg = mod.resolve_kagami_packages()
    assert default_pkg.parts[-2:] == ("kagami", "packages")

    custom = tmp_path / "custom-kagami"
    monkeypatch.setenv("KAGAMI_REPO", str(custom))
    assert mod.resolve_kagami_packages() == custom.resolve() / "packages"

    help_res = subprocess.run(
        [sys.executable, "-I", str(REPO / "jill/spring/curate_spring.py"), "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert help_res.returncode == 0, help_res.stderr

    dry_res = subprocess.run(
        [sys.executable, "-I", str(REPO / "jill/spring/curate_spring.py"), "--dry-run"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert dry_res.returncode == 0, dry_res.stderr


def test_curate_gallery_path_confinement_and_standalone_dry_run(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    mod = _load_module("mugs/scripts/curate_gallery.py", "art_ci_curate_gallery")

    monkeypatch.delenv("KAGAMI_REPO", raising=False)
    assert mod.resolve_kagami_packages().parts[-2:] == ("kagami", "packages")

    assert mod.resolve_safe_dest(tmp_path, "kennedy.jpg") == (tmp_path / "kennedy.jpg").resolve()
    assert mod.resolve_safe_dest(tmp_path, "../escape.jpg") is None
    assert mod.resolve_safe_dest(tmp_path, "/etc/passwd") is None
    assert mod.resolve_safe_dest(tmp_path, "sub/mug.jpg") is None
    assert mod.resolve_safe_dest(tmp_path, "bad\x00.jpg") is None

    env = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    env["KAGAMI_REPO"] = str(tmp_path / "nonexistent-kagami")
    dry_res = subprocess.run(
        [sys.executable, "-I", "scripts/curate_gallery.py", "--dry-run"],
        cwd=REPO / "mugs",
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert dry_res.returncode == 0, dry_res.stderr


def test_dump_estate_e8_standalone_cli_and_atomic_write(tmp_path: Path):
    script = REPO / "patent-portfolio/demos/zke8-omnibus/tools/dump_estate_e8.py"
    help_res = subprocess.run(
        [sys.executable, "-I", str(script), "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert help_res.returncode == 0, help_res.stderr

    missing_arg = subprocess.run(
        [sys.executable, "-I", str(script)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert missing_arg.returncode == 2
    assert "IndexError" not in missing_arg.stderr

    mod = _load_module(
        "patent-portfolio/demos/zke8-omnibus/tools/dump_estate_e8.py",
        "art_ci_dump_estate_e8",
    )
    out_file = tmp_path / "nested" / "e8.json"
    mod._atomic_write_json(out_file, {"ok": True, "roots": 240})
    assert json.loads(out_file.read_text(encoding="utf-8")) == {"ok": True, "roots": 240}
    assert list(out_file.parent.glob("*.tmp")) == []


def test_gen_estate_seed_vectors_portable_repo_head_of_and_atomic_write(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    script = REPO / "patent-portfolio/demos/zke8-omnibus/tools/gen-estate-seed-vectors.py"
    source = script.read_text(encoding="utf-8")
    assert 'DEFAULT_REPO = Path("/Users/schizodactyl' not in source

    mod = _load_module(
        "patent-portfolio/demos/zke8-omnibus/tools/gen-estate-seed-vectors.py",
        "art_ci_gen_estate_seed_vectors",
    )

    custom_repo = tmp_path / "kagami-alt"
    monkeypatch.setenv("KAGAMI_REPO", str(custom_repo))
    assert mod.default_kagami_repo() == custom_repo.resolve()

    non_git = tmp_path / "not-a-repo"
    non_git.mkdir()
    assert mod.head_of(non_git) == "unknown"

    git_repo = tmp_path / "git-repo"
    git_repo.mkdir()
    subprocess.run(["git", "-C", str(git_repo), "init", "-q"], check=True)
    subprocess.run(
        [
            "git",
            "-C",
            str(git_repo),
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@e",
            "commit",
            "--allow-empty",
            "-q",
            "-m",
            "init",
        ],
        check=True,
    )
    sha = mod.head_of(git_repo)
    assert len(sha) == 40

    help_res = subprocess.run(
        [sys.executable, "-I", str(script), "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert help_res.returncode == 0, help_res.stderr

    out_file = tmp_path / "vectors" / "seed.json"
    mod._atomic_write_text(out_file, '{"ok": true}\n')
    assert out_file.read_text(encoding="utf-8") == '{"ok": true}\n'
    assert list(out_file.parent.glob("*.tmp")) == []
