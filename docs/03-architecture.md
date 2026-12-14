# 03 — Architecture: Design-it-Twice, Contracts & Modern Hi-Bit Pixel Studio

*Source grounding: `pstack` `/architect` Design-it-Twice decision record + operator aesthetic mandate.*

---

## 1. Design-it-Twice Candidate Comparison

| Dimension | **Candidate A (Winner): TypeScript Monorepo (`npm` workspaces, Node 26 + `node:sqlite` + React/Vite)** | **Candidate B: Go Single-Binary Backend + Embedded React/TS Frontend** |
|---|---|---|
| **Contract Ownership** | **Single owner:** One Zod schema package (`@bureauhaus/core`) drives SQLite, all 12 MCP tools, HTTP/SSE, CLI, and React UI with zero schema drift. | Split ownership: Go structs + manual/codegen TypeScript mirrors; drift risk across parallel subagents. |
| **MCP Ecosystem** | First-class official `@modelcontextprotocol/sdk` (`stdio`, 2026 stateless Streamable HTTP, MCP Apps `ui://`). | Community Go SDKs lag spec revisions and MCP Apps `ui://`. |
| **Parallel Subagent Velocity** | Disjoint workspace packages let 4+ `flash` subagents work concurrently in separate worktrees against frozen TS interfaces. | Cross-language boundaries slow cheap subagents and raise integration friction. |
| **Local Runtime** | Node `v26.4.0` + built-in `node:sqlite` + `npm` already installed; zero native compilation needed. | Fast static binary and lower idle RAM, but slower iteration for UI + MCP Apps. |

**Decision:** **Candidate A (TypeScript `npm` workspaces monorepo on Node 26)**.

---

## 2. Package DAG & Ownership Boundaries

```mermaid
flowchart LR
  CLI["@bureauhaus/cli\ninit / serve / mcp / export / import / policy"] --> SERVER["@bureauhaus/server\n127.0.0.1 HTTP + SSE + Security"]
  CLI --> MCP["@bureauhaus/mcp\n12 Tools + Resources (stdio / HTTP)"]
  CLI --> EXPORT["@bureauhaus/export\nPer-Card MD/TOML/JSON + Kanban Migrator"]
  CLI --> POLICY["@bureauhaus/policy\nAGENTS.md Compiler + Drift Reconciler"]
  SERVER --> MCP
  SERVER --> CORE["@bureauhaus/core\nStore, Events, Leases, DAG, Admission, Receipts"]
  MCP --> CORE
  EXPORT --> CORE
  POLICY --> CORE
  RELEASE["@bureauhaus/release\nSmart SemVer + Changelog + Config Emitter"] --> CORE
  WEB["@bureauhaus/web\nOps Board, Decisions, Pixel Studio, Release, Dither"] -. "REST + SSE" .-> SERVER
```

| Package | Sole Responsibility |
|---|---|
| `@bureauhaus/core` | Domain types, Zod schemas, `Store` interface, `SqliteStore` (`STRICT` WAL), CAS claim leases + fencing tokens, idempotency, OCC, DAG frontier + cycle rejection, fractional indexing, `GitReceiptVerifier`, admission hooks |
| `@bureauhaus/export` | Deterministic per-card Markdown+frontmatter, `board.toml`, `board.json` export, SHA-256 3-way drift importer, `/project-kanban` `board.json` migrator |
| `@bureauhaus/policy` | Decision lifecycle, scope/polarity conflict detector, `review_after` staleness, `AGENTS.md` + `CLAUDE.md`/`GEMINI.md` compiler, 32 KiB Codex budget gate, hash-drift reconciler |
| `@bureauhaus/release` | Release entities, per-card bump intent, Smart SemVer proposer, receipt-grounded changelog, `release-please` / `changesets` config emitter |
| `@bureauhaus/mcp` | ~12 token-frugal MCP tools + `board://` & `policy://` & `ui://` resources over `stdio` and stateless Streamable HTTP |
| `@bureauhaus/server` | `127.0.0.1` HTTP server, `Host`/`Origin` DNS-rebinding guard, bearer token auth, SSE `/api/events` with `Last-Event-ID` replay, content-addressed local artifact store |
| `@bureauhaus/web` | React + Tailwind + shadcn/ui dark-matte Ops Board, Decisions Governance UI, Release Train UI, owned `<DitherTransition>`, and Modern Hi-Bit Canvas 2D Pixel Studio |
| `@bureauhaus/cli` | `bureauhaus` CLI (`init`, `serve`, `mcp`, `export`, `import`, `policy`, `release`) |

