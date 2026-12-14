# 04 — Implementation Plan: Locked Decisions, Smart SemVer Train & Parallel Waves

*Source grounding: operator-approved `/plan` + `/project-kanban` execution roadmap.*

---

## 1. Locked Product Decisions

| # | Decision Area | Locked Choice | Rationale |
|---|---|---|---|
| 1 | **Canonical Store** | SQLite (`node:sqlite` WAL `STRICT`) live board + deterministic per-card MD/TOML/JSON export | Zero-config concurrency + Git-diffable escape hatch if server stops |
| 2 | **License** | **Apache-2.0** | Maximum OSS adoption with explicit patent grant |
| 3 | **Kanban Tracking** | Standalone sibling repo `/Users/walter/Projects/bureauhaus-kanban` on port `8766` until `t_012` | Keeps PM commits 100% conflict-free with parallel worker worktrees |
| 4 | **Tech Stack** | TypeScript `npm` workspaces on Node 26 + React/Vite/Tailwind/shadcn/ui + Canvas 2D | Single Zod contract owner, official MCP SDK, fast cheap-subagent parallelism |
| 5 | **Card-to-Subagent WIP** | Soft WIP = 1 in-progress per agent (configurable per department) | Prevents multi-claim thrash without brittle hard locks |
| 6 | **Auto-Approve Policy** | Manual approval only in v1 | Collect real proposal-quality data before enabling auto-approve tiers |
| 7 | **Agent Spawning** | Strictly passive, pull-based MCP control plane (never spawns agents) | Avoids crowded execution-orchestrator trap; integrates with any vendor |
| 8 | **Pixel-Art Assets** | Original Apache-2.0/MIT procedural/sprite assets + CC0 only (manifest schema) | Zero non-redistributable itch.io licensing traps |
| 9 | **Visual Direction** | Dark matte shell + owned Bayer `<DitherTransition>` at 3 moments (toggleable RGB fringe) + Modern Hi-Bit Pixel Studio | Signature restraint in the ops shell; gorgeous dynamic studio as status surface |

---

## 2. Smart SemVer 5-Milestone Release Train & Parallel Waves

