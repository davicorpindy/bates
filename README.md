# Bureauhaus

Local-first, passive, pull-based control plane for multi-vendor coding agents (Claude Code, Codex, Gemini, Antigravity).

![Bureauhaus 2:1 Isometric Cutaway Pixel Studio](docs/assets/bureauhaus-iso-studio.png)

## Overview

- **Event-Sourced Control Plane:** SQLite WAL (`STRICT` tables via Node 26 `node:sqlite`) with monotonic fencing tokens, CAS claim leases, idempotency keys, DAG topological frontier scheduling, and Git-verified proof-of-work receipts.
- **12-Tool Dual-Transport MCP Server:** Token-frugal MCP tools alongside `board://`, `policy://`, and `ui://` resources served over `stdio` and stateless Streamable HTTP.
- **Decisions & `AGENTS.md` Policy Compiler:** Compiles approved Decision cards into budget-checked `AGENTS.md` (with `CLAUDE.md` and `GEMINI.md` shims) and SHA-256 hash-drift detection.
- **Deterministic Git Export:** Per-card Markdown + frontmatter, `board.toml`, and `board.json` projections with 3-way drift detection and `/project-kanban` migration support.
- **Dark-Matte Ops Board & Pixel Studio:** Live SSE board projections with a custom Bayer `<DitherTransition>` and a 2:1 Isometric Cutaway Pixel Studio rendered on Canvas 2D with modular animated agent avatars.

## Packages

| Package | Role |
| --- | --- |
| `@bureauhaus/core` | Domain types, Zod contracts, `Store` interface, `SqliteStore`, CAS leases, DAG engine, fractional indexing, Git receipt verifier |
| `@bureauhaus/export` | Deterministic MD/TOML/JSON exporter, 3-way drift importer, `/project-kanban` migrator |
| `@bureauhaus/policy` | Decision lifecycle, conflict detector, admission hooks, `AGENTS.md` compiler & drift reconciler |
| `@bureauhaus/release` | Release train entities, Smart SemVer proposer, receipt changelog, config emitters |
| `@bureauhaus/mcp` | 12-tool dual-transport MCP server (`stdio` + Streamable HTTP) & `ui://` MCP App resource |
| `@bureauhaus/server` | `127.0.0.1` HTTP server, Host/Origin DNS-rebinding guard, bearer auth, SSE stream, artifact store |
| `@bureauhaus/web` | Dark-matte Ops Board, Decisions & Release Train UIs, Bayer `<DitherTransition>`, 2:1 Isometric Cutaway Pixel Studio |
| `@bureauhaus/cli` | `bureauhaus` CLI (`init`, `serve`, `mcp`, `export`, `import`, `policy`, `status`, `config`) |

## Zero-Touch Setup (60 Seconds)

Run three commands once per machine—agent harnesses spawn `stdio` MCP on demand and auto-start the local Ops Board at `http://127.0.0.1:8767/`:

```bash
# 1. Initialize .bureauhaus/bureauhaus.db in your repository
bureauhaus init

# 2. Merge Bureauhaus MCP into your agent harness (antigravity | claude | codex | gemini)
bureauhaus config antigravity --write

# 3. Optional: keep the Ops Board service running across OS reboots
bureauhaus service install
```

Add more repositories or upgrade later with:

```bash
bureauhaus projects add /path/to/repo --use
bureauhaus update
```

See [docs/06-zero-touch-setup.md](docs/06-zero-touch-setup.md) for the full guide covering harness-managed MCP, `launchd`/`systemd --user` services, multi-project switching, the two-way Markdown feedback loop, and Release Train shipping.

## Quickstart

Requires Node `>=24.0.0` (Node 26 `node:sqlite`).

```bash
npm install
npm run build
npm run build:web
npm run typecheck
npm run test:run
```

Initialize a local board, run the HTTP/SSE control plane or `stdio` MCP server, and emit client MCP configs:

```bash
# Initialize .bureauhaus/bureauhaus.db in the current repository
npx bureauhaus init

# Start the local HTTP/SSE + Streamable HTTP MCP server (default 127.0.0.1:8767)
npx bureauhaus serve

# Or start the MCP server over stdio
npx bureauhaus mcp

# Generate MCP client configuration snippets
npx bureauhaus config antigravity
npx bureauhaus config claude
npx bureauhaus config codex
npx bureauhaus config gemini
```

## Architecture & Planning Docs

- [00-research-brief.html](docs/00-research-brief.html)
- [01-reframe.md](docs/01-reframe.md)
- [02-sharpen.md](docs/02-sharpen.md)
- [03-architecture.md](docs/03-architecture.md)
- [04-implementation-plan.md](docs/04-implementation-plan.md)
- [05-dogfood-cutover.md](docs/05-dogfood-cutover.md)
- [06-zero-touch-setup.md](docs/06-zero-touch-setup.md)

## License

Apache-2.0 — see [LICENSE](LICENSE).
