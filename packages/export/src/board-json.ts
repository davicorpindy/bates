/**
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * Kanvas-compatible board JSON schemas, deterministic exporters, and 3-way merge
 * reconciliation adapted from XMihura/Kanvas (`kanvas.json` v0.5.0 format).
 *
 * Copyright (c) 2026 XMihura (Kanvas format & workflow semantics)
 * Copyright (c) 2026 Bates / Bureauhaus contributors
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import {
  COLUMN_TO_KANVAS_STATE,
  KANVAS_STATE_TO_COLUMN,
  IsoTimestampSchema,
  NonEmptyStringSchema,
  SqliteStore,
  TaskNoteKindSchema,
  formatDisplayId,
  validationError,
  type ActorContext,
  type Card,
  type CardColumn,
  type EventRecord,
  type Group,
  type ImportDriftItem,
  type Store,
  type TaskNote,
  type TaskNoteKind,
  type YoloMode,
} from '@bates/core';
import { z } from 'zod';
import { compareStrings, normalizeLf, sha256Hex, sortKeysDeep } from './exporter.js';

export const BOARD_JSON_STATES = ['proposed', 'todo', 'doing', 'review', 'done'] as const;
export const BoardJsonStateSchema = z.enum(BOARD_JSON_STATES);
export type BoardJsonState = z.infer<typeof BoardJsonStateSchema>;

export const BoardJsonGroupSchema = z
  .object({
    id: NonEmptyStringSchema,
    name: NonEmptyStringSchema,
    color: NonEmptyStringSchema.optional(),
    position: z.number().int().min(0).optional(),
  })
  .strict();
export type BoardJsonGroup = z.infer<typeof BoardJsonGroupSchema>;

export const BoardJsonNoteSchema = z
  .object({
    at: IsoTimestampSchema,
    by: NonEmptyStringSchema,
    kind: TaskNoteKindSchema.optional(),
    edited: IsoTimestampSchema.optional(),
    text: z.string(),
  })
  .strict();
export type BoardJsonNote = z.infer<typeof BoardJsonNoteSchema>;

export const BoardJsonStartedObjectSchema = z
  .object({
    at: IsoTimestampSchema.optional(),
    by: NonEmptyStringSchema,
  })
  .strict();

export const BoardJsonStartedSchema = z.union([
  BoardJsonStartedObjectSchema,
  NonEmptyStringSchema,
]);
export type BoardJsonStarted = z.infer<typeof BoardJsonStartedObjectSchema>;

export const BoardJsonWaitingObjectSchema = z
  .object({
    at: IsoTimestampSchema.optional(),
    by: NonEmptyStringSchema.optional(),
    question: NonEmptyStringSchema,
  })
  .strict();

export const BoardJsonWaitingSchema = z.union([z.boolean(), BoardJsonWaitingObjectSchema]);
export type BoardJsonWaiting = z.infer<typeof BoardJsonWaitingSchema>;

export const BoardJsonTaskSchema = z
  .object({
    id: NonEmptyStringSchema,
    title: NonEmptyStringSchema,
    state: BoardJsonStateSchema,
    group: NonEmptyStringSchema.optional(),
    deps: z.array(NonEmptyStringSchema).optional(),
    yolo: z.boolean().optional(),
    yolo_before: z.boolean().optional(),
    at: IsoTimestampSchema.optional(),
    by: NonEmptyStringSchema.optional(),
    desc: z.string().optional(),
    started: BoardJsonStartedSchema.optional(),
    waiting: BoardJsonWaitingSchema.optional(),
    manual_order: z.number().int().optional(),
    notes: z.array(BoardJsonNoteSchema).optional(),
  })
  .strict();
export type BoardJsonTask = z.infer<typeof BoardJsonTaskSchema>;

export const BatesBoardJsonSchema = z
  .object({
    bates: z.literal(1),
    title: z.string(),
    groups: z.array(BoardJsonGroupSchema).default([]),
    tasks: z.array(BoardJsonTaskSchema).default([]),
  })
  .strict();
export type BatesBoardJson = z.infer<typeof BatesBoardJsonSchema>;

export const KanvasBoardJsonSchema = z
  .object({
    kanvas: z.literal(1),
    title: z.string(),
    groups: z.array(BoardJsonGroupSchema).default([]),
    tasks: z.array(BoardJsonTaskSchema).default([]),
  })
  .strict();
export type KanvasBoardJson = z.infer<typeof KanvasBoardJsonSchema>;

export const BoardJsonInputSchema = z
  .object({
    bates: z.literal(1).optional(),
    kanvas: z.literal(1).optional(),
    title: z.string().default('Bates Board'),
    groups: z.array(BoardJsonGroupSchema).default([]),
    tasks: z.array(BoardJsonTaskSchema).default([]),
  })
  .passthrough()
  .refine((doc) => doc.bates === 1 || doc.kanvas === 1, {
    message: 'Board JSON must declare either "bates": 1 or "kanvas": 1',
  });
export type BoardJsonDocument = BatesBoardJson | KanvasBoardJson;

export interface ExportBoardJsonOptions {
  record_hashes?: boolean | undefined;
  rel_path?: string | undefined;
  include_archived?: boolean | undefined;
}

export interface ExportBoardJsonFileOptions extends ExportBoardJsonOptions {
  format?: 'bates' | 'kanvas' | undefined;
  auto_mirror_board_json?: boolean | undefined;
  only_if_auto_mirror?: boolean | undefined;
}

export interface ExportBoardJsonFileResult {
  file_path: string;
  format: 'bates' | 'kanvas';
  written: boolean;
  sha256: string | null;
  group_count: number;
  task_count: number;
}

export interface ImportBoardJsonOptions {
  rel_path?: string | undefined;
  on_conflict?: 'report' | 'prefer_json' | 'prefer_db' | undefined;
  record_drift_decisions?: boolean | undefined;
  auto_mirror_board_json?: boolean | undefined;
  mirror_path?: string | undefined;
}

export interface BoardJsonImportResult {
  format: 'bates' | 'kanvas';
  imported_groups: number;
  updated_groups: number;
  imported_cards: number;
  updated_cards: number;
  imported_notes: number;
  added_dependencies: number;
  removed_dependencies: number;
  skipped_unchanged: number;
  drifts: ImportDriftItem[];
  mirrored_file_path: string | null;
}

interface NormalizedBoardNote {
  at: string;
  by: string;
  kind: TaskNoteKind;
  edited?: string | undefined;
  text: string;
}

interface NormalizedBoardTask {
  id: string;
  title: string;
  state: BoardJsonState;
  group: string | null;
  deps: string[];
  yolo: boolean;
  yolo_before: boolean;
  at: string;
  by: string;
  desc: string;
  started: { at?: string | undefined; by: string } | null;
  waiting: boolean;
  waiting_question: string | null;
  waiting_at: string | null;
  waiting_by: string | null;
  manual_order: number;
  notes: NormalizedBoardNote[];
}

interface KanvasCapableStore {
  listGroups: NonNullable<Store['listGroups']>;
  getGroup: NonNullable<Store['getGroup']>;
  createGroup: NonNullable<Store['createGroup']>;
  updateGroup: NonNullable<Store['updateGroup']>;
  reorderGroupCards: NonNullable<Store['reorderGroupCards']>;
  proposeTask: NonNullable<Store['proposeTask']>;
  listTaskNotes: NonNullable<Store['listTaskNotes']>;
  createTaskNote: NonNullable<Store['createTaskNote']>;
  askHuman: NonNullable<Store['askHuman']>;
  setYoloMode: NonNullable<Store['setYoloMode']>;
}

const TASK_HASH_PREFIX = 'board-json:task:';
const GROUP_HASH_PREFIX = 'board-json:group:';
const DISPLAY_ID_RE = /^([A-Za-z0-9]{1,6})-(\d+)$/;

function assertKanvasCapableStore(store: Store): asserts store is Store & KanvasCapableStore {
  if (
    !store.listGroups ||
    !store.getGroup ||
    !store.createGroup ||
    !store.updateGroup ||
    !store.reorderGroupCards ||
    !store.proposeTask ||
    !store.listTaskNotes ||
    !store.createTaskNote ||
    !store.askHuman ||
    !store.setYoloMode
  ) {
    throw validationError(
      'Store does not implement required Bates Kanvas group/note/YOLO methods',
    );
  }
}

function columnToBoardJsonState(column: CardColumn): BoardJsonState | null {
  if (column === 'archived') {
    return null;
  }
  if (column === 'blocked') {
    return 'todo';
  }
  const mapped = COLUMN_TO_KANVAS_STATE[column];
  if (mapped === 'archived' || mapped === 'blocked') {
    return null;
  }
  return mapped;
}

function inferNoteKindFromText(text: string): TaskNoteKind {
  const trimmed = text.trimStart();
  if (/^Question:/i.test(trimmed)) {
    return 'question';
  }
  if (/^(Changes requested|Sent back):/i.test(trimmed)) {
    return 'change_request';
  }
  if (/^Plan:/i.test(trimmed)) {
    return 'plan';
  }
  return 'note';
}

function formatKanvasNoteText(note: TaskNote): string {
  const body = normalizeLf(note.body);
  if (note.kind === 'question' && !/^Question:/i.test(body.trimStart())) {
    return `Question: ${body}`;
  }
  return body;
}

function parseCardMetadataSafe(metadataJson: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed metadata JSON on fallback reads
  }
  return {};
}

function withCreatedByMetadata(metadataJson: string, createdBy: string | undefined): string {
  const meta = parseCardMetadataSafe(metadataJson);
  if (createdBy && createdBy.trim().length > 0) {
    meta.created_by = createdBy.trim();
  }
  return JSON.stringify(sortKeysDeep(meta));
}

function resolveCardCreatedBy(
  card: Card,
  createdEventsByCardId: ReadonlyMap<string, EventRecord>,
): string {
  const meta = parseCardMetadataSafe(card.metadata_json);
  const metaBy = meta.created_by;
  if (typeof metaBy === 'string' && metaBy.trim().length > 0) {
    return metaBy.trim();
  }
  const createdEvent = createdEventsByCardId.get(card.id);
  if (createdEvent && createdEvent.actor_id.trim().length > 0) {
    return createdEvent.actor_id.trim();
  }
  return 'human';
}

function parseDisplayId(
  taskId: string,
  expectedGroupPrefix?: string | null,
): { prefix: string; seq: number; canonicalId: string } | null {
  const match = DISPLAY_ID_RE.exec(taskId.trim());
  if (!match) {
    return null;
  }
  const prefix = (match[1] ?? '').toUpperCase();
  const seq = Number.parseInt(match[2] ?? '', 10);
  if (!Number.isInteger(seq) || seq < 1) {
    return null;
  }
  if (
    expectedGroupPrefix !== undefined &&
    expectedGroupPrefix !== null &&
    prefix !== expectedGroupPrefix.toUpperCase()
  ) {
    return null;
  }
  return {
    prefix,
    seq,
    canonicalId: formatDisplayId(prefix, seq),
  };
}

function normalizeStartedField(
  started: BoardJsonTask['started'],
): { at?: string | undefined; by: string } | null {
  if (started === undefined) {
    return null;
  }
  if (typeof started === 'string') {
    const trimmed = started.trim();
    return trimmed.length > 0 ? { by: trimmed } : null;
  }
  return {
    ...(started.at !== undefined ? { at: started.at } : {}),
    by: started.by,
  };
}

function hasTrailingOpenQuestion(notes: ReadonlyArray<NormalizedBoardNote>): boolean {
  let open = false;
  for (const note of notes) {
    if (note.kind === 'question') {
      open = true;
    } else {
      open = false;
    }
  }
  return open;
}

function normalizeIncomingTask(
  task: BoardJsonTask,
  fallbackNowIso: string,
  fallbackActorId: string,
): NormalizedBoardTask {
  const notes: NormalizedBoardNote[] = (task.notes ?? []).map((note) => {
    const text = normalizeLf(note.text);
    const kind = note.kind ?? inferNoteKindFromText(text);
    return {
      at: note.at,
      by: note.by,
      kind,
      ...(note.edited !== undefined ? { edited: note.edited } : {}),
      text,
    };
  });

  const trailingQuestion = hasTrailingOpenQuestion(notes);
  let waiting = false;
  let waitingQuestion: string | null = null;
  let waitingAt: string | null = null;
  let waitingBy: string | null = null;

  if (typeof task.waiting === 'boolean') {
    waiting = task.waiting;
  } else if (task.waiting !== undefined) {
    waiting = true;
    waitingQuestion = task.waiting.question;
    waitingAt = task.waiting.at ?? null;
    waitingBy = task.waiting.by ?? null;
  } else if (trailingQuestion && task.state !== 'done') {
    waiting = true;
  }

  if (waiting && waitingQuestion === null) {
    for (let i = notes.length - 1; i >= 0; i -= 1) {
      const candidate = notes[i];
      if (candidate && candidate.kind === 'question') {
        waitingQuestion = candidate.text;
        waitingAt = candidate.at;
        waitingBy = candidate.by;
        break;
      }
    }
  }

  const parsedId = parseDisplayId(task.id, task.group ?? null);
  const canonicalId = parsedId ? parsedId.canonicalId : task.id.trim();
  const groupPrefix =
    task.group !== undefined && task.group.trim().length > 0
      ? task.group.trim().toUpperCase()
      : null;

  const yoloBefore = task.yolo_before === true;
  const yolo = !yoloBefore && task.yolo === true;

  return {
    id: canonicalId,
    title: task.title.trim(),
    state: task.state,
    group: groupPrefix,
    deps: [...new Set((task.deps ?? []).map((d) => d.trim()).filter((d) => d.length > 0))].sort(
      compareStrings,
    ),
    yolo,
    yolo_before: yoloBefore,
    at: task.at ?? fallbackNowIso,
    by: task.by?.trim() || fallbackActorId,
    desc: normalizeLf(task.desc ?? ''),
    started: normalizeStartedField(task.started),
    waiting,
    waiting_question: waitingQuestion,
    waiting_at: waitingAt,
    waiting_by: waitingBy,
    manual_order: task.manual_order ?? 0,
    notes,
  };
}

function normalizeDbCardToTask(
  card: Card,
  groupById: ReadonlyMap<string, Group>,
  depsByCardId: ReadonlyMap<string, string[]>,
  notesByCardId: ReadonlyMap<string, TaskNote[]>,
  createdEventsByCardId: ReadonlyMap<string, EventRecord>,
): NormalizedBoardTask | null {
  const state = columnToBoardJsonState(card.column);
  if (state === null) {
    return null;
  }
  const group = card.group_id ? groupById.get(card.group_id) ?? null : null;
  const notes: NormalizedBoardNote[] = (notesByCardId.get(card.id) ?? []).map((note) => ({
    at: note.created_at,
    by: note.author_id,
    kind: note.kind,
    ...(note.edited_at ? { edited: note.edited_at } : {}),
    text: normalizeLf(note.body),
  }));

  const yoloBefore = card.yolo_mode === 'yolo_before';
  const yolo = card.yolo_mode === 'yolo';
  const started =
    card.started_by && card.started_by.trim().length > 0
      ? {
          ...(card.started_at ? { at: card.started_at } : {}),
          by: card.started_by.trim(),
        }
      : null;

  return {
    id: card.display_id ?? card.id,
    title: card.title,
    state,
    group: group ? group.prefix.toUpperCase() : null,
    deps: [...(depsByCardId.get(card.id) ?? [])].sort(compareStrings),
    yolo,
    yolo_before: yoloBefore,
    at: card.created_at,
    by: resolveCardCreatedBy(card, createdEventsByCardId),
    desc: normalizeLf(card.description),
    started,
    waiting: card.waiting_for_human === true,
    waiting_question: card.question_text ?? null,
    waiting_at: card.asked_at ?? null,
    waiting_by: card.asked_by ?? null,
    manual_order: card.manual_order ?? 0,
    notes,
  };
}

function computeCanonicalTaskDigest(task: NormalizedBoardTask): string {
  const canonicalPayload = sortKeysDeep({
    at: task.at,
    by: task.by,
    deps: [...task.deps].sort(compareStrings),
    desc: task.desc,
    group: task.group,
    id: task.id,
    manual_order: task.manual_order,
    notes: task.notes.map((n) => ({
      at: n.at,
      by: n.by,
      edited: n.edited ?? null,
      kind: n.kind,
      text: normalizeLf(n.text),
    })),
    started: task.started
      ? {
          at: task.started.at ?? null,
          by: task.started.by,
        }
      : null,
    state: task.state,
    title: task.title,
    waiting: task.waiting,
    yolo: task.yolo,
    yolo_before: task.yolo_before,
  });
  return sha256Hex(JSON.stringify(canonicalPayload));
}

function computeCanonicalGroupDigest(group: {
  id: string;
  name: string;
  color?: string | undefined;
  position?: number | undefined;
}): string {
  return sha256Hex(
    JSON.stringify(
      sortKeysDeep({
        color: group.color ?? null,
        id: group.id.toUpperCase(),
        name: group.name,
        position: group.position ?? 0,
      }),
    ),
  );
}

function formatBoardJsonTask(
  task: NormalizedBoardTask,
  format: 'bates' | 'kanvas',
  notesRaw?: ReadonlyArray<TaskNote>,
): BoardJsonTask {
  const out: BoardJsonTask = {
    id: task.id,
    title: task.title,
    state: task.state,
  };

  if (task.group !== null && task.group.length > 0) {
    out.group = task.group;
  }
  if (task.deps.length > 0) {
    out.deps = [...task.deps].sort(compareStrings);
  }
  if (task.yolo) {
    out.yolo = true;
  }
  if (task.yolo_before) {
    out.yolo_before = true;
  }
  out.at = task.at;
  out.by = task.by;
  if (task.desc.length > 0) {
    out.desc = task.desc;
  }

  if (format === 'kanvas') {
    if (notesRaw && notesRaw.length > 0) {
      out.notes = notesRaw.map((note) => {
        const entry: BoardJsonNote = {
          at: note.created_at,
          by: note.author_id,
          ...(note.edited_at ? { edited: note.edited_at } : {}),
          text: formatKanvasNoteText(note),
        };
        return entry;
      });
    } else if (task.notes.length > 0) {
      out.notes = task.notes.map((note) => ({
        at: note.at,
        by: note.by,
        ...(note.edited !== undefined ? { edited: note.edited } : {}),
        text:
          note.kind === 'question' && !/^Question:/i.test(note.text.trimStart())
            ? `Question: ${note.text}`
            : note.text,
      }));
    }
    if (task.started !== null) {
      out.started = {
        ...(task.started.at !== undefined ? { at: task.started.at } : {}),
        by: task.started.by,
      };
    }
    return out;
  }

  if (task.started !== null) {
    out.started = {
      ...(task.started.at !== undefined ? { at: task.started.at } : {}),
      by: task.started.by,
    };
  }
  if (task.waiting) {
    out.waiting = true;
  }
  if (task.manual_order !== 0) {
    out.manual_order = task.manual_order;
  }
  if (task.notes.length > 0) {
    out.notes = task.notes.map((note) => ({
      at: note.at,
      by: note.by,
      ...(note.kind !== 'note' ? { kind: note.kind } : {}),
      ...(note.edited !== undefined ? { edited: note.edited } : {}),
      text: note.text,
    }));
  }

  return out;
}

function serializeBoardJson(doc: BoardJsonDocument): string {
  return `${normalizeLf(JSON.stringify(doc, null, 2))}\n`;
}

function sortGroupsDeterministically(groups: ReadonlyArray<Group>): Group[] {
  return [...groups].sort(
    (a, b) =>
      a.position - b.position ||
      compareStrings(a.prefix, b.prefix) ||
      compareStrings(a.id, b.id),
  );
}

function sortCardsForBoardJson(
  cards: ReadonlyArray<Card>,
  groupById: ReadonlyMap<string, Group>,
): Card[] {
  return [...cards].sort((a, b) => {
    const groupA = a.group_id ? groupById.get(a.group_id) : undefined;
    const groupB = b.group_id ? groupById.get(b.group_id) : undefined;
    const posA = groupA ? groupA.position : Number.MAX_SAFE_INTEGER;
    const posB = groupB ? groupB.position : Number.MAX_SAFE_INTEGER;
    if (posA !== posB) {
      return posA - posB;
    }

    const orderA = a.manual_order ?? 0;
    const orderB = b.manual_order ?? 0;
    if (orderA !== orderB) {
      return orderA - orderB;
    }

    const seqA = a.display_seq ?? Number.MAX_SAFE_INTEGER;
    const seqB = b.display_seq ?? Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) {
      return seqA - seqB;
    }

    return (
      compareStrings(a.rank, b.rank) ||
      compareStrings(a.created_at, b.created_at) ||
      compareStrings(a.id, b.id)
    );
  });
}

async function loadBoardContext(store: Store & KanvasCapableStore) {
  const [boardMeta, groups, cards, dependencies, createdEvents] = await Promise.all([
    store.getBoardMeta(),
    store.listGroups(),
    store.listCards(),
    store.listDependencies(),
    store.listEvents({ entity_type: 'card', event_type: 'card.created' }),
  ]);

  const sortedGroups = sortGroupsDeterministically(groups);
  const groupById = new Map(sortedGroups.map((g) => [g.id, g]));
  const cardById = new Map(cards.map((c) => [c.id, c]));

  const createdEventsByCardId = new Map<string, EventRecord>();
  for (const evt of createdEvents) {
    if (!createdEventsByCardId.has(evt.entity_id)) {
      createdEventsByCardId.set(evt.entity_id, evt);
    }
  }

  const depsByCardId = new Map<string, string[]>();
  for (const dep of dependencies) {
    const parentCard = cardById.get(dep.depends_on_id);
    if (!parentCard || parentCard.column === 'archived') {
      continue;
    }
    const parentKey = parentCard.display_id ?? parentCard.id;
    const existing = depsByCardId.get(dep.card_id);
    if (existing) {
      existing.push(parentKey);
    } else {
      depsByCardId.set(dep.card_id, [parentKey]);
    }
  }
  for (const list of depsByCardId.values()) {
    list.sort(compareStrings);
  }

  const notesByCardId = new Map<string, TaskNote[]>();
  await Promise.all(
    cards.map(async (card) => {
      const notes = await store.listTaskNotes(card.id);
      notesByCardId.set(card.id, notes);
    }),
  );

  return {
    boardMeta,
    sortedGroups,
    groupById,
    cards,
    cardById,
    depsByCardId,
    notesByCardId,
    createdEventsByCardId,
  };
}

async function buildBoardJsonInternal(
  store: Store,
  format: 'bates' | 'kanvas',
  options: ExportBoardJsonOptions = {},
): Promise<{
  document: BoardJsonDocument;
  serialized: string;
  sha256: string;
  groupCount: number;
  taskCount: number;
}> {
  assertKanvasCapableStore(store);
  const ctx = await loadBoardContext(store);
  const sortedCards = sortCardsForBoardJson(ctx.cards, ctx.groupById);

  const exportGroups: BoardJsonGroup[] = ctx.sortedGroups.map((group) => {
    const out: BoardJsonGroup = {
      id: group.prefix,
      name: group.name,
    };
    if (group.color && group.color.trim().length > 0) {
      out.color = group.color.trim();
    }
    if (format === 'bates') {
      out.position = group.position;
    }
    return out;
  });

  const exportTasks: BoardJsonTask[] = [];
  const taskHashes: Array<{ cardId: string; digest: string; updatedAt: string }> = [];

  for (const card of sortedCards) {
    if (card.column === 'archived' && !options.include_archived) {
      continue;
    }
    const normalized = normalizeDbCardToTask(
      card,
      ctx.groupById,
      ctx.depsByCardId,
      ctx.notesByCardId,
      ctx.createdEventsByCardId,
    );
    if (!normalized) {
      continue;
    }
    exportTasks.push(
      formatBoardJsonTask(normalized, format, ctx.notesByCardId.get(card.id)),
    );
    taskHashes.push({
      cardId: card.id,
      digest: computeCanonicalTaskDigest(normalized),
      updatedAt: card.updated_at,
    });
  }

  const title = ctx.boardMeta?.name ?? 'Bates Board';
  const document: BoardJsonDocument =
    format === 'kanvas'
      ? {
          kanvas: 1,
          title,
          groups: exportGroups,
          tasks: exportTasks,
        }
      : {
          bates: 1,
          title,
          groups: exportGroups,
          tasks: exportTasks,
        };

  const serialized = serializeBoardJson(document);
  const fileSha256 = sha256Hex(Buffer.from(serialized, 'utf8'));

  if (options.record_hashes !== false) {
    const updatedAt = ctx.boardMeta?.updated_at ?? new Date().toISOString();
    const relPath =
      options.rel_path ?? (format === 'kanvas' ? 'kanvas.json' : 'bates-board.json');

    await store.setExportHash({
      rel_path: relPath,
      sha256: fileSha256,
      entity_type: 'board',
      entity_id: ctx.boardMeta?.id ?? null,
      updated_at: updatedAt,
    });

    for (const group of ctx.sortedGroups) {
      await store.setExportHash({
        rel_path: `${GROUP_HASH_PREFIX}${group.id}`,
        sha256: computeCanonicalGroupDigest({
          id: group.prefix,
          name: group.name,
          ...(group.color ? { color: group.color } : {}),
          position: group.position,
        }),
        entity_type: 'group',
        entity_id: group.id,
        updated_at: group.updated_at,
      });
    }

    for (const entry of taskHashes) {
      await store.setExportHash({
        rel_path: `${TASK_HASH_PREFIX}${entry.cardId}`,
        sha256: entry.digest,
        entity_type: 'card',
        entity_id: entry.cardId,
        updated_at: entry.updatedAt,
      });
    }
  }

  return {
    document,
    serialized,
    sha256: fileSha256,
    groupCount: exportGroups.length,
    taskCount: exportTasks.length,
  };
}

/**
 * Build a typed `BatesBoardJson` (`bates: 1`) document from the store.
 */
