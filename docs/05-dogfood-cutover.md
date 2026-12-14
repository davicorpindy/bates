# 05 — Project-Kanban Migration & Dogfooding Cutover (`t_012`)

This runbook documents the Wave 2b cutover (`t_012`) from the external `/project-kanban` sibling repository (`/Users/walter/Projects/bureauhaus-kanban/board.json`) to Bureauhaus's live local SQLite + MCP control plane at `.bureauhaus/bureauhaus.db`.

---

## 1. Migration Command

From `/Users/walter/Projects/bureauhaus` (with `npm run build` already completed):

```bash
./scripts/migrate-kanban.sh
```

By default, `scripts/migrate-kanban.sh` runs:

1. `node packages/cli/dist/index.js init --dir . --db .bureauhaus/bureauhaus.db --name "Bureauhaus"` (if `.bureauhaus/bureauhaus.db` does not exist yet)
2. `node packages/cli/dist/index.js import --from-project-kanban /Users/walter/Projects/bureauhaus-kanban/board.json --db .bureauhaus/bureauhaus.db`
3. `node packages/cli/dist/index.js status --db .bureauhaus/bureauhaus.db`

You can override the source path or target database via positional arguments or environment variables:

```bash
./scripts/migrate-kanban.sh /path/to/board.json /path/to/bureauhaus.db
```

> [!NOTE]
> `.bureauhaus/` (containing `bureauhaus.db`, `-wal`, `-shm`, and `artifacts/`) is ignored by `.gitignore` so live runtime state is never committed to git.

---

## 2. Observed Parity Counts

Observed directly from the cutover import (`0 drifts`) and verified against `.bureauhaus/bureauhaus.db` via `bureauhaus status`, `SqliteStore`, and a live `StdioClientTransport` MCP client calling `board_snapshot` and `next_task`:

| Entity | Migrated Count | Details |
|---|---|---|
| **Cards** | **24** | `t_init_setup` + `t_001`–`t_023` (`0` drifts) |
| **Columns** | **24** total | `done=12`, `in_progress=1`, `ready=9`, `backlog=2`, `review=0`, `blocked=0`, `archived=0` |
| **DAG Dependencies** | **33** edges | Preserved across `t_001`–`t_023` (e.g., `t_013`, `t_014`, `t_016`, `t_019` depend on `t_012`; `t_015`, `t_017`, `t_018`, `t_020`–`t_023` chain transitively) |
| **Decisions** | **10** | `pk_dec_001`–`pk_dec_010` (`status: active`) |
| **Releases** | **5** | `rel_0.1.0-dev` through `rel_0.5.0-dev` (`bump: minor`, `status: planned`) |
| **Departments** | **13** | `arch`, `core`, `design`, `export`, `future`, `infra`, `mcp`, `ops`, `policy`, `qa`, `release`, `server`, `ui` (`wip_limit: 4`) |
| **Event Ledger** | **97** | `latest_event_seq=97`, `Active leases: 0` |

### Why `next_task` initially reports `ready_count: 0`

While `t_012` remains in `in_progress`, all 9 cards in the `ready` column (`t_013`–`t_021`) are gated by preserved `depends_on` edges leading back to `t_012`:

- `t_013`, `t_014`, `t_016`, `t_019` &rarr; `blocked_by: ["t_012"]`
- `t_015` &rarr; `blocked_by: ["t_013", "t_014"]`
- `t_017` &rarr; `blocked_by: ["t_016"]`
- `t_018` &rarr; `blocked_by: ["t_017"]`
- `t_020` &rarr; `blocked_by: ["t_019"]`
- `t_021` &rarr; `blocked_by: ["t_017", "t_020"]`

As soon as `t_012` is completed (`done`), `t_013`, `t_014`, `t_016`, and `t_019` become immediately claimable via `next_task`.

---

## 3. Running the Local Server (Streamable HTTP + Ops Board)

Start the local Bureauhaus HTTP/SSE server and Ops Board UI on `127.0.0.1:8767`:

