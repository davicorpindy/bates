import { execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface TailscalePeerInfo {
  hostname: string;
  dnsName: string | null;
  ipv4: string | null;
  online: boolean;
}

export interface TailscaleStatusInfo {
  ipv4: string;
  dnsName: string | null;
  magicDnsEnabled: boolean;
  primaryHost: string;
  allowedHosts: string[];
  peers: TailscalePeerInfo[];
}

export type TailscaleStatusProvider = () => Promise<TailscaleStatusInfo>;

export type TailscaleCommandRunner = (
  command: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

function normalizeDnsName(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim().replace(/\.+$/, '');
  return trimmed.length > 0 ? trimmed.toLowerCase() : null;
}

function pickIpv4(ips: unknown): string | null {
  if (!Array.isArray(ips)) {
    return null;
  }
  for (const item of ips) {
    if (typeof item === 'string' && net.isIPv4(item.trim())) {
      return item.trim();
    }
  }
  return null;
}

/**
 * Parses `tailscale status --json` output into validated Tailscale network details.
 */
export function parseTailscaleStatusJson(rawJson: string): TailscaleStatusInfo {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(
      `Failed to parse \`tailscale status --json\` output: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Invalid `tailscale status --json` payload: expected an object');
  }

  const root = parsed as Record<string, unknown>;
  const backendState = typeof root.BackendState === 'string' ? root.BackendState : 'Unknown';
  if (backendState !== 'Running') {
    throw new Error(
      `Tailscale is not running (BackendState: ${backendState}). Run \`tailscale up\` and retry.`,
    );
  }

  const selfObj =
    typeof root.Self === 'object' && root.Self !== null && !Array.isArray(root.Self)
      ? (root.Self as Record<string, unknown>)
      : null;
  if (!selfObj) {
    throw new Error('Invalid `tailscale status --json` payload: missing Self object');
  }

  const ipv4 = pickIpv4(selfObj.TailscaleIPs);
  if (!ipv4) {
    throw new Error(
      'No Tailscale IPv4 address found in `tailscale status --json` Self.TailscaleIPs',
    );
  }

  const dnsName = normalizeDnsName(selfObj.DNSName);
  const currentTailnet =
    typeof root.CurrentTailnet === 'object' &&
    root.CurrentTailnet !== null &&
    !Array.isArray(root.CurrentTailnet)
      ? (root.CurrentTailnet as Record<string, unknown>)
      : null;
  const magicDnsEnabled = Boolean(currentTailnet?.MagicDNSEnabled);

  const peers: TailscalePeerInfo[] = [];
  if (typeof root.Peer === 'object' && root.Peer !== null && !Array.isArray(root.Peer)) {
    for (const rawPeer of Object.values(root.Peer as Record<string, unknown>)) {
      if (typeof rawPeer !== 'object' || rawPeer === null || Array.isArray(rawPeer)) {
        continue;
      }
      const peerObj = rawPeer as Record<string, unknown>;
      const peerHost =
        typeof peerObj.HostName === 'string' ? peerObj.HostName.trim() : '';
      const peerDns = normalizeDnsName(peerObj.DNSName);
      const peerIp = pickIpv4(peerObj.TailscaleIPs);
      if (peerHost.length > 0 || peerDns || peerIp) {
        peers.push({
          hostname: peerHost || peerDns || peerIp || 'peer',
          dnsName: peerDns,
          ipv4: peerIp,
          online: peerObj.Online === true,
        });
      }
    }
  }

  const allowedHosts = Array.from(
    new Set([ipv4, ...(dnsName ? [dnsName] : [])]),
  );
  const primaryHost = magicDnsEnabled && dnsName ? dnsName : ipv4;

  return {
    ipv4,
    dnsName,
    magicDnsEnabled,
    primaryHost,
    allowedHosts,
    peers,
  };
}

async function defaultTailscaleRunner(
  command: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err) {
    const execErr = err as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      code?: number | string;
    };
    if (execErr.code === 'ENOENT') {
      throw new Error(
        'Tailscale CLI (`tailscale`) was not found on PATH. Install Tailscale or pass --host and --allow-host manually.',
      );
    }
    return {
      stdout: typeof execErr.stdout === 'string' ? execErr.stdout : '',
      stderr: typeof execErr.stderr === 'string' ? execErr.stderr : execErr.message,
      exitCode: typeof execErr.code === 'number' ? execErr.code : 1,
    };
  }
}

/**
 * Discovers the local Tailscale IPv4 address, MagicDNS hostname, and Tailnet peers
 * by invoking `tailscale status --json`.
 */
export async function discoverTailscaleStatus(
  runner: TailscaleCommandRunner = defaultTailscaleRunner,
): Promise<TailscaleStatusInfo> {
  const result = await runner('tailscale', ['status', '--json']);
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || 'unknown error';
    throw new Error(`\`tailscale status --json\` failed: ${detail}`);
  }
  return parseTailscaleStatusJson(result.stdout);
}

/**
 * Computes bind host, allowlist, and read-auth settings when `--tailscale` is enabled.
 */
export function resolveTailscaleServeNetworkOptions(input: {
  explicitHost?: string | undefined;
  envHost?: string | undefined;
  explicitAllowHost?: string[] | undefined;
  explicitRequireAuthRead?: boolean | undefined;
  tailscale: TailscaleStatusInfo;
}): {
  host: string;
  allowNonLoopback: boolean;
  allowedHosts: string[];
  requireAuthRead: boolean;
  qrHost: string;
} {
  const trimmedExplicitHost = input.explicitHost?.trim();
  const trimmedEnvHost = input.envHost?.trim();
  const host =
    trimmedExplicitHost && trimmedExplicitHost.length > 0
      ? trimmedExplicitHost
      : trimmedEnvHost && trimmedEnvHost.length > 0
        ? trimmedEnvHost
        : '0.0.0.0';

  const allowedHosts = Array.from(
    new Set([...(input.explicitAllowHost ?? []), ...input.tailscale.allowedHosts]),
  );

  return {
    host,
    allowNonLoopback: true,
    allowedHosts,
    requireAuthRead: input.explicitRequireAuthRead ?? true,
    qrHost: input.tailscale.primaryHost,
  };
}