export async function buildBatesBoardJson(
  store: Store,
  options?: ExportBoardJsonOptions,
): Promise<BatesBoardJson> {
  const result = await buildBoardJsonInternal(store, 'bates', options);
  return result.document as BatesBoardJson;
}

/**
 * Build a strict `KanvasBoardJson` (`kanvas: 1`) document compatible with XMihura/Kanvas v0.5.0.
 */
export async function buildKanvasBoardJson(
  store: Store,
  options?: ExportBoardJsonOptions,
): Promise<KanvasBoardJson> {
  const result = await buildBoardJsonInternal(store, 'kanvas', options);
  return result.document as KanvasBoardJson;
}

/**
 * Serialize the board as deterministic `bates-board.json` (`bates: 1`) with empty optional keys omitted.
 */
export async function exportBatesBoardJson(
  store: Store,
  options?: ExportBoardJsonOptions,
): Promise<string> {
  const result = await buildBoardJsonInternal(store, 'bates', options);
  return result.serialized;
}

/**
 * Serialize the board as deterministic Kanvas v0.5.0 (`kanvas: 1`) JSON with empty optional keys omitted.
 */
export async function exportKanvasBoardJson(
  store: Store,
  options?: ExportBoardJsonOptions,
): Promise<string> {
  const result = await buildBoardJsonInternal(store, 'kanvas', options);
  return result.serialized;
}

