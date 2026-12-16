import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Check,
  Copy,
  FolderGit2,
  MessageSquare,
  Server,
  Terminal,
  X,
} from 'lucide-react';
import { isLoopbackApiOrigin } from '../hooks/useAuthRecovery.js';

export const SETUP_CLIENTS = ['antigravity', 'claude', 'codex', 'gemini'] as const;

export type SetupGuideClient = (typeof SETUP_CLIENTS)[number];

export interface SetupClientMeta {
  id: SetupGuideClient;
  label: string;
  configPath: string;
  formatLabel: string;
}

export const SETUP_CLIENT_META: Record<SetupGuideClient, SetupClientMeta> = {
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity',
    configPath: '~/.gemini/config/mcp_config.json',
    formatLabel: 'JSON',
  },
  claude: {
    id: 'claude',
    label: 'Claude Code',
    configPath: '~/.claude.json',
    formatLabel: 'JSON',
  },
  codex: {
    id: 'codex',
    label: 'Codex',
    configPath: '~/.codex/config.toml',
    formatLabel: 'TOML',
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini CLI',
    configPath: '~/.gemini/settings.json',
    formatLabel: 'JSON',
  },
};

export const STABLE_ROLE_NAMES = [
  'core-engineer',
  'ui-engineer',
  'qa-verifier',
  'iso-artist',
  'release-engineer',
] as const;

const DEFAULT_SERVER_URL = 'http://127.0.0.1:8767/';
const DEFAULT_PROJECT_PLACEHOLDER = '/path/to/repo';

export interface SetupCommandOptions {
  serverUrl?: string | undefined;
  activeProjectPath?: string | null | undefined;
  cliEntryHint?: string | undefined;
}

export interface SetupCommandsResult {
  client: SetupGuideClient;
  clientLabel: string;
  configPath: string;
  formatLabel: string;
  serverUrl: string;
  serverOrigin: string;
  isNonLoopbackServer: boolean;
  cliBin: string;
  mcpConfigCommand: string;
  remoteMcpConfigCommand: string;
  serviceInstallCommand: string;
  serviceStatusCommand: string;
  serviceCombinedCommand: string;
  addProjectCommand: string;
  tokenCommand: string;
  windowsInstallCommand: string;
  updateCommand: string;
}

export interface SetupGuideModalProps {
  onClose: () => void;
  serverUrl?: string | undefined;
  activeProjectPath?: string | null | undefined;
  cliEntryHint?: string | undefined;
  initialClient?: SetupGuideClient | undefined;
  isHosted?: boolean | undefined;
}

function normalizeCliHint(hint: string | undefined): string {
  const trimmed = hint?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : 'bates';
}

function normalizeServerUrl(url: string | undefined): string {
  const trimmed = url?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : DEFAULT_SERVER_URL;
}

function normalizeServerOrigin(serverUrl: string): string {
  try {
    return new URL(serverUrl).origin;
  } catch {
    return serverUrl.replace(/\/+$/, '');
  }
}

/**
 * Builds deterministic CLI setup commands for the selected MCP client harness.
 */
