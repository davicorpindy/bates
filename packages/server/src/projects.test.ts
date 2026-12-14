import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
  registerProject,
  setActiveProject,
  unregisterProject,
  type Card,
  type ProjectEntry,
  type ProjectsRegistry,
} from '@bureauhaus/core';
import { createBureauhausServer, type BureauhausServer } from './index.js';

const tempDirs: string[] = [];
const activeServers: BureauhausServer[] = [];
const openStores: SqliteStore[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.stop();
    }
  }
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

async function makeTempDir(prefix = 'bureauhaus-srv-proj-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface ParsedSseFrame {
  id: string | null;
  event: string | null;
  data: string;
}

function parseSseFrames(raw: string): ParsedSseFrame[] {
  const frames: ParsedSseFrame[] = [];
  const blocks = raw.split('\n\n');
  for (let i = 0; i < blocks.length - 1; i += 1) {
    const block = blocks[i];
    if (!block || block.trim().length === 0) {
      continue;
    }
    let id: string | null = null;
    let event: string | null = null;
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) {
        continue;
      }
      if (line.startsWith('id:')) {
        id = line.slice(3).trim();
      } else if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length > 0) {
      frames.push({ id, event, data: dataLines.join('\n') });
    }
  }
  return frames;
}

async function readSseFramesUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (frames: ParsedSseFrame[]) => boolean,
  timeoutMs = 2500,
): Promise<ParsedSseFrame[]> {
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const remaining = Math.max(10, deadline - Date.now());
    const result = await Promise.race([
      reader.read(),
      new Promise<{ value: undefined; done: true; timedOut: true }>((resolve) =>
        setTimeout(() => resolve({ value: undefined, done: true, timedOut: true }), remaining),
      ),
    ]);
    if ('timedOut' in result) {
      break;
    }
    if (result.done) {
      break;
    }
    buffer += decoder.decode(result.value, { stream: true });
    const frames = parseSseFrames(buffer).filter((f) => f.event !== 'hello');
    if (predicate(frames)) {
      return frames;
    }
  }

  return parseSseFrames(buffer).filter((f) => f.event !== 'hello');
}

