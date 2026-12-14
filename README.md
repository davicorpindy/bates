# Bureauhaus

Local-first, passive, pull-based control plane for multi-vendor coding agents (Claude Code, Codex, Gemini, Antigravity).

## Overview

- **Event-Sourced Control Plane:** SQLite WAL (`STRICT` tables via Node 26 `node:sqlite`) with monotonic fencing tokens, CAS claim leases, idempotency keys, DAG topological frontier, and Git-verified proof-of-work receipts.
- **Dual-Transport MCP Server:** ~12 token-frugal tools + `board://`, `policy://`, and `ui://` resources over `stdio` and stateless Streamable HTTP.
- **Decisions & Policy Layer:** Compiles approved Decision cards into budget-checked `AGENTS.md` (+ `CLAUDE.md`/`GEMINI.md` shims) with SHA-256 hash-drift detection.
- **Deterministic Git Export:** Per-card Markdown+frontmatter, `board.toml`, and `board.json` with 3-way drift detection.
- **Dark-Matte Ops Board & Modern Hi-Bit Pixel Studio:** Live SSE projections featuring an owned Bayer `<DitherTransition>` and dynamic Canvas 2D pixel office rooms with modular animated avatars.

## Architecture & Planning Docs

- [00-research-brief.html](docs/00-research-brief.html)
- [01-reframe.md](docs/01-reframe.md)
- [02-sharpen.md](docs/02-sharpen.md)
- [03-architecture.md](docs/03-architecture.md)
- [04-implementation-plan.md](docs/04-implementation-plan.md)

## Packages

- `@bureauhaus/core` — Domain types, Zod contracts, `Store` interface, `SqliteStore`, CAS leases, DAG, fractional indexing, Git receipt verifier
- `@bureauhaus/export` — Per-card MD/TOML/JSON exporter, drift importer, `/project-kanban` migrator
- `@bureauhaus/policy` — Decision lifecycle, conflict detector, admission hooks, `AGENTS.md` compiler & drift reconciler
- `@bureauhaus/release` — Release train entities, Smart SemVer proposer, receipt changelog, config emitters
- `@bureauhaus/mcp` — 12-tool MCP server (`stdio` + Streamable HTTP) & `ui://` MCP App resource
- `@bureauhaus/server` — `127.0.0.1` HTTP server, Host/Origin DNS-rebinding guard, bearer auth, SSE stream, artifact store
- `@bureauhaus/web` — Dark-matte Ops Board, Decisions UI, Release Train UI, Bayer `<DitherTransition>`, Modern Hi-Bit Pixel Studio
- `@bureauhaus/cli` — `bureauhaus` CLI (`init`, `serve`, `mcp`, `export`, `import`, `policy`, `release`)

## Development

```bash
npm install
npm run build
npm run typecheck
npm run test:run
```

Active build tracking prior to Wave 2b dogfood cutover (`t_012`): `/Users/walter/Projects/bureauhaus-kanban` (port `8766`).

## License

Apache-2.0 — see [LICENSE](LICENSE).
