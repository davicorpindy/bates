/**
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * Self-contained offline single-file HTML snapshot exporter (`b8s export --html`).
 * Graph layout & viewer semantics adapted from XMihura/Kanvas (`kanvas.html` v0.5.0).
 *
 * Copyright (c) 2026 XMihura (Kanvas snapshot viewer & DAG graph semantics)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  SqliteStore,
  computeDerivedBlocked,
  validationError,
  type Artifact,
  type Card,
  type CardColumn,
  type Group,
  type Store,
  type TaskNote,
  type YoloMode,
} from '@bates/core';
import {
  GRAPH_CONSTANTS,
  GROUP_COLORS,
  curvePath,
  edgeCurve,
  inPort,
  layoutGraph,
  outPort,
  type CubicSegment,
  type GraphGroupInput,
  type GraphLayoutResult,
  type GraphTaskInput,
  type GraphTaskState,
} from '@bates/graph';
import { compareStrings, normalizeLf, sha256Hex } from './exporter.js';

export type SnapshotKanvasState = GraphTaskState;

export interface ExportHtmlSnapshotOptions {
  title?: string | undefined;
  artifactsDir?: string | undefined;
  include_archived?: boolean | undefined;
  exportedAt?: string | undefined;
  levelGap?: number | undefined;
  readArtifactData?: ((artifact: Artifact) => Promise<Uint8Array | null>) | undefined;
}

export interface ExportHtmlSnapshotResult {
  html: string;
  sha256: string;
  title: string;
  exported_at: string;
  group_count: number;
  task_count: number;
  embedded_image_count: number;
}

export interface ExportHtmlSnapshotFileResult {
  file_path: string;
  written: boolean;
  sha256: string;
  title: string;
  exported_at: string;
  group_count: number;
  task_count: number;
  embedded_image_count: number;
}

interface SnapshotGroup {
  id: string;
  prefix: string;
  name: string;
  color: string;
  position: number;
}

interface SnapshotAttachment {
  id: string;
  label: string;
  mime_type: string;
  byte_size: number;
  src: string;
}

interface SnapshotNote {
  id: string;
  at: string;
  by: string;
  kind: string;
  edited?: string | undefined;
  text: string;
  attachments: SnapshotAttachment[];
}

interface SnapshotTask {
  id: string;
  display_id: string;
  title: string;
  column: CardColumn;
  state: SnapshotKanvasState;
  derived_blocked: boolean;
  waiting_for_human: boolean;
  question_text: string | null;
  asked_by: string | null;
  asked_at: string | null;
  yolo_mode: YoloMode;
  priority: string;
  department: string | null;
  group_id: string | null;
  group_prefix: string | null;
  deps: string[];
  blocked_by: string[];
  manual_order: number;
  started_by: string | null;
  started_at: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  completion_summary: string | null;
  desc: string;
  notes: SnapshotNote[];
  attachments: SnapshotAttachment[];
}

interface SnapshotPlacedLane {
  id: string | null;
  name: string;
  color: string;
  track: number;
  left: number;
  top: number;
  width: number;
  height: number;
  total: number;
  done: number;
  empty: boolean;
}

interface SnapshotPlacedEdge {
  from: string;
  to: string;
  d: string;
  implied?: boolean | undefined;
  yolo?: boolean | undefined;
  revealed?: boolean | undefined;
}

interface SnapshotPlacedStub {
  key: string;
  groupId: string | null;
  ids: string[];
  folded: string[];
  open: boolean;
  x: number;
  y: number;
}

interface SnapshotPrecomputedLayout {
  vertical: boolean;
  width: number;
  height: number;
  pos: Record<string, { x: number; y: number }>;
  lanes: SnapshotPlacedLane[];
  edges: SnapshotPlacedEdge[];
  stubs: SnapshotPlacedStub[];
  yolo: {
    cover: Record<string, string>;
    targets: string[];
    stopBefore: string[];
    upstream: string[];
  };
}

interface SnapshotPayload {
  bates_snapshot: 1;
  title: string;
  exported_at: string;
  constants: {
    CW: number;
    CH: number;
    STUB: number;
    LANE_HEAD: number;
    LANE_PAD: number;
    ARROW: number;
  };
  groups: SnapshotGroup[];
  tasks: SnapshotTask[];
  layouts: {
    h_done: SnapshotPrecomputedLayout;
    h_active: SnapshotPrecomputedLayout;
    v_done: SnapshotPrecomputedLayout;
    v_active: SnapshotPrecomputedLayout;
    h_expanded?: SnapshotPrecomputedLayout | undefined;
    v_expanded?: SnapshotPrecomputedLayout | undefined;
  };
  images: Record<string, string>;
}

const DEFAULT_LEVEL_GAP = 90;

const RASTER_MAGIC_ALLOWED = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

function detectRasterImageMime(data: Uint8Array): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  if (data.length >= 6) {
    const header6 = Buffer.from(data.subarray(0, 6)).toString('ascii');
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return 'image/gif';
    }
  }
  if (
    data.length >= 12 &&
    Buffer.from(data.subarray(0, 4)).toString('ascii') === 'RIFF' &&
    Buffer.from(data.subarray(8, 12)).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function mapCardColumnToKanvasState(column: CardColumn): SnapshotKanvasState {
  switch (column) {
    case 'backlog':
      return 'proposed';
    case 'ready':
    case 'blocked':
      return 'todo';
    case 'in_progress':
      return 'doing';
    case 'review':
      return 'review';
    case 'done':
    case 'archived':
      return 'done';
  }
}

function sortGroupsDeterministically(groups: ReadonlyArray<Group>): Group[] {
  return [...groups].sort(
    (a, b) =>
      a.position - b.position ||
      compareStrings(a.prefix, b.prefix) ||
      compareStrings(a.id, b.id),
  );
}

function sortCardsDeterministically(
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

function serializeLayoutResult(layout: GraphLayoutResult): SnapshotPrecomputedLayout {
  const pos: Record<string, { x: number; y: number }> = {};
  const sortedPosKeys = [...layout.pos.keys()].sort(compareStrings);
  for (const key of sortedPosKeys) {
    const pt = layout.pos.get(key);
    if (pt) {
      pos[key] = { x: pt.x, y: pt.y };
    }
  }

  const edges: SnapshotPlacedEdge[] = layout.edges.map((edge) => {
    let segs: readonly CubicSegment[] = edge.segs;
    if (segs.length === 0) {
      const fromPos = layout.pos.get(edge.from);
      const toPos = layout.pos.get(edge.to);
      if (fromPos && toPos) {
        segs = [
          edgeCurve(
            outPort(fromPos, layout.vertical),
            inPort(toPos, layout.vertical),
            layout.vertical,
            36,
            GRAPH_CONSTANTS.ARROW,
          ),
        ];
      }
    }
    return {
      from: edge.from,
      to: edge.to,
      d: curvePath(segs),
      ...(edge.implied ? { implied: true } : {}),
      ...(edge.yolo ? { yolo: true } : {}),
      ...(edge.revealed ? { revealed: true } : {}),
    };
  });

  const cover: Record<string, string> = {};
  if (layout.yolo) {
    const coverKeys = [...layout.yolo.cover.keys()].sort(compareStrings);
    for (const k of coverKeys) {
      const target = layout.yolo.cover.get(k);
      if (target !== undefined) {
        cover[k] = target;
      }
    }
  }

  return {
    vertical: layout.vertical,
    width: layout.width,
    height: layout.height,
    pos,
    lanes: layout.lanes.map((lane) => ({ ...lane })),
    edges,
    stubs: layout.stubs.map((stub) => ({
      key: stub.key,
      groupId: stub.groupId,
      ids: [...stub.ids],
      folded: [...stub.folded],
      open: stub.open,
      x: stub.x,
      y: stub.y,
    })),
    yolo: {
      cover,
      targets: [...(layout.yolo?.targets ?? [])],
      stopBefore: [...(layout.yolo?.stopBefore ?? [])],
      upstream: [...(layout.yolo?.upstream ?? [])],
    },
  };
}

function isWithinRoot(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel !== '' && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function inferArtifactsDirFromStore(store: Store): string | undefined {
  if (!(store instanceof SqliteStore)) {
    return undefined;
  }
  try {
    const rows = store.db.prepare('PRAGMA database_list').all() as Array<{
      name?: string;
      file?: string;
    }>;
    const main = rows.find((row) => row.name === 'main');
    const file = main?.file?.trim();
    if (file && file.length > 0 && file !== ':memory:') {
      return path.join(path.dirname(file), 'artifacts');
    }
  } catch {
    // Ignore pragma lookup errors
  }
  return undefined;
}

async function readSafeFileUnderRoot(rootDir: string, relOrStoragePath: string): Promise<Uint8Array | null> {
  if (relOrStoragePath.length === 0 || relOrStoragePath.includes('\0')) {
    return null;
  }
  const resolvedRoot = path.resolve(rootDir);
  const candidatePath = path.resolve(resolvedRoot, relOrStoragePath);
  if (!isWithinRoot(resolvedRoot, candidatePath)) {
    return null;
  }
  try {
    const [realRoot, realTarget] = await Promise.all([
      fs.realpath(resolvedRoot),
      fs.realpath(candidatePath),
    ]);
    if (!isWithinRoot(realRoot, realTarget)) {
      return null;
    }
    const stat = await fs.stat(realTarget);
    if (!stat.isFile()) {
      return null;
    }
    return await fs.readFile(realTarget);
  } catch {
    return null;
  }
}

function extractImageReferencesFromText(text: string): string[] {
  const refs: string[] = [];
  if (!text) {
    return refs;
  }

  const mdImgRe = /!\[[^\]]*\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = mdImgRe.exec(text)) !== null) {
    const target = match[1]?.trim();
    if (target) {
      refs.push(target);
    }
  }

  const htmlImgRe = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
  while ((match = htmlImgRe.exec(text)) !== null) {
    const target = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (target) {
      refs.push(target);
    }
  }

  return refs;
}

function extractArtifactIdFromUrl(rawUrl: string): string | null {
  const clean = rawUrl.split(/[?#]/)[0] ?? '';
  if (!clean.startsWith('/api/artifacts/')) {
    return null;
  }
  const encodedId = clean.slice('/api/artifacts/'.length);
  if (!encodedId || encodedId.includes('/')) {
    return null;
  }
  try {
    return decodeURIComponent(encodedId);
  } catch {
    return encodedId;
  }
}

function escapeJsonForHtmlScript(json: string): string {
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function resolveEmbeddedImages(params: {
  store: Store;
  cards: ReadonlyArray<Card>;
  notesByCardId: ReadonlyMap<string, ReadonlyArray<TaskNote>>;
  artifacts: ReadonlyArray<Artifact>;
  artifactsDir: string | undefined;
  readArtifactData?: ((artifact: Artifact) => Promise<Uint8Array | null>) | undefined;
}): Promise<{
  images: Record<string, string>;
  cardAttachments: Map<string, SnapshotAttachment[]>;
  noteAttachments: Map<string, SnapshotAttachment[]>;
}> {
  const artifactById = new Map<string, Artifact>(params.artifacts.map((a) => [a.id, a]));
  const dataUriByArtifactId = new Map<string, { dataUri: string; mime: string }>();
  const images: Record<string, string> = {};

  const loadRasterArtifact = async (artifact: Artifact): Promise<{ dataUri: string; mime: string } | null> => {
    const cached = dataUriByArtifactId.get(artifact.id);
    if (cached) {
      return cached;
    }
    const normalizedMime = artifact.mime_type.trim().toLowerCase().split(';')[0]?.trim() ?? '';
    if (normalizedMime === 'image/svg+xml') {
      return null;
    }

    let bytes: Uint8Array | null = null;
    if (params.readArtifactData) {
      bytes = await params.readArtifactData(artifact).catch(() => null);
    }
    if (!bytes && params.artifactsDir) {
      bytes = await readSafeFileUnderRoot(params.artifactsDir, artifact.storage_path);
    }
    if (!bytes || bytes.byteLength === 0) {
      return null;
    }

    const detectedMime = detectRasterImageMime(bytes);
    if (!detectedMime) {
      return null;
    }
    if (normalizedMime.startsWith('image/') && !RASTER_MAGIC_ALLOWED.has(normalizedMime)) {
      return null;
    }

    const dataUri = `data:${detectedMime};base64,${Buffer.from(bytes).toString('base64')}`;
    const entry = { dataUri, mime: detectedMime };
    dataUriByArtifactId.set(artifact.id, entry);
    images[`/api/artifacts/${artifact.id}`] = dataUri;
    const encodedKey = `/api/artifacts/${encodeURIComponent(artifact.id)}`;
    if (encodedKey !== `/api/artifacts/${artifact.id}`) {
      images[encodedKey] = dataUri;
    }
    return entry;
  };

  const cardAttachments = new Map<string, SnapshotAttachment[]>();
  const noteAttachments = new Map<string, SnapshotAttachment[]>();
  const cardIdSet = new Set(params.cards.map((c) => c.id));

  for (const artifact of params.artifacts) {
    if (!cardIdSet.has(artifact.card_id)) {
      continue;
    }
    const loaded = await loadRasterArtifact(artifact);
    if (!loaded) {
      continue;
    }
    const att: SnapshotAttachment = {
      id: artifact.id,
      label: artifact.label ?? artifact.id,
      mime_type: loaded.mime,
      byte_size: artifact.byte_size,
      src: `/api/artifacts/${encodeURIComponent(artifact.id)}`,
    };
    const list = cardAttachments.get(artifact.card_id);
    if (list) {
      list.push(att);
    } else {
      cardAttachments.set(artifact.card_id, [att]);
    }
  }

  for (const card of params.cards) {
    const notes = params.notesByCardId.get(card.id) ?? [];
    for (const note of notes) {
      const atts: SnapshotAttachment[] = [];
      for (const attId of note.attachment_ids) {
        let artifact = artifactById.get(attId);
        if (!artifact) {
          artifact = (await params.store.getArtifact(attId)) ?? undefined;
          if (artifact) {
            artifactById.set(artifact.id, artifact);
          }
        }
        if (!artifact) {
          continue;
        }
        const loaded = await loadRasterArtifact(artifact);
        if (!loaded) {
          continue;
        }
        atts.push({
          id: artifact.id,
          label: artifact.label ?? artifact.id,
          mime_type: loaded.mime,
          byte_size: artifact.byte_size,
          src: `/api/artifacts/${encodeURIComponent(artifact.id)}`,
        });
      }
      if (atts.length > 0) {
        noteAttachments.set(note.id, atts);
      }
    }
  }

  const textSources: string[] = [];
  for (const card of params.cards) {
    if (card.description) {
      textSources.push(card.description);
    }
    for (const note of params.notesByCardId.get(card.id) ?? []) {
      if (note.body) {
        textSources.push(note.body);
      }
    }
  }

  for (const text of textSources) {
    const refs = extractImageReferencesFromText(text);
    for (const ref of refs) {
      const artifactId = extractArtifactIdFromUrl(ref);
      if (artifactId) {
        let artifact = artifactById.get(artifactId);
        if (!artifact) {
          artifact = (await params.store.getArtifact(artifactId)) ?? undefined;
          if (artifact) {
            artifactById.set(artifact.id, artifact);
          }
        }
        if (artifact) {
          await loadRasterArtifact(artifact);
        }
        continue;
      }

      if (
        params.artifactsDir &&
        !ref.startsWith('/') &&
        !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(ref) &&
        !images[ref]
      ) {
        const cleanRef = ref.split(/[?#]/)[0] ?? '';
        const bytes = await readSafeFileUnderRoot(params.artifactsDir, cleanRef);
        if (bytes && bytes.byteLength > 0) {
          const mime = detectRasterImageMime(bytes);
          if (mime) {
            images[cleanRef] = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
          }
        }
      }
    }
  }

  return { images, cardAttachments, noteAttachments };
}

function renderHtmlDocument(payload: SnapshotPayload): string {
  const safeTitle = escapeHtmlText(payload.title);
  const safeJson = escapeJsonForHtmlScript(JSON.stringify(payload));

  return `<!doctype html>
<!--
SPDX-License-Identifier: Apache-2.0 AND MIT
Contains logic adapted from XMihura/Kanvas, Copyright (c) 2026 XMihura (MIT License), see THIRD_PARTY_NOTICES.md.
Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)

MIT License

Copyright (c) 2026 XMihura

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
-->
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${safeTitle} — Bates Read-Only Snapshot</title>
<style>
  :root, [data-theme="dark"] {
    color-scheme: dark;
    --bg-canvas: #060708;
    --bg-surface: #111318;
    --bg-elevated: #181c24;
    --bg-hover: #1f2430;
    --border-hairline: #262b36;
    --border-strong: #3a4254;
    --text-primary: #eceef2;
    --text-secondary: #a7b0c0;
    --text-muted: #7c8699;
    --faint: #7c8699;
    --accent: #2bb3a3;
    --state-proposed: #8d97a8;
    --state-todo: #2bb3a3;
    --state-doing: #6fa8dc;
    --state-review: #e0a63e;
    --state-blocked: #e07a63;
    --state-done: #677082;
    --state-yolo: #f5b942;
    --state-ask: #f0625d;
    --lane-bg: rgba(24, 28, 36, 0.56);
    --shadow-card: 0 2px 8px rgba(0, 0, 0, 0.35);
    --shadow-drawer: -12px 0 36px rgba(0, 0, 0, 0.55);
    --font-sans: 'IBM Plex Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    --font-mono: 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }

  [data-theme="light"] {
    color-scheme: light;
    --bg-canvas: #f4f5f7;
    --bg-surface: #ffffff;
    --bg-elevated: #eaeef4;
    --bg-hover: #dfe5ee;
    --border-hairline: #c7d0de;
    --border-strong: #9aa7bc;
    --text-primary: #111318;
    --text-secondary: #374151;
    --text-muted: #525d70;
    --faint: #525d70;
    --accent: #0f766e;
    --state-proposed: #4b5563;
    --state-todo: #0f766e;
    --state-doing: #1d4ed8;
    --state-review: #b45309;
    --state-blocked: #b91c1c;
    --state-done: #4b5563;
    --state-yolo: #b45309;
    --state-ask: #b91c1c;
    --lane-bg: rgba(234, 238, 244, 0.72);
    --shadow-card: 0 2px 6px rgba(17, 19, 24, 0.08);
    --shadow-drawer: -8px 0 28px rgba(17, 19, 24, 0.16);
  }

  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--bg-canvas);
    color: var(--text-primary);
    font-family: var(--font-sans);
    font-size: 13px;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }

  button, input {
    font: inherit;
    color: inherit;
  }

  .app {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
  }

  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 16px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-hairline);
    z-index: 20;
    flex-shrink: 0;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .brand-title {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    letter-spacing: -0.01em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .readonly-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid var(--border-strong);
    background: var(--bg-elevated);
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .timestamp {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-muted);
    white-space: nowrap;
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .seg {
    display: inline-flex;
    background: var(--bg-elevated);
    border: 1px solid var(--border-hairline);
    border-radius: 7px;
    padding: 2px;
    gap: 2px;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 28px;
    padding: 0 10px;
    border: 1px solid var(--border-hairline);
    border-radius: 6px;
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
    white-space: nowrap;
  }

  .btn:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
    border-color: var(--border-strong);
  }

  .seg .btn {
    border: none;
    background: transparent;
    height: 24px;
    padding: 0 9px;
  }

  .btn.active, .seg .btn.active {
    background: var(--accent);
    color: #060708;
    border-color: var(--accent);
    font-weight: 600;
  }

  [data-theme="light"] .btn.active, [data-theme="light"] .seg .btn.active {
    color: #ffffff;
  }

  .search-input {
    height: 28px;
    width: 170px;
    padding: 0 9px;
    border-radius: 6px;
    border: 1px solid var(--border-hairline);
    background: var(--bg-canvas);
    color: var(--text-primary);
    font-size: 12px;
    outline: none;
  }

  .search-input:focus {
    border-color: var(--accent);
  }

  .main {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  /* Graph View */
  .graph-viewport {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    cursor: grab;
    background:
      radial-gradient(circle at 1px 1px, var(--border-hairline) 1px, transparent 0) 0 0 / 24px 24px,
      var(--bg-canvas);
    user-select: none;
  }

  .graph-viewport.panning {
    cursor: grabbing;
  }

  .graph-stage {
    position: absolute;
    left: 0;
    top: 0;
    transform-origin: 0 0;
  }

  .graph-lane {
    position: absolute;
    border-radius: 10px;
    border: 1px solid var(--border-hairline);
    background: var(--lane-bg);
  }

  .graph-lane-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 36px;
    padding: 0 12px;
    border-bottom: 1px solid var(--border-hairline);
    font-size: 12px;
    font-weight: 600;
    color: var(--text-primary);
  }

  .lane-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex-shrink: 0;
  }

  .lane-title-wrap {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    overflow: hidden;
  }

  .lane-title-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .lane-count {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .graph-edges {
    position: absolute;
    left: 0;
    top: 0;
    overflow: visible;
    pointer-events: none;
  }

  .edge-path {
    fill: none;
    stroke: var(--border-strong);
    stroke-width: 2px;
    transition: opacity 0.15s ease, stroke 0.15s ease;
  }

  .edge-path.edge-implied {
    stroke-dasharray: 4 4;
    opacity: 0.22;
  }

  .edge-path.edge-implied.revealed {
    opacity: 0.78;
  }

  .edge-path.edge-live {
    stroke: var(--state-doing);
    stroke-dasharray: 7 5;
    animation: edge-flow 1.1s linear infinite;
  }

  .edge-path.edge-yolo {
    stroke: var(--state-yolo);
    stroke-width: 3px;
    filter: drop-shadow(0 0 4px rgba(245, 185, 66, 0.45));
  }

  .edge-path.dimmed {
    opacity: 0.12;
  }

  .edge-path.highlighted {
    stroke: var(--accent);
    stroke-width: 2.5px;
    opacity: 1;
  }

  @keyframes edge-flow {
    to { stroke-dashoffset: -24; }
  }

  .done-stub {
    position: absolute;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
    border-radius: 8px;
    border: 1px dashed var(--border-strong);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    box-shadow: var(--shadow-card);
  }

  .done-stub:hover {
    border-color: var(--accent);
    color: var(--text-primary);
  }

  /* Cards (shared graph & kanban cues) */
  .task-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-hairline);
    border-radius: 8px;
    padding: 9px 11px;
    text-align: left;
    cursor: pointer;
    box-shadow: var(--shadow-card);
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 6px;
    transition: border-color 0.14s ease, transform 0.12s ease, opacity 0.15s ease;
  }

  .task-card:hover {
    border-color: var(--text-muted);
  }

  .graph-card {
    position: absolute;
    overflow: hidden;
  }

  .task-card.selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent);
  }

  .task-card.dimmed {
    opacity: 0.25;
  }

  .card-proposed { border-style: dashed; }

  .card-blocked {
    background-image: repeating-linear-gradient(
      -45deg,
      rgba(224, 122, 99, 0.12) 0 5px,
      transparent 5px 10px
    );
  }

  @keyframes doing-pulse {
    0%, 100% { box-shadow: 0 0 0 1px rgba(111, 168, 220, 0.55), 0 0 12px rgba(111, 168, 220, 0.18); }
    50% { box-shadow: 0 0 0 2px rgba(43, 179, 163, 0.8), 0 0 16px rgba(43, 179, 163, 0.28); }
  }

  .card-doing {
    border-color: rgba(111, 168, 220, 0.65);
    animation: doing-pulse 2.4s ease-in-out infinite;
  }

  .card-asking {
    animation: none !important;
    border-color: var(--state-ask) !important;
    box-shadow: 0 0 0 2px var(--state-ask), 0 0 14px rgba(240, 98, 93, 0.25) !important;
  }

  .card-review {
    border-color: rgba(224, 166, 62, 0.65);
    box-shadow: 0 0 0 3px rgba(224, 166, 62, 0.22);
  }

  .card-done {
    opacity: 0.76;
  }

  @keyframes yolo-glow {
    0%, 100% { box-shadow: 0 0 0 2px rgba(245, 185, 66, 0.7), 0 0 12px rgba(245, 185, 66, 0.24); }
    50% { box-shadow: 0 0 0 3px rgba(245, 185, 66, 0.95), 0 0 20px rgba(245, 185, 66, 0.42); }
  }

  .card-yolo {
    animation: yolo-glow 2s ease-in-out infinite;
  }

  .card-yolo-stop {
    outline: 2px dashed var(--state-yolo);
    outline-offset: 2px;
  }

  .card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .card-id-wrap {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  .card-id {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    color: var(--text-secondary);
    white-space: nowrap;
  }

  .card-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-primary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    line-height: 1.3;
  }

  .card-done .card-title {
    color: var(--text-muted);
  }

  .card-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 11px;
    color: var(--text-muted);
  }

  .badge-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 1px 6px;
    border-radius: 4px;
    font-size: 10.5px;
    font-weight: 600;
    line-height: 1.35;
    border: 1px solid transparent;
    white-space: nowrap;
  }

  .badge-proposed { color: var(--state-proposed); border-color: var(--border-strong); background: var(--bg-elevated); }
  .badge-todo { color: var(--state-todo); border-color: rgba(43, 179, 163, 0.4); background: rgba(43, 179, 163, 0.12); }
  .badge-doing { color: var(--state-doing); border-color: rgba(111, 168, 220, 0.45); background: rgba(111, 168, 220, 0.14); }
  .badge-review { color: var(--state-review); border-color: rgba(224, 166, 62, 0.45); background: rgba(224, 166, 62, 0.14); }
  .badge-done { color: var(--state-done); border-color: var(--border-hairline); background: var(--bg-elevated); }
  .badge-blocked { color: var(--state-blocked); border-color: rgba(224, 122, 99, 0.45); background: rgba(224, 122, 99, 0.14); }
  .badge-ask { color: #ffffff; background: var(--state-ask); }
  .badge-yolo { color: #111318; background: var(--state-yolo); }
  .badge-stop { color: var(--state-yolo); border-color: var(--state-yolo); background: rgba(245, 185, 66, 0.12); }
  .badge-group { color: var(--text-secondary); border-color: var(--border-hairline); background: var(--bg-elevated); }

  /* Kanban View */
  .kanban-view {
    display: none;
    height: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 14px 16px;
    gap: 12px;
  }

  .kanban-view.active {
    display: flex;
  }

  .kanban-col {
    flex: 1 0 260px;
    max-width: 340px;
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-radius: 10px;
    border: 1px solid var(--border-hairline);
    background: var(--bg-surface);
  }

  .kanban-col-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border-hairline);
    font-size: 12.5px;
    font-weight: 700;
    flex-shrink: 0;
  }

  .kanban-col-body {
    flex: 1;
    overflow-y: auto;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 9px;
  }

  .kanban-empty {
    padding: 18px 8px;
    text-align: center;
    color: var(--text-muted);
    font-size: 12px;
  }

  /* Details Drawer */
  .drawer-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(6, 7, 8, 0.45);
    z-index: 40;
    display: none;
  }

  .drawer-backdrop.open {
    display: block;
  }

  .drawer {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(560px, 100vw);
    background: var(--bg-surface);
    border-left: 1px solid var(--border-hairline);
    box-shadow: var(--shadow-drawer);
    z-index: 50;
    display: flex;
    flex-direction: column;
    transform: translateX(100%);
    transition: transform 0.18s ease;
  }

  .drawer.open {
    transform: translateX(0);
  }

  .drawer-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 18px;
    border-bottom: 1px solid var(--border-hairline);
  }

  .drawer-title {
    margin: 6px 0 0;
    font-size: 16px;
    font-weight: 700;
    line-height: 1.3;
  }

  .drawer-body {
    flex: 1;
    overflow-y: auto;
    padding: 16px 18px 28px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }

  .section-label {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    margin: 0 0 8px;
  }

  .question-callout {
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--state-ask);
    background: rgba(240, 98, 93, 0.12);
    color: var(--text-primary);
  }

  .summary-callout {
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--accent);
    background: rgba(43, 179, 163, 0.1);
  }

  .meta-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 8px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--border-hairline);
    background: var(--bg-elevated);
    font-size: 12px;
  }

  .meta-item-k {
    font-size: 10.5px;
    color: var(--text-muted);
    text-transform: uppercase;
  }

  .meta-item-v {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--text-primary);
    word-break: break-word;
  }

  .dep-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid var(--border-hairline);
    background: var(--bg-elevated);
    font-size: 12px;
    cursor: pointer;
    margin: 0 6px 6px 0;
  }

  .dep-chip:hover {
    border-color: var(--accent);
  }

  .md-content {
    font-size: 13px;
    line-height: 1.55;
    color: var(--text-primary);
    word-break: break-word;
  }

  .md-content h1, .md-content h2, .md-content h3, .md-content h4 {
    margin: 12px 0 6px;
    line-height: 1.3;
  }
  .md-content h1 { font-size: 16px; }
  .md-content h2 { font-size: 14.5px; }
  .md-content h3, .md-content h4 { font-size: 13.5px; }
  .md-content p { margin: 0 0 8px; }
  .md-content ul, .md-content ol { margin: 0 0 8px; padding-left: 20px; }
  .md-content li { margin: 2px 0; }
  .md-content li.checklist-item { list-style: none; margin-left: -18px; display: flex; align-items: flex-start; gap: 7px; }
  .md-content li.checklist-item input { margin-top: 3px; pointer-events: none; }
  .md-content code {
    font-family: var(--font-mono);
    font-size: 12px;
    padding: 1px 4px;
    border-radius: 4px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-hairline);
  }
  .md-content pre {
    margin: 8px 0;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--bg-canvas);
    border: 1px solid var(--border-hairline);
    overflow-x: auto;
  }
  .md-content pre code {
    border: none;
    background: transparent;
    padding: 0;
  }
  .md-content blockquote {
    margin: 8px 0;
    padding: 4px 12px;
    border-left: 3px solid var(--accent);
    color: var(--text-secondary);
  }
  .md-content a {
    color: var(--accent);
    text-decoration: underline;
  }
  .md-img {
    display: block;
    max-width: 100%;
    max-height: 280px;
    border-radius: 8px;
    border: 1px solid var(--border-hairline);
    margin: 8px 0;
    cursor: zoom-in;
    background: var(--bg-canvas);
  }

  .att-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 10px;
  }

  .att-card {
    border: 1px solid var(--border-hairline);
    border-radius: 8px;
    overflow: hidden;
    background: var(--bg-elevated);
    cursor: zoom-in;
    text-align: left;
    padding: 0;
  }

  .att-card img {
    display: block;
    width: 100%;
    height: 110px;
    object-fit: cover;
    background: var(--bg-canvas);
  }

  .att-caption {
    padding: 5px 8px;
    font-size: 11px;
    color: var(--text-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .note-item {
    border: 1px solid var(--border-hairline);
    border-radius: 8px;
    padding: 10px 12px;
    background: var(--bg-elevated);
    margin-bottom: 8px;
  }

  .note-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
    font-size: 11.5px;
    color: var(--text-secondary);
  }

  /* Lightbox */
  .lightbox {
    position: fixed;
    inset: 0;
    z-index: 80;
    background: rgba(6, 7, 8, 0.86);
    display: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 24px;
    gap: 12px;
  }

  .lightbox.open {
    display: flex;
  }

  .lightbox img {
    max-width: 92vw;
    max-height: 82vh;
    border-radius: 8px;
    border: 1px solid var(--border-strong);
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.65);
  }

  .lightbox-bar {
    display: flex;
    align-items: center;
    gap: 12px;
    color: #eceef2;
    font-size: 13px;
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
    }
  }
