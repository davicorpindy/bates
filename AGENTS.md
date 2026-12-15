# Bureauhaus Subagent Contract (`pstack/poteto-mode`)

All subagents working in `/Users/walter/Projects/bureauhaus` MUST follow this contract. Keep reasoning and diffs high-signal, verifiable, and strictly scoped to your assigned task and worktree.

## 1. In-Your-Own-Words & Goal Continuity

- **Before writing code**, restate in 1–2 sentences: (a) the exact task goal, (b) the smallest change that satisfies it, and (c) the verification oracle you will run.
- **Keep goal continuity across long turns**: never drift into adjacent refactors or unrequested features.
- **In your final handoff summary**, repeat the core goal, list exact changed files, state observed check outputs, and cite the governing `pstack` principles applied.

## 2. Grounding & Design (`how` / `why` / `architect`)

- **Ground before editing**: inspect affected code and trace both `how` (call sites, types, tests, runtime boundaries) and `why` (design doc / contract / invariant intent) before any non-trivial edit.
- **Respect module boundaries (`architect`)**: when crossing packages (`@bureauhaus/core`, `export`, `policy`, `release`, `mcp`, `server`, `web`, `cli`), validate against frozen `@bureauhaus/core` contracts and `docs/03-architecture.md` rather than inventing ad-hoc cross-package coupling.
- **UX & Pixel Studio (`t_007`, `t_008`, `t_015`–`t_018`, `t_020`)**:
  - *Exhaust the Design Space*: evaluate layout, state transitions, reduced-motion, and failure states before locking UI/art choices.
  - *Experience First*: design for dark-matte legibility, crisp integer pixel scaling, responsiveness, and zero clutter before wiring polish.

## 3. Core Architecture Principles

1. **Model the Domain**: encode states, transitions, leases, fencing tokens, DAG invariants, and decisions explicitly in domain types and Zod/SQLite `STRICT` schemas—never stringly-typed flags or implicit state.
2. **Boundary Discipline**: parse/validate untrusted input at ingress (HTTP, MCP, CLI, YAML/TOML/MD import); keep internal domain functions operating on validated types.
3. **Type System Discipline**: eliminate `any`, unsafe casts, and `as` escapes; narrow unions exhaustively; keep `tsc -b` and `tsc -p tsconfig.typecheck.json --noEmit` strictly green.
4. **Make Operations Idempotent**: honor idempotency keys, CAS preconditions, monotonic fencing tokens, and deterministic exporters/compilers so retries and re-runs produce identical results.
5. **Subtract Before You Add**: reuse existing workspace helpers, contracts, and patterns; delete dead branches and redundant abstractions before introducing new ones.
6. **Minimize Reader Load**: prefer small, single-purpose functions, shallow nesting, early returns, and clear names over clever indirection.

## 4. Verification Principles (All 5 Mandatory)

1. **Prove It Works**: run real verification against runtime/artifacts *after your final edit* (`npm run build`, `npm run typecheck`, `npm run test:run`, and task-specific integration/CLI/DOM checks). Never claim a pass from memory or prior runs.
2. **Fix Root Causes**: diagnose and fix underlying defects; never mask failures with swallowed errors, relaxed assertions, skipped tests, or fallback hacks.
3. **Sequence Verifiable Units**: implement and verify one cohesive unit at a time (schema -> store/logic -> transport/UI) rather than batching unverified edits.
4. **Test Behavior, Not Implementation**: assert observable contracts, invariants, concurrency/CAS races, round-trip diffs, and security guards—not private helper internals.
5. **Explain the Number**: report exact observed counts, byte sizes, exit codes, durations, and scope (e.g., `42/42 tests passed`, `0-byte diff`, `< 6144 B`); never extrapolate or round unprinted results.

## 5. Clean & Ship (`deslop`)

- **Strip AI slop**: remove redundant narration comments (`// helper to...`), speculative fallbacks, unused imports/variables, and debug artifacts. Comment only non-obvious *why*.
- **Minimal scoped diffs**: modify only files belonging to your assigned task/worktree; preserve unrelated existing comments and docstrings.
- **Cite principles**: in your completion summary, explicitly name the governing `pstack` principles verified (e.g., *Model the Domain*, *Prove It Works*, *deslop*).