/**
 * Determine whether `auto_mirror_board_json` is enabled via explicit options or `board_meta.config_json`.
 * Defaults to `false` (off by default).
 */
export async function isAutoMirrorBoardJsonEnabled(
  store: Store,
  options?: { auto_mirror_board_json?: boolean | undefined },
): Promise<boolean> {
  if (options?.auto_mirror_board_json !== undefined) {
    return options.auto_mirror_board_json === true;
  }
  const boardMeta = await store.getBoardMeta();
  if (!boardMeta) {
    return false;
  }
  const cfg = parseCardMetadataSafe(boardMeta.config_json);
  return cfg.auto_mirror_board_json === true;
}

async function resolveBoardJsonOutputPath(
  outputPath: string,
  format: 'bates' | 'kanvas',
): Promise<string> {
  const defaultName = format === 'kanvas' ? 'kanvas.json' : 'bates-board.json';
  try {
    const stat = await fs.stat(outputPath);
    if (stat.isDirectory()) {
      return path.join(outputPath, defaultName);
    }
  } catch {
    if (!outputPath.endsWith('.json')) {
      return path.join(outputPath, defaultName);
    }
  }
  return outputPath;
}

async function writeTextFileAtomic(filePath: string, content: string): Promise<void> {
  const resolved = path.resolve(filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmpPath, Buffer.from(content, 'utf8'));
    await fs.rename(tmpPath, resolved);
  } catch (error) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // Ignore cleanup errors on failed atomic write
    }
    throw error;
  }
}

