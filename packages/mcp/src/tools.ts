import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import {
  DefaultDagEngine,
  DepartmentSchema,
  GitReceiptVerifier,
  MCP_TOOL_NAMES,
  MCP_TOOL_SCHEMAS,
  ProjectEntrySchema,
  TaskNoteSchema,
  SqliteStore,
  computeDepartmentCapacities,
  errors,
  inferProjectName,
  isBatesError,
  loadProjectsRegistry,
  readBatesEnv,
  registerProject,
  resolveDefaultBatesStateDir,
  resolveProjectLocalPaths,
  setActiveProject,
  type ActorContext,
  type AgentRole,
  type CommentCardInput,
  type CreateCardInput,
  type CreateTaskOutput,
  type EventRecord,
  type ProjectEntry,
  type ProjectsRegistry,
  type ProposeDecisionRecordInput,
  type Store,
} from '@bates/core';
import {
  DefaultPolicyEvaluator,
  compressInstructionMarkdown,
  resolveInstructionCompressionStyle,
  type InstructionCompressionStyle,
} from '@bates/policy';
import { KANVAS_MCP_TOOL_NAMES, registerKanvasTools } from './kanvas-tools.js';
import { organizeProposals } from './organize.js';

export const PROJECT_MCP_TOOL_NAMES = [
  'list_projects',
  'register_project',
  'select_project',
] as const;

export const BATES_MCP_TOOL_NAMES = [
  ...MCP_TOOL_NAMES,
  ...PROJECT_MCP_TOOL_NAMES,
  ...KANVAS_MCP_TOOL_NAMES,
  'pstack_skill',
] as const;

export type McpProjectIdentity = {
  id: string;
  name: string;
  repo_path: string;
  db_path: string;
};

export interface ResolvedProjectStore {
  store: Store;
  project?: McpProjectIdentity | undefined;
  artifactsDir?: string | undefined;
}

export type ListProjectsToolOutput = {
  active_project_id: string | null;
  session_project: McpProjectIdentity | null;
  projects: Array<
    ProjectEntry & {
      is_active: boolean;
      is_session_bound: boolean;
    }
  >;
};

export interface RegisterProjectToolInput {
  repo_path: string;
  name?: string | undefined;
  db_path?: string | undefined;
  artifacts_dir?: string | undefined;
  activate?: boolean | undefined;
  auto_init?: boolean | undefined;
}

export type RegisterProjectToolOutput = {
  project: ProjectEntry;
  active_project_id: string | null;
  session_project: McpProjectIdentity | null;
  initialized_db: boolean;
};

export interface SelectProjectToolInput {
  project_id?: string | undefined;
  repo_path?: string | undefined;
}

export type SelectProjectToolOutput = {
  active_project_id: string;
  project: ProjectEntry;
  session_project: McpProjectIdentity;
};

export interface BatesMcpProjectRouter {
  resolveStore(projectSelector?: string): Promise<ResolvedProjectStore>;
  listProjects(): Promise<ListProjectsToolOutput>;
  registerProject(input: RegisterProjectToolInput): Promise<RegisterProjectToolOutput>;
  selectProject(input: SelectProjectToolInput): Promise<SelectProjectToolOutput>;
  bindWorkspaceRoots?(
    rootUrisOrPaths: ReadonlyArray<string>,
  ): Promise<McpProjectIdentity | null>;
  getSessionProject?(): McpProjectIdentity | null;
  setReadyGate?(promise: Promise<void>): void;
  close?(): Promise<void>;
}

export type StoreResolverFn = (
  projectSelector?: string,
) => Promise<Store | ResolvedProjectStore> | Store | ResolvedProjectStore;

export interface BatesMcpOptions {
  onEvent?: ((event: EventRecord) => void) | undefined;
  getDetectedHarness?: (() => string) | undefined;
  projectRouter?: BatesMcpProjectRouter | undefined;
  resolveStore?: StoreResolverFn | undefined;
  projectsRegistryPath?: string | undefined;
  workspaceRouting?: boolean | undefined;
  lockProject?: boolean | undefined;
  defaultProject?: McpProjectIdentity | undefined;
  repoPath?: string | undefined;
  artifactsDir?: string | undefined;
  maxArtifactBytes?: number | undefined;
  updateCachePath?: string | undefined;
  compressionStyle?: InstructionCompressionStyle | undefined;
}

interface ActorFields {
  agent_id: string;
  session_id?: string | undefined;
  agent_model?: string | undefined;
  role?: AgentRole | undefined;
  harness?: string | undefined;
  display_name?: string | undefined;
}

interface MutationOutcome<T> {
  output: T;
  event_seq: number;
}

const ROUTER_ACTOR: ActorContext = {
  actor_type: 'agent',
  actor_id: 'bates-mcp',
};

const McpProjectIdentitySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  repo_path: z.string().min(1),
  db_path: z.string().min(1),
});

export type McpUpdateNotice = {
  current_version: string;
  latest_version: string;
  release_url: string | null;
  command: 'b8s update';
  hint: string;
};

const UPDATE_NOTICE_MAX_AGE_MS = 72 * 60 * 60 * 1000;

const McpUpdateNoticeSchema = z.object({
  current_version: z.string().min(1),
  latest_version: z.string().min(1),
  release_url: z.string().min(1).nullable(),
  command: z.literal('b8s update'),
  hint: z.string().min(1),
});

const DepartmentCapacitySchema = DepartmentSchema.extend({
  active_count: z.number().int().min(0),
  at_capacity: z.boolean(),
});

const DepartmentCapacitySummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  wip_limit: z.number().int().min(0),
  active_count: z.number().int().min(0),
  at_capacity: z.boolean(),
});

const BoardSnapshotToolOutputSchema = MCP_TOOL_SCHEMAS.board_snapshot.output.extend({
  departments: z.array(DepartmentCapacitySchema).optional(),
  task_notes: z.array(TaskNoteSchema).optional(),
  _project: McpProjectIdentitySchema.optional(),
  _update: McpUpdateNoticeSchema.optional(),
});

const NextTaskToolOutputSchema = MCP_TOOL_SCHEMAS.next_task.output.extend({
  wip_status: MCP_TOOL_SCHEMAS.next_task.output.shape.wip_status.extend({
    department_wip: z.array(DepartmentCapacitySummarySchema).optional(),
  }),
  _project: McpProjectIdentitySchema.optional(),
  _update: McpUpdateNoticeSchema.optional(),
});

