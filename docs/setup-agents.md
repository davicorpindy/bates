# Agent Onboarding & Primary-Repo Setup Contract

This guide defines the mandatory onboarding contract for AI setup agents (Antigravity, Claude Code, Codex, Gemini CLI) and operators configuring Bureauhaus for a workspace.

> [!IMPORTANT]
> Bureauhaus is a **multi-project control plane** that can be cloned anywhere (for example, `~/tools/bureauhaus` or `C:\tools\bureauhaus`). The directory where you build or install Bureauhaus is **not** automatically the user's target project.

---

## 1. Three Mandatory Rules for Setup Agents

### Rule 1: Ask Which Repository Is Primary First
Before running `bureauhaus init`, `bureauhaus projects add`, or MCP `register_project`, setup agents **MUST** explicitly ask the user:
1. **Which repository path is their primary project** to track in Bureauhaus.
2. **Whether there are any additional repositories** they also want registered in the global project registry (`~/.bureauhaus/projects.json`).

### Rule 2: Never Silently Initialize the Cloned `bureauhaus` Tool Repo
Setup agents **MUST NEVER** silently run `bureauhaus init` inside the cloned `bureauhaus` tool repository itself unless the user explicitly confirms they are developing Bureauhaus itself.
- If your current working directory is the cloned `bureauhaus` repo and the user has not confirmed that Bureauhaus itself is their target project, stop and ask before initializing `.bureauhaus/bureauhaus.db` there.

### Rule 3: Prefer Workspace- and Registry-Aware MCP Configuration
Configure global MCP client entries without hardcoding a tool-repo `--db` path:
- **macOS / Linux:** Invoke `bureauhaus mcp` (or `node <abs-cli-entry> mcp` when using a local build).
- **Windows:** Invoke `node.exe <abs-cli-entry> mcp` (see [Windows Setup Guide](windows-setup.md) and `scripts/install.ps1`). Windows MCP clients often fail to launch bare `.cmd` shims without a shell, so `bureauhaus config <client> --write` on Windows automatically emits `node.exe` + `packages\cli\dist\index.js`.
- **Dynamic Project Routing (`list_projects`, `register_project`, `select_project`):** Once connected over `stdio` MCP, agents discover and bind boards via MCP `roots/list` or the project management tools rather than locking global config to a single `--db` file:
  - `list_projects` — inspect all registered projects, `active_project_id`, and `session_project`.
  - `register_project` — initialize (if needed) and register `{ "repo_path": "/path/to/primary-repo", "activate": true }`.
  - `select_project` — switch the active board and bind the current MCP session by `project_id` or `repo_path`.

> [!TIP]
> Only pass `--db <path>` or `--repo <dir>` to `bureauhaus config` when intentionally pinning a dedicated single-board profile. For normal multi-repo usage, omit `--db` so one global MCP entry routes cleanly across workspaces.

---

## 2. Copyable Prompt Instructions for Setup Agents

Paste the block below into an onboarding prompt or agent setup instruction when asking an AI assistant to install or configure Bureauhaus:

```markdown
You are setting up Bureauhaus for me. Follow these rules strictly:
1. FIRST ask me which repository path is my primary project (and whether I want any additional repositories registered) before running `bureauhaus init`, `bureauhaus projects add`, or `register_project`.
2. NEVER silently run `bureauhaus init` inside the cloned `bureauhaus` tool repository unless I explicitly say I am developing Bureauhaus itself.
3. Configure my MCP client globally WITHOUT hardcoding a tool-repo `--db` path:
   - On macOS/Linux, run `bureauhaus config <antigravity|claude|codex|gemini> --write` (or with `--use-node` if running from a source checkout).
   - On Windows (PowerShell 5.1 or PowerShell 7), use `scripts\install.ps1` or `node .\packages\cli\dist\index.js config <client> --write` so the MCP entry uses `node.exe <abs-cli-entry> mcp` and writes BOM-free UTF-8 JSON.
4. Use `list_projects`, `register_project`, and `select_project` over MCP (or `bureauhaus projects add <repo> --use`) to bind my chosen primary repository.
5. Verify the Ops Board service (`bureauhaus service status`), check bearer auth (`bureauhaus token` / `~/.bureauhaus/auth-token`), and report exact verification results.
```

