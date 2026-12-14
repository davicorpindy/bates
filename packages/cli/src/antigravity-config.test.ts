import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import {
  generateClientMcpConfig,
  type SupportedClient,
} from './antigravity-config.js';

describe('@bureauhaus/cli antigravity-config generator', () => {
  it('generates Antigravity mcp_config.json using serverUrl and Bearer header', () => {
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

  it('generates Antigravity default serverUrl when options are empty and stdio when dbPath is provided', () => {
    const defaultRaw = generateClientMcpConfig('antigravity', {});
    const defaultParsed = JSON.parse(defaultRaw) as {
      mcpServers: { bureauhaus: { serverUrl?: string } };
    };
    expect(defaultParsed.mcpServers.bureauhaus.serverUrl).toBe(
      'http://127.0.0.1:8767/mcp',
    );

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

  it('validates client and serverUrl boundaries deterministically', () => {
    expect(() =>
      generateClientMcpConfig('antigravity', {
        serverUrl: 'ftp://127.0.0.1:8767/mcp',
      }),
    ).toThrow(/protocol/i);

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
});
