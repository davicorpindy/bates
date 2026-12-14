import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  DEFAULT_DITHER_CELL_SIZE,
  DEFAULT_DITHER_DURATION_MS,
  DITHER_MIDPOINT_FLIP,
  clampDitherDpr,
  defaultDitherScheduler,
  detectTransitionCelebrationKeys,
  renderDitherFrame,
  resolveDitherTransitionAction,
  shouldReduceMotion,
  type CelebrationTarget,
  type DitherPattern,
  type DitherQueueScheduler,
  type DitherTransitionAction,
  type DitherTrigger,
} from './dither-engine.js';

export type DitherTransitionPhase = 'idle' | 'pending' | 'flipped';

export interface DitherTransitionRenderState {
  phase: DitherTransitionPhase;
  trigger: DitherTrigger | null;
  isTransitioning: boolean;
}

export interface DitherTransitionProps {
  trigger: DitherTrigger | null;
  activeKey: string | number;
  animateOnMount?: boolean | undefined;
  from?: ReactNode | undefined;
  to?: ReactNode | undefined;
  children?:
    | ReactNode
    | ((state: DitherTransitionRenderState) => ReactNode)
    | undefined;
  department?: string | undefined;
  pattern?: DitherPattern | undefined;
  fringe?: boolean | undefined;
  durationMs?: number | undefined;
  cellSize?: number | undefined;
  reducedMotion?: boolean | undefined;
  scheduler?: DitherQueueScheduler | undefined;
  onResolve?: (() => void) | undefined;
  className?: string | undefined;
}

