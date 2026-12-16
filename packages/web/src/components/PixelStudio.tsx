import { CrewEditor, CrewPortrait } from './CrewEditor.js';
import { IDENTITY_CHANGED, resolveRoleLabel } from '../studio/identity.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentIdentity,
  Artifact,
  BoardSnapshotOutput,
  Card,
  EventRecord,
  Lease,
} from '@bates/core';
import {
  Clock,
  Crown,
  FileCode2,
  GitBranch,
  Image as ImageIcon,
  Layers,
  LogOut,
  Maximize2,
  Minus,
  Moon,
  Pause,
  Play,
  Plus,
  Pencil,
  Sparkles,
  Sun,
  Sunrise,
  Sunset,
  Users,
  ZoomIn,
} from 'lucide-react';
import {
  type BoardCardView,
  buildProjectScopedUrl,
  computeLeaseCountdown,
} from '../api/client.js';
import {
  ISO_AVATAR_HEIGHT,
  ISO_AVATAR_WIDTH,
  renderIsoAvatarFrame,
} from '../studio/iso-avatars.js';
import { ISO_PROP_CATALOG } from '../studio/iso-props.js';
import {
  STUDIO_PALETTE,
  TIME_OF_DAY_PRESET_HOURS,
  type TimeOfDayPreset,
  drawPixelRect,
  getDepartmentRamp,
  getTimeOfDayLighting,
  hexWithAlpha,
} from '../studio/palette.js';
import {
  type StudioActorState,
  type StudioHitTarget,
  type StudioSimulation,
} from '../studio/renderer.js';
import {
  STUDIO_TICK_MS,
  attachStudioSimulation,
  detachStudioSimulation,
  getOrCreateStudioSimulation,
  getStudioViewState,
  resolveStudioViewKey,
  setStudioViewState,
  touchStudioSimulation,
} from '../studio/simulation-registry.js';

export type StudioZoomLevel = 'fit' | 1 | 1.5 | 2 | 3;

export interface PixelStudioProps {
  snapshot?: BoardSnapshotOutput | undefined;
  agents?: readonly AgentIdentity[] | undefined;
  cards?: readonly (BoardCardView | Card)[] | undefined;
  leases?: readonly Lease[] | undefined;
  artifacts?: readonly Artifact[] | undefined;
  artifactsByCard?: Readonly<Record<string, readonly Artifact[]>> | undefined;
  events?: readonly EventRecord[] | undefined;
  apiBaseUrl?: string | undefined;
  projectId?: string | null | undefined;
  isPreviewMode?: boolean | undefined;
  nowMs?: number | undefined;
  initialZoom?: StudioZoomLevel | undefined;
  initialHour?: number | undefined;
  onSelectCardId?: ((cardId: string) => void) | undefined;
  onReturnToBoard?: (() => void) | undefined;
  onRetireAgent?: ((agentId: string) => Promise<void>) | undefined;
  onRetireIdleAgents?: (() => Promise<void>) | undefined;
}

const EMPTY_SNAPSHOT: BoardSnapshotOutput = {
  counts: {
    backlog: 0,
    ready: 0,
    in_progress: 0,
    review: 0,
    blocked: 0,
    done: 0,
    archived: 0,
  },
  cards: [],
  ready_count: 0,
  active_agents: [],
  latest_event_seq: 0,
  truncated: false,
};

const NO_CARDS: readonly Card[] = [];
const ZOOM_PRESET_LEVELS: readonly (1 | 1.5 | 2 | 3)[] = [1, 1.5, 2, 3];
const MIN_MANUAL_ZOOM = 0.6;
const MAX_MANUAL_ZOOM = 4;
const PAN_DRAG_THRESHOLD_PX = 4;
const DEFAULT_VIEWPORT_SIZE = { width: 960, height: 560 } as const;
const PORTRAIT_SCALE = 4;
const PORTRAIT_WIDTH = ISO_AVATAR_WIDTH * PORTRAIT_SCALE;
const PORTRAIT_HEIGHT = (ISO_AVATAR_HEIGHT + 4) * PORTRAIT_SCALE;

function clampManualZoom(value: number): number {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.max(MIN_MANUAL_ZOOM, Math.min(MAX_MANUAL_ZOOM, value));
}

const LIGHTING_PRESET_BUTTONS: readonly {
  readonly id: TimeOfDayPreset;
  readonly label: string;
  readonly hour: number;
}[] = [
  { id: 'morning', label: 'Morning', hour: TIME_OF_DAY_PRESET_HOURS.morning },
  { id: 'daylight', label: 'Daylight', hour: TIME_OF_DAY_PRESET_HOURS.daylight },
  { id: 'golden_hour', label: 'Golden Hour', hour: TIME_OF_DAY_PRESET_HOURS.golden_hour },
  { id: 'midnight', label: 'Midnight', hour: TIME_OF_DAY_PRESET_HOURS.midnight },
];

function detectReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function formatHourClock(hourOfDay: number): string {
  const wrapped = ((hourOfDay % 24) + 24) % 24;
  const totalMinutes = Math.round(wrapped * 60) % (24 * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isBoardCardView(card: BoardCardView | Card): card is BoardCardView {
  return 'lease' in card || 'latest_artifact' in card;
}

function renderPresetIcon(id: TimeOfDayPreset) {
  switch (id) {
    case 'morning':
      return <Sunrise className="h-3.5 w-3.5" />;
    case 'daylight':
      return <Sun className="h-3.5 w-3.5" />;
    case 'golden_hour':
      return <Sunset className="h-3.5 w-3.5" />;
    case 'midnight':
      return <Moon className="h-3.5 w-3.5" />;
  }
}

const activity = {
  type: 'Building', read: 'Reviewing', walk: 'On the move',
  blocked: 'Blocked', idle: 'Available', celebrate: 'Completed',
};

const landmarks = new Map([
  ['sculpture', 'Foxfire · Guardian sculpture'], ['project-table', 'Worldbuilding table'],
  ['mural-1', 'Concept art · Ember Peaks'], ['mural-2', 'Concept art · Lunar Vale'],
]);

function crewRole(actor: StudioActorState): string {
  return actor.role === 'pm' ? 'Project lead' : actor.role === 'subagent' ? 'Subagent' : 'Agent';
}

function isRetirableIdleActor(actor: StudioActorState): boolean {
  return (
    !actor.isDefaultCrew &&
    actor.status === 'idle' &&
    !actor.currentCard &&
    !actor.activeLease
  );
}

export function PixelStudio({
  snapshot = EMPTY_SNAPSHOT,
  agents,
  cards = NO_CARDS,
  leases,
  artifacts,
  artifactsByCard,
  events,
  apiBaseUrl = '',
  projectId,
  isPreviewMode = false,
  nowMs: externalNowMs,
  initialZoom,
  initialHour,
  onSelectCardId,
  onReturnToBoard,
  onRetireAgent,
  onRetireIdleAgents,
}: PixelStudioProps) {
  const viewKey = resolveStudioViewKey(projectId, { isPreviewMode });
  const savedView = getStudioViewState(viewKey);

  const [showDemoCrew, setShowDemoCrew] = useState<boolean>(
    () => savedView?.showDemoCrew ?? false,
  );
  const simulation: StudioSimulation = getOrCreateStudioSimulation(projectId, {
    showDemoCrew,
    isPreviewMode,
  });
  const initialSyncDoneRef = useRef<boolean>(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const sceneCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const portraitCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const resolvedInitialZoom: StudioZoomLevel =
    initialZoom ??
    (savedView
      ? savedView.zoomMode === 'fit'
        ? 'fit'
        : (clampManualZoom(savedView.manualZoom) as StudioZoomLevel)
      : 'fit');

  const [zoomMode, setZoomMode] = useState<'fit' | 'manual'>(
    resolvedInitialZoom === 'fit' ? 'fit' : 'manual',
  );
  const [manualZoom, setManualZoom] = useState<number>(
    resolvedInitialZoom === 'fit' ? 1 : clampManualZoom(resolvedInitialZoom),
  );
  const [viewportSize, setViewportSize] = useState<{
    readonly width: number;
    readonly height: number;
  }>(DEFAULT_VIEWPORT_SIZE);
  const [panOffset, setPanOffset] = useState<{ readonly x: number; readonly y: number }>(
    () => savedView?.panOffset ?? { x: 0, y: 0 },
  );
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);

  const [lightingMode, setLightingMode] = useState<'manual' | 'live'>(() =>
    initialHour !== undefined ? 'manual' : (savedView?.lightingMode ?? 'live'),
  );
  const [manualHour, setManualHour] = useState<number>(
    () => initialHour ?? savedView?.manualHour ?? TIME_OF_DAY_PRESET_HOURS.golden_hour,
  );
  const [internalNowMs, setInternalNowMs] = useState<number>(() => Date.now());
  const effectiveNowMs = externalNowMs ?? internalNowMs;

  const [reducedMotion, setReducedMotion] = useState<boolean>(() => detectReducedMotion());
  const [userPaused, setUserPaused] = useState<boolean | null>(
    () => savedView?.userPaused ?? null,
  );
  const isPaused = userPaused ?? reducedMotion;

  const [pinnedTarget, setPinnedTarget] = useState<StudioHitTarget | null>(
    () => savedView?.pinnedTarget ?? null,
  );
  const [hoveredTarget, setHoveredTarget] = useState<StudioHitTarget | null>(null);
  const [renderVersion, setRenderVersion] = useState<number>(0);
  const [brokenArtifactIds, setBrokenArtifactIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [retiringAgentId, setRetiringAgentId] = useState<string | null>(null);
  const [retiringIdle, setRetiringIdle] = useState<boolean>(false);
  const prevViewKeyRef = useRef<string>(viewKey);

  // Restore saved view preferences if projectId/preview changes without unmount, and persist changes.
  useEffect(() => {
    if (prevViewKeyRef.current !== viewKey) {
      prevViewKeyRef.current = viewKey;
      const nextSaved = getStudioViewState(viewKey);
      const nextZoom =
        initialZoom ??
        (nextSaved
          ? nextSaved.zoomMode === 'fit'
            ? 'fit'
            : clampManualZoom(nextSaved.manualZoom)
          : 'fit');
      setShowDemoCrew(nextSaved?.showDemoCrew ?? false);
      setZoomMode(nextZoom === 'fit' ? 'fit' : 'manual');
      setManualZoom(nextZoom === 'fit' ? 1 : clampManualZoom(nextZoom));
      setPanOffset(nextSaved?.panOffset ?? { x: 0, y: 0 });
      setLightingMode(
        initialHour !== undefined ? 'manual' : (nextSaved?.lightingMode ?? 'live'),
      );
      setManualHour(
        initialHour ?? nextSaved?.manualHour ?? TIME_OF_DAY_PRESET_HOURS.golden_hour,
      );
      setUserPaused(nextSaved?.userPaused ?? null);
      setPinnedTarget(nextSaved?.pinnedTarget ?? null);
      return;
    }

    setStudioViewState(viewKey, {
      zoomMode,
      manualZoom,
      panOffset,
      lightingMode,
      manualHour,
      showDemoCrew,
      userPaused,
      pinnedTarget,
    });
  }, [
    viewKey,
    initialZoom,
    initialHour,
    zoomMode,
    manualZoom,
    panOffset,
    lightingMode,
    manualHour,
    showDemoCrew,
    userPaused,
    pinnedTarget,
  ]);

  // Keep internal clock ticking when external nowMs is not supplied
  useEffect(() => {
    if (externalNowMs !== undefined) {
      return;
    }
    const timer = window.setInterval(() => {
      setInternalNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [externalNowMs]);

  // Listen for OS prefers-reduced-motion changes
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(mq.matches);
    const onChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  const derivedLeases = useMemo<readonly Lease[]>(() => {
    if (leases) {
      return leases;
    }
    const list: Lease[] = [];
    for (const card of cards) {
      if (isBoardCardView(card) && card.lease) {
        list.push(card.lease);
      }
    }
    return list;
  }, [cards, leases]);

  const derivedArtifacts = useMemo<readonly Artifact[]>(() => {
    const byId = new Map<string, Artifact>();
    for (const art of artifacts ?? []) {
      byId.set(art.id, art);
    }
    if (artifactsByCard) {
      for (const group of Object.values(artifactsByCard)) {
        for (const art of group) {
          byId.set(art.id, art);
        }
      }
    }
    for (const card of cards) {
      if (isBoardCardView(card) && card.latest_artifact) {
        byId.set(card.latest_artifact.id, card.latest_artifact);
      }
    }
    return Array.from(byId.values());
  }, [artifacts, artifactsByCard, cards]);

  // Measure studio viewport container for responsive Fit scaling and pan limits
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) {
      return;
    }
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const nextW = Math.max(160, Math.round(rect.width));
      const nextH = Math.max(160, Math.round(rect.height));
      setViewportSize((prev) =>
        prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
      );
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateSize);
      return () => window.removeEventListener('resize', updateSize);
    }
    const observer = new ResizeObserver(() => updateSize());
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const [editing, setEditing] = useState<StudioActorState | null>(null);
  const [identityVersion, setIdentityVersion] = useState(0);
  useEffect(() => {
    const refresh = () => setIdentityVersion(v => v + 1);
    window.addEventListener(IDENTITY_CHANGED, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(IDENTITY_CHANGED, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  // Populate initial simulation state before first render when no live actors exist yet
  if (!initialSyncDoneRef.current) {
    initialSyncDoneRef.current = true;
    if (simulation.getActors().length === 0) {
      simulation.sync({
        snapshot,
        agents,
        cards,
        leases: derivedLeases,
        artifacts: derivedArtifacts,
        events,
      });
    }
  }

  // Sync simulation state whenever live board inputs or Demo Crew toggle change
  useEffect(() => {
    simulation.setShowDemoCrew(showDemoCrew);
    simulation.sync({
      snapshot,
      agents,
      cards,
      leases: derivedLeases,
      artifacts: derivedArtifacts,
      events,
    });
    setRenderVersion((v) => v + 1);
  }, [simulation, snapshot, agents, cards, derivedLeases, derivedArtifacts, events, showDemoCrew, identityVersion]);

  const activeHour = useMemo(() => {
    if (lightingMode === 'live') {
      const d = new Date(effectiveNowMs);
      return d.getHours() + d.getMinutes() / 60;
    }
    return manualHour;
  }, [lightingMode, effectiveNowMs, manualHour]);

  const lighting = useMemo(() => getTimeOfDayLighting(activeHour), [activeHour]);

  const activeTarget = pinnedTarget ?? hoveredTarget;
  const actors = useMemo(() => {
    // Re-read actor list whenever simulation ticks or syncs
    void renderVersion;
    return simulation.getActors();
  }, [simulation, renderVersion]);

  const idleLiveCount = useMemo(
    () => actors.filter(isRetirableIdleActor).length,
    [actors],
  );

  const inspectedActor = useMemo<StudioActorState | null>(() => {
    if (activeTarget?.type === 'agent') {
      return actors.find((a) => a.agentId === activeTarget.agentId) ?? actors[0] ?? null;
    }
    if (activeTarget?.type === 'prop') {
      const owner = simulation.getActorForProp(activeTarget.propId);
      if (owner) {
        return owner;
      }
    }
    return actors[0] ?? null;
  }, [activeTarget, actors, simulation]);

  const inspectedProp = useMemo(() => {
    if (activeTarget?.type === 'prop') {
      return simulation.layout.props.find((p) => p.id === activeTarget.propId) ?? null;
    }
    if (inspectedActor) {
      return simulation.layout.props.find((p) => p.id === inspectedActor.seatId) ?? null;
    }
    return null;
  }, [activeTarget, inspectedActor, simulation.layout.props]);

  const baseMetrics = useMemo(() => simulation.getMetrics({ scale: 1 }), [simulation]);
  const baseWidth = baseMetrics.canvasWidth;
  const baseHeight = baseMetrics.canvasHeight;

  const fitZoom = useMemo(() => {
    const raw = Math.min(
      (viewportSize.width - 16) / baseWidth,
      (viewportSize.height - 16) / baseHeight,
    );
    return clampManualZoom(Number.isFinite(raw) ? raw : 1);
  }, [viewportSize.width, viewportSize.height, baseWidth, baseHeight]);

  const effectiveZoom = zoomMode === 'fit' ? fitZoom : manualZoom;
  const renderScale: 1 | 2 | 3 =
    effectiveZoom >= 2.25 ? 3 : effectiveZoom >= 1.25 ? 2 : 1;

  const sceneMetrics = useMemo(
    () => simulation.getMetrics({ scale: renderScale }),
    [simulation, renderScale],
  );
  const canvasWidth = sceneMetrics.canvasWidth;
  const canvasHeight = sceneMetrics.canvasHeight;
  const displayWidth = Math.max(1, Math.round(baseWidth * effectiveZoom));
  const displayHeight = Math.max(1, Math.round(baseHeight * effectiveZoom));

  const clampPan = useCallback(
    (x: number, y: number): { readonly x: number; readonly y: number } => {
      const maxPanX = Math.max(120, Math.round((displayWidth + viewportSize.width) * 0.42));
      const maxPanY = Math.max(120, Math.round((displayHeight + viewportSize.height) * 0.42));
      return {
        x: Math.round(Math.max(-maxPanX, Math.min(maxPanX, x))),
        y: Math.round(Math.max(-maxPanY, Math.min(maxPanY, y))),
      };
    },
    [displayWidth, displayHeight, viewportSize.width, viewportSize.height],
  );

  const drawFrame = useCallback(() => {
    const canvas = sceneCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        simulation.render(ctx, {
          scale: renderScale,
          lighting,
          selectedAgentId:
            pinnedTarget?.type === 'agent'
              ? pinnedTarget.agentId
              : inspectedActor?.agentId ?? null,
          hoveredAgentId: hoveredTarget?.type === 'agent' ? hoveredTarget.agentId : null,
          selectedPropId: pinnedTarget?.type === 'prop' ? pinnedTarget.propId : null,
          hoveredPropId: hoveredTarget?.type === 'prop' ? hoveredTarget.propId : null,
          showNameplates: true,
        });
      }
    }

    const portrait = portraitCanvasRef.current;
    if (portrait && inspectedActor) {
      const pCtx = portrait.getContext('2d');
      if (pCtx) {
        pCtx.imageSmoothingEnabled = false;
        const ramp = getDepartmentRamp(inspectedActor.departmentId);

        drawPixelRect(
          pCtx,
          0,
          0,
          PORTRAIT_WIDTH,
          PORTRAIT_HEIGHT,
          STUDIO_PALETTE.shell.dark,
        );
        drawPixelRect(
          pCtx,
          0,
          PORTRAIT_HEIGHT - 24,
          PORTRAIT_WIDTH,
          24,
          hexWithAlpha(ramp.base, 0.14),
        );
        drawPixelRect(pCtx, 0, 0, PORTRAIT_WIDTH, 2, ramp.base);

        renderIsoAvatarFrame(
          pCtx,
          Math.round(PORTRAIT_WIDTH / 2),
          PORTRAIT_HEIGHT - 3 * PORTRAIT_SCALE,
          inspectedActor.avatar,
          inspectedActor.state,
          'SW',
          isPaused ? 0 : simulation.getTick(),
          PORTRAIT_SCALE,
          { monitorGlowColor: ramp.base },
        );
      }
    }
  }, [
    simulation,
    renderScale,
    lighting,
    pinnedTarget,
    hoveredTarget,
    inspectedActor,
    isPaused,
  ]);

  // Draw immediately when visual dependencies update
  useEffect(() => {
    drawFrame();
  }, [drawFrame, renderVersion]);

  // Attach to persistent studio simulation on mount, apply capped catch-up, and run loop while mounted
  useEffect(() => {
    const { catchUpTicks } = attachStudioSimulation(projectId, {
      showDemoCrew,
      isPreviewMode,
      paused: isPaused,
    });
    if (catchUpTicks > 0) {
      setRenderVersion((v) => v + 1);
    }

    if (isPaused) {
      return () => {
        detachStudioSimulation(projectId, { showDemoCrew, isPreviewMode });
      };
    }

    let rafId = 0;
    let lastTime = 0;
    let accumulatorMs = 0;

    const frame = (now: number) => {
      if (lastTime === 0) {
        lastTime = now;
      }
      const delta = Math.min(200, Math.max(0, now - lastTime));
      lastTime = now;
      accumulatorMs += delta;

      if (accumulatorMs >= STUDIO_TICK_MS) {
        const steps = Math.floor(accumulatorMs / STUDIO_TICK_MS);
        accumulatorMs -= steps * STUDIO_TICK_MS;
        simulation.step(steps);
        touchStudioSimulation(projectId, { showDemoCrew, isPreviewMode });
        setRenderVersion((v) => v + 1);
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(rafId);
      detachStudioSimulation(projectId, { showDemoCrew, isPreviewMode });
    };
  }, [isPaused, simulation, projectId, showDemoCrew, isPreviewMode]);

  const clientToCanvasLogical = useCallback(
    (clientX: number, clientY: number): { readonly x: number; readonly y: number } | null => {
      const canvas = sceneCanvasRef.current;
      if (!canvas) {
        return null;
      }
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return null;
      }
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY,
      };
    },
    [],
  );

  const hitTestClientPoint = useCallback(
    (clientX: number, clientY: number): StudioHitTarget | null => {
      const logical = clientToCanvasLogical(clientX, clientY);
      if (!logical) {
        return null;
      }
      return simulation.hitTestAtPoint(logical.x, logical.y, { scale: renderScale });
    },
    [clientToCanvasLogical, simulation, renderScale],
  );

  const handleViewportMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      suppressNextClickRef.current = false;
      dragStateRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        panX: panOffset.x,
        panY: panOffset.y,
        moved: false,
      };
    },
    [panOffset.x, panOffset.y],
  );

  useEffect(() => {
    const handleWindowMouseMove = (event: MouseEvent) => {
      const drag = dragStateRef.current;
      if (!drag) {
        return;
      }
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < PAN_DRAG_THRESHOLD_PX) {
        return;
      }
      if (!drag.moved) {
        drag.moved = true;
        suppressNextClickRef.current = true;
        setIsPanning(true);
        setHoveredTarget(null);
      }
      setPanOffset(clampPan(drag.panX + dx, drag.panY + dy));
    };

    const handleWindowMouseUp = () => {
      if (dragStateRef.current) {
        dragStateRef.current = null;
        setIsPanning(false);
      }
    };

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [clampPan]);

  // Smooth wheel zoom toward cursor inside the viewport
  useEffect(() => {
    const viewportEl = viewportRef.current;
    if (!viewportEl) {
      return;
    }
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) {
        return;
      }
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextZoom = clampManualZoom(Math.round(effectiveZoom * factor * 100) / 100);
      if (Math.abs(nextZoom - effectiveZoom) < 0.005) {
        return;
      }

      const rect = viewportEl.getBoundingClientRect();
      const cursorDx = event.clientX - rect.left - rect.width / 2;
      const cursorDy = event.clientY - rect.top - rect.height / 2;
      const ratio = nextZoom / effectiveZoom;

      setZoomMode('manual');
      setManualZoom(nextZoom);
      setPanOffset((prev) =>
        clampPan(
          cursorDx - (cursorDx - prev.x) * ratio,
          cursorDy - (cursorDy - prev.y) * ratio,
        ),
      );
    };

    viewportEl.addEventListener('wheel', handleWheel, { passive: false });
    return () => viewportEl.removeEventListener('wheel', handleWheel);
  }, [effectiveZoom, clampPan]);

  const handleCanvasMouseMove = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>) => {
      if (dragStateRef.current?.moved) {
        return;
      }
      const hit = hitTestClientPoint(event.clientX, event.clientY);
      setHoveredTarget((prev) => {
        if (prev?.type === hit?.type) {
          if (!prev && !hit) return prev;
          if (
            prev?.type === 'agent' &&
            hit?.type === 'agent' &&
            prev.agentId === hit.agentId
          ) {
            return prev;
          }
          if (
            prev?.type === 'prop' &&
            hit?.type === 'prop' &&
            prev.propId === hit.propId
          ) {
            return prev;
          }
        }
        return hit;
      });
    },
    [hitTestClientPoint],
  );

  const handleCanvasClick = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>) => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      const hit = hitTestClientPoint(event.clientX, event.clientY);
      setPinnedTarget(hit);
    },
    [hitTestClientPoint],
  );

  const handleSelectFit = useCallback(() => {
    setZoomMode('fit');
    setPanOffset({ x: 0, y: 0 });
  }, []);

  const handleStepZoom = useCallback(
    (delta: number) => {
      const next = clampManualZoom(Math.round((effectiveZoom + delta) * 20) / 20);
      setZoomMode('manual');
      setManualZoom(next);
    },
    [effectiveZoom],
  );

  const handleRetireInspectedAgent = useCallback(async () => {
    if (
      !onRetireAgent ||
      !inspectedActor ||
      !isRetirableIdleActor(inspectedActor) ||
      retiringAgentId !== null ||
      retiringIdle
    ) {
      return;
    }
    const targetAgentId = inspectedActor.agentId;
    setRetiringAgentId(targetAgentId);
    try {
      await onRetireAgent(targetAgentId);
      setPinnedTarget(null);
    } catch {
      // Caller reports error state
    } finally {
      setRetiringAgentId((prev) => (prev === targetAgentId ? null : prev));
    }
  }, [inspectedActor, onRetireAgent, retiringAgentId, retiringIdle]);

  const handleRetireIdle = useCallback(async () => {
    if (!onRetireIdleAgents || idleLiveCount === 0 || retiringIdle) {
      return;
    }
    setRetiringIdle(true);
    try {
      await onRetireIdleAgents();
      setPinnedTarget((prev) => {
        if (prev?.type !== 'agent') {
          return prev;
        }
        const pinnedActor = actors.find((a) => a.agentId === prev.agentId);
        return pinnedActor && isRetirableIdleActor(pinnedActor) ? null : prev;
      });
    } catch {
      // Caller reports error state
    } finally {
      setRetiringIdle(false);
    }
  }, [actors, idleLiveCount, onRetireIdleAgents, retiringIdle]);

  const inspectedCardFull = useMemo(() => {
    if (!inspectedActor?.currentCard) {
      return null;
    }
    return cards.find((c) => c.id === inspectedActor.currentCard?.id) ?? null;
  }, [cards, inspectedActor]);

  const inspectedRepo =
    inspectedCardFull?.repo ?? inspectedActor?.currentCard?.repo ?? null;
  const inspectedBranch =
    inspectedCardFull && 'branch' in inspectedCardFull ? inspectedCardFull.branch : null;

  const leaseCountdown = inspectedActor?.activeLease
    ? computeLeaseCountdown(inspectedActor.activeLease.lease_expires_at, effectiveNowMs)
    : null;

  const newestArtifact = inspectedActor?.latestArtifact ?? null;
  const normalizedBaseUrl = apiBaseUrl.trim().endsWith('/')
    ? apiBaseUrl.trim().slice(0, -1)
    : apiBaseUrl.trim();
  const artifactUrl = newestArtifact
    ? buildProjectScopedUrl(
        `${normalizedBaseUrl}/api/artifacts/${encodeURIComponent(newestArtifact.id)}`,
        projectId,
      )
    : null;


  return (
    <section
      aria-label="Bates Pixel Studio"
      data-demo-crew={showDemoCrew ? 'true' : 'false'}
      className="flex min-h-0 flex-1 flex-col bg-[var(--bh-bg-canvas)] text-[var(--bh-text-primary)]"
    >
      {editing && <CrewEditor actor={editing} close={() => setEditing(null)} />}
      {/* Studio HUD Controls Bar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-4 py-2"
        style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-0.5">
            {LIGHTING_PRESET_BUTTONS.map((preset) => {
              const active =
                lightingMode === 'manual' && Math.abs(manualHour - preset.hour) < 0.2;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setLightingMode('manual');
                    setManualHour(preset.hour);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] transition-colors ${
                    active
                      ? 'bg-[var(--bh-bg-elevated)] font-medium text-[var(--bh-text-primary)] ring-1 ring-[var(--bh-border-strong)]'
                      : 'text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-secondary)]'
                  }`}
                >
                  {renderPresetIcon(preset.id)}
                  {preset.label}
                </button>
              );
            })}

            <button
              type="button"
              aria-pressed={lightingMode === 'live'}
              onClick={() => setLightingMode('live')}
              className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] transition-colors ${
                lightingMode === 'live'
                  ? 'bg-[var(--bh-state-todo)] font-semibold text-[var(--bh-on-accent)]'
                  : 'text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-secondary)]'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              Live Clock
            </button>
          </div>

          <label className="flex items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1">
            <span className="uppercase tracking-wider text-[var(--bh-text-muted)]">
              Sky
            </span>
            <input
              type="range"
              aria-label="Time of day hour"
              min={0}
              max={24}
              step={0.25}
              value={activeHour}
              onChange={(e) => {
                setLightingMode('manual');
                setManualHour(Number(e.target.value));
              }}
              className="h-1.5 w-28 cursor-pointer accent-[var(--bh-state-todo)]"
            />
            <span className="w-11 text-right text-[11px] text-[var(--bh-text-primary)] tabular-nums">
              {formatHourClock(activeHour)}
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Studio zoom and pan controls"
            className="flex flex-wrap items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-0.5"
          >
            <ZoomIn className="ml-1.5 h-3.5 w-3.5 text-[var(--bh-text-muted)]" />
            <button
              type="button"
              aria-pressed={zoomMode === 'fit'}
              onClick={handleSelectFit}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] transition-colors ${
                zoomMode === 'fit'
                  ? 'bg-[var(--bh-bg-elevated)] font-medium text-[var(--bh-text-primary)] ring-1 ring-[var(--bh-border-strong)]'
                  : 'text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-secondary)]'
              }`}
            >
              <Maximize2 className="h-3 w-3" />
              Fit
            </button>
            {ZOOM_PRESET_LEVELS.map((level) => {
              const active =
                zoomMode === 'manual' && Math.abs(manualZoom - level) < 0.01;
              return (
                <button
                  key={level}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setZoomMode('manual');
                    setManualZoom(level);
                  }}
                  className={`rounded px-2 py-1 text-[11px] tabular-nums transition-colors ${
                    active
                      ? 'bg-[var(--bh-bg-elevated)] font-medium text-[var(--bh-text-primary)] ring-1 ring-[var(--bh-border-strong)]'
                      : 'text-[var(--bh-text-muted)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-secondary)]'
                  }`}
                >
                  {String(level)}x
                </button>
              );
            })}
            <button
              type="button"
              aria-label="Zoom out"
              disabled={effectiveZoom <= MIN_MANUAL_ZOOM + 0.01}
              onClick={() => handleStepZoom(-0.25)}
              className="rounded px-1.5 py-1 text-[11px] text-[var(--bh-text-muted)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] disabled:opacity-40"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-[3.25rem] text-center text-[var(--bh-text-secondary)] tabular-nums">
              {String(Math.round(effectiveZoom * 100))}%
            </span>
            <button
              type="button"
              aria-label="Zoom in"
              disabled={effectiveZoom >= MAX_MANUAL_ZOOM - 0.01}
              onClick={() => handleStepZoom(0.25)}
              className="rounded px-1.5 py-1 text-[11px] text-[var(--bh-text-muted)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)] disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowDemoCrew((prev) => !prev)}
            aria-pressed={showDemoCrew}
            data-demo-crew={showDemoCrew ? 'true' : 'false'}
            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] transition-colors ${
              showDemoCrew
                ? 'border-[var(--bh-state-todo)] bg-[var(--bh-state-todo)] font-semibold text-[var(--bh-on-accent)]'
                : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Demo Crew
          </button>

          <button
            type="button"
            onClick={() => setUserPaused(!isPaused)}
            aria-pressed={isPaused}
            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] transition-colors ${
              isPaused
                ? 'font-medium'
                : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
            }`}
            style={
              isPaused
                ? {
                    borderColor:
                      'color-mix(in srgb, var(--bh-state-review) 50%, var(--bh-border-hairline))',
                    backgroundColor: 'var(--bh-priority-p1-bg)',
                    color: 'var(--bh-state-review)',
                  }
                : undefined
            }
          >
            {isPaused ? (
              <>
                <Play className="h-3.5 w-3.5" />
                Resume
              </>
            ) : (
              <>
                <Pause className="h-3.5 w-3.5" />
                Pause
              </>
            )}
          </button>

          <button
            type="button"
            disabled={!inspectedActor}
            onClick={() => setEditing(inspectedActor)}
            className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-45"
            style={{
              borderColor:
                'color-mix(in srgb, var(--bh-dept-sound) 45%, var(--bh-border-hairline))',
              backgroundColor:
                'color-mix(in srgb, var(--bh-dept-sound) 14%, var(--bh-bg-surface))',
              color: 'var(--bh-dept-sound)',
            }}
          >
            <Pencil className="h-3.5 w-3.5" />
            Edit character
          </button>

          {idleLiveCount > 0 && onRetireIdleAgents && (
            <button
              type="button"
              disabled={retiringIdle}
              onClick={() => void handleRetireIdle()}
              title="Send all idle agents home (mark offline)"
              className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-45"
              style={{
                borderColor:
                  'color-mix(in srgb, var(--bh-state-blocked) 48%, var(--bh-border-hairline))',
                backgroundColor: 'var(--bh-priority-p0-bg)',
                color: 'var(--bh-state-blocked)',
              }}
            >
              <LogOut className="h-3.5 w-3.5" />
              {`Clear idle (${String(idleLiveCount)})`}
            </button>
          )}

          {onReturnToBoard && (
            <button
              type="button"
              onClick={onReturnToBoard}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-[11px] text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
            >
              <Layers className="h-3.5 w-3.5" />
              Ops Board
            </button>
          )}
        </div>
      </div>

      {/* Main Studio Floor + Seat & Artifact Inspector Drawer */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--bh-bg-canvas)]">
          <div
            ref={viewportRef}
            onMouseDown={handleViewportMouseDown}
            onDoubleClick={() => setPanOffset({ x: 0, y: 0 })}
            className={`relative flex-1 min-h-0 overflow-hidden bg-[var(--bh-bg-canvas)] select-none ${
              isPanning ? 'cursor-grabbing' : 'cursor-grab'
            }`}
          >
            <div className="flex h-full w-full items-center justify-center">
              <div
                style={{
                  transform: `translate3d(${String(panOffset.x)}px, ${String(panOffset.y)}px, 0)`,
                }}
              >
                <canvas
                  ref={sceneCanvasRef}
                  width={canvasWidth}
                  height={canvasHeight}
                  onMouseMove={handleCanvasMouseMove}
                  onMouseLeave={() => setHoveredTarget(null)}
                  onClick={handleCanvasClick}
                  aria-label="Bates Pixel Studio Canvas"
                  className={
                    isPanning
                      ? 'block cursor-grabbing'
                      : hoveredTarget
                        ? 'block cursor-pointer'
                        : 'block cursor-grab'
                  }
                  style={{
                    width: `${String(displayWidth)}px`,
                    height: `${String(displayHeight)}px`,
                    imageRendering: 'pixelated',
                  }}
                />
              </div>
            </div>

            <div
              className="pointer-events-none absolute bottom-2 right-3 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-[var(--bh-text-muted)] opacity-90"
              style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
            >
              {zoomMode === 'fit' ? 'Fit' : `${String(Math.round(effectiveZoom * 100))}%`} · Scroll to zoom · Drag to pan · Dbl-click reset
            </div>
          </div>

          <div
            aria-label="Crew roster"
            className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-2"
          >
            {actors.map((actor) => (
              <button
                key={actor.agentId}
                type="button"
                aria-pressed={inspectedActor?.agentId === actor.agentId}
                onClick={() => setPinnedTarget({ type: 'agent', agentId: actor.agentId })}
                title={`${actor.displayName} · ${resolveRoleLabel(actor.agentId, actor.role)}${actor.currentCard ? ` — ${actor.currentCard.title}` : ''}`}
                className="flex min-w-28 flex-1 items-center gap-1.5 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-1.5 text-left transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] aria-pressed:border-[var(--bh-border-active)] aria-pressed:bg-[var(--bh-bg-elevated)]"
              >
                <CrewPortrait avatar={actor.avatar} />
                <span className="min-w-0">
                  <span className="block truncate text-xs font-semibold text-[var(--bh-text-primary)]">
                    {actor.role === 'pm' && (
                      <Crown
                        className="mr-1 inline h-3 w-3"
                        style={{ color: 'var(--bh-state-review)' }}
                        aria-label="PM"
                      />
                    )}
                    {actor.displayName}
                  </span>
                  <span
                    className="block truncate text-[var(--bh-text-secondary)]"
                    style={{ fontSize: 'var(--bh-text-meta)' }}
                  >
                    {activity[actor.state]}
                  </span>
                </span>
              </button>
            ))}
            {actors.length === 0 && (
              <span
                className="text-[var(--bh-text-muted)]"
                style={{ fontSize: 'var(--bh-text-meta)' }}
              >
                Office idle — waiting for active PM or subagents (toggle Demo Crew to preview)
              </span>
            )}
            {reducedMotion && (
              <span
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 text-[var(--bh-text-muted)]"
                style={{ fontSize: 'var(--bh-text-meta)' }}
              >
                reduced-motion
              </span>
            )}
          </div>
        </div>

        {/* Seat & Artifact Inspector Drawer */}
        <aside
          aria-label="Seat and Artifact Inspector"
          className="flex min-w-0 w-full shrink-0 flex-col border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] lg:w-88 lg:border-l lg:border-t-0"
        >
          <div
            className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-2.5"
            style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
          >
            <div className="flex items-center gap-2">
              <Sparkles className="h-3.5 w-3.5 text-[var(--bh-dept-art)]" />
              <span className="font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]">
                Crew profile
              </span>
            </div>
            {pinnedTarget && (
              <button
                type="button"
                onClick={() => setPinnedTarget(null)}
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-0.5 text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
              >
                Pinned · Unpin
              </button>
            )}
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            {inspectedActor ? (
              <>
                {/* Live Zoomed Portrait + Identity */}
                <div className="flex items-start gap-3.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                  <div className="shrink-0 overflow-hidden rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)]">
                    <canvas
                      ref={portraitCanvasRef}
                      width={PORTRAIT_WIDTH}
                      height={PORTRAIT_HEIGHT}
                      aria-label={`${inspectedActor.displayName} live avatar portrait`}
                      style={{
                        width: `${String(PORTRAIT_WIDTH)}px`,
                        height: `${String(PORTRAIT_HEIGHT)}px`,
                        imageRendering: 'pixelated',
                      }}
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-2">
                    <div>
                      <div
                        className="truncate text-sm font-semibold text-[var(--bh-text-primary)]"
                        style={{ fontFamily: 'var(--bh-font-display)' }}
                      >
                        {inspectedActor.displayName}
                      </div>
                      <div
                        className="truncate text-[var(--bh-text-secondary)]"
                        style={{ fontSize: 'var(--bh-text-meta)' }}
                        title={inspectedActor.agentId}
                      >
                        {inspectedActor.displayName} · {resolveRoleLabel(inspectedActor.agentId, inspectedActor.role)}
                      </div>
                    </div>

                    <div className="text-xs text-[var(--bh-text-secondary)]">
                      {inspectedActor.role === 'pm' && (
                        <Crown
                          size={12}
                          className="mr-1 inline"
                          style={{ color: 'var(--bh-state-review)' }}
                        />
                      )}
                      {crewRole(inspectedActor)}{inspectedActor.harness && ' · ' + inspectedActor.harness}
                    </div>
                    <div
                      className="text-xs font-medium"
                      style={{ color: 'var(--bh-state-todo)' }}
                    >
                      {activity[inspectedActor.state]}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setEditing(inspectedActor)}
                        className="inline-flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-0.5 text-xs text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                      >
                        <Pencil size={11} className="shrink-0" />
                        Customize
                      </button>
                      {onRetireAgent && isRetirableIdleActor(inspectedActor) && (
                        <button
                          type="button"
                          disabled={retiringAgentId === inspectedActor.agentId || retiringIdle}
                          onClick={() => void handleRetireInspectedAgent()}
                          title="Send this idle agent home (mark offline)"
                          className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bh-surface-hover)] disabled:opacity-45"
                          style={{
                            fontFamily: 'var(--bh-font-mono)',
                            borderColor:
                              'color-mix(in srgb, var(--bh-state-blocked) 48%, var(--bh-border-hairline))',
                            backgroundColor: 'var(--bh-priority-p0-bg)',
                            color: 'var(--bh-state-blocked)',
                          }}
                        >
                          <LogOut className="h-3 w-3" />
                          {retiringAgentId === inspectedActor.agentId ? 'Sending…' : 'Send Home'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Active Card Title + Repo/Branch */}
                <div className="min-w-0 space-y-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 uppercase tracking-wider text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)', fontSize: 'var(--bh-text-meta)' }}
                  >
                    <span className="shrink-0">Active Card</span>
                    {inspectedActor.currentCard && (
                      <span className="shrink-0 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[var(--bh-text-secondary)]">
                        {inspectedActor.currentCard.column}
                      </span>
                    )}
                  </div>

                  {inspectedActor.currentCard ? (
                    <>
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        {inspectedActor.currentCard.display_id && (
                          <span
                            className="shrink-0 text-xs font-semibold text-[var(--bh-dept-core)]"
                            style={{ fontFamily: 'var(--bh-font-mono)' }}
                          >
                            {inspectedActor.currentCard.display_id}
                          </span>
                        )}
                        <span
                          data-testid="studio-active-card-id"
                          className="min-w-0 font-mono text-xs text-[var(--bh-text-secondary)] [overflow-wrap:anywhere] select-all"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          {inspectedActor.currentCard.id}
                        </span>
                      </div>

                      <div className="text-xs font-medium leading-snug text-[var(--bh-text-primary)] [overflow-wrap:break-word]">
                        {inspectedActor.currentCard.title}
                      </div>

                      <div
                        className="space-y-1 text-[11px] text-[var(--bh-text-secondary)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        <div className="flex items-center gap-1.5 truncate">
                          <GitBranch className="h-3 w-3 shrink-0 text-[var(--bh-text-muted)]" />
                          <span className="truncate">
                            {inspectedRepo ?? 'bates'}
                            {inspectedBranch ? ` · ${inspectedBranch}` : ''}
                          </span>
                        </div>
                      </div>

                      {onSelectCardId && (
                        <button
                          type="button"
                          onClick={() => {
                            const cardId = inspectedActor.currentCard?.id;
                            if (cardId) {
                              onSelectCardId(cardId);
                            }
                          }}
                          className="mt-1 w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-border-strong)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                          style={{ fontFamily: 'var(--bh-font-mono)' }}
                        >
                          Open Card Details
                        </button>
                      )}
                    </>
                  ) : (
                    <div
                      className="text-[11px] text-[var(--bh-text-muted)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      {inspectedActor.isDefaultCrew
                        ? 'Demo character · No live assignment.'
                        : 'No card currently claimed.'}
                    </div>
                  )}
                </div>

                {/* Lease Countdown */}
                <div
                  className="space-y-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3 text-xs"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <div
                    className="uppercase tracking-wider text-[var(--bh-text-muted)]"
                    style={{ fontSize: 'var(--bh-text-meta)' }}
                  >
                    Lease Countdown
                  </div>
                  {inspectedActor.activeLease && leaseCountdown ? (
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center gap-1.5 font-medium tabular-nums"
                        style={{
                          color: leaseCountdown.urgent
                            ? 'var(--bh-state-blocked)'
                            : 'var(--bh-state-todo)',
                        }}
                      >
                        <Clock className="h-3.5 w-3.5" />
                        {leaseCountdown.expired ? 'EXPIRED' : `TTL ${leaseCountdown.label}`}
                      </span>
                      <span
                        className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[var(--bh-text-secondary)] tabular-nums"
                        style={{ fontSize: 'var(--bh-text-meta)' }}
                      >
                        fence #{String(inspectedActor.activeLease.lease_token)}
                      </span>
                    </div>
                  ) : (
                    <div className="text-[11px] text-[var(--bh-text-muted)]">
                      No active lease timer
                    </div>
                  )}
                </div>

                {/* Newest Artifact Live-Wall Preview & Metadata */}
                <div
                  className="space-y-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3 text-xs"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 uppercase tracking-wider text-[var(--bh-text-muted)]"
                    style={{ fontSize: 'var(--bh-text-meta)' }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <FileCode2 className="h-3.5 w-3.5" />
                      Newest Artifact
                    </span>
                    {newestArtifact && (
                      <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[var(--bh-dept-core)]">
                        {newestArtifact.kind}
                      </span>
                    )}
                  </div>

                  {newestArtifact ? (
                    <div className="space-y-2">
                      {newestArtifact.mime_type.startsWith('image/') &&
                        artifactUrl &&
                        !isPreviewMode &&
                        !brokenArtifactIds.has(newestArtifact.id) ? (
                        <div className="overflow-hidden rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)]">
                          <img
                            src={artifactUrl}
                            alt={newestArtifact.label ?? newestArtifact.id}
                            onError={() =>
                              setBrokenArtifactIds((prev) => new Set(prev).add(newestArtifact.id))
                            }
                            className="max-h-40 w-full object-contain"
                          />
                        </div>
                      ) : newestArtifact.mime_type.startsWith('image/') ? (
                        <div className="flex flex-col items-center justify-center gap-1 rounded border border-dashed border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-3 py-4 text-center text-[11px] text-[var(--bh-text-secondary)]">
                          <ImageIcon className="h-5 w-5 text-[var(--bh-dept-art)]" />
                          <span className="max-w-full truncate font-medium text-[var(--bh-text-primary)]">
                            {newestArtifact.label ?? newestArtifact.id}
                          </span>
                          <span
                            className="text-[var(--bh-text-muted)]"
                            style={{ fontSize: 'var(--bh-text-meta)' }}
                          >
                            {newestArtifact.mime_type} · {formatByteSize(newestArtifact.byte_size)}
                          </span>
                        </div>
                      ) : null}

                      <div className="space-y-1 text-[11px]">
                        <div className="truncate font-medium text-[var(--bh-text-primary)]">
                          {newestArtifact.label ?? newestArtifact.id}
                        </div>
                        <div className="flex items-center justify-between text-[var(--bh-text-muted)] tabular-nums">
                          <span>{newestArtifact.mime_type}</span>
                          <span>{formatByteSize(newestArtifact.byte_size)}</span>
                        </div>
                        <div className="truncate text-[var(--bh-text-muted)]" style={{ fontSize: 'var(--bh-text-meta)' }}>
                          sha256: {newestArtifact.sha256.slice(0, 12)}…
                        </div>
                        <div className="truncate text-[var(--bh-text-muted)]" style={{ fontSize: 'var(--bh-text-meta)' }}>
                          path: {newestArtifact.storage_path}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11px] text-[var(--bh-text-muted)]">
                      No artifacts from this agent yet.
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div
                className="text-xs text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                Click or hover any studio character or workstation to inspect live status.
              </div>
            )}

            {inspectedProp && (
              <div
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-3 py-2 text-[11px] text-[var(--bh-text-muted)]"
                style={{ fontFamily: 'var(--bh-font-mono)' }}
              >
                <div
                  className="uppercase tracking-wider"
                  style={{ fontSize: 'var(--bh-text-meta)' }}
                >
                  Station
                </div>
                <div className="mt-0.5 text-[var(--bh-text-secondary)]">
                  {landmarks.get(inspectedProp.id) ?? ISO_PROP_CATALOG[inspectedProp.propType].label}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
