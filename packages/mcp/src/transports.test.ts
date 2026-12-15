import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  MCP_TOOL_NAMES,
  SqliteStore,
  type EventRecord,
} from '@bureauhaus/core';
import { createBureauhausServer, type BureauhausServer } from '@bureauhaus/server';
import {
  BUREAUHAUS_MCP_TOOL_NAMES,
  createStatelessHttpMcpHandler,
  startStdioMcpServer,
} from './index.js';

interface Cleanups {
  clients: Client[];
  servers: BureauhausServer[];
  stores: SqliteStore[];
  tempDirs: string[];
}

const cleanups: Cleanups = {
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
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

function createMemoryStore(): SqliteStore {
  const store = new SqliteStore(':memory:', {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
  });
  cleanups.stores.push(store);
  return store;
}

async function createTempArtifactsDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-mcp-http-'));
  cleanups.tempDirs.push(dir);
  return dir;
}

class MockServerResponse extends EventEmitter {
  statusCode = 200;
  headersSent = false;
  writableEnded = false;
  readonly headers = new Map<string, string>();
  readonly chunks: Buffer[] = [];

  setHeader(name: string, value: string): this {
    this.headers.set(name.toLowerCase(), value);
    return this;
  }

  writeHead(
    statusCode: number,
    headers?: Record<string, string | string[]>,
  ): this {
    this.statusCode = statusCode;
    if (headers) {
      for (const [key, value] of Object.entries(headers)) {
        this.headers.set(key.toLowerCase(), Array.isArray(value) ? value.join(', ') : value);
      }
    }
    this.headersSent = true;
    return this;
  }

