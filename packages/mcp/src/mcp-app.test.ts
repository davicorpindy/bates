import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DefaultDagEngine, GitReceiptVerifier, SqliteStore } from '@bureauhaus/core';
import {
  BUREAUHAUS_UI_URI,
  buildMcpAppHtml,
  registerBureauhausMcpAppResource,
  type BureauhausMcpAppOptions,
} from './mcp-app.js';
import { createBureauhausMcpServer } from './server-factory.js';

interface TestHarness {
  client: Client;
  close: () => Promise<void>;
}

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-mcp-app-'));
  tempDirs.push(dir);
  return dir;
}

async function createAppTestHarness(
  appOptions?: BureauhausMcpAppOptions,
): Promise<TestHarness> {
  const store = new SqliteStore(':memory:', {
    dag_engine: new DefaultDagEngine(),
    receipt_verifier: new GitReceiptVerifier(),
  });

  const server = createBureauhausMcpServer(store);
  registerBureauhausMcpAppResource(server, appOptions);

  const client = new Client({
    name: 'bureauhaus-mcp-app-test-client',
    version: '0.1.0-dev',
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    client,
    close: async () => {
      await Promise.allSettled([client.close(), server.close()]);
      await store.close();
    },
  };
}

describe('@bureauhaus/mcp mcp-app ui:// resource', () => {
  it('registers ui://bureauhaus/studio and serves self-contained dark-matte Canvas 2D HTML over InMemoryTransport', async () => {
    const harness = await createAppTestHarness({
      serverUrl: 'http://127.0.0.1:8767/',
      bearerToken: 'test-token-123',
    });

    try {
      const listed = await harness.client.listResources();
      const studioResource = listed.resources.find(
        (res) => res.uri === BUREAUHAUS_UI_URI,
      );

      expect(BUREAUHAUS_UI_URI).toBe('ui://bureauhaus/studio');
      expect(studioResource).toBeDefined();
      expect(studioResource?.mimeType).toBe('text/html');
      expect(studioResource?._meta).toEqual({
        ui: {
          prefersBorder: false,
          csp: {
            connectDomains: ['http://127.0.0.1:8767'],
          },
        },
      });

      const readResult = await harness.client.readResource({
        uri: BUREAUHAUS_UI_URI,
      });
      const content = readResult.contents[0];
      expect(content).toBeDefined();
      expect(content?.uri).toBe(BUREAUHAUS_UI_URI);
      expect(content?.mimeType).toBe('text/html');
      if (!content || !('text' in content)) {
        throw new Error('Expected text content for ui://bureauhaus/studio');
      }

      const html = content.text;
      expect(html.toLowerCase()).toContain('<!doctype html>');
      expect(html).toContain('<html');
      expect(html).toContain('<meta name="bureauhaus-server-url" content="http://127.0.0.1:8767">');
      expect(html).toContain('<meta name="bureauhaus-bearer-token" content="test-token-123">');
      expect(html).toContain('<canvas id="studio-canvas"');
      expect(html).toContain('/api/board');
      expect(html).toContain('/api/events');
      expect(html).toContain('#0b0c0e');
    } finally {
      await harness.close();
    }
  });

  it('embeds staticHtmlPath when readable and injects bureauhaus-server-url meta tag', async () => {
    const dir = await makeTempDir();
    const staticHtmlPath = path.join(dir, 'index.html');
    await fs.writeFile(
      staticHtmlPath,
      '<!doctype html>\n<html>\n<head>\n  <title>Built Studio</title>\n</head>\n<body><div id="app">Static Studio</div></body>\n</html>\n',
      'utf8',
    );

    const harness = await createAppTestHarness({
      serverUrl: 'http://127.0.0.1:9123',
      staticHtmlPath,
    });

    try {
      const readResult = await harness.client.readResource({
        uri: BUREAUHAUS_UI_URI,
      });
      const content = readResult.contents[0];
      if (!content || !('text' in content)) {
        throw new Error('Expected text content for staticHtmlPath readResource');
      }

      expect(content.text).toContain('Static Studio');
      expect(content.text).toContain(
        '<meta name="bureauhaus-server-url" content="http://127.0.0.1:9123">',
      );
      expect(content.text).not.toContain('bureauhaus-bearer-token');
    } finally {
      await harness.close();
    }
  });

  it('updates an existing bureauhaus-server-url meta tag and falls back when staticHtmlPath is missing', async () => {
    const dir = await makeTempDir();
    const existingMetaPath = path.join(dir, 'with-meta.html');
    await fs.writeFile(
      existingMetaPath,
      '<!doctype html><html><head><meta name="bureauhaus-server-url" content="http://old.local"></head><body>OK</body></html>',
      'utf8',
    );

    const updated = buildMcpAppHtml({
      staticHtmlPath: existingMetaPath,
      serverUrl: 'http://127.0.0.1:8788',
    });
    expect(updated).toContain(
      '<meta name="bureauhaus-server-url" content="http://127.0.0.1:8788">',
    );
    expect(updated).not.toContain('http://old.local');

    const fallback = buildMcpAppHtml({
      staticHtmlPath: path.join(dir, 'missing.html'),
      serverUrl: 'http://127.0.0.1:8788" onclick="alert(1)',
    });
    expect(fallback.toLowerCase()).toContain('<!doctype html>');
    expect(fallback).toContain('<canvas id="studio-canvas"');
    expect(fallback).toContain('&quot;');
  });
});
