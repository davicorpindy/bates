import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
  errors,
  loadProjectsRegistry,
  registerProject,
  setActiveProject,
  unregisterProject,
  type ActorContext,
  type ProjectEntry,
  type ProjectsRegistry,
  type Store,
} from '@bureauhaus/core';
import { DefaultPolicyEvaluator, DecisionLifecycleService } from '@bureauhaus/policy';
import { ArtifactStorage } from './artifacts.js';
import { SseHub } from './sse.js';

export type McpHttpHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void>;

export type ProjectMcpHandlerFactory = (
  store: Store,
  sseHub: SseHub,
) => McpHttpHandler;

export interface ProjectContext {
  readonly id: string;
  readonly name: string;
  readonly repoPath: string;
  readonly dbPath: string;
  readonly artifactsDir: string;
  readonly store: Store;
  readonly artifacts: ArtifactStorage;
  readonly sseHub: SseHub;
  readonly decisionLifecycle: DecisionLifecycleService;
  readonly ownsStore: boolean;
  getMcpHandler(): McpHttpHandler | undefined;
}

export interface ProjectSummary extends ProjectEntry {
  is_open: boolean;
  is_active: boolean;
}

export interface ProjectsListResult {
  active_project_id: string | null;
  projects: ProjectSummary[];
}

export interface AddProjectInput {
  repo_path: string;
  name?: string | undefined;
  db_path?: string | undefined;
  artifacts_dir?: string | undefined;
  auto_init?: boolean | undefined;
  activate?: boolean | undefined;
}

export interface AddProjectResult {
  project: ProjectEntry;
  registry: ProjectsRegistry;
}

export interface SwitchProjectResult {
  active_project_id: string;
  project: ProjectEntry;
}

export interface ProjectStoreManagerOptions {
  store: Store;
  artifactsDir: string;
  maxArtifactBytes: number;
  keepaliveIntervalMs?: number | undefined;
  serverVersion?: string | undefined;
  defaultActor: ActorContext;
  enableProjectRegistry?: boolean | undefined;
  projectsRegistryPath?: string | undefined;
  defaultProjectId?: string | undefined;
  defaultProjectName?: string | undefined;
  defaultRepoPath?: string | undefined;
  defaultDbPath?: string | undefined;
  mcpHandler?: McpHttpHandler | undefined;
  mcpHandlerFactory?: ProjectMcpHandlerFactory | undefined;
}

function normalizeOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function openSqliteProjectStore(dbPath: string): SqliteStore {
  return new SqliteStore(dbPath, {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
    policy_evaluator: new DefaultPolicyEvaluator(),
  });
}

