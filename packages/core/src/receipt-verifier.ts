import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { readBatesEnv } from './env.js';
import { verifyClientAttestation } from './receipt-attestation.js';
import { verifyRemoteGit, type RemoteGitConfig } from './remote-git-verifier.js';
import {
  loadPathMappingsFromEnv,
  translateHostToContainerPath,
  type PathMapping,
} from './path-mapping.js';
import type {
  ReceiptVerificationInput,
  ReceiptVerificationResult,
  ReceiptVerifier,
} from './store.js';
import type { ReceiptAttestation, VerificationMode } from './types.js';

const execFileAsync = promisify(execFile);

const GIT_SHA_PATTERN = /^[0-9a-fA-F]{4,64}$/;
const GIT_EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export interface GitReceiptVerifierOptions {
  now?: (() => Date) | undefined;
  attestationSecret?: string | undefined;
  maxAttestationSkewMs?: number | undefined;
  pathMappings?: readonly PathMapping[] | undefined;
  remoteGit?: RemoteGitConfig | undefined;
}

interface GitExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function normalizeOptionalString(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

async function runGit(cwd: string, args: ReadonlyArray<string>): Promise<GitExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', [...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const execErr = err as { stdout?: unknown; stderr?: unknown; message?: unknown };
    return {
      ok: false,
      stdout: typeof execErr.stdout === 'string' ? execErr.stdout.trim() : '',
      stderr:
        typeof execErr.stderr === 'string' && execErr.stderr.trim().length > 0
          ? execErr.stderr.trim()
          : typeof execErr.message === 'string'
            ? execErr.message
            : 'git command failed',
    };
  }
}

function buildFailureResult(
  mode: VerificationMode,
  branch: string,
  commitShas: string[],
  diffstat: string,
  errorMessage: string,
  details: Record<string, unknown>,
): ReceiptVerificationResult {
  return {
    valid: false,
    verification_mode: mode,
    branch,
    commit_shas: commitShas,
    diffstat,
    verification_details: details,
    verified_at: null,
    error_message: errorMessage,
  };
}

