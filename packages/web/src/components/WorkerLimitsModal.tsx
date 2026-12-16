import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { Infinity as InfinityIcon, Minus, Plus, Users, X } from 'lucide-react';
import {
  type BoardCardView,
  type Department,
  isDepartmentAtCapacity,
  resolveDepartmentActiveCount,
} from '../api/client.js';

export interface WorkerLimitsModalProps {
  departments: ReadonlyArray<Department>;
  cards: ReadonlyArray<BoardCardView>;
  isPreviewMode?: boolean | undefined;
  onUpdateDepartment: (deptId: string, wipLimit: number) => Promise<void>;
  onUpdateAll: (wipLimit: number) => Promise<void>;
  onClose: () => void;
}

const DEPT_ACCENT_VAR_BY_ID: Readonly<Record<string, string>> = {
  core: 'var(--bh-dept-core)',
  qa: 'var(--bh-dept-qa)',
  art: 'var(--bh-dept-art)',
  sound: 'var(--bh-dept-sound)',
  release: 'var(--bh-dept-release)',
  ui: 'var(--bh-dept-core)',
  policy: 'var(--bh-dept-sound)',
  cli: 'var(--bh-dept-release)',
};

function resolveDepartmentAccent(deptId: string): string {
  return DEPT_ACCENT_VAR_BY_ID[deptId.toLowerCase()] ?? 'var(--bh-dept-release)';
}

function parseNonNegativeInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function WorkerLimitsModal({
  departments,
  cards,
  isPreviewMode = false,
  onUpdateDepartment,
  onUpdateAll,
  onClose,
}: WorkerLimitsModalProps) {
  const [globalInput, setGlobalInput] = useState<string>('4');
  const [draftLimits, setDraftLimits] = useState<Record<string, string>>({});
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const sortedDepartments = useMemo(
    () => [...departments].sort((a, b) => a.id.localeCompare(b.id)),
    [departments],
  );

  useEffect(() => {
    setDraftLimits((prev) => {
      const next: Record<string, string> = {};
      for (const dept of sortedDepartments) {
        next[dept.id] =
          savingTarget === dept.id && prev[dept.id] !== undefined
            ? prev[dept.id]!
            : String(dept.wip_limit);
      }
      return next;
    });
  }, [sortedDepartments, savingTarget]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const busy = savingTarget !== null;

  const commitDepartmentLimit = async (deptId: string, nextLimit: number) => {
    if (isPreviewMode || busy || !Number.isInteger(nextLimit) || nextLimit < 0) {
      return;
    }
    setSavingTarget(deptId);
    setErrorMessage(null);
    setDraftLimits((prev) => ({ ...prev, [deptId]: String(nextLimit) }));
    try {
      await onUpdateDepartment(deptId, nextLimit);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : `Failed to update ${deptId} limit`,
      );
    } finally {
      setSavingTarget(null);
    }
  };

  const commitAllLimits = async (nextLimit: number) => {
    if (isPreviewMode || busy || !Number.isInteger(nextLimit) || nextLimit < 0) {
      return;
    }
    setSavingTarget('__all__');
    setErrorMessage(null);
    try {
      await onUpdateAll(nextLimit);
      setGlobalInput(String(nextLimit));
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to update all department limits',
      );
    } finally {
      setSavingTarget(null);
    }
  };

  const handleGlobalSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = parseNonNegativeInt(globalInput);
    if (parsed === null) {
      setErrorMessage('Enter a whole number >= 0 (0 = Unlimited).');
      return;
    }
    void commitAllLimits(parsed);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Worker Limits"
      data-testid="worker-limits-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-xs"
      style={{ backgroundColor: 'var(--bh-scrim)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-[var(--bh-border-strong)] bg-[var(--bh-bg-surface)] text-xs shadow-2xl"
        style={{ fontFamily: 'var(--bh-font-mono)' }}
      >
        <header className="flex items-start justify-between gap-3 border-b border-[var(--bh-border-hairline)] px-5 py-4">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <Users
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-[var(--bh-state-doing)]"
              />
              <h2
                className="text-sm font-semibold text-[var(--bh-text-primary)]"
                style={{ fontFamily: 'var(--bh-font-display)' }}
              >
                Worker Limits
              </h2>
            </div>
            <p className="text-xs text-[var(--bh-text-muted)]">
              Max concurrent active workers per department (0 = Unlimited concurrency).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Worker Limits"
            className="bh-touch-target inline-flex shrink-0 items-center justify-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1.5 text-[var(--bh-text-muted)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bh-border-active)]"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-4 overflow-y-auto px-5 py-4">
          <section
            aria-label="Global department worker limit"
            className="rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--bh-text-primary)]">
                Set all departments
              </span>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy || isPreviewMode}
                  onClick={() => void commitAllLimits(0)}
                  className="bh-touch-target inline-flex items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_12%,var(--bh-bg-surface))] px-2.5 py-1 text-xs font-medium text-[var(--bh-state-todo)] transition-opacity hover:opacity-90 disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bh-border-active)]"
                >
                  <InfinityIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span>Unlimited</span>
                </button>
                {[4, 8].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={busy || isPreviewMode}
                    onClick={() => void commitAllLimits(preset)}
                    className="bh-touch-target inline-flex items-center whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--bh-text-primary)] tabular-nums transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bh-border-active)]"
                  >
                    {String(preset)}
                  </button>
                ))}

                <form onSubmit={handleGlobalSubmit} className="inline-flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={globalInput}
                    disabled={busy || isPreviewMode}
                    onChange={(e) => setGlobalInput(e.target.value)}
                    aria-label="Custom limit for all departments"
                    className="w-16 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-xs text-[var(--bh-text-primary)] tabular-nums outline-none focus:border-[var(--bh-border-active)] disabled:opacity-45"
                  />
                  <button
                    type="submit"
                    disabled={busy || isPreviewMode}
                    className="bh-touch-target inline-flex items-center whitespace-nowrap rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-2.5 py-1 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bh-border-active)]"
                  >
                    {savingTarget === '__all__' ? 'Saving…' : 'Apply'}
                  </button>
                </form>
              </div>
            </div>
          </section>

          {errorMessage && (
            <div
              role="alert"
              className="rounded border px-3 py-2 text-xs"
              style={{
                borderColor:
                  'color-mix(in srgb, var(--bh-state-blocked) 50%, var(--bh-border-hairline))',
                backgroundColor:
                  'color-mix(in srgb, var(--bh-state-blocked) 14%, var(--bh-bg-elevated))',
                color: 'var(--bh-state-blocked)',
              }}
            >
              {errorMessage}
            </div>
          )}

          {sortedDepartments.length === 0 ? (
            <div className="rounded border border-dashed border-[var(--bh-border-hairline)] px-4 py-6 text-center text-xs text-[var(--bh-text-muted)]">
              No departments configured for this board yet.
            </div>
          ) : (
            <div className="space-y-2">
              {sortedDepartments.map((dept) => {
                const active = resolveDepartmentActiveCount(dept, cards);
                const atCap = isDepartmentAtCapacity(dept, active);
                const isUnlimited = dept.wip_limit === 0;
                const isSavingRow = savingTarget === dept.id || savingTarget === '__all__';
                const accent = resolveDepartmentAccent(dept.id);
                const draftValue = draftLimits[dept.id] ?? String(dept.wip_limit);

                return (
                  <div
                    key={dept.id}
                    data-testid={`worker-limit-row-${dept.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-3 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="whitespace-nowrap shrink-0 rounded border px-1.5 py-0.5 text-xs font-semibold uppercase"
                        style={{
                          borderColor: `color-mix(in srgb, ${accent} 40%, transparent)`,
                          backgroundColor: `color-mix(in srgb, ${accent} 14%, transparent)`,
                          color: accent,
                        }}
                      >
                        {dept.id}
                      </span>
                      {dept.name.toLowerCase() !== dept.id.toLowerCase() && (
                        <span className="truncate text-xs text-[var(--bh-text-secondary)]">
                          {dept.name}
                        </span>
                      )}
                      <span
                        className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium tabular-nums"
                        style={
                          atCap
                            ? {
                                borderColor:
                                  'color-mix(in srgb, var(--bh-state-review) 48%, transparent)',
                                backgroundColor:
                                  'color-mix(in srgb, var(--bh-state-review) 14%, var(--bh-bg-surface))',
                                color: 'var(--bh-state-review)',
                              }
                            : isUnlimited
                              ? {
                                  borderColor:
                                    'color-mix(in srgb, var(--bh-state-todo) 45%, transparent)',
                                  backgroundColor:
                                    'color-mix(in srgb, var(--bh-state-todo) 12%, var(--bh-bg-surface))',
                                  color: 'var(--bh-state-todo)',
                                }
                              : {
                                  borderColor: 'var(--bh-border-hairline)',
                                  backgroundColor: 'var(--bh-bg-surface)',
                                  color: 'var(--bh-text-primary)',
                                }
                        }
                      >
                        {String(active)} / {isUnlimited ? '∞' : String(dept.wip_limit)}
                      </span>
                      {atCap && (
                        <span
                          className="whitespace-nowrap shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-semibold"
                          style={{
                            borderColor:
                              'color-mix(in srgb, var(--bh-state-review) 48%, transparent)',
                            backgroundColor:
                              'color-mix(in srgb, var(--bh-state-review) 18%, var(--bh-bg-surface))',
                            color: 'var(--bh-state-review)',
                          }}
                        >
                          At Cap
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy || isPreviewMode || dept.wip_limit <= 0}
                        onClick={() =>
                          void commitDepartmentLimit(dept.id, Math.max(0, dept.wip_limit - 1))
                        }
                        aria-label={`Decrease ${dept.id} worker limit`}
                        className="bh-touch-target inline-flex items-center justify-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-1.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bh-border-active)]"
                      >
                        <Minus aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>

                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={draftValue}
                        disabled={busy || isPreviewMode}
                        aria-label={`${dept.id} worker limit`}
                        onChange={(e) => {
                          const value = e.target.value;
                          setDraftLimits((prev) => ({ ...prev, [dept.id]: value }));
                        }}
                        onBlur={() => {
                          const parsed = parseNonNegativeInt(draftValue);
                          if (parsed === null) {
                            setDraftLimits((prev) => ({
                              ...prev,
                              [dept.id]: String(dept.wip_limit),
                            }));
                            return;
                          }
                          if (parsed !== dept.wip_limit) {
                            void commitDepartmentLimit(dept.id, parsed);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const parsed = parseNonNegativeInt(draftValue);
                            if (parsed === null) {
                              setErrorMessage(
                                `Invalid limit for ${dept.id}: enter a whole number >= 0.`,
                              );
                              return;
                            }
                            if (parsed !== dept.wip_limit) {
                              void commitDepartmentLimit(dept.id, parsed);
                            }
                          }
                        }}
                        className="w-16 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-center text-xs text-[var(--bh-text-primary)] tabular-nums outline-none focus:border-[var(--bh-border-active)] disabled:opacity-45"
                      />

                      <button
                        type="button"
                        disabled={busy || isPreviewMode}
                        onClick={() => void commitDepartmentLimit(dept.id, dept.wip_limit + 1)}
                        aria-label={`Increase ${dept.id} worker limit`}
                        className="bh-touch-target inline-flex items-center justify-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-1.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bh-border-active)]"
                      >
                        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        aria-pressed={isUnlimited}
                        disabled={busy || isPreviewMode}
                        onClick={() =>
                          void commitDepartmentLimit(
                            dept.id,
                            isUnlimited ? Math.max(1, active || 4) : 0,
                          )
                        }
                        className={`bh-touch-target inline-flex items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-xs font-medium transition-colors disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--bh-border-active)] ${
                          isUnlimited
                            ? 'border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_16%,var(--bh-bg-surface))] text-[var(--bh-state-todo)]'
                            : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                        }`}
                      >
                        <InfinityIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                        <span>{isSavingRow ? 'Saving…' : 'Unlimited'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
