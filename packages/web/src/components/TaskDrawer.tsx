import { conversationReceipts } from './acknowledgments.js';
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent } from 'react';
import type {
  Artifact,
  CardColumn,
  CardComment,
  CardDependency,
  EventRecord,
  Group,
  Priority,
  Receipt,
  SemverBump,
  TaskNote,
  TaskNoteKind,
  YoloMode,
} from '@bates/core';
import {
  Activity,
  AlertOctagon,
  Bot,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Clock,
  Cpu,
  Flame,
  GitBranch,
  ImagePlus,
  Link2,
  Lock,
  MessageSquare,
  OctagonAlert,
  Pause,
  Pencil,
  Play,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
  Unlink,
  User,
  X,
  XCircle,
} from 'lucide-react';
import {
  type AgentProgress,
  ApiRequestError,
  type BoardCardView,
  CARD_STATES,
  DEFAULT_OPERATOR_ACTOR,
  PROGRESS_HISTORY_LIMIT,
  type ReviewCardResponse,
  buildProjectScopedUrl,
  cardToView,
  computeLeaseCountdown,
  createCardNote,
  deleteCardNote,
  extractCardReviewDecision,
  fetchCardArtifacts,
  fetchCardComments,
  fetchCardNotes,
  patchCardWithOcc,
  postCardComment,
  releaseCardLease,
  sendCardFeedback,
  submitCardReview,
  updateCardNote,
  uploadCardArtifact,
} from '../api/client.js';
import type { ActorType } from '@bates/core';
import { resolveDisplayName, resolveRoleLabel } from '../studio/identity.js';
import { MarkdownView } from './MarkdownView.js';
import { ReceiptInspector } from './ReceiptInspector.js';
import { useSlideIn } from './motion.js';
import {
  CardCompletionSummaryPanel,
  type WorkMetricsCardInput,
} from './WorkMetricsBadge.js';

export interface TaskDrawerProps {
  card: BoardCardView & WorkMetricsCardInput;
  allCards: ReadonlyArray<BoardCardView>;
  groups: ReadonlyArray<Group>;
  dependencies: ReadonlyArray<CardDependency>;
  agentNames?: ReadonlyMap<string, string> | undefined;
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
  onMoveColumn: (card: BoardCardView, targetColumn: CardColumn) => void;
  onSelectCardId?: ((cardId: string) => void) | undefined;
  onCardUpdated?: ((card: BoardCardView, event?: EventRecord) => void) | undefined;
  onApproveProposal?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onWithdrawProposal?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onStartTask?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onFinishCard?: ((card: BoardCardView, summary: string) => Promise<void> | void) | undefined;
  onAskHuman?: ((card: BoardCardView, question: string) => Promise<void> | void) | undefined;
  onSetYoloMode?: ((card: BoardCardView, mode: YoloMode) => Promise<void> | void) | undefined;
  onAddDependency?: ((cardId: string, dependsOnId: string) => Promise<void> | void) | undefined;
  onRemoveDependency?: ((cardId: string, dependsOnId: string) => Promise<void> | void) | undefined;
  onPreviewReview?: (card: BoardCardView, decision: 'approve' | 'deny', note?: string) => Promise<void>;
  onReviewSubmitted?: ((result: ReviewCardResponse) => void) | undefined;
  onRefreshBoard?: (() => Promise<void> | void) | undefined;
  onAuthRequired?: ((notice: string) => void) | undefined;
}

const STATE_LABELS: Record<CardColumn, string> = {
  backlog: 'Proposed',
  ready: 'To do',
  in_progress: 'Doing',
  review: 'Review',
  blocked: 'Blocked',
  done: 'Done',
  archived: 'Archived',
};

const NOTE_KIND_LABELS: Record<TaskNoteKind, string> = {
  note: 'Note',
  question: 'Question',
  change_request: 'Changes Requested',
  plan: 'Plan',
  summary: 'Summary',
  system: 'System',
};

interface TokenBadgeStyle {
  color: string;
  bg: string;
  border: string;
}

const DEPARTMENT_ACCENT_TOKENS: Readonly<Record<string, string>> = {
  core: 'var(--bh-dept-core)',
  qa: 'var(--bh-dept-qa)',
  art: 'var(--bh-dept-art)',
  sound: 'var(--bh-dept-sound)',
  release: 'var(--bh-dept-release)',
};

function resolveDepartmentAccent(department: string | null | undefined): string {
  if (!department) return 'var(--bh-state-doing)';
  return DEPARTMENT_ACCENT_TOKENS[department.toLowerCase()] ?? 'var(--bh-dept-release)';
}

function resolvePriorityBadgeStyle(priority: Priority): TokenBadgeStyle {
  switch (priority) {
    case 'P0':
      return {
        color: 'var(--bh-priority-p0)',
        bg: 'var(--bh-priority-p0-bg)',
        border: 'color-mix(in srgb, var(--bh-priority-p0) 45%, var(--bh-border-hairline))',
      };
    case 'P1':
      return {
        color: 'var(--bh-priority-p1)',
        bg: 'var(--bh-priority-p1-bg)',
        border: 'color-mix(in srgb, var(--bh-priority-p1) 45%, var(--bh-border-hairline))',
      };
    case 'P2':
      return {
        color: 'var(--bh-priority-p2)',
        bg: 'var(--bh-priority-p2-bg)',
        border: 'color-mix(in srgb, var(--bh-priority-p2) 45%, var(--bh-border-hairline))',
      };
    default:
      return {
        color: 'var(--bh-priority-p3)',
        bg: 'var(--bh-priority-p3-bg)',
        border: 'color-mix(in srgb, var(--bh-priority-p3) 45%, var(--bh-border-hairline))',
      };
  }
}

function resolveStateBadgeStyle(
  column: CardColumn,
  isBlocked: boolean,
): TokenBadgeStyle & { label: string } {
  const label = isBlocked ? 'Blocked (To do)' : STATE_LABELS[column];
  let accent = 'var(--bh-state-done)';
  if (isBlocked || column === 'blocked') {
    accent = 'var(--bh-state-blocked)';
  } else if (column === 'backlog') {
    accent = 'var(--bh-state-proposed)';
  } else if (column === 'ready') {
    accent = 'var(--bh-state-todo)';
  } else if (column === 'in_progress') {
    accent = 'var(--bh-state-doing)';
  } else if (column === 'review') {
    accent = 'var(--bh-state-review)';
  }
  return {
    label,
    color: accent,
    bg: `color-mix(in srgb, ${accent} 14%, var(--bh-bg-surface))`,
    border: `color-mix(in srgb, ${accent} 45%, var(--bh-border-hairline))`,
  };
}

function resolveActorBadgeStyle(actorType: ActorType): TokenBadgeStyle {
  const accent =
    actorType === 'user'
      ? 'var(--bh-state-review)'
      : actorType === 'agent'
        ? 'var(--bh-dept-core)'
        : 'var(--bh-dept-sound)';
  return {
    color: accent,
    bg: `color-mix(in srgb, ${accent} 14%, var(--bh-bg-surface))`,
    border: `color-mix(in srgb, ${accent} 42%, var(--bh-border-hairline))`,
  };
}

function countChecklistProgress(markdown: string): { done: number; total: number } {
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  let done = 0;
  let total = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^\s*(?:[-*+]|\d+\.)\s+\[([ xX])\]\s+/.exec(line);
    if (!match) continue;
    total += 1;
    if (match[1]?.toLowerCase() === 'x') {
      done += 1;
    }
  }
  return { done, total };
}

/**
 * Toggles the Nth Markdown checklist item (`- [ ]` / `- [x]`) in-place, preserving surrounding text.
 */
export function toggleMarkdownChecklistItem(
  markdown: string,
  targetIndex: number,
  checked: boolean,
): string {
  const lines = markdown.split(/\r?\n/);
  let currentIdx = 0;
  let inFence = false;

  const updated = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;
    const match = /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\]\s+.*)$/.exec(line);
    if (!match) return line;
    if (currentIdx === targetIndex) {
      currentIdx += 1;
      return `${match[1]}${checked ? 'x' : ' '}${match[3]}`;
    }
    currentIdx += 1;
    return line;
  });

  return updated.join('\n');
}

export function formatCliPrompt(card: Pick<BoardCardView, 'id' | 'display_id' | 'title'>): string {
  const label = card.display_id ?? card.id;
  return `b8s work ${label} # ${card.title}`;
}

export const MAX_STAGED_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB

export const ALLOWED_STAGED_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

const EXT_TO_RASTER_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export interface StagedImageDraft {
  id: string;
  file?: File | Blob | undefined;
  name: string;
  mimeType: string;
  size: number;
  previewUrl: string;
  contentBase64?: string | undefined;
  uploadedArtifact?: Artifact | undefined;
}

export function validateStagedImageFile(file: {
  name: string;
  type: string;
  size: number;
}): { ok: true; mimeType: string; filename: string } | { ok: false; error: string } {
  const filename = (file.name || 'image.png').trim();
  const lowerName = filename.toLowerCase();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
  const declaredMime = (file.type || '').trim().toLowerCase().split(';')[0]?.trim() ?? '';

  if (declaredMime === 'image/svg+xml' || ext === '.svg' || ext === '.svgz') {
    return {
      ok: false,
      error: 'SVG images are rejected for security; attach PNG, JPEG, GIF, or WebP.',
    };
  }

  let resolvedMime = declaredMime;
  if (!resolvedMime && ext in EXT_TO_RASTER_MIME) {
    resolvedMime = EXT_TO_RASTER_MIME[ext] ?? '';
  }

  if (!ALLOWED_STAGED_IMAGE_MIMES.has(resolvedMime)) {
    return {
      ok: false,
      error: `Unsupported image type "${declaredMime || ext || 'unknown'}". Allowed: PNG, JPEG, GIF, WebP.`,
    };
  }

  if (ext.length > 0 && EXT_TO_RASTER_MIME[ext] && EXT_TO_RASTER_MIME[ext] !== resolvedMime) {
    return {
      ok: false,
      error: `Filename extension "${ext}" does not match image MIME type "${resolvedMime}".`,
    };
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: `Image "${filename}" is empty.` };
  }
  if (file.size > MAX_STAGED_IMAGE_BYTES) {
    return {
      ok: false,
      error: `Image "${filename}" (${String(file.size)} bytes) exceeds the 10 MiB limit.`,
    };
  }

  return { ok: true, mimeType: resolvedMime, filename };
}

