import { type FormEvent, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { fetchLocalAuthToken } from '../api/client.js';
import { isLoopbackApiOrigin } from '../hooks/useAuthRecovery.js';

export const AUTH_TOKEN_CLI_COMMAND = 'bureauhaus token';

export interface AuthModalProps {
  initialToken: string;
  initialBaseUrl: string;
  notice: string | null;
  onClose: () => void;
  onSave: (token: string, baseUrl: string) => void;
  onResyncLocalToken?: (() => Promise<string | null>) | undefined;
  resyncing?: boolean | undefined;
  isLoopback?: boolean | undefined;
}

export function AuthModal({
  initialToken,
  initialBaseUrl,
  notice,
  onClose,
  onSave,
  onResyncLocalToken,
  resyncing = false,
  isLoopback,
}: AuthModalProps) {
  const [token, setToken] = useState(initialToken);
  const [baseUrl, setBaseUrl] = useState(initialBaseUrl);
  const [showToken, setShowToken] = useState(false);
  const [localResyncing, setLocalResyncing] = useState(false);
  const [resyncFeedback, setResyncFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [copiedCli, setCopiedCli] = useState(false);

  const effectiveResyncing = resyncing || localResyncing;
  const loopbackEligible = isLoopback ?? isLoopbackApiOrigin(baseUrl);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    onSave(token.trim(), baseUrl.trim());
  };

  const handleClearToken = () => {
    setToken('');
    setResyncFeedback(null);
  };

  const handleResync = async () => {
    if (!loopbackEligible || effectiveResyncing) {
      return;
    }
    setLocalResyncing(true);
    setResyncFeedback(null);
    try {
      const synced = onResyncLocalToken
        ? await onResyncLocalToken()
        : await fetchLocalAuthToken(baseUrl);
      if (synced && synced.trim().length > 0) {
        setToken(synced.trim());
        setResyncFeedback({
          kind: 'success',
          text: 'Local bearer token synced from loopback server. Click Save & Reconnect to apply.',
        });
      } else {
        setResyncFeedback({
          kind: 'error',
          text: 'Could not auto-sync local token. Run "bureauhaus token" in your terminal and paste it above.',
        });
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Auto-sync failed';
      setResyncFeedback({
        kind: 'error',
        text: `${detail}. Run "bureauhaus token" in your terminal and paste it above.`,
      });
    } finally {
      setLocalResyncing(false);
    }
  };

  const handleCopyCli = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(AUTH_TOKEN_CLI_COMMAND).then(
        () => {
          setCopiedCli(true);
          window.setTimeout(() => setCopiedCli(false), 1800);
        },
        () => undefined,
      );
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Server Authentication Settings"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--bh-dept-qa)]" />
            <h2
              className="text-sm font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              Local Server Auth & Endpoint
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close auth modal"
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-4 text-xs">
          {notice && (
            <div
              role="status"
              className="rounded border border-[rgba(224,166,62,0.45)] bg-[rgba(224,166,62,0.12)] px-3 py-2 text-[#e0a63e]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              {notice}
            </div>
          )}

          {resyncFeedback && (
            <div
              role={resyncFeedback.kind === 'error' ? 'alert' : 'status'}
              className={
                resyncFeedback.kind === 'success'
                  ? 'rounded border border-[rgba(43,179,163,0.45)] bg-[rgba(43,179,163,0.12)] px-3 py-2 text-[#2bb3a3]'
                  : 'rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.14)] px-3 py-2 text-[#e07a63]'
              }
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              {resyncFeedback.text}
            </div>
          )}

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label
                htmlFor="bh-auth-token-input"
                className="text-[11px] font-medium text-[var(--bh-text-secondary)]"
              >
                Bearer Token (mutating /api/* routes)
              </label>
              <button
                type="button"
                onClick={handleClearToken}
                disabled={token.length === 0}
                aria-label="Clear bearer token"
                className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] transition-colors hover:text-[var(--bh-text-primary)] disabled:opacity-40"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <Trash2 className="h-2.5 w-2.5" />
                Clear
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                id="bh-auth-token-input"
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste local server bearer token"
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              />
              <button
                type="button"
                onClick={() => setShowToken((prev) => !prev)}
                aria-label={showToken ? 'Hide bearer token' : 'Show bearer token'}
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-2 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
              >
                {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
              API Base URL (blank = same-origin /api)
            </span>
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://127.0.0.1:4242"
              className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            />
          </label>

          {loopbackEligible && (
            <div className="flex items-center justify-between gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-3 py-2">
              <div className="space-y-0.5">
                <div className="text-[11px] font-medium text-[var(--bh-text-primary)]">
                  Loopback Auto-Sync
                </div>
                <div className="text-[10px] text-[var(--bh-text-muted)]">
                  Fetch current token from <code className="text-[var(--bh-text-secondary)]">~/.bureauhaus/auth-token</code>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleResync()}
                disabled={effectiveResyncing}
                className="inline-flex shrink-0 items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.14)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[rgba(43,179,163,0.24)] disabled:opacity-50"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <RefreshCw
                  className={`h-3 w-3 ${effectiveResyncing ? 'animate-spin' : ''}`}
                />
                {effectiveResyncing ? 'Syncing...' : 'Re-sync Local Token'}
              </button>
            </div>
          )}

          <div className="space-y-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
              <Terminal className="h-3 w-3 text-[var(--bh-dept-qa)]" />
              <span>CLI Recovery Command</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <code
                className="truncate text-[11px] text-[var(--bh-text-primary)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {AUTH_TOKEN_CLI_COMMAND}
              </code>
              <button
                type="button"
                onClick={handleCopyCli}
                aria-label="Copy bureauhaus token command"
                className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-[10px] text-[var(--bh-text-secondary)] transition-colors hover:text-[var(--bh-text-primary)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {copiedCli ? (
                  <>
                    <Check className="h-3 w-3 text-[#2bb3a3]" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-1.5 text-xs text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] px-3.5 py-1.5 text-xs font-medium text-[var(--bh-text-primary)] hover:bg-[rgba(43,179,163,0.26)]"
          >
            Save & Reconnect
          </button>
        </div>
      </form>
    </div>
  );
}
