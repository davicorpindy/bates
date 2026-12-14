import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
  type ProjectsRegistry,
} from '@bureauhaus/core';
import { runCli } from './index.js';

const tempDirs: string[] = [];
const originalProjectsFile = process.env.BUREAUHAUS_PROJECTS_FILE;
const originalNoRegistry = process.env.BUREAUHAUS_NO_PROJECT_REGISTRY;
const originalAuthTokenDir = process.env.BUREAUHAUS_AUTH_TOKEN_DIR;

async function makeTempDir(prefix = 'bureauhaus-projects-cli-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function execCli(
  argv: string[],
  cwd: string,
  signal?: AbortSignal,
): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(argv, {
    cwd,
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    signal,
  });
  return { code, stdout, stderr };
}

beforeEach(async () => {
  const regDir = await makeTempDir('bureauhaus-reg-');
  process.env.BUREAUHAUS_PROJECTS_FILE = path.join(regDir, 'projects.json');
  process.env.BUREAUHAUS_AUTH_TOKEN_DIR = path.join(regDir, 'auth');
  delete process.env.BUREAUHAUS_NO_PROJECT_REGISTRY;
});

afterEach(async () => {
  if (originalProjectsFile === undefined) {
    delete process.env.BUREAUHAUS_PROJECTS_FILE;
  } else {
    process.env.BUREAUHAUS_PROJECTS_FILE = originalProjectsFile;
  }
  if (originalNoRegistry === undefined) {
    delete process.env.BUREAUHAUS_NO_PROJECT_REGISTRY;
  } else {
    process.env.BUREAUHAUS_NO_PROJECT_REGISTRY = originalNoRegistry;
  }
  if (originalAuthTokenDir === undefined) {
    delete process.env.BUREAUHAUS_AUTH_TOKEN_DIR;
  } else {
    process.env.BUREAUHAUS_AUTH_TOKEN_DIR = originalAuthTokenDir;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('@bureauhaus/cli projects subcommands', () => {
  it('supports projects add (with DB init), list --json, use, and remove', async () => {
    const root = await makeTempDir();
    const repoOne = path.join(root, 'repo-one');
    const repoTwo = path.join(root, 'repo-two');
    await fs.mkdir(repoOne, { recursive: true });
    await fs.mkdir(repoTwo, { recursive: true });

    // Empty list initially
    const emptyList = await execCli(['projects', 'list'], root);
    expect(emptyList.code).toBe(0);
    expect(emptyList.stdout.join('\n')).toContain('No projects registered');

    // Add repo-one without --use (first project becomes active automatically)
    const addOne = await execCli(
      ['projects', 'add', repoOne, '--name', 'Repo One'],
      root,
    );
    expect(addOne.code).toBe(0);
    expect(addOne.stderr).toEqual([]);
    expect(addOne.stdout.join('\n')).toContain('Registered project "Repo One" (id: repo-one)');

    // Verify DB was initialized automatically
    const dbOnePath = path.join(repoOne, '.bureauhaus', 'bureauhaus.db');
    await expect(fs.stat(dbOnePath)).resolves.toBeDefined();
    const storeOne = new SqliteStore(dbOnePath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    try {
      expect((await storeOne.getBoardMeta())?.name).toBe('Repo One');
    } finally {
      await storeOne.close();
    }

    // Add repo-two with --use
    const addTwo = await execCli(
      ['projects', 'add', repoTwo, '--name', 'Repo Two', '--use'],
      root,
    );
    expect(addTwo.code).toBe(0);
    expect(addTwo.stdout.join('\n')).toContain('active: true');

    // list --json returns both with repo-two active
    const jsonList = await execCli(['projects', 'list', '--json'], root);
    expect(jsonList.code).toBe(0);
    const parsed = JSON.parse(jsonList.stdout.join('\n')) as ProjectsRegistry;
    expect(parsed.active_project_id).toBe('repo-two');
    expect(parsed.projects.map((p) => p.id)).toEqual(['repo-one', 'repo-two']);

    // use repo-one switches active project
    const useOne = await execCli(['projects', 'use', 'repo-one'], root);
    expect(useOne.code).toBe(0);
    expect(useOne.stdout.join('\n')).toContain('id: repo-one');

    const textList = await execCli(['projects', 'list'], root);
    expect(textList.code).toBe(0);
    expect(textList.stdout.join('\n')).toContain('* repo-one');

    // remove repo-two
    const removeTwo = await execCli(['projects', 'remove', 'repo-two'], root);
    expect(removeTwo.code).toBe(0);
    expect(removeTwo.stdout.join('\n')).toContain('Removed project "repo-two"');

    const afterRemoveJson = await execCli(['projects', 'list', '--json'], root);
    const afterRemove = JSON.parse(afterRemoveJson.stdout.join('\n')) as ProjectsRegistry;
    expect(afterRemove.projects.map((p) => p.id)).toEqual(['repo-one']);
    expect(afterRemove.active_project_id).toBe('repo-one');
  });

  it('auto-registers on init and respects BUREAUHAUS_NO_PROJECT_REGISTRY=1', async () => {
    const root = await makeTempDir();
    const repoInit = path.join(root, 'auto-init-repo');
    const repoDisabled = path.join(root, 'no-reg-repo');
    await fs.mkdir(repoInit, { recursive: true });
    await fs.mkdir(repoDisabled, { recursive: true });

    const initRes = await execCli(
      ['init', '--dir', repoInit, '--name', 'Auto Init'],
      repoInit,
    );
    expect(initRes.code).toBe(0);

    process.env.BUREAUHAUS_NO_PROJECT_REGISTRY = '1';
    const noRegRes = await execCli(
      ['init', '--dir', repoDisabled, '--name', 'No Reg'],
      repoDisabled,
    );
    expect(noRegRes.code).toBe(0);
    delete process.env.BUREAUHAUS_NO_PROJECT_REGISTRY;

    const listRes = await execCli(['projects', 'list', '--json'], root);
    expect(listRes.code).toBe(0);
    const registry = JSON.parse(listRes.stdout.join('\n')) as ProjectsRegistry;
    expect(registry.projects.map((p) => p.id)).toEqual(['auto-init-repo']);
    expect(registry.active_project_id).toBe('auto-init-repo');
  });

  it('auto-registers on serve and shuts down cleanly', async () => {
    const root = await makeTempDir();
    const repoServe = path.join(root, 'serve-repo');
    await fs.mkdir(repoServe, { recursive: true });

    const controller = new AbortController();
    const servePromise = execCli(
      ['serve', '--port', '0', '--quiet'],
      repoServe,
      controller.signal,
    );

    await new Promise((resolve) => setTimeout(resolve, 150));
    controller.abort();

    const serveRes = await servePromise;
    expect(serveRes.code).toBe(0);
    expect(serveRes.stderr).toEqual([]);

    const listRes = await execCli(['projects', 'list', '--json'], root);
    expect(listRes.code).toBe(0);
    const registry = JSON.parse(listRes.stdout.join('\n')) as ProjectsRegistry;
    expect(registry.projects.map((p) => p.id)).toEqual(['serve-repo']);
    expect(registry.active_project_id).toBe('serve-repo');
  });

  it('infers project name from package.json in projects add and does not hijack active_project_id on serve', async () => {
    const root = await makeTempDir();
    const repoOne = path.join(root, 'primary-repo');
    const repoTwo = path.join(root, 'secondary-dir');
    await fs.mkdir(repoOne, { recursive: true });
    await fs.mkdir(repoTwo, { recursive: true });
    await fs.writeFile(
      path.join(repoOne, 'package.json'),
      JSON.stringify({ name: '@clovis/clovis-app' }),
      'utf8',
    );
    await fs.writeFile(
      path.join(repoTwo, 'package.json'),
      JSON.stringify({ name: 'other-service' }),
      'utf8',
    );

    const addOne = await execCli(['projects', 'add', repoOne, '--use'], root);
    expect(addOne.code).toBe(0);
    expect(addOne.stdout.join('\n')).toContain('Registered project "clovis-app"');

    // Serving in repoTwo registers repoTwo without overwriting active_project_id
    const controller = new AbortController();
    const servePromise = execCli(
      ['serve', '--port', '0', '--quiet'],
      repoTwo,
      controller.signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    controller.abort();
    const serveRes = await servePromise;
    expect(serveRes.code).toBe(0);

    const listRes = await execCli(['projects', 'list', '--json'], root);
    expect(listRes.code).toBe(0);
    const registry = JSON.parse(listRes.stdout.join('\n')) as ProjectsRegistry;
    expect(registry.active_project_id).toBe('primary-repo');
    expect(registry.projects.map((p) => p.id)).toEqual(['primary-repo', 'secondary-dir']);
  });

  it('returns exit code 1 with clear error messages for invalid project commands', async () => {
    const root = await makeTempDir();

    const missingSub = await execCli(['projects'], root);
    expect(missingSub.code).toBe(1);
    expect(missingSub.stderr.join('\n')).toContain('Usage: bureauhaus projects');

    const missingPath = await execCli(
      ['projects', 'add', path.join(root, 'does-not-exist')],
      root,
    );
    expect(missingPath.code).toBe(1);
    expect(missingPath.stderr.join('\n')).toContain('does not exist');

    const unknownUse = await execCli(['projects', 'use', 'ghost'], root);
    expect(unknownUse.code).toBe(1);
    expect(unknownUse.stderr.join('\n')).toContain('not registered');
  });
});
