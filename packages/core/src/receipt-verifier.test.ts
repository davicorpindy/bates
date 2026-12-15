import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitReceiptVerifier } from './receipt-verifier.js';
import type { Card } from './types.js';

const NOW = '2026-12-14T01:00:00.000Z';

function makeCard(overrides?: Partial<Card>): Card {
  return {
    id: 't_004',
    title: 'Test card',
    description: '',
    column: 'in_progress',
    priority: 'P0',
    rank: 'a0',
    department: 'core',
    repo: 'bureauhaus',
    branch: 'feat/t004-dag-receipts',
    worktree_path: null,
    pr_url: null,
    target_release: 'v0.1.0',
    semver_bump: 'minor',
    version: 1,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: [],
    metadata_json: '{}',
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  };
}

function git(cwd: string, args: ReadonlyArray<string>): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Bureauhaus Test',
      GIT_AUTHOR_EMAIL: 'test@bureauhaus.local',
      GIT_COMMITTER_NAME: 'Bureauhaus Test',
      GIT_COMMITTER_EMAIL: 'test@bureauhaus.local',
    },
  }).trim();
}

describe('@bureauhaus/core GitReceiptVerifier', () => {
  const tempDirs: string[] = [];

  function createTempRepo(): {
    repoDir: string;
    firstSha: string;
    secondSha: string;
    branch: string;
  } {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bureauhaus-receipt-test-'));
    tempDirs.push(repoDir);

    git(repoDir, ['init', '-b', 'feat/test-branch']);
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello bureauhaus\n', 'utf8');
    git(repoDir, ['add', 'README.md']);
    git(repoDir, ['commit', '-m', 'initial commit']);
    const firstSha = git(repoDir, ['rev-parse', 'HEAD']);

    fs.writeFileSync(
      path.join(repoDir, 'index.ts'),
      'export const ready = true;\nexport const count = 2;\n',
      'utf8',
    );
    git(repoDir, ['add', 'index.ts']);
    git(repoDir, ['commit', '-m', 'add index']);
    const secondSha = git(repoDir, ['rev-parse', 'HEAD']);

    return { repoDir, firstSha, secondSha, branch: 'feat/test-branch' };
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('verifies real git commits with verified mode and real diffstat', async () => {
    const { repoDir, secondSha, branch } = createTempRepo();
    const fixedDate = new Date('2026-12-14T02:00:00.000Z');
    const verifier = new GitReceiptVerifier({ now: () => fixedDate });

    const result = await verifier.verify({
      card: makeCard(),
      repo_path: repoDir,
      submission: {
        branch,
        commit_shas: [secondSha.slice(0, 12)],
        test_command: 'npm run test:run',
        test_exit_code: 0,
      },
    });

    expect(result.valid).toBe(true);
    expect(result.verification_mode).toBe('verified');
    expect(result.branch).toBe(branch);
    expect(result.commit_shas).toEqual([secondSha]);
    expect(result.diffstat).toContain('index.ts');
    expect(result.diffstat).toContain('2 insertions(+)');
    expect(result.verified_at).toBe('2026-12-14T02:00:00.000Z');
    expect(result.verification_details).toMatchObject({
      git_dir: path.resolve(repoDir),
      head_branch: branch,
      resolved_shas: [secondSha],
    });
  });

  it('computes multi-commit diffstat and inspects HEAD branch when submission.branch is omitted', async () => {
    const { repoDir, firstSha, secondSha, branch } = createTempRepo();
    const verifier = new GitReceiptVerifier();

    const result = await verifier.verify({
      card: makeCard(),
      worktree_path: repoDir,
      submission: {
        branch: '',
        commit_shas: [firstSha, secondSha],
        test_command: 'npm run test:run',
        test_exit_code: 0,
      },
    });

    expect(result.valid).toBe(true);
    expect(result.verification_mode).toBe('verified');
    expect(result.branch).toBe(branch);
    expect(result.commit_shas).toEqual([firstSha, secondSha]);
    expect(result.diffstat).toContain('2 files changed');
    expect(result.diffstat).toContain('3 insertions(+)');
    expect(result.verified_at).not.toBeNull();
  });

  it('fails closed (valid: false) on nonexistent commit SHA', async () => {
    const { repoDir, branch } = createTempRepo();
    const verifier = new GitReceiptVerifier();
    const fakeSha = 'deadbeef'.repeat(5);

    const result = await verifier.verify({
      card: makeCard(),
      repo_path: repoDir,
      submission: {
        branch,
        commit_shas: [fakeSha],
        test_command: 'npm run test:run',
        test_exit_code: 0,
      },
    });

    expect(result.valid).toBe(false);
    expect(result.verification_mode).toBe('verified');
    expect(result.verified_at).toBeNull();
    expect(result.error_message).toContain(fakeSha);
  });

  it('fails closed when commit_shas is empty or git path is not a git repo', async () => {
    const { repoDir, branch } = createTempRepo();
    const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bureauhaus-nongit-'));
    tempDirs.push(nonGitDir);
    const verifier = new GitReceiptVerifier();

    const emptyRes = await verifier.verify({
      card: makeCard(),
      repo_path: repoDir,
      submission: {
        branch,
        commit_shas: [],
        test_command: 'npm run test:run',
        test_exit_code: 0,
      },
    });
    expect(emptyRes.valid).toBe(false);
    expect(emptyRes.verification_mode).toBe('verified');
    expect(emptyRes.verified_at).toBeNull();

    const nonGitRes = await verifier.verify({
      card: makeCard(),
      repo_path: nonGitDir,
      submission: {
        branch,
        commit_shas: ['abcdef1'],
        test_command: 'npm run test:run',
        test_exit_code: 0,
      },
    });
    expect(nonGitRes.valid).toBe(false);
    expect(nonGitRes.verification_mode).toBe('verified');
    expect(nonGitRes.verified_at).toBeNull();
  });

  it('returns agent_asserted when no local git path is bound', async () => {
    const verifier = new GitReceiptVerifier();

    const validRes = await verifier.verify({
      card: makeCard({ worktree_path: null }),
      submission: {
        branch: 'feat/remote-branch',
        commit_shas: ['0123456789abcdef'],
        diffstat: '1 file changed, 5 insertions(+)',
        test_command: 'npm run test:run',
        test_exit_code: 0,
      },
    });
    expect(validRes.valid).toBe(true);
    expect(validRes.verification_mode).toBe('agent_asserted');
    expect(validRes.verified_at).toBeNull();
    expect(validRes.diffstat).toBe('1 file changed, 5 insertions(+)');

    const malformedRes = await verifier.verify({
      card: makeCard({ worktree_path: null }),
      submission: {
        branch: 'feat/remote-branch',
        commit_shas: ['not-a-valid-sha!'],
        test_command: 'npm run test:run',
        test_exit_code: 0,
      },
    });
    expect(malformedRes.valid).toBe(false);
    expect(malformedRes.verification_mode).toBe('agent_asserted');
    expect(malformedRes.verified_at).toBeNull();
  });

  it('translates host worktree_path via pathMappings to a simulated container git repo', async () => {
    const containerRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'bureauhaus-container-ws-'),
    );
    tempDirs.push(containerRoot);
    const containerRepo = path.join(containerRoot, 'my-project');
    fs.mkdirSync(containerRepo, { recursive: true });

    git(containerRepo, ['init', '-b', 'feat/container-map']);
    fs.writeFileSync(path.join(containerRepo, 'app.ts'), 'export const ok = 1;\n', 'utf8');
    git(containerRepo, ['add', 'app.ts']);
    git(containerRepo, ['commit', '-m', 'container commit']);
    const sha = git(containerRepo, ['rev-parse', 'HEAD']);

    const hostWorktreePath = '/Users/host-operator/Projects/my-project';
    const verifier = new GitReceiptVerifier({
      pathMappings: [
        {
          hostPrefix: '/Users/host-operator/Projects',
          containerPrefix: containerRoot,
        },
      ],
    });

    const result = await verifier.verify({
      card: makeCard({ worktree_path: hostWorktreePath }),
      submission: {
        branch: 'feat/container-map',
        commit_shas: [sha],
        worktree_path: hostWorktreePath,
        test_command: 'npm run test:run',
        test_exit_code: 0,
      },
    });

    expect(result.valid).toBe(true);
    expect(result.verification_mode).toBe('verified');
    expect(result.branch).toBe('feat/container-map');
    expect(result.commit_shas).toEqual([sha]);
    expect(result.verification_details).toMatchObject({
      git_dir: path.resolve(containerRepo),
      translated_from: hostWorktreePath,
      resolved_git_dir: path.resolve(containerRepo),
    });
  });
});
