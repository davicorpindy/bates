# Universal Agent Install Contract & Setup Playbooks

This document is the authoritative onboarding playbook for AI coding agents (**Antigravity**, **Claude Code**, **Codex**, **Gemini CLI**) and operators installing Bates.

> [!IMPORTANT]
> Bates is a **multi-project control plane** that can be cloned anywhere (for example `~/tools/bates` or `C:\tools\bates`). The checkout directory where Bates is built is **not** automatically the user's target project.

---

## 1. Mandatory Pre-Install Intake (Ask Before Running Commands)

Before running `bates init`, `bates projects add`, Docker Compose, `b8s config`, or MCP `register_project`, setup agents **MUST** confirm these four items with the user:

1. **Target environment:**
   - **Local macOS / Linux** (workstation loopback `127.0.0.1:8767`)
   - **Local Windows** (PowerShell 5.1 or PowerShell 7+ with `node.exe` MCP + Task Scheduler)
   - **Docker / LAN / Homelab** (single container on LAN or Tailnet)
   - **Public VPS with HTTPS** (Docker + Caddy TLS + remote Git verification)
2. **Primary repository path (and extra repos):**
   - Ask which repository path is their **primary project** to track, and whether any additional repositories should be registered.
   - If your working directory is the cloned `bates` checkout and the user has not confirmed they are developing Bates itself, **stop and ask** before initializing `.bates/bates.db` there.
3. **Agent harness(es):**
   - Which client configs should be updated: `antigravity`, `claude`, `codex`, `gemini` (or `all`).
4. **Git verification / hosting mode (Docker & VPS only):**
   - **LAN / Host-mounted `/workspaces` (`verified`):** Host projects root is bind-mounted into `/workspaces` and mapped via `BATES_PATH_MAPPINGS`.
   - **Workstation attestation bridge (`client_attested`):** Agents run `b8s mcp --remote <url>` locally with a shared `BATES_ATTESTATION_SECRET` and sign local Git receipts.
   - **Server-side remote Git (`verified_remote`):** VPS uses bare mirrors (`BATES_MIRRORS_DIR=/data/mirrors`) and/or `BATES_GITHUB_TOKEN`.

---

## 2. Hard Anti-Footgun Rules ("Never Do These")

- **Never silently init inside the `bates` tool repo** unless the user explicitly states they are developing Bates itself.
- **Never hardcode `--db <path>` into global harness MCP config** unless the user specifically asks for a single isolated board. Omit `--db` so global `stdio` MCP routes dynamically via `roots/list`, `list_projects`, `register_project`, and `select_project`.
- **On Windows, never point MCP configs at `.cmd` shims or write UTF-8 with BOM:** Always use `node.exe <abs-cli-entry> mcp` and write BOM-free UTF-8 JSON (`scripts\install.ps1` and `b8s config <client> --write` handle this automatically; PowerShell 5.1 `Set-Content -Encoding UTF8` writes a BOM that breaks JSON parsers).
- **Never spin up one Docker container per repository:** Run **one shared Bates container**, mount parent project directories under `/workspaces`, and set `BATES_WORKSPACES_ROOTS=/workspaces` + `BATES_PATH_MAPPINGS`.
- **Never enable `--allow-non-loopback` / `BATES_ALLOW_NON_LOOPBACK=1` unprotected:** Always pair it with explicit `BATES_ALLOWED_HOSTS`, `BATES_ALLOWED_ORIGINS`, and a strong `BATES_TOKEN`. On public VPS or untrusted networks, always enforce `BATES_REQUIRE_AUTH_READ=1` behind HTTPS (Caddy).
- **Never store `/data` on NFS/SMB/CIFS:** SQLite WAL requires local POSIX locks (`bates_data:/data` or local SSD).
- **Never report setup complete without running post-install verification checks** and reporting exact observed output.

---

## 3. Topology Playbooks & Verification Commands

### Topology A: Local macOS / Linux

1. **Build and link the CLI** (from the `bates` checkout; requires Node `>=24.0.0`):
   ```bash
   npm install
   npm run build
   npm run build:web
   npm link --workspace=@bates/cli
   ```
