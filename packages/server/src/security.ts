import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  errors,
  readBatesEnv,
  resolveDefaultBatesStateDir,
  resolveLegacyBureauhausStateDir,
  warnLegacyMigrationOnce,
} from '@bates/core';

export const DEFAULT_BIND_HOST = '127.0.0.1' as const;
export const SESSION_COOKIE_NAME = 'bates_session' as const;

const SESSION_HMAC_PURPOSE = 'bates-session-v1';

const LOOPBACK_BIND_HOSTS: ReadonlySet<string> = new Set([
  '127.0.0.1',
  'localhost',
  '::1',
  '[::1]',
]);

const LOOPBACK_PARSED_HOSTS: ReadonlySet<string> = new Set([
  '127.0.0.1',
  'localhost',
  '[::1]',
]);

const MUTATING_METHODS: ReadonlySet<string> = new Set([
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);

const RFC1123_HOSTNAME_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const LOOPBACK_ORIGIN_PATTERN =
  /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i;
const HTTP_ORIGIN_PATTERN = /^(https?):\/\/([^/?#]+)$/i;
const BEARER_HEADER_PATTERN = /^Bearer\s+(\S+)$/i;

export interface ParsedHostHeader {
  hostname: string;
  port: number | null;
}

export interface NormalizedHttpOrigin {
  origin: string;
  protocol: 'http:' | 'https:';
  hostname: string;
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

function isValidHostnameOrIp(rawName: string): boolean {
  if (rawName.length === 0 || rawName.length > 253) {
    return false;
  }
  if (/^\d+(?:\.\d+)*$/.test(rawName)) {
    return net.isIPv4(rawName);
  }
  return RFC1123_HOSTNAME_PATTERN.test(rawName);
}

function parseHostAndPort(rawHost: string): ParsedHostHeader | null {
  if (
    rawHost.length === 0 ||
    rawHost !== rawHost.trim() ||
    /[\s/\\@?#]/.test(rawHost)
  ) {
    return null;
  }

  if (rawHost.startsWith('[')) {
    const closeIdx = rawHost.indexOf(']');
    if (closeIdx <= 1) {
      return null;
    }
    const inner = rawHost.slice(1, closeIdx);
    if (!net.isIPv6(inner)) {
      return null;
    }
    const rest = rawHost.slice(closeIdx + 1);
    let port: number | null = null;
    if (rest.length > 0) {
      if (!rest.startsWith(':')) {
        return null;
      }
      port = parseValidPort(rest.slice(1));
      if (port === null) {
        return null;
      }
    }
    return { hostname: `[${inner.toLowerCase()}]`, port };
  }

  const colonIdx = rawHost.indexOf(':');
  if (colonIdx !== rawHost.lastIndexOf(':')) {
    return null;
  }

  const rawName = (colonIdx === -1 ? rawHost : rawHost.slice(0, colonIdx)).toLowerCase();
  let port: number | null = null;
  if (colonIdx !== -1) {
    port = parseValidPort(rawHost.slice(colonIdx + 1));
    if (port === null) {
      return null;
    }
  }

  if (!isValidHostnameOrIp(rawName)) {
    return null;
  }

  return { hostname: rawName, port };
}

function isLoopbackParsedHost(hostname: string): boolean {
  return LOOPBACK_PARSED_HOSTS.has(hostname.toLowerCase());
}

/**
 * Returns true if the hostname is an RFC1918 private IPv4 address, a Tailscale
 * CGNAT IPv4 address (`100.64.0.0/10`), or a `.local` / `.lan` / `.home.arpa` hostname.
 */
export function isLanOrPrivateHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (normalized.length === 0) {
    return false;
  }

  if (net.isIPv4(normalized)) {
    const octets = normalized.split('.').map(Number);
    const a = octets[0] ?? -1;
    const b = octets[1] ?? -1;
    if (a === 10) {
      return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return true;
    }
    return false;
  }

  if (
    normalized.length <= 253 &&
    RFC1123_HOSTNAME_PATTERN.test(normalized) &&
    !/^\d+(?:\.\d+)*$/.test(normalized)
  ) {
    return (
      normalized.endsWith('.local') ||
      normalized.endsWith('.lan') ||
      normalized.endsWith('.home.arpa')
    );
  }

  return false;
}

function matchesAllowedHosts(
  hostname: string,
  allowedHosts: ReadonlyArray<string>,
): boolean {
  const lowerHost = hostname.toLowerCase();
  for (const rawPattern of allowedHosts) {
    const pattern = rawPattern.trim().toLowerCase();
    if (pattern.length === 0) {
      continue;
    }
    if (pattern === 'lan') {
      if (isLanOrPrivateHostname(lowerHost)) {
        return true;
      }
      continue;
    }
    if (pattern.startsWith('*.')) {
      const colonIdx = pattern.indexOf(':');
      let domainPart = pattern;
      if (colonIdx !== -1) {
        if (colonIdx !== pattern.lastIndexOf(':')) {
          continue;
        }
        if (parseValidPort(pattern.slice(colonIdx + 1)) === null) {
          continue;
        }
        domainPart = pattern.slice(0, colonIdx);
      }
      const suffixDomain = domainPart.slice(2);
      if (
        suffixDomain.length === 0 ||
        suffixDomain.length > 251 ||
        /^\d+(?:\.\d+)*$/.test(suffixDomain) ||
        !RFC1123_HOSTNAME_PATTERN.test(suffixDomain)
      ) {
        continue;
      }
      if (
        !lowerHost.startsWith('[') &&
        !net.isIP(lowerHost) &&
        RFC1123_HOSTNAME_PATTERN.test(lowerHost) &&
        lowerHost.endsWith(`.${suffixDomain}`) &&
        lowerHost.length > suffixDomain.length + 1
      ) {
        return true;
      }
      continue;
    }

    const parsedPattern = parseHostAndPort(pattern);
    if (parsedPattern !== null && parsedPattern.hostname === lowerHost) {
      return true;
    }
  }
  return false;
}

/**
 * Strict DNS-rebinding guard for the HTTP `Host` header.
 * Allows loopback (`localhost`, `127.0.0.1`, `[::1]`) by default, plus any
 * explicit patterns in `allowedHosts` (`hostname`, `*.domain.tld`, or `'lan'`).
 */
export function validateHostHeader(
  hostHeader: string | undefined,
  allowedPorts?: ReadonlySet<number> | ReadonlyArray<number>,
  allowedHosts?: ReadonlyArray<string>,
): ParsedHostHeader {
  if (hostHeader === undefined || hostHeader.length === 0 || hostHeader !== hostHeader.trim()) {
    throw errors.forbiddenOrigin('Missing or malformed Host header', {
      host: hostHeader ?? null,
    });
  }

  const parsed = parseHostAndPort(hostHeader);
  if (parsed === null) {
    throw errors.forbiddenOrigin(`Forbidden Host header "${hostHeader}"`, {
      host: hostHeader,
    });
  }

  if (allowedPorts !== undefined) {
    const portSet = allowedPorts instanceof Set ? allowedPorts : new Set(allowedPorts);
    if (portSet.size > 0 && parsed.port !== null && !portSet.has(parsed.port)) {
      throw errors.forbiddenOrigin(
        `Host header port ${String(parsed.port)} is not in allowed ports`,
        { host: hostHeader, port: parsed.port },
      );
    }
  }

  if (isLoopbackParsedHost(parsed.hostname)) {
    return parsed;
  }

  if (
    allowedHosts !== undefined &&
    allowedHosts.length > 0 &&
    matchesAllowedHosts(parsed.hostname, allowedHosts)
  ) {
    return parsed;
  }

  throw errors.forbiddenOrigin(`Forbidden Host header "${hostHeader}"`, {
    host: hostHeader,
  });
}

/**
 * Parses and normalizes an exact loopback HTTP origin, or returns null if invalid.
 */
export function normalizeLoopbackOrigin(origin: string): string | null {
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
 * Parses and normalizes an `http://` or `https://` origin, or returns null if invalid.
 */
export function normalizeHttpOrigin(origin: string): NormalizedHttpOrigin | null {
  if (origin.length === 0 || origin !== origin.trim()) {
    return null;
  }
  const match = HTTP_ORIGIN_PATTERN.exec(origin);
  if (!match || !match[1] || !match[2]) {
    return null;
  }
  const protocol: 'http:' | 'https:' =
    match[1].toLowerCase() === 'https' ? 'https:' : 'http:';
  const parsedHost = parseHostAndPort(match[2]);
  if (parsedHost === null) {
    return null;
  }
  const normalizedOrigin =
    parsedHost.port !== null
      ? `${protocol}//${parsedHost.hostname}:${String(parsedHost.port)}`
      : `${protocol}//${parsedHost.hostname}`;
  return {
    origin: normalizedOrigin,
    protocol,
    hostname: parsedHost.hostname,
    port: parsedHost.port,
  };
}

function matchesSameRequestHost(
  parsedOrigin: NormalizedHttpOrigin,
  parsedReqHost: ParsedHostHeader,
): boolean {
  if (parsedOrigin.hostname !== parsedReqHost.hostname) {
    return false;
  }
  if (parsedOrigin.port === parsedReqHost.port) {
    return true;
  }
  const defaultPort = parsedOrigin.protocol === 'https:' ? 443 : 80;
  if (parsedOrigin.port === null && parsedReqHost.port === defaultPort) {
    return true;
  }
  if (parsedReqHost.port === null && parsedOrigin.port === defaultPort) {
    return true;
  }
  return false;
}

/**
 * Strict CSRF / DNS-rebinding guard for the HTTP `Origin` header.
 * Preserves strict `http://` loopback validation when neither `allowedOrigins`
 * nor `allowedHosts` is configured; when configured, also permits `https://`
 * loopback origins, explicitly listed `allowedOrigins`, `'lan'`, `'same-host'`,
 * and origins whose hostname matches `allowedHosts`.
 */
export function validateOriginHeader(
  originHeader: string | undefined,
  method: string,
  allowedOrigins?: ReadonlySet<string> | ReadonlyArray<string>,
  allowedHosts?: ReadonlyArray<string>,
  requestHostHeader?: string,
): void {
  if (originHeader === undefined) {
    return;
  }

  if (allowedOrigins === undefined && allowedHosts === undefined) {
    const normalized = normalizeLoopbackOrigin(originHeader);
    if (normalized === null) {
      throw errors.forbiddenOrigin(`Forbidden Origin header "${originHeader}"`, {
        origin: originHeader,
        method,
      });
    }
    return;
  }

  const parsedOrigin = normalizeHttpOrigin(originHeader);
  if (parsedOrigin === null) {
    throw errors.forbiddenOrigin(`Forbidden Origin header "${originHeader}"`, {
      origin: originHeader,
      method,
    });
  }

  if (isLoopbackParsedHost(parsedOrigin.hostname)) {
    return;
  }

  if (allowedOrigins !== undefined) {
    for (const candidate of allowedOrigins) {
      const trimmed = candidate.trim();
      if (trimmed.length === 0) {
        continue;
      }
      const lower = trimmed.toLowerCase();
      if (lower === 'lan') {
        if (isLanOrPrivateHostname(parsedOrigin.hostname)) {
          return;
        }
        continue;
      }
      if (lower === 'same-host') {
        if (requestHostHeader !== undefined) {
          const parsedReqHost = parseHostAndPort(requestHostHeader);
          if (parsedReqHost !== null && matchesSameRequestHost(parsedOrigin, parsedReqHost)) {
            return;
          }
        }
        continue;
      }
      const normalizedCandidate = normalizeHttpOrigin(trimmed);
      if (normalizedCandidate !== null && normalizedCandidate.origin === parsedOrigin.origin) {
        return;
      }
    }
  }

  if (
    allowedHosts !== undefined &&
    allowedHosts.length > 0 &&
    matchesAllowedHosts(parsedOrigin.hostname, allowedHosts)
  ) {
    return;
  }

  throw errors.forbiddenOrigin(`Origin "${originHeader}" is not allowed`, {
    origin: originHeader,
    method,
  });
}

const AUTH_TOKEN_FILENAME = 'auth-token';
const HEX_TOKEN_PATTERN = /^[0-9a-f]+$/i;
const ALLOWED_LOCAL_FETCH_SITES: ReadonlySet<string> = new Set([
  'same-origin',
  'none',
]);

/**
 * Returns true if the socket remote address is strictly loopback
 * (`127.0.0.1`, `::1`, or `::ffff:127.0.0.1`).
 */
export function isLoopbackRemoteAddress(remoteAddress: string | undefined): boolean {
  if (remoteAddress === undefined) {
    return false;
  }
  const normalized = remoteAddress.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

/**
 * Resolves the global user-level auth token directory from an explicit override,
 * `BATES_AUTH_TOKEN_DIR` (with `BUREAUHAUS_AUTH_TOKEN_DIR` fallback), or `~/.bates`.
 */
export function resolveGlobalAuthTokenDir(overrideDir?: string): string {
  const explicit = overrideDir?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return path.resolve(explicit);
  }
  const envDir = readBatesEnv('BATES_AUTH_TOKEN_DIR', 'BUREAUHAUS_AUTH_TOKEN_DIR')?.trim();
  if (envDir !== undefined && envDir.length > 0) {
    return path.resolve(envDir);
  }
  return resolveDefaultBatesStateDir();
}

export interface LocalTokenRequestCheckInput {
  remoteAddress: string | undefined;
  hostHeader: string | undefined;
  originHeader: string | undefined;
  secFetchSiteHeader: string | string[] | undefined;
  boundPort: number | null;
}

/**
 * Fails closed unless the request originates from loopback and passes strict
 * same-origin (`Host`, `Origin`, `Sec-Fetch-Site`) checks.
 */
export function validateLocalTokenSameOrigin(
  input: LocalTokenRequestCheckInput,
): void {
  if (!isLoopbackRemoteAddress(input.remoteAddress)) {
    throw errors.forbiddenOrigin(
      'Local token endpoint is restricted to loopback connections',
      { remote_address: input.remoteAddress ?? null },
    );
  }

  const allowedPorts = input.boundPort !== null ? [input.boundPort] : undefined;
  const parsedHost = validateHostHeader(input.hostHeader, allowedPorts);

  if (input.secFetchSiteHeader !== undefined) {
    const rawSite = Array.isArray(input.secFetchSiteHeader)
      ? input.secFetchSiteHeader[0]
      : input.secFetchSiteHeader;
    const normalizedSite = rawSite?.trim().toLowerCase() ?? '';
    if (!ALLOWED_LOCAL_FETCH_SITES.has(normalizedSite)) {
      throw errors.forbiddenOrigin(
        `Cross-site Sec-Fetch-Site "${rawSite ?? ''}" blocked on local token endpoint`,
        { sec_fetch_site: rawSite ?? null },
      );
    }
  }

  if (input.originHeader !== undefined) {
    const normalizedOrigin = normalizeLoopbackOrigin(input.originHeader);
    if (normalizedOrigin === null) {
      throw errors.forbiddenOrigin(
        `Forbidden Origin header "${input.originHeader}" on local token endpoint`,
        { origin: input.originHeader },
      );
    }

    const expectedPort = input.boundPort ?? parsedHost.port;
    const allowedSameOrigins = new Set<string>();
    const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'] as const;
    if (expectedPort !== null) {
      for (const h of loopbackHosts) {
        allowedSameOrigins.add(`http://${h}:${String(expectedPort)}`);
        if (expectedPort === 80) {
          allowedSameOrigins.add(`http://${h}`);
        }
      }
    } else {
      for (const h of loopbackHosts) {
        allowedSameOrigins.add(`http://${h}`);
        allowedSameOrigins.add(`http://${h}:80`);
      }
    }

    if (!allowedSameOrigins.has(normalizedOrigin)) {
      throw errors.forbiddenOrigin(
        `Origin "${input.originHeader}" does not match server loopback origin`,
        { origin: input.originHeader, expected_port: expectedPort },
      );
    }
  }
}

/**
 * Generates a cryptographically random 32-byte hex bearer token.
 */
export function generateBearerToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

async function writeAuthTokenAtomic(stateDir: string): Promise<string> {
  await fs.mkdir(stateDir, { recursive: true });
  const tokenPath = path.join(stateDir, AUTH_TOKEN_FILENAME);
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

export interface LoadAuthTokenOptions {
  homeDir?: string | undefined;
  legacyFallbackDir?: string | undefined;
}

/**
 * Loads a persisted hex bearer token from `<stateDir>/auth-token` if present
 * and valid, falling back to legacy `~/.bureauhaus/auth-token` (with a one-time
 * guided migration warning) when `<stateDir>` is the default `~/.bates` directory
 * before atomically creating a new token with mode `0o600`.
 */
export async function loadOrCreateAuthToken(
  stateDir: string,
  options?: LoadAuthTokenOptions,
): Promise<string> {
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

  const defaultBatesDir = resolveDefaultBatesStateDir(options?.homeDir);
  const legacyDir =
    options?.legacyFallbackDir !== undefined
      ? path.resolve(options.legacyFallbackDir)
      : path.resolve(stateDir) === path.resolve(defaultBatesDir)
        ? resolveLegacyBureauhausStateDir(options?.homeDir)
        : undefined;

  if (legacyDir !== undefined) {
    const legacyTokenPath = path.join(legacyDir, AUTH_TOKEN_FILENAME);
    try {
      const legacyRaw = await fs.readFile(legacyTokenPath, 'utf8');
      const legacyTrimmed = legacyRaw.trim();
      if (legacyTrimmed.length > 0 && HEX_TOKEN_PATTERN.test(legacyTrimmed)) {
        warnLegacyMigrationOnce(
          `auth-token:${legacyTokenPath}`,
          `[bates] Found legacy auth token at "${legacyTokenPath}" while "${tokenPath}" does not exist. Using legacy token. Migrate with: mkdir -p "${stateDir}" && cp "${legacyTokenPath}" "${tokenPath}" && chmod 600 "${tokenPath}"`,
        );
        return legacyTrimmed;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'ENOENT') {
        throw error;
      }
    }
  }

  return writeAuthTokenAtomic(stateDir);
}

/**
 * Atomically rotates the persisted hex bearer token at `<stateDir>/auth-token`
 * with mode `0o600`.
 */
export async function rotateAuthToken(stateDir: string): Promise<string> {
  return writeAuthTokenAtomic(stateDir);
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Safely escapes and injects `<meta name="bates-token" content="...">` into
 * local SPA HTML right before `</head>` (or at the start if no `</head>`).
 */
export function injectLocalAuthBootstrapMeta(
  html: string,
  bearerToken: string,
): string {
  const metaTag = `<meta name="bates-token" content="${escapeHtmlAttribute(bearerToken)}">`;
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
 * Computes a deterministic HMAC-SHA256 session cookie value keyed by `bearerToken`,
 * automatically invalidating prior sessions whenever the bearer token rotates.
 */
export function createSessionCookieValue(bearerToken: string): string {
  return crypto
    .createHmac('sha256', bearerToken)
    .update(SESSION_HMAC_PURPOSE, 'utf8')
    .digest('hex');
}

/**
 * Parses an HTTP `Cookie` header and validates the `bates_session` cookie
 * against `expectedToken` using constant-time `crypto.timingSafeEqual`.
 */
export function verifySessionCookieHeader(
  cookieHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!expectedToken || expectedToken.length === 0) {
    return false;
  }
  if (cookieHeader === undefined || cookieHeader.trim().length === 0) {
    return false;
  }

  let providedValue: string | null = null;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) {
      continue;
    }
    const name = part.slice(0, eqIdx).trim();
    if (name === SESSION_COOKIE_NAME) {
      let rawVal = part.slice(eqIdx + 1).trim();
      if (rawVal.length >= 2 && rawVal.startsWith('"') && rawVal.endsWith('"')) {
        rawVal = rawVal.slice(1, -1);
      }
      providedValue = rawVal;
      break;
    }
  }

  if (providedValue === null || providedValue.length === 0) {
    return false;
  }

  const expectedValue = createSessionCookieValue(expectedToken);
  const providedDigest = sha256Digest(providedValue);
  const expectedDigest = sha256Digest(expectedValue);
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * Formats a `Set-Cookie` header value for the Bates read/SSE session cookie.
 */
export function formatSessionCookieHeader(
  value: string,
  options: {
    secure: boolean;
    maxAgeSeconds?: number | undefined;
    path?: string | undefined;
    sameSite?: 'Strict' | 'Lax' | undefined;
  },
): string {
  const cookiePath = options.path ?? '/api';
  const sameSite = options.sameSite ?? 'Strict';
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    `Path=${cookiePath}`,
    'HttpOnly',
    `SameSite=${sameSite}`,
  ];
  if (options.secure) {
    parts.push('Secure');
  }
  if (options.maxAgeSeconds !== undefined) {
    parts.push(`Max-Age=${String(Math.max(0, Math.floor(options.maxAgeSeconds)))}`);
  }
  return parts.join('; ');
}

/**
 * Returns true for mutating HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`).
 */
export function isMutatingMethod(method: string): boolean {
  return MUTATING_METHODS.has(method.toUpperCase());
}

/**
 * Determines whether a request requires authentication:
 * - Always exempts `OPTIONS`, `GET`/`HEAD /api/health`, and `GET /api/auth/local-token`.
 * - Always requires Bearer auth on `/mcp` and mutating `/api/*` routes.
 * - When `options?.requireAuthRead === true`, also requires auth on remaining `/api/*` reads.
 */
export function requiresBearerAuth(
  method: string,
  pathname: string,
  options?: { requireAuthRead?: boolean | undefined },
): boolean {
  const upperMethod = method.toUpperCase();
  if (upperMethod === 'OPTIONS') {
    return false;
  }
  if ((upperMethod === 'GET' || upperMethod === 'HEAD') && pathname === '/api/health') {
    return false;
  }
  if (upperMethod === 'GET' && (pathname === '/api/auth/local-token' || pathname === '/api/auth/qr')) {
    return false;
  }
  if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
    return true;
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    if (isMutatingMethod(upperMethod)) {
      return true;
    }
    if (options?.requireAuthRead === true) {
      return true;
    }
  }
  return false;
}