const ProjectListEntrySchema = ProjectEntrySchema.extend({
  is_active: z.boolean(),
  is_session_bound: z.boolean(),
});

export const ListProjectsInputSchema = z.object({});

export const ListProjectsOutputSchema = z.object({
  active_project_id: z.string().min(1).nullable(),
  session_project: McpProjectIdentitySchema.nullable(),
  projects: z.array(ProjectListEntrySchema),
});

export const RegisterProjectInputSchema = z.object({
  repo_path: z.string().min(1),
  name: z.string().min(1).optional(),
  db_path: z.string().min(1).optional(),
  artifacts_dir: z.string().min(1).optional(),
  activate: z.boolean().optional(),
  auto_init: z.boolean().optional(),
});

export const RegisterProjectOutputSchema = z.object({
  project: ProjectEntrySchema,
  active_project_id: z.string().min(1).nullable(),
  session_project: McpProjectIdentitySchema.nullable(),
  initialized_db: z.boolean(),
});

export const SelectProjectInputSchema = z.object({
  project_id: z.string().min(1).optional(),
  repo_path: z.string().min(1).optional(),
});

export const SelectProjectOutputSchema = z.object({
  active_project_id: z.string().min(1),
  project: ProjectEntrySchema,
  session_project: McpProjectIdentitySchema,
});

function extractInputShape<T extends z.ZodRawShape>(
  schema: z.ZodObject<T> | z.ZodEffects<z.ZodObject<T>>,
): T {
  return schema instanceof z.ZodEffects ? schema.innerType().shape : schema.shape;
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Reads the locally cached CLI update-check JSON synchronously without any network I/O.
 * Fails silently by returning `undefined` on disabled checks, missing/corrupt files,
 * up-to-date caches, or caches older than 72 hours.
 */
export function readCachedUpdateNotice(
  updateCachePath?: string,
): McpUpdateNotice | undefined {
  const noUpdateFlag = readBatesEnv('BATES_NO_UPDATE_CHECK', 'BUREAUHAUS_NO_UPDATE_CHECK')
    ?.trim()
    .toLowerCase();
  if (noUpdateFlag === '1' || noUpdateFlag === 'true') {
    return undefined;
  }

  const explicitOptionPath = normalizeOptionalString(updateCachePath);
  const explicitEnvPath = normalizeOptionalString(
    readBatesEnv('BATES_UPDATE_CACHE_FILE', 'BUREAUHAUS_UPDATE_CACHE_FILE'),
  );
  if (
    process.env.VITEST === 'true' &&
    explicitOptionPath === undefined &&
    explicitEnvPath === undefined
  ) {
    return undefined;
  }

  const targetPath =
    explicitOptionPath ??
    explicitEnvPath ??
    path.join(resolveDefaultBatesStateDir(), 'update-check.json');

  try {
    const raw = fsSync.readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }

    const record = parsed as Record<string, unknown>;
    if (record.update_available !== true) {
      return undefined;
    }

    const currentVersion =
      typeof record.current_version === 'string'
        ? normalizeOptionalString(record.current_version)
        : undefined;
    const latestVersion =
      typeof record.latest_version === 'string'
        ? normalizeOptionalString(record.latest_version)
        : undefined;
    const checkedAt =
      typeof record.checked_at === 'string'
        ? normalizeOptionalString(record.checked_at)
        : undefined;

    if (
      currentVersion === undefined ||
      latestVersion === undefined ||
      checkedAt === undefined
    ) {
      return undefined;
    }

    const checkedAtMs = Date.parse(checkedAt);
    const ageMs = Date.now() - checkedAtMs;
    if (!Number.isFinite(checkedAtMs) || ageMs < 0 || ageMs > UPDATE_NOTICE_MAX_AGE_MS) {
      return undefined;
    }

    const releaseUrl =
      typeof record.release_url === 'string'
        ? normalizeOptionalString(record.release_url) ?? null
        : null;
    const displayLatest = latestVersion.replace(/^v/i, '');

    return {
      current_version: currentVersion,
      latest_version: latestVersion,
      release_url: releaseUrl,
      command: 'b8s update',
      hint: `A newer Bates release (v${displayLatest}) is available. Let the user know so they can instruct you to run b8s update.`,
    };
  } catch {
    return undefined;
  }
}

function attachReadMetadata<T extends Record<string, unknown>>(
  payload: T,
  project: McpProjectIdentity | undefined,
  updateCachePath: string | undefined,
): T & { _project?: McpProjectIdentity; _update?: McpUpdateNotice } {
  const update = readCachedUpdateNotice(updateCachePath);
  if (project === undefined && update === undefined) {
    return payload;
  }
  return {
    ...payload,
    ...(project !== undefined ? { _project: project } : {}),
    ...(update !== undefined ? { _update: update } : {}),
  };
}

function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:(?:[\\/]|$)/.test(value) || value.startsWith('\\\\');
}

/**
 * Converts a `file://` URI (POSIX or Windows `file:///C:/...`) or raw path to a filesystem path.
 * Returns `null` for non-`file:` URIs.
 */
export function fileUriToFsPath(uriOrPath: string): string | null {
  const trimmed = uriOrPath.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed) || isWindowsStylePath(trimmed)) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'file:') {
    return null;
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    decodedPathname = parsed.pathname;
  }

  if (/^\/[A-Za-z]:(?:\/|$)/.test(decodedPathname)) {
    const winPath = decodedPathname.slice(1);
    return winPath.length === 2 ? `${winPath}/` : winPath;
  }

  if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
    return `//${parsed.hostname}${decodedPathname}`;
  }

  return decodedPathname.length > 0 ? decodedPathname : '/';
}

function normalizeComparablePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (isWindowsStylePath(trimmed)) {
    const normalized = path.win32.normalize(trimmed).replace(/\\+/g, '/');
    const withoutTrailing =
      normalized.length > 3 && normalized.endsWith('/')
        ? normalized.slice(0, -1)
        : normalized;
    return withoutTrailing.toLowerCase();
  }

  const resolved = path.posix.normalize(path.resolve(trimmed));
  return resolved.length > 1 && resolved.endsWith('/')
    ? resolved.slice(0, -1)
    : resolved;
}

function canonicalComparablePaths(rawPath: string): string[] {
  const normalized = normalizeComparablePath(rawPath);
  const variants = new Set<string>([normalized]);
  if (!isWindowsStylePath(rawPath) && fsSync.existsSync(rawPath)) {
    try {
      const real = fsSync.realpathSync.native(rawPath);
      variants.add(normalizeComparablePath(real));
    } catch {
      // Ignore realpath failures on transient or virtual paths.
    }
  }
  return [...variants];
}

