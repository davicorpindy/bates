import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  readBatesEnv,
  resolveDefaultBatesStateDir,
  resolveLegacyBureauhausStateDir,
  resolveProjectLocalPaths,
  warnLegacyMigrationOnce,
} from './env.js';
import { errors } from './errors.js';

export const ProjectEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  repo_path: z.string().min(1),
  db_path: z.string().min(1),
  artifacts_dir: z.string().min(1),
  created_at: z.string().min(1),
  last_opened_at: z.string().min(1),
});

export type ProjectEntry = z.infer<typeof ProjectEntrySchema>;

export const ProjectsRegistrySchema = z.object({
  version: z.literal(1),
  active_project_id: z.string().min(1).nullable(),
  projects: z.array(ProjectEntrySchema),
});

export type ProjectsRegistry = z.infer<typeof ProjectsRegistrySchema>;

export interface RegisterProjectInput {
  repoPath: string;
  name?: string | undefined;
  dbPath?: string | undefined;
  artifactsDir?: string | undefined;
  activate?: boolean | undefined;
}

export interface RegisterProjectResult {
  registry: ProjectsRegistry;
  project: ProjectEntry;
}

export interface SetActiveProjectResult {
  registry: ProjectsRegistry;
  project: ProjectEntry;
}

function emptyRegistry(): ProjectsRegistry {
  return {
    version: 1,
    active_project_id: null,
    projects: [],
  };
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Strips a leading UTF-8 byte order mark (`\uFEFF`) if present.
 */
export function stripUtf8Bom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

/**
 * Infers a human-friendly project name from `<repoPath>/package.json`
 * (stripping any `@scope/` prefix and handling UTF-8 BOM), falling back to
 * the resolved directory basename or `'Project'`.
 */
export function inferProjectName(repoPath: string): string {
  const resolved = path.resolve(repoPath);
  const baseName = path.basename(resolved);
  const fallback = baseName.length > 0 ? baseName : 'Project';

  let rawPackageJson: string;
  try {
    rawPackageJson = fsSync.readFileSync(path.join(resolved, 'package.json'), 'utf8');
  } catch {
    return fallback;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripUtf8Bom(rawPackageJson));
  } catch {
    return fallback;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return fallback;
  }

  const rawPkgName: unknown = Reflect.get(parsed, 'name');
  if (typeof rawPkgName !== 'string') {
    return fallback;
  }

  const trimmed = rawPkgName.trim();
  if (trimmed.length === 0) {
    return fallback;
  }

  const unscoped =
    trimmed.startsWith('@') && trimmed.includes('/')
      ? trimmed.slice(trimmed.indexOf('/') + 1).trim()
      : trimmed;

  if (unscoped.length === 0) {
    return fallback;
  }

  if (
    (unscoped.toLowerCase() === 'bates' && baseName.toLowerCase() !== 'bates') ||
    (unscoped.toLowerCase() === 'bureauhaus' && baseName.toLowerCase() !== 'bureauhaus')
  ) {
    return fallback;
  }

  return unscoped;
}

/**
 * Resolves the global projects registry path from an explicit override,
 * `BATES_PROJECTS_FILE` (with `BUREAUHAUS_PROJECTS_FILE` fallback), or `~/.bates/projects.json`.
 */
export function resolveProjectsRegistryPath(registryPath?: string): string {
  const explicit = normalizeOptionalString(registryPath);
  if (explicit !== undefined) {
    return path.resolve(explicit);
  }
  const envPath = normalizeOptionalString(
    readBatesEnv('BATES_PROJECTS_FILE', 'BUREAUHAUS_PROJECTS_FILE'),
  );
  if (envPath !== undefined) {
    return path.resolve(envPath);
  }
  return path.join(resolveDefaultBatesStateDir(), 'projects.json');
}

/**
 * Derives a deterministic URL-safe slug ID from a repository path,
 * appending a short path hash only when colliding with `existingIds`.
 */
export function deriveProjectId(
  repoPath: string,
  existingIds?: ReadonlySet<string>,
): string {
  const resolved = path.resolve(repoPath);
  const rawBase = path.basename(resolved).toLowerCase();
  const slug =
    rawBase
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '') || 'project';

  if (!existingIds || !existingIds.has(slug)) {
    return slug;
  }

  const hash = crypto
    .createHash('sha256')
    .update(resolved, 'utf8')
    .digest('hex')
    .slice(0, 6);
  const candidate = `${slug}-${hash}`;
  if (!existingIds.has(candidate)) {
    return candidate;
  }

  let suffix = 2;
  while (existingIds.has(`${candidate}-${String(suffix)}`)) {
    suffix += 1;
  }
  return `${candidate}-${String(suffix)}`;
}