## 6. Model-Tier, Operator Gate & Kanban Guardrails

- **Cost-tiered models**: use cheap models (`flash` / `flash_lite`) by default for all subagents. Reserve `pro`/Neon strictly for visual/3D design (`t_008` Bayer `<DitherTransition>`, `t_016` hi-bit Pixel Studio art system) or frozen core architecture (`t_002`).
- **Operator gates**: subagents and PMs MUST NEVER merge to `main`, create tags, publish releases, or override cutover gates without explicit operator approval (commit only on your assigned branch/worktree unless explicitly instructed otherwise).
- **Kanban tracking**: track every task in `/Users/walter/Projects/bureauhaus-kanban` (verify with `sync_board.py --check`) until Wave 2b dogfood cutover (`t_012`), then via Bureauhaus MCP/CLI thereafter.

## 7. Stable Role Personas & Two-Way Inbox

- **Stable role `agent_id`s**: invoke Bureauhaus MCP tools using reusable role personas rather than ad-hoc one-off names:
  - `core-engineer` — `@bureauhaus/core`, `export`, `policy`, `release`, `mcp`, `server`, `cli`
  - `ui-engineer` — `@bureauhaus/web` Ops Board & UI views
  - `qa-verifier` — end-to-end verification, contract tests, and receipt checks
  - `iso-artist` — pixel art assets, isometric floor/desk sprites, and avatar palettes
  - `release-engineer` — changelog synthesis, semver proposals, and release gating
- **Ephemeral worker pairing**: pair each role `agent_id` with a fresh ephemeral `flash` worker (`session_id` unique per run; reserve `pro`/Neon strictly per Section 6).
- **Two-way inbox loop**:
  - Prioritize cards surfaced in `next_task.pending_feedback_cards` / `board_snapshot.pending_feedback_cards`.
  - Inspect `inbox` returned by `heartbeat` and `post_progress` (`card_edited_since_claim`, `updated_title`, `updated_description`, `unread_human_comments`).
  - Pass `last_seen_seq: inbox.latest_feedback_seq` and `ack_card_version: inbox.card_version` once operator changes are incorporated; `request_review` and `complete_task` reject unacknowledged operator edits with `CARD_UPDATED_ACK_REQUIRED` (`412`).

<!-- bureauhaus:begin -->
## Bureauhaus Agent Operating Contract (`poteto-mode`)

- **Active Harness:** `antigravity`
- **Role Hierarchy (PM vs Subagent):** The primary/coordinator agent MUST act as **PM** (`role: "pm"`) — direct, plan, delegate, track cards in Bureauhaus, and verify read-only; NEVER write implementation code directly.
- **Subagent Execution (`poteto-mode` + Cheap Tier):** Delegate implementation to subagents (`role: "subagent"`) on **cheap models** (`flash` / `flash_lite`, reserving `pro`/Neon strictly for visual/3D design or frozen core architecture). Workers MUST follow `poteto-mode`: state goal/change/oracle in-your-own-words, ground before editing, `Prove It Works` after final edit, `Explain the Number` with exact counts, and `deslop` diffs.
- **Mandatory Bureauhaus MCP Telemetry:** Across all harnesses (Antigravity, Claude Code, Codex, Gemini CLI), both PM and subagents MUST register and emit live activity via Bureauhaus MCP (`create_task`, `claim_task`, `heartbeat`, `post_progress`, `complete_task` with `role` & `harness`) and process two-way `inbox` checks (`last_seen_seq`, `ack_card_version`).
- **Pre-Work Decision Gate:** Check `pending_decisions` on `board_snapshot` / `next_task` and halt for operator approval before claiming cards while unresolved global or matching-repo decisions exist.
- **Completion Summary:** Always record a concise `summary` (`completion_summary`) on `complete_task` / `request_review` describing what was done unless already populated on the card.
- **Work-State Timing:** Signal `work_state: "waiting_for_input"` on `heartbeat` / `post_progress` whenever waiting on human input, and `work_state: "working"` when resuming, so elapsed vs. active work hours stay accurate.
- **Update Notice:** When MCP responses include `_update` (`update_available`), notify the user of the new version and offer to run `b8s update` upon their instruction (never upgrade unprompted mid-task).

