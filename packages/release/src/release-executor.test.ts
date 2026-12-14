import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Release } from '@bureauhaus/core';
import { afterEach, describe, expect, it } from 'vitest';
import { executeReleaseActions, planReleaseExecution } from './index.js';

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0, tempDirs.length)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function runGit(cwd: string, args: ReadonlyArray<string>): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    encoding: 'utf8',
  });
  return stdout.trim();
}

async function createTempGitRepo(options?: {
  initialVersion?: string;
  initialChangelog?: string;
}): Promise<string> {
  const repoDir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'bureauhaus-release-exec-'),
  );
  tempDirs.push(repoDir);

  await runGit(repoDir, ['init']);
  await runGit(repoDir, ['config', 'user.name', 'Release Tester']);
  await runGit(repoDir, ['config', 'user.email', 'release@example.com']);

  const pkgJson = {
    name: 'test-release-repo',
    version: options?.initialVersion ?? '0.1.0',
    private: true,
  };
  await fs.writeFile(
    path.join(repoDir, 'package.json'),
    `${JSON.stringify(pkgJson, null, 2)}\n`,
    'utf8',
  );

  if (options?.initialChangelog !== undefined) {
    await fs.writeFile(
      path.join(repoDir, 'CHANGELOG.md'),
      options.initialChangelog,
      'utf8',
    );
  }

  await runGit(repoDir, ['add', '.']);
  await runGit(repoDir, ['commit', '-m', 'chore: initial commit']);
  return repoDir;
}

function makeRelease(overrides: Partial<Release> = {}): Release {
  return {
    id: 'rel_0_2_0',
    version: '0.2.0',
    bump: 'minor',
    theme: 'Real release execution',
    status: 'proposed',
    changelog_md: [
      '## 0.2.0',
      '',
      '### Features',
      '- **t_032** Real release execution [VERIFIED] — commits: abc1234; diffstat: 3 files changed; test: `npm run test:run` (exit 0)',
      '',
    ].join('\n'),
    confirmed_by: null,
    confirmed_at: null,
    tag_name: null,
    created_at: '2026-12-14T00:00:00.000Z',
    updated_at: '2026-12-14T00:00:00.000Z',
    ...overrides,
  };
}

