# 02 — Sharpen: Practitioner Depth, Primary Inputs & Verification Oracles

*Source grounding: `pstack` `/sharpen` ("deeper, not bigger") applied to Bureauhaus.*

---

## 1. Practitioner Depth (Same MVP Scope, Hardened Invariants)

1. **SQLite `STRICT` WAL behind a dialect-neutral `Store` interface:**
   - Every table uses SQLite `STRICT` typing, foreign keys (`PRAGMA foreign_keys = ON`), WAL journaling (`PRAGMA journal_mode = WAL`), and a serialized single-writer `BEGIN IMMEDIATE` transaction wrapper.
   - Standard SQL queries live behind `Store` so a future hosted Postgres adapter (`t_022`) drops in without SQLite-only dialect leaks.
2. **Compare-and-Swap (CAS) Claims with Monotonic Fencing Tokens:**
   - `claim_task` performs an atomic CAS from unclaimed (`todo` / ready) to `in_progress`, issuing `{ lease_token, lease_expires_at, version }`.
   - Every claim-scoped MCP call (`heartbeat`, `post_progress`, `request_review`, `complete_task`, `release_task`) validates both `agent_id` and `lease_token`, failing closed with `409 LEASE_SUPERSEDED` if a newer lease or release occurred.
3. **Localhost Security Model from Commit One:**
   - Bind HTTP strictly to `127.0.0.1` (never `0.0.0.0`).
   - Enforce a strict `Host` allowlist (`localhost`, `127.0.0.1`, `[::1]`) and strict `Origin` check on mutating routes to defeat DNS-rebinding attacks (referencing Cline Kanban CVE-2026-62678).
   - Require per-instance bearer token authentication (`Authorization: Bearer <token>`) on `/mcp` and all mutating `/api/*` routes.
4. **Stateless Streamable HTTP + `stdio` MCP from One Core:**
   - Align with the 2026-07-28 MCP Streamable HTTP revision (no custom protocol session bookkeeping or standalone GET stream); share one tool registry, one idempotency layer, and one Zod contract layer across `stdio` (`bureauhaus mcp`) and HTTP (`bureauhaus serve`).
5. **Byte-Deterministic Per-Card Export + SHA-256 3-Way Drift Detection:**
   - Export deterministic per-card Markdown with frontmatter (`cards/<id>.md`), decision files (`decisions/<id>.md`), `board.toml`, and `board.json` with canonical key ordering and LF line endings.
   - Record SHA-256 export hashes in SQLite (`export_hashes`) so re-import detects human hand-edits and surfaces conflict/drift cards instead of silently overwriting disk edits.

---

## 2. Rawest Primary Inputs

- `docs/00-research-brief.html` — Exact verbatim HTML brief (retained unmodified).
- Live `/Users/walter/Projects/bureauhaus-kanban/board.json` — Real `/project-kanban` schema and release train migrated during Step 3 (`t_012`).
- Real MCP JSON-RPC 2.0 wire frames over both `stdio` and Streamable HTTP via `@modelcontextprotocol/sdk`.
- Real temporary `git` repositories on disk for deterministic `GitReceiptVerifier` (`git rev-parse`, `git diff --shortstat`) integration tests.

---

## 3. Concrete Methods & Tools

Grounded in the verified local toolchain (`Node v26.4.0`, `npm`, `python3`, `sqlite3`, `git`):

- **Runtime & Storage:** Node `v26.4.0` built-in `node:sqlite` (`DatabaseSync`) with `STRICT` tables in WAL mode.
- **Contracts & Validation:** TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`) + Zod schemas in `@bureauhaus/core`.
- **Testing:** Vitest (`vitest.config.ts`) covering unit invariants, 20-way concurrent claim race tests, temp-git receipt fixtures, HTTP Host/Origin security probes, and live MCP client/server lifecycle runs.
- **MCP SDK:** Official `@modelcontextprotocol/sdk` (`McpServer`, `StdioServerTransport`, Streamable HTTP transport, `Client`).
- **UI & Studio:** React + Vite + Tailwind CSS + shadcn/ui (Radix primitives) + owned Canvas 2D (`DitherTransition` + Modern Hi-Bit Pixel Studio).
- **PM Guard:** `python3 /Users/walter/Projects/bureauhaus-kanban/scripts/sync_board.py --check` on every Kanban update prior to `t_012`.

---

## 4. External Verification Oracles (Independent of Agent and Operator)

1. **Concurrency Oracle:** 20 concurrent `claim_task` calls targeting 1 card -> strictly 1 succeeds and 19 return `ALREADY_CLAIMED` (`409`); stale `lease_token` write after timeout -> rejected with `LEASE_SUPERSEDED`; duplicate `idempotency_key` -> returns identical cached result with `0` duplicate event rows.
2. **Invariant Oracle:** Cycle-creating `depends_on` edge -> rejected with `DAG_CYCLE`; `complete_task` without receipt or with nonexistent commit SHA against a local git repo -> rejected; `3` expired leases (`max_reclaims=3`) -> auto-moved to `blocked` with a `DEAD_LETTERED` system event.
3. **Security Oracle:** HTTP requests carrying `Host: evil.attacker`, `Origin: http://evil.attacker`, or missing/invalid `Authorization: Bearer` token -> rejected with `403 FORBIDDEN_ORIGIN` / `401 UNAUTHORIZED`.
4. **Determinism Oracle:** `DB -> export -> fresh DB -> export` yields a `0`-byte `diff -ru` across all exported files.
5. **Policy Oracle:** `bureauhaus policy check` exits `0` when compiled `AGENTS.md` (+ `CLAUDE.md`/`GEMINI.md` shims) match SQLite state, exits non-zero after a 1-byte hand-edit on disk while opening a Drift Decision Card, and fails closed if compiled output exceeds the 32 KiB Codex budget.
6. **Live MCP Peer Oracle:** Real `@modelcontextprotocol/sdk` `Client` completes the full lifecycle (`board_snapshot` -> `next_task` -> `claim_task` -> `heartbeat` -> `post_progress` -> `request_review` -> `complete_task`) over both `stdio` and Streamable HTTP.
7. **Kanban Oracle:** `python3 scripts/sync_board.py --check` exits `0` on every PM Kanban commit until `t_012` dogfood cutover.