function isNestedSubpath(parentNormalized: string, candidateNormalized: string): boolean {
  if (parentNormalized === candidateNormalized) {
    return true;
  }
  const prefix = parentNormalized.endsWith('/')
    ? parentNormalized
    : `${parentNormalized}/`;
  return candidateNormalized.startsWith(prefix);
}

function matchProjectsForPath(
  projects: ReadonlyArray<ProjectEntry>,
  targetPath: string,
): ProjectEntry[] {
  const targetVariants = canonicalComparablePaths(targetPath);
  const exactMatches: ProjectEntry[] = [];

  for (const entry of projects) {
    const entryVariants = canonicalComparablePaths(entry.repo_path);
    if (entryVariants.some((ev) => targetVariants.includes(ev))) {
      exactMatches.push(entry);
    }
  }

  if (exactMatches.length > 0) {
    return exactMatches;
  }

  let bestLength = -1;
  let ancestorMatches: ProjectEntry[] = [];
  for (const entry of projects) {
    const entryVariants = canonicalComparablePaths(entry.repo_path);
    for (const ev of entryVariants) {
      if (targetVariants.some((tv) => isNestedSubpath(ev, tv))) {
        if (ev.length > bestLength) {
          bestLength = ev.length;
          ancestorMatches = [entry];
        } else if (ev.length === bestLength && !ancestorMatches.includes(entry)) {
          ancestorMatches.push(entry);
        }
      }
    }
  }

  return ancestorMatches;
}

function toProjectIdentity(entry: ProjectEntry): McpProjectIdentity {
  return {
    id: entry.id,
    name: entry.name,
    repo_path: entry.repo_path,
    db_path: entry.db_path,
  };
}

function summarizeRegisteredProjects(
  registry: ProjectsRegistry,
): Array<{ id: string; name: string; repo_path: string }> {
  return registry.projects.map((entry) => ({
    id: entry.id,
    name: entry.name,
    repo_path: entry.repo_path,
  }));
}

function formatGuidanceSuffix(
  registry: ProjectsRegistry,
  compressionStyle?: InstructionCompressionStyle,
): string {
  const raw =
    registry.projects.length === 0
      ? 'No projects are currently registered. Call `register_project` with `repo_path` to initialize and bind a board.'
      : `Registered projects: [${registry.projects
          .map((entry) => `${entry.id} (${entry.repo_path})`)
          .join(', ')}]. Call \`register_project\` for a new workspace or \`select_project\` (or pass \`project\`) to target an existing board.`;
  if (!compressionStyle || compressionStyle === 'off') {
    return raw;
  }
  return compressInstructionMarkdown(raw, compressionStyle, {
    appendDirectives: false,
  }).markdown;
}

function isResolvedProjectStore(
  value: Store | ResolvedProjectStore,
): value is ResolvedProjectStore {
  return (
    typeof value === 'object' &&
    value !== null &&
    'store' in value &&
    typeof value.store === 'object' &&
    value.store !== null
  );
}

function openSqliteProjectStore(dbPath: string): SqliteStore {
  return new SqliteStore(dbPath, {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
    policy_evaluator: new DefaultPolicyEvaluator(),
  });
}

/**
 * Creates a session-aware project router backed by `projects.json` and cached child `SqliteStore`s.
 */