---

## 3. Recommended Global MCP Configuration Examples

### macOS / Linux (`bureauhaus config <client> --write`)
When `bureauhaus` is on `PATH`:
```json
{
  "mcpServers": {
    "bureauhaus": {
      "command": "bureauhaus",
      "args": ["mcp"]
    }
  }
}
```
When running from a local source build (`bureauhaus config <client> --use-node --write`):
```json
{
  "mcpServers": {
    "bureauhaus": {
      "command": "node",
      "args": ["/abs/path/to/bureauhaus/packages/cli/dist/index.js", "mcp"]
    }
  }
}
```

### Windows (`node.exe <abs-cli-entry> mcp`)
Generated automatically by `scripts\install.ps1` or `node .\packages\cli\dist\index.js config <client> --write`:
```json
{
  "mcpServers": {
    "bureauhaus": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\tools\\bureauhaus\\packages\\cli\\dist\\index.js", "mcp"]
    }
  }
}
```

### Binding Your Primary Repo via MCP Tools
If a fresh session starts without a bound workspace or points at the wrong repo, resolve it via MCP rather than editing global config:
1. Call `list_projects` with `{}` to see registered repositories and the active session binding.
2. If the user's chosen primary repository is missing, call `register_project` with `{ "repo_path": "/abs/path/to/primary-repo", "activate": true }`.
3. If it is already registered, call `select_project` with `{ "repo_path": "/abs/path/to/primary-repo" }` (or `project_id`).

---

## 4. Verification & Auth Token Reference (`bureauhaus token`)

### Local Bearer Token (`~/.bureauhaus/auth-token`)
- The local server persists a single user-level bearer token at `~/.bureauhaus/auth-token` (`0o600`, overridable with `--token` or `BUREAUHAUS_TOKEN`).
- `bureauhaus init` and `bureauhaus serve` reuse this token across restarts and project switches, and the same-origin localhost UI automatically resyncs on `401`.
- Print the active local bearer token for manual API/UI troubleshooting with:

```bash
bureauhaus token
```

### macOS / Linux Verification
```bash
# 1. Confirm the active project is the user's primary repo (not the tool checkout)
bureauhaus projects list

# 2. Verify background service and /api/health
bureauhaus service status

# 3. Inspect the local auth token if authenticating an API client or browser session
bureauhaus token
```

### Windows Verification (PowerShell 5.1 & PowerShell 7)

Run the automated installer if not already configured (prompts for `-RepoPath` when omitted):
```powershell
# Windows PowerShell 5.1 (powershell.exe)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client all -InstallService

# PowerShell 7+ (pwsh.exe)
pwsh -NoProfile -File .\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client all -InstallService
```

Verify the registered primary project, Windows Task Scheduler service (`BureauhausServer`), and local bearer token in either **PowerShell 5.1** or **PowerShell 7**:
```powershell
# 1. Confirm primary project registration and active (*) marker
node .\packages\cli\dist\index.js projects list

# 2. Verify Task Scheduler service and http://127.0.0.1:8767/api/health
node .\packages\cli\dist\index.js service status

# 3. Print ~/.bureauhaus/auth-token (Windows: %USERPROFILE%\.bureauhaus\auth-token)
node .\packages\cli\dist\index.js token
```

> [!NOTE]
> See [06-zero-touch-setup.md](06-zero-touch-setup.md) for the full multi-project and two-way feedback loop guide, and [windows-setup.md](windows-setup.md) for PowerShell 5.1 UTF-8 BOM safety and Task Scheduler details.
