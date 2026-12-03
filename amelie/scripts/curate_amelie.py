#!/usr/bin/env python3
"""
Amélie Gallery Curation Script

Uses the core Kagami shopping services for:
- StockVerifier: Ensure all products are in-stock at Jill's sizes
- GalleryCurator: Download and verify product images

Usage:
    python scripts/curate_amelie.py verify     # Verify stock at Jill's sizes
    python scripts/curate_amelie.py images     # Download product images
    python scripts/curate_amelie.py full       # Full curation pipeline
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
import tempfile
from pathlib import Path

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-7s | %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger(__name__)

# Paths
GALLERY_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = GALLERY_DIR / "data"
IMAGES_DIR = GALLERY_DIR / "images"
GALLERY_JSON = DATA_DIR / "gallery.json"


def find_kagami_packages(kagami_root: Path | None = None) -> Path | None:
    """Locate the Kagami packages directory safely without hardcoding depth."""
    candidates: list[Path] = []
    if kagami_root is not None:
        candidates.append(kagami_root / "packages")
        candidates.append(kagami_root)
    env_root = os.environ.get("KAGAMI_ROOT")
    if env_root:
        env_path = Path(env_root).expanduser()
        candidates.append(env_path / "packages")
        candidates.append(env_path)
    for parent in Path(__file__).resolve().parents:
        candidates.append(parent / "packages")
    candidates.append(Path.home() / "projects" / "kagami" / "packages")
    for candidate in candidates:
        if (candidate / "kagami").is_dir():
            return candidate
    return None


def _load_shopping_services(kagami_root: Path | None = None):
    """Lazily import Kagami shopping services so CLI help/unit helpers work standalone."""
    pkg_dir = find_kagami_packages(kagami_root)
    if pkg_dir is not None and str(pkg_dir) not in sys.path:
        sys.path.insert(0, str(pkg_dir))
    try:
        from kagami.core.services.shopping.stock_verifier import StockVerifier
        from kagami.core.services.shopping.gallery_curator import GalleryCurator
        from kagami.core.services.shopping.gallery_schema import Gallery
    except ImportError as exc:
        raise RuntimeError(
            "Kagami shopping services not found. Set KAGAMI_ROOT or pass --kagami-root."
        ) from exc
    return StockVerifier, GalleryCurator, Gallery


def load_gallery(gallery_path: Path = GALLERY_JSON) -> dict:
    """Load and validate gallery data from JSON."""
    with open(gallery_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError(f"Gallery JSON must be an object: {gallery_path}")
    if not isinstance(data.get("products"), list):
        raise ValueError(f"Gallery JSON missing 'products' list: {gallery_path}")
    data.setdefault("meta", {})
    return data


def save_gallery(data: dict, gallery_path: Path = GALLERY_JSON) -> None:
    """Atomically save gallery data as UTF-8 JSON."""
    gallery_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".gallery-", suffix=".tmp", dir=str(gallery_path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp_path, gallery_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise
    logger.info("Saved gallery to %s", gallery_path)


async def verify_stock(
    gallery_path: Path = GALLERY_JSON,
    kagami_root: Path | None = None,
) -> dict:
    """Verify all products are in-stock at Jill's sizes."""
    StockVerifier, _, _ = _load_shopping_services(kagami_root)
    logger.info("Starting stock verification for Jill...")

    gallery = load_gallery(gallery_path)
    products = gallery["products"]

    # Convert to verification format
    products_to_verify = []
    for p in products:
        if not isinstance(p, dict) or "id" not in p or "name" not in p:
            continue
        if p.get("stock_check_required", True):
            products_to_verify.append({
                "id": p["id"],
                "url": p.get("product_url", ""),
                "category": p.get("subcategory", p.get("category", "general")),
                "name": p["name"],
                "size_required": p.get("size_required", ""),
            })

    logger.info("   Checking %d products...", len(products_to_verify))

    # Run verification
    verifier = StockVerifier(request_delay=2.0)  # Be polite to servers
    results = await verifier.batch_verify_for_recipient(products_to_verify, "jill")

    # Update gallery with results
    in_stock_count = 0
    out_of_stock = []

    for product, result in results:
        product_id = product["id"]
        gallery_product = next((p for p in products if isinstance(p, dict) and p.get("id") == product_id), None)

        if gallery_product:
            gallery_product["verified"] = result.size_in_stock
            gallery_product["stock_check_required"] = False
            gallery_product["verification_date"] = result.last_checked.isoformat()

            if result.current_price:
                gallery_product["verified_price"] = result.current_price

            if result.size_in_stock:
                in_stock_count += 1
                logger.info("   IN STOCK: %s", product["name"])
            else:
                out_of_stock.append(product["name"])
                logger.info("   OUT OF STOCK: %s", product["name"])

    # Update meta
    gallery.setdefault("meta", {})
    gallery["meta"]["verified_count"] = in_stock_count
    gallery["meta"]["validation_status"] = "verified" if in_stock_count == len(products) else "partial"

    save_gallery(gallery, gallery_path)

    logger.info("Verification Summary: in stock %d/%d", in_stock_count, len(products))
    if out_of_stock:
        logger.info("   Out of stock: %s", ", ".join(out_of_stock))

    return gallery


