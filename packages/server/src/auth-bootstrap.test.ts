import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '@bates/core';
import {
  createBatesServer,
  injectLocalAuthBootstrapMeta,
  isLoopbackRemoteAddress,
  loadOrCreateAuthToken,
  resolveGlobalAuthTokenDir,
  rotateAuthToken,
  type BatesServer,
} from './index.js';

const tempDirs: string[] = [];
const servers: BatesServer[] = [];
const stores: SqliteStore[] = [];

async function makeTempDir(prefix = 'bates-auth-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function dispatchInProcessRequest(
  server: http.Server,
  options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
    remoteAddress?: string | undefined;
  },
): Promise<{
  statusCode: number;
  headers: http.OutgoingHttpHeaders;
  body: string;
}> {
  const socket = new PassThrough();
  const effectiveRemoteAddress =
    'remoteAddress' in options ? options.remoteAddress : '127.0.0.1';
  if (effectiveRemoteAddress !== undefined) {
    Object.defineProperty(socket, 'remoteAddress', {
      value: effectiveRemoteAddress,
      configurable: true,
    });
  }
  const req = new http.IncomingMessage(socket as unknown as import('node:net').Socket);
  req.method = options.method;
  req.url = options.url;
  req.headers = {
    host: '127.0.0.1:8767',
    ...options.headers,
  };

  const res = new http.ServerResponse(req);
  const chunks: Buffer[] = [];

  return await new Promise((resolve, reject) => {
    res.on('error', reject);
    res.write = ((chunk: string | Uint8Array): boolean => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return true;
    }) as typeof res.write;

    res.end = ((chunk?: string | Uint8Array | (() => void)): http.ServerResponse => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      resolve({
        statusCode: res.statusCode,
        headers: res.getHeaders(),
        body: Buffer.concat(chunks).toString('utf8'),
      });
      return res;
    }) as typeof res.end;

    server.emit('request', req, res);
    if (options.body !== undefined) {
      req.push(options.body);
    }
    req.push(null);
  });
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv) {
      await srv.stop();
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

describe('@bates/server auth-token bootstrap', () => {
  it('loadOrCreateAuthToken creates mode 0o600 auth-token and reuses it across calls', async () => {
    const stateDir = await makeTempDir();
    const tokenPath = path.join(stateDir, 'auth-token');

    const firstToken = await loadOrCreateAuthToken(stateDir);
    expect(firstToken).toMatch(/^[0-9a-f]{64}$/);

    const stat = await fs.stat(tokenPath);
    expect(stat.mode & 0o777).toBe(0o600);

    const diskContents = await fs.readFile(tokenPath, 'utf8');
    expect(diskContents.trim()).toBe(firstToken);

    const secondToken = await loadOrCreateAuthToken(stateDir);
    expect(secondToken).toBe(firstToken);
  });

  it('loadOrCreateAuthToken trims valid hex tokens and regenerates invalid ones', async () => {
    const stateDir = await makeTempDir();
    const tokenPath = path.join(stateDir, 'auth-token');

    await fs.writeFile(tokenPath, '  deadbeef0123456789ABCDEF  \n', { mode: 0o600 });
    expect(await loadOrCreateAuthToken(stateDir)).toBe('deadbeef0123456789ABCDEF');

    await fs.writeFile(tokenPath, 'not-valid-hex!\n', { mode: 0o600 });
    const regenerated = await loadOrCreateAuthToken(stateDir);
    expect(regenerated).toMatch(/^[0-9a-f]{64}$/);
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o600);
  });

  it('injectLocalAuthBootstrapMeta escapes attribute characters and inserts before </head> or at start', () => {
    const token = 'abc&def"ghi<jkl>mno$&$$';
    const expectedEscaped = 'abc&amp;def&quot;ghi&lt;jkl&gt;mno$&amp;$$';
    const expectedMeta = `<meta name="bates-token" content="${expectedEscaped}">`;

    const htmlWithHead = '<!doctype html><html><head><title>App</title></head><body>Hi</body></html>';
    expect(injectLocalAuthBootstrapMeta(htmlWithHead, token)).toBe(
      `<!doctype html><html><head><title>App</title>${expectedMeta}</head><body>Hi</body></html>`,
    );

    const htmlUpperHead = '<html><HEAD></HEAD><body></body></html>';
    expect(injectLocalAuthBootstrapMeta(htmlUpperHead, token)).toBe(
      `<html><HEAD>${expectedMeta}</HEAD><body></body></html>`,
    );

    const htmlNoHead = '<!doctype html><html><body>No head</body></html>';
    expect(injectLocalAuthBootstrapMeta(htmlNoHead, token)).toBe(
      `${expectedMeta}${htmlNoHead}`,
    );
  });

  it('injects token meta and Cache-Control: no-store into index.html via request handler while leaving assets untouched', async () => {
    const rootDir = await makeTempDir('bates-spa-inproc-');
    const stateDir = path.join(rootDir, '.bates');
    const artifactsDir = path.join(stateDir, 'artifacts');
    const staticDir = path.join(rootDir, 'dist-web');
    const assetsDir = path.join(staticDir, 'assets');
    await fs.mkdir(assetsDir, { recursive: true });

    const originalHtml =
      '<!doctype html><html><head><meta charset="utf-8"><title>Bates</title></head><body><div id="root"></div></body></html>';
    const jsBody = 'export const msg = "no-token-here";';
    const cssBody = 'body { color: #eee; }';

    await fs.writeFile(path.join(staticDir, 'index.html'), originalHtml, 'utf8');
    await fs.writeFile(path.join(assetsDir, 'app.js'), jsBody, 'utf8');
    await fs.writeFile(path.join(assetsDir, 'style.css'), cssBody, 'utf8');

    const persistedToken = await loadOrCreateAuthToken(stateDir);
    const store = new SqliteStore(':memory:');
    stores.push(store);

    const srv = createBatesServer({
      store,
      artifactsDir,
      bearerToken: persistedToken,
      staticDir,
    });
    servers.push(srv);

    // GET / -> injected meta + Cache-Control: no-store
    const rootRes = await dispatchInProcessRequest(srv.server, { method: 'GET', url: '/' });
    expect(rootRes.statusCode).toBe(200);
    expect(rootRes.headers['cache-control']).toBe('no-store');
    expect(rootRes.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(rootRes.body).toContain(
      `<meta name="bates-token" content="${persistedToken}"></head>`,
    );
    expect(rootRes.headers['content-length']).toBe(
      String(Buffer.byteLength(rootRes.body, 'utf8')),
    );

    // HEAD / -> exact injected Content-Length and Cache-Control: no-store
    const headRootRes = await dispatchInProcessRequest(srv.server, {
      method: 'HEAD',
      url: '/',
    });
    expect(headRootRes.statusCode).toBe(200);
    expect(headRootRes.headers['cache-control']).toBe('no-store');
    expect(headRootRes.headers['content-length']).toBe(rootRes.headers['content-length']);
    expect(headRootRes.body).toBe('');

    // SPA fallback route -> injected meta + Cache-Control: no-store
    const spaRes = await dispatchInProcessRequest(srv.server, {
      method: 'GET',
      url: '/cards/t_028',
    });
    expect(spaRes.statusCode).toBe(200);
    expect(spaRes.headers['cache-control']).toBe('no-store');
    expect(spaRes.body).toContain(
      `<meta name="bates-token" content="${persistedToken}"></head>`,
    );

    // Static assets -> untouched, no token leaked, no no-store forced
    const jsRes = await dispatchInProcessRequest(srv.server, {
      method: 'GET',
      url: '/assets/app.js',
    });
    expect(jsRes.statusCode).toBe(200);
    expect(jsRes.headers['cache-control']).toBeUndefined();
    expect(jsRes.body).toBe(jsBody);
    expect(jsRes.body).not.toContain(persistedToken);

    const cssRes = await dispatchInProcessRequest(srv.server, {
      method: 'GET',
      url: '/assets/style.css',
    });
    expect(cssRes.statusCode).toBe(200);
    expect(cssRes.body).toBe(cssBody);

    // Non-loopback or missing remoteAddress -> index.html served WITHOUT token meta
    for (const remoteAddress of ['192.168.1.42', undefined]) {
      const remoteHtmlRes = await dispatchInProcessRequest(srv.server, {
        method: 'GET',
        url: '/',
        remoteAddress,
      });
      expect(remoteHtmlRes.statusCode).toBe(200);
      expect(remoteHtmlRes.body).not.toContain('bates-token');
      expect(remoteHtmlRes.body).not.toContain(persistedToken);
    }

    // Mutating API and /mcp still enforce Bearer auth
    const unauthPost = await dispatchInProcessRequest(srv.server, {
      method: 'POST',
      url: '/api/cards',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Blocked' }),
    });
    expect(unauthPost.statusCode).toBe(401);

    const unauthMcp = await dispatchInProcessRequest(srv.server, {
      method: 'POST',
      url: '/mcp',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(unauthMcp.statusCode).toBe(401);

    const authPost = await dispatchInProcessRequest(srv.server, {
      method: 'POST',
      url: '/api/cards',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${persistedToken}`,
      },
      body: JSON.stringify({ title: 'Allowed via persisted token' }),
    });
    expect(authPost.statusCode).toBe(201);
  });

  it('serves injected index.html and enforces auth over HTTP loopback', async () => {
    const rootDir = await makeTempDir('bates-spa-auth-');
    const stateDir = path.join(rootDir, '.bates');
    const artifactsDir = path.join(stateDir, 'artifacts');
    const staticDir = path.join(rootDir, 'dist-web');
    const assetsDir = path.join(staticDir, 'assets');
    await fs.mkdir(assetsDir, { recursive: true });

    const originalHtml =
      '<!doctype html><html><head><meta charset="utf-8"><title>Bates</title></head><body><div id="root"></div></body></html>';
    const jsBody = 'export const msg = "no-token-here";';

    await fs.writeFile(path.join(staticDir, 'index.html'), originalHtml, 'utf8');
    await fs.writeFile(path.join(assetsDir, 'app.js'), jsBody, 'utf8');

    const persistedToken = await loadOrCreateAuthToken(stateDir);
    const store = new SqliteStore(':memory:');
    stores.push(store);

    const srv = createBatesServer({
      store,
      artifactsDir,
      bearerToken: persistedToken,
      staticDir,
    });
    servers.push(srv);

    const addr = await srv.start();
    const rootRes = await fetch(`${addr.url}/`);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get('cache-control')).toBe('no-store');
    expect(await rootRes.text()).toContain(
      `<meta name="bates-token" content="${persistedToken}"></head>`,
    );

    const jsRes = await fetch(`${addr.url}/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(await jsRes.text()).toBe(jsBody);
  });

  it('resolveGlobalAuthTokenDir honors override, BATES_AUTH_TOKEN_DIR, BUREAUHAUS_AUTH_TOKEN_DIR fallback, and ~/.bates default', () => {
    const prevBatesEnv = process.env.BATES_AUTH_TOKEN_DIR;
    const prevLegacyEnv = process.env.BUREAUHAUS_AUTH_TOKEN_DIR;
    try {
      delete process.env.BATES_AUTH_TOKEN_DIR;
      delete process.env.BUREAUHAUS_AUTH_TOKEN_DIR;
      expect(resolveGlobalAuthTokenDir()).toBe(path.join(os.homedir(), '.bates'));

      process.env.BUREAUHAUS_AUTH_TOKEN_DIR = '/tmp/bh-legacy-auth-dir';
      expect(resolveGlobalAuthTokenDir()).toBe(path.resolve('/tmp/bh-legacy-auth-dir'));

      process.env.BATES_AUTH_TOKEN_DIR = '/tmp/bates-env-auth-dir';
      expect(resolveGlobalAuthTokenDir()).toBe(path.resolve('/tmp/bates-env-auth-dir'));

      expect(resolveGlobalAuthTokenDir('/tmp/bates-override-auth-dir')).toBe(
        path.resolve('/tmp/bates-override-auth-dir'),
      );
    } finally {
      if (prevBatesEnv === undefined) {
        delete process.env.BATES_AUTH_TOKEN_DIR;
      } else {
        process.env.BATES_AUTH_TOKEN_DIR = prevBatesEnv;
      }
      if (prevLegacyEnv === undefined) {
        delete process.env.BUREAUHAUS_AUTH_TOKEN_DIR;
      } else {
        process.env.BUREAUHAUS_AUTH_TOKEN_DIR = prevLegacyEnv;
      }
    }
  });

  it('loadOrCreateAuthToken falls back to legacy ~/.bureauhaus/auth-token with a one-time guided migration warning when ~/.bates/auth-token is missing', async () => {
    const fakeHome = await makeTempDir('bates-home-fallback-');
    const batesDir = path.join(fakeHome, '.bates');
    const legacyDir = path.join(fakeHome, '.bureauhaus');
    await fs.mkdir(legacyDir, { recursive: true });
    const legacyToken = 'cafebabe0123456789abcdef0123456789abcdef0123456789abcdef01234567';
    await fs.writeFile(path.join(legacyDir, 'auth-token'), `${legacyToken}\n`, {
      mode: 0o600,
    });

    const stderrChunks: string[] = [];
    const origWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      stderrChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stderr.write;
    try {
      const first = await loadOrCreateAuthToken(batesDir, { homeDir: fakeHome });
      const second = await loadOrCreateAuthToken(batesDir, { homeDir: fakeHome });
      expect(first).toBe(legacyToken);
      expect(second).toBe(legacyToken);
    } finally {
      process.stderr.write = origWrite;
    }

    const migrationWarnings = stderrChunks.filter((line) =>
      line.includes('Found legacy auth token'),
    );
    expect(migrationWarnings).toHaveLength(1);
    expect(migrationWarnings[0]).toContain(path.join(legacyDir, 'auth-token'));
    expect(migrationWarnings[0]).toContain(path.join(batesDir, 'auth-token'));
  });

  it('rotateAuthToken atomically replaces persisted token with mode 0o600', async () => {
    const stateDir = await makeTempDir();
    const tokenPath = path.join(stateDir, 'auth-token');

    const initial = await loadOrCreateAuthToken(stateDir);
    const rotated = await rotateAuthToken(stateDir);

    expect(rotated).toMatch(/^[0-9a-f]{64}$/);
    expect(rotated).not.toBe(initial);
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o600);
    expect((await fs.readFile(tokenPath, 'utf8')).trim()).toBe(rotated);
    expect(await loadOrCreateAuthToken(stateDir)).toBe(rotated);
  });

  it('isLoopbackRemoteAddress accepts strict loopback addresses only', () => {
    expect(isLoopbackRemoteAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('::1')).toBe(true);
    expect(isLoopbackRemoteAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('192.168.1.10')).toBe(false);
    expect(isLoopbackRemoteAddress('0.0.0.0')).toBe(false);
    expect(isLoopbackRemoteAddress(undefined)).toBe(false);
  });

  it('GET /api/auth/local-token succeeds from loopback same-origin and fails closed on cross-origin/cross-site/non-loopback', async () => {
    const stateDir = await makeTempDir('bates-local-token-');
    const artifactsDir = path.join(stateDir, 'artifacts');
    const persistedToken = await loadOrCreateAuthToken(stateDir);
    const store = new SqliteStore(':memory:');
    stores.push(store);

    const srv = createBatesServer({
      store,
      artifactsDir,
      bearerToken: persistedToken,
    });
    servers.push(srv);
    const addr = await srv.start();
    const baseUrl = addr.url;

    // Same-origin loopback fetch (without Origin) -> 200
    const directRes = await fetch(`${baseUrl}/api/auth/local-token`);
    expect(directRes.status).toBe(200);
    expect(directRes.headers.get('cache-control')).toBe('no-store');
    expect(await directRes.json()).toEqual({ token: persistedToken });

    // Same-origin loopback fetch with matching Origin & Sec-Fetch-Site: same-origin -> 200
    const sameOriginRes = await fetch(`${baseUrl}/api/auth/local-token`, {
      headers: {
        Origin: `http://127.0.0.1:${String(addr.port)}`,
        'Sec-Fetch-Site': 'same-origin',
      },
    });
    expect(sameOriginRes.status).toBe(200);
    expect(sameOriginRes.headers.get('cache-control')).toBe('no-store');
    expect(await sameOriginRes.json()).toEqual({ token: persistedToken });

    // localhost alias matching bound port with Sec-Fetch-Site: none -> 200
    const localhostRes = await fetch(`http://localhost:${String(addr.port)}/api/auth/local-token`, {
      headers: {
        Origin: `http://localhost:${String(addr.port)}`,
        'Sec-Fetch-Site': 'none',
      },
    });
    expect(localhostRes.status).toBe(200);
    expect(await localhostRes.json()).toEqual({ token: persistedToken });

    // External Origin -> 403
    const evilOriginRes = await fetch(`${baseUrl}/api/auth/local-token`, {
      headers: {
        Origin: 'http://evil.example',
      },
    });
    expect(evilOriginRes.status).toBe(403);
    const evilText = await evilOriginRes.text();
    expect(evilText).not.toContain(persistedToken);

    // Different loopback port Origin -> 403 and no ACAO header
    const otherPortRes = await fetch(`${baseUrl}/api/auth/local-token`, {
      headers: {
        Origin: `http://127.0.0.1:${String(addr.port + 1)}`,
      },
    });
    expect(otherPortRes.status).toBe(403);
    expect(otherPortRes.headers.get('access-control-allow-origin')).toBeNull();
    expect(await otherPortRes.text()).not.toContain(persistedToken);

    // Cross-site Sec-Fetch-Site -> 403
    const crossSiteRes = await fetch(`${baseUrl}/api/auth/local-token`, {
      headers: {
        Origin: `http://127.0.0.1:${String(addr.port)}`,
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    expect(crossSiteRes.status).toBe(403);
    expect(await crossSiteRes.text()).not.toContain(persistedToken);

    // Non-loopback remoteAddress -> 403
    const nonLoopbackInProc = await dispatchInProcessRequest(srv.server, {
      method: 'GET',
      url: '/api/auth/local-token',
      headers: {
        host: `127.0.0.1:${String(addr.port)}`,
      },
      remoteAddress: '192.168.1.42',
    });
    expect(nonLoopbackInProc.statusCode).toBe(403);
    expect(nonLoopbackInProc.body).not.toContain(persistedToken);
  });
});
