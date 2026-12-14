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
