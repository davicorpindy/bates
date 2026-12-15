import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ReceiptVerificationResult } from './store.js';

const execFileAsync = promisify(execFile);

const GIT_SHA_PATTERN = /^[0-9a-fA-F]{4,64}$/;
const GIT_EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const DEFAULT_GIT_TIMEOUT_MS = 30_000;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

const CONTROL_OR_WHITESPACE_PATTERN = /[\s\x00-\x1f\x7f]/;
const SCP_GIT_URL_PATTERN = /^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+):([A-Za-z0-9._/-]+)$/;
const GITHUB_REPO_PATTERN = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

export interface RemoteGitConfig {
  remoteUrl?: string | undefined;
  mirrorsDir?: string | undefined;
  githubRepo?: string | undefined;
  githubToken?: string | undefined;
  projectSlug?: string | undefined;
  allowFileProtocolForTests?: boolean | undefined;
  fetchFn?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
  verifyBranchRef?: boolean | undefined;
}

export interface VerifyRemoteGitInput {
  branch: string;
  commitShas: ReadonlyArray<string>;
  submittedDiffstat?: string | undefined;
  testCommand: string;
  testExitCode: number;
  config: RemoteGitConfig;
  now?: (() => Date) | undefined;
}

export type RemoteUrlValidationResult =
  | {
      ok: true;
      url: string;
      sanitizedUrl: string;
      secrets: string[];
    }
  | {
      ok: false;
      error: string;
    };

export type GithubRepoValidationResult =
  | {
      ok: true;
      owner: string;
      repo: string;
      normalized: string;
    }
  | {
      ok: false;
      error: string;
    };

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

function buildRemoteFailureResult(
  branch: string,
  commitShas: ReadonlyArray<string>,
  diffstat: string,
  errorMessage: string,
  details: Record<string, unknown>,
  secrets: ReadonlyArray<string | undefined>,
): ReceiptVerificationResult {
  return {
    valid: false,
    verification_mode: 'verified_remote',
    branch,
    commit_shas: [...commitShas],
    diffstat,
    verification_details: redactDetailsObject(details, secrets),
    verified_at: null,
    error_message: redactRemoteSecrets(errorMessage, secrets),
  };
}

/**
 * Redacts embedded URL credentials, Bearer tokens, and explicit secrets from strings.
 */
export function redactRemoteSecrets(
  text: string,
  secrets: ReadonlyArray<string | undefined> = [],
): string {
  let out = text
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/@\s]+)@/g, '$1***@')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***');

  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length === 0) {
      continue;
    }
    out = out.split(secret).join('***');
  }
  return out;
}

function redactDetailsValue(
  value: unknown,
  secrets: ReadonlyArray<string | undefined>,
): unknown {
  if (typeof value === 'string') {
    return redactRemoteSecrets(value, secrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDetailsValue(item, secrets));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactDetailsValue(v, secrets);
    }
    return out;
  }
  return value;
}

function redactDetailsObject(
  details: Record<string, unknown>,
  secrets: ReadonlyArray<string | undefined>,
): Record<string, unknown> {
  return redactDetailsValue(details, secrets) as Record<string, unknown>;
}

/**
 * Validates a remote git URL against allowed transports (`https://`, `ssh://`,
 * `git@host:owner/repo[.git]`, and `file://` only when `allowFileProtocolForTests` is true)
 * and extracts embedded credentials for redaction.
 */