| Milestone | Wave / Parallel Group | Card ID & Scope | Model Tier | Depends On | Verification Oracle |
|---|---|---|---|---|---|
| **`v0.1.0-dev`** Core Engine, Event Log, Export & Dark-Matte Ops Board | **Wave 0** (`wave-0-setup`) | `t_001`: Init git repo, save `docs/*`, 8-package `npm` workspace, strict TS + Vitest | `cheap` (`flash`) | — | `npm run typecheck` + `npm run test:run` |
| | **Wave 0** (`wave-0-arch`) | `t_002`: Freeze `@bureauhaus/core` contracts (Zod schemas, `Store` interface, SQLite `STRICT` WAL DDL migrations, error codes) | **`neon`** (`pro`, *architecture*) | `t_001` | Contract typecheck + in-memory migration test |
| | **Wave 1** (`wave-1-backend`, **4 parallel worktrees**) | `t_003`: `SqliteStore`, actor-typed event log, CAS leases + fencing tokens + heartbeats + `max_reclaims`<br>`t_004`: DAG readiness frontier, cycle rejection, fractional indexing, `GitReceiptVerifier`<br>`t_005`: Deterministic per-card MD/TOML/JSON exporter, hash-drift importer, `/project-kanban` migrator<br>`t_006`: `127.0.0.1` HTTP + SSE (`Last-Event-ID`), Host/Origin guard, bearer auth, artifact store | `cheap` × 4 | `t_002` | Concurrency + invariant + security + 0-byte round-trip diff |
| | **Wave 1b** (`wave-1b-ui`, **2 parallel worktrees**) | `t_007`: Dark-matte Ops Board UI (React/Tailwind/shadcn), computed Ready, receipt inspector, SSE log, drag-drop, CSS-var themes<br>`t_008`: Owned Bayer `<DitherTransition>` component (toggleable RGB fringe, reduced-motion instant swap, 3 moments only) | `cheap` (`t_007`)<br>**`neon`** (`t_008`, *visual design*) | `t_006` | Build + UI smoke + reduced-motion check |
| **`v0.2.0-dev`** 12-Tool MCP Server & Dogfood Cutover | **Wave 2** (`wave-2-mcp`, **3 parallel worktrees**) | `t_009`: 12-tool MCP core + `board://` & `policy://` resources + `idempotency_key` dedup<br>`t_010`: Dual MCP transports (`bureauhaus mcp` stdio + stateless Streamable HTTP `/mcp`) + CLI<br>`t_011`: Live 20-agent claim race, fencing-token, security & MCP SDK peer test suite | `cheap` × 3 | `t_003`–`t_006` | Full external oracle suite green |
| | **Wave 2b** (`wave-2b-cutover`) | `t_012`: Import `/Users/walter/Projects/bureauhaus-kanban/board.json` & cut over Bureauhaus development onto Bureauhaus *(operator gate)* | `cheap` | `t_007`–`t_011` | 100% card/decision/release parity + live MCP claim/complete |
| **`v0.3.0-dev`** Decisions & Policy Control Plane | **Wave 3** (`wave-3-policy`, **3 parallel worktrees**) | `t_013`: Decision card lifecycle, scope/polarity conflict detector, admission hooks, `review_after` staleness<br>`t_014`: Deterministic `AGENTS.md` + `CLAUDE.md`/`GEMINI.md` compiler, 32 KiB Codex cap, hash-drift reconciler (`policy check`)<br>`t_015`: Decisions governance UI (Proposed / Conflict / Active / Drift + `<DitherTransition>`) | `cheap` × 3 | `t_012` | `bureauhaus policy check` drift + budget oracle |
| **`v0.4.0-dev`** Modern Hi-Bit Pixel Studio | **Wave 4** (`wave-4-studio`, **3 parallel worktrees**) | `t_016`: Original Apache-2.0/MIT hi-bit art system (dynamic rooms, lighting cones, computers/fridge/espresso/server racks/whiteboard, modular paper-doll avatars)<br>`t_017`: Canvas 2D Studio renderer (integer zoom, BFS pathfinding, lighting, SSE states, newest artifact thumbnail)<br>`t_018`: Room layout JSON editor, 1-keystroke Studio↔Ops toggle, verified-output unlocks | **`neon`** (`t_016`, *visual design*)<br>`cheap` × 2 | `t_012` | Canvas render + live SSE transitions + asset license audit |
| **`v0.5.0-dev`** Smart SemVer Release Train & MCP App | **Wave 5** (`wave-5-release`, **3 parallel worktrees**) | `t_019`: Release entities, card bump intent, Smart SemVer proposer, receipt changelog, `release-please`/`changesets` emitter<br>`t_020`: Release Train UI with human confirmation gate & staggered `<DitherTransition>`<br>`t_021`: Antigravity MCP App (`ui://` bundle) + `mcp_config.json` generator | `cheap` × 3 | `t_012` | Release dry-run + `ui://` resource validation |
| **Parked** | `parked` | `t_022`: Hosted Postgres adapter, multi-machine sync, SSO & audit retention<br>`t_023`: VS Code webview shell & community decoration-pack registry | — | `v0.5.0-dev` | Pending future operator go-ahead |

---

## 3. Operating Rules (PM-Overlord Execution Loop)

1. **PM Role:** The PM/Architect plans, dispatches, reviews diffs read-only, runs verification oracles, and updates Kanban (`sync_board.py --check` before `t_012`, Bureauhaus MCP after `t_012`).
2. **Model Cost Policy:** Every subagent uses `flash` (`cheap`) unless the card is explicitly `neon` (`t_002` core architecture, `t_008` dither visual design, `t_016` hi-bit pixel studio art system).
3. **Disjoint Worktrees:** Wave 1–5 parallel workers operate in isolated git worktrees/branches merged sequentially onto `main` only after passing their verification oracles.
4. **Operator Gates:** No release tagging, publishing, or Step 3 dogfood cutover without explicit operator authorization.