async def download_images(
    gallery_path: Path = GALLERY_JSON,
    images_dir: Path = IMAGES_DIR,
    kagami_root: Path | None = None,
) -> int:
    """Download product images using GalleryCurator."""
    _, GalleryCurator, Gallery = _load_shopping_services(kagami_root)
    logger.info("Starting image download...")

    images_dir.mkdir(parents=True, exist_ok=True)

    # Load gallery using the schema
    gallery = Gallery.load(gallery_path)

    # Use GalleryCurator's download_images method
    curator = GalleryCurator()
    results = await curator.download_images(
        gallery=gallery,
        output_dir=images_dir,
        use_vlm=True,  # Verify images are actually products
        skip_existing=True,
    )

    # Save updated gallery with local_image paths
    gallery.save(gallery_path)

    downloaded = sum(1 for v in results.values() if v)
    logger.info("Downloaded %d/%d images", downloaded, len(results))
    return downloaded


async def full_curation(
    gallery_path: Path = GALLERY_JSON,
    images_dir: Path = IMAGES_DIR,
    kagami_root: Path | None = None,
) -> None:
    """Run full curation pipeline."""
    _, _, Gallery = _load_shopping_services(kagami_root)
    logger.info("Starting full Amélie curation pipeline...")

    await verify_stock(gallery_path=gallery_path, kagami_root=kagami_root)
    await download_images(gallery_path=gallery_path, images_dir=images_dir, kagami_root=kagami_root)

    gallery = Gallery.load(gallery_path)
    logger.info("=" * 60)
    logger.info("Curation Complete: %s", gallery.meta.name)
    logger.info("   Products: %d", len(gallery.products))
    logger.info("   Verified: %d", gallery.meta.verified_count)
    logger.info("=" * 60)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Amélie Gallery Curation Script")
    parser.add_argument(
        "command",
        choices=["verify", "images", "full"],
        help="Curation action to execute",
    )
    parser.add_argument(
        "--gallery",
        type=Path,
        default=GALLERY_JSON,
        help="Path to gallery.json",
    )
    parser.add_argument(
        "--images-dir",
        type=Path,
        default=IMAGES_DIR,
        help="Directory to store downloaded images",
    )
    parser.add_argument(
        "--kagami-root",
        type=Path,
        default=None,
        help="Optional path to Kagami repository root",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    """CLI entry point."""
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        if args.command == "verify":
            asyncio.run(verify_stock(gallery_path=args.gallery, kagami_root=args.kagami_root))
        elif args.command == "images":
            asyncio.run(
                download_images(
                    gallery_path=args.gallery,
                    images_dir=args.images_dir,
                    kagami_root=args.kagami_root,
                )
            )
        elif args.command == "full":
            asyncio.run(
                full_curation(
                    gallery_path=args.gallery,
                    images_dir=args.images_dir,
                    kagami_root=args.kagami_root,
                )
            )
    except Exception as exc:
        logger.error("Curation failed: %s", exc)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
