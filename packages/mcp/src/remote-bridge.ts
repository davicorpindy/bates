import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type CallToolResult,
  type ServerCapabilities,
} from '@modelcontextprotocol/sdk/types.js';
import {
  BATES_CORE_VERSION,
  DecisionSchema,
  GetPolicyOutputSchema,
  GitReceiptVerifier,
  ReceiptSubmissionSchema,
  errors,
  isBatesError,
  readBatesEnv,
  signClientAttestation,
  type Card,
  type Decision,
  type ReceiptSubmission,
} from '@bates/core';
import {
  compileHarnessContractMarkdown,
  syncHarnessInstructionFiles,
  type SyncHarnessInstructionResult,
} from '@bates/policy';
import { z } from 'zod';

const execFileAsync = promisify(execFile);

const REMOTE_DECISIONS_LIST_SCHEMA = z.object({
  decisions: z.array(DecisionSchema),
});

export interface RemoteMcpBridgeOptions {
  remoteUrl: string;
  token?: string | undefined;
  repoPath?: string | undefined;
  project?: string | undefined;
  attestationSecret?: string | undefined;
  requireAttestation?: boolean | undefined;
  allowUnattestedReceipts?: boolean | undefined;
  signerId?: string | undefined;
  syncPolicy?: boolean | undefined;
  harness?: string | undefined;
  localTransport?: Transport | undefined;
  remoteTransport?: Transport | undefined;
  fetch?: typeof globalThis.fetch | undefined;
  now?: (() => Date) | undefined;
  clientInfo?: { name: string; version: string } | undefined;
}

export interface RemoteMcpBridgeHandle {
  server: Server;
  client: Client;
  transport: Transport;
  remoteTransport: Transport;
  remoteUrl: string;
  syncPolicy: () => Promise<SyncRemotePolicyResult>;
  close: () => Promise<void>;
}

export interface SyncRemotePolicyOptions {
  remoteUrl: string;
  repoPath: string;
  token?: string | undefined;
  project?: string | undefined;
  harness?: string | undefined;
  maxBytes?: number | undefined;
  fetch?: typeof globalThis.fetch | undefined;
  client?: Client | undefined;
}

export interface SyncRemotePolicyResult extends SyncHarnessInstructionResult {
  decisionsCount: number;
  source: 'api' | 'mcp';
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Normalizes a remote Bates HTTP(S) base or MCP endpoint URL to `<origin>[/base]/mcp`.
 */
export function normalizeRemoteMcpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw errors.validation('Remote URL must be a non-empty http(s) URL');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw errors.validation(`Invalid remote URL "${rawUrl}": expected a valid http(s) URL`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw errors.validation(
      `Invalid remote URL "${rawUrl}": protocol must be http: or https:`,
    );
  }

  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  if (trimmedPath === '' || trimmedPath === '/') {
    parsed.pathname = '/mcp';
  } else if (trimmedPath === '/mcp' || trimmedPath.endsWith('/mcp')) {
    parsed.pathname = trimmedPath;
  } else {
    parsed.pathname = `${trimmedPath}/mcp`;
  }
  parsed.hash = '';
  return parsed.toString();
}

/**
 * Derives the remote `/api/decisions?status=active` endpoint URL from a remote base or `/mcp` URL.
 */
export function resolveRemoteDecisionsApiUrl(remoteUrl: string): string {
  const normalizedMcpUrl = normalizeRemoteMcpUrl(remoteUrl);
  const parsed = new URL(normalizedMcpUrl);
  const prefix = parsed.pathname.slice(0, -'/mcp'.length);
  parsed.pathname = `${prefix}/api/decisions`;
  parsed.search = '?status=active';
  parsed.hash = '';
  return parsed.toString();
}

function buildRemoteHeaders(
  token: string | undefined,
  project: string | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const normalizedToken = normalizeOptionalString(token);
  if (normalizedToken !== undefined) {
    headers.Authorization = `Bearer ${normalizedToken}`;
  }
  const normalizedProject = normalizeOptionalString(project);
  if (normalizedProject !== undefined) {
    headers['X-Bates-Project'] = normalizedProject;
  }
  return headers;
}

