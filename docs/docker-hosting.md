# Docker, LAN & VPS Hosting

Run Bureauhaus in a container on a LAN/homelab host or behind automatic HTTPS on a public VPS, while preserving loopback DNS-rebinding guards, Bearer/cookie authentication, Git receipt verification, and SQLite WAL integrity.

## Quick Start (LAN / Homelab)

1. Copy the Docker environment template and set a strong bearer token (or leave `BUREAUHAUS_TOKEN` empty to auto-generate and persist one at `/data/.bureauhaus/auth-token`):

   ```bash
   cp .env.docker.example .env
   # Optional: generate a static token for external clients and automation
   openssl rand -hex 32
   ```

   Edit `.env` and set `BUREAUHAUS_TOKEN=<your-token>`.

2. Build and start the container:

   ```bash
   docker compose up -d --build
   ```

3. Open the Ops Board from any device on your LAN or Tailnet at `http://<lan-ip>:8767`.

### How `BUREAUHAUS_ALLOWED_HOSTS=lan` Protects Non-Loopback Hosts

By default, Bureauhaus refuses non-loopback `Host` headers to block DNS-rebinding attacks. In `docker-compose.yml`, `BUREAUHAUS_ALLOW_NON_LOOPBACK=1` is paired with:

- `BUREAUHAUS_ALLOWED_HOSTS=lan` — allows RFC1918 private IPv4 ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), Tailscale CGNAT IPv4 (`100.64.0.0/10`), and `.local`, `.lan`, and `.home.arpa` hostnames, while rejecting arbitrary public or spoofed `Host` headers.
- `BUREAUHAUS_ALLOWED_ORIGINS=same-host` — restricts mutating browser requests to matching same-host `Origin` values.

> [!NOTE]
> Unlike `127.0.0.1` loopback mode, non-loopback containers never inject the bearer token into HTML or expose `/api/auth/local-token`. Authenticate mutating UI actions (or all `/api/*` reads when `BUREAUHAUS_REQUIRE_AUTH_READ=1`) with your `BUREAUHAUS_TOKEN`.

## Multi-Project `/workspaces` & Host Path Mapping (`BUREAUHAUS_PATH_MAPPINGS`)

Bureauhaus discovers Git repositories under `/workspaces` (depth `<= 2`, configurable via `BUREAUHAUS_WORKSPACES_ROOTS`) and verifies Git proof-of-work receipts (`git` is pre-installed in the runtime image) against registered repository paths. When agents run on a host machine while Bureauhaus runs inside Docker, host worktree paths (for example `/Users/alice/Projects/my-app`) differ from the mounted container path (`/workspaces/my-app`).

1. Bind-mount your host projects root into `/workspaces` in `docker-compose.yml` (or an override file):

   ```yaml
   volumes:
     - bureauhaus_data:/data
     - /Users/alice/Projects:/workspaces
   ```

2. Set `BUREAUHAUS_PATH_MAPPINGS` in `.env` (comma- or semicolon-separated `hostPrefix=containerPrefix` pairs):

   ```dotenv
   BUREAUHAUS_PATH_MAPPINGS=/Users/alice/Projects=/workspaces
   ```

3. Open **Projects** in the Ops Board (or call `register_project`) to add discovered `/workspaces/<repo>` boards. Incoming host `worktree_path` / `repo_path` values matching a prefix in `BUREAUHAUS_PATH_MAPPINGS` are translated to `/workspaces/...` so container-side `git` verification resolves as `verified`.

## Remote Receipt Verification (`verified_remote` & `client_attested`)

When repositories live on developer laptops rather than mounted inside a VPS container, Bureauhaus supports two server-verifiable trust tiers above `agent_asserted`:

### 1. Remote Git Mirror & GitHub API (`verified_remote`)

Configure `BUREAUHAUS_MIRRORS_DIR` (defaults to `/data/mirrors` in `docker/docker-compose.vps.yml`) and optional `BUREAUHAUS_GITHUB_TOKEN` (for private GitHub repos) in `.env`:

