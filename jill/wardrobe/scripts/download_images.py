#!/usr/bin/env python3
"""Download product images for Jill's Curated Wardrobe.

Uses the verified URLs from gallery.json to fetch product images.
"""

import asyncio
import json
import os
import tempfile
from pathlib import Path
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

# Paths
SCRIPT_DIR = Path(__file__).parent
WARDROBE_DIR = SCRIPT_DIR.parent
DATA_DIR = WARDROBE_DIR / "data"
IMAGES_DIR = WARDROBE_DIR / "images"
MAX_IMAGE_BYTES = 25 * 1024 * 1024

# Headers to mimic browser
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.5",
}


def is_safe_http_url(url: str) -> bool:
    """Allow only http/https URLs with a non-empty host and no control chars."""
    if not isinstance(url, str):
        return False
    cleaned = url.strip()
    if not cleaned or any(ord(ch) < 32 for ch in cleaned):
        return False
    parsed = urlparse(cleaned)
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


async def fetch_page(client: httpx.AsyncClient, url: str) -> str | None:
    """Fetch a page's HTML content."""
    if not is_safe_http_url(url):
        print(f"  ✗ Refusing unsafe URL: {url}")
        return None
    try:
        response = await client.get(url.strip(), follow_redirects=True, timeout=30.0)
        if response.status_code == 200:
            return response.text
        print(f"  ⚠ Status {response.status_code} for {url}")
        return None
    except Exception as e:
        print(f"  ✗ Error fetching {url}: {e}")
        return None


def extract_product_image(html: str, brand: str, base_url: str = "") -> str | None:
    """Extract the main product image URL from HTML."""
    if not isinstance(html, str) or not html:
        return None
    soup = BeautifulSoup(html, "html.parser")

    # Try common patterns
    image_selectors = [
        # OpenGraph image (most reliable)
        ("meta[property='og:image']", "content"),
        # Twitter card image
        ("meta[name='twitter:image']", "content"),
        # Schema.org product image
        ("meta[itemprop='image']", "content"),
        # Common product image classes
        ("img.product-image", "src"),
        ("img.product__image", "src"),
        ("img[data-src]", "data-src"),
        ("img.pdp-image", "src"),
        (".product-gallery img", "src"),
        (".product-image-container img", "src"),
        ("picture source", "srcset"),
    ]

    for selector, attr in image_selectors:
        element = soup.select_one(selector)
        if not element:
            continue
        value = element.get(attr)
        if isinstance(value, list):
            value = value[0] if value else ""
        if not isinstance(value, str):
            continue
        value = value.strip()
        if not value:
            continue
        # Handle srcset (take first candidate URL before comma/whitespace)
        if attr == "srcset":
            first_entry = value.split(",")[0].strip()
            value = first_entry.split()[0] if first_entry else ""
        elif " " in value:
            value = value.split()[0]
        if not value or value.lower().startswith(("data:", "javascript:", "vbscript:")):
            continue
        # Clean up / resolve URL
        if value.startswith("//"):
            value = "https:" + value
        elif base_url and is_safe_http_url(base_url):
            value = urljoin(base_url, value)
        if is_safe_http_url(value):
            return value

    return None


async def download_image(client: httpx.AsyncClient, url: str, filepath: Path) -> bool:
    """Download an image to the specified path."""
    if not is_safe_http_url(url):
        print(f"  ✗ Refusing unsafe image URL: {url}")
        return False
    try:
        response = await client.get(url.strip(), follow_redirects=True, timeout=30.0)
        if response.status_code == 200:
            content_type = response.headers.get("content-type", "").lower()
            path_lower = urlparse(url).path.lower()
            looks_image = "image/" in content_type or path_lower.endswith((".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"))
            body = response.content
            if looks_image and 500 <= len(body) <= MAX_IMAGE_BYTES:
                _atomic_write_bytes(filepath, body)
                return True
        return False
    except Exception as e:
        print(f"  ✗ Error downloading image: {e}")
        return False


async def process_product(client: httpx.AsyncClient, product: dict) -> bool:
    """Process a single product: fetch page, extract image, download."""
    if not isinstance(product, dict):
        return False
    product_id = str(product.get("id", "unknown"))
    brand = str(product.get("brand", "Unknown"))
    local_image = product.get("local_image") or f"{product_id}.jpg"
    image_path = resolve_safe_dest(IMAGES_DIR, local_image)
    if image_path is None:
        print(f"  ✗ {brand}: Refusing unsafe local_image path {local_image!r}")
        return False

    # Skip if image already exists
    if image_path.exists() and image_path.stat().st_size > 1000:
        print(f"  ✓ {brand}: Image already exists")
        return True

    url = product.get("product_url", "")
    if not is_safe_http_url(url):
        print(f"  ✗ {brand}: Invalid or missing product_url")
        return False

    print(f"  → {brand}: Fetching {url[:60]}...")

    # Fetch the product page
    html = await fetch_page(client, url)
    if not html:
        return False

    # Extract image URL
    image_url = extract_product_image(html, brand, base_url=url)
    if not image_url:
        print(f"  ⚠ {brand}: Could not find product image")
        return False

    print(f"  → {brand}: Found image, downloading...")

    # Download the image
    success = await download_image(client, image_url, image_path)
    if success:
        print(f"  ✓ {brand}: Saved to {local_image}")
        return True
    else:
        print(f"  ✗ {brand}: Failed to download image")
        return False


async def main():
    """Main function to download all product images."""
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    # Load gallery data
    gallery_path = DATA_DIR / "gallery.json"
    if not gallery_path.exists():
        print("✗ gallery.json not found")
        return

    try:
        with open(gallery_path, encoding="utf-8") as f:
            gallery = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        print(f"✗ Failed to load gallery.json: {e}")
        return

    products = gallery.get("products", []) if isinstance(gallery, dict) else []
    if not isinstance(products, list):
        print("✗ gallery.json 'products' must be a list")
        return
    print(f"\n{'='*60}")
    print(f"IMAGE DOWNLOADER — Jill's Curated Wardrobe")
    print(f"{'='*60}\n")
    print(f"Found {len(products)} products to process\n")
    
    success_count = 0
    
    async with httpx.AsyncClient(headers=HEADERS) as client:
        for product in products:
            success = await process_product(client, product)
            if success:
                success_count += 1
            await asyncio.sleep(1)  # Be nice to servers
    
    print(f"\n{'─'*60}")
    print(f"IMAGES: {success_count}/{len(products)} downloaded")
    print(f"{'─'*60}\n")


if __name__ == "__main__":
    asyncio.run(main())
