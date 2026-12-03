"""Offline unit tests pinning Wave-2 hardening fixes for Python curation/audit scripts."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest

REPO = Path(__file__).resolve().parent.parent


def _install_stub_modules(monkeypatch: pytest.MonkeyPatch, *names: str) -> None:
    """Install lightweight stubs for optional third-party modules absent in offline test envs."""
    if "httpx" in names and "httpx" not in sys.modules:
        fake_httpx = types.ModuleType("httpx")

        class _TimeoutException(Exception):
            pass

        class _HTTPStatusError(Exception):
            def __init__(self, *args, response=None):
                super().__init__(*args)
                self.response = response

        class _AsyncClient:
            def __init__(self, *args, **kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            async def get(self, *args, **kwargs):
                raise RuntimeError("offline test stub")

            async def post(self, *args, **kwargs):
                raise RuntimeError("offline test stub")

        fake_httpx.TimeoutException = _TimeoutException
        fake_httpx.HTTPStatusError = _HTTPStatusError
        fake_httpx.AsyncClient = _AsyncClient
        monkeypatch.setitem(sys.modules, "httpx", fake_httpx)

    if "bs4" in names and "bs4" not in sys.modules:
        fake_bs4 = types.ModuleType("bs4")
        fake_bs4.BeautifulSoup = object
        monkeypatch.setitem(sys.modules, "bs4", fake_bs4)

    if "PIL" in names and "PIL" not in sys.modules:
        fake_pil = types.ModuleType("PIL")

        class _FakeImg:
            format = "JPEG"

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        fake_pil.Image = SimpleNamespace(open=lambda *_a, **_kw: _FakeImg())
        monkeypatch.setitem(sys.modules, "PIL", fake_pil)

    if "playwright" in names and "playwright" not in sys.modules:
        fake_pw = types.ModuleType("playwright")
        fake_sync = types.ModuleType("playwright.sync_api")
        fake_sync.sync_playwright = lambda: None
        fake_pw.sync_api = fake_sync
        monkeypatch.setitem(sys.modules, "playwright", fake_pw)
        monkeypatch.setitem(sys.modules, "playwright.sync_api", fake_sync)


def _load_module(rel_path: str, module_name: str):
    path = REPO / rel_path
    spec = importlib.util.spec_from_file_location(module_name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = mod
    spec.loader.exec_module(mod)
    return mod


# ---------------------------------------------------------------------------
# 1. tim/wardrobe/scripts/download_images.py
# ---------------------------------------------------------------------------
def test_tim_wardrobe_download_images_hardening(tmp_path: Path):
    mod = _load_module(
        "tim/wardrobe/scripts/download_images.py",
        "art6_tim_download_images",
    )

    assert mod.is_safe_http_url("https://example.com/a.jpg")
    assert not mod.is_safe_http_url("file:///etc/passwd")
    assert not mod.is_safe_http_url("javascript:alert(1)")
    assert not mod.is_safe_http_url("https://")

    assert mod.resolve_safe_dest(tmp_path, "shirt.jpg") == (tmp_path / "shirt.jpg").resolve()
    assert mod.resolve_safe_dest(tmp_path, "../../etc/passwd") is None
    assert mod.resolve_safe_dest(tmp_path, "/etc/passwd") is None
    assert mod.resolve_safe_dest(tmp_path, "bad\x00name.jpg") is None

    svg = mod.render_placeholder_svg('A & <script>"x"</script>', "B & C")
    assert "<script>" not in svg
    assert "&lt;script&gt;" in svg
    assert "&amp;" in svg

    # Rejects unsafe URL scheme without network call
    assert mod.download_image("file:///etc/passwd", tmp_path / "out.jpg") is False

    # Atomic write helper leaves no stray temp files
    out = tmp_path / "nested" / "ok.bin"
    mod._atomic_write_bytes(out, b"hello")
    assert out.read_bytes() == b"hello"
    assert [p.name for p in out.parent.iterdir()] == ["ok.bin"]


# ---------------------------------------------------------------------------
# 2. jill/wardrobe/scripts/download_images.py
# ---------------------------------------------------------------------------
def test_jill_wardrobe_download_images_hardening(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _install_stub_modules(monkeypatch, "httpx", "bs4")
    mod = _load_module(
        "jill/wardrobe/scripts/download_images.py",
        "art6_jill_download_images",
    )

    assert mod.is_safe_http_url("https://shop.example.com/p.jpg")
    assert not mod.is_safe_http_url("ftp://example.com/p.jpg")
    assert not mod.is_safe_http_url("data:image/png;base64,AAAA")

    assert mod.resolve_safe_dest(tmp_path, "coat.jpg") == (tmp_path / "coat.jpg").resolve()
    assert mod.resolve_safe_dest(tmp_path, "../escape.jpg") is None
    assert mod.resolve_safe_dest(tmp_path, "/etc/passwd") is None

    # Rejects unsafe URL scheme cleanly without issuing HTTP requests
    assert asyncio.run(mod.download_image(None, "javascript:alert(1)", tmp_path / "x.jpg")) is False

    # Atomic write helper writes cleanly
    out = tmp_path / "a.jpg"
    mod._atomic_write_bytes(out, b"\xff\xd8\xff\xd9")
    assert out.read_bytes() == b"\xff\xd8\xff\xd9"


# ---------------------------------------------------------------------------
# 3. jill/wardrobe/scripts/curate_wardrobe.py
# ---------------------------------------------------------------------------
def test_jill_wardrobe_curate_hardening(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    mod = _load_module(
        "jill/wardrobe/scripts/curate_wardrobe.py",
        "art6_jill_curate",
    )

    assert mod.is_safe_http_url("https://example.com/item")
    assert not mod.is_safe_http_url("file:///etc/hosts")

    # Missing gallery raises FileNotFoundError instead of sys.exit(1)
    monkeypatch.setattr(mod, "GALLERY_JSON", tmp_path / "missing.json")
    with pytest.raises(FileNotFoundError):
        asyncio.run(mod.load_gallery())

    # Invalid gallery shape raises ValueError
    bad_path = tmp_path / "bad.json"
    bad_path.write_text('{"products": "not-a-list"}', encoding="utf-8")
    monkeypatch.setattr(mod, "GALLERY_JSON", bad_path)
    with pytest.raises(ValueError):
        asyncio.run(mod.load_gallery())

    # Path traversal in local_image is rejected as invalid_path
    img_dir = tmp_path / "images"
    img_dir.mkdir()
    secret = tmp_path / "secret.jpg"
    secret.write_bytes(b"x" * 20000)
    good_gallery = tmp_path / "gallery.json"
    good_gallery.write_text(
        json.dumps(
            {
                "products": [
                    {"id": "p1", "name": "Coat", "brand": "Test", "local_image": "../secret.jpg"},
                ]
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(mod, "GALLERY_JSON", good_gallery)
    monkeypatch.setattr(mod, "IMAGES_PATH", img_dir)

    results = asyncio.run(mod.check_images())
    assert len(results) == 1
    assert results[0]["status"] == "invalid_path"

    # Atomic JSON write produces valid JSON cleanly
    out_json = tmp_path / "out" / "gallery.json"
    mod._atomic_write_json(out_json, {"products": []})
    assert json.loads(out_json.read_text(encoding="utf-8")) == {"products": []}


# ---------------------------------------------------------------------------
# 4. mugs/scripts/validate_and_fix.py
# ---------------------------------------------------------------------------
def test_mugs_validate_and_fix_hardening(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _install_stub_modules(monkeypatch, "httpx")
    mod = _load_module(
        "mugs/scripts/validate_and_fix.py",
        "art6_mugs_validate",
    )

    assert mod.is_safe_http_url("https://shop.example.com/mug")
    assert not mod.is_safe_http_url("file:///etc/passwd")

    # Soft-404 detector avoids false positives on normal body text mentioning "not found"
    normal_html = "<html><title>Stoneware Mug</title><body><p>A glaze not found elsewhere.</p></body></html>"
    assert mod.is_soft_404(normal_html) is False
    assert mod.is_soft_404("<html><title>404 Page Not Found</title><body>oops</body></html>") is True
    assert mod.is_soft_404("<html><body><h1>Page Not Found</h1></body></html>") is True

    # check_url rejects unsafe URL schemes without touching network
    ok, status, final_url = asyncio.run(mod.check_url(None, "javascript:alert(1)"))
    assert ok is False
    assert status == 0

    # validate_products updates status_code and final_url when an alternative succeeds
    async def fake_check_url(_client, url: str):
        if "broken" in url:
            return False, 404, url
        return True, 200, "https://alt.example.com/final"

    async def noop_sleep(_s):
        return None

    monkeypatch.setattr(mod, "check_url", fake_check_url)
    monkeypatch.setattr(mod.asyncio, "sleep", noop_sleep)
    monkeypatch.setattr(
        mod,
        "PRODUCTS",
        [
            {
                "id": "m1",
                "name": "Test Mug",
                "url": "https://broken.example.com/mug",
                "price": "$20",
                "category": "craft",
            }
        ],
    )
    monkeypatch.setattr(mod, "ALTERNATIVE_URLS", {"m1": ["https://alt.example.com/mug"]})

    results = asyncio.run(mod.validate_products())
    assert len(results) == 1
    assert results[0]["url_works"] is True
    assert results[0]["status_code"] == 200
    assert results[0]["final_url"] == "https://alt.example.com/final"

    out_file = tmp_path / "report.txt"
    mod._atomic_write_text(out_file, "ok")
    assert out_file.read_text(encoding="utf-8") == "ok"


# ---------------------------------------------------------------------------
# 5. audits/shoot.py
# ---------------------------------------------------------------------------
def test_audits_shoot_hardening(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _install_stub_modules(monkeypatch, "playwright")
    mod = _load_module("audits/shoot.py", "art6_audits_shoot")

    assert mod.is_safe_http_url("http://127.0.0.1:8788")
    assert not mod.is_safe_http_url("file:///etc/passwd")
    assert not mod.is_safe_http_url("javascript:alert(1)")

    assert mod.build_page_url("http://127.0.0.1:8788/", "/orb/") == "http://127.0.0.1:8788/orb/"
    assert mod.build_page_url("http://127.0.0.1:8788", "orb/") == "http://127.0.0.1:8788/orb/"

    # Path confinement blocks traversal
    shot = mod.safe_shot_path(tmp_path, "orb")
    assert shot == (tmp_path / "orb.png").resolve()
    with pytest.raises(ValueError):
        mod.safe_shot_path(tmp_path, "../escape")
    with pytest.raises(ValueError):
        mod.safe_shot_path(tmp_path, "a/../b")
    with pytest.raises(ValueError):
        mod.safe_shot_path(tmp_path, "bad\x00name")

    # Argument validation catches bad bounds & unsafe base URL
    base_args = SimpleNamespace(
        base="http://127.0.0.1:8788",
        width=1440,
        height=900,
        scale=1.0,
        settle=0.4,
    )
    mod.validate_args(base_args)

    for bad_field, bad_val in [
        ("base", "file:///tmp"),
        ("width", 0),
        ("height", -10),
        ("scale", 0.0),
        ("scale", float("nan")),
        ("settle", -0.5),
    ]:
        bad = SimpleNamespace(**{**base_args.__dict__, bad_field: bad_val})
        with pytest.raises(ValueError):
            mod.validate_args(bad)


# ---------------------------------------------------------------------------
# 6. style/scripts/shopping_curator.py
# ---------------------------------------------------------------------------
def test_style_shopping_curator_hardening(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _install_stub_modules(monkeypatch, "httpx", "PIL")
    mod = _load_module(
        "style/scripts/shopping_curator.py",
        "art6_shopping_curator",
    )

    assert mod.is_safe_http_url("https://store.example.com/item")
    assert not mod.is_safe_http_url("javascript:alert(1)")

    assert mod.resolve_safe_dest(tmp_path, "coat.jpg") == (tmp_path / "coat.jpg").resolve()
    assert mod.resolve_safe_dest(tmp_path, "../outside.jpg") is None

    # Exact/subdomain matching rejects spoofed domains like evilgoogle.com
    assert mod.is_search_url("https://www.google.com/search?q=boots") is True
    assert mod.is_search_url("https://evilgoogle.com/boots") is False
    assert mod.is_search_url("https://myshop.com/product/123") is False
    assert mod.is_search_url("https://myshop.com/search?q=boots") is True

    # Strict yes/no parser does not mistake "NOT YES" for True
    assert mod._parse_yes_no("MATCH: YES", "MATCH:") is True
    assert mod._parse_yes_no("MATCH: NO", "MATCH:") is False
    assert mod._parse_yes_no("MATCH: NOT YES", "MATCH:") is False

    parsed = mod.parse_gemini_verification(
        {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {
                                "text": "MATCH: YES\nDESCRIPTION: Brown boots\nQUALITY: NO",
                            }
                        ]
                    }
                }
            ]
        }
    )
    assert parsed["matches"] is True
    assert parsed["description"] == "Brown boots"
    assert parsed["quality"] is False

    # Malformed Gemini response never raises IndexError
    assert mod.parse_gemini_verification({"candidates": []})["verified"] is False
    assert mod.parse_gemini_verification("bad")["verified"] is False

    # Verify API key is sent in x-goog-api-key header, never in the URL query string
    captured = {}

    class FakeResp:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "candidates": [
                    {
                        "content": {
                            "parts": [
                                {"text": "MATCH: YES\nDESCRIPTION: Coat\nQUALITY: YES"}
                            ]
                        }
                    }
                ]
            }

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, headers=None, json=None):
            captured["url"] = url
            captured["headers"] = headers or {}
            return FakeResp()

    monkeypatch.setattr(mod.httpx, "AsyncClient", FakeClient)
    img_path = tmp_path / "sample.jpg"
    img_path.write_bytes(b"\xff\xd8\xff\xd9")

    out = asyncio.run(mod.verify_image_with_gemini(img_path, "Brown coat", "test-secret-key"))
    assert out["matches"] is True
    assert out["quality"] is True
    assert "test-secret-key" not in captured["url"]
    assert captured["headers"].get("x-goog-api-key") == "test-secret-key"
