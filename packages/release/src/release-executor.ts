import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { errors, type Release } from '@bureauhaus/core';

const execFileAsync = promisify(execFile);

export const ReleaseExecutionActionsSchema = z.object({
  write_changelog: z.boolean().optional(),
  bump_package_version: z.boolean().optional(),
  create_git_tag: z.boolean().optional(),
  publish_github_release: z.boolean().optional(),
  dry_run: z.boolean().optional(),
});

export type ReleaseExecutionActions = z.infer<
  typeof ReleaseExecutionActionsSchema
>;

export type ReleaseExecutionStepStatus = 'pending' | 'ready' | 'blocked';

export interface ReleaseExecutionPlanStep {
  id: string;
  label: string;
  enabled: boolean;
  status: ReleaseExecutionStepStatus;
  detail: string;
}

export interface ReleaseExecutionPlan {
  release_id: string;
  version: string;
  tag_name: string;
  repo_path: string;
  changelog_path: string;
  changelog_entry: string;
  changelog_already_present: boolean;
  package_json_path: string;
  current_package_version: string | null;
  next_package_version: string;
  git_clean: boolean;
  git_head: string | null;
  tag_exists: boolean;
  steps: ReleaseExecutionPlanStep[];
}

export interface ExecutionStepResult {
  step: string;
  status: 'ok' | 'skipped' | 'failed';
  detail: string;
}

export interface ExecuteReleaseActionsResult {
  plan: ReleaseExecutionPlan;
  results: ExecutionStepResult[];
}

interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  notFound: boolean;
}

interface GitInspection {
  isGitRepo: boolean;
  gitHead: string | null;
  dirtyFiles: string[];
  tagExists: boolean;
  tagTargetSha: string | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeVersion(version: string): string {
  const trimmed = version.trim().replace(/^v/, '');
  if (trimmed.length === 0) {
    throw errors.validation('Release version must be a non-empty string', {
      version,
    });
  }
  return trimmed;
}

function resolveTagName(release: Release, cleanVersion: string): string {
  const explicit = release.tag_name?.trim();
  if (explicit && explicit.length > 0) {
    return explicit;
  }
  return release.version.trim().startsWith('v')
    ? release.version.trim()
    : `v${cleanVersion}`;
}

async function runCommand(
  command: string,
  cwd: string,
  args: ReadonlyArray<string>,
): Promise<CommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, [...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
    });
    return {
      ok: true,
      stdout,
      stderr: stderr.trim(),
      notFound: false,
    };
  } catch (err) {
    const execErr = err as NodeJS.ErrnoException & {
      stdout?: unknown;
      stderr?: unknown;
    };
    const notFound = execErr.code === 'ENOENT';
    return {
      ok: false,
      stdout: typeof execErr.stdout === 'string' ? execErr.stdout : '',
      stderr:
        typeof execErr.stderr === 'string' && execErr.stderr.trim().length > 0
          ? execErr.stderr.trim()
          : execErr.message || `${command} command failed`,
      notFound,
    };
  }
}

function parsePorcelainStatusZ(stdout: string): string[] {
  const tokens = stdout.split('\0');
  const dirtyFiles: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) {
      continue;
    }
    const xy = token.slice(0, 2);
    const filePath = token.slice(3).replace(/\\/g, '/');
    if (filePath.length > 0) {
      dirtyFiles.push(filePath);
    }
    if (
      xy[0] === 'R' ||
      xy[0] === 'C' ||
      xy[1] === 'R' ||
      xy[1] === 'C'
    ) {
      i += 1;
    }
  }
  return dirtyFiles;
}