export function createRegistryProjectRouter(
  defaultStore: Store | undefined,
  options?: Pick<
    BatesMcpOptions,
    | 'resolveStore'
    | 'projectsRegistryPath'
    | 'workspaceRouting'
    | 'lockProject'
    | 'defaultProject'
    | 'repoPath'
    | 'compressionStyle'
  >,
): BatesMcpProjectRouter {
  const routerCompressionStyle = resolveInstructionCompressionStyle(
    undefined,
    options?.compressionStyle,
  );
  const projectsRegistryPath = normalizeOptionalString(options?.projectsRegistryPath);
  const customResolveStore = options?.resolveStore;
  const lockProject = options?.lockProject === true;
  const strictWorkspaceRouting =
    defaultStore === undefined ||
    options?.workspaceRouting === true ||
    (options?.workspaceRouting !== false &&
      projectsRegistryPath !== undefined &&
      !lockProject);

  const ownedStores = new Map<string, SqliteStore>();
  let sessionProject: McpProjectIdentity | null = options?.defaultProject ?? null;
  let unmatchedWorkspaceRoots: string[] = [];
  let readyGate: Promise<void> | null = null;
  let closed = false;

  const waitForReady = async (): Promise<void> => {
    if (readyGate !== null) {
      await readyGate;
    }
  };

  const matchesDefaultStore = (entry: ProjectEntry): boolean => {
    if (!defaultStore) {
      return false;
    }
    if (options?.defaultProject) {
      if (options.defaultProject.id === entry.id) {
        return true;
      }
      if (
        normalizeComparablePath(options.defaultProject.db_path) ===
        normalizeComparablePath(entry.db_path)
      ) {
        return true;
      }
    }
    if (options?.repoPath) {
      const entryVariants = canonicalComparablePaths(entry.repo_path);
      const repoVariants = canonicalComparablePaths(options.repoPath);
      if (entryVariants.some((ev) => repoVariants.includes(ev))) {
        return true;
      }
    }
    return false;
  };

  const getOrOpenStore = async (entry: ProjectEntry): Promise<Store> => {
    if (defaultStore && matchesDefaultStore(entry)) {
      return defaultStore;
    }

    const resolvedDbPath = path.resolve(entry.db_path);
    const cached = ownedStores.get(resolvedDbPath);
    if (cached) {
      return cached;
    }

    if (closed) {
      throw errors.validation('MCP project router is closed');
    }

    await fs.mkdir(path.dirname(resolvedDbPath), { recursive: true });
    const childStore = openSqliteProjectStore(resolvedDbPath);
    ownedStores.set(resolvedDbPath, childStore);
    return childStore;
  };

  const findProjectBySelector = (
    registry: ProjectsRegistry,
    selector: string,
  ): ProjectEntry | undefined => {
    const byId = registry.projects.find((entry) => entry.id === selector);
    if (byId) {
      return byId;
    }
    const byPath = matchProjectsForPath(registry.projects, selector);
    return byPath.length === 1 ? byPath[0] : undefined;
  };

  return {
    setReadyGate(promise: Promise<void>): void {
      readyGate = promise;
    },

    getSessionProject(): McpProjectIdentity | null {
      return sessionProject;
    },

    async bindWorkspaceRoots(
      rootUrisOrPaths: ReadonlyArray<string>,
    ): Promise<McpProjectIdentity | null> {
      if (lockProject) {
        return sessionProject;
      }

      const rootPaths = rootUrisOrPaths
        .map(fileUriToFsPath)
        .filter((value): value is string => value !== null);

      unmatchedWorkspaceRoots = [];
      if (rootPaths.length === 0) {
        return null;
      }

      const registry = await loadProjectsRegistry(projectsRegistryPath);
      const matchedMap = new Map<string, ProjectEntry>();
      for (const rootPath of rootPaths) {
        for (const match of matchProjectsForPath(registry.projects, rootPath)) {
          matchedMap.set(match.id, match);
        }
      }

      const matched = [...matchedMap.values()];
      if (matched.length === 1) {
        sessionProject = toProjectIdentity(matched[0]!);
        return sessionProject;
      }

      sessionProject = null;
      unmatchedWorkspaceRoots = rootPaths;
      return null;
    },

    async resolveStore(projectSelector?: string): Promise<ResolvedProjectStore> {
      await waitForReady();

      const explicitSelector = normalizeOptionalString(projectSelector);
      if (projectSelector !== undefined && explicitSelector === undefined) {
        throw errors.validation('Parameter "project" must be a non-empty string');
      }

      if (customResolveStore) {
        const effectiveSelector = explicitSelector ?? sessionProject?.id;
        const resolved = await customResolveStore(effectiveSelector);
        if (isResolvedProjectStore(resolved)) {
          return resolved;
        }
        return {
          store: resolved,
          project: sessionProject ?? options?.defaultProject,
        };
      }

      if (explicitSelector === undefined && lockProject && defaultStore) {
        return {
          store: defaultStore,
          project: sessionProject ?? options?.defaultProject,
        };
      }

      const registry = await loadProjectsRegistry(projectsRegistryPath);

      if (explicitSelector !== undefined) {
        const entry = findProjectBySelector(registry, explicitSelector);
        if (entry) {
          return {
            store: await getOrOpenStore(entry),
            project: toProjectIdentity(entry),
            artifactsDir: path.resolve(entry.artifacts_dir),
          };
        }

        if (
          defaultStore &&
          options?.defaultProject &&
          (options.defaultProject.id === explicitSelector ||
            canonicalComparablePaths(options.defaultProject.repo_path).some((p) =>
              canonicalComparablePaths(explicitSelector).includes(p),
            ))
        ) {
          return {
            store: defaultStore,
            project: options.defaultProject,
          };
        }

        throw errors.notFound(
          `Project "${explicitSelector}" is not registered. ${formatGuidanceSuffix(registry, routerCompressionStyle)}`,
          {
            project: explicitSelector,
            registered_projects: summarizeRegisteredProjects(registry),
          },
        );
      }

      if (sessionProject !== null) {
        const entry = registry.projects.find((item) => item.id === sessionProject!.id);
        if (entry) {
          return {
            store: await getOrOpenStore(entry),
            project: toProjectIdentity(entry),
            artifactsDir: path.resolve(entry.artifacts_dir),
          };
        }
        if (defaultStore && options?.defaultProject?.id === sessionProject.id) {
          return {
            store: defaultStore,
            project: options.defaultProject,
          };
        }
      }

      if (unmatchedWorkspaceRoots.length > 0 && strictWorkspaceRouting) {
        throw errors.notFound(
          `No registered Bates project matches workspace root(s): ${unmatchedWorkspaceRoots.join(', ')}. ${formatGuidanceSuffix(registry, routerCompressionStyle)}`,
          {
            workspace_roots: unmatchedWorkspaceRoots,
            registered_projects: summarizeRegisteredProjects(registry),
          },
        );
      }

      if (
        (strictWorkspaceRouting || projectsRegistryPath !== undefined) &&
        registry.active_project_id !== null
      ) {
        const activeEntry = registry.projects.find(
          (item) => item.id === registry.active_project_id,
        );
        if (activeEntry) {
          return {
            store: await getOrOpenStore(activeEntry),
            project: toProjectIdentity(activeEntry),
            artifactsDir: path.resolve(activeEntry.artifacts_dir),
          };
        }
      }

      if (defaultStore && !strictWorkspaceRouting) {
        return {
          store: defaultStore,
          project: options?.defaultProject,
        };
      }

      if (
        defaultStore &&
        options?.workspaceRouting !== true &&
        projectsRegistryPath !== undefined &&
        unmatchedWorkspaceRoots.length === 0 &&
        registry.projects.length === 0
      ) {
        return {
          store: defaultStore,
          project: options?.defaultProject,
        };
      }

      throw errors.notFound(
        `No active Bates project is bound to this session. ${formatGuidanceSuffix(registry, routerCompressionStyle)}`,
        {
          registered_projects: summarizeRegisteredProjects(registry),
        },
      );
    },

    async listProjects(): Promise<ListProjectsToolOutput> {
      await waitForReady();
      const registry = await loadProjectsRegistry(projectsRegistryPath);
      return {
        active_project_id: registry.active_project_id,
        session_project: sessionProject,
        projects: registry.projects.map((entry) => ({
          ...entry,
          is_active: entry.id === registry.active_project_id,
          is_session_bound:
            sessionProject !== null && entry.id === sessionProject.id,
        })),
      };
    },

    async registerProject(
      input: RegisterProjectToolInput,
    ): Promise<RegisterProjectToolOutput> {
      await waitForReady();
      const rawRepoPath = normalizeOptionalString(input.repo_path);
      if (rawRepoPath === undefined) {
        throw errors.validation('repo_path must be a non-empty path');
      }

      const resolvedRepoPath = path.resolve(rawRepoPath);
      let repoStat: fsSync.Stats;
      try {
        repoStat = await fs.stat(resolvedRepoPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
          throw errors.validation(
            `Repository path does not exist: "${resolvedRepoPath}"`,
            { repo_path: resolvedRepoPath },
          );
        }
        throw err;
      }

      if (!repoStat.isDirectory()) {
        throw errors.validation(
          `Repository path is not a directory: "${resolvedRepoPath}"`,
          { repo_path: resolvedRepoPath },
        );
      }

      const explicitDbPath = normalizeOptionalString(input.db_path);
      const explicitArtifactsDir = normalizeOptionalString(input.artifacts_dir);
      const defaultLocal = resolveProjectLocalPaths(resolvedRepoPath);
      const dbPath =
        explicitDbPath !== undefined
          ? path.resolve(explicitDbPath)
          : defaultLocal.dbPath;
      const artifactsDir =
        explicitArtifactsDir !== undefined
          ? path.resolve(explicitArtifactsDir)
          : defaultLocal.artifactsDir;

      const dbExists = fsSync.existsSync(dbPath);
      if (!dbExists && input.auto_init === false) {
        throw errors.validation(
          `Bates database does not exist at "${dbPath}" and auto_init is false`,
          { db_path: dbPath },
        );
      }

      const explicitName = normalizeOptionalString(input.name);
      const inferredName = explicitName ?? inferProjectName(resolvedRepoPath);
      let initializedDb = false;

      if (input.auto_init !== false) {
        await fs.mkdir(path.dirname(dbPath), { recursive: true });
        await fs.mkdir(artifactsDir, { recursive: true });

        let targetStore = ownedStores.get(dbPath);
        if (!targetStore) {
          targetStore = openSqliteProjectStore(dbPath);
          ownedStores.set(dbPath, targetStore);
        }

        const existingMeta = await targetStore.getBoardMeta();
        if (existingMeta === null) {
          await targetStore.upsertBoardMeta(
            { id: 'default', name: inferredName },
            ROUTER_ACTOR,
          );
          initializedDb = true;
        } else if (!dbExists) {
          initializedDb = true;
        }
      }

      const { registry, project } = await registerProject(
        {
          repoPath: resolvedRepoPath,
          name: explicitName,
          dbPath,
          artifactsDir,
          activate: input.activate,
        },
        projectsRegistryPath,
      );

      const projectIdentity = toProjectIdentity(project);
      const matchesUnmatchedRoot = unmatchedWorkspaceRoots.some((rootPath) =>
        matchProjectsForPath([project], rootPath).length > 0,
      );
      if (
        input.activate === true ||
        (input.activate !== false &&
          (sessionProject === null || registry.active_project_id === project.id)) ||
        matchesUnmatchedRoot
      ) {
        sessionProject = projectIdentity;
        unmatchedWorkspaceRoots = [];
      }

      return {
        project,
        active_project_id: registry.active_project_id,
        session_project: sessionProject,
        initialized_db: initializedDb,
      };
    },

    async selectProject(
      input: SelectProjectToolInput,
    ): Promise<SelectProjectToolOutput> {
      await waitForReady();
      const projectId = normalizeOptionalString(input.project_id);
      const repoPath = normalizeOptionalString(input.repo_path);

      if (projectId === undefined && repoPath === undefined) {
        throw errors.validation(
          'Either project_id or repo_path must be provided to select_project',
        );
      }

      const registry = await loadProjectsRegistry(projectsRegistryPath);
      let matched: ProjectEntry | undefined;

      if (projectId !== undefined) {
        matched = registry.projects.find((entry) => entry.id === projectId);
        if (
          matched &&
          repoPath !== undefined &&
          matchProjectsForPath([matched], repoPath).length === 0
        ) {
          throw errors.validation(
            `project_id "${projectId}" does not match repo_path "${repoPath}"`,
            { project_id: projectId, repo_path: repoPath },
          );
        }
      } else if (repoPath !== undefined) {
        const matches = matchProjectsForPath(registry.projects, repoPath);
        matched = matches.length === 1 ? matches[0] : undefined;
      }

      if (!matched) {
        const target = projectId ?? repoPath!;
        throw errors.notFound(
          `Project "${target}" is not registered. ${formatGuidanceSuffix(registry, routerCompressionStyle)}`,
          {
            ...(projectId !== undefined ? { project_id: projectId } : {}),
            ...(repoPath !== undefined ? { repo_path: repoPath } : {}),
            registered_projects: summarizeRegisteredProjects(registry),
          },
        );
      }

      const { registry: nextRegistry, project } = await setActiveProject(
        matched.id,
        projectsRegistryPath,
      );
      const identity = toProjectIdentity(project);
      sessionProject = identity;
      unmatchedWorkspaceRoots = [];

      return {
        active_project_id: nextRegistry.active_project_id ?? project.id,
        project,
        session_project: identity,
      };
    },

    async close(): Promise<void> {
      closed = true;
      const storesToClose = [...ownedStores.values()];
      ownedStores.clear();
      await Promise.allSettled(storesToClose.map((s) => s.close()));
    },
  };
}

