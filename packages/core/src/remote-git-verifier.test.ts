import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  redactRemoteSecrets,
  validateGithubRepo,
  validateRemoteGitUrl,
  verifyRemoteGit,
} from './remote-git-verifier.js';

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

describe('@bureauhaus/core remote-git-verifier', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function createBareRemoteAndWorkingClone(): {
    bareDir: string;
    workDir: string;
    mirrorsDir: string;
    remoteFileUrl: string;
    mainSha: string;
    featureSha: string;
    featureBranch: string;
  } {
    const root = makeTempDir('bureauhaus-remote-git-');
    const bareDir = path.join(root, 'remote.git');
    const workDir = path.join(root, 'work');
    const mirrorsDir = path.join(root, 'mirrors');

    fs.mkdirSync(bareDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    git(bareDir, ['init', '--bare', '-b', 'main']);

    git(workDir, ['init', '-b', 'main']);
    fs.writeFileSync(path.join(workDir, 'README.md'), 'hello remote\n', 'utf8');
    git(workDir, ['add', 'README.md']);
    git(workDir, ['commit', '-m', 'initial commit']);
    const mainSha = git(workDir, ['rev-parse', 'HEAD']);
    git(workDir, ['remote', 'add', 'origin', bareDir]);
    git(workDir, ['push', '-u', 'origin', 'main']);

    const featureBranch = 'feat/remote-mirror';
    git(workDir, ['checkout', '-b', featureBranch]);
    fs.writeFileSync(
      path.join(workDir, 'feature.ts'),
      'export const mirrored = true;\nexport const count = 1;\n',
      'utf8',
    );
    git(workDir, ['add', 'feature.ts']);
    git(workDir, ['commit', '-m', 'add feature']);
    const featureSha = git(workDir, ['rev-parse', 'HEAD']);
    git(workDir, ['push', '-u', 'origin', featureBranch]);

    return {
      bareDir,
      workDir,
      mirrorsDir,
      remoteFileUrl: pathToFileURL(bareDir).toString(),
      mainSha,
      featureSha,
      featureBranch,
    };
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('verifies pushed commits via bare git mirror and fetches subsequent updates', async () => {
    const {
      workDir,
      mirrorsDir,
      remoteFileUrl,
      featureSha,
      featureBranch,
    } = createBareRemoteAndWorkingClone();
    const fixedDate = new Date('2026-12-15T16:00:00.000Z');

    const firstRes = await verifyRemoteGit({
      branch: featureBranch,
      commitShas: [featureSha.slice(0, 12)],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      now: () => fixedDate,
      config: {
        remoteUrl: remoteFileUrl,
        mirrorsDir,
        projectSlug: 'my-project',
        allowFileProtocolForTests: true,
      },
    });

    expect(firstRes.valid).toBe(true);
    expect(firstRes.verification_mode).toBe('verified_remote');
    expect(firstRes.branch).toBe(featureBranch);
    expect(firstRes.commit_shas).toEqual([featureSha]);
    expect(firstRes.diffstat).toContain('1 file changed');
    expect(firstRes.diffstat).toContain('2 insertions(+)');
    expect(firstRes.verified_at).toBe('2026-12-15T16:00:00.000Z');
    expect(firstRes.verification_details).toMatchObject({
      remote_source: 'git_mirror',
      branch: featureBranch,
      resolved_shas: [featureSha],
      branch_ref_verified: true,
      resolved_branch_ref: `refs/heads/${featureBranch}`,
    });
    expect(fs.existsSync(path.join(mirrorsDir, 'my-project.git'))).toBe(true);

    // Push a second commit to remote and ensure existing mirror fetches it
    fs.writeFileSync(path.join(workDir, 'second.ts'), 'export const two = 2;\n', 'utf8');
    git(workDir, ['add', 'second.ts']);
    git(workDir, ['commit', '-m', 'second pushed commit']);
    const secondSha = git(workDir, ['rev-parse', 'HEAD']);
    git(workDir, ['push', 'origin', featureBranch]);

    const secondRes = await verifyRemoteGit({
      branch: featureBranch,
      commitShas: [featureSha, secondSha],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      now: () => fixedDate,
      config: {
        remoteUrl: remoteFileUrl,
        mirrorsDir,
        projectSlug: 'my-project',
        allowFileProtocolForTests: true,
      },
    });

    expect(secondRes.valid).toBe(true);
    expect(secondRes.verification_mode).toBe('verified_remote');
    expect(secondRes.commit_shas).toEqual([featureSha, secondSha]);
    expect(secondRes.diffstat).toContain('2 files changed');
    expect(secondRes.diffstat).toContain('3 insertions(+)');
  });

  it('fails closed for unpushed commits, fake SHAs, and branch ancestry mismatches in git mirror', async () => {
    const { workDir, mirrorsDir, remoteFileUrl, mainSha, featureBranch } =
      createBareRemoteAndWorkingClone();

    // Commit locally without pushing to bare remote
    fs.writeFileSync(path.join(workDir, 'unpushed.ts'), 'export const local = 1;\n', 'utf8');
    git(workDir, ['add', 'unpushed.ts']);
    git(workDir, ['commit', '-m', 'unpushed commit']);
    const unpushedSha = git(workDir, ['rev-parse', 'HEAD']);

    const unpushedRes = await verifyRemoteGit({
      branch: featureBranch,
      commitShas: [unpushedSha],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      config: {
        remoteUrl: remoteFileUrl,
        mirrorsDir,
        projectSlug: 'unpushed-test',
        allowFileProtocolForTests: true,
      },
    });
    expect(unpushedRes.valid).toBe(false);
    expect(unpushedRes.verification_mode).toBe('verified_remote');
    expect(unpushedRes.verified_at).toBeNull();
    expect(unpushedRes.verification_details.reason).toBe('commit_not_found');

    const fakeSha = 'deadbeef'.repeat(5);
    const fakeRes = await verifyRemoteGit({
      branch: featureBranch,
      commitShas: [fakeSha],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      config: {
        remoteUrl: remoteFileUrl,
        mirrorsDir,
        projectSlug: 'unpushed-test',
        allowFileProtocolForTests: true,
      },
    });
    expect(fakeRes.valid).toBe(false);
    expect(fakeRes.verification_mode).toBe('verified_remote');
    expect(fakeRes.verified_at).toBeNull();

    // Create a sibling branch not containing main's orphan commit
    git(workDir, ['checkout', '--orphan', 'feat/unrelated']);
    fs.writeFileSync(path.join(workDir, 'orphan.ts'), 'export const orphan = true;\n', 'utf8');
    git(workDir, ['add', 'orphan.ts']);
    git(workDir, ['commit', '-m', 'orphan commit']);
    git(workDir, ['push', '-u', 'origin', 'feat/unrelated']);

    const wrongBranchRes = await verifyRemoteGit({
      branch: 'feat/unrelated',
      commitShas: [mainSha],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      config: {
        remoteUrl: remoteFileUrl,
        mirrorsDir,
        projectSlug: 'unpushed-test',
        allowFileProtocolForTests: true,
      },
    });
    expect(wrongBranchRes.valid).toBe(false);
    expect(wrongBranchRes.verification_details.reason).toBe('commit_not_on_branch');
  });

  it('verifies commits via GitHub API and fails closed on 404 or network/parse errors', async () => {
    const fixedDate = new Date('2026-12-15T16:15:00.000Z');
    const fullSha = 'abcdef0123456789abcdef0123456789abcdef01';
    const token = 'ghp_super_secret_token_value_12345';

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const reqUrl = String(url);
      if (reqUrl.endsWith(`/commits/${fullSha}`)) {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe(
          `Bearer ${token}`,
        );
        return new Response(
          JSON.stringify({
            sha: fullSha,
            stats: { total: 5, additions: 4, deletions: 1 },
            files: [{ filename: 'src/a.ts' }, { filename: 'src/b.ts' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    });

    const okRes = await verifyRemoteGit({
      branch: 'feat/github-api',
      commitShas: [fullSha],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      now: () => fixedDate,
      config: {
        githubRepo: 'octocat/bureauhaus',
        githubToken: token,
        fetchFn: fetchMock,
      },
    });

    expect(okRes.valid).toBe(true);
    expect(okRes.verification_mode).toBe('verified_remote');
    expect(okRes.commit_shas).toEqual([fullSha]);
    expect(okRes.diffstat).toBe('2 files changed, 4 insertions(+), 1 deletion(-)');
    expect(okRes.verified_at).toBe('2026-12-15T16:15:00.000Z');
    expect(okRes.verification_details).toMatchObject({
      remote_source: 'github_api',
      github_repo: 'octocat/bureauhaus',
      resolved_shas: [fullSha],
    });
    expect(JSON.stringify(okRes)).not.toContain(token);

    // Without token: Authorization header is omitted
    const noTokenFetch = vi.fn<typeof fetch>(async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
      return new Response(
        JSON.stringify({
          sha: fullSha,
          stats: { total: 1, additions: 1, deletions: 0 },
          files: [{ filename: 'README.md' }],
        }),
        { status: 200 },
      );
    });
    const publicRes = await verifyRemoteGit({
      branch: 'main',
      commitShas: [fullSha],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      config: {
        githubRepo: 'octocat/bureauhaus',
        fetchFn: noTokenFetch,
      },
    });
    expect(publicRes.valid).toBe(true);

    // 404 fails closed
    const missingRes = await verifyRemoteGit({
      branch: 'feat/github-api',
      commitShas: ['0000111122223333444455556666777788889999'],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      config: {
        githubRepo: 'octocat/bureauhaus',
        githubToken: token,
        fetchFn: fetchMock,
      },
    });
    expect(missingRes.valid).toBe(false);
    expect(missingRes.verification_mode).toBe('verified_remote');
    expect(missingRes.verified_at).toBeNull();
    expect(missingRes.verification_details.reason).toBe('commit_not_found');
    expect(JSON.stringify(missingRes)).not.toContain(token);

    // Network error never leaks token
    const networkErrFetch = vi.fn<typeof fetch>(async () => {
      throw new Error(`request failed with Bearer ${token}`);
    });
    const netRes = await verifyRemoteGit({
      branch: 'feat/github-api',
      commitShas: [fullSha],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      config: {
        githubRepo: 'octocat/bureauhaus',
        githubToken: token,
        fetchFn: networkErrFetch,
      },
    });
    expect(netRes.valid).toBe(false);
    expect(netRes.verified_at).toBeNull();
    expect(netRes.error_message).not.toContain(token);
    expect(JSON.stringify(netRes)).not.toContain(token);
  });

  it('enforces URL safety, rejects leading "-" and disallowed file:// URLs, and redacts credentials', async () => {
    expect(validateRemoteGitUrl('--upload-pack=evil').ok).toBe(false);
    expect(validateRemoteGitUrl('-c core.sshCommand=evil').ok).toBe(false);
    expect(validateRemoteGitUrl('https://github.com/org/repo.git\nevil').ok).toBe(false);
    expect(validateRemoteGitUrl('http://github.com/org/repo.git').ok).toBe(false);
    expect(validateRemoteGitUrl('file:///tmp/repo.git').ok).toBe(false);
    expect(validateRemoteGitUrl('file:///tmp/repo.git', false).ok).toBe(false);
    expect(validateRemoteGitUrl('file:///tmp/repo.git', true).ok).toBe(true);
    expect(validateRemoteGitUrl('ssh://git@github.com/org/repo.git').ok).toBe(true);
    expect(validateRemoteGitUrl('git@github.com:org/repo.git').ok).toBe(true);

    expect(validateGithubRepo('../secret').ok).toBe(false);
    expect(validateGithubRepo('-owner/repo').ok).toBe(false);
    expect(validateGithubRepo('owner/repo').ok).toBe(true);

    const urlSecret = 'pat_embedded_secret_987654';
    const urlWithCreds = `https://x-access-token:${urlSecret}@127.0.0.1:1/nonexistent/repo.git`;
    const validated = validateRemoteGitUrl(urlWithCreds);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.sanitizedUrl).not.toContain(urlSecret);
      expect(validated.sanitizedUrl).not.toContain('x-access-token');
    }

    const mirrorsDir = makeTempDir('bureauhaus-secret-redact-');
    const failedMirror = await verifyRemoteGit({
      branch: 'main',
      commitShas: ['0123456789abcdef0123456789abcdef01234567'],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      config: {
        remoteUrl: urlWithCreds,
        mirrorsDir,
        projectSlug: 'redact-check',
        timeoutMs: 5000,
      },
    });
    expect(failedMirror.valid).toBe(false);
    expect(failedMirror.error_message).not.toContain(urlSecret);
    expect(JSON.stringify(failedMirror)).not.toContain(urlSecret);

    const disallowedFileRes = await verifyRemoteGit({
      branch: 'main',
      commitShas: ['0123456789abcdef0123456789abcdef01234567'],
      testCommand: 'npm run test:run',
      testExitCode: 0,
      config: {
        remoteUrl: 'file:///tmp/some-repo.git',
        mirrorsDir,
      },
    });
    expect(disallowedFileRes.valid).toBe(false);
    expect(disallowedFileRes.verification_details.reason).toBe('invalid_remote_url');

    expect(
      redactRemoteSecrets('error with https://user:mysecret@github.com/a/b.git and Bearer tok123', [
        'mysecret',
      ]),
    ).toBe('error with https://***@github.com/a/b.git and Bearer ***');
  });
});
