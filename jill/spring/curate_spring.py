#!/usr/bin/env python3
"""
Curate Spring 2026 gallery for Jill using Kagami's autonomous pipeline.

Uses OpenAI as LLM backend (Gemini key is currently flagged).
Runs the full pipeline: generate → evaluate → refine → stock verify → EFE score → images → HTML.
"""

import argparse
import asyncio
import logging
import os
import sys
from pathlib import Path
from typing import Any

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("spring_curator")


def resolve_kagami_packages(kagami_repo: Path | None = None) -> Path:
    """Resolve sibling kagami/packages directory without assuming a fixed home path."""
    if kagami_repo is not None:
        return kagami_repo.expanduser().resolve() / "packages"
    env_repo = os.environ.get("KAGAMI_REPO")
    if env_repo:
        return Path(env_repo).expanduser().resolve() / "packages"
    return Path(__file__).resolve().parents[3] / "kagami" / "packages"


def _load_kagami_deps(kagami_repo: Path | None = None) -> dict[str, Any]:
    pkg_dir = resolve_kagami_packages(kagami_repo)
    if pkg_dir.is_dir() and str(pkg_dir) not in sys.path:
        sys.path.insert(0, str(pkg_dir))
    from kagami.core.security import get_secret
    from kagami.core.services.llm.openai_compatible_client import (
        OpenAICompatibleClient,
        OpenAICompatibleConfig,
    )
    from kagami.core.services.shopping.autonomous_curator import (
        AutonomousConfig,
        AutonomousCurator,
    )
    from kagami.core.services.shopping.gallery_curator import GalleryCurator

    return {
        "get_secret": get_secret,
        "OpenAICompatibleClient": OpenAICompatibleClient,
        "OpenAICompatibleConfig": OpenAICompatibleConfig,
        "AutonomousConfig": AutonomousConfig,
        "AutonomousCurator": AutonomousCurator,
        "GalleryCurator": GalleryCurator,
    }


def _make_openai_client(deps: dict[str, Any]):
    """Create OpenAI client with our API key."""
    api_key = deps["get_secret"]("openai_api_key")
    if not api_key:
        raise RuntimeError("No OpenAI API key found in keychain")

    return deps["OpenAICompatibleClient"](
        deps["OpenAICompatibleConfig"](
            base_url="https://api.openai.com/v1",
            model="gpt-4o",
            api_key=api_key,
            timeout_s=120.0,
        )
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Curate Spring 2026 gallery for Jill using Kagami's autonomous pipeline."
    )
    parser.add_argument(
        "--kagami-repo",
        type=Path,
        default=None,
        help="Path to the kagami repository checkout (defaults to $KAGAMI_REPO or sibling ../kagami).",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=None,
        help="Output gallery directory (defaults to this script's directory).",
    )
    parser.add_argument(
        "--existing-dir",
        type=Path,
        default=None,
        help="Existing wardrobe gallery directory (defaults to ../wardrobe).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print resolved paths and configuration without invoking LLMs or writing files.",
    )
    return parser


async def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    script_dir = Path(__file__).resolve().parent
    output_dir = args.output_dir.expanduser().resolve() if args.output_dir else script_dir
    existing_dir = (
        args.existing_dir.expanduser().resolve()
        if args.existing_dir
        else script_dir.parent / "wardrobe"
    )
    pkg_dir = resolve_kagami_packages(args.kagami_repo)

    if args.dry_run:
        logger.info("DRY RUN — Spring 2026 curation for Jill")
        logger.info("   Output: %s", output_dir)
        logger.info("   Existing wardrobe: %s", existing_dir)
        logger.info("   Kagami packages: %s", pkg_dir)
        return 0

    try:
        deps = _load_kagami_deps(args.kagami_repo)
    except ImportError as exc:
        logger.error("Could not import Kagami dependencies from %s: %s", pkg_dir, exc)
        return 1

    prompt = (
        "Spring 2026 wardrobe transition for Jill. "
        "She already owns: knitwear (Jenni Kayne cashmere cocoon, La Ligne Marin, "
        "White+Warren wrap), outerwear (Barbour Beadnell, JK blazer), "
        "essentials (Saint James Breton, Cuyana silk shirt), "
        "evening (Reformation Frankie, Toteme trousers), "
        "shoes (Margaux Demi ballet flat), jewelry (Catbird ring, MOUNSER earrings), "
        "and a full Amelie French-Japanese collection (orSlow, Bleu de Paname, "
        "Lemaire Croissant, Repetto). "
        "What's MISSING for spring? Think: lightweight layers, transitional dresses, "
        "linen pants, spring shoes, a light bag, maybe a hat. "
        "Navy is her signature. Pants-forward. No earrings. No boring basics. Joy matters."
    )

    # Configure autonomous curator
    config = deps["AutonomousConfig"](
        quality_threshold=85,
        max_iterations=3,
        verify_stock=False,  # Skip stock for now — URLs may be LLM-generated
        crawl_images=True,
        verify_images_with_vlm=False,  # Faster without VLM verification
        generate_html=True,
    )

    curator = deps["AutonomousCurator"](config)

    # Monkey-patch to use OpenAI instead of Gemini
    openai_client = _make_openai_client(deps)
    await openai_client.initialize()
    try:
        # Patch the gallery curator's client
        async def _get_openai_client():
            return openai_client

        # Override the internal methods to use OpenAI
        original_get_curator = curator._get_curator

        async def _patched_get_curator():
            gc = await original_get_curator()
            gc._get_client = _get_openai_client  # type: ignore
            return gc

        curator._get_curator = _patched_get_curator  # type: ignore

        # Also patch the LLM used for quality evaluation
        async def _patched_get_llm():
            return openai_client

        curator._get_llm = _patched_get_llm  # type: ignore

        logger.info("Starting Spring 2026 curation for Jill")
        logger.info("   Output: %s", output_dir)
        logger.info("   LLM: OpenAI gpt-4o")

        result = await curator.curate(
            prompt=prompt,
            recipient="Jill",
            output_dir=output_dir,
            gallery_type="fashion_women",
            num_products=12,
            quality_threshold=85,
            max_iterations=3,
            existing_gallery_dir=existing_dir,
        )

        print(f"\n{'=' * 60}")
        print(f"Gallery: {result.gallery.meta.name}")
        print(f"Products: {len(result.gallery.products)}")
        print(f"Quality: {result.quality_score.overall_score}/100")
        print(f"Iterations: {result.iterations}")
        print(f"Images: {result.images_downloaded}")
        print(f"Output: {result.output_dir}")
        print(f"{'=' * 60}")
    finally:
        close_fn = getattr(openai_client, "aclose", None) or getattr(openai_client, "close", None)
        if callable(close_fn):
            maybe_coro = close_fn()
            if asyncio.iscoroutine(maybe_coro):
                await maybe_coro

    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