function buildAgentActor(
  args: ActorFields,
  getDetectedHarness?: () => string,
): ActorContext {
  const detectedHarness = getDetectedHarness?.();
  const resolvedHarness =
    args.harness ??
    (detectedHarness !== undefined && detectedHarness.length > 0
      ? detectedHarness
      : undefined);
  return {
    actor_type: 'agent',
    actor_id: args.agent_id,
    ...(args.session_id !== undefined ? { session_id: args.session_id } : {}),
    ...(args.agent_model !== undefined ? { agent_model: args.agent_model } : {}),
    ...(args.role !== undefined ? { role: args.role } : {}),
    ...(resolvedHarness !== undefined ? { harness: resolvedHarness } : {}),
    ...(args.display_name !== undefined ? { display_name: args.display_name } : {}),
  };
}

function formatToolSuccess<T extends Record<string, unknown>>(
  outputSchema: z.ZodType<T>,
  payload: unknown,
): CallToolResult {
  const validated = outputSchema.parse(payload);
  return {
    content: [{ type: 'text', text: JSON.stringify(validated) }],
    structuredContent: validated,
  };
}

function formatToolError(err: unknown): CallToolResult {
  if (isBatesError(err)) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: {
              code: err.code,
              statusCode: err.statusCode,
              message: err.message,
              ...(err.details !== undefined ? { details: err.details } : {}),
            },
          }),
        },
      ],
    };
  }

  if (err instanceof z.ZodError) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: {
              code: 'VALIDATION_ERROR',
              statusCode: 400,
              message: 'Validation error',
              details: { issues: err.issues },
            },
          }),
        },
      ],
    };
  }

  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          error: {
            code: 'INTERNAL_ERROR',
            statusCode: 500,
            message: err instanceof Error ? err.message : String(err),
          },
        }),
      },
    ],
  };
}

async function runTool<T extends Record<string, unknown>>(
  outputSchema: z.ZodType<T>,
  fn: () => Promise<T>,
): Promise<CallToolResult> {
  try {
    const output = await fn();
    return formatToolSuccess(outputSchema, output);
  } catch (err) {
    return formatToolError(err);
  }
}