2. **Register the user's primary project** (not the tool repo unless requested):
   ```bash
   b8s projects add /abs/path/to/primary-repo --use
   ```
3. **Write workspace-aware global MCP config** (omit `--db`; add `--use-node` if `b8s` is not globally linked on `PATH`):
   ```bash
   b8s config <antigravity|claude|codex|gemini> --write
   ```
4. **Optional: install the OS background service** (`launchd` on macOS, `systemd --user` on Linux):
   ```bash
   b8s service install
   ```
5. **Verify before reporting done:**
   ```bash
   b8s projects list      # active (*) project must be the user's primary repo
   b8s service status     # verify background service & http://127.0.0.1:8767/api/health
   b8s token              # verify ~/.bates/auth-token is readable
   ```

---

### Topology B: Local Windows (PowerShell 5.1 & PowerShell 7)

1. **Build and configure with [`scripts/install.ps1`](../scripts/install.ps1)** (supports both `powershell.exe` 5.1 and `pwsh.exe` 7+, enforces `node.exe <abs-cli-entry> mcp`, writes BOM-free UTF-8 JSON, and installs the non-admin `BatesServer` Task Scheduler job):
   ```powershell
   # Windows PowerShell 5.1
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client all -InstallService

   # PowerShell 7+
   pwsh -NoProfile -File .\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client all -InstallService
   ```
   If updating a single client manually without `install.ps1`, run:
   ```powershell
   node .\packages\cli\dist\index.js config <antigravity|claude|codex|gemini> --write
   ```
2. **Verify before reporting done** (PowerShell 5.1 or 7):
   ```powershell
   node .\packages\cli\dist\index.js projects list
   node .\packages\cli\dist\index.js service status
   node .\packages\cli\dist\index.js token
   ```
   See [Windows Setup Guide](windows-setup.md) for Task Scheduler `.xml`/`.vbs` artifacts and UTF-8 BOM rules.

---

### Topology C: Docker / LAN / Homelab (Single Multi-Project Container)

1. **Prepare `.env` from [`.env.docker.example`](../.env.docker.example):**
   ```bash
   cp .env.docker.example .env
   openssl rand -hex 32
   ```
   Set in `.env`:
   ```dotenv
   BATES_ALLOWED_HOSTS=lan
   BATES_ALLOWED_ORIGINS=same-host
   BATES_TOKEN=<generated-token>
   BATES_WORKSPACES_ROOTS=/workspaces
   BATES_PATH_MAPPINGS=/host/projects=/workspaces
   ```
2. **Mount your host projects parent folder at `/workspaces` in [`docker-compose.yml`](../docker-compose.yml)** (or `docker-compose.override.yml`):
   ```yaml
   volumes:
     - bates_data:/data
     - /host/projects:/workspaces
   ```
3. **Start the container and discover repositories:**
   ```bash
   docker compose up -d --build
   ```
   Register discovered repos via the Web UI (**Projects -> Discover Mounted Repos**), `GET /api/projects/discover`, or MCP `register_project` (using `/workspaces/<repo>`).
4. **Connect LAN agents** (choose direct HTTP MCP when `/workspaces` verifies on the server, or `--bridge` if an agent edits unmounted host worktrees):
   ```bash
   # Option 1: Direct Streamable HTTP MCP (server verifies via /workspaces + BATES_PATH_MAPPINGS)
   b8s config <client> --server-url http://<lan-ip>:8767/mcp --token "$BATES_TOKEN" --write

   # Option 2: Local stdio bridge with client_attested Git verification (requires BATES_ATTESTATION_SECRET on both sides)
   b8s config <client> --server-url http://<lan-ip>:8767 --token "$BATES_TOKEN" --attestation-secret "$BATES_ATTESTATION_SECRET" --bridge --sync-policy --write
   ```
5. **Verify before reporting done:**
   ```bash
   docker compose ps
   curl -fsS http://<lan-ip>:8767/api/health
   curl -fsS -H "Authorization: Bearer $BATES_TOKEN" http://<lan-ip>:8767/api/projects/discover
   ```

---

### Topology D: Public VPS (Caddy HTTPS + Remote Git Verification)