function createRemoteClient(
  options: Pick<RemoteMcpBridgeOptions, 'remoteUrl' | 'token' | 'project' | 'remoteTransport' | 'fetch' | 'clientInfo'>,
): { client: Client; remoteTransport: Transport; remoteUrl: string } {
  const remoteUrl = normalizeRemoteMcpUrl(options.remoteUrl);
  const headers = buildRemoteHeaders(options.token, options.project);
  const remoteTransport =
    options.remoteTransport ??
    new StreamableHTTPClientTransport(new URL(remoteUrl), {
      ...(Object.keys(headers).length > 0 ? { requestInit: { headers } } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });

  const client = new Client(
    options.clientInfo ?? {
      name: 'bates-remote-bridge',
      version: BATES_CORE_VERSION,
    },
  );

  return { client, remoteTransport, remoteUrl };
}

function formatBridgeToolError(
  code: string,
  statusCode: number,
  message: string,
  details?: Record<string, unknown>,
): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          error: {
            code,
            statusCode,
            message,
            ...(details !== undefined ? { details } : {}),
          },
        }),
      },
    ],
  };
}

function buildSyntheticCardForVerification(
  cardId: unknown,
  localGitDir: string | undefined,
  nowIso: string,
): Card {
  const id =
    typeof cardId === 'string' && cardId.trim().length > 0
      ? cardId.trim()
      : 'remote-bridge-card';
  return {
    id,
    title: 'Remote bridge local git verification',
    description: '',
    column: 'in_progress',
    priority: 'P1',
    rank: 'a0',
    department: null,
    repo: null,
    branch: null,
    worktree_path: localGitDir ?? null,
    pr_url: null,
    target_release: null,
    semver_bump: 'none',
    version: 1,
    reclaim_count: 0,
    max_reclaims: 3,
    tags: [],
    metadata_json: '{}',
    created_at: nowIso,
    updated_at: nowIso,
  };
}

async function computeRepoFingerprint(gitDir: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-list', '--max-parents=0', 'HEAD'],
      { cwd: gitDir, encoding: 'utf8', maxBuffer: 64 * 1024 },
    );
    const rootCommit = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (rootCommit) {
      return crypto.createHash('sha256').update(rootCommit, 'utf8').digest('hex').slice(0, 16);
    }
  } catch {
    // Fall back to hashing resolved git directory path if root commit lookup fails.
  }
  return crypto.createHash('sha256').update(path.resolve(gitDir), 'utf8').digest('hex').slice(0, 16);
}

function resolveAttestationSecret(
  options: Pick<RemoteMcpBridgeOptions, 'attestationSecret' | 'requireAttestation'>,
): string | undefined {
  if (options.attestationSecret !== undefined) {
    const trimmed = options.attestationSecret.trim();
    if (trimmed.length === 0) {
      throw errors.validation('Option attestationSecret must be a non-empty string');
    }
    return trimmed;
  }

  const envSecret = normalizeOptionalString(
    readBatesEnv('BATES_ATTESTATION_SECRET', 'BUREAUHAUS_ATTESTATION_SECRET'),
  );
  if (options.requireAttestation === true && envSecret === undefined) {
    throw errors.validation(
      'Attestation secret is required when remote attestation is enabled (set --attestation-secret or BATES_ATTESTATION_SECRET)',
    );
  }
  return envSecret;
}

