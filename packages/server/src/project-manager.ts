import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  ReviewDecisionSchema,
  SqliteStore,
  errors,
  inferProjectName,
  loadPathMappingsFromEnv,
  loadProjectsRegistry,
  readBatesEnv,
  registerProject,
  renameProject as renameProjectInRegistry,
  resolveProjectLocalPaths,
  setActiveProject,
  translateHostToContainerPath,
  unregisterProject,
  type ActorContext,
  type CardColumn,
  type ColumnCounts,
  type EventRecord,
  type GitReceiptVerifierOptions,
  type PathMapping,
  type Priority,
  type ProjectEntry,
  type ProjectsRegistry,
  type RemoteGitConfig,
  type ReviewVerdict,
  type Store,
} from '@bates/core';
import {
  DefaultPolicyEvaluator,
  DecisionLifecycleService,
  detectAgentInstructionTargets,
  resolveProjectRootFromInput,
  syncHarnessInstructionFiles,
} from '@bates/policy';
import { ArtifactStorage } from './artifacts.js';
import {
  DEFAULT_SSE_KEEPALIVE_MS,
  SseHub,
  formatSseCustomEvent,
  formatSseHelloEvent,
} from './sse.js';

export const DEFAULT_WAL_POLL_INTERVAL_MS = 400;
export const DEFAULT_LEASE_SWEEP_INTERVAL_MS = 30_000;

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
  synced_instruction_files?: string[] | undefined;
}

export interface SwitchProjectResult {
  active_project_id: string;
  project: ProjectEntry;
}

export interface RenameProjectResult {
  registry: ProjectsRegistry;
  project: ProjectEntry;
}

export interface ProjectDetailsResult {
  project: ProjectEntry;
  is_active: boolean;
  is_open: boolean;
  repo_exists: boolean;
  db_exists: boolean;
  db_size_bytes: number | null;
  card_counts: ColumnCounts | null;
  active_agent_count: number;
  pending_decision_count: number;
  detected_dot_folders: string[];
  detected_agent_files: string[];
}

export interface SyncProjectInstructionsResult {
  project_id: string;
  repo_path: string;
  updated_files: string[];
  bytes_by_file: Record<string, number>;
}

export interface DiscoveredWorkspaceCandidate {
  repo_path: string;
  name: string;
  already_registered: boolean;
  existing_project_id: string | null;
  has_bates_db: boolean;
}

export interface WorkspaceDiscoveryResult {
  roots: string[];
  candidates: DiscoveredWorkspaceCandidate[];
}

export type InboxAttentionType = 'waiting_for_human' | 'review' | 'proposed';

export interface InboxItem {
  project_id: string;
  project_name: string;
  card_id: string;
  display_id: string | null;
  title: string;
  column: CardColumn;
  priority: Priority;
  rank?: string | undefined;
  version?: number | undefined;
  attention_type: InboxAttentionType;
  active_lease_agent_id: string | null;
  review_verdict: ReviewVerdict | null;
  question_text: string | null;
  asked_at: string | null;
  asked_by: string | null;
  started_by: string | null;
  updated_at: string;
  created_at: string;
}

export interface InboxResponse {
  items: InboxItem[];
  counts: {
    total: number;
    waiting_for_human: number;
    review: number;
    proposed: number;
  };
  projects_scanned: number;
}

export interface CloseProjectResult {
  closed_project: ProjectEntry;
  active_project_id: string | null;
  db_preserved: boolean;
  registry: ProjectsRegistry;
}

export type CrossBoardInboxEventName =
  | 'proposal_created'
  | 'task_started'
  | 'task_finished'
  | 'agent_asked';

export interface CrossBoardInboxEventPayload {
  kind: CrossBoardInboxEventName | string;
  project_id: string;
  project_name: string;
  card_id: string;
  display_id: string | null;
  title: string | null;
  column: string | null;
  question_text: string | null;
  started_by: string | null;
  actor_id: string;
  event_type: string;
  seq: number;
  created_at: string;
  event: EventRecord;
}

interface CrossBoardSseClient {
  res: ServerResponse;
  closed: boolean;
}

function safeParseJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || raw.trim().length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function readStringField(
  obj: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!obj) return null;
  const val = obj[key];
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function extractInboxReviewVerdict(
  metadataJson: string | null | undefined,
): ReviewVerdict | null {
  const metadata = safeParseJsonObject(metadataJson);
  if (!metadata) {
    return null;
  }
  const parsed = ReviewDecisionSchema.safeParse(metadata.review_decision);
  return parsed.success ? parsed.data.verdict : null;
}

function classifyCrossBoardEvent(
  event: EventRecord,
  afterObj: Record<string, unknown> | null,
  beforeObj: Record<string, unknown> | null,
): CrossBoardInboxEventName | null {
  const afterCol = readStringField(afterObj, 'column');
  const beforeCol = readStringField(beforeObj, 'column');

  if (event.event_type === 'card.asked') {
    return 'agent_asked';
  }
  if (
    event.event_type === 'proposal.proposed' ||
    event.event_type === 'card.proposed' ||
    (event.event_type === 'card.created' && afterCol === 'backlog')
  ) {
    return 'proposal_created';
  }
  if (
    event.event_type === 'card.claimed' ||
    ((event.event_type === 'card.moved' || event.event_type === 'card.updated') &&
      afterCol === 'in_progress' &&
      beforeCol !== 'in_progress')
  ) {
    return 'task_started';
  }
  if (
    event.event_type === 'card.review_requested' ||
    event.event_type === 'card.completed' ||
    ((event.event_type === 'card.moved' || event.event_type === 'card.updated') &&
      (afterCol === 'review' || afterCol === 'done') &&
      beforeCol !== afterCol)
  ) {
    return 'task_finished';
  }
  return null;
}

export const DEFAULT_WORKSPACES_ROOT = '/workspaces' as const;
const MAX_WORKSPACE_SCAN_DEPTH = 2;

