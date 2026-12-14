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
import {
  BoardSnapshotOutputSchema,
  ClaimTaskOutputSchema,
  CompleteTaskOutputSchema,
  CreateTaskOutputSchema,
  DefaultDagEngine,
  GitReceiptVerifier,
  HeartbeatOutputSchema,
  ProjectsRegistrySchema,
  ProposeDecisionOutputSchema,
  SqliteStore,
  registerProject,
  type Card,
  type EventRecord,
} from '@bureauhaus/core';
import { DefaultPolicyEvaluator } from '@bureauhaus/policy';
import { loadOrCreateAuthToken, resolveGlobalAuthTokenDir } from './security.js';
import { createBureauhausServer, type BureauhausServer } from './server.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY_PATH = path.resolve(THIS_DIR, '../../cli/dist/index.js');

interface ParsedSseFrame {
  id: string | null;
  event: string | null;
  data: string | null;
  receivedAt: number;
}

interface LiveSseHandle {
  waitForEvent: (
    predicate: (frame: ParsedSseFrame) => boolean,
    timeoutMs?: number,
  ) => Promise<ParsedSseFrame>;
  close: () => void;
}

interface HttpResponseData {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface McpErrorPayload {
  error: {
    code: string;
    statusCode: number;
    message: string;
  };
}

interface CleanupRegistry {
  clients: Client[];
  sseHandles: LiveSseHandle[];
  servers: BureauhausServer[];
  stores: SqliteStore[];
  tempDirs: string[];
  prevProjectsFile: string | undefined;
  prevAuthTokenDir: string | undefined;
  restoreEnv: boolean;
}

const cleanups: CleanupRegistry = {
  clients: [],
  sseHandles: [],
  servers: [],
  stores: [],
  tempDirs: [],
  prevProjectsFile: undefined,
  prevAuthTokenDir: undefined,
  restoreEnv: false,
};

afterEach(async () => {
  while (cleanups.clients.length > 0) {
    const client = cleanups.clients.pop();
    if (client) {
      await client.close().catch(() => undefined);
    }
  }
  while (cleanups.sseHandles.length > 0) {
    const handle = cleanups.sseHandles.pop();
    if (handle) {
      handle.close();
    }
  }
  while (cleanups.servers.length > 0) {
    const server = cleanups.servers.pop();
    if (server) {
      await server.stop().catch(() => undefined);
    }
  }
  while (cleanups.stores.length > 0) {
    const store = cleanups.stores.pop();
    if (store) {
      await store.close().catch(() => undefined);
    }
  }
  while (cleanups.tempDirs.length > 0) {
    const dir = cleanups.tempDirs.pop();
    if (dir) {
      await fsPromises.rm(dir, { recursive: true, force: true });
    }
  }
  if (cleanups.restoreEnv) {
    if (cleanups.prevProjectsFile === undefined) {
      delete process.env.BUREAUHAUS_PROJECTS_FILE;
    } else {
      process.env.BUREAUHAUS_PROJECTS_FILE = cleanups.prevProjectsFile;
    }
    if (cleanups.prevAuthTokenDir === undefined) {
      delete process.env.BUREAUHAUS_AUTH_TOKEN_DIR;
    } else {
      process.env.BUREAUHAUS_AUTH_TOKEN_DIR = cleanups.prevAuthTokenDir;
    }
    cleanups.restoreEnv = false;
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
      GIT_AUTHOR_NAME: 'Bureauhaus E2E',
      GIT_AUTHOR_EMAIL: 'e2e@bureauhaus.local',
      GIT_COMMITTER_NAME: 'Bureauhaus E2E',
      GIT_COMMITTER_EMAIL: 'e2e@bureauhaus.local',
    },
  }).trim();
}

function initGitRepo(repoDir: string, branchName: string, packageName?: string): string {
  fs.mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ['init', '-b', branchName]);
  if (packageName) {
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      `${JSON.stringify({ name: packageName, private: true }, null, 2)}\n`,
      'utf8',
    );
    runGit(repoDir, ['add', 'package.json']);
  }
  fs.writeFileSync(path.join(repoDir, 'README.md'), `# ${path.basename(repoDir)}\n`, 'utf8');
  runGit(repoDir, ['add', 'README.md']);
  runGit(repoDir, ['commit', '-m', 'initial commit']);
  return runGit(repoDir, ['rev-parse', 'HEAD']);
}

