import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  BoardSnapshotOutputSchema,
  ClaimTaskOutputSchema,
  CompleteTaskOutputSchema,
  CreateTaskOutputSchema,
  DefaultDagEngine,
  GitReceiptVerifier,
  HeartbeatOutputSchema,
  NextTaskOutputSchema,
  PostProgressOutputSchema,
  RequestReviewOutputSchema,
  SqliteStore,
  type EventRecord,
} from '@bates/core';
import { createBatesServer, type BatesServer } from '@bates/server';
import {
  CAVEMAN_RUNTIME_DIRECTIVE,
  PONYTAIL_RUNTIME_DIRECTIVE,
} from '@bates/policy';
import { createStatelessHttpMcpHandler } from './index.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY_PATH = path.resolve(THIS_DIR, '../../cli/dist/index.js');

interface CleanupRegistry {
  clients: Client[];
  servers: BatesServer[];
  stores: SqliteStore[];
  tempDirs: string[];
}

const cleanups: CleanupRegistry = {
  clients: [],
  servers: [],
  stores: [],
  tempDirs: [],
};

afterEach(async () => {
  while (cleanups.clients.length > 0) {
    const client = cleanups.clients.pop();
    if (client) {
      await client.close().catch(() => {});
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
      await fsPromises.rm(dir, { recursive: true, force: true });
    }
  }
});

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: ReadonlyArray<string>): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Bates E2E',
      GIT_AUTHOR_EMAIL: 'e2e@bates.local',
      GIT_COMMITTER_NAME: 'Bates E2E',
      GIT_COMMITTER_EMAIL: 'e2e@bates.local',
    },
  }).trim();
}

function createTempGitRepo(branchName = 'feat/e2e-work'): {
  repoDir: string;
  commitSha: string;
  branch: string;
} {
  const repoDir = createTempDir('bates-e2e-repo-');
  runGit(repoDir, ['init', '-b', branchName]);
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'bates e2e\n', 'utf8');
  runGit(repoDir, ['add', 'README.md']);
  runGit(repoDir, ['commit', '-m', 'initial commit']);

  fs.writeFileSync(
    path.join(repoDir, 'work.ts'),
    'export const e2eVerified = true;\n',
    'utf8',
  );
  runGit(repoDir, ['add', 'work.ts']);
  runGit(repoDir, ['commit', '-m', 'implement e2e task']);
  const commitSha = runGit(repoDir, ['rev-parse', 'HEAD']);

  return { repoDir, commitSha, branch: branchName };
}

function openTempStore(dbPath: string): SqliteStore {
  const store = new SqliteStore(dbPath, {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
  });
  cleanups.stores.push(store);
  return store;
}

type ToolCallResult = Awaited<ReturnType<Client['callTool']>>;

function parseToolTextJson(result: ToolCallResult): unknown {
  const first = Array.isArray(result.content) ? result.content[0] : undefined;
  if (
    !first ||
    typeof first !== 'object' ||
    !('type' in first) ||
    first.type !== 'text' ||
    !('text' in first) ||
    typeof first.text !== 'string'
  ) {
    throw new Error('Expected text content in MCP tool call result');
  }
  return JSON.parse(first.text) as unknown;
}

interface McpErrorPayload {
  error: {
    code: string;
    statusCode: number;
    message: string;
    details?: Record<string, unknown>;
  };
}

function parseToolError(result: ToolCallResult): McpErrorPayload {
  expect(result.isError).toBe(true);
  const parsed = parseToolTextJson(result) as Partial<McpErrorPayload>;
  if (
    !parsed.error ||
    typeof parsed.error.code !== 'string' ||
    typeof parsed.error.statusCode !== 'number'
  ) {
    throw new Error(`Unexpected MCP error payload: ${JSON.stringify(parsed)}`);
  }
  return parsed as McpErrorPayload;
}