async function inspectGitRepo(
  repoPath: string,
  tagName: string,
): Promise<GitInspection> {
  const insideRes = await runCommand('git', repoPath, [
    'rev-parse',
    '--is-inside-work-tree',
  ]);
  if (!insideRes.ok || insideRes.stdout.trim() !== 'true') {
    return {
      isGitRepo: false,
      gitHead: null,
      dirtyFiles: [],
      tagExists: false,
      tagTargetSha: null,
    };
  }

  const headRes = await runCommand('git', repoPath, ['rev-parse', 'HEAD']);
  const gitHead = headRes.ok ? headRes.stdout.trim() : null;

  const statusRes = await runCommand('git', repoPath, [
    'status',
    '--porcelain=v1',
    '-z',
    '-uall',
  ]);
  const dirtyFiles = statusRes.ok ? parsePorcelainStatusZ(statusRes.stdout) : [];

  const tagVerifyRes = await runCommand('git', repoPath, [
    'rev-parse',
    '-q',
    '--verify',
    `refs/tags/${tagName}`,
  ]);

  let tagExists = false;
  let tagTargetSha: string | null = null;
  if (tagVerifyRes.ok && tagVerifyRes.stdout.trim().length > 0) {
    tagExists = true;
    const revListRes = await runCommand('git', repoPath, [
      'rev-list',
      '-n',
      '1',
      `refs/tags/${tagName}`,
    ]);
    tagTargetSha = revListRes.ok ? revListRes.stdout.trim() : null;
  }

  return {
    isGitRepo: true,
    gitHead,
    dirtyFiles,
    tagExists,
    tagTargetSha,
  };
}

async function readOptionalUtf8(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

function hasChangelogEntry(existingMd: string, cleanVersion: string): boolean {
  const escaped = escapeRegExp(cleanVersion);
  const pattern = new RegExp(
    `^##\\s+(?:\\[v?${escaped}\\]|v?${escaped})(?:\\s|$)`,
    'm',
  );
  return pattern.test(existingMd);
}

function formatChangelogEntry(release: Release, cleanVersion: string): string {
  const raw = release.changelog_md.trim();
  const escaped = escapeRegExp(cleanVersion);
  const hasHeader = new RegExp(
    `^##\\s+(?:\\[v?${escaped}\\]|v?${escaped})(?:\\s|$)`,
  ).test(raw);
  if (raw.length === 0) {
    const body =
      release.theme.trim().length > 0
        ? `_${release.theme.trim()}_`
        : '_No changelog entries recorded._';
    return `## ${cleanVersion}\n\n${body}\n`;
  }
  if (hasHeader) {
    return `${raw}\n`;
  }
  return `## ${cleanVersion}\n\n${raw}\n`;
}

function insertChangelogEntry(existingMd: string | null, entry: string): string {
  const trimmedEntry = entry.trimEnd();
  if (existingMd === null || existingMd.trim().length === 0) {
    return `# Changelog\n\n${trimmedEntry}\n`;
  }

  const normalized = existingMd.replace(/\r\n/g, '\n');
  const firstReleaseHeading = /^##\s+/m.exec(normalized);
  if (firstReleaseHeading && firstReleaseHeading.index !== undefined) {
    const before = normalized.slice(0, firstReleaseHeading.index).trimEnd();
    const after = normalized.slice(firstReleaseHeading.index).trimStart();
    if (before.length === 0) {
      return `# Changelog\n\n${trimmedEntry}\n\n${after.trimEnd()}\n`;
    }
    return `${before}\n\n${trimmedEntry}\n\n${after.trimEnd()}\n`;
  }

  if (/^#\s+Changelog\b/im.test(normalized)) {
    return `${normalized.trimEnd()}\n\n${trimmedEntry}\n`;
  }

  return `# Changelog\n\n${trimmedEntry}\n\n${normalized.trimStart().trimEnd()}\n`;
}

async function readPackageVersion(
  packageJsonPath: string,
): Promise<{
  exists: boolean;
  validObject: boolean;
  pkg: Record<string, unknown> | null;
  version: string | null;
}> {
  const raw = await readOptionalUtf8(packageJsonPath);
  if (raw === null) {
    return { exists: false, validObject: false, pkg: null, version: null };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { exists: true, validObject: false, pkg: null, version: null };
    }
    const record = parsed as Record<string, unknown>;
    const version =
      typeof record.version === 'string' ? record.version.trim() : null;
    return { exists: true, validObject: true, pkg: record, version };
  } catch {
    return { exists: true, validObject: false, pkg: null, version: null };
  }
}

function computeDirtyFilesOutsideRelease(
  dirtyFiles: ReadonlyArray<string>,
  allowedReleaseFiles: ReadonlySet<string>,
): string[] {
  return dirtyFiles.filter((file) => !allowedReleaseFiles.has(file));
}

