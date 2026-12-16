import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetLegacyWarningsForTests } from './env.js';
import { isBatesError } from './errors.js';
import {
  ProjectsRegistrySchema,
  deriveProjectId,
  inferProjectName,
  loadProjectsRegistry,
  registerProject,
  renameProject,
  resolveProjectsRegistryPath,
  saveProjectsRegistry,
  setActiveProject,
  stripUtf8Bom,
  unregisterProject,
} from './projects.js';

const tempDirs: string[] = [];
const originalProjectsEnv = process.env.BATES_PROJECTS_FILE;
const originalLegacyProjectsEnv = process.env.BUREAUHAUS_PROJECTS_FILE;

afterEach(async () => {
  resetLegacyWarningsForTests();
  if (originalProjectsEnv === undefined) {
    delete process.env.BATES_PROJECTS_FILE;
  } else {
    process.env.BATES_PROJECTS_FILE = originalProjectsEnv;
  }
  if (originalLegacyProjectsEnv === undefined) {
    delete process.env.BUREAUHAUS_PROJECTS_FILE;
  } else {
    process.env.BUREAUHAUS_PROJECTS_FILE = originalLegacyProjectsEnv;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(prefix = 'bates-projects-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('@bates/core projects registry', () => {
  it('resolves registry path from BATES_PROJECTS_FILE (with BUREAUHAUS_PROJECTS_FILE fallback) and defaults cleanly when missing', async () => {
    const dir = await makeTempDir();
    const registryFile = path.join(dir, 'nested', 'projects.json');
    process.env.BATES_PROJECTS_FILE = registryFile;

    expect(resolveProjectsRegistryPath()).toBe(path.resolve(registryFile));

    const loaded = await loadProjectsRegistry();
    expect(loaded).toEqual({
      version: 1,
      active_project_id: null,
      projects: [],
    });
  });

  it('falls back to legacy ~/.bureauhaus/projects.json with a one-time guided migration warning when ~/.bates/projects.json is missing', async () => {
    const fakeHome = await makeTempDir('bates-home-');
    const batesDir = path.join(fakeHome, '.bates');
    const legacyDir = path.join(fakeHome, '.bureauhaus');
    await fs.mkdir(legacyDir, { recursive: true });
    const legacyFile = path.join(legacyDir, 'projects.json');
    const payload = {
      version: 1 as const,
      active_project_id: 'legacy-proj',
      projects: [
        {
          id: 'legacy-proj',
          name: 'Legacy Proj',
          repo_path: '/tmp/legacy-proj',
          db_path: '/tmp/legacy-proj/.bureauhaus/bureauhaus.db',
          artifacts_dir: '/tmp/legacy-proj/.bureauhaus/artifacts',
          created_at: '2026-12-14T00:00:00.000Z',
          last_opened_at: '2026-12-14T00:00:00.000Z',
        },
      ],
    };
    await fs.writeFile(legacyFile, JSON.stringify(payload, null, 2), 'utf8');

    const batesFile = path.join(batesDir, 'projects.json');
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const loaded1 = await loadProjectsRegistry(batesFile, {
        homeDir: fakeHome,
        legacyPath: legacyFile,
      });
      const loaded2 = await loadProjectsRegistry(batesFile, {
        homeDir: fakeHome,
        legacyPath: legacyFile,
      });
      expect(loaded1).toEqual(payload);
      expect(loaded2).toEqual(payload);
      expect(stderrSpy).toHaveBeenCalledTimes(1);
      expect(String(stderrSpy.mock.calls[0]?.[0])).toContain(legacyFile);
      expect(String(stderrSpy.mock.calls[0]?.[0])).toContain(batesFile);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('registers projects, deduplicates by resolved repo_path, preserves existing legacy DB paths, and disambiguates slug collisions', async () => {
    const dir = await makeTempDir();
    const registryFile = path.join(dir, 'projects.json');
    process.env.BATES_PROJECTS_FILE = registryFile;

    const repoA = path.join(dir, 'workspace-a', 'clovis');
    const repoB = path.join(dir, 'workspace-b', 'clovis');
    const legacyRepo = path.join(dir, 'legacy-repo');
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });
    await fs.mkdir(path.join(legacyRepo, '.bureauhaus'), { recursive: true });
    await fs.writeFile(path.join(legacyRepo, '.bureauhaus', 'bureauhaus.db'), '', 'utf8');

    const first = await registerProject({ repoPath: repoA, name: 'Clovis Main' });
    expect(first.project.id).toBe('clovis');
    expect(first.project.name).toBe('Clovis Main');
    expect(first.project.repo_path).toBe(path.resolve(repoA));
    expect(first.project.db_path).toBe(
      path.join(path.resolve(repoA), '.bates', 'bates.db'),
    );
    expect(first.project.artifacts_dir).toBe(
      path.join(path.resolve(repoA), '.bates', 'artifacts'),
    );
    expect(first.registry.active_project_id).toBe('clovis');

    const legacyReg = await registerProject({ repoPath: legacyRepo, activate: false });
    expect(legacyReg.project.db_path).toBe(
      path.join(path.resolve(legacyRepo), '.bureauhaus', 'bureauhaus.db'),
    );

    // Re-registering via an unnormalized relative path deduplicates and preserves id/created_at
    const unnormalizedRepoA = path.join(repoA, '.', '..', 'clovis');
    const updated = await registerProject({ repoPath: unnormalizedRepoA });
    expect(updated.registry.projects).toHaveLength(2);
    expect(updated.project.id).toBe('clovis');
    expect(updated.project.name).toBe('Clovis Main');
    expect(updated.project.created_at).toBe(first.project.created_at);

    // Registering a second repo with the same basename produces deterministic collision suffix
    const second = await registerProject({ repoPath: repoB, activate: false });
    expect(second.project.id).toMatch(/^clovis-[a-f0-9]{6}$/);
    expect(second.project.id).toBe(deriveProjectId(repoB, new Set(['clovis'])));
    expect(second.registry.projects).toHaveLength(3);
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
      (err: unknown) => isBatesError(err) && err.code === 'NOT_FOUND',
    );

    const afterRemoveBeta = await unregisterProject('beta', registryFile);
    expect(afterRemoveBeta.projects.map((p) => p.id)).toEqual(['alpha']);
    expect(afterRemoveBeta.active_project_id).toBe('alpha');

    const afterRemoveAlpha = await unregisterProject('alpha', registryFile);
    expect(afterRemoveAlpha.projects).toEqual([]);
    expect(afterRemoveAlpha.active_project_id).toBeNull();

    await expect(unregisterProject('alpha', registryFile)).rejects.toSatisfy(
      (err: unknown) => isBatesError(err) && err.code === 'NOT_FOUND',
    );
  });

  it('strips UTF-8 BOM from projects.json on load and writes BOM-free UTF-8 on save', async () => {
    const dir = await makeTempDir();
    const registryFile = path.join(dir, 'projects.json');
    const repoDir = path.join(dir, 'bom-repo');
    await fs.mkdir(repoDir, { recursive: true });

    expect(stripUtf8Bom('\uFEFF{"version":1}')).toBe('{"version":1}');
    expect(stripUtf8Bom('{"version":1}')).toBe('{"version":1}');

    const initialPayload = {
      version: 1 as const,
      active_project_id: 'bom-repo',
      projects: [
        {
          id: 'bom-repo',
          name: 'BOM Repo',
          repo_path: path.resolve(repoDir),
          db_path: path.join(path.resolve(repoDir), '.bates', 'bates.db'),
          artifacts_dir: path.join(path.resolve(repoDir), '.bates', 'artifacts'),
          created_at: '2026-12-14T00:00:00.000Z',
          last_opened_at: '2026-12-14T00:00:00.000Z',
        },
      ],
    };

    const bomBytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(JSON.stringify(initialPayload, null, 2), 'utf8'),
    ]);
    await fs.writeFile(registryFile, bomBytes);

    const loaded = await loadProjectsRegistry(registryFile);
    expect(loaded).toEqual(initialPayload);

    await saveProjectsRegistry(loaded, registryFile);
    const savedBytes = await fs.readFile(registryFile);
    expect(savedBytes.subarray(0, 3)).not.toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(savedBytes.toString('utf8').startsWith('\uFEFF')).toBe(false);
    expect(JSON.parse(savedBytes.toString('utf8'))).toEqual(initialPayload);
  });

  it('infers project names from package.json, scoped names, BOM files, and directory fallbacks', async () => {
    const dir = await makeTempDir();

    const plainPkgRepo = path.join(dir, 'folder-plain');
    await fs.mkdir(plainPkgRepo, { recursive: true });
    await fs.writeFile(
      path.join(plainPkgRepo, 'package.json'),
      JSON.stringify({ name: 'clovis-hardware' }),
      'utf8',
    );
    expect(inferProjectName(plainPkgRepo)).toBe('clovis-hardware');

    const scopedPkgRepo = path.join(dir, 'folder-scoped');
    await fs.mkdir(scopedPkgRepo, { recursive: true });
    await fs.writeFile(
      path.join(scopedPkgRepo, 'package.json'),
      '\uFEFF' + JSON.stringify({ name: '@davicorp/clovis-app' }),
      'utf8',
    );
    expect(inferProjectName(scopedPkgRepo)).toBe('clovis-app');

    const spoofedBatesRepo = path.join(dir, 'my-other-app');
    await fs.mkdir(spoofedBatesRepo, { recursive: true });
    await fs.writeFile(
      path.join(spoofedBatesRepo, 'package.json'),
      JSON.stringify({ name: 'bates' }),
      'utf8',
    );
    expect(inferProjectName(spoofedBatesRepo)).toBe('my-other-app');

    const realBatesRepo = path.join(dir, 'bates');
    await fs.mkdir(realBatesRepo, { recursive: true });
    await fs.writeFile(
      path.join(realBatesRepo, 'package.json'),
      JSON.stringify({ name: 'bates' }),
      'utf8',
    );
    expect(inferProjectName(realBatesRepo)).toBe('bates');

    const malformedPkgRepo = path.join(dir, 'malformed-repo');
    await fs.mkdir(malformedPkgRepo, { recursive: true });
    await fs.writeFile(path.join(malformedPkgRepo, 'package.json'), '{not-valid-json', 'utf8');
    expect(inferProjectName(malformedPkgRepo)).toBe('malformed-repo');

    const emptyPkgRepo = path.join(dir, 'missing-pkg-repo');
    await fs.mkdir(emptyPkgRepo, { recursive: true });
    expect(inferProjectName(emptyPkgRepo)).toBe('missing-pkg-repo');

    const rootDir = path.parse(dir).root;
    expect(inferProjectName(rootDir)).toBe('Project');

    const registryFile = path.join(dir, 'projects.json');
    const registeredScoped = await registerProject({ repoPath: scopedPkgRepo }, registryFile);
    expect(registeredScoped.project.name).toBe('clovis-app');

    const registeredFallback = await registerProject({ repoPath: emptyPkgRepo }, registryFile);
    expect(registeredFallback.project.name).toBe('missing-pkg-repo');
  });

  it('renames a registered project atomically and rejects blank names or missing IDs', async () => {
    const dir = await makeTempDir();
    const registryFile = path.join(dir, 'projects.json');
    const repoDir = path.join(dir, 'gamma');
    await fs.mkdir(repoDir, { recursive: true });

    const created = await registerProject({ repoPath: repoDir, name: 'Gamma Initial' }, registryFile);

    const renamed = await renameProject(created.project.id, '  Gamma Renamed  ', registryFile);
    expect(renamed.project.name).toBe('Gamma Renamed');
    expect(renamed.project.repo_path).toBe(created.project.repo_path);
    expect(renamed.project.created_at).toBe(created.project.created_at);
    expect(renamed.registry.projects[0]?.name).toBe('Gamma Renamed');

    const reloaded = await loadProjectsRegistry(registryFile);
    expect(reloaded.projects[0]?.name).toBe('Gamma Renamed');

    await expect(renameProject(created.project.id, '   ', registryFile)).rejects.toSatisfy(
      (err: unknown) => isBatesError(err) && err.code === 'VALIDATION_ERROR',
    );
    await expect(renameProject('', 'Valid Name', registryFile)).rejects.toSatisfy(
      (err: unknown) => isBatesError(err) && err.code === 'VALIDATION_ERROR',
    );
    await expect(renameProject('non-existent', 'Valid Name', registryFile)).rejects.toSatisfy(
      (err: unknown) => isBatesError(err) && err.code === 'NOT_FOUND',
    );
  });
});
