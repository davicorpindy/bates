import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type {
  Artifact,
  CardColumn,
  CardComment,
  EventRecord,
  Group,
  Priority,
  Receipt,
  SemverBump,
} from '@bates/core';
import {
  Activity,
  AlertOctagon,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Eye,
  FileCode2,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Tag,
  User,
  X,
  XCircle,
} from 'lucide-react';
import {
  type AgentProgress,
  ApiRequestError,
  type BoardCardView,
  type CreateCardPayload,
  DEFAULT_OPERATOR_ACTOR,
  CARD_STATES,
  type OpsBoardColumn,
  PROGRESS_HISTORY_LIMIT,
  type ReviewCardResponse,
  buildProjectScopedUrl,
  cardToView,
  computeLeaseCountdown,
  extractCardReviewDecision,
  fetchCardComments,
  getDepartmentHue,
  patchCardWithOcc,
  postCardComment,
  releaseCardLease,
  sendCardFeedback,
  submitCardReview,
} from '../api/client.js';
import { resolveDisplayName, resolveRoleLabel } from '../studio/identity.js';
import { MarkdownView } from './MarkdownView.js';
import { ReceiptInspector } from './ReceiptInspector.js';
import {
  CardCompletionSummaryPanel,
  type WorkMetricsCardInput,
} from './WorkMetricsBadge.js';

export interface CardModalProps {
  card: BoardCardView & WorkMetricsCardInput;
  agentNames?: ReadonlyMap<string, string>;
  receipts: ReadonlyArray<Receipt>;
  artifacts: ReadonlyArray<Artifact>;
  receiptsLoading?: boolean | undefined;
  apiBaseUrl: string;
  authToken?: string | undefined;
  projectId?: string | null | undefined;
  departments?: ReadonlyArray<{ id: string; name: string }> | undefined;
  latestEventSeq?: number | undefined;
  isPreviewMode: boolean;
  nowMs: number;
  progress?: AgentProgress | undefined;
  workMetrics?: WorkMetricsCardInput | undefined;
  executeWithAuthRecovery?:
    | (<T>(
        operation: (token: string) => Promise<T>,
        options?: { authPromptNotice?: string },
      ) => Promise<T>)
    | undefined;
  onClose: () => void;
  onMoveColumn: (card: BoardCardView, targetColumn: OpsBoardColumn) => void;
  onRefreshReceipts?: ((cardId: string) => void) | undefined;
  onSelectCardId?: ((cardId: string) => void) | undefined;
  onCardUpdated?: ((card: BoardCardView, event?: EventRecord) => void) | undefined;
  onPreviewReview?: (card: BoardCardView, decision: 'approve' | 'deny', note?: string) => Promise<void>;
  onReviewSubmitted?: ((result: ReviewCardResponse) => void) | undefined;
  onRefreshBoard?: (() => Promise<void> | void) | undefined;
  onAuthRequired?: ((notice: string) => void) | undefined;
}

const COLUMN_LABELS: Record<CardColumn, string> = {
  backlog: 'Backlog',
  ready: 'Ready',
  in_progress: 'In Progress',
  review: 'Review',
  blocked: 'Blocked',
  done: 'Done',
  archived: 'Archived',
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

function formatCommentTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    return iso;
  }
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 16);
}

function formatProgressTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    return iso;
  }
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 19);
}

function hasCardWorkMetricsOrSummary(card: WorkMetricsCardInput): boolean {
  const hasSummary =
    typeof card.completion_summary === 'string' &&
    card.completion_summary.trim().length > 0;
  const hasStartedAt =
    typeof card.started_at === 'string' && card.started_at.trim().length > 0;
  const hasActiveWork =
    typeof card.active_work_ms === 'number' &&
    Number.isFinite(card.active_work_ms) &&
    card.active_work_ms > 0;
  const hasElapsed =
    typeof card.elapsed_ms === 'number' &&
    Number.isFinite(card.elapsed_ms) &&
    card.elapsed_ms >= 0;
  return hasSummary || hasStartedAt || hasActiveWork || hasElapsed;
}

const COMMENT_ACTOR_BADGE_TOKENS: Record<
  CardComment['author_type'],
  { bg: string; text: string; border: string }
> = {
  user: {
    bg: 'color-mix(in srgb, var(--bh-state-review) 14%, transparent)',
    text: 'var(--bh-state-review)',
    border: 'color-mix(in srgb, var(--bh-state-review) 40%, transparent)',
  },
  agent: {
    bg: 'color-mix(in srgb, var(--bh-state-todo) 14%, transparent)',
    text: 'var(--bh-state-todo)',
    border: 'color-mix(in srgb, var(--bh-state-todo) 40%, transparent)',
  },
  system: {
    bg: 'color-mix(in srgb, var(--bh-dept-sound) 14%, transparent)',
    text: 'var(--bh-dept-sound)',
    border: 'color-mix(in srgb, var(--bh-dept-sound) 40%, transparent)',
  },
};

function CommentActorIcon({ actorType }: { actorType: CardComment['author_type'] }) {
  switch (actorType) {
    case 'user':
      return <User className="h-2.5 w-2.5" />;
    case 'agent':
      return <Bot className="h-2.5 w-2.5" />;
    case 'system':
      return <Cpu className="h-2.5 w-2.5" />;
  }
}

const DEPT_VAR_BY_ID: Readonly<Record<string, string>> = {
  core: 'var(--bh-dept-core)',
  qa: 'var(--bh-dept-qa)',
  art: 'var(--bh-dept-art)',
  sound: 'var(--bh-dept-sound)',
  release: 'var(--bh-dept-release)',
  ui: 'var(--bh-dept-core)',
  policy: 'var(--bh-dept-sound)',
  cli: 'var(--bh-dept-release)',
};

function resolveDepartmentColor(departmentId: string | null): string {
  if (!departmentId) {
    return 'var(--bh-dept-release)';
  }
  return DEPT_VAR_BY_ID[departmentId.toLowerCase()] ?? getDepartmentHue(departmentId);
}