function buildPlanSteps(params: {
  actions: ReleaseExecutionActions;
  cleanVersion: string;
  tagName: string;
  changelogAlreadyPresent: boolean;
  packageExists: boolean;
  packageValid: boolean;
  currentPackageVersion: string | null;
  git: GitInspection;
}): ReleaseExecutionPlanStep[] {
  const {
    actions,
    cleanVersion,
    tagName,
    changelogAlreadyPresent,
    packageExists,
    packageValid,
    currentPackageVersion,
    git,
  } = params;

  const writeChangelogEnabled = actions.write_changelog === true;
  const bumpPackageEnabled = actions.bump_package_version === true;
  const createTagEnabled = actions.create_git_tag === true;
  const publishGhEnabled = actions.publish_github_release === true;

  const allowedDirtyIfEnabled = new Set<string>();
  if (writeChangelogEnabled) {
    allowedDirtyIfEnabled.add('CHANGELOG.md');
  }
  if (bumpPackageEnabled) {
    allowedDirtyIfEnabled.add('package.json');
  }
  const dirtyOutside = computeDirtyFilesOutsideRelease(
    git.dirtyFiles,
    allowedDirtyIfEnabled,
  );

  let tagStatus: ReleaseExecutionStepStatus = 'pending';
  let tagDetail = `Opt-in disabled (would commit release files and tag ${tagName})`;
  if (createTagEnabled) {
    if (!git.isGitRepo) {
      tagStatus = 'blocked';
      tagDetail = 'Repository path is not a git work tree';
    } else if (git.gitHead === null) {
      tagStatus = 'blocked';
      tagDetail = 'Repository has no HEAD commit yet';
    } else if (dirtyOutside.length > 0) {
      tagStatus = 'blocked';
      tagDetail = `Uncommitted changes outside release files: ${dirtyOutside.join(', ')}`;
    } else if (git.tagExists && git.tagTargetSha !== git.gitHead) {
      tagStatus = 'blocked';
      tagDetail = `Tag ${tagName} already exists on commit ${git.tagTargetSha?.slice(0, 7) ?? 'unknown'}`;
    } else if (git.tagExists && git.tagTargetSha === git.gitHead) {
      tagStatus = 'ready';
      tagDetail = `Tag ${tagName} already points to HEAD (${git.gitHead.slice(0, 7)}); idempotent no-op`;
    } else {
      tagStatus = 'ready';
      tagDetail = `Will commit touched release files and create annotated tag ${tagName}`;
    }
  }

  let pkgStatus: ReleaseExecutionStepStatus = 'pending';
  let pkgDetail = `Opt-in disabled (would bump package.json to ${cleanVersion})`;
  if (bumpPackageEnabled) {
    if (!packageExists || !packageValid) {
      pkgStatus = 'blocked';
      pkgDetail = !packageExists
        ? 'package.json not found in repository root'
        : 'package.json is not a valid JSON object';
    } else if (currentPackageVersion === cleanVersion) {
      pkgStatus = 'ready';
      pkgDetail = `package.json is already at ${cleanVersion} (idempotent no-op)`;
    } else {
      pkgStatus = 'ready';
      pkgDetail = `Will bump package.json from ${currentPackageVersion ?? 'unset'} to ${cleanVersion}`;
    }
  }

  let publishStatus: ReleaseExecutionStepStatus = 'pending';
  let publishDetail = `Opt-in disabled (would push and run gh release create ${tagName})`;
  if (publishGhEnabled) {
    if (!git.isGitRepo || git.gitHead === null) {
      publishStatus = 'blocked';
      publishDetail = 'Git repository with HEAD commit is required before publishing';
    } else if (tagStatus === 'blocked') {
      publishStatus = 'blocked';
      publishDetail = `Blocked because git tag step is blocked (${tagDetail})`;
    } else if (!createTagEnabled && !git.tagExists) {
      publishStatus = 'blocked';
      publishDetail = `Tag ${tagName} does not exist yet and create_git_tag is disabled`;
    } else {
      publishStatus = 'ready';
      publishDetail = `Will push branch/tag and publish GitHub release ${tagName}`;
    }
  }

  return [
    {
      id: 'write_changelog',
      label: 'Update CHANGELOG.md',
      enabled: writeChangelogEnabled,
      status: !writeChangelogEnabled ? 'pending' : 'ready',
      detail: !writeChangelogEnabled
        ? `Opt-in disabled (would prepend ## ${cleanVersion})`
        : changelogAlreadyPresent
          ? `CHANGELOG.md already contains ## ${cleanVersion} (idempotent no-op)`
          : `Will prepend ## ${cleanVersion} to CHANGELOG.md`,
    },
    {
      id: 'bump_package_version',
      label: 'Bump package.json version',
      enabled: bumpPackageEnabled,
      status: pkgStatus,
      detail: pkgDetail,
    },
    {
      id: 'create_git_tag',
      label: `Commit & create annotated Git tag (${tagName})`,
      enabled: createTagEnabled,
      status: tagStatus,
      detail: tagDetail,
    },
    {
      id: 'publish_github_release',
      label: 'Publish GitHub Release (gh release create)',
      enabled: publishGhEnabled,
      status: publishStatus,
      detail: publishDetail,
    },
  ];
}