async function isDirectorySafe(targetPath: string): Promise<boolean> {
  if (targetPath.length === 0) {
    return false;
  }
  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function isFileSafe(targetPath: string): Promise<boolean> {
  if (targetPath.length === 0) {
    return false;
  }
  try {
    const stat = await fs.stat(targetPath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function hasGitMarker(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(path.join(dirPath, '.git'));
    return stat.isDirectory() || stat.isFile() || stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function parseWorkspaceRootsEnv(raw: string | undefined): string[] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  const separator = path.delimiter === ':' ? /[,;:]/ : /[,;]/;
  const parsed: string[] = [];
  const seen = new Set<string>();
  for (const part of trimmed.split(separator)) {
    const cleaned = part.trim();
    if (cleaned.length === 0) {
      continue;
    }
    const resolved = path.resolve(cleaned);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      parsed.push(resolved);
    }
  }
  return parsed;
}

/**
 * Discovers Git repositories under configured workspace roots (`BATES_WORKSPACES_ROOTS`
 * with `BUREAUHAUS_WORKSPACES_ROOTS` fallback, or `/workspaces` when present) at shallow depth `<= 2`, matching them against `registry`.
 */
export async function discoverWorkspaceProjects(
  roots?: string[],
  registry?: ProjectsRegistry,
): Promise<WorkspaceDiscoveryResult> {
  const configuredRoots =
    roots !== undefined
      ? Array.from(
          new Set(
            roots
              .map((root) => root.trim())
              .filter((root) => root.length > 0)
              .map((root) => path.resolve(root)),
          ),
        )
      : (parseWorkspaceRootsEnv(
          readBatesEnv('BATES_WORKSPACES_ROOTS', 'BUREAUHAUS_WORKSPACES_ROOTS'),
        ) ?? [
          DEFAULT_WORKSPACES_ROOT,
        ]);

  const existingRoots: string[] = [];
  for (const root of configuredRoots) {
    if (await isDirectorySafe(root)) {
      existingRoots.push(root);
    }
  }

  if (existingRoots.length === 0) {
    return { roots: [], candidates: [] };
  }

  const effectiveRegistry = registry ?? (await loadProjectsRegistry());
  const registeredByPath = new Map<string, ProjectEntry>();
  for (const entry of effectiveRegistry.projects) {
    registeredByPath.set(path.resolve(entry.repo_path), entry);
  }

  const seenCandidates = new Set<string>();
  const visitedRealDirs = new Set<string>();
  const discoveredPaths: string[] = [];

  const scanDir = async (dirPath: string, depth: number): Promise<void> => {
    const resolvedDir = path.resolve(dirPath);
    let realDir = resolvedDir;
    try {
      realDir = await fs.realpath(resolvedDir);
    } catch {
      return;
    }
    if (visitedRealDirs.has(realDir)) {
      return;
    }
    visitedRealDirs.add(realDir);

    if (await hasGitMarker(resolvedDir)) {
      if (!seenCandidates.has(resolvedDir)) {
        seenCandidates.add(resolvedDir);
        discoveredPaths.push(resolvedDir);
      }
      return;
    }

    if (depth >= MAX_WORKSPACE_SCAN_DEPTH) {
      return;
    }

    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(resolvedDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
        continue;
      }
      const childPath = path.join(resolvedDir, entry.name);
      const isDir =
        entry.isDirectory() ||
        (entry.isSymbolicLink() && (await isDirectorySafe(childPath)));
      if (!isDir) {
        continue;
      }
      await scanDir(childPath, depth + 1);
    }
  };

  for (const root of existingRoots) {
    await scanDir(root, 0);
  }

  const candidates: DiscoveredWorkspaceCandidate[] = [];
  for (const repoPath of discoveredPaths) {
    const existing = registeredByPath.get(repoPath);
    const hasBatesDb =
      (await isFileSafe(path.join(repoPath, '.bates', 'bates.db'))) ||
      (await isFileSafe(path.join(repoPath, '.bureauhaus', 'bureauhaus.db')));
    candidates.push({
      repo_path: repoPath,
      name: existing?.name ?? inferProjectName(repoPath),
      already_registered: existing !== undefined,
      existing_project_id: existing?.id ?? null,
      has_bates_db: hasBatesDb,
    });
  }

  candidates.sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    return byName !== 0 ? byName : a.repo_path.localeCompare(b.repo_path);
  });

  return {
    roots: existingRoots,
    candidates,
  };
}

export interface ProjectStoreManagerOptions {
  store: Store;
  artifactsDir: string;
  maxArtifactBytes: number;
  keepaliveIntervalMs?: number | undefined;
  walPollIntervalMs?: number | undefined;
  leaseSweepIntervalMs?: number | undefined;
  serverVersion?: string | undefined;
  uiBuildId?: string | undefined;
  defaultActor: ActorContext;
  enableProjectRegistry?: boolean | undefined;
  projectsRegistryPath?: string | undefined;
  defaultProjectId?: string | undefined;
  defaultProjectName?: string | undefined;
  defaultRepoPath?: string | undefined;
  defaultDbPath?: string | undefined;
  mcpHandler?: McpHttpHandler | undefined;
  mcpHandlerFactory?: ProjectMcpHandlerFactory | undefined;
  pathMappings?: readonly PathMapping[] | undefined;
  workspaceRoots?: string[] | undefined;
  attestationSecret?: string | undefined;
  remoteGit?: RemoteGitConfig | undefined;
}

function normalizeOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function resolveProjectVerifierOptions(options: {
  pathMappings?: readonly PathMapping[] | undefined;
  attestationSecret?: string | undefined;
  remoteGit?: RemoteGitConfig | undefined;
}): GitReceiptVerifierOptions | undefined {
  const pathMappings = options.pathMappings ?? loadPathMappingsFromEnv();
  const attestationSecret =
    options.attestationSecret !== undefined
      ? normalizeOptional(options.attestationSecret)
      : normalizeOptional(
          readBatesEnv('BATES_ATTESTATION_SECRET', 'BUREAUHAUS_ATTESTATION_SECRET'),
        );
  const mirrorsDir =
    normalizeOptional(options.remoteGit?.mirrorsDir) ??
    normalizeOptional(readBatesEnv('BATES_MIRRORS_DIR', 'BUREAUHAUS_MIRRORS_DIR'));
  const githubToken =
    normalizeOptional(options.remoteGit?.githubToken) ??
    normalizeOptional(readBatesEnv('BATES_GITHUB_TOKEN', 'BUREAUHAUS_GITHUB_TOKEN')) ??
    normalizeOptional(process.env.GITHUB_TOKEN);

  const remoteGit: RemoteGitConfig | undefined =
    options.remoteGit !== undefined || mirrorsDir !== undefined || githubToken !== undefined
      ? {
          ...options.remoteGit,
          ...(mirrorsDir !== undefined ? { mirrorsDir } : {}),
          ...(githubToken !== undefined ? { githubToken } : {}),
        }
      : undefined;

  if (
    pathMappings.length === 0 &&
    attestationSecret === undefined &&
    remoteGit === undefined
  ) {
    return undefined;
  }

  return {
    ...(pathMappings.length > 0 ? { pathMappings } : {}),
    ...(attestationSecret !== undefined ? { attestationSecret } : {}),
    ...(remoteGit !== undefined ? { remoteGit } : {}),
  };
}

