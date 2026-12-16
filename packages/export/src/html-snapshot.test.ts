import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { DefaultDagEngine, SqliteStore, type ActorContext } from '@bates/core';
import { ArtifactStorage } from '@bates/server';
import { afterEach, describe, expect, it } from 'vitest';
import { exportHtmlSnapshot, exportHtmlSnapshotFile } from './index.js';

const HUMAN_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator',
};

const AGENT_ACTOR: ActorContext = {
  actor_type: 'agent',
  actor_id: 'export-engineer',
  session_id: 'sess-html-test',
  role: 'subagent',
  harness: 'antigravity',
};

// Minimal valid 1x1 PNG binary
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082',
  'hex',
);

const tempDirs: string[] = [];
const openStores: SqliteStore[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bates-html-snapshot-test-'));
  tempDirs.push(dir);
  return dir;
}

function extractSnapshotJson(html: string): Record<string, unknown> {
  const match = /<script id="bates-snapshot" type="application\/json">([\s\S]*?)<\/script>/.exec(
    html,
  );
  if (!match?.[1]) {
    throw new Error('Missing #bates-snapshot script payload');
  }
  return JSON.parse(match[1]) as Record<string, unknown>;
}

function extractViewerScript(html: string): string {
  const withoutSnapshot = html.replace(
    /<script id="bates-snapshot" type="application\/json">[\s\S]*?<\/script>/,
    '',
  );
  const match = /<script>([\s\S]*?)<\/script>/.exec(withoutSnapshot);
  if (!match?.[1]) {
    throw new Error('Missing viewer inline <script>');
  }
  return match[1];
}