describe('@bureauhaus/server multi-project HTTP routes', () => {
  it('supports GET/POST/switch/DELETE /api/projects, Bearer 401 enforcement, and ?project= DB isolation', async () => {
    const dir = await makeTempDir();
    const registryPath = path.join(dir, 'projects.json');
    const repoA = path.join(dir, 'project-a');
    const repoB = path.join(dir, 'project-b');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });

    const dbA = path.join(repoA, '.bureauhaus', 'bureauhaus.db');
    const artifactsA = path.join(repoA, '.bureauhaus', 'artifacts');
    await fs.mkdir(artifactsA, { recursive: true });
    const storeA = new SqliteStore(dbA, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    openStores.push(storeA);

    const token = 'multi-project-test-token';
    const server = createBureauhausServer({
      store: storeA,
      artifactsDir: artifactsA,
      bearerToken: token,
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'project-a',
      defaultProjectName: 'Project A',
      defaultRepoPath: repoA,
      defaultDbPath: dbA,
    });
    activeServers.push(server);

    const addr = await server.start();
    const baseUrl = addr.url;

    // 1. GET /api/projects lists the active initial project
    const initialRes = await fetch(`${baseUrl}/api/projects`);
    expect(initialRes.status).toBe(200);
    const initialBody = (await initialRes.json()) as {
      active_project_id: string | null;
      projects: Array<ProjectEntry & { is_open: boolean; is_active: boolean }>;
    };
    expect(initialBody.active_project_id).toBe('project-a');
    expect(initialBody.projects.map((p) => p.id)).toEqual(['project-a']);

    // 2. Mutating /api/projects* routes enforce Bearer 401
    const unauthAdd = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo_path: repoB }),
    });
    expect(unauthAdd.status).toBe(401);

    const unauthSwitch = await fetch(`${baseUrl}/api/projects/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: 'project-a' }),
    });
    expect(unauthSwitch.status).toBe(401);

    const unauthDelete = await fetch(`${baseUrl}/api/projects/project-a`, {
      method: 'DELETE',
    });
    expect(unauthDelete.status).toBe(401);

    // 3. POST /api/projects registers repoB with auto-init
    const addRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        repo_path: repoB,
        name: 'Project B',
      }),
    });
    expect(addRes.status).toBe(201);
    const added = (await addRes.json()) as {
      project: ProjectEntry;
      registry: ProjectsRegistry;
    };
    expect(added.project.id).toBe('project-b');
    expect(added.project.name).toBe('Project B');

    // Create distinct cards in project-a and project-b using ?project=<id>
    const createARes = await fetch(`${baseUrl}/api/cards?project=project-a`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id: 'card_only_a', title: 'Only in A' }),
    });
    expect(createARes.status).toBe(201);

    const createBRes = await fetch(`${baseUrl}/api/cards?project=project-b`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id: 'card_only_b', title: 'Only in B' }),
    });
    expect(createBRes.status).toBe(201);

    // Verify isolation via ?project=<id>
    const cardsARes = await fetch(`${baseUrl}/api/cards?project=project-a`);
    expect(cardsARes.status).toBe(200);
    const cardsA = (await cardsARes.json()) as Card[];
    expect(cardsA.map((c) => c.id)).toEqual(['card_only_a']);

    const cardsBRes = await fetch(`${baseUrl}/api/cards?project=project-b`);
    expect(cardsBRes.status).toBe(200);
    const cardsB = (await cardsBRes.json()) as Card[];
    expect(cardsB.map((c) => c.id)).toEqual(['card_only_b']);

    // 4. POST /api/projects/switch updates active project so unscoped /api/cards reads Project B
    const switchRes = await fetch(`${baseUrl}/api/projects/switch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ project_id: 'project-b' }),
    });
    expect(switchRes.status).toBe(200);

    const activeCardsRes = await fetch(`${baseUrl}/api/cards`);
    expect(activeCardsRes.status).toBe(200);
    const activeCards = (await activeCardsRes.json()) as Card[];
    expect(activeCards.map((c) => c.id)).toEqual(['card_only_b']);

    // 5. DELETE /api/projects/:id unregisters project-b and falls back to project-a
    const deleteRes = await fetch(`${baseUrl}/api/projects/project-b`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(deleteRes.status).toBe(200);

    const missingRes = await fetch(`${baseUrl}/api/cards?project=project-b`);
    expect(missingRes.status).toBe(404);
  });

  it('broadcasts projects.changed and project.switched over /api/events SSE on API mutations and external projects.json edits', async () => {
    const dir = await makeTempDir('bureauhaus-srv-proj-sse-');
    const registryPath = path.join(dir, 'projects.json');
    const repoA = path.join(dir, 'project-a');
    const repoB = path.join(dir, 'project-b');
    const repoC = path.join(dir, 'project-c');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });
    await fs.mkdir(repoC, { recursive: true });

    const dbA = path.join(repoA, '.bureauhaus', 'bureauhaus.db');
    const artifactsA = path.join(repoA, '.bureauhaus', 'artifacts');
    await fs.mkdir(artifactsA, { recursive: true });
    const storeA = new SqliteStore(dbA, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    openStores.push(storeA);

    const token = 'proj-sse-token';
    const server = createBureauhausServer({
      store: storeA,
      artifactsDir: artifactsA,
      bearerToken: token,
      keepaliveIntervalMs: 0,
      walPollIntervalMs: 40,
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'project-a',
      defaultProjectName: 'Project A',
      defaultRepoPath: repoA,
      defaultDbPath: dbA,
    });
    activeServers.push(server);

    const addr = await server.start();
    const baseUrl = addr.url;

    // Seed registry via GET /api/projects before opening SSE
    const initList = await fetch(`${baseUrl}/api/projects`);
    expect(initList.status).toBe(200);

    const sseAbort = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events`, { signal: sseAbort.signal });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const reader = sseRes.body!.getReader();

    try {
      // 1. External CLI/MCP registration in projects.json -> projects.changed
      await registerProject({ repoPath: repoB, name: 'External B' }, registryPath);
      const afterExternalAdd = await readSseFramesUntil(
        reader,
        (frames) => frames.some((f) => f.event === 'projects.changed'),
      );
      const externalAddFrame = afterExternalAdd.find((f) => f.event === 'projects.changed');
      expect(externalAddFrame).toBeDefined();
      expect(externalAddFrame?.id).toBeNull();
      const externalAddPayload = JSON.parse(externalAddFrame!.data) as {
        event_type: string;
        projects: ProjectEntry[];
      };
      expect(externalAddPayload.event_type).toBe('projects.changed');
      expect(externalAddPayload.projects.map((p) => p.id)).toContain('project-b');

      // 2. External switch in projects.json -> project.switched
      await setActiveProject('project-b', registryPath);
      const afterExternalSwitch = await readSseFramesUntil(
        reader,
        (frames) => frames.some((f) => f.event === 'project.switched'),
      );
      const externalSwitchFrame = afterExternalSwitch.find(
        (f) => f.event === 'project.switched',
      );
      expect(externalSwitchFrame).toBeDefined();
      const externalSwitchPayload = JSON.parse(externalSwitchFrame!.data) as {
        event_type: string;
        active_project_id: string | null;
      };
      expect(externalSwitchPayload.active_project_id).toBe('project-b');

      // 3. External removal in projects.json -> projects.changed
      await unregisterProject('project-b', registryPath);
      const afterExternalRemove = await readSseFramesUntil(
        reader,
        (frames) =>
          frames.some((f) => {
            if (f.event !== 'projects.changed') {
              return false;
            }
            const parsed = JSON.parse(f.data) as { projects?: ProjectEntry[] };
            return (
              Array.isArray(parsed.projects) &&
              !parsed.projects.some((p) => p.id === 'project-b')
            );
          }),
      );
      expect(afterExternalRemove.some((f) => f.event === 'projects.changed')).toBe(true);

      // 4. HTTP POST /api/projects & POST /api/projects/switch & DELETE /api/projects/:id -> SSE
      const addApiRes = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ repo_path: repoC, name: 'API C' }),
      });
      expect(addApiRes.status).toBe(201);

      const afterApiAdd = await readSseFramesUntil(
        reader,
        (frames) =>
          frames.some((f) => {
            if (f.event !== 'projects.changed') {
              return false;
            }
            const parsed = JSON.parse(f.data) as { projects?: ProjectEntry[] };
            return parsed.projects?.some((p) => p.id === 'project-c') ?? false;
          }),
      );
      expect(afterApiAdd.some((f) => f.event === 'projects.changed')).toBe(true);

      const switchApiRes = await fetch(`${baseUrl}/api/projects/switch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ project_id: 'project-c' }),
      });
      expect(switchApiRes.status).toBe(200);

      const afterApiSwitch = await readSseFramesUntil(
        reader,
        (frames) =>
          frames.some((f) => {
            if (f.event !== 'project.switched') {
              return false;
            }
            const parsed = JSON.parse(f.data) as { active_project_id?: string | null };
            return parsed.active_project_id === 'project-c';
          }),
      );
      expect(afterApiSwitch.some((f) => f.event === 'project.switched')).toBe(true);

      // Ensure SQLite card events still stream normally on the same SSE hub without seq collision
      const cardRes = await fetch(`${baseUrl}/api/cards?project=project-a`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id: 'card_after_reg', title: 'Card after registry events' }),
      });
      expect(cardRes.status).toBe(201);

      const afterCard = await readSseFramesUntil(
        reader,
        (frames) => frames.some((f) => f.event === 'card.created'),
      );
      const cardFrame = afterCard.find((f) => f.event === 'card.created');
      expect(cardFrame?.id).toBe('1');
    } finally {
      sseAbort.abort();
      await reader.cancel().catch(() => undefined);
    }
  });
});