async function attestReceiptArguments(
  rawArguments: Record<string, unknown>,
  options: {
    bridgeRepoPath?: string | undefined;
    attestationSecret?: string | undefined;
    allowUnattestedReceipts?: boolean | undefined;
    signerId?: string | undefined;
    now?: (() => Date) | undefined;
  },
): Promise<{ ok: true; arguments: Record<string, unknown> } | { ok: false; errorResult: CallToolResult }> {
  const parsedReceipt = ReceiptSubmissionSchema.safeParse(rawArguments.receipt);
  if (!parsedReceipt.success) {
    return {
      ok: false,
      errorResult: formatBridgeToolError(
        'VALIDATION_ERROR',
        400,
        'Invalid receipt submission',
        { issues: parsedReceipt.error.issues },
      ),
    };
  }

  const submission = parsedReceipt.data;
  const localGitDir =
    normalizeOptionalString(submission.worktree_path) ??
    normalizeOptionalString(submission.repo_path) ??
    normalizeOptionalString(options.bridgeRepoPath);

  if (localGitDir === undefined) {
    return {
      ok: false,
      errorResult: formatBridgeToolError(
        'RECEIPT_INVALID',
        400,
        'Local git verification failed: no local repo_path, worktree_path, or --repo configured on the remote bridge',
        { reason: 'missing_local_git_path' },
      ),
    };
  }

  const nowFn = options.now ?? (() => new Date());
  const nowIso = nowFn().toISOString();
  const verifier = new GitReceiptVerifier({ now: nowFn });
  const syntheticCard = buildSyntheticCardForVerification(
    rawArguments.card_id,
    localGitDir,
    nowIso,
  );

  const verification = await verifier.verify({
    card: syntheticCard,
    submission,
    worktree_path: submission.worktree_path,
    repo_path: submission.repo_path ?? options.bridgeRepoPath,
  });

  if (!verification.valid || verification.verification_mode !== 'verified') {
    return {
      ok: false,
      errorResult: formatBridgeToolError(
        'RECEIPT_INVALID',
        400,
        verification.error_message ??
          `Local git receipt verification failed (mode: ${verification.verification_mode})`,
        {
          verification_mode: verification.verification_mode,
          verification_details: verification.verification_details,
        },
      ),
    };
  }

  if (options.attestationSecret === undefined) {
    if (options.allowUnattestedReceipts === true) {
      const {
        repo_path: _omittedRepoPath,
        worktree_path: _omittedWorktreePath,
        ...restReceipt
      } = submission;
      const verifiedReceipt: ReceiptSubmission = {
        ...restReceipt,
        branch: verification.branch,
        commit_shas: verification.commit_shas,
        diffstat: verification.diffstat,
      };
      return {
        ok: true,
        arguments: {
          ...rawArguments,
          receipt: verifiedReceipt,
        },
      };
    }

    return {
      ok: false,
      errorResult: formatBridgeToolError(
        'CLIENT_ATTESTATION_SECRET_REQUIRED',
        400,
        'Remote attestation secret is not configured (pass --attestation-secret or set BATES_ATTESTATION_SECRET)',
        { reason: 'missing_attestation_secret' },
      ),
    };
  }

  const resolvedGitDir =
    typeof verification.verification_details?.git_dir === 'string'
      ? verification.verification_details.git_dir
      : path.resolve(localGitDir);
  const signerId =
    normalizeOptionalString(options.signerId) ??
    (typeof rawArguments.agent_id === 'string'
      ? normalizeOptionalString(rawArguments.agent_id)
      : undefined);
  const repoFingerprint = await computeRepoFingerprint(resolvedGitDir);

  const attestation = signClientAttestation(
    {
      mode: 'client_attested',
      branch: verification.branch,
      commit_shas: verification.commit_shas,
      diffstat: verification.diffstat,
      verified_at: verification.verified_at ?? nowIso,
      nonce: crypto.randomUUID(),
      ...(signerId !== undefined ? { signer_id: signerId } : {}),
      ...(repoFingerprint !== undefined ? { repo_fingerprint: repoFingerprint } : {}),
      worktree_hint: resolvedGitDir,
    },
    options.attestationSecret,
  );

  // Strip workstation-local paths so the remote server verifies the signed
  // client attestation cleanly without relying on host paths.
  const {
    repo_path: _omittedRepoPath,
    worktree_path: _omittedWorktreePath,
    ...restReceipt
  } = submission;

  const enrichedReceipt: ReceiptSubmission = {
    ...restReceipt,
    branch: verification.branch,
    commit_shas: verification.commit_shas,
    diffstat: verification.diffstat,
    attestation,
  };

  return {
    ok: true,
    arguments: {
      ...rawArguments,
      receipt: enrichedReceipt,
    },
  };
}

function mapPolicyToolRulesToDecisions(
  rawToolResult: Awaited<ReturnType<Client['callTool']>>,
): Decision[] {
  if (rawToolResult.isError === true) {
    const textContent = Array.isArray(rawToolResult.content)
      ? rawToolResult.content.find((item) => item.type === 'text')
      : undefined;
    const message =
      textContent && 'text' in textContent && typeof textContent.text === 'string'
        ? textContent.text
        : 'Remote get_policy tool failed';
    throw errors.validation(`Failed to fetch remote policy via MCP: ${message}`);
  }

  let payload: unknown = rawToolResult.structuredContent;
  if (payload === undefined && Array.isArray(rawToolResult.content)) {
    const firstText = rawToolResult.content.find((item) => item.type === 'text');
    if (firstText && 'text' in firstText && typeof firstText.text === 'string') {
      payload = JSON.parse(firstText.text) as unknown;
    }
  }

  const parsed = GetPolicyOutputSchema.parse(payload);
  const nowIso = new Date().toISOString();
  return parsed.rules
    .filter((rule) => rule.status === 'active')
    .map((rule) => ({
      id: rule.id,
      title: rule.title,
      rationale: '',
      scope: rule.scope,
      scope_target: rule.scope_target,
      rule_kind: rule.rule_kind,
      rule_key: rule.rule_key,
      rule_value: rule.rule_value,
      status: rule.status,
      conflicts_with_id: null,
      review_after: rule.review_after,
      source_hash: parsed.source_hash,
      proposed_by_actor_type: 'user',
      proposed_by_actor_id: 'remote-policy',
      approved_by: null,
      approved_at: null,
      version: 1,
      created_at: nowIso,
      updated_at: nowIso,
    }));
}