/**
 * Atomically write `bates-board.json` (or `kanvas.json` when `format: 'kanvas'`) to disk.
 * When `options.only_if_auto_mirror` is true, skips writing unless `auto_mirror_board_json` is enabled.
 */
export async function exportBoardJsonFile(
  store: Store,
  outputPath: string,
  options: ExportBoardJsonFileOptions = {},
): Promise<ExportBoardJsonFileResult> {
  const format = options.format ?? 'bates';
  const targetPath = await resolveBoardJsonOutputPath(outputPath, format);

  if (options.only_if_auto_mirror === true) {
    const enabled = await isAutoMirrorBoardJsonEnabled(store, options);
    if (!enabled) {
      return {
        file_path: targetPath,
        format,
        written: false,
        sha256: null,
        group_count: 0,
        task_count: 0,
      };
    }
  }

  const built = await buildBoardJsonInternal(store, format, {
    ...options,
    rel_path: options.rel_path ?? path.basename(targetPath),
  });
  await writeTextFileAtomic(targetPath, built.serialized);

  return {
    file_path: targetPath,
    format,
    written: true,
    sha256: built.sha256,
    group_count: built.groupCount,
    task_count: built.taskCount,
  };
}

function noteSignature(at: string, by: string, text: string): string {
  return `${at}\0${by.trim()}\0${normalizeLf(text).trim()}`;
}