```bash
export BUREAUHAUS_TOKEN="$(openssl rand -hex 32)"
node /Users/walter/Projects/bureauhaus/packages/cli/dist/index.js serve \
  --db /Users/walter/Projects/bureauhaus/.bureauhaus/bureauhaus.db \
  --artifacts /Users/walter/Projects/bureauhaus/.bureauhaus/artifacts \
  --token "$BUREAUHAUS_TOKEN"
```

If `@bureauhaus/cli` is linked globally (`npm link` inside `packages/cli`), you can substitute `bureauhaus` for `node /Users/walter/Projects/bureauhaus/packages/cli/dist/index.js` in any command below.

- **Ops Board UI:** `http://127.0.0.1:8767/`
- **SSE Event Stream:** `http://127.0.0.1:8767/api/events`
- **Streamable HTTP MCP:** `http://127.0.0.1:8767/mcp` (requires `Authorization: Bearer <token>`)

---

## 4. MCP Client Configurations

### Option A: `stdio` Transport (Zero Daemon Required)

Use `bureauhaus mcp` when each client session can spawn a short-lived local `stdio` MCP server directly against `.bureauhaus/bureauhaus.db` (SQLite WAL handles concurrent multi-client access).

#### Claude Code (`.mcp.json` in repo root)

```json
{
  "mcpServers": {
    "bureauhaus": {
      "command": "node",
      "args": [
        "/Users/walter/Projects/bureauhaus/packages/cli/dist/index.js",
        "mcp",
        "--db",
        "/Users/walter/Projects/bureauhaus/.bureauhaus/bureauhaus.db"
      ]
    }
  }
}
```

Or via CLI:

```bash
claude mcp add --transport stdio bureauhaus -- \
  node /Users/walter/Projects/bureauhaus/packages/cli/dist/index.js mcp \
  --db /Users/walter/Projects/bureauhaus/.bureauhaus/bureauhaus.db
```

#### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.bureauhaus]
command = "node"
args = [
  "/Users/walter/Projects/bureauhaus/packages/cli/dist/index.js",
  "mcp",
  "--db",
  "/Users/walter/Projects/bureauhaus/.bureauhaus/bureauhaus.db",
]
```

#### Gemini CLI (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "bureauhaus": {
      "command": "node",
      "args": [
        "/Users/walter/Projects/bureauhaus/packages/cli/dist/index.js",
        "mcp",
        "--db",
        "/Users/walter/Projects/bureauhaus/.bureauhaus/bureauhaus.db"
      ]
    }
  }
}
```

#### Antigravity (`~/.gemini/antigravity/mcp_config.json`)

```json
{
  "mcpServers": {
    "bureauhaus": {
      "command": "node",
      "args": [
        "/Users/walter/Projects/bureauhaus/packages/cli/dist/index.js",
        "mcp",
        "--db",
        "/Users/walter/Projects/bureauhaus/.bureauhaus/bureauhaus.db"
      ]
    }
  }
}
```

---

### Option B: Streamable HTTP Transport (`bureauhaus serve` on `127.0.0.1:8767/mcp`)

Use Streamable HTTP when `bureauhaus serve` is running so all MCP tool mutations stream live SSE updates to the Ops Board UI. Replace `<BUREAUHAUS_TOKEN>` with the token passed to `--token` (or printed on server startup).

#### Claude Code (`.mcp.json`)

```json
{
  "mcpServers": {
    "bureauhaus": {
      "type": "http",
      "url": "http://127.0.0.1:8767/mcp",
      "headers": {
        "Authorization": "Bearer <BUREAUHAUS_TOKEN>"
      }
    }
  }
}
```

#### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.bureauhaus]
url = "http://127.0.0.1:8767/mcp"
bearer_token_env_var = "BUREAUHAUS_TOKEN"
```

#### Gemini CLI (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "bureauhaus": {
      "httpUrl": "http://127.0.0.1:8767/mcp",
      "headers": {
        "Authorization": "Bearer <BUREAUHAUS_TOKEN>"
      }
    }
  }
}
```

#### Antigravity (`~/.gemini/antigravity/mcp_config.json`)

```json
{
  "mcpServers": {
    "bureauhaus": {
      "serverUrl": "http://127.0.0.1:8767/mcp",
      "headers": {
        "Authorization": "Bearer <BUREAUHAUS_TOKEN>"
      }
    }
  }
}
```
