import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
  registerProject,
  type ActorContext,
  type EventRecord,
} from '@bureauhaus/core';
import { DefaultPolicyEvaluator } from '@bureauhaus/policy';
import { createBureauhausServer, type BureauhausServer } from '@bureauhaus/server';
import {
  createRemoteMcpBridge,
  createStatelessHttpMcpHandler,
  normalizeRemoteMcpUrl,
  resolveRemoteDecisionsApiUrl,
  syncRemotePolicyToLocalRepo,
  type RemoteMcpBridgeHandle,
} from './index.js';

const execFileAsync = promisify(execFile);

interface CleanupBag {
  clients: Client[];
  bridges: RemoteMcpBridgeHandle[];
  servers: BureauhausServer[];
  stores: SqliteStore[];
  tempDirs: string[];
}

const cleanups: CleanupBag = {
  clients: [],
  bridges: [],
  servers: [],
  stores: [],
  tempDirs: [],
};

const OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'remote-test-operator',
};

afterEach(async () => {
  while (cleanups.clients.length > 0) {
    const client = cleanups.clients.pop();
    if (client) {
      await client.close().catch(() => {});
    }
  }
  while (cleanups.bridges.length > 0) {
    const bridge = cleanups.bridges.pop();
    if (bridge) {
      await bridge.close().catch(() => {});
    }
  }
  while (cleanups.servers.length > 0) {
    const server = cleanups.servers.pop();
    if (server) {
      await server.stop().catch(() => {});
    }
  }
  while (cleanups.stores.length > 0) {
    const store = cleanups.stores.pop();
    if (store) {
      await store.close().catch(() => {});
    }
  }
  while (cleanups.tempDirs.length > 0) {
    const dir = cleanups.tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(prefix = 'bureauhaus-remote-bridge-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanups.tempDirs.push(dir);
  return dir;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf8' });
  return stdout.trim();
}

async function initTempGitRepo(branchName = 'feat/remote-bridge-work'): Promise<{
  repoDir: string;
  commitSha: string;
}> {
  const repoDir = await makeTempDir('bureauhaus-local-git-');
  await git(repoDir, 'init');
  await git(repoDir, 'config', 'user.email', 'mcp-engineer@example.com');
  await git(repoDir, 'config', 'user.name', 'MCP Engineer');
  await git(repoDir, 'checkout', '-b', branchName);
  await fs.writeFile(path.join(repoDir, 'bridge.ts'), 'export const ok = true;\n', 'utf8');
  await git(repoDir, 'add', 'bridge.ts');
  await git(repoDir, 'commit', '-m', 'Add remote bridge feature');
  const commitSha = await git(repoDir, 'rev-parse', 'HEAD');
  return { repoDir, commitSha };
}

async function startRemoteServer(options?: {
  attestationSecret?: string;
  bearerToken?: string;
  onRemoteToolCall?: () => void;
}): Promise<{
  server: BureauhausServer;
  store: SqliteStore;
  url: string;
  token: string;
}> {
  const rootDir = await makeTempDir('bureauhaus-remote-vps-');
  const artifactsDir = path.join(rootDir, 'artifacts');
  await fs.mkdir(artifactsDir, { recursive: true });

  const store = new SqliteStore(':memory:', {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier({
      attestationSecret: options?.attestationSecret,
    }),
    policy_evaluator: new DefaultPolicyEvaluator(),
  });
  cleanups.stores.push(store);

  const events: EventRecord[] = [];
  let httpServer: BureauhausServer | undefined;
  const innerMcpHandler = createStatelessHttpMcpHandler(store, {
    onEvent: (event) => {
      events.push(event);
      httpServer?.broadcastEvent(event);
    },
  });

  const token = options?.bearerToken ?? 'vps-bearer-token-123';
  httpServer = createBureauhausServer({
    store,
    artifactsDir,
    host: '127.0.0.1',
    port: 0,
    bearerToken: token,
    enableProjectRegistry: false,
    mcpHandler: async (req, res) => {
      if ((req.method ?? 'GET').toUpperCase() === 'POST' && options?.onRemoteToolCall) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          method?: string;
        };
        if (parsed.method === 'tools/call') {
          options.onRemoteToolCall();
        }
        await innerMcpHandler(req, res, parsed);
        return;
      }
      await innerMcpHandler(req, res);
    },
  });
  cleanups.servers.push(httpServer);

  const address = await httpServer.start();
  return {
    server: httpServer,
    store,
    url: address.url,
    token,
  };
}

async function connectTestClientToBridge(
  bridgeOptions: Parameters<typeof createRemoteMcpBridge>[0],
): Promise<{ client: Client; bridge: RemoteMcpBridgeHandle }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const bridge = await createRemoteMcpBridge({
    ...bridgeOptions,
    localTransport: serverTransport,
  });
  cleanups.bridges.push(bridge);

  const client = new Client({
    name: 'test-workstation-agent',
    version: '0.1.0-dev',
  });
  cleanups.clients.push(client);
  await client.connect(clientTransport);

  return { client, bridge };
}

