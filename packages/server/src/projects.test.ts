import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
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
});