export function validateRemoteGitUrl(
  rawUrl: string,
  allowFileProtocolForTests = false,
): RemoteUrlValidationResult {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'Remote git URL must be a string' };
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Remote git URL must be a non-empty string' };
  }
  if (trimmed.startsWith('-')) {
    return {
      ok: false,
      error: 'Remote git URL must not start with "-" (git flag injection rejected)',
    };
  }
  if (CONTROL_OR_WHITESPACE_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error: 'Remote git URL must not contain whitespace or control characters',
    };
  }

  if (trimmed.includes('://')) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { ok: false, error: 'Remote git URL is malformed' };
    }

    const secrets: string[] = [];
    if (parsed.password) {
      secrets.push(parsed.password);
      try {
        secrets.push(decodeURIComponent(parsed.password));
      } catch {
        // Ignore invalid percent encoding
      }
    }
    if (parsed.username && parsed.password) {
      secrets.push(`${parsed.username}:${parsed.password}`);
    }

    const sanitized = new URL(parsed.toString());
    if (sanitized.username || sanitized.password) {
      sanitized.username = '***';
      sanitized.password = '';
    }
    const sanitizedUrl = sanitized.toString();

    if (parsed.protocol === 'file:') {
      if (!allowFileProtocolForTests) {
        return {
          ok: false,
          error:
            'Remote git URL with file:// protocol is disallowed unless allowFileProtocolForTests is true',
        };
      }
      if (!parsed.pathname || parsed.pathname === '/') {
        return { ok: false, error: 'file:// remote git URL must specify a repository path' };
      }
      return { ok: true, url: trimmed, sanitizedUrl, secrets };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'ssh:') {
      return {
        ok: false,
        error: `Unsupported remote git URL protocol "${parsed.protocol}" (allowed: https:, ssh:, git@host:repo)`,
      };
    }

    if (!parsed.hostname || parsed.hostname.startsWith('-')) {
      return { ok: false, error: 'Remote git URL hostname is invalid' };
    }

    const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
    if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
      return { ok: false, error: 'Remote git URL path is invalid' };
    }

    return { ok: true, url: trimmed, sanitizedUrl, secrets };
  }

  const scpMatch = SCP_GIT_URL_PATTERN.exec(trimmed);
  if (!scpMatch) {
    return {
      ok: false,
      error:
        'Remote git URL must use https://, ssh://, or git@<host>:<owner>/<repo>[.git] syntax',
    };
  }

  const [, user, host, repoPath] = scpMatch;
  if (!user || !host || !repoPath || user.startsWith('-') || host.startsWith('-')) {
    return { ok: false, error: 'Invalid SCP-style remote git URL' };
  }
  const pathSegments = repoPath.split('/');
  if (
    repoPath.startsWith('-') ||
    repoPath.startsWith('/') ||
    pathSegments.some((s) => s.length === 0 || s === '.' || s === '..')
  ) {
    return { ok: false, error: 'Invalid repository path in SCP-style remote git URL' };
  }

  return { ok: true, url: trimmed, sanitizedUrl: trimmed, secrets: [] };
}

/**
 * Validates a GitHub `owner/repo` slug against traversal and leading `-` flags.
 */
export function validateGithubRepo(rawRepo: string): GithubRepoValidationResult {
  if (typeof rawRepo !== 'string') {
    return { ok: false, error: 'githubRepo must be a string' };
  }
  const trimmed = rawRepo.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'githubRepo must be a non-empty owner/repo string' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'githubRepo must not start with "-"' };
  }
  if (CONTROL_OR_WHITESPACE_PATTERN.test(trimmed)) {
    return { ok: false, error: 'githubRepo must not contain whitespace or control characters' };
  }

  const match = GITHUB_REPO_PATTERN.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'githubRepo must match "<owner>/<repo>" format' };
  }
  const owner = match[1]!;
  const repo = match[2]!;
  if (
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    owner.startsWith('-') ||
    repo.startsWith('-')
  ) {
    return { ok: false, error: 'githubRepo contains invalid path segment' };
  }

  return {
    ok: true,
    owner,
    repo,
    normalized: `${owner}/${repo}`,
  };
}

/**
 * Produces a path-safe slug for bare mirror directories under `mirrorsDir`.
 */
export function sanitizeMirrorSlug(rawSlug: string): string {
  const cleaned = rawSlug
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .replace(/[.-]+$/, '');
  return cleaned.length > 0 ? cleaned : 'mirror';
}

