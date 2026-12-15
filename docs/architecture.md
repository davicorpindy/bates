# Bureauhaus Architecture (`v0.12.0-dev`)

Bureauhaus is a local-first and self-hosted, pull-based control plane for multi-vendor coding agents (**Antigravity**, **Claude Code**, **Codex**, and **Gemini CLI**). It runs on **Node `>=24.0.0`** (using built-in `node:sqlite`) as a TypeScript `npm` workspaces monorepo.

---

## 1. Monorepo Package DAG & Ownership Boundaries

All packages depend strictly acyclically toward `@bureauhaus/core`, which owns the domain schemas, `Store` contract, SQLite storage, CAS leases, DAG engine, and Git receipt verification.

```mermaid
flowchart LR
  CLI["@bureauhaus/cli\ninit / serve / mcp / config / projects / service / update"] --> SERVER["@bureauhaus/server\nHTTP + SSE + Auth + /workspaces"]
  CLI --> MCP["@bureauhaus/mcp\n16 Tools + 8 Resources (stdio / HTTP / bridge)"]
  CLI --> EXPORT["@bureauhaus/export\nMD / TOML / JSON + Drift Importer"]
  CLI --> POLICY["@bureauhaus/policy\nDecisions + Instruction Compiler"]
  CLI --> RELEASE["@bureauhaus/release\nSmart SemVer + Changelog"]
  SERVER --> MCP
  SERVER --> POLICY
  SERVER --> RELEASE
  SERVER --> CORE["@bureauhaus/core\nSchemas, SqliteStore, Leases, DAG, Receipts"]
  MCP --> POLICY
  MCP --> CORE
  EXPORT --> CORE
  POLICY --> CORE
  RELEASE --> CORE
  WEB["@bureauhaus/web\nOps Board, Decisions, Releases, Pixel Studio"] -. "REST + SSE" .-> SERVER
  WEB --> CORE
```

| Package | Sole Responsibility |
| --- | --- |
| `@bureauhaus/core` | Canonical Zod schemas and domain types, `Store` interface, `SqliteStore` (`STRICT` WAL), CAS claim leases and monotonic fencing tokens, idempotency, OCC, DAG frontier and cycle rejection, fractional rank indexing, work-segment timing, `GitReceiptVerifier` |
| `@bureauhaus/export` | Deterministic per-card Markdown+frontmatter, `board.toml`, and `board.json` exporter; SHA-256 3-way drift importer; legacy `board.json` migrator |
| `@bureauhaus/policy` | Decision lifecycle, scope/rule conflict detector, admission hooks, `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `CODEX.md` / `.cursor/rules/bureauhaus.mdc` compiler, 32 KiB Codex budget gate, SHA-256 drift reconciler |
| `@bureauhaus/release` | Release train entities, per-card bump intent, Smart SemVer proposer, receipt-grounded changelog generator, dry-run/tag/release helpers |
| `@bureauhaus/mcp` | 16 MCP tools (12 task/policy + 3 project-routing + pstack_skill) and 8 resources (`board://`, `policy://`, `ui://`, `pstack://`) over `stdio`, stateless Streamable HTTP, and `b8s mcp --remote` attestation bridge |
| `@bureauhaus/server` | HTTP/SSE server (`/api/events` with `Last-Event-ID` replay), loopback and non-loopback `Host`/`Origin` guards, bearer + `HttpOnly` cookie auth, `/workspaces` repo discovery, content-addressed local artifact store |
| `@bureauhaus/web` | React + Tailwind + shadcn/ui dark-matte Ops Board, Decisions & Release Train views, owned Bayer `<DitherTransition>`, and Open-Loft 2:1 Isometric Pixel Studio |
| `@bureauhaus/cli` | `bureauhaus` / `b8s` binary (`init`, `serve`, `mcp`, `export`, `import`, `policy`, `release`, `status`, `config`, `projects`, `token`, `service`, `update`) |

---

## 2. SQLite WAL `STRICT` Control Plane

