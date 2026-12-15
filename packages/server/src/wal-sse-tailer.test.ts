import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DefaultDagEngine,
  GitReceiptVerifier,
  SqliteStore,
  type ActorContext,
  type EventRecord,
} from '@bureauhaus/core';
import { ProjectStoreManager } from './project-manager.js';
import { createBureauhausServer, type BureauhausServer } from './server.js';
import { SseHub } from './sse.js';

interface ParsedSseFrame {
  id: string | null;
  event: string | null;
  data: string | null;
}

function parseSseFrames(raw: string): ParsedSseFrame[] {
  const frames: ParsedSseFrame[] = [];
  const blocks = raw.split('\n\n');
  for (let i = 0; i < blocks.length - 1; i += 1) {
    const block = blocks[i];
    if (!block || block.trim().length === 0) {
      continue;
    }
    const lines = block.split('\n');
    let id: string | null = null;
    let event: string | null = null;
    const dataLines: string[] = [];
    for (const line of lines) {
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
    if (event !== null || dataLines.length > 0) {
      frames.push({
        id,
        event,
        data: dataLines.length > 0 ? dataLines.join('\n') : null,
      });
    }
  }
  return frames;
}

function createStreamingSseMock(): {
  req: IncomingMessage;
  res: ServerResponse;
  chunks: string[];
  getBuffer: () => string;
  waitForFrames: (minCount: number, timeoutMs: number) => Promise<ParsedSseFrame[]>;
} {
  const req = new EventEmitter() as IncomingMessage;
  req.headers = {};

  const chunks: string[] = [];
  const waiters: Array<() => void> = [];
  const res = new EventEmitter() as unknown as ServerResponse;
  Object.assign(res, {
    statusCode: 0,
    writableEnded: false,
    destroyed: false,
    setHeader() {
      return res;
    },
    flushHeaders() {
      return;
    },
    write(chunk: string | Buffer) {
      chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      for (const notify of waiters.splice(0)) {
        notify();
      }
      return true;
    },
    end() {
      (res as unknown as { writableEnded: boolean }).writableEnded = true;
      for (const notify of waiters.splice(0)) {
        notify();
      }
      return res;
    },
  });

  const getBuffer = () => chunks.join('');

  const waitForFrames = async (
    minCount: number,
    timeoutMs: number,
  ): Promise<ParsedSseFrame[]> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const frames = parseSseFrames(getBuffer()).filter((f) => f.event !== 'hello');
      if (frames.length >= minCount) {
        return frames;
      }
      const remaining = Math.max(5, deadline - Date.now());
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(onChunk);
          if (idx >= 0) {
            waiters.splice(idx, 1);
          }
          resolve();
        }, remaining);
        const onChunk = () => {
          clearTimeout(timer);
          resolve();
        };
        waiters.push(onChunk);
      });
    }
    return parseSseFrames(getBuffer()).filter((f) => f.event !== 'hello');
  };

  return { req, res, chunks, getBuffer, waitForFrames };
}

function createInProcessSseRequest(
  httpServer: BureauhausServer['server'],
  urlPath = '/api/events',
): {
  req: IncomingMessage;
  res: ServerResponse;
  getBuffer: () => string;
  close: () => void;
} {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = 'GET';
  req.url = urlPath;
  req.headers = { host: '127.0.0.1' };
  req.push(null);

  const res = new ServerResponse(req);
  const chunks: string[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (chunk !== undefined && chunk !== null) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
    }
    return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof res.write;

  res.end = ((chunk?: unknown, ...rest: unknown[]) => {
    if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
      chunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
    }
    return (origEnd as (...a: unknown[]) => ServerResponse)(chunk, ...rest);
  }) as typeof res.end;

  httpServer.emit('request', req, res);

  return {
    req,
    res,
    getBuffer: () => chunks.join(''),
    close: () => {
      req.emit('close');
      res.emit('close');
    },
  };
}

async function dispatchInProcessHttp(
  httpServer: BureauhausServer['server'],
  method: string,
  urlPath: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = urlPath;
  req.headers = {
    host: '127.0.0.1',
    ...headers,
  };
  if (body !== undefined) {
    req.push(JSON.stringify(body));
  }
  req.push(null);

  const res = new ServerResponse(req);
  const chunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  return new Promise((resolve) => {
    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof res.write;

    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const result = (origEnd as (...a: unknown[]) => ServerResponse)(chunk, ...rest);
      const raw = Buffer.concat(chunks).toString('utf8');
      resolve({
        status: res.statusCode,
        json: raw.length > 0 ? (JSON.parse(raw) as unknown) : null,
      });
      return result;
    }) as typeof res.end;

    httpServer.emit('request', req, res);
  });
}