export function extractImageFilesFromDataTransfer(
  dt: {
    files?: ArrayLike<File> | null | undefined;
    items?: ArrayLike<{
      kind?: string;
      type?: string;
      getAsFile?: () => File | null;
    }> | null | undefined;
  } | null | undefined,
): File[] {
  if (!dt) return [];
  const collected: File[] = [];
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i];
      if (!item || item.kind !== 'file') continue;
      const f = item.getAsFile?.();
      if (f) {
        collected.push(f);
      }
    }
  }
  if (collected.length === 0 && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i += 1) {
      const f = dt.files[i];
      if (f) collected.push(f);
    }
  }
  return collected;
}

export async function fileToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function uploadStagedImagesDeferred(
  drafts: ReadonlyArray<StagedImageDraft>,
  uploadFn: (draft: StagedImageDraft, contentBase64: string) => Promise<Artifact>,
): Promise<{ uploaded: Artifact[]; updatedDrafts: StagedImageDraft[] }> {
  const updatedDrafts: StagedImageDraft[] = drafts.map((d) => ({ ...d }));
  const uploaded: Artifact[] = [];

  for (let i = 0; i < updatedDrafts.length; i += 1) {
    const draft = updatedDrafts[i]!;
    if (draft.uploadedArtifact) {
      uploaded.push(draft.uploadedArtifact);
      continue;
    }
    const base64 =
      draft.contentBase64 ??
      (draft.file ? await fileToBase64(draft.file) : '');
    if (!base64) {
      throw new Error(`Missing image data for staged attachment "${draft.name}".`);
    }
    draft.contentBase64 = base64;
    const artifact = await uploadFn(draft, base64);
    draft.uploadedArtifact = artifact;
    uploaded.push(artifact);
  }

  return { uploaded, updatedDrafts };
}

export function appendUploadedImagesToMarkdown(
  baseText: string,
  artifacts: ReadonlyArray<Pick<Artifact, 'id' | 'label'>>,
  projectId?: string | null,
): string {
  if (artifacts.length === 0) {
    return baseText;
  }
  const refs = artifacts.map((art) => {
    const safeLabel = (art.label ?? 'image').replace(/[\[\]\r\n]/g, '');
    const rawPath = `/api/artifacts/${encodeURIComponent(art.id)}`;
    const url = projectId && projectId.trim().length > 0
      ? `${rawPath}?project=${encodeURIComponent(projectId.trim())}`
      : rawPath;
    return `![${safeLabel}](${url})`;
  });
  const trimmed = baseText.trimEnd();
  return trimmed.length > 0 ? `${trimmed}\n\n${refs.join('\n')}` : refs.join('\n');
}

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 16);
}

