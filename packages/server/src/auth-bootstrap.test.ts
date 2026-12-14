import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '@bureauhaus/core';
import {
  createBureauhausServer,
  injectLocalAuthBootstrapMeta,
  loadOrCreateAuthToken,
  type BureauhausServer,
} from './index.js';

const tempDirs: string[] = [];
const servers: BureauhausServer[] = [];
const stores: SqliteStore[] = [];

async function makeTempDir(prefix = 'bureauhaus-auth-'): Promise<string> {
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
  },
): Promise<{
  statusCode: number;
  headers: http.OutgoingHttpHeaders;
  body: string;
}> {
  const socket = new PassThrough();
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

describe('@bureauhaus/server auth-token bootstrap', () => {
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
    const expectedMeta = `<meta name="bureauhaus-token" content="${expectedEscaped}">`;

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
    const rootDir = await makeTempDir('bureauhaus-spa-inproc-');
    const stateDir = path.join(rootDir, '.bureauhaus');
    const artifactsDir = path.join(stateDir, 'artifacts');
    const staticDir = path.join(rootDir, 'dist-web');
    const assetsDir = path.join(staticDir, 'assets');
    await fs.mkdir(assetsDir, { recursive: true });

    const originalHtml =
      '<!doctype html><html><head><meta charset="utf-8"><title>Bureauhaus</title></head><body><div id="root"></div></body></html>';
    const jsBody = 'export const msg = "no-token-here";';
    const cssBody = 'body { color: #eee; }';

    await fs.writeFile(path.join(staticDir, 'index.html'), originalHtml, 'utf8');
    await fs.writeFile(path.join(assetsDir, 'app.js'), jsBody, 'utf8');
    await fs.writeFile(path.join(assetsDir, 'style.css'), cssBody, 'utf8');

    const persistedToken = await loadOrCreateAuthToken(stateDir);
    const store = new SqliteStore(':memory:');
    stores.push(store);

    const srv = createBureauhausServer({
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
      `<meta name="bureauhaus-token" content="${persistedToken}"></head>`,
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
      `<meta name="bureauhaus-token" content="${persistedToken}"></head>`,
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
    const rootDir = await makeTempDir('bureauhaus-spa-auth-');
    const stateDir = path.join(rootDir, '.bureauhaus');
    const artifactsDir = path.join(stateDir, 'artifacts');
    const staticDir = path.join(rootDir, 'dist-web');
    const assetsDir = path.join(staticDir, 'assets');
    await fs.mkdir(assetsDir, { recursive: true });

    const originalHtml =
      '<!doctype html><html><head><meta charset="utf-8"><title>Bureauhaus</title></head><body><div id="root"></div></body></html>';
    const jsBody = 'export const msg = "no-token-here";';

    await fs.writeFile(path.join(staticDir, 'index.html'), originalHtml, 'utf8');
    await fs.writeFile(path.join(assetsDir, 'app.js'), jsBody, 'utf8');

    const persistedToken = await loadOrCreateAuthToken(stateDir);
    const store = new SqliteStore(':memory:');
    stores.push(store);

    const srv = createBureauhausServer({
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
      `<meta name="bureauhaus-token" content="${persistedToken}"></head>`,
    );

    const jsRes = await fetch(`${addr.url}/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(await jsRes.text()).toBe(jsBody);
  });
});