All state lives in `.bureauhaus/bureauhaus.db` using SQLite `STRICT` tables, `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, and serialized single-writer `BEGIN IMMEDIATE` transactions.

- **CAS Claim Leases & Fencing Tokens:** `claim_task` atomically inserts an active row in `leases` (enforced by unique partial index `idx_leases_one_active_per_card`) with a monotonically increasing `lease_token` from `counters`. Stale heartbeats, progress updates, or completions carrying an outdated `lease_token` fail closed. Expired leases increment `reclaim_count` until `max_reclaims` dead-letters the card to `blocked`.
- **Idempotency & OCC:** Every card carries an incrementing `version` for Optimistic Concurrency Control (`412` on conflict). Mutating MCP tools honor `idempotency_key` via `idempotency_keys` and `events.idempotency_key`, returning deterministic cached responses on retries.
- **DAG Frontier & Cycle Rejection:** `card_dependencies` stores directed dependencies (`card_id`, `depends_on_id`). Writes run a DFS cycle check and reject cycles; `next_task` computes the unblocked, unclaimed readiness frontier ordered by priority and fractional `rank`.
- **Active vs. Waiting Work Timing:** `card_work_segments` tracks intervals labeled `working`, `waiting_input`, `blocked`, or `review`, yielding `active_work_ms`, `waiting_ms`, and `elapsed_ms` per card and agent (`work_state: "working" | "waiting_for_input"`).
- **Two-Way Feedback Inbox:** Operator edits or **Send Back with Feedback** actions update `needs_agent_sync`, `last_human_edit_version`, and `last_human_edit_seq`. Active workers receive an `inbox` payload on `heartbeat` and `post_progress`; `request_review` and `complete_task` fail closed with `CARD_UPDATED_ACK_REQUIRED` (`412`) until the worker passes `last_seen_seq` and `ack_card_version`.
- **Schema Migrations:** Versioned migrations (`001_init`, `002_two_way_inbox`, `003_agent_role_harness`, `004_timing_summary_gate`, `005_receipt_verification_tiers`) run idempotently in `BEGIN IMMEDIATE` transactions after checkpointing WAL and backing up existing databases under `.bureauhaus/backups/`.

**Core Tables:** `schema_migrations`, `counters`, `board_meta`, `departments`, `releases`, `cards`, `card_dependencies`, `artifacts`, `leases`, `receipts`, `events`, `idempotency_keys`, `decisions`, `agents`, `export_hashes`, `card_work_segments`.

---

## 3. 15-Tool Dual-Transport MCP Server & Bridge

Every task mutation stamps `actor_type = 'agent'` with caller-supplied `agent_id`, `session_id`, optional `role` (`pm` | `subagent`), `harness`, and `idempotency_key`:

- **12 Task & Policy Tools (`MCP_TOOL_NAMES`):** `board_snapshot`, `next_task`, `claim_task`, `heartbeat`, `post_progress`, `comment`, `request_review`, `complete_task`, `release_task`, `create_task`, `propose_decision`, `get_policy`.
- **3 Dynamic Project-Routing Tools (`PROJECT_MCP_TOOL_NAMES`):** `list_projects`, `register_project`, `select_project` (paired with MCP `roots/list` workspace detection so a single global MCP entry routes cleanly across multiple registered boards).
- **4 Resources:** `board://snapshot`, `board://card/{id}`, `policy://agents-md`, and `ui://bureauhaus/studio` (self-contained dark-matte Canvas 2D MCP App view).

### Transports

1. **Harness-Managed `stdio` (`bureauhaus mcp`):** Spawned on demand by Antigravity, Claude Code, Codex, or Gemini CLI. Automatically starts a detached background `bureauhaus serve` UI instance on `127.0.0.1:8767` unless `--no-ui` or `BUREAUHAUS_NO_AUTO_UI=1` is set.
2. **Stateless Streamable HTTP (`/mcp`):** Served directly by `@bureauhaus/server` for LAN and VPS clients.
3. **Workstation Attestation Bridge (`b8s mcp --remote <url>`):** Local `stdio`-to-HTTP bridge that inspects the developer's local Git worktree, attaches an HMAC-SHA256 signed `client_attested` proof-of-work payload, and forwards tool calls to a remote Bureauhaus server.

---

## 4. 4-Tier Proof-of-Work Receipt Verification

`complete_task` (and `request_review` when receipts are supplied) verifies submitted Git commits and diff stats across four ordered trust tiers:

| Tier (`verification_mode`) | Verification Mechanism | Typical Topology |
| --- | --- | --- |
| `verified` | Direct `git` inspection (`cat-file`, branch ancestry, `diff --shortstat`) against the local repo or container mount translated via `BUREAUHAUS_PATH_MAPPINGS` | Local workstation or Docker container mounting `/workspaces` |
| `client_attested` | HMAC-SHA256 signed Git verification payload attested by the workstation `b8s mcp --remote` bridge using shared `BUREAUHAUS_ATTESTATION_SECRET` | Remote LAN/VPS server with unpushed or workstation-private branches |
| `verified_remote` | Server-side verification via bare Git mirrors (`BUREAUHAUS_MIRRORS_DIR`) or GitHub Commits API (`BUREAUHAUS_GITHUB_TOKEN`), with credentials redacted from logs and details | Public VPS verifying pushed commits |
| `agent_asserted` | Recorded as agent-reported without cryptographic or Git confirmation | Fallback when no Git repo/remote is reachable |

