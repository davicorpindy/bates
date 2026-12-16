# Windows Setup Guide (PowerShell 5.1 & PowerShell 7)

This guide covers setting up Bates on Windows using either **Windows PowerShell 5.1** (`powershell.exe`) or **PowerShell 7+** (`pwsh.exe`), writing BOM-free JSON MCP configs, and installing the native Task Scheduler background service.

---

## 1. Prerequisites

- **Node.js 24+** (Node 26 recommended) with `node.exe` and `npm` in `PATH`
- **Git** for receipt verification and worktree tracking
- **PowerShell 5.1** (`powershell.exe`, built into Windows 10/11) or **PowerShell 7+** (`pwsh.exe`)

If script execution is restricted in your current user profile, allow local/signed scripts once or pass `-ExecutionPolicy Bypass` per invocation:

```powershell
# Option A: Allow locally authored scripts for the current user
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned

# Option B: One-shot bypass without changing system policy
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

---

## 2. Automated Setup with `scripts/install.ps1`

`scripts\install.ps1` is written for full compatibility with both **Windows PowerShell 5.1** and **PowerShell 7**.

### Interactive Run (Prompts for Primary Repository)

If you omit `-RepoPath`, the script asks which repository should be registered as your primary Bates project (pressing Enter selects the current Bates repository):

```powershell
# Windows PowerShell 5.1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1

# PowerShell 7+
pwsh -NoProfile -File .\scripts\install.ps1
```

### Non-Interactive / Parameterized Run

```powershell
# Configure Antigravity + Claude + Codex + Gemini for a specific repo and install the background service
.\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client all -InstallService

# Configure only Claude Code and skip npm install/build (uses existing packages\cli\dist\index.js)
.\scripts\install.ps1 -RepoPath C:\Projects\my-app -Client claude -SkipBuild
```

| Parameter | Values | Description |
| --- | --- | --- |
| `-RepoPath` | Directory path | Primary repository to initialize/register (`--use`). Prompts interactively if omitted. |
| `-Client` | `antigravity`, `claude`, `codex`, `gemini`, `all`, `none` | Target MCP client config(s) to update (default: `all`). |
| `-InstallService` | Switch | Installs and starts the `BatesServer` Windows Task Scheduler background task. |
| `-SkipBuild` | Switch | Skips `npm install` and `npm run build`, validating existing `packages\cli\dist\index.js`. |

### How MCP Clients Are Configured

Each MCP client is configured to launch `node.exe` directly with `packages\cli\dist\index.js`:

- **Antigravity:** `%USERPROFILE%\.gemini\config\mcp_config.json` (`mcpServers.bates`)
- **Claude Code:** `%USERPROFILE%\.claude.json` (`mcpServers.bates`)
- **Gemini CLI:** `%USERPROFILE%\.gemini\settings.json` (`mcpServers.bates`)
- **Codex:** `%USERPROFILE%\.codex\config.toml` (`[mcp_servers.bates]`)

> [!IMPORTANT]
> **UTF-8 without BOM for JSON configs:** In Windows PowerShell 5.1, `Set-Content -Encoding UTF8` and `Out-File -Encoding utf8` write a UTF-8 Byte Order Mark (`EF BB BF`) that breaks strict JSON parsers used by Node.js and MCP clients. `scripts\install.ps1` always writes JSON files using `[System.IO.File]::WriteAllText($Path, $Content, (New-Object System.Text.UTF8Encoding($false)))` (and strips any pre-existing BOM when merging). If you ever hand-edit JSON from PowerShell 5.1, avoid `Set-Content -Encoding UTF8`.

---

## 3. Native Windows Background Service (`bates service`)

To keep the Bates Ops Board UI (`http://127.0.0.1:8767/`) running across reboots without keeping a terminal window open, use `bates service`:

```powershell
# Install and immediately start the background service
node .\packages\cli\dist\index.js service install

# Inspect service installation, Task Scheduler state, and /api/health
node .\packages\cli\dist\index.js service status
node .\packages\cli\dist\index.js service status --json

# Stop and remove the scheduled task and service files
node .\packages\cli\dist\index.js service uninstall
```

### Previewing Without Modifying Disk (`--dry-run`)

```powershell
node .\packages\cli\dist\index.js service install --dry-run
node .\packages\cli\dist\index.js service uninstall --dry-run
```

### Generated Windows Service Artifacts

| Artifact | Path | Purpose |
| --- | --- | --- |
| Task Scheduler XML | `%USERPROFILE%\.bates\service\bates-task.xml` | Logon-triggered Task Scheduler definition (`BatesServer`) with `ExecutionTimeLimit=PT0S` and failure restarts |
| Hidden VBScript Launcher | `%USERPROFILE%\.bates\service\bates-launch.vbs` | Runs `node.exe ... serve` via `wscript.exe //B //Nologo` (`WshShell.Run(..., 0, True)`) with **no flashing console window** |
| Stdout Log | `%USERPROFILE%\.bates\logs\bates.log` | Background server standard output |
| Stderr Log | `%USERPROFILE%\.bates\logs\bates.err.log` | Background server standard error |

Under the hood, `bates service` invokes `schtasks.exe`:

- `install`: `schtasks.exe /Create /TN BatesServer /XML <xml> /F` followed by `schtasks.exe /Run /TN BatesServer`
- `status`: `schtasks.exe /Query /TN BatesServer /FO LIST` + live probe of `http://127.0.0.1:8767/api/health`
- `uninstall`: `schtasks.exe /End /TN BatesServer` and `schtasks.exe /Delete /TN BatesServer /F`, then deletes the `.xml` and `.vbs` files

---

## 4. Verifying Your Setup

1. Check service status:
   ```powershell
   node .\packages\cli\dist\index.js service status
   ```
2. Open `http://127.0.0.1:8767/` in your browser to view the Ops Board.
3. Add or switch projects at any time:
   ```powershell
   node .\packages\cli\dist\index.js projects add C:\Projects\another-repo --use
   ```