/**
 * Pure dry-run inspection of what release execution would perform against `repoPath`.
 * Never mutates files or git state.
 */
export async function planReleaseExecution(
  release: Release,
  repoPath: string,
  actions: ReleaseExecutionActions = {},
): Promise<ReleaseExecutionPlan> {
  const resolvedRepoPath = path.resolve(repoPath);
  const cleanVersion = normalizeVersion(release.version);
  const tagName = resolveTagName(release, cleanVersion);
  const changelogPath = path.join(resolvedRepoPath, 'CHANGELOG.md');
  const packageJsonPath = path.join(resolvedRepoPath, 'package.json');

  const [existingChangelog, pkgInfo, git] = await Promise.all([
    readOptionalUtf8(changelogPath),
    readPackageVersion(packageJsonPath),
    inspectGitRepo(resolvedRepoPath, tagName),
  ]);

  const changelogEntry = formatChangelogEntry(release, cleanVersion);
  const changelogAlreadyPresent =
    existingChangelog !== null &&
    hasChangelogEntry(existingChangelog, cleanVersion);

  const steps = buildPlanSteps({
    actions,
    cleanVersion,
    tagName,
    changelogAlreadyPresent,
    packageExists: pkgInfo.exists,
    packageValid: pkgInfo.validObject,
    currentPackageVersion: pkgInfo.version,
    git,
  });

  return {
    release_id: release.id,
    version: cleanVersion,
    tag_name: tagName,
    repo_path: resolvedRepoPath,
    changelog_path: changelogPath,
    changelog_entry: changelogEntry,
    changelog_already_present: changelogAlreadyPresent,
    package_json_path: packageJsonPath,
    current_package_version: pkgInfo.version,
    next_package_version: cleanVersion,
    git_clean: git.isGitRepo && git.dirtyFiles.length === 0,
    git_head: git.gitHead,
    tag_exists: git.tagExists,
    steps,
  };
}

/**
 * Execute opt-in post-ship release actions (`write_changelog`, `bump_package_version`,
 * `create_git_tag`, `publish_github_release`) against `repoPath`.
 * Safe by default: when `actions` are omitted or all `false`, executes nothing.
 */
