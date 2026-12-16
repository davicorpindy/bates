import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Bot,
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';

export const UPDATE_CLI_COMMAND = 'b8s update';

export interface UpdateBannerInfo {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string | null;
}

export interface UpdateBannerProps {
  serverVersion?: string | null | undefined;
  updateInfo?: UpdateBannerInfo | null | undefined;
  versionMismatchDetected?: boolean | undefined;
  restarting?: boolean | undefined;
  autoReloadScheduled?: boolean | undefined;
  onReload?: (() => void) | undefined;
  onCancelAutoReload?: (() => void) | undefined;
}

export type UpdateBannerMode = 'hidden' | 'reload' | 'update';

export function formatVersionTag(version: string | null | undefined): string {
  const trimmed = version?.trim() ?? '';
  if (trimmed.length === 0) {
    return '';
  }
  return trimmed.startsWith('v') || trimmed.startsWith('V')
    ? `v${trimmed.slice(1)}`
    : `v${trimmed}`;
}

export function formatAskAgentUpdatePrompt(
  latestVersion?: string | null | undefined,
): string {
  const versionTag = formatVersionTag(latestVersion);
  return versionTag
    ? `Update Bates to ${versionTag} by running ${UPDATE_CLI_COMMAND}`
    : `Update Bates by running ${UPDATE_CLI_COMMAND}`;
}

export function resolveUpdateBannerMode(
  props: Pick<UpdateBannerProps, 'versionMismatchDetected' | 'updateInfo'>,
): UpdateBannerMode {
  if (props.versionMismatchDetected) {
    return 'reload';
  }
  if (props.updateInfo?.update_available && props.updateInfo.latest_version) {
    return 'update';
  }
  return 'hidden';
}

export function UpdateBanner({
  serverVersion,
  updateInfo,
  versionMismatchDetected = false,
  restarting = false,
  autoReloadScheduled = false,
  onReload,
  onCancelAutoReload,
}: UpdateBannerProps) {
  const [copiedTarget, setCopiedTarget] = useState<'command' | 'prompt' | null>(
    null,
  );
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const mode = resolveUpdateBannerMode({ versionMismatchDetected, updateInfo });

  if (mode === 'reload') {
    const versionTag = formatVersionTag(serverVersion);
    return (
      <div
        role="status"
        aria-live="polite"
        className="inline-flex flex-wrap items-center gap-2 rounded border border-[color-mix(in_srgb,var(--bh-state-review)_50%,var(--bh-border-hairline))] bg-[color-mix(in_srgb,var(--bh-state-review)_12%,var(--bh-bg-surface))] px-2.5 py-1 text-xs text-[var(--bh-text-primary)]"
        style={{ fontFamily: 'var(--bh-font-mono)' }}
      >
        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--bh-state-review)]" />
        <span className="font-medium">
          Server updated{versionTag ? ` (${versionTag})` : ''} —{' '}
          {autoReloadScheduled ? 'Refreshing UI…' : 'Reload UI'}
        </span>
        <button
          type="button"
          onClick={() => onReload?.()}
          className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[color-mix(in_srgb,var(--bh-state-review)_60%,var(--bh-border-hairline))] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--bh-state-review)] transition-colors hover:bg-[var(--bh-surface-hover)]"
        >
          <RefreshCw
            aria-hidden="true"
            className={`h-3 w-3 shrink-0${autoReloadScheduled ? ' animate-spin' : ''}`}
          />
          {autoReloadScheduled ? 'Reload Now' : 'Reload'}
        </button>
        {autoReloadScheduled ? (
          <button
            type="button"
            onClick={() => onCancelAutoReload?.()}
            className="bh-touch-target inline-flex shrink-0 items-center whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
          >
            Cancel
          </button>
        ) : null}
      </div>
    );
  }

  if (restarting) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="inline-flex items-center gap-1.5 rounded border border-[color-mix(in_srgb,var(--bh-state-review)_50%,var(--bh-border-hairline))] bg-[color-mix(in_srgb,var(--bh-state-review)_12%,var(--bh-bg-surface))] px-2.5 py-1 text-xs text-[var(--bh-state-review)]"
        style={{ fontFamily: 'var(--bh-font-mono)' }}
      >
        <RefreshCw aria-hidden="true" className="h-3 w-3 shrink-0 animate-spin" />
        <span className="font-medium">Server restarting for update…</span>
      </div>
    );
  }

  if (mode === 'hidden') {
    return null;
  }

  const latestTag = formatVersionTag(updateInfo?.latest_version);
  const releaseUrl = updateInfo?.release_url ?? null;
  const askAgentPrompt = formatAskAgentUpdatePrompt(updateInfo?.latest_version);

  const handleCopyText = (target: 'command' | 'prompt', text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(
        () => {
          setCopiedTarget(target);
          if (copyTimerRef.current !== null) {
            window.clearTimeout(copyTimerRef.current);
          }
          copyTimerRef.current = window.setTimeout(() => {
            copyTimerRef.current = null;
            setCopiedTarget(null);
          }, 1800);
        },
        () => undefined,
      );
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="inline-flex flex-wrap items-center gap-1.5 rounded border border-[color-mix(in_srgb,var(--bh-state-todo)_45%,var(--bh-border-hairline))] bg-[color-mix(in_srgb,var(--bh-state-todo)_12%,var(--bh-bg-surface))] px-2.5 py-1 text-xs text-[var(--bh-text-primary)]"
      style={{ fontFamily: 'var(--bh-font-mono)' }}
    >
      <ArrowUpCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--bh-state-todo)]" />
      <span className="font-medium text-[var(--bh-state-todo)]">Update {latestTag}</span>
      {releaseUrl ? (
        <a
          href={releaseUrl}
          target="_blank"
          rel="noreferrer"
          className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
          title={`View ${latestTag} changelog`}
        >
          Changelog
          <ExternalLink aria-hidden="true" className="h-2.5 w-2.5 shrink-0" />
        </a>
      ) : null}
      <button
        type="button"
        onClick={() => handleCopyText('command', UPDATE_CLI_COMMAND)}
        className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
        title={`Copy "${UPDATE_CLI_COMMAND}"`}
      >
        {copiedTarget === 'command' ? (
          <>
            <Check aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-[var(--bh-state-todo)]" />
            Copied
          </>
        ) : (
          <>
            <Copy aria-hidden="true" className="h-2.5 w-2.5 shrink-0" />
            {UPDATE_CLI_COMMAND}
          </>
        )}
      </button>
      <button
        type="button"
        onClick={() => handleCopyText('prompt', askAgentPrompt)}
        className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[color-mix(in_srgb,var(--bh-state-todo)_45%,var(--bh-border-hairline))] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] text-[var(--bh-state-todo)] transition-colors hover:bg-[var(--bh-surface-hover)]"
        title={`Copy agent prompt: "${askAgentPrompt}"`}
      >
        {copiedTarget === 'prompt' ? (
          <>
            <Check aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-[var(--bh-state-todo)]" />
            Copied Prompt
          </>
        ) : (
          <>
            <Bot aria-hidden="true" className="h-2.5 w-2.5 shrink-0" />
            Ask Agent
          </>
        )}
      </button>
    </div>
  );
}