Boards enforce allowed tiers in `board_meta.config_json` via `receipt_policy.allowed_modes`; disallowed tiers fail closed with `POLICY_VIOLATION` (`403`).

---

## 5. Security Architecture (Loopback Default + Opt-In Hosting)

1. **Loopback Default:** `bureauhaus serve` binds strictly to `127.0.0.1` by default and validates `Host` (`localhost:<port>`, `127.0.0.1:<port>`, `[::1]:<port>`) and `Origin` headers on `/mcp` and mutating `/api/*` routes (`403 FORBIDDEN_ORIGIN` against DNS-rebinding attacks).
2. **Token Storage & Loopback Bootstrap:** The default local bearer token lives at `~/.bureauhaus/auth-token` (`0o600`, overridable via `--token` or `BUREAUHAUS_TOKEN`). On loopback `127.0.0.1` only, the web shell can bootstrap/resync via `/api/auth/local-token`. Non-loopback servers **never** inject tokens into HTML or expose `/api/auth/local-token`.
3. **Opt-In Non-Loopback Hosting:** Enabling `--allow-non-loopback` (`BUREAUHAUS_ALLOW_NON_LOOPBACK=1`) requires explicit `BUREAUHAUS_ALLOWED_HOSTS` (supports `lan` for RFC1918 + Tailscale CGNAT + `.local`/`.lan`/`.home.arpa`, or explicit hostnames) and `BUREAUHAUS_ALLOWED_ORIGINS` (`same-host` or explicit origins), with `BUREAUHAUS_TRUST_PROXY=1` for reverse proxies such as Caddy.
4. **Read Auth & SSE Cookies:** Setting `BUREAUHAUS_REQUIRE_AUTH_READ=1` gates all `/api/*` reads and `/api/events` SSE streams behind either `Authorization: Bearer <token>` or an `HttpOnly; SameSite=Strict` session cookie (`Secure` over HTTPS).

---

## 6. Governance Policy Compiler & Deterministic Export

- **Pre-Work Decision Gate:** `board_snapshot` and `next_task` surface `pending_decisions` (`proposed` or `conflict`). While unresolved `global` or matching-`repo` decisions exist, `claim_task` rejects claims fail-closed with `DECISION_APPROVAL_REQUIRED` (`412`) unless explicitly disabled in board policy.
- **Conflict Detection & Admission:** `propose_decision` checks scope and rule key/value polarity against active rules, automatically flagging contradictions as `conflict` decisions.
- **Multi-Harness Instruction Compiler:** Compiles approved decisions into managed `<!-- bureauhaus:begin -->`..`<!-- bureauhaus:end -->` blocks across `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `CODEX.md`, `.claude/CLAUDE.md`, `.gemini/GEMINI.md`, `.codex/AGENTS.md`, `.agents/AGENTS.md`, and `.cursor/rules/bureauhaus.mdc`, enforcing the 32 KiB (`32768` B) Codex instruction budget and SHA-256 drift detection (`bureauhaus policy check|write`).
- **Deterministic Git Export:** `@bureauhaus/export` serializes cards, decisions, and releases into deterministic per-card Markdown+frontmatter, `board.toml`, and `board.json` artifacts tracked in `export_hashes` for 3-way SHA-256 drift detection (`bureauhaus export|import`).

---

## 7. Web Shell & Open-Loft 2:1 Isometric Pixel Studio

- **Live SSE Sync:** SQLite mutations broadcast causally ordered `events` over `/api/events` with `Last-Event-ID` replay, keeping the Ops Board, Decisions Governance view, Release Train dry-run panel, and Pixel Studio synchronized in real time.
- **Dark-Matte Ops Board:** Columns span `Backlog` -> `Ready` -> `In Progress` -> `Review` -> `Blocked` -> `Done` -> `Archived`, pairing Markdown card editing/comments with OCC safety, work-duration metrics, and receipt inspection.
- **Owned Bayer `<DitherTransition>`:** A Canvas 2D ordered-dither transition (`bayer4`/`bayer8` and pattern modes) fires strictly on three high-signal transitions (`Card -> Done`, `Decision -> Approved`, and `Release -> Shipped`), with toggleable RGB chromatic fringe and instant swap under `prefers-reduced-motion: reduce`.
- **Open-Loft 2:1 Isometric Pixel Studio:** A Canvas 2D cutaway diorama (`2:1` dimetric projection) featuring a floating floor slab, NW/NE exterior walls with cutaway thickness caps, panoramic exterior skyline windows shifting across Dawn / Day / Golden Hour / Night palettes, low glass interior suite dividers, sculpted floor light pools, animated office props (workstations, server rack, espresso bar, refrigerator, whiteboard), BFS shortest-path grid routing, and procedural modular avatars seeded by `agent_id` driven strictly by live SSE state.
