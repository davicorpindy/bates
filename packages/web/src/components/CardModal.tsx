import { useEffect, useState, type FormEvent } from 'react';
import type {
  Artifact,
  CardColumn,
  Priority,
  Receipt,
  SemverBump,
} from '@bureauhaus/core';
import {
  AlertOctagon,
  Clock,
  ExternalLink,
  FileCode2,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  Plus,
  Tag,
  X,
} from 'lucide-react';
import {
  type BoardCardView,
  type CreateCardPayload,
  OPS_BOARD_COLUMNS,
  type OpsBoardColumn,
  computeLeaseCountdown,
  getDepartmentHue,
} from '../api/client.js';
import { ReceiptInspector } from './ReceiptInspector.js';

export interface CardModalProps {
  card: BoardCardView;
  receipts: ReadonlyArray<Receipt>;
  artifacts: ReadonlyArray<Artifact>;
  receiptsLoading?: boolean | undefined;
  apiBaseUrl: string;
  isPreviewMode: boolean;
  nowMs: number;
  onClose: () => void;
  onMoveColumn: (card: BoardCardView, targetColumn: OpsBoardColumn) => void;
  onRefreshReceipts?: ((cardId: string) => void) | undefined;
  onSelectCardId?: ((cardId: string) => void) | undefined;
}

const COLUMN_LABELS: Record<OpsBoardColumn, string> = {
  ready: 'Ready',
  in_progress: 'In Progress',
  review: 'Review',
  blocked: 'Blocked',
  done: 'Done',
};