async function fetchRemoteDecisions(
  options: SyncRemotePolicyOptions,
): Promise<{ decisions: Decision[]; source: 'api' | 'mcp' }> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const decisionsUrl = resolveRemoteDecisionsApiUrl(options.remoteUrl);
  const headers = buildRemoteHeaders(options.token, options.project);

  let apiFallbackAllowed = false;
  try {
    const res = await fetchImpl(decisionsUrl, {
      method: 'GET',
      headers,
    });

    if (res.ok) {
      const body = (await res.json()) as unknown;
      const parsed = REMOTE_DECISIONS_LIST_SCHEMA.parse(body);
      return {
        decisions: parsed.decisions.filter((d) => d.status === 'active'),
        source: 'api',
      };
    }

    if (res.status === 404 || res.status === 405 || res.status === 501) {
      apiFallbackAllowed = true;
    } else {
      const text = await res.text().catch(() => '');
      throw errors.validation(
        `Failed to fetch remote decisions from ${decisionsUrl} (${String(res.status)}): ${text || res.statusText}`,
      );
    }
  } catch (err) {
    if (isBatesError(err)) {
      throw err;
    }
    if (!options.client) {
      throw err;
    }
    apiFallbackAllowed = true;
  }

  if (!apiFallbackAllowed) {
    throw errors.validation(`Unable to fetch remote decisions from ${decisionsUrl}`);
  }

  if (options.client) {
    const toolRes = await options.client.callTool({
      name: 'get_policy',
      arguments: {
        max_tokens: 32000,
        ...(normalizeOptionalString(options.project) !== undefined
          ? { project: normalizeOptionalString(options.project) }
          : {}),
      },
    });
    return {
      decisions: mapPolicyToolRulesToDecisions(toolRes),
      source: 'mcp',
    };
  }

  const { client, remoteTransport } = createRemoteClient({
    remoteUrl: options.remoteUrl,
    token: options.token,
    project: options.project,
    fetch: options.fetch,
  });
  try {
    await client.connect(remoteTransport);
    const toolRes = await client.callTool({
      name: 'get_policy',
      arguments: {
        max_tokens: 32000,
        ...(normalizeOptionalString(options.project) !== undefined
          ? { project: normalizeOptionalString(options.project) }
          : {}),
      },
    });
    return {
      decisions: mapPolicyToolRulesToDecisions(toolRes),
      source: 'mcp',
    };
  } finally {
    await Promise.allSettled([client.close(), remoteTransport.close()]);
  }
}

/**
 * Fetches active policy decisions from a remote Bates server (via `/api/decisions`
 * with MCP `get_policy` fallback) and idempotently syncs local `AGENTS.md`, `CLAUDE.md`,
 * `GEMINI.md`, and detected agent dot-folder instruction files.
 */
export async function syncRemotePolicyToLocalRepo(
  options: SyncRemotePolicyOptions,
): Promise<SyncRemotePolicyResult> {
  const repoPath = normalizeOptionalString(options.repoPath);
  if (repoPath === undefined) {
    throw errors.validation('repoPath must be a non-empty directory path');
  }

  const { decisions, source } = await fetchRemoteDecisions(options);
  const result = syncHarnessInstructionFiles(path.resolve(repoPath), decisions, {
    harness: options.harness,
    maxBytes: options.maxBytes,
  });

  return {
    ...result,
    decisionsCount: decisions.length,
    source,
  };
}

/**
 * Creates and starts a local MCP bridge that forwards MCP calls to a remote
 * Streamable HTTP Bates server while verifying and signing git proof-of-work
 * receipts locally before forwarding `complete_task` / `request_review`.
 */