function preserveSqliteImportedCardMetadata(
  store: SqliteStore,
  cardId: string,
  fields: {
    createdAt?: string | undefined;
    startedAt?: string | null | undefined;
    startedBy?: string | null | undefined;
    waitingForHuman?: boolean | undefined;
    questionText?: string | null | undefined;
    askedAt?: string | null | undefined;
    askedBy?: string | null | undefined;
  },
): void {
  store.runInWriteTx(() => {
    const clauses: string[] = [];
    const params: Array<string | number | null> = [];

    if (fields.createdAt !== undefined) {
      clauses.push('created_at = ?');
      params.push(fields.createdAt);
    }
    if (fields.startedAt !== undefined) {
      clauses.push('started_at = ?');
      params.push(fields.startedAt);
    }
    if (fields.startedBy !== undefined) {
      clauses.push('started_by = ?');
      params.push(fields.startedBy);
    }
    if (fields.waitingForHuman !== undefined) {
      clauses.push('waiting_for_human = ?');
      params.push(fields.waitingForHuman ? 1 : 0);
    }
    if (fields.questionText !== undefined) {
      clauses.push('question_text = ?');
      params.push(fields.questionText);
    }
    if (fields.askedAt !== undefined) {
      clauses.push('asked_at = ?');
      params.push(fields.askedAt);
    }
    if (fields.askedBy !== undefined) {
      clauses.push('asked_by = ?');
      params.push(fields.askedBy);
    }

    if (clauses.length === 0) {
      return;
    }
    params.push(cardId);
    store.db.prepare(`UPDATE cards SET ${clauses.join(', ')} WHERE id = ?`).run(...params);
  });
}

function preserveSqliteImportedNoteMetadata(
  store: SqliteStore,
  noteId: string,
  note: NormalizedBoardNote,
): void {
  store.runInWriteTx(() => {
    const authorType = note.by === 'human' || note.by === 'operator' ? 'user' : 'agent';
    store.db
      .prepare(
        `UPDATE task_notes
         SET author_type = ?,
             author_id = ?,
             created_at = ?,
             edited_at = ?
         WHERE id = ?`,
      )
      .run(authorType, note.by, note.at, note.edited ?? null, noteId);
  });
}

async function recordBoardJsonDriftDecision(
  store: Store,
  actor: ActorContext,
  drift: ImportDriftItem,
): Promise<void> {
  await store.proposeDecision(
    {
      title: `Board JSON 3-way conflict: ${drift.entity_id ?? drift.rel_path}`,
      rationale: `Both SQLite WAL and ${drift.rel_path} modified task ${drift.entity_id ?? 'unknown'} since baseline SHA-256 ${drift.expected_sha256 ?? 'none'}. Append-only notes were merged while preserving SQLite leases and receipts.`,
      scope: 'repo',
      scope_target: drift.rel_path,
      rule_kind: 'import_drift',
      rule_key: `import_drift:${drift.rel_path}:${drift.entity_id ?? 'board'}`,
      rule_value: JSON.stringify(drift),
      source_hash: drift.actual_sha256,
    },
    actor,
  );
}

async function appendMissingNotesForCard(
  store: Store & KanvasCapableStore,
  cardId: string,
  existingNotes: ReadonlyArray<TaskNote>,
  incomingNotes: ReadonlyArray<NormalizedBoardNote>,
  actor: ActorContext,
  explicitWaiting: boolean | null,
): Promise<number> {
  const existingKeys = new Set(
    existingNotes.map((n) => noteSignature(n.created_at, n.author_id, n.body)),
  );
  let importedCount = 0;

  for (let i = 0; i < incomingNotes.length; i += 1) {
    const note = incomingNotes[i];
    if (!note || note.text.trim().length === 0) {
      continue;
    }
    const sig = noteSignature(note.at, note.by, note.text);
    if (existingKeys.has(sig)) {
      continue;
    }

    const isLast = i === incomingNotes.length - 1;
    const shouldAskHuman =
      note.kind === 'question' &&
      isLast &&
      explicitWaiting !== false;

    if (shouldAskHuman) {
      const asked = await store.askHuman(
        {
          card_id: cardId,
          question: note.text.trim(),
          asked_by: note.by,
        },
        actor,
      );
      if (store instanceof SqliteStore) {
        preserveSqliteImportedNoteMetadata(store, asked.note.id, note);
        preserveSqliteImportedCardMetadata(store, cardId, {
          askedAt: note.at,
          askedBy: note.by,
        });
      }
    } else {
      const created = await store.createTaskNote(
        {
          card_id: cardId,
          kind: note.kind,
          body: note.text.trim(),
        },
        actor,
      );
      if (store instanceof SqliteStore) {
        preserveSqliteImportedNoteMetadata(store, created.note.id, note);
      }
    }

    existingKeys.add(sig);
    importedCount += 1;
  }

  return importedCount;
}