async function createHttpMcpClient(
  mcpUrl: URL,
  token: string,
  name: string,
): Promise<Client> {
  const client = new Client({ name, version: '0.1.0-dev' });
  cleanups.clients.push(client);
  const transport = new StreamableHTTPClientTransport(mcpUrl, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  await client.connect(transport);
  return client;
}

function startHttpMcpServer(store: SqliteStore, bearerToken: string): {
  server: BatesServer;
  events: EventRecord[];
} {
  const artifactsDir = createTempDir('bates-e2e-artifacts-');
  const events: EventRecord[] = [];
  let server: BatesServer | undefined;

  const mcpHandler = createStatelessHttpMcpHandler(store, {
    onEvent: (event) => {
      events.push(event);
      server?.broadcastEvent(event);
    },
  });

  server = createBatesServer({
    store,
    artifactsDir,
    host: '127.0.0.1',
    port: 0,
    bearerToken,
    mcpHandler,
  });
  cleanups.servers.push(server);

  return { server, events };
}

function sendRawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

describe('@bates/mcp E2E live client, concurrency, fencing & security oracle', () => {
  it('executes full task lifecycle over real stdio CLI subprocess with git-verified receipt', async () => {
    const { repoDir, commitSha, branch } = createTempGitRepo('feat/e2e-stdio');
    const dbDir = createTempDir('bates-e2e-stdio-db-');
    const dbPath = path.join(dbDir, 'board.db');

    execFileSync(
      process.execPath,
      [CLI_ENTRY_PATH, 'init', '--dir', dbDir, '--db', dbPath, '--name', 'E2E Stdio'],
      {
        encoding: 'utf8',
        env: { ...process.env, BATES_NO_PROJECT_REGISTRY: '1' },
      },
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_ENTRY_PATH, 'mcp', '--db', dbPath, '--repo', repoDir],
      cwd: repoDir,
      env: { ...process.env, BATES_NO_PROJECT_REGISTRY: '1', BATES_NO_AUTO_UI: '1' },
      stderr: 'pipe',
    });

    const stderrChunks: string[] = [];
    transport.stderr?.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    });

    const client = new Client({ name: 'e2e-stdio-client', version: '0.1.0-dev' });
    cleanups.clients.push(client);

    await client.connect(transport);
    const childPid = transport.pid;
    expect(childPid).toBeTypeOf('number');
    expect(childPid).toBeGreaterThan(0);

    const initialSnapshot = BoardSnapshotOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({ name: 'board_snapshot', arguments: {} }),
      ),
    );
    expect(initialSnapshot.counts.ready).toBe(0);

    const created = CreateTaskOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'create_task',
          arguments: {
            agent_id: 'stdio_planner',
            session_id: 'sess_stdio_plan',
            id: 't_stdio_1',
            title: 'Verify live stdio MCP lifecycle',
            column: 'ready',
            priority: 'P0',
            department: 'mcp',
            repo: 'bureauhaus',
            branch,
            worktree_path: repoDir,
          },
        }),
      ),
    );
    expect(created.card.id).toBe('t_stdio_1');
    expect(created.card.column).toBe('ready');

    const next = NextTaskOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'next_task',
          arguments: { agent_id: 'stdio_worker', department: 'mcp' },
        }),
      ),
    );
    expect(next.candidates.map((c) => c.id)).toEqual(['t_stdio_1']);

    const claimed = ClaimTaskOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'claim_task',
          arguments: {
            card_id: 't_stdio_1',
            agent_id: 'stdio_worker',
            session_id: 'sess_stdio_work',
            lease_ttl_seconds: 120,
          },
        }),
      ),
    );
    expect(claimed.lease_token).toBe(1);
    expect(claimed.column).toBe('in_progress');

    const hb = HeartbeatOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'heartbeat',
          arguments: {
            card_id: 't_stdio_1',
            agent_id: 'stdio_worker',
            session_id: 'sess_stdio_work',
            lease_token: claimed.lease_token,
            extend_seconds: 180,
            progress_note: 'Running E2E checks',
          },
        }),
      ),
    );
    expect(hb.lease_token).toBe(1);

    const progress = PostProgressOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'post_progress',
          arguments: {
            card_id: 't_stdio_1',
            agent_id: 'stdio_worker',
            session_id: 'sess_stdio_work',
            lease_token: claimed.lease_token,
            summary: 'Implemented E2E verification',
            percent_complete: 85,
          },
        }),
      ),
    );
    expect(progress.lease_token).toBe(1);

    const review = RequestReviewOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'request_review',
          arguments: {
            card_id: 't_stdio_1',
            agent_id: 'stdio_worker',
            session_id: 'sess_stdio_work',
            lease_token: claimed.lease_token,
            summary: 'Ready for completion',
          },
        }),
      ),
    );
    expect(review.column).toBe('review');

    const completed = CompleteTaskOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'complete_task',
          arguments: {
            card_id: 't_stdio_1',
            agent_id: 'stdio_worker',
            session_id: 'sess_stdio_work',
            lease_token: claimed.lease_token,
            summary: 'Completed over live stdio MCP',
            receipt: {
              branch,
              commit_shas: [commitSha],
              repo_path: repoDir,
              test_command: 'npm run test:run',
              test_exit_code: 0,
              test_output_tail: 'ok',
            },
          },
        }),
      ),
    );
    expect(completed.column).toBe('done');
    expect(completed.lease_status).toBe('completed');
    expect(completed.receipt.verification_mode).toBe('verified');
    expect(completed.receipt.commit_shas).toEqual([commitSha]);
    expect(completed.receipt.verified_at).toBeTruthy();

    await client.close();
    expect(transport.pid).toBeNull();
    expect(() => process.kill(childPid!, 0)).toThrow();
    expect(stderrChunks.join('')).toBe('');
  }, 20_000);

  it('enforces 1-winner / 19-ALREADY_CLAIMED across 20 concurrent HTTP MCP clients and completes with verified receipt', async () => {
    const { repoDir, commitSha, branch } = createTempGitRepo('feat/e2e-race');
    const dbDir = createTempDir('bureauhaus-e2e-race-db-');
    const store = openTempStore(path.join(dbDir, 'race.db'));
    const { server, events } = startHttpMcpServer(store, 'e2e-race-token');

    const address = await server.start();
    const mcpUrl = new URL(`${address.url}/mcp`);

    await store.createCard(
      {
        id: 't_race_1',
        title: 'Contended card for 20-agent race',
        column: 'ready',
        priority: 'P0',
        department: 'mcp',
        repo: 'bureauhaus',
        branch,
        worktree_path: repoDir,
      },
      { actor_type: 'user', actor_id: 'e2e-setup' },
    );

    const agents = await Promise.all(
      Array.from({ length: 20 }, async (_, idx) => {
        const agentId = `race_agent_${String(idx + 1).padStart(2, '0')}`;
        const sessionId = `sess_race_${String(idx + 1).padStart(2, '0')}`;
        const client = await createHttpMcpClient(mcpUrl, server.getToken(), agentId);
        return { agentId, sessionId, client };
      }),
    );

    const raceResults = await Promise.all(
      agents.map(async (agent) => ({
        agent,
        result: await agent.client.callTool({
          name: 'claim_task',
          arguments: {
            card_id: 't_race_1',
            agent_id: agent.agentId,
            session_id: agent.sessionId,
            lease_ttl_seconds: 120,
          },
        }),
      })),
    );

    const winners = raceResults.filter((entry) => entry.result.isError !== true);
    const losers = raceResults.filter((entry) => entry.result.isError === true);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(19);

    for (const loser of losers) {
      const err = parseToolError(loser.result);
      expect(err.error.code).toBe('ALREADY_CLAIMED');
      expect(err.error.statusCode).toBe(409);
    }

    const winner = winners[0]!;
    const winnerClaim = ClaimTaskOutputSchema.parse(parseToolTextJson(winner.result));
    expect(winnerClaim.card_id).toBe('t_race_1');
    expect(winnerClaim.lease_token).toBe(1);
    expect(winnerClaim.column).toBe('in_progress');

    const hb = HeartbeatOutputSchema.parse(
      parseToolTextJson(
        await winner.agent.client.callTool({
          name: 'heartbeat',
          arguments: {
            card_id: 't_race_1',
            agent_id: winner.agent.agentId,
            session_id: winner.agent.sessionId,
            lease_token: winnerClaim.lease_token,
            extend_seconds: 180,
          },
        }),
      ),
    );
    expect(hb.lease_token).toBe(1);

    const completed = CompleteTaskOutputSchema.parse(
      parseToolTextJson(
        await winner.agent.client.callTool({
          name: 'complete_task',
          arguments: {
            card_id: 't_race_1',
            agent_id: winner.agent.agentId,
            session_id: winner.agent.sessionId,
            lease_token: winnerClaim.lease_token,
            summary: 'Winning agent completed task',
            receipt: {
              branch,
              commit_shas: [commitSha],
              repo_path: repoDir,
              test_command: 'npm run test:run',
              test_exit_code: 0,
            },
          },
        }),
      ),
    );
    expect(completed.column).toBe('done');
    expect(completed.lease_status).toBe('completed');
    expect(completed.receipt.verification_mode).toBe('verified');
    expect(events.some((e) => e.entity_id === 't_race_1' && e.event_type === 'card.completed')).toBe(
      true,
    );
  }, 20_000);

  it('rejects stale fencing token with LEASE_SUPERSEDED on heartbeat and complete_task over live HTTP MCP', async () => {
    const { repoDir, commitSha, branch } = createTempGitRepo('feat/e2e-fence');
    const dbDir = createTempDir('bureauhaus-e2e-fence-db-');
    const store = openTempStore(path.join(dbDir, 'fence.db'));
    const { server } = startHttpMcpServer(store, 'e2e-fence-token');

    const address = await server.start();
    const mcpUrl = new URL(`${address.url}/mcp`);

    await store.createCard(
      {
        id: 't_fence_1',
        title: 'Lease fencing test card',
        column: 'ready',
        priority: 'P0',
        branch,
        worktree_path: repoDir,
      },
      { actor_type: 'user', actor_id: 'e2e-setup' },
    );

    const clientA = await createHttpMcpClient(mcpUrl, server.getToken(), 'agent-a');
    const clientB = await createHttpMcpClient(mcpUrl, server.getToken(), 'agent-b');

    const claimA = ClaimTaskOutputSchema.parse(
      parseToolTextJson(
        await clientA.callTool({
          name: 'claim_task',
          arguments: {
            card_id: 't_fence_1',
            agent_id: 'agent_a',
            session_id: 'sess_a',
            lease_ttl_seconds: 30,
          },
        }),
      ),
    );
    expect(claimA.lease_token).toBe(1);

    const futureIso = new Date(Date.now() + 120_000).toISOString();
    const swept = await store.sweepExpiredLeases(futureIso);
    expect(swept.expired_lease_ids).toEqual([claimA.lease_id]);
    expect(swept.requeued_card_ids).toEqual(['t_fence_1']);

    const claimB = ClaimTaskOutputSchema.parse(
      parseToolTextJson(
        await clientB.callTool({
          name: 'claim_task',
          arguments: {
            card_id: 't_fence_1',
            agent_id: 'agent_b',
            session_id: 'sess_b',
            lease_ttl_seconds: 120,
          },
        }),
      ),
    );
    expect(claimB.lease_token).toBe(2);

    const staleHeartbeat = parseToolError(
      await clientA.callTool({
        name: 'heartbeat',
        arguments: {
          card_id: 't_fence_1',
          agent_id: 'agent_a',
          session_id: 'sess_a',
          lease_token: claimA.lease_token,
        },
      }),
    );
    expect(staleHeartbeat.error.code).toBe('LEASE_SUPERSEDED');
    expect(staleHeartbeat.error.statusCode).toBe(409);

    const staleComplete = parseToolError(
      await clientA.callTool({
        name: 'complete_task',
        arguments: {
          card_id: 't_fence_1',
          agent_id: 'agent_a',
          session_id: 'sess_a',
          lease_token: claimA.lease_token,
          receipt: {
            branch,
            commit_shas: [commitSha],
            repo_path: repoDir,
            test_command: 'npm run test:run',
            test_exit_code: 0,
          },
        },
      }),
    );
    expect(staleComplete.error.code).toBe('LEASE_SUPERSEDED');
    expect(staleComplete.error.statusCode).toBe(409);
  });

  it('enforces Host/Origin 403 FORBIDDEN_ORIGIN and Bearer 401 UNAUTHORIZED on live HTTP MCP server', async () => {
    const dbDir = createTempDir('bureauhaus-e2e-sec-db-');
    const store = openTempStore(path.join(dbDir, 'security.db'));
    const { server } = startHttpMcpServer(store, 'e2e-secret-token');

    const address = await server.start();
    const port = address.port;
    const validBody = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
    });

    const badHost = await sendRawHttpRequest({
      port,
      method: 'POST',
      path: '/mcp',
      headers: {
        Host: 'evil.attacker',
        Authorization: `Bearer ${server.getToken()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: validBody,
    });
    expect(badHost.statusCode).toBe(403);
    expect((JSON.parse(badHost.body) as McpErrorPayload).error.code).toBe(
      'FORBIDDEN_ORIGIN',
    );

    const badOrigin = await sendRawHttpRequest({
      port,
      method: 'POST',
      path: '/mcp',
      headers: {
        Host: `127.0.0.1:${String(port)}`,
        Origin: 'http://evil.attacker',
        Authorization: `Bearer ${server.getToken()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: validBody,
    });
    expect(badOrigin.statusCode).toBe(403);
    expect((JSON.parse(badOrigin.body) as McpErrorPayload).error.code).toBe(
      'FORBIDDEN_ORIGIN',
    );

    const missingAuth = await sendRawHttpRequest({
      port,
      method: 'POST',
      path: '/mcp',
      headers: {
        Host: `127.0.0.1:${String(port)}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: validBody,
    });
    expect(missingAuth.statusCode).toBe(401);
    expect((JSON.parse(missingAuth.body) as McpErrorPayload).error.code).toBe(
      'UNAUTHORIZED',
    );

    const wrongAuth = await sendRawHttpRequest({
      port,
      method: 'POST',
      path: '/mcp',
      headers: {
        Host: `127.0.0.1:${String(port)}`,
        Authorization: 'Bearer wrong-token',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: validBody,
    });
    expect(wrongAuth.statusCode).toBe(401);
    expect((JSON.parse(wrongAuth.body) as McpErrorPayload).error.code).toBe(
      'UNAUTHORIZED',
    );
  });

  it('registers, selects, and completes a task with git-verified receipt and completion_summary via dynamic MCP project routing', async () => {
    const { repoDir, commitSha, branch } = createTempGitRepo('feat/e2e-dynamic-project');
    const registryDir = createTempDir('bates-e2e-reg-');
    const registryPath = path.join(registryDir, 'projects.json');
    const fallbackStore = openTempStore(path.join(registryDir, 'fallback.db'));
    const artifactsDir = createTempDir('bates-e2e-dyn-artifacts-');

    const mcpHandler = createStatelessHttpMcpHandler(undefined, {
      projectsRegistryPath: registryPath,
      workspaceRouting: true,
    });
    const server = createBatesServer({
      store: fallbackStore,
      artifactsDir,
      host: '127.0.0.1',
      port: 0,
      bearerToken: 'e2e-dynamic-token',
      mcpHandler,
    });
    cleanups.servers.push(server);

    const address = await server.start();
    const mcpUrl = new URL(`${address.url}/mcp`);
    const client = await createHttpMcpClient(
      mcpUrl,
      server.getToken(),
      'e2e-dynamic-client',
    );

    const regRes = parseToolTextJson(
      await client.callTool({
        name: 'register_project',
        arguments: { repo_path: repoDir, activate: true },
      }),
    ) as { project: { id: string; db_path: string }; initialized_db: boolean };
    expect(regRes.initialized_db).toBe(true);

    const created = CreateTaskOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'create_task',
          arguments: {
            agent_id: 'dyn_planner',
            session_id: 'sess_dyn_plan',
            id: 't_dyn_1',
            title: 'Dynamic E2E project task',
            column: 'ready',
            branch,
            worktree_path: repoDir,
          },
        }),
      ),
    );
    expect(created.card.id).toBe('t_dyn_1');

    const claimed = ClaimTaskOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'claim_task',
          arguments: {
            card_id: 't_dyn_1',
            agent_id: 'dyn_worker',
            session_id: 'sess_dyn_work',
          },
        }),
      ),
    );

    const completed = CompleteTaskOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'complete_task',
          arguments: {
            card_id: 't_dyn_1',
            agent_id: 'dyn_worker',
            session_id: 'sess_dyn_work',
            lease_token: claimed.lease_token,
            summary: 'Verified dynamic project E2E completion',
            receipt: {
              branch,
              commit_shas: [commitSha],
              repo_path: repoDir,
              test_command: 'npm run test:run',
              test_exit_code: 0,
            },
          },
        }),
      ),
    );
    expect(completed.column).toBe('done');
    expect(completed.receipt.verification_mode).toBe('verified');

    const verifyStore = openTempStore(regRes.project.db_path);
    const savedCard = await verifyStore.getCard('t_dyn_1');
    expect(savedCard?.completion_summary).toBe('Verified dynamic project E2E completion');
  });

  it('executes Kanvas planning, edit guard, ask_human, attach_artifact, and Verified YOLO finish_task over live stdio CLI subprocess', async () => {
    const { repoDir, commitSha, branch } = createTempGitRepo('feat/e2e-kanvas-stdio');
    const dbDir = createTempDir('bates-e2e-kanvas-db-');
    const dbPath = path.join(dbDir, 'board.db');

    execFileSync(
      process.execPath,
      [CLI_ENTRY_PATH, 'init', '--dir', dbDir, '--db', dbPath, '--name', 'E2E Kanvas Stdio'],
      {
        encoding: 'utf8',
        env: { ...process.env, BATES_NO_PROJECT_REGISTRY: '1' },
      },
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_ENTRY_PATH, 'mcp', '--db', dbPath, '--repo', repoDir],
      cwd: repoDir,
      env: { ...process.env, BATES_NO_PROJECT_REGISTRY: '1', BATES_NO_AUTO_UI: '1' },
      stderr: 'pipe',
    });

    const stderrChunks: string[] = [];
    transport.stderr?.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    });

    const client = new Client({ name: 'e2e-kanvas-stdio-client', version: '0.1.0-dev' });
    cleanups.clients.push(client);
    await client.connect(transport);

    // 1. batch_propose creates group + 2 proposed cards atomically
    const batch = parseToolTextJson(
      await client.callTool({
        name: 'batch_propose',
        arguments: {
          agent_id: 'stdio_planner',
          session_id: 'sess_k_stdio',
          groups: [{ id: 'grp_k', name: 'Kanvas E2E', prefix: 'KE' }],
          tasks: [
            {
              id: 'k_stdio_1',
              title: 'Draft step 1',
              description: 'Initial spec',
              group_prefix: 'KE',
              branch,
              worktree_path: repoDir,
            },
            {
              id: 'k_stdio_2',
              title: 'Draft step 2 (target)',
              group_id: 'grp_k',
              depends_on: ['k_stdio_1'],
              yolo_mode: 'yolo',
              branch,
              worktree_path: repoDir,
            },
          ],
        },
      }),
    ) as { cards: Array<{ id: string; column: string; display_id: string }> };
    expect(batch.cards.map((c) => c.display_id)).toEqual(['KE-01', 'KE-02']);
    expect(batch.cards.every((c) => c.column === 'backlog')).toBe(true);

    // 2. edit_proposal succeeds in backlog
    const edited = parseToolTextJson(
      await client.callTool({
        name: 'edit_proposal',
        arguments: {
          agent_id: 'stdio_planner',
          card_id: 'k_stdio_1',
          title: 'Refined step 1',
        },
      }),
    ) as { card: { title: string; version: number } };
    expect(edited.card.title).toBe('Refined step 1');

    // 3. Human approves k_stdio_1 & k_stdio_2 -> edit_proposal on ready card rejects title change
    const hostStore = openTempStore(dbPath);
    await hostStore.approveAllProposals(
      { group_id: 'grp_k' },
      { actor_type: 'user', actor_id: 'e2e_human' },
    );

    const rejectedEdit = parseToolError(
      await client.callTool({
        name: 'edit_proposal',
        arguments: {
          agent_id: 'stdio_planner',
          card_id: 'k_stdio_1',
          title: 'Post-approval rewrite',
        },
      }),
    );
    expect(rejectedEdit.error.code).toBe('POLICY_DENIED');

    // 4. Claim k_stdio_1, attach_artifact, ask_human, then finish_task -> Verified YOLO auto_done
    const claimed = ClaimTaskOutputSchema.parse(
      parseToolTextJson(
        await client.callTool({
          name: 'claim_task',
          arguments: {
            card_id: 'k_stdio_1',
            agent_id: 'stdio_worker',
            session_id: 'sess_k_work',
          },
        }),
      ),
    );

    const attached = parseToolTextJson(
      await client.callTool({
        name: 'attach_artifact',
        arguments: {
          agent_id: 'stdio_worker',
          session_id: 'sess_k_work',
          card_id: 'k_stdio_1',
          mime_type: 'text/plain',
          label: 'build.log',
          content_base64: Buffer.from('stdio artifact ok\n').toString('base64'),
        },
      }),
    ) as { artifact: { id: string; storage_path: string } };
    expect(
      fs.existsSync(path.join(dbDir, 'artifacts', attached.artifact.storage_path)),
    ).toBe(true);

    const asked = parseToolTextJson(
      await client.callTool({
        name: 'ask_human',
        arguments: {
          agent_id: 'stdio_worker',
          session_id: 'sess_k_work',
          card_id: 'k_stdio_1',
          lease_token: claimed.lease_token,
          question: 'Confirm stdio rollout?',
          attachment_ids: [attached.artifact.id],
        },
      }),
    ) as { card: { waiting_for_human: boolean }; note: { kind: string } };
    expect(asked.card.waiting_for_human).toBe(true);
    expect(asked.note.kind).toBe('question');

    const finished = parseToolTextJson(
      await client.callTool({
        name: 'finish_task',
        arguments: {
          card_id: 'k_stdio_1',
          agent_id: 'stdio_worker',
          session_id: 'sess_k_work',
          lease_token: claimed.lease_token,
          summary: 'Verified YOLO intermediate complete over stdio',
          artifact_ids: [attached.artifact.id],
          receipt: {
            branch,
            commit_shas: [commitSha],
            repo_path: repoDir,
            test_command: 'npm run test:run',
            test_exit_code: 0,
          },
        },
      }),
    ) as {
      result_column: string;
      yolo_escalated: boolean;
      yolo_outcome: string;
      receipt: { verification_mode: string } | null;
    };
    expect(finished.result_column).toBe('done');
    expect(finished.yolo_escalated).toBe(false);
    expect(finished.yolo_outcome).toBe('auto_done');
    expect(finished.receipt?.verification_mode).toBe('verified');

    await client.close();
    expect(stderrChunks.join('')).toBe('');
  }, 20_000);

  it('assigns group cleanly on propose_task and batch_propose with group field and emits compressed instructions over live HTTP MCP', async () => {
    const dbDir = createTempDir('bates-e2e-group-db-');
    const store = openTempStore(path.join(dbDir, 'group.db'));
    await store.createGroup(
      { id: 'grp_ui', name: 'Frontend', prefix: 'UI', position: 0 },
      { actor_type: 'user', actor_id: 'e2e-setup' },
    );

    const { server } = startHttpMcpServer(store, 'e2e-group-token');
    const address = await server.start();
    const mcpUrl = new URL(`${address.url}/mcp`);
    const client = await createHttpMcpClient(mcpUrl, server.getToken(), 'e2e-group-client');

    const instructions = client.getInstructions() ?? '';
    expect(instructions).toContain(CAVEMAN_RUNTIME_DIRECTIVE);
    expect(instructions).toContain(PONYTAIL_RUNTIME_DIRECTIVE);

    const singleRes = parseToolTextJson(
      await client.callTool({
        name: 'propose_task',
        arguments: {
          agent_id: 'e2e_planner',
          session_id: 'sess_e2e_grp',
          id: 't_e2e_ui_1',
          title: 'Overhaul sidebar header',
          group: 'UI',
        },
      }),
    ) as { card: { id: string; group_id: string | null; display_id: string | null } };
    expect(singleRes.card.group_id).toBe('grp_ui');
    expect(singleRes.card.display_id).toBe('UI-01');

    const batchRes = parseToolTextJson(
      await client.callTool({
        name: 'batch_propose',
        arguments: {
          agent_id: 'e2e_planner',
          session_id: 'sess_e2e_grp',
          tasks: [
            {
              id: 't_e2e_ui_2',
              title: 'Polish drawer backdrop',
              group: 'UI',
            },
          ],
        },
      }),
    ) as { cards: Array<{ id: string; group_id: string | null; display_id: string | null }> };
    expect(batchRes.cards[0]).toMatchObject({
      id: 't_e2e_ui_2',
      group_id: 'grp_ui',
      display_id: 'UI-02',
    });
  });
});