function openTempStore(dbPath: string): SqliteStore {
  const store = new SqliteStore(dbPath, {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
    policy_evaluator: new DefaultPolicyEvaluator(),
  });
  cleanups.stores.push(store);
  return store;
}

function sendHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
}): Promise<HttpResponseData> {
  return new Promise((resolve, reject) => {
    const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: {
          Host: `127.0.0.1:${String(options.port)}`,
          ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (payload !== undefined) {
      req.write(payload);
    }
    req.end();
  });
}

function parseSseBlock(block: string): ParsedSseFrame | null {
  if (block.trim().length === 0) {
    return null;
  }
  let id: string | null = null;
  let event: string | null = null;
  const dataLines: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('id:')) {
      id = line.slice(3).trim();
    } else if (line.startsWith('event:')) {
      event = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    }
  }
  if (event === null && dataLines.length === 0) {
    return null;
  }
  return {
    id,
    event,
    data: dataLines.length > 0 ? dataLines.join('\n') : null,
    receivedAt: Date.now(),
  };
}

function openLiveSseStream(port: number, urlPath = '/api/events'): Promise<LiveSseHandle> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const frames: ParsedSseFrame[] = [];
    const waiters: Array<{
      predicate: (frame: ParsedSseFrame) => boolean;
      resolve: (frame: ParsedSseFrame) => void;
    }> = [];
    let settled = false;
    let activeRes: http.IncomingMessage | undefined;

    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: urlPath,
        headers: {
          Host: `127.0.0.1:${String(port)}`,
          Accept: 'text/event-stream',
        },
      },
      (res) => {
        activeRes = res;
        if (res.statusCode !== 200) {
          reject(new Error(`Expected 200 from SSE stream, got ${String(res.statusCode)}`));
          req.destroy();
          return;
        }

        let rawReceived = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          rawReceived += chunk;
          buffer += chunk;
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';
          for (const block of blocks) {
            const parsed = parseSseBlock(block);
            if (!parsed) {
              continue;
            }
            frames.push(parsed);
            for (let i = waiters.length - 1; i >= 0; i -= 1) {
              const waiter = waiters[i];
              if (waiter && waiter.predicate(parsed)) {
                waiters.splice(i, 1);
                waiter.resolve(parsed);
              }
            }
          }
          if (
            !settled &&
            (rawReceived.includes(': connected\n\n') ||
              frames.some((f) => f.event === 'hello'))
          ) {
            settled = true;
            resolve(handle);
          }
        });

        res.on('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      },
    );

    const handle: LiveSseHandle = {
      waitForEvent: (predicate, timeoutMs = 2000) => {
        const existing = frames.find(predicate);
        if (existing) {
          return Promise.resolve(existing);
        }
        return new Promise<ParsedSseFrame>((resolveWait, rejectWait) => {
          const timer = setTimeout(() => {
            const idx = waiters.indexOf(entry);
            if (idx >= 0) {
              waiters.splice(idx, 1);
            }
            rejectWait(
              new Error(
                `Timed out after ${String(timeoutMs)}ms waiting for SSE frame (seen: ${frames
                  .map((f) => f.event)
                  .join(', ')})`,
              ),
            );
          }, timeoutMs);
          const entry = {
            predicate,
            resolve: (frame: ParsedSseFrame) => {
              clearTimeout(timer);
              resolveWait(frame);
            },
          };
          waiters.push(entry);
        });
      },
      close: () => {
        activeRes?.destroy();
        req.destroy();
      },
    };

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    req.end();
    cleanups.sseHandles.push(handle);
  });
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