export function TaskDrawer({
  card,
  allCards,
  groups,
  dependencies,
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
  onSelectCardId,
  onCardUpdated,
  onApproveProposal,
  onWithdrawProposal,
  onStartTask,
  onFinishCard,
  onAskHuman,
  onSetYoloMode,
  onAddDependency,
  onRemoveDependency,
  onPreviewReview,
  onReviewSubmitted,
  onRefreshBoard,
  onAuthRequired,
}: TaskDrawerProps) {
  const drawerRef = useRef<HTMLElement | null>(null);
  useSlideIn(drawerRef, { fromX: 28, duration: 220 }, card.id);
  const [activeTab, setActiveTab] = useState<'overview' | 'notes' | 'receipts'>('overview');
  const [isEditing, setIsEditing] = useState(false);
  const [descriptionTab, setDescriptionTab] = useState<'write' | 'preview'>('write');
  const [draftTitle, setDraftTitle] = useState(card.title);
  const [draftDescription, setDraftDescription] = useState(card.description);
  const [draftPriority, setDraftPriority] = useState<Priority>(card.priority);
  const [draftDepartment, setDraftDepartment] = useState<string>(card.department ?? '');
  const [draftGroupId, setDraftGroupId] = useState<string>(card.group_id ?? '');
  const [draftTargetRelease, setDraftTargetRelease] = useState<string>(card.target_release ?? '');
  const [draftSemverBump, setDraftSemverBump] = useState<SemverBump>(card.semver_bump);
  const [draftTagsRaw, setDraftTagsRaw] = useState<string>(card.tags.join(', '));
  const [draftColumn, setDraftColumn] = useState<CardColumn>(card.column);
  const [requiresApproval, setRequiresApproval] = useState(card.requires_approval === true);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [notes, setNotes] = useState<TaskNote[]>([]);
  const receiptsByNote = useMemo(() => conversationReceipts(notes), [notes]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [noteBody, setNoteBody] = useState('');
  const [noteKind, setNoteKind] = useState<TaskNoteKind>('note');
  const [postingNote, setPostingNote] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteBody, setEditingNoteBody] = useState('');

  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);

  const [finishSummary, setFinishSummary] = useState('');
  const [showFinishForm, setShowFinishForm] = useState(false);
  const [submittingFinish, setSubmittingFinish] = useState(false);

  const [askQuestion, setAskQuestion] = useState('');
  const [showAskForm, setShowAskForm] = useState(false);

  const [newDepId, setNewDepId] = useState('');
  const [depError, setDepError] = useState<string | null>(null);

  const [reviewNote, setReviewNote] = useState('');
  const [submittingReview, setSubmittingReview] = useState<'approve' | 'deny' | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const [comments, setComments] = useState<CardComment[]>([]);
  const [commentBody, setCommentBody] = useState('');
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [fetchedArtifacts, setFetchedArtifacts] = useState<Artifact[]>([]);
  const [stagedDescImages, setStagedDescImages] = useState<StagedImageDraft[]>([]);
  const [stagedNoteImages, setStagedNoteImages] = useState<StagedImageDraft[]>([]);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);
  const descFileInputRef = useRef<HTMLInputElement | null>(null);
  const noteFileInputRef = useRef<HTMLInputElement | null>(null);

  const mergedArtifacts = useMemo(() => {
    const byId = new Map<string, Artifact>();
    for (const a of artifacts) {
      byId.set(a.id, a);
    }
    for (const a of fetchedArtifacts) {
      byId.set(a.id, a);
    }
    return Array.from(byId.values());
  }, [artifacts, fetchedArtifacts]);

  const runWithAuth = useCallback(
    <T,>(operation: (token: string) => Promise<T>, authPromptNotice: string): Promise<T> => {
      if (executeWithAuthRecovery) {
        return executeWithAuthRecovery(operation, { authPromptNotice });
      }
      return operation(authToken);
    },
    [authToken, executeWithAuthRecovery],
  );

  const syncDraftFromCard = useCallback((source: BoardCardView) => {
    setDraftTitle(source.title);
    setDraftDescription(source.description);
    setDraftPriority(source.priority);
    setDraftDepartment(source.department ?? '');
    setDraftGroupId(source.group_id ?? '');
    setDraftTargetRelease(source.target_release ?? '');
    setDraftSemverBump(source.semver_bump);
    setDraftTagsRaw(source.tags.join(', '));
    setDraftColumn(source.column);
    setRequiresApproval(source.requires_approval === true);
  }, []);

  useEffect(() => {
    setIsEditing(false);
    setEditError(null);
    setActionError(null);
    setDepError(null);
    setReviewError(null);
    setShowFinishForm(false);
    setShowAskForm(false);
    setFinishSummary('');
    setReplyText('');
    setAskQuestion('');
    setEditingNoteId(null);
    setStagedDescImages([]);
    setStagedNoteImages([]);
    setLightboxImage(null);
    syncDraftFromCard(card);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id]);

  useEffect(() => {
    if (!isEditing) {
      syncDraftFromCard(card);
    }
  }, [card, isEditing, syncDraftFromCard]);

  const loadNotesAndComments = useCallback(async () => {
    if (isPreviewMode) {
      setNotes([]);
      setComments([]);
      return;
    }
    setNotesLoading(true);
    try {
      const [fetchedNotes, fetchedComments, fetchedArts] = await Promise.all([
        fetchCardNotes({ baseUrl: apiBaseUrl, token: authToken, projectId }, card.id).catch(
          () => [] as TaskNote[],
        ),
        fetchCardComments(apiBaseUrl, card.id, projectId, authToken).catch(
          () => [] as CardComment[],
        ),
        fetchCardArtifacts({ baseUrl: apiBaseUrl, token: authToken, projectId }, card.id).catch(
          () => [] as Artifact[],
        ),
      ]);
      setNotes(fetchedNotes);
      setComments(fetchedComments);
      setFetchedArtifacts(fetchedArts);
    } finally {
      setNotesLoading(false);
    }
  }, [apiBaseUrl, authToken, card.id, isPreviewMode, projectId]);

  useEffect(() => {
    void loadNotesAndComments();
  }, [card.id, latestEventSeq, loadNotesAndComments]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (lightboxImage !== null) {
          setLightboxImage(null);
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxImage, onClose]);

  const stageImageFiles = useCallback(
    (files: ReadonlyArray<File>, target: 'desc' | 'note') => {
      const nextDrafts: StagedImageDraft[] = [];
      let rejectedReason: string | null = null;

      for (const file of files) {
        const validation = validateStagedImageFile(file);
        if (!validation.ok) {
          rejectedReason = validation.error;
          continue;
        }
        const previewUrl =
          typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(file)
            : '';
        nextDrafts.push({
          id: `staged_${String(Date.now())}_${Math.random().toString(36).slice(2, 8)}`,
          file,
          name: validation.filename,
          mimeType: validation.mimeType,
          size: file.size,
          previewUrl,
        });
      }

      if (rejectedReason) {
        if (target === 'desc') {
          setEditError(rejectedReason);
        } else {
          setActionError(rejectedReason);
        }
      } else if (nextDrafts.length > 0) {
        if (target === 'desc') {
          setEditError(null);
        } else {
          setActionError(null);
        }
      }

      if (nextDrafts.length > 0) {
        if (target === 'desc') {
          setStagedDescImages((prev) => [...prev, ...nextDrafts]);
        } else {
          setStagedNoteImages((prev) => [...prev, ...nextDrafts]);
        }
      }
    },
    [],
  );

  const removeStagedImage = useCallback(
    (id: string, target: 'desc' | 'note') => {
      const updater = (prev: StagedImageDraft[]) => {
        const removed = prev.find((d) => d.id === id);
        if (removed?.previewUrl && typeof URL.revokeObjectURL === 'function') {
          try {
            URL.revokeObjectURL(removed.previewUrl);
          } catch {
            // Ignore revoke error
          }
        }
        return prev.filter((d) => d.id !== id);
      };
      if (target === 'desc') {
        setStagedDescImages(updater);
      } else {
        setStagedNoteImages(updater);
      }
    },
    [],
  );

  const handleImagePaste = useCallback(
    (event: ClipboardEvent<HTMLElement>, target: 'desc' | 'note') => {
      const files = extractImageFilesFromDataTransfer(event.clipboardData);
      if (files.length === 0) {
        return;
      }
      event.preventDefault();
      stageImageFiles(files, target);
    },
    [stageImageFiles],
  );

  const handleImageDrop = useCallback(
    (event: DragEvent<HTMLElement>, target: 'desc' | 'note') => {
      const files = extractImageFilesFromDataTransfer(event.dataTransfer);
      if (files.length === 0) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      stageImageFiles(files, target);
    },
    [stageImageFiles],
  );

  const upstreamDeps = useMemo(() => {
    const ids = new Set<string>();
    for (const d of dependencies) {
      if (d.card_id === card.id) ids.add(d.depends_on_id);
    }
    for (const b of card.blocked_by) {
      ids.add(b);
    }
    return Array.from(ids).map((id) => ({
      id,
      card: allCards.find((c) => c.id === id) ?? null,
    }));
  }, [allCards, card.blocked_by, card.id, dependencies]);

  const downstreamDeps = useMemo(() => {
    const ids = new Set<string>();
    for (const d of dependencies) {
      if (d.depends_on_id === card.id) ids.add(d.card_id);
    }
    return Array.from(ids).map((id) => ({
      id,
      card: allCards.find((c) => c.id === id) ?? null,
    }));
  }, [allCards, card.id, dependencies]);

  const availableDepCandidates = useMemo(() => {
    const existingUpstream = new Set(upstreamDeps.map((u) => u.id));
    return allCards.filter(
      (c) => c.id !== card.id && c.column !== 'archived' && !existingUpstream.has(c.id),
    );
  }, [allCards, card.id, upstreamDeps]);

  const groupObj = useMemo(
    () => (card.group_id ? groups.find((g) => g.id === card.group_id) ?? null : null),
    [card.group_id, groups],
  );

  const badgeAccent = groupObj?.color ?? resolveDepartmentAccent(card.department);
  const displayLabel = card.display_id ?? card.id;
  const cliPrompt = formatCliPrompt(card);
  const countdown = card.lease
    ? computeLeaseCountdown(card.lease.lease_expires_at, nowMs)
    : null;
  const reviewDecision = extractCardReviewDecision(card);
  const isBlocked =
    card.column === 'blocked' ||
    (card.column !== 'done' &&
      card.column !== 'backlog' &&
      (card.derived_blocked === true || card.blocked_by.length > 0));
  const priorityStyle = resolvePriorityBadgeStyle(card.priority);
  const stateStyle = resolveStateBadgeStyle(card.column, isBlocked);
  const checklistProgress = useMemo(
    () => countChecklistProgress(card.description),
    [card.description],
  );
  const agentName = card.active_lease_agent_id
    ? agentNames?.get(card.active_lease_agent_id) ??
      resolveDisplayName(card.active_lease_agent_id, card.active_lease_agent_id)
    : null;
  const agentRoleLabel = card.active_lease_agent_id
    ? resolveRoleLabel(card.active_lease_agent_id)
    : null;

  const handleCopyText = async (text: string, which: 'id' | 'prompt') => {
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // Ignore clipboard API restrictions in non-HTTPS/headless tests
    }
    if (which === 'id') {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1800);
    } else {
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    }
  };

  const handleToggleChecklist = async (index: number, checked: boolean) => {
    const nextDesc = toggleMarkdownChecklistItem(card.description, index, checked);
    if (nextDesc === card.description) return;
    setDraftDescription(nextDesc);

    if (isPreviewMode) {
      onCardUpdated?.({
        ...card,
        description: nextDesc,
        version: card.version + 1,
        updated_at: new Date().toISOString(),
      });
      return;
    }

    try {
      const res = await runWithAuth(
        (token) =>
          patchCardWithOcc(
            { baseUrl: apiBaseUrl, token, projectId },
            card.id,
            { expected_version: card.version, description: nextDesc },
            projectId,
          ),
        'Bearer token required to update checklist items.',
      );
      onCardUpdated?.(
        cardToView(res.card, {
          blocked_by: card.blocked_by,
          active_lease_agent_id: card.active_lease_agent_id,
          lease: card.lease,
          latest_receipt: card.latest_receipt,
          latest_artifact: card.latest_artifact,
        }),
        res.event,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to toggle checklist item');
    }
  };

  const handleSaveEdit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedTitle = draftTitle.trim();
    if (!trimmedTitle) {
      setEditError('Title is required.');
      return;
    }
    const parsedTags = draftTagsRaw
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    const nextDept = draftDepartment.trim() || null;
    const nextGroup = draftGroupId.trim() || null;
    const nextRelease = draftTargetRelease.trim() || null;

    setSavingEdit(true);
    setEditError(null);

    if (isPreviewMode) {
      const previewArtifacts: Artifact[] = stagedDescImages.map((d, idx) => ({
        id: d.uploadedArtifact?.id ?? `art_preview_${String(Date.now())}_${String(idx)}`,
        card_id: card.id,
        agent_id: DEFAULT_OPERATOR_ACTOR.actor_id,
        kind: 'image',
        mime_type: d.mimeType,
        sha256: '0'.repeat(64),
        byte_size: d.size,
        storage_path: d.previewUrl || d.name,
        label: d.name,
        created_at: new Date().toISOString(),
      }));
      const nextDesc = appendUploadedImagesToMarkdown(
        draftDescription,
        previewArtifacts,
        projectId,
      );
      if (previewArtifacts.length > 0) {
        setFetchedArtifacts((prev) => [...previewArtifacts, ...prev]);
      }
      onCardUpdated?.({
        ...card,
        title: trimmedTitle,
        description: nextDesc,
        priority: draftPriority,
        department: nextDept,
        group_id: nextGroup,
        target_release: nextRelease,
        semver_bump: draftSemverBump,
        tags: parsedTags,
        column: draftColumn,
        requires_approval: requiresApproval,
        version: card.version + 1,
        updated_at: new Date().toISOString(),
      });
      setDraftDescription(nextDesc);
      setStagedDescImages([]);
      setIsEditing(false);
      setSavingEdit(false);
      return;
    }

    try {
      const res = await runWithAuth(
        async (token) => {
          let uploadedArtifacts: Artifact[] = [];
          if (stagedDescImages.length > 0) {
            const uploadRes = await uploadStagedImagesDeferred(
              stagedDescImages,
              async (draft, contentBase64) => {
                const resArt = await uploadCardArtifact(
                  { baseUrl: apiBaseUrl, token, projectId },
                  {
                    card_id: card.id,
                    kind: 'image',
                    mime_type: draft.mimeType,
                    label: draft.name,
                    content_base64: contentBase64,
                  },
                );
                return resArt.artifact;
              },
            );
            uploadedArtifacts = uploadRes.uploaded;
            setStagedDescImages(uploadRes.updatedDrafts);
            if (uploadedArtifacts.length > 0) {
              setFetchedArtifacts((prev) => [...uploadedArtifacts, ...prev]);
            }
          }

          const finalDescription = appendUploadedImagesToMarkdown(
            draftDescription,
            uploadedArtifacts,
            projectId,
          );

          return patchCardWithOcc(
            { baseUrl: apiBaseUrl, token, projectId },
            card.id,
            {
              expected_version: card.version,
              title: trimmedTitle,
              description: finalDescription,
              priority: draftPriority,
              department: nextDept,
              group_id: nextGroup,
              target_release: nextRelease,
              semver_bump: draftSemverBump,
              tags: parsedTags,
              column: draftColumn,
              ...(requiresApproval !== (card.requires_approval === true)
                ? { requires_approval: requiresApproval }
                : {}),
            },
            projectId,
          );
        },
        'Bearer token required to save card edits.',
      );
      onCardUpdated?.(
        cardToView(res.card, {
          blocked_by: card.blocked_by,
          active_lease_agent_id: card.active_lease_agent_id,
          lease: card.lease,
          latest_receipt: card.latest_receipt,
          latest_artifact: card.latest_artifact,
        }),
        res.event,
      );
      for (const draft of stagedDescImages) {
        if (draft.previewUrl && typeof URL.revokeObjectURL === 'function') {
          try {
            URL.revokeObjectURL(draft.previewUrl);
          } catch {
            // Ignore revoke error
          }
        }
      }
      setStagedDescImages([]);
      setIsEditing(false);
    } catch (err) {
      if (err instanceof ApiRequestError && err.statusCode === 401) {
        onAuthRequired?.('Bearer token required to save card edits.');
      }
      setEditError(err instanceof Error ? err.message : 'Failed to update card');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleReplyToAsk = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = replyText.trim();
    if (!trimmed) return;
    setSendingReply(true);
    setActionError(null);

    if (isPreviewMode) {
      const nowIso = new Date().toISOString();
      setNotes((prev) => [
        ...prev,
        {
          id: `note_preview_${String(Date.now())}`,
          card_id: card.id,
          author_type: 'user',
          author_id: DEFAULT_OPERATOR_ACTOR.actor_id,
          kind: 'note',
          body: trimmed,
          attachment_ids: [],
          created_at: nowIso,
          edited_at: null,
        },
      ]);
      onCardUpdated?.({
        ...card,
        waiting_for_human: false,
        question_text: null,
        asked_at: null,
        asked_by: null,
        version: card.version + 1,
        updated_at: nowIso,
      });
      setReplyText('');
      setSendingReply(false);
      return;
    }

    try {
      const res = await runWithAuth(
        (token) =>
          createCardNote(
            { baseUrl: apiBaseUrl, token, projectId },
            card.id,
            { body: trimmed, kind: 'note' },
          ),
        'Bearer token required to reply to question.',
      );
      setNotes((prev) => [...prev, res.note]);
      setReplyText('');
      onCardUpdated?.(
        cardToView(res.card, {
          blocked_by: card.blocked_by,
          active_lease_agent_id: card.active_lease_agent_id,
          lease: card.lease,
          latest_receipt: card.latest_receipt,
          latest_artifact: card.latest_artifact,
        }),
        res.event,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to send reply');
    } finally {
      setSendingReply(false);
    }
  };

  const handleAddNote = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = noteBody.trim();
    if (!trimmed && stagedNoteImages.length === 0) return;
    setPostingNote(true);
    setActionError(null);

    if (isPreviewMode) {
      const nowIso = new Date().toISOString();
      const previewArtifacts: Artifact[] = stagedNoteImages.map((d, idx) => ({
        id: d.uploadedArtifact?.id ?? `art_note_preview_${String(Date.now())}_${String(idx)}`,
        card_id: card.id,
        agent_id: DEFAULT_OPERATOR_ACTOR.actor_id,
        kind: 'image',
        mime_type: d.mimeType,
        sha256: '0'.repeat(64),
        byte_size: d.size,
        storage_path: d.previewUrl || d.name,
        label: d.name,
        created_at: nowIso,
      }));
      if (previewArtifacts.length > 0) {
        setFetchedArtifacts((prev) => [...previewArtifacts, ...prev]);
      }
      const nextBody = appendUploadedImagesToMarkdown(
        trimmed || `Attached ${String(previewArtifacts.length)} image(s)`,
        previewArtifacts,
        projectId,
      );
      setNotes((prev) => [
        ...prev,
        {
          id: `note_preview_${String(Date.now())}`,
          card_id: card.id,
          author_type: 'user',
          author_id: DEFAULT_OPERATOR_ACTOR.actor_id,
          kind: noteKind,
          body: nextBody,
          attachment_ids: previewArtifacts.map((a) => a.id),
          created_at: nowIso,
          edited_at: null,
        },
      ]);
      setNoteBody('');
      setStagedNoteImages([]);
      setPostingNote(false);
      return;
    }

    try {
      const res = await runWithAuth(
        async (token) => {
          let uploadedArtifacts: Artifact[] = [];
          if (stagedNoteImages.length > 0) {
            const uploadRes = await uploadStagedImagesDeferred(
              stagedNoteImages,
              async (draft, contentBase64) => {
                const resArt = await uploadCardArtifact(
                  { baseUrl: apiBaseUrl, token, projectId },
                  {
                    card_id: card.id,
                    kind: 'image',
                    mime_type: draft.mimeType,
                    label: draft.name,
                    content_base64: contentBase64,
                  },
                );
                return resArt.artifact;
              },
            );
            uploadedArtifacts = uploadRes.uploaded;
            setStagedNoteImages(uploadRes.updatedDrafts);
            if (uploadedArtifacts.length > 0) {
              setFetchedArtifacts((prev) => [...uploadedArtifacts, ...prev]);
            }
          }

          const finalBody = appendUploadedImagesToMarkdown(
            trimmed || `Attached ${String(uploadedArtifacts.length)} image(s)`,
            uploadedArtifacts,
            projectId,
          );

          return createCardNote(
            { baseUrl: apiBaseUrl, token, projectId },
            card.id,
            {
              body: finalBody,
              kind: noteKind,
              attachment_ids: uploadedArtifacts.map((a) => a.id),
            },
          );
        },
        'Bearer token required to add task note.',
      );
      setNotes((prev) => [...prev, res.note]);
      setNoteBody('');
      for (const draft of stagedNoteImages) {
        if (draft.previewUrl && typeof URL.revokeObjectURL === 'function') {
          try {
            URL.revokeObjectURL(draft.previewUrl);
          } catch {
            // Ignore revoke error
          }
        }
      }
      setStagedNoteImages([]);
      onCardUpdated?.(
        cardToView(res.card, {
          blocked_by: card.blocked_by,
          active_lease_agent_id: card.active_lease_agent_id,
          lease: card.lease,
          latest_receipt: card.latest_receipt,
          latest_artifact: card.latest_artifact,
        }),
        res.event,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to create task note');
    } finally {
      setPostingNote(false);
    }
  };

  const handleSaveEditedNote = async (noteId: string) => {
    const trimmed = editingNoteBody.trim();
    if (!trimmed) return;
    if (isPreviewMode) {
      setNotes((prev) =>
        prev.map((n) =>
          n.id === noteId ? { ...n, body: trimmed, edited_at: new Date().toISOString() } : n,
        ),
      );
      setEditingNoteId(null);
      return;
    }
    try {
      const res = await runWithAuth(
        (token) =>
          updateCardNote(
            { baseUrl: apiBaseUrl, token, projectId },
            card.id,
            noteId,
            { body: trimmed },
          ),
        'Bearer token required to edit task note.',
      );
      setNotes((prev) => prev.map((n) => (n.id === noteId ? res.note : n)));
      setEditingNoteId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update note');
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (isPreviewMode) {
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
      return;
    }
    try {
      await runWithAuth(
        (token) =>
          deleteCardNote({ baseUrl: apiBaseUrl, token, projectId }, card.id, noteId),
        'Bearer token required to delete task note.',
      );
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete note');
    }
  };

  const handleSubmitReview = async (decision: 'approve' | 'deny') => {
    if (isPreviewMode) {
      await onPreviewReview?.(card, decision, reviewNote.trim());
      setReviewNote('');
      return;
    }
    setSubmittingReview(decision);
    setReviewError(null);
    try {
      const res = await runWithAuth(
        (token) =>
          submitCardReview(
            apiBaseUrl,
            card.id,
            {
              decision,
              ...(reviewNote.trim() ? { note: reviewNote.trim() } : {}),
              expected_version: card.version,
            },
            token,
            projectId,
          ),
        'Bearer token required to review card.',
      );
      setReviewNote('');
      onCardUpdated?.(res.card);
      onReviewSubmitted?.(res);
      if (decision === 'approve' && !card.active_lease_agent_id) {
        onMoveColumn(res.card, 'done');
      }
      await onRefreshBoard?.();
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : 'Failed to submit review');
    } finally {
      setSubmittingReview(null);
    }
  };

  const handleRequestChanges = async () => {
    const trimmed = reviewNote.trim();
    if (!trimmed) {
      setReviewError('Enter change request notes before sending back.');
      return;
    }
    if (isPreviewMode) {
      await onPreviewReview?.(card, 'deny', trimmed);
      setReviewNote('');
      return;
    }
    setSubmittingReview('deny');
    setReviewError(null);
    try {
      const res = await runWithAuth(
        (token) =>
          sendCardFeedback(
            apiBaseUrl,
            card.id,
            token,
            { body: trimmed, expected_version: card.version },
            projectId,
          ),
        'Bearer token required to request changes.',
      );
      setReviewNote('');
      onCardUpdated?.(
        cardToView(res.card, {
          blocked_by: card.blocked_by,
          active_lease_agent_id: card.active_lease_agent_id,
          lease: card.lease,
          latest_receipt: card.latest_receipt,
          latest_artifact: card.latest_artifact,
        }),
      );
      await onRefreshBoard?.();
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : 'Failed to send feedback');
    } finally {
      setSubmittingReview(null);
    }
  };

  const metricsCard: WorkMetricsCardInput = workMetrics ? { ...card, ...workMetrics } : card;

  const hasPrimaryOrSecondaryAction =
    (card.column === 'backlog' && Boolean(onApproveProposal || onWithdrawProposal)) ||
    card.column === 'ready' ||
    card.column === 'in_progress' ||
    card.column === 'blocked' ||
    card.column === 'review' ||
    card.column === 'done';
  const showYoloStrip = Boolean(onSetYoloMode && card.column !== 'done');
  const showActionStrip = hasPrimaryOrSecondaryAction || showYoloStrip;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Task drawer for ${displayLabel}`}
      data-testid="task-drawer"
      className="fixed inset-0 z-40 flex justify-end bg-[var(--bh-scrim)] backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={drawerRef}
        className="fixed right-0 inset-y-0 flex h-full w-full flex-col border-l border-[var(--bh-border-strong)] bg-[var(--bh-bg-surface)] shadow-2xl sm:w-[480px] lg:w-[540px]"
      >
        {/* Sticky Header */}
        <header className="sticky top-0 z-10 shrink-0 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <div
                className="flex flex-wrap items-center gap-1.5 text-[length:var(--bh-text-meta)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <span
                  data-testid="drawer-display-id"
                  className="inline-flex shrink-0 items-center whitespace-nowrap rounded border px-1.5 py-0.5 font-semibold"
                  style={{
                    borderColor: `color-mix(in srgb, ${badgeAccent} 50%, var(--bh-border-hairline))`,
                    backgroundColor: `color-mix(in srgb, ${badgeAccent} 16%, var(--bh-bg-surface))`,
                    color: badgeAccent,
                  }}
                >
                  {displayLabel}
                </span>
                <span
                  data-testid="drawer-priority-badge"
                  className="inline-flex shrink-0 items-center whitespace-nowrap rounded border px-1.5 py-0.5 font-semibold"
                  style={{
                    borderColor: priorityStyle.border,
                    backgroundColor: priorityStyle.bg,
                    color: priorityStyle.color,
                  }}
                >
                  {card.priority}
                </span>
                <span
                  data-testid="drawer-state-badge"
                  className="inline-flex shrink-0 items-center whitespace-nowrap rounded border px-1.5 py-0.5 font-medium"
                  style={{
                    borderColor: stateStyle.border,
                    backgroundColor: stateStyle.bg,
                    color: stateStyle.color,
                  }}
                >
                  {stateStyle.label}
                </span>
                <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-muted)]">
                  v{String(card.version)}
                </span>
                {card.yolo_mode && card.yolo_mode !== 'off' && (
                  <span
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 font-semibold"
                    style={{
                      borderColor:
                        'color-mix(in srgb, var(--bh-state-yolo) 50%, var(--bh-border-hairline))',
                      backgroundColor:
                        'color-mix(in srgb, var(--bh-state-yolo) 16%, var(--bh-bg-surface))',
                      color: 'var(--bh-state-yolo)',
                    }}
                  >
                    {card.yolo_mode === 'yolo_before' ? (
                      <>
                        <OctagonAlert className="h-3 w-3 shrink-0" />
                        STOP BEFORE
                      </>
                    ) : (
                      <>
                        <Flame className="h-3 w-3 shrink-0" />
                        YOLO TARGET
                      </>
                    )}
                  </span>
                )}
                {card.display_id && card.display_id !== card.id && (
                  <button
                    type="button"
                    data-testid="drawer-uuid-pill"
                    onClick={() => void handleCopyText(card.id, 'id')}
                    title="Copy underlying UUID"
                    className="inline-flex max-w-full items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[var(--bh-text-muted)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                  >
                    <span className="break-all">{card.id}</span>
                    {copiedId ? (
                      <Check className="h-3 w-3 shrink-0 text-[var(--bh-dept-core)]" />
                    ) : (
                      <ClipboardCopy className="h-3 w-3 shrink-0" />
                    )}
                  </button>
                )}
              </div>

              <h2
                className="text-base font-semibold leading-snug text-[var(--bh-text-primary)]"
                style={{ fontFamily: 'var(--bh-font-display)' }}
              >
                {card.title}
              </h2>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIsEditing((v) => !v)}
                aria-label="Edit task"
                className="bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-xs text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
              >
                <Pencil className="h-3.5 w-3.5 shrink-0" />
                <span>{isEditing ? 'Cancel' : 'Edit'}</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close task drawer"
                className="bh-touch-target inline-flex shrink-0 items-center justify-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1.5 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Copyable CLI Agent Prompt */}
          <div
            className="mt-2.5 flex items-center justify-between gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1.5 text-[length:var(--bh-text-meta)]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <code className="min-w-0 truncate text-[var(--bh-text-secondary)]">{cliPrompt}</code>
            <button
              type="button"
              onClick={() => void handleCopyText(cliPrompt, 'prompt')}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-primary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)]"
            >
              {copiedPrompt ? (
                <Check className="h-3 w-3 shrink-0 text-[var(--bh-dept-core)]" />
              ) : (
                <ClipboardCopy className="h-3 w-3 shrink-0" />
              )}
              <span>{copiedPrompt ? 'Copied' : 'Copy prompt'}</span>
            </button>
          </div>
        </header>

        {/* Compact Cohesive Action Strip */}
        {showActionStrip && (
          <div
            data-testid="drawer-action-strip"
            className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-4 py-2"
          >
            {card.column === 'backlog' && onApproveProposal && (
              <button
                type="button"
                onClick={() => void onApproveProposal(card)}
                className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-2.5 py-1 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                Approve Proposal
              </button>
            )}

            {card.column === 'backlog' && onWithdrawProposal && (
              <button
                type="button"
                onClick={() => void onWithdrawProposal(card)}
                className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-priority-p0)] bg-[var(--bh-priority-p0-bg)] px-2.5 py-1 text-xs font-medium text-[var(--bh-priority-p0)] transition-colors hover:bg-[var(--bh-surface-hover)]"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                Withdraw
              </button>
            )}

            {card.column === 'ready' && onStartTask && (
              <button
                type="button"
                onClick={() => void onStartTask(card)}
                className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-2.5 py-1 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90"
              >
                <Play className="h-3.5 w-3.5 shrink-0" />
                Start Task
              </button>
            )}

            {card.column === 'in_progress' && onFinishCard && (
              <button
                type="button"
                onClick={() => setShowFinishForm((v) => !v)}
                className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-2.5 py-1 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                Finish &amp; Submit
              </button>
            )}

            {card.column === 'in_progress' && (
              <button
                type="button"
                onClick={() => onMoveColumn(card, 'ready')}
                className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-xs text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
              >
                <Pause className="h-3.5 w-3.5 shrink-0" />
                Pause
              </button>
            )}

            {card.column === 'in_progress' && onAskHuman && (
              <button
                type="button"
                onClick={() => setShowAskForm((v) => !v)}
                className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-xs text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
              >
                <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                Ask Human
              </button>
            )}

            {(card.column === 'done' || card.column === 'blocked' || card.column === 'review') && (
              <button
                type="button"
                onClick={() => onMoveColumn(card, 'ready')}
                className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-xs text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
              >
                Reopen to To do
              </button>
            )}

            {card.column !== 'done' && card.column !== 'backlog' && card.column !== 'review' && (
              <button
                type="button"
                onClick={() => onMoveColumn(card, 'done')}
                className="bh-touch-target inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-xs text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
              >
                Mark Done
              </button>
            )}

            {showYoloStrip && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void onSetYoloMode!(card, card.yolo_mode === 'yolo' ? 'off' : 'yolo')
                  }
                  aria-pressed={card.yolo_mode === 'yolo'}
                  className={`bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-[length:var(--bh-text-meta)] transition-colors ${
                    card.yolo_mode === 'yolo'
                      ? 'border-[var(--bh-state-yolo)] bg-[var(--bh-priority-p1-bg)] font-semibold text-[var(--bh-state-yolo)]'
                      : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                  }`}
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <Flame className="h-3 w-3 shrink-0" />
                  YOLO up to here
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void onSetYoloMode!(
                      card,
                      card.yolo_mode === 'yolo_before' ? 'off' : 'yolo_before',
                    )
                  }
                  aria-pressed={card.yolo_mode === 'yolo_before'}
                  className={`bh-touch-target inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-[length:var(--bh-text-meta)] transition-colors ${
                    card.yolo_mode === 'yolo_before'
                      ? 'border-[var(--bh-state-yolo)] bg-[var(--bh-priority-p1-bg)] font-semibold text-[var(--bh-state-yolo)]'
                      : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                  }`}
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <OctagonAlert className="h-3 w-3 shrink-0" />
                  Stop before (yolo_before)
                </button>
              </>
            )}
          </div>
        )}

        {/* Navigation tabs */}
        <div
          className="flex shrink-0 items-center gap-1 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-4 py-1.5 text-[length:var(--bh-text-meta)]"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          {(
            [
              ['overview', 'Overview & Deps'],
              ['notes', `Notes (${String(notes.length)})`],
              ['receipts', `Progress & Receipt (${String(receipts.length)})`],
            ] as const
          ).map(([tabKey, label]) => (
            <button
              key={tabKey}
              type="button"
              onClick={() => setActiveTab(tabKey)}
              className={`rounded px-2.5 py-1 transition-colors ${
                activeTab === tabKey
                  ? 'bg-[var(--bh-bg-elevated)] font-medium text-[var(--bh-text-primary)]'
                  : 'text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-secondary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Scrollable body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          {actionError && (
            <div
              role="alert"
              className="rounded border px-3 py-2 text-xs"
              style={{
                fontFamily: 'var(--bh-font-mono)',
                borderColor:
                  'color-mix(in srgb, var(--bh-priority-p0) 50%, var(--bh-border-hairline))',
                backgroundColor: 'var(--bh-priority-p0-bg)',
                color: 'var(--bh-priority-p0)',
              }}
            >
              {actionError}
            </div>
          )}

          {showFinishForm && onFinishCard && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const s = finishSummary.trim() || 'Completed by operator';
                setSubmittingFinish(true);
                void Promise.resolve(onFinishCard(card, s)).finally(() => {
                  setSubmittingFinish(false);
                  setShowFinishForm(false);
                  setFinishSummary('');
                });
              }}
              className="space-y-2 rounded-md border border-[var(--bh-border-strong)] bg-[var(--bh-bg-elevated)] p-3"
            >
              <textarea
                rows={2}
                value={finishSummary}
                onChange={(e) => setFinishSummary(e.target.value)}
                placeholder="Summary of what changed or what to check..."
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-border-active)]"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowFinishForm(false)}
                  className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-[length:var(--bh-text-meta)] text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingFinish}
                  className="rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-2.5 py-1 text-[length:var(--bh-text-meta)] font-semibold text-[var(--bh-on-accent)] hover:opacity-90 disabled:opacity-50"
                >
                  {submittingFinish ? 'Submitting...' : 'Confirm Finish'}
                </button>
              </div>
            </form>
          )}

          {showAskForm && onAskHuman && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const q = askQuestion.trim();
                if (!q) return;
                void Promise.resolve(onAskHuman(card, q)).then(() => {
                  setShowAskForm(false);
                  setAskQuestion('');
                });
              }}
              className="flex gap-2 rounded-md border border-[var(--bh-border-strong)] bg-[var(--bh-bg-elevated)] p-2.5"
            >
              <input
                type="text"
                value={askQuestion}
                onChange={(e) => setAskQuestion(e.target.value)}
                placeholder="Question to flag as Waiting for you..."
                className="min-w-0 flex-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-border-active)]"
              />
              <button
                type="submit"
                className="shrink-0 rounded border border-[var(--bh-state-ask)] bg-[var(--bh-priority-p0-bg)] px-2.5 py-1 text-[length:var(--bh-text-meta)] font-medium text-[var(--bh-state-ask)] hover:bg-[var(--bh-surface-hover)]"
              >
                Flag Question
              </button>
            </form>
          )}

          {/* Waiting for you question callout */}
          {card.waiting_for_human && (
            <section
              data-testid="waiting-for-you-callout"
              className="space-y-2.5 rounded-md border border-[var(--bh-state-ask)] p-3"
              style={{
                backgroundColor:
                  'color-mix(in srgb, var(--bh-state-ask) 12%, var(--bh-bg-surface))',
              }}
            >
              <div
                className="flex items-center justify-between gap-2 text-[length:var(--bh-text-meta)] font-semibold text-[var(--bh-state-ask)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertOctagon className="h-3.5 w-3.5 shrink-0" />
                  Waiting for you
                </span>
                {card.asked_by && (
                  <span className="font-normal">
                    asked by {card.asked_by}
                    {card.asked_at ? ` · ${formatTimestamp(card.asked_at)}` : ''}
                  </span>
                )}
              </div>
              <p className="text-sm leading-relaxed text-[var(--bh-text-primary)]">
                {card.question_text ?? 'An agent requested human input before continuing.'}
              </p>
              <form onSubmit={(e) => void handleReplyToAsk(e)} className="flex gap-2">
                <input
                  type="text"
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder="Type your answer to unblock agent..."
                  aria-label="Reply to agent question"
                  className="min-w-0 flex-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-border-active)]"
                />
                <button
                  type="submit"
                  disabled={sendingReply || replyText.trim().length === 0}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-3 py-1.5 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5 shrink-0" />
                  {sendingReply ? 'Sending...' : 'Reply & Resume'}
                </button>
              </form>
            </section>
          )}

          {/* Review gate panel when card is in review */}
          {card.column === 'review' && (
            <section
              data-testid="drawer-review-panel"
              className="space-y-2.5 rounded-md border p-3"
              style={{
                borderColor:
                  'color-mix(in srgb, var(--bh-state-review) 50%, var(--bh-border-hairline))',
                backgroundColor:
                  'color-mix(in srgb, var(--bh-state-review) 10%, var(--bh-bg-surface))',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--bh-state-review)]">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  Human Review Gate
                </span>
                {reviewDecision && (
                  <span className="text-[length:var(--bh-text-meta)] text-[var(--bh-text-secondary)]">
                    Last: {reviewDecision.verdict.toUpperCase()} by {reviewDecision.reviewer_id}
                  </span>
                )}
              </div>
              {reviewError && (
                <p className="text-[length:var(--bh-text-meta)] text-[var(--bh-priority-p0)]">
                  {reviewError}
                </p>
              )}
              <textarea
                rows={2}
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                placeholder="Approval note or requested changes..."
                className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-border-active)]"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={submittingReview !== null}
                  onClick={() => void handleSubmitReview('approve')}
                  className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-todo)] bg-[var(--bh-state-todo)] px-3 py-1.5 text-xs font-semibold text-[var(--bh-on-accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  Approve &amp; Mark Done
                </button>
                <button
                  type="button"
                  disabled={submittingReview !== null}
                  onClick={() => void handleRequestChanges()}
                  className="inline-flex items-center gap-1 rounded border border-[var(--bh-priority-p0)] bg-[var(--bh-priority-p0-bg)] px-3 py-1.5 text-xs font-medium text-[var(--bh-priority-p0)] transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-50"
                >
                  <XCircle className="h-3.5 w-3.5 shrink-0" />
                  Request Changes
                </button>
              </div>
            </section>
          )}

          {/* Overview Tab */}
          {activeTab === 'overview' && (
            <>
              {isEditing ? (
                <form
                  onSubmit={(e) => void handleSaveEdit(e)}
                  className="space-y-3 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3"
                >
                  {editError && (
                    <p className="text-[length:var(--bh-text-meta)] text-[var(--bh-priority-p0)]">
                      {editError}
                    </p>
                  )}
                  <p className="text-[10px] text-[var(--bh-text-muted)]">
                    {card.column === 'backlog'
                      ? 'Proposed task: freely editable before approval.'
                      : 'Active task: prefer adding structured notes for scope adjustments.'}
                  </p>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-[var(--bh-text-secondary)]">Title</span>
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)]"
                    />
                  </label>

                  <div
                    onDragOver={(e) => {
                      if (descriptionTab === 'write') {
                        e.preventDefault();
                      }
                    }}
                    onDrop={(e) => {
                      if (descriptionTab === 'write') {
                        handleImageDrop(e, 'desc');
                      }
                    }}
                  >
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-[11px] text-[var(--bh-text-secondary)]">
                        Description (Markdown · paste/drop images)
                      </span>
                      <div className="flex items-center gap-1 text-[10px]">
                        <input
                          ref={descFileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/gif,image/webp"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            const files = e.target.files ? Array.from(e.target.files) : [];
                            if (files.length > 0) stageImageFiles(files, 'desc');
                            e.target.value = '';
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => descFileInputRef.current?.click()}
                          className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] px-1.5 py-0.5 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                        >
                          <ImagePlus className="h-3 w-3" />
                          Image
                        </button>
                        <button
                          type="button"
                          onClick={() => setDescriptionTab('write')}
                          className={`rounded px-1.5 py-0.5 ${
                            descriptionTab === 'write'
                              ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                              : 'text-[var(--bh-text-muted)]'
                          }`}
                        >
                          Write
                        </button>
                        <button
                          type="button"
                          onClick={() => setDescriptionTab('preview')}
                          className={`rounded px-1.5 py-0.5 ${
                            descriptionTab === 'preview'
                              ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                              : 'text-[var(--bh-text-muted)]'
                          }`}
                        >
                          Preview
                        </button>
                      </div>
                    </div>
                    {descriptionTab === 'write' ? (
                      <textarea
                        rows={5}
                        value={draftDescription}
                        onChange={(e) => setDraftDescription(e.target.value)}
                        onPaste={(e) => handleImagePaste(e, 'desc')}
                        placeholder="Write Markdown description or paste/drop PNG, JPEG, GIF, WebP..."
                        className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)]"
                      />
                    ) : (
                      <div className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-2.5">
                        <MarkdownView
                          content={draftDescription || '_No description_'}
                          onOpenImage={(src, alt) => setLightboxImage({ src, alt })}
                        />
                      </div>
                    )}
                    {stagedDescImages.length > 0 && (
                      <div
                        data-testid="staged-desc-images"
                        className="mt-2 flex flex-wrap gap-2"
                      >
                        {stagedDescImages.map((img) => (
                          <div
                            key={img.id}
                            className="relative flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-1 text-[10px]"
                          >
                            {img.previewUrl && (
                              <img
                                src={img.previewUrl}
                                alt={img.name}
                                className="h-10 w-10 rounded-xs object-cover"
                              />
                            )}
                            <div className="max-w-28 truncate pr-4">
                              <div className="truncate text-[var(--bh-text-primary)]">{img.name}</div>
                              <div className="text-[var(--bh-text-muted)]">{formatBytesCompact(img.size)}</div>
                            </div>
                            <button
                              type="button"
                              aria-label={`Remove staged image ${img.name}`}
                              onClick={() => removeStagedImage(img.id, 'desc')}
                              className="absolute right-0.5 top-0.5 rounded p-0.5 text-[var(--bh-text-muted)] hover:text-[var(--bh-priority-p0)]"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="block space-y-1">
                      <span className="text-[10px] text-[var(--bh-text-muted)]">State</span>
                      <select
                        value={draftColumn}
                        onChange={(e) => setDraftColumn(e.target.value as CardColumn)}
                        className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs"
                      >
                        {CARD_STATES.map((c) => (
                          <option key={c} value={c}>
                            {STATE_LABELS[c]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10px] text-[var(--bh-text-muted)]">Priority</span>
                      <select
                        value={draftPriority}
                        onChange={(e) => setDraftPriority(e.target.value as Priority)}
                        className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs"
                      >
                        <option value="P0">P0</option>
                        <option value="P1">P1</option>
                        <option value="P2">P2</option>
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10px] text-[var(--bh-text-muted)]">Group</span>
                      <select
                        value={draftGroupId}
                        onChange={(e) => setDraftGroupId(e.target.value)}
                        className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs"
                      >
                        <option value="">Ungrouped</option>
                        {groups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.prefix} · {g.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10px] text-[var(--bh-text-muted)]">Department</span>
                      <select
                        value={draftDepartment}
                        onChange={(e) => setDraftDepartment(e.target.value)}
                        className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs"
                      >
                        <option value="">None</option>
                        {departments.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.id}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="block space-y-1">
                      <span className="text-[10px] text-[var(--bh-text-muted)]">Target Release</span>
                      <input
                        type="text"
                        value={draftTargetRelease}
                        onChange={(e) => setDraftTargetRelease(e.target.value)}
                        className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[10px] text-[var(--bh-text-muted)]">Tags</span>
                      <input
                        type="text"
                        value={draftTagsRaw}
                        onChange={(e) => setDraftTagsRaw(e.target.value)}
                        className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs"
                      />
                    </label>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-[var(--bh-text-secondary)]">
                    <input
                      type="checkbox"
                      checked={requiresApproval}
                      onChange={(e) => setRequiresApproval(e.target.checked)}
                      className="accent-[var(--bh-state-doing)]"
                    />
                    Require human approval before Done
                  </label>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setIsEditing(false)}
                      className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-1 text-xs text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingEdit}
                      className="rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-3 py-1 text-xs font-semibold text-[var(--bh-on-accent)] hover:opacity-90 disabled:opacity-50"
                    >
                      {savingEdit ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </form>
              ) : (
                <section className="space-y-2 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                  <div className="flex items-center justify-between gap-2 text-[length:var(--bh-text-meta)] uppercase tracking-wider text-[var(--bh-text-muted)]">
                    <span className="inline-flex items-center gap-2">
                      <span>Description &amp; Checklist</span>
                      {checklistProgress.total > 0 && (
                        <span
                          data-testid="checklist-progress"
                          className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-1.5 py-0.5 normal-case tracking-normal text-[var(--bh-state-todo)] tabular-nums"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {String(checklistProgress.done)}/{String(checklistProgress.total)}
                        </span>
                      )}
                    </span>
                    {card.started_by && (
                      <span className="inline-flex items-center gap-1 normal-case text-[var(--bh-text-secondary)]">
                        {card.started_by === 'human' ? (
                          <User className="h-3 w-3 text-[var(--bh-dept-qa)]" />
                        ) : (
                          <Bot className="h-3 w-3 text-[var(--bh-dept-core)]" />
                        )}
                        Started by {card.started_by}
                      </span>
                    )}
                  </div>
                  <MarkdownView
                    content={card.description || '_No description yet._'}
                    onToggleChecklistItem={(idx, checked) => void handleToggleChecklist(idx, checked)}
                    onOpenImage={(src, alt) => setLightboxImage({ src, alt })}
                  />
                </section>
              )}

              {/* Active lease / branch / metadata */}
              {(agentName || card.branch || card.target_release || card.tags.length > 0) && (
                <section
                  className="space-y-2 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3 text-[11px]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  {agentName && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[var(--bh-text-primary)]">
                        <Bot className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
                        {agentName} · {agentRoleLabel}
                      </span>
                      <div className="flex items-center gap-2">
                        {countdown && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-[var(--bh-text-secondary)]">
                            <Clock className="h-3 w-3" />
                            {countdown.label}
                          </span>
                        )}
                        {!isPreviewMode && (
                          <button
                            type="button"
                            onClick={() =>
                              void runWithAuth(
                                (token) =>
                                  releaseCardLease(
                                    apiBaseUrl,
                                    card.id,
                                    { target_column: 'ready', expected_version: card.version },
                                    token,
                                    projectId,
                                  ).then(() => onRefreshBoard?.()),
                                'Bearer token required to release lease.',
                              )
                            }
                            className="rounded border border-[var(--bh-border-hairline)] px-1.5 py-0.5 text-[length:var(--bh-text-meta)] text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-priority-p0)]"
                          >
                            Release
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {card.branch && (
                    <div className="flex items-center gap-1.5 text-[var(--bh-text-secondary)]">
                      <GitBranch className="h-3.5 w-3.5 text-[var(--bh-text-muted)]" />
                      {card.branch}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {card.target_release && (
                      <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)]">
                        {card.target_release} ({card.semver_bump})
                      </span>
                    )}
                    {card.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-muted)]"
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                </section>
              )}

              {/* Dependencies editor */}
              <section className="space-y-2.5 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                <div
                  className="flex items-center justify-between text-[11px] font-semibold text-[var(--bh-text-secondary)]"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Link2 className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
                    Dependencies ({String(upstreamDeps.length)} upstream · {String(downstreamDeps.length)} downstream)
                  </span>
                </div>

                {depError && (
                  <p className="text-[length:var(--bh-text-meta)] text-[var(--bh-priority-p0)]">
                    {depError}
                  </p>
                )}

                {upstreamDeps.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] uppercase text-[var(--bh-text-muted)]">
                      Depends on
                    </div>
                    {upstreamDeps.map(({ id, card: depCard }) => (
                      <div
                        key={id}
                        className="flex items-center justify-between gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5"
                      >
                        <button
                          type="button"
                          onClick={() => onSelectCardId?.(id)}
                          className="flex min-w-0 items-center gap-2 text-left hover:underline"
                        >
                          {depCard?.column !== 'done' && (
                            <Lock className="h-3 w-3 shrink-0 text-[var(--bh-state-blocked)]" />
                          )}
                          <span
                            className="shrink-0 font-semibold text-[var(--bh-text-secondary)]"
                            style={{ fontFamily: 'var(--bh-font-mono)' }}
                          >
                            {depCard?.display_id ?? id}
                          </span>
                          <span className="truncate text-[var(--bh-text-primary)]">
                            {depCard?.title ?? id}
                          </span>
                        </button>
                        {onRemoveDependency && (
                          <button
                            type="button"
                            onClick={() => {
                              setDepError(null);
                              void Promise.resolve(onRemoveDependency(card.id, id)).catch((err) => {
                                setDepError(err instanceof Error ? err.message : 'Failed to remove dependency');
                              });
                            }}
                            aria-label={`Remove dependency ${id}`}
                            className="shrink-0 rounded p-1 text-[var(--bh-text-muted)] hover:text-[var(--bh-priority-p0)]"
                          >
                            <Unlink className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {downstreamDeps.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] uppercase text-[var(--bh-text-muted)]">
                      Blocks downstream
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {downstreamDeps.map(({ id, card: child }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => onSelectCardId?.(id)}
                          className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] text-[var(--bh-text-secondary)] hover:border-[var(--bh-dept-core)] hover:text-[var(--bh-text-primary)]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {child?.display_id ?? id}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {onAddDependency && availableDepCandidates.length > 0 && (
                  <div className="flex gap-2 pt-1">
                    <select
                      aria-label="Select upstream dependency"
                      value={newDepId}
                      onChange={(e) => setNewDepId(e.target.value)}
                      className="min-w-0 flex-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs text-[var(--bh-text-primary)]"
                    >
                      <option value="">Add upstream dependency...</option>
                      {availableDepCandidates.map((candidate) => (
                        <option key={candidate.id} value={candidate.id}>
                          {candidate.display_id ?? candidate.id} · {candidate.title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!newDepId}
                      onClick={() => {
                        if (!newDepId) return;
                        setDepError(null);
                        const depId = newDepId;
                        setNewDepId('');
                        void Promise.resolve(onAddDependency(card.id, depId)).catch((err) => {
                          setDepError(
                            err instanceof Error ? err.message : 'Failed to add dependency',
                          );
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-2.5 py-1 text-xs font-semibold text-[var(--bh-on-accent)] hover:opacity-90 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add
                    </button>
                  </div>
                )}
              </section>
            </>
          )}

          {/* Notes Tab */}
          {activeTab === 'notes' && (
            <section data-testid="task-notes-timeline" className="space-y-3">
              <form
                onSubmit={(e) => void handleAddNote(e)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => handleImageDrop(e, 'note')}
                className="space-y-2 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[11px] font-semibold text-[var(--bh-text-secondary)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    Add Task Note
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={noteFileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        const files = e.target.files ? Array.from(e.target.files) : [];
                        if (files.length > 0) stageImageFiles(files, 'note');
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => noteFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                    >
                      <ImagePlus className="h-3 w-3" />
                      Attach Image
                    </button>
                    <select
                      aria-label="Note kind"
                      value={noteKind}
                      onChange={(e) => setNoteKind(e.target.value as TaskNoteKind)}
                      className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[11px] text-[var(--bh-text-primary)]"
                    >
                      <option value="note">Note</option>
                      <option value="plan">Plan</option>
                      <option value="change_request">Changes Requested</option>
                      <option value="summary">Summary</option>
                    </select>
                  </div>
                </div>
                <textarea
                  rows={2}
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                  onPaste={(e) => handleImagePaste(e, 'note')}
                  placeholder="Write a structured note, or paste/drop PNG, JPEG, GIF, WebP..."
                  className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
                />
                {stagedNoteImages.length > 0 && (
                  <div
                    data-testid="staged-note-images"
                    className="flex flex-wrap gap-2"
                  >
                    {stagedNoteImages.map((img) => (
                      <div
                        key={img.id}
                        className="relative flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-1 text-[10px]"
                      >
                        {img.previewUrl && (
                          <img
                            src={img.previewUrl}
                            alt={img.name}
                            className="h-10 w-10 rounded-xs object-cover"
                          />
                        )}
                        <div className="max-w-28 truncate pr-4">
                          <div className="truncate text-[var(--bh-text-primary)]">{img.name}</div>
                          <div className="text-[var(--bh-text-muted)]">{formatBytesCompact(img.size)}</div>
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove staged image ${img.name}`}
                          onClick={() => removeStagedImage(img.id, 'note')}
                          className="absolute right-0.5 top-0.5 rounded p-0.5 text-[var(--bh-text-muted)] hover:text-[var(--bh-priority-p0)]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={postingNote || (noteBody.trim().length === 0 && stagedNoteImages.length === 0)}
                    className="inline-flex items-center gap-1 rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-3 py-1 text-xs font-semibold text-[var(--bh-on-accent)] hover:opacity-90 disabled:opacity-50"
                  >
                    <Send className="h-3 w-3" />
                    {postingNote ? 'Posting...' : 'Post Note'}
                  </button>
                </div>
              </form>

              {notesLoading ? (
                <p className="text-xs text-[var(--bh-text-muted)]">Loading notes...</p>
              ) : notes.length === 0 ? (
                <p className="rounded border border-dashed border-[var(--bh-border-hairline)] p-4 text-center text-xs text-[var(--bh-text-muted)]">
                  No structured task notes yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {notes.map((note) => {
                    const badgeColor = resolveActorBadgeStyle(note.author_type);
                    const isEditingThis = editingNoteId === note.id;
                    return (
                      <article
                        key={note.id}
                        className="space-y-2 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3"
                      >
                        <div
                          className="flex flex-wrap items-center justify-between gap-2 text-[length:var(--bh-text-meta)]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium"
                              style={{
                                backgroundColor: badgeColor.bg,
                                color: badgeColor.color,
                                borderColor: badgeColor.border,
                              }}
                            >
                              {note.author_type === 'user' ? (
                                <User className="h-2.5 w-2.5" />
                              ) : note.author_type === 'agent' ? (
                                <Bot className="h-2.5 w-2.5" />
                              ) : (
                                <Cpu className="h-2.5 w-2.5" />
                              )}
                              {note.author_id}
                            </span>
                            <span className="rounded border border-[var(--bh-border-hairline)] px-1.5 py-0.5 text-[var(--bh-text-secondary)]">
                              {NOTE_KIND_LABELS[note.kind]}
                            </span>
                            <span className="text-[var(--bh-text-muted)]">
                              {formatTimestamp(note.created_at)}
                            </span>
                            {note.edited_at && (
                              <span
                                title={`Edited at ${note.edited_at}`}
                                className="text-[var(--bh-text-muted)]"
                              >
                                · edited {formatTimestamp(note.edited_at)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingNoteId(note.id);
                                setEditingNoteBody(note.body);
                              }}
                              aria-label={`Edit note ${note.id}`}
                              className="rounded p-1 text-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteNote(note.id)}
                              aria-label={`Delete note ${note.id}`}
                              className="rounded p-1 text-[var(--bh-text-muted)] hover:text-[var(--bh-priority-p0)]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {isEditingThis ? (
                          <div className="space-y-2">
                            <textarea
                              rows={2}
                              value={editingNoteBody}
                              onChange={(e) => setEditingNoteBody(e.target.value)}
                              className="w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs text-[var(--bh-text-primary)]"
                            />
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setEditingNoteId(null)}
                                className="rounded border border-[var(--bh-border-hairline)] px-2 py-0.5 text-[length:var(--bh-text-meta)] text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)]"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveEditedNote(note.id)}
                                className="rounded border border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] px-2 py-0.5 text-[length:var(--bh-text-meta)] font-semibold text-[var(--bh-on-accent)] hover:opacity-90"
                              >
                                Save
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <MarkdownView
                              content={receiptsByNote.responses.get(note.id) ?? note.body}
                              compact
                              onOpenImage={(src, alt) => setLightboxImage({ src, alt })}
                            />
                            {receiptsByNote.confirmed.has(note.id) && (
                              <p className="mt-1 text-xs text-[var(--bh-state-todo)]">
                                Acknowledged by {Array.from(receiptsByNote.confirmed.get(note.id) ?? []).join(', ')}
                              </p>
                            )}
                            {note.attachment_ids.length > 0 && (
                              <div className="flex flex-wrap gap-2 pt-1">
                                {note.attachment_ids.map((attId) => {
                                  const art = mergedArtifacts.find((a) => a.id === attId);
                                  const isImg = art ? art.mime_type.startsWith('image/') : true;
                                  const srcUrl = buildProjectScopedUrl(
                                    `${apiBaseUrl.replace(/\/$/, '')}/api/artifacts/${encodeURIComponent(attId)}`,
                                    projectId,
                                  );
                                  if (!isImg) {
                                    return (
                                      <a
                                        key={attId}
                                        href={srcUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-[10px] text-[var(--bh-dept-release)] hover:underline"
                                      >
                                        {art?.label ?? attId}
                                      </a>
                                    );
                                  }
                                  return (
                                    <button
                                      key={attId}
                                      type="button"
                                      onClick={() =>
                                        setLightboxImage({
                                          src: srcUrl,
                                          alt: art?.label ?? attId,
                                        })
                                      }
                                      className="overflow-hidden rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-0.5 hover:border-[var(--bh-dept-core)]"
                                    >
                                      <img
                                        src={srcUrl}
                                        alt={art?.label ?? attId}
                                        loading="lazy"
                                        className="h-14 w-14 rounded-xs object-cover"
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Receipts & Progress Tab */}
          {activeTab === 'receipts' && (
            <section className="space-y-3">
              <CardCompletionSummaryPanel card={metricsCard} />

              {progress && (
                <div className="space-y-2 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                  <div
                    className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--bh-text-secondary)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <Activity className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
                    Live Agent Progress ({String(Math.min(progress.history.length, PROGRESS_HISTORY_LIMIT))})
                  </div>
                  <div className="space-y-1.5">
                    {progress.history.slice(0, PROGRESS_HISTORY_LIMIT).map((item, idx) => (
                      <div
                        key={`${item.at}-${String(idx)}`}
                        className="flex items-start justify-between gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5"
                      >
                        <span className="text-[var(--bh-text-primary)]">{item.summary}</span>
                        <span
                          className="shrink-0 text-[10px] text-[var(--bh-text-muted)] tabular-nums"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {item.percent !== null ? `${String(item.percent)}% · ` : ''}
                          {formatTimestamp(item.at)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <ReceiptInspector receipts={receipts} loading={receiptsLoading} />

              {mergedArtifacts.length > 0 && (
                <div className="space-y-2 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                  <div className="text-[11px] font-semibold text-[var(--bh-text-secondary)]">
                    Artifacts ({String(mergedArtifacts.length)})
                  </div>
                  <div className="space-y-1.5">
                    {mergedArtifacts.map((art) => {
                      const artUrl = buildProjectScopedUrl(
                        `${apiBaseUrl.replace(/\/$/, '')}/api/artifacts/${encodeURIComponent(art.id)}`,
                        projectId,
                      );
                      const isImage = art.mime_type.startsWith('image/');
                      if (isImage) {
                        return (
                          <button
                            key={art.id}
                            type="button"
                            onClick={() =>
                              setLightboxImage({
                                src: artUrl,
                                alt: art.label ?? art.kind,
                              })
                            }
                            className="flex w-full items-center justify-between gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-1.5 text-left text-xs hover:border-[var(--bh-dept-core)]"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <img
                                src={artUrl}
                                alt={art.label ?? art.kind}
                                loading="lazy"
                                className="h-10 w-10 shrink-0 rounded-xs object-cover"
                              />
                              <span className="truncate text-[var(--bh-text-primary)]">
                                {art.label ?? art.kind}
                              </span>
                            </div>
                            <span className="shrink-0 text-[10px] text-[var(--bh-text-muted)]">
                              {art.mime_type}
                            </span>
                          </button>
                        );
                      }
                      return (
                        <a
                          key={art.id}
                          href={artUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center justify-between rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1.5 text-xs text-[var(--bh-dept-release)] hover:underline"
                        >
                          <span>{art.label ?? art.kind}</span>
                          <span className="text-[10px] text-[var(--bh-text-muted)]">
                            {art.mime_type}
                          </span>
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Legacy CardComments fallback */}
              <div className="space-y-2 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                <div className="text-[11px] font-semibold text-[var(--bh-text-secondary)]">
                  Card Comments ({String(comments.length)})
                </div>
                {comments.map((cmt) => (
                  <div
                    key={cmt.id}
                    className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-2"
                  >
                    <div className="flex items-center justify-between text-[10px] text-[var(--bh-text-muted)]">
                      <span>{cmt.author_id}</span>
                      <span>{formatTimestamp(cmt.created_at)}</span>
                    </div>
                    <p className="mt-1 text-xs text-[var(--bh-text-primary)]">{cmt.body}</p>
                  </div>
                ))}
                {!isPreviewMode && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const body = commentBody.trim();
                      if (!body) return;
                      void runWithAuth(
                        (token) =>
                          postCardComment(apiBaseUrl, card.id, token, { body }, projectId).then(
                            (res) => {
                              setComments((prev) => [...prev, res.comment]);
                              setCommentBody('');
                            },
                          ),
                        'Bearer token required to post comment.',
                      );
                    }}
                    className="flex gap-2"
                  >
                    <input
                      type="text"
                      value={commentBody}
                      onChange={(e) => setCommentBody(e.target.value)}
                      placeholder="Add legacy comment..."
                      className="min-w-0 flex-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-xs text-[var(--bh-text-primary)]"
                    />
                    <button
                      type="submit"
                      className="rounded border border-[var(--bh-border-hairline)] px-2.5 py-1 text-xs"
                    >
                      Send
                    </button>
                  </form>
                )}
              </div>
            </section>
          )}
        </div>
      </aside>

      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${lightboxImage.alt}`}
          data-testid="image-lightbox-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bh-scrim)] p-6 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxImage(null);
          }}
        >
          <div className="relative max-h-[90vh] max-w-[90vw] rounded-md border border-[var(--bh-border-strong)] bg-[var(--bh-bg-surface)] p-3 shadow-2xl">
            <div className="mb-2 flex items-center justify-between gap-4 border-b border-[var(--bh-border-hairline)] pb-1.5 text-xs">
              <span className="truncate font-medium text-[var(--bh-text-primary)]">
                {lightboxImage.alt}
              </span>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label="Close image preview"
                className="rounded p-1 text-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={lightboxImage.src}
              alt={lightboxImage.alt}
              className="max-h-[78vh] max-w-[84vw] rounded object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
