# Christmas 2026 · A Cabinet of Wonders

A static, personal Christmas collection. The hub and each recipient’s reveal work without a build server. Native details/summary keeps the gift opening operable without JavaScript. JavaScript adds focus management, copying a gift link, and two small interactive studies.

## Content

Edit gifts.json, then run python3 christmas-2026/build.py from the repository root. Commit the rendered HTML alongside its source. Each recipient page is intentionally noindex and uses a generic social preview without the gift’s identity.

Photography credits and original source URLs are in assets/sources.json. Fonts are served locally, with their licenses. The public pages contain no order numbers, receipts, payment information, or recipient addresses.

The pages are personal gift presentations, not merchant-issued tickets or certificates. The Spectra photograph is a maker’s example of an individually designed sundial.

## Giving the cards

cards.html is the responsive print interface. christmas-2026-gift-cards.pdf is a one-page A4 version with four cards and clickable links. The HTML print stylesheet also accommodates US Letter. QR codes point directly to the four recipient pages and have standard white quiet zones.

## Validation

Follow the repository’s docs/QUALITY.md. After committing HTML changes, run node scripts/build-discovery.mjs and commit any metadata timestamp changes before pushing. The page photos and fonts are local; external links are supplementary.
