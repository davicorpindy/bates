import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildClientMcpServerEntry,
  generateClientMcpConfig,
  type SupportedClient,
} from './antigravity-config.js';
import {
  resolveClientConfigPath,
  writeClientMcpConfig,
} from './config-writer.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bureauhaus-cfg-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('@bureauhaus/cli antigravity-config generator', () => {
  it('generates Antigravity mcp_config.json using serverUrl and Bearer header when serverUrl is provided', () => {
    const raw = generateClientMcpConfig('antigravity', {
      serverUrl: 'http://127.0.0.1:8767/mcp',
      bearerToken: 'secret-token-abc',
    });

    const parsed = JSON.parse(raw) as {
      mcpServers: {
        bureauhaus: {
          serverUrl?: string;
          url?: string;
          httpUrl?: string;
          headers?: Record<string, string>;
        };
      };
    };

    expect(parsed.mcpServers.bureauhaus).toEqual({
      serverUrl: 'http://127.0.0.1:8767/mcp',
      headers: {
        Authorization: 'Bearer secret-token-abc',
      },
    });
    expect(parsed.mcpServers.bureauhaus.url).toBeUndefined();
    expect(parsed.mcpServers.bureauhaus.httpUrl).toBeUndefined();
  });

  it('defaults Antigravity to stdio mcp when serverUrl is omitted', () => {
    const defaultRaw = generateClientMcpConfig('antigravity', {});
    const defaultParsed = JSON.parse(defaultRaw) as {
      mcpServers: { bureauhaus: { command?: string; args?: string[]; serverUrl?: string } };
    };
    expect(defaultParsed.mcpServers.bureauhaus).toEqual({
      command: 'bureauhaus',
      args: ['mcp'],
    });
    expect(defaultParsed.mcpServers.bureauhaus.serverUrl).toBeUndefined();

    const stdioRaw = generateClientMcpConfig('antigravity', {
      dbPath: '/repo/.bureauhaus/bureauhaus.db',
      repoPath: '/repo',
    });
    const stdioParsed = JSON.parse(stdioRaw) as {
      mcpServers: { bureauhaus: { command: string; args: string[] } };
    };
    expect(stdioParsed.mcpServers.bureauhaus).toEqual({
      command: 'bureauhaus',
      args: ['mcp', '--db', '/repo/.bureauhaus/bureauhaus.db', '--repo', '/repo'],
    });
  });

  it('supports cliEntryPath, command override, omitted dbPath, and custom serverName', () => {
    const cliEntryRaw = generateClientMcpConfig('antigravity', {
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
      repoPath: '/repo',
      serverName: 'bureauhaus-clovis',
    });
    const cliEntryParsed = JSON.parse(cliEntryRaw) as {
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(cliEntryParsed.mcpServers['bureauhaus-clovis']).toEqual({
      command: 'node',
      args: ['/opt/bureauhaus/dist/index.js', 'mcp', '--repo', '/repo'],
    });

    const overrideCommandRaw = generateClientMcpConfig('claude', {
      command: '/usr/local/bin/bureauhaus',
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
      dbPath: '/repo/.bureauhaus/bureauhaus.db',
    });
    const overrideParsed = JSON.parse(overrideCommandRaw) as {
      mcpServers: { bureauhaus: { command: string; args: string[] } };
    };
    expect(overrideParsed.mcpServers.bureauhaus).toEqual({
      command: '/usr/local/bin/bureauhaus',
      args: ['mcp', '--db', '/repo/.bureauhaus/bureauhaus.db'],
    });

    const codexCliEntryToml = generateClientMcpConfig('codex', {
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
    });
    const codexCliEntryParsed = parseToml(codexCliEntryToml) as {
      mcp_servers: { bureauhaus: { command: string; args: string[] } };
    };
    expect(codexCliEntryParsed.mcp_servers.bureauhaus).toEqual({
      command: 'node',
      args: ['/opt/bureauhaus/dist/index.js', 'mcp'],
    });

    expect(
      buildClientMcpServerEntry('gemini', {
        cliEntryPath: '/opt/bureauhaus/dist/index.js',
        dbPath: '/tmp/bh.db',
      }),
    ).toEqual({
      command: 'node',
      args: ['/opt/bureauhaus/dist/index.js', 'mcp', '--db', '/tmp/bh.db'],
    });
  });

  it('generates Claude JSON for both stdio and remote HTTP variants', () => {
    const stdioRaw = generateClientMcpConfig('claude', {
      dbPath: '/work/.bureauhaus/bureauhaus.db',
      repoPath: '/work',
    });
    const stdioParsed = JSON.parse(stdioRaw) as {
      mcpServers: { bureauhaus: { command: string; args: string[] } };
    };
    expect(stdioParsed.mcpServers.bureauhaus).toEqual({
      command: 'bureauhaus',
      args: ['mcp', '--db', '/work/.bureauhaus/bureauhaus.db', '--repo', '/work'],
    });

    const httpRaw = generateClientMcpConfig('claude', {
      serverUrl: 'http://127.0.0.1:8767/mcp',
      bearerToken: 'claude-tok',
    });
    const httpParsed = JSON.parse(httpRaw) as {
      mcpServers: {
        bureauhaus: {
          type: string;
          url: string;
          headers: Record<string, string>;
        };
      };
    };
    expect(httpParsed.mcpServers.bureauhaus).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:8767/mcp',
      headers: {
        Authorization: 'Bearer claude-tok',
      },
    });
  });

  it('generates Gemini JSON for both stdio and remote HTTP variants', () => {
    const stdioRaw = generateClientMcpConfig('gemini', {
      dbPath: '/tmp/bh.db',
    });
    const stdioParsed = JSON.parse(stdioRaw) as {
      mcpServers: { bureauhaus: { command: string; args: string[] } };
    };
    expect(stdioParsed.mcpServers.bureauhaus).toEqual({
      command: 'bureauhaus',
      args: ['mcp', '--db', '/tmp/bh.db'],
    });

    const httpRaw = generateClientMcpConfig('gemini', {
      serverUrl: 'http://127.0.0.1:8767/mcp',
      bearerToken: 'gem-tok',
    });
    const httpParsed = JSON.parse(httpRaw) as {
      mcpServers: {
        bureauhaus: {
          httpUrl: string;
          headers: Record<string, string>;
        };
      };
    };
    expect(httpParsed.mcpServers.bureauhaus).toEqual({
      httpUrl: 'http://127.0.0.1:8767/mcp',
      headers: {
        Authorization: 'Bearer gem-tok',
      },
    });
  });

  it('generates Codex TOML parseable by smol-toml for stdio and remote HTTP variants', () => {
    const stdioToml = generateClientMcpConfig('codex', {
      dbPath: '/workspace/.bureauhaus/bureauhaus.db',
      repoPath: '/workspace',
    });
    expect(stdioToml).toContain('[mcp_servers.bureauhaus]');
    const stdioParsed = parseToml(stdioToml) as {
      mcp_servers: { bureauhaus: { command: string; args: string[] } };
    };
    expect(stdioParsed.mcp_servers.bureauhaus).toEqual({
      command: 'bureauhaus',
      args: [
        'mcp',
        '--db',
        '/workspace/.bureauhaus/bureauhaus.db',
        '--repo',
        '/workspace',
      ],
    });

    const httpWithTokenToml = generateClientMcpConfig('codex', {
      serverUrl: 'http://127.0.0.1:8767/mcp',
      bearerToken: 'codex-tok',
    });
    const httpWithTokenParsed = parseToml(httpWithTokenToml) as {
      mcp_servers: {
        bureauhaus: {
          url: string;
          http_headers: Record<string, string>;
        };
      };
    };
    expect(httpWithTokenParsed.mcp_servers.bureauhaus).toEqual({
      url: 'http://127.0.0.1:8767/mcp',
      http_headers: {
        Authorization: 'Bearer codex-tok',
      },
    });

    const httpEnvToml = generateClientMcpConfig('codex', {
      serverUrl: 'http://127.0.0.1:8767/mcp',
    });
    const httpEnvParsed = parseToml(httpEnvToml) as {
      mcp_servers: {
        bureauhaus: {
          url: string;
          bearer_token_env_var: string;
        };
      };
    };
    expect(httpEnvParsed.mcp_servers.bureauhaus).toEqual({
      url: 'http://127.0.0.1:8767/mcp',
      bearer_token_env_var: 'BUREAUHAUS_TOKEN',
    });
  });

  it('validates client, serverName, and serverUrl boundaries deterministically', () => {
    expect(() =>
      generateClientMcpConfig('antigravity', {
        serverUrl: 'ftp://127.0.0.1:8767/mcp',
      }),
    ).toThrow(/protocol/i);

    expect(() =>
      generateClientMcpConfig('antigravity', {
        serverName: '__proto__',
      }),
    ).toThrow(/Invalid serverName/i);

    expect(() =>
      generateClientMcpConfig('unknown' as SupportedClient, {}),
    ).toThrow();

    const a = generateClientMcpConfig('codex', {
      serverUrl: 'http://127.0.0.1:8767/mcp',
      bearerToken: 'same',
    });
    const b = generateClientMcpConfig('codex', {
      serverUrl: 'http://127.0.0.1:8767/mcp',
      bearerToken: 'same',
    });
    expect(a).toBe(b);
  });

  it('normalizes remote HTTPS and LAN HTTP serverUrl values and generates configs across all clients', () => {
    const bareHttpsCases: Array<{
      client: SupportedClient;
      serverUrl: string;
      bearerToken: string;
      expected: Record<string, unknown>;
    }> = [
      {
        client: 'antigravity',
        serverUrl: 'https://b8s.example.com',
        bearerToken: 'vps-token-1',
        expected: {
          serverUrl: 'https://b8s.example.com/mcp',
          headers: { Authorization: 'Bearer vps-token-1' },
        },
      },
      {
        client: 'claude',
        serverUrl: 'https://b8s.example.com/',
        bearerToken: 'vps-token-2',
        expected: {
          type: 'http',
          url: 'https://b8s.example.com/mcp',
          headers: { Authorization: 'Bearer vps-token-2' },
        },
      },
      {
        client: 'gemini',
        serverUrl: 'https://b8s.example.com/mcp/',
        bearerToken: 'vps-token-3',
        expected: {
          httpUrl: 'https://b8s.example.com/mcp',
          headers: { Authorization: 'Bearer vps-token-3' },
        },
      },
      {
        client: 'codex',
        serverUrl: 'https://b8s.example.com',
        bearerToken: 'vps-token-4',
        expected: {
          url: 'https://b8s.example.com/mcp',
          http_headers: { Authorization: 'Bearer vps-token-4' },
        },
      },
    ];

    for (const testCase of bareHttpsCases) {
      const raw = generateClientMcpConfig(testCase.client, {
        serverUrl: testCase.serverUrl,
        bearerToken: testCase.bearerToken,
      });
      if (testCase.client === 'codex') {
        const parsed = parseToml(raw) as {
          mcp_servers: { bureauhaus: Record<string, unknown> };
        };
        expect(parsed.mcp_servers.bureauhaus).toEqual(testCase.expected);
      } else {
        const parsed = JSON.parse(raw) as {
          mcpServers: { bureauhaus: Record<string, unknown> };
        };
        expect(parsed.mcpServers.bureauhaus).toEqual(testCase.expected);
      }
    }

    const lanUrl = 'http://192.168.1.50:8767/mcp';
    const lanToken = 'lan-secret-token';

    const lanAntigravity = JSON.parse(
      generateClientMcpConfig('antigravity', {
        serverUrl: 'http://192.168.1.50:8767',
        bearerToken: lanToken,
      }),
    ) as { mcpServers: { bureauhaus: Record<string, unknown> } };
    expect(lanAntigravity.mcpServers.bureauhaus).toEqual({
      serverUrl: lanUrl,
      headers: { Authorization: `Bearer ${lanToken}` },
    });

    const lanClaude = JSON.parse(
      generateClientMcpConfig('claude', {
        serverUrl: lanUrl,
        bearerToken: lanToken,
      }),
    ) as { mcpServers: { bureauhaus: Record<string, unknown> } };
    expect(lanClaude.mcpServers.bureauhaus).toEqual({
      type: 'http',
      url: lanUrl,
      headers: { Authorization: `Bearer ${lanToken}` },
    });

    const lanGemini = JSON.parse(
      generateClientMcpConfig('gemini', {
        serverUrl: `${lanUrl}/`,
        bearerToken: lanToken,
      }),
    ) as { mcpServers: { bureauhaus: Record<string, unknown> } };
    expect(lanGemini.mcpServers.bureauhaus).toEqual({
      httpUrl: lanUrl,
      headers: { Authorization: `Bearer ${lanToken}` },
    });

    const lanCodex = parseToml(
      generateClientMcpConfig('codex', {
        serverUrl: 'http://192.168.1.50:8767/',
        bearerToken: lanToken,
      }),
    ) as { mcp_servers: { bureauhaus: Record<string, unknown> } };
    expect(lanCodex.mcp_servers.bureauhaus).toEqual({
      url: lanUrl,
      http_headers: { Authorization: `Bearer ${lanToken}` },
    });

    const customPath = buildClientMcpServerEntry('claude', {
      serverUrl: 'https://b8s.example.com/team/mcp/',
      bearerToken: 'tok',
    });
    expect(customPath).toEqual({
      type: 'http',
      url: 'https://b8s.example.com/team/mcp',
      headers: { Authorization: 'Bearer tok' },
    });
  });

  it('uses nodeExecPath/process.execPath and resolved cliEntryPath on win32 instead of bare bureauhaus', () => {
    const winNodePath = 'C:\\Program Files\\nodejs\\node.exe';
    const winCliEntry = 'C:\\Users\\walter\\AppData\\Roaming\\npm\\node_modules\\bureauhaus\\dist\\index.js';

    for (const client of ['antigravity', 'claude', 'gemini'] as const) {
      const raw = generateClientMcpConfig(client, {
        platform: 'win32',
        nodeExecPath: winNodePath,
        cliEntryPath: winCliEntry,
        dbPath: 'C:\\repo\\.bureauhaus\\bureauhaus.db',
      });
      const parsed = JSON.parse(raw) as {
        mcpServers: { bureauhaus: { command: string; args: string[] } };
      };
      expect(parsed.mcpServers.bureauhaus).toEqual({
        command: winNodePath,
        args: [
          winCliEntry,
          'mcp',
          '--db',
          'C:\\repo\\.bureauhaus\\bureauhaus.db',
        ],
      });
    }

    const codexWinToml = generateClientMcpConfig('codex', {
      platform: 'win32',
      nodeExecPath: winNodePath,
      cliEntryPath: winCliEntry,
      repoPath: 'C:\\repo',
    });
    const codexWinParsed = parseToml(codexWinToml) as {
      mcp_servers: { bureauhaus: { command: string; args: string[] } };
    };
    expect(codexWinParsed.mcp_servers.bureauhaus).toEqual({
      command: winNodePath,
      args: [winCliEntry, 'mcp', '--repo', 'C:\\repo'],
    });

    const defaultWinEntry = buildClientMcpServerEntry('antigravity', {
      platform: 'win32',
      dbPath: 'C:\\repo\\.bureauhaus\\bureauhaus.db',
    }) as { command: string; args: string[] };
    expect(defaultWinEntry.command).toBe(process.execPath);
    expect(defaultWinEntry.command).not.toBe('bureauhaus');
    expect(defaultWinEntry.args[0]).toMatch(/index\.js$/);
    expect(defaultWinEntry.args.slice(1)).toEqual([
      'mcp',
      '--db',
      'C:\\repo\\.bureauhaus\\bureauhaus.db',
    ]);

    const explicitWinCmd = buildClientMcpServerEntry('claude', {
      platform: 'win32',
      command: 'C:\\tools\\bureauhaus.exe',
      cliEntryPath: winCliEntry,
    }) as { command: string; args: string[] };
    expect(explicitWinCmd).toEqual({
      command: 'C:\\tools\\bureauhaus.exe',
      args: ['mcp'],
    });

    const posixWithEntry = buildClientMcpServerEntry('antigravity', {
      platform: 'linux',
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
    });
    expect(posixWithEntry).toEqual({
      command: 'node',
      args: ['/opt/bureauhaus/dist/index.js', 'mcp'],
    });

    const posixDefault = buildClientMcpServerEntry('antigravity', {
      platform: 'darwin',
    });
    expect(posixDefault).toEqual({
      command: 'bureauhaus',
      args: ['mcp'],
    });
  });
});

