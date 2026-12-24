# CLAUDE.md — Art Portfolio & Tools

@./.claude/rules/art-creation.md
@./.claude/rules/vercel-deployment.md

Multi-project portfolio of interactive web apps and shared libraries. Canonical deployment is GitHub Pages (`https://awktavian.github.io/art/`); a realtime voice proxy runs on Fly.io. Full deployment record: `docs/DEPLOY-STATUS.md`.

## Key Projects

| Project | Type | Entry Point | Port |
|---------|------|-------------|---------|
| **christmas-2026/** | Jacoby family gift collection and printable cards | `index.html` | static |
| **robo-skip/** | PWA curling strategist | `index.html` | static |
| **kagami-code-map/** | 3D semantic code viz | `index.html` | static |
| **skippy/** | Beer can recruitment pitch | `index.html` | static |
| **orb/** | Kagami Orb product page | `index.html` | static |
| **clue/** | Clue-themed architecture tour | `index.html` | static |
| **collapse/** | Domino cascade film gallery | `index.html` | static |
| **gen/** | Generative art gallery | `index.html` | static |
| **patent-portfolio/** | 3D patent museum (Three.js) | `index.html` | static |
| **realtime-proxy/** | OpenAI Realtime relay | `server.js` | 8766 |

(`medverify/` is a separate repository living inside this tree; it is ignored
here and not published with the portfolio — see `docs/DEPLOY-STATUS.md`.)

## Deployment

### Architecture

```
Static Portfolio (GitHub Pages)      Satellite Services (Fly.io)
├── 108-work inventory         ───→  realtime-proxy.fly.dev (OpenAI voice relay)
├── Generative art (gen/)
├── 3D experiences (Three.js)
├── Games & puzzles
├── Voice-enabled interfaces
└── Curated galleries
```

**Canonical site**: `https://awktavian.github.io/art/` (GitHub Pages, branch
`main`, folder `/`, `.nojekyll`; verified 2026-07-11 — see
`docs/DEPLOY-STATUS.md`). The branch tree IS the site; no build step.
`medverify/` is a separate ignored repository and is not published here.

**Quality gate**: `npm test` runs `test:unit` (node --test over `tests/unit/`, offline,
no credentials) then the same static + Chromium checks as CI
(link/asset targets, metadata, directory totals, PWA manifests, service
workers). See `docs/QUALITY.md`.

**Vercel**: `vercel.json` remains for incidental preview usage only; it is not
the canonical deployment. Do not configure a custom domain for this repo.
The cache and routing tables below describe that legacy Vercel config.

### Vercel MCP Tools — Capability Map (preview deploys only)

Claude has direct access to the Vercel platform via MCP. Use these tools for all deployment operations.

#### Deployment Lifecycle
| Tool | Use |
|------|-----|
| `deploy_to_vercel` | Trigger deployment from current project state |
| `get_deployment(idOrUrl, teamId)` | Check specific deployment status/details |
| `list_deployments(projectId, teamId, since?, until?)` | View deployment history with date filtering |
| `get_deployment_build_logs(idOrUrl, teamId, limit?)` | Debug build failures (default 100 lines) |

#### Monitoring & Testing
| Tool | Use |
|------|-----|
| `get_runtime_logs(projectId, teamId, ...)` | Filter by env, level, source, status code, query, time range |
| `web_fetch_vercel_url(url)` | Fetch deployed pages (handles Vercel auth automatically) |
| `get_access_to_vercel_url(url)` | Generate 23-hour shareable link for protected deployments |

#### Project & Team Management
| Tool | Use |
|------|-----|
| `list_teams` | Discover teams (returns IDs, slugs, roles) |
| `list_projects(teamId)` | List all projects for a team (max 50) |
| `get_project(projectId, teamId)` | Full project config: env vars, build settings, domains, framework |

#### Collaboration (Toolbar Threads)
| Tool | Use |
|------|-----|
| `list_toolbar_threads(teamId, ...)` | List feedback threads (filter by project, branch, page, status) |
| `get_toolbar_thread(threadId, teamId)` | Read full thread with all messages |
| `reply_to_toolbar_thread(threadId, teamId, markdown)` | Post reply in markdown |
| `edit_toolbar_message(threadId, messageId, teamId, markdown)` | Edit existing message |
| `add_toolbar_reaction(threadId, messageId, teamId, emoji)` | React with emoji |
| `change_toolbar_thread_resolve_status(threadId, teamId, resolved)` | Resolve/unresolve thread |

#### Domain & Docs
| Tool | Use |
|------|-----|
| `check_domain_availability_and_price(names[])` | Check up to 10 domains with pricing |
| `search_vercel_documentation(topic, tokens?)` | Search Vercel docs (default 2500 tokens) |

### Deployment Workflow — Standard Loop

```
1. DEVELOP  → Edit files locally (vanilla JS, no build step)
2. VALIDATE → npm test (static gate + Chromium canary; same as CI)
3. DEPLOY   → push to main — GitHub Pages deploys the branch tree as-is
4. VERIFY   → check the pages-build-deployment Action, then canary the live
             pages under https://awktavian.github.io/art/
5. ITERATE  → fix forward on main
```

### Cache Strategy (vercel.json — previews only)

| Asset Type | Cache Rule | Rationale |
|-----------|-----------|-----------|
| HTML | `max-age=0, must-revalidate` | Always fresh — content changes frequently |
| design-system.css | `max-age=0, must-revalidate` | Design tokens evolve with Kagami upstream |
| `/lib/*.js` | `max-age=31536000, immutable` | Shared libraries — versioned, rarely change |
| Other JS | `max-age=86400` | Project JS — 1 day cache, reasonable staleness |
| Other CSS | `max-age=86400` | Project CSS — 1 day cache |
| Assets (svg/png/jpg/woff2/mid) | `max-age=31536000, immutable` | Binary assets — content-addressed, never change |

### Routing (vercel.json)

- `/apps` → `/apps/index.html`, `/showcase` → `/home/index.html` (rewrites)
- `/medverify` → `https://medverify.fly.dev` (redirect, non-permanent)
- `/realtime-proxy` → `https://realtime-proxy.fly.dev` (redirect, non-permanent)
- `ignoreCommand` skips preview deploys when only medverify/ or realtime-proxy/ changed

## Creative Technology Stack

### Generative Art (`gen/`)
- Hash-seeded deterministic generation via Xorshift128+ PRNG
- 7 colony algorithm variations (Spark, Forge, Flow, Nexus, Beacon, Grove, Crystal)
- Infinite unique variations from URL hash seeds
- "Breathing" animated backgrounds with palette swaps

### 3D Experiences
- **Patent Museum** (`patent-portfolio/`): Three.js museum with Fano plane geometry, Hopf fibrations, octonion algebra visualizations
- **Code Galaxy** (`kagami-code-map/`): Semantic 3D codebase visualization with voice-guided exploration

### Games & Interactive
- **Robo-Skip**: Real-time curling simulator with Monte Carlo shot analysis
- **Rogue**: Roguelike deck builder with daily puzzles
- **GemCraft Daily**: Puzzle game with LLM integration
- **Clue Architecture Tour**: Clue-themed mansion exploration

### Voice-Enabled AI Interfaces
- OpenAI Realtime API via WebSocket relay (realtime-proxy)
- 7 AI voice personas mapped to Fano colonies with catastrophe theory personalities
- Per-project perception/action tool systems for AI sensorimotor interaction

## Realtime Voice Architecture

```
Browser (any art project)
  └── VoiceOverlay.init({ project, tools, onFunctionCall })
        └── RealtimeVoice client (lib/realtime-voice.js)
              └── resolveRealtimeEndpoint('voice')  (lib/realtime-endpoint.js)
                    └── WebSocket → realtime-proxy?project=X&colony=Y  (both required)
                    └── WebSocket → wss://api.openai.com/v1/realtime
```

**Model**: required via `REALTIME_MODEL` — there is no default. `realtime-proxy/fly.toml`
sets `gpt-realtime` together with its four `REALTIME_PRICE_*_PER_MTOK` values
(source: https://developers.openai.com/api/docs/pricing, read 2026-09-04). The former
built-in default `gpt-4o-realtime-preview` is no longer on that page, which is why the
default was removed rather than updated.

**Proxy**: `realtime-proxy/server.js` — token bucket rate limiting (10 msg/s, burst 30),
per-session cost caps ($2 default), max 5 concurrent sessions. Every inbound relay frame
passes a per-frame door before it reaches any sink: text JSON event, bounded —
`MAX_CLIENT_FRAME_BYTES` (default 256 KiB, the size `lib/realtime-voice.js` pins for one
audio delta) for client→upstream and `MAX_UPSTREAM_FRAME_BYTES` (default 1 MiB) for
upstream→client, with the same ceilings set as ws `maxPayload` on both sockets (the library
default is 100 MiB/frame, several times the fly machine's 256 MB RAM). Claude-proxy ticks
carry the same door via `MAX_FRAME_BYTES`, the same admission trio (`MAX_SESSIONS` /
`RATE_*` / `ALLOWED_ORIGINS`, closes 4003/4029), and — since ART-H25 — the same cost cap:
every director turn's `usage` block (Anthropic's own `input_tokens`/`output_tokens`) is
metered through the shared `CostMeter` at `CLAUDE_PRICE_TEXT_{IN,OUT}_PER_MTOK`, and a
session at `SESSION_COST_CAP` cents is cut close **4028** at its next tick, answered on the
error channel first. Since ART-H26 the director also answers the operator read
server.js has, and since ART-H27 the two read surfaces are one contract:
`claude-proxy` `/health` answers server.js's published body
(`{status, sessions, maxSessions, uptime}`) and `/health`+`/stats` sit behind the
same `evaluateHttpCors` origin gate (disallowed Origin 403s, origin-less probes
still reachable), with `/stats` rows carrying the live per-session meter. Cost is metered from the provider's
`usage` block — OpenAI's `response.done`, Anthropic's final message — never estimated per
message; both proxies' `/stats` rows
carry `metered: false` until the first response is billed, so a zero there means
"nothing charged yet" and not "measured as free" — and an over-cap director session
is therefore readable in `/stats` before its next tick is cut. Since ART-H28 the
disconnect **logs** are one format too: both cleanup paths print
`[id] Session ended — <duration>s, <in>↑ <out>↓, <cents>¢ metered over <n> response(s)`
(or `nothing billed (…)` until the first bill), so end-of-session spend survives in
stdout after the `/stats` row drops at the transport close event; since ART-H29 the
**shutdowns** are one contract too — `server.js`'s shutdown calls its cleanup per
session and `claude-proxy` walks its ledger through the same one-shot guard at close
code **1001** `Server shutting down`, so every row's spend lands in stdout before
either proxy exits. Since ART-H30 the connect/disconnect **surrounding** lines are
a deliberate per-proxy decision, not drift: the relay prints identity
(`[s-N] Client connected from <ip> (<origin>) — project:<p> colony:<c>`, then
`[s-N] Client disconnected` — its ledger row is added AFTER the accept log, so a
capacity read there would exclude the session just admitted), and the director
prints capacity (`[claude-proxy] Client connected (n/5)` /
`Client disconnected (n/5)` — read after the ledger add/drop, no project/colony
identity exists in its protocol). Both share the `Client connected` /
`Client disconnected` grep nouns, one print site each, pinned key-for-key by the
ART-H30 fence plus behavioral legs. Since ART-H31 the **error/reject band** is
decided the same way: the transport-error and frame-reject nouns stay honest
per-file shapes (relay `[s-N] Client error:`, director `[claude-proxy] Socket
error:`; relay `[s-N] Client frame rejected (v)` + `[s-N] Upstream frame
rejected (v)`, director `[claude-proxy] Frame rejected (v)`; the relay's
`Upstream …` lifecycle sites and the director's `API error:` / `Failed to parse
response:` / `Error:` channels each stay in their own file — no upstream socket,
no content parser, by construction), pinned key-for-key by the ART-H31 fence;
and every refusal the pair used to make silently now prints ONE shared census
line at the door — `[reject] <who> <reason> (<code>, <knob>)` — so
`grep '[reject]'` counts 4003 origin refuses, 4029 capacity refuses and 4028
cost-cap cuts on both proxies, naming the knob (`ALLOWED_ORIGINS` /
`MAX_SESSIONS` / `SESSION_COST_CAP`) an operator would turn; the relay's
pre-existing 4400 query-param refusal line stays untouched (its door is the
protocol, not an env knob). Since ART-H32 the **rate door** joins that census:
a refused frame or tick prints `[reject] <id> rate limited (retry <N>ms,
RATE_TOKENS_PER_SEC)`, at most once per refill window per session — the window
is the very `retry_after_ms` quantum the refused frame carries, and the
throttle state is a closure local beside each bucket, never global, so one
abusive client cannot silence another's refusals and a chatty client cannot
flood stdout. The HTTP disallowed-Origin **403** stays a deliberate silence:
a per-request probe band has no fair O(1) throttle (per-connection IS
unthrottled; a keyed throttle grows unbounded state on attacker-chosen keys)
and the byte-pinned 403 body already names the refusal to its caller (H26/H27
bodies untouched). Both decisions are mechanically pinned — the rate line, its
guard and the silent 403 block in the ART-H32 clause of the same H31 fence,
with the flood bound proven by execution. Since ART-H33 that proof runs on a
harness **virtual clock**: each bucket is minted with the shared guards'
`nowFn` seam explicit (`Date.now` as the third constructor arg — the
parameter's own default, so shipped runtime behavior is byte-identical), the
node:vm harness can swap its context `Date`, and the rate legs advance time
instead of sleeping 150 ms against the 100 ms window — no timing-dependent
leg left in the suite, and the whole wall-clock surface of the pair (four
`Date.now()` read sites per proxy plus the seam) is fence-pinned so a future
silent time read reddens the harness, not a nightly under load. The
`project` and `colony` query params are required — a connection missing
either is closed with 4400.

**Shared libraries** (lib/):
- `realtime-endpoint.js` — the ONE place a proxy URL is decided; no silent localhost
  default, throws `RealtimeEndpointUnavailable` naming the service when none exists
- `realtime-voice.js` — Push-to-talk mic capture (PCM16 24kHz), audio playback, function
  call routing. `proxyUrl` and `voice` are required constructor options
- `kagami-voices.js` — Colony→voice→personality mapping (7 colonies + orchestrator, catastrophe types); colors and the header Fano table are pinned to the genome by `tests/unit/identity-coherence.test.mjs`
- `voice-overlay.js` — Drop-in voice UI (floating toggle + transcript panel). Key V to toggle, hold Space to talk

## AI-Centric Tool Design

**CRITICAL**: Voice tools are sensorimotor interfaces for the AI, NOT user-facing features.

Every voice-enabled project provides two tool categories:
- **PERCEPTION** — Let the AI observe page state, DOM content, scroll position, animation state
- **ACTION** — Let the AI control the UI: scroll, open modals, trigger animations, navigate, highlight

### Per-Project Tools

| Project | Perception | Action |
|---------|-----------|--------|
| **robo-skip** | `observe_board`, `read_analysis`, `read_game_context`, `describe_shot_type` | `run_analysis`, `execute_shot`, `place_stone`, `remove_stone`, `set_game_state` |
| **kagami-code-map** | `survey_codebase`, `inspect_file`, `scan_cluster`, `find_by_concept`, `measure_similarity`, `trace_dependency_chain` | `fly_to_file`, `fly_to_cluster`, `search_and_highlight` |
| **skippy** | `observe_page`, `read_section`, `read_spec_cards` | `pop_the_can`, `scroll_to_section`, `toggle_sound`, `open_rant_modal`, `close_rant_modal` |
| **orb** | `observe_page`, `read_specs`, `sense_visitor` | `move_eye`, `pulse_orb`, `scroll_to`, `highlight_spec` |
| **clue** | `observe_mansion`, `read_character`, `read_room`, `read_secret_passages`, `read_ending`, `survey_all_characters` | `scroll_to_section`, `show_room_modal`, `show_character_modal`, `reveal_ending`, `activate_secret`, `close_modal` |
| **collapse** | `observe_gallery`, `read_section_content`, `read_camera_shots`, `read_video_state` | `play_video`, `seek_video`, `scroll_to_section`, `navigate_page`, `highlight_image` |

## Colony→Voice Mapping (from lib/kagami-voices.js)

| Colony | Character | Catastrophe | Voice | Color |
|--------|-----------|-------------|-------|-------|
| Spark | Miss Scarlet | Fold (A₂) | alloy | #dc143c |
| Forge | Colonel Mustard | Cusp (A₃) | echo | #e6b800 |
| Flow | Mrs. White | Swallowtail (A₄) | shimmer | #f5f5f5 |
| Nexus | Mr. Green | Butterfly (A₅) | fable | #228b22 |
| Beacon | Professor Plum | Hyperbolic (D₄⁺) | onyx | #8e4585 |
| Grove | The Motorist | Elliptic (D₄⁻) | sage | #2d5a27 |
| Crystal | Mrs. Peacock | Parabolic (D₅) | coral | #00ced1 |
| Kagami | Wadsworth | The Observer | alloy | #c9a227 |

## Running the proxy

```bash
cd realtime-proxy
OPENAI_API_KEY=sk-... \
REALTIME_MODEL=gpt-realtime \
REALTIME_PRICE_TEXT_IN_PER_MTOK=4 REALTIME_PRICE_TEXT_OUT_PER_MTOK=24 \
REALTIME_PRICE_AUDIO_IN_PER_MTOK=32 REALTIME_PRICE_AUDIO_OUT_PER_MTOK=64 \
npm start
```

The proxy refuses to start without all six, naming each missing one. The claude
scene director additionally requires `CLAUDE_DIRECTOR_MODEL` and both
`CLAUDE_PRICE_TEXT_*_PER_MTOK` prices — the same no-default rule: the cap is only
as real as the prices behind it.

Health: `http://localhost:8766/health`
Stats: `http://localhost:8766/stats`
Claude director (when run): health `http://localhost:8767/health`, stats
`http://localhost:8767/stats` — same body shape and origin gate (ART-H26 gate,
ART-H27 `/health` unification; `tests/unit/art-realtime-relay-frames.test.mjs`
pins both).

## Other Shared Libraries (lib/)

- `design-tokens.js` — Design system tokens (mirror of waddle `packages/design-tokens/tokens.json` `colors.colony`; Fano lines from the Kagami genome `colonies.py`; both machine-pinned by `tests/unit/identity-coherence.test.mjs`)
- `kagami-sounds.js` + `kagami-sounds-data.js` — Audio engine
- `kagami-xr.js` — XR features
- `slide-controls.js` — Presentation controller

## Conventions

- Static PWAs: vanilla JS, no build step, IBM Plex Sans/Mono
- Fibonacci timing: 89, 144, 233, 377, 610, 987ms
- Dark void palette, ice/gold accents
- WCAG 2.1 AA accessibility
- `prefers-reduced-motion` respected
- Seeded PRNG for deterministic generative art (Xorshift128+ with FNV-1a hash)

## Kagami Ecosystem Integration

### Design Tokens
`lib/design-tokens.js` mirrors the shared design-token master
(`projects/awkronos-waddle/packages/design-tokens/tokens.json`, `colors.colony` +
`colors.highContrast`), whose seven colony hexes are value-identical to the
palette tier of `packages/kagami-design-tokens/tokens.json` in the Kagami repo.
The Fano line geometry is not a token export at all: it comes from the genome
(`packages/kagami/core/prompts/colonies.py`, per-colony "## Fano Lines" blocks).
Both pins are machine-checked by `tests/unit/identity-coherence.test.mjs`
(`npm run test:unit`) — a prose "snapshot" note is no longer the only defense
against drift. When tokens change upstream, re-export and replace. Never define
parallel tokens here: any second `COLONY_COLORS = {…}` literal outside
`lib/design-tokens.js` is a fork and the checker rejects it.

### Colony System
The `/kagami` skill routes tasks through the 7-colony Fano plane via EFE minimization. Colony→voice mapping in `lib/kagami-voices.js` is the art-project surface of that system. Tasks may arrive with `colony=Y` query param identifying which Fano colony owns the work.

### Dispatch Routing
Art project tasks can be dispatched from the Kagami daemon via `start_code_task`:
```python
start_code_task(
    project="/Users/schizodactyl/projects/art",
    task="...",
    colony="forge"   # optional Fano colony hint
)
```

## MCP Servers

Claude sessions in this project may have access to the following servers
(the `mcp__<hash>__*` tool prefixes are per-install; check the live session):

| Server | Use |
|--------|-----|
| **vercel** | Deploy, monitor, manage Vercel previews |
| **context7** | Current library/framework docs |
| **memory** | Persistent semantic graph |
| **github** | Issues, PRs, file access |
| **docker** | Container operations |
| **playwright** | Browser automation & E2E testing |
| **figma** | Design system, screenshots, diagrams |
| **huggingface** | Model hub, papers, docs |

All MCP tools allowed via `mcp__*` in `.claude/settings.json`. Full Kagami hook chain active.

## MedVerify specifics

MedVerify is a separate repository (`medverify/`, ignored here). See
`medverify/CLAUDE.md` for full documentation. Key points:
- TypeScript strict, ESM with `.js` extensions
- Express + GraphQL + WebSocket on port 3001
- Hono alternative server at `src/server.ts`
- 15+ data source adapters
- Rate limiting: 60 req/min anon, 600 auth
