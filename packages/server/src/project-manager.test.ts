import fs from 'node:fs/promises';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
  isBureauhausError,
  registerProject,
} from '@bureauhaus/core';
import { ProjectStoreManager } from './project-manager.js';
import { createBureauhausServer } from './server.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(prefix = 'bureauhaus-pm-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function fakeRequest(headers: Record<string, string> = {}): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

async function dispatchInProcessHttp(
  httpServer: ReturnType<typeof createBureauhausServer>['server'],
  method: string,
  urlPath: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = urlPath;
  req.headers = {
    host: '127.0.0.1',
    ...headers,
  };
  if (body !== undefined) {
    req.push(JSON.stringify(body));
  }
  req.push(null);

  const res = new ServerResponse(req);
  const chunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  return new Promise((resolve) => {
    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof res.write;

    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const result = (origEnd as (...a: unknown[]) => ServerResponse)(chunk, ...rest);
      const raw = Buffer.concat(chunks).toString('utf8');
      resolve({
        status: res.statusCode,
        json: raw.length > 0 ? (JSON.parse(raw) as unknown) : null,
      });
      return result;
    }) as typeof res.end;

    httpServer.emit('request', req, res);
  });
}

describe('@bureauhaus/server ProjectStoreManager', () => {
  it('isolates single-store servers from ~/.bureauhaus/projects.json when registry is not enabled', async () => {
    const dir = await makeTempDir();
    const dbA = path.join(dir, 'a.db');
    const artifactsA = path.join(dir, 'artifacts-a');
    const storeA = new SqliteStore(dbA, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });

    const manager = new ProjectStoreManager({
      store: storeA,
      artifactsDir: artifactsA,
      maxArtifactBytes: 1024 * 1024,
      defaultActor: { actor_type: 'user', actor_id: 'operator' },
    });

    try {
      const listed = await manager.listProjects();
      expect(listed.active_project_id).toBe('default');
      expect(listed.projects).toHaveLength(1);
      expect(listed.projects[0]?.id).toBe('default');

      const resolved = await manager.resolveProjectContext(
        fakeRequest(),
        new URL('http://127.0.0.1/api/board'),
      );
      expect(resolved.store).toBe(storeA);

      await expect(
        manager.resolveProjectContext(
          fakeRequest(),
          new URL('http://127.0.0.1/api/board?project=missing'),
        ),
      ).rejects.toSatisfy(
        (err: unknown) => isBureauhausError(err) && err.code === 'NOT_FOUND',
      );
    } finally {
      await manager.close();
      // Injected storeA must still be open until caller closes it
      expect(await storeA.listCards()).toEqual([]);
      await storeA.close();
    }
  });

  it('registers, auto-initializes, switches, isolates, and removes multi-project stores', async () => {
    const dir = await makeTempDir();
    const registryPath = path.join(dir, 'projects.json');
    const repoA = path.join(dir, 'repo-alpha');
    const repoB = path.join(dir, 'repo-beta');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });

    const dbA = path.join(repoA, '.bureauhaus', 'bureauhaus.db');
    const artifactsA = path.join(repoA, '.bureauhaus', 'artifacts');
    const storeA = new SqliteStore(dbA, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const actor = { actor_type: 'user', actor_id: 'operator' } as const;
    await storeA.upsertBoardMeta({ id: 'default', name: 'Alpha' }, actor);
    await storeA.createCard({ id: 'card_a', title: 'Alpha Task' }, actor);

    const manager = new ProjectStoreManager({
      store: storeA,
      artifactsDir: artifactsA,
      maxArtifactBytes: 1024 * 1024,
      defaultActor: actor,
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'repo-alpha',
      defaultProjectName: 'Alpha',
      defaultRepoPath: repoA,
      defaultDbPath: dbA,
    });

    try {
      const initial = await manager.listProjects();
      expect(initial.active_project_id).toBe('repo-alpha');
      expect(initial.projects.map((p) => p.id)).toEqual(['repo-alpha']);

      // Removing the only project fails with VALIDATION_ERROR
      await expect(manager.removeProject('repo-alpha')).rejects.toSatisfy(
        (err: unknown) => isBureauhausError(err) && err.code === 'VALIDATION_ERROR',
      );

      // Register second repo with auto-init
      const added = await manager.addProject({ repo_path: repoB, name: 'Beta' });
      expect(added.project.id).toBe('repo-beta');
      expect(added.project.name).toBe('Beta');

      const ctxB = await manager.resolveProjectContext(
        fakeRequest(),
        new URL('http://127.0.0.1/api/cards?project=repo-beta'),
      );
      expect(ctxB.id).toBe('repo-beta');
      expect((await ctxB.store.getBoardMeta())?.name).toBe('Beta');
      await ctxB.store.createCard({ id: 'card_b', title: 'Beta Task' }, actor);

      // Verify store isolation via query param and X-Bureauhaus-Project header
      const ctxAByQuery = await manager.resolveProjectContext(
        fakeRequest(),
        new URL('http://127.0.0.1/api/cards?project=repo-alpha'),
      );
      const ctxBByHeader = await manager.resolveProjectContext(
        fakeRequest({ 'x-bureauhaus-project': 'repo-beta' }),
        new URL('http://127.0.0.1/api/cards'),
      );
      expect((await ctxAByQuery.store.listCards()).map((c) => c.id)).toEqual(['card_a']);
      expect((await ctxBByHeader.store.listCards()).map((c) => c.id)).toEqual(['card_b']);

      // Switch active project to repo-beta
      const switched = await manager.switchProject('repo-beta');
      expect(switched.active_project_id).toBe('repo-beta');

      const defaultActiveCtx = await manager.resolveProjectContext(
        fakeRequest(),
        new URL('http://127.0.0.1/api/cards'),
      );
      expect(defaultActiveCtx.id).toBe('repo-beta');

      // Remove repo-beta and confirm fallback to repo-alpha
      const afterRemove = await manager.removeProject('repo-beta');
      expect(afterRemove.active_project_id).toBe('repo-alpha');
      expect(afterRemove.projects.map((p) => p.id)).toEqual(['repo-alpha']);

      // auto_init: false rejects uninitialized repos without modifying registry
      const repoC = path.join(dir, 'repo-gamma');
      await fs.mkdir(repoC, { recursive: true });
      await expect(
        manager.addProject({ repo_path: repoC, auto_init: false }),
      ).rejects.toSatisfy(
        (err: unknown) => isBureauhausError(err) && err.code === 'VALIDATION_ERROR',
      );
    } finally {
      await manager.close();
      await storeA.close();
    }
  });

  it('creates project-scoped MCP handlers via mcpHandlerFactory', async () => {
    const dir = await makeTempDir();
    const registryPath = path.join(dir, 'projects.json');
    const repoA = path.join(dir, 'mcp-a');
    const repoB = path.join(dir, 'mcp-b');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });

    const dbA = path.join(repoA, '.bureauhaus', 'bureauhaus.db');
    const storeA = new SqliteStore(dbA, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const seenStores = new Set<unknown>();

    const manager = new ProjectStoreManager({
      store: storeA,
      artifactsDir: path.join(repoA, '.bureauhaus', 'artifacts'),
      maxArtifactBytes: 1024 * 1024,
      defaultActor: { actor_type: 'user', actor_id: 'operator' },
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'mcp-a',
      defaultRepoPath: repoA,
      defaultDbPath: dbA,
      mcpHandlerFactory: (projectStore) => {
        seenStores.add(projectStore);
        return async () => Promise.resolve();
      },
    });

    try {
      await manager.addProject({ repo_path: repoB });
      const ctxA = await manager.resolveProjectContext(
        fakeRequest(),
        new URL('http://127.0.0.1/mcp?project=mcp-a'),
      );
      const ctxB = await manager.resolveProjectContext(
        fakeRequest(),
        new URL('http://127.0.0.1/mcp?project=mcp-b'),
      );
      expect(ctxA.getMcpHandler()).toBeTypeOf('function');
      expect(ctxB.getMcpHandler()).toBeTypeOf('function');
      expect(ctxA.getMcpHandler()).not.toBe(ctxB.getMcpHandler());
      expect(seenStores.size).toBe(2);
    } finally {
      await manager.close();
      await storeA.close();
    }
  });

  it('dispatches /api/projects routes, Bearer auth, and ?project= isolation through createBureauhausServer', async () => {
    const dir = await makeTempDir();
    const registryPath = path.join(dir, 'projects.json');
    const repoA = path.join(dir, 'srv-a');
    const repoB = path.join(dir, 'srv-b');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });

    const dbA = path.join(repoA, '.bureauhaus', 'bureauhaus.db');
    const storeA = new SqliteStore(dbA, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const token = 'in-process-token';
    const srv = createBureauhausServer({
      store: storeA,
      artifactsDir: path.join(repoA, '.bureauhaus', 'artifacts'),
      bearerToken: token,
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'srv-a',
      defaultProjectName: 'Server A',
      defaultRepoPath: repoA,
      defaultDbPath: dbA,
    });

    try {
      const listInitial = await dispatchInProcessHttp(srv.server, 'GET', '/api/projects');
      expect(listInitial.status).toBe(200);
      expect((listInitial.json as { active_project_id: string }).active_project_id).toBe(
        'srv-a',
      );

      const unauthPost = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects',
        { 'content-type': 'application/json' },
        { repo_path: repoB },
      );
      expect(unauthPost.status).toBe(401);

      const authPost = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { repo_path: repoB, name: 'Server B' },
      );
      expect(authPost.status).toBe(201);

      const createA = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/cards?project=srv-a',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { id: 'c_a', title: 'Card A' },
      );
      expect(createA.status).toBe(201);

      const createB = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/cards?project=srv-b',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { id: 'c_b', title: 'Card B' },
      );
      expect(createB.status).toBe(201);

      const listA = await dispatchInProcessHttp(srv.server, 'GET', '/api/cards?project=srv-a');
      const listB = await dispatchInProcessHttp(srv.server, 'GET', '/api/cards?project=srv-b');
      expect((listA.json as Array<{ id: string }>).map((c) => c.id)).toEqual(['c_a']);
      expect((listB.json as Array<{ id: string }>).map((c) => c.id)).toEqual(['c_b']);

      const commentB = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/cards/c_b/comments?project=srv-b',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { body: 'Project B scoped comment' },
      );
      expect(commentB.status).toBe(201);

      const getCommentsB = await dispatchInProcessHttp(
        srv.server,
        'GET',
        '/api/cards/c_b/comments?project=srv-b',
      );
      expect(getCommentsB.status).toBe(200);
      expect(
        (getCommentsB.json as { comments: Array<{ body: string }> }).comments.map((c) => c.body),
      ).toEqual(['Project B scoped comment']);

      const getCommentsWrongProject = await dispatchInProcessHttp(
        srv.server,
        'GET',
        '/api/cards/c_b/comments?project=srv-a',
      );
      expect(getCommentsWrongProject.status).toBe(404);

      const moveBToReview = await dispatchInProcessHttp(
        srv.server,
        'PATCH',
        '/api/cards/c_b?project=srv-b',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { expected_version: 1, column: 'review' },
      );
      expect(moveBToReview.status).toBe(200);

      const feedbackWrongProject = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/cards/c_b/feedback?project=srv-a',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { body: 'Wrong project' },
      );
      expect(feedbackWrongProject.status).toBe(404);

      const feedbackB = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/cards/c_b/feedback?project=srv-b',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { body: 'Needs retry in B' },
      );
      expect(feedbackB.status).toBe(200);
      expect((feedbackB.json as { card: { column: string } }).card.column).toBe('ready');

      const switchRes = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects/switch',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { project_id: 'srv-b' },
      );
      expect(switchRes.status).toBe(200);

      const activeCards = await dispatchInProcessHttp(srv.server, 'GET', '/api/cards');
      expect((activeCards.json as Array<{ id: string }>).map((c) => c.id)).toEqual(['c_b']);

      const deleteB = await dispatchInProcessHttp(
        srv.server,
        'DELETE',
        '/api/projects/srv-b',
        { authorization: `Bearer ${token}` },
      );
      expect(deleteB.status).toBe(200);

      const missingB = await dispatchInProcessHttp(
        srv.server,
        'GET',
        '/api/cards?project=srv-b',
      );
      expect(missingB.status).toBe(404);
    } finally {
      await srv.stop();
      await storeA.close();
    }
  });

  it('does not hijack an already-set active_project_id on startup and infers project name from package.json in addProject', async () => {
    const dir = await makeTempDir('bureauhaus-pm-no-hijack-');
    const registryPath = path.join(dir, 'projects.json');
    const repoA = path.join(dir, 'repo-alpha');
    const repoB = path.join(dir, 'repo-beta');
    const repoC = path.join(dir, 'repo-gamma-dir');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });
    await fs.mkdir(repoC, { recursive: true });
    await fs.writeFile(
      path.join(repoC, 'package.json'),
      JSON.stringify({ name: '@acme/gamma-app' }),
      'utf8',
    );

    const dbB = path.join(repoB, '.bureauhaus', 'bureauhaus.db');
    const storeB = new SqliteStore(dbB, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const actor = { actor_type: 'user', actor_id: 'operator' } as const;
    await storeB.upsertBoardMeta({ id: 'default', name: 'Beta Board' }, actor);
    await storeB.createCard({ id: 'beta_1', title: 'Beta Active Card' }, actor);
    await storeB.close();

    // Pre-seed registry with repoB as active project
    await registerProject(
      {
        repoPath: repoB,
        name: 'Beta',
        activate: true,
      },
      registryPath,
    );

    const dbA = path.join(repoA, '.bureauhaus', 'bureauhaus.db');
    const storeA = new SqliteStore(dbA, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    await storeA.upsertBoardMeta({ id: 'default', name: 'Alpha Board' }, actor);

    const manager = new ProjectStoreManager({
      store: storeA,
      artifactsDir: path.join(repoA, '.bureauhaus', 'artifacts'),
      maxArtifactBytes: 1024 * 1024,
      defaultActor: actor,
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'repo-alpha',
      defaultProjectName: 'Alpha',
      defaultRepoPath: repoA,
      defaultDbPath: dbA,
    });

    try {
      // Starting manager with repoA must preserve repo-beta as active_project_id
      const listed = await manager.listProjects();
      expect(listed.active_project_id).toBe('repo-beta');
      expect(listed.projects.map((p) => p.id)).toEqual(['repo-beta', 'repo-alpha']);

      const defaultResolved = await manager.resolveProjectContext(
        fakeRequest(),
        new URL('http://127.0.0.1/api/cards'),
      );
      expect(defaultResolved.id).toBe('repo-beta');
      expect((await defaultResolved.store.listCards()).map((c) => c.id)).toEqual(['beta_1']);

      // addProject without input.name infers name via inferProjectName(resolvedRepoPath)
      const added = await manager.addProject({ repo_path: repoC });
      expect(added.project.name).toBe('gamma-app');
      const ctxC = await manager.resolveProjectContext(
        fakeRequest(),
        new URL(`http://127.0.0.1/api/board?project=${encodeURIComponent(added.project.id)}`),
      );
      expect((await ctxC.store.getBoardMeta())?.name).toBe('gamma-app');
    } finally {
      await manager.close();
      await storeA.close();
    }
  });
});