function extractHeaderProjectId(req: IncomingMessage): string | undefined {
  const raw = req.headers['x-bureauhaus-project'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return normalizeOptional(first);
}

/**
 * Manages the active/default project store plus lazily opened child project
 * SQLite stores, artifact directories, and SSE hubs backed by `projects.json`.
 */
export class ProjectStoreManager {
  readonly useRegistry: boolean;
  readonly projectsRegistryPath: string | undefined;
  private readonly maxArtifactBytes: number;
  private readonly keepaliveIntervalMs: number | undefined;
  private readonly serverVersion: string | undefined;
  private readonly defaultActor: ActorContext;
  private readonly hasExplicitDefaultRepo: boolean;
  private readonly defaultContext: ProjectContext;
  private readonly defaultCreatedAt: string;
  private readonly openedContexts = new Map<string, ProjectContext>();
  private readonly mcpHandlerFactory: ProjectMcpHandlerFactory | undefined;
  private defaultSeeded = false;

  constructor(options: ProjectStoreManagerOptions) {
    this.useRegistry =
      options.enableProjectRegistry !== false &&
      (options.enableProjectRegistry === true ||
        options.projectsRegistryPath !== undefined);
    this.projectsRegistryPath = normalizeOptional(options.projectsRegistryPath);
    this.maxArtifactBytes = options.maxArtifactBytes;
    this.keepaliveIntervalMs = options.keepaliveIntervalMs;
    this.serverVersion = options.serverVersion;
    this.defaultActor = options.defaultActor;
    this.mcpHandlerFactory = options.mcpHandlerFactory;

    const explicitRepoPath = normalizeOptional(options.defaultRepoPath);
    this.hasExplicitDefaultRepo = explicitRepoPath !== undefined;

    const defaultId = normalizeOptional(options.defaultProjectId) ?? 'default';
    const defaultName = normalizeOptional(options.defaultProjectName) ?? 'Default Project';
    const defaultRepoPath =
      explicitRepoPath !== undefined ? path.resolve(explicitRepoPath) : '';
    const explicitDbPath = normalizeOptional(options.defaultDbPath);
    const defaultDbPath =
      explicitDbPath !== undefined
        ? path.resolve(explicitDbPath)
        : defaultRepoPath.length > 0
          ? path.join(defaultRepoPath, '.bureauhaus', 'bureauhaus.db')
          : '';
    const defaultArtifactsDir = path.resolve(options.artifactsDir);

    const sseHub = new SseHub({
      store: options.store,
      keepaliveIntervalMs: options.keepaliveIntervalMs,
      serverVersion: this.serverVersion,
    });
    const artifacts = new ArtifactStorage(defaultArtifactsDir, {
      maxBytes: options.maxArtifactBytes,
    });
    const decisionLifecycle = new DecisionLifecycleService(options.store);

    let cachedMcpHandler: McpHttpHandler | undefined = options.mcpHandler;
    const getMcpHandler = (): McpHttpHandler | undefined => {
      if (cachedMcpHandler === undefined && this.mcpHandlerFactory !== undefined) {
        cachedMcpHandler = this.mcpHandlerFactory(options.store, sseHub);
      }
      return cachedMcpHandler;
    };

    this.defaultCreatedAt = new Date().toISOString();
    this.defaultContext = {
      id: defaultId,
      name: defaultName,
      repoPath: defaultRepoPath,
      dbPath: defaultDbPath,
      artifactsDir: defaultArtifactsDir,
      store: options.store,
      artifacts,
      sseHub,
      decisionLifecycle,
      ownsStore: false,
      getMcpHandler,
    };
    this.openedContexts.set(defaultId, this.defaultContext);
  }

  getDefaultContext(): ProjectContext {
    return this.defaultContext;
  }

  private matchesDefaultEntry(entry: ProjectEntry): boolean {
    if (entry.id === this.defaultContext.id) {
      return true;
    }
    if (
      this.defaultContext.repoPath.length > 0 &&
      path.resolve(entry.repo_path) === this.defaultContext.repoPath
    ) {
      return true;
    }
    if (
      this.defaultContext.dbPath.length > 0 &&
      path.resolve(entry.db_path) === this.defaultContext.dbPath
    ) {
      return true;
    }
    return false;
  }

  private async loadSyncedRegistry(): Promise<ProjectsRegistry> {
    let registry = await loadProjectsRegistry(this.projectsRegistryPath);
    if (!this.defaultSeeded) {
      this.defaultSeeded = true;
      if (
        this.hasExplicitDefaultRepo &&
        !registry.projects.some((entry) => this.matchesDefaultEntry(entry))
      ) {
        const seeded = await registerProject(
          {
            repoPath: this.defaultContext.repoPath,
            name: this.defaultContext.name,
            dbPath: this.defaultContext.dbPath || undefined,
            artifactsDir: this.defaultContext.artifactsDir,
            activate: registry.active_project_id === null,
          },
          this.projectsRegistryPath,
        );
        registry = seeded.registry;
        if (!this.openedContexts.has(seeded.project.id)) {
          this.openedContexts.set(seeded.project.id, this.defaultContext);
        }
      }
    }
    return registry;
  }

  private async createChildContext(entry: ProjectEntry): Promise<ProjectContext> {
    await fs.mkdir(entry.artifacts_dir, { recursive: true });
    const store = openSqliteProjectStore(entry.db_path);
    const artifacts = new ArtifactStorage(entry.artifacts_dir, {
      maxBytes: this.maxArtifactBytes,
    });
    const sseHub = new SseHub({
      store,
      keepaliveIntervalMs: this.keepaliveIntervalMs,
      serverVersion: this.serverVersion,
    });
    const decisionLifecycle = new DecisionLifecycleService(store);

    let cachedMcpHandler: McpHttpHandler | undefined;
    const getMcpHandler = (): McpHttpHandler | undefined => {
      if (cachedMcpHandler === undefined && this.mcpHandlerFactory !== undefined) {
        cachedMcpHandler = this.mcpHandlerFactory(store, sseHub);
      }
      return cachedMcpHandler;
    };

    return {
      id: entry.id,
      name: entry.name,
      repoPath: path.resolve(entry.repo_path),
      dbPath: path.resolve(entry.db_path),
      artifactsDir: path.resolve(entry.artifacts_dir),
      store,
      artifacts,
      sseHub,
      decisionLifecycle,
      ownsStore: true,
      getMcpHandler,
    };
  }

  private async getOrOpenContext(entry: ProjectEntry): Promise<ProjectContext> {
    const existing = this.openedContexts.get(entry.id);
    if (existing !== undefined) {
      return existing;
    }

    if (this.matchesDefaultEntry(entry)) {
      this.openedContexts.set(entry.id, this.defaultContext);
      return this.defaultContext;
    }

    const child = await this.createChildContext(entry);
    this.openedContexts.set(entry.id, child);
    return child;
  }

  private defaultProjectEntry(): ProjectEntry {
    return {
      id: this.defaultContext.id,
      name: this.defaultContext.name,
      repo_path: this.defaultContext.repoPath,
      db_path: this.defaultContext.dbPath,
      artifacts_dir: this.defaultContext.artifactsDir,
      created_at: this.defaultCreatedAt,
      last_opened_at: this.defaultCreatedAt,
    };
  }

  async resolveProjectContext(
    req: IncomingMessage,
    requestUrl: URL,
  ): Promise<ProjectContext> {
    const queryParam = requestUrl.searchParams.get('project');
    let requestedId: string | undefined;
    if (queryParam !== null) {
      const trimmed = queryParam.trim();
      if (trimmed.length === 0) {
        throw errors.validation('Query parameter "project" must not be empty');
      }
      requestedId = trimmed;
    } else {
      requestedId = extractHeaderProjectId(req);
    }

    if (!this.useRegistry) {
      if (requestedId !== undefined && requestedId !== this.defaultContext.id) {
        throw errors.notFound(`Project "${requestedId}" not found`, {
          project_id: requestedId,
        });
      }
      return this.defaultContext;
    }

    const registry = await this.loadSyncedRegistry();
    const targetId = requestedId ?? registry.active_project_id;
    if (targetId === null) {
      return this.defaultContext;
    }

    const entry = registry.projects.find((item) => item.id === targetId);
    if (!entry) {
      throw errors.notFound(`Project "${targetId}" not found`, {
        project_id: targetId,
      });
    }

    return this.getOrOpenContext(entry);
  }

  async listProjects(): Promise<ProjectsListResult> {
    if (!this.useRegistry) {
      const entry = this.defaultProjectEntry();
      return {
        active_project_id: entry.id,
        projects: [
          {
            ...entry,
            is_open: true,
            is_active: true,
          },
        ],
      };
    }

    const registry = await this.loadSyncedRegistry();
    return {
      active_project_id: registry.active_project_id,
      projects: registry.projects.map((entry) => ({
        ...entry,
        is_open:
          this.openedContexts.has(entry.id) || this.matchesDefaultEntry(entry),
        is_active: entry.id === registry.active_project_id,
      })),
    };
  }

  async addProject(input: AddProjectInput): Promise<AddProjectResult> {
    if (!this.useRegistry) {
      throw errors.validation(
        'Multi-project registry is disabled on this server instance',
      );
    }

    await this.loadSyncedRegistry();

    const resolvedRepoPath = path.resolve(input.repo_path.trim());
    let repoStat: fsSync.Stats;
    try {
      repoStat = await fs.stat(resolvedRepoPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw errors.validation(
          `Repository path does not exist: "${resolvedRepoPath}"`,
          { repo_path: resolvedRepoPath },
        );
      }
      throw error;
    }

    if (!repoStat.isDirectory()) {
      throw errors.validation(
        `Repository path is not a directory: "${resolvedRepoPath}"`,
        { repo_path: resolvedRepoPath },
      );
    }

    const dbPath =
      normalizeOptional(input.db_path) !== undefined
        ? path.resolve(input.db_path!.trim())
        : path.join(resolvedRepoPath, '.bureauhaus', 'bureauhaus.db');
    const artifactsDir =
      normalizeOptional(input.artifacts_dir) !== undefined
        ? path.resolve(input.artifacts_dir!.trim())
        : path.join(resolvedRepoPath, '.bureauhaus', 'artifacts');

    const dbExists = fsSync.existsSync(dbPath);
    if (!dbExists && input.auto_init === false) {
      throw errors.validation(
        `Bureauhaus database does not exist at "${dbPath}" and auto_init is false`,
        { db_path: dbPath },
      );
    }

    const projectName =
      normalizeOptional(input.name) ?? (path.basename(resolvedRepoPath) || 'Bureauhaus');

    const matchesDefault =
      (this.defaultContext.repoPath.length > 0 &&
        this.defaultContext.repoPath === resolvedRepoPath) ||
      (this.defaultContext.dbPath.length > 0 &&
        this.defaultContext.dbPath === dbPath);

    if (matchesDefault) {
      const { registry, project } = await registerProject(
        {
          repoPath: resolvedRepoPath,
          name: input.name,
          dbPath,
          artifactsDir,
          activate: input.activate,
        },
        this.projectsRegistryPath,
      );
      this.openedContexts.set(project.id, this.defaultContext);
      return { project, registry };
    }

    await fs.mkdir(artifactsDir, { recursive: true });
    const store = openSqliteProjectStore(dbPath);
    try {
      if (input.auto_init !== false) {
        const meta = await store.getBoardMeta();
        if (meta === null) {
          await store.upsertBoardMeta(
            {
              id: 'default',
              name: projectName,
            },
            this.defaultActor,
          );
        }
      }

      const { registry, project } = await registerProject(
        {
          repoPath: resolvedRepoPath,
          name: input.name,
          dbPath,
          artifactsDir,
          activate: input.activate,
        },
        this.projectsRegistryPath,
      );

      if (!this.openedContexts.has(project.id)) {
        const artifacts = new ArtifactStorage(artifactsDir, {
          maxBytes: this.maxArtifactBytes,
        });
        const sseHub = new SseHub({
          store,
          keepaliveIntervalMs: this.keepaliveIntervalMs,
          serverVersion: this.serverVersion,
        });
        const decisionLifecycle = new DecisionLifecycleService(store);
        let cachedMcpHandler: McpHttpHandler | undefined;

        this.openedContexts.set(project.id, {
          id: project.id,
          name: project.name,
          repoPath: resolvedRepoPath,
          dbPath,
          artifactsDir,
          store,
          artifacts,
          sseHub,
          decisionLifecycle,
          ownsStore: true,
          getMcpHandler: () => {
            if (
              cachedMcpHandler === undefined &&
              this.mcpHandlerFactory !== undefined
            ) {
              cachedMcpHandler = this.mcpHandlerFactory(store, sseHub);
            }
            return cachedMcpHandler;
          },
        });
      } else {
        await store.close();
      }

      return { project, registry };
    } catch (error) {
      await store.close().catch(() => undefined);
      throw error;
    }
  }

  async switchProject(projectId: string): Promise<SwitchProjectResult> {
    const normalizedId = normalizeOptional(projectId);
    if (normalizedId === undefined) {
      throw errors.validation('project_id must be a non-empty string');
    }

    if (!this.useRegistry) {
      if (normalizedId !== this.defaultContext.id) {
        throw errors.notFound(`Project "${normalizedId}" is not registered`, {
          project_id: normalizedId,
        });
      }
      return {
        active_project_id: normalizedId,
        project: this.defaultProjectEntry(),
      };
    }

    await this.loadSyncedRegistry();
    const { registry, project } = await setActiveProject(
      normalizedId,
      this.projectsRegistryPath,
    );
    await this.getOrOpenContext(project);

    return {
      active_project_id: registry.active_project_id ?? project.id,
      project,
    };
  }

  async removeProject(projectId: string): Promise<ProjectsRegistry> {
    if (!this.useRegistry) {
      throw errors.validation(
        'Multi-project registry is disabled on this server instance',
      );
    }

    const normalizedId = normalizeOptional(projectId);
    if (normalizedId === undefined) {
      throw errors.validation('project_id must be a non-empty string');
    }

    const current = await this.loadSyncedRegistry();
    const exists = current.projects.some((entry) => entry.id === normalizedId);
    if (!exists) {
      throw errors.notFound(`Project "${normalizedId}" is not registered`, {
        project_id: normalizedId,
      });
    }

    if (current.projects.length <= 1) {
      throw errors.validation('Cannot remove the only registered project', {
        project_id: normalizedId,
      });
    }

    const nextRegistry = await unregisterProject(
      normalizedId,
      this.projectsRegistryPath,
    );

    const ctx = this.openedContexts.get(normalizedId);
    if (ctx !== undefined) {
      this.openedContexts.delete(normalizedId);
      if (ctx.ownsStore) {
        ctx.sseHub.close();
        await ctx.store.close();
      }
    }

    return nextRegistry;
  }

  async close(): Promise<void> {
    const seenHubs = new Set<SseHub>();
    const storesToClose: Store[] = [];
    const seenStores = new Set<Store>();

    for (const ctx of this.openedContexts.values()) {
      if (!seenHubs.has(ctx.sseHub)) {
        seenHubs.add(ctx.sseHub);
        ctx.sseHub.close();
      }
      if (ctx.ownsStore && !seenStores.has(ctx.store)) {
        seenStores.add(ctx.store);
        storesToClose.push(ctx.store);
      }
    }

    this.openedContexts.clear();
    await Promise.allSettled(storesToClose.map((store) => store.close()));
  }
}