describe('@bureauhaus/server cross-process SQLite WAL -> SSE tailer', () => {
  const tempDirs: string[] = [];
  const servers: BureauhausServer[] = [];
  const stores: SqliteStore[] = [];
  const managers: ProjectStoreManager[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) {
        await srv.stop();
      }
    }
    while (managers.length > 0) {
      const mgr = managers.pop();
      if (mgr) {
        await mgr.close();
      }
    }
    while (stores.length > 0) {
      const store = stores.pop();
      if (store) {
        await store.close();
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('streams createCard, claimCard, and commentOnCard from an independent SqliteStore process via SSE within < 1000ms without HTTP mutations', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-wal-sse-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'bureauhaus.db');
    const artifactsDir = path.join(dir, 'artifacts');

    const store1 = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    stores.push(store1);

    const manager = new ProjectStoreManager({
      store: store1,
      artifactsDir,
      maxArtifactBytes: 1024 * 1024,
      keepaliveIntervalMs: 0,
      walPollIntervalMs: 50,
      defaultActor: { actor_type: 'user', actor_id: 'operator' },
    });
    managers.push(manager);

    const ctx = manager.getDefaultContext();
    const sseConn = createStreamingSseMock();
    await ctx.sseHub.handleConnection(sseConn.req, sseConn.res);
    expect(sseConn.getBuffer()).toContain(': connected\n\n');
    expect(ctx.sseHub.getClientCount()).toBe(1);

    // Open a second independent SqliteStore on the exact same DB file (simulating stdio MCP)
    const store2 = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    stores.push(store2);

    const mcpActor: ActorContext = {
      actor_type: 'agent',
      actor_id: 'stdio-mcp-agent',
      session_id: 'sess_wal_1',
    };

    const startedAt = Date.now();
    await store2.createCard(
      {
        id: 't_wal_1',
        title: 'External stdio MCP card',
        column: 'ready',
      },
      mcpActor,
    );
    await store2.claimCard(
      {
        card_id: 't_wal_1',
        agent_id: 'stdio-mcp-agent',
        session_id: 'sess_wal_1',
      },
      mcpActor,
    );
    await store2.commentOnCard(
      {
        card_id: 't_wal_1',
        body: 'Cross-process WAL comment',
        kind: 'note',
      },
      mcpActor,
    );

    const frames = await sseConn.waitForFrames(4, 1000);
    const elapsedMs = Date.now() - startedAt;
    const receivedEvents = frames
      .filter((f) => f.data !== null)
      .map((f) => JSON.parse(f.data!) as EventRecord);

    expect(elapsedMs).toBeLessThan(1000);
    expect(receivedEvents.map((e) => e.event_type)).toEqual([
      'card.created',
      'card.claimed',
      'card.progress',
      'card.commented',
    ]);
    expect(receivedEvents.map((e) => e.entity_id)).toEqual([
      't_wal_1',
      't_wal_1',
      't_wal_1',
      't_wal_1',
    ]);
    expect(receivedEvents[0]!.seq).toBeLessThan(receivedEvents[1]!.seq);
    expect(receivedEvents[1]!.seq).toBeLessThan(receivedEvents[2]!.seq);
    expect(receivedEvents[2]!.seq).toBeLessThan(receivedEvents[3]!.seq);

    sseConn.req.emit('close');
    expect(ctx.sseHub.getClientCount()).toBe(0);
  });

  it('prevents duplicate SSE broadcasts when server routes broadcast directly and WAL tailer runs', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-wal-dedupe-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'bureauhaus.db');
    const artifactsDir = path.join(dir, 'artifacts');

    const store1 = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    stores.push(store1);

    const srv = createBureauhausServer({
      store: store1,
      artifactsDir,
      host: '127.0.0.1',
      port: 0,
      keepaliveIntervalMs: 0,
      walPollIntervalMs: 40,
    });
    servers.push(srv);
    const token = srv.getToken();

    const sseStream = createInProcessSseRequest(srv.server);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sseStream.getBuffer()).toContain(': connected\n\n');

    const createRes = await dispatchInProcessHttp(
      srv.server,
      'POST',
      '/api/cards',
      {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      {
        id: 't_dedupe_1',
        title: 'Direct HTTP broadcast card',
      },
    );
    expect(createRes.status).toBe(201);

    // Allow multiple 40ms WAL poll ticks to run
    await new Promise((resolve) => setTimeout(resolve, 200));

    const frames = parseSseFrames(sseStream.getBuffer()).filter(
      (f) => f.event !== 'hello',
    );
    expect(frames).toHaveLength(1);
    expect(frames[0]?.event).toBe('card.created');

    sseStream.close();
  });

  it('tracks SseHub.getClientCount() and disables background polling when walPollIntervalMs is 0', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-wal-zero-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'bureauhaus.db');
    const artifactsDir = path.join(dir, 'artifacts');

    const store1 = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    stores.push(store1);
    const listSpy = vi.spyOn(store1, 'listEventsSince');

    const manager = new ProjectStoreManager({
      store: store1,
      artifactsDir,
      maxArtifactBytes: 1024 * 1024,
      keepaliveIntervalMs: 0,
      walPollIntervalMs: 0,
      defaultActor: { actor_type: 'user', actor_id: 'operator' },
    });
    managers.push(manager);

    const ctx = manager.getDefaultContext();
    expect(ctx.sseHub).toBeInstanceOf(SseHub);
    expect(ctx.sseHub.getClientCount()).toBe(0);

    const conn = createStreamingSseMock();
    await ctx.sseHub.handleConnection(conn.req, conn.res);
    expect(ctx.sseHub.getClientCount()).toBe(1);

    const store2 = new SqliteStore(dbPath, {
      dag_engine: new DefaultDagEngine(),
      receipt_verifier: new GitReceiptVerifier(),
    });
    stores.push(store2);
    await store2.createCard(
      { id: 't_no_poll', title: 'No poll event' },
      { actor_type: 'agent', actor_id: 'stdio-agent' },
    );

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(listSpy).not.toHaveBeenCalled();
    expect(conn.chunks).toEqual([': connected\n\n']);

    conn.req.emit('close');
    expect(ctx.sseHub.getClientCount()).toBe(0);
  });
});