async function pathExistsOnDisk(targetPath: string): Promise<boolean> {
  try {
    await fs.stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function isDirectoryOnDisk(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Verifies proof-of-work receipts against a local git repository or worktree when bound
 * (applying host-to-container path mappings when configured), and falls back to
 * HMAC-signed client attestation (`client_attested`), remote git mirror / GitHub API
 * verification (`verified_remote`), or structural validation (`agent_asserted`)
 * when no local git directory resolves.
 */
export class GitReceiptVerifier implements ReceiptVerifier {
  private readonly now: () => Date;
  private readonly hasExplicitAttestationSecret: boolean;
  private readonly explicitAttestationSecret: string | undefined;
  private readonly maxAttestationSkewMs: number | undefined;
  private readonly explicitPathMappings: readonly PathMapping[] | undefined;
  private readonly explicitRemoteGit: RemoteGitConfig | undefined;

  constructor(options?: GitReceiptVerifierOptions) {
    this.now = options?.now ?? (() => new Date());
    this.hasExplicitAttestationSecret = typeof options?.attestationSecret === 'string';
    this.explicitAttestationSecret = normalizeOptionalString(options?.attestationSecret);
    this.maxAttestationSkewMs = options?.maxAttestationSkewMs;
    this.explicitPathMappings = options?.pathMappings;
    this.explicitRemoteGit = options?.remoteGit;
  }

  private resolveAttestationSecret(): string | undefined {
    if (this.hasExplicitAttestationSecret) {
      return this.explicitAttestationSecret;
    }
    return normalizeOptionalString(
      readBatesEnv('BATES_ATTESTATION_SECRET', 'BUREAUHAUS_ATTESTATION_SECRET'),
    );
  }

  private resolveRemoteGitConfig(input: ReceiptVerificationInput): RemoteGitConfig | undefined {
    const base = this.explicitRemoteGit;
    const override = input.remote_git;
    const remoteUrl =
      normalizeOptionalString(override?.remoteUrl) ?? normalizeOptionalString(base?.remoteUrl);
    const githubRepo =
      normalizeOptionalString(override?.githubRepo) ?? normalizeOptionalString(base?.githubRepo);

    if (!remoteUrl && !githubRepo) {
      return undefined;
    }

    const mirrorsDir =
      normalizeOptionalString(override?.mirrorsDir) ??
      normalizeOptionalString(base?.mirrorsDir) ??
      normalizeOptionalString(readBatesEnv('BATES_MIRRORS_DIR', 'BUREAUHAUS_MIRRORS_DIR'));
    const githubToken =
      normalizeOptionalString(override?.githubToken) ??
      normalizeOptionalString(base?.githubToken) ??
      normalizeOptionalString(readBatesEnv('BATES_GITHUB_TOKEN', 'BUREAUHAUS_GITHUB_TOKEN')) ??
      normalizeOptionalString(process.env.GITHUB_TOKEN);
    const projectSlug =
      normalizeOptionalString(override?.projectSlug) ??
      normalizeOptionalString(base?.projectSlug) ??
      normalizeOptionalString(input.card.repo);

    return {
      remoteUrl,
      mirrorsDir,
      githubRepo,
      githubToken,
      projectSlug,
      allowFileProtocolForTests:
        override?.allowFileProtocolForTests ?? base?.allowFileProtocolForTests,
      fetchFn: override?.fetchFn ?? base?.fetchFn,
      timeoutMs: override?.timeoutMs ?? base?.timeoutMs,
      verifyBranchRef: override?.verifyBranchRef ?? base?.verifyBranchRef,
    };
  }

  private async resolveGitDir(rawGitDir: string): Promise<{
    gitDirInput: string;
    translatedFrom?: string | undefined;
  }> {
    const mappings = this.explicitPathMappings ?? loadPathMappingsFromEnv();
    const mapped = translateHostToContainerPath(rawGitDir, mappings);
    if (mapped === null) {
      return { gitDirInput: rawGitDir };
    }

    const [rawExists, translatedExists] = await Promise.all([
      pathExistsOnDisk(path.resolve(rawGitDir)),
      pathExistsOnDisk(path.resolve(mapped.translated)),
    ]);

    if (!rawExists || translatedExists) {
      return {
        gitDirInput: mapped.translated,
        translatedFrom: rawGitDir,
      };
    }

    return { gitDirInput: rawGitDir };
  }

  async verify(input: ReceiptVerificationInput): Promise<ReceiptVerificationResult> {
    const { card, submission } = input;

    const rawShas = Array.isArray(submission.commit_shas)
      ? submission.commit_shas.map((sha) => (typeof sha === 'string' ? sha.trim() : ''))
      : [];
    const submittedBranch = normalizeOptionalString(submission.branch) ?? '';
    const hasSubmittedDiffstat = typeof submission.diffstat === 'string';
    const submittedDiffstat = hasSubmittedDiffstat ? submission.diffstat!.trim() : '';

    const rawGitDir =
      normalizeOptionalString(input.worktree_path) ??
      normalizeOptionalString(submission.worktree_path) ??
      normalizeOptionalString(card.worktree_path) ??
      normalizeOptionalString(input.repo_path) ??
      normalizeOptionalString(submission.repo_path);

    const remoteConfig = this.resolveRemoteGitConfig(input);

    if (!rawGitDir) {
      if (submission.attestation !== undefined) {
        return this.verifyClientAttestationSubmission(
          submission.attestation,
          submittedBranch,
          rawShas,
          hasSubmittedDiffstat,
          submittedDiffstat,
          submission.test_command,
          submission.test_exit_code,
        );
      }
      if (remoteConfig !== undefined) {
        return verifyRemoteGit({
          branch: submittedBranch,
          commitShas: rawShas,
          submittedDiffstat,
          testCommand: submission.test_command,
          testExitCode: submission.test_exit_code,
          config: remoteConfig,
          now: this.now,
        });
      }
      return this.verifyAgentAsserted(
        submittedBranch,
        rawShas,
        submittedDiffstat,
        submission.test_command,
        submission.test_exit_code,
      );
    }

    const resolved = await this.resolveGitDir(rawGitDir);
    const dirExists = await isDirectoryOnDisk(path.resolve(resolved.gitDirInput));

    if (dirExists) {
      return this.verifyAgainstLocalGit(
        resolved.gitDirInput,
        resolved.translatedFrom,
        submittedBranch,
        rawShas,
        submittedDiffstat,
        submission.test_command,
        submission.test_exit_code,
      );
    }

    if (submission.attestation !== undefined) {
      return this.verifyClientAttestationSubmission(
        submission.attestation,
        submittedBranch,
        rawShas,
        hasSubmittedDiffstat,
        submittedDiffstat,
        submission.test_command,
        submission.test_exit_code,
      );
    }

    if (remoteConfig !== undefined) {
      return verifyRemoteGit({
        branch: submittedBranch,
        commitShas: rawShas,
        submittedDiffstat,
        testCommand: submission.test_command,
        testExitCode: submission.test_exit_code,
        config: remoteConfig,
        now: this.now,
      });
    }

    return this.verifyAgainstLocalGit(
      resolved.gitDirInput,
      resolved.translatedFrom,
      submittedBranch,
      rawShas,
      submittedDiffstat,
      submission.test_command,
      submission.test_exit_code,
    );
  }

  private verifyClientAttestationSubmission(
    attestation: ReceiptAttestation,
    branch: string,
    commitShas: string[],
    hasSubmittedDiffstat: boolean,
    submittedDiffstat: string,
    testCommand: string,
    testExitCode: number,
  ): ReceiptVerificationResult {
    if (branch.length === 0) {
      return buildFailureResult(
        'client_attested',
        branch,
        commitShas,
        submittedDiffstat,
        'Receipt branch must be a non-empty string',
        { reason: 'missing_branch' },
      );
    }

    if (commitShas.length === 0) {
      return buildFailureResult(
        'client_attested',
        branch,
        commitShas,
        submittedDiffstat,
        'Receipt commit_shas must contain at least one commit SHA',
        { reason: 'empty_commit_shas' },
      );
    }

    for (const sha of commitShas) {
      if (!GIT_SHA_PATTERN.test(sha)) {
        return buildFailureResult(
          'client_attested',
          branch,
          commitShas,
          submittedDiffstat,
          `Malformed commit SHA "${sha}"`,
          { reason: 'malformed_commit_sha', invalid_sha: sha },
        );
      }
    }

    if (typeof testCommand !== 'string' || testCommand.trim().length === 0) {
      return buildFailureResult(
        'client_attested',
        branch,
        commitShas,
        submittedDiffstat,
        'Receipt test_command must be a non-empty string',
        { reason: 'missing_test_command' },
      );
    }

    if (!Number.isInteger(testExitCode)) {
      return buildFailureResult(
        'client_attested',
        branch,
        commitShas,
        submittedDiffstat,
        'Receipt test_exit_code must be an integer',
        { reason: 'invalid_test_exit_code' },
      );
    }

    const secret = this.resolveAttestationSecret();
    if (!secret) {
      return buildFailureResult(
        'client_attested',
        branch,
        commitShas,
        submittedDiffstat,
        'Client attestation secret is not configured',
        { reason: 'missing_secret' },
      );
    }

    const verified = verifyClientAttestation(attestation, secret, {
      now: this.now,
      maxSkewMs: this.maxAttestationSkewMs,
    });
    if (!verified.valid) {
      return buildFailureResult(
        'client_attested',
        branch,
        commitShas,
        submittedDiffstat,
        verified.error,
        { reason: verified.reason },
      );
    }

    const attested = verified.attestation;
    if (attested.branch.trim() !== branch) {
      return buildFailureResult(
        'client_attested',
        branch,
        commitShas,
        submittedDiffstat,
        `Attestation branch "${attested.branch}" does not match submission branch "${branch}"`,
        {
          reason: 'attestation_branch_mismatch',
          attestation_branch: attested.branch,
          submitted_branch: branch,
        },
      );
    }

    const attestedShas = attested.commit_shas.map((sha) => sha.trim());
    const shasMatch =
      attestedShas.length === commitShas.length &&
      attestedShas.every((sha, idx) => sha === commitShas[idx]);
    if (!shasMatch) {
      return buildFailureResult(
        'client_attested',
        branch,
        commitShas,
        submittedDiffstat,
        'Attestation commit_shas do not match submission commit_shas',
        {
          reason: 'attestation_commit_shas_mismatch',
          attestation_shas: attestedShas,
          submitted_shas: commitShas,
        },
      );
    }

    const attestedDiffstat = attested.diffstat.trim();
    if (hasSubmittedDiffstat && attestedDiffstat !== submittedDiffstat) {
      return buildFailureResult(
        'client_attested',
        branch,
        commitShas,
        submittedDiffstat,
        'Attestation diffstat does not match submission diffstat',
        {
          reason: 'attestation_diffstat_mismatch',
          attestation_diffstat: attestedDiffstat,
          submitted_diffstat: submittedDiffstat,
        },
      );
    }

    return {
      valid: true,
      verification_mode: 'client_attested',
      branch,
      commit_shas: commitShas,
      diffstat: attestedDiffstat,
      verification_details: {
        attestation_mode: attested.mode,
        signer_id: attested.signer_id ?? null,
        repo_fingerprint: attested.repo_fingerprint ?? null,
        worktree_hint: attested.worktree_hint ?? null,
        nonce: attested.nonce,
        attestation_verified_at: attested.verified_at,
        test_command: testCommand.trim(),
        test_exit_code: testExitCode,
      },
      verified_at: this.now().toISOString(),
    };
  }

  private verifyAgentAsserted(
    branch: string,
    commitShas: string[],
    diffstat: string,
    testCommand: string,
    testExitCode: number,
  ): ReceiptVerificationResult {
    if (branch.length === 0) {
      return buildFailureResult(
        'agent_asserted',
        branch,
        commitShas,
        diffstat,
        'Receipt branch must be a non-empty string',
        { reason: 'missing_branch' },
      );
    }

    if (commitShas.length === 0) {
      return buildFailureResult(
        'agent_asserted',
        branch,
        commitShas,
        diffstat,
        'Receipt commit_shas must contain at least one commit SHA',
        { reason: 'empty_commit_shas' },
      );
    }

    for (const sha of commitShas) {
      if (!GIT_SHA_PATTERN.test(sha)) {
        return buildFailureResult(
          'agent_asserted',
          branch,
          commitShas,
          diffstat,
          `Malformed commit SHA "${sha}"`,
          { reason: 'malformed_commit_sha', invalid_sha: sha },
        );
      }
    }

    if (typeof testCommand !== 'string' || testCommand.trim().length === 0) {
      return buildFailureResult(
        'agent_asserted',
        branch,
        commitShas,
        diffstat,
        'Receipt test_command must be a non-empty string',
        { reason: 'missing_test_command' },
      );
    }

    if (!Number.isInteger(testExitCode)) {
      return buildFailureResult(
        'agent_asserted',
        branch,
        commitShas,
        diffstat,
        'Receipt test_exit_code must be an integer',
        { reason: 'invalid_test_exit_code' },
      );
    }

    return {
      valid: true,
      verification_mode: 'agent_asserted',
      branch,
      commit_shas: commitShas,
      diffstat,
      verification_details: {
        reason: 'no_local_git_path',
        test_command: testCommand.trim(),
        test_exit_code: testExitCode,
      },
      verified_at: null,
    };
  }

  private async verifyAgainstLocalGit(
    gitDirInput: string,
    translatedFrom: string | undefined,
    submittedBranch: string,
    commitShas: string[],
    submittedDiffstat: string,
    testCommand: string,
    testExitCode: number,
  ): Promise<ReceiptVerificationResult> {
    const gitDir = path.resolve(gitDirInput);
    const mappingDetails =
      translatedFrom !== undefined
        ? {
            translated_from: translatedFrom,
            resolved_git_dir: gitDir,
          }
        : {};

    try {
      const stat = await fs.stat(gitDir);
      if (!stat.isDirectory()) {
        return buildFailureResult(
          'verified',
          submittedBranch,
          commitShas,
          submittedDiffstat,
          `Git path is not a directory: ${gitDir}`,
          { git_dir: gitDir, ...mappingDetails, reason: 'not_a_directory' },
        );
      }
    } catch {
      return buildFailureResult(
        'verified',
        submittedBranch,
        commitShas,
        submittedDiffstat,
        `Git directory does not exist: ${gitDir}`,
        { git_dir: gitDir, ...mappingDetails, reason: 'missing_directory' },
      );
    }

    const repoCheck = await runGit(gitDir, ['rev-parse', '--git-dir']);
    if (!repoCheck.ok) {
      return buildFailureResult(
        'verified',
        submittedBranch,
        commitShas,
        submittedDiffstat,
        `Path is not a git repository: ${gitDir}`,
        { git_dir: gitDir, ...mappingDetails, reason: 'not_a_git_repo', git_error: repoCheck.stderr },
      );
    }

    if (commitShas.length === 0) {
      return buildFailureResult(
        'verified',
        submittedBranch,
        commitShas,
        submittedDiffstat,
        'Receipt commit_shas must be non-empty when verifying against a local git repo',
        { git_dir: gitDir, ...mappingDetails, reason: 'empty_commit_shas' },
      );
    }

    const resolvedShas: string[] = [];
    for (const sha of commitShas) {
      if (!GIT_SHA_PATTERN.test(sha)) {
        return buildFailureResult(
          'verified',
          submittedBranch,
          commitShas,
          submittedDiffstat,
          `Malformed commit SHA "${sha}"`,
          { git_dir: gitDir, ...mappingDetails, reason: 'malformed_commit_sha', invalid_sha: sha },
        );
      }

      const verifyRes = await runGit(gitDir, ['rev-parse', '--verify', `${sha}^{commit}`]);
      if (!verifyRes.ok || verifyRes.stdout.length === 0) {
        return buildFailureResult(
          'verified',
          submittedBranch,
          commitShas,
          submittedDiffstat,
          `Commit SHA "${sha}" does not exist in repository ${gitDir}`,
          {
            git_dir: gitDir,
            ...mappingDetails,
            reason: 'commit_not_found',
            invalid_sha: sha,
            git_error: verifyRes.stderr,
          },
        );
      }
      resolvedShas.push(verifyRes.stdout);
    }

    const headBranchRes = await runGit(gitDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const headBranch = headBranchRes.ok ? headBranchRes.stdout : '';
    const branch = submittedBranch.length > 0 ? submittedBranch : headBranch;

    if (branch.length === 0) {
      return buildFailureResult(
        'verified',
        branch,
        resolvedShas,
        submittedDiffstat,
        'Unable to determine branch from submission or git HEAD',
        { git_dir: gitDir, ...mappingDetails, reason: 'missing_branch' },
      );
    }

    if (typeof testCommand !== 'string' || testCommand.trim().length === 0) {
      return buildFailureResult(
        'verified',
        branch,
        resolvedShas,
        submittedDiffstat,
        'Receipt test_command must be a non-empty string',
        { git_dir: gitDir, ...mappingDetails, reason: 'missing_test_command' },
      );
    }

    if (!Number.isInteger(testExitCode)) {
      return buildFailureResult(
        'verified',
        branch,
        resolvedShas,
        submittedDiffstat,
        'Receipt test_exit_code must be an integer',
        { git_dir: gitDir, ...mappingDetails, reason: 'invalid_test_exit_code' },
      );
    }

    const computedDiffstat = await this.computeDiffstat(gitDir, resolvedShas);
    const diffstat = computedDiffstat.length > 0 ? computedDiffstat : submittedDiffstat;

    return {
      valid: true,
      verification_mode: 'verified',
      branch,
      commit_shas: resolvedShas,
      diffstat,
      verification_details: {
        git_dir: gitDir,
        ...mappingDetails,
        head_branch: headBranch || null,
        submitted_branch: submittedBranch || null,
        submitted_shas: commitShas,
        resolved_shas: resolvedShas,
        computed_diffstat: computedDiffstat,
        submitted_diffstat: submittedDiffstat || null,
        test_command: testCommand.trim(),
        test_exit_code: testExitCode,
      },
      verified_at: this.now().toISOString(),
    };
  }

  private async computeDiffstat(
    gitDir: string,
    resolvedShas: ReadonlyArray<string>,
  ): Promise<string> {
    if (resolvedShas.length === 1) {
      const showRes = await runGit(gitDir, [
        'show',
        '--stat',
        '--format=',
        resolvedShas[0]!,
      ]);
      return showRes.ok ? showRes.stdout : '';
    }

    const firstSha = resolvedShas[0]!;
    const lastSha = resolvedShas[resolvedShas.length - 1]!;
    const parentCheck = await runGit(gitDir, ['rev-parse', '--verify', `${firstSha}^`]);
    const baseRef = parentCheck.ok ? parentCheck.stdout : GIT_EMPTY_TREE_SHA;

    const diffRes = await runGit(gitDir, ['diff', '--shortstat', baseRef, lastSha]);
    return diffRes.ok ? diffRes.stdout : '';
  }
}