interface ActiveWaveDescriptor {
  id: number;
  key: string | number;
  trigger: DitherTrigger;
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function DitherTransition({
  trigger,
  activeKey,
  animateOnMount = false,
  from,
  to,
  children,
  department,
  pattern = 'bayer4',
  fringe = true,
  durationMs = DEFAULT_DITHER_DURATION_MS,
  cellSize = DEFAULT_DITHER_CELL_SIZE,
  reducedMotion,
  scheduler = defaultDitherScheduler,
  onResolve,
  className,
}: DitherTransitionProps) {
  const [osReducedMotion, setOsReducedMotion] = useState<boolean>(() =>
    shouldReduceMotion(),
  );
  const effectiveReducedMotion = reducedMotion ?? osReducedMotion;

  useEffect(() => {
    if (
      reducedMotion !== undefined ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }

    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    setOsReducedMotion(mediaQuery.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setOsReducedMotion(event.matches);
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }

    return undefined;
  }, [reducedMotion]);

  const [mountAction] = useState<DitherTransitionAction>(() =>
    animateOnMount
      ? resolveDitherTransitionAction({
          trigger,
          prevKey: activeKey,
          nextKey: activeKey,
          reducedMotion: effectiveReducedMotion,
          durationMs,
          animateOnMount: true,
        })
      : { kind: 'none' },
  );

  const [trackedKey, setTrackedKey] = useState<string | number>(activeKey);
  const [waveCounter, setWaveCounter] = useState(() =>
    mountAction.kind === 'animate' ? 1 : 0,
  );
  const [activeWave, setActiveWave] = useState<ActiveWaveDescriptor | null>(() =>
    mountAction.kind === 'animate'
      ? { id: 1, key: activeKey, trigger: mountAction.trigger }
      : null,
  );
  const [isFlipped, setIsFlipped] = useState(false);
  const [heldFromNode, setHeldFromNode] = useState<ReactNode | undefined>(undefined);
  const [pendingReducedResolveId, setPendingReducedResolveId] = useState(() =>
    mountAction.kind === 'instant_resolve' && mountAction.shouldCallOnResolve
      ? 1
      : 0,
  );

  if (trackedKey !== activeKey) {
    const action = resolveDitherTransitionAction({
      trigger,
      prevKey: trackedKey,
      nextKey: activeKey,
      reducedMotion: effectiveReducedMotion,
      durationMs,
    });

    setTrackedKey(activeKey);

    if (action.kind === 'animate') {
      const nextWaveId = waveCounter + 1;
      setWaveCounter(nextWaveId);
      setActiveWave({
        id: nextWaveId,
        key: activeKey,
        trigger: action.trigger,
      });
      setIsFlipped(false);
      setHeldFromNode(undefined);
    } else if (action.kind === 'instant_resolve') {
      setActiveWave(null);
      setIsFlipped(false);
      setHeldFromNode(undefined);
      if (action.shouldCallOnResolve) {
        setPendingReducedResolveId((prev) => prev + 1);
      }
    }
  } else if (effectiveReducedMotion && activeWave !== null) {
    setActiveWave(null);
    setIsFlipped(false);
    setHeldFromNode(undefined);
    if (!isFlipped) {
      setPendingReducedResolveId((prev) => prev + 1);
    }
  }

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastIdleNodeRef = useRef<ReactNode>(
    typeof children === 'function' ? undefined : children,
  );
  const handledReducedResolveIdRef = useRef(0);

  const onResolveRef = useRef(onResolve);
  const departmentRef = useRef(department);
  const patternRef = useRef(pattern);
  const fringeRef = useRef(fringe);
  const durationMsRef = useRef(durationMs);
  const cellSizeRef = useRef(cellSize);

  useEffect(() => {
    onResolveRef.current = onResolve;
    departmentRef.current = department;
    patternRef.current = pattern;
    fringeRef.current = fringe;
    durationMsRef.current = durationMs;
    cellSizeRef.current = cellSize;
  });

  useEffect(() => {
    if ((activeWave === null || isFlipped) && typeof children !== 'function') {
      lastIdleNodeRef.current = children;
    }
  }, [activeWave, isFlipped, children]);

  useIsomorphicLayoutEffect(() => {
    if (
      activeWave !== null &&
      !isFlipped &&
      heldFromNode === undefined &&
      from === undefined &&
      to === undefined &&
      typeof children !== 'function'
    ) {
      setHeldFromNode(lastIdleNodeRef.current);
    }
  }, [activeWave, isFlipped, heldFromNode, from, to, children]);

  useEffect(() => {
    if (pendingReducedResolveId > handledReducedResolveIdRef.current) {
      handledReducedResolveIdRef.current = pendingReducedResolveId;
      onResolveRef.current?.();
    }
  }, [pendingReducedResolveId]);

  useEffect(() => {
    if (activeWave === null) {
      return;
    }

    const waveId = activeWave.id;
    const waveTrigger = activeWave.trigger;
    let effectDisposed = false;
    let rafId: number | null = null;
    let startTime: number | null = null;
    let pausedAt: number | null = null;
    let hasFlippedLocally = false;

    const stopRaf = (): void => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
    };

    const clearCanvas = (): void => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const flipStateOnce = (): void => {
      if (hasFlippedLocally || effectDisposed) return;
      hasFlippedLocally = true;
      setIsFlipped(true);
      onResolveRef.current?.();
    };

    const step = (now: number): void => {
      if (effectDisposed) return;

      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        pausedAt = now;
        rafId = null;
        return;
      }

      if (startTime === null) {
        startTime = now;
      }

      const duration = Math.max(1, durationMsRef.current);
      const progress = Math.min(1, Math.max(0, (now - startTime) / duration));

      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (container && canvas) {
        const rect = container.getBoundingClientRect();
        const width =
          container.clientWidth > 0
            ? container.clientWidth
            : Math.round(rect.width);
        const height =
          container.clientHeight > 0
            ? container.clientHeight
            : Math.round(rect.height);

        if (width > 0 && height > 0) {
          const dpr = clampDitherDpr(
            typeof window !== 'undefined' ? window.devicePixelRatio : 1,
          );
          const pixelWidth = Math.max(1, Math.round(width * dpr));
          const pixelHeight = Math.max(1, Math.round(height * dpr));

          if (
            canvas.width !== pixelWidth ||
            canvas.height !== pixelHeight
          ) {
            canvas.width = pixelWidth;
            canvas.height = pixelHeight;
          }

          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            renderDitherFrame(ctx, width, height, progress, {
              department: departmentRef.current,
              trigger: waveTrigger,
              pattern: patternRef.current,
              fringe: fringeRef.current,
              cellSize: cellSizeRef.current,
            });
          }
        }
      }

      if (!hasFlippedLocally && progress >= DITHER_MIDPOINT_FLIP) {
        flipStateOnce();
      }

      if (progress < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        rafId = null;
        clearCanvas();
        releaseSlot?.();
        setActiveWave((current) => (current?.id === waveId ? null : current));
      }
    };

    const handleVisibilityChange = (): void => {
      if (effectDisposed || typeof document === 'undefined') return;

      if (document.visibilityState === 'hidden') {
        if (pausedAt === null && startTime !== null) {
          pausedAt = performance.now();
        }
        stopRaf();
        return;
      }

      if (document.visibilityState === 'visible' && pausedAt !== null) {
        const resumeNow = performance.now();
        if (startTime !== null) {
          startTime += resumeNow - pausedAt;
        } else {
          startTime = resumeNow;
        }
        pausedAt = null;
        if (rafId === null && typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(step);
        }
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    let releaseSlot: (() => void) | null = null;

    const cancelSchedule = scheduler.enqueue(
      (release) => {
        releaseSlot = release;
        if (effectDisposed) {
          release();
          return;
        }

        if (typeof requestAnimationFrame !== 'function') {
          flipStateOnce();
          release();
          setActiveWave((current) => (current?.id === waveId ? null : current));
          return;
        }

        const now = performance.now();
        startTime = now;

        if (
          typeof document !== 'undefined' &&
          document.visibilityState === 'hidden'
        ) {
          pausedAt = now;
          return;
        }

        rafId = requestAnimationFrame(step);
      },
      () => {
        if (effectDisposed) return;
        stopRaf();
        clearCanvas();
        flipStateOnce();
        setActiveWave((current) => (current?.id === waveId ? null : current));
      },
    );

    return () => {
      effectDisposed = true;
      stopRaf();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      clearCanvas();
      cancelSchedule();
    };
  }, [activeWave, scheduler]);