/**
 * Loads and validates the global projects registry, falling back to
 * `~/.bureauhaus/projects.json` with a one-time migration warning when the
 * default `~/.bates/projects.json` does not exist yet.
 */
export async function loadProjectsRegistry(
  registryPath?: string,
  options?: { homeDir?: string | undefined; legacyPath?: string | undefined },
): Promise<ProjectsRegistry> {
  const targetPath = resolveProjectsRegistryPath(registryPath);
  const defaultPath = path.join(resolveDefaultBatesStateDir(options?.homeDir), 'projects.json');
  const legacyCandidate =
    options?.legacyPath !== undefined
      ? path.resolve(options.legacyPath)
      : path.resolve(targetPath) === path.resolve(defaultPath)
        ? path.join(resolveLegacyBureauhausStateDir(options?.homeDir), 'projects.json')
        : undefined;

  let effectivePath = targetPath;
  let raw: string;
  try {
    raw = await fs.readFile(targetPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      if (legacyCandidate !== undefined) {
        try {
          raw = await fs.readFile(legacyCandidate, 'utf8');
          effectivePath = legacyCandidate;
          warnLegacyMigrationOnce(
            `projects-registry:${legacyCandidate}`,
            `[bates] Found legacy projects registry at "${legacyCandidate}" while "${targetPath}" does not exist. Using legacy registry. Migrate with: mkdir -p "${path.dirname(targetPath)}" && cp "${legacyCandidate}" "${targetPath}"`,
          );
        } catch (legacyError) {
          if ((legacyError as NodeJS.ErrnoException)?.code === 'ENOENT') {
            return emptyRegistry();
          }
          throw legacyError;
        }
      } else {
        return emptyRegistry();
      }
    } else {
      throw error;
    }
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(stripUtf8Bom(raw));
  } catch {
    throw errors.validation(`Malformed projects registry JSON at "${effectivePath}"`, {
      registry_path: effectivePath,
    });
  }

  const parsed = ProjectsRegistrySchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw errors.validation(`Invalid projects registry schema at "${effectivePath}"`, {
      registry_path: effectivePath,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }

  return parsed.data;
}

/**
 * Atomically persists the projects registry via temp file + rename.
 */
export async function saveProjectsRegistry(
  registry: ProjectsRegistry,
  registryPath?: string,
): Promise<void> {
  const parsed = ProjectsRegistrySchema.safeParse(registry);
  if (!parsed.success) {
    throw errors.validation('Invalid projects registry payload', {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }

  const targetPath = resolveProjectsRegistryPath(registryPath);
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });

  const tmpPath = path.join(
    dir,
    `.projects-${String(process.pid)}-${crypto.randomUUID()}.tmp`,
  );
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(parsed.data, null, 2)}\n`, 'utf8');
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}

/**
 * Registers or updates a project entry deduplicated by resolved `repo_path`.
 */
export async function registerProject(
  input: RegisterProjectInput,
  registryPath?: string,
): Promise<RegisterProjectResult> {
  const rawRepoPath = normalizeOptionalString(input.repoPath);
  if (rawRepoPath === undefined) {
    throw errors.validation('Project repoPath must be a non-empty path');
  }

  const resolvedRepoPath = path.resolve(rawRepoPath);
  const explicitName = normalizeOptionalString(input.name);
  const explicitDbPath = normalizeOptionalString(input.dbPath);
  const explicitArtifactsDir = normalizeOptionalString(input.artifactsDir);

  const { dbPath: defaultDbPath, artifactsDir: defaultArtifactsDir } =
    resolveProjectLocalPaths(resolvedRepoPath);

  const registry = await loadProjectsRegistry(registryPath);
  const nowIso = new Date().toISOString();

  const existingIndex = registry.projects.findIndex(
    (entry) => path.resolve(entry.repo_path) === resolvedRepoPath,
  );

  let project: ProjectEntry;
  let nextProjects: ProjectEntry[];

  if (existingIndex !== -1) {
    const existing = registry.projects[existingIndex]!;
    project = {
      id: existing.id,
      name: explicitName ?? existing.name,
      repo_path: resolvedRepoPath,
      db_path: explicitDbPath !== undefined ? path.resolve(explicitDbPath) : existing.db_path,
      artifacts_dir:
        explicitArtifactsDir !== undefined
          ? path.resolve(explicitArtifactsDir)
          : existing.artifacts_dir,
      created_at: existing.created_at,
      last_opened_at: nowIso,
    };
    nextProjects = registry.projects.map((entry, idx) =>
      idx === existingIndex ? project : entry,
    );
  } else {
    const existingIds = new Set(registry.projects.map((entry) => entry.id));
    const id = deriveProjectId(resolvedRepoPath, existingIds);
    project = {
      id,
      name: explicitName ?? inferProjectName(resolvedRepoPath),
      repo_path: resolvedRepoPath,
      db_path: explicitDbPath !== undefined ? path.resolve(explicitDbPath) : defaultDbPath,
      artifacts_dir:
        explicitArtifactsDir !== undefined
          ? path.resolve(explicitArtifactsDir)
          : defaultArtifactsDir,
      created_at: nowIso,
      last_opened_at: nowIso,
    };
    nextProjects = [...registry.projects, project];
  }

  let activeProjectId = registry.active_project_id;
  if (input.activate === true) {
    activeProjectId = project.id;
  } else if (input.activate !== false && activeProjectId === null) {
    activeProjectId = project.id;
  }

  const nextRegistry: ProjectsRegistry = {
    version: 1,
    active_project_id: activeProjectId,
    projects: nextProjects,
  };

  await saveProjectsRegistry(nextRegistry, registryPath);
  return { registry: nextRegistry, project };
}

/**
 * Sets `active_project_id` to an existing registered project and refreshes `last_opened_at`.
 */
export async function setActiveProject(
  projectId: string,
  registryPath?: string,
): Promise<SetActiveProjectResult> {
  const normalizedId = normalizeOptionalString(projectId);
  if (normalizedId === undefined) {
    throw errors.validation('projectId must be a non-empty string');
  }

  const registry = await loadProjectsRegistry(registryPath);
  const existingIndex = registry.projects.findIndex(
    (entry) => entry.id === normalizedId,
  );
  if (existingIndex === -1) {
    throw errors.notFound(`Project "${normalizedId}" is not registered`, {
      project_id: normalizedId,
    });
  }

  const existing = registry.projects[existingIndex]!;
  const updated: ProjectEntry = {
    ...existing,
    last_opened_at: new Date().toISOString(),
  };

  const nextRegistry: ProjectsRegistry = {
    version: 1,
    active_project_id: updated.id,
    projects: registry.projects.map((entry, idx) =>
      idx === existingIndex ? updated : entry,
    ),
  };

  await saveProjectsRegistry(nextRegistry, registryPath);
  return { registry: nextRegistry, project: updated };
}

/**
 * Updates the display `name` of an existing registered project atomically.
 */
export async function renameProject(
  projectId: string,
  name: string,
  registryPath?: string,
): Promise<SetActiveProjectResult> {
  const normalizedId = normalizeOptionalString(projectId);
  if (normalizedId === undefined) {
    throw errors.validation('projectId must be a non-empty string');
  }

  const normalizedName = normalizeOptionalString(name);
  if (normalizedName === undefined) {
    throw errors.validation('Project name must be a non-empty string');
  }

  const registry = await loadProjectsRegistry(registryPath);
  const existingIndex = registry.projects.findIndex(
    (entry) => entry.id === normalizedId,
  );
  if (existingIndex === -1) {
    throw errors.notFound(`Project "${normalizedId}" is not registered`, {
      project_id: normalizedId,
    });
  }

  const existing = registry.projects[existingIndex]!;
  const updated: ProjectEntry = {
    ...existing,
    name: normalizedName,
  };

  const nextRegistry: ProjectsRegistry = {
    version: 1,
    active_project_id: registry.active_project_id,
    projects: registry.projects.map((entry, idx) =>
      idx === existingIndex ? updated : entry,
    ),
  };

  await saveProjectsRegistry(nextRegistry, registryPath);
  return { registry: nextRegistry, project: updated };
}

/**
 * Removes a registered project and reassigns `active_project_id` if needed.
 */
export async function unregisterProject(
  projectId: string,
  registryPath?: string,
): Promise<ProjectsRegistry> {
  const normalizedId = normalizeOptionalString(projectId);
  if (normalizedId === undefined) {
    throw errors.validation('projectId must be a non-empty string');
  }

  const registry = await loadProjectsRegistry(registryPath);
  const exists = registry.projects.some((entry) => entry.id === normalizedId);
  if (!exists) {
    throw errors.notFound(`Project "${normalizedId}" is not registered`, {
      project_id: normalizedId,
    });
  }

  const remaining = registry.projects.filter((entry) => entry.id !== normalizedId);
  const activeProjectId =
    registry.active_project_id === normalizedId
      ? (remaining[0]?.id ?? null)
      : registry.active_project_id;

  const nextRegistry: ProjectsRegistry = {
    version: 1,
    active_project_id: activeProjectId,
    projects: remaining,
  };

  await saveProjectsRegistry(nextRegistry, registryPath);
  return nextRegistry;
}