</style>
</head>
<body class="readonly">
<div class="app">
  <header class="topbar">
    <div class="brand">
      <h1 class="brand-title" id="board-title">${safeTitle}</h1>
      <span class="readonly-pill">Read-only snapshot</span>
      <span class="timestamp" id="exported-at"></span>
    </div>
    <div class="controls">
      <input class="search-input" id="search-input" type="search" placeholder="Filter tasks..." aria-label="Filter tasks" />
      <div class="seg" role="group" aria-label="View mode">
        <button class="btn active" id="btn-view-graph" type="button">Graph</button>
        <button class="btn" id="btn-view-kanban" type="button">Kanban</button>
      </div>
      <div class="seg" id="graph-controls" role="group" aria-label="Graph layout controls">
        <button class="btn active" id="btn-orient-h" type="button" title="Horizontal layout">Horizontal</button>
        <button class="btn" id="btn-orient-v" type="button" title="Vertical layout">Vertical</button>
        <button class="btn" id="btn-zoom-out" type="button" title="Zoom out">-</button>
        <button class="btn" id="btn-zoom-in" type="button" title="Zoom in">+</button>
        <button class="btn" id="btn-zoom-fit" type="button" title="Fit graph">Fit</button>
        <button class="btn" id="btn-zoom-reset" type="button" title="Reset zoom 100%">Reset</button>
      </div>
      <button class="btn active" id="btn-show-done" type="button" aria-pressed="true">Show Done</button>
      <button class="btn" id="btn-theme" type="button">Light theme</button>
    </div>
  </header>

  <main class="main">
    <section class="graph-viewport" id="graph-viewport" aria-label="Dependency graph">
      <div class="graph-stage" id="graph-stage"></div>
    </section>
    <section class="kanban-view" id="kanban-view" aria-label="Kanban board"></section>
  </main>