async function emitNewEvents(
  store: Store,
  seqBefore: number,
  eventSeq: number,
  onEvent: ((event: EventRecord) => void) | undefined,
): Promise<void> {
  if (!onEvent || eventSeq <= seqBefore) {
    return;
  }
  const events = await store.listEventsSince(seqBefore);
  for (const event of events) {
    if (event.seq <= eventSeq) {
      onEvent(event);
    }
  }
}

async function runRoutedMutation<T extends Record<string, unknown>>(
  router: BatesMcpProjectRouter,
  projectSelector: string | undefined,
  outputSchema: z.ZodType<T>,
  onEvent: ((event: EventRecord) => void) | undefined,
  fn: (
    store: Store,
    resolved: ResolvedProjectStore,
  ) => Promise<MutationOutcome<T>>,
): Promise<CallToolResult> {
  try {
    const resolved = await router.resolveStore(projectSelector);
    const seqBefore = onEvent ? await resolved.store.getLatestEventSeq() : 0;
    const { output, event_seq } = await fn(resolved.store, resolved);
    await emitNewEvents(resolved.store, seqBefore, event_seq, onEvent);
    return formatToolSuccess(outputSchema, output);
  } catch (err) {
    return formatToolError(err);
  }
}

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
};

const MUTATION_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
};

/**
 * Registers the 12 canonical board/task MCP tools plus the 3 project-routing tools on an McpServer instance.
 */