describe('@bureauhaus/server live E2E sync & regression matrix (#5, #1–#15)', () => {
  it('synchronizes external stdio MCP mutations over WAL->SSE, enforces decision approval gate, computes work hours, and registers multi-project names', async () => {
    cleanups.prevProjectsFile = process.env.BUREAUHAUS_PROJECTS_FILE;
    cleanups.prevAuthTokenDir = process.env.BUREAUHAUS_AUTH_TOKEN_DIR;
    cleanups.restoreEnv = true;

    const tempRoot = createTempDir('bureauhaus-e2e-live-');
    const authTokenDir = path.join(tempRoot, 'auth-state');
    const projectsFile = path.join(tempRoot, 'projects.json');
    process.env.BUREAUHAUS_AUTH_TOKEN_DIR = authTokenDir;
    process.env.BUREAUHAUS_PROJECTS_FILE = projectsFile;

    const repo1Dir = path.join(tempRoot, 'alpha-service');
    const branch = 'feat/e2e-live-sync';
    initGitRepo(repo1Dir, branch, '@acme/alpha-service');

    const dbDir = path.join(repo1Dir, '.bureauhaus');
    const dbPath = path.join(dbDir, 'bureauhaus.db');
    const artifactsDir = path.join(dbDir, 'artifacts');
    fs.mkdirSync(artifactsDir, { recursive: true });

    const store = openTempStore(dbPath);
    await store.upsertBoardMeta(
      { id: 'default', name: 'alpha-service' },
      { actor_type: 'user', actor_id: 'e2e-setup' },
    );
    const registeredRepo1 = await registerProject(
      {
        repoPath: repo1Dir,
        name: 'alpha-service',
        dbPath,
        artifactsDir,
        activate: true,
      },
      projectsFile,
    );

    const token = await loadOrCreateAuthToken(resolveGlobalAuthTokenDir());
    const server = createBureauhausServer({
      store,
      artifactsDir,
      host: '127.0.0.1',
      port: 0,
      bearerToken: token,
      version: '0.9.0-dev',
      walPollIntervalMs: 80,
      keepaliveIntervalMs: 0,
      enableProjectRegistry: true,
      projectsRegistryPath: projectsFile,
      defaultProjectId: registeredRepo1.project.id,
      defaultProjectName: registeredRepo1.project.name,
      defaultRepoPath: registeredRepo1.project.repo_path,
      defaultDbPath: registeredRepo1.project.db_path,
    });
    cleanups.servers.push(server);
    const address = await server.start();

    // 1. Auth & Initial Backfill (#15, #5)
    const localTokenRes = await sendHttpRequest({
      port: address.port,
      method: 'GET',
      path: '/api/auth/local-token',
      headers: {
        Origin: `http://127.0.0.1:${String(address.port)}`,
        'Sec-Fetch-Site': 'same-origin',
      },
    });
    expect(localTokenRes.statusCode).toBe(200);
    const tokenBody = JSON.parse(localTokenRes.body) as { token: string };
    expect(tokenBody.token).toBe(token);

    const evilOriginRes = await sendHttpRequest({
      port: address.port,
      method: 'GET',
      path: '/api/auth/local-token',
      headers: {
        Origin: 'http://evil.example',
      },
    });
    expect(evilOriginRes.statusCode).toBe(403);

    const sseStream = await openLiveSseStream(address.port, '/api/events');
    const helloFrame = await sseStream.waitForEvent((f) => f.event === 'hello', 2000);
    expect(helloFrame.event).toBe('hello');

    const initialBoardRes = await sendHttpRequest({
      port: address.port,
      method: 'GET',
      path: '/api/board?events_limit=20',
    });
    expect(initialBoardRes.statusCode).toBe(200);
    const initialBoardBody = JSON.parse(initialBoardRes.body) as {
      recent_events: EventRecord[];
    };
    expect(Array.isArray(initialBoardBody.recent_events)).toBe(true);

    const initialEventsRes = await sendHttpRequest({
      port: address.port,
      method: 'GET',
      path: '/api/events?format=json&limit=20',
    });
    expect(initialEventsRes.statusCode).toBe(200);
    const initialEventsBody = JSON.parse(initialEventsRes.body) as {
      events: EventRecord[];
      latest_event_seq: number;
    };
    expect(Array.isArray(initialEventsBody.events)).toBe(true);
    expect(initialEventsBody.latest_event_seq).toBeGreaterThanOrEqual(0);

    // 2. External stdio MCP subprocess -> WAL -> Live SSE (#5, #12, #13, #14, #11, #9)
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_ENTRY_PATH, 'mcp', '--no-ui', '--db', dbPath],
      cwd: repo1Dir,
      env: {
        ...process.env,
        BUREAUHAUS_PROJECTS_FILE: projectsFile,
        BUREAUHAUS_AUTH_TOKEN_DIR: authTokenDir,
        NODE_ENV: 'test',
      },
      stderr: 'pipe',
    });
    const stderrChunks: string[] = [];
    transport.stderr?.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    });

    const mcpClient = new Client({ name: 'e2e-live-sync-client', version: '0.1.0-dev' });
    cleanups.clients.push(mcpClient);
    await mcpClient.connect(transport);

    const spawnStart = Date.now();
    const backlogCard = CreateTaskOutputSchema.parse(
      parseToolTextJson(
        await mcpClient.callTool({
          name: 'create_task',
          arguments: {
            agent_id: 'qa-planner',
            session_id: 'sess-e2e-1',
            id: 't_live_backlog',
            title: 'Backlog task created over stdio MCP',
            column: 'backlog',
            priority: 'P1',
          },
        }),
      ),
    );
    expect(backlogCard.card.column).toBe('backlog');

    const readyCard = CreateTaskOutputSchema.parse(
      parseToolTextJson(
        await mcpClient.callTool({
          name: 'create_task',
          arguments: {
            agent_id: 'qa-planner',
            session_id: 'sess-e2e-1',
            id: 't_live_ready',
            title: 'Ready task for full E2E lifecycle',
            column: 'ready',
            priority: 'P0',
            branch,
            worktree_path: repo1Dir,
          },
        }),
      ),
    );
    expect(readyCard.card.column).toBe('ready');

    const backlogCreatedFrame = await sseStream.waitForEvent(
      (f) =>
        f.event === 'card.created' &&
        f.data !== null &&
        (JSON.parse(f.data) as EventRecord).entity_id === 't_live_backlog',
      2000,
    );
    const readyCreatedFrame = await sseStream.waitForEvent(
      (f) =>
        f.event === 'card.created' &&
        f.data !== null &&
        (JSON.parse(f.data) as EventRecord).entity_id === 't_live_ready',
      2000,
    );
    expect(backlogCreatedFrame.receivedAt - spawnStart).toBeLessThan(2000);
    expect(readyCreatedFrame.receivedAt - spawnStart).toBeLessThan(2000);

    // Verify /api/board & /api/events?format=json backfill recent events (#5)
    const boardRes = await sendHttpRequest({
      port: address.port,
      method: 'GET',
      path: '/api/board?events_limit=20',
    });
    expect(boardRes.statusCode).toBe(200);
    const boardBody = JSON.parse(boardRes.body) as {
      recent_events: EventRecord[];
    };
    expect(boardBody.recent_events.map((e) => e.entity_id)).toEqual(
      expect.arrayContaining(['t_live_backlog', 't_live_ready']),
    );

    const eventsJsonRes = await sendHttpRequest({
      port: address.port,
      method: 'GET',
      path: '/api/events?format=json&limit=20',
    });
    expect(eventsJsonRes.statusCode).toBe(200);
    const eventsJsonBody = JSON.parse(eventsJsonRes.body) as {
      events: EventRecord[];
      latest_event_seq: number;
    };
    expect(eventsJsonBody.latest_event_seq).toBeGreaterThanOrEqual(readyCard.event_seq);
    expect(
      eventsJsonBody.events.filter((e) => e.event_type === 'card.created').length,
    ).toBeGreaterThanOrEqual(2);

    // 3. Global decision proposal -> SSE -> fail-closed claim gate -> HTTP approval -> claim (#14)
    const proposed = ProposeDecisionOutputSchema.parse(
      parseToolTextJson(
        await mcpClient.callTool({
          name: 'propose_decision',
          arguments: {
            agent_id: 'qa-planner',
            session_id: 'sess-e2e-1',
            title: 'E2E Governance Approval Gate',
            rationale: 'Verify claim_task fails closed until operator approves global decision',
            scope: 'global',
            rule_kind: 'invariant',
            rule_key: 'e2e.approval_gate',
            rule_value: 'require-explicit-approval',
          },
        }),
      ),
    );
    expect(proposed.decision.status).toBe('proposed');

    const decisionProposedFrame = await sseStream.waitForEvent(
      (f) =>
        f.event === 'decision.proposed' &&
        f.data !== null &&
        (JSON.parse(f.data) as EventRecord).entity_id === proposed.decision.id,
      2000,
    );
    expect(decisionProposedFrame.event).toBe('decision.proposed');

    const gatedSnapshot = BoardSnapshotOutputSchema.parse(
      parseToolTextJson(
        await mcpClient.callTool({
          name: 'board_snapshot',
          arguments: {},
        }),
      ),
    );
    expect((gatedSnapshot.pending_decisions ?? []).map((d) => d.id)).toContain(
      proposed.decision.id,
    );

    const blockedClaim = parseToolError(
      await mcpClient.callTool({
        name: 'claim_task',
        arguments: {
          card_id: 't_live_ready',
          agent_id: 'qa-worker',
          session_id: 'sess-e2e-work',
        },
      }),
    );
    expect(blockedClaim.error.code).toBe('DECISION_APPROVAL_REQUIRED');
    expect(blockedClaim.error.statusCode).toBe(412);

    const approveRes = await sendHttpRequest({
      port: address.port,
      method: 'POST',
      path: `/api/decisions/${encodeURIComponent(proposed.decision.id)}/approve`,
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: {
        expected_version: proposed.decision.version,
      },
    });
    expect(approveRes.statusCode).toBe(200);

    await sseStream.waitForEvent(
      (f) =>
        f.event === 'decision.approved' &&
        f.data !== null &&
        (JSON.parse(f.data) as EventRecord).entity_id === proposed.decision.id,
      2000,
    );

    const claimed = ClaimTaskOutputSchema.parse(
      parseToolTextJson(
        await mcpClient.callTool({
          name: 'claim_task',
          arguments: {
            card_id: 't_live_ready',
            agent_id: 'qa-worker',
            session_id: 'sess-e2e-work',
            lease_ttl_seconds: 120,
          },
        }),
      ),
    );
    expect(claimed.column).toBe('in_progress');
    expect(claimed.lease_token).toBe(1);

    // 4. Heartbeats (waiting_for_input -> working), Git commit, complete_task & work-hours (#13)
    const waitingHb = HeartbeatOutputSchema.parse(
      parseToolTextJson(
        await mcpClient.callTool({
          name: 'heartbeat',
          arguments: {
            card_id: 't_live_ready',
            agent_id: 'qa-worker',
            session_id: 'sess-e2e-work',
            lease_token: claimed.lease_token,
            work_state: 'waiting_for_input',
            progress_note: 'Awaiting operator verification input',
          },
        }),
      ),
    );
    expect(waitingHb.lease_token).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 35));

    const workingHb = HeartbeatOutputSchema.parse(
      parseToolTextJson(
        await mcpClient.callTool({
          name: 'heartbeat',
          arguments: {
            card_id: 't_live_ready',
            agent_id: 'qa-worker',
            session_id: 'sess-e2e-work',
            lease_token: claimed.lease_token,
            work_state: 'working',
            progress_note: 'Resuming verification work',
          },
        }),
      ),
    );
    expect(workingHb.lease_token).toBe(1);

    fs.writeFileSync(
      path.join(repo1Dir, 'verified.ts'),
      'export const liveSyncVerified = true;\n',
      'utf8',
    );
    runGit(repo1Dir, ['add', 'verified.ts']);
    runGit(repo1Dir, ['commit', '-m', 'verify live sync task']);
    const commitSha = runGit(repo1Dir, ['rev-parse', 'HEAD']);

    const completed = CompleteTaskOutputSchema.parse(
      parseToolTextJson(
        await mcpClient.callTool({
          name: 'complete_task',
          arguments: {
            card_id: 't_live_ready',
            agent_id: 'qa-worker',
            session_id: 'sess-e2e-work',
            lease_token: claimed.lease_token,
            summary: 'E2E verified completion summary',
            receipt: {
              branch,
              commit_shas: [commitSha],
              repo_path: repo1Dir,
              test_command: 'npm run test:run',
              test_exit_code: 0,
              test_output_tail: 'passed',
            },
          },
        }),
      ),
    );
    expect(completed.column).toBe('done');
    expect(completed.receipt.verification_mode).toBe('verified');

    const completedFrame = await sseStream.waitForEvent(
      (f) =>
        f.event === 'card.completed' &&
        f.data !== null &&
        (JSON.parse(f.data) as EventRecord).entity_id === 't_live_ready',
      2000,
    );
    expect(completedFrame.event).toBe('card.completed');

    const doneCardsRes = await sendHttpRequest({
      port: address.port,
      method: 'GET',
      path: '/api/cards?column=done',
    });
    expect(doneCardsRes.statusCode).toBe(200);
    const doneCards = JSON.parse(doneCardsRes.body) as Card[];
    const doneCard = doneCards.find((c) => c.id === 't_live_ready');
    expect(doneCard?.completion_summary).toBe('E2E verified completion summary');

    const metricsRes = await sendHttpRequest({
      port: address.port,
      method: 'GET',
      path: '/api/metrics/work-hours?card_id=t_live_ready',
    });
    expect(metricsRes.statusCode).toBe(200);
    const metricsBody = JSON.parse(metricsRes.body) as {
      cards: Array<{
        card_id: string;
        elapsed_ms: number | null;
        active_work_ms: number;
        waiting_ms: number;
      }>;
      totals: {
        card_count: number;
        completed_count: number;
        elapsed_ms: number;
        active_work_ms: number;
        waiting_ms: number;
      };
      summary: {
        total_elapsed_ms: number;
        total_active_work_ms: number;
        total_waiting_ms: number;
        card_count: number;
      };
    };
    const cardMetrics = metricsBody.cards.find((c) => c.card_id === 't_live_ready');
    expect(cardMetrics).toBeDefined();
    expect(cardMetrics!.elapsed_ms).not.toBeNull();
    expect(cardMetrics!.elapsed_ms!).toBeGreaterThanOrEqual(0);
    expect(cardMetrics!.active_work_ms).toBeGreaterThanOrEqual(0);
    expect(cardMetrics!.waiting_ms).toBeGreaterThanOrEqual(0);
    expect(metricsBody.totals.completed_count).toBe(1);
    expect(metricsBody.totals.elapsed_ms).toBeGreaterThanOrEqual(0);
    expect(metricsBody.totals.active_work_ms).toBeGreaterThanOrEqual(0);
    expect(metricsBody.totals.waiting_ms).toBeGreaterThanOrEqual(0);
    expect(metricsBody.summary.total_elapsed_ms).toBeGreaterThanOrEqual(0);
    expect(metricsBody.summary.total_active_work_ms).toBeGreaterThanOrEqual(0);
    expect(metricsBody.summary.total_waiting_ms).toBeGreaterThanOrEqual(0);

    // 5. Register second repo -> inferred project name (not 'Bureauhaus') & live projects.changed SSE (#9, #11, #5)
    const repo2Dir = path.join(tempRoot, 'beta-widget-app');
    initGitRepo(repo2Dir, 'main', '@acme/beta-widget-app');

    const regResult = parseToolTextJson(
      await mcpClient.callTool({
        name: 'register_project',
        arguments: {
          repo_path: repo2Dir,
          activate: false,
        },
      }),
    ) as {
      project: { id: string; name: string; repo_path: string };
      initialized_db: boolean;
    };
    expect(regResult.initialized_db).toBe(true);
    expect(regResult.project.name).toBe('beta-widget-app');
    expect(regResult.project.name).not.toMatch(/^bureauhaus$/i);

    const registryRaw = await fsPromises.readFile(projectsFile, 'utf8');
    const registryParsed = ProjectsRegistrySchema.parse(JSON.parse(registryRaw));
    const registeredSecond = registryParsed.projects.find(
      (p) => path.resolve(p.repo_path) === path.resolve(repo2Dir),
    );
    expect(registeredSecond?.name).toBe('beta-widget-app');

    const projectsChangedFrame = await sseStream.waitForEvent(
      (f) => f.event === 'projects.changed',
      2000,
    );
    expect(projectsChangedFrame.data).toBeTruthy();
    const projectsChangedPayload = JSON.parse(projectsChangedFrame.data!) as {
      projects: Array<{ name: string }>;
    };
    expect(projectsChangedPayload.projects.map((p) => p.name)).toContain('beta-widget-app');

    expect(stderrChunks.join('')).toBe('');
    await mcpClient.close();
    expect(transport.pid).toBeNull();
  }, 30_000);
});
