#!/usr/bin/env python3
"""Visual inspection rig: screenshot every app page via headless Chromium.

Usage: python3 audits/shoot.py [--base http://localhost:8899] [--out audits/shots]
                               [--width 1440] [--height 900] [--scale 0.5]
                               [--settle 2.5] [page ...]
Pages default to every top-level dir with an index.html plus 'apps' and 'home'.
Writes <out>/<name>.png (downscaled for review) and a shoot-log.json with
per-page load errors and console errors — broken pages are part of the audit.
"""
import argparse
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SKIP = {
    "audits", "fonts", "scripts", "workspace", "node_modules", "shared",
    "lib", "assets", ".git", ".github", ".vercel", "kagami-validation-matrix",
    "shiba",
}


def is_safe_http_url(url: str) -> bool:
    if not isinstance(url, str):
        return False
    cleaned = url.strip()
    if not cleaned or any(ord(ch) < 32 for ch in cleaned):
        return False
    parsed = urlparse(cleaned)
    return parsed.scheme.lower() in ("http", "https") and bool(parsed.netloc)


def validate_args(args: argparse.Namespace) -> None:
    if not is_safe_http_url(args.base):
        raise ValueError(f"--base must be an http(s) URL, got {args.base!r}")
    if args.width <= 0 or args.height <= 0:
        raise ValueError("--width and --height must be positive integers")
    if not math.isfinite(args.scale) or args.scale <= 0 or args.scale > 4:
        raise ValueError("--scale must be finite and in (0, 4]")
    if not math.isfinite(args.settle) or args.settle < 0 or args.settle > 120:
        raise ValueError("--settle must be finite and in [0, 120]")


def build_page_url(base: str, name: str) -> str:
    clean_base = base.rstrip("/")
    clean_name = name.strip("/")
    return f"{clean_base}/{clean_name}/" if clean_name else f"{clean_base}/"


def safe_shot_path(out_dir: Path, name: str) -> Path:
    if not isinstance(name, str) or "\x00" in name:
        raise ValueError(f"Invalid page name: {name!r}")
    parts = [p for p in name.strip("/").split("/") if p]
    if any(p in (".", "..") for p in parts):
        raise ValueError(f"Path traversal in page name: {name!r}")
    slug = "__".join(parts) if parts else "index"
    slug = re.sub(r"[^A-Za-z0-9._-]", "_", slug)
    base_resolved = out_dir.resolve()
    dest = (base_resolved / f"{slug}.png").resolve()
    dest.relative_to(base_resolved)
    return dest


def _atomic_write_text(dest: Path, text: str) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(dest.parent), prefix=f".{dest.name}.", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp_path, dest)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def default_pages():
    pages = []
    for d in sorted(ROOT.iterdir()):
        if not d.is_dir() or d.name.startswith(".") or d.name in SKIP:
            continue
        if (d / "index.html").exists():
            pages.append(d.name)
    return pages


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://localhost:8899")
    ap.add_argument("--out", default=str(ROOT / "audits" / "shots"))
    ap.add_argument("--width", type=int, default=1440)
    ap.add_argument("--height", type=int, default=900)
    ap.add_argument("--scale", type=float, default=0.5)
    ap.add_argument("--settle", type=float, default=2.5)
    ap.add_argument("pages", nargs="*")
    args = ap.parse_args()

    try:
        validate_args(args)
    except ValueError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    pages = args.pages or default_pages()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    log = {}

    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        ctx = browser.new_context(
            viewport={"width": args.width, "height": args.height},
            device_scale_factor=1,
        )
        for name in pages:
            url = build_page_url(args.base, name)
            entry = {"url": url, "console_errors": [], "page_errors": []}
            page = ctx.new_page()
            page.on(
                "console",
                lambda m, e=entry: e["console_errors"].append(m.text[:200])
                if m.type == "error"
                else None,
            )
            page.on(
                "pageerror",
                lambda exc, e=entry: e["page_errors"].append(str(exc)[:200]),
            )
            try:
                shot = safe_shot_path(out, name)
                page.goto(url, wait_until="domcontentloaded", timeout=20000)
                try:
                    page.wait_for_load_state("networkidle", timeout=6000)
                except Exception:
                    entry["networkidle"] = "timeout"
                time.sleep(args.settle)
                page.screenshot(path=str(shot))
                if args.scale != 1.0:
                    w = max(1, int(args.width * args.scale))
                    try:
                        proc = subprocess.run(
                            ["sips", "--resampleWidth", str(w), str(shot)],
                            capture_output=True,
                            check=False,
                        )
                        if proc.returncode != 0:
                            entry["resample_warning"] = f"sips exited {proc.returncode}"
                    except FileNotFoundError:
                        entry["resample_warning"] = "sips not available"
                entry["ok"] = True
            except Exception as exc:
                entry["ok"] = False
                entry["error"] = str(exc)[:300]
            finally:
                page.close()
            log[name] = entry
            status = "ok" if entry.get("ok") else "FAIL"
            errs = len(entry["console_errors"]) + len(entry["page_errors"])
            print(f"{status:4} {name} (js_errors={errs})", flush=True)
        browser.close()

    _atomic_write_text(out / "shoot-log.json", json.dumps(log, indent=2))
    fails = [k for k, v in log.items() if not v.get("ok")]
    errpages = [
        k
        for k, v in log.items()
        if v.get("ok") and (v["console_errors"] or v["page_errors"])
    ]
    print(f"\nshots={len(log)} fails={fails} js_error_pages={errpages}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
