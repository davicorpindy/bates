import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from './index.js';
import { runServiceCommand } from './service-cli.js';
import {
  discoverTailscaleStatus,
  parseTailscaleStatusJson,
  resolveTailscaleServeNetworkOptions,
} from './tailscale.js';

const tempDirs: string[] = [];
const originalProjectsFile = process.env.BATES_PROJECTS_FILE;
const originalAuthTokenDir = process.env.BATES_AUTH_TOKEN_DIR;

async function makeTempDir(prefix = 'bates-tailscale-cli-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(async () => {
  const regDir = await makeTempDir('bates-ts-reg-');
  process.env.BATES_PROJECTS_FILE = path.join(regDir, 'projects.json');
  process.env.BATES_AUTH_TOKEN_DIR = path.join(regDir, 'auth');
});

afterEach(async () => {
  if (originalProjectsFile === undefined) {
    delete process.env.BATES_PROJECTS_FILE;
  } else {
    process.env.BATES_PROJECTS_FILE = originalProjectsFile;
  }
  if (originalAuthTokenDir === undefined) {
    delete process.env.BATES_AUTH_TOKEN_DIR;
  } else {
    process.env.BATES_AUTH_TOKEN_DIR = originalAuthTokenDir;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

const SAMPLE_TAILSCALE_JSON = JSON.stringify({
  BackendState: 'Running',
  Self: {
    HostName: 'studio-mac',
    DNSName: 'studio-mac.tailnet-demo.ts.net.',
    TailscaleIPs: ['100.64.42.10', 'fd7a:115c:a1e0::42'],
  },
  CurrentTailnet: {
    Name: 'demo@example.com',
    MagicDNSEnabled: true,
  },
  Peer: {
    peer1: {
      HostName: 'iphone',
      DNSName: 'iphone.tailnet-demo.ts.net.',
      TailscaleIPs: ['100.64.42.99'],
      Online: true,
    },
  },
});

describe('@bates/cli --tailscale discovery, serve & service install', () => {
  it('parses tailscale status --json and resolves network options safely', async () => {
    const status = await discoverTailscaleStatus(async () => ({
      exitCode: 0,
      stdout: SAMPLE_TAILSCALE_JSON,
      stderr: '',
    }));

    expect(status.ipv4).toBe('100.64.42.10');
    expect(status.dnsName).toBe('studio-mac.tailnet-demo.ts.net');
    expect(status.magicDnsEnabled).toBe(true);
    expect(status.primaryHost).toBe('studio-mac.tailnet-demo.ts.net');
    expect(status.allowedHosts).toEqual([
      '100.64.42.10',
      'studio-mac.tailnet-demo.ts.net',
    ]);
    expect(status.peers).toHaveLength(1);
    expect(status.peers[0]?.hostname).toBe('iphone');

    const netOpts = resolveTailscaleServeNetworkOptions({
      explicitAllowHost: ['custom.internal'],
      tailscale: status,
    });
    expect(netOpts.host).toBe('0.0.0.0');
    expect(netOpts.allowNonLoopback).toBe(true);
    expect(netOpts.requireAuthRead).toBe(true);
    expect(netOpts.allowedHosts).toEqual([
      'custom.internal',
      '100.64.42.10',
      'studio-mac.tailnet-demo.ts.net',
    ]);
    expect(netOpts.qrHost).toBe('studio-mac.tailnet-demo.ts.net');

    expect(() =>
      parseTailscaleStatusJson(JSON.stringify({ BackendState: 'Stopped' })),
    ).toThrow(/not running/i);
  });

  it('starts b8s serve --tailscale with mocked Tailscale discovery, prints mobile QR, and enforces Host/cookie auth', async () => {
    const workDir = await makeTempDir();
    await runCli(['init', '--dir', workDir, '--name', 'Tailscale Test'], { cwd: workDir });

    const abortController = new AbortController();
    const stdout: string[] = [];
    const stderr: string[] = [];

    const servePromise = runCli(
      ['serve', '--port', '0', '--tailscale', '--db', path.join(workDir, '.bates', 'bates.db')],
      {
        cwd: workDir,
        stdout: (line) => {
          stdout.push(line);
        },
        stderr: (line) => {
          stderr.push(line);
        },
        signal: abortController.signal,
        tailscaleDiscover: async () => parseTailscaleStatusJson(SAMPLE_TAILSCALE_JSON),
      },
    );

    // Wait until mobile_qr_url line is printed
    const deadline = Date.now() + 5000;
    while (
      Date.now() < deadline &&
      !stdout.some((line) => line.includes('mobile_qr_url:'))
    ) {
      await new Promise((r) => setTimeout(r, 25));
    }

    const fullOut = stdout.join('\n');
    expect(stderr).toEqual([]);
    expect(fullOut).toContain('tailscale: http://studio-mac.tailnet-demo.ts.net:');
    expect(fullOut).toContain('allowed_hosts: 100.64.42.10,studio-mac.tailnet-demo.ts.net');
    expect(fullOut).toMatch(/[█▀▄]/);

    const qrLine = stdout.find((line) => line.includes('mobile_qr_url:'))!;
    const urlMatch = /(http:\/\/\S+)/.exec(qrLine);
    expect(urlMatch).not.toBeNull();
    const qrUrl = new URL(urlMatch![1]!);
    const port = Number(qrUrl.port);
    expect(qrUrl.hostname).toBe('studio-mac.tailnet-demo.ts.net');

    // Verify Host allowlist + single-use QR cookie exchange over real TCP socket
    const evilHostStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'GET',
          path: `${qrUrl.pathname}${qrUrl.search}`,
          headers: { Host: `attacker.evil:${String(port)}` },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(evilHostStatus).toBe(403);

    const qrRedeem = await new Promise<{ status: number; cookie: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'GET',
          path: `${qrUrl.pathname}${qrUrl.search}`,
          headers: { Host: `studio-mac.tailnet-demo.ts.net:${String(port)}` },
        },
        (res) => {
          res.resume();
          const sc = res.headers['set-cookie'];
          resolve({
            status: res.statusCode ?? 0,
            cookie: Array.isArray(sc) ? (sc[0] ?? '') : (sc ?? ''),
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(qrRedeem.status).toBe(302);
    expect(qrRedeem.cookie).toContain('bates_session=');
    expect(qrRedeem.cookie).toContain('HttpOnly');

    abortController.abort();
    const exitCode = await servePromise;
    expect(exitCode).toBe(0);
  });

  it('includes --tailscale in b8s service install --tailscale --dry-run definition', async () => {
    const homeDir = await makeTempDir('bates-ts-svc-');
    const stdout: string[] = [];
    const stderr: string[] = [];

    const code = await runServiceCommand(
      ['install', '--tailscale', '--dry-run', '--port', '8899'],
      {
        platform: 'linux',
        homeDir,
        cwd: homeDir,
        cliEntryPath: '/opt/bates/dist/index.js',
        nodeExecPath: '/usr/local/bin/node',
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
        tailscaleDiscover: async () => parseTailscaleStatusJson(SAMPLE_TAILSCALE_JSON),
      },
    );

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    const out = stdout.join('\n');
    expect(out).toContain('--host 0.0.0.0');
    expect(out).toContain('--tailscale');

    const installStdout: string[] = [];
    const installCode = await runServiceCommand(
      ['install', '--tailscale', '--port', '8899'],
      {
        platform: 'linux',
        homeDir,
        cwd: homeDir,
        cliEntryPath: '/opt/bates/dist/index.js',
        nodeExecPath: '/usr/local/bin/node',
        execRunner: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        stdout: (line) => installStdout.push(line),
        stderr: (line) => stderr.push(line),
        tailscaleDiscover: async () => parseTailscaleStatusJson(SAMPLE_TAILSCALE_JSON),
      },
    );
    expect(installCode).toBe(0);
    const installOut = installStdout.join('\n');
    expect(installOut).toContain('tailscale: http://studio-mac.tailnet-demo.ts.net:8899/');
    expect(installOut).toContain('allowed_hosts: 100.64.42.10,studio-mac.tailnet-demo.ts.net');
  });
});