---

## 3. SQLite WAL `STRICT` Schema Overview

All tables use `STRICT` typing, foreign keys, and single-writer `BEGIN IMMEDIATE` transactions:

- `boards`, `departments` (saved pools with WIP limits, model routing policy, office zone colors & layout coords)
- `cards` (`id`, `title`, `description`, `column`, `rank` fractional index, `priority`, `dept_id`, `repo`, `base_branch`, `worktree_path`, `pr_url`, `release_id`, `bump_intent`, `version` OCC, `reclaim_count`, `max_reclaims`, `claimed_by`, `lease_token`, `lease_expires_at`)
- `card_dependencies` (`card_id`, `depends_on_id` — acyclic DAG verified by DFS on write)
- `receipts` (`id`, `card_id`, `agent_id`, `session_id`, `branch`, `commit_shas_json`, `diffstat`, `test_command`, `exit_code`, `output_tail`, `artifact_ids_json`, `verification_status`: `'verified' | 'agent_asserted' | 'failed'`)
- `artifacts` (`id`, `sha256`, `mime_type`, `byte_size`, `storage_path`, `card_id`, `agent_id`, `created_at`)
- `events` (append-only causal ledger: `seq INTEGER PRIMARY KEY AUTOINCREMENT`, `actor_type`: `'user' | 'agent' | 'system'`, `actor_id`, `agent_model`, `session_id`, `entity_type`, `entity_id`, `event_type`, `before_json`, `after_json`, `created_at`)
- `idempotency_keys` (`key`, `tool_name`, `response_json`, `created_at`)
- `decisions` (`id`, `title`, `rationale`, `scope`, `polarity_rule`, `status`: `'proposed' | 'conflict' | 'active' | 'drift' | 'retired'`, `review_after`, `version`, `compiled_hash`)
- `releases` (`id`, `version`, `proposed_bump`, `status`: `'planned' | 'proposed' | 'shipped'`, `changelog_md`, `shipped_at`)
- `agents` (persistent seat identity: `id`, `dept_id`, `model`, `avatar_seed`, `seat_x`, `seat_y`, `last_seen_at`, `newest_artifact_id`)
- `export_hashes` (`rel_path`, `sha256`, `updated_at`)

---

## 4. 12-Tool MCP Contract & Resources

Every mutation takes `agent_id`, `session_id`, and optional `idempotency_key`; the server stamps `actor_type = 'agent'` and returns terse token-budgeted JSON:

1. `board_snapshot` — Token-capped board summary scoped to the caller's department/repo.
2. `next_task` — Computes unblocked, unclaimed, policy-clear DAG frontier matching agent capability/dept.
3. `claim_task` — Atomic CAS claim returning `{ lease_token, lease_expires_at, version }`.
4. `heartbeat` — Validates `(agent_id, lease_token)`, extends visibility timeout, attaches newest artifact/progress.
5. `post_progress` — Appends progress + artifact refs to actor-typed event log (fenced by `lease_token`).
6. `comment` — Appends server-stamped comment event on a card.
7. `request_review` — Moves claimed card to `in_review` with receipt/evidence bundle attached.
8. `complete_task` — Enforces receipt schema + read-only local `GitReceiptVerifier` + policy admission (`require: tests-before-done`).
9. `release_task` — Voluntarily releases claim back to ready/todo with logged event.
10. `create_task` — Creates card with `depends_on` (DFS cycle-checked), `repo`, `dept_id`, `release_id`, `bump_intent`.
11. `propose_decision` — Proposes policy rule; runs scope/polarity conflict detector (creates blocking `conflict` card on contradiction).
12. `get_policy` — Returns token-capped active rules relevant to the asking agent/card/repo.

**Resources:** `board://snapshot`, `board://cards/{id}`, `policy://agents-md`, and `ui://studio` (MCP App HTML view).

---

## 5. Localhost Security Model

1. Bind strictly to `127.0.0.1` (never wildcard interfaces).
2. Validate `Host` header against `localhost:<port>`, `127.0.0.1:<port>`, `[::1]:<port>`.
3. Validate `Origin` header on all mutating `/api/*` and `/mcp` requests (reject mismatched origins with `403 FORBIDDEN_ORIGIN`, blocking DNS-rebinding attacks).
4. Require per-instance bearer token (`Authorization: Bearer <token>`) on `/mcp` and all mutating `/api/*` routes.