describe('@bureauhaus/cli config-writer', () => {
  it('resolves client config paths under the provided homeDir', () => {
    const homeDir = path.join('/tmp', 'bh-home');
    expect(resolveClientConfigPath('antigravity', homeDir)).toBe(
      path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
    );
    expect(resolveClientConfigPath('claude', homeDir)).toBe(
      path.join(homeDir, '.claude.json'),
    );
    expect(resolveClientConfigPath('codex', homeDir)).toBe(
      path.join(homeDir, '.codex', 'config.toml'),
    );
    expect(resolveClientConfigPath('gemini', homeDir)).toBe(
      path.join(homeDir, '.gemini', 'settings.json'),
    );
  });

  it('creates missing JSON config under homeDir and handles empty 0-byte files', async () => {
    const homeDir = await makeTempDir();

    const created = await writeClientMcpConfig('antigravity', {
      homeDir,
      cliEntryPath: '/opt/bureauhaus/dist/index.js',
    });
    expect(created.merged).toBe(false);
    expect(created.serverName).toBe('bureauhaus');
    expect(created.path).toBe(
      path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
    );
    expect(created.content.endsWith('\n')).toBe(true);

    const diskCreated = await fs.readFile(created.path, 'utf8');
    expect(diskCreated).toBe(created.content);
    expect(JSON.parse(diskCreated)).toEqual({
      mcpServers: {
        bureauhaus: {
          command: 'node',
          args: ['/opt/bureauhaus/dist/index.js', 'mcp'],
        },
      },
    });

    const emptyTarget = path.join(homeDir, '.claude.json');
    await fs.writeFile(emptyTarget, '', 'utf8');
    const fromEmpty = await writeClientMcpConfig('claude', {
      homeDir,
      dbPath: '/repo/.bureauhaus/bureauhaus.db',
    });
    expect(fromEmpty.merged).toBe(false);
    expect(JSON.parse(await fs.readFile(emptyTarget, 'utf8'))).toEqual({
      mcpServers: {
        bureauhaus: {
          command: 'bureauhaus',
          args: ['mcp', '--db', '/repo/.bureauhaus/bureauhaus.db'],
        },
      },
    });
  });

  it('merges JSON config non-destructively while preserving other top-level keys and mcpServers', async () => {
    const homeDir = await makeTempDir();
    const targetPath = resolveClientConfigPath('gemini', homeDir);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(
      targetPath,
      JSON.stringify(
        {
          theme: 'dark',
          telemetry: { enabled: false },
          mcpServers: {
            'bureauhaus-clovis': {
              command: 'node',
              args: ['/clovis/index.js', 'mcp'],
            },
            bureauhaus: {
              serverUrl: 'http://127.0.0.1:9999/old',
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const result = await writeClientMcpConfig('gemini', {
      homeDir,
      cliEntryPath: '/app/dist/index.js',
      repoPath: '/repo',
    });

    expect(result.merged).toBe(true);
    expect(result.content.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(await fs.readFile(targetPath, 'utf8')) as Record<
      string,
      unknown
    >;
    expect(parsed).toEqual({
      theme: 'dark',
      telemetry: { enabled: false },
      mcpServers: {
        'bureauhaus-clovis': {
          command: 'node',
          args: ['/clovis/index.js', 'mcp'],
        },
        bureauhaus: {
          command: 'node',
          args: ['/app/dist/index.js', 'mcp', '--repo', '/repo'],
        },
      },
    });

    const entries = await fs.readdir(path.dirname(targetPath));
    expect(entries).toEqual(['settings.json']);
  });

  it('merges Codex TOML non-destructively while preserving existing settings and mcp_servers', async () => {
    const homeDir = await makeTempDir();
    const targetPath = resolveClientConfigPath('codex', homeDir);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(
      targetPath,
      [
        'model = "gpt-5"',
        'approval_policy = "on-request"',
        '',
        '[mcp_servers.bureauhaus-clovis]',
        'command = "bureauhaus"',
        'args = ["mcp", "--repo", "/Users/walter/Projects/clovis"]',
        '',
      ].join('\n'),
      'utf8',
    );

    const result = await writeClientMcpConfig('codex', {
      homeDir,
      cliEntryPath: '/app/dist/index.js',
      dbPath: '/repo/.bureauhaus/bureauhaus.db',
    });

    expect(result.merged).toBe(true);
    expect(result.content.endsWith('\n')).toBe(true);
    const diskToml = await fs.readFile(targetPath, 'utf8');
    expect(diskToml).toBe(result.content);

    const parsed = parseToml(diskToml) as Record<string, unknown>;
    expect(parsed).toEqual({
      model: 'gpt-5',
      approval_policy: 'on-request',
      mcp_servers: {
        'bureauhaus-clovis': {
          command: 'bureauhaus',
          args: ['mcp', '--repo', '/Users/walter/Projects/clovis'],
        },
        bureauhaus: {
          command: 'node',
          args: [
            '/app/dist/index.js',
            'mcp',
            '--db',
            '/repo/.bureauhaus/bureauhaus.db',
          ],
        },
      },
    });
  });

  it('fails closed on malformed or incompatible existing JSON and TOML without modifying disk', async () => {
    const tmpDir = await makeTempDir();

    const badJsonPath = path.join(tmpDir, 'bad.json');
    const badJsonContent = '{ "mcpServers": { ';
    await fs.writeFile(badJsonPath, badJsonContent, 'utf8');
    await expect(
      writeClientMcpConfig('antigravity', { targetPath: badJsonPath }),
    ).rejects.toThrow(/Invalid JSON/i);
    expect(await fs.readFile(badJsonPath, 'utf8')).toBe(badJsonContent);

    const badRootPath = path.join(tmpDir, 'array.json');
    await fs.writeFile(badRootPath, '["not", "an", "object"]', 'utf8');
    await expect(
      writeClientMcpConfig('claude', { targetPath: badRootPath }),
    ).rejects.toThrow(/expected a JSON object/i);
    expect(await fs.readFile(badRootPath, 'utf8')).toBe('["not", "an", "object"]');

    const badMcpServersPath = path.join(tmpDir, 'bad-servers.json');
    await fs.writeFile(badMcpServersPath, '{"mcpServers": "broken"}', 'utf8');
    await expect(
      writeClientMcpConfig('gemini', { targetPath: badMcpServersPath }),
    ).rejects.toThrow(/Invalid "mcpServers"/i);
    expect(await fs.readFile(badMcpServersPath, 'utf8')).toBe(
      '{"mcpServers": "broken"}',
    );

    const badTomlPath = path.join(tmpDir, 'bad.toml');
    const badTomlContent = '[mcp_servers\nbroken = ';
    await fs.writeFile(badTomlPath, badTomlContent, 'utf8');
    await expect(
      writeClientMcpConfig('codex', { targetPath: badTomlPath }),
    ).rejects.toThrow(/Invalid TOML/i);
    expect(await fs.readFile(badTomlPath, 'utf8')).toBe(badTomlContent);

    const badTomlServersPath = path.join(tmpDir, 'bad-servers.toml');
    await fs.writeFile(badTomlServersPath, 'mcp_servers = "not-a-table"\n', 'utf8');
    await expect(
      writeClientMcpConfig('codex', { targetPath: badTomlServersPath }),
    ).rejects.toThrow(/Invalid "mcp_servers"/i);
    expect(await fs.readFile(badTomlServersPath, 'utf8')).toBe(
      'mcp_servers = "not-a-table"\n',
    );
  });

  it('tolerates UTF-8 BOM in existing JSON and TOML configs and writes BOM-free UTF-8 output', async () => {
    const homeDir = await makeTempDir();

    const antigravityPath = resolveClientConfigPath('antigravity', homeDir);
    await fs.mkdir(path.dirname(antigravityPath), { recursive: true });
    await fs.writeFile(
      antigravityPath,
      `\uFEFF${JSON.stringify({ existingFlag: true, mcpServers: { other: { command: 'echo' } } }, null, 2)}`,
      'utf8',
    );
    const antigravityRes = await writeClientMcpConfig('antigravity', {
      homeDir,
      platform: 'win32',
      nodeExecPath: 'C:\\Program Files\\nodejs\\node.exe',
      cliEntryPath: 'C:\\app\\dist\\index.js',
    });
    expect(antigravityRes.merged).toBe(true);
    const antigravityBytes = await fs.readFile(antigravityPath);
    expect(antigravityBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(
      false,
    );
    const antigravityDisk = antigravityBytes.toString('utf8');
    expect(antigravityDisk.startsWith('\uFEFF')).toBe(false);
    expect(JSON.parse(antigravityDisk)).toEqual({
      existingFlag: true,
      mcpServers: {
        other: { command: 'echo' },
        bureauhaus: {
          command: 'C:\\Program Files\\nodejs\\node.exe',
          args: ['C:\\app\\dist\\index.js', 'mcp'],
        },
      },
    });

    const geminiPath = resolveClientConfigPath('gemini', homeDir);
    await fs.mkdir(path.dirname(geminiPath), { recursive: true });
    await fs.writeFile(
      geminiPath,
      `\uFEFF${JSON.stringify({ theme: 'dark', mcpServers: { alpha: { url: 'http://127.0.0.1:1111' } } })}`,
      'utf8',
    );
    const geminiRes = await writeClientMcpConfig('gemini', {
      homeDir,
      cliEntryPath: '/app/dist/index.js',
    });
    expect(geminiRes.merged).toBe(true);
    const geminiDisk = await fs.readFile(geminiPath, 'utf8');
    expect(geminiDisk.startsWith('\uFEFF')).toBe(false);
    expect(JSON.parse(geminiDisk)).toEqual({
      theme: 'dark',
      mcpServers: {
        alpha: { url: 'http://127.0.0.1:1111' },
        bureauhaus: {
          command: 'node',
          args: ['/app/dist/index.js', 'mcp'],
        },
      },
    });

    const claudePath = resolveClientConfigPath('claude', homeDir);
    await fs.writeFile(
      claudePath,
      `\uFEFF${JSON.stringify({ numStartups: 3 })}`,
      'utf8',
    );
    const claudeRes = await writeClientMcpConfig('claude', {
      homeDir,
      cliEntryPath: '/app/dist/index.js',
    });
    expect(claudeRes.merged).toBe(true);
    const claudeDisk = await fs.readFile(claudePath, 'utf8');
    expect(claudeDisk.startsWith('\uFEFF')).toBe(false);
    expect(JSON.parse(claudeDisk)).toEqual({
      numStartups: 3,
      mcpServers: {
        bureauhaus: {
          command: 'node',
          args: ['/app/dist/index.js', 'mcp'],
        },
      },
    });

    const codexPath = resolveClientConfigPath('codex', homeDir);
    await fs.mkdir(path.dirname(codexPath), { recursive: true });
    await fs.writeFile(
      codexPath,
      '\uFEFFmodel = "gpt-5"\n\n[mcp_servers.other]\ncommand = "echo"\n',
      'utf8',
    );
    const codexRes = await writeClientMcpConfig('codex', {
      homeDir,
      cliEntryPath: '/app/dist/index.js',
    });
    expect(codexRes.merged).toBe(true);
    const codexBytes = await fs.readFile(codexPath);
    expect(codexBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(
      false,
    );
    const codexDisk = codexBytes.toString('utf8');
    expect(codexDisk.startsWith('\uFEFF')).toBe(false);
    expect(parseToml(codexDisk)).toEqual({
      model: 'gpt-5',
      mcp_servers: {
        other: { command: 'echo' },
        bureauhaus: {
          command: 'node',
          args: ['/app/dist/index.js', 'mcp'],
        },
      },
    });

    const bomOnlyPath = path.join(homeDir, 'bom-only.json');
    await fs.writeFile(bomOnlyPath, '\uFEFF', 'utf8');
    const bomOnlyRes = await writeClientMcpConfig('antigravity', {
      targetPath: bomOnlyPath,
      cliEntryPath: '/app/dist/index.js',
    });
    expect(bomOnlyRes.merged).toBe(false);
    const bomOnlyDisk = await fs.readFile(bomOnlyPath, 'utf8');
    expect(bomOnlyDisk.startsWith('\uFEFF')).toBe(false);
    expect(JSON.parse(bomOnlyDisk)).toEqual({
      mcpServers: {
        bureauhaus: {
          command: 'node',
          args: ['/app/dist/index.js', 'mcp'],
        },
      },
    });
  });

  it('generates stdio remote-bridge configs when bridge=true across all clients and fails closed on invalid options', () => {
    const antigravityBridge = JSON.parse(
      generateClientMcpConfig('antigravity', {
        serverUrl: 'https://vps.example.com',
        bridge: true,
        repoPath: '/work/repo',
        project: 'my-proj',
        bearerToken: 'tok-bridge-1',
        syncPolicy: true,
        attestationSecret: 'sec-123',
      }),
    ) as { mcpServers: { bureauhaus: { command: string; args: string[] } } };

    expect(antigravityBridge.mcpServers.bureauhaus).toEqual({
      command: 'bureauhaus',
      args: [
        'mcp',
        '--remote',
        'https://vps.example.com/mcp',
        '--repo',
        '/work/repo',
        '--project',
        'my-proj',
        '--token',
        'tok-bridge-1',
        '--sync-policy',
        '--attestation-secret',
        'sec-123',
      ],
    });

    const codexBridgeToml = generateClientMcpConfig('codex', {
      serverUrl: 'https://vps.example.com/team/',
      bridge: true,
      cliEntryPath: '/opt/b8s/dist/index.js',
      repoPath: '/work/repo',
    });
    const codexBridge = parseToml(codexBridgeToml) as {
      mcp_servers: { bureauhaus: { command: string; args: string[] } };
    };
    expect(codexBridge.mcp_servers.bureauhaus).toEqual({
      command: 'node',
      args: [
        '/opt/b8s/dist/index.js',
        'mcp',
        '--remote',
        'https://vps.example.com/team/mcp',
        '--repo',
        '/work/repo',
      ],
    });

    expect(() =>
      generateClientMcpConfig('claude', { bridge: true }),
    ).toThrow(/--bridge requires --server-url/i);

    expect(() =>
      generateClientMcpConfig('gemini', {
        serverUrl: 'https://vps.example.com',
        bridge: true,
        dbPath: '/tmp/bh.db',
      }),
    ).toThrow(/Cannot specify --db with --bridge/i);
  });
});