1. **Copy templates and configure `.env` + `docker/Caddyfile`:**
   ```bash
   cp .env.docker.example .env
   cp docker/Caddyfile.example docker/Caddyfile
   ```
   Set in `.env`:
   ```dotenv
   BATES_DOMAIN=board.example.com
   BATES_ALLOWED_HOSTS=board.example.com
   BATES_ALLOWED_ORIGINS=same-host
   BATES_TRUST_PROXY=1
   BATES_REQUIRE_AUTH_READ=1
   BATES_TOKEN=<output-of-openssl-rand-hex-32>
   BATES_ATTESTATION_SECRET=<output-of-openssl-rand-hex-32>
   BATES_MIRRORS_DIR=/data/mirrors
   BATES_GITHUB_TOKEN=
   ```
2. **Start the Caddy + Bates VPS stack ([`docker/docker-compose.vps.yml`](../docker/docker-compose.vps.yml)):**
   ```bash
   docker compose -f docker-compose.yml -f docker/docker-compose.vps.yml up -d --build
   ```
3. **Connect developer workstations using the attestation bridge (`client_attested`):**
   ```bash
   b8s config <antigravity|claude|codex|gemini> \
     --server-url https://board.example.com \
     --token "$BATES_TOKEN" \
     --attestation-secret "$BATES_ATTESTATION_SECRET" \
     --bridge \
     --sync-policy \
     --write
   ```
   *(For server-side `verified_remote` verification on pushed commits, configure `remote_git` in the board's `board_meta.config_json` using `remote_url` for `/data/mirrors` or `github_repo` with `BATES_GITHUB_TOKEN`. See [Docker, LAN & VPS Hosting](docker-hosting.md).)*
4. **Verify before reporting done:**
   ```bash
   docker compose -f docker-compose.yml -f docker/docker-compose.vps.yml ps
   curl -fsS https://board.example.com/api/health
   curl -fsS -H "Authorization: Bearer $BATES_TOKEN" https://board.example.com/api/projects
   ```

---

## 4. Binding a Primary Project Over MCP (`list_projects` / `register_project` / `select_project`)

When an agent session starts over workspace-aware `stdio` MCP (without `--db`), bind or switch boards dynamically via MCP instead of mutating global config:

1. Call `list_projects` (`{}`) to inspect registered projects, `active_project_id`, and `session_project`.
2. If the user's primary repository is missing, call `register_project` with `{ "repo_path": "/abs/path/to/primary-repo", "activate": true }`.
3. If it is already registered, call `select_project` with `{ "repo_path": "/abs/path/to/primary-repo" }` (or `project_id`).

---

## 5. Universal Copyable Prompt for Setup Agents

Paste this prompt to any AI assistant when asking it to install or configure Bates:

```markdown
You are installing Bates for me. Follow docs/setup-agents.md strictly:
1. FIRST ask me these four things before running init, projects add, Docker, or config writes:
   (a) Target environment: Local macOS/Linux, Local Windows (PS 5.1/7), Docker LAN/Homelab, or Public VPS (Caddy HTTPS).
   (b) Which repository path is my primary project (plus any extra repos) — NEVER silently run `b8s init` inside the cloned `bates` tool repo unless I confirm I am developing Bates itself.
   (c) Which agent harness(es) to configure: antigravity, claude, codex, gemini (or all).
   (d) If using Docker/VPS: whether repos are mounted under `/workspaces` (`BATES_PATH_MAPPINGS`), verified via `b8s mcp --remote` (`--bridge` + `BATES_ATTESTATION_SECRET`), or verified via remote Git mirrors/GitHub API (`BATES_MIRRORS_DIR` / `BATES_GITHUB_TOKEN`).
2. Follow all anti-footgun rules:
   - Never hardcode `--db` in global MCP configs unless explicitly requested.
   - On Windows, use `scripts\install.ps1` or `b8s config <client> --write` so MCP uses `node.exe <abs-cli-entry> mcp` and writes BOM-free UTF-8 JSON.
   - On Docker, run one shared multi-project container with `/workspaces` instead of one container per repo, and never expose `0.0.0.0` without allowlists + strong token + read auth on public VPS.
3. Run the topology's exact verification checks (`projects list`, `service status` / `/api/health`, `token` / authenticated API probe) and report observed results.
```
