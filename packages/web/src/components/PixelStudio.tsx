import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentIdentity,
  Artifact,
  BoardSnapshotOutput,
  Card,
  EventRecord,
  Lease,
} from '@bureauhaus/core';
import {
  Clock,
  FileCode2,
  GitBranch,
  Image as ImageIcon,
  Layers,
  Moon,
  Pause,
  Play,
  Shuffle,
  Sparkles,
  Sun,
  Sunrise,
  Sunset,
  ZoomIn,
} from 'lucide-react';
import {
  type BoardCardView,
  buildProjectScopedUrl,
  computeLeaseCountdown,
  getDepartmentHue,
} from '../api/client.js';
import {
  ISO_AVATAR_HEIGHT,
  ISO_AVATAR_WIDTH,
  renderIsoAvatarFrame,
} from '../studio/iso-avatars.js';
import { ISO_PROP_CATALOG } from '../studio/iso-props.js';
import {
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
  StudioSimulation,
} from '../studio/renderer.js';

export type StudioZoomLevel = 1 | 2 | 3;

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

const ZOOM_LEVELS: readonly StudioZoomLevel[] = [1, 2, 3];
const PORTRAIT_SCALE = 4;
const PORTRAIT_WIDTH = ISO_AVATAR_WIDTH * PORTRAIT_SCALE;
const PORTRAIT_HEIGHT = (ISO_AVATAR_HEIGHT + 4) * PORTRAIT_SCALE;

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

