# Bureauhaus

Local-first, passive, pull-based control plane for multi-vendor coding agents (Claude Code, Codex, Gemini, Antigravity).

| **Ops Board** | **Pixel Studio** |
| :---: | :---: |
| ![Bureauhaus Ops Board](docs/assets/bureauhaus-ops-board.png) | ![Bureauhaus 2:1 Isometric Pixel Studio](docs/assets/bureauhaus-studio.png) |
| **Decisions** | **Releases** |
| ![Bureauhaus Decisions Governance](docs/assets/bureauhaus-decisions.png) | ![Bureauhaus Release Train](docs/assets/bureauhaus-releases.png) |

## Overview

- **Event-Sourced Control Plane:** SQLite WAL (`STRICT` tables via Node 26 `node:sqlite`) with monotonic fencing tokens, CAS claim leases, idempotency keys, DAG topological frontier scheduling, and Git-verified proof-of-work receipts.
- **15-Tool Dual-Transport MCP Server:** Token-frugal task & dynamic project-routing MCP tools (`list_projects`, `register_project`, `select_project`) alongside `board://`, `policy://`, and `ui://` resources served over `stdio` and stateless Streamable HTTP.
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
| `@bureauhaus/mcp` | Dual-transport MCP server (`stdio` + Streamable HTTP), dynamic project routing, & `ui://` MCP App resource |
| `@bureauhaus/server` | `127.0.0.1` HTTP server, Host/Origin DNS-rebinding guard, bearer auth (`~/.bureauhaus/auth-token`), SSE stream, artifact store |
| `@bureauhaus/web` | Dark-matte Ops Board, Decisions & Release Train UIs, Bayer `<DitherTransition>`, 2:1 Isometric Cutaway Pixel Studio |
| `@bureauhaus/cli` | `bureauhaus` / `b8s` CLI (`init`, `serve`, `mcp`, `projects`, `token`, `service`, `config`, `export`, `import`, `policy`, `status`, `update`) |

## Primary Project Onboarding (Read First)

> [!IMPORTANT]
> **Track your project repository, not the Bureauhaus tool checkout.**
> - When setting up Bureauhaus (or delegating setup to an AI agent), **always confirm which repository is your primary project first** before running `bureauhaus init` or `register_project`.
> - **Never** silently initialize `.bureauhaus/bureauhaus.db` inside a cloned `bureauhaus` tool repository unless you are explicitly developing Bureauhaus itself.
> - Keep global MCP configs workspace/registry-aware (`bureauhaus mcp`, or `node.exe <abs-cli-entry> mcp` on Windows) without hardcoding a `--db` path. See [docs/setup-agents.md](docs/setup-agents.md) for the full agent onboarding contract and copyable setup prompt.

## Zero-Touch Setup (60 Seconds)

Run these commands once to register your **primary project repository** and configure your agent harness—harnesses spawn workspace-aware `stdio` MCP on demand and auto-start the local Ops Board at `http://127.0.0.1:8767/`:

```bash
# 1. Register and initialize your primary project repository (from anywhere, without hardcoding --db)
bureauhaus projects add /path/to/your-primary-repo --use

# 2. Merge workspace-aware Bureauhaus MCP into your agent harness (antigravity | claude | codex | gemini)
bureauhaus config antigravity --write

# 3. Optional: keep the Ops Board service running across OS reboots
bureauhaus service install
```

### Windows Setup (PowerShell 5.1 & PowerShell 7)

Use [`scripts/install.ps1`](scripts/install.ps1) for native Windows bootstrapping (prompts for `-RepoPath` if omitted, writes BOM-free UTF-8 JSON MCP configs using `node.exe <abs-cli-entry> mcp`, and optionally installs the `BureauhausServer` Task Scheduler service):

```powershell
# Windows PowerShell 5.1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client all -InstallService

# PowerShell 7+
pwsh -NoProfile -File .\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client all -InstallService
```

See [docs/windows-setup.md](docs/windows-setup.md) for PowerShell 5.1/7 details, Task Scheduler artifacts, and UTF-8 BOM safety.

