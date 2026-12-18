# Bates

Local-first and self-hosted control plane for multi-vendor coding agents (**Antigravity**, **Claude Code**, **Codex**, and **Gemini CLI**).

[Install with an AI Agent](#install-with-an-ai-agent) · [Deployments](#deployment-modes-at-a-glance) · [Manual Quickstart](#manual-quickstart) · [Packages](#monorepo-packages) · [Documentation](#documentation)

| **Graph** | **Kanban** |
| :---: | :---: |
| ![Bates Dependency Graph](docs/assets/bates-graph-dark.png) | ![Bates Kanban Board](docs/assets/bates-kanban-dark.png) |
| **Decisions** | **Card Detail** |
| ![Bates Decisions Governance](docs/assets/bates-decisions-dark.png) | ![Bates Card Detail Drawer](docs/assets/bates-card-detail-dark.png) |
| **Pixel Studio** | **Releases** |
| ![Bates 2:1 Isometric Pixel Studio](docs/assets/bureauhaus-studio.png) | ![Bates Release Train](docs/assets/bureauhaus-releases.png) |

## What Bates Does

- **Event-Sourced SQLite Control Plane:** SQLite WAL (`STRICT` tables via Node `node:sqlite`) with atomic CAS claim leases, monotonic fencing tokens, idempotency keys, and DAG topological frontier scheduling.
- **16-Tool Dual-Transport MCP Server:** Token-frugal task and workspace MCP served over `stdio` and stateless Streamable HTTP, with dynamic project routing (`list_projects`, `register_project`, `select_project`, `roots/list`) alongside `board://`, `policy://`, and `ui://` resources.
- **4-Tier Git Proof-of-Work Receipts:** Verifies agent work with `verified` (local/mounted Git), `verified_remote` (bare mirrors or GitHub Commits API), `client_attested` (HMAC-SHA256 workstation bridge), and `agent_asserted` tiers enforced by per-project `receipt_policy` rules.
- **Fail-Closed Governance & Policy Compiler:** Blocks claiming when global/repo decisions are pending, and compiles approved Decision cards into `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and `.cursor/rules/bates.mdc` with SHA-256 drift detection.
- **Dark-Matte Ops Board & 2:1 Pixel Studio:** Live SSE board (`Backlog` -> `Done`), active work-hours tracking, Bayer `<DitherTransition>`, and an Open-Loft 2:1 Isometric Cutaway Pixel Studio with live time-of-day lighting and modular animated avatars.
- **Self-Updating CLI (`bates` / `b8s`):** Cross-platform `b8s service` management (`launchd`, `systemd --user`, non-admin Windows Task Scheduler), `b8s update` with fail-closed restart verification, and automatic browser UI reload on server updates.

## Color Schemes

Bates ships with 7 built-in WCAG AA color schemes (`Dark`, `Light`, `Nord`, `Gruvbox`, `Tokyo Night`, `Solarized`, and `High Contrast`), switchable from the **Appearance** palette dialog.

<details>
<summary>Preview all 6 additional themes (Graph & Kanban)</summary>

| **Light (Graph)** | **Nord (Graph)** |
| :---: | :---: |
| ![Bates Graph — Light](docs/assets/bates-graph-light.png) | ![Bates Graph — Nord](docs/assets/bates-graph-nord.png) |
| **Gruvbox (Graph)** | **Tokyo Night (Graph)** |
| ![Bates Graph — Gruvbox](docs/assets/bates-graph-gruvbox.png) | ![Bates Graph — Tokyo Night](docs/assets/bates-graph-tokyo-night.png) |
| **Solarized (Graph)** | **High Contrast (Graph)** |
| ![Bates Graph — Solarized](docs/assets/bates-graph-solarized.png) | ![Bates Graph — High Contrast](docs/assets/bates-graph-contrast.png) |
| **Kanban — Light** | **Kanban — Tokyo Night** |
| ![Bates Kanban — Light](docs/assets/bates-kanban-light.png) | ![Bates Kanban — Tokyo Night](docs/assets/bates-kanban-tokyo-night.png) |

</details>

## Install with an AI Agent

Give this prompt to your coding agent (Antigravity, Claude Code, Codex, or Gemini CLI) inside this repository or from anywhere on your machine:

```markdown
Install Bates for me by following docs/setup-agents.md (and README.md).
Before running any init, project registration, Docker, or config commands:
1. Ask me which deployment topology I want (Local macOS/Linux, Local Windows PS 5.1/7, Docker LAN/Homelab, or Public VPS with Caddy HTTPS).
2. Ask me which repository path is my primary project (and any extra repos to track) — do NOT initialize Bates inside the cloned bates tool repo unless I confirm I am developing Bates itself.
3. Ask which agent harness(es) I use (antigravity, claude, codex, gemini) and my Git verification mode if hosting remotely.
4. Follow every anti-footgun rule in docs/setup-agents.md, run post-install verification checks, and report exact outputs.
```

<details>
<summary>Standalone fallback prompt (if your agent has not cloned Bates yet)</summary>

```markdown
Clone https://github.com/davicorpindy/bates (or open my existing checkout), read docs/setup-agents.md first, ask me the 4 intake questions (target environment, primary repo path, agent harnesses, and remote Git verification mode if using Docker/VPS) before running setup commands, configure workspace-aware MCP without hardcoding --db, verify projects list / service status / auth token or health, and report exact results.
```

</details>

### Agent Install Protocol (Read Before Running Anything)

1. **Target environment:** Confirm **Local (macOS / Linux)**, **Local (Windows PS 5.1 / 7)**, **Docker on LAN / Homelab**, or **Public VPS (Caddy HTTPS)**.
2. **Tracked repo(s):** Ask which repository is the user's primary project. **Never** silently run `b8s init` inside the cloned `bates` tool repo unless developing Bates itself.
3. **Agent harness(es):** Confirm which clients to wire (`antigravity`, `claude`, `codex`, `gemini`).
4. **Git proof-of-work mode:** Confirm **direct local Git** (`verified`), **Docker `/workspaces` + `BATES_PATH_MAPPINGS`** (`verified`), **local `b8s mcp --remote` attestation bridge** (`client_attested`), or **VPS Git mirror / GitHub API** (`verified_remote`).
5. **Anti-footgun rules:**
   - Never hardcode `--db` in global MCP config unless intentionally pinning a single isolated board.
   - On Windows, always launch `node.exe <abs-cli-entry> mcp` and write BOM-free UTF-8 JSON (`scripts/install.ps1` or `b8s config <client> --write`).
   - Use **one shared multi-project container** mounting parent folders at `/workspaces` rather than one container per repository.
   - Never expose `0.0.0.0` without explicit Host/Origin allowlists, strong bearer auth (`BATES_TOKEN`), and `BATES_REQUIRE_AUTH_READ=1` + HTTPS on untrusted networks.
   - Always verify `projects list`, `service status` (or `/api/health`), and `token`/auth before reporting success.

See [docs/setup-agents.md](docs/setup-agents.md) for the complete intake checklist, anti-footgun rules, and step-by-step playbooks for all four topologies.

## Deployment Modes at a Glance

| Topology | Best For | Git Receipt Tier | Auth & Network Guard | Setup Guide |
| --- | --- | --- | --- | --- |
| **Local (macOS / Linux)** | Solo/local agents on one workstation | `verified` (direct local Git) | `127.0.0.1` loopback + `~/.bates/auth-token` | [zero-touch-setup.md](docs/zero-touch-setup.md) |
| **Local (Windows PS 5.1 & 7)** | Native Windows dev + Task Scheduler service | `verified` (direct local Git) | `127.0.0.1` loopback + `%USERPROFILE%\.bates\auth-token` | [windows-setup.md](docs/windows-setup.md) |
| **Docker / LAN / Homelab** | Shared studio server on home/office LAN or Tailnet | `verified` (`/workspaces` + `BATES_PATH_MAPPINGS`) or `client_attested` | `0.0.0.0` + `BATES_ALLOWED_HOSTS=lan` + `same-host` + Bearer token | [docker-hosting.md](docs/docker-hosting.md) |
| **Public VPS (Caddy HTTPS)** | Remote teams & cloud-hosted boards behind TLS | `client_attested` (`--bridge`) &/or `verified_remote` (mirrors/GitHub API) | Internal port `8767`, Caddy TLS, `BATES_REQUIRE_AUTH_READ=1`, `HttpOnly` cookie | [docker-hosting.md](docs/docker-hosting.md) |

## Manual Quickstart

### Local macOS / Linux (From Source)

Requires **Node `>=24.0.0`** (Node 26 `node:sqlite`) and `git`.

```bash
# 1. Install dependencies, build backend + Web UI, and link `bates` / `b8s` globally
npm install
npm run build
npm run build:web
npm link --workspace=@bates/cli

# 2. Register your primary project repository (not the bates tool checkout)
b8s projects add /path/to/your-primary-repo --use

# 3. Wire workspace-aware stdio MCP into your harness (antigravity | claude | codex | gemini)
b8s config antigravity --write

# 4. Optional: install background Ops Board service (launchd / systemd --user)
b8s service install

# Useful day-2 commands:
b8s token          # print ~/.bates/auth-token
b8s status         # print board column counts and active leases
b8s update         # pull, rebuild, and restart the running service
```

### Local Windows (PowerShell 5.1 & PowerShell 7)

Run [`scripts/install.ps1`](scripts/install.ps1) after cloning (prompts for `-RepoPath` if omitted, writes BOM-free UTF-8 MCP configs using `node.exe`, and installs the non-admin `BatesServer` Task Scheduler service):

```powershell
# Windows PowerShell 5.1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client all -InstallService

# PowerShell 7+
pwsh -NoProfile -File .\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client all -InstallService
```

See [docs/windows-setup.md](docs/windows-setup.md) for Task Scheduler artifacts, `--dry-run` previews, and UTF-8 BOM safety.

### Docker (LAN / Homelab & Public VPS)

Run a single multi-project container by mounting your host projects folder to `/workspaces` in [`docker-compose.yml`](docker-compose.yml) and setting `BATES_PATH_MAPPINGS` in [`.env.docker.example`](.env.docker.example) (copied to `.env`):

```bash
cp .env.docker.example .env
# Set BATES_TOKEN (e.g. `openssl rand -hex 32`) and BATES_PATH_MAPPINGS=/host/projects=/workspaces
docker compose up -d --build

# Connect a workstation agent via local stdio bridge with client_attested Git verification:
b8s config claude --server-url https://board.example.com --token "$BATES_TOKEN" --attestation-secret "$BATES_ATTESTATION_SECRET" --bridge --sync-policy --write
```

For Caddy automatic HTTPS (`docker/docker-compose.vps.yml` + `docker/Caddyfile.example`), bare Git mirrors (`BATES_MIRRORS_DIR`), GitHub API verification, and SQLite WAL backups, see [docs/docker-hosting.md](docs/docker-hosting.md).

## Monorepo Packages

| Package | Role |
| --- | --- |
| `@bates/core` | Domain types, Zod contracts, `Store` interface, `SqliteStore`, CAS leases, DAG engine, fractional indexing, Git receipt verifier (`verified`, `verified_remote`, `client_attested`) |
| `@bates/export` | Deterministic MD/TOML/JSON exporter, 3-way drift importer, `/project-kanban` migration |
| `@bates/policy` | Decision lifecycle, conflict detector, admission hooks, `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `.cursor` compiler & drift reconciler |
| `@bates/release` | Release train entities, Smart SemVer proposer, receipt changelog, config emitters |
| `@bates/mcp` | Dual-transport MCP (`stdio`, Streamable HTTP, `--remote` attestation bridge), dynamic project routing, `ui://` MCP App resource |
| `@bates/server` | HTTP/SSE server, loopback/non-loopback Host & Origin guards, Bearer + `HttpOnly` session cookie auth, `/workspaces` repo discovery, artifact store |
| `@bates/web` | Dark-matte Ops Board, Decisions & Release Train UIs, Bayer `<DitherTransition>`, Open-Loft 2:1 Isometric Cutaway Pixel Studio |
| `@bates/cli` | `bates` / `b8s` CLI (`init`, `serve`, `mcp`, `export`, `import`, `policy`, `status`, `config`, `projects`, `token`, `service`, `update`) |

## Documentation

- [docs/setup-agents.md](docs/setup-agents.md) — Universal AI agent install contract, mandatory pre-install intake, anti-footgun rules, and step-by-step playbooks for local, Windows, Docker/LAN, and VPS deployments
- [docs/zero-touch-setup.md](docs/zero-touch-setup.md) — Harness-managed `stdio` MCP, OS background services (`launchd` / `systemd --user` / Task Scheduler), multi-project switching, and two-way Markdown feedback loop
- [docs/windows-setup.md](docs/windows-setup.md) — Windows PowerShell 5.1 & PowerShell 7 installation, `node.exe` MCP launcher, UTF-8 BOM safety, and non-admin Task Scheduler service
- [docs/docker-hosting.md](docs/docker-hosting.md) — BuildKit layer-cached Docker builds, `/workspaces` multi-project hosting, Caddy HTTPS VPS overlay, `verified_remote` / `client_attested` receipts, and SQLite WAL backups
- [docs/architecture.md](docs/architecture.md) — Monorepo package DAG, SQLite WAL `STRICT` control plane, 16-tool dual-transport MCP server, 4-tier Git receipts, security model, policy compiler, and 2:1 Isometric Pixel Studio

## License & Acknowledgements

Apache-2.0 — see [LICENSE](LICENSE), [NOTICE](NOTICE), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Bates is the rebranded successor to Bureauhaus and adapts graph layout and workflow designs from [XMihura/Kanvas](https://github.com/XMihura/Kanvas) under the MIT License (`Copyright (c) 2026 XMihura`; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

### Offline pstack skills

Bates asks the host to use `poteto-mode` at MCP initialization and in synced instructions. Hosts control whether they follow this guidance or spawn workers. Set `BATES_POTETO_MODE=0` on the server and local instruction writer, restart the session and re-sync previously generated instructions to opt out. Existing project decisions and hand-written rules remain in place.

- Call `pstack_skill` with `{}` to list names, or `{"name":"poteto-mode"}` to read the guide, worker brief and license. To install via MCP, the client can save the returned `files` under `.agents/skills/<name>/` after inspecting them. The server never writes to the client filesystem.
- Open `pstack://skills/how` for a walkthrough or request the `poteto-agent` MCP prompt with a `task` string for a worker brief.
- Run `b8s skills list` and `b8s skills install` from the project root, or `b8s skills install unslop` for one skill. The installer refuses to replace modified files. Compare and move aside previous versions before reinstalling.

The [pinned subset](vendor/pstack/lock.json) includes poteto-mode, how, unslop and principle-prove-it-works from [cursor/plugins](https://github.com/cursor/plugins/tree/main/pstack), under its [MIT license](vendor/pstack/LICENSE). Other playbooks and plugins mentioned upstream require separate installation. Native slash-command metadata is preserved.

CI runs `node scripts/pstack.mjs` offline. A weekly workflow runs `node scripts/pstack.mjs --update` to stage upstream changes at one commit and propose a review PR when the files change. Enable GitHub Actions pull request creation for the workflow. Review the text and license and run the checks before merging. Startup never fetches upstream instructions.