export function buildSetupCommands(
  client: SetupGuideClient,
  options: SetupCommandOptions = {},
): SetupCommandsResult {
  const meta = SETUP_CLIENT_META[client];
  const rawHint = options.cliEntryHint?.trim() ?? '';
  const cliBin = normalizeCliHint(options.cliEntryHint);
  const remoteCliBin = rawHint.length > 0 ? cliBin : 'b8s';
  const serverUrl = normalizeServerUrl(options.serverUrl);
  const serverOrigin = normalizeServerOrigin(serverUrl);
  const isNonLoopbackServer = !isLoopbackApiOrigin(serverUrl);
  const serviceInstallCommand = `${cliBin} service install`;
  const serviceStatusCommand = `${cliBin} service status`;

  return {
    client: meta.id,
    clientLabel: meta.label,
    configPath: meta.configPath,
    formatLabel: meta.formatLabel,
    serverUrl,
    serverOrigin,
    isNonLoopbackServer,
    cliBin,
    mcpConfigCommand: `${cliBin} config ${meta.id} --write`,
    remoteMcpConfigCommand: `${remoteCliBin} config ${meta.id} --server-url ${serverOrigin}/mcp --token <your-token> --write`,
    serviceInstallCommand,
    serviceStatusCommand,
    serviceCombinedCommand: `${serviceInstallCommand}\n${serviceStatusCommand}`,
    addProjectCommand: `${cliBin} projects add ${DEFAULT_PROJECT_PLACEHOLDER} --use`,
    tokenCommand: `${cliBin} token`,
    windowsInstallCommand: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\\scripts\\install.ps1 -RepoPath C:\\Projects\\my-app -Client ${meta.id} -InstallService`,
    updateCommand: `${cliBin} update`,
  };
}

interface CommandBlockProps {
  id: string;
  title: string;
  subtitle: string;
  command: string;
  copiedId: string | null;
  onCopy: (id: string, text: string) => void;
  badge?: string | undefined;
}

function CommandBlock({
  id,
  title,
  subtitle,
  command,
  copiedId,
  onCopy,
  badge,
}: CommandBlockProps) {
  const isCopied = copiedId === id;

  return (
    <section className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              className="text-xs font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              {title}
            </h3>
            {badge ? (
              <span
                className="shrink-0 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-xs text-[var(--bh-text-secondary)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {badge}
              </span>
            ) : null}
          </div>
          <p className="text-xs leading-relaxed text-[var(--bh-text-secondary)]">
            {subtitle}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onCopy(id, command)}
          aria-label={`Copy ${title}`}
          className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          {isCopied ? (
            <>
              <Check
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-[var(--bh-dept-core)]"
              />
              Copied
            </>
          ) : (
            <>
              <Copy aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Copy
            </>
          )}
        </button>
      </div>

      <pre
        className="overflow-x-auto rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs leading-relaxed text-[var(--bh-text-primary)]"
        style={{ fontFamily: 'var(--bh-font-mono)' }}
      >
        <code>{command}</code>
      </pre>
    </section>
  );
}

/**
 * Accessible zero-touch setup & workflow reference modal for the Ops Board navbar.
 */
export function SetupGuideModal({
  onClose,
  serverUrl,
  activeProjectPath,
  cliEntryHint,
  initialClient = 'antigravity',
  isHosted = false,
}: SetupGuideModalProps) {
  const [selectedClient, setSelectedClient] = useState<SetupGuideClient>(initialClient);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback((id: string, text: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedId(id);
        if (typeof window !== 'undefined') {
          if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
          }
          copyTimerRef.current = window.setTimeout(() => {
            setCopiedId(null);
            copyTimerRef.current = null;
          }, 1800);
        }
      },
      () => undefined,
    );
  }, []);

  const commands = useMemo(
    () =>
      buildSetupCommands(selectedClient, {
        serverUrl,
        activeProjectPath,
        cliEntryHint,
      }),
    [selectedClient, serverUrl, activeProjectPath, cliEntryHint],
  );

  const normalizedActivePath = activeProjectPath?.trim() ?? '';
  const isRemoteOrHosted = isHosted || commands.isNonLoopbackServer;

  const remoteAgentBlock = (
    <CommandBlock
      id="remote-mcp-config"
      title={`Docker / Remote Agent (Streamable HTTP — ${commands.clientLabel})`}
      subtitle="Connect remote harnesses (antigravity, claude, codex, gemini) directly to this server's /mcp Streamable HTTP endpoint."
      command={commands.remoteMcpConfigCommand}
      badge={isRemoteOrHosted ? 'Streamable HTTP · Hosted' : 'Streamable HTTP'}
      copiedId={copiedId}
      onCopy={handleCopy}
    />
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Bates Zero-Touch Setup Guide"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-xs"
      style={{ backgroundColor: 'var(--bh-scrim)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl">
        <header className="flex items-start justify-between gap-4 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-5 py-4">
          <div className="min-w-0 space-y-1.5">
            <div
              className="flex flex-wrap items-center gap-2 text-xs"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              <span
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-dept-core)] px-2 py-0.5 font-medium text-[var(--bh-dept-core)]"
                style={{
                  backgroundColor:
                    'color-mix(in srgb, var(--bh-dept-core) 14%, var(--bh-bg-surface))',
                }}
              >
                <Terminal aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                ZERO-TOUCH SETUP
              </span>
              <span className="shrink-0 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[var(--bh-text-secondary)]">
                {commands.serverUrl}
              </span>
              {normalizedActivePath.length > 0 ? (
                <span
                  className="max-w-xs truncate rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[var(--bh-text-muted)]"
                  title={normalizedActivePath}
                >
                  {normalizedActivePath}
                </span>
              ) : null}
            </div>

            <h2
              className="text-base font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              Harness MCP, Background Service & Feedback Loop
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close setup guide modal"
            className="bh-touch-target inline-flex shrink-0 items-center justify-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          <div
            className="rounded border px-3.5 py-2.5 text-xs leading-relaxed text-[var(--bh-text-secondary)]"
            style={{
              borderColor:
                'color-mix(in srgb, var(--bh-priority-p1) 45%, var(--bh-border-hairline))',
              backgroundColor: 'var(--bh-priority-p1-bg)',
            }}
          >
            <span className="font-semibold text-[var(--bh-text-primary)]">
              Primary Project Onboarding:
            </span>{' '}
            Always ask which repository is your primary project before running{' '}
            <code className="text-[var(--bh-text-primary)]">bates init</code> or{' '}
            <code className="text-[var(--bh-text-primary)]">register_project</code> — never
            silently initialize the cloned{' '}
            <code className="text-[var(--bh-text-primary)]">bates</code> tool repo unless you
            are developing Bates itself. Keep global MCP entries workspace/registry-aware (no
            hardcoded <code className="text-[var(--bh-text-primary)]">--db</code> path) and bind
            boards via <code className="text-[var(--bh-text-primary)]">list_projects</code>,{' '}
            <code className="text-[var(--bh-text-primary)]">register_project</code>, and{' '}
            <code className="text-[var(--bh-text-primary)]">select_project</code>.
          </div>

          <div
            className="rounded border px-3.5 py-2.5 text-xs leading-relaxed text-[var(--bh-text-secondary)]"
            style={{
              borderColor:
                'color-mix(in srgb, var(--bh-dept-core) 45%, var(--bh-border-hairline))',
              backgroundColor:
                'color-mix(in srgb, var(--bh-dept-core) 10%, var(--bh-bg-surface))',
            }}
          >
            <span className="font-semibold text-[var(--bh-text-primary)]">
              Never start MCP manually:
            </span>{' '}
            agent harnesses spawn <code className="text-[var(--bh-text-primary)]">stdio</code>{' '}
            MCP on demand (<code className="text-[var(--bh-text-primary)]">bates mcp</code>,
            or <code className="text-[var(--bh-text-primary)]">node.exe &lt;abs-cli-entry&gt; mcp</code>{' '}
            on Windows) and automatically keep the detached{' '}
            <code className="text-[var(--bh-text-primary)]">{commands.serverUrl}</code> Ops
            Board alive unless <code className="text-[var(--bh-text-primary)]">--no-ui</code> or{' '}
            <code className="text-[var(--bh-text-primary)]">BATES_NO_AUTO_UI=1</code> is
            set.
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className="text-xs font-medium uppercase tracking-wider text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                Select Agent Harness
              </span>
              <span
                className="text-xs text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                Merges non-destructively into {commands.configPath}
              </span>
            </div>

            <div
              role="tablist"
              aria-label="MCP Client Harnesses"
              className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
            >
              {SETUP_CLIENTS.map((clientId) => {
                const meta = SETUP_CLIENT_META[clientId];
                const active = selectedClient === clientId;
                return (
                  <button
                    key={clientId}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSelectedClient(clientId)}
                    className={`bh-touch-target rounded border px-2.5 py-2 text-left text-xs transition-colors ${
                      active
                        ? 'border-[var(--bh-dept-core)] font-semibold text-[var(--bh-text-primary)]'
                        : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                    }`}
                    style={{
                      fontFamily: 'var(--bh-font-mono)',
                      ...(active
                        ? {
                            backgroundColor:
                              'color-mix(in srgb, var(--bh-dept-core) 14%, var(--bh-bg-surface))',
                          }
                        : {}),
                    }}
                  >
                    <div className="truncate">{meta.label}</div>
                    <div className="truncate text-xs text-[var(--bh-text-muted)]">
                      {meta.formatLabel}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3">
            {isRemoteOrHosted ? remoteAgentBlock : null}

            <CommandBlock
              id="mcp-config"
              title={`1. Workspace-Aware Harness MCP (${commands.clientLabel})`}
              subtitle={`Merges a workspace-aware stdio entry into ${commands.configPath} (bates mcp, or node.exe <abs-cli-entry> mcp on Windows) without hardcoding --db.`}
              command={commands.mcpConfigCommand}
              badge={commands.configPath}
              copiedId={copiedId}
              onCopy={handleCopy}
            />

            {!isRemoteOrHosted ? remoteAgentBlock : null}

            <CommandBlock
              id="service-install"
              title="2. Persistent OS Login Service"
              subtitle="Optional: keep the Ops Board running across reboots via launchd (macOS), systemd --user (Linux), or Task Scheduler (Windows)."
              command={commands.serviceCombinedCommand}
              badge="launchd / systemd / schtasks"
              copiedId={copiedId}
              onCopy={handleCopy}
            />

            <CommandBlock
              id="projects-add"
              title="3. Register Your Primary or Additional Project"
              subtitle="Initialize and activate your chosen repository in ~/.bates/projects.json (or call MCP register_project / select_project)."
              command={commands.addProjectCommand}
              badge="multi-repo"
              copiedId={copiedId}
              onCopy={handleCopy}
            />

            <CommandBlock
              id="windows-ps"
              title="4. Windows PowerShell 5.1 & 7 Bootstrap"
              subtitle="Prompts for primary -RepoPath if omitted, emits BOM-free UTF-8 configs pointing to node.exe, and works in PowerShell 5.1 (powershell.exe) or PowerShell 7 (pwsh)."
              command={commands.windowsInstallCommand}
              badge="PowerShell 5.1 / 7"
              copiedId={copiedId}
              onCopy={handleCopy}
            />

            <CommandBlock
              id="auth-token"
              title="5. Local Bearer Token (~/.bates/auth-token)"
              subtitle="Single user-level token shared across restarts and project switches (localhost UI auto-resyncs on 401)."
              command={commands.tokenCommand}
              badge="0o600 token"
              copiedId={copiedId}
              onCopy={handleCopy}
            />

            <CommandBlock
              id="self-update"
              title="6. Update Bates"
              subtitle="Check and install the latest CLI and Ops Board UI release."
              command={commands.updateCommand}
              badge="CLI + UI"
              copiedId={copiedId}
              onCopy={handleCopy}
            />
          </div>

          <section className="space-y-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3.5">
            <div className="flex items-center gap-2">
              <MessageSquare
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-[var(--bh-dept-core)]"
              />
              <h3
                className="text-xs font-semibold text-[var(--bh-text-primary)]"
                style={{ fontFamily: 'var(--bh-font-display)' }}
              >
                Two-Way Feedback Loop & Role Hygiene
              </h3>
            </div>

            <p className="text-xs leading-relaxed text-[var(--bh-text-secondary)]">
              Card edits and Markdown comments stay in sync with agents. Clicking{' '}
              <span className="font-medium text-[var(--bh-text-primary)]">
                Send Back with Feedback
              </span>{' '}
              moves a card back to <code className="text-[var(--bh-text-primary)]">Ready</code>,
              delivers unread notes on the worker&apos;s next MCP{' '}
              <code className="text-[var(--bh-text-primary)]">heartbeat</code> /{' '}
              <code className="text-[var(--bh-text-primary)]">post_progress</code> inbox, and
              blocks completion until acknowledged.
            </p>

            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span
                className="inline-flex items-center gap-1 text-xs text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <Server aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                Stable role IDs:
              </span>
              {STABLE_ROLE_NAMES.map((role) => (
                <span
                  key={role}
                  className="shrink-0 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-xs text-[var(--bh-text-secondary)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  {role}
                </span>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-[var(--bh-text-muted)]">
              <span className="inline-flex items-center gap-1">
                <FolderGit2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                Pair stable roles with fresh cheap flash workers per task.
              </span>
              <span className="inline-flex items-center gap-1">
                <ArrowUpCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                Run Release Train Preview Dry-Run before tagging.
              </span>
            </div>
          </section>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-5 py-3">
          <span
            className="text-xs text-[var(--bh-text-muted)]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            Docs: docs/setup-agents.md · docs/zero-touch-setup.md · Press Esc to close
          </span>
          <button
            type="button"
            onClick={onClose}
            className="bh-touch-target shrink-0 whitespace-nowrap rounded border px-3.5 py-1.5 text-xs font-semibold transition-opacity hover:opacity-90"
            style={{
              borderColor: 'var(--bh-state-doing)',
              backgroundColor: 'var(--bh-state-doing)',
              color: 'var(--bh-on-accent)',
            }}
          >
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
