import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isBureauhausError } from './errors.js';
import {
  ProjectsRegistrySchema,
  deriveProjectId,
  loadProjectsRegistry,
  registerProject,
  resolveProjectsRegistryPath,
  setActiveProject,
  unregisterProject,
} from './projects.js';

const tempDirs: string[] = [];
const originalProjectsEnv = process.env.BUREAUHAUS_PROJECTS_FILE;

afterEach(async () => {
  if (originalProjectsEnv === undefined) {
    delete process.env.BUREAUHAUS_PROJECTS_FILE;
  } else {
    process.env.BUREAUHAUS_PROJECTS_FILE = originalProjectsEnv;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(prefix = 'bureauhaus-projects-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('@bureauhaus/core projects registry', () => {
  it('resolves registry path from BUREAUHAUS_PROJECTS_FILE and defaults cleanly when missing', async () => {
    const dir = await makeTempDir();
    const registryFile = path.join(dir, 'nested', 'projects.json');
    process.env.BUREAUHAUS_PROJECTS_FILE = registryFile;

    expect(resolveProjectsRegistryPath()).toBe(path.resolve(registryFile));

    const loaded = await loadProjectsRegistry();
    expect(loaded).toEqual({
      version: 1,
      active_project_id: null,
      projects: [],
    });
  });

  it('registers projects, deduplicates by resolved repo_path, and disambiguates slug collisions', async () => {
    const dir = await makeTempDir();
    const registryFile = path.join(dir, 'projects.json');
    process.env.BUREAUHAUS_PROJECTS_FILE = registryFile;

    const repoA = path.join(dir, 'workspace-a', 'clovis');
    const repoB = path.join(dir, 'workspace-b', 'clovis');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });

    const first = await registerProject({ repoPath: repoA, name: 'Clovis Main' });
    expect(first.project.id).toBe('clovis');
    expect(first.project.name).toBe('Clovis Main');
    expect(first.project.repo_path).toBe(path.resolve(repoA));
    expect(first.project.db_path).toBe(
      path.join(path.resolve(repoA), '.bureauhaus', 'bureauhaus.db'),
    );
    expect(first.project.artifacts_dir).toBe(
      path.join(path.resolve(repoA), '.bureauhaus', 'artifacts'),
    );
    expect(first.registry.active_project_id).toBe('clovis');

    // Re-registering via an unnormalized relative path deduplicates and preserves id/created_at
    const unnormalizedRepoA = path.join(repoA, '.', '..', 'clovis');
    const updated = await registerProject({ repoPath: unnormalizedRepoA });
    expect(updated.registry.projects).toHaveLength(1);
    expect(updated.project.id).toBe('clovis');
    expect(updated.project.name).toBe('Clovis Main');
    expect(updated.project.created_at).toBe(first.project.created_at);

    // Registering a second repo with the same basename produces deterministic collision suffix
    const second = await registerProject({ repoPath: repoB, activate: false });
    expect(second.project.id).toMatch(/^clovis-[a-f0-9]{6}$/);
    expect(second.project.id).toBe(deriveProjectId(repoB, new Set(['clovis'])));
    expect(second.registry.projects).toHaveLength(2);
    expect(second.registry.active_project_id).toBe('clovis');

    const rawOnDisk = JSON.parse(await fs.readFile(registryFile, 'utf8')) as unknown;
    expect(ProjectsRegistrySchema.parse(rawOnDisk)).toEqual(second.registry);
  });

  it('switches active project and handles removal and NOT_FOUND errors', async () => {
    const dir = await makeTempDir();
    const registryFile = path.join(dir, 'projects.json');
    const repoOne = path.join(dir, 'alpha');
    const repoTwo = path.join(dir, 'beta');
    await fs.mkdir(repoOne, { recursive: true });
    await fs.mkdir(repoTwo, { recursive: true });

    await registerProject({ repoPath: repoOne }, registryFile);
    await registerProject({ repoPath: repoTwo, activate: false }, registryFile);

    const switched = await setActiveProject('beta', registryFile);
    expect(switched.registry.active_project_id).toBe('beta');
    expect(switched.project.id).toBe('beta');

    await expect(setActiveProject('missing', registryFile)).rejects.toSatisfy(
      (err: unknown) => isBureauhausError(err) && err.code === 'NOT_FOUND',
    );

    const afterRemoveBeta = await unregisterProject('beta', registryFile);
    expect(afterRemoveBeta.projects.map((p) => p.id)).toEqual(['alpha']);
    expect(afterRemoveBeta.active_project_id).toBe('alpha');

    const afterRemoveAlpha = await unregisterProject('alpha', registryFile);
    expect(afterRemoveAlpha.projects).toEqual([]);
    expect(afterRemoveAlpha.active_project_id).toBeNull();

    await expect(unregisterProject('alpha', registryFile)).rejects.toSatisfy(
      (err: unknown) => isBureauhausError(err) && err.code === 'NOT_FOUND',
    );
  });
});
