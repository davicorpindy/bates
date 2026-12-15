import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { verifyClientAttestation } from './receipt-attestation.js';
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

/**
 * Verifies proof-of-work receipts against a local git repository or worktree when bound,
 * and falls back to structural validation (`agent_asserted`) when no local git path is bound.
 */
export class GitReceiptVerifier implements ReceiptVerifier {
  private readonly now: () => Date;
  private readonly hasExplicitAttestationSecret: boolean;
  private readonly explicitAttestationSecret: string | undefined;
  private readonly maxAttestationSkewMs: number | undefined;

  constructor(options?: GitReceiptVerifierOptions) {
    this.now = options?.now ?? (() => new Date());
    this.hasExplicitAttestationSecret = typeof options?.attestationSecret === 'string';
    this.explicitAttestationSecret = normalizeOptionalString(options?.attestationSecret);
    this.maxAttestationSkewMs = options?.maxAttestationSkewMs;
  }

  private resolveAttestationSecret(): string | undefined {
    if (this.hasExplicitAttestationSecret) {
      return this.explicitAttestationSecret;
    }
    return normalizeOptionalString(process.env.BUREAUHAUS_ATTESTATION_SECRET);
  }

  async verify(input: ReceiptVerificationInput): Promise<ReceiptVerificationResult> {
    const { card, submission } = input;

    const rawShas = Array.isArray(submission.commit_shas)
      ? submission.commit_shas.map((sha) => (typeof sha === 'string' ? sha.trim() : ''))
      : [];
    const submittedBranch = normalizeOptionalString(submission.branch) ?? '';
    const hasSubmittedDiffstat = typeof submission.diffstat === 'string';
    const submittedDiffstat = hasSubmittedDiffstat ? submission.diffstat!.trim() : '';

    const gitDir =
      normalizeOptionalString(input.worktree_path) ??
      normalizeOptionalString(submission.worktree_path) ??
      normalizeOptionalString(card.worktree_path) ??
      normalizeOptionalString(input.repo_path) ??
      normalizeOptionalString(submission.repo_path);

    if (!gitDir) {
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
      return this.verifyAgentAsserted(
        submittedBranch,
        rawShas,
        submittedDiffstat,
        submission.test_command,
        submission.test_exit_code,
      );
    }

    if (submission.attestation !== undefined) {
      const resolvedGitDir = path.resolve(gitDir);
      let dirExists = false;
      try {
        const stat = await fs.stat(resolvedGitDir);
        dirExists = stat.isDirectory();
      } catch {
        dirExists = false;
      }
      if (!dirExists) {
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
    }

    return this.verifyAgainstLocalGit(
      gitDir,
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
    submittedBranch: string,
    commitShas: string[],
    submittedDiffstat: string,
    testCommand: string,
    testExitCode: number,
  ): Promise<ReceiptVerificationResult> {
    const gitDir = path.resolve(gitDirInput);

    try {
      const stat = await fs.stat(gitDir);
      if (!stat.isDirectory()) {
        return buildFailureResult(
          'verified',
          submittedBranch,
          commitShas,
          submittedDiffstat,
          `Git path is not a directory: ${gitDir}`,
          { git_dir: gitDir, reason: 'not_a_directory' },
        );
      }
    } catch {
      return buildFailureResult(
        'verified',
        submittedBranch,
        commitShas,
        submittedDiffstat,
        `Git directory does not exist: ${gitDir}`,
        { git_dir: gitDir, reason: 'missing_directory' },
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
        { git_dir: gitDir, reason: 'not_a_git_repo', git_error: repoCheck.stderr },
      );
    }

    if (commitShas.length === 0) {
      return buildFailureResult(
        'verified',
        submittedBranch,
        commitShas,
        submittedDiffstat,
        'Receipt commit_shas must be non-empty when verifying against a local git repo',
        { git_dir: gitDir, reason: 'empty_commit_shas' },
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
          { git_dir: gitDir, reason: 'malformed_commit_sha', invalid_sha: sha },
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
        { git_dir: gitDir, reason: 'missing_branch' },
      );
    }

    if (typeof testCommand !== 'string' || testCommand.trim().length === 0) {
      return buildFailureResult(
        'verified',
        branch,
        resolvedShas,
        submittedDiffstat,
        'Receipt test_command must be a non-empty string',
        { git_dir: gitDir, reason: 'missing_test_command' },
      );
    }

    if (!Number.isInteger(testExitCode)) {
      return buildFailureResult(
        'verified',
        branch,
        resolvedShas,
        submittedDiffstat,
        'Receipt test_exit_code must be an integer',
        { git_dir: gitDir, reason: 'invalid_test_exit_code' },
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