export async function createRemoteMcpBridge(
  options: RemoteMcpBridgeOptions,
): Promise<RemoteMcpBridgeHandle> {
  const bridgeRepoPath = normalizeOptionalString(options.repoPath);
  const resolvedBridgeRepoPath =
    bridgeRepoPath !== undefined ? path.resolve(bridgeRepoPath) : undefined;
  const attestationSecret = resolveAttestationSecret(options);

  const { client, remoteTransport, remoteUrl } = createRemoteClient(options);

  try {
    await client.connect(remoteTransport);

    const runPolicySync = async (): Promise<SyncRemotePolicyResult> => {
      if (resolvedBridgeRepoPath === undefined) {
        throw errors.validation(
          'Cannot sync remote policy: repoPath (--repo) must be configured',
        );
      }
      return syncRemotePolicyToLocalRepo({
        remoteUrl,
        repoPath: resolvedBridgeRepoPath,
        token: options.token,
        project: options.project,
        harness: options.harness,
        fetch: options.fetch,
        client,
      });
    };

    if (options.syncPolicy === true) {
      await runPolicySync();
    }

    const remoteCaps = client.getServerCapabilities();
    const capabilities: ServerCapabilities = {
      tools: remoteCaps?.tools ?? {},
      ...(remoteCaps?.resources !== undefined ? { resources: remoteCaps.resources } : {}),
      ...(remoteCaps?.prompts !== undefined ? { prompts: remoteCaps.prompts } : {}),
    };

    const server = new Server(
      {
        name: 'bates',
        version: BATES_CORE_VERSION,
      },
      {
        capabilities,
        instructions: client.getInstructions() ?? compileHarnessContractMarkdown(),
      },
    );

    server.setRequestHandler(ListToolsRequestSchema, async (request) =>
      client.listTools(request.params),
    );

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const toolName = request.params.name;
      const rawArgs = (request.params.arguments ?? {}) as Record<string, unknown>;
      let forwardedArgs = rawArgs;

      if (
        (toolName === 'complete_task' ||
          toolName === 'request_review' ||
          toolName === 'finish_task') &&
        rawArgs.receipt !== undefined
      ) {
        const attested = await attestReceiptArguments(rawArgs, {
          bridgeRepoPath: resolvedBridgeRepoPath,
          attestationSecret,
          allowUnattestedReceipts: options.allowUnattestedReceipts,
          signerId: options.signerId,
          now: options.now,
        });
        if (!attested.ok) {
          return attested.errorResult;
        }
        forwardedArgs = attested.arguments;
      }

      const result = await client.callTool({
        name: toolName,
        arguments: forwardedArgs,
        ...(request.params._meta !== undefined ? { _meta: request.params._meta } : {}),
      });
      return result as CallToolResult;
    });

    if (capabilities.resources !== undefined) {
      server.setRequestHandler(ListResourcesRequestSchema, async (request) =>
        client.listResources(request.params),
      );
      server.setRequestHandler(ListResourceTemplatesRequestSchema, async (request) =>
        client.listResourceTemplates(request.params),
      );
      server.setRequestHandler(ReadResourceRequestSchema, async (request) =>
        client.readResource(request.params),
      );
    }

    if (capabilities.prompts !== undefined) {
      server.setRequestHandler(ListPromptsRequestSchema, async (request) =>
        client.listPrompts(request.params),
      );
      server.setRequestHandler(GetPromptRequestSchema, async (request) =>
        client.getPrompt(request.params),
      );
    }

    const localTransport = options.localTransport ?? new StdioServerTransport();
    await server.connect(localTransport);

    let closed = false;
    return {
      server,
      client,
      transport: localTransport,
      remoteTransport,
      remoteUrl,
      syncPolicy: runPolicySync,
      close: async () => {
        if (closed) {
          return;
        }
        closed = true;
        await Promise.allSettled([
          server.close(),
          localTransport.close(),
          client.close(),
          remoteTransport.close(),
        ]);
      },
    };
  } catch (err) {
    await Promise.allSettled([client.close(), remoteTransport.close()]);
    throw err;
  }
}

/**
 * Starts the remote MCP bridge over stdin/stdout using `StdioServerTransport`.
 */
export async function startRemoteMcpStdioBridge(
  options: Omit<RemoteMcpBridgeOptions, 'localTransport'>,
): Promise<RemoteMcpBridgeHandle> {
  return createRemoteMcpBridge(options);
}
