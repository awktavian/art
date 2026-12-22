# Public Art directory: search/filter DOM work

Base: b16e7614c888324c01dd5a659be040fd36adf741. Candidate: the commit containing
this receipt. Actual public /art/ directory search, 96 cards in eight static
section groups. Precompute section membership once; still read each card's
current search attribute on every input. Avoid setting hidden attributes or
replacing aria-live text when values do not change. Same filter, case and
whitespace normalization, visible cards/group ordering, empty state, status
words, and keyboard behavior. No analytics, auth, permissions, storage,
routing or network behavior changed.

## Actual browser replay

Chrome 159 on MacBook ARM64. Serve the repository with the existing
scripts/pages-server.mjs; load only the baseline entry HTML from the exact
base blob. Both pages receive the same 147 query states, including prefixes
and backspaces, mixed-case, surrounding whitespace, no matches, and repeated
terms. New browser contexts with analytics consent denied and all external
requests blocked; no personal data.

All 147 complete visibility/status/section/empty states and measured layout
sums equal. Real keyboard slash, down, end and home produce identical public
link focus. Four viewport PNGs (unfiltered, catastrophe, kagami, no matches)
are byte-identical; hashes are in paired.json.

Seven alternating paired actual DOM dispatch runs, with independent
forced-layout runs. No model/provider or network transfer timed.

| Workload per pair side | Baseline median ms | Candidate median ms |
| --- | ---: | ---: |
| 4,410 input dispatches | 130.100 | 66.200 |
| 735 input dispatches and synchronous layout reads | 232.500 | 206.500 |

Synchronous handler batch 1.97x faster; layout-inclusive batch 11.2% lower.
DOM mutation records for the dispatch batch 370,290→82,410 (77.7% fewer):
hidden attr 365,880→80,460, status child mutations 4,410→1,950. For forced
layout 61,715→13,735. These are actual event/mutation counts, not CPU FLOPs
or live user latency; a single keystroke's absolute gain is small. Layout
was not removed or mocked. Raw pairs are in paired.json.

## Gates and venue limits

New browser canary verifies all card visibility and section states, status
and empty result, zero mutations on repeating a query, plus keyboard focus.
It and the original directory canary pass in the normal Playwright suite
(loopback-only venue). Complete normal unit runner: 601 tests (599 passed, 1 declared skip,
one sandbox-denied loopback bind); exact failed pages-server test passed
when local binding was enabled. Browser suite: 6/7 pass, with the same
weather globe texture request timeout reproduced at baseline in the
loopback-only/no-external-request venue. Unchanged pre-existing static proof report refusal for Hong
(UNMEASURED/NEVER-MEASURED) reproduced at exact base and candidate. No source
count invented or gate weakened.

Reproduce from candidate worktree with a verified installed Playwright and
local Chrome: create a temporary directory R, write the exact base index.html
into R/base-index.html via git show, then set PLAYWRIGHT_MODULE to the path
to the installed playwright-core/index.mjs and optionally CHROME_PATH to the
Chrome binary. Run:

    node docs/receipts/2026-12-22-directory-filter/bench.mjs "$PWD" "$R"

This creates a new loopback server and isolated browser contexts, never the
user's signed-in browser. Candidate source remains unchanged during benchmark.
Browser screenshots and raw inputs are the public directory only. Hosted
gates and deployment remain separate.