```dotenv
BUREAUHAUS_MIRRORS_DIR=/data/mirrors
BUREAUHAUS_GITHUB_TOKEN=
```

Then configure `remote_git` in a board's `board_meta.config_json`:

- **Bare mirror backend (`remote_url`):** Bureauhaus clones and fetches a bare mirror under `/data/mirrors/<slug>.git` and verifies every submitted commit SHA (`git cat-file -e`), branch ancestry (`git merge-base --is-ancestor`), and real `git diff --shortstat`.
- **GitHub API backend (`github_repo`):** When `github_repo` (`owner/repo`) is configured without a local mirror, Bureauhaus queries GitHub's Commits API (with `Authorization: Bearer $BUREAUHAUS_GITHUB_TOKEN` when set) and verifies commit existence and diff stats.

Embedded credentials and `BUREAUHAUS_GITHUB_TOKEN` are redacted from all error messages and `verification_details`.

### 2. Client Attestation Bridge (`b8s mcp --remote` + `client_attested`)

For private or unpushed branches verified locally on a developer workstation before pushing, configure a shared HMAC-SHA256 secret on both the VPS and the workstation:

```dotenv
# On the VPS (.env) and developer workstation environment
BUREAUHAUS_ATTESTATION_SECRET=<output-of-openssl-rand-hex-32>
```

Run the local stdio-to-HTTP bridge with `b8s mcp --remote https://board.example.com/mcp`:

```bash
BUREAUHAUS_TOKEN=<token> BUREAUHAUS_ATTESTATION_SECRET=<secret> \
  b8s mcp --remote https://board.example.com/mcp --repo .
```

The bridge verifies commits against the local worktree/repo, attaches an HMAC-SHA256 signed `client_attested` payload, and forwards the receipt to the VPS. You can require strong receipt tiers per board in `board_meta.config_json` via `receipt_policy.allowed_modes` (for example `["verified", "verified_remote", "client_attested"]`).

## VPS Hosting with Automatic HTTPS (Caddy)

Use `docker/docker-compose.vps.yml` together with Caddy for automatic Let's Encrypt TLS termination on a public VPS:

1. Copy the environment and Caddy templates:

   ```bash
   cp .env.docker.example .env
   cp docker/Caddyfile.example docker/Caddyfile
   ```

2. Configure `.env` for public hosting:

   ```dotenv
   BUREAUHAUS_DOMAIN=board.example.com
   BUREAUHAUS_ALLOWED_HOSTS=board.example.com
   BUREAUHAUS_ALLOWED_ORIGINS=same-host
   BUREAUHAUS_TRUST_PROXY=1
   BUREAUHAUS_REQUIRE_AUTH_READ=1
   BUREAUHAUS_TOKEN=<output-of-openssl-rand-hex-32>
   BUREAUHAUS_MIRRORS_DIR=/data/mirrors
   BUREAUHAUS_ATTESTATION_SECRET=<output-of-openssl-rand-hex-32>
   ```

3. Start the stack:

   ```bash
   docker compose -f docker-compose.yml -f docker/docker-compose.vps.yml up -d --build
   ```

What the VPS overlay enforces:

- **Internal-only app port:** `ports: !reset []` clears direct host binding on `8767` and switches to `expose: ["8767"]`, so traffic enters exclusively through Caddy on ports `80` and `443`.
- **Authenticated reads & SSE:** `BUREAUHAUS_REQUIRE_AUTH_READ=1` requires either an `Authorization: Bearer <token>` header or an `HttpOnly; SameSite=Strict` session cookie (with `Secure` over HTTPS) on `/api/*` reads and `/api/events`.
- **Trusted proxy & unbuffered SSE:** `BUREAUHAUS_TRUST_PROXY=1` honors Caddy's `X-Forwarded-*` headers, and `docker/Caddyfile.example` sets `flush_interval -1` so `/api/events` SSE streams flush immediately.

## Connecting Remote Agents over Streamable HTTP

Generate or merge MCP client configurations on developer workstations pointing at your LAN or VPS endpoint:

