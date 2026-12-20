# Changelog

## [1.4.2] - 2026-12-19

- **SSE Replay Toast Suppression (PR #7)**: Suppressed decision alert toasts and redundant refreshes on replayed historical SSE events.

## [1.4.1] - 2026-12-19

- **Lease Sweeper Done/Review Guard (`AGENT-03`)**: Closed active leases and released assigned agents when `updateCard` moves cards to `done` or `archived`, and guarded `sweepExpiredLeases` so expired leases on `done`, `archived`, `review`, or `blocked` cards are marked expired without reverting cards back to `ready` (only `in_progress` cards reclaim).
- **Graph Collapsed Done-Only Lane Border Fix (`UI-19`)**: Removed the hardcoded `Math.max(220, ...)` and `Math.max(120, ...)` lane box clamps in `GraphView` so collapsed done-only swimlanes render at their exact layout dimensions with full `16px` `LANE_GAP` separation and zero border overlap.

## [1.4.0] - 2026-12-18

- **Done Card Visibility Toggle (`UI-14`)**: Kept done-only lanes and ungrouped done cards visible when `showDone` is enabled, persisted `expandedDoneGroups` in `localStorage`, fixed the inverted `Done (N)` active highlight, and added a 3-mode **Hide Done / Fold Done / Show All Done** control in the Graph `Display` menu.
- **Graph Dependency Arrow Geometry (`UI-15`)**: Switched SVG arrow markers (`#bh-arrow`, `#bh-arrow-live`, `#bh-arrow-yolo`) to `markerUnits="userSpaceOnUse"` with `refX="0"` so strokes terminate at the arrowhead base (keeping animated `.bh-edge-live` flow intact) and tips attach flush to target cards, routed all edge origins from source card centers, and clamped tight-gap curve offsets.
- **Anime.js Motion & Theme-Aware Sliders (`UI-16`)**: Added `animejs` (`^5.1.0`) with a reduced-motion-safe motion module (`motion.ts`), styled `.bh-slider` range controls for Graph `gap`/`zoom` and Pixel Studio sky time, and wired subtle entrance/stagger animations across `TaskDrawer`, `InboxBell`, `ActivityLog`, `InboxView`, `OpsBoard`, and `DecisionsBoard` while preserving `<DitherTransition>`.
- **Dedicated Inbox View & Unified Approve Flow (`UI-18`)**: Added a dedicated `Inbox` view (`I` shortcut + sidebar badge) grouped by **Waiting for You**, **Review**, and **Proposed** with `Prev`/`Next` stepping, inline actions, and **Approve All**; updated `/api/inbox` to exclude already-approved `review` cards; and unified `OpsBoard` Approve to auto-move unleased cards to `done` with immediate inbox refresh.
- **README Screenshots & Color Scheme Gallery**: Refreshed `README.md` with Retina screenshots across Graph, Kanban, Decisions, Card Detail, and all 7 built-in WCAG AA themes (`docs/assets/bates-*.png`).

## [1.3.2] - 2026-12-18

- **Helium Default Subagent Model (PR #4)**: Switched the default subagent model from `flash` to `helium` across policy guidance and defaults.
- **Decision-Conflict Deadlock Fix (PR #5)**: Unblocked conflict resolution when retiring decisions and allowed dismissing pending decisions.

## [1.3.1] - 2026-12-16

- **Graph Card Accent Bar Alignment (`UI-08`)**: Replaced curved `borderInlineStart` on `GraphView` cards with the inset vertical accent bar (`inset-y-2 left-0 w-0.5 rounded-r`) matching Kanban `OpsBoard`.

## [1.3.0] - 2026-12-16

- **UI & Accessibility Overhaul (`UI-01`–`UI-06`)**: Enforced WCAG AA contrast across all 7 themes in `tokens.css` (removing global `text-[9px..11px]` overrides, adding `44px` touch targets and `--bh-scrim`), upgraded to a flex `<aside>` rail with footer version/SHA lockup, added a single-row wrapping command bar and inline `Proposed + New` workflow, fixed non-clipping Kanban badges and horizontal scroll grid (`ActivityLog` flex sibling), introduced a right-docked `TaskDrawer`, updated `GraphView` with custom progress tracks, zoom icons, and empty-state CTAs, and fixed layout/wrapping in `DecisionsBoard`, `ReleaseTrain`, and `PixelStudio`.
- **Caveman & Ponytail Token Compression (`TOKENS-01`–`TOKENS-03`)**: Vendored offline `JuliusBrussee/caveman` (Apache-2.0) & `DietrichGebert/ponytail` (MIT) compression skills via `b8s skills list|install`, implemented deterministic `@bates/policy` instruction compression (`~32.5%` reduction on the live policy bundle), added `b8s policy preview --style off|caveman|ponytail|both` and `GET /api/policy/preview`, added `DecisionsBoard` compression telemetry + preview panel, and fixed `propose_task` / `batch_propose` `group` alias handling.
- **Configurable Department Worker Limits (`AGENT-02`, `UI-07`)**: Standardized `wip_limit: 0` = Unlimited across core and policy admission (default `0`), added `GET`/`PATCH /api/departments` capacity API (`active_count`, `at_capacity`), `b8s workers list|set`, MCP `board_snapshot`/`next_task` capacity fields, `WorkerLimitsModal`, command-bar capacity pill, and `Waiting · {dept}` indicators.

## [1.2.1] - 2026-12-16

- **Remove Redundant `NeedsYou` Header Button & Modal (`web`)**: Removed the redundant `NeedsYou` header button and modal while preserving `InboxBell` and desktop notification deduplication (`collectNotificationKeys`).
- **Agent Workstream Group Guidance (`core`, `mcp`, `policy`, `cli`)**: Exposed `groups` on `board_snapshot`, added explicit `group`/`group_id` and `auto_group` inference on `create_task`, and embedded workstream group instructions across the policy compiler (`AGENTS.md`/`CLAUDE.md`/`GEMINI.md`/`.cursor/rules/bates.mdc`), MCP server instructions & tool descriptions, and `.agents/skills/bates/SKILL.md`.

## [1.0.0-bates] - 2026-12-16

- **Rebrand & Repository Cutover**: Cut over to `davicorpindy/bates`, `@bates/*` workspace packages, `bates` / `b8s` CLI binaries, `BATES_*` env vars (with `BUREAUHAUS_*` fallback), `~/.bates/` state, `BatesServer` / `com.bates.server` launchd/systemd service, plus `NOTICE` and `THIRD_PARTY_NOTICES.md` attribution.
- **SQLite Migration `006_bates_kanvas_workflow` & Fail-Closed DAG Gate (`core`)**: Added `groups`, `<PREFIX>-<NN>` task keys, 5-state human-gated workflow with `derived_blocked`, `waiting_for_human`/`ask`, `task_notes`, and fail-closed Verified YOLO DAG gate.
- **Kanvas-Parity CLI, Skill, MCP & Bidirectional Sync (`cli`, `mcp`, `export`)**: Added 14 Kanvas-parity `b8s` agent verbs, `.agents/skills/bates/SKILL.md`, 27 `@bates/mcp` tools, and bidirectional `bates-board.json` & `kanvas.json` sync.
- **Pure-TS Graph Engine & Unified `@bates/web` (`graph`, `web`, `server`)**: Added zero-dependency `@bates/graph` DAG layout engine and unified `@bates/web` UI with Graph View, 5-column Kanban, shared Task Drawer, multi-select undo stack, and WCAG AA dark/light themes.
- **Attachments, Cross-Board Inbox, Tailscale QR & Offline HTML Export (`server`, `web`, `export`, `cli`)**: Added magic-byte raster image attachments with draft-preserving previews, cross-board SSE review inbox with `Shift+Arrow` board switching and `b8s close`, authenticated `--tailscale` QR `HttpOnly` cookie handoff, and offline `b8s export --html` snapshot exporter.

## [0.16.0-dev]

- **Auto Idle-to-Offline Agent Retirement (`core`, `server`)**: Added automatic idle agent retirement (`600s` subagent / `1800s` PM TTLs) with lazy sweep + 30 s server sweeper, `agent.offline` SSE events, active-only `/api/agents` default (`?include_offline=1` opt-in), and manual `retireAgent` / `retireIdleAgents` endpoints (`POST /api/agents/:id/offline`, `POST /api/agents/retire-idle`).
- **Studio Offline Filtering, Render Cap & Walk-Out Departure (`web/studio`)**: Filtered offline agents from Studio, added `MAX_VISIBLE_STUDIO_ACTORS = 18` render cap prioritizing active/PM crew, and added smooth doorway walk-out departure animation for retired actors.
- **Manual Studio Retirement Controls (`web`)**: Added **Send Home** button in the Studio agent inspector and **Clear idle (N)** toolbar button with live `agent.offline` SSE refresh.

## [0.15.0-dev]

- **Persistent Per-Project Studio Simulation (`t_100`)**: Added a persistent per-project Studio simulation registry (`simulation-registry`) so agents do not re-spawn on tab switches, existing crew spawn seated at their desks, remount catch-up ticks are capped, and camera/view state persists across navigation.
- **Suffix-Free Crew Names & Role Subtitles (`t_101`)**: Expanded the crew identity pool to 376 suffix-free names with role subtitles and roster-aware stable uniqueness across Studio, `OpsBoard`, `CardModal`, and `ActivityLog`.
- **Agent-Chosen `display_name` with Operator Override (`t_102`)**: Added optional `display_name` support on `claim_task` and `heartbeat` with operator-override protection (rejecting agent overwrites once customized by the operator) and web UI precedence over generated crew names.
- **Progress Nudges, System Milestones & Cadence Contract (`t_103`)**: Added `progress_hint` nudges on `claim_task` and `heartbeat`, automatic system milestone progress events on card lifecycle transitions, and an explicit ~90 s progress cadence in the compiled agent contract and `poteto-agent` prompt.
- **Live Progress Freshness, Timeline & Heartbeat Collapsing (`t_104`)**: Added live progress freshness labels (amber >3 min, coral >6 min), a Progress Timeline section in `CardModal`, and consecutive heartbeat collapsing in `ActivityLog`.

## [0.14.0-dev]

- **Shared Creative Studio, Customizable Crew & Live Assignments**: Redesigned Pixel Studio into the shared Creative Studio (`iso-room`, `iso-exhibits`, `renderer`), added customizable crew names, wardrobe, and desk companions (`CrewEditor`, `studio/identity`), and surfaced live agent progress and assignment displays across `OpsBoard`, `CardModal`, and `ActivityLog`.
- **Optional Per-Card Human Approval Gate (`requires_approval`)**: Added optional per-card `requires_approval` gating that enforces human review approval before completion, blocks metadata verdict/policy spoofing, and automatically extends active worker leases upon approval.
- **Offline SHA-256-Pinned `pstack` Skills & Docker Build Context Fix**: Added vendored SHA-256-pinned `pstack` skills (`vendor/pstack`, `scripts/pstack.mjs`, `pstack_skill` MCP tool, `poteto-agent` prompt, `pstack://skills/*` resources, `b8s skills list|install`, weekly CI check workflow) and updated `.dockerignore` (`!vendor/pstack/**/*.md`) so vendored skill Markdown files are preserved in Docker builds.

## [0.13.0-dev]

- **Human Review Approve / Deny Lifecycle (`t_094`)**: Added core `reviewCard` approve/deny verdict lifecycle, bearer-protected `POST /api/cards/:id/review` with live SSE broadcast, `inbox.review_decision` and `pending_feedback_cards.review_verdict` agent feedback surfacing, and updated compiled policy docs.
- **Ops Board, CardModal & ActivityLog Review UI (`t_095`)**: Added inline Approve/Deny buttons and `APPROVED · AGENT NOTIFIED` pill on `OpsBoard` cards, a `CardModal` Human Review panel, and `REVIEW APPROVED` / `REVIEW DENIED` badges in `ActivityLog`.
- **Lazy Lease Auto-Sweep, PM Force-Release & `get_policy` Repo Normalization (`t_096`)**: Added lazy automatic expired-lease sweeping across `nextTask`, `getBoardSnapshot`, and `claimCard`, PM/operator `force: true` release on `release_task` without spoofing worker identity, and `get_policy` repo-path normalization with `pending_decisions`/`board_policy` visibility.
- **Background Server Lease Sweeper & 1-Click Release Lease UI (`t_097`)**: Added periodic background server lease sweeping (`card.lease_expired` SSE event), bearer-protected `POST /api/cards/:id/release`, and a 1-click **Release Lease** button in `CardModal`.
- **Incremental TypeScript & Vitest Workspace Caching (`t_098`)**: Enabled incremental TypeScript project references (`./dist/tsconfig.tsbuildinfo`, `@bureauhaus/web` `emitDeclarationOnly`), incremental `tsconfig.typecheck.json` and Vitest caching, and granular `build:core`, `build:backend`, and `build:clean` npm scripts.
- **Vite Persistent Cache & Deterministic Bundle Splitting (`t_099`)**: Configured persistent Vite `cacheDir` and deterministic Rollup `manualChunks` (`vendor-react`, `vendor-icons`, `studio`, `vendor`), eliminating `> 500 kB` bundle size warnings.

## [0.12.0-dev]

- **Dynamic `/workspaces` Repo Discovery & Path-Mapping Git Verification (`t_086`)**: Added `GET /api/projects/discover` and the "Discover Mounted Repos" workflow in `ProjectManagerModal` for multi-project Docker `/workspaces` discovery, plus `BUREAUHAUS_PATH_MAPPINGS` host-to-container Git verification translation.
- **4-Tier Receipt Verification Trust Model (`t_087`)**: Added the 4-tier receipt verification model (`verified`, `verified_remote`, `client_attested`, `agent_asserted`), SQLite migration `005_receipt_verification_tiers`, HMAC-SHA256 client attestation signing/verification, per-project `receipt_policy.allowed_modes` enforcement, and Web UI trust-tier badges.
- **Remote MCP Stdio Bridge (`t_088`)**: Added the local `b8s mcp --remote <url>` stdio bridge with workstation Git verification, HMAC `client_attested` receipt signing, remote policy sync (`--sync-policy`), and `b8s config <harness> --server-url <url> --bridge`.
- **VPS Remote Git Mirror & GitHub API Verifier (`t_089`)**: Added server-side `verified_remote` proof-of-work verification via bare Git mirrors (`BUREAUHAUS_MIRRORS_DIR`) and GitHub Commits API (`BUREAUHAUS_GITHUB_TOKEN`), strict URL safety and secret redaction, and updated VPS Docker Compose/docs.
- **`.git`-less Container Version Resolution (`t_090`)**: Fixed `resolveInstalledVersion()` inside `.git`-less Docker containers so it resolves the root monorepo `package.json` instead of falling back to `packages/cli/package.json`.

## [0.11.0-dev]

- **Windows & POSIX Port-PID Restart Fallback & Fail-Closed Update Verification (`t_081`)**: Added Windows (`netstat.exe -ano -p TCP`) and POSIX (`lsof`) port-listener PID fallback termination to `b8s service restart`, `--expected-version` fail-closed restart verification, live version and PID reporting in `b8s service status`, and module-repo resolution in `b8s update`.
- **Opt-In Non-Loopback Hosting & Read-Auth Session Cookies (`t_082`)**: Added opt-in non-loopback network hosting (`--allow-non-loopback`, Host/Origin allowlists, `lan`/Tailscale modes, mapped external `Host` port support), `--require-auth-read` with `HttpOnly; SameSite=Strict` session cookies for SSE, and a loopback-only HTML token bootstrap gate.
- **Docker BuildKit Image & Compose Deployments (`t_083`)**: Added a BuildKit 6-stage layer-cache-optimized `Dockerfile`, `.dockerignore` (including `**/*.tsbuildinfo`), and LAN plus Caddy HTTPS VPS `docker-compose` setups.
- **Hosted Web UI Auth & Remote HTTP MCP Setup (`t_084`)**: Added the hosted Web UI token/session authentication flow, `HOSTED` header badge, and `SetupGuide` remote HTTP/HTTPS MCP configuration snippets.
- **Remote MCP CLI Configuration & Docker Hosting Docs (`t_085`)**: Added `b8s config <harness> --server-url` remote `/mcp` endpoint normalization and `docs/docker-hosting.md`.

## [0.10.1-dev]

- **Server Runtime Tracking & Graceful Shutdown (`t_078`)**: Added live server runtime tracking (`~/.bureauhaus/server-runtime.json`), exposed `ui_build_id` and `pid` on `/api/health` and SSE `hello` events, and added bearer-protected `POST /api/system/shutdown` broadcasting `server.restarting` before shutting down cleanly.
- **Universal Service & Server Restart Engine (`t_079`)**: Added `b8s service restart [--if-running]` across OS services (`launchd` / `systemd` / Windows Task Scheduler with detached `node.exe` teardown before `schtasks /Run`) and standalone `serve` processes, wired automatically into `b8s update`.
- **Automatic Web UI Reload on Update (`t_080`)**: Added automatic browser GUI/UI reload when server `version` or `ui_build_id` changes, featuring fast health polling on `server.restarting`, a modal-open safety guard, and a `Cancel` option.

## [0.10.0-dev]

- **Open-Loft Pixel Studio Redesign (`t_077`)**: Redesigned Pixel Studio into an open-loft cutaway diorama (`design/studio-loft`) with panoramic skyline glazing, open suites, and layered floor/wall lighting while preserving single celestial/cloud drift direction (`t_049`) and calm avatars/nameplates (`t_050`).
- **Project Manager API & UI (`t_073`)**: Added full project management endpoints and `ProjectManagerModal` supporting add by folder or file path, inline rename, confirmed removal, DB/card/agent/decision details, detected agent configs, and one-click Sync Agent Files.
- **Agent Auto-Detection & Governance Sync (`t_074`)**: Added dot-folder and instruction file auto-detection (`.claude/`, `.gemini/`, `.codex/`, `.cursor/rules/bureauhaus.mdc`, `.agents/`, `CODEX.md`), `GovernanceBanner` one-click Quick Approve, and automatic instruction sync on project add and decision approve/retire.
- **Pixel Studio Live Clock Default (`t_075`)**: Set Pixel Studio's default lighting mode to Live Clock so studio lighting tracks local time out of the box.
- **Reworked `<DitherTransition>` & CRT RGB Fringe (`t_076`)**: Upgraded `<DitherTransition>` with a shimmer wave and cross-column/lane remount celebration triggering, and enabled CRT RGB Fringe by default with a tooltip and live toggle preview.

## [0.9.6-dev]

- Fixed: `b8s service install` on Windows no longer needs Administrator — the scheduled task's logon trigger and principal are now scoped to the current user (`DOMAIN\user`), fixing `schtasks: Access is denied` (t_072).

## [0.9.5-dev]

- Fixed: `b8s service install` on Windows no longer fails with `schtasks: The task XML is malformed (1,40) unable to switch the encoding` — the Task Scheduler definition is now written as UTF-16LE with a BOM and CRLF line endings and declares UTF-16, as schtasks requires (t_071).

## [0.9.4-dev]

- Fixed: `b8s update` is now bootstrap-safe — after `git pull` it hands the remaining steps (install, build, web build, link) to the freshly pulled `scripts/update-steps.mjs` (plain ESM, no build step), so fixes to the update process apply on the very run that pulls them and a stale/broken build can always self-heal (t_070).

## [0.9.3-dev]

- Fixed: `b8s update` on Windows no longer fails with `spawn EINVAL` — npm/.cmd shims now run through a shell on win32 (Node CVE-2024-27980 hardening), with shell-metacharacter rejection and a manual fallback hint on EINVAL/ENOENT (t_069).

## [0.9.2-dev]

- Fixed: `b8s update` no longer aborts after `npm install` on git-clone installs — regenerated stale package-lock.json, updater now ignores/restores lockfile-only changes before `git pull --ff-only`, and lists offending files when the tree is genuinely dirty (t_068).

## [0.9.1-dev]

### CLI Shorthand & Self-Update (`t_064`, `t_065`, `t_066`, `t_067`)
- **`b8s` CLI Shorthand (`t_064`)**: Exposed `b8s` as a first-class binary alias alongside `bureauhaus` in `@bureauhaus/cli`, CLI `--help`, and `README.md`.
- **Effortless One-Command `b8s update` & Periodic Live Surfacing (`t_065`, `t_066`, `t_067`)**:
  - `b8s update` / `bureauhaus update` pulls cleanly, installs dependencies, builds TypeScript & Web bundles, refreshes global `npm link --workspace=@bureauhaus/cli` shims best-effort, restarts any installed OS service cleanly, and clears stale update caches.
  - Fixed `resolveInstalledVersion()` to report the real root `package.json` version (`0.9.1-dev`), added prerelease-aware `/releases?per_page=10` GitHub checks, and scheduled 6h periodic checks in `runServe` broadcasting `update.available` over SSE.
  - Surfaced cached `_update` metadata on MCP `board_snapshot` / `next_task` plus the **Update Notice** rule in compiled harness contracts, and upgraded `UpdateBanner` with `b8s update`, a one-click **Ask Agent** prompt copy button, live `update.available` SSE updates, and 30-min periodic `/api/health` checks.

## [0.9.0-dev]

### Windows & Onboarding (`#6`, `#7`, `#8`, `#9`, `#10`)
- **Direct Windows MCP invocation & UTF-8 BOM safety (`t_046`, `t_047`, `#6`, `#7`)**: Default Windows MCP client configs to `process.execPath` (`node.exe`) with the absolute CLI entry path, and strip UTF-8 BOMs across `projects.json` and JSON/TOML config writers.
- **Native Windows service persistence & PowerShell 5.1/7 installer (`t_048`, `#8`)**: Add Windows Scheduled Task / native background service persistence for `bureauhaus service` alongside a cross-version PowerShell 5.1/7 `scripts/install.ps1` and `docs/windows-setup.md`.
- **Real project name inference (`t_046`, `t_056`, `#9`)**: Infer meaningful project names from `package.json`, git remote, or directory basename during `bureauhaus init` and `bureauhaus projects add` instead of generic fallbacks.
- **Primary-repo onboarding contract (`t_057`, `#10`)**: Update `README.md`, `docs/setup-agents.md`, and `SetupGuideModal` so setup agents ask for the user's primary repository instead of initializing inside the Bureauhaus tool clone or hardcoding a `--db` path.

### Deterministic MCP Projects, Auth Recovery, Live Governance & E2E Sync (`#5`, `#11`, `#14`, `#15`)
- **Dynamic MCP project routing & fail-closed guards (`t_053`, `t_056`, `#11`)**: Add dynamic per-session project routing, `roots/list` auto-binding, `list_projects` / `register_project` / `select_project` MCP tools, fail-closed `bureauhaus mcp` routing without silent fallback, and non-hijacking `bureauhaus serve`.
- **Unified global auth token & localhost auto-resync (`t_054`, `t_056`, `t_058`, `t_061`, `#15`)**: Store the default bearer token at `~/.bureauhaus/auth-token` (`0o600`), expose `bureauhaus token`, add `/api/auth/local-token` same-origin recovery, and wire automatic 401 re-sync, `AuthModal`, and live SSE project switching into the web app shell.
- **Fail-closed pre-work governance gate (`t_045`, `t_052`, `t_053`, `t_059`, `t_061`, `#14`)**: Surface pending (`proposed`/`conflict`) decisions in `board_snapshot`, `next_task`, `GovernanceBanner`, and `DecisionsBoard` badges, and reject `claim_task` with `DECISION_APPROVAL_REQUIRED` while unresolved global or matching-repo decisions exist.
- **Live WAL-to-SSE zero-refresh sync & E2E regression matrix (`t_054`, `t_058`, `t_061`, `t_062`, `#5`)**: Backfill recent events on SSE connect, stream live SQLite WAL mutations from stdio MCP agents to the web shell without refreshes, and verify `#1`–`#15` end-to-end in `e2e-live-sync.test.ts`.

### Task Completion Summaries & Dual Work-Hours Metrics (`#13`)
- **Work timing, segments & completion summaries (`t_045`, `t_052`, `t_053`, `t_054`, `t_055`, `#13`)**: Persist `completion_summary`, `started_at`, `completed_at`, and `card_work_segments` in SQLite; enforce summary capture in compiled harness contracts; preserve metrics across Markdown/JSON export and import; and aggregate board/release work-hours in the server API.
- **Metrics UI across cards, board & releases (`t_060`, `t_061`, `#13`)**: Render wall-clock elapsed duration, active agent work duration, and completion summaries in `WorkMetricsBadge`, `CardModal`, `OpsBoard`, and `ReleaseTrain`.

### Ops Board & Isometric Pixel Studio (`#1`, `#2`, `#3`, `#4`, `#12`)
- **Unified sky panorama & celestial drift (`t_049`, `#1`, `#2`)**: Share a single building-wide sun/moon cycle and unified screen-space cloud drift across both NW and NE cutaway windows.
- **Calm avatars & readable nameplates (`t_050`, `#3`, `#4`)**: Tune avatar walking speed, dwell timing, and animation cadence for calmer studio motion with crisp, legible nameplates.
- **Ops Board Backlog column (`t_051`, `#12`)**: Expose the `Backlog` column and backlog card support directly in `OpsBoard` and `CardModal`.

## 0.8.0-dev

- t_040
- t_041
- t_042
- t_043
- t_044

## 0.7.0-dev

- t_035
- t_036
- t_037
- t_038
- t_039

## 0.6.0-dev

- t_028
- t_029
- t_030
- t_031
- t_032
- t_033
- t_034
