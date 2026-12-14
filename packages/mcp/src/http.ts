import type { IncomingMessage, ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Store } from '@bureauhaus/core';
import {
  createBureauhausMcpServer,
  type BureauhausMcpServerOptions,
} from './server-factory.js';

const MAX_MCP_BODY_BYTES = 16 * 1024 * 1024;

export type StatelessHttpMcpHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  parsedBody?: unknown,
) => Promise<void>;

class HttpBodyReadError extends Error {
  readonly statusCode: number;
  readonly rpcCode: number;

  constructor(statusCode: number, rpcCode: number, message: string) {
    super(message);
    this.name = 'HttpBodyReadError';
    this.statusCode = statusCode;
    this.rpcCode = rpcCode;
  }
}

function isJsonContentType(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) {
    return false;
  }
  const mediaType = raw.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json' || mediaType.endsWith('+json');
}

function sendJsonRpcError(
  res: ServerResponse,
  statusCode: number,
  code: number,
  message: string,
): void {
  if (res.headersSent || res.writableEnded) {
    if (!res.writableEnded) {
      res.end();
    }
    return;
  }
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    error: { code, message },
    id: null,
  });
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(payload, 'utf8')));
  res.end(payload);
}

async function readJsonRequestBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_MCP_BODY_BYTES) {
      throw new HttpBodyReadError(
        413,
        -32000,
        `Request body exceeds ${String(MAX_MCP_BODY_BYTES)} bytes`,
      );
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw.length === 0) {
    throw new HttpBodyReadError(400, -32700, 'Parse error: Empty JSON body');
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new HttpBodyReadError(400, -32700, 'Parse error: Invalid JSON');
  }
}

/**
 * Creates a stateless 2026-07-28 Streamable HTTP MCP handler compatible with
 * `createBureauhausServer`'s `mcpHandler` hook.
 */
export function createStatelessHttpMcpHandler(
  store: Store | undefined,
  options?: BureauhausMcpServerOptions,
): StatelessHttpMcpHandler {
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    parsedBody?: unknown,
  ): Promise<void> => {
    const server = createBureauhausMcpServer(store, options);
    const transport = new StreamableHTTPServerTransport({});

    let cleanedUp = false;
    const cleanup = (): void => {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;
      void Promise.allSettled([transport.close(), server.close()]);
    };

    res.on('close', cleanup);

    try {
      let body = parsedBody;
      if (
        body === undefined &&
        (req.method ?? 'GET').toUpperCase() === 'POST' &&
        isJsonContentType(req.headers['content-type'])
      ) {
        body = await readJsonRequestBody(req);
      }

      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      cleanup();
      if (error instanceof HttpBodyReadError) {
        sendJsonRpcError(res, error.statusCode, error.rpcCode, error.message);
        return;
      }
      sendJsonRpcError(res, 500, -32603, 'Internal server error');
    }
  };
}
