import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { errors } from '@bureauhaus/core';

export const DEFAULT_BIND_HOST = '127.0.0.1' as const;

const LOOPBACK_BIND_HOSTS: ReadonlySet<string> = new Set([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
]);

const MUTATING_METHODS: ReadonlySet<string> = new Set([
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

const HOST_PATTERN = /^(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i;
const LOOPBACK_ORIGIN_PATTERN =
  /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i;
const BEARER_HEADER_PATTERN = /^Bearer\s+(\S+)$/i;

export interface ParsedHostHeader {
  hostname: 'localhost' | '127.0.0.1' | '[::1]';
  port: number | null;
}

/**
 * Returns true if the bind host refers strictly to a loopback interface.
 */
export function isLoopbackBindHost(host: string): boolean {
  return LOOPBACK_BIND_HOSTS.has(host.trim().toLowerCase());
}

/**
 * Validates that a bind host is loopback unless non-loopback is explicitly allowed.
 */
export function validateBindHost(
  host: string | undefined,
  allowNonLoopback = false,
): string {
  const normalized = (host ?? DEFAULT_BIND_HOST).trim();
  if (normalized.length === 0) {
    throw errors.forbiddenOrigin('Bind host must not be empty');
  }
  if (!allowNonLoopback && !isLoopbackBindHost(normalized)) {
    throw errors.forbiddenOrigin(
      `Refusing to bind to non-loopback host "${normalized}" unless allowNonLoopback is enabled`,
      { host: normalized },
    );
  }
  return normalized;
}

function parseValidPort(portStr: string): number | null {
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || String(port) !== portStr) {
    return null;
  }
  return port;
}

/**
 * Strict DNS-rebinding guard for the HTTP `Host` header.
 * Allows ONLY `localhost`, `127.0.0.1`, or `[::1]` (with optional `:port`).
 */
export function validateHostHeader(
  hostHeader: string | undefined,
  allowedPorts?: ReadonlySet<number> | ReadonlyArray<number>,
): ParsedHostHeader {
  if (hostHeader === undefined || hostHeader.length === 0 || hostHeader !== hostHeader.trim()) {
    throw errors.forbiddenOrigin('Missing or malformed Host header', {
      host: hostHeader ?? null,
    });
  }

  const match = HOST_PATTERN.exec(hostHeader);
  if (!match || !match[1]) {
    throw errors.forbiddenOrigin(`Forbidden Host header "${hostHeader}"`, {
      host: hostHeader,
    });
  }

  const rawHostname = match[1].toLowerCase() as 'localhost' | '127.0.0.1' | '[::1]';
  let port: number | null = null;

  if (match[2] !== undefined) {
    port = parseValidPort(match[2]);
    if (port === null) {
      throw errors.forbiddenOrigin(`Invalid port in Host header "${hostHeader}"`, {
        host: hostHeader,
      });
    }
  }

  if (allowedPorts !== undefined) {
    const portSet = allowedPorts instanceof Set ? allowedPorts : new Set(allowedPorts);
    if (portSet.size > 0 && port !== null && !portSet.has(port)) {
      throw errors.forbiddenOrigin(
        `Host header port ${String(port)} is not in allowed ports`,
        { host: hostHeader, port },
      );
    }
  }

  return { hostname: rawHostname, port };
}

/**
 * Parses and normalizes an exact loopback HTTP origin, or returns null if invalid.
 */
function normalizeLoopbackOrigin(origin: string): string | null {
  if (origin.length === 0 || origin !== origin.trim()) {
    return null;
  }
  const match = LOOPBACK_ORIGIN_PATTERN.exec(origin);
  if (!match || !match[1]) {
    return null;
  }
  const host = match[1].toLowerCase();
  if (match[2] !== undefined) {
    const port = parseValidPort(match[2]);
    if (port === null) {
      return null;
    }
    return `http://${host}:${String(port)}`;
  }
  return `http://${host}`;
}

/**
 * Strict CSRF / DNS-rebinding guard for the HTTP `Origin` header.
 * When `Origin` is present, requires an exact loopback origin
 * (`http://localhost:<port>`, `http://127.0.0.1:<port>`, or `http://[::1]:<port>`).
 */
export function validateOriginHeader(
  originHeader: string | undefined,
  method: string,
  allowedOrigins?: ReadonlySet<string> | ReadonlyArray<string>,
): void {
  if (originHeader === undefined) {
    return;
  }

  const normalized = normalizeLoopbackOrigin(originHeader);
  if (normalized === null) {
    throw errors.forbiddenOrigin(`Forbidden Origin header "${originHeader}"`, {
      origin: originHeader,
      method,
    });
  }

  if (allowedOrigins !== undefined) {
    const allowedSet = new Set<string>();
    for (const candidate of allowedOrigins) {
      const normalizedCandidate = normalizeLoopbackOrigin(candidate);
      if (normalizedCandidate !== null) {
        allowedSet.add(normalizedCandidate);
      }
    }
    if (!allowedSet.has(normalized)) {
      throw errors.forbiddenOrigin(`Origin "${originHeader}" is not in allowedOrigins`, {
        origin: originHeader,
        method,
      });
    }
  }
}

const AUTH_TOKEN_FILENAME = 'auth-token';
const HEX_TOKEN_PATTERN = /^[0-9a-f]+$/i;

/**
 * Generates a cryptographically random 32-byte hex bearer token.
 */
export function generateBearerToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Loads a persisted hex bearer token from `<stateDir>/auth-token` if present
 * and valid, or atomically creates one with mode `0o600`.
 */
export async function loadOrCreateAuthToken(stateDir: string): Promise<string> {
  const tokenPath = path.join(stateDir, AUTH_TOKEN_FILENAME);
  try {
    const raw = await fs.readFile(tokenPath, 'utf8');
    const trimmed = raw.trim();
    if (trimmed.length > 0 && HEX_TOKEN_PATTERN.test(trimmed)) {
      return trimmed;
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      throw error;
    }
  }

  await fs.mkdir(stateDir, { recursive: true });
  const token = generateBearerToken();
  const tmpPath = path.join(
    stateDir,
    `.${AUTH_TOKEN_FILENAME}.${String(process.pid)}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    await fs.writeFile(tmpPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
    await fs.chmod(tmpPath, 0o600);
    await fs.rename(tmpPath, tokenPath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return token;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Safely escapes and injects `<meta name="bureauhaus-token" content="...">` into
 * local SPA HTML right before `</head>` (or at the start if no `</head>`).
 */
export function injectLocalAuthBootstrapMeta(
  html: string,
  bearerToken: string,
): string {
  const metaTag = `<meta name="bureauhaus-token" content="${escapeHtmlAttribute(bearerToken)}">`;
  const headCloseMatch = /<\/head>/i.exec(html);
  if (headCloseMatch && headCloseMatch.index !== undefined) {
    const idx = headCloseMatch.index;
    return `${html.slice(0, idx)}${metaTag}${html.slice(idx)}`;
  }
  return `${metaTag}${html}`;
}

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time Bearer token verification using `crypto.timingSafeEqual` on SHA-256 digests.
 */
export function validateBearerToken(
  authHeader: string | undefined,
  expectedToken: string,
): void {
  if (!expectedToken || expectedToken.length === 0) {
    throw errors.unauthorized('Bearer authentication is not configured');
  }
  if (authHeader === undefined || authHeader.trim().length === 0) {
    throw errors.unauthorized('Missing Authorization header');
  }

  const match = BEARER_HEADER_PATTERN.exec(authHeader.trim());
  if (!match || !match[1]) {
    throw errors.unauthorized('Invalid Authorization header format');
  }

  const providedDigest = sha256Digest(match[1]);
  const expectedDigest = sha256Digest(expectedToken);

  if (!crypto.timingSafeEqual(providedDigest, expectedDigest)) {
    throw errors.unauthorized('Invalid bearer token');
  }
}

/**
 * Returns true for mutating HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`).
 */
export function isMutatingMethod(method: string): boolean {
  return MUTATING_METHODS.has(method.toUpperCase());
}

/**
 * Determines whether a request requires Bearer token authentication:
 * required on `/mcp` (all non-OPTIONS methods) and all mutating `/api/*` routes.
 */
export function requiresBearerAuth(method: string, pathname: string): boolean {
  const upperMethod = method.toUpperCase();
  if (upperMethod === 'OPTIONS') {
    return false;
  }
  if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
    return true;
  }
  if ((pathname === '/api' || pathname.startsWith('/api/')) && isMutatingMethod(upperMethod)) {
    return true;
  }
  return false;
}