</div>

<div class="drawer-backdrop" id="drawer-backdrop"></div>
<aside class="drawer" id="drawer" aria-hidden="true" aria-label="Task details">
  <div class="drawer-head">
    <div id="drawer-head-info"></div>
    <button class="btn" id="btn-close-drawer" type="button" aria-label="Close details">Close</button>
  </div>
  <div class="drawer-body" id="drawer-body"></div>
</aside>

<div class="lightbox" id="lightbox" aria-hidden="true">
  <img id="lightbox-img" alt="" />
  <div class="lightbox-bar">
    <span id="lightbox-caption"></span>
    <button class="btn" id="btn-close-lightbox" type="button">Close</button>
  </div>
</div>

<script id="bates-snapshot" type="application/json">${safeJson}</script>
<script>
(function () {
  'use strict';

  var RAW_EL = document.getElementById('bates-snapshot');
  if (!RAW_EL || !RAW_EL.textContent) {
    return;
  }
  var SNAP = JSON.parse(RAW_EL.textContent);

  var SAFE_DATA_IMG_RE = /^data:image\\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
  var state = {
    view: 'graph',
    orientation: 'horizontal',
    showDone: true,
    expandedDone: false,
    theme: 'dark',
    search: '',
    selectedId: null,
    hoveredId: null,
    camera: { k: 1, x: 24, y: 24 },
    hasFramed: false
  };

  var groupById = new Map();
  for (var gi = 0; gi < SNAP.groups.length; gi++) {
    groupById.set(SNAP.groups[gi].id, SNAP.groups[gi]);
  }
  var taskById = new Map();
  var dependentsById = new Map();
  for (var ti = 0; ti < SNAP.tasks.length; ti++) {
    var t = SNAP.tasks[ti];
    taskById.set(t.id, t);
    dependentsById.set(t.id, []);
  }
  for (var ti2 = 0; ti2 < SNAP.tasks.length; ti2++) {
    var child = SNAP.tasks[ti2];
    for (var di = 0; di < child.deps.length; di++) {
      var list = dependentsById.get(child.deps[di]);
      if (list) list.push(child.id);
    }
  }

  var titleEl = document.getElementById('board-title');
  var exportedAtEl = document.getElementById('exported-at');
  var searchInput = document.getElementById('search-input');
  var btnViewGraph = document.getElementById('btn-view-graph');
  var btnViewKanban = document.getElementById('btn-view-kanban');
  var graphControlsEl = document.getElementById('graph-controls');
  var btnOrientH = document.getElementById('btn-orient-h');
  var btnOrientV = document.getElementById('btn-orient-v');
  var btnZoomOut = document.getElementById('btn-zoom-out');
  var btnZoomIn = document.getElementById('btn-zoom-in');
  var btnZoomFit = document.getElementById('btn-zoom-fit');
  var btnZoomReset = document.getElementById('btn-zoom-reset');
  var btnShowDone = document.getElementById('btn-show-done');
  var btnTheme = document.getElementById('btn-theme');
  var graphViewport = document.getElementById('graph-viewport');
  var graphStage = document.getElementById('graph-stage');
  var kanbanView = document.getElementById('kanban-view');
  var drawer = document.getElementById('drawer');
  var drawerBackdrop = document.getElementById('drawer-backdrop');
  var drawerHeadInfo = document.getElementById('drawer-head-info');
  var drawerBody = document.getElementById('drawer-body');
  var btnCloseDrawer = document.getElementById('btn-close-drawer');
  var lightbox = document.getElementById('lightbox');
  var lightboxImg = document.getElementById('lightbox-img');
  var lightboxCaption = document.getElementById('lightbox-caption');
  var btnCloseLightbox = document.getElementById('btn-close-lightbox');

  titleEl.textContent = SNAP.title || 'Bates Board';
  exportedAtEl.textContent = 'Exported ' + formatTimestamp(SNAP.exported_at);

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function formatTimestamp(iso) {
    if (!iso) return '';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return iso;
      return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    } catch (_err) {
      return iso;
    }
  }

  function resolveEmbeddedImage(rawSrc) {
    if (!rawSrc || typeof rawSrc !== 'string') return null;
    var trimmed = rawSrc.trim();
    if (!trimmed) return null;
    var candidate = SNAP.images[trimmed];
    if (!candidate) {
      var clean = trimmed.split(/[?#]/)[0];
      candidate = SNAP.images[clean];
      if (!candidate && clean.indexOf('/api/artifacts/') === 0) {
        try {
          var decoded = decodeURIComponent(clean.slice('/api/artifacts/'.length));
          candidate = SNAP.images['/api/artifacts/' + decoded];
        } catch (_err) {
          candidate = null;
        }
      }
    }
    if (candidate && SAFE_DATA_IMG_RE.test(candidate)) {
      return candidate;
    }
    return null;
  }

  function sanitizeHttpUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    var cleaned = rawUrl.replace(/[\\u0000-\\u001F\\u007F]/g, '').trim();
    if (!cleaned) return null;
    try {
      var parsed = new URL(cleaned);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch (_err) {
      return null;
    }
    return null;
  }

  function countChecklist(desc) {
    if (!desc) return { total: 0, checked: 0 };
    var lines = String(desc).split(/\\r?\\n/);
    var total = 0;
    var checked = 0;
    for (var i = 0; i < lines.length; i++) {
      var m = /^\\s*[-*+]\\s+\\[([ xX])\\]\\s+/.exec(lines[i]);
      if (m) {
        total++;
        if (m[1] === 'x' || m[1] === 'X') checked++;
      }
    }
    return { total: total, checked: checked };
  }

  function stateLabel(task) {
    if (task.waiting_for_human) return 'Waiting for you';
    if (task.column === 'blocked' || (task.state !== 'done' && task.state !== 'proposed' && task.derived_blocked)) {
      return 'Blocked';
    }
    switch (task.state) {
      case 'proposed': return 'Proposed';
      case 'todo': return 'To do';
      case 'doing': return 'Doing';
      case 'review': return 'Review';
      case 'done': return 'Done';
      default: return task.state;
    }
  }

  function stateBadgeClass(task) {
    if (task.waiting_for_human) return 'badge badge-ask';
    if (task.column === 'blocked' || (task.state !== 'done' && task.state !== 'proposed' && task.derived_blocked)) {
      return 'badge badge-blocked';
    }
    return 'badge badge-' + task.state;
  }

  function taskSurfaceClasses(task, layoutYolo) {
    var classes = ['task-card'];
    var isBlocked = task.column === 'blocked' || (task.state !== 'done' && task.state !== 'proposed' && task.derived_blocked);
    if (task.state === 'proposed') classes.push('card-proposed');
    if (isBlocked) classes.push('card-blocked');
    if (task.state === 'doing' && !task.waiting_for_human) classes.push('card-doing');
    if (task.waiting_for_human) classes.push('card-asking');
    if (task.state === 'review') classes.push('card-review');
    if (task.state === 'done') classes.push('card-done');
    var yoloCovered = layoutYolo && layoutYolo.cover && Object.prototype.hasOwnProperty.call(layoutYolo.cover, task.id);
    if ((task.yolo_mode === 'yolo' || yoloCovered) && !task.waiting_for_human) classes.push('card-yolo');
    if (task.yolo_mode === 'yolo_before') classes.push('card-yolo-stop');
    return classes.join(' ');
  }

  function matchesSearch(task) {
    var q = state.search.trim().toLowerCase();
    if (!q) return true;
    return (
      task.display_id.toLowerCase().indexOf(q) !== -1 ||
      task.id.toLowerCase().indexOf(q) !== -1 ||
      task.title.toLowerCase().indexOf(q) !== -1 ||
      (task.group_prefix && task.group_prefix.toLowerCase().indexOf(q) !== -1) ||
      (task.desc && task.desc.toLowerCase().indexOf(q) !== -1)
    );
  }

  function activeLayout() {
    var isV = state.orientation === 'vertical';
    if (!state.showDone) {
      return isV ? SNAP.layouts.v_active : SNAP.layouts.h_active;
    }
    if (state.expandedDone) {
      if (isV && SNAP.layouts.v_expanded) return SNAP.layouts.v_expanded;
      if (!isV && SNAP.layouts.h_expanded) return SNAP.layouts.h_expanded;
    }
    return isV ? SNAP.layouts.v_done : SNAP.layouts.h_done;
  }

  function applyCamera() {
    graphStage.style.transform =
      'translate(' + state.camera.x + 'px, ' + state.camera.y + 'px) scale(' + state.camera.k + ')';
  }

  function fitGraph() {
    var layout = activeLayout();
    var rect = graphViewport.getBoundingClientRect();
    if (!rect.width || !rect.height || !layout.width || !layout.height) {
      state.camera = { k: 1, x: 24, y: 24 };
      applyCamera();
      return;
    }
    var pad = 28;
    var availW = Math.max(120, rect.width - pad * 2);
    var availH = Math.max(120, rect.height - pad * 2);
    var k = Math.min(1.15, Math.max(0.25, Math.min(availW / layout.width, availH / layout.height)));
    var x = (rect.width - layout.width * k) / 2;
    var y = (rect.height - layout.height * k) / 2;
    state.camera = { k: k, x: x, y: y };
    applyCamera();
  }

  function openLightbox(src, caption) {
    var valid = resolveEmbeddedImage(src) || (SAFE_DATA_IMG_RE.test(src) ? src : null);
    if (!valid) return;
    lightboxImg.src = valid;
    lightboxImg.alt = caption || '';
    lightboxCaption.textContent = caption || '';
    lightbox.classList.add('open');
    lightbox.setAttribute('aria-hidden', 'false');
  }

  function closeLightbox() {
    lightbox.classList.remove('open');
    lightbox.setAttribute('aria-hidden', 'true');
    lightboxImg.removeAttribute('src');
  }

  function appendInlineMarkdown(parent, text) {
    var i = 0;
    while (i < text.length) {
      // Inline <img src="..."> tag
      if (text[i] === '<' && /^<img\\b/i.test(text.slice(i))) {
        var endTag = text.indexOf('>', i);
        if (endTag !== -1) {
          var rawTag = text.slice(i, endTag + 1);
          var srcMatch = /\\bsrc\\s*=\\s*(?:"([^"]+)"|'([^']+)'|([^\\s>]+))/i.exec(rawTag);
          var altMatch = /\\balt\\s*=\\s*(?:"([^"]*)"|'([^']*)')/i.exec(rawTag);
          var rawSrc = srcMatch ? (srcMatch[1] || srcMatch[2] || srcMatch[3] || '') : '';
          var rawAlt = altMatch ? (altMatch[1] || altMatch[2] || '') : 'image';
          var embeddedImg = resolveEmbeddedImage(rawSrc);
          if (embeddedImg) {
            var imgEl = document.createElement('img');
            imgEl.className = 'md-img';
            imgEl.src = embeddedImg;
            imgEl.alt = rawAlt;
            imgEl.addEventListener('click', (function (s, a) {
              return function () { openLightbox(s, a); };
            })(embeddedImg, rawAlt));
            parent.appendChild(imgEl);
          } else {
            parent.appendChild(el('span', 'badge badge-group', '[Image unavailable offline: ' + rawAlt + ']'));
          }
          i = endTag + 1;
          continue;
        }
      }

      // Markdown image ![alt](url)
      if (text[i] === '!' && text[i + 1] === '[') {
        var closeBracket = text.indexOf(']', i + 2);
        if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
          var closeParen = text.indexOf(')', closeBracket + 2);
          if (closeParen !== -1) {
            var mdAlt = text.slice(i + 2, closeBracket);
            var mdTarget = text.slice(closeBracket + 2, closeParen).trim().split(/\\s+/)[0];
            var mdDataUri = resolveEmbeddedImage(mdTarget);
            if (mdDataUri) {
              var mdImg = document.createElement('img');
              mdImg.className = 'md-img';
              mdImg.src = mdDataUri;
              mdImg.alt = mdAlt;
              mdImg.addEventListener('click', (function (s, a) {
                return function () { openLightbox(s, a); };
              })(mdDataUri, mdAlt));
              parent.appendChild(mdImg);
            } else {
              parent.appendChild(el('span', 'badge badge-group', '[Image unavailable offline: ' + (mdAlt || mdTarget) + ']'));
            }
            i = closeParen + 1;
            continue;
          }
        }
      }

      // Markdown link [label](url)
      if (text[i] === '[') {
        var cb = text.indexOf(']', i + 1);
        if (cb !== -1 && text[cb + 1] === '(') {
          var cp = text.indexOf(')', cb + 2);
          if (cp !== -1) {
            var label = text.slice(i + 1, cb);
            var href = sanitizeHttpUrl(text.slice(cb + 2, cp));
            if (href) {
              var a = el('a', '', label);
              a.href = href;
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
              parent.appendChild(a);
            } else {
              parent.appendChild(document.createTextNode(label));
            }
            i = cp + 1;
            continue;
          }
        }
      }

      // Inline code
      if (text[i] === '\`') {
        var endCode = text.indexOf('\`', i + 1);
        if (endCode !== -1) {
          parent.appendChild(el('code', '', text.slice(i + 1, endCode)));
          i = endCode + 1;
          continue;
        }
      }

      // Bold **...**
      if (text[i] === '*' && text[i + 1] === '*') {
        var endBold = text.indexOf('**', i + 2);
        if (endBold !== -1) {
          var strong = document.createElement('strong');
          appendInlineMarkdown(strong, text.slice(i + 2, endBold));
          parent.appendChild(strong);
          i = endBold + 2;
          continue;
        }
      }

      // Italic *...*
      if (text[i] === '*') {
        var endEm = text.indexOf('*', i + 1);
        if (endEm !== -1 && endEm > i + 1) {
          var em = document.createElement('em');
          appendInlineMarkdown(em, text.slice(i + 1, endEm));
          parent.appendChild(em);
          i = endEm + 1;
          continue;
        }
      }

      var nextSpecial = text.slice(i + 1).search(/[<\\[!\\\`*]/);
      var endText = nextSpecial === -1 ? text.length : i + 1 + nextSpecial;
      parent.appendChild(document.createTextNode(text.slice(i, endText)));
      i = endText;
    }
  }

  function renderMarkdown(container, markdown) {
    clearNode(container);
    if (!markdown || !String(markdown).trim()) {
      container.appendChild(el('p', '', 'No description provided.'));
      return;
    }
    var lines = String(markdown).split(/\\r?\\n/);
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }

      // Fenced code block
      var fence = /^\\s*\`\`\`(.*)$/.exec(line);
      if (fence) {
        var codeLines = [];
        i++;
        while (i < lines.length && !/^\\s*\`\`\`/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        var pre = document.createElement('pre');
        pre.appendChild(el('code', '', codeLines.join('\\n')));
        container.appendChild(pre);
        continue;
      }

      // Heading
      var heading = /^(#{1,4})\\s+(.+)$/.exec(line);
      if (heading) {
        var level = Math.min(4, heading[1].length);
        var hEl = document.createElement('h' + level);
        appendInlineMarkdown(hEl, heading[2]);
        container.appendChild(hEl);
        i++;
        continue;
      }

      // Blockquote
      if (/^\\s*>/.test(line)) {
        var bqLines = [];
        while (i < lines.length && /^\\s*>/.test(lines[i])) {
          bqLines.push(lines[i].replace(/^\\s*>\\s?/, ''));
          i++;
        }
        var bq = document.createElement('blockquote');
        appendInlineMarkdown(bq, bqLines.join(' '));
        container.appendChild(bq);
        continue;
      }

      // Unordered / checklist list
      if (/^\\s*[-*+]\\s+/.test(line)) {
        var ul = document.createElement('ul');
        while (i < lines.length && /^\\s*[-*+]\\s+/.test(lines[i])) {
          var itemRaw = lines[i].replace(/^\\s*[-*+]\\s+/, '');
          var chk = /^\\[([ xX])\\]\\s+(.*)$/.exec(itemRaw);
          var li = document.createElement('li');
          if (chk) {
            li.className = 'checklist-item';
            var cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.disabled = true;
            cb.checked = chk[1] === 'x' || chk[1] === 'X';
            li.appendChild(cb);
            var span = document.createElement('span');
            appendInlineMarkdown(span, chk[2]);
            li.appendChild(span);
          } else {
            appendInlineMarkdown(li, itemRaw);
          }
          ul.appendChild(li);
          i++;
        }
        container.appendChild(ul);
        continue;
      }

      // Ordered list
      if (/^\\s*\\d+\\.\\s+/.test(line)) {
        var ol = document.createElement('ol');
        while (i < lines.length && /^\\s*\\d+\\.\\s+/.test(lines[i])) {
          var oli = document.createElement('li');
          appendInlineMarkdown(oli, lines[i].replace(/^\\s*\\d+\\.\\s+/, ''));
          ol.appendChild(oli);
          i++;
        }
        container.appendChild(ol);
        continue;
      }

      // Paragraph
      var pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^\\s*\`\`\`/.test(lines[i]) &&
        !/^#{1,4}\\s+/.test(lines[i]) &&
        !/^\\s*>/.test(lines[i]) &&
        !/^\\s*[-*+]\\s+/.test(lines[i]) &&
        !/^\\s*\\d+\\.\\s+/.test(lines[i])
      ) {
        pLines.push(lines[i]);
        i++;
      }
      var p = document.createElement('p');
      appendInlineMarkdown(p, pLines.join(' '));
      container.appendChild(p);
    }
  }

  function buildCardElement(task, extraClass, styleObj, layoutYolo) {
    var btn = document.createElement('button');
    btn.type = 'button';
    var cls = taskSurfaceClasses(task, layoutYolo);
    if (extraClass) cls += ' ' + extraClass;
    if (state.selectedId === task.id) cls += ' selected';
    if (state.search.trim() && !matchesSearch(task)) cls += ' dimmed';
    btn.className = cls;
    if (styleObj) {
      btn.style.left = styleObj.left;
      btn.style.top = styleObj.top;
      btn.style.width = styleObj.width;
      btn.style.height = styleObj.height;
    }

    var top = el('div', 'card-top');
    var idWrap = el('div', 'card-id-wrap');
    var grp = task.group_id ? groupById.get(task.group_id) : null;
    if (grp) {
      var dot = el('span', 'lane-dot');
      dot.style.background = grp.color;
      idWrap.appendChild(dot);
    }
    idWrap.appendChild(el('span', 'card-id', task.display_id));
    top.appendChild(idWrap);

    var badges = el('div', 'badge-row');
    badges.appendChild(el('span', stateBadgeClass(task), stateLabel(task)));
    if (task.yolo_mode === 'yolo') {
      badges.appendChild(el('span', 'badge badge-yolo', 'YOLO'));
    } else if (task.yolo_mode === 'yolo_before') {
      badges.appendChild(el('span', 'badge badge-stop', 'STOP'));
    }
    top.appendChild(badges);
    btn.appendChild(top);

    btn.appendChild(el('div', 'card-title', task.title));

    var meta = el('div', 'card-meta');
    var leftMeta = [];
    var chk = countChecklist(task.desc);
    if (chk.total > 0) leftMeta.push(chk.checked + '/' + chk.total + ' checks');
    if (task.deps.length > 0) leftMeta.push(task.deps.length + ' dep' + (task.deps.length === 1 ? '' : 's'));
    meta.appendChild(el('span', '', leftMeta.join(' · ')));

    var rightMeta = [];
    if (task.notes.length > 0) rightMeta.push(task.notes.length + ' note' + (task.notes.length === 1 ? '' : 's'));
    if (task.attachments.length > 0) rightMeta.push(task.attachments.length + ' img');
    meta.appendChild(el('span', '', rightMeta.join(' · ')));
    btn.appendChild(meta);

    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      openDrawer(task.id);
    });
    btn.addEventListener('mouseenter', function () {
      if (state.view === 'graph') {
        state.hoveredId = task.id;
        updateEdgeHighlights();
      }
    });
    btn.addEventListener('mouseleave', function () {
      if (state.view === 'graph') {
        state.hoveredId = null;
        updateEdgeHighlights();
      }
    });

    return btn;
  }

  var edgeElements = [];

  function updateEdgeHighlights() {
    var focusId = state.hoveredId || state.selectedId;
    for (var i = 0; i < edgeElements.length; i++) {
      var item = edgeElements[i];
      var pathEl = item.el;
      var edge = item.edge;
      pathEl.classList.remove('highlighted', 'dimmed', 'revealed');
      if (edge.implied) {
        if (focusId && (edge.from === focusId || edge.to === focusId)) {
          pathEl.classList.add('revealed', 'highlighted');
        }
      } else if (focusId) {
        if (edge.from === focusId || edge.to === focusId) {
          pathEl.classList.add('highlighted');
        } else {
          pathEl.classList.add('dimmed');
        }
      }
    }
  }

  function renderGraph() {
    clearNode(graphStage);
    edgeElements = [];
    var layout = activeLayout();
    graphStage.style.width = Math.max(layout.width, 1) + 'px';
    graphStage.style.height = Math.max(layout.height, 1) + 'px';

    // 1. Swimlanes
    for (var i = 0; i < layout.lanes.length; i++) {
      var lane = layout.lanes[i];
      var laneEl = el('div', 'graph-lane');
      laneEl.style.left = lane.left + 'px';
      laneEl.style.top = lane.top + 'px';
      laneEl.style.width = lane.width + 'px';
      laneEl.style.height = lane.height + 'px';

      var header = el('div', 'graph-lane-header');
      var titleWrap = el('div', 'lane-title-wrap');
      var dot = el('span', 'lane-dot');
      dot.style.background = lane.color || 'var(--faint)';
      titleWrap.appendChild(dot);
      titleWrap.appendChild(el('span', 'lane-title-text', lane.name));
      header.appendChild(titleWrap);
      header.appendChild(el('span', 'lane-count', lane.done + '/' + lane.total));
      laneEl.appendChild(header);
      graphStage.appendChild(laneEl);
    }

    // 2. Edges SVG
    var svgNS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'graph-edges');
    svg.setAttribute('width', String(Math.max(layout.width, 1)));
    svg.setAttribute('height', String(Math.max(layout.height, 1)));

    var defs = document.createElementNS(svgNS, 'defs');
    var makeMarker = function (id, color) {
      var marker = document.createElementNS(svgNS, 'marker');
      marker.setAttribute('id', id);
      marker.setAttribute('viewBox', '0 0 10 10');
      marker.setAttribute('refX', '8');
      marker.setAttribute('refY', '5');
      marker.setAttribute('markerWidth', '6');
      marker.setAttribute('markerHeight', '6');
      marker.setAttribute('orient', 'auto-start-reverse');
      var poly = document.createElementNS(svgNS, 'path');
      poly.setAttribute('d', 'M 0 1.5 L 9 5 L 0 8.5 z');
      poly.setAttribute('fill', color);
      marker.appendChild(poly);
      return marker;
    };
    defs.appendChild(makeMarker('arrow-default', 'var(--border-strong)'));
    defs.appendChild(makeMarker('arrow-live', 'var(--state-doing)'));
    defs.appendChild(makeMarker('arrow-yolo', 'var(--state-yolo)'));
    svg.appendChild(defs);

    for (var ei = 0; ei < layout.edges.length; ei++) {
      var edge = layout.edges[ei];
      if (!edge.d) continue;
      var fromTask = taskById.get(edge.from);
      var isLive = !edge.implied && fromTask && fromTask.state === 'doing';
      var p = document.createElementNS(svgNS, 'path');
      p.setAttribute('d', edge.d);
      var edgeCls = 'edge-path';
      if (edge.implied) edgeCls += ' edge-implied';
      if (isLive) edgeCls += ' edge-live';
      if (edge.yolo) edgeCls += ' edge-yolo';
      p.setAttribute('class', edgeCls);
      p.setAttribute(
        'marker-end',
        edge.yolo ? 'url(#arrow-yolo)' : isLive ? 'url(#arrow-live)' : 'url(#arrow-default)'
      );
      svg.appendChild(p);
      edgeElements.push({ el: p, edge: edge });
    }
    graphStage.appendChild(svg);

    // 3. Folded "N done" stubs
    for (var si = 0; si < layout.stubs.length; si++) {
      var stub = layout.stubs[si];
      var stubBtn = el('button', 'done-stub');
      stubBtn.type = 'button';
      stubBtn.style.left = stub.x + 'px';
      stubBtn.style.top = stub.y + 'px';
      stubBtn.style.width = SNAP.constants.CW + 'px';
      stubBtn.style.height = SNAP.constants.STUB + 'px';
      stubBtn.appendChild(el('span', '', stub.folded.length + ' done'));
      stubBtn.appendChild(el('span', 'lane-count', 'Expand'));
      stubBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        state.expandedDone = true;
        render();
      });
      graphStage.appendChild(stubBtn);
    }

    // 4. Positioned cards
    for (var ti3 = 0; ti3 < SNAP.tasks.length; ti3++) {
      var task = SNAP.tasks[ti3];
      var pt = layout.pos[task.id];
      if (!pt) continue;
      var cardEl = buildCardElement(
        task,
        'graph-card',
        {
          left: pt.x + 'px',
          top: pt.y + 'px',
          width: SNAP.constants.CW + 'px',
          height: SNAP.constants.CH + 'px'
        },
        layout.yolo
      );
      graphStage.appendChild(cardEl);
    }

    if (!state.hasFramed) {
      state.hasFramed = true;
      fitGraph();
    } else {
      applyCamera();
    }
    updateEdgeHighlights();
  }

  function renderKanban() {
    clearNode(kanbanView);
    var columns = [
      { key: 'proposed', label: 'Proposed' },
      { key: 'todo', label: 'To do' },
      { key: 'doing', label: 'Doing' },
      { key: 'review', label: 'Review' },
      { key: 'done', label: 'Done' }
    ];

    var layout = activeLayout();
    for (var ci = 0; ci < columns.length; ci++) {
      var col = columns[ci];
      if (col.key === 'done' && !state.showDone) {
        continue;
      }
      var colTasks = [];
      for (var ti4 = 0; ti4 < SNAP.tasks.length; ti4++) {
        var t = SNAP.tasks[ti4];
        if (t.state === col.key && matchesSearch(t)) {
          colTasks.push(t);
        }
      }

      var colEl = el('div', 'kanban-col');
      var head = el('div', 'kanban-col-head');
      head.appendChild(el('span', '', col.label));
      head.appendChild(el('span', 'lane-count', String(colTasks.length)));
      colEl.appendChild(head);

      var body = el('div', 'kanban-col-body');
      if (colTasks.length === 0) {
        body.appendChild(el('div', 'kanban-empty', 'No tasks'));
      } else {
        for (var k = 0; k < colTasks.length; k++) {
          body.appendChild(buildCardElement(colTasks[k], '', null, layout.yolo));
        }
      }
      colEl.appendChild(body);
      kanbanView.appendChild(colEl);
    }
  }

  function openDrawer(taskId) {
    var task = taskById.get(taskId);
    if (!task) return;
    state.selectedId = taskId;

    clearNode(drawerHeadInfo);
    clearNode(drawerBody);

    var badges = el('div', 'badge-row');
    badges.appendChild(el('span', 'card-id', task.display_id));
    badges.appendChild(el('span', stateBadgeClass(task), stateLabel(task)));
    if (task.yolo_mode === 'yolo') badges.appendChild(el('span', 'badge badge-yolo', 'YOLO'));
    if (task.yolo_mode === 'yolo_before') badges.appendChild(el('span', 'badge badge-stop', 'STOP'));
    var grp = task.group_id ? groupById.get(task.group_id) : null;
    if (grp) badges.appendChild(el('span', 'badge badge-group', grp.prefix + ' · ' + grp.name));
    drawerHeadInfo.appendChild(badges);
    drawerHeadInfo.appendChild(el('h2', 'drawer-title', task.title));

    if (task.waiting_for_human) {
      var qBox = el('div', 'question-callout');
      qBox.appendChild(el('div', 'section-label', 'Waiting for human'));
      qBox.appendChild(el('div', '', task.question_text || 'Waiting for operator response.'));
      drawerBody.appendChild(qBox);
    }

    if (task.completion_summary) {
      var sBox = el('div', 'summary-callout');
      sBox.appendChild(el('div', 'section-label', 'Completion summary'));
      var sMd = el('div', 'md-content');
      renderMarkdown(sMd, task.completion_summary);
      sBox.appendChild(sMd);
      drawerBody.appendChild(sBox);
    }

    // Metadata grid
    var metaGrid = el('div', 'meta-grid');
    var addMeta = function (k, v) {
      var item = el('div');
      item.appendChild(el('div', 'meta-item-k', k));
      item.appendChild(el('div', 'meta-item-v', v));
      metaGrid.appendChild(item);
    };
    addMeta('Priority', task.priority || 'P2');
    addMeta('Column', task.column);
    if (task.department) addMeta('Department', task.department);
    if (task.started_by) addMeta('Started by', task.started_by);
    addMeta('Updated', formatTimestamp(task.updated_at));
    var chk = countChecklist(task.desc);
    if (chk.total > 0) addMeta('Checklist', chk.checked + ' / ' + chk.total + ' done');
    drawerBody.appendChild(metaGrid);

    // Description
    var descSec = el('section');
    descSec.appendChild(el('h3', 'section-label', 'Description'));
    var descMd = el('div', 'md-content');
    renderMarkdown(descMd, task.desc);
    descSec.appendChild(descMd);
    drawerBody.appendChild(descSec);

    // Dependencies
    var dependents = dependentsById.get(task.id) || [];
    if (task.deps.length > 0 || dependents.length > 0) {
      var depSec = el('section');
      depSec.appendChild(el('h3', 'section-label', 'Dependencies'));
      if (task.deps.length > 0) {
        var upWrap = el('div');
        upWrap.appendChild(el('div', 'meta-item-k', 'Depends on'));
        for (var d = 0; d < task.deps.length; d++) {
          var parent = taskById.get(task.deps[d]);
          var chip = el('button', 'dep-chip');
          chip.type = 'button';
          chip.textContent = parent ? parent.display_id + ' · ' + parent.title : task.deps[d];
          if (parent) {
            chip.addEventListener('click', (function (pid) {
              return function () { openDrawer(pid); };
            })(parent.id));
          }
          upWrap.appendChild(chip);
        }
        depSec.appendChild(upWrap);
      }
      if (dependents.length > 0) {
        var downWrap = el('div');
        downWrap.appendChild(el('div', 'meta-item-k', 'Unblocks'));
        for (var u = 0; u < dependents.length; u++) {
          var depTask = taskById.get(dependents[u]);
          if (!depTask) continue;
          var dChip = el('button', 'dep-chip');
          dChip.type = 'button';
          dChip.textContent = depTask.display_id + ' · ' + depTask.title;
          dChip.addEventListener('click', (function (did) {
            return function () { openDrawer(did); };
          })(depTask.id));
          downWrap.appendChild(dChip);
        }
        depSec.appendChild(downWrap);
      }
      drawerBody.appendChild(depSec);
    }

    // Attachments gallery
    if (task.attachments && task.attachments.length > 0) {
      var attSec = el('section');
      attSec.appendChild(el('h3', 'section-label', 'Attachments (' + task.attachments.length + ')'));
      var grid = el('div', 'att-grid');
      for (var ai = 0; ai < task.attachments.length; ai++) {
        var att = task.attachments[ai];
        var imgUri = resolveEmbeddedImage(att.src);
        if (!imgUri) continue;
        var cardBtn = el('button', 'att-card');
        cardBtn.type = 'button';
        var thumb = document.createElement('img');
        thumb.src = imgUri;
        thumb.alt = att.label;
        cardBtn.appendChild(thumb);
        cardBtn.appendChild(el('div', 'att-caption', att.label));
        cardBtn.addEventListener('click', (function (u, lbl) {
          return function () { openLightbox(u, lbl); };
        })(imgUri, att.label));
        grid.appendChild(cardBtn);
      }
      attSec.appendChild(grid);
      drawerBody.appendChild(attSec);
    }

    // Task notes
    var notesSec = el('section');
    notesSec.appendChild(el('h3', 'section-label', 'Task Notes (' + task.notes.length + ')'));
    if (task.notes.length === 0) {
      notesSec.appendChild(el('div', 'lane-count', 'No notes recorded.'));
    } else {
      for (var ni = 0; ni < task.notes.length; ni++) {
        var note = task.notes[ni];
        var noteEl = el('div', 'note-item');
        var noteHead = el('div', 'note-head');
        var left = el('div', 'badge-row');
        left.appendChild(el('strong', '', note.by));
        left.appendChild(el('span', 'badge badge-group', note.kind));
        noteHead.appendChild(left);
        noteHead.appendChild(el('span', 'timestamp', formatTimestamp(note.at)));
        noteEl.appendChild(noteHead);

        var noteMd = el('div', 'md-content');
        renderMarkdown(noteMd, note.text);
        noteEl.appendChild(noteMd);

        if (note.attachments && note.attachments.length > 0) {
          var nGrid = el('div', 'att-grid');
          for (var nai = 0; nai < note.attachments.length; nai++) {
            var nAtt = note.attachments[nai];
            var nUri = resolveEmbeddedImage(nAtt.src);
            if (!nUri) continue;
            var nBtn = el('button', 'att-card');
            nBtn.type = 'button';
            var nThumb = document.createElement('img');
            nThumb.src = nUri;
            nThumb.alt = nAtt.label;
            nBtn.appendChild(nThumb);
            nBtn.appendChild(el('div', 'att-caption', nAtt.label));
            nBtn.addEventListener('click', (function (u, lbl) {
              return function () { openLightbox(u, lbl); };
            })(nUri, nAtt.label));
            nGrid.appendChild(nBtn);
          }
          noteEl.appendChild(nGrid);
        }
        notesSec.appendChild(noteEl);
      }
    }
    drawerBody.appendChild(notesSec);

    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    drawerBackdrop.classList.add('open');
    render();
  }

  function closeDrawer() {
    state.selectedId = null;
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    drawerBackdrop.classList.remove('open');
    render();
  }

  function render() {
    btnViewGraph.classList.toggle('active', state.view === 'graph');
    btnViewKanban.classList.toggle('active', state.view === 'kanban');
    graphControlsEl.style.display = state.view === 'graph' ? 'inline-flex' : 'none';
    graphViewport.style.display = state.view === 'graph' ? 'block' : 'none';
    kanbanView.classList.toggle('active', state.view === 'kanban');
    btnOrientH.classList.toggle('active', state.orientation === 'horizontal');
    btnOrientV.classList.toggle('active', state.orientation === 'vertical');
    btnShowDone.classList.toggle('active', state.showDone);
    btnShowDone.setAttribute('aria-pressed', String(state.showDone));
    btnTheme.textContent = state.theme === 'dark' ? 'Light theme' : 'Dark theme';
    document.documentElement.setAttribute('data-theme', state.theme);

    if (state.view === 'graph') {
      renderGraph();
    } else {
      renderKanban();
    }
  }

  btnViewGraph.addEventListener('click', function () {
    state.view = 'graph';
    render();
  });
  btnViewKanban.addEventListener('click', function () {
    state.view = 'kanban';
    render();
  });
  btnOrientH.addEventListener('click', function () {
    state.orientation = 'horizontal';
    state.hasFramed = false;
    render();
  });
  btnOrientV.addEventListener('click', function () {
    state.orientation = 'vertical';
    state.hasFramed = false;
    render();
  });
  btnShowDone.addEventListener('click', function () {
    state.showDone = !state.showDone;
    state.expandedDone = false;
    state.hasFramed = false;
    render();
  });
  btnZoomIn.addEventListener('click', function () {
    state.camera.k = Math.min(2.0, state.camera.k * 1.18);
    applyCamera();
  });
  btnZoomOut.addEventListener('click', function () {
    state.camera.k = Math.max(0.25, state.camera.k / 1.18);
    applyCamera();
  });
  btnZoomFit.addEventListener('click', function () {
    fitGraph();
  });
  btnZoomReset.addEventListener('click', function () {
    state.camera = { k: 1, x: 24, y: 24 };
    applyCamera();
  });
  btnTheme.addEventListener('click', function () {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    render();
  });
  searchInput.addEventListener('input', function () {
    state.search = searchInput.value;
    render();
  });

  btnCloseDrawer.addEventListener('click', closeDrawer);
  drawerBackdrop.addEventListener('click', closeDrawer);
  btnCloseLightbox.addEventListener('click', closeLightbox);
  lightbox.addEventListener('click', function (ev) {
    if (ev.target === lightbox) closeLightbox();
  });

  // Pan & wheel zoom on graph viewport
  var panStart = null;
  graphViewport.addEventListener('pointerdown', function (ev) {
    if (ev.button !== 0) return;
    if (ev.target && ev.target.closest && ev.target.closest('button')) return;
    panStart = { px: ev.clientX, py: ev.clientY, x: state.camera.x, y: state.camera.y };
    graphViewport.classList.add('panning');
  });
  window.addEventListener('pointermove', function (ev) {
    if (!panStart) return;
    state.camera.x = panStart.x + (ev.clientX - panStart.px);
    state.camera.y = panStart.y + (ev.clientY - panStart.py);
    applyCamera();
  });
  window.addEventListener('pointerup', function () {
    if (!panStart) return;
    panStart = null;
    graphViewport.classList.remove('panning');
  });
  graphViewport.addEventListener('wheel', function (ev) {
    ev.preventDefault();
    var rect = graphViewport.getBoundingClientRect();
    var mx = ev.clientX - rect.left;
    var my = ev.clientY - rect.top;
    var factor = ev.deltaY < 0 ? 1.1 : 1 / 1.1;
    var nextK = Math.min(2.0, Math.max(0.25, state.camera.k * factor));
    var ratio = nextK / state.camera.k;
    state.camera.x = mx - (mx - state.camera.x) * ratio;
    state.camera.y = my - (my - state.camera.y) * ratio;
    state.camera.k = nextK;
    applyCamera();
  }, { passive: false });

  window.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      if (lightbox.classList.contains('open')) {
        closeLightbox();
      } else if (drawer.classList.contains('open')) {
        closeDrawer();
      }
    }
  });

  render();
})();
</script>
</body>
</html>
`;
}

/**
 * Generates a self-contained, zero-network-request single-file HTML5 snapshot
 * of the board with pre-computed `@bates/graph` DAG layouts, 5-column Kanban data,
 * task notes, and base64-embedded raster image attachments.
 */
export async function exportHtmlSnapshot(
  store: Store,
  options: ExportHtmlSnapshotOptions = {},
): Promise<ExportHtmlSnapshotResult> {
  const [boardMeta, groupsRaw, cardsRaw, dependencies, artifacts] = await Promise.all([
    store.getBoardMeta(),
    store.listGroups ? store.listGroups() : Promise.resolve([]),
    store.listCards(),
    store.listDependencies(),
    store.listArtifacts(),
  ]);

  const sortedGroups = sortGroupsDeterministically(groupsRaw);
  const groupById = new Map<string, Group>(sortedGroups.map((g) => [g.id, g]));
  const includedCards = cardsRaw.filter(
    (c) => options.include_archived === true || c.column !== 'archived',
  );
  const sortedCards = sortCardsDeterministically(includedCards, groupById);
  const includedCardIds = new Set(sortedCards.map((c) => c.id));
  const cardById = new Map<string, Card>(sortedCards.map((c) => [c.id, c]));

  const depsByCardId = new Map<string, string[]>();
  const blockedByByCardId = new Map<string, string[]>();
  for (const dep of dependencies) {
    if (!includedCardIds.has(dep.card_id) || !includedCardIds.has(dep.depends_on_id)) {
      continue;
    }
    const depList = depsByCardId.get(dep.card_id);
    if (depList) {
      if (!depList.includes(dep.depends_on_id)) {
        depList.push(dep.depends_on_id);
      }
    } else {
      depsByCardId.set(dep.card_id, [dep.depends_on_id]);
    }

    const parent = cardById.get(dep.depends_on_id);
    if (parent && parent.column !== 'done' && parent.column !== 'archived') {
      const blockedList = blockedByByCardId.get(dep.card_id);
      if (blockedList) {
        if (!blockedList.includes(dep.depends_on_id)) {
          blockedList.push(dep.depends_on_id);
        }
      } else {
        blockedByByCardId.set(dep.card_id, [dep.depends_on_id]);
      }
    }
  }
  for (const list of depsByCardId.values()) {
    list.sort(compareStrings);
  }
  for (const list of blockedByByCardId.values()) {
    list.sort(compareStrings);
  }

  const notesByCardId = new Map<string, TaskNote[]>();
  if (store.listTaskNotes) {
    await Promise.all(
      sortedCards.map(async (card) => {
        const notes = await store.listTaskNotes!(card.id);
        notesByCardId.set(card.id, notes);
      }),
    );
  }

  const resolvedArtifactsDir = options.artifactsDir
    ? path.resolve(options.artifactsDir)
    : inferArtifactsDirFromStore(store);

  const { images, cardAttachments, noteAttachments } = await resolveEmbeddedImages({
    store,
    cards: sortedCards,
    notesByCardId,
    artifacts,
    artifactsDir: resolvedArtifactsDir,
    readArtifactData: options.readArtifactData,
  });

  const snapshotGroups: SnapshotGroup[] = sortedGroups.map((group, idx) => ({
    id: group.id,
    prefix: group.prefix,
    name: group.name,
    color:
      group.color && group.color.trim().length > 0
        ? group.color.trim()
        : (GROUP_COLORS[idx % GROUP_COLORS.length] ?? '#6366f1'),
    position: group.position,
  }));

  const snapshotTasks: SnapshotTask[] = sortedCards.map((card) => {
    const group = card.group_id ? groupById.get(card.group_id) ?? null : null;
    const deps = depsByCardId.get(card.id) ?? [];
    const blockedBy = blockedByByCardId.get(card.id) ?? [];
    const derivedBlocked =
      card.derived_blocked ?? computeDerivedBlocked(card.column, blockedBy);
    const rawNotes = notesByCardId.get(card.id) ?? [];

    return {
      id: card.id,
      display_id: card.display_id ?? card.id,
      title: card.title,
      column: card.column,
      state: mapCardColumnToKanvasState(card.column),
      derived_blocked: derivedBlocked,
      waiting_for_human: card.waiting_for_human === true,
      question_text: card.question_text ?? null,
      asked_by: card.asked_by ?? null,
      asked_at: card.asked_at ?? null,
      yolo_mode: card.yolo_mode ?? 'off',
      priority: card.priority,
      department: card.department ?? null,
      group_id: card.group_id ?? null,
      group_prefix: group ? group.prefix : null,
      deps,
      blocked_by: blockedBy,
      manual_order: card.manual_order ?? 0,
      started_by: card.started_by ?? null,
      started_at: card.started_at ?? null,
      created_at: card.created_at,
      updated_at: card.updated_at,
      completed_at: card.completed_at ?? null,
      completion_summary: card.completion_summary ?? null,
      desc: normalizeLf(card.description),
      notes: rawNotes.map((note) => ({
        id: note.id,
        at: note.created_at,
        by: note.author_id,
        kind: note.kind,
        ...(note.edited_at ? { edited: note.edited_at } : {}),
        text: normalizeLf(note.body),
        attachments: noteAttachments.get(note.id) ?? [],
      })),
      attachments: cardAttachments.get(card.id) ?? [],
    };
  });

  const graphGroups: GraphGroupInput[] = snapshotGroups.map((g) => ({
    id: g.id,
    name: g.name,
    color: g.color,
  }));

  const graphTasks: GraphTaskInput[] = snapshotTasks.map((t) => ({
    id: t.id,
    displayId: t.display_id,
    title: t.title,
    state: t.state,
    groupId: t.group_id,
    deps: t.deps,
    manualOrder: t.manual_order,
    yoloMode: t.yolo_mode,
  }));

  const levelGap = options.levelGap ?? DEFAULT_LEVEL_GAP;
  const hDoneRaw = layoutGraph(graphTasks, graphGroups, {
    orientation: 'horizontal',
    levelGap,
    showDone: true,
  });
  const hActiveRaw = layoutGraph(graphTasks, graphGroups, {
    orientation: 'horizontal',
    levelGap,
    showDone: false,
  });
  const vDoneRaw = layoutGraph(graphTasks, graphGroups, {
    orientation: 'vertical',
    levelGap,
    showDone: true,
  });
  const vActiveRaw = layoutGraph(graphTasks, graphGroups, {
    orientation: 'vertical',
    levelGap,
    showDone: false,
  });

  const hasStubs = hDoneRaw.stubs.length > 0 || vDoneRaw.stubs.length > 0;
  const expandedGroupKeys = ['', ...snapshotGroups.map((g) => g.id)];

  const title =
    options.title?.trim() ||
    boardMeta?.name?.trim() ||
    'Bates Board';
  const exportedAt = options.exportedAt ?? new Date().toISOString();

  const payload: SnapshotPayload = {
    bates_snapshot: 1,
    title,
    exported_at: exportedAt,
    constants: {
      CW: GRAPH_CONSTANTS.CW,
      CH: GRAPH_CONSTANTS.CH,
      STUB: GRAPH_CONSTANTS.STUB,
      LANE_HEAD: GRAPH_CONSTANTS.LANE_HEAD,
      LANE_PAD: GRAPH_CONSTANTS.LANE_PAD,
      ARROW: GRAPH_CONSTANTS.ARROW,
    },
    groups: snapshotGroups,
    tasks: snapshotTasks,
    layouts: {
      h_done: serializeLayoutResult(hDoneRaw),
      h_active: serializeLayoutResult(hActiveRaw),
      v_done: serializeLayoutResult(vDoneRaw),
      v_active: serializeLayoutResult(vActiveRaw),
      ...(hasStubs
        ? {
            h_expanded: serializeLayoutResult(
              layoutGraph(graphTasks, graphGroups, {
                orientation: 'horizontal',
                levelGap,
                showDone: true,
                expandedDoneGroups: expandedGroupKeys,
              }),
            ),
            v_expanded: serializeLayoutResult(
              layoutGraph(graphTasks, graphGroups, {
                orientation: 'vertical',
                levelGap,
                showDone: true,
                expandedDoneGroups: expandedGroupKeys,
              }),
            ),
          }
        : {}),
    },
    images,
  };

  const html = renderHtmlDocument(payload);
  const sha256 = sha256Hex(Buffer.from(html, 'utf8'));

  return {
    html,
    sha256,
    title,
    exported_at: exportedAt,
    group_count: snapshotGroups.length,
    task_count: snapshotTasks.length,
    embedded_image_count: Object.keys(images).length,
  };
}

async function resolveHtmlSnapshotOutputPath(outputPath: string): Promise<string> {
  const trimmed = outputPath.trim();
  if (trimmed.length === 0) {
    throw validationError('HTML snapshot output path must be a non-empty path');
  }
  const resolved = path.resolve(trimmed);
  try {
    const stat = await fs.stat(resolved);
    if (stat.isDirectory()) {
      return path.join(resolved, 'bates-snapshot.html');
    }
  } catch {
    // Non-existent path: keep as-is unless it explicitly looks like a directory without .html/.htm
  }
  return resolved;
}

async function writeHtmlFileAtomic(filePath: string, content: string): Promise<void> {
  const resolved = path.resolve(filePath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  const tmpPath = `${resolved}.${process.pid}.${Date.now()}.${crypto.randomUUID()}.tmp`;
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
 * Generates and atomically writes a self-contained single-file HTML5 snapshot to disk.
 */
export async function exportHtmlSnapshotFile(
  store: Store,
  outPath: string,
  options: ExportHtmlSnapshotOptions = {},
): Promise<ExportHtmlSnapshotFileResult> {
  const targetPath = await resolveHtmlSnapshotOutputPath(outPath);
  const result = await exportHtmlSnapshot(store, options);
  await writeHtmlFileAtomic(targetPath, result.html);

  return {
    file_path: targetPath,
    written: true,
    sha256: result.sha256,
    title: result.title,
    exported_at: result.exported_at,
    group_count: result.group_count,
    task_count: result.task_count,
    embedded_image_count: result.embedded_image_count,
  };
}
