# 06 — Zero-Touch Setup, Multi-Project Switching & Feedback Loop

Bureauhaus is designed to stay out of your way: agent harnesses launch `stdio` MCP on demand, the local Ops Board UI spins up automatically when needed, an optional OS service keeps the board alive across reboots, and human feedback flows straight back into active agent sessions.

---

## 1. How Harness-Managed MCP Works (Never Start MCP Manually)

You do **not** need to keep a terminal open running `bureauhaus mcp` or `bureauhaus serve`.

When an agent harness (Antigravity, Claude Code, Codex, or Gemini CLI) starts a session, it spawns `bureauhaus mcp` over `stdio` on demand:

1. **On-Demand `stdio` MCP:** The harness communicates directly with `bureauhaus mcp` over standard I/O against your active project's SQLite WAL database (`.bureauhaus/bureauhaus.db`). Concurrent agent sessions share the database safely via SQLite WAL + `BEGIN IMMEDIATE` CAS leases.
2. **Automatic Detached UI Server (`http://127.0.0.1:8767/`):** When `bureauhaus mcp` starts, it checks whether the local HTTP/SSE Ops Board server is already reachable on `http://127.0.0.1:8767/`. If not, it automatically spawns a detached background `bureauhaus serve` instance so the Ops Board UI is always ready in your browser.
3. **Opting Out (Headless / CI / Tests):** Pass `--no-ui` to `bureauhaus mcp` or set `BUREAUHAUS_NO_AUTO_UI=1` in the environment to disable automatic UI spawning.

```bash
# Headless stdio MCP without auto-starting the background UI server
bureauhaus mcp --no-ui

# Equivalent environment variable opt-out
BUREAUHAUS_NO_AUTO_UI=1 bureauhaus mcp
```

---

## 2. One-Command Client Config (`--write`)

Configure any supported agent harness with a single command. Using `--write` non-destructively merges the `bureauhaus` MCP entry into your existing client configuration file without clobbering other MCP servers or settings:

```bash
# Antigravity  -> ~/.gemini/config/mcp_config.json
bureauhaus config antigravity --write

# Claude Code  -> ~/.claude.json
bureauhaus config claude --write

# Codex        -> ~/.codex/config.toml
bureauhaus config codex --write

# Gemini CLI   -> ~/.gemini/settings.json
bureauhaus config gemini --write
```

| Client | Target Config File | Format |
| --- | --- | --- |
| `antigravity` | `~/.gemini/config/mcp_config.json` | JSON (`mcpServers.bureauhaus`) |
| `claude` | `~/.claude.json` | JSON (`mcpServers.bureauhaus`) |
| `codex` | `~/.codex/config.toml` | TOML (`[mcp_servers.bureauhaus]`) |
| `gemini` | `~/.gemini/settings.json` | JSON (`mcpServers.bureauhaus`) |

> [!TIP]
> Omit `--write` at any time (for example, `bureauhaus config claude`) to preview the exact generated snippet on stdout before modifying any file.

---

## 3. Always-On Background Service Across Reboots

If you want `http://127.0.0.1:8767/` available immediately after logging in—even before opening an agent harness—install Bureauhaus as a user-level OS service:

```bash
# Install and start the background service (launchd on macOS, systemd --user on Linux)
bureauhaus service install

# Check service status, PID, and listening URL
bureauhaus service status

# Stop and remove the background service
bureauhaus service uninstall
```

- **macOS (`launchd`):** Installs a per-user `LaunchAgent` plist so `bureauhaus serve` starts on login and restarts cleanly if interrupted.
- **Linux (`systemd --user`):** Installs and enables a `--user` unit managed by `systemctl --user`.

---

## 4. Multi-Project Switching

One Bureauhaus UI server at `http://127.0.0.1:8767/` can manage boards across multiple repositories via the global project registry:

```bash
# Register a repository (initializes .bureauhaus/bureauhaus.db if missing) and activate it
bureauhaus projects add /path/to/repo --name "My Project" --use

# List all registered projects (* marks the active project)
bureauhaus projects list

# Switch the active project from the CLI
bureauhaus projects use <id>
```

You can also switch boards or register another repository directly in the Ops Board UI using the **Project Switcher** dropdown and **Add Project** button in the top navbar.

---

## 5. Using the Kanban + Two-Way Feedback Loop

### Rich Markdown Cards & OCC Conflict Safety

- Card descriptions and comments support Markdown with **Write** and **Preview** tabs inside the card modal.
- Edits use Optimistic Concurrency Control (`expected_version` / HTTP `412` conflict detection) so concurrent updates from you and an agent never silently overwrite each other.

### Sending Feedback to Active or Review Cards

1. Open any card on the Ops Board.
2. Edit its title/description/metadata or write a Markdown comment and click **Send Back with Feedback** (available on `Review` and `Blocked` cards, returning the card to `Ready` with `needs_agent_sync` flagged).
3. **In-flight workers:** If a worker currently holds a lease on the card, the next MCP `heartbeat` or `post_progress` call returns an `inbox` object containing `card_edited_since_claim`, `updated_title`, `updated_description`, and `unread_human_comments`.
4. **Fail-closed acknowledgement guard:** Attempting to call `request_review` or `complete_task` before acknowledging operator feedback is rejected with `CARD_UPDATED_ACK_REQUIRED` (`412`) until the worker passes `last_seen_seq: inbox.latest_feedback_seq` and `ack_card_version: inbox.card_version`.
5. **Prioritized pickup:** Cards sent back with feedback are surfaced in `next_task.pending_feedback_cards` and `board_snapshot.pending_feedback_cards` and boosted to the front of `next_task` for immediate pickup.

### Recommended Worker Hygiene: Stable Roles + Fresh Cheap Workers

Use **stable role `agent_id`s** on MCP calls so board metrics, leases, and Pixel Studio desks stay clean and recognizable:

- `core-engineer` — core schemas, store, export, policy, release, MCP, server, CLI
- `ui-engineer` — Ops Board, Decisions, Release Train, and web components
- `qa-verifier` — end-to-end verification, contract tests, and receipt checks
- `iso-artist` — pixel art assets, isometric studio sprites, and palettes
- `release-engineer` — changelog synthesis, SemVer proposals, and release gating

Pair each stable role `agent_id` with a **fresh, cheap `flash` worker** (`session_id` unique per task run) instead of keeping long-lived, context-bloated agent sessions around. Reserve `pro`/Neon models for visual/3D design or core architecture reviews.

---

## 6. Shipping Real Releases & Keeping Users Updated

### Pre-Ship Dry-Run Checklist (Release Train)

In the **Release Train** view, select a planned release and run **Preview Dry-Run** to verify the workspace is clean and review every opt-in release action before executing:

1. **Update `CHANGELOG.md`** — prepend receipt-grounded release notes for the target version.
2. **Bump `package.json` version** — set the release version cleanly across manifests.
3. **Commit & create annotated Git tag** — create an annotated `vX.Y.Z` tag on the release commit.
4. **Publish GitHub Release (`gh release create`)** — push/create the GitHub Release entry for the tag.

### Keeping Users Updated

Bureauhaus checks for new releases and surfaces a compact update pill in the Ops Board navbar (and an inline `Reload UI` prompt if the running server version advances underneath an open browser tab). Upgrade at any time with:

```bash
# Check and install the latest Bureauhaus release
bureauhaus update

# Or check for updates without installing
bureauhaus update --check
```