export async function executeReleaseActions(
  release: Release,
  repoPath: string,
  actions: ReleaseExecutionActions = {},
): Promise<ExecuteReleaseActionsResult> {
  const plan = await planReleaseExecution(release, repoPath, actions);

  if (actions.dry_run === true) {
    return {
      plan,
      results: plan.steps.map((step) => ({
        step: step.id,
        status: 'skipped',
        detail: `Dry run enabled: ${step.detail}`,
      })),
    };
  }

  const results: ExecutionStepResult[] = [];
  const touchedRelPaths = new Set<string>();

  // 1. write_changelog
  if (actions.write_changelog !== true) {
    results.push({
      step: 'write_changelog',
      status: 'skipped',
      detail: 'Not enabled',
    });
  } else if (plan.changelog_already_present) {
    results.push({
      step: 'write_changelog',
      status: 'skipped',
      detail: `CHANGELOG.md already contains entry for ${plan.version}`,
    });
  } else {
    try {
      const existing = await readOptionalUtf8(plan.changelog_path);
      const nextContent = insertChangelogEntry(existing, plan.changelog_entry);
      await fs.writeFile(plan.changelog_path, nextContent, 'utf8');
      touchedRelPaths.add('CHANGELOG.md');
      results.push({
        step: 'write_changelog',
        status: 'ok',
        detail: `Prepended ${plan.version} changelog entry to CHANGELOG.md`,
      });
    } catch (err) {
      results.push({
        step: 'write_changelog',
        status: 'failed',
        detail:
          err instanceof Error ? err.message : 'Failed to update CHANGELOG.md',
      });
    }
  }

  // 2. bump_package_version
  if (actions.bump_package_version !== true) {
    results.push({
      step: 'bump_package_version',
      status: 'skipped',
      detail: 'Not enabled',
    });
  } else {
    const pkgInfo = await readPackageVersion(plan.package_json_path);
    if (!pkgInfo.exists || !pkgInfo.validObject || pkgInfo.pkg === null) {
      results.push({
        step: 'bump_package_version',
        status: 'failed',
        detail: !pkgInfo.exists
          ? `package.json not found at ${plan.package_json_path}`
          : `package.json at ${plan.package_json_path} is not a valid JSON object`,
      });
    } else if (pkgInfo.version === plan.next_package_version) {
      results.push({
        step: 'bump_package_version',
        status: 'skipped',
        detail: `package.json is already at version ${plan.next_package_version}`,
      });
    } else {
      try {
        const updatedPkg = {
          ...pkgInfo.pkg,
          version: plan.next_package_version,
        };
        await fs.writeFile(
          plan.package_json_path,
          `${JSON.stringify(updatedPkg, null, 2)}\n`,
          'utf8',
        );
        touchedRelPaths.add('package.json');
        results.push({
          step: 'bump_package_version',
          status: 'ok',
          detail: `Bumped package.json version from ${pkgInfo.version ?? 'unset'} to ${plan.next_package_version}`,
        });
      } catch (err) {
        results.push({
          step: 'bump_package_version',
          status: 'failed',
          detail:
            err instanceof Error ? err.message : 'Failed to write package.json',
        });
      }
    }
  }

  // 3. create_git_tag (fail-closed on dirty files outside touched release files)
  let tagReady = false;
  if (actions.create_git_tag !== true) {
    results.push({
      step: 'create_git_tag',
      status: 'skipped',
      detail: 'Not enabled',
    });
  } else {
    const gitBeforeTag = await inspectGitRepo(plan.repo_path, plan.tag_name);
    if (!gitBeforeTag.isGitRepo || gitBeforeTag.gitHead === null) {
      results.push({
        step: 'create_git_tag',
        status: 'failed',
        detail: !gitBeforeTag.isGitRepo
          ? `Path ${plan.repo_path} is not a git repository`
          : 'Cannot tag repository with no commits (missing HEAD)',
      });
    } else {
      const dirtyOutside = computeDirtyFilesOutsideRelease(
        gitBeforeTag.dirtyFiles,
        touchedRelPaths,
      );
      if (dirtyOutside.length > 0) {
        results.push({
          step: 'create_git_tag',
          status: 'failed',
          detail: `Fail-closed: uncommitted changes exist outside release files (${dirtyOutside.join(', ')})`,
        });
      } else {
        let commitFailed = false;
        const filesToStage = [...touchedRelPaths];
        if (filesToStage.length > 0) {
          const addRes = await runCommand('git', plan.repo_path, [
            'add',
            '--',
            ...filesToStage,
          ]);
          if (!addRes.ok) {
            commitFailed = true;
            results.push({
              step: 'create_git_tag',
              status: 'failed',
              detail: `git add failed: ${addRes.stderr}`,
            });
          } else {
            const stagedCheck = await runCommand('git', plan.repo_path, [
              'diff',
              '--cached',
              '--quiet',
            ]);
            if (!stagedCheck.ok) {
              const commitRes = await runCommand('git', plan.repo_path, [
                'commit',
                '-m',
                `chore(release): prepare ${plan.tag_name}`,
              ]);
              if (!commitRes.ok) {
                commitFailed = true;
                results.push({
                  step: 'create_git_tag',
                  status: 'failed',
                  detail: `git commit failed: ${commitRes.stderr}`,
                });
              }
            }
          }
        }

        if (!commitFailed) {
          const gitAfterCommit = await inspectGitRepo(
            plan.repo_path,
            plan.tag_name,
          );
          const headSha = gitAfterCommit.gitHead;
          if (!headSha) {
            results.push({
              step: 'create_git_tag',
              status: 'failed',
              detail: 'Failed to resolve HEAD commit after release commit',
            });
          } else if (gitAfterCommit.tagExists) {
            if (gitAfterCommit.tagTargetSha === headSha) {
              tagReady = true;
              results.push({
                step: 'create_git_tag',
                status: 'skipped',
                detail: `Annotated tag ${plan.tag_name} already points to HEAD (${headSha.slice(0, 7)})`,
              });
            } else {
              results.push({
                step: 'create_git_tag',
                status: 'failed',
                detail: `Tag ${plan.tag_name} already exists on ${gitAfterCommit.tagTargetSha?.slice(0, 7) ?? 'unknown'}, not HEAD (${headSha.slice(0, 7)})`,
              });
            }
          } else {
            const tagRes = await runCommand('git', plan.repo_path, [
              'tag',
              '-a',
              plan.tag_name,
              '-m',
              `Release ${plan.tag_name}`,
            ]);
            if (!tagRes.ok) {
              results.push({
                step: 'create_git_tag',
                status: 'failed',
                detail: `git tag failed: ${tagRes.stderr}`,
              });
            } else {
              tagReady = true;
              results.push({
                step: 'create_git_tag',
                status: 'ok',
                detail: `Created annotated tag ${plan.tag_name} at ${headSha.slice(0, 7)}`,
              });
            }
          }
        }
      }
    }
  }

  // 4. publish_github_release
  if (actions.publish_github_release !== true) {
    results.push({
      step: 'publish_github_release',
      status: 'skipped',
      detail: 'Not enabled',
    });
  } else if (actions.create_git_tag === true && !tagReady) {
    results.push({
      step: 'publish_github_release',
      status: 'skipped',
      detail: 'Skipped GitHub release because git tag step did not succeed',
    });
  } else {
    const ghCheck = await runCommand('gh', plan.repo_path, ['--version']);
    if (!ghCheck.ok && ghCheck.notFound) {
      results.push({
        step: 'publish_github_release',
        status: 'skipped',
        detail: 'GitHub CLI (gh) is not installed; skipping GitHub release',
      });
    } else if (!ghCheck.ok) {
      results.push({
        step: 'publish_github_release',
        status: 'failed',
        detail: `GitHub CLI (gh) unavailable: ${ghCheck.stderr}`,
      });
    } else {
      const pushBranchRes = await runCommand('git', plan.repo_path, [
        'push',
        'origin',
        'HEAD',
      ]);
      if (!pushBranchRes.ok) {
        results.push({
          step: 'publish_github_release',
          status: 'failed',
          detail: `git push origin HEAD failed: ${pushBranchRes.stderr}`,
        });
      } else {
        const pushTagRes = await runCommand('git', plan.repo_path, [
          'push',
          'origin',
          plan.tag_name,
        ]);
        if (!pushTagRes.ok) {
          results.push({
            step: 'publish_github_release',
            status: 'failed',
            detail: `git push origin ${plan.tag_name} failed: ${pushTagRes.stderr}`,
          });
        } else {
          const ghArgs = [
            'release',
            'create',
            plan.tag_name,
            '--title',
            plan.tag_name,
            '--notes',
            plan.changelog_entry,
          ];
          if (plan.version.includes('-')) {
            ghArgs.push('--prerelease');
          }
          const ghRes = await runCommand('gh', plan.repo_path, ghArgs);
          if (!ghRes.ok) {
            results.push({
              step: 'publish_github_release',
              status: 'failed',
              detail: `gh release create failed: ${ghRes.stderr}`,
            });
          } else {
            results.push({
              step: 'publish_github_release',
              status: 'ok',
              detail: `Published GitHub release ${plan.tag_name}`,
            });
          }
        }
      }
    }
  }

  return { plan, results };
}