function openSqliteProjectStore(
  dbPath: string,
  verifierOptions?: GitReceiptVerifierOptions,
): SqliteStore {
  return new SqliteStore(dbPath, {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(verifierOptions),
    policy_evaluator: new DefaultPolicyEvaluator(),
  });
}

function extractHeaderProjectId(req: IncomingMessage): string | undefined {
  const raw = req.headers['x-bates-project'] ?? req.headers['x-bureauhaus-project'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return normalizeOptional(first);
}

interface WalTailerState {
  lastSeenEventSeq: number | null;
  initPromise: Promise<void> | null;
  polling: boolean;
  stopped: boolean;
  timer: NodeJS.Timeout | null;
}

interface RegistrySignature {
  full: string;
  projectsKey: string;
  activeProjectId: string | null;
}

function computeRegistrySignature(registry: ProjectsRegistry): RegistrySignature {
  return {
    full: JSON.stringify({
      active_project_id: registry.active_project_id,
      projects: registry.projects,
    }),
    projectsKey: JSON.stringify(
      registry.projects.map((entry) => ({
        id: entry.id,
        name: entry.name,
        repo_path: entry.repo_path,
        db_path: entry.db_path,
        artifacts_dir: entry.artifacts_dir,
      })),
    ),
    activeProjectId: registry.active_project_id,
  };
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
  private readonly walPollIntervalMs: number;
  private readonly leaseSweepIntervalMs: number;
  private readonly serverVersion: string | undefined;
  private readonly uiBuildId: string | undefined;
  private readonly defaultActor: ActorContext;
  private readonly hasExplicitDefaultRepo: boolean;
  private readonly defaultContext: ProjectContext;
  private readonly defaultCreatedAt: string;
  private readonly openedContexts = new Map<string, ProjectContext>();
  private readonly contextNameUpdaters = new WeakMap<
    ProjectContext,
    (nextName: string) => void
  >();
  private readonly tailers = new Map<ProjectContext, WalTailerState>();
  private readonly mcpHandlerFactory: ProjectMcpHandlerFactory | undefined;
  private readonly pathMappings: readonly PathMapping[] | undefined;
  private readonly workspaceRoots: string[] | undefined;
  private readonly verifierOptions: GitReceiptVerifierOptions | undefined;
  private defaultSeeded = false;
  private lastRegistrySignature: string | null = null;
  private lastRegistryProjectsKey: string | null = null;
  private lastActiveProjectId: string | null = null;
  private registryInitPromise: Promise<void> | null = null;
  private registryPollTimer: NodeJS.Timeout | null = null;
  private registryPolling = false;
  private leaseSweepTimer: NodeJS.Timeout | null = null;
  private leaseSweeping = false;
  private readonly crossBoardClients = new Set<CrossBoardSseClient>();
  private crossBoardKeepaliveTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(options: ProjectStoreManagerOptions) {
    this.useRegistry =
      options.enableProjectRegistry !== false &&
      (options.enableProjectRegistry === true ||
        options.projectsRegistryPath !== undefined);
    this.projectsRegistryPath = normalizeOptional(options.projectsRegistryPath);
    this.maxArtifactBytes = options.maxArtifactBytes;
    this.keepaliveIntervalMs = options.keepaliveIntervalMs;
    this.walPollIntervalMs =
      options.walPollIntervalMs !== undefined &&
      Number.isFinite(options.walPollIntervalMs)
        ? options.walPollIntervalMs
        : DEFAULT_WAL_POLL_INTERVAL_MS;
    this.leaseSweepIntervalMs =
      options.leaseSweepIntervalMs !== undefined &&
      Number.isFinite(options.leaseSweepIntervalMs)
        ? options.leaseSweepIntervalMs
        : DEFAULT_LEASE_SWEEP_INTERVAL_MS;
    this.serverVersion = options.serverVersion;
    this.uiBuildId = options.uiBuildId;
    this.defaultActor = options.defaultActor;
    this.mcpHandlerFactory = options.mcpHandlerFactory;
    this.pathMappings = options.pathMappings;
    this.workspaceRoots = options.workspaceRoots;
    this.verifierOptions = resolveProjectVerifierOptions({
      pathMappings: options.pathMappings,
      attestationSecret: options.attestationSecret,
      remoteGit: options.remoteGit,
    });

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
          ? resolveProjectLocalPaths(defaultRepoPath).dbPath
          : '';
    const defaultArtifactsDir = path.resolve(options.artifactsDir);

    this.defaultCreatedAt = new Date().toISOString();
    this.defaultContext = this.createProjectContext({
      id: defaultId,
      name: defaultName,
      repoPath: defaultRepoPath,
      dbPath: defaultDbPath,
      artifactsDir: defaultArtifactsDir,
      store: options.store,
      ownsStore: false,
      initialMcpHandler: options.mcpHandler,
    });
    this.openedContexts.set(defaultId, this.defaultContext);

    if (this.useRegistry && this.walPollIntervalMs > 0) {
      this.startRegistryWatcher();
    }
    if (this.leaseSweepIntervalMs > 0) {
      this.startLeaseSweeper();
    }
  }

  private recordRegistryState(
    registry: ProjectsRegistry,
    precomputed?: RegistrySignature,
  ): void {
    const sig = precomputed ?? computeRegistrySignature(registry);
    this.lastRegistrySignature = sig.full;
    this.lastRegistryProjectsKey = sig.projectsKey;
    this.lastActiveProjectId = sig.activeProjectId;
  }

  private hasCrossBoardSseClients(): boolean {
    return this.crossBoardClients.size > 0;
  }

  private hasAnySseClients(): boolean {
    if (this.crossBoardClients.size > 0) {
      return true;
    }
    for (const ctx of this.openedContexts.values()) {
      if (ctx.sseHub.getClientCount() > 0) {
        return true;
      }
    }
    return false;
  }

  private removeCrossBoardClient(client: CrossBoardSseClient): void {
    if (client.closed) {
      return;
    }
    client.closed = true;
    this.crossBoardClients.delete(client);
    if (this.crossBoardClients.size === 0 && this.crossBoardKeepaliveTimer !== null) {
      clearInterval(this.crossBoardKeepaliveTimer);
      this.crossBoardKeepaliveTimer = null;
    }
  }

  private writeCrossBoardFrame(client: CrossBoardSseClient, frame: string): boolean {
    if (client.closed || client.res.writableEnded || client.res.destroyed) {
      this.removeCrossBoardClient(client);
      return false;
    }
    try {
      client.res.write(frame);
      return true;
    } catch {
      this.removeCrossBoardClient(client);
      return false;
    }
  }

  private broadcastCrossBoardFrame(eventType: string, payload: unknown): void {
    if (this.closed || this.crossBoardClients.size === 0) {
      return;
    }
    const frame = formatSseCustomEvent(eventType, payload);
    for (const client of this.crossBoardClients) {
      this.writeCrossBoardFrame(client, frame);
    }
  }

  private broadcastCrossBoardEvent(ctx: ProjectContext, event: EventRecord): void {
    if (this.closed || this.crossBoardClients.size === 0) {
      return;
    }
    const afterObj = safeParseJsonObject(event.after_json);
    const beforeObj = safeParseJsonObject(event.before_json);
    const payloadObj = safeParseJsonObject(event.payload_json);

    const semanticName = classifyCrossBoardEvent(event, afterObj, beforeObj);
    const cardId =
      readStringField(afterObj, 'id') ??
      readStringField(payloadObj, 'card_id') ??
      event.entity_id;
    const payload: CrossBoardInboxEventPayload = {
      kind: semanticName ?? event.event_type,
      project_id: ctx.id,
      project_name: ctx.name,
      card_id: cardId,
      display_id:
        readStringField(afterObj, 'display_id') ??
        readStringField(payloadObj, 'display_id'),
      title:
        readStringField(afterObj, 'title') ??
        readStringField(payloadObj, 'title'),
      column:
        readStringField(afterObj, 'column') ??
        readStringField(payloadObj, 'column'),
      question_text:
        readStringField(afterObj, 'question_text') ??
        readStringField(payloadObj, 'question_text') ??
        readStringField(payloadObj, 'question'),
      started_by:
        readStringField(afterObj, 'started_by') ??
        readStringField(payloadObj, 'started_by'),
      actor_id: event.actor_id,
      event_type: event.event_type,
      seq: event.seq,
      created_at: event.created_at,
      event,
    };

    if (semanticName !== null) {
      this.broadcastCrossBoardFrame(semanticName, payload);
    }
    if (
      event.entity_type === 'card' ||
      event.entity_type === 'task_note' ||
      event.event_type.startsWith('proposal.')
    ) {
      this.broadcastCrossBoardFrame('inbox.update', payload);
    }
  }

  private broadcastRegistryEvent(
    eventType: 'projects.changed' | 'project.switched',
    payload: Record<string, unknown>,
  ): void {
    const seenHubs = new Set<SseHub>();
    const enrichedPayload = {
      event_type: eventType,
      ...payload,
      timestamp: new Date().toISOString(),
    };
    for (const ctx of this.openedContexts.values()) {
      if (seenHubs.has(ctx.sseHub)) {
        continue;
      }
      seenHubs.add(ctx.sseHub);
      ctx.sseHub.broadcastCustomEvent(eventType, enrichedPayload);
    }
    this.broadcastCrossBoardFrame(eventType, enrichedPayload);
  }

  private startRegistryWatcher(): void {
    this.registryInitPromise = Promise.resolve()
      .then(() => loadProjectsRegistry(this.projectsRegistryPath))
      .then((registry) => {
        if (!this.closed && this.lastRegistrySignature === null) {
          this.recordRegistryState(registry);
        }
      })
      .catch(() => undefined);

    this.registryPollTimer = setInterval(() => {
      void this.pollRegistry();
    }, this.walPollIntervalMs);
    this.registryPollTimer.unref();
  }

  private async pollRegistry(): Promise<void> {
    if (this.closed || this.registryPolling || !this.hasAnySseClients()) {
      return;
    }
    this.registryPolling = true;
    try {
      if (this.registryInitPromise !== null) {
        await this.registryInitPromise;
        this.registryInitPromise = null;
      }
      if (this.closed || !this.hasAnySseClients()) {
        return;
      }

      const registry = await loadProjectsRegistry(this.projectsRegistryPath);
      if (this.closed) {
        return;
      }

      const nextSig = computeRegistrySignature(registry);
      if (this.lastRegistrySignature === null) {
        this.recordRegistryState(registry, nextSig);
        return;
      }

      if (nextSig.full === this.lastRegistrySignature) {
        return;
      }

      if (nextSig.projectsKey !== this.lastRegistryProjectsKey) {
        this.broadcastRegistryEvent('projects.changed', {
          active_project_id: registry.active_project_id,
          projects: registry.projects,
          source: 'external',
        });
      } else if (nextSig.activeProjectId !== this.lastActiveProjectId) {
        const activeProject =
          registry.projects.find((entry) => entry.id === registry.active_project_id) ??
          null;
        this.broadcastRegistryEvent('project.switched', {
          active_project_id: registry.active_project_id,
          project: activeProject,
          projects: registry.projects,
          source: 'external',
        });
      } else {
        this.broadcastRegistryEvent('projects.changed', {
          active_project_id: registry.active_project_id,
          projects: registry.projects,
          source: 'external',
        });
      }

      this.recordRegistryState(registry, nextSig);
    } catch {
      // Keep registry watcher resilient across transient mid-write or I/O errors
    } finally {
      this.registryPolling = false;
    }
  }

  private createProjectContext(params: {
    id: string;
    name: string;
    repoPath: string;
    dbPath: string;
    artifactsDir: string;
    store: Store;
    ownsStore: boolean;
    initialMcpHandler?: McpHttpHandler | undefined;
  }): ProjectContext {
    const tailerState: WalTailerState = {
      lastSeenEventSeq: null,
      initPromise: null,
      polling: false,
      stopped: false,
      timer: null,
    };

    const sseHub = new SseHub({
      store: params.store,
      keepaliveIntervalMs: this.keepaliveIntervalMs,
      serverVersion: this.serverVersion,
      uiBuildId: this.uiBuildId,
      onBroadcast: (event) => {
        if (
          tailerState.lastSeenEventSeq === null ||
          event.seq > tailerState.lastSeenEventSeq
        ) {
          tailerState.lastSeenEventSeq = event.seq;
        }
        this.broadcastCrossBoardEvent(ctx, event);
      },
    });
    const artifacts = new ArtifactStorage(params.artifactsDir, {
      maxBytes: this.maxArtifactBytes,
    });
    const decisionLifecycle = new DecisionLifecycleService(params.store);

    let currentName = params.name;
    let cachedMcpHandler: McpHttpHandler | undefined = params.initialMcpHandler;
    const getMcpHandler = (): McpHttpHandler | undefined => {
      if (cachedMcpHandler === undefined && this.mcpHandlerFactory !== undefined) {
        cachedMcpHandler = this.mcpHandlerFactory(params.store, sseHub);
      }
      return cachedMcpHandler;
    };

    const ctx: ProjectContext = {
      id: params.id,
      get name() {
        return currentName;
      },
      repoPath: params.repoPath,
      dbPath: params.dbPath,
      artifactsDir: params.artifactsDir,
      store: params.store,
      artifacts,
      sseHub,
      decisionLifecycle,
      ownsStore: params.ownsStore,
      getMcpHandler,
    };

    this.contextNameUpdaters.set(ctx, (nextName: string) => {
      currentName = nextName;
    });
    this.startWalTailer(ctx, tailerState);
    return ctx;
  }

  private startWalTailer(ctx: ProjectContext, state: WalTailerState): void {
    this.tailers.set(ctx, state);
    if (this.walPollIntervalMs <= 0) {
      return;
    }

    state.initPromise = Promise.resolve()
      .then(() => ctx.store.getLatestEventSeq())
      .then((seq) => {
        if (!state.stopped) {
          state.lastSeenEventSeq = Math.max(
            state.lastSeenEventSeq ?? 0,
            seq,
            ctx.sseHub.getLastBroadcastSeq(),
          );
        }
      })
      .catch(() => undefined);

    state.timer = setInterval(() => {
      void this.pollWalForContext(ctx, state);
    }, this.walPollIntervalMs);
    state.timer.unref();
  }

  private stopWalTailer(ctx: ProjectContext): void {
    const state = this.tailers.get(ctx);
    if (state === undefined) {
      return;
    }
    state.stopped = true;
    if (state.timer !== null) {
      clearInterval(state.timer);
      state.timer = null;
    }
    this.tailers.delete(ctx);
  }

  private async pollWalForContext(
    ctx: ProjectContext,
    state: WalTailerState,
  ): Promise<void> {
    if (state.stopped || state.polling) {
      return;
    }
    if (ctx.sseHub.getClientCount() <= 0 && !this.hasCrossBoardSseClients()) {
      return;
    }
    state.polling = true;
    try {
      if (state.initPromise !== null) {
        await state.initPromise;
        state.initPromise = null;
      }
      if (state.stopped || (ctx.sseHub.getClientCount() <= 0 && !this.hasCrossBoardSseClients())) {
        return;
      }
      if (state.lastSeenEventSeq === null) {
        state.lastSeenEventSeq = Math.max(
          await ctx.store.getLatestEventSeq(),
          ctx.sseHub.getLastBroadcastSeq(),
        );
        return;
      }
      const sinceSeq = Math.max(
        state.lastSeenEventSeq,
        ctx.sseHub.getLastBroadcastSeq(),
      );
      const events = await ctx.store.listEventsSince(sinceSeq);
      if (state.stopped) {
        return;
      }
      if (events.length > 0) {
        const sorted = [...events].sort((a, b) => a.seq - b.seq);
        for (const event of sorted) {
          if (event.seq > state.lastSeenEventSeq) {
            state.lastSeenEventSeq = event.seq;
          }
          ctx.sseHub.broadcast(event);
        }
      } else if (sinceSeq > state.lastSeenEventSeq) {
        state.lastSeenEventSeq = sinceSeq;
      }
    } catch {
      // Keep WAL tailer resilient across transient SQLite busy errors or shutdown races
    } finally {
      state.polling = false;
    }
  }

  getDefaultContext(): ProjectContext {
    return this.defaultContext;
  }

  listContexts(): ProjectContext[] {
    return Array.from(new Set(this.openedContexts.values()));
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
    if (this.registryInitPromise !== null) {
      await this.registryInitPromise;
      this.registryInitPromise = null;
    }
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
        this.recordRegistryState(registry);
      } else if (this.lastRegistrySignature === null) {
        this.recordRegistryState(registry);
      }
    } else if (this.lastRegistrySignature === null) {
      this.recordRegistryState(registry);
    }
    return registry;
  }

  private async createChildContext(entry: ProjectEntry): Promise<ProjectContext> {
    await fs.mkdir(entry.artifacts_dir, { recursive: true });
    const store = openSqliteProjectStore(entry.db_path, this.verifierOptions);
    return this.createProjectContext({
      id: entry.id,
      name: entry.name,
      repoPath: path.resolve(entry.repo_path),
      dbPath: path.resolve(entry.db_path),
      artifactsDir: path.resolve(entry.artifacts_dir),
      store,
      ownsStore: true,
    });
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

  async discoverProjects(): Promise<WorkspaceDiscoveryResult> {
    const registry: ProjectsRegistry = this.useRegistry
      ? await this.loadSyncedRegistry()
      : {
          version: 1,
          active_project_id: this.defaultContext.id,
          projects:
            this.defaultContext.repoPath.length > 0
              ? [this.defaultProjectEntry()]
              : [],
        };
    return discoverWorkspaceProjects(this.workspaceRoots, registry);
  }

  private async bestEffortSyncDetectedInstructions(
    repoPath: string,
    store: Store,
  ): Promise<string[] | undefined> {
    try {
      const detected = detectAgentInstructionTargets(repoPath);
      if (
        detected.detectedDotFolders.length === 0 &&
        detected.existingFiles.length === 0
      ) {
        return undefined;
      }
      const activeDecisions = await store.listDecisions({ status: 'active' });
      const syncResult = syncHarnessInstructionFiles(repoPath, activeDecisions);
      return syncResult.updatedFiles;
    } catch {
      return undefined;
    }
  }

  async addProject(input: AddProjectInput): Promise<AddProjectResult> {
    if (!this.useRegistry) {
      throw errors.validation(
        'Multi-project registry is disabled on this server instance',
      );
    }

    await this.loadSyncedRegistry();

    const rawRepoInput = input.repo_path.trim();
    let resolvedRepoPath = path.resolve(rawRepoInput);
    let repoStat: fsSync.Stats;
    try {
      repoStat = await fs.stat(resolvedRepoPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        const mappings = this.pathMappings ?? loadPathMappingsFromEnv();
        const mapped = translateHostToContainerPath(rawRepoInput, mappings);
        if (mapped === null) {
          throw errors.validation(
            `Repository path does not exist: "${resolvedRepoPath}"`,
            { repo_path: resolvedRepoPath },
          );
        }
        const mappedResolved = path.resolve(mapped.translated);
        try {
          repoStat = await fs.stat(mappedResolved);
          resolvedRepoPath = mappedResolved;
        } catch (mappedError) {
          if ((mappedError as NodeJS.ErrnoException)?.code === 'ENOENT') {
            throw errors.validation(
              `Repository path does not exist: "${resolvedRepoPath}"`,
              { repo_path: resolvedRepoPath },
            );
          }
          throw mappedError;
        }
      } else {
        throw error;
      }
    }

    if (repoStat.isFile()) {
      resolvedRepoPath = resolveProjectRootFromInput(resolvedRepoPath).rootDir;
    } else if (!repoStat.isDirectory()) {
      throw errors.validation(
        `Repository path is not a directory: "${resolvedRepoPath}"`,
        { repo_path: resolvedRepoPath },
      );
    }

    const defaultLocal = resolveProjectLocalPaths(resolvedRepoPath);
    const dbPath =
      normalizeOptional(input.db_path) !== undefined
        ? path.resolve(input.db_path!.trim())
        : defaultLocal.dbPath;
    const artifactsDir =
      normalizeOptional(input.artifacts_dir) !== undefined
        ? path.resolve(input.artifacts_dir!.trim())
        : defaultLocal.artifactsDir;

    const dbExists = fsSync.existsSync(dbPath);
    if (!dbExists && input.auto_init === false) {
      throw errors.validation(
        `Bates database does not exist at "${dbPath}" and auto_init is false`,
        { db_path: dbPath },
      );
    }

    const projectName =
      normalizeOptional(input.name) ?? inferProjectName(resolvedRepoPath);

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
      this.recordRegistryState(registry);
      this.broadcastRegistryEvent('projects.changed', {
        active_project_id: registry.active_project_id,
        project,
        projects: registry.projects,
        source: 'api',
      });
      const syncedFiles = await this.bestEffortSyncDetectedInstructions(
        resolvedRepoPath,
        this.defaultContext.store,
      );
      return {
        project,
        registry,
        ...(syncedFiles ? { synced_instruction_files: syncedFiles } : {}),
      };
    }

    await fs.mkdir(artifactsDir, { recursive: true });
    const store = openSqliteProjectStore(dbPath, this.verifierOptions);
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
        this.openedContexts.set(
          project.id,
          this.createProjectContext({
            id: project.id,
            name: project.name,
            repoPath: resolvedRepoPath,
            dbPath,
            artifactsDir,
            store,
            ownsStore: true,
          }),
        );
      } else {
        await store.close();
      }

      this.recordRegistryState(registry);
      this.broadcastRegistryEvent('projects.changed', {
        active_project_id: registry.active_project_id,
        project,
        projects: registry.projects,
        source: 'api',
      });

      const activeStore = this.openedContexts.get(project.id)?.store ?? store;
      const syncedFiles = await this.bestEffortSyncDetectedInstructions(
        resolvedRepoPath,
        activeStore,
      );
      return {
        project,
        registry,
        ...(syncedFiles ? { synced_instruction_files: syncedFiles } : {}),
      };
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
    this.recordRegistryState(registry);
    this.broadcastRegistryEvent('project.switched', {
      active_project_id: registry.active_project_id ?? project.id,
      project,
      projects: registry.projects,
      source: 'api',
    });

    return {
      active_project_id: registry.active_project_id ?? project.id,
      project,
    };
  }

  async renameProject(
    projectId: string,
    name: string,
  ): Promise<RenameProjectResult> {
    if (!this.useRegistry) {
      throw errors.validation(
        'Multi-project registry is disabled on this server instance',
      );
    }

    const normalizedId = normalizeOptional(projectId);
    if (normalizedId === undefined) {
      throw errors.validation('project_id must be a non-empty string');
    }

    const normalizedName = normalizeOptional(name);
    if (normalizedName === undefined) {
      throw errors.validation('Project name must be a non-empty string');
    }

    await this.loadSyncedRegistry();
    const { registry, project } = await renameProjectInRegistry(
      normalizedId,
      normalizedName,
      this.projectsRegistryPath,
    );

    const existingCtx =
      this.openedContexts.get(project.id) ??
      (this.matchesDefaultEntry(project) ? this.defaultContext : undefined);

    if (existingCtx !== undefined) {
      this.contextNameUpdaters.get(existingCtx)?.(project.name);
      const meta = await existingCtx.store.getBoardMeta();
      if (meta !== null) {
        await existingCtx.store.upsertBoardMeta(
          { id: 'default', name: project.name },
          this.defaultActor,
        );
      }
    } else if (project.db_path.length > 0 && fsSync.existsSync(project.db_path)) {
      const ctx = await this.getOrOpenContext(project);
      this.contextNameUpdaters.get(ctx)?.(project.name);
      const meta = await ctx.store.getBoardMeta();
      if (meta !== null) {
        await ctx.store.upsertBoardMeta(
          { id: 'default', name: project.name },
          this.defaultActor,
        );
      }
    }

    this.recordRegistryState(registry);
    this.broadcastRegistryEvent('projects.changed', {
      active_project_id: registry.active_project_id,
      project,
      projects: registry.projects,
      source: 'api',
    });

    return { registry, project };
  }

  async getProjectDetails(projectId: string): Promise<ProjectDetailsResult> {
    const normalizedId = normalizeOptional(projectId);
    if (normalizedId === undefined) {
      throw errors.validation('project_id must be a non-empty string');
    }

    let entry: ProjectEntry;
    let isActive: boolean;
    let isOpen: boolean;

    if (!this.useRegistry) {
      if (normalizedId !== this.defaultContext.id) {
        throw errors.notFound(`Project "${normalizedId}" is not registered`, {
          project_id: normalizedId,
        });
      }
      entry = this.defaultProjectEntry();
      isActive = true;
      isOpen = true;
    } else {
      const registry = await this.loadSyncedRegistry();
      const found = registry.projects.find((item) => item.id === normalizedId);
      if (!found) {
        throw errors.notFound(`Project "${normalizedId}" is not registered`, {
          project_id: normalizedId,
        });
      }
      entry = found;
      isActive = registry.active_project_id === entry.id;
      isOpen =
        this.openedContexts.has(entry.id) || this.matchesDefaultEntry(entry);
    }

    const repoExists = await isDirectorySafe(entry.repo_path);

    let dbExists = false;
    let dbSizeBytes: number | null = null;
    if (entry.db_path.length > 0) {
      try {
        const dbStat = await fs.stat(entry.db_path);
        if (dbStat.isFile()) {
          dbExists = true;
          dbSizeBytes = dbStat.size;
        }
      } catch {
        // DB file does not exist yet
      }
    }

    let cardCounts: ColumnCounts | null = null;
    let activeAgentCount = 0;
    let pendingDecisionCount = 0;

    const existingCtx =
      this.openedContexts.get(entry.id) ??
      (this.matchesDefaultEntry(entry) ? this.defaultContext : undefined);

    if (existingCtx !== undefined) {
      const snapshot = await existingCtx.store.getBoardSnapshot();
      cardCounts = snapshot.counts;
      activeAgentCount = snapshot.active_agents.length;
      pendingDecisionCount = snapshot.pending_decisions?.length ?? 0;
    } else if (dbExists) {
      const transientStore = openSqliteProjectStore(entry.db_path, this.verifierOptions);
      try {
        const snapshot = await transientStore.getBoardSnapshot();
        cardCounts = snapshot.counts;
        activeAgentCount = snapshot.active_agents.length;
        pendingDecisionCount = snapshot.pending_decisions?.length ?? 0;
      } finally {
        await transientStore.close();
      }
    }

    const detected = repoExists
      ? detectAgentInstructionTargets(entry.repo_path)
      : null;
    const detectedDotFolders = detected ? [...detected.detectedDotFolders] : [];
    const detectedAgentFiles = detected
      ? Array.from(
          new Set<string>([
            ...detected.existingFiles,
            ...detected.targets
              .filter((target) => target.exists)
              .map((target) => target.relPath),
          ]),
        )
      : [];

    return {
      project: entry,
      is_active: isActive,
      is_open: isOpen,
      repo_exists: repoExists,
      db_exists: dbExists,
      db_size_bytes: dbSizeBytes,
      card_counts: cardCounts,
      active_agent_count: activeAgentCount,
      pending_decision_count: pendingDecisionCount,
      detected_dot_folders: detectedDotFolders,
      detected_agent_files: detectedAgentFiles,
    };
  }

  async syncProjectInstructions(
    projectId: string,
  ): Promise<SyncProjectInstructionsResult> {
    const normalizedId = normalizeOptional(projectId);
    if (normalizedId === undefined) {
      throw errors.validation('project_id must be a non-empty string');
    }

    let entry: ProjectEntry;
    let ctx: ProjectContext;

    if (!this.useRegistry) {
      if (normalizedId !== this.defaultContext.id) {
        throw errors.notFound(`Project "${normalizedId}" is not registered`, {
          project_id: normalizedId,
        });
      }
      entry = this.defaultProjectEntry();
      if (!(await isDirectorySafe(entry.repo_path))) {
        throw errors.validation(
          `Repository directory does not exist: "${entry.repo_path}"`,
          { repo_path: entry.repo_path },
        );
      }
      ctx = this.defaultContext;
    } else {
      const registry = await this.loadSyncedRegistry();
      const found = registry.projects.find((item) => item.id === normalizedId);
      if (!found) {
        throw errors.notFound(`Project "${normalizedId}" is not registered`, {
          project_id: normalizedId,
        });
      }
      entry = found;
      if (!(await isDirectorySafe(entry.repo_path))) {
        throw errors.validation(
          `Repository directory does not exist: "${entry.repo_path}"`,
          { repo_path: entry.repo_path },
        );
      }
      ctx = await this.getOrOpenContext(entry);
    }

    const activeDecisions = await ctx.store.listDecisions({ status: 'active' });
    const result = syncHarnessInstructionFiles(entry.repo_path, activeDecisions);

    return {
      project_id: entry.id,
      repo_path: entry.repo_path,
      updated_files: result.updatedFiles,
      bytes_by_file: result.bytesByFile,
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
        this.stopWalTailer(ctx);
        ctx.sseHub.close();
        await ctx.store.close();
      }
    }

    this.recordRegistryState(nextRegistry);
    this.broadcastRegistryEvent('projects.changed', {
      active_project_id: nextRegistry.active_project_id,
      removed_project_id: normalizedId,
      projects: nextRegistry.projects,
      source: 'api',
    });

    return nextRegistry;
  }

  private async ensureAllRegisteredContextsOpen(): Promise<void> {
    if (!this.useRegistry || this.closed) {
      return;
    }
    const registry = await this.loadSyncedRegistry();
    for (const entry of registry.projects) {
      if (this.closed) {
        return;
      }
      if (this.openedContexts.has(entry.id) || this.matchesDefaultEntry(entry)) {
        if (!this.openedContexts.has(entry.id)) {
          this.openedContexts.set(entry.id, this.defaultContext);
        }
        continue;
      }
      if (entry.db_path.length > 0 && fsSync.existsSync(entry.db_path)) {
        await this.getOrOpenContext(entry).catch(() => undefined);
      }
    }
  }

  async handleCrossBoardSseConnection(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (this.closed) {
      res.statusCode = 503;
      res.end();
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const client: CrossBoardSseClient = { res, closed: false };
    this.crossBoardClients.add(client);

    const effectiveKeepalive = this.keepaliveIntervalMs ?? DEFAULT_SSE_KEEPALIVE_MS;
    if (this.crossBoardKeepaliveTimer === null && effectiveKeepalive > 0) {
      this.crossBoardKeepaliveTimer = setInterval(() => {
        for (const c of this.crossBoardClients) {
          this.writeCrossBoardFrame(c, ': keepalive\n\n');
        }
      }, effectiveKeepalive);
      this.crossBoardKeepaliveTimer.unref();
    }

    const onDisconnect = () => {
      this.removeCrossBoardClient(client);
    };
    req.on('close', onDisconnect);
    res.on('close', onDisconnect);
    res.on('error', onDisconnect);

    if (!this.writeCrossBoardFrame(client, ': connected\n\n')) {
      return;
    }

    if (this.serverVersion && this.serverVersion.length > 0) {
      if (
        !this.writeCrossBoardFrame(
          client,
          formatSseHelloEvent(this.serverVersion, this.uiBuildId),
        )
      ) {
        return;
      }
    }

    void this.ensureAllRegisteredContextsOpen();
  }

  async getInboxSummary(): Promise<InboxResponse> {
    const contextsToScan: Array<{ id: string; name: string; store: Store; transient: boolean }> = [];

    if (!this.useRegistry) {
      contextsToScan.push({
        id: this.defaultContext.id,
        name: this.defaultContext.name,
        store: this.defaultContext.store,
        transient: false,
      });
    } else {
      const registry = await this.loadSyncedRegistry();
      for (const entry of registry.projects) {
        const openCtx =
          this.openedContexts.get(entry.id) ??
          (this.matchesDefaultEntry(entry) ? this.defaultContext : undefined);
        if (openCtx !== undefined) {
          contextsToScan.push({
            id: entry.id,
            name: entry.name,
            store: openCtx.store,
            transient: false,
          });
        } else if (entry.db_path.length > 0 && fsSync.existsSync(entry.db_path)) {
          const transientStore = openSqliteProjectStore(entry.db_path, this.verifierOptions);
          contextsToScan.push({
            id: entry.id,
            name: entry.name,
            store: transientStore,
            transient: true,
          });
        }
      }
    }

    const items: InboxItem[] = [];
    let waitingCount = 0;
    let reviewCount = 0;
    let proposedCount = 0;

    try {
      for (const target of contextsToScan) {
        const [cards, activeLeases] = await Promise.all([
          target.store.listCards(),
          target.store.listLeases({ status: 'active' }),
        ]);
        const activeLeaseAgentByCard = new Map<string, string>();
        for (const lease of activeLeases) {
          if (lease.status === 'active') {
            activeLeaseAgentByCard.set(lease.card_id, lease.agent_id);
          }
        }
        for (const card of cards) {
          if (card.column === 'done' || card.column === 'archived') {
            continue;
          }
          const reviewVerdict = extractInboxReviewVerdict(card.metadata_json);
          let attentionType: InboxAttentionType | null = null;
          if (card.waiting_for_human) {
            attentionType = 'waiting_for_human';
            waitingCount += 1;
          } else if (card.column === 'review') {
            if (reviewVerdict === 'approved') {
              continue;
            }
            attentionType = 'review';
            reviewCount += 1;
          } else if (card.column === 'backlog') {
            attentionType = 'proposed';
            proposedCount += 1;
          }
          if (attentionType === null) {
            continue;
          }
          items.push({
            project_id: target.id,
            project_name: target.name,
            card_id: card.id,
            display_id: card.display_id ?? null,
            title: card.title,
            column: card.column,
            priority: card.priority,
            rank: card.rank,
            version: card.version,
            attention_type: attentionType,
            active_lease_agent_id: activeLeaseAgentByCard.get(card.id) ?? null,
            review_verdict: reviewVerdict,
            question_text: card.question_text ?? null,
            asked_at: card.asked_at ?? null,
            asked_by: card.asked_by ?? null,
            started_by: card.started_by ?? null,
            updated_at: card.updated_at,
            created_at: card.created_at,
          });
        }
      }
    } finally {
      await Promise.allSettled(
        contextsToScan.filter((t) => t.transient).map((t) => t.store.close()),
      );
    }

    const attentionOrder: Readonly<Record<InboxAttentionType, number>> = {
      waiting_for_human: 0,
      review: 1,
      proposed: 2,
    };
    items.sort((a, b) => {
      const tierDiff = attentionOrder[a.attention_type] - attentionOrder[b.attention_type];
      if (tierDiff !== 0) {
        return tierDiff;
      }
      const aTime = a.asked_at ?? a.updated_at;
      const bTime = b.asked_at ?? b.updated_at;
      return bTime.localeCompare(aTime);
    });

    return {
      items,
      counts: {
        total: items.length,
        waiting_for_human: waitingCount,
        review: reviewCount,
        proposed: proposedCount,
      },
      projects_scanned: contextsToScan.length,
    };
  }

  async closeProject(projectId: string): Promise<CloseProjectResult> {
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
    const matched = current.projects.find((entry) => entry.id === normalizedId);
    if (!matched) {
      throw errors.notFound(`Project "${normalizedId}" is not registered`, {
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
        this.stopWalTailer(ctx);
        ctx.sseHub.close();
        await ctx.store.close();
      }
    }

    this.recordRegistryState(nextRegistry);
    this.broadcastRegistryEvent('projects.changed', {
      active_project_id: nextRegistry.active_project_id,
      removed_project_id: normalizedId,
      projects: nextRegistry.projects,
      source: 'api',
    });

    return {
      closed_project: matched,
      active_project_id: nextRegistry.active_project_id,
      db_preserved: matched.db_path.length > 0 && fsSync.existsSync(matched.db_path),
      registry: nextRegistry,
    };
  }

  private startLeaseSweeper(): void {
    this.leaseSweepTimer = setInterval(() => {
      void this.sweepOpenProjectLeases();
    }, this.leaseSweepIntervalMs);
    this.leaseSweepTimer.unref();
  }

  private isContextOpen(ctx: ProjectContext): boolean {
    for (const openCtx of this.openedContexts.values()) {
      if (openCtx === ctx) {
        return true;
      }
    }
    return false;
  }

  private async sweepOpenProjectLeases(): Promise<void> {
    if (this.closed || this.leaseSweeping) {
      return;
    }
    this.leaseSweeping = true;
    try {
      for (const ctx of this.listContexts()) {
        if (this.closed) {
          return;
        }
        if (!this.isContextOpen(ctx)) {
          continue;
        }
        try {
          const swept = await ctx.store.sweepExpiredLeases();
          if (this.closed || !this.isContextOpen(ctx)) {
            continue;
          }
          if (swept.events.length > 0) {
            const sorted = [...swept.events].sort((a, b) => a.seq - b.seq);
            for (const event of sorted) {
              ctx.sseHub.broadcast(event);
            }
          }
          if (typeof ctx.store.sweepIdleAgents === 'function') {
            const idleSwept = await ctx.store.sweepIdleAgents();
            if (this.closed || !this.isContextOpen(ctx)) {
              continue;
            }
            if (idleSwept.events.length > 0) {
              const sorted = [...idleSwept.events].sort((a, b) => a.seq - b.seq);
              for (const event of sorted) {
                ctx.sseHub.broadcast(event);
              }
            }
          }
        } catch {
          // Keep sweeper resilient across transient SQLite busy errors or shutdown races
        }
      }
    } finally {
      this.leaseSweeping = false;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.registryPollTimer !== null) {
      clearInterval(this.registryPollTimer);
      this.registryPollTimer = null;
    }
    if (this.leaseSweepTimer !== null) {
      clearInterval(this.leaseSweepTimer);
      this.leaseSweepTimer = null;
    }
    if (this.crossBoardKeepaliveTimer !== null) {
      clearInterval(this.crossBoardKeepaliveTimer);
      this.crossBoardKeepaliveTimer = null;
    }
    for (const client of Array.from(this.crossBoardClients)) {
      client.closed = true;
      if (!client.res.writableEnded && !client.res.destroyed) {
        try {
          client.res.end();
        } catch {
          // Ignore close write errors
        }
      }
    }
    this.crossBoardClients.clear();

    const seenHubs = new Set<SseHub>();
    const storesToClose: Store[] = [];
    const seenStores = new Set<Store>();

    for (const ctx of this.openedContexts.values()) {
      this.stopWalTailer(ctx);
      if (!seenHubs.has(ctx.sseHub)) {
        seenHubs.add(ctx.sseHub);
        ctx.sseHub.close();
      }
      if (ctx.ownsStore && !seenStores.has(ctx.store)) {
        seenStores.add(ctx.store);
        storesToClose.push(ctx.store);
      }
    }

    for (const ctx of Array.from(this.tailers.keys())) {
      this.stopWalTailer(ctx);
    }

    this.openedContexts.clear();
    await Promise.allSettled(storesToClose.map((store) => store.close()));
  }
}