```bash
b8s config antigravity --server-url https://board.example.com/mcp --token "$BUREAUHAUS_TOKEN" --write
b8s config claude      --server-url https://board.example.com/mcp --token "$BUREAUHAUS_TOKEN" --write
b8s config codex       --server-url https://board.example.com/mcp --token "$BUREAUHAUS_TOKEN" --write
b8s config gemini      --server-url https://board.example.com/mcp --token "$BUREAUHAUS_TOKEN" --write
```

- Works with both public HTTPS (`https://board.example.com/mcp`) and LAN HTTP (`http://192.168.1.50:8767/mcp`).
- Bare origin URLs such as `https://board.example.com` or `http://192.168.1.50:8767/` are normalized automatically to append `/mcp` and strip trailing path slashes.
- Omit `--write` to preview the generated JSON or Codex TOML snippet before modifying your local config.

## SQLite WAL Safety & Backups

> [!CAUTION]
> **Never store `/data` on NFS, SMB/CIFS, or other network filesystems.** SQLite WAL relies on POSIX shared-memory (`-shm`) and byte-range file locks; network mounts silently break locking and can corrupt `bureauhaus.db`. Always back `/data` with the local Docker named volume (`bureauhaus_data:/data`) or a local SSD bind mount.

### Online Backup (`docker exec`)

The runtime image runs Node with built-in `node:sqlite`, so you can create a consistent point-in-time snapshot without stopping the server:

```bash
docker exec bureauhaus node -e "
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('/data/.bureauhaus/bureauhaus.db');
  db.exec(\"VACUUM INTO '/data/.bureauhaus/bureauhaus-backup.db'\");
  db.close();
"
docker cp bureauhaus:/data/.bureauhaus/bureauhaus-backup.db ./bureauhaus-backup.db
```

### Offline Volume Snapshot

For a full archive including `bureauhaus.db`, `auth-token`, `projects.json`, and uploaded artifacts:

```bash
docker compose stop bureauhaus
docker run --rm -v bureauhaus_data:/data -v "$PWD":/backup alpine \
  tar czf /backup/bureauhaus-data-$(date +%Y%m%d-%H%M%S).tar.gz -C /data .
docker compose start bureauhaus
```

## Dockerfile Layer-Cache Guide

`Dockerfile` uses a 6-stage BuildKit DAG (`# syntax=docker/dockerfile:1.7`) paired with `.dockerignore` to keep rebuilds fast:

1. **`base`** — `node:24-slim` base at `/app`.
2. **`deps`** — Copies only root and workspace `package.json` / `package-lock.json` manifests and runs `npm ci` with `--mount=type=cache,target=/root/.npm` (reused unless lockfile or manifests change).
3. **`prod-deps`** — Manifest-only `npm ci --omit=dev` with the same `/root/.npm` BuildKit cache mount for the lean runtime `node_modules`.
4. **`build-core`** — Compiles frozen `@bureauhaus/core` contracts (`npx tsc -b packages/core`) on top of `deps`.
5. **Parallel `build-backend` + `build-web`** — Both branch independently from `build-core`:
   - `build-backend` copies `export`, `policy`, `release`, `mcp`, `server`, and `cli` and runs `npx tsc -b packages/cli`. Edits in `packages/web` never invalidate `build-backend`.
   - `build-web` copies only `packages/web` and runs `npm run build:web`. Edits in backend/CLI packages never invalidate `build-web`.
6. **`runtime`** — Minimal `node:24-slim` image adding only `git`, `tini`, and `ca-certificates`, copying `prod-deps` then `build-core`, `build-backend`, and `build-web` in least-volatile to most-volatile order, running as non-root `node` with a `curl`-free Node `HEALTHCHECK`.

`.dockerignore` excludes `.git`, `.worktrees`, `.bureauhaus`, `node_modules`, `dist`, `dist-web`, `docs`, `*.md`, `docker/`, `**/*.test.ts`, `**/*.test.tsx`, `**/*.spec.ts`, and `.env*` (except `.env.docker.example`), so documentation, tests, and local state never bust Docker build layers.
