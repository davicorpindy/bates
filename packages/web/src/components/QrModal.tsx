import { useCallback, useEffect, useMemo, useState } from 'react';
import { encodeQrMatrix } from '@bates/core/qr';
import { Check, ClipboardCopy, QrCode, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { ApiRequestError, type QrHandoffResponse, requestQrHandoff } from '../api/client.js';
import type { AuthRecoveryController } from '../hooks/useAuthRecovery.js';

export interface QrSvgProps {
  value: string;
  moduleSize?: number | undefined;
  quietZone?: number | undefined;
}

/**
 * Pure-React SVG QR matrix renderer powered by `@bates/core/qr` (zero `dangerouslySetInnerHTML`).
 */
export function QrSvg({ value, moduleSize = 6, quietZone = 4 }: QrSvgProps) {
  const { viewSize, pathData } = useMemo(() => {
    const matrix = encodeQrMatrix(value);
    const totalModules = matrix.length + quietZone * 2;
    const size = totalModules * moduleSize;
    const commands: string[] = [];
    for (let r = 0; r < matrix.length; r += 1) {
      for (let c = 0; c < matrix.length; c += 1) {
        if (matrix[r]?.[c]) {
          const x = (c + quietZone) * moduleSize;
          const y = (r + quietZone) * moduleSize;
          commands.push(
            `M${String(x)},${String(y)}h${String(moduleSize)}v${String(moduleSize)}h-${String(moduleSize)}z`,
          );
        }
      }
    }
    return { viewSize: size, pathData: commands.join('') };
  }, [moduleSize, quietZone, value]);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${String(viewSize)} ${String(viewSize)}`}
      width={viewSize}
      height={viewSize}
      shapeRendering="crispEdges"
      role="img"
      aria-label="Mobile login QR code"
      className="h-52 w-52 rounded border border-[var(--bh-border-hairline)] bg-white"
    >
      <rect width={viewSize} height={viewSize} fill="#ffffff" />
      <path d={pathData} fill="#111318" />
    </svg>
  );
}

export interface QrModalProps {
  apiBaseUrl: string;
  executeWithAuthRecovery: AuthRecoveryController['executeWithAuthRecovery'];
  initialHandoff?: QrHandoffResponse | null | undefined;
  onClose: () => void;
}

export function QrModal({
  apiBaseUrl,
  executeWithAuthRecovery,
  initialHandoff = null,
  onClose,
}: QrModalProps) {
  const [handoff, setHandoff] = useState<QrHandoffResponse | null>(initialHandoff);
  const [customHost, setCustomHost] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const mintNewCode = useCallback(
    async (hostOverride?: string) => {
      setLoading(true);
      setError(null);
      try {
        const trimmedHost = hostOverride?.trim();
        const res = await executeWithAuthRecovery(
          (token) =>
            requestQrHandoff(apiBaseUrl, token, {
              ...(trimmedHost ? { host: trimmedHost } : {}),
            }),
          {
            authPromptNotice:
              'Enter your Bates Bearer token to mint a single-use mobile QR handoff code.',
          },
        );
        setHandoff(res);
      } catch (err) {
        if (!(err instanceof ApiRequestError && err.statusCode === 401)) {
          setError(err instanceof Error ? err.message : 'Failed to generate QR handoff');
        }
      } finally {
        setLoading(false);
      }
    },
    [apiBaseUrl, executeWithAuthRecovery],
  );

  useEffect(() => {
    if (!initialHandoff) {
      void mintNewCode();
    }
  }, [initialHandoff, mintNewCode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCopy = async () => {
    if (!handoff) return;
    try {
      await navigator.clipboard?.writeText(handoff.url);
    } catch {
      // Ignore clipboard API failure
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Mobile QR Login"
      data-testid="mobile-qr-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-md space-y-4 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-5 text-xs shadow-2xl"
        style={{ fontFamily: 'var(--bh-font-mono)' }}
      >
        <div className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] pb-2.5">
          <div className="flex items-center gap-2">
            <QrCode className="h-4 w-4 text-[#2bb3a3]" />
            <span className="text-sm font-semibold text-[var(--bh-text-primary)]">
              Mobile QR Handoff
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Mobile QR modal"
            className="rounded p-1 text-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-[11px] leading-relaxed text-[var(--bh-text-secondary)]">
          Scan with your phone on Tailscale or LAN. Exchanges a short-lived, single-use code for
          an <code className="text-[var(--bh-text-primary)]">HttpOnly</code> session cookie without
          exposing your Bearer token.
        </p>

        {error && (
          <div className="rounded border border-[rgba(224,122,99,0.5)] bg-[rgba(224,122,99,0.12)] px-3 py-2 text-[11px] text-[#e07a63]">
            {error}
          </div>
        )}

        <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-4">
          {loading && !handoff ? (
            <div className="flex h-52 w-52 items-center justify-center text-[var(--bh-text-muted)]">
              Minting single-use code...
            </div>
          ) : handoff ? (
            <>
              <QrSvg value={handoff.url} />
              <div className="flex w-full items-center justify-between gap-2 text-[10px] text-[var(--bh-text-muted)]">
                <span className="inline-flex items-center gap-1 text-[#2bb3a3]">
                  <ShieldCheck className="h-3 w-3" />
                  Host: {handoff.host}
                </span>
                <span>Expires: {handoff.expires_at.slice(11, 19)}Z</span>
              </div>
              <div className="flex w-full items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={handoff.url}
                  aria-label="Single-use QR handoff URL"
                  className="min-w-0 flex-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-[10px] text-[var(--bh-text-secondary)]"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1 text-[10px] text-[var(--bh-text-primary)] hover:border-[var(--bh-dept-core)]"
                >
                  {copied ? <Check className="h-3 w-3 text-[#2bb3a3]" /> : <ClipboardCopy className="h-3 w-3" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </>
          ) : null}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void mintNewCode(customHost);
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={customHost}
            onChange={(e) => setCustomHost(e.target.value)}
            placeholder="Optional Tailscale/LAN host override..."
            aria-label="Optional host override"
            className="min-w-0 flex-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-[11px] text-[var(--bh-text-primary)] outline-none focus:border-[var(--bh-dept-core)]"
          />
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-1 rounded border border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.16)] px-3 py-1 text-[11px] font-medium text-[var(--bh-text-primary)] hover:bg-[rgba(43,179,163,0.26)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            New Code
          </button>
        </form>
      </div>
    </div>
  );
}