afterEach(async () => {
  while (openStores.length > 0) {
    const store = openStores.pop();
    if (store) {
      await store.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@bates/export self-contained HTML snapshot exporter', () => {
  it('emits MIT attribution, zero external script/link tags, pre-computed DAG layout, 5 Kanban states, embedded PNGs, and XSS-safe JSON escaping', async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, '.bates', 'bates.db');
    const artifactsDir = path.join(dir, '.bates', 'artifacts');
    await fs.mkdir(path.dirname(dbPath), { recursive: true });

    const store = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
    });
    openStores.push(store);

    await store.upsertBoardMeta(
      { id: 'default', name: 'Snapshot Test <Board>' },
      HUMAN_ACTOR,
    );

    const { group: groupCore } = await store.createGroup(
      { id: 'grp_core', name: 'Core Pipeline', prefix: 'CP', color: '#2bb3a3', position: 0 },
      HUMAN_ACTOR,
    );

    // 1. Proposed task
    const proposed = await store.proposeTask!(
      {
        group_id: groupCore.id,
        title: 'Design offline viewer </script><script>alert(1)</script>',
        description: [
          '## Plan',
          '- [x] Precompute DAG layout',
          '- [ ] Verify XSS `<img src=x onerror=alert(1)>` & `</script>` safety',
          'Unsafe link: [click](javascript:alert(1))',
        ].join('\n'),
      },
      AGENT_ACTOR,
    );

    // 2. Done task (root)
    const doneTask = await store.createCard(
      {
        id: 'card_done_1',
        title: 'Bootstrap schema',
        column: 'done',
        group_id: groupCore.id,
        display_id: 'CP-02',
        display_seq: 2,
      },
      HUMAN_ACTOR,
    );

    // 3. Ready/Todo task with dependency (derived_blocked = false once doneTask is done)
    const todoTask = await store.createCard(
      {
        id: 'card_todo_1',
        title: 'Wire CLI export flag',
        column: 'ready',
        group_id: groupCore.id,
        display_id: 'CP-03',
        display_seq: 3,
        yolo_mode: 'yolo',
      },
      HUMAN_ACTOR,
    );
    await store.addDependency(
      { card_id: todoTask.card.id, depends_on_id: doneTask.card.id },
      HUMAN_ACTOR,
    );

    // 4. Doing task waiting for human + PNG artifact embedded via ArtifactStorage
    const doingTask = await store.createCard(
      {
        id: 'card_doing_1',
        title: 'Render preview screenshot',
        column: 'in_progress',
        group_id: groupCore.id,
        display_id: 'CP-04',
        display_seq: 4,
      },
      HUMAN_ACTOR,
    );
    await store.addDependency(
      { card_id: doingTask.card.id, depends_on_id: todoTask.card.id },
      HUMAN_ACTOR,
    );

    const storage = new ArtifactStorage(artifactsDir);
    const savedPng = await storage.saveArtifact(
      store,
      {
        card_id: doingTask.card.id,
        agent_id: AGENT_ACTOR.actor_id,
        kind: 'image',
        mime_type: 'image/png',
        label: 'preview.png',
        data: TINY_PNG,
      },
      AGENT_ACTOR,
    );

    await store.updateCard(
      {
        id: doingTask.card.id,
        expected_version: doingTask.card.version,
        description: `Screenshot preview:\n\n![Preview](/api/artifacts/${savedPng.artifact.id})`,
      },
      HUMAN_ACTOR,
    );
    await store.createTaskNote(
      {
        card_id: doingTask.card.id,
        kind: 'note',
        body: `Attached screenshot <img src="/api/artifacts/${savedPng.artifact.id}?project=bates" alt="Shot"> and </script>`,
        attachment_ids: [savedPng.artifact.id],
      },
      AGENT_ACTOR,
    );
    await store.askHuman!(
      {
        card_id: doingTask.card.id,
        question: 'Does the dark-matte contrast look crisp? </script>',
      },
      AGENT_ACTOR,
    );

    // 5. Review task (blocked by doingTask -> derived_blocked: true)
    const reviewTask = await store.createCard(
      {
        id: 'card_review_1',
        title: 'Final QA gate',
        column: 'review',
        group_id: groupCore.id,
        display_id: 'CP-05',
        display_seq: 5,
        yolo_mode: 'yolo_before',
      },
      HUMAN_ACTOR,
    );
    await store.addDependency(
      { card_id: reviewTask.card.id, depends_on_id: doingTask.card.id },
      HUMAN_ACTOR,
    );

    const result = await exportHtmlSnapshot(store, {
      artifactsDir,
      exportedAt: '2026-12-16T18:00:00.000Z',
    });

    expect(result.title).toBe('Snapshot Test <Board>');
    expect(result.exported_at).toBe('2026-12-16T18:00:00.000Z');
    expect(result.group_count).toBe(1);
    expect(result.task_count).toBe(5);
    expect(result.embedded_image_count).toBeGreaterThanOrEqual(1);

    // 1. Top-level MIT attribution comment + SPDX lineage
    const headChunk = result.html.slice(0, 1200);
    expect(headChunk).toContain('SPDX-License-Identifier: Apache-2.0 AND MIT');
    expect(headChunk).toContain('XMihura/Kanvas');
    expect(headChunk).toContain('Copyright (c) 2026 XMihura');
    expect(headChunk).toContain('THIRD_PARTY_NOTICES.md');

    // 2. Zero external <script src=...>, <link href=...>, or network URLs (only W3C SVG namespace URI)
    expect(result.html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
    expect(result.html).not.toMatch(/<link\b[^>]*\bhref\s*=/i);
    expect(result.html).not.toMatch(/@import\b/i);
    const httpMatches = result.html.match(/https?:\/\/[^\s"'`<>]+/gi) ?? [];
    expect(httpMatches).toEqual(['http://www.w3.org/2000/svg']);

    // 3. Embedded data:image/png;base64 URI present and exact
    const expectedDataUri = `data:image/png;base64,${TINY_PNG.toString('base64')}`;
    expect(result.html).toContain(expectedDataUri);

    // 4. XSS safety: raw `</script>` from card title / note body never breaks <script id="bates-snapshot">
    expect(result.html).not.toContain('</script><script>alert(1)</script>');
    expect(result.html).toContain('\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e');

    // 5. Viewer inline JS parses cleanly with zero syntax errors
    const viewerJs = extractViewerScript(result.html);
    expect(() => new vm.Script(viewerJs)).not.toThrow();

    // 6. Inspect parsed snapshot payload: graph SVG edges/nodes + 5 Kanban states + notes + images
    const parsed = extractSnapshotJson(result.html) as {
      bates_snapshot: number;
      title: string;
      tasks: Array<{
        id: string;
        display_id: string;
        title: string;
        state: string;
        derived_blocked: boolean;
        waiting_for_human: boolean;
        yolo_mode: string;
        notes: Array<{ text: string; attachments: Array<{ src: string }> }>;
        attachments: Array<{ src: string }>;
      }>;
      layouts: {
        h_done: {
          width: number;
          height: number;
          pos: Record<string, { x: number; y: number }>;
          edges: Array<{ from: string; to: string; d: string; yolo?: boolean }>;
          lanes: Array<{ id: string | null; name: string }>;
        };
        v_done: {
          vertical: boolean;
          pos: Record<string, { x: number; y: number }>;
          edges: Array<{ from: string; to: string; d: string }>;
        };
        h_active: {
          pos: Record<string, { x: number; y: number }>;
        };
      };
      images: Record<string, string>;
    };

    expect(parsed.bates_snapshot).toBe(1);
    expect(parsed.title).toBe('Snapshot Test <Board>');

    const states = new Set(parsed.tasks.map((t) => t.state));
    expect(states).toEqual(new Set(['proposed', 'todo', 'doing', 'review', 'done']));

    const exportedProposed = parsed.tasks.find((t) => t.id === proposed.card.id);
    expect(exportedProposed?.title).toBe('Design offline viewer </script><script>alert(1)</script>');

    const exportedDoing = parsed.tasks.find((t) => t.id === doingTask.card.id);
    expect(exportedDoing?.waiting_for_human).toBe(true);
    expect(exportedDoing?.attachments.length).toBe(1);
    expect(exportedDoing?.notes.length).toBeGreaterThanOrEqual(2);

    const exportedReview = parsed.tasks.find((t) => t.id === reviewTask.card.id);
    expect(exportedReview?.derived_blocked).toBe(true);
    expect(exportedReview?.yolo_mode).toBe('yolo_before');

    // Graph pre-computed coordinates & SVG cubic curve path strings
    expect(Object.keys(parsed.layouts.h_done.pos)).toHaveLength(5);
    expect(Object.keys(parsed.layouts.v_done.pos)).toHaveLength(5);
    expect(parsed.layouts.v_done.vertical).toBe(true);
    expect(Object.keys(parsed.layouts.h_active.pos)).not.toContain(doneTask.card.id);
    expect(parsed.layouts.h_done.edges.length).toBeGreaterThanOrEqual(3);
    for (const edge of parsed.layouts.h_done.edges) {
      expect(edge.d.startsWith('M')).toBe(true);
      expect(edge.d).toContain(' C');
    }
    expect(parsed.images[`/api/artifacts/${savedPng.artifact.id}`]).toBe(expectedDataUri);

    // 7. Atomic file write via exportHtmlSnapshotFile (to explicit path & directory)
    const outFile = path.join(dir, 'exports', 'snapshot.html');
    const fileRes = await exportHtmlSnapshotFile(store, outFile, {
      artifactsDir,
      exportedAt: '2026-12-16T18:00:00.000Z',
    });
    expect(fileRes.written).toBe(true);
    expect(fileRes.file_path).toBe(path.resolve(outFile));
    expect(fileRes.sha256).toBe(result.sha256);

    const diskContent = await fs.readFile(fileRes.file_path, 'utf8');
    expect(diskContent).toBe(result.html);

    // Verify no leftover .tmp files in export directory
    const dirEntries = await fs.readdir(path.dirname(fileRes.file_path));
    expect(dirEntries).toEqual(['snapshot.html']);
  });

  it('pre-computes expanded layouts when >= 3 done tasks are folded into stubs', async () => {
    const store = new SqliteStore(':memory:', {
      dag_engine: new DefaultDagEngine(),
    });
    openStores.push(store);

    const { group } = await store.createGroup(
      { id: 'grp_fold', name: 'Foldable', prefix: 'FL', position: 0 },
      HUMAN_ACTOR,
    );

    for (let i = 1; i <= 4; i += 1) {
      await store.createCard(
        {
          id: `card_fl_${String(i)}`,
          title: `Done item ${String(i)}`,
          column: 'done',
          group_id: group.id,
          display_id: `FL-0${String(i)}`,
          display_seq: i,
        },
        HUMAN_ACTOR,
      );
    }

    const result = await exportHtmlSnapshot(store);
    const parsed = extractSnapshotJson(result.html) as {
      layouts: {
        h_done: { stubs: Array<{ folded: string[] }> };
        h_expanded?: { stubs: Array<{ folded: string[] }>; pos: Record<string, unknown> };
        v_expanded?: { stubs: Array<{ folded: string[] }>; pos: Record<string, unknown> };
      };
    };

    expect(parsed.layouts.h_done.stubs).toHaveLength(1);
    expect(parsed.layouts.h_done.stubs[0]?.folded).toHaveLength(4);
    expect(parsed.layouts.h_expanded).toBeDefined();
    expect(parsed.layouts.h_expanded?.stubs[0]?.folded).toEqual([]);
    expect(Object.keys(parsed.layouts.h_expanded?.pos ?? {})).toHaveLength(4);
    expect(parsed.layouts.v_expanded).toBeDefined();
  });
});
