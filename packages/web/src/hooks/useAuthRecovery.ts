import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError, fetchLocalAuthToken } from '../api/client.js';

export const STORAGE_AUTH_TOKEN_KEY = 'bureauhaus.auth_token';
export const HOSTED_AUTH_REQUIRED_NOTICE =
  'This hosted Bureauhaus instance requires a Bearer token. Enter your BUREAUHAUS_TOKEN to authenticate.';

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set([
  '127.0.0.1',
  'localhost',
  '[::1]',
  '::1',
]);

export interface WindowLocationLike {
  hostname?: string | undefined;
  origin?: string | undefined;
}

export interface StorageLike {
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface AuthRecoveryOptions {
  authToken: string;
  setAuthToken: (token: string) => void;
  apiBaseUrl: string;
  onNotice?: ((notice: string | null) => void) | undefined;
  onOpenAuthModal?: ((notice?: string) => void) | undefined;
  windowLocation?: WindowLocationLike | null | undefined;
  storage?: StorageLike | null | undefined;
  fetchToken?: ((baseUrl: string) => Promise<string>) | undefined;
  requireAuthRead?: boolean | (() => boolean) | undefined;
}

export interface AuthRecoveryExecuteOptions {
  authPromptNotice?: string | undefined;
}

export interface AuthRecoveryController {
  recoverLocalToken: () => Promise<string | null>;
  executeWithAuthRecovery: <T>(
    operation: (token: string) => Promise<T>,
    options?: AuthRecoveryExecuteOptions,
  ) => Promise<T>;
}

export interface UseAuthRecoveryResult extends AuthRecoveryController {
  recovering: boolean;
}

function isLoopbackHostname(rawHostname: string): boolean {
  const normalized = rawHostname.trim().toLowerCase();
  return LOOPBACK_HOSTNAMES.has(normalized);
}

function resolveHostnameFromLocation(
  locationLike: WindowLocationLike | null | undefined,
): string | null {
  if (!locationLike) {
    return null;
  }
  const hostname = locationLike.hostname?.trim();
  if (hostname !== undefined && hostname.length > 0) {
    return hostname;
  }
  const origin = locationLike.origin?.trim();
  if (origin !== undefined && origin.length > 0) {
    try {
      return new URL(origin).hostname;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Returns true only when `apiBaseUrl` resolves to a loopback HTTP(S) origin
 * (`127.0.0.1`, `localhost`, `[::1]`) or when an empty/same-origin relative URL
 * is evaluated on a loopback page origin.
 */
export function isLoopbackApiOrigin(
  apiBaseUrl: string,
  windowLocation?: WindowLocationLike | null,
): boolean {
  const trimmed = apiBaseUrl.trim();
  const effectiveLocation =
    windowLocation !== undefined
      ? windowLocation
      : typeof window !== 'undefined'
        ? window.location
        : null;

  if (trimmed.length === 0 || trimmed.startsWith('/')) {
    const pageHost = resolveHostnameFromLocation(effectiveLocation);
    return pageHost !== null && isLoopbackHostname(pageHost);
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function persistAuthToken(
  token: string,
  storage?: StorageLike | null,
): void {
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  if (!targetStorage) {
    return;
  }
  try {
    targetStorage.setItem(STORAGE_AUTH_TOKEN_KEY, token);
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function isUnauthorizedError(err: unknown): err is ApiRequestError {
  return err instanceof ApiRequestError && err.statusCode === 401;
}

function isHostedAuthRequired(options: AuthRecoveryOptions): boolean {
  const requireAuthRead =
    typeof options.requireAuthRead === 'function'
      ? options.requireAuthRead()
      : options.requireAuthRead === true;
  return (
    requireAuthRead ||
    !isLoopbackApiOrigin(options.apiBaseUrl, options.windowLocation)
  );
}

/**
 * Pure single-flight 401 auto-recovery controller, usable both inside React
 * hooks and standalone unit tests.
 */
export function createAuthRecoveryController(
  getOptions: () => AuthRecoveryOptions,
  onRecoveringChange?: (recovering: boolean) => void,
): AuthRecoveryController {
  let inFlightRecovery: Promise<string | null> | null = null;
  let latestTokenOverride: string | null = null;

  const recoverLocalToken = (): Promise<string | null> => {
    const current = getOptions();
    if (isHostedAuthRequired(current)) {
      return Promise.resolve(null);
    }

    if (inFlightRecovery !== null) {
      return inFlightRecovery;
    }

    onRecoveringChange?.(true);
    const fetchTokenFn = current.fetchToken ?? fetchLocalAuthToken;

    const promise = (async (): Promise<string | null> => {
      try {
        const nextToken = (await fetchTokenFn(current.apiBaseUrl)).trim();
        if (nextToken.length === 0) {
          return null;
        }
        const latest = getOptions();
        latestTokenOverride = nextToken;
        persistAuthToken(nextToken, latest.storage);
        latest.setAuthToken(nextToken);
        latest.onNotice?.(null);
        return nextToken;
      } catch {
        return null;
      } finally {
        inFlightRecovery = null;
        onRecoveringChange?.(false);
      }
    })();

    inFlightRecovery = promise;
    return promise;
  };

  const executeWithAuthRecovery = async <T>(
    operation: (token: string) => Promise<T>,
    execOptions?: AuthRecoveryExecuteOptions,
  ): Promise<T> => {
    const initial = getOptions();
    const initialToken =
      latestTokenOverride !== null && initial.authToken.length === 0
        ? latestTokenOverride
        : initial.authToken;

    try {
      return await operation(initialToken);
    } catch (err) {
      if (!isUnauthorizedError(err)) {
        throw err;
      }

      const latest = getOptions();
      if (isHostedAuthRequired(latest)) {
        const notice =
          execOptions?.authPromptNotice ?? HOSTED_AUTH_REQUIRED_NOTICE;
        latest.onNotice?.(notice);
        latest.onOpenAuthModal?.(notice);
        throw err;
      }

      const recoveredToken = await recoverLocalToken();
      if (recoveredToken === null || recoveredToken.length === 0) {
        const notice =
          execOptions?.authPromptNotice ??
          'Could not auto-sync the local bearer token. Run "bureauhaus token" and paste it below.';
        const afterFail = getOptions();
        afterFail.onNotice?.(notice);
        afterFail.onOpenAuthModal?.(notice);
        throw err;
      }

      try {
        return await operation(recoveredToken);
      } catch (retryErr) {
        if (isUnauthorizedError(retryErr)) {
          const notice =
            execOptions?.authPromptNotice ??
            'Synced local bearer token was rejected (401). Run "bureauhaus token" to verify.';
          const afterRetry = getOptions();
          afterRetry.onNotice?.(notice);
          afterRetry.onOpenAuthModal?.(notice);
        }
        throw retryErr;
      }
    }
  };

  return {
    recoverLocalToken,
    executeWithAuthRecovery,
  };
}

export function useAuthRecovery(
  options: AuthRecoveryOptions,
): UseAuthRecoveryResult {
  const [recovering, setRecovering] = useState(false);
  const optionsRef = useRef<AuthRecoveryOptions>(options);
  optionsRef.current = options;

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const controllerRef = useRef<AuthRecoveryController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createAuthRecoveryController(
      () => optionsRef.current,
      (nextRecovering) => {
        if (isMountedRef.current) {
          setRecovering(nextRecovering);
        }
      },
    );
  }

  const recoverLocalToken = useCallback(
    () => controllerRef.current!.recoverLocalToken(),
    [],
  );

  const executeWithAuthRecovery = useCallback(
    <T,>(
      operation: (token: string) => Promise<T>,
      execOptions?: AuthRecoveryExecuteOptions,
    ) => controllerRef.current!.executeWithAuthRecovery(operation, execOptions),
    [],
  );

  return {
    recovering,
    recoverLocalToken,
    executeWithAuthRecovery,
  };
}