  const phase: DitherTransitionPhase =
    activeWave === null ? 'idle' : isFlipped ? 'flipped' : 'pending';
  const showCanvas = activeWave !== null && !effectiveReducedMotion;
  const hasFromTo = from !== undefined || to !== undefined;

  let content: ReactNode;
  if (typeof children === 'function') {
    content = children({
      phase,
      trigger,
      isTransitioning: activeWave !== null,
    });
  } else if (hasFromTo) {
    if (activeWave !== null && !isFlipped) {
      content = from ?? children ?? null;
    } else if (trigger !== null) {
      content = to ?? children ?? from ?? null;
    } else {
      content = from ?? children ?? to ?? null;
    }
  } else if (activeWave !== null && !isFlipped && heldFromNode !== undefined) {
    content = heldFromNode;
  } else {
    content = children ?? null;
  }

  const rootClassName = className ? `relative ${className}` : 'relative';

  return (
    <div
      ref={containerRef}
      className={rootClassName}
      data-dither-phase={phase}
      data-dither-trigger={trigger ?? 'none'}
      data-dither-fringe={fringe ? 'on' : 'off'}
    >
      {content}
      {showCanvas ? (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 h-full w-full rounded-[inherit]"
        />
      ) : null}
    </div>
  );
}

/**
 * Track prior entity states across renders so only genuine transitions into a
 * celebratory target state trigger `animateOnMount` waves (never initial mount).
 */
export function useCelebrationKeys(
  targets: ReadonlyArray<CelebrationTarget>,
  shouldCelebrate: (prevState: string | undefined, nextState: string) => boolean,
): {
  isCelebrating: (key: string) => boolean;
  resolveCelebration: (key: string) => void;
  resetBaseline: (nextEntries: ReadonlyArray<{ id: string; state: string }>) => void;
} {
  const prevStatesRef = useRef<Map<string, string> | null>(null);
  if (prevStatesRef.current === null) {
    prevStatesRef.current = new Map(targets.map((t) => [t.id, t.state]));
  }

  const [celebratingKeys, setCelebratingKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const resolvedBeforeCommitRef = useRef<Set<string>>(new Set());

  const newlyTriggeredKeys = detectTransitionCelebrationKeys(
    prevStatesRef.current,
    targets,
    shouldCelebrate,
  );
  const activeKeySet = useMemo(() => {
    if (newlyTriggeredKeys.length === 0) {
      return celebratingKeys;
    }
    const merged = new Set(celebratingKeys);
    for (const key of newlyTriggeredKeys) {
      merged.add(key);
    }
    return merged;
  }, [celebratingKeys, newlyTriggeredKeys]);

  useEffect(() => {
    const nextStates = new Map<string, string>();
    const validKeySet = new Set<string>();
    for (const target of targets) {
      nextStates.set(target.id, target.state);
      validKeySet.add(target.celebrationKey);
    }
    prevStatesRef.current = nextStates;

    const newlySet = new Set(newlyTriggeredKeys);
    for (const resolvedKey of Array.from(resolvedBeforeCommitRef.current)) {
      if (!newlySet.has(resolvedKey)) {
        resolvedBeforeCommitRef.current.delete(resolvedKey);
      }
    }

    if (newlyTriggeredKeys.length > 0 || celebratingKeys.size > 0) {
      setCelebratingKeys((prev) => {
        let changed = false;
        const next = new Set<string>();
        for (const existing of prev) {
          if (validKeySet.has(existing)) {
            next.add(existing);
          } else {
            changed = true;
          }
        }
        for (const added of newlyTriggeredKeys) {
          if (!resolvedBeforeCommitRef.current.has(added) && !next.has(added)) {
            next.add(added);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  });

  const isCelebrating = useCallback(
    (key: string): boolean => activeKeySet.has(key),
    [activeKeySet],
  );

  const resolveCelebration = useCallback((key: string): void => {
    resolvedBeforeCommitRef.current.add(key);
    setCelebratingKeys((prev) => {
      if (!prev.has(key)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const resetBaseline = useCallback(
    (nextEntries: ReadonlyArray<{ id: string; state: string }>): void => {
      prevStatesRef.current = new Map(nextEntries.map((e) => [e.id, e.state]));
      resolvedBeforeCommitRef.current.clear();
      setCelebratingKeys((prev) => (prev.size === 0 ? prev : new Set()));
    },
    [],
  );

  return { isCelebrating, resolveCelebration, resetBaseline };
}