function deriveMirrorSlug(config: RemoteGitConfig, sanitizedUrl: string): string {
  const explicitSlug = normalizeOptionalString(config.projectSlug);
  if (explicitSlug) {
    return sanitizeMirrorSlug(explicitSlug);
  }
  const hash = createHash('sha256').update(sanitizedUrl).digest('hex').slice(0, 8);
  const tail = sanitizedUrl.split('/').pop()?.replace(/\.git$/i, '') ?? 'repo';
  return `${sanitizeMirrorSlug(tail)}-${hash}`;
}

async function runGit(
  cwd: string,
  args: ReadonlyArray<string>,
  timeoutMs: number,
  secrets: ReadonlyArray<string | undefined>,
): Promise<GitExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', [...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
      timeout: timeoutMs,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return {
      ok: true,
      stdout: stdout.trim(),
      stderr: redactRemoteSecrets(stderr.trim(), secrets),
    };
  } catch (err) {
    const execErr = err as { stdout?: unknown; stderr?: unknown; message?: unknown };
    const rawStderr =
      typeof execErr.stderr === 'string' && execErr.stderr.trim().length > 0
        ? execErr.stderr.trim()
        : typeof execErr.message === 'string'
          ? execErr.message
          : 'git command failed';
    return {
      ok: false,
      stdout: typeof execErr.stdout === 'string' ? execErr.stdout.trim() : '',
      stderr: redactRemoteSecrets(rawStderr, secrets),
    };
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

function validateCommonSubmissionFields(
  branch: string,
  commitShas: ReadonlyArray<string>,
  submittedDiffstat: string,
  testCommand: string,
  testExitCode: number,
  secrets: ReadonlyArray<string | undefined>,
): ReceiptVerificationResult | null {
  if (branch.length === 0) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      'Receipt branch must be a non-empty string',
      { reason: 'missing_branch' },
      secrets,
    );
  }

  if (commitShas.length === 0) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      'Receipt commit_shas must contain at least one commit SHA',
      { reason: 'empty_commit_shas' },
      secrets,
    );
  }

  for (const sha of commitShas) {
    if (!GIT_SHA_PATTERN.test(sha)) {
      return buildRemoteFailureResult(
        branch,
        commitShas,
        submittedDiffstat,
        `Malformed commit SHA "${sha}"`,
        { reason: 'malformed_commit_sha', invalid_sha: sha },
        secrets,
      );
    }
  }

  if (typeof testCommand !== 'string' || testCommand.trim().length === 0) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      'Receipt test_command must be a non-empty string',
      { reason: 'missing_test_command' },
      secrets,
    );
  }

  if (!Number.isInteger(testExitCode)) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      'Receipt test_exit_code must be an integer',
      { reason: 'invalid_test_exit_code' },
      secrets,
    );
  }

  return null;
}