/**
 * Import either `bates-board.json` (`bates: 1`) or `kanvas.json` (`kanvas: 1`) with
 * SHA-256 baseline tracking and 3-way merge drift reconciliation against SQLite WAL.
 */
export async function importBoardJson(
  store: Store,
  jsonText: string,
  actor: ActorContext,
  options: ImportBoardJsonOptions = {},
): Promise<BoardJsonImportResult> {
  assertKanvasCapableStore(store);

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(jsonText);
  } catch (error) {
    throw validationError('Invalid board JSON syntax', {
      cause: error instanceof Error ? error.message : String(error),
    });
  }

  const parsed = BoardJsonInputSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw validationError('Invalid Bates/Kanvas board JSON schema', {
      issues: parsed.error.issues,
    });
  }

  const doc = parsed.data;
  const format: 'bates' | 'kanvas' = doc.bates === 1 ? 'bates' : 'kanvas';
  const relPath =
    options.rel_path ?? (format === 'kanvas' ? 'kanvas.json' : 'bates-board.json');
  const onConflict = options.on_conflict ?? 'report';
  const shouldRecordDriftDecisions = options.record_drift_decisions !== false;
  const nowIso = new Date().toISOString();

  // Reconcile board title
  const existingMeta = await store.getBoardMeta();
  const normalizedTitle = doc.title.trim() || 'Bates Board';
  if (existingMeta === null) {
    await store.upsertBoardMeta(
      {
        id: 'default',
        name: normalizedTitle,
        description: '',
        config_json: '{}',
      },
      actor,
    );
  } else if (existingMeta.name !== normalizedTitle) {
    const fileBaseHash = await store.getExportHash(relPath);
    if (fileBaseHash === null || onConflict === 'prefer_json') {
      await store.upsertBoardMeta(
        {
          id: existingMeta.id,
          name: normalizedTitle,
          description: existingMeta.description,
          config_json: existingMeta.config_json,
        },
        actor,
      );
    }
  }

  // Pass 1: Reconcile explicit + implicit groups
  const normalizedTasks = doc.tasks.map((t) =>
    normalizeIncomingTask(t, nowIso, actor.actor_id),
  );

  const explicitGroupMap = new Map<
    string,
    { id: string; name: string; color?: string | undefined; position: number }
  >();
  for (let idx = 0; idx < doc.groups.length; idx += 1) {
    const g = doc.groups[idx];
    if (!g) {
      continue;
    }
    const prefix = g.id.trim().toUpperCase();
    explicitGroupMap.set(prefix, {
      id: prefix,
      name: g.name.trim(),
      ...(g.color ? { color: g.color.trim() } : {}),
      position: g.position ?? idx,
    });
  }
  for (const task of normalizedTasks) {
    if (task.group && !explicitGroupMap.has(task.group)) {
      explicitGroupMap.set(task.group, {
        id: task.group,
        name: task.group,
        position: explicitGroupMap.size,
      });
    }
  }

  let importedGroups = 0;
  let updatedGroups = 0;
  const existingGroups = await store.listGroups();
  const groupByPrefix = new Map<string, Group>(
    existingGroups.map((g) => [g.prefix.toUpperCase(), g]),
  );

  for (const incomingGroup of explicitGroupMap.values()) {
    const existingGroup = groupByPrefix.get(incomingGroup.id);
    if (!existingGroup) {
      const created = await store.createGroup(
        {
          name: incomingGroup.name,
          prefix: incomingGroup.id,
          color: incomingGroup.color ?? null,
          position: incomingGroup.position,
        },
        actor,
      );
      groupByPrefix.set(created.group.prefix.toUpperCase(), created.group);
      importedGroups += 1;
      await store.setExportHash({
        rel_path: `${GROUP_HASH_PREFIX}${created.group.id}`,
        sha256: computeCanonicalGroupDigest(incomingGroup),
        entity_type: 'group',
        entity_id: created.group.id,
        updated_at: created.group.updated_at,
      });
      continue;
    }

    const incomingGroupDigest = computeCanonicalGroupDigest(incomingGroup);
    const currentDbGroupDigest = computeCanonicalGroupDigest({
      id: existingGroup.prefix,
      name: existingGroup.name,
      ...(existingGroup.color ? { color: existingGroup.color } : {}),
      position: existingGroup.position,
    });
    const baseGroupHash = await store.getExportHash(`${GROUP_HASH_PREFIX}${existingGroup.id}`);

    if (
      incomingGroupDigest !== currentDbGroupDigest &&
      (baseGroupHash === null || currentDbGroupDigest === baseGroupHash.sha256 || onConflict === 'prefer_json')
    ) {
      const updated = await store.updateGroup(
        {
          id: existingGroup.id,
          name: incomingGroup.name,
          color: incomingGroup.color ?? null,
          position: incomingGroup.position,
        },
        actor,
      );
      groupByPrefix.set(updated.group.prefix.toUpperCase(), updated.group);
      updatedGroups += 1;
      await store.setExportHash({
        rel_path: `${GROUP_HASH_PREFIX}${updated.group.id}`,
        sha256: incomingGroupDigest,
        entity_type: 'group',
        entity_id: updated.group.id,
        updated_at: updated.group.updated_at,
      });
    }
  }

  // Load existing cards, deps, notes, and creation events for 3-way comparison
  const initialCtx = await loadBoardContext(store);
  const existingCardByKey = new Map<string, Card>();
  for (const card of initialCtx.cards) {
    existingCardByKey.set(card.id, card);
    if (card.display_id) {
      existingCardByKey.set(card.display_id, card);
      existingCardByKey.set(card.display_id.toUpperCase(), card);
    }
  }

  const taskKeyToCardId = new Map<string, string>();
  for (const card of initialCtx.cards) {
    taskKeyToCardId.set(card.id, card.id);
    if (card.display_id) {
      taskKeyToCardId.set(card.display_id, card.id);
      taskKeyToCardId.set(card.display_id.toUpperCase(), card.id);
    }
  }

  const drifts: ImportDriftItem[] = [];
  let importedCards = 0;
  let updatedCards = 0;
  let importedNotes = 0;
  let skippedUnchanged = 0;

  interface PendingCardPostPass {
    task: NormalizedBoardTask;
    rawTask: BoardJsonTask;
    cardId: string;
    isNew: boolean;
    applyDepsMode: 'sync' | 'union' | 'none';
    applyYolo: boolean;
  }
  const postPassList: PendingCardPostPass[] = [];

  // Pass 2: Create or 3-way merge cards & notes
  for (let idx = 0; idx < normalizedTasks.length; idx += 1) {
    const task = normalizedTasks[idx]!;
    const rawTask = doc.tasks[idx]!;
    const targetGroup = task.group ? groupByPrefix.get(task.group) ?? null : null;
    const existingCard =
      existingCardByKey.get(task.id) ??
      existingCardByKey.get(task.id.toUpperCase()) ??
      null;

    if (!existingCard) {
      const targetColumn: CardColumn = KANVAS_STATE_TO_COLUMN[task.state];
      const parsedDisplay = targetGroup
        ? parseDisplayId(task.id, targetGroup.prefix)
        : null;
      const createInput = {
        ...(parsedDisplay ? {} : { id: task.id }),
        title: task.title,
        description: task.desc,
        ...(targetGroup
          ? {
              group_id: targetGroup.id,
              ...(parsedDisplay
                ? {
                    display_seq: parsedDisplay.seq,
                    display_id: parsedDisplay.canonicalId,
                  }
                : {}),
            }
          : {}),
        started_by: task.started ? task.started.by : null,
        manual_order: task.manual_order,
        metadata_json: withCreatedByMetadata('{}', task.by),
      };

      const created =
        task.state === 'proposed'
          ? await store.proposeTask(createInput, actor)
          : await store.createCard({ ...createInput, column: targetColumn }, actor);

      if (store instanceof SqliteStore) {
        preserveSqliteImportedCardMetadata(store, created.card.id, {
          createdAt: task.at,
          startedAt: task.started?.at ?? (task.started ? created.card.started_at ?? task.at : null),
          startedBy: task.started ? task.started.by : null,
        });
      }

      const explicitWaiting =
        rawTask.waiting !== undefined ? task.waiting : null;
      importedNotes += await appendMissingNotesForCard(
        store,
        created.card.id,
        [],
        task.notes,
        actor,
        explicitWaiting,
      );

      if (
        task.waiting &&
        task.waiting_question &&
        !task.notes.some((n) => n.kind === 'question')
      ) {
        const asked = await store.askHuman(
          {
            card_id: created.card.id,
            question: task.waiting_question,
            ...(task.waiting_by ? { asked_by: task.waiting_by } : {}),
          },
          actor,
        );
        if (store instanceof SqliteStore && task.waiting_at) {
          preserveSqliteImportedCardMetadata(store, created.card.id, {
            askedAt: task.waiting_at,
          });
          preserveSqliteImportedNoteMetadata(store, asked.note.id, {
            at: task.waiting_at,
            by: task.waiting_by ?? task.by,
            kind: 'question',
            text: task.waiting_question,
          });
        }
        importedNotes += 1;
      }

      taskKeyToCardId.set(task.id, created.card.id);
      taskKeyToCardId.set(task.id.toUpperCase(), created.card.id);
      taskKeyToCardId.set(created.card.id, created.card.id);
      if (created.card.display_id) {
        taskKeyToCardId.set(created.card.display_id, created.card.id);
        taskKeyToCardId.set(created.card.display_id.toUpperCase(), created.card.id);
      }

      importedCards += 1;
      postPassList.push({
        task,
        rawTask,
        cardId: created.card.id,
        isNew: true,
        applyDepsMode: 'sync',
        applyYolo: true,
      });
      continue;
    }

    // Existing card: compute 3-way digests
    taskKeyToCardId.set(task.id, existingCard.id);
    taskKeyToCardId.set(task.id.toUpperCase(), existingCard.id);

    const dbNormalized = normalizeDbCardToTask(
      existingCard,
      initialCtx.groupById,
      initialCtx.depsByCardId,
      initialCtx.notesByCardId,
      initialCtx.createdEventsByCardId,
    );
    const incomingHash = computeCanonicalTaskDigest(task);
    const currentDbHash = dbNormalized ? computeCanonicalTaskDigest(dbNormalized) : null;
    const baseHashRecord = await store.getExportHash(`${TASK_HASH_PREFIX}${existingCard.id}`);
    const baseHash = baseHashRecord?.sha256 ?? null;

    if (
      (baseHash !== null && incomingHash === baseHash) ||
      (currentDbHash !== null && incomingHash === currentDbHash)
    ) {
      skippedUnchanged += 1;
      continue;
    }

    const [activeLease, receipts] = await Promise.all([
      store.getActiveLease(existingCard.id),
      store.listReceipts(existingCard.id),
    ]);
    const hasProtectedRuntimeState = activeLease !== null || receipts.length > 0;
    const dbUnchangedSinceBase =
      baseHash !== null && currentDbHash !== null && currentDbHash === baseHash;
    const canApplyScalarChanges =
      !hasProtectedRuntimeState &&
      (dbUnchangedSinceBase || (baseHash === null && onConflict !== 'prefer_db') || onConflict === 'prefer_json');

    const existingNotes = initialCtx.notesByCardId.get(existingCard.id) ?? [];
    const explicitWaiting = rawTask.waiting !== undefined ? task.waiting : null;

    if (canApplyScalarChanges) {
      const targetColumn: CardColumn = KANVAS_STATE_TO_COLUMN[task.state];
      const nextGroupId = targetGroup?.id ?? null;
      const groupChanged = nextGroupId !== (existingCard.group_id ?? null);
      const nextMetadataJson = withCreatedByMetadata(existingCard.metadata_json, task.by);

      await store.updateCard(
        {
          id: existingCard.id,
          expected_version: existingCard.version,
          title: task.title,
          description: task.desc,
          column: targetColumn,
          ...(groupChanged ? { group_id: nextGroupId } : {}),
          started_by: task.started ? task.started.by : null,
          manual_order: task.manual_order,
          metadata_json: nextMetadataJson,
        },
        actor,
      );

      if (store instanceof SqliteStore) {
        preserveSqliteImportedCardMetadata(store, existingCard.id, {
          ...(task.started?.at !== undefined ? { startedAt: task.started.at } : {}),
          ...(task.started === null ? { startedAt: null, startedBy: null } : {}),
        });
      }

      importedNotes += await appendMissingNotesForCard(
        store,
        existingCard.id,
        existingNotes,
        task.notes,
        actor,
        explicitWaiting,
      );

      updatedCards += 1;
      postPassList.push({
        task,
        rawTask,
        cardId: existingCard.id,
        isNew: false,
        applyDepsMode: 'sync',
        applyYolo: true,
      });
    } else {
      // Concurrent SQLite + JSON edit or protected active lease/receipt:
      // Safely merge append-only notes without clobbering leases/receipts, and record drift.
      const addedNotesCount = await appendMissingNotesForCard(
        store,
        existingCard.id,
        existingNotes,
        task.notes,
        actor,
        explicitWaiting,
      );
      importedNotes += addedNotesCount;

      const drift: ImportDriftItem = {
        rel_path: relPath,
        entity_type: 'card',
        entity_id: existingCard.display_id ?? existingCard.id,
        expected_sha256: baseHash,
        actual_sha256: incomingHash,
        reason: 'modified_on_disk',
      };
      drifts.push(drift);
      if (shouldRecordDriftDecisions) {
        await recordBoardJsonDriftDecision(store, actor, drift);
      }

      postPassList.push({
        task,
        rawTask,
        cardId: existingCard.id,
        isNew: false,
        applyDepsMode: 'union',
        applyYolo: false,
      });
    }
  }

  // Pass 3: Reconcile dependencies
  let addedDependencies = 0;
  let removedDependencies = 0;
  const existingDeps = await store.listDependencies();
  const existingDepSet = new Set(
    existingDeps.map((d) => `${d.card_id}\0${d.depends_on_id}`),
  );
  const depsByCardIdCurrent = new Map<string, Set<string>>();
  for (const dep of existingDeps) {
    let set = depsByCardIdCurrent.get(dep.card_id);
    if (!set) {
      set = new Set();
      depsByCardIdCurrent.set(dep.card_id, set);
    }
    set.add(dep.depends_on_id);
  }

  for (const item of postPassList) {
    if (item.applyDepsMode === 'none') {
      continue;
    }

    const desiredParentIds = new Set<string>();
    for (const depKey of item.task.deps) {
      const resolvedId =
        taskKeyToCardId.get(depKey) ?? taskKeyToCardId.get(depKey.toUpperCase());
      if (!resolvedId) {
        throw validationError(
          `Task '${item.task.id}' depends on unknown task '${depKey}'`,
          { task_id: item.task.id, depends_on: depKey },
        );
      }
      desiredParentIds.add(resolvedId);
    }

    const sortedDesired = [...desiredParentIds].sort(compareStrings);
    for (const parentId of sortedDesired) {
      const key = `${item.cardId}\0${parentId}`;
      if (!existingDepSet.has(key)) {
        await store.addDependency({ card_id: item.cardId, depends_on_id: parentId }, actor);
        existingDepSet.add(key);
        let set = depsByCardIdCurrent.get(item.cardId);
        if (!set) {
          set = new Set();
          depsByCardIdCurrent.set(item.cardId, set);
        }
        set.add(parentId);
        addedDependencies += 1;
      }
    }

    if (item.applyDepsMode === 'sync') {
      const currentParents = [...(depsByCardIdCurrent.get(item.cardId) ?? [])].sort(
        compareStrings,
      );
      for (const existingParentId of currentParents) {
        if (!desiredParentIds.has(existingParentId)) {
          const res = await store.removeDependency(item.cardId, existingParentId, actor);
          if (res.removed) {
            existingDepSet.delete(`${item.cardId}\0${existingParentId}`);
            depsByCardIdCurrent.get(item.cardId)?.delete(existingParentId);
            removedDependencies += 1;
          }
        }
      }
    }
  }

  // Pass 4: Apply YOLO modes after dependencies are wired
  for (const item of postPassList) {
    if (!item.applyYolo) {
      continue;
    }
    const desiredYolo: YoloMode = item.task.yolo_before
      ? 'yolo_before'
      : item.task.yolo
        ? 'yolo'
        : 'off';
    const currentCard = await store.getCardOrThrow(item.cardId);
    const currentYolo: YoloMode = currentCard.yolo_mode ?? 'off';
    if (desiredYolo === currentYolo) {
      continue;
    }
    if (currentCard.column === 'done' || currentCard.column === 'archived') {
      continue;
    }
    const yoloActor: ActorContext =
      actor.actor_type === 'user' ? actor : { actor_type: 'user', actor_id: 'human' };
    await store.setYoloMode(
      {
        card_id: currentCard.id,
        yolo_mode: desiredYolo,
      },
      yoloActor,
    );
  }

  // Pass 5: Reconcile explicit manual_order per group when present
  const groupTasksByPrefix = new Map<string, PendingCardPostPass[]>();
  for (const item of postPassList) {
    if (item.task.group && item.rawTask.manual_order !== undefined) {
      const list = groupTasksByPrefix.get(item.task.group);
      if (list) {
        list.push(item);
      } else {
        groupTasksByPrefix.set(item.task.group, [item]);
      }
    }
  }
  for (const [prefix, items] of groupTasksByPrefix.entries()) {
    const group = groupByPrefix.get(prefix);
    if (!group) {
      continue;
    }
    const groupCards = await store.listCards({ group_id: group.id });
    const incomingOrderById = new Map(items.map((it) => [it.cardId, it.task.manual_order]));
    const orderedIds = [...groupCards]
      .sort((a, b) => {
        const oa = incomingOrderById.get(a.id) ?? a.manual_order ?? 0;
        const ob = incomingOrderById.get(b.id) ?? b.manual_order ?? 0;
        if (oa !== ob) {
          return oa - ob;
        }
        return (a.display_seq ?? 0) - (b.display_seq ?? 0) || compareStrings(a.id, b.id);
      })
      .map((c) => c.id);
    if (orderedIds.length > 0) {
      await store.reorderGroupCards({ group_id: group.id, card_ids: orderedIds }, actor);
    }
  }

  // Pass 6: Refresh export_hashes baseline only for tasks created/updated from JSON (not drifted or DB-diverged skipped tasks)
  const driftedIds = new Set(drifts.map((d) => d.entity_id).filter((id): id is string => id !== null));
  const syncedCardIds = new Set(postPassList.map((item) => item.cardId));
  const finalCtx = await loadBoardContext(store);
  for (const card of finalCtx.cards) {
    if (card.column === 'archived' || !syncedCardIds.has(card.id)) {
      continue;
    }
    const cardKey = card.display_id ?? card.id;
    if (driftedIds.has(cardKey) || driftedIds.has(card.id)) {
      continue;
    }
    const normalized = normalizeDbCardToTask(
      card,
      finalCtx.groupById,
      finalCtx.depsByCardId,
      finalCtx.notesByCardId,
      finalCtx.createdEventsByCardId,
    );
    if (!normalized) {
      continue;
    }
    await store.setExportHash({
      rel_path: `${TASK_HASH_PREFIX}${card.id}`,
      sha256: computeCanonicalTaskDigest(normalized),
      entity_type: 'card',
      entity_id: card.id,
      updated_at: card.updated_at,
    });
  }

  if (drifts.length === 0) {
    await store.setExportHash({
      rel_path: relPath,
      sha256: sha256Hex(Buffer.from(jsonText, 'utf8')),
      entity_type: 'board',
      entity_id: (await store.getBoardMeta())?.id ?? null,
      updated_at: nowIso,
    });
  }

  // Pass 7: Respect auto_mirror_board_json (off by default)
  let mirroredFilePath: string | null = null;
  if (options.auto_mirror_board_json === true && options.mirror_path) {
    const mirrorResult = await exportBoardJsonFile(store, options.mirror_path, {
      format: 'bates',
      auto_mirror_board_json: true,
    });
    if (mirrorResult.written) {
      mirroredFilePath = mirrorResult.file_path;
    }
  }

  return {
    format,
    imported_groups: importedGroups,
    updated_groups: updatedGroups,
    imported_cards: importedCards,
    updated_cards: updatedCards,
    imported_notes: importedNotes,
    added_dependencies: addedDependencies,
    removed_dependencies: removedDependencies,
    skipped_unchanged: skippedUnchanged,
    drifts,
    mirrored_file_path: mirroredFilePath,
  };
}

/**
 * Read a `bates-board.json` or `kanvas.json` file from disk and import it via `importBoardJson`.
 */
export async function importBoardJsonFile(
  store: Store,
  inputPath: string,
  actor: ActorContext,
  options: ImportBoardJsonOptions = {},
): Promise<BoardJsonImportResult> {
  const jsonText = await fs.readFile(inputPath, 'utf8');
  return importBoardJson(store, jsonText, actor, {
    ...options,
    rel_path: options.rel_path ?? path.basename(inputPath),
  });
}