  end(chunk?: string | Buffer): this {
    if (chunk !== undefined) {
      this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    this.headersSent = true;
    this.writableEnded = true;
    this.emit('close');
    return this;
  }

  bodyText(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }
}

describe('@bureauhaus/mcp transports', () => {
  it('exports startStdioMcpServer', () => {
    expect(typeof startStdioMcpServer).toBe('function');
  });

  it('serves stateless Streamable HTTP MCP over createBureauhausServer with Bearer auth', async () => {
    const store = createMemoryStore();
    const artifactsDir = await createTempArtifactsDir();
    const broadcastedEvents: EventRecord[] = [];

    let httpServer: BureauhausServer | undefined;
    const mcpHandler = createStatelessHttpMcpHandler(store, {
      onEvent: (event) => {
        broadcastedEvents.push(event);
        httpServer?.broadcastEvent(event);
      },
    });

    httpServer = createBureauhausServer({
      store,
      artifactsDir,
      host: '127.0.0.1',
      port: 0,
      bearerToken: 'test-mcp-bearer-token',
      mcpHandler,
    });
    cleanups.servers.push(httpServer);

    const address = await httpServer.start();
    const mcpUrl = new URL(`${address.url}/mcp`);

    // Unauthenticated POST /mcp must be rejected by server security layer
    const unauthRes = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(unauthRes.status).toBe(401);

    // Client 1: list tools and create a task
    const client1 = new Client({
      name: 'stateless-client-1',
      version: '0.1.0-dev',
    });
    cleanups.clients.push(client1);

    const transport1 = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: {
        headers: {
          Authorization: `Bearer ${httpServer.getToken()}`,
        },
      },
    });
    await client1.connect(transport1);

    const toolsList = await client1.listTools();
    expect(toolsList.tools).toHaveLength(16);
    expect(toolsList.tools.slice(0, 12).map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
    expect(toolsList.tools.map((t) => t.name)).toEqual([...BUREAUHAUS_MCP_TOOL_NAMES]);

    const createResult = await client1.callTool({
      name: 'create_task',
      arguments: {
        agent_id: 'agent_http_1',
        session_id: 'sess_http_1',
        id: 't_http_1',
        title: 'Verify stateless Streamable HTTP',
        column: 'ready',
        priority: 'P0',
      },
    });
    expect(createResult.isError).not.toBe(true);
    expect(broadcastedEvents.some((e) => e.entity_id === 't_http_1')).toBe(true);

    // Client 2: independent stateless client sees the same persisted board state
    const client2 = new Client({
      name: 'stateless-client-2',
      version: '0.1.0-dev',
    });
    cleanups.clients.push(client2);

    const transport2 = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: {
        headers: {
          Authorization: `Bearer ${httpServer.getToken()}`,
        },
      },
    });
    await client2.connect(transport2);

    const snapshotResult = await client2.callTool({
      name: 'board_snapshot',
      arguments: {},
    });
    expect(snapshotResult.isError).not.toBe(true);
    const snapshotText = (snapshotResult.content as Array<{ type: string; text: string }>)[0]?.text;
    expect(snapshotText).toBeDefined();
    const snapshot = JSON.parse(snapshotText!) as {
      counts: { ready: number };
      cards: Array<{ id: string }>;
    };
    expect(snapshot.counts.ready).toBe(1);
    expect(snapshot.cards.map((c) => c.id)).toContain('t_http_1');

    const resource = await client2.readResource({ uri: 'board://snapshot' });
    const resourceText = (resource.contents[0] as { text?: string } | undefined)?.text;
    expect(resourceText).toContain('t_http_1');
  });

  it('returns 400 JSON-RPC parse error on invalid JSON body and 500 JSON-RPC error on unexpected failure', async () => {
    const store = createMemoryStore();
    const handler = createStatelessHttpMcpHandler(store);

    // 1. Invalid JSON body
    const badReq = Readable.from(['{not-json']) as unknown as IncomingMessage;
    badReq.method = 'POST';
    badReq.url = '/mcp';
    badReq.headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    const badRes = new MockServerResponse();
    await handler(badReq, badRes as unknown as ServerResponse);

    expect(badRes.statusCode).toBe(400);
    expect(JSON.parse(badRes.bodyText())).toEqual({
      jsonrpc: '2.0',
      error: {
        code: -32700,
        message: 'Parse error: Invalid JSON',
      },
      id: null,
    });

    // 2. Unexpected failure before headers sent (broken request stream)
    const req500 = new Readable({
      read() {
        this.destroy(new Error('unexpected stream failure'));
      },
    }) as unknown as IncomingMessage;
    req500.method = 'POST';
    req500.url = '/mcp';
    req500.headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    const res500 = new MockServerResponse();
    await handler(req500, res500 as unknown as ServerResponse);

    expect(res500.statusCode).toBe(500);
    expect(JSON.parse(res500.bodyText())).toEqual({
      jsonrpc: '2.0',
      error: {
        code: -32603,
        message: 'Internal server error',
      },
      id: null,
    });
  });

  it('supports dynamic project registration, selection, and isolation over stateless HTTP MCP', async () => {
    const store = createMemoryStore();
    const rootDir = await createTempArtifactsDir();
    const artifactsDir = path.join(rootDir, 'artifacts');
    const registryPath = path.join(rootDir, 'projects.json');
    const repoAlpha = path.join(rootDir, 'http-alpha');
    const repoBeta = path.join(rootDir, 'http-beta');
    await fs.mkdir(artifactsDir, { recursive: true });
    await fs.mkdir(repoAlpha, { recursive: true });
    await fs.mkdir(repoBeta, { recursive: true });

    const mcpHandler = createStatelessHttpMcpHandler(undefined, {
      projectsRegistryPath: registryPath,
      workspaceRouting: true,
    });

    const httpServer = createBureauhausServer({
      store,
      artifactsDir,
      host: '127.0.0.1',
      port: 0,
      bearerToken: 'http-router-token',
      mcpHandler,
    });
    cleanups.servers.push(httpServer);

    const address = await httpServer.start();
    const mcpUrl = new URL(`${address.url}/mcp`);

    const client1 = new Client({ name: 'http-proj-1', version: '0.1.0-dev' });
    cleanups.clients.push(client1);
    await client1.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { Authorization: `Bearer ${httpServer.getToken()}` } },
      }),
    );

    await client1.callTool({
      name: 'register_project',
      arguments: { repo_path: repoAlpha, activate: true },
    });
    await client1.callTool({
      name: 'register_project',
      arguments: { repo_path: repoBeta, activate: false },
    });
    await client1.callTool({
      name: 'create_task',
      arguments: {
        project: 'http-beta',
        agent_id: 'http-agent',
        session_id: 'sess-http-beta',
        id: 't_http_beta',
        title: 'Beta over HTTP',
        column: 'ready',
      },
    });
    await client1.callTool({
      name: 'select_project',
      arguments: { project_id: 'http-beta' },
    });

    const client2 = new Client({ name: 'http-proj-2', version: '0.1.0-dev' });
    cleanups.clients.push(client2);
    await client2.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { Authorization: `Bearer ${httpServer.getToken()}` } },
      }),
    );

    const snap = JSON.parse(
      (
        (
          await client2.callTool({ name: 'board_snapshot', arguments: {} })
        ).content as Array<{ text: string }>
      )[0]!.text,
    ) as { cards: Array<{ id: string }>; _project?: { id: string } };
    expect(snap._project?.id).toBe('http-beta');
    expect(snap.cards.map((c) => c.id)).toEqual(['t_http_beta']);
  });
});