### Docker, LAN & VPS Hosting

Run Bureauhaus on a LAN/homelab host or behind automatic Caddy HTTPS on a public VPS, mount local Git repositories at `/workspaces`, and connect remote agents via Streamable HTTP (`b8s config <client> --server-url https://<domain>/mcp --token "$BUREAUHAUS_TOKEN" --write`). See [Docker, LAN & VPS Hosting](docs/docker-hosting.md).

### MCP Dynamic Project Routing & Local Auth Token

Global MCP sessions route dynamically across workspaces via `roots/list` and three built-in MCP tools—no per-repo `--db` flag required:

- `list_projects` — list all registered projects, the active board, and the current session's bound project.
- `register_project` — initialize and register `{ "repo_path": "/path/to/repo", "activate": true }`.
- `select_project` — switch the active board and bind the current MCP session by `project_id` or `repo_path`.

Manage additional repositories, auth tokens, and updates from the CLI at any time:

```bash
bureauhaus projects list
bureauhaus projects add /path/to/another-repo --use
bureauhaus token          # print the shared ~/.bureauhaus/auth-token bearer token
bureauhaus update
```

> [!NOTE]
> The local HTTP/SSE server stores a single user-level bearer token at `~/.bureauhaus/auth-token` (`0o600`, overridable via `--token` or `BUREAUHAUS_TOKEN`), and the localhost Ops Board UI auto-resyncs on `401`. Run `bureauhaus token` whenever you need the token for external API calls.

See [docs/06-zero-touch-setup.md](docs/06-zero-touch-setup.md) for the full guide covering harness-managed MCP, `launchd`/`systemd --user` services, multi-project switching, the two-way Markdown feedback loop, and Release Train shipping.

## Quickstart (Building from Source)

Requires Node `>=24.0.0` (Node 26 `node:sqlite`).

```bash
npm install
npm run build
npm run build:web
npm run typecheck
npm run test:run
```

Run `npm link --workspace=@bureauhaus/cli` after building to expose both `bureauhaus` and the `b8s` shorthand alias globally on your `PATH` (for example, `b8s status`, `b8s serve`, or `b8s projects list`).

Register your target repository (run `bureauhaus init` inside your target project directory, or use `projects add`), run the HTTP/SSE control plane or workspace-aware `stdio` MCP server, and inspect client MCP configs:

```bash
# Register and initialize a target project repository (never run inside the tool checkout unless developing Bureauhaus)
npx bureauhaus projects add /path/to/your-primary-repo --use

# Start the local HTTP/SSE + Streamable HTTP MCP server (default 127.0.0.1:8767)
npx bureauhaus serve

# Or start the workspace-aware MCP server over stdio
npx bureauhaus mcp

# Print the active local bearer token (~/.bureauhaus/auth-token)
npx bureauhaus token

# Generate workspace-aware MCP client configuration snippets
npx bureauhaus config antigravity
npx bureauhaus config claude
npx bureauhaus config codex
npx bureauhaus config gemini
```

## Architecture & Planning Docs

- [setup-agents.md](docs/setup-agents.md) — Primary-repo onboarding contract & copyable agent setup prompt
- [windows-setup.md](docs/windows-setup.md) — Windows PowerShell 5.1 & PowerShell 7 setup guide
- [docker-hosting.md](docs/docker-hosting.md) — Docker, LAN/homelab, Caddy HTTPS VPS hosting, & SQLite WAL backups
- [00-research-brief.html](docs/00-research-brief.html)
- [01-reframe.md](docs/01-reframe.md)
- [02-sharpen.md](docs/02-sharpen.md)
- [03-architecture.md](docs/03-architecture.md)
- [04-implementation-plan.md](docs/04-implementation-plan.md)
- [05-dogfood-cutover.md](docs/05-dogfood-cutover.md)
- [06-zero-touch-setup.md](docs/06-zero-touch-setup.md)

## License

Apache-2.0 — see [LICENSE](LICENSE).
