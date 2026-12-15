import type { IncomingMessage, ServerResponse } from 'node:http';
import { errors, type EventRecord, type Store } from '@bureauhaus/core';

export const DEFAULT_SSE_KEEPALIVE_MS = 15_000;

export interface SseHubOptions {
  store: Store;
  keepaliveIntervalMs?: number | undefined;
  serverVersion?: string | undefined;
  uiBuildId?: string | undefined;
  onBroadcast?: ((event: EventRecord) => void) | undefined;
}

interface SseClient {
  id: number;
  res: ServerResponse;
  ready: boolean;
  lastSentSeq: number;
  pending: EventRecord[];
  pendingRawFrames: string[];
  closed: boolean;
}

/**
 * Formats an EventRecord into a standard SSE wire frame.
 */
export function formatSseEvent(event: EventRecord): string {
  return `id: ${String(event.seq)}\nevent: ${event.event_type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Formats a non-ledger notification SSE frame (without `id:` so it never
 * interferes with SQLite `Last-Event-ID` or WAL tailing sequence numbers).
 */
export function formatSseCustomEvent(eventType: string, payload: unknown): string {
  return `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/**
 * Formats the initial SSE `hello` frame advertising the running server version
 * and optional UI bundle build identifier.
 */
export function formatSseHelloEvent(
  serverVersion: string,
  uiBuildId?: string,
): string {
  return `event: hello\ndata: ${JSON.stringify({
    server_version: serverVersion,
    ...(uiBuildId ? { ui_build_id: uiBuildId } : {}),
  })}\n\n`;
}

function parseNonNegativeSeq(raw: string | string[] | undefined, source: string): number | null {
  if (raw === undefined) {
    return null;
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value.trim().length === 0) {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw errors.validation(`Invalid ${source} value "${trimmed}"`, {
      source,
      value: trimmed,
    });
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw errors.validation(`Invalid ${source} value "${trimmed}"`, {
      source,
      value: trimmed,
    });
  }
  return parsed;
}

/**
 * Manages connected `/api/events` SSE clients, `Last-Event-ID` / `since_seq`
 * replay, keepalive comments, and clean disconnect/shutdown handling.
 */
export class SseHub {
  private readonly store: Store;
  private readonly keepaliveIntervalMs: number;
  private readonly serverVersion: string | undefined;
  private readonly uiBuildId: string | undefined;
  private readonly onBroadcast: ((event: EventRecord) => void) | undefined;
  private readonly clients = new Set<SseClient>();
  private keepaliveTimer: NodeJS.Timeout | null = null;
  private nextClientId = 1;
  private lastBroadcastSeq = 0;
  private closed = false;

  constructor(options: SseHubOptions) {
    this.store = options.store;
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? DEFAULT_SSE_KEEPALIVE_MS;
    this.serverVersion = options.serverVersion;
    this.uiBuildId = options.uiBuildId;
    this.onBroadcast = options.onBroadcast;
  }

  get clientCount(): number {
    return this.clients.size;
  }

  getClientCount(): number {
    return this.clients.size;
  }

  getLastBroadcastSeq(): number {
    return this.lastBroadcastSeq;
  }

  private ensureKeepaliveTimer(): void {
    if (this.keepaliveTimer !== null || this.keepaliveIntervalMs <= 0 || this.closed) {
      return;
    }
    this.keepaliveTimer = setInterval(() => {
      this.sendKeepalive();
    }, this.keepaliveIntervalMs);
    this.keepaliveTimer.unref();
  }

  private stopKeepaliveTimerIfIdle(): void {
    if (this.clients.size === 0 && this.keepaliveTimer !== null) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private removeClient(client: SseClient): void {
    if (client.closed) {
      return;
    }
    client.closed = true;
    client.pending.length = 0;
    client.pendingRawFrames.length = 0;
    this.clients.delete(client);
    this.stopKeepaliveTimerIfIdle();
  }

  private writeFrame(client: SseClient, frame: string): boolean {
    if (client.closed || client.res.writableEnded || client.res.destroyed) {
      this.removeClient(client);
      return false;
    }
    try {
      client.res.write(frame);
      return true;
    } catch {
      this.removeClient(client);
      return false;
    }
  }

  sendKeepalive(): void {
    for (const client of this.clients) {
      this.writeFrame(client, ': keepalive\n\n');
    }
  }

  /**
   * Broadcasts an ephemeral control-plane SSE event (e.g. `projects.changed` or
   * `project.switched`) without advancing `lastBroadcastSeq` or `Last-Event-ID`.
   */
  broadcastCustomEvent(eventType: string, payload: unknown): void {
    if (this.closed || this.clients.size === 0) {
      return;
    }
    const frame = formatSseCustomEvent(eventType, payload);
    for (const client of this.clients) {
      if (client.closed) {
        continue;
      }
      if (!client.ready) {
        client.pendingRawFrames.push(frame);
        continue;
      }
      this.writeFrame(client, frame);
    }
  }

  broadcast(event: EventRecord): void {
    if (this.closed) {
      return;
    }
    if (event.seq <= this.lastBroadcastSeq) {
      return;
    }
    this.lastBroadcastSeq = event.seq;
    this.onBroadcast?.(event);
    const frame = formatSseEvent(event);
    for (const client of this.clients) {
      if (client.closed) {
        continue;
      }
      if (!client.ready) {
        client.pending.push(event);
        continue;
      }
      if (event.seq > client.lastSentSeq) {
        if (this.writeFrame(client, frame)) {
          client.lastSentSeq = event.seq;
        }
      }
    }
  }

  async handleConnection(
    req: IncomingMessage,
    res: ServerResponse,
    searchParams?: URLSearchParams,
    serverVersionOverride?: string,
  ): Promise<void> {
    if (this.closed) {
      res.statusCode = 503;
      res.end();
      return;
    }

    const lastEventIdSeq = parseNonNegativeSeq(
      req.headers['last-event-id'],
      'Last-Event-ID',
    );
    const querySinceSeq = parseNonNegativeSeq(
      searchParams?.get('since_seq') ?? undefined,
      'since_seq',
    );
    const replaySinceSeq = lastEventIdSeq ?? querySinceSeq;

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const client: SseClient = {
      id: this.nextClientId++,
      res,
      ready: false,
      lastSentSeq: replaySinceSeq ?? 0,
      pending: [],
      pendingRawFrames: [],
      closed: false,
    };

    this.clients.add(client);
    this.ensureKeepaliveTimer();

    const onDisconnect = () => {
      this.removeClient(client);
    };
    req.on('close', onDisconnect);
    res.on('close', onDisconnect);
    res.on('error', onDisconnect);

    if (!this.writeFrame(client, ': connected\n\n')) {
      return;
    }

    const effectiveVersion = serverVersionOverride ?? this.serverVersion;
    if (effectiveVersion !== undefined && effectiveVersion.length > 0) {
      if (
        !this.writeFrame(
          client,
          formatSseHelloEvent(effectiveVersion, this.uiBuildId),
        )
      ) {
        return;
      }
    }

    try {
      if (replaySinceSeq !== null) {
        const missed = await this.store.listEventsSince(replaySinceSeq);
        if (client.closed || this.closed) {
          return;
        }
        const sortedMissed = [...missed].sort((a, b) => a.seq - b.seq);
        for (const event of sortedMissed) {
          if (event.seq > client.lastSentSeq) {
            if (!this.writeFrame(client, formatSseEvent(event))) {
              return;
            }
            client.lastSentSeq = event.seq;
          }
        }
      }

      if (client.closed || this.closed) {
        return;
      }

      if (client.pending.length > 0) {
        const buffered = [...client.pending].sort((a, b) => a.seq - b.seq);
        client.pending.length = 0;
        for (const event of buffered) {
          if (event.seq > client.lastSentSeq) {
            if (!this.writeFrame(client, formatSseEvent(event))) {
              return;
            }
            client.lastSentSeq = event.seq;
          }
        }
      }

      if (client.pendingRawFrames.length > 0) {
        const bufferedFrames = client.pendingRawFrames.splice(0);
        for (const rawFrame of bufferedFrames) {
          if (!this.writeFrame(client, rawFrame)) {
            return;
          }
        }
      }

      client.ready = true;
    } catch (error) {
      this.removeClient(client);
      if (!res.writableEnded) {
        res.end();
      }
      throw error;
    }
  }

  close(): void {
    this.closed = true;
    if (this.keepaliveTimer !== null) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    for (const client of this.clients) {
      client.closed = true;
      client.pending.length = 0;
      client.pendingRawFrames.length = 0;
      if (!client.res.writableEnded && !client.res.destroyed) {
        client.res.end();
      }
    }
    this.clients.clear();
  }
}