function getPriorityBadgeStyle(priority: string): {
  color: string;
  backgroundColor: string;
  borderColor: string;
} {
  const key = priority.toLowerCase();
  const token =
    key === 'p0' || key === 'p1' || key === 'p2' || key === 'p3' ? key : 'p3';
  return {
    color: `var(--bh-priority-${token})`,
    backgroundColor: `var(--bh-priority-${token}-bg)`,
    borderColor: `color-mix(in srgb, var(--bh-priority-${token}) 45%, transparent)`,
  };
}

function ApprovalOption({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-xs text-[var(--bh-text-primary)]">
      <input type="checkbox" className="mt-0.5 accent-[var(--bh-dept-core)]" checked={checked}
        onChange={event => onChange(event.target.checked)} />
      <span>Require human approval
        <span className="mt-1 block text-[11px] text-[var(--bh-text-secondary)]">
          Pause for review before this card can move to Done.
        </span>
      </span>
    </label>
  );
}

export function CardModal({
  card,
  agentNames,
  receipts,
  artifacts,
  receiptsLoading = false,
  apiBaseUrl,
  authToken = '',
  projectId,
  departments = [],
  latestEventSeq = 0,
  isPreviewMode,
  nowMs,
  progress,
  workMetrics,
  executeWithAuthRecovery,
  onClose,
  onMoveColumn,
  onRefreshReceipts,
  onSelectCardId,
  onCardUpdated,
  onPreviewReview,
  onReviewSubmitted,
  onRefreshBoard,
  onAuthRequired,
}: CardModalProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [descriptionTab, setDescriptionTab] = useState<'write' | 'preview'>('write');
  const [requiresApproval, setRequiresApproval] = useState(card.requires_approval === true);
  const [draftTitle, setDraftTitle] = useState(card.title);
  const [draftDescription, setDraftDescription] = useState(card.description);
  const [draftPriority, setDraftPriority] = useState<Priority>(card.priority);
  const [draftDepartment, setDraftDepartment] = useState<string>(card.department ?? '');
  const [draftTargetRelease, setDraftTargetRelease] = useState<string>(
    card.target_release ?? '',
  );
  const [draftSemverBump, setDraftSemverBump] = useState<SemverBump>(card.semver_bump);
  const [draftTagsRaw, setDraftTagsRaw] = useState<string>(card.tags.join(', '));
  const [draftColumn, setDraftColumn] = useState<CardColumn>(card.column);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editConflict, setEditConflict] = useState(false);

  const [comments, setComments] = useState<CardComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentBody, setCommentBody] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [sendingFeedback, setSendingFeedback] = useState(false);
  const [commentActionError, setCommentActionError] = useState<string | null>(null);
  const [commentConflict, setCommentConflict] = useState(false);

  const [reviewNote, setReviewNote] = useState('');
  const [submittingReview, setSubmittingReview] = useState<'approve' | 'deny' | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewConflict, setReviewConflict] = useState(false);

  const [releasingLease, setReleasingLease] = useState(false);
  const [leaseError, setLeaseError] = useState<string | null>(null);
  const [leaseConflict, setLeaseConflict] = useState(false);

  const syncDraftFromCard = useCallback((source: BoardCardView) => {
    setRequiresApproval(source.requires_approval === true);
    setDraftTitle(source.title);
    setDraftDescription(source.description);
    setDraftPriority(source.priority);
    setDraftDepartment(source.department ?? '');
    setDraftTargetRelease(source.target_release ?? '');
    setDraftSemverBump(source.semver_bump);
    setDraftTagsRaw(source.tags.join(', '));
    setDraftColumn(source.column);
  }, []);

  useEffect(() => {
    setIsEditing(false);
    setDescriptionTab('write');
    setEditError(null);
    setEditConflict(false);
    setCommentActionError(null);
    setCommentConflict(false);
    setReviewNote('');
    setSubmittingReview(null);
    setReviewError(null);
    setReviewConflict(false);
    setReleasingLease(false);
    setLeaseError(null);
    setLeaseConflict(false);
    syncDraftFromCard(card);
    // Reset edit state only when switching to a different card ID
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id]);

  useEffect(() => {
    if (!isEditing) {
      syncDraftFromCard(card);
    }
  }, [card, isEditing, syncDraftFromCard]);

  const loadComments = useCallback(async () => {
    if (isPreviewMode) {
      return;
    }
    setCommentsLoading(true);
    setCommentsError(null);
    try {
      const list = await fetchCardComments(
        apiBaseUrl,
        card.id,
        projectId,
        authToken,
      );
      setComments(list);
    } catch (err) {
      setCommentsError(
        err instanceof Error ? err.message : 'Failed to load comments',
      );
    } finally {
      setCommentsLoading(false);
    }
  }, [apiBaseUrl, authToken, card.id, isPreviewMode, projectId]);

  useEffect(() => {
    if (isPreviewMode) {
      setComments([]);
      setCommentsError(null);
      setCommentsLoading(false);
      return;
    }
    void loadComments();
  }, [card.id, isPreviewMode, latestEventSeq, loadComments, projectId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const departmentOptions = useMemo(() => {
    const ids = new Set<string>(['core', 'qa', 'art', 'sound', 'release']);
    for (const dept of departments) {
      ids.add(dept.id);
    }
    if (card.department) {
      ids.add(card.department);
    }
    if (draftDepartment.trim().length > 0) {
      ids.add(draftDepartment.trim());
    }
    return Array.from(ids);
  }, [card.department, departments, draftDepartment]);

  const editableColumns = useMemo<CardColumn[]>(() => {
    const cols: CardColumn[] = [...CARD_STATES];
    if (!cols.includes(card.column)) {
      cols.unshift(card.column);
    }
    return cols;
  }, [card.column]);

  const runWithAuth = useCallback(
    <T,>(
      operation: (token: string) => Promise<T>,
      authPromptNotice: string,
    ): Promise<T> => {
      if (executeWithAuthRecovery) {
        return executeWithAuthRecovery(operation, { authPromptNotice });
      }
      return operation(authToken);
    },
    [authToken, executeWithAuthRecovery],
  );

  const handleSaveEdit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedTitle = draftTitle.trim();
    if (trimmedTitle.length === 0) {
      setEditError('Title is required.');
      return;
    }

    const parsedTags = draftTagsRaw
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    const nextDepartment =
      draftDepartment.trim().length > 0 ? draftDepartment.trim() : null;
    const nextTargetRelease =
      draftTargetRelease.trim().length > 0 ? draftTargetRelease.trim() : null;

    setSavingEdit(true);
    setEditError(null);
    setEditConflict(false);

    if (draftColumn === 'done' && card.column !== 'done' && (requiresApproval || card.requires_approval)) {
      setEditError('Save your changes, then use Review and approve the card before moving it to Done.');
      setSavingEdit(false);
      return;
    }
    if (isPreviewMode) {
      const updatedPreview: BoardCardView = {
        ...card,
        title: trimmedTitle,
        description: draftDescription,
        priority: draftPriority,
        department: nextDepartment,
        target_release: nextTargetRelease,
        semver_bump: draftSemverBump,
        tags: parsedTags,
        column: draftColumn,
        requires_approval: requiresApproval,
        version: card.version + 1,
        updated_at: new Date().toISOString(),
      };
      onCardUpdated?.(updatedPreview);
      setIsEditing(false);
      setSavingEdit(false);
      return;
    }

    try {
      const result = await runWithAuth(
        (token) =>
          patchCardWithOcc(
            { baseUrl: apiBaseUrl, token, projectId },
            card.id,
            {
              expected_version: card.version,
              title: trimmedTitle,
              description: draftDescription,
              priority: draftPriority,
              department: nextDepartment,
              target_release: nextTargetRelease,
              semver_bump: draftSemverBump,
              tags: parsedTags,
              column: draftColumn,
              ...(requiresApproval !== (card.requires_approval === true) ? { requires_approval: requiresApproval } : {}),
            },
            projectId,
          ),
        'Bearer token required to save card edits.',
      );
      const updatedView = cardToView(result.card, {
        blocked_by: card.blocked_by,
        active_lease_agent_id: card.active_lease_agent_id,
        lease: card.lease,
        latest_receipt: card.latest_receipt,
        latest_artifact: card.latest_artifact,
      });
      onCardUpdated?.(updatedView, result.event);
      setIsEditing(false);
    } catch (err) {
      if (err instanceof ApiRequestError && err.statusCode === 401) {
        onAuthRequired?.('Bearer token required to save card edits.');
        setEditError('Authentication required (401). Set Bearer token and retry.');
      } else if (
        err instanceof ApiRequestError &&
        (err.statusCode === 412 || err.code === 'VERSION_CONFLICT')
      ) {
        setEditConflict(true);
        setEditError(
          `Version conflict (412): expected v${String(card.version)}, but card changed on server. Refresh latest state and retry.`,
        );
      } else {
        setEditError(err instanceof Error ? err.message : 'Failed to update card');
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleRefreshAfterConflict = async () => {
    setEditConflict(false);
    setEditError(null);
    setCommentConflict(false);
    setCommentActionError(null);
    setReviewConflict(false);
    setReviewError(null);
    setLeaseConflict(false);
    setLeaseError(null);
    await onRefreshBoard?.();
    await loadComments();
  };

  const handleSubmitReview = async (decision: 'approve' | 'deny') => {
    if (isPreviewMode) {
      await onPreviewReview?.(card, decision, reviewNote.trim());
      setReviewNote('');
      return;
    }
    if (submittingReview !== null) {
      return;
    }
    const trimmedNote = reviewNote.trim();
    setSubmittingReview(decision);
    setReviewError(null);
    setReviewConflict(false);

    try {
      const result = await runWithAuth(
        (token) =>
          submitCardReview(
            apiBaseUrl,
            card.id,
            {
              decision,
              ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
              expected_version: card.version,
            },
            token,
            projectId,
          ),
        'Bearer token required to submit a card review.',
      );
      setComments((prev) =>
        prev.some((c) => c.id === result.comment.id)
          ? prev
          : [...prev, result.comment],
      );
      setReviewNote('');
      const keepLease = result.card.column === 'in_progress' || result.card.column === 'review';
      const updatedView: BoardCardView = {
        ...result.card,
        blocked_by: card.blocked_by,
        active_lease_agent_id: keepLease ? card.active_lease_agent_id : null,
        lease: keepLease ? card.lease : null,
        latest_receipt: card.latest_receipt,
        latest_artifact: card.latest_artifact,
        review_verdict: result.verdict,
        needs_agent_sync: true,
      };
      onCardUpdated?.(updatedView);
      onReviewSubmitted?.(result);
      await onRefreshBoard?.();
    } catch (err) {
      if (err instanceof ApiRequestError && err.statusCode === 401) {
        onAuthRequired?.('Bearer token required to submit a card review.');
        setReviewError(
          'Authentication required (401). Set Bearer token and retry.',
        );
      } else if (
        err instanceof ApiRequestError &&
        (err.statusCode === 412 || err.code === 'VERSION_CONFLICT')
      ) {
        setReviewConflict(true);
        setReviewError(
          `Version conflict (412): expected v${String(card.version)}, but card changed on server. Refresh latest state and retry.`,
        );
      } else {
        setReviewError(
          err instanceof Error ? err.message : 'Failed to submit review',
        );
      }
    } finally {
      setSubmittingReview(null);
    }
  };

  const handleReleaseLease = async () => {
    if (
      isPreviewMode ||
      releasingLease ||
      (!card.lease && !card.active_lease_agent_id)
    ) {
      return;
    }
    setReleasingLease(true);
    setLeaseError(null);
    setLeaseConflict(false);

    try {
      const result = await runWithAuth(
        (token) =>
          releaseCardLease(
            apiBaseUrl,
            card.id,
            {
              target_column: 'ready',
              reason: 'Operator released lease from Ops Board',
              expected_version: card.version,
            },
            token,
            projectId,
          ),
        'Bearer token required to release card lease.',
      );
      onCardUpdated?.({
        ...card,
        column: result.column,
        version: result.version,
        active_lease_agent_id: null,
        lease: null,
        updated_at: new Date().toISOString(),
      });
      await onRefreshBoard?.();
    } catch (err) {
      if (err instanceof ApiRequestError && err.statusCode === 401) {
        onAuthRequired?.('Bearer token required to release card lease.');
        setLeaseError('Authentication required (401). Set Bearer token and retry.');
      } else if (
        err instanceof ApiRequestError &&
        (err.statusCode === 412 || err.code === 'VERSION_CONFLICT')
      ) {
        setLeaseConflict(true);
        setLeaseError(
          `Version conflict (412): expected v${String(card.version)}, but card changed on server. Refresh latest state and retry.`,
        );
      } else {
        setLeaseError(
          err instanceof Error ? err.message : 'Failed to release lease',
        );
      }
    } finally {
      setReleasingLease(false);
    }
  };

  const handlePostComment = async () => {
    const trimmed = commentBody.trim();
    if (trimmed.length === 0) {
      return;
    }
    setPostingComment(true);
    setCommentActionError(null);
    setCommentConflict(false);

    if (isPreviewMode) {
      const syntheticComment: CardComment = {
        id: `cmt_demo_${String(Date.now())}`,
        card_id: card.id,
        author_type: 'user',
        author_id: DEFAULT_OPERATOR_ACTOR.actor_id,
        body: trimmed,
        kind: 'note',
        event_seq: latestEventSeq + comments.length + 1,
        created_at: new Date().toISOString(),
      };
      setComments((prev) => [...prev, syntheticComment]);
      setCommentBody('');
      setPostingComment(false);
      return;
    }

    try {
      const res = await runWithAuth(
        (token) =>
          postCardComment(
            apiBaseUrl,
            card.id,
            token,
            {
              body: trimmed,
              kind: 'note',
              actor: DEFAULT_OPERATOR_ACTOR,
            },
            projectId,
          ),
        'Bearer token required to post card comments.',
      );
      setComments((prev) =>
        prev.some((c) => c.id === res.comment.id) ? prev : [...prev, res.comment],
      );
      setCommentBody('');
    } catch (err) {
      if (err instanceof ApiRequestError && err.statusCode === 401) {
        onAuthRequired?.('Bearer token required to post card comments.');
        setCommentActionError('Authentication required (401). Set Bearer token and retry.');
      } else {
        setCommentActionError(
          err instanceof Error ? err.message : 'Failed to post comment',
        );
      }
    } finally {
      setPostingComment(false);
    }
  };

  const handleSendBackWithFeedback = async () => {
    const trimmed = commentBody.trim();
    if (trimmed.length === 0) {
      setCommentActionError('Enter feedback text before sending card back to Ready.');
      return;
    }
    setSendingFeedback(true);
    setCommentActionError(null);
    setCommentConflict(false);

    if (isPreviewMode) {
      const nowIso = new Date().toISOString();
      const syntheticComment: CardComment = {
        id: `fb_demo_${String(Date.now())}`,
        card_id: card.id,
        author_type: 'user',
        author_id: DEFAULT_OPERATOR_ACTOR.actor_id,
        body: trimmed,
        kind: 'review_note',
        event_seq: latestEventSeq + comments.length + 1,
        created_at: nowIso,
      };
      setComments((prev) => [...prev, syntheticComment]);
      setCommentBody('');
      onCardUpdated?.({
        ...card,
        column: 'ready',
        lease: null,
        active_lease_agent_id: null,
        version: card.version + 1,
        updated_at: nowIso,
      });
      setSendingFeedback(false);
      return;
    }

    try {
      const result = await runWithAuth(
        (token) =>
          sendCardFeedback(
            apiBaseUrl,
            card.id,
            token,
            {
              body: trimmed,
              expected_version: card.version,
              actor: DEFAULT_OPERATOR_ACTOR,
            },
            projectId,
          ),
        'Bearer token required to send feedback.',
      );
      setComments((prev) =>
        prev.some((c) => c.id === result.comment.id) ? prev : [...prev, result.comment],
      );
      setCommentBody('');
      const updatedView = cardToView(result.card, {
        blocked_by: card.blocked_by,
        active_lease_agent_id: null,
        lease: null,
        latest_receipt: card.latest_receipt,
        latest_artifact: card.latest_artifact,
      });
      onCardUpdated?.(updatedView);
      await onRefreshBoard?.();
    } catch (err) {
      if (err instanceof ApiRequestError && err.statusCode === 401) {
        onAuthRequired?.('Bearer token required to send feedback.');
        setCommentActionError('Authentication required (401). Set Bearer token and retry.');
      } else if (
        err instanceof ApiRequestError &&
        (err.statusCode === 412 || err.code === 'VERSION_CONFLICT')
      ) {
        setCommentConflict(true);
        setCommentActionError(
          `Version conflict (412): expected v${String(card.version)}, but card changed on server. Refresh latest state and retry.`,
        );
      } else {
        setCommentActionError(
          err instanceof Error ? err.message : 'Failed to send feedback',
        );
      }
    } finally {
      setSendingFeedback(false);
    }
  };

  const deptColor = resolveDepartmentColor(card.department);
  const priorityStyle = getPriorityBadgeStyle(card.priority);
  const leaseCountdown = card.lease
    ? computeLeaseCountdown(card.lease.lease_expires_at, nowMs)
    : null;
  const metricsCard: WorkMetricsCardInput = workMetrics
    ? { ...card, ...workMetrics }
    : card;
  const showCompletionSummary = hasCardWorkMetricsOrSummary(metricsCard);

  const reviewDecision = useMemo(() => extractCardReviewDecision(card), [card]);
  const effectiveReviewVerdict =
    reviewDecision?.verdict ?? card.review_verdict ?? null;
  const showDeniedSyncBanner =
    (card.column === 'in_progress' || card.column === 'ready') &&
    reviewDecision?.verdict === 'denied' &&
    card.needs_agent_sync === true;

  const base = apiBaseUrl.trim().endsWith('/')
    ? apiBaseUrl.trim().slice(0, -1)
    : apiBaseUrl.trim();
  const canSendBack = card.column === 'review' || card.column === 'blocked';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Card ${card.id}: ${card.title}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bh-scrim)] p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-md border border-[var(--bh-border-strong)] bg-[var(--bh-bg-surface)] shadow-2xl">
        <header className="flex items-start justify-between gap-4 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-5 py-4">
          <div className="min-w-0 space-y-2">
            <div
              className="flex flex-wrap items-center gap-2 text-xs"
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 font-medium text-[var(--bh-text-primary)] tabular-nums">
                {card.id}
              </span>
              <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[var(--bh-text-secondary)] tabular-nums">
                v{String(card.version)}
              </span>
              <span
                className="whitespace-nowrap shrink-0 rounded border px-2 py-0.5 font-medium tabular-nums"
                style={priorityStyle}
              >
                {card.priority}
              </span>
              {card.department && (
                <span
                  className="inline-flex whitespace-nowrap shrink-0 items-center gap-1.5 rounded border px-2 py-0.5 uppercase tabular-nums"
                  style={{
                    borderColor: `color-mix(in srgb, ${deptColor} 40%, transparent)`,
                    backgroundColor: `color-mix(in srgb, ${deptColor} 14%, transparent)`,
                    color: deptColor,
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: deptColor }}
                  />
                  {card.department}
                </span>
              )}
              {card.semver_bump !== 'none' && (
                <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[var(--bh-text-secondary)]">
                  semver:{card.semver_bump}
                </span>
              )}
              {card.target_release && (
                <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[var(--bh-dept-release)] tabular-nums">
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

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (isEditing) {
                  setIsEditing(false);
                  setEditError(null);
                  setEditConflict(false);
                  syncDraftFromCard(card);
                } else {
                  syncDraftFromCard(card);
                  setEditError(null);
                  setEditConflict(false);
                  setIsEditing(true);
                }
              }}
              className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs transition-colors ${
                isEditing
                  ? 'border-[var(--bh-dept-qa)] bg-[color-mix(in_srgb,var(--bh-dept-qa)_14%,transparent)] text-[var(--bh-dept-qa)]'
                  : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
              }`}
              style={{ fontFamily: 'var(--bh-font-mono)' }}
            >
              <Pencil className="h-3 w-3" />
              {isEditing ? 'Cancel Edit' : 'Edit'}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close card modal"
              className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {isEditing ? (
            <form
              onSubmit={(e) => void handleSaveEdit(e)}
              className="space-y-4 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-4 text-xs"
            >
              <div
                className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] pb-2 text-xs"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <span className="font-medium uppercase tracking-wider text-[var(--bh-dept-core)]">
                  Editing {card.id} (OCC v{String(card.version)})
                </span>
                <span className="text-[var(--bh-text-muted)] tabular-nums">
                  expected_version = {String(card.version)}
                </span>
              </div>

              {editError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-3 py-2 text-[var(--bh-state-blocked)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <span>{editError}</span>
                  {editConflict && onRefreshBoard && (
                    <button
                      type="button"
                      onClick={() => void handleRefreshAfterConflict()}
                      className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-blocked)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs font-medium text-[var(--bh-text-primary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Refresh Latest
                    </button>
                  )}
                </div>
              )}

              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                  Title *
                </span>
                <input
                  type="text"
                  required
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-sm text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                />
              </label>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                    Description (Markdown)
                  </span>
                  <div
                    className="inline-flex rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-0.5 text-[10px]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <button
                      type="button"
                      onClick={() => setDescriptionTab('write')}
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                        descriptionTab === 'write'
                          ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                          : 'text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                      }`}
                    >
                      <Pencil className="h-2.5 w-2.5" />
                      Write
                    </button>
                    <button
                      type="button"
                      onClick={() => setDescriptionTab('preview')}
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                        descriptionTab === 'preview'
                          ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                          : 'text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                      }`}
                    >
                      <Eye className="h-2.5 w-2.5" />
                      Preview
                    </button>
                  </div>
                </div>

                {descriptionTab === 'write' ? (
                  <textarea
                    rows={6}
                    value={draftDescription}
                    onChange={(e) => setDraftDescription(e.target.value)}
                    placeholder="Supports headings, checklists (- [ ]), code blocks, tables, and https:// links..."
                    className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  />
                ) : (
                  <div className="min-h-[120px] rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-3">
                    {draftDescription.trim().length > 0 ? (
                      <MarkdownView content={draftDescription} />
                    ) : (
                      <span className="text-xs text-[var(--bh-text-muted)]">
                        Nothing to preview.
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                    Column
                  </span>
                  <select
                    value={draftColumn}
                    onChange={(e) => setDraftColumn(e.target.value as CardColumn)}
                    className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {editableColumns.map((col) => (
                      <option key={col} value={col}>
                        {COLUMN_LABELS[col]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                    Priority
                  </span>
                  <select
                    value={draftPriority}
                    onChange={(e) => setDraftPriority(e.target.value as Priority)}
                    className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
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
                    value={draftDepartment}
                    onChange={(e) => setDraftDepartment(e.target.value)}
                    className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    {departmentOptions.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                    <option value="">none</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                    Semver Bump
                  </span>
                  <select
                    value={draftSemverBump}
                    onChange={(e) => setDraftSemverBump(e.target.value as SemverBump)}
                    className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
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
                    Target Release
                  </span>
                  <input
                    type="text"
                    value={draftTargetRelease}
                    onChange={(e) => setDraftTargetRelease(e.target.value)}
                    placeholder="v0.2.0"
                    className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                    Tags (comma-separated)
                  </span>
                  <input
                    type="text"
                    value={draftTagsRaw}
                    onChange={(e) => setDraftTagsRaw(e.target.value)}
                    placeholder="ui, sse, occ"
                    className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  />
                </label>
              </div>

              <ApprovalOption checked={requiresApproval} onChange={setRequiresApproval} />
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setIsEditing(false);
                    setEditError(null);
                    setEditConflict(false);
                    syncDraftFromCard(card);
                  }}
                  className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-1.5 text-xs text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit || draftTitle.trim().length === 0}
                  className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[var(--bh-dept-core)] px-3.5 py-1.5 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" />
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          ) : (
            <>
              {card.column === 'review' && (
                <section
                  aria-label="Human Review"
                  data-testid="card-human-review-panel"
                  className="space-y-3 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3
                      className="text-xs font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      Human Review
                    </h3>

                    {effectiveReviewVerdict === 'approved' ? (
                      <span
                        className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_14%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--bh-state-todo)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                        Approved — Surfaced to Agent
                      </span>
                    ) : effectiveReviewVerdict === 'denied' ? (
                      <span
                        className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--bh-state-blocked)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        <XCircle className="h-3 w-3 shrink-0" />
                        Denied
                      </span>
                    ) : (
                      <span
                        className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded border border-[var(--bh-state-review)] bg-[color-mix(in_srgb,var(--bh-state-review)_14%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--bh-state-review)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        Awaiting Review
                      </span>
                    )}
                  </div>

                  {reviewDecision && (
                    <div
                      className="space-y-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--bh-text-secondary)]">
                        <span>
                          Reviewer:{' '}
                          <strong className="font-medium text-[var(--bh-text-primary)]">
                            {reviewDecision.reviewer_id}
                          </strong>
                        </span>
                        <span className="text-xs text-[var(--bh-text-muted)] tabular-nums">
                          {formatCommentTimestamp(reviewDecision.decided_at)}
                        </span>
                      </div>
                      {reviewDecision.note && (
                        <p className="text-xs text-[var(--bh-text-primary)]">
                          {reviewDecision.note}
                        </p>
                      )}
                    </div>
                  )}

                  {reviewError && (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-3 py-2 text-xs text-[var(--bh-state-blocked)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      <span>{reviewError}</span>
                      {reviewConflict && onRefreshBoard && (
                        <button
                          type="button"
                          onClick={() => void handleRefreshAfterConflict()}
                          className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-blocked)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs font-medium text-[var(--bh-text-primary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)]"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Refresh Latest
                        </button>
                      )}
                    </div>
                  )}

                  <textarea
                    rows={2}
                    value={reviewNote}
                    disabled={(isPreviewMode && !onPreviewReview) || submittingReview !== null}
                    onChange={(e) => setReviewNote(e.target.value)}
                    placeholder="Optional approval note or reason for denial (sent directly to agent inbox)..."
                    aria-label="Human review note"
                    className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs text-[var(--bh-text-primary)] placeholder:text-[var(--bh-text-muted)] outline-none focus:border-[var(--bh-dept-core)] disabled:opacity-50"
                  />

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={(isPreviewMode && !onPreviewReview) || submittingReview !== null}
                      onClick={() => void handleSubmitReview('deny')}
                      className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--bh-state-blocked)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-blocked)_24%,transparent)] disabled:opacity-50"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      {submittingReview === 'deny' ? 'Denying...' : 'Deny'}
                    </button>

                    <button
                      type="button"
                      disabled={(isPreviewMode && !onPreviewReview) || submittingReview !== null}
                      onClick={() => void handleSubmitReview('approve')}
                      className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[var(--bh-dept-core)] px-3.5 py-1.5 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {submittingReview === 'approve' ? 'Approving...' : 'Approve'}
                    </button>
                  </div>
                </section>
              )}

              {showDeniedSyncBanner && reviewDecision && (
                <section
                  aria-label="Review Denied Waiting for Agent Sync"
                  data-testid="card-review-denied-sync-banner"
                  className="space-y-1 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_10%,transparent)] px-3.5 py-2.5 text-xs"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--bh-state-blocked)]">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <XCircle className="h-3.5 w-3.5 shrink-0" />
                      Review Denied — Waiting for Agent Sync
                    </span>
                    <span className="text-xs text-[var(--bh-text-muted)] tabular-nums">
                      {reviewDecision.reviewer_id} ·{' '}
                      {formatCommentTimestamp(reviewDecision.decided_at)}
                    </span>
                  </div>
                  {reviewDecision.note && (
                    <p className="text-xs text-[var(--bh-text-primary)]">
                      {reviewDecision.note}
                    </p>
                  )}
                </section>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3.5 py-2.5">
                <div className="flex items-center gap-2">
                  <Layers className="h-3.5 w-3.5 text-[var(--bh-text-muted)]" />
                  <span
                    className="text-xs uppercase tracking-wider text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    Column
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CARD_STATES.map((col) => {
                    const active = card.column === col;
                    return (
                      <button
                        key={col}
                        type="button"
                        disabled={active}
                        onClick={() => onMoveColumn(card, col)}
                        className={`rounded border px-2.5 py-1 text-xs transition-colors ${
                          active
                            ? 'border-[var(--bh-dept-core)] bg-[color-mix(in_srgb,var(--bh-dept-core)_16%,transparent)] text-[var(--bh-text-primary)]'
                            : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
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
                {card.description.trim().length > 0 ? (
                  <MarkdownView content={card.description} />
                ) : (
                  <p className="text-sm leading-relaxed text-[var(--bh-text-muted)]">
                    No description provided.
                  </p>
                )}
              </section>
            </>
          )}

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
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
                  Lease & Reclaim Budget
                </div>
                {(card.lease || card.active_lease_agent_id) && !isPreviewMode && !isEditing && (
                  <button
                    type="button"
                    data-testid="card-release-lease-btn"
                    disabled={releasingLease}
                    onClick={() => void handleReleaseLease()}
                    className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-review)] bg-[color-mix(in_srgb,var(--bh-state-review)_14%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--bh-state-review)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-review)_24%,transparent)] disabled:opacity-50"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <RotateCcw className="h-2.5 w-2.5" />
                    {releasingLease ? 'Releasing...' : 'Release Lease'}
                  </button>
                )}
              </div>
              {card.lease && leaseCountdown ? (
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
                    <span className="text-[var(--bh-text-primary)]">
                      <span
                        title={`${agentNames?.get(card.lease.agent_id) ?? resolveDisplayName(card.lease.agent_id, card.lease.agent_id)} · ${resolveRoleLabel(card.lease.agent_id)}`}
                      >
                        {agentNames?.get(card.lease.agent_id) ?? resolveDisplayName(card.lease.agent_id, card.lease.agent_id)}
                      </span>
                    </span>
                    <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-xs tabular-nums">
                      fence #{String(card.lease.lease_token)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-xs tabular-nums">
                    <Clock className="h-3 w-3 text-[var(--bh-text-muted)]" />
                    <span
                      style={{
                        color: leaseCountdown.urgent
                          ? 'var(--bh-state-blocked)'
                          : 'var(--bh-state-todo)',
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
                <div className="text-xs text-[var(--bh-text-muted)]">
                  {card.active_lease_agent_id
                    ? `Claimed by ${agentNames?.get(card.active_lease_agent_id) ?? resolveDisplayName(card.active_lease_agent_id, card.active_lease_agent_id)}`
                    : 'No active lease'}
                </div>
              )}

              <div className="flex items-center gap-2 text-xs tabular-nums text-[var(--bh-text-secondary)]">
                <AlertOctagon className="h-3 w-3 text-[var(--bh-text-muted)]" />
                reclaims {String(card.reclaim_count)}/{String(card.max_reclaims)}
                {card.max_reclaims > 0 && card.reclaim_count >= card.max_reclaims && (
                  <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-1.5 py-0.5 text-xs text-[var(--bh-state-blocked)]">
                    DEAD-LETTERED
                  </span>
                )}
              </div>
              {leaseError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-2.5 py-1.5 text-xs text-[var(--bh-state-blocked)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <span>{leaseError}</span>
                  {leaseConflict && onRefreshBoard && (
                    <button
                      type="button"
                      onClick={() => void handleRefreshAfterConflict()}
                      className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-blocked)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-xs text-[var(--bh-text-primary)] hover:border-[var(--bh-dept-core)] hover:bg-[var(--bh-surface-hover)]"
                    >
                      <RefreshCw className="h-2.5 w-2.5" />
                      Refresh
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>

          {(() => {
            const progressHistory =
              progress?.history.slice(0, PROGRESS_HISTORY_LIMIT) ?? [];
            if (progressHistory.length === 0) {
              return null;
            }
            const progressAgentId =
              card.lease?.agent_id ?? card.active_lease_agent_id;
            const progressAgentName = progressAgentId
              ? (agentNames?.get(progressAgentId) ?? progressAgentId)
              : null;

            return (
              <section
                aria-label="Progress Timeline"
                data-testid="card-progress-timeline"
                className="space-y-2.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3
                    className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <Activity className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
                    <span>Progress Timeline</span>
                  </h3>
                  <span
                    className="text-xs text-[var(--bh-text-muted)] tabular-nums"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    Last {String(progressHistory.length)}
                  </span>
                </div>

                <ol className="space-y-2">
                  {progressHistory.map((entry, idx) => (
                    <li
                      key={`${entry.at}-${String(idx)}`}
                      className="flex flex-col gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs"
                    >
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 text-xs"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          {entry.source === 'system' ? (
                            <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-state-doing)] bg-[color-mix(in_srgb,var(--bh-state-doing)_12%,transparent)] px-1.5 py-0.5 text-xs font-medium uppercase text-[var(--bh-state-doing)]">
                              system
                            </span>
                          ) : (
                            progressAgentName && (
                              <span
                                className="font-medium text-[var(--bh-text-primary)]"
                                title={progressAgentId ?? undefined}
                              >
                                {progressAgentName}
                              </span>
                            )
                          )}
                          {entry.percent !== null && (
                            <span className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-state-todo)] bg-[color-mix(in_srgb,var(--bh-state-todo)_12%,transparent)] px-1.5 py-0.5 font-medium text-[var(--bh-state-todo)] tabular-nums">
                              {String(entry.percent)}%
                            </span>
                          )}
                        </div>
                        <time
                          dateTime={entry.at}
                          title={entry.at}
                          className="text-[var(--bh-text-muted)] tabular-nums"
                        >
                          {formatProgressTimestamp(entry.at)}
                        </time>
                      </div>
                      <p className="text-xs leading-snug text-[var(--bh-text-secondary)]">
                        {entry.summary}
                      </p>
                    </li>
                  ))}
                </ol>
              </section>
            );
          })()}

          {showCompletionSummary && (
            <CardCompletionSummaryPanel card={metricsCard} />
          )}

          {(card.blocked_by.length > 0 || card.tags.length > 0) && (
            <section className="flex flex-wrap gap-4">
              {card.blocked_by.length > 0 && (
                <div className="space-y-1.5">
                  <div
                    className="inline-flex items-center gap-1 text-xs uppercase tracking-wider text-[var(--bh-text-muted)]"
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
                        className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_12%,transparent)] px-2 py-0.5 text-xs text-[var(--bh-state-blocked)] hover:bg-[color-mix(in_srgb,var(--bh-state-blocked)_20%,transparent)] tabular-nums"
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
                    className="inline-flex items-center gap-1 text-xs uppercase tracking-wider text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <Tag className="h-3 w-3" /> Tags
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {card.tags.map((tag) => (
                      <span
                        key={tag}
                        className="whitespace-nowrap shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-xs text-[var(--bh-text-secondary)]"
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

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3
                className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <MessageSquare className="h-3.5 w-3.5" /> Comments &amp; Agent Feedback (
                {String(comments.length)})
              </h3>
              {!isPreviewMode && (
                <button
                  type="button"
                  onClick={() => void loadComments()}
                  disabled={commentsLoading}
                  className="inline-flex items-center gap-1 text-xs text-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <RefreshCw className={`h-3 w-3 ${commentsLoading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              )}
            </div>

            {commentsError && (
              <div
                className="rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_12%,transparent)] px-3 py-2 text-xs text-[var(--bh-state-blocked)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                {commentsError}
              </div>
            )}

            {commentsLoading && comments.length === 0 ? (
              <div
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-3 text-xs text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                Loading comments...
              </div>
            ) : comments.length === 0 ? (
              <div
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-3 text-xs text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                No comments or feedback recorded yet.
              </div>
            ) : (
              <div className="space-y-2">
                {comments.map((comment) => {
                  const badge = COMMENT_ACTOR_BADGE_TOKENS[comment.author_type];
                  return (
                    <article
                      key={comment.id}
                      className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3"
                    >
                      <div
                        className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10px]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium uppercase"
                            style={{
                              backgroundColor: badge.bg,
                              color: badge.text,
                              borderColor: badge.border,
                            }}
                          >
                            <CommentActorIcon actorType={comment.author_type} />
                            {comment.author_type.toUpperCase()}
                          </span>
                          <span className="font-medium text-[var(--bh-text-primary)]">
                            {comment.author_id}
                          </span>
                          <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[var(--bh-text-secondary)]">
                            {comment.kind}
                          </span>
                        </div>
                        <span className="text-[var(--bh-text-muted)] tabular-nums">
                          {formatCommentTimestamp(comment.created_at)}
                        </span>
                      </div>
                      <MarkdownView content={comment.body} compact />
                    </article>
                  );
                })}
              </div>
            )}

            <div className="space-y-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
              {commentActionError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-3 py-2 text-xs text-[var(--bh-state-blocked)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <span>{commentActionError}</span>
                  {commentConflict && onRefreshBoard && (
                    <button
                      type="button"
                      onClick={() => void handleRefreshAfterConflict()}
                      className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-blocked)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs font-medium text-[var(--bh-text-primary)] hover:bg-[var(--bh-surface-hover)]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Refresh Latest
                    </button>
                  )}
                </div>
              )}

              <textarea
                rows={3}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="Add comment or review feedback (Markdown supported)..."
                aria-label="Comment or feedback body"
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs text-[var(--bh-text-primary)] placeholder:text-[var(--bh-text-muted)] outline-none focus:border-[var(--bh-dept-core)]"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className="text-xs text-[var(--bh-text-muted)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  Markdown supported · two-way agent inbox sync
                </span>

                <div className="flex flex-wrap items-center gap-2">
                  {canSendBack && (
                    <button
                      type="button"
                      disabled={
                        sendingFeedback ||
                        postingComment ||
                        commentBody.trim().length === 0
                      }
                      onClick={() => void handleSendBackWithFeedback()}
                      className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-state-review)] bg-[color-mix(in_srgb,var(--bh-state-review)_14%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--bh-state-review)] transition-colors hover:bg-[color-mix(in_srgb,var(--bh-state-review)_22%,transparent)] disabled:opacity-50"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {sendingFeedback ? 'Sending...' : 'Send Back with Feedback'}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={
                      postingComment ||
                      sendingFeedback ||
                      commentBody.trim().length === 0
                    }
                    onClick={() => void handlePostComment()}
                    className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[var(--bh-dept-core)] px-3 py-1.5 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <Send className="h-3.5 w-3.5" />
                    {postingComment ? 'Posting...' : 'Post Comment'}
                  </button>
                </div>
              </div>
            </div>
          </section>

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
                  const artifactHref = buildProjectScopedUrl(
                    `${base}/api/artifacts/${encodeURIComponent(art.id)}`,
                    projectId,
                  );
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
  groups?: ReadonlyArray<Group> | undefined;
  initialGroupId?: string | null | undefined;
  submitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (payload: CreateCardPayload) => Promise<void>;
}

export function NewCardModal({
  departments,
  groups = [],
  initialGroupId = null,
  submitting,
  errorMessage,
  onClose,
  onSubmit,
}: NewCardModalProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [column, setColumn] = useState<CardColumn>('backlog');
  const [requiresApproval, setRequiresApproval] = useState(false);
  const [priority, setPriority] = useState<Priority>('P1');
  const [department, setDepartment] = useState<string>('core');
  const [groupId, setGroupId] = useState<string>(initialGroupId ?? '');
  const [repo, setRepo] = useState('bates');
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
      requires_approval: requiresApproval,
      priority,
      department: department.trim().length > 0 ? department.trim() : null,
      repo: repo.trim().length > 0 ? repo.trim() : null,
      target_release: targetRelease.trim().length > 0 ? targetRelease.trim() : null,
      semver_bump: semverBump,
      group_id: groupId.trim().length > 0 ? groupId.trim() : null,
      tags: tags.length > 0 ? tags : undefined,
      depends_on: dependsOn.length > 0 ? dependsOn : undefined,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Create New Card"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bh-scrim)] p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg overflow-hidden rounded-md border border-[var(--bh-border-strong)] bg-[var(--bh-bg-surface)] shadow-2xl"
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
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1 text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-5 text-xs">
          {errorMessage && (
            <div
              className="rounded border border-[var(--bh-state-blocked)] bg-[color-mix(in_srgb,var(--bh-state-blocked)_14%,transparent)] px-3 py-2 text-[var(--bh-state-blocked)]"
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
                {CARD_STATES.map((c) => (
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

          {groups.length > 0 && (
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[var(--bh-text-secondary)]">
                Group Lane
              </span>
              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <option value="">Ungrouped</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.prefix} · {g.name}
                  </option>
                ))}
              </select>
            </label>
          )}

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
          <ApprovalOption checked={requiresApproval} onChange={setRequiresApproval} />
          {column === 'done' && requiresApproval && (
            <p role="alert" className="text-xs text-[var(--bh-state-review)]">Choose an open state for a card requiring approval.</p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-1.5 text-xs text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || title.trim().length === 0 || (column === 'done' && requiresApproval)}
            className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-dept-core)] bg-[var(--bh-dept-core)] px-3.5 py-1.5 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            {submitting ? 'Creating...' : 'Create Card'}
          </button>
        </div>
      </form>
    </div>
  );
}
