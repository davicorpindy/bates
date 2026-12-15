import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  DefaultDagEngine,
  SqliteStore,
  registerProject,
  type ActorContext,
} from '@bureauhaus/core';
import {
  BUREAUHAUS_BLOCK_BEGIN,
  BUREAUHAUS_BLOCK_END,
  DEFAULT_CODEX_BUDGET_BYTES,
  syncHarnessInstructionFiles,
} from '@bureauhaus/policy';
import {
  createBureauhausMcpServer,
  detectHarnessFromClientInfo,
} from './server-factory.js';

const OPERATOR_ACTOR: ActorContext = {
  actor_type: 'user',
  actor_id: 'operator_test',
};

const cleanupFns: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop();
    if (fn) {
      await fn();
    }
  }
});

function parseToolJson<T = Record<string, unknown>>(
  result: Awaited<ReturnType<Client['callTool']>>,
): T {
  const first = Array.isArray(result.content) ? result.content[0] : undefined;
  if (
    !first ||
    typeof first !== 'object' ||
    !('type' in first) ||
    first.type !== 'text' ||
    !('text' in first) ||
    typeof first.text !== 'string'
  ) {
    throw new Error('Expected text content in MCP tool result');
  }
  return JSON.parse(first.text) as T;
}

describe('@bureauhaus/mcp harness auto-identification & dynamic role tracking', () => {
  it('normalizes known and fallback clientInfo names via detectHarnessFromClientInfo', () => {
    expect(detectHarnessFromClientInfo({ name: 'Antigravity IDE', version: '2.0' })).toBe(
      'antigravity',
    );
    expect(detectHarnessFromClientInfo({ name: 'claude-code', version: '1.4.0' })).toBe(
      'claude',
    );
    expect(detectHarnessFromClientInfo({ name: 'OpenAI Codex CLI' })).toBe('codex');
    expect(detectHarnessFromClientInfo({ name: 'gemini-cli' })).toBe('gemini');
    expect(detectHarnessFromClientInfo({ name: 'Cursor' })).toBe('cursor');
    expect(detectHarnessFromClientInfo({ name: 'My Custom Runner' })).toBe(
      'my-custom-runner',
    );
    expect(detectHarnessFromClientInfo(null)).toBe('unknown');
    expect(detectHarnessFromClientInfo(undefined)).toBe('unknown');
    expect(detectHarnessFromClientInfo({ name: '   ' })).toBe('unknown');
  });

  it('auto-injects detected harness, emits universal instructions, and persists role + harness across task lifecycle', async () => {
    const store = new SqliteStore(':memory:', {
      dag_engine: new DefaultDagEngine(),
    });
    const server = createBureauhausMcpServer(store);
    const client = new Client({
      name: 'claude-code',
      version: '1.2.3',
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    cleanupFns.push(async () => {
      await Promise.allSettled([client.close(), server.close()]);
      await store.close();
    });

    // Universal poteto-mode PM + cheap-tier instructions are exposed on initialize
    const instructions = client.getInstructions();
    expect(instructions).toBeDefined();
    expect(instructions).toContain('poteto-mode');
    expect(instructions).toContain('distinct stable agent_id');
    expect(instructions).toContain('fresh session_id');
    expect(instructions).toContain('alias separate from agent_model');
    expect(instructions).toContain('role: "pm"');
    expect(instructions).toContain('flash');
    expect(instructions).toContain('claim_task');

    // 1. PM creates task without specifying role or harness -> inferred pm + auto-detected 'claude'
    const createRes = await client.callTool({
      name: 'create_task',
      arguments: {
        agent_id: 'pm-orchestrator',
        session_id: 'sess_pm_1',
        id: 'c_ident_1',
        title: 'Build harness identification',
        column: 'ready',
        department: 'core',
      },
    });
    expect(createRes.isError).not.toBe(true);

    const pmAgent = await store.getAgent('pm-orchestrator');
    expect(pmAgent).toMatchObject({
      id: 'pm-orchestrator',
      role: 'pm',
      harness: 'claude',
      status: 'working',
      current_card_id: null,
    });

    // 2. Subagent claims card without specifying role or harness -> inferred subagent + auto-detected 'claude'
    const claimRes = await client.callTool({
      name: 'claim_task',
      arguments: {
        card_id: 'c_ident_1',
        agent_id: 'core-engineer',
        session_id: 'sess_eng_1',
        agent_model: 'gemini-2.5-flash',
      },
    });
    expect(claimRes.isError).not.toBe(true);
    const claim = parseToolJson<{ lease_token: number }>(claimRes);

    expect(await store.getAgent('core-engineer')).toMatchObject({
      id: 'core-engineer',
      role: 'subagent',
      harness: 'claude',
      status: 'working',
      current_card_id: 'c_ident_1',
    });

    // 3. Explicit harness override on heartbeat updates harness, subsequent post_progress preserves it
    const hbRes = await client.callTool({
      name: 'heartbeat',
      arguments: {
        card_id: 'c_ident_1',
        agent_id: 'core-engineer',
        session_id: 'sess_eng_1',
        lease_token: claim.lease_token,
        harness: 'codex',
      },
    });
    expect(hbRes.isError).not.toBe(true);
    expect((await store.getAgent('core-engineer'))?.harness).toBe('codex');

    // 4. board_snapshot exposes active_agents with role and harness
    const snapRes = await client.callTool({
      name: 'board_snapshot',
      arguments: { department: 'core' },
    });
    expect(snapRes.isError).not.toBe(true);
    const snap = parseToolJson<{
      active_agents: Array<{
        id: string;
        role?: string;
        harness?: string;
        status: string;
      }>;
    }>(snapRes);
    expect(snap.active_agents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'pm-orchestrator',
          role: 'pm',
          harness: 'claude',
          status: 'working',
        }),
        expect.objectContaining({
          id: 'core-engineer',
          role: 'subagent',
          harness: 'codex',
          status: 'working',
        }),
      ]),
    );

    // 5. complete_task sets status to 'idle' and preserves role + explicit harness
    const completeRes = await client.callTool({
      name: 'complete_task',
      arguments: {
        card_id: 'c_ident_1',
        agent_id: 'core-engineer',
        session_id: 'sess_eng_1',
        lease_token: claim.lease_token,
        receipt: {
          branch: 'feat/t043-harness-ident-dynamic-agents',
          commit_shas: ['abcdef1234567890'],
          test_command: 'npm run test:run',
          test_exit_code: 0,
        },
      },
    });
    expect(completeRes.isError).not.toBe(true);

    expect(await store.getAgent('core-engineer')).toMatchObject({
      id: 'core-engineer',
      role: 'subagent',
      harness: 'claude', // omitted on complete_task -> server auto-detected 'claude'
      status: 'idle',
      current_card_id: null,
    });
  });

  it('auto-syncs managed instruction blocks on MCP initialized while preserving custom user instructions', async () => {
    const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-mcp-sync-'));
    const store = new SqliteStore(':memory:', {
      dag_engine: new DefaultDagEngine(),
    });

    cleanupFns.push(async () => {
      await store.close();
      await fs.rm(repoDir, { recursive: true, force: true });
    });

    const userHeader = '# Local Repo Guide\n\nCustom user instructions must survive.\n\n';
    const userFooter = '\n\n## Local Appendices\nPreserved footer.\n';
    await fs.writeFile(
      path.join(repoDir, 'AGENTS.md'),
      `${userHeader}${BUREAUHAUS_BLOCK_BEGIN}\noutdated\n${BUREAUHAUS_BLOCK_END}${userFooter}`,
      'utf8',
    );
    await fs.writeFile(
      path.join(repoDir, 'GEMINI.md'),
      '# Custom Gemini Preamble\nKeep me intact.\n',
      'utf8',
    );

    const proposed = await store.proposeDecision(
      {
        title: 'Use cheap tier by default',
        rationale: 'Keep routine engineering on flash models',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'default_model_tier',
        rule_value: 'cheap',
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

    const server = createBureauhausMcpServer(store, {
      autoSyncInstructions: true,
      repoPath: repoDir,
    });
    const client = new Client({
      name: 'gemini-cli',
      version: '0.9.0',
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    cleanupFns.push(async () => {
      await Promise.allSettled([client.close(), server.close()]);
    });

    // Wait briefly for the async oninitialized fire-and-forget sync to complete
    await vi.waitFor(async () => {
      const agentsContent = await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8');
      expect(agentsContent).toContain('Active Harness:** `gemini`');
    });

    const agentsContent = await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8');
    expect(agentsContent.startsWith(userHeader)).toBe(true);
    expect(agentsContent.endsWith(userFooter)).toBe(true);
    expect(agentsContent).toContain('default_model_tier');
    expect(agentsContent).not.toContain('outdated');
    expect(Buffer.byteLength(agentsContent, 'utf8')).toBeLessThanOrEqual(
      DEFAULT_CODEX_BUDGET_BYTES,
    );

    const claudeContent = await fs.readFile(path.join(repoDir, 'CLAUDE.md'), 'utf8');
    expect(claudeContent).toContain('Active Harness:** `gemini`');
    expect(claudeContent).toContain('default_model_tier');

    const geminiContent = await fs.readFile(path.join(repoDir, 'GEMINI.md'), 'utf8');
    expect(geminiContent.startsWith('# Custom Gemini Preamble\nKeep me intact.\n')).toBe(
      true,
    );
    expect(geminiContent).toContain('Active Harness:** `gemini`');

    // Direct syncHarnessInstructionFiles call with same inputs is idempotent
    const activeDecisions = await store.listDecisions({ status: 'active' });
    const repeat = syncHarnessInstructionFiles(repoDir, activeDecisions, {
      harness: 'gemini',
    });
    expect(repeat.updatedFiles).toEqual([]);
  });

  it('auto-syncs instruction files for a workspace bound dynamically via roots/list', async () => {
    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-mcp-roots-sync-'));
    const repoDir = path.join(rootDir, 'bound-repo');
    const registryPath = path.join(rootDir, 'projects.json');
    await fs.mkdir(repoDir, { recursive: true });

    const { project } = await registerProject(
      { repoPath: repoDir, name: 'Bound Repo' },
      registryPath,
    );
    await fs.mkdir(path.dirname(project.db_path), { recursive: true });
    const seedStore = new SqliteStore(project.db_path, {
      dag_engine: new DefaultDagEngine(),
    });
    const proposed = await seedStore.proposeDecision(
      {
        title: 'Enforce roots sync rule',
        rationale: 'Verify dynamic workspace instruction sync',
        scope: 'global',
        rule_kind: 'require',
        rule_key: 'roots_sync_rule',
        rule_value: 'enabled',
      },
      OPERATOR_ACTOR,
    );
    await seedStore.updateDecision(
      {
        id: proposed.decision.id,
        expected_version: proposed.decision.version,
        status: 'active',
        approved_by: OPERATOR_ACTOR.actor_id,
        approved_at: new Date().toISOString(),
      },
      OPERATOR_ACTOR,
    );
    await seedStore.close();

    const server = createBureauhausMcpServer(undefined, {
      projectsRegistryPath: registryPath,
      workspaceRouting: true,
      autoSyncInstructions: true,
    });
    const client = new Client(
      { name: 'antigravity-ide', version: '2.0' },
      { capabilities: { roots: {} } },
    );
    client.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: [{ uri: `file://${repoDir}` }],
    }));

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    cleanupFns.push(async () => {
      await Promise.allSettled([client.close(), server.close()]);
      await fs.rm(rootDir, { recursive: true, force: true });
    });

    await vi.waitFor(async () => {
      const content = await fs.readFile(path.join(repoDir, 'AGENTS.md'), 'utf8');
      expect(content).toContain('Active Harness:** `antigravity`');
      expect(content).toContain('roots_sync_rule');
    });
  });
});