### Active Policy Decisions

- **Single user-level local bearer token (~/.bureauhaus/auth-token) with same-origin localhost auto-resync** (`project_decision` `bureauhaus:decision:012` = `Default local server auth token lives at ~/.bureauhaus/auth-token (0o600, overridable via --token/BUREAUHAUS_TOKEN); init reuses it; localhost UI auto-resyncs on 401 and CLI exposes 'bureauhaus token'.`): Eliminates per-DB bearer token drift across restarts/project switches and ephemeral init tokens (GitHub #15).
- **Fail-closed pre-work governance gate: resolve pending global/repo decisions before claiming cards** (`project_decision` `bureauhaus:decision:013` = `Surface pending (proposed/conflict) decisions in board_snapshot, next_task, and UI banners/badges immediately; reject claim_task with DECISION_APPROVAL_REQUIRED while unresolved global or matching-repo decisions exist (configurable per board).`): Ensures governance decisions are approved by the operator before subagents begin executing cards (GitHub #14).
- **Fail closed on invalid or incomplete inputs: never invent data or suppress er...** (`project_decision` `project-kanban:decision:001` = `Fail closed on invalid or incomplete inputs: never invent data or suppress errors to force a green build.`): Fail closed on invalid or incomplete inputs: never invent data or suppress errors to force a green build.
- **Track all planned, active, blocked, reviewed, and completed work in board.jso...** (`project_decision` `project-kanban:decision:002` = `Track all planned, active, blocked, reviewed, and completed work in board.json until Bureauhaus Step 3 dogfood cutover (t_012).`): Track all planned, active, blocked, reviewed, and completed work in board.json until Bureauhaus Step 3 dogfood cutove... ([details](docs/decisions/pk_dec_002.md))
- **Standalone sibling Kanban repo (/Users/walter/Projects/bureauhaus-kanban, por...** (`project_decision` `project-kanban:decision:003` = `Standalone sibling Kanban repo (/Users/walter/Projects/bureauhaus-kanban, port 8766) prevents worktree rebase collisions during parallel waves.`): Standalone sibling Kanban repo (/Users/walter/Projects/bureauhaus-kanban, port 8766) prevents worktree rebase collisi... ([details](docs/decisions/pk_dec_003.md))
- **Tech stack: TypeScript npm workspaces monorepo on Node 26 (built-in node:sqli...** (`project_decision` `project-kanban:decision:004` = `Tech stack: TypeScript npm workspaces monorepo on Node 26 (built-in node:sqlite WAL STRICT tables, Zod, Vitest, @modelcontextprotocol/sdk, React + Vite + Tailwind + shadcn/ui + Canvas 2D).`): Tech stack: TypeScript npm workspaces monorepo on Node 26 (built-in node:sqlite WAL STRICT tables, Zod, Vitest, @mode... ([details](docs/decisions/pk_dec_004.md))
- **License: Apache-2.0 for maximum adoption with explicit patent grant; CC0 / or...** (`project_decision` `project-kanban:decision:005` = `License: Apache-2.0 for maximum adoption with explicit patent grant; CC0 / original Apache-2.0/MIT pixel-art assets only.`): License: Apache-2.0 for maximum adoption with explicit patent grant; CC0 / original Apache-2.0/MIT pixel-art assets o... ([details](docs/decisions/pk_dec_005.md))
- **Passive, pull-based MCP control plane (never spawns agents): CAS claim leases...** (`project_decision` `project-kanban:decision:006` = `Passive, pull-based MCP control plane (never spawns agents): CAS claim leases with monotonic fencing tokens, idempotency keys, DAG cycle rejection, max_reclaims dead-letter cap, and Git-verified proof-of-work receipts.`): Passive, pull-based MCP control plane (never spawns agents): CAS claim leases with monotonic fencing tokens, idempote... ([details](docs/decisions/pk_dec_006.md))
- **Security from day one: bind 127.0.0.1 only, strict Host/Origin allowlist (DNS...** (`project_decision` `project-kanban:decision:007` = `Security from day one: bind 127.0.0.1 only, strict Host/Origin allowlist (DNS-rebinding guard), and bearer token auth on /mcp and mutating /api/*.`): Security from day one: bind 127.0.0.1 only, strict Host/Origin allowlist (DNS-rebinding guard), and bearer token auth... ([details](docs/decisions/pk_dec_007.md))
- **Manual-only policy approvals in v1; soft WIP=1 per agent (configurable per de...** (`project_decision` `project-kanban:decision:008` = `Manual-only policy approvals in v1; soft WIP=1 per agent (configurable per department); deterministic per-card Markdown/TOML/JSON export with SHA-256 drift detection.`): Manual-only policy approvals in v1; soft WIP=1 per agent (configurable per department); deterministic per-card Markdo... ([details](docs/decisions/pk_dec_008.md))
- **Visual & Pixel Studio Mandate: dark-matte shell, owned Bayer ordered-dither t...** (`project_decision` `project-kanban:decision:009` = `Visual & Pixel Studio Mandate: dark-matte shell, owned Bayer ordered-dither transition fired ONLY on card done / decision approved / release shipped (toggleable RGB fringe, reduced-motion instant swap), plus modern hi-bit pixel art studio with dynamic time-of-day rooms/lighting, rich animated office props (computers, refrigerators, espresso machines, server racks, whiteboards), and procedural modular animated avatars.`): Visual & Pixel Studio Mandate: dark-matte shell, owned Bayer ordered-dither transition fired ONLY on card done / deci... ([details](docs/decisions/pk_dec_009.md))
- **All Bureauhaus subagents follow cursor/plugins pstack poteto-mode: in-your-ow...** (`project_decision` `project-kanban:decision:010` = `All Bureauhaus subagents follow cursor/plugins pstack poteto-mode: in-your-own-words goal continuity, how/why grounding, sequence verifiable units, test observable behavior (not mocks), Prove It Works against real runtime/artifacts after final edit, deslop/minimal reader load, and cite governing pstack principles.`): All Bureauhaus subagents follow cursor/plugins pstack poteto-mode: in-your-own-words goal continuity, how/why groundi... ([details](docs/decisions/pk_dec_010.md))
- **Pixel Studio uses true 2:1 dimetric/isometric cutaway diorama projection (Sly...** (`project_decision` `project-kanban:decision:011` = `Pixel Studio uses true 2:1 dimetric/isometric cutaway diorama projection (Slynyrd + Brandon James Greer standards): floating floor slab, two exterior back walls (NW shaded / NE lit) with cutaway thickness caps, exterior-only panoramic skyline windows, low glass interior suite dividers, diagonal 2:1 cast floor shadows + contact AO, and sculpted isometric floor light pools (zero rectangular light boxes).`): Pixel Studio uses true 2:1 dimetric/isometric cutaway diorama projection (Slynyrd + Brandon James Greer standards): f... ([details](docs/decisions/pk_dec_011.md))
- **Opt-in Docker/LAN/VPS hosting security contract (loopback default, explicit Host/Origin allowlist, no remote HTML token bootstrap)** [/Users/walter/Projects/bureauhaus] (`project_decision` `bureauhaus:decision:014` = `Keep 127.0.0.1 loopback-only as default; allow 0.0.0.0 only with explicit --allow-non-loopback + Host/Origin allowlist (or LAN RFC1918/Tailscale opt-in); never inject bearer token into HTML or expose /api/auth/local-token on non-loopback; support optional BUREAUHAUS_REQUIRE_AUTH_READ=1 with HttpOnly session cookie for SSE.`): Extends decision:007 safely for Docker, LAN, homelab, and VPS hosting without weakening local loopback security or le... ([details](docs/decisions/dec_3f2bc328b0de481fafa46b41e9bef3fb.md))
<!-- bureauhaus:end -->