describe('release-executor', () => {
  it('planReleaseExecution accurately previews CHANGELOG.md, package.json, tag_name, and git_clean without mutating disk or git', async () => {
    const repoDir = await createTempGitRepo({
      initialVersion: '0.1.0',
      initialChangelog: '# Changelog\n\n## 0.1.0\n\n- Initial release\n',
    });
    const headBefore = await runGit(repoDir, ['rev-parse', 'HEAD']);
    const release = makeRelease();

    const plan = await planReleaseExecution(release, repoDir, {
      write_changelog: true,
      bump_package_version: true,
      create_git_tag: true,
    });

    expect(plan.release_id).toBe('rel_0_2_0');
    expect(plan.version).toBe('0.2.0');
    expect(plan.tag_name).toBe('v0.2.0');
    expect(plan.current_package_version).toBe('0.1.0');
    expect(plan.next_package_version).toBe('0.2.0');
    expect(plan.changelog_already_present).toBe(false);
    expect(plan.changelog_entry).toContain('## 0.2.0');
    expect(plan.changelog_entry).toContain('**t_032**');
    expect(plan.git_clean).toBe(true);
    expect(plan.git_head).toBe(headBefore);
    expect(plan.tag_exists).toBe(false);
    expect(plan.steps.find((s) => s.id === 'create_git_tag')?.status).toBe(
      'ready',
    );

    // Confirm pure dry-run made no disk or git changes
    const pkgAfter = JSON.parse(
      await fs.readFile(path.join(repoDir, 'package.json'), 'utf8'),
    ) as { version: string };
    expect(pkgAfter.version).toBe('0.1.0');
    const changelogAfter = await fs.readFile(
      path.join(repoDir, 'CHANGELOG.md'),
      'utf8',
    );
    expect(changelogAfter).not.toContain('0.2.0');
    expect(await runGit(repoDir, ['tag', '-l'])).toBe('');
  });

  it('executes nothing when actions are omitted or all false', async () => {
    const repoDir = await createTempGitRepo({ initialVersion: '0.1.0' });
    const release = makeRelease();

    const { results } = await executeReleaseActions(release, repoDir);
    expect(results.every((r) => r.status === 'skipped')).toBe(true);
    expect(await runGit(repoDir, ['tag', '-l'])).toBe('');
    const pkg = JSON.parse(
      await fs.readFile(path.join(repoDir, 'package.json'), 'utf8'),
    ) as { version: string };
    expect(pkg.version).toBe('0.1.0');
  });

  it('updates CHANGELOG.md, bumps package.json, commits, and creates an annotated git tag; second run is idempotent', async () => {
    const repoDir = await createTempGitRepo({
      initialVersion: '0.1.0',
      initialChangelog:
        '# Changelog\n\nAll notable changes.\n\n## 0.1.0\n\n- Initial release\n',
    });
    const release = makeRelease();
    const actions = {
      write_changelog: true,
      bump_package_version: true,
      create_git_tag: true,
    };

    const firstRun = await executeReleaseActions(release, repoDir, actions);
    expect(firstRun.results).toEqual([
      expect.objectContaining({ step: 'write_changelog', status: 'ok' }),
      expect.objectContaining({ step: 'bump_package_version', status: 'ok' }),
      expect.objectContaining({ step: 'create_git_tag', status: 'ok' }),
      expect.objectContaining({
        step: 'publish_github_release',
        status: 'skipped',
      }),
    ]);

    const changelog = await fs.readFile(
      path.join(repoDir, 'CHANGELOG.md'),
      'utf8',
    );
    expect(changelog.startsWith('# Changelog\n\nAll notable changes.')).toBe(
      true,
    );
    const idx020 = changelog.indexOf('## 0.2.0');
    const idx010 = changelog.indexOf('## 0.1.0');
    expect(idx020).toBeGreaterThan(-1);
    expect(idx020).toBeLessThan(idx010);

    const rawPkg = await fs.readFile(
      path.join(repoDir, 'package.json'),
      'utf8',
    );
    expect(rawPkg.endsWith('\n')).toBe(true);
    expect(rawPkg).toContain('  "version": "0.2.0"');

    const tags = await runGit(repoDir, ['tag', '-l']);
    expect(tags).toBe('v0.2.0');
    const tagType = await runGit(repoDir, ['cat-file', '-t', 'v0.2.0']);
    expect(tagType).toBe('tag');
    const tagPayload = await runGit(repoDir, ['cat-file', '-p', 'v0.2.0']);
    expect(tagPayload).toContain('Release v0.2.0');
    const latestCommitMsg = await runGit(repoDir, ['log', '-1', '--pretty=%s']);
    expect(latestCommitMsg).toBe('chore(release): prepare v0.2.0');
    expect(await runGit(repoDir, ['status', '--porcelain'])).toBe('');

    // Second run must be idempotent: no duplicate CHANGELOG.md entry, no error
    const secondRun = await executeReleaseActions(release, repoDir, actions);
    expect(
      secondRun.results.find((r) => r.step === 'write_changelog')?.status,
    ).toBe('skipped');
    expect(
      secondRun.results.find((r) => r.step === 'bump_package_version')?.status,
    ).toBe('skipped');
    expect(
      secondRun.results.find((r) => r.step === 'create_git_tag')?.status,
    ).toBe('skipped');

    const changelogAfterSecond = await fs.readFile(
      path.join(repoDir, 'CHANGELOG.md'),
      'utf8',
    );
    expect(changelogAfterSecond.match(/## 0\.2\.0/g)?.length).toBe(1);
  });

  it('fails closed when an unrelated dirty file exists before tagging', async () => {
    const repoDir = await createTempGitRepo({ initialVersion: '0.1.0' });
    await fs.writeFile(
      path.join(repoDir, 'unrelated-dirty.txt'),
      'uncommitted work\n',
      'utf8',
    );

    const release = makeRelease();
    const plan = await planReleaseExecution(release, repoDir, {
      write_changelog: true,
      bump_package_version: true,
      create_git_tag: true,
    });
    expect(plan.git_clean).toBe(false);
    expect(plan.steps.find((s) => s.id === 'create_git_tag')?.status).toBe(
      'blocked',
    );

    const execRes = await executeReleaseActions(release, repoDir, {
      write_changelog: true,
      bump_package_version: true,
      create_git_tag: true,
    });
    const tagResult = execRes.results.find((r) => r.step === 'create_git_tag');
    expect(tagResult?.status).toBe('failed');
    expect(tagResult?.detail).toContain('unrelated-dirty.txt');
    expect(await runGit(repoDir, ['tag', '-l'])).toBe('');
  });
});
