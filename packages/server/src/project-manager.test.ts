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
import { ProjectStoreManager, discoverWorkspaceProjects } from './project-manager.js';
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

  it('resolves file repo_path upward to repo root and supports rename, details, and instruction sync via manager and HTTP', async () => {
    const dir = await makeTempDir('bureauhaus-pm-details-');
    const registryPath = path.join(dir, 'projects.json');
    const repoA = path.join(dir, 'repo-main');
    const repoB = path.join(dir, 'repo-file-target');
    const nestedFileB = path.join(repoB, 'packages', 'app', 'src', 'index.ts');
    const isolatedRoot = path.join(dir, 'isolated-deep');
    const deepFile = path.join(
      isolatedRoot,
      'l1',
      'l2',
      'l3',
      'l4',
      'l5',
      'l6',
      'l7',
      'l8',
      'l9',
      'entry.txt',
    );

    await fs.mkdir(path.join(repoA, '.claude'), { recursive: true });
    await fs.mkdir(path.join(repoA, '.agents'), { recursive: true });
    await fs.writeFile(path.join(repoA, 'CODEX.md'), '# codex\n', 'utf8');

    await fs.mkdir(path.dirname(nestedFileB), { recursive: true });
    await fs.mkdir(path.join(repoB, '.git'), { recursive: true });
    await fs.writeFile(
      path.join(repoB, 'package.json'),
      JSON.stringify({ name: 'file-resolved-app' }),
      'utf8',
    );
    await fs.writeFile(nestedFileB, 'export const ok = true;\n', 'utf8');

    await fs.mkdir(path.dirname(deepFile), { recursive: true });
    await fs.writeFile(deepFile, 'plain file\n', 'utf8');

    const dbA = path.join(repoA, '.bureauhaus', 'bureauhaus.db');
    const storeA = new SqliteStore(dbA, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const actor = { actor_type: 'user', actor_id: 'operator' } as const;
    await storeA.upsertBoardMeta({ id: 'default', name: 'Main Repo' }, actor);
    await storeA.createCard({ id: 'c1', title: 'Backlog Card', column: 'backlog' }, actor);
    await storeA.createCard({ id: 'c2', title: 'Done Card', column: 'done' }, actor);
    await storeA.upsertAgent(
      {
        id: 'core-engineer',
        display_name: 'Core Engineer',
        department_id: 'core',
        avatar_seed: 'core-engineer',
        status: 'working',
      },
      actor,
    );
    const activeDec = await storeA.proposeDecision(
      {
        id: 'dec_global_test',
        title: 'Always run tests',
        rationale: 'Verify before shipping.',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'run-tests',
        rule_value: 'true',
      },
      actor,
    );
    await storeA.updateDecision(
      {
        id: activeDec.decision.id,
        expected_version: activeDec.decision.version,
        status: 'active',
      },
      actor,
    );
    await storeA.proposeDecision(
      {
        id: 'dec_pending_test',
        title: 'Pending rule',
        rationale: 'Waiting approval.',
        scope: 'global',
        rule_kind: 'allow',
        rule_key: 'pending-key',
        rule_value: 'yes',
      },
      actor,
    );

    const token = 'details-route-token';
    const srv = createBureauhausServer({
      store: storeA,
      artifactsDir: path.join(repoA, '.bureauhaus', 'artifacts'),
      bearerToken: token,
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'repo-main',
      defaultProjectName: 'Main Repo',
      defaultRepoPath: repoA,
      defaultDbPath: dbA,
    });

    try {
      // 1. Registering via a file inside repoB resolves upward to repoB
      const addFromFile = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { repo_path: nestedFileB },
      );
      expect(addFromFile.status).toBe(201);
      const addedFileProject = (addFromFile.json as { project: { id: string; name: string; repo_path: string } }).project;
      expect(addedFileProject.repo_path).toBe(path.resolve(repoB));
      expect(addedFileProject.name).toBe('file-resolved-app');

      // 2. Registering via a deep file without markers falls back to path.dirname(file)
      const addFallback = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { repo_path: deepFile },
      );
      expect(addFallback.status).toBe(201);
      const fallbackProject = (addFallback.json as { project: { repo_path: string } }).project;
      expect(fallbackProject.repo_path).toBe(path.resolve(path.dirname(deepFile)));

      // 3. GET /api/projects/:id/details returns counts, sizes, and detected dot-folders/files
      const detailsRes = await dispatchInProcessHttp(
        srv.server,
        'GET',
        '/api/projects/repo-main/details',
      );
      expect(detailsRes.status).toBe(200);
      const details = detailsRes.json as {
        project: { id: string; name: string };
        is_active: boolean;
        is_open: boolean;
        repo_exists: boolean;
        db_exists: boolean;
        db_size_bytes: number | null;
        card_counts: Record<string, number> | null;
        active_agent_count: number;
        pending_decision_count: number;
        detected_dot_folders: string[];
        detected_agent_files: string[];
      };
      expect(details.project.id).toBe('repo-main');
      expect(details.is_active).toBe(true);
      expect(details.is_open).toBe(true);
      expect(details.repo_exists).toBe(true);
      expect(details.db_exists).toBe(true);
      expect(typeof details.db_size_bytes).toBe('number');
      expect((details.db_size_bytes ?? 0) > 0).toBe(true);
      expect(details.card_counts?.backlog).toBe(1);
      expect(details.card_counts?.done).toBe(1);
      expect(details.active_agent_count).toBe(1);
      expect(details.pending_decision_count).toBe(1);
      expect(details.detected_dot_folders).toEqual(['.claude', '.agents']);
      expect(details.detected_agent_files).toEqual(['CODEX.md']);

      // 4. PATCH /api/projects/:id enforces bearer auth, validation, and renames registry + boardMeta
      const unauthRename = await dispatchInProcessHttp(
        srv.server,
        'PATCH',
        '/api/projects/repo-main',
        { 'content-type': 'application/json' },
        { name: 'Unauthorized Name' },
      );
      expect(unauthRename.status).toBe(401);

      const blankRename = await dispatchInProcessHttp(
        srv.server,
        'PATCH',
        '/api/projects/repo-main',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { name: '   ' },
      );
      expect(blankRename.status).toBe(400);

      const renameRes = await dispatchInProcessHttp(
        srv.server,
        'PATCH',
        '/api/projects/repo-main',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { name: 'Renamed Main Repo' },
      );
      expect(renameRes.status).toBe(200);
      expect((renameRes.json as { project: { name: string } }).project.name).toBe(
        'Renamed Main Repo',
      );
      expect((await storeA.getBoardMeta())?.name).toBe('Renamed Main Repo');

      // 5. POST /api/projects/:id/sync-instructions requires auth and writes instruction files
      const unauthSync = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects/repo-main/sync-instructions',
      );
      expect(unauthSync.status).toBe(401);

      const syncRes = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects/repo-main/sync-instructions',
        { authorization: `Bearer ${token}` },
      );
      expect(syncRes.status).toBe(200);
      const syncBody = syncRes.json as {
        project_id: string;
        repo_path: string;
        updated_files: string[];
        bytes_by_file: Record<string, number>;
      };
      expect(syncBody.project_id).toBe('repo-main');
      expect(syncBody.updated_files).toEqual([
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        'CODEX.md',
        '.claude/CLAUDE.md',
        '.agents/AGENTS.md',
      ]);
      expect(syncBody.bytes_by_file['AGENTS.md']).toBeGreaterThan(0);

      const agentsMd = await fs.readFile(path.join(repoA, 'AGENTS.md'), 'utf8');
      expect(agentsMd).toContain('Always run tests');

      // Second sync is idempotent (updated_files is empty)
      const secondSync = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects/repo-main/sync-instructions',
        { authorization: `Bearer ${token}` },
      );
      expect(secondSync.status).toBe(200);
      expect((secondSync.json as { updated_files: string[] }).updated_files).toEqual([]);

      // Details now reports newly generated root + dot-folder instruction files
      const afterSyncDetails = await dispatchInProcessHttp(
        srv.server,
        'GET',
        '/api/projects/repo-main/details',
      );
      expect(afterSyncDetails.status).toBe(200);
      expect(
        (afterSyncDetails.json as { detected_agent_files: string[] }).detected_agent_files,
      ).toEqual([
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        'CODEX.md',
        '.claude/CLAUDE.md',
        '.agents/AGENTS.md',
      ]);

      // 6. getProjectDetails is non-destructive when a registered project's DB file does not exist
      const uninitRepo = path.join(dir, 'uninit-repo');
      await fs.mkdir(uninitRepo, { recursive: true });
      const registeredUninit = await registerProject(
        { repoPath: uninitRepo, name: 'Uninit Repo', activate: false },
        registryPath,
      );
      const uninitDetailsRes = await dispatchInProcessHttp(
        srv.server,
        'GET',
        `/api/projects/${encodeURIComponent(registeredUninit.project.id)}/details`,
      );
      expect(uninitDetailsRes.status).toBe(200);
      const uninitDetails = uninitDetailsRes.json as {
        db_exists: boolean;
        db_size_bytes: number | null;
        card_counts: unknown;
        is_open: boolean;
      };
      expect(uninitDetails.db_exists).toBe(false);
      expect(uninitDetails.db_size_bytes).toBeNull();
      expect(uninitDetails.card_counts).toBeNull();
      expect(uninitDetails.is_open).toBe(false);
      await expect(fs.stat(registeredUninit.project.db_path)).rejects.toThrow();
    } finally {
      await srv.stop();
      await storeA.close();
    }
  });

  it('auto-syncs detected dot-folders on addProject and syncs repo instruction files on POST /api/decisions/:id/(approve|retire)', async () => {
    const dir = await makeTempDir('bureauhaus-pm-autosync-');
    const registryPath = path.join(dir, 'projects.json');
    const repoMain = path.join(dir, 'repo-main');
    const repoWithClaude = path.join(dir, 'repo-with-claude');
    const repoClean = path.join(dir, 'repo-clean');

    await fs.mkdir(path.join(repoMain, '.claude'), { recursive: true });
    await fs.mkdir(path.join(repoWithClaude, '.claude'), { recursive: true });
    await fs.writeFile(
      path.join(repoWithClaude, '.claude', 'CLAUDE.md'),
      '# Local Claude Notes\nKeep existing section.\n',
      'utf8',
    );
    await fs.mkdir(repoClean, { recursive: true });

    const dbMain = path.join(repoMain, '.bureauhaus', 'bureauhaus.db');
    const storeMain = new SqliteStore(dbMain, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    const actor = { actor_type: 'user', actor_id: 'operator' } as const;
    await storeMain.upsertBoardMeta({ id: 'default', name: 'Main' }, actor);

    const proposed = await storeMain.proposeDecision(
      {
        id: 'dec_autosync_1',
        title: 'Enforce strict typecheck before merge',
        rationale: 'Keep all workspace packages green.',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'strict-typecheck',
        rule_value: 'true',
      },
      actor,
    );

    const token = 'autosync-token';
    const srv = createBureauhausServer({
      store: storeMain,
      artifactsDir: path.join(repoMain, '.bureauhaus', 'artifacts'),
      bearerToken: token,
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'repo-main',
      defaultProjectName: 'Main',
      defaultRepoPath: repoMain,
      defaultDbPath: dbMain,
    });

    try {
      // 1. Registering a repo with .claude/ auto-syncs instruction files best-effort
      const addClaudeRes = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { repo_path: repoWithClaude, activate: false },
      );
      expect(addClaudeRes.status).toBe(201);
      const addClaudeBody = addClaudeRes.json as {
        project: { id: string };
        synced_instruction_files?: string[];
      };
      expect(addClaudeBody.synced_instruction_files).toEqual([
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        '.claude/CLAUDE.md',
      ]);
      const claudeShim = await fs.readFile(
        path.join(repoWithClaude, '.claude', 'CLAUDE.md'),
        'utf8',
      );
      expect(claudeShim).toContain('Keep existing section.');
      expect(claudeShim).toContain('<!-- bureauhaus:begin -->');

      // 2. Registering a repo with no dot-folders or root instruction files skips auto-sync
      const addCleanRes = await dispatchInProcessHttp(
        srv.server,
        'POST',
        '/api/projects',
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { repo_path: repoClean, activate: false },
      );
      expect(addCleanRes.status).toBe(201);
      expect(
        (addCleanRes.json as { synced_instruction_files?: string[] })
          .synced_instruction_files,
      ).toBeUndefined();

      // 3. Approving a decision syncs ctx.repoPath instruction files and returns synced_instruction_files
      const approveRes = await dispatchInProcessHttp(
        srv.server,
        'POST',
        `/api/decisions/${encodeURIComponent(proposed.decision.id)}/approve`,
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { expected_version: proposed.decision.version },
      );
      expect(approveRes.status).toBe(200);
      const approveBody = approveRes.json as {
        decision: { status: string; version: number };
        synced_instruction_files?: string[];
      };
      expect(approveBody.decision.status).toBe('active');
      expect(approveBody.synced_instruction_files).toEqual([
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        '.claude/CLAUDE.md',
      ]);
      const mainAgents = await fs.readFile(path.join(repoMain, 'AGENTS.md'), 'utf8');
      expect(mainAgents).toContain('Enforce strict typecheck before merge');
      const mainClaude = await fs.readFile(
        path.join(repoMain, '.claude', 'CLAUDE.md'),
        'utf8',
      );
      expect(mainClaude).toContain('Enforce strict typecheck before merge');

      // 4. Retiring the decision re-syncs instruction files to remove the retired rule
      const retireRes = await dispatchInProcessHttp(
        srv.server,
        'POST',
        `/api/decisions/${encodeURIComponent(proposed.decision.id)}/retire`,
        {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        { expected_version: approveBody.decision.version },
      );
      expect(retireRes.status).toBe(200);
      const retireBody = retireRes.json as {
        decision: { status: string };
        synced_instruction_files?: string[];
      };
      expect(retireBody.decision.status).toBe('retired');
      expect(retireBody.synced_instruction_files).toEqual([
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        '.claude/CLAUDE.md',
      ]);
      const retiredMainAgents = await fs.readFile(
        path.join(repoMain, 'AGENTS.md'),
        'utf8',
      );
      expect(retiredMainAgents).not.toContain('Enforce strict typecheck before merge');
    } finally {
      await srv.stop();
      await storeMain.close();
    }
  });

  it('discovers workspace repos at shallow depth <= 2, skipping node_modules and hidden dirs, and reads BUREAUHAUS_WORKSPACES_ROOTS', async () => {
    const baseDir = await makeTempDir('bureauhaus-discover-');
    const wsRoot1 = path.join(baseDir, 'ws1');
    const wsRoot2 = path.join(baseDir, 'ws2');
    const registryPath = path.join(baseDir, 'projects.json');

    // Depth 1 git dir with package.json and existing .bureauhaus/bureauhaus.db
    const repoAlpha = path.join(wsRoot1, 'alpha');
    await fs.mkdir(path.join(repoAlpha, '.git'), { recursive: true });
    await fs.mkdir(path.join(repoAlpha, '.bureauhaus'), { recursive: true });
    await fs.writeFile(
      path.join(repoAlpha, 'package.json'),
      JSON.stringify({ name: '@acme/alpha-service' }),
      'utf8',
    );
    await fs.writeFile(path.join(repoAlpha, '.bureauhaus', 'bureauhaus.db'), '', 'utf8');

    // Depth 2 worktree (.git file)
    const repoBeta = path.join(wsRoot1, 'org', 'beta-wt');
    await fs.mkdir(repoBeta, { recursive: true });
    await fs.writeFile(path.join(repoBeta, '.git'), 'gitdir: /somewhere/.git/worktrees/beta\n', 'utf8');

    // Skipped: node_modules, hidden dir, and depth 3
    await fs.mkdir(path.join(wsRoot1, 'node_modules', 'pkg-repo', '.git'), {
      recursive: true,
    });
    await fs.mkdir(path.join(wsRoot1, '.hidden-dir', 'secret-repo', '.git'), {
      recursive: true,
    });
    await fs.mkdir(path.join(wsRoot1, 'a', 'b', 'too-deep', '.git'), {
      recursive: true,
    });

    // Second root with one registered repo
    const repoGamma = path.join(wsRoot2, 'gamma');
    await fs.mkdir(path.join(repoGamma, '.git'), { recursive: true });

    const { registry } = await registerProject(
      { repoPath: repoGamma, name: 'Gamma Custom', activate: true },
      registryPath,
    );

    const prevEnv = process.env.BUREAUHAUS_WORKSPACES_ROOTS;
    process.env.BUREAUHAUS_WORKSPACES_ROOTS = `${wsRoot1}${path.delimiter}${wsRoot2},${path.join(baseDir, 'missing-root')}`;
    try {
      const discovered = await discoverWorkspaceProjects(undefined, registry);
      expect(discovered.roots).toEqual([path.resolve(wsRoot1), path.resolve(wsRoot2)]);
      expect(discovered.candidates).toEqual([
        {
          repo_path: path.resolve(repoAlpha),
          name: 'alpha-service',
          already_registered: false,
          existing_project_id: null,
          has_bureauhaus_db: true,
        },
        {
          repo_path: path.resolve(repoBeta),
          name: 'beta-wt',
          already_registered: false,
          existing_project_id: null,
          has_bureauhaus_db: false,
        },
        {
          repo_path: path.resolve(repoGamma),
          name: 'Gamma Custom',
          already_registered: true,
          existing_project_id: 'gamma',
          has_bureauhaus_db: false,
        },
      ]);

      const empty = await discoverWorkspaceProjects([path.join(baseDir, 'nope')], registry);
      expect(empty).toEqual({ roots: [], candidates: [] });
    } finally {
      if (prevEnv === undefined) {
        delete process.env.BUREAUHAUS_WORKSPACES_ROOTS;
      } else {
        process.env.BUREAUHAUS_WORKSPACES_ROOTS = prevEnv;
      }
    }
  });

  it('translates host repo_path via pathMappings inside ProjectStoreManager.addProject', async () => {
    const dir = await makeTempDir('bureauhaus-pm-map-');
    const registryPath = path.join(dir, 'projects.json');
    const mainRepo = path.join(dir, 'main-repo');
    const containerWorkspaces = path.join(dir, 'workspaces');
    const containerTargetRepo = path.join(containerWorkspaces, 'mapped-project');
    await fs.mkdir(mainRepo, { recursive: true });
    await fs.mkdir(path.join(containerTargetRepo, '.git'), { recursive: true });

    const dbMain = path.join(mainRepo, '.bureauhaus', 'bureauhaus.db');
    const storeMain = new SqliteStore(dbMain, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });

    const manager = new ProjectStoreManager({
      store: storeMain,
      artifactsDir: path.join(mainRepo, '.bureauhaus', 'artifacts'),
      maxArtifactBytes: 1024 * 1024,
      defaultActor: { actor_type: 'user', actor_id: 'operator' },
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'main-repo',
      defaultProjectName: 'Main Repo',
      defaultRepoPath: mainRepo,
      defaultDbPath: dbMain,
      pathMappings: [
        {
          hostPrefix: 'C:\\HostProjects',
          containerPrefix: containerWorkspaces,
        },
      ],
    });

    try {
      const added = await manager.addProject({
        repo_path: 'c:\\HostProjects\\mapped-project',
        activate: false,
      });

      expect(added.project.repo_path).toBe(path.resolve(containerTargetRepo));
      expect(added.project.id).toBe('mapped-project');
    } finally {
      await manager.close();
      await storeMain.close();
    }
  });

  it('propagates BUREAUHAUS_MIRRORS_DIR, BUREAUHAUS_GITHUB_TOKEN, and BUREAUHAUS_ATTESTATION_SECRET into opened child project stores', async () => {
    const dir = await makeTempDir('bureauhaus-pm-remote-env-');
    const registryPath = path.join(dir, 'projects.json');
    const mainRepo = path.join(dir, 'main-repo');
    const childRepo = path.join(dir, 'child-repo');
    const mirrorsDir = path.join(dir, 'mirrors');
    await fs.mkdir(mainRepo, { recursive: true });
    await fs.mkdir(childRepo, { recursive: true });

    const prevMirrors = process.env.BUREAUHAUS_MIRRORS_DIR;
    const prevGithubToken = process.env.BUREAUHAUS_GITHUB_TOKEN;
    const prevAttestation = process.env.BUREAUHAUS_ATTESTATION_SECRET;
    process.env.BUREAUHAUS_MIRRORS_DIR = mirrorsDir;
    process.env.BUREAUHAUS_GITHUB_TOKEN = 'ghp_pm_env_secret_123';
    process.env.BUREAUHAUS_ATTESTATION_SECRET = 'pm-env-attestation-secret';

    const dbMain = path.join(mainRepo, '.bureauhaus', 'bureauhaus.db');
    const storeMain = new SqliteStore(dbMain, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });

    const manager = new ProjectStoreManager({
      store: storeMain,
      artifactsDir: path.join(mainRepo, '.bureauhaus', 'artifacts'),
      maxArtifactBytes: 1024 * 1024,
      defaultActor: { actor_type: 'user', actor_id: 'operator' },
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'main-repo',
      defaultProjectName: 'Main Repo',
      defaultRepoPath: mainRepo,
      defaultDbPath: dbMain,
    });

    try {
      const added = await manager.addProject({
        repo_path: childRepo,
        activate: true,
      });

      // Clear env after ProjectStoreManager construction to verify options were captured into child store verifier
      delete process.env.BUREAUHAUS_MIRRORS_DIR;
      delete process.env.BUREAUHAUS_GITHUB_TOKEN;
      delete process.env.BUREAUHAUS_ATTESTATION_SECRET;

      const childCtx = manager.listContexts().find((ctx) => ctx.id === added.project.id);
      expect(childCtx).toBeDefined();

      const sha = '0123456789abcdef0123456789abcdef01234567';
      await childCtx!.store.createCard(
        { id: 'c_pm_att', title: 'Attested card', column: 'ready' },
        { actor_type: 'user', actor_id: 'operator' },
      );
      const claim = await childCtx!.store.claimCard(
        { card_id: 'c_pm_att', agent_id: 'a1', session_id: 's1' },
        { actor_type: 'agent', actor_id: 'a1', session_id: 's1' },
      );

      const { signClientAttestation } = await import('@bureauhaus/core');
      const attestation = signClientAttestation(
        {
          mode: 'client_attested',
          branch: 'feat/pm-env',
          commit_shas: [sha],
          diffstat: '1 file changed',
          verified_at: new Date().toISOString(),
          nonce: 'pm-env-nonce-1',
        },
        'pm-env-attestation-secret',
      );

      const completed = await childCtx!.store.completeCard(
        {
          card_id: 'c_pm_att',
          agent_id: 'a1',
          session_id: 's1',
          lease_token: claim.lease_token,
          receipt: {
            branch: 'feat/pm-env',
            commit_shas: [sha],
            diffstat: '1 file changed',
            test_command: 'npm run test:run',
            test_exit_code: 0,
            attestation,
          },
        },
        { actor_type: 'agent', actor_id: 'a1', session_id: 's1' },
      );

      expect(completed.receipt.verification_mode).toBe('client_attested');
    } finally {
      if (prevMirrors === undefined) {
        delete process.env.BUREAUHAUS_MIRRORS_DIR;
      } else {
        process.env.BUREAUHAUS_MIRRORS_DIR = prevMirrors;
      }
      if (prevGithubToken === undefined) {
        delete process.env.BUREAUHAUS_GITHUB_TOKEN;
      } else {
        process.env.BUREAUHAUS_GITHUB_TOKEN = prevGithubToken;
      }
      if (prevAttestation === undefined) {
        delete process.env.BUREAUHAUS_ATTESTATION_SECRET;
      } else {
        process.env.BUREAUHAUS_ATTESTATION_SECRET = prevAttestation;
      }
      await manager.close();
      await storeMain.close();
    }
  });

  it('periodically sweeps expired leases across open project contexts and broadcasts card.lease_expired over SSE', async () => {
    const dir = await makeTempDir('bureauhaus-pm-sweeper-');
    const store = new SqliteStore(':memory:');
    const srv = createBureauhausServer({
      store,
      artifactsDir: path.join(dir, 'artifacts'),
      host: '127.0.0.1',
      port: 0,
      keepaliveIntervalMs: 50,
      walPollIntervalMs: 0,
      leaseSweepIntervalMs: 25,
    });

    const abort = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      const addr = await srv.start();
      const userActor = { actor_type: 'user' as const, actor_id: 'operator' };
      const agentActor = {
        actor_type: 'agent' as const,
        actor_id: 'worker-sweeper',
        session_id: 'sess_sweep',
      };

      await store.createCard(
        { id: 'c_sweep_1', title: 'Expired lease card', column: 'ready' },
        userActor,
      );
      const claim = await store.claimCard(
        {
          card_id: 'c_sweep_1',
          agent_id: 'worker-sweeper',
          session_id: 'sess_sweep',
          lease_ttl_seconds: 1,
        },
        agentActor,
      );

      const sseRes = await fetch(
        `${addr.url}/api/events?since_seq=${String(claim.event_seq)}`,
        { signal: abort.signal },
      );
      expect(sseRes.status).toBe(200);
      reader = sseRes.body!.getReader();

      // Force lease expiration in the past so the next periodic sweeper tick picks it up
      const db = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
      db.prepare('UPDATE leases SET lease_expires_at = ? WHERE id = ?').run(
        '2020-01-01T00:00:00.000Z',
        claim.lease_id,
      );

      const decoder = new TextDecoder();
      let sseBuf = '';
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !sseBuf.includes('event: card.lease_expired')) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        sseBuf += decoder.decode(value, { stream: true });
      }

      expect(sseBuf).toContain('event: card.lease_expired');
      expect(sseBuf).toContain('"entity_id":"c_sweep_1"');

      const cardAfter = await store.getCard('c_sweep_1');
      expect(cardAfter?.column).toBe('ready');
      expect(cardAfter?.reclaim_count).toBe(1);
    } finally {
      abort.abort();
      await reader?.cancel().catch(() => undefined);
      await srv.stop();
      await store.close();
    }
  });

  it('does not run background lease sweeping when leaseSweepIntervalMs <= 0', async () => {
    const dir = await makeTempDir('bureauhaus-pm-sweeper-off-');
    const store = new SqliteStore(':memory:');
    const manager = new ProjectStoreManager({
      store,
      artifactsDir: path.join(dir, 'artifacts'),
      maxArtifactBytes: 1024 * 1024,
      defaultActor: { actor_type: 'user', actor_id: 'operator' },
      walPollIntervalMs: 0,
      leaseSweepIntervalMs: 0,
    });

    try {
      await store.createCard(
        { id: 'c_sweep_off', title: 'Disabled sweeper card', column: 'ready' },
        { actor_type: 'user', actor_id: 'operator' },
      );
      const claim = await store.claimCard(
        { card_id: 'c_sweep_off', agent_id: 'worker-off', session_id: 'sess_off' },
        { actor_type: 'agent', actor_id: 'worker-off', session_id: 'sess_off' },
      );

      const db = (store as unknown as { db: { prepare: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
      db.prepare('UPDATE leases SET lease_expires_at = ? WHERE id = ?').run(
        '2020-01-01T00:00:00.000Z',
        claim.lease_id,
      );

      await new Promise((resolve) => setTimeout(resolve, 80));
      const cardStillInProgress = await store.getCard('c_sweep_off');
      expect(cardStillInProgress?.column).toBe('in_progress');
    } finally {
      await manager.close();
      await store.close();
    }
  });
});