function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function CardModal({
  card,
  receipts,
  artifacts,
  receiptsLoading = false,
  apiBaseUrl,
  isPreviewMode,
  nowMs,
  onClose,
  onMoveColumn,
  onRefreshReceipts,
  onSelectCardId,
}: CardModalProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const deptHue = getDepartmentHue(card.department);
  const leaseCountdown = card.lease
    ? computeLeaseCountdown(card.lease.lease_expires_at, nowMs)
    : null;

  const base = apiBaseUrl.trim().endsWith('/')
    ? apiBaseUrl.trim().slice(0, -1)
    : apiBaseUrl.trim();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Card ${card.id}: ${card.title}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl">
        <header className="flex items-start justify-between gap-4 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-5 py-4">
          <div className="min-w-0 space-y-2">
            <div
              className="flex flex-wrap items-center gap-2 text-[11px]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 font-medium text-[var(--bh-text-primary)]">
                {card.id}
              </span>
              <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[var(--bh-text-secondary)] tabular-nums">
                v{String(card.version)}
              </span>
              <span
                className="rounded border px-2 py-0.5 font-medium"
                style={{
                  borderColor:
                    card.priority === 'P0'
                      ? 'rgba(224, 122, 99, 0.5)'
                      : card.priority === 'P1'
                        ? 'rgba(224, 166, 62, 0.45)'
                        : 'var(--bh-border-hairline)',
                  color:
                    card.priority === 'P0'
                      ? '#e07a63'
                      : card.priority === 'P1'
                        ? '#e0a63e'
                        : 'var(--bh-text-secondary)',
                  backgroundColor: 'var(--bh-bg-canvas)',
                }}
              >
                {card.priority}
              </span>
              {card.department && (
                <span
                  className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 uppercase"
                  style={{
                    borderColor: `${deptHue}55`,
                    backgroundColor: `${deptHue}18`,
                    color: deptHue,
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: deptHue }}
                  />
                  {card.department}
                </span>
              )}
              {card.semver_bump !== 'none' && (
                <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[var(--bh-text-secondary)]">
                  semver:{card.semver_bump}
                </span>
              )}
              {card.target_release && (
                <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[var(--bh-dept-release)]">
                  {card.target_release}
                </span>
              )}
            </div>

            <h2
              className="text-base font-semibold leading-snug text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              {card.title}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close card modal"
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <Layers className="h-3.5 w-3.5 text-[var(--bh-text-muted)]" />
              <span
                className="text-[11px] uppercase tracking-wider text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                Column
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {OPS_BOARD_COLUMNS.map((col) => {
                const active = card.column === col;
                return (
                  <button
                    key={col}
                    type="button"
                    disabled={active}
                    onClick={() => onMoveColumn(card, col)}
                    className={`rounded border px-2.5 py-1 text-[11px] transition-colors ${
                      active
                        ? 'border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.14)] text-[var(--bh-text-primary)]'
                        : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]'
                    }`}
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {COLUMN_LABELS[col]}
                  </button>
                );
              })}
            </div>
          </div>

          <section className="space-y-1.5">
            <h3
              className="text-[10px] font-medium uppercase tracking-wider text-[var(--bh-text-muted)]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              Description
            </h3>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--bh-text-secondary)]">
              {card.description.trim().length > 0
                ? card.description
                : 'No description provided.'}
            </p>
          </section>

          <section
            className="grid grid-cols-1 gap-3 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3.5 text-xs sm:grid-cols-2"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <div className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
                Workspace & Branch
              </div>
              <div className="flex items-center gap-2 text-[var(--bh-text-secondary)]">
                <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--bh-text-muted)]" />
                <span className="truncate">{card.branch ?? 'unassigned'}</span>
              </div>
              {card.worktree_path && (
                <div className="truncate text-[11px] text-[var(--bh-text-muted)]">
                  wt: {card.worktree_path}
                </div>
              )}
              {card.pr_url && (
                <a
                  href={card.pr_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--bh-dept-core)] hover:underline"
                >
                  Open PR <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
                Lease & Reclaim Budget
              </div>
              {card.lease && leaseCountdown ? (
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
                    <span className="text-[var(--bh-text-primary)]">
                      {card.lease.agent_id}
                    </span>
                    <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] tabular-nums">
                      fence #{String(card.lease.lease_token)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] tabular-nums">
                    <Clock className="h-3 w-3 text-[var(--bh-text-muted)]" />
                    <span
                      style={{
                        color: leaseCountdown.urgent ? '#e07a63' : '#2bb3a3',
                      }}
                    >
                      {leaseCountdown.expired ? 'EXPIRED' : `TTL ${leaseCountdown.label}`}
                    </span>
                    <span className="text-[var(--bh-text-muted)]">
                      · session {card.lease.session_id}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="text-[11px] text-[var(--bh-text-muted)]">
                  {card.active_lease_agent_id
                    ? `Claimed by ${card.active_lease_agent_id}`
                    : 'No active lease'}
                </div>
              )}

              <div className="flex items-center gap-2 text-[11px] tabular-nums text-[var(--bh-text-secondary)]">
                <AlertOctagon className="h-3 w-3 text-[var(--bh-text-muted)]" />
                reclaims {String(card.reclaim_count)}/{String(card.max_reclaims)}
                {card.max_reclaims > 0 && card.reclaim_count >= card.max_reclaims && (
                  <span className="rounded border border-[rgba(224,122,99,0.45)] bg-[rgba(224,122,99,0.14)] px-1.5 py-0.5 text-[10px] text-[#e07a63]">
                    DEAD-LETTERED
                  </span>
                )}
              </div>
            </div>
          </section>

          {(card.blocked_by.length > 0 || card.tags.length > 0) && (
            <section className="flex flex-wrap gap-4">
              {card.blocked_by.length > 0 && (
                <div className="space-y-1.5">
                  <div
                    className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <Lock className="h-3 w-3" /> Blocked By
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {card.blocked_by.map((depId) => (
                      <button
                        key={depId}
                        type="button"
                        onClick={() => onSelectCardId?.(depId)}
                        className="rounded border border-[rgba(224,122,99,0.4)] bg-[rgba(224,122,99,0.12)] px-2 py-0.5 text-[11px] text-[#e07a63] hover:bg-[rgba(224,122,99,0.2)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        {depId}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {card.tags.length > 0 && (
                <div className="space-y-1.5">
                  <div
                    className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <Tag className="h-3 w-3" /> Tags
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {card.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--bh-text-secondary)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3
                className="inline-flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <FileCode2 className="h-3.5 w-3.5" /> Artifacts ({String(artifacts.length)})
              </h3>
            </div>
            {artifacts.length === 0 ? (
              <div
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-3 text-xs text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                No artifacts uploaded for this card.
              </div>
            ) : (
              <div className="space-y-2">
                {artifacts.map((art) => {
                  const artifactHref = `${base}/api/artifacts/${encodeURIComponent(art.id)}`;
                  const isImage = art.mime_type.startsWith('image/');
                  return (
                    <div
                      key={art.id}
                      className="flex flex-col gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3 text-xs"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] uppercase text-[var(--bh-dept-core)]">
                            {art.kind}
                          </span>
                          <span className="truncate font-medium text-[var(--bh-text-primary)]">
                            {art.label ?? art.id}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-[var(--bh-text-muted)] tabular-nums">
                          <span>{art.mime_type}</span>
                          <span>· {formatByteSize(art.byte_size)}</span>
                          <span>· sha:{art.sha256.slice(0, 8)}</span>
                          {!isPreviewMode && (
                            <a
                              href={artifactHref}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[var(--bh-dept-core)] hover:underline"
                            >
                              View <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                      </div>
                      {isImage && !isPreviewMode && (
                        <img
                          src={artifactHref}
                          alt={art.label ?? art.id}
                          className="max-h-56 rounded border border-[var(--bh-border-hairline)] object-contain bg-[var(--bh-bg-surface)]"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <ReceiptInspector
            receipts={receipts}
            loading={receiptsLoading}
            onRefresh={onRefreshReceipts ? () => onRefreshReceipts(card.id) : undefined}
          />
        </div>
      </div>
    </div>
  );
}

export interface NewCardModalProps {
  departments: ReadonlyArray<{ id: string; name: string }>;
  submitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (payload: CreateCardPayload) => Promise<void>;
}

export function NewCardModal({
  departments,
  submitting,
  errorMessage,
  onClose,
  onSubmit,
}: NewCardModalProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [column, setColumn] = useState<CardColumn>('ready');
  const [priority, setPriority] = useState<Priority>('P1');
  const [department, setDepartment] = useState<string>('core');
  const [repo, setRepo] = useState('bureauhaus');
  const [targetRelease, setTargetRelease] = useState('v0.2.0');
  const [semverBump, setSemverBump] = useState<SemverBump>('patch');
  const [tagsRaw, setTagsRaw] = useState('');
  const [dependsOnRaw, setDependsOnRaw] = useState('');

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (title.trim().length === 0) {
      return;
    }
    const tags = tagsRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const dependsOn = dependsOnRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    await onSubmit({
      title: title.trim(),
      description: description.trim(),
      column,
      priority,
      department: department.trim().length > 0 ? department.trim() : null,
      repo: repo.trim().length > 0 ? repo.trim() : null,
      target_release: targetRelease.trim().length > 0 ? targetRelease.trim() : null,
      semver_bump: semverBump,
      tags: tags.length > 0 ? tags : undefined,
      depends_on: dependsOn.length > 0 ? dependsOn : undefined,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Create New Card"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg overflow-hidden rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-[var(--bh-dept-core)]" />
            <h2
              className="text-sm font-semibold text-[var(--bh-text-primary)]"
              style={{ fontFamily: 'var(--bh-font-display)' }}
            >
              New Task Card
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close new card modal"
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-5 text-xs">
          {errorMessage && (
            <div
              className="rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.14)] px-3 py-2 text-[#e07a63]"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              {errorMessage}
            </div>
          )}

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
              Title *
            </span>
            <input
              type="text"
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Implement deterministic export checksums"
              className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-sm text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
              Description
            </span>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Acceptance criteria, invariants, and verification command..."
              className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
            />
          </label>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                Column
              </span>
              <select
                value={column}
                onChange={(e) => setColumn(e.target.value as CardColumn)}
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {OPS_BOARD_COLUMNS.map((c) => (
                  <option key={c} value={c}>
                    {COLUMN_LABELS[c]}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                Priority
              </span>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as Priority)}
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <option value="P0">P0</option>
                <option value="P1">P1</option>
                <option value="P2">P2</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                Department
              </span>
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.id}
                  </option>
                ))}
                <option value="">none</option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                Semver
              </span>
              <select
                value={semverBump}
                onChange={(e) => setSemverBump(e.target.value as SemverBump)}
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <option value="none">none</option>
                <option value="patch">patch</option>
                <option value="minor">minor</option>
                <option value="major">major</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                Repo
              </span>
              <input
                type="text"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                Target Release
              </span>
              <input
                type="text"
                value={targetRelease}
                onChange={(e) => setTargetRelease(e.target.value)}
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                Tags (comma-separated)
              </span>
              <input
                type="text"
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
                placeholder="ui, sse, occ"
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                Depends On (card IDs)
              </span>
              <input
                type="text"
                value={dependsOnRaw}
                onChange={(e) => setDependsOnRaw(e.target.value)}
                placeholder="t_006, t_007"
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              />
            </label>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-1.5 text-xs text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || title.trim().length === 0}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.18)] px-3.5 py-1.5 text-xs font-medium text-[var(--bh-text-primary)] transition-colors hover:bg-[rgba(43,179,163,0.28)] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            {submitting ? 'Creating...' : 'Create Card'}
          </button>
        </div>
      </form>
    </div>
  );
}
