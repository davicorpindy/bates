import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { Store } from '@bureauhaus/core';
import { SseHub, formatSseHelloEvent } from './sse.js';

function createMockReqRes(): {
  req: IncomingMessage;
  res: ServerResponse;
  chunks: string[];
  headers: Record<string, string>;
} {
  const req = new EventEmitter() as IncomingMessage;
  req.headers = {};

  const chunks: string[] = [];
  const headers: Record<string, string> = {};
  const res = new EventEmitter() as unknown as ServerResponse;
  Object.assign(res, {
    statusCode: 0,
    writableEnded: false,
    destroyed: false,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return res;
    },
    flushHeaders() {
      return;
    },
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
    end() {
      (res as unknown as { writableEnded: boolean }).writableEnded = true;
      return res;
    },
  });

  return { req, res, chunks, headers };
}

describe('@bureauhaus/server SseHub hello & server_version', () => {
  const dummyStore = {
    listEventsSince: async () => [],
  } as unknown as Store;

  it('omits hello frame when serverVersion is not set (backward compatible)', async () => {
    const hub = new SseHub({ store: dummyStore, keepaliveIntervalMs: 0 });
    const { req, res, chunks } = createMockReqRes();

    await hub.handleConnection(req, res);
    expect(chunks).toEqual([': connected\n\n']);

    req.emit('close');
    hub.close();
  });

  it('emits SSE hello frame with server_version when configured on SseHub or handleConnection', async () => {
    expect(formatSseHelloEvent('0.6.0')).toBe(
      'event: hello\ndata: {"server_version":"0.6.0"}\n\n',
    );

    const hub = new SseHub({
      store: dummyStore,
      keepaliveIntervalMs: 0,
      serverVersion: '0.6.0',
    });

    const conn1 = createMockReqRes();
    await hub.handleConnection(conn1.req, conn1.res);
    expect(conn1.chunks).toEqual([
      ': connected\n\n',
      'event: hello\ndata: {"server_version":"0.6.0"}\n\n',
    ]);
    conn1.req.emit('close');

    const conn2 = createMockReqRes();
    await hub.handleConnection(conn2.req, conn2.res, undefined, '0.7.0');
    expect(conn2.chunks).toEqual([
      ': connected\n\n',
      'event: hello\ndata: {"server_version":"0.7.0"}\n\n',
    ]);
    conn2.req.emit('close');

    hub.close();
  });

  it('includes ui_build_id in SSE hello frame when uiBuildId is configured', async () => {
    expect(formatSseHelloEvent('0.6.0', 'abc123def4567890')).toBe(
      'event: hello\ndata: {"server_version":"0.6.0","ui_build_id":"abc123def4567890"}\n\n',
    );
    expect(formatSseHelloEvent('0.6.0', '')).toBe(
      'event: hello\ndata: {"server_version":"0.6.0"}\n\n',
    );

    const hub = new SseHub({
      store: dummyStore,
      keepaliveIntervalMs: 0,
      serverVersion: '0.6.0',
      uiBuildId: 'deadbeef00112233',
    });

    const conn = createMockReqRes();
    await hub.handleConnection(conn.req, conn.res);
    expect(conn.chunks).toEqual([
      ': connected\n\n',
      'event: hello\ndata: {"server_version":"0.6.0","ui_build_id":"deadbeef00112233"}\n\n',
    ]);
    conn.req.emit('close');

    hub.close();
  });
});