async function verifyViaGitMirror(input: VerifyRemoteGitInput): Promise<ReceiptVerificationResult> {
  const { config } = input;
  const now = input.now ?? (() => new Date());
  const branch = input.branch.trim();
  const commitShas = input.commitShas.map((s) => s.trim());
  const submittedDiffstat = input.submittedDiffstat?.trim() ?? '';
  const timeoutMs = config.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const secrets: Array<string | undefined> = [config.githubToken];

  const rawRemoteUrl = normalizeOptionalString(config.remoteUrl);
  if (!rawRemoteUrl) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      'Remote git mirror verification requires remoteUrl',
      { remote_source: 'git_mirror', reason: 'missing_remote_url' },
      secrets,
    );
  }

  const urlCheck = validateRemoteGitUrl(
    rawRemoteUrl,
    config.allowFileProtocolForTests === true,
  );
  if (!urlCheck.ok) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      urlCheck.error,
      { remote_source: 'git_mirror', reason: 'invalid_remote_url' },
      [...secrets, rawRemoteUrl],
    );
  }

  const allSecrets = [...secrets, ...urlCheck.secrets];

  const commonErr = validateCommonSubmissionFields(
    branch,
    commitShas,
    submittedDiffstat,
    input.testCommand,
    input.testExitCode,
    allSecrets,
  );
  if (commonErr) {
    return commonErr;
  }

  const rawMirrorsDir = normalizeOptionalString(config.mirrorsDir);
  if (!rawMirrorsDir) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      'Remote git mirror verification requires mirrorsDir (or BUREAUHAUS_MIRRORS_DIR)',
      {
        remote_source: 'git_mirror',
        remote_url: urlCheck.sanitizedUrl,
        reason: 'missing_mirrors_dir',
      },
      allSecrets,
    );
  }

  const resolvedMirrorsDir = path.resolve(rawMirrorsDir);
  const slug = deriveMirrorSlug(config, urlCheck.sanitizedUrl);
  const mirrorDir = path.resolve(resolvedMirrorsDir, `${slug}.git`);
  const rel = path.relative(resolvedMirrorsDir, mirrorDir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      'Invalid mirror directory path traversal rejected',
      {
        remote_source: 'git_mirror',
        remote_url: urlCheck.sanitizedUrl,
        reason: 'invalid_mirror_path',
      },
      allSecrets,
    );
  }

  await fs.mkdir(resolvedMirrorsDir, { recursive: true });

  const mirrorExists = await isDirectoryOnDisk(mirrorDir);
  if (!mirrorExists) {
    const cloneRes = await runGit(
      resolvedMirrorsDir,
      ['clone', '--mirror', '--', urlCheck.url, mirrorDir],
      timeoutMs,
      allSecrets,
    );
    if (!cloneRes.ok) {
      return buildRemoteFailureResult(
        branch,
        commitShas,
        submittedDiffstat,
        `Failed to clone remote git mirror for ${urlCheck.sanitizedUrl}`,
        {
          remote_source: 'git_mirror',
          remote_url: urlCheck.sanitizedUrl,
          mirror_dir: mirrorDir,
          reason: 'mirror_clone_failed',
          git_error: cloneRes.stderr,
        },
        allSecrets,
      );
    }
  } else {
    const bareCheck = await runGit(
      mirrorDir,
      ['rev-parse', '--is-bare-repository'],
      timeoutMs,
      allSecrets,
    );
    if (!bareCheck.ok || bareCheck.stdout !== 'true') {
      return buildRemoteFailureResult(
        branch,
        commitShas,
        submittedDiffstat,
        `Existing mirror path is not a bare git repository: ${mirrorDir}`,
        {
          remote_source: 'git_mirror',
          remote_url: urlCheck.sanitizedUrl,
          mirror_dir: mirrorDir,
          reason: 'invalid_mirror_repo',
          git_error: bareCheck.stderr,
        },
        allSecrets,
      );
    }

    const setUrlRes = await runGit(
      mirrorDir,
      ['remote', 'set-url', 'origin', '--', urlCheck.url],
      timeoutMs,
      allSecrets,
    );
    if (!setUrlRes.ok) {
      return buildRemoteFailureResult(
        branch,
        commitShas,
        submittedDiffstat,
        `Failed to update remote URL on mirror ${mirrorDir}`,
        {
          remote_source: 'git_mirror',
          remote_url: urlCheck.sanitizedUrl,
          mirror_dir: mirrorDir,
          reason: 'mirror_remote_set_url_failed',
          git_error: setUrlRes.stderr,
        },
        allSecrets,
      );
    }

    const fetchRes = await runGit(
      mirrorDir,
      ['fetch', '--prune', 'origin'],
      timeoutMs,
      allSecrets,
    );
    if (!fetchRes.ok) {
      return buildRemoteFailureResult(
        branch,
        commitShas,
        submittedDiffstat,
        `Failed to fetch remote git mirror from ${urlCheck.sanitizedUrl}`,
        {
          remote_source: 'git_mirror',
          remote_url: urlCheck.sanitizedUrl,
          mirror_dir: mirrorDir,
          reason: 'mirror_fetch_failed',
          git_error: fetchRes.stderr,
        },
        allSecrets,
      );
    }
  }

  const resolvedShas: string[] = [];
  for (const sha of commitShas) {
    const catFileRes = await runGit(
      mirrorDir,
      ['cat-file', '-e', `${sha}^{commit}`],
      timeoutMs,
      allSecrets,
    );
    if (!catFileRes.ok) {
      return buildRemoteFailureResult(
        branch,
        commitShas,
        submittedDiffstat,
        `Commit SHA "${sha}" does not exist in remote mirror ${urlCheck.sanitizedUrl}`,
        {
          remote_source: 'git_mirror',
          remote_url: urlCheck.sanitizedUrl,
          mirror_dir: mirrorDir,
          reason: 'commit_not_found',
          invalid_sha: sha,
          git_error: catFileRes.stderr,
        },
        allSecrets,
      );
    }

    const revParseRes = await runGit(
      mirrorDir,
      ['rev-parse', '--verify', `${sha}^{commit}`],
      timeoutMs,
      allSecrets,
    );
    if (!revParseRes.ok || revParseRes.stdout.length === 0) {
      return buildRemoteFailureResult(
        branch,
        commitShas,
        submittedDiffstat,
        `Unable to resolve commit SHA "${sha}" in remote mirror ${urlCheck.sanitizedUrl}`,
        {
          remote_source: 'git_mirror',
          remote_url: urlCheck.sanitizedUrl,
          mirror_dir: mirrorDir,
          reason: 'commit_not_found',
          invalid_sha: sha,
          git_error: revParseRes.stderr,
        },
        allSecrets,
      );
    }
    resolvedShas.push(revParseRes.stdout);
  }

  let resolvedBranchRef: string | null = null;
  const candidateRefs = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`];
  for (const candidateRef of candidateRefs) {
    const refRes = await runGit(
      mirrorDir,
      ['show-ref', '--verify', '--quiet', candidateRef],
      timeoutMs,
      allSecrets,
    );
    if (refRes.ok) {
      resolvedBranchRef = candidateRef;
      break;
    }
  }

  if (resolvedBranchRef !== null) {
    for (const resolvedSha of resolvedShas) {
      const ancestorRes = await runGit(
        mirrorDir,
        ['merge-base', '--is-ancestor', resolvedSha, resolvedBranchRef],
        timeoutMs,
        allSecrets,
      );
      if (!ancestorRes.ok) {
        return buildRemoteFailureResult(
          branch,
          resolvedShas,
          submittedDiffstat,
          `Commit SHA "${resolvedSha}" is not an ancestor of branch "${branch}" (${resolvedBranchRef})`,
          {
            remote_source: 'git_mirror',
            remote_url: urlCheck.sanitizedUrl,
            mirror_dir: mirrorDir,
            branch,
            resolved_branch_ref: resolvedBranchRef,
            reason: 'commit_not_on_branch',
            invalid_sha: resolvedSha,
            git_error: ancestorRes.stderr,
          },
          allSecrets,
        );
      }
    }
  } else if (config.verifyBranchRef === true) {
    return buildRemoteFailureResult(
      branch,
      resolvedShas,
      submittedDiffstat,
      `Branch ref "${branch}" was not found in remote mirror ${urlCheck.sanitizedUrl}`,
      {
        remote_source: 'git_mirror',
        remote_url: urlCheck.sanitizedUrl,
        mirror_dir: mirrorDir,
        branch,
        reason: 'branch_not_found',
      },
      allSecrets,
    );
  }

  const firstSha = resolvedShas[0]!;
  const lastSha = resolvedShas[resolvedShas.length - 1]!;
  const parentCheck = await runGit(
    mirrorDir,
    ['rev-parse', '--verify', `${firstSha}^`],
    timeoutMs,
    allSecrets,
  );
  const baseRef = parentCheck.ok ? parentCheck.stdout : GIT_EMPTY_TREE_SHA;
  const diffRes = await runGit(
    mirrorDir,
    ['diff', '--shortstat', baseRef, lastSha],
    timeoutMs,
    allSecrets,
  );
  const computedDiffstat = diffRes.ok ? diffRes.stdout : '';
  const diffstat = computedDiffstat.length > 0 ? computedDiffstat : submittedDiffstat;

  return {
    valid: true,
    verification_mode: 'verified_remote',
    branch,
    commit_shas: resolvedShas,
    diffstat,
    verification_details: redactDetailsObject(
      {
        remote_source: 'git_mirror',
        remote_url: urlCheck.sanitizedUrl,
        mirror_dir: mirrorDir,
        branch,
        resolved_branch_ref: resolvedBranchRef,
        branch_ref_verified: resolvedBranchRef !== null,
        submitted_shas: commitShas,
        resolved_shas: resolvedShas,
        computed_diffstat: computedDiffstat,
        submitted_diffstat: submittedDiffstat || null,
        test_command: input.testCommand.trim(),
        test_exit_code: input.testExitCode,
      },
      allSecrets,
    ),
    verified_at: now().toISOString(),
  };
}

interface GithubCommitApiResponse {
  sha?: unknown;
  stats?: {
    total?: unknown;
    additions?: unknown;
    deletions?: unknown;
  };
  files?: unknown;
}

interface GithubCompareApiResponse {
  status?: unknown;
}

function formatGithubDiffstat(
  filesChanged: number,
  additions: number,
  deletions: number,
): string {
  if (filesChanged === 0 && additions === 0 && deletions === 0) {
    return '';
  }
  const parts: string[] = [
    `${filesChanged} ${filesChanged === 1 ? 'file' : 'files'} changed`,
  ];
  if (additions > 0) {
    parts.push(`${additions} ${additions === 1 ? 'insertion(+)' : 'insertions(+)'}`);
  }
  if (deletions > 0) {
    parts.push(`${deletions} ${deletions === 1 ? 'deletion(-)' : 'deletions(-)'}`);
  }
  return parts.join(', ');
}

async function fetchJsonWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  secrets: ReadonlyArray<string | undefined>,
): Promise<
  | { ok: true; status: number; data: unknown }
  | { ok: false; status?: number | undefined; reason: string; error: string }
> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchFn(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        reason: response.status === 404 ? 'commit_not_found' : 'github_api_http_error',
        error: `GitHub API returned HTTP ${response.status} for ${url}`,
      };
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch (parseErr) {
      const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
      return {
        ok: false,
        status: response.status,
        reason: 'github_api_invalid_json',
        error: `Failed to parse GitHub API JSON response: ${redactRemoteSecrets(msg, secrets)}`,
      };
    }

    return { ok: true, status: response.status, data: parsed };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: 'github_api_network_error',
      error: `GitHub API request failed: ${redactRemoteSecrets(msg, secrets)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyViaGithubApi(input: VerifyRemoteGitInput): Promise<ReceiptVerificationResult> {
  const { config } = input;
  const now = input.now ?? (() => new Date());
  const branch = input.branch.trim();
  const commitShas = input.commitShas.map((s) => s.trim());
  const submittedDiffstat = input.submittedDiffstat?.trim() ?? '';
  const githubToken = normalizeOptionalString(config.githubToken);
  const secrets: Array<string | undefined> = [githubToken];

  const rawRepo = normalizeOptionalString(config.githubRepo);
  if (!rawRepo) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      'GitHub API verification requires githubRepo (<owner>/<repo>)',
      { remote_source: 'github_api', reason: 'missing_github_repo' },
      secrets,
    );
  }

  const repoCheck = validateGithubRepo(rawRepo);
  if (!repoCheck.ok) {
    return buildRemoteFailureResult(
      branch,
      commitShas,
      submittedDiffstat,
      repoCheck.error,
      { remote_source: 'github_api', reason: 'invalid_github_repo' },
      secrets,
    );
  }

  const commonErr = validateCommonSubmissionFields(
    branch,
    commitShas,
    submittedDiffstat,
    input.testCommand,
    input.testExitCode,
    secrets,
  );
  if (commonErr) {
    return commonErr;
  }

  const fetchFn = config.fetchFn ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'bureauhaus-receipt-verifier',
  };
  if (githubToken) {
    headers.Authorization = `Bearer ${githubToken}`;
  }

  const resolvedShas: string[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  const touchedFiles = new Set<string>();
  let fallbackFilesCount = 0;
  let sawStatsOrFiles = false;

  for (const sha of commitShas) {
    const commitUrl = `https://api.github.com/repos/${repoCheck.owner}/${repoCheck.repo}/commits/${encodeURIComponent(sha)}`;
    const res = await fetchJsonWithTimeout(fetchFn, commitUrl, headers, timeoutMs, secrets);
    if (!res.ok) {
      return buildRemoteFailureResult(
        branch,
        commitShas,
        submittedDiffstat,
        res.status === 404
          ? `Commit SHA "${sha}" was not found in GitHub repo ${repoCheck.normalized}`
          : res.error,
        {
          remote_source: 'github_api',
          github_repo: repoCheck.normalized,
          reason: res.reason,
          ...(res.status !== undefined ? { http_status: res.status } : {}),
          invalid_sha: sha,
        },
        secrets,
      );
    }

    const payload = res.data as GithubCommitApiResponse;
    if (
      typeof payload !== 'object' ||
      payload === null ||
      typeof payload.sha !== 'string' ||
      !GIT_SHA_PATTERN.test(payload.sha.trim())
    ) {
      return buildRemoteFailureResult(
        branch,
        commitShas,
        submittedDiffstat,
        `GitHub API returned malformed commit payload for "${sha}"`,
        {
          remote_source: 'github_api',
          github_repo: repoCheck.normalized,
          reason: 'github_api_invalid_payload',
          invalid_sha: sha,
        },
        secrets,
      );
    }

    resolvedShas.push(payload.sha.trim());

    if (payload.stats && typeof payload.stats === 'object') {
      const additions =
        typeof payload.stats.additions === 'number' && Number.isFinite(payload.stats.additions)
          ? payload.stats.additions
          : 0;
      const deletions =
        typeof payload.stats.deletions === 'number' && Number.isFinite(payload.stats.deletions)
          ? payload.stats.deletions
          : 0;
      if (additions > 0 || deletions > 0 || typeof payload.stats.total === 'number') {
        sawStatsOrFiles = true;
      }
      totalAdditions += additions;
      totalDeletions += deletions;
    }

    if (Array.isArray(payload.files)) {
      sawStatsOrFiles = true;
      for (const fileEntry of payload.files) {
        if (
          fileEntry !== null &&
          typeof fileEntry === 'object' &&
          'filename' in fileEntry &&
          typeof (fileEntry as { filename?: unknown }).filename === 'string'
        ) {
          touchedFiles.add((fileEntry as { filename: string }).filename);
        } else {
          fallbackFilesCount += 1;
        }
      }
    }
  }

  let branchRefVerified = false;
  if (config.verifyBranchRef === true) {
    const lastSha = resolvedShas[resolvedShas.length - 1]!;
    const compareUrl = `https://api.github.com/repos/${repoCheck.owner}/${repoCheck.repo}/compare/${encodeURIComponent(branch)}...${encodeURIComponent(lastSha)}`;
    const compareRes = await fetchJsonWithTimeout(
      fetchFn,
      compareUrl,
      headers,
      timeoutMs,
      secrets,
    );
    if (!compareRes.ok) {
      return buildRemoteFailureResult(
        branch,
        resolvedShas,
        submittedDiffstat,
        `Unable to verify branch "${branch}" against commit "${lastSha}" on GitHub repo ${repoCheck.normalized}`,
        {
          remote_source: 'github_api',
          github_repo: repoCheck.normalized,
          branch,
          reason:
            compareRes.status === 404 ? 'branch_not_found' : compareRes.reason,
          ...(compareRes.status !== undefined
            ? { http_status: compareRes.status }
            : {}),
        },
        secrets,
      );
    }

    const compareData = compareRes.data as GithubCompareApiResponse;
    const status =
      compareData !== null && typeof compareData === 'object'
        ? compareData.status
        : undefined;
    if (status !== 'identical' && status !== 'behind') {
      return buildRemoteFailureResult(
        branch,
        resolvedShas,
        submittedDiffstat,
        `Commit "${lastSha}" is not on branch "${branch}" in GitHub repo ${repoCheck.normalized} (compare status: ${String(status)})`,
        {
          remote_source: 'github_api',
          github_repo: repoCheck.normalized,
          branch,
          reason: 'commit_not_on_branch',
          compare_status: typeof status === 'string' ? status : null,
        },
        secrets,
      );
    }
    branchRefVerified = true;
  }

  const filesChanged = touchedFiles.size + fallbackFilesCount;
  const computedDiffstat = sawStatsOrFiles
    ? formatGithubDiffstat(filesChanged, totalAdditions, totalDeletions)
    : '';
  const diffstat = computedDiffstat.length > 0 ? computedDiffstat : submittedDiffstat;

  return {
    valid: true,
    verification_mode: 'verified_remote',
    branch,
    commit_shas: resolvedShas,
    diffstat,
    verification_details: redactDetailsObject(
      {
        remote_source: 'github_api',
        github_repo: repoCheck.normalized,
        branch,
        branch_ref_verified: branchRefVerified,
        submitted_shas: commitShas,
        resolved_shas: resolvedShas,
        computed_diffstat: computedDiffstat,
        submitted_diffstat: submittedDiffstat || null,
        ...(sawStatsOrFiles
          ? {
              files_changed: filesChanged,
              additions: totalAdditions,
              deletions: totalDeletions,
            }
          : {}),
        test_command: input.testCommand.trim(),
        test_exit_code: input.testExitCode,
      },
      secrets,
    ),
    verified_at: now().toISOString(),
  };
}

/**
 * Verifies proof-of-work receipts against either a bare git mirror (`remoteUrl` + `mirrorsDir`)
 * or the GitHub Commits API (`githubRepo`), failing closed when unreachable or missing.
 */
export async function verifyRemoteGit(
  input: VerifyRemoteGitInput,
): Promise<ReceiptVerificationResult> {
  const { config } = input;
  const hasRemoteUrl = normalizeOptionalString(config.remoteUrl) !== undefined;
  const hasMirrorsDir = normalizeOptionalString(config.mirrorsDir) !== undefined;
  const hasGithubRepo = normalizeOptionalString(config.githubRepo) !== undefined;

  if (hasRemoteUrl && hasMirrorsDir) {
    return verifyViaGitMirror(input);
  }
  if (hasGithubRepo) {
    return verifyViaGithubApi(input);
  }
  if (hasRemoteUrl) {
    return verifyViaGitMirror(input);
  }

  return buildRemoteFailureResult(
    input.branch.trim(),
    input.commitShas.map((s) => s.trim()),
    input.submittedDiffstat?.trim() ?? '',
    'Remote git verification requires either remoteUrl + mirrorsDir or githubRepo',
    { reason: 'missing_remote_git_config' },
    [config.githubToken],
  );
}
