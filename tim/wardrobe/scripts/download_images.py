#!/usr/bin/env python3
"""
Download product images for The Gentleman Scientist wardrobe gallery.
Reads gallery.json and downloads each product's image_url to images/ directory.
"""

import html
import json
import os
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

SCRIPT_DIR = Path(__file__).parent
PROJECT_DIR = SCRIPT_DIR.parent
GALLERY_PATH = PROJECT_DIR / "data" / "gallery.json"
IMAGES_DIR = PROJECT_DIR / "images"
MAX_IMAGE_BYTES = 25 * 1024 * 1024

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
}


def is_safe_http_url(url: str) -> bool:
    """Allow only http/https URLs with a non-empty host and no control chars."""
    if not isinstance(url, str):
        return False
    cleaned = url.strip()
    if not cleaned or any(ord(ch) < 32 for ch in cleaned):
        return False
    parsed = urllib.parse.urlparse(cleaned)
    return parsed.scheme.lower() in ("http", "https") and bool(parsed.netloc)


def resolve_safe_dest(base_dir: Path, rel_path: str) -> Path | None:
    """Resolve a relative path safely inside base_dir, rejecting traversal."""
    if not isinstance(rel_path, str) or not rel_path.strip() or "\x00" in rel_path:
        return None
    rel = Path(rel_path)
    if rel.is_absolute():
        return None
    base_resolved = base_dir.resolve()
    dest = (base_resolved / rel).resolve()
    try:
        dest.relative_to(base_resolved)
    except ValueError:
        return None
    return dest


def _atomic_write_bytes(dest: Path, data: bytes) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(dest.parent), prefix=f".{dest.name}.", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp_path, dest)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _atomic_write_text(dest: Path, text: str) -> None:
    _atomic_write_bytes(dest, text.encode("utf-8"))


def render_placeholder_svg(brand: str, local_name: str) -> str:
    """Render an XML-escaped placeholder SVG."""
    safe_brand = html.escape(str(brand or "?"), quote=True)
    safe_label = html.escape(str(local_name or "").replace(".jpg", ""), quote=True)
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450" viewBox="0 0 600 450">\n'
        '  <rect width="600" height="450" fill="#F0EBE1"/>\n'
        f'  <text x="300" y="200" text-anchor="middle" font-family="Georgia,serif" font-size="24" fill="#8B7D6B" font-style="italic">{safe_brand}</text>\n'
        f'  <text x="300" y="240" text-anchor="middle" font-family="monospace" font-size="12" fill="#B8AD9E">{safe_label}</text>\n'
        '</svg>'
    )


def download_image(url: str, dest: Path, retries: int = 2) -> bool:
    """Download an image from url to dest path. Returns True on success."""
    if dest.exists() and dest.stat().st_size > 1000:
        print(f"  SKIP (exists): {dest.name}")
        return True

    if not is_safe_http_url(url):
        print(f"  SKIP (invalid URL): {dest.name}")
        return False

    max_retries = max(0, int(retries))
    for attempt in range(max_retries + 1):
        try:
            req = urllib.request.Request(url.strip(), headers=HEADERS)
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = resp.read(MAX_IMAGE_BYTES + 1)
                if len(data) > MAX_IMAGE_BYTES:
                    print(f"  WARN: {dest.name} — exceeds max size ({MAX_IMAGE_BYTES} bytes)")
                    return False
                if len(data) < 500:
                    print(f"  WARN: {dest.name} — too small ({len(data)} bytes)")
                    return False
                _atomic_write_bytes(dest, data)
                print(f"  OK: {dest.name} ({len(data):,} bytes)")
                return True
        except (urllib.error.URLError, urllib.error.HTTPError, OSError, ValueError) as e:
            if attempt < max_retries:
                print(f"  RETRY ({attempt+1}): {dest.name} — {e}")
                time.sleep(1)
            else:
                print(f"  FAIL: {dest.name} — {e}")
                return False
    return False


def main() -> int:
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)

    if not GALLERY_PATH.exists():
        print(f"ERROR: gallery.json not found at {GALLERY_PATH}", file=sys.stderr)
        return 1

    try:
        with open(GALLERY_PATH, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        print(f"ERROR: failed to read gallery.json: {e}", file=sys.stderr)
        return 1

    products = data.get("products", []) if isinstance(data, dict) else []
    if not isinstance(products, list):
        print("ERROR: gallery.json 'products' must be a list", file=sys.stderr)
        return 1

    total = len(products)
    success = 0
    skipped = 0
    failed = 0

    print(f"\nDownloading images for {total} products...\n")

    for i, product in enumerate(products, 1):
        if not isinstance(product, dict):
            skipped += 1
            continue
        name = product.get("name", "unknown")
        brand = product.get("brand", "unknown")
        local = product.get("local_image", "")
        url = product.get("image_url", "")

        print(f"[{i}/{total}] {brand} — {name}")

        if not local:
            print("  SKIP (no local_image)")
            skipped += 1
            continue

        dest = resolve_safe_dest(IMAGES_DIR, local)
        if dest is None:
            print(f"  SKIP (unsafe path): {local}")
            skipped += 1
            continue

        if download_image(url, dest):
            success += 1
        else:
            failed += 1

        # Be polite
        if i < total:
            time.sleep(0.5)

    print(f"\n{'='*50}")
    print(f"Results: {success} downloaded, {skipped} skipped, {failed} failed")
    print(f"Images directory: {IMAGES_DIR}")

    # Generate placeholder SVGs for missing images
    for product in products:
        if not isinstance(product, dict):
            continue
        local = product.get("local_image", "")
        if not local:
            continue
        dest = resolve_safe_dest(IMAGES_DIR, local)
        if dest is None:
            continue
        if not dest.exists() or dest.stat().st_size < 500:
            brand = product.get("brand", "?")
            svg = render_placeholder_svg(brand, local)
            svg_dest = dest.with_suffix(".svg")
            _atomic_write_text(svg_dest, svg)
            print(f"  PLACEHOLDER: {svg_dest.name}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