---

## 6. Signature Motion: Owned Bayer Ordered-Dither Spec

- **Budgeted to exactly 3 state transitions:**
  1. `Card claimed -> done` (receipt accepted, department hue)
  2. `Decision proposed -> approved` (compiled into `AGENTS.md`, amber hue)
  3. `Release proposed -> shipped` (staggered across release cards + version numeral, violet hue)
- **Everything else:** `0ms` to `180ms` quiet layout/opacity transitions; blocked/stale states show color shift + speech bubble, never a wave.
- **Implementation:** Owned `<DitherTransition>` Canvas 2D overlay using a 4x4 Bayer ordered-dither matrix across a diagonal wavefront (~900ms, mid-wave DOM state flip at `t = 0.45`), user-toggleable RGB chromatic fringe, pooled canvas per active card, DPR capped at `1.5`, and instant swap under `prefers-reduced-motion: reduce`.

---

## 7. Modern Hi-Bit Pixel Studio Specification

To fulfill the mandate that the Studio be **absolutely gorgeous, modern, and cool** (with dynamic rooms, lights, backgrounds, office gear, and varied animated avatars) while keeping all assets cleanly **Apache-2.0 / MIT / CC0**:

### Visual Aesthetic
- **Dark-matte building shell** (`#0b0c0e` / `#16171b`) framing a **lit modern hi-bit editorial pixel-art studio** (inspired by *Hyper Light Drifter* and *Coffee Talk*: rich atmospheric color ramps, clean pixel silhouettes, subtle warm/cool rim lighting, zero muddy programmer-art rectangles).
- **Only saturated color on screen:** Department identities (`Core` teal `#2bb3a3`, `QA` amber `#e0a63e`, `Art` coral `#e07a63`, `Sound` violet `#a394e8`) + status accents.

### Dynamic Rooms, Lighting & Backgrounds
- **Glass-walled department suites** with dark steel framing, department neon signage, textured wood/concrete/carpet floor tiles, and dynamic **exterior skyline windows** shifting smoothly across Dawn / Day / Golden Hour / Night palettes.
- **Additive ambient lighting cones:** warm desk lamps, cool ultrawide monitor screen glow casting light onto nearby desk surfaces and avatar faces, glowing glass-front beverage refrigerators, and subtle light spill under doorways.

### Rich Animated "Office Shit" Props (Original Procedural/CC0 Art)
- **Workstations:** Dual/ultrawide monitors with scrolling syntax-highlighted code & terminal log pixels, mechanical keyboards, desk mugs, headphones on stands, ergonomic chairs.
- **Break & Lounge Zone:** Illuminated glass-door **refrigerator** (flickering interior chill light, visible cans/snacks), **steaming espresso machine** (animated rising pixel steam puffs), water cooler, sofa lounge, potted monstera/bonsai plants, vinyl/bookshelf.
- **Ops & Infra Gear:** **Blinking server rack** (LED activity synced lightly to real board throughput), **glass Release Train whiteboard** displaying the live target SemVer version & card count, department-specific gear (QA test bench / Art drawing tablet / Sound synth).

### Procedural Modular Paper-Doll Animated Avatars
- **Seeded by `agent_id` (`avatar_seed`)** so every agent has a persistent, distinctive look across sessions while randomizing cleanly across teams:
  - **Traits:** 6+ skin tones, 10+ hairstyles & hair colors, 8+ outfits (hoodies, tech jackets, studio aprons, tees tinted with department accents), accessories (glasses, over-ear headphones, beanies, caps, coffee mugs).
  - **Multi-frame Canvas animations:** 4-directional walk cycle, seated typing animation (arms + subtle head/keyboard bounce), reading/reviewing pose, pulsing `?` speech bubble when `blocked`, brief celebration emote on accepted receipt, and **BFS grid pathfinding** to the refrigerator, espresso machine, or lounge couch when `idle`.
- **Honest Projection & Ops Escape Hatch:** Studio state is derived 100% from the real SSE `events` stream (never faked), surfaces the **newest artifact thumbnail** on seat hover/click, and supports a **1-keystroke toggle** (`Studio <-> Ops Board`) so charm never obscures who is stuck.