export function registerBatesTools(
  server: McpServer,
  store: Store | undefined,
  options?: BatesMcpOptions,
): void {
  const onEvent = options?.onEvent;
  const getDetectedHarness = options?.getDetectedHarness;
  const updateCachePath = options?.updateCachePath;
  const router =
    options?.projectRouter ?? createRegistryProjectRouter(store, options);

  const compressionStyle = resolveInstructionCompressionStyle(
    undefined,
    options?.compressionStyle,
  );
  const compressHint = (text: string): string =>
    compressInstructionMarkdown(text, compressionStyle, {
      appendDirectives: false,
    }).markdown;
  const projectSelectorField = z
    .string()
    .min(1)
    .optional()
    .describe(
      compressHint(
        'Optional registered project id or repo_path to target for this call without changing the session default.',
      ),
    );
  const withScopedProjectSelector = <T extends z.ZodRawShape>(
    shape: T,
  ): T & { project: typeof projectSelectorField } => ({
    ...shape,
    project: projectSelectorField,
  });

  server.registerTool(
    'board_snapshot',
    {
      description: compressHint(
        'Return a token-budgeted summary of board column counts, groups (workstream names & prefixes), cards, active agents, pending_feedback_cards, pending_decisions, and latest event sequence. Pass notes_card_id to read that task conversation. After reading an operator reply, use add_note with ack_note_id and ack_revision (edited_at or created_at).',
      ),
      inputSchema: withScopedProjectSelector({ ...MCP_TOOL_SCHEMAS.board_snapshot.input.shape, notes_card_id: z.string().trim().min(1).optional() }),
      outputSchema: BoardSnapshotToolOutputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      runTool(BoardSnapshotToolOutputSchema, async () => {
        const { project, notes_card_id, ...toolArgs } = args;
        const resolved = await router.resolveStore(project);
        const [snapshot, departments] = await Promise.all([
          resolved.store.getBoardSnapshot(toolArgs),
          computeDepartmentCapacities(resolved.store),
        ]);
        const enrichedSnapshot = { ...snapshot, departments };
        if (notes_card_id) {
          if (!resolved.store.listTaskNotes) throw errors.validation('Task notes unavailable');
          const task_notes = await resolved.store.listTaskNotes(notes_card_id);
          return attachReadMetadata(
            { ...enrichedSnapshot, task_notes },
            resolved.project,
            updateCachePath,
          );
        }
        return attachReadMetadata(enrichedSnapshot, resolved.project, updateCachePath);
      }),
  );

  server.registerTool(
    'next_task',
    {
      description: compressHint(
        'Return unblocked, unclaimed ready cards in priority/rank order (boosting needs_agent_sync cards first) along with WIP status, pending_feedback_cards, and pending_decisions.',
      ),
      inputSchema: withScopedProjectSelector(MCP_TOOL_SCHEMAS.next_task.input.shape),
      outputSchema: NextTaskToolOutputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      runTool(NextTaskToolOutputSchema, async () => {
        const { project, ...toolArgs } = args;
        const resolved = await router.resolveStore(project);
        const [result, capacities] = await Promise.all([
          resolved.store.nextTask(toolArgs),
          computeDepartmentCapacities(resolved.store),
        ]);
        const scopedCapacities = toolArgs.department
          ? capacities.filter((d) => d.id === toolArgs.department)
          : capacities;
        const department_wip = scopedCapacities.map((d) => ({
          id: d.id,
          name: d.name,
          wip_limit: d.wip_limit,
          active_count: d.active_count,
          at_capacity: d.at_capacity,
        }));
        return attachReadMetadata(
          {
            ...result,
            wip_status: {
              ...result.wip_status,
              department_wip,
            },
          },
          resolved.project,
          updateCachePath,
        );
      }),
  );

  server.registerTool(
    'claim_task',
    {
      description: compressHint(
        'Atomically claim a ready/backlog card with CAS version checking and receive a monotonic fencing lease token; rejects with DECISION_APPROVAL_REQUIRED when pending governance decisions require approval.',
      ),
      inputSchema: withScopedProjectSelector(extractInputShape(MCP_TOOL_SCHEMAS.claim_task.input)),
      outputSchema: MCP_TOOL_SCHEMAS.claim_task.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        router,
        project,
        MCP_TOOL_SCHEMAS.claim_task.output,
        onEvent,
        async (targetStore) => {
          const parsedInput = MCP_TOOL_SCHEMAS.claim_task.input.parse(toolArgs);
          const output = await targetStore.claimCard(
            parsedInput,
            buildAgentActor(parsedInput, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      );
    },
  );

  server.registerTool(
    'heartbeat',
    {
      description: compressHint(
        'Renew an active claim lease, update work_state (working | waiting_for_input), check inbox for operator edits or unread human comments (using last_seen_seq), and acknowledge card edits via ack_card_version.',
      ),
      inputSchema: withScopedProjectSelector(extractInputShape(MCP_TOOL_SCHEMAS.heartbeat.input)),
      outputSchema: MCP_TOOL_SCHEMAS.heartbeat.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        router,
        project,
        MCP_TOOL_SCHEMAS.heartbeat.output,
        onEvent,
        async (targetStore) => {
          const parsedInput = MCP_TOOL_SCHEMAS.heartbeat.input.parse(toolArgs);
          const output = await targetStore.heartbeatLease(
            parsedInput,
            buildAgentActor(parsedInput, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      );
    },
  );

  server.registerTool(
    'post_progress',
    {
      description: compressHint(
        'Append a lease-fenced progress update with optional work_state (working | waiting_for_input), receive inbox feedback, and optionally acknowledge via ack_card_version.',
      ),
      inputSchema: withScopedProjectSelector(MCP_TOOL_SCHEMAS.post_progress.input.shape),
      outputSchema: MCP_TOOL_SCHEMAS.post_progress.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        router,
        project,
        MCP_TOOL_SCHEMAS.post_progress.output,
        onEvent,
        async (targetStore) => {
          const output = await targetStore.postProgress(
            toolArgs,
            buildAgentActor(toolArgs, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      );
    },
  );

  server.registerTool(
    'comment',
    {
      description: compressHint(
        'Append an agent comment (note, question, blocker, or review_note) to a card.',
      ),
      inputSchema: withScopedProjectSelector(MCP_TOOL_SCHEMAS.comment.input.shape),
      outputSchema: MCP_TOOL_SCHEMAS.comment.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        router,
        project,
        MCP_TOOL_SCHEMAS.comment.output,
        onEvent,
        async (targetStore) => {
          const input: CommentCardInput = {
            card_id: toolArgs.card_id,
            body: toolArgs.body,
            ...(toolArgs.kind !== undefined ? { kind: toolArgs.kind } : {}),
            ...(toolArgs.artifact_ids !== undefined
              ? { artifact_ids: toolArgs.artifact_ids }
              : {}),
            ...(toolArgs.idempotency_key !== undefined
              ? { idempotency_key: toolArgs.idempotency_key }
              : {}),
          };
          const output = await targetStore.commentOnCard(
            input,
            buildAgentActor(toolArgs, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      );
    },
  );

  server.registerTool(
    'request_review',
    {
      description: compressHint(
        'Move a claimed card into review (provide a concise summary to record completion_summary); fails with CARD_UPDATED_ACK_REQUIRED if the operator edited the card since claim without matching ack_card_version.',
      ),
      inputSchema: withScopedProjectSelector(MCP_TOOL_SCHEMAS.request_review.input.shape),
      outputSchema: MCP_TOOL_SCHEMAS.request_review.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        router,
        project,
        MCP_TOOL_SCHEMAS.request_review.output,
        onEvent,
        async (targetStore) => {
          const output = await targetStore.requestReview(
            toolArgs,
            buildAgentActor(toolArgs, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      );
    },
  );

  server.registerTool(
    'complete_task',
    {
      description: compressHint(
        'Complete a claimed card with a proof-of-work receipt and concise summary (persisted as completion_summary); fails with CARD_UPDATED_ACK_REQUIRED if the operator edited the card since claim without matching ack_card_version.',
      ),
      inputSchema: withScopedProjectSelector(MCP_TOOL_SCHEMAS.complete_task.input.shape),
      outputSchema: MCP_TOOL_SCHEMAS.complete_task.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        router,
        project,
        MCP_TOOL_SCHEMAS.complete_task.output,
        onEvent,
        async (targetStore) => {
          const output = await targetStore.completeCard(
            toolArgs,
            buildAgentActor(toolArgs, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      );
    },
  );

  server.registerTool(
    'release_task',
    {
      description: compressHint(
        'Release an active claim lease and return the card to ready, backlog, or blocked. Workers must pass their matching lease_token; PM/Overlord (role="pm") or operator users may pass force=true to reclaim stuck or expired worker leases without spoofing identity.',
      ),
      inputSchema: withScopedProjectSelector(MCP_TOOL_SCHEMAS.release_task.input.shape),
      outputSchema: MCP_TOOL_SCHEMAS.release_task.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        router,
        project,
        MCP_TOOL_SCHEMAS.release_task.output,
        onEvent,
        async (targetStore) => {
          const output = await targetStore.releaseCard(
            toolArgs,
            buildAgentActor(toolArgs, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      );
    },
  );

  server.registerTool(
    'create_task',
    {
      description: compressHint(
        'Create a new card with optional DAG dependencies (cycle-checked), department, repo, and target release. Inspect board_snapshot.groups first and pass an existing group prefix or group_id (or create one via create_group) rather than leaving tasks in Ungrouped; when omitted, auto_group infers a matching workstream unless auto_group=false.',
      ),
      inputSchema: withScopedProjectSelector(MCP_TOOL_SCHEMAS.create_task.input.shape),
      outputSchema: MCP_TOOL_SCHEMAS.create_task.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        router,
        project,
        MCP_TOOL_SCHEMAS.create_task.output,
        onEvent,
        async (targetStore) => {
          const actor = buildAgentActor(toolArgs, getDetectedHarness);
          let resolvedGroup = toolArgs.group;
          let resolvedGroupId = toolArgs.group_id;
          if (
            resolvedGroup === undefined &&
            resolvedGroupId === undefined &&
            toolArgs.auto_group !== false &&
            targetStore.listGroups &&
            targetStore.createGroup
          ) {
            const existingGroups = await targetStore.listGroups();
            const plan = organizeProposals(
              {
                tasks: [
                  {
                    title: toolArgs.title,
                    ...(toolArgs.department !== undefined
                      ? { department: toolArgs.department }
                      : {}),
                    ...(toolArgs.tags !== undefined ? { tags: toolArgs.tags } : {}),
                  },
                ],
              },
              existingGroups,
            );
            const inferredPrefix = plan.tasks[0]?.group;
            if (inferredPrefix !== undefined) {
              const newGroup = plan.groups?.find(
                (g) => g.prefix.toUpperCase() === inferredPrefix.toUpperCase(),
              );
              if (newGroup) {
                try {
                  const createdGroup = await targetStore.createGroup(
                    {
                      name: newGroup.name,
                      prefix: newGroup.prefix,
                    },
                    actor,
                  );
                  resolvedGroupId = createdGroup.group.id;
                } catch (err) {
                  const refreshed = await targetStore.listGroups();
                  const existing = refreshed.find(
                    (g) => g.prefix.toUpperCase() === newGroup.prefix.toUpperCase(),
                  );
                  if (!existing) {
                    throw err;
                  }
                  resolvedGroupId = existing.id;
                }
              } else {
                resolvedGroup = inferredPrefix;
              }
            }
          }
          const input: CreateCardInput = {
            title: toolArgs.title,
            ...(toolArgs.id !== undefined ? { id: toolArgs.id } : {}),
            ...(toolArgs.description !== undefined
              ? { description: toolArgs.description }
              : {}),
            ...(toolArgs.column !== undefined ? { column: toolArgs.column } : {}),
            ...(toolArgs.priority !== undefined ? { priority: toolArgs.priority } : {}),
            ...(toolArgs.department !== undefined
              ? { department: toolArgs.department }
              : {}),
            ...(toolArgs.repo !== undefined ? { repo: toolArgs.repo } : {}),
            ...(toolArgs.branch !== undefined ? { branch: toolArgs.branch } : {}),
            ...(toolArgs.worktree_path !== undefined
              ? { worktree_path: toolArgs.worktree_path }
              : {}),
            ...(toolArgs.target_release !== undefined
              ? { target_release: toolArgs.target_release }
              : {}),
            ...(toolArgs.semver_bump !== undefined
              ? { semver_bump: toolArgs.semver_bump }
              : {}),
            ...(toolArgs.depends_on !== undefined
              ? { depends_on: toolArgs.depends_on }
              : {}),
            ...(resolvedGroup !== undefined ? { group: resolvedGroup } : {}),
            ...(resolvedGroupId !== undefined ? { group_id: resolvedGroupId } : {}),
            ...(toolArgs.requires_approval !== undefined
              ? { requires_approval: toolArgs.requires_approval } : {}),
            ...(toolArgs.tags !== undefined ? { tags: toolArgs.tags } : {}),
            ...(toolArgs.max_reclaims !== undefined
              ? { max_reclaims: toolArgs.max_reclaims }
              : {}),
            ...(toolArgs.metadata !== undefined
              ? { metadata_json: JSON.stringify(toolArgs.metadata) }
              : {}),
            ...(toolArgs.idempotency_key !== undefined
              ? { idempotency_key: toolArgs.idempotency_key }
              : {}),
          };
          const created = await targetStore.createCard(input, actor);
          const output: CreateTaskOutput = {
            card: created.card,
            depends_on: created.depends_on,
            event_seq: created.event.seq,
          };
          return { output, event_seq: output.event_seq };
        },
      );
    },
  );

  server.registerTool(
    'propose_decision',
    {
      description: compressHint(
        'Propose a scoped policy rule; detects contradictions against active rules and opens a blocking conflict card when needed.',
      ),
      inputSchema: withScopedProjectSelector(MCP_TOOL_SCHEMAS.propose_decision.input.shape),
      outputSchema: MCP_TOOL_SCHEMAS.propose_decision.output.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => {
      const { project, ...toolArgs } = args;
      return runRoutedMutation(
        router,
        project,
        MCP_TOOL_SCHEMAS.propose_decision.output,
        onEvent,
        async (targetStore) => {
          const input: ProposeDecisionRecordInput = {
            title: toolArgs.title,
            rationale: toolArgs.rationale,
            scope: toolArgs.scope,
            rule_kind: toolArgs.rule_kind,
            rule_key: toolArgs.rule_key,
            rule_value: toolArgs.rule_value,
            ...(toolArgs.scope_target !== undefined
              ? { scope_target: toolArgs.scope_target }
              : {}),
            ...(toolArgs.review_after !== undefined
              ? { review_after: toolArgs.review_after }
              : {}),
            ...(toolArgs.idempotency_key !== undefined
              ? { idempotency_key: toolArgs.idempotency_key }
              : {}),
          };
          const output = await targetStore.proposeDecision(
            input,
            buildAgentActor(toolArgs, getDetectedHarness),
          );
          return { output, event_seq: output.event_seq };
        },
      );
    },
  );

  server.registerTool(
    'get_policy',
    {
      description: compressHint(
        'Return token-budgeted active policy rules applicable to the calling agent, department, repo, model, or card.',
      ),
      inputSchema: withScopedProjectSelector(MCP_TOOL_SCHEMAS.get_policy.input.shape),
      outputSchema: MCP_TOOL_SCHEMAS.get_policy.output.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) =>
      runTool(MCP_TOOL_SCHEMAS.get_policy.output, async () => {
        const { project, ...toolArgs } = args;
        const resolved = await router.resolveStore(project);
        const query =
          toolArgs.repo === undefined && resolved.project?.repo_path !== undefined
            ? { ...toolArgs, repo: resolved.project.repo_path }
            : toolArgs;
        return resolved.store.getPolicy(query);
      }),
  );

  server.registerTool(
    'list_projects',
    {
      description: compressHint(
        'List registered Bates projects from projects.json with active_project_id, is_active, and the current MCP session bound project.',
      ),
      inputSchema: ListProjectsInputSchema.shape,
      outputSchema: ListProjectsOutputSchema.shape,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    () => runTool(ListProjectsOutputSchema, () => router.listProjects()),
  );

  server.registerTool(
    'register_project',
    {
      description: compressHint(
        'Register a project directory in projects.json (inferring name from package.json/directory if omitted), optionally auto-initializing .bates/bates.db and binding the active session.',
      ),
      inputSchema: RegisterProjectInputSchema.shape,
      outputSchema: RegisterProjectOutputSchema.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => runTool(RegisterProjectOutputSchema, () => router.registerProject(args)),
  );

  server.registerTool(
    'select_project',
    {
      description: compressHint(
        'Switch the active project in projects.json and bind this MCP session to the selected project by project_id or repo_path (fails closed with NOT_FOUND if unregistered).',
      ),
      inputSchema: SelectProjectInputSchema.shape,
      outputSchema: SelectProjectOutputSchema.shape,
      annotations: MUTATION_ANNOTATIONS,
    },
    (args) => runTool(SelectProjectOutputSchema, () => router.selectProject(args)),
  );

  registerKanvasTools(server, {
    router,
    options,
    onEvent,
    projectSelectorField,
    withProjectSelector: withScopedProjectSelector,
    buildAgentActor: (args) => buildAgentActor(args, getDetectedHarness),
    runRoutedMutation: (projectSelector, outputSchema, fn) =>
      runRoutedMutation(router, projectSelector, outputSchema, onEvent, fn),
    mutationAnnotations: MUTATION_ANNOTATIONS,
    compressDescription: compressHint,
  });
}
