import { useState } from 'react';
import type { Receipt } from '@bureauhaus/core';
import {
  AlertTriangle,
  Check,
  Copy,
  GitBranch,
  GitCommit,
  Globe,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { formatReceiptBadge, getVerificationTierMeta } from '../api/client.js';

export interface ReceiptInspectorProps {
  receipts: ReadonlyArray<Receipt>;
  loading?: boolean | undefined;
  onRefresh?: (() => void) | undefined;
}

export function ReceiptInspector({
  receipts,
  loading = false,
  onRefresh,
}: ReceiptInspectorProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copiedSha, setCopiedSha] = useState<string | null>(null);

  const safeIndex = selectedIndex < receipts.length ? selectedIndex : 0;
  const activeReceipt = receipts[safeIndex] ?? null;

  const handleCopySha = (sha: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(sha);
    }
    setCopiedSha(sha);
    window.setTimeout(() => {
      setCopiedSha((current) => (current === sha ? null : current));
    }, 1500);
  };

  return (
    <section
      aria-label="Receipt Inspector"
      className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)]"
    >
      <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2">
        <div className="flex items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
          <span
            className="text-[11px] font-medium uppercase tracking-wider text-[var(--bh-text-primary)]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            Receipt Inspector
          </span>
          <span
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] tabular-nums"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {receipts.length} {receipts.length === 1 ? 'receipt' : 'receipts'}
          </span>
        </div>

        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-1 text-[11px] text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)] disabled:opacity-50"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        )}
      </div>

      {receipts.length > 1 && (
        <div className="flex flex-wrap gap-1 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-1.5">
          {receipts.map((receipt, index) => {
            const tier = getVerificationTierMeta(receipt.verification_mode);
            const selected = index === safeIndex;
            return (
              <button
                key={receipt.id}
                type="button"
                onClick={() => setSelectedIndex(index)}
                className={`rounded border px-2 py-0.5 text-[11px] tabular-nums transition-colors ${
                  selected
                    ? 'border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.14)] text-[var(--bh-text-primary)]'
                    : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
                }`}
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                #{String(receipts.length - index)} · fence {String(receipt.lease_token)} · {tier.label}
              </button>
            );
          })}
        </div>
      )}

      {!activeReceipt ? (
        <div
          className="px-3.5 py-6 text-center text-xs text-[var(--bh-text-muted)]"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          {loading
            ? 'Loading proof-of-work receipts...'
            : 'No proof-of-work receipt recorded for this card yet.'}
        </div>
      ) : (
        <ReceiptBody
          receipt={activeReceipt}
          copiedSha={copiedSha}
          onCopySha={handleCopySha}
        />
      )}
    </section>
  );
}

function renderTierIcon(mode: Receipt['verification_mode']) {
  switch (mode) {
    case 'verified':
      return <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />;
    case 'verified_remote':
      return <Globe className="h-3.5 w-3.5" aria-hidden="true" />;
    case 'client_attested':
      return <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />;
    case 'agent_asserted':
      return <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />;
  }
}

function ReceiptBody({
  receipt,
  copiedSha,
  onCopySha,
}: {
  receipt: Receipt;
  copiedSha: string | null;
  onCopySha: (sha: string) => void;
}) {
  const badge = formatReceiptBadge(receipt);
  const tier = getVerificationTierMeta(receipt.verification_mode);

  return (
    <div
      className="space-y-3 p-3.5 text-xs"
      style={{ fontFamily: 'var(--bh-font-mono)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            role="status"
            aria-label={`Receipt trust tier: ${tier.label}`}
            title={tier.description}
            data-verification-mode={receipt.verification_mode}
            className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: tier.bg,
              borderColor: tier.border,
              color: tier.accent,
            }}
          >
            {renderTierIcon(receipt.verification_mode)}
            {tier.label}
          </span>

          <span
            className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] tabular-nums"
            style={{
              backgroundColor: badge.passing
                ? 'rgba(43, 179, 163, 0.1)'
                : 'rgba(224, 122, 99, 0.16)',
              borderColor: badge.passing
                ? 'rgba(43, 179, 163, 0.3)'
                : 'rgba(224, 122, 99, 0.42)',
              color: badge.passing ? '#2bb3a3' : '#e07a63',
            }}
          >
            exit {String(badge.exitCode)}
          </span>

          <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--bh-text-secondary)] tabular-nums">
            fence #{String(receipt.lease_token)}
          </span>
        </div>

        <span className="text-[11px] text-[var(--bh-text-muted)] tabular-nums">
          {receipt.verified_at
            ? `verified ${new Date(receipt.verified_at).toLocaleString()}`
            : `recorded ${new Date(receipt.created_at).toLocaleString()}`}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-2.5 sm:grid-cols-2">
        <div className="flex items-center gap-2 min-w-0">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--bh-text-muted)]" />
          <span className="text-[var(--bh-text-muted)]">branch</span>
          <span className="truncate text-[var(--bh-text-primary)]" title={receipt.branch}>
            {receipt.branch}
          </span>
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[var(--bh-text-muted)]">agent</span>
          <span className="truncate text-[var(--bh-dept-core)]">{receipt.agent_id}</span>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-[var(--bh-text-secondary)]">
          <span className="inline-flex items-center gap-1.5 uppercase tracking-wider text-[10px] text-[var(--bh-text-muted)]">
            <GitCommit className="h-3 w-3" />
            Commits ({String(receipt.commit_shas.length)})
          </span>
          <span className="text-[11px] tabular-nums">
            {badge.additions !== null && (
              <span className="text-[#2bb3a3]">+{String(badge.additions)}</span>
            )}
            {badge.additions !== null && badge.deletions !== null && (
              <span className="text-[var(--bh-text-muted)]"> / </span>
            )}
            {badge.deletions !== null && (
              <span className="text-[#e07a63]">-{String(badge.deletions)}</span>
            )}
            {badge.additions === null && badge.deletions === null && (
              <span className="text-[var(--bh-text-secondary)]">{badge.diffstatSummary}</span>
            )}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {receipt.commit_shas.map((sha) => {
            const isCopied = copiedSha === sha;
            return (
              <button
                key={sha}
                type="button"
                onClick={() => onCopySha(sha)}
                title={`Copy SHA ${sha}`}
                className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-1 text-[11px] text-[var(--bh-text-primary)] tabular-nums transition-colors hover:border-[var(--bh-text-muted)]"
              >
                <span>{sha.slice(0, 10)}</span>
                {isCopied ? (
                  <Check className="h-3 w-3 text-[#2bb3a3]" />
                ) : (
                  <Copy className="h-3 w-3 text-[var(--bh-text-muted)]" />
                )}
              </button>
            );
          })}
        </div>

        {receipt.diffstat && (
          <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--bh-text-secondary)]">
            {receipt.diffstat}
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
          Test Execution
        </div>
        <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--bh-text-primary)]">
          <span className="select-none text-[var(--bh-text-muted)]">$ </span>
          {receipt.test_command}
        </div>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-2.5 text-[11px] leading-relaxed text-[var(--bh-text-secondary)]">
          {receipt.test_output_tail.trim().length > 0
            ? receipt.test_output_tail
            : '(no output tail captured)'}
        </pre>
      </div>
    </div>
  );
}