describe('@bureauhaus/mcp remote stdio bridge', () => {
  it('normalizes remote MCP and decisions API URLs cleanly and rejects invalid URLs', () => {
    expect(normalizeRemoteMcpUrl('https://b8s.example.com')).toBe(
      'https://b8s.example.com/mcp',
    );
    expect(normalizeRemoteMcpUrl('https://b8s.example.com/')).toBe(
      'https://b8s.example.com/mcp',
    );
    expect(normalizeRemoteMcpUrl('https://b8s.example.com/mcp/')).toBe(
      'https://b8s.example.com/mcp',
    );
    expect(normalizeRemoteMcpUrl('https://b8s.example.com/team')).toBe(
      'https://b8s.example.com/team/mcp',
    );
    expect(normalizeRemoteMcpUrl('https://b8s.example.com/team/mcp/')).toBe(
      'https://b8s.example.com/team/mcp',
    );
    expect(resolveRemoteDecisionsApiUrl('https://b8s.example.com/team')).toBe(
      'https://b8s.example.com/team/api/decisions?status=active',
    );
    expect(resolveRemoteDecisionsApiUrl('http://127.0.0.1:8767/mcp')).toBe(
      'http://127.0.0.1:8767/api/decisions?status=active',
    );

    expect(() => normalizeRemoteMcpUrl('')).toThrow(/non-empty/i);
    expect(() => normalizeRemoteMcpUrl('ftp://b8s.example.com')).toThrow(/protocol/i);
    expect(() => normalizeRemoteMcpUrl('not-a-url')).toThrow(/valid http/i);
  });

  it('verifies local git commits, signs client_attested receipts, and persists attested receipts on remote server', async () => {
    const sharedSecret = 'shared-vps-attestation-secret-xyz';
    const { store, url, token } = await startRemoteServer({
      attestationSecret: sharedSecret,
    });
    const { repoDir, commitSha } = await initTempGitRepo('feat/t_088-remote');
    const shortSha = commitSha.slice(0, 8);

    await store.createCard(
      {
        id: 't_remote_1',
        title: 'Complete card over remote bridge',
        column: 'ready',
        priority: 'P0',
      },
      OPERATOR_ACTOR,
    );

    const { client } = await connectTestClientToBridge({
      remoteUrl: url,
      token,
      repoPath: repoDir,
      attestationSecret: sharedSecret,
      signerId: 'workstation-mac',
    });

    const tools = await client.listTools();
    expect(tools.tools.some((t) => t.name === 'complete_task')).toBe(true);

    const claimRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 't_remote_1',
        agent_id: 'mcp-engineer',
        session_id: 'sess-remote-1',
        lease_ttl_seconds: 300,
      },
    });
    expect(claimRes.isError).not.toBe(true);
    const claimPayload = JSON.parse(
      (claimRes.content as Array<{ text: string }>)[0]!.text,
    ) as { lease_token: number };

    // Also verify request_review without receipt forwards cleanly
    const reviewWithoutReceipt = await client.callTool({
      name: 'request_review',
      arguments: {
        card_id: 't_remote_1',
        agent_id: 'mcp-engineer',
        session_id: 'sess-remote-1',
        lease_token: claimPayload.lease_token,
        summary: 'Ready for check',
      },
    });
    expect(reviewWithoutReceipt.isError).not.toBe(true);

    // Complete task with short SHA and no explicit repo_path/worktree_path on receipt;
    // bridge must verify against local repoPath, resolve full SHA & diffstat, and attest.
    const completeRes = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 't_remote_1',
        agent_id: 'mcp-engineer',
        session_id: 'sess-remote-1',
        lease_token: claimPayload.lease_token,
        summary: 'Implemented and attested from local workstation',
        receipt: {
          branch: 'feat/t_088-remote',
          commit_shas: [shortSha],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(completeRes.isError).not.toBe(true);

    const completePayload = JSON.parse(
      (completeRes.content as Array<{ text: string }>)[0]!.text,
    ) as {
      column: string;
      receipt: {
        verification_mode: string;
        commit_shas: string[];
        diffstat: string;
      };
    };
    expect(completePayload.column).toBe('done');
    expect(completePayload.receipt.verification_mode).toBe('client_attested');
    expect(completePayload.receipt.commit_shas).toEqual([commitSha]);
    expect(completePayload.receipt.diffstat).toContain('bridge.ts');

    const persistedReceipts = await store.listReceipts('t_remote_1');
    expect(persistedReceipts).toHaveLength(1);
    expect(persistedReceipts[0]!.verification_mode).toBe('client_attested');
    expect(persistedReceipts[0]!.commit_shas).toEqual([commitSha]);
    expect(persistedReceipts[0]!.verified_at).not.toBeNull();
    expect(persistedReceipts[0]!.verification_details).toMatchObject({
      attestation_mode: 'client_attested',
      signer_id: 'workstation-mac',
      worktree_hint: repoDir,
    });
  });

  it('supports request_review receipt attestation and fails closed on invalid local git state or missing secret', async () => {
    const sharedSecret = 'shared-vps-attestation-secret-fail-closed';
    let mcpCallCount = 0;
    const { store, url, token } = await startRemoteServer({
      attestationSecret: sharedSecret,
      onRemoteToolCall: () => {
        mcpCallCount += 1;
      },
    });
    const { repoDir, commitSha } = await initTempGitRepo('feat/review-attested');

    await store.createCard(
      {
        id: 't_fail_closed',
        title: 'Fail closed verification card',
        column: 'ready',
        priority: 'P1',
      },
      OPERATOR_ACTOR,
    );

    const { client } = await connectTestClientToBridge({
      remoteUrl: url,
      token,
      repoPath: repoDir,
      attestationSecret: sharedSecret,
    });

    const claimRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 't_fail_closed',
        agent_id: 'mcp-engineer',
        session_id: 'sess-fc-1',
        lease_ttl_seconds: 300,
      },
    });
    const { lease_token: leaseToken } = JSON.parse(
      (claimRes.content as Array<{ text: string }>)[0]!.text,
    ) as { lease_token: number };

    // 1. Tampered / non-existent SHA must fail closed locally without calling remote MCP
    const callsBeforeTamper = mcpCallCount;
    const tamperedRes = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 't_fail_closed',
        agent_id: 'mcp-engineer',
        session_id: 'sess-fc-1',
        lease_token: leaseToken,
        receipt: {
          branch: 'feat/review-attested',
          commit_shas: ['deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(tamperedRes.isError).toBe(true);
    expect((tamperedRes.content as Array<{ text: string }>)[0]!.text).toContain(
      'RECEIPT_INVALID',
    );
    expect(mcpCallCount).toBe(callsBeforeTamper);
    expect(await store.listReceipts('t_fail_closed')).toHaveLength(0);

    // 2. Valid request_review receipt is verified locally and persisted as client_attested
    const reviewRes = await client.callTool({
      name: 'request_review',
      arguments: {
        card_id: 't_fail_closed',
        agent_id: 'mcp-engineer',
        session_id: 'sess-fc-1',
        lease_token: leaseToken,
        summary: 'Submitting attested review receipt',
        receipt: {
          branch: 'feat/review-attested',
          commit_shas: [commitSha],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(reviewRes.isError).not.toBe(true);
    const reviewReceipts = await store.listReceipts('t_fail_closed');
    expect(reviewReceipts).toHaveLength(1);
    expect(reviewReceipts[0]!.verification_mode).toBe('client_attested');

    // 3. Bridge without attestationSecret fails closed on receipt submission & when requireAttestation=true
    await expect(
      createRemoteMcpBridge({
        remoteUrl: url,
        token,
        repoPath: repoDir,
        requireAttestation: true,
      }),
    ).rejects.toThrow(/Attestation secret is required/i);

    const prevEnvSecret = process.env.BUREAUHAUS_ATTESTATION_SECRET;
    delete process.env.BUREAUHAUS_ATTESTATION_SECRET;
    try {
      const { client: noSecretClient } = await connectTestClientToBridge({
        remoteUrl: url,
        token,
        repoPath: repoDir,
      });
      const callsBeforeNoSecret = mcpCallCount;
      const missingSecretRes = await noSecretClient.callTool({
        name: 'complete_task',
        arguments: {
          card_id: 't_fail_closed',
          agent_id: 'mcp-engineer',
          session_id: 'sess-fc-1',
          lease_token: leaseToken,
          receipt: {
            branch: 'feat/review-attested',
            commit_shas: [commitSha],
            test_command: 'npm run test:run',
            test_exit_code: 0,
          },
        },
      });
      expect(missingSecretRes.isError).toBe(true);
      expect(
        (missingSecretRes.content as Array<{ text: string }>)[0]!.text,
      ).toContain('CLIENT_ATTESTATION_SECRET_REQUIRED');
      expect(mcpCallCount).toBe(callsBeforeNoSecret);
    } finally {
      if (prevEnvSecret !== undefined) {
        process.env.BUREAUHAUS_ATTESTATION_SECRET = prevEnvSecret;
      }
    }

    // 4. Bridge without any local repoPath / worktree_path fails closed locally
    const { client: noRepoClient } = await connectTestClientToBridge({
      remoteUrl: url,
      token,
      attestationSecret: sharedSecret,
    });
    const callsBeforeNoRepo = mcpCallCount;
    const noRepoRes = await noRepoClient.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 't_fail_closed',
        agent_id: 'mcp-engineer',
        session_id: 'sess-fc-1',
        lease_token: leaseToken,
        receipt: {
          branch: 'feat/review-attested',
          commit_shas: [commitSha],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(noRepoRes.isError).toBe(true);
    expect((noRepoRes.content as Array<{ text: string }>)[0]!.text).toContain(
      'RECEIPT_INVALID',
    );
    expect(mcpCallCount).toBe(callsBeforeNoRepo);
  });

  it('syncs remote active policy to local AGENTS.md, CLAUDE.md, GEMINI.md, and detected dot-folders', async () => {
    const { store, url, token } = await startRemoteServer();
    const localRepo = await makeTempDir('bureauhaus-local-policy-');
    await fs.mkdir(path.join(localRepo, '.claude'), { recursive: true });
    await fs.writeFile(
      path.join(localRepo, 'AGENTS.md'),
      '# Local Custom Repo Notes\n\nKeep this section.\n',
      'utf8',
    );

    const proposed = await store.proposeDecision(
      {
        id: 'dec_remote_sync_1',
        title: 'Enforce client attestation over remote MCP',
        rationale: 'Workstations verify git locally before attesting to remote VPS.',
        scope: 'global',
        rule_kind: 'invariant',
        rule_key: 'remote_client_attestation',
        rule_value: 'required',
      },
      OPERATOR_ACTOR,
    );
    await store.updateDecision(
      {
        id: proposed.decision.id,
        expected_version: proposed.decision.version,
        status: 'active',
        approved_by: OPERATOR_ACTOR.actor_id,
        approved_at: new Date().toISOString(),
      },
      OPERATOR_ACTOR,
    );

    const syncResult = await syncRemotePolicyToLocalRepo({
      remoteUrl: url,
      repoPath: localRepo,
      token,
      harness: 'claude',
    });

    expect(syncResult.source).toBe('api');
    expect(syncResult.decisionsCount).toBe(1);
    expect(syncResult.updatedFiles).toContain('AGENTS.md');
    expect(syncResult.updatedFiles).toContain('CLAUDE.md');
    expect(syncResult.updatedFiles).toContain('GEMINI.md');
    expect(syncResult.updatedFiles).toContain('.claude/CLAUDE.md');

    const agentsMd = await fs.readFile(path.join(localRepo, 'AGENTS.md'), 'utf8');
    expect(agentsMd).toContain('# Local Custom Repo Notes');
    expect(agentsMd).toContain('Keep this section.');
    expect(agentsMd).toContain('remote_client_attestation');
    expect(agentsMd).toContain('Workstations verify git locally');

    // Also verify MCP get_policy fallback when /api/decisions is unavailable (404)
    const fallbackRepo = await makeTempDir('bureauhaus-local-policy-mcp-');
    const fallbackSync = await syncRemotePolicyToLocalRepo({
      remoteUrl: url,
      repoPath: fallbackRepo,
      token,
      fetch: async (input, init) => {
        const target = typeof input === 'string' ? input : input.toString();
        if (target.includes('/api/decisions')) {
          return new Response('Not Found', { status: 404 });
        }
        return globalThis.fetch(input, init);
      },
    });
    expect(fallbackSync.source).toBe('mcp');
    expect(fallbackSync.decisionsCount).toBe(1);
    const fallbackAgentsMd = await fs.readFile(
      path.join(fallbackRepo, 'AGENTS.md'),
      'utf8',
    );
    expect(fallbackAgentsMd).toContain('remote_client_attestation');
  });

  it('routes X-Bureauhaus-Project header across multi-project remote HTTP server', async () => {
    const rootDir = await makeTempDir('bureauhaus-multi-proj-');
    const registryPath = path.join(rootDir, 'projects.json');
    const defaultArtifacts = path.join(rootDir, 'default-artifacts');
    const alphaRepo = path.join(rootDir, 'alpha');
    const betaRepo = path.join(rootDir, 'beta');
    await fs.mkdir(defaultArtifacts, { recursive: true });
    await fs.mkdir(alphaRepo, { recursive: true });
    await fs.mkdir(betaRepo, { recursive: true });

    const alphaDb = path.join(alphaRepo, '.bureauhaus', 'bureauhaus.db');
    const betaDb = path.join(betaRepo, '.bureauhaus', 'bureauhaus.db');
    const alphaArtifacts = path.join(alphaRepo, '.bureauhaus', 'artifacts');
    const betaArtifacts = path.join(betaRepo, '.bureauhaus', 'artifacts');
    await fs.mkdir(alphaArtifacts, { recursive: true });
    await fs.mkdir(betaArtifacts, { recursive: true });

    const alphaStore = new SqliteStore(alphaDb, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
      policy_evaluator: new DefaultPolicyEvaluator(),
    });
    const betaStore = new SqliteStore(betaDb, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
      policy_evaluator: new DefaultPolicyEvaluator(),
    });
    cleanups.stores.push(alphaStore, betaStore);

    await alphaStore.upsertBoardMeta({ id: 'default', name: 'Alpha' }, OPERATOR_ACTOR);
    await betaStore.upsertBoardMeta({ id: 'default', name: 'Beta' }, OPERATOR_ACTOR);
    await betaStore.createCard(
      { id: 't_beta_only', title: 'Beta Card', column: 'ready' },
      OPERATOR_ACTOR,
    );

    await registerProject(
      { repoPath: alphaRepo, name: 'Alpha', dbPath: alphaDb, artifactsDir: alphaArtifacts, activate: true },
      registryPath,
    );
    await registerProject(
      { repoPath: betaRepo, name: 'Beta', dbPath: betaDb, artifactsDir: betaArtifacts, activate: false },
      registryPath,
    );

    const server = createBureauhausServer({
      store: alphaStore,
      artifactsDir: defaultArtifacts,
      host: '127.0.0.1',
      port: 0,
      bearerToken: 'multi-proj-token',
      enableProjectRegistry: true,
      projectsRegistryPath: registryPath,
      defaultProjectId: 'alpha',
      defaultProjectName: 'Alpha',
      defaultRepoPath: alphaRepo,
      defaultDbPath: alphaDb,
      mcpHandlerFactory: (projectStore, sseHub) =>
        createStatelessHttpMcpHandler(projectStore, {
          onEvent: (event) => sseHub.broadcast(event),
        }),
    });
    cleanups.servers.push(server);
    const addr = await server.start();

    const { client } = await connectTestClientToBridge({
      remoteUrl: addr.url,
      token: 'multi-proj-token',
      project: 'beta',
    });

    const snapshotRes = await client.callTool({
      name: 'board_snapshot',
      arguments: {},
    });
    const snapshot = JSON.parse(
      (snapshotRes.content as Array<{ text: string }>)[0]!.text,
    ) as { cards: Array<{ id: string }> };
    expect(snapshot.cards.map((c) => c.id)).toEqual(['t_beta_only']);
  });
});