export function PixelStudio({
  snapshot = EMPTY_SNAPSHOT,
  agents,
  cards = [],
  leases,
  artifacts,
  artifactsByCard,
  events,
  apiBaseUrl = '',
  projectId,
  isPreviewMode = false,
  nowMs: externalNowMs,
  initialZoom = 2,
  initialHour = TIME_OF_DAY_PRESET_HOURS.golden_hour,
  onSelectCardId,
  onReturnToBoard,
}: PixelStudioProps) {
  const simulationRef = useRef<StudioSimulation | null>(null);
  if (simulationRef.current === null) {
    simulationRef.current = new StudioSimulation();
  }
  const simulation = simulationRef.current;

  const sceneCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const portraitCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [zoom, setZoom] = useState<StudioZoomLevel>(initialZoom);
  const [lightingMode, setLightingMode] = useState<'manual' | 'live'>('manual');
  const [manualHour, setManualHour] = useState<number>(initialHour);
  const [internalNowMs, setInternalNowMs] = useState<number>(() => Date.now());
  const effectiveNowMs = externalNowMs ?? internalNowMs;

  const [reducedMotion, setReducedMotion] = useState<boolean>(() => detectReducedMotion());
  const [userPaused, setUserPaused] = useState<boolean | null>(null);
  const isPaused = userPaused ?? reducedMotion;

  const [pinnedTarget, setPinnedTarget] = useState<StudioHitTarget | null>(null);
  const [hoveredTarget, setHoveredTarget] = useState<StudioHitTarget | null>(null);
  const [renderVersion, setRenderVersion] = useState<number>(0);
  const [brokenArtifactIds, setBrokenArtifactIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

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

  // Sync simulation state whenever live board inputs change
  useEffect(() => {
    simulation.sync({
      snapshot,
      agents,
      cards,
      leases: derivedLeases,
      artifacts: derivedArtifacts,
      events,
    });
    setRenderVersion((v) => v + 1);
  }, [simulation, snapshot, agents, cards, derivedLeases, derivedArtifacts, events]);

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

  const drawFrame = useCallback(() => {
    const canvas = sceneCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        simulation.render(ctx, {
          scale: zoom,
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

        drawPixelRect(pCtx, 0, 0, PORTRAIT_WIDTH, PORTRAIT_HEIGHT, '#0b0e14');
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
    zoom,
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

  // Continuous simulation loop (20 ticks/sec) when not paused
  useEffect(() => {
    if (isPaused) {
      return;
    }
    let rafId = 0;
    let lastTime = 0;
    let accumulatorMs = 0;
    const TICK_MS = 50;

    const frame = (now: number) => {
      if (lastTime === 0) {
        lastTime = now;
      }
      const delta = Math.min(200, Math.max(0, now - lastTime));
      lastTime = now;
      accumulatorMs += delta;

      if (accumulatorMs >= TICK_MS) {
        const steps = Math.floor(accumulatorMs / TICK_MS);
        accumulatorMs -= steps * TICK_MS;
        simulation.step(steps);
        setRenderVersion((v) => v + 1);
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPaused, simulation]);

  const hitTestEvent = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>): StudioHitTarget | null => {
      const canvas = sceneCanvasRef.current;
      if (!canvas) {
        return null;
      }
      const rect = canvas.getBoundingClientRect();
      const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
      const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
      const cx = (event.clientX - rect.left) * scaleX;
      const cy = (event.clientY - rect.top) * scaleY;
      return simulation.hitTestAtPoint(cx, cy, { scale: zoom });
    },
    [simulation, zoom],
  );

  const handleCanvasMouseMove = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>) => {
      const hit = hitTestEvent(event);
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
    [hitTestEvent],
  );

  const handleCanvasClick = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>) => {
      const hit = hitTestEvent(event);
      setPinnedTarget(hit);
    },
    [hitTestEvent],
  );

  const handleShuffleCrew = useCallback(() => {
    simulation.randomizeAllAvatars();
    setRenderVersion((v) => v + 1);
  }, [simulation]);

  const sceneMetrics = useMemo(
    () => simulation.getMetrics({ scale: zoom }),
    [simulation, zoom],
  );
  const canvasWidth = sceneMetrics.canvasWidth;
  const canvasHeight = sceneMetrics.canvasHeight;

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

  const deptHue = inspectedActor ? getDepartmentHue(inspectedActor.departmentId) : '#2bb3a3';

  return (
    <section
      aria-label="Bureauhaus Pixel Studio"
      className="flex min-h-0 flex-1 flex-col bg-[var(--bh-bg-canvas)] text-[var(--bh-text-primary)]"
    >
      {/* Studio HUD Controls Bar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-4 py-2 text-xs"
        style={{ fontFamily: 'var(--bh-font-mono)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-0.5">
            {LIGHTING_PRESET_BUTTONS.map((preset) => {
              const active =
                lightingMode === 'manual' && Math.abs(manualHour - preset.hour) < 0.2;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setLightingMode('manual');
                    setManualHour(preset.hour);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] transition-colors ${
                    active
                      ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                      : 'text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                  }`}
                >
                  {renderPresetIcon(preset.id)}
                  {preset.label}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setLightingMode('live')}
              className={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] transition-colors ${
                lightingMode === 'live'
                  ? 'bg-[rgba(43,179,163,0.18)] text-[#2bb3a3]'
                  : 'text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              Live Clock
            </button>
          </div>

          <label className="flex items-center gap-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1">
            <span className="text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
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
              className="h-1.5 w-28 cursor-pointer accent-[#2bb3a3]"
            />
            <span className="w-11 text-right text-[11px] text-[var(--bh-text-primary)] tabular-nums">
              {formatHourClock(activeHour)}
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Studio integer zoom"
            className="flex items-center gap-1 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-0.5"
          >
            <ZoomIn className="ml-1.5 h-3.5 w-3.5 text-[var(--bh-text-muted)]" />
            {ZOOM_LEVELS.map((level) => (
              <button
                key={level}
                type="button"
                aria-pressed={zoom === level}
                onClick={() => setZoom(level)}
                className={`rounded px-2 py-1 text-[11px] tabular-nums transition-colors ${
                  zoom === level
                    ? 'bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                    : 'text-[var(--bh-text-muted)] hover:text-[var(--bh-text-secondary)]'
                }`}
              >
                {String(level)}x
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setUserPaused(!isPaused)}
            aria-pressed={isPaused}
            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] transition-colors ${
              isPaused
                ? 'border-[rgba(224,166,62,0.45)] bg-[rgba(224,166,62,0.14)] text-[#e0a63e]'
                : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
            }`}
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
            onClick={handleShuffleCrew}
            className="inline-flex items-center gap-1.5 rounded border border-[rgba(163,148,232,0.45)] bg-[rgba(163,148,232,0.14)] px-2.5 py-1 text-[11px] text-[#cac0f7] transition-colors hover:bg-[rgba(163,148,232,0.24)]"
          >
            <Shuffle className="h-3.5 w-3.5" />
            Shuffle Crew Look
          </button>

          {onReturnToBoard && (
            <button
              type="button"
              onClick={onReturnToBoard}
              className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2.5 py-1 text-[11px] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
            >
              <Layers className="h-3.5 w-3.5" />
              Ops Board
            </button>
          )}
        </div>
      </div>

      {/* Main Studio Floor + Seat & Artifact Inspector Drawer */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-[#060708] p-4">
          <div className="flex max-w-full items-center justify-center rounded-md border border-[var(--bh-border-hairline)] bg-[#0b0c10] p-1.5 shadow-2xl">
            <canvas
              ref={sceneCanvasRef}
              width={canvasWidth}
              height={canvasHeight}
              onMouseMove={handleCanvasMouseMove}
              onMouseLeave={() => setHoveredTarget(null)}
              onClick={handleCanvasClick}
              aria-label="Bureauhaus Pixel Studio Canvas"
              className={hoveredTarget ? 'block cursor-pointer' : 'block cursor-default'}
              style={{
                width: `min(100%, ${String(canvasWidth)}px, calc((100vh - 14rem) * ${String(canvasWidth)} / ${String(canvasHeight)}))`,
                height: 'auto',
                aspectRatio: `${String(canvasWidth)} / ${String(canvasHeight)}`,
                imageRendering: 'pixelated',
              }}
            />
          </div>

          {/* Quick Crew Roster Pills */}
          <div
            className="mt-3 flex flex-wrap items-center justify-center gap-1.5 text-[11px]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            {actors.map((actor) => {
              const hue = getDepartmentHue(actor.departmentId);
              const selected = inspectedActor?.agentId === actor.agentId;
              return (
                <button
                  key={actor.agentId}
                  type="button"
                  onClick={() => setPinnedTarget({ type: 'agent', agentId: actor.agentId })}
                  className="inline-flex items-center gap-1.5 rounded border px-2 py-1 transition-colors"
                  style={{
                    borderColor: selected ? hue : 'var(--bh-border-hairline)',
                    backgroundColor: selected ? `${hue}22` : 'var(--bh-bg-surface)',
                    color: selected ? 'var(--bh-text-primary)' : 'var(--bh-text-secondary)',
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: hue }}
                  />
                  <span>{actor.displayName}</span>
                  <span className="text-[10px] uppercase text-[var(--bh-text-muted)]">
                    {actor.state}
                  </span>
                </button>
              );
            })}
            {reducedMotion && (
              <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2 py-1 text-[10px] text-[var(--bh-text-muted)]">
                reduced-motion
              </span>
            )}
          </div>
        </div>

        {/* Seat & Artifact Inspector Drawer */}
        <aside
          aria-label="Seat and Artifact Inspector"
          className="flex w-full shrink-0 flex-col border-t border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] lg:w-88 lg:border-l lg:border-t-0"
        >
          <div
            className="flex items-center justify-between border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-4 py-2.5 text-[11px]"
            style={{ fontFamily: 'var(--bh-font-mono)' }}
          >
            <div className="flex items-center gap-2">
              <Sparkles className="h-3.5 w-3.5 text-[var(--bh-dept-art)]" />
              <span className="font-semibold uppercase tracking-wider text-[var(--bh-text-primary)]">
                Seat & Artifact Inspector
              </span>
            </div>
            {pinnedTarget && (
              <button
                type="button"
                onClick={() => setPinnedTarget(null)}
                className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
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
                  <div className="shrink-0 overflow-hidden rounded border border-[var(--bh-border-hairline)] bg-[#0b0e14]">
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
                        className="truncate text-[11px] text-[var(--bh-text-muted)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        {inspectedActor.agentId}
                      </div>
                    </div>

                    <div
                      className="flex flex-wrap items-center gap-1.5 text-[10px]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      <span
                        className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 uppercase"
                        style={{
                          borderColor: `${deptHue}55`,
                          backgroundColor: `${deptHue}18`,
                          color: deptHue,
                        }}
                      >
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: deptHue }}
                        />
                        {inspectedActor.departmentId}
                      </span>

                      <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2 py-0.5 uppercase text-[var(--bh-text-secondary)]">
                        {inspectedActor.state}
                      </span>
                    </div>

                    <div
                      className="text-[11px] text-[var(--bh-text-muted)]"
                      style={{ fontFamily: 'var(--bh-font-mono)' }}
                    >
                      seat: {inspectedActor.seatId}
                    </div>
                  </div>
                </div>

                {/* Active Card Title + Repo/Branch */}
                <div className="space-y-2 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3">
                  <div
                    className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <span>Active Card</span>
                    {inspectedActor.currentCard && (
                      <span className="text-[var(--bh-text-secondary)]">
                        {inspectedActor.currentCard.id} · {inspectedActor.currentCard.column}
                      </span>
                    )}
                  </div>

                  {inspectedActor.currentCard ? (
                    <>
                      <div className="text-xs font-medium leading-snug text-[var(--bh-text-primary)]">
                        {inspectedActor.currentCard.title}
                      </div>

                      <div
                        className="space-y-1 text-[11px] text-[var(--bh-text-secondary)]"
                        style={{ fontFamily: 'var(--bh-font-mono)' }}
                      >
                        <div className="flex items-center gap-1.5 truncate">
                          <GitBranch className="h-3 w-3 shrink-0 text-[var(--bh-text-muted)]" />
                          <span className="truncate">
                            {inspectedRepo ?? 'bureauhaus'}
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
                          className="mt-1 w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]"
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
                        ? 'Ambient studio crew (idle/autonomous patrol until live agents claim cards).'
                        : 'No card currently claimed.'}
                    </div>
                  )}
                </div>

                {/* Lease Countdown */}
                <div
                  className="space-y-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-3 text-xs"
                  style={{ fontFamily: 'var(--bh-font-mono)' }}
                >
                  <div className="text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
                    Lease Countdown
                  </div>
                  {inspectedActor.activeLease && leaseCountdown ? (
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center gap-1.5 font-medium tabular-nums"
                        style={{
                          color: leaseCountdown.urgent ? '#e07a63' : '#2bb3a3',
                        }}
                      >
                        <Clock className="h-3.5 w-3.5" />
                        {leaseCountdown.expired ? 'EXPIRED' : `TTL ${leaseCountdown.label}`}
                      </span>
                      <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--bh-text-secondary)] tabular-nums">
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
                  <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--bh-text-muted)]">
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
                        <div className="overflow-hidden rounded border border-[var(--bh-border-hairline)] bg-[#060708]">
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
                        <div className="flex flex-col items-center justify-center gap-1 rounded border border-dashed border-[var(--bh-border-hairline)] bg-[#0b0e14] px-3 py-4 text-center text-[11px] text-[var(--bh-text-secondary)]">
                          <ImageIcon className="h-5 w-5 text-[var(--bh-dept-art)]" />
                          <span className="truncate max-w-full font-medium text-[var(--bh-text-primary)]">
                            {newestArtifact.label ?? newestArtifact.id}
                          </span>
                          <span className="text-[10px] text-[var(--bh-text-muted)]">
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
                        <div className="truncate text-[10px] text-[var(--bh-text-muted)]">
                          sha256: {newestArtifact.sha256.slice(0, 12)}…
                        </div>
                        <div className="truncate text-[10px] text-[var(--bh-text-muted)]">
                          path: {newestArtifact.storage_path}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11px] text-[var(--bh-text-muted)]">
                      No artifact published on this seat yet.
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
                <div className="text-[10px] uppercase tracking-wider">Station</div>
                <div className="mt-0.5 text-[var(--bh-text-secondary)]">
                  {ISO_PROP_CATALOG[inspectedProp.propType].label} ({inspectedProp.id})
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}
