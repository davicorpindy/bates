/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import type { CardDependency, Group, YoloMode } from '@bates/core';
import {
  GRAPH_CONSTANTS,
  GROUP_COLORS,
  UNGROUPED_COLOR,
  curvePath,
  edgeCurve,
  layoutGraph,
  outPort,
  readableView,
  type GraphGroupInput,
  type GraphLayoutResult,
  type GraphOrientation,
  type GraphTaskInput,
  type GraphTaskState,
  type PlacedEdge,
  type PlacedLane,
  type PlacedStub,
  type Point,
} from '@bates/graph';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bot,
  CheckCircle2,
  Eye,
  EyeOff,
  Flame,
  Hand,
  Lock,
  Maximize2,
  Minus,
  OctagonAlert,
  Plus,
  Rows3,
  Columns3,
  Sparkles,
  User,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { BoardCardView } from '../api/client.js';

export interface GraphContextMenuState {
  x: number;
  y: number;
  kind: 'card' | 'edge' | 'canvas';
  card?: BoardCardView | undefined;
  edge?: PlacedEdge | undefined;
  groupId?: string | null | undefined;
}

export interface GraphViewProps {
  cards: ReadonlyArray<BoardCardView>;
  groups: ReadonlyArray<Group>;
  dependencies: ReadonlyArray<CardDependency>;
  agentNames?: ReadonlyMap<string, string> | undefined;
  selectedCardId: string | null;
  selectedCardIds: ReadonlySet<string>;
  onSelectCard: (card: BoardCardView) => void;
  onToggleMultiSelect: (card: BoardCardView, additive: boolean, range: boolean) => void;
  onAddDependency: (cardId: string, dependsOnId: string) => Promise<void> | void;
  onRemoveDependency: (cardId: string, dependsOnId: string) => Promise<void> | void;
  onReorderGroup: (groupId: string | null, cardIds: string[]) => Promise<void> | void;
  onApproveProposal?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onStartTask?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onMarkDone?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onSetYoloMode?: ((card: BoardCardView, mode: YoloMode) => Promise<void> | void) | undefined;
  onWithdrawOrDelete?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onCreateTaskInGroup?: ((groupId: string | null) => void) | undefined;
}

export function mapCardColumnToGraphState(column: BoardCardView['column']): GraphTaskState {
  switch (column) {
    case 'backlog':
      return 'proposed';
    case 'ready':
    case 'blocked':
      return 'todo';
    case 'in_progress':
      return 'doing';
    case 'review':
      return 'review';
    case 'done':
    case 'archived':
      return 'done';
  }
}

export function buildGraphLayoutInput(
  cards: ReadonlyArray<BoardCardView>,
  groups: ReadonlyArray<Group>,
  dependencies: ReadonlyArray<CardDependency>,
): {
  tasks: GraphTaskInput[];
  graphGroups: GraphGroupInput[];
  cardById: Map<string, BoardCardView>;
} {
  const activeCards = cards.filter((c) => c.column !== 'archived');
  const cardById = new Map<string, BoardCardView>(activeCards.map((c) => [c.id, c]));

  const depsMap = new Map<string, string[]>();
  for (const dep of dependencies) {
    if (!cardById.has(dep.card_id) || !cardById.has(dep.depends_on_id)) {
      continue;
    }
    const list = depsMap.get(dep.card_id);
    if (list) {
      if (!list.includes(dep.depends_on_id)) {
        list.push(dep.depends_on_id);
      }
    } else {
      depsMap.set(dep.card_id, [dep.depends_on_id]);
    }
  }

  for (const card of activeCards) {
    if (card.blocked_by.length === 0) continue;
    const list = depsMap.get(card.id) ?? [];
    for (const blockerId of card.blocked_by) {
      if (cardById.has(blockerId) && !list.includes(blockerId)) {
        list.push(blockerId);
      }
    }
    depsMap.set(card.id, list);
  }

  const graphGroups: GraphGroupInput[] = [...groups]
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
    .map((g, idx) => ({
      id: g.id,
      name: g.name,
      color: g.color ?? GROUP_COLORS[idx % GROUP_COLORS.length],
    }));

  const tasks: GraphTaskInput[] = activeCards.map((card) => ({
    id: card.id,
    displayId: card.display_id ?? card.id,
    title: card.title,
    state: mapCardColumnToGraphState(card.column),
    groupId: card.group_id ?? null,
    deps: depsMap.get(card.id) ?? [],
    manualOrder: card.manual_order ?? 0,
    yoloMode: card.yolo_mode ?? 'off',
  }));

  return { tasks, graphGroups, cardById };
}

export function buildActionableTiers(cards: ReadonlyArray<BoardCardView>): string[][] {
  const askingOrReview: string[] = [];
  const doing: string[] = [];
  const readyUnblocked: string[] = [];
  const proposed: string[] = [];

  for (const card of cards) {
    if (card.waiting_for_human || card.column === 'review') {
      askingOrReview.push(card.id);
    } else if (card.column === 'in_progress') {
      doing.push(card.id);
    } else if (card.column === 'ready' && !card.derived_blocked && card.blocked_by.length === 0) {
      readyUnblocked.push(card.id);
    } else if (card.column === 'backlog') {
      proposed.push(card.id);
    }
  }

  return [askingOrReview, doing, readyUnblocked, proposed].filter((tier) => tier.length > 0);
}

const DEFAULT_LEVEL_GAP = 90;
const MIN_LEVEL_GAP = 30;
const MAX_LEVEL_GAP = 240;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.0;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function stateLabelForCard(card: BoardCardView): string {
  if (card.waiting_for_human) return 'Waiting for you';
  if (card.column === 'blocked' || (card.column === 'ready' && card.derived_blocked)) {
    return 'Blocked';
  }
  switch (card.column) {
    case 'backlog':
      return 'Proposed';
    case 'ready':
      return 'To do';
    case 'in_progress':
      return 'Doing';
    case 'review':
      return 'Review';
    case 'done':
      return 'Done';
    case 'archived':
      return 'Archived';
  }
}

function cardSurfaceClasses(
  card: BoardCardView,
  isSelected: boolean,
  isMultiSelected: boolean,
  isYoloCovered: boolean,
  isStopBefore: boolean,
  dimmed: boolean,
): string {
  const state = mapCardColumnToGraphState(card.column);
  const isBlocked =
    card.column === 'blocked' ||
    (state !== 'done' && state !== 'proposed' && (card.derived_blocked || card.blocked_by.length > 0));

  const classes = [
    'group absolute select-none rounded-md border text-left transition-all duration-150',
    'bg-[var(--bh-bg-surface)] text-[var(--bh-text-primary)]',
  ];

  if (state === 'proposed') classes.push('bh-card-proposed');
  if (isBlocked) classes.push('bh-card-blocked');
  if (state === 'doing' && !card.waiting_for_human) classes.push('bh-card-doing');
  if (card.waiting_for_human) classes.push('bh-card-asking');
  if (state === 'review') classes.push('bh-card-review');
  if (state === 'done') classes.push('bh-card-done');
  if (isYoloCovered && !card.waiting_for_human) classes.push('bh-card-yolo');
  if (isStopBefore) classes.push('bh-card-yolo-stop');

  if (isSelected || isMultiSelected) {
    classes.push('ring-2 ring-[var(--bh-dept-core)] border-[var(--bh-dept-core)]');
  } else if (card.waiting_for_human) {
    classes.push('border-[var(--bh-state-ask)]');
  } else if (isBlocked) {
    classes.push('border-[rgba(224,122,99,0.55)]');
  } else if (state === 'review') {
    classes.push('border-[rgba(224,166,62,0.65)]');
  } else if (state === 'doing') {
    classes.push('border-[rgba(111,168,220,0.65)]');
  } else {
    classes.push('border-[var(--bh-border-hairline)] hover:border-[var(--bh-text-muted)]');
  }

  if (dimmed) {
    classes.push('opacity-30');
  }

  return classes.join(' ');
}

export function GraphView({
  cards,
  groups,
  dependencies,
  agentNames,
  selectedCardId,
  selectedCardIds,
  onSelectCard,
  onToggleMultiSelect,
  onAddDependency,
  onRemoveDependency,
  onReorderGroup,
  onApproveProposal,
  onStartTask,
  onMarkDone,
  onSetYoloMode,
  onWithdrawOrDelete,
  onCreateTaskInGroup,
}: GraphViewProps) {
  const [orientation, setOrientation] = useState<GraphOrientation>('horizontal');
  const [manualMode, setManualMode] = useState<boolean>(false);
  const [levelGap, setLevelGap] = useState<number>(DEFAULT_LEVEL_GAP);
  const [showDone, setShowDone] = useState<boolean>(true);
  const [expandedDoneGroups, setExpandedDoneGroups] = useState<Set<string>>(() => new Set());
  const [groupFilter, setGroupFilter] = useState<string | null | 'all'>('all');
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);
  const [hoveredEdgeKey, setHoveredEdgeKey] = useState<string | null>(null);
  const [camera, setCamera] = useState<{ k: number; x: number; y: number }>({
    k: 1,
    x: 24,
    y: 24,
  });
  const [cameraAnimated, setCameraAnimated] = useState<boolean>(false);
  const [contextMenu, setContextMenu] = useState<GraphContextMenuState | null>(null);
  const [dragConnect, setDragConnect] = useState<{
    fromId: string;
    startPoint: Point;
    cursorPoint: Point;
    hoverTargetId: string | null;
  } | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const panStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const initialFramedRef = useRef<boolean>(false);

  const { tasks, graphGroups, cardById } = useMemo(
    () => buildGraphLayoutInput(cards, groups, dependencies),
    [cards, groups, dependencies],
  );

  const focusedTaskId = hoveredCardId ?? selectedCardId;

  const normalizedGroupFilter = useMemo(() => {
    if (groupFilter === 'all') return undefined;
    return groupFilter;
  }, [groupFilter]);

  const layout: GraphLayoutResult = useMemo(
    () =>
      layoutGraph(tasks, graphGroups, {
        orientation,
        levelGap,
        manualMode,
        showDone,
        expandedDoneGroups,
        groupFilter: normalizedGroupFilter,
        focusedTaskId,
      }),
    [
      tasks,
      graphGroups,
      orientation,
      levelGap,
      manualMode,
      showDone,
      expandedDoneGroups,
      normalizedGroupFilter,
      focusedTaskId,
    ],
  );

  const applyCamera = useCallback(
    (next: { k: number; x: number; y: number }, animate = true) => {
      setCameraAnimated(animate);
      setCamera({
        k: clamp(next.k, MIN_ZOOM, MAX_ZOOM),
        x: next.x,
        y: next.y,
      });
    },
    [],
  );

  const fitGraphToViewport = useCallback(
    (preferReadable = false) => {
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || layout.width <= 0 || layout.height <= 0) {
        return;
      }
      if (preferReadable) {
        const tiers = buildActionableTiers(cards);
        const view = readableView(
          { left: 20, top: 20, right: rect.width - 20, bottom: rect.height - 20 },
          layout,
          tiers,
          0.65,
        );
        applyCamera(view, true);
        return;
      }
      const pad = 28;
      const availW = Math.max(120, rect.width - pad * 2);
      const availH = Math.max(120, rect.height - pad * 2);
      const k = clamp(Math.min(availW / layout.width, availH / layout.height), MIN_ZOOM, 1.15);
      const x = (rect.width - layout.width * k) / 2;
      const y = (rect.height - layout.height * k) / 2;
      applyCamera({ k, x, y }, true);
    },
    [applyCamera, cards, layout],
  );

  useEffect(() => {
    if (initialFramedRef.current || tasks.length === 0) return;
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    initialFramedRef.current = true;
    const tiers = buildActionableTiers(cards);
    const view = readableView(
      { left: 20, top: 20, right: rect.width - 20, bottom: rect.height - 20 },
      layout,
      tiers,
      0.65,
    );
    applyCamera(view, false);
  }, [applyCamera, cards, layout, tasks.length]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key === 'l' || event.key === 'L') {
        event.preventDefault();
        setOrientation((o) => (o === 'horizontal' ? 'vertical' : 'horizontal'));
      } else if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        setManualMode((m) => !m);
      } else if (event.key === 'h' || event.key === 'H') {
        event.preventDefault();
        setShowDone((s) => !s);
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        fitGraphToViewport(false);
      } else if (event.key === '[') {
        event.preventDefault();
        setLevelGap((g) => clamp(g - 30, MIN_LEVEL_GAP, MAX_LEVEL_GAP));
      } else if (event.key === ']') {
        event.preventDefault();
        setLevelGap((g) => clamp(g + 30, MIN_LEVEL_GAP, MAX_LEVEL_GAP));
      } else if (event.key === '=' || event.key === '+') {
        event.preventDefault();
        applyCamera({ ...camera, k: camera.k + 0.15 }, true);
      } else if (event.key === '-') {
        event.preventDefault();
        applyCamera({ ...camera, k: camera.k - 0.15 }, true);
      } else if (event.key === 'Escape') {
        setContextMenu(null);
        setDragConnect(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [applyCamera, camera, fitGraphToViewport]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [contextMenu]);

  const toGraphCoords = useCallback(
    (clientX: number, clientY: number): Point => {
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - camera.x) / camera.k,
        y: (clientY - rect.top - camera.y) / camera.k,
      };
    },
    [camera],
  );

  const handleViewportWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextK = clamp(camera.k * factor, MIN_ZOOM, MAX_ZOOM);
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const gx = (px - camera.x) / camera.k;
      const gy = (py - camera.y) / camera.k;
      applyCamera(
        {
          k: nextK,
          x: px - gx * nextK,
          y: py - gy * nextK,
        },
        false,
      );
    } else {
      applyCamera(
        {
          ...camera,
          x: camera.x - e.deltaX,
          y: camera.y - e.deltaY,
        },
        false,
      );
    }
  };

  const handleViewportPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-graph-interactive="true"]')) return;
    setContextMenu(null);
    panStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: camera.x,
      origY: camera.y,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleViewportPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragConnect) {
      const cursorPoint = toGraphCoords(e.clientX, e.clientY);
      const targetEl = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest(
        '[data-graph-card-id]',
      ) as HTMLElement | null;
      const hoverTargetId = targetEl?.dataset.graphCardId ?? null;
      setDragConnect((prev) =>
        prev
          ? {
              ...prev,
              cursorPoint,
              hoverTargetId: hoverTargetId !== prev.fromId ? hoverTargetId : null,
            }
          : null,
      );
      return;
    }

    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== e.pointerId) return;
    const dx = e.clientX - pan.startX;
    const dy = e.clientY - pan.startY;
    if (Math.hypot(dx, dy) > 3) {
      pan.moved = true;
    }
    applyCamera({ ...camera, x: pan.origX + dx, y: pan.origY + dy }, false);
  };

  const handleViewportPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragConnect) {
      const fromId = dragConnect.fromId;
      const targetId = dragConnect.hoverTargetId;
      setDragConnect(null);
      if (targetId && targetId !== fromId) {
        void onAddDependency(targetId, fromId);
      }
      return;
    }
    const pan = panStateRef.current;
    if (pan && pan.pointerId === e.pointerId) {
      panStateRef.current = null;
    }
  };

  const handleToggleStub = (stub: PlacedStub) => {
    const key = stub.groupId ?? '';
    setExpandedDoneGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleManualShift = (card: BoardCardView, delta: -1 | 1) => {
    const gid = card.group_id ?? null;
    const laneCards = cards
      .filter((c) => c.column !== 'archived' && (c.group_id ?? null) === gid)
      .sort(
        (a, b) =>
          (a.manual_order ?? 0) - (b.manual_order ?? 0) ||
          a.rank.localeCompare(b.rank) ||
          a.id.localeCompare(b.id),
      );
    const idx = laneCards.findIndex((c) => c.id === card.id);
    if (idx < 0) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= laneCards.length) return;
    const reordered = [...laneCards];
    const [moved] = reordered.splice(idx, 1);
    if (!moved) return;
    reordered.splice(nextIdx, 0, moved);
    void onReorderGroup(
      gid,
      reordered.map((c) => c.id),
    );
  };

  const yoloActiveCount = useMemo(
    () => (layout.yolo?.targets.length ?? 0) + (layout.yolo?.stopBefore.length ?? 0),
    [layout.yolo],
  );
  const doneCount = useMemo(
    () => cards.filter((c) => c.column === 'done').length,
    [cards],
  );
  const hasUngrouped = useMemo(
    () => cards.some((c) => c.column !== 'archived' && !c.group_id),
    [cards],
  );

  const isVertical = layout.vertical;
  const focus = layout.focus;

  return (
    <div
      data-testid="graph-view"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bh-bg-canvas)]"
    >
      {/* Graph toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-[11px]"
        style={{ fontFamily: 'var(--bh-font-mono)' }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setGroupFilter('all')}
            className={`rounded border px-2 py-1 transition-colors ${
              groupFilter === 'all'
                ? 'border-[var(--bh-dept-core)] bg-[rgba(43,179,163,0.14)] text-[var(--bh-text-primary)]'
                : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
            }`}
          >
            All lanes ({String(tasks.length)})
          </button>

          {graphGroups.map((g) => {
            const active = groupFilter === g.id;
            const count = tasks.filter((t) => t.groupId === g.id).length;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => setGroupFilter((prev) => (prev === g.id ? 'all' : g.id))}
                className="inline-flex items-center gap-1.5 rounded border px-2 py-1 transition-colors"
                style={{
                  borderColor: active ? g.color : 'var(--bh-border-hairline)',
                  backgroundColor: active ? `${g.color}22` : 'var(--bh-bg-canvas)',
                  color: active ? 'var(--bh-text-primary)' : 'var(--bh-text-secondary)',
                }}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: g.color }}
                />
                {g.name}
                <span className="text-[var(--bh-text-muted)] tabular-nums">{String(count)}</span>
              </button>
            );
          })}

          {hasUngrouped && (
            <button
              type="button"
              onClick={() => setGroupFilter((prev) => (prev === null ? 'all' : null))}
              className={`rounded border px-2 py-1 transition-colors ${
                groupFilter === null
                  ? 'border-[var(--bh-text-secondary)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-primary)]'
                  : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-muted)] hover:text-[var(--bh-text-primary)]'
              }`}
            >
              Ungrouped
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {yoloActiveCount > 0 && (
            <span
              data-testid="yolo-chip"
              className="inline-flex items-center gap-1 rounded border border-[rgba(245,185,66,0.5)] bg-[rgba(245,185,66,0.14)] px-2 py-1 text-[10px] font-semibold text-[var(--bh-state-yolo)]"
            >
              <Flame className="h-3 w-3" />
              YOLO · {String(yoloActiveCount)}
            </span>
          )}

          <button
            type="button"
            onClick={() =>
              setOrientation((o) => (o === 'horizontal' ? 'vertical' : 'horizontal'))
            }
            aria-label="Toggle graph orientation"
            title="Toggle Horizontal / Vertical orientation (L)"
            className="inline-flex items-center gap-1.5 rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-2 py-1 text-[var(--bh-text-secondary)] hover:border-[var(--bh-dept-core)] hover:text-[var(--bh-text-primary)]"
          >
            {isVertical ? <Rows3 className="h-3.5 w-3.5" /> : <Columns3 className="h-3.5 w-3.5" />}
            {isVertical ? 'Vertical' : 'Horizontal'}
            <kbd className="rounded border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
              L
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => setManualMode((m) => !m)}
            aria-pressed={manualMode}
            title="Toggle Auto vs Manual lane ordering (M)"
            className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 transition-colors ${
              manualMode
                ? 'border-[var(--bh-dept-qa)] bg-[rgba(224,166,62,0.14)] text-[var(--bh-dept-qa)]'
                : 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
            }`}
          >
            <Hand className="h-3.5 w-3.5" />
            {manualMode ? 'Manual' : 'Auto'}
            <kbd className="rounded border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
              M
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => setShowDone((s) => !s)}
            aria-pressed={showDone}
            title="Show or hide Done tasks (H)"
            className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 transition-colors ${
              showDone
                ? 'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]'
                : 'border-[var(--bh-dept-sound)] bg-[rgba(163,148,232,0.14)] text-[var(--bh-dept-sound)]'
            }`}
          >
            {showDone ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            Done ({String(doneCount)})
            <kbd className="rounded border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
              H
            </kbd>
          </button>

          <div className="inline-flex items-center rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)]">
            <button
              type="button"
              onClick={() => setLevelGap((g) => clamp(g - 30, MIN_LEVEL_GAP, MAX_LEVEL_GAP))}
              title="Tighten depth gap ([)"
              aria-label="Tighten depth spacing"
              className="px-1.5 py-1 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
            >
              <Minus className="h-3 w-3" />
            </button>
            <span className="px-1.5 text-[10px] text-[var(--bh-text-muted)] tabular-nums">
              gap {String(levelGap)}
            </span>
            <button
              type="button"
              onClick={() => setLevelGap((g) => clamp(g + 30, MIN_LEVEL_GAP, MAX_LEVEL_GAP))}
              title="Widen depth gap (])"
              aria-label="Widen depth spacing"
              className="px-1.5 py-1 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Interactive pan/zoom canvas */}
      <div
        ref={viewportRef}
        onWheel={handleViewportWheel}
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerUp}
        onContextMenu={(e: ReactMouseEvent<HTMLDivElement>) => {
          const target = e.target as HTMLElement;
          if (target.closest('[data-graph-interactive="true"]')) return;
          e.preventDefault();
          const laneEl = target.closest('[data-lane-id]') as HTMLElement | null;
          const rawLaneId = laneEl?.dataset.laneId;
          setContextMenu({
            x: e.clientX,
            y: e.clientY,
            kind: 'canvas',
            groupId: rawLaneId === '' ? null : rawLaneId,
          });
        }}
        className="relative min-h-0 flex-1 cursor-grab overflow-hidden active:cursor-grabbing"
      >
        {tasks.length === 0 ? (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <div className="max-w-sm space-y-2 rounded-md border border-dashed border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] p-6">
              <p className="text-sm font-medium text-[var(--bh-text-primary)]">
                No tasks in graph yet
              </p>
              <p className="text-xs text-[var(--bh-text-secondary)]">
                Create a card or propose a dependency chain to visualize swimlanes, critical paths, and YOLO targets.
              </p>
            </div>
          </div>
        ) : (
          <div
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate(${String(camera.x)}px, ${String(camera.y)}px) scale(${String(camera.k)})`,
              transformOrigin: '0 0',
              transition: cameraAnimated ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
            }}
            className="relative"
          >
            {/* Swimlane tracks */}
            {layout.lanes.map((lane: PlacedLane) => {
              const laneColor = lane.color === UNGROUPED_COLOR ? 'var(--faint)' : lane.color;
              return (
                <div
                  key={lane.id ?? '__ungrouped__'}
                  data-lane-id={lane.id ?? ''}
                  style={{
                    left: lane.left,
                    top: lane.top,
                    width: Math.max(220, lane.width),
                    height: Math.max(120, lane.height),
                  }}
                  className="absolute rounded-lg border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]/55"
                >
                  <div
                    className="flex items-center justify-between gap-2 border-b border-[var(--bh-border-hairline)]/60 px-3 py-1.5 text-[11px]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <div className="flex items-center gap-2 truncate">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: laneColor }}
                      />
                      <span className="truncate font-semibold text-[var(--bh-text-primary)]">
                        {lane.name}
                      </span>
                    </div>
                    <span className="shrink-0 text-[10px] text-[var(--bh-text-muted)] tabular-nums">
                      {String(lane.done)}/{String(lane.total)} done
                    </span>
                  </div>
                </div>
              );
            })}

            {/* Dependency SVG Layer */}
            <svg
              width={Math.max(1, layout.width)}
              height={Math.max(1, layout.height)}
              className="pointer-events-none absolute inset-0 overflow-visible"
            >
              <defs>
                <marker
                  id="bh-arrow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--bh-text-muted)" />
                </marker>
                <marker
                  id="bh-arrow-live"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--bh-dept-core)" />
                </marker>
                <marker
                  id="bh-arrow-yolo"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--bh-state-yolo)" />
                </marker>
              </defs>

              {layout.edges.map((edge) => {
                const key = `${edge.from}>${edge.to}`;
                const fromCard = cardById.get(edge.from);
                const toCard = cardById.get(edge.to);
                const isImpliedHidden = edge.implied === true && edge.revealed !== true && hoveredEdgeKey !== key;
                const isLive = fromCard?.column === 'in_progress' || toCard?.column === 'in_progress';
                const isDimmed =
                  focus !== undefined &&
                  !edge.focused &&
                  hoveredEdgeKey !== key;
                const strokeColor = edge.yolo
                  ? 'var(--bh-state-yolo)'
                  : isLive
                    ? 'var(--bh-dept-core)'
                    : 'var(--bh-text-muted)';
                const markerId = edge.yolo
                  ? 'url(#bh-arrow-yolo)'
                  : isLive
                    ? 'url(#bh-arrow-live)'
                    : 'url(#bh-arrow)';
                const d = curvePath(edge.segs);

                return (
                  <g
                    key={key}
                    style={{
                      display: isImpliedHidden ? 'none' : undefined,
                      opacity: isDimmed ? 0.16 : 1,
                    }}
                  >
                    <path
                      d={d}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={edge.yolo ? 3 : hoveredEdgeKey === key ? 2.5 : 1.75}
                      strokeDasharray={edge.implied ? '5 4' : undefined}
                      markerEnd={markerId}
                      className={`${isLive && !edge.implied ? 'bh-edge-live' : ''} ${edge.yolo ? 'bh-edge-yolo' : ''}`}
                    />
                    <path
                      data-graph-interactive="true"
                      d={d}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={14}
                      className="pointer-events-auto cursor-pointer"
                      onMouseEnter={() => setHoveredEdgeKey(key)}
                      onMouseLeave={() => setHoveredEdgeKey((prev) => (prev === key ? null : prev))}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setContextMenu({
                          x: e.clientX,
                          y: e.clientY,
                          kind: 'edge',
                          edge,
                        });
                      }}
                    />
                  </g>
                );
              })}

              {dragConnect && (
                <path
                  d={curvePath([
                    edgeCurve(
                      dragConnect.startPoint,
                      dragConnect.cursorPoint,
                      isVertical,
                      36,
                      0,
                    ),
                  ])}
                  fill="none"
                  stroke="var(--bh-dept-core)"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                  markerEnd="url(#bh-arrow-live)"
                />
              )}
            </svg>

            {/* Folded "N done" stubs */}
            {layout.stubs.map((stub) => (
              <button
                key={stub.key}
                type="button"
                data-graph-interactive="true"
                onClick={() => handleToggleStub(stub)}
                style={{
                  left: stub.x,
                  top: stub.y,
                  width: GRAPH_CONSTANTS.CW,
                  height: GRAPH_CONSTANTS.STUB,
                  fontFamily: 'var(--bh-font-mono)',
                }}
                className="absolute flex items-center justify-between rounded-md border border-dashed border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-3 text-xs text-[var(--bh-text-secondary)] transition-colors hover:border-[var(--bh-dept-core)] hover:text-[var(--bh-text-primary)]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--bh-dept-core)]" />
                  {stub.open
                    ? `Collapse ${String(stub.ids.length)} done`
                    : `${String(stub.folded.length)} done`}
                </span>
                <span className="text-[10px] text-[var(--bh-text-muted)]">
                  {stub.open ? 'Hide' : 'Expand'}
                </span>
              </button>
            ))}

            {/* Task cards */}
            {tasks.map((task) => {
              const coord = layout.pos.get(task.id);
              const card = cardById.get(task.id);
              if (!coord || !card) return null;

              const isSelected = selectedCardId === card.id;
              const isMultiSelected = selectedCardIds.has(card.id);
              const isYoloCovered = layout.yolo?.cover.has(card.id) ?? false;
              const isStopBefore =
                (layout.yolo?.stopBefore.includes(card.id) ?? false) ||
                card.yolo_mode === 'yolo_before';
              const isInFocus =
                focus === undefined ||
                focus.upstream.has(card.id) ||
                focus.downstream.has(card.id);
              const isDropTarget = dragConnect?.hoverTargetId === card.id;
              const agentDisplay = card.active_lease_agent_id
                ? agentNames?.get(card.active_lease_agent_id) ?? card.active_lease_agent_id
                : null;
              const starterLabel =
                card.started_by === 'human'
                  ? 'Human'
                  : agentDisplay ?? card.started_by;

              return (
                <div
                  key={card.id}
                  data-graph-interactive="true"
                  data-graph-card-id={card.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${card.display_id ?? card.id}: ${card.title}`}
                  onMouseEnter={() => setHoveredCardId(card.id)}
                  onMouseLeave={() =>
                    setHoveredCardId((prev) => (prev === card.id ? null : prev))
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (e.metaKey || e.ctrlKey || e.shiftKey) {
                      onToggleMultiSelect(card, e.metaKey || e.ctrlKey, e.shiftKey);
                    } else {
                      onSelectCard(card);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectCard(card);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setContextMenu({
                      x: e.clientX,
                      y: e.clientY,
                      kind: 'card',
                      card,
                    });
                  }}
                  style={{
                    left: coord.x,
                    top: coord.y,
                    width: GRAPH_CONSTANTS.CW,
                    height: GRAPH_CONSTANTS.CH,
                  }}
                  className={`${cardSurfaceClasses(
                    card,
                    isSelected,
                    isMultiSelected,
                    isYoloCovered,
                    isStopBefore,
                    !isInFocus,
                  )} ${isDropTarget ? 'ring-2 ring-[var(--bh-dept-core)]' : ''} cursor-pointer p-2.5 flex flex-col justify-between`}
                >
                  <div
                    className="flex items-center justify-between gap-1.5 text-[10px]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-semibold text-[var(--bh-text-secondary)]">
                        {card.display_id ?? card.id}
                      </span>
                      <span className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1 py-0.2 text-[9px] text-[var(--bh-text-muted)]">
                        {card.priority}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {card.waiting_for_human && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-[rgba(240,98,93,0.2)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--bh-state-ask)]">
                          Waiting
                        </span>
                      )}
                      {isStopBefore && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-[rgba(245,185,66,0.55)] bg-[rgba(245,185,66,0.16)] px-1 py-0.5 text-[9px] font-bold text-[var(--bh-state-yolo)]">
                          <OctagonAlert className="h-2.5 w-2.5" />
                          STOP
                        </span>
                      )}
                      {!isStopBefore && (card.yolo_mode === 'yolo' || isYoloCovered) && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-[rgba(245,185,66,0.55)] bg-[rgba(245,185,66,0.18)] px-1 py-0.5 text-[9px] font-bold text-[var(--bh-state-yolo)]">
                          <Flame className="h-2.5 w-2.5" />
                          YOLO
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="line-clamp-2 text-[12px] font-medium leading-snug text-[var(--bh-text-primary)]">
                    {card.title}
                  </p>

                  <div
                    className="flex items-center justify-between gap-1.5 text-[10px]"
                    style={{ fontFamily: 'var(--bh-font-mono)' }}
                  >
                    <span className="inline-flex items-center gap-1 text-[var(--bh-text-secondary)]">
                      {(card.column === 'blocked' || (card.column === 'ready' && card.derived_blocked)) && (
                        <Lock className="h-2.5 w-2.5 text-[var(--bh-state-blocked)]" />
                      )}
                      {card.column === 'in_progress' && !card.waiting_for_human && (
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--bh-dept-core)] animate-pulse" />
                      )}
                      {stateLabelForCard(card)}
                    </span>

                    <div className="flex items-center gap-1">
                      {starterLabel && (
                        <span className="inline-flex max-w-[96px] items-center gap-1 truncate rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] px-1.5 py-0.5 text-[9px] text-[var(--bh-text-secondary)]">
                          {card.started_by === 'human' ? (
                            <User className="h-2.5 w-2.5 text-[var(--bh-dept-qa)]" />
                          ) : (
                            <Bot className="h-2.5 w-2.5 text-[var(--bh-dept-core)]" />
                          )}
                          <span className="truncate">{starterLabel}</span>
                        </span>
                      )}

                      {manualMode && (
                        <div
                          className="inline-flex items-center gap-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => handleManualShift(card, -1)}
                            aria-label={`Move ${card.display_id ?? card.id} earlier in lane`}
                            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-0.5 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                          >
                            {isVertical ? (
                              <ArrowLeft className="h-2.5 w-2.5" />
                            ) : (
                              <ArrowUp className="h-2.5 w-2.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleManualShift(card, 1)}
                            aria-label={`Move ${card.display_id ?? card.id} later in lane`}
                            className="rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-0.5 text-[var(--bh-text-secondary)] hover:text-[var(--bh-text-primary)]"
                          >
                            {isVertical ? (
                              <ArrowRight className="h-2.5 w-2.5" />
                            ) : (
                              <ArrowDown className="h-2.5 w-2.5" />
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Output dependency drag-to-connect port handle */}
                  <button
                    type="button"
                    data-graph-interactive="true"
                    aria-label={`Connect dependency from ${card.display_id ?? card.id}`}
                    title="Drag onto a downstream task to add dependency"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      const startPoint = outPort(coord, isVertical);
                      setDragConnect({
                        fromId: card.id,
                        startPoint,
                        cursorPoint: startPoint,
                        hoverTargetId: null,
                      });
                    }}
                    onClick={(e) => e.stopPropagation()}
                    style={
                      isVertical
                        ? { bottom: -6, left: '50%', transform: 'translateX(-50%)' }
                        : { right: -6, top: '50%', transform: 'translateY(-50%)' }
                    }
                    className="bh-port-handle absolute h-3 w-3 rounded-full border border-[var(--bh-dept-core)] bg-[var(--bh-bg-surface)] opacity-0 transition-opacity group-hover:opacity-100 hover:scale-125 hover:bg-[var(--bh-dept-core)]"
                  />
                </div>
              );
            })}
          </div>
        )}

        {/* Floating zoom & fit controls */}
        <div
          data-graph-interactive="true"
          className="absolute bottom-3 right-3 flex items-center gap-1 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]/95 p-1 shadow-lg backdrop-blur-xs"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <button
            type="button"
            onClick={() => applyCamera({ ...camera, k: camera.k - 0.15 }, true)}
            aria-label="Zoom out"
            className="rounded p-1.5 text-[var(--bh-text-secondary)] hover:bg-[var(--bh-bg-elevated)] hover:text-[var(--bh-text-primary)]"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[42px] text-center text-[10px] text-[var(--bh-text-secondary)] tabular-nums">
            {String(Math.round(camera.k * 100))}%
          </span>
          <button
            type="button"
            onClick={() => applyCamera({ ...camera, k: camera.k + 0.15 }, true)}
            aria-label="Zoom in"
            className="rounded p-1.5 text-[var(--bh-text-secondary)] hover:bg-[var(--bh-bg-elevated)] hover:text-[var(--bh-text-primary)]"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => fitGraphToViewport(false)}
            aria-label="Fit graph to screen"
            title="Fit graph (F)"
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] text-[var(--bh-text-secondary)] hover:bg-[var(--bh-bg-elevated)] hover:text-[var(--bh-text-primary)]"
          >
            <Maximize2 className="h-3 w-3" />
            Fit
          </button>
          <button
            type="button"
            onClick={() => fitGraphToViewport(true)}
            aria-label="Focus actionable tasks"
            title="Frame actionable tasks"
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] text-[var(--bh-dept-core)] hover:bg-[var(--bh-bg-elevated)]"
          >
            <Sparkles className="h-3 w-3" />
            Focus
          </button>
        </div>

        {/* Right-click context menu */}
        {contextMenu && (
          <div
            data-graph-interactive="true"
            role="menu"
            style={{
              left: contextMenu.x,
              top: contextMenu.y,
              fontFamily: 'var(--bh-font-mono)',
            }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 min-w-[180px] rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] py-1 text-xs shadow-2xl"
          >
            {contextMenu.kind === 'card' && contextMenu.card && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onSelectCard(contextMenu.card!);
                    setContextMenu(null);
                  }}
                  className="block w-full px-3 py-1.5 text-left text-[var(--bh-text-primary)] hover:bg-[var(--bh-bg-elevated)]"
                >
                  Open Task Drawer
                </button>
                {contextMenu.card.column === 'backlog' && onApproveProposal && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void onApproveProposal(contextMenu.card!);
                      setContextMenu(null);
                    }}
                    className="block w-full px-3 py-1.5 text-left text-[var(--bh-dept-core)] hover:bg-[var(--bh-bg-elevated)]"
                  >
                    Approve Proposal (A)
                  </button>
                )}
                {contextMenu.card.column === 'ready' && onStartTask && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void onStartTask(contextMenu.card!);
                      setContextMenu(null);
                    }}
                    className="block w-full px-3 py-1.5 text-left text-[var(--bh-dept-release)] hover:bg-[var(--bh-bg-elevated)]"
                  >
                    Start Task (S)
                  </button>
                )}
                {contextMenu.card.column !== 'done' && onMarkDone && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void onMarkDone(contextMenu.card!);
                      setContextMenu(null);
                    }}
                    className="block w-full px-3 py-1.5 text-left text-[var(--bh-text-primary)] hover:bg-[var(--bh-bg-elevated)]"
                  >
                    Mark Done (D)
                  </button>
                )}
                {onSetYoloMode && contextMenu.card.column !== 'done' && (
                  <>
                    <div className="my-1 border-t border-[var(--bh-border-hairline)]" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        void onSetYoloMode(
                          contextMenu.card!,
                          contextMenu.card!.yolo_mode === 'yolo' ? 'off' : 'yolo',
                        );
                        setContextMenu(null);
                      }}
                      className="block w-full px-3 py-1.5 text-left text-[var(--bh-state-yolo)] hover:bg-[var(--bh-bg-elevated)]"
                    >
                      {contextMenu.card.yolo_mode === 'yolo' ? 'Clear YOLO' : 'YOLO up to here'}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        void onSetYoloMode(
                          contextMenu.card!,
                          contextMenu.card!.yolo_mode === 'yolo_before' ? 'off' : 'yolo_before',
                        );
                        setContextMenu(null);
                      }}
                      className="block w-full px-3 py-1.5 text-left text-[var(--bh-state-yolo)] hover:bg-[var(--bh-bg-elevated)]"
                    >
                      {contextMenu.card.yolo_mode === 'yolo_before'
                        ? 'Clear Stop Before'
                        : 'Stop before (yolo_before)'}
                    </button>
                  </>
                )}
                {contextMenu.card.column === 'backlog' && onWithdrawOrDelete && (
                  <>
                    <div className="my-1 border-t border-[var(--bh-border-hairline)]" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        void onWithdrawOrDelete(contextMenu.card!);
                        setContextMenu(null);
                      }}
                      className="block w-full px-3 py-1.5 text-left text-[var(--bh-state-blocked)] hover:bg-[var(--bh-bg-elevated)]"
                    >
                      Withdraw Proposal
                    </button>
                  </>
                )}
              </>
            )}

            {contextMenu.kind === 'edge' && contextMenu.edge && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void onRemoveDependency(contextMenu.edge!.to, contextMenu.edge!.from);
                  setContextMenu(null);
                }}
                className="block w-full px-3 py-1.5 text-left text-[var(--bh-state-blocked)] hover:bg-[var(--bh-bg-elevated)]"
              >
                Remove Dependency ({contextMenu.edge.from} → {contextMenu.edge.to})
              </button>
            )}

            {contextMenu.kind === 'canvas' && (
              <>
                {onCreateTaskInGroup && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onCreateTaskInGroup(contextMenu.groupId ?? null);
                      setContextMenu(null);
                    }}
                    className="block w-full px-3 py-1.5 text-left text-[var(--bh-dept-core)] hover:bg-[var(--bh-bg-elevated)]"
                  >
                    New Task{contextMenu.groupId ? ' in Lane' : ''}
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    fitGraphToViewport(false);
                    setContextMenu(null);
                  }}
                  className="block w-full px-3 py-1.5 text-left text-[var(--bh-text-primary)] hover:bg-[var(--bh-bg-elevated)]"
                >
                  Fit Graph to Screen
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOrientation((o) => (o === 'horizontal' ? 'vertical' : 'horizontal'));
                    setContextMenu(null);
                  }}
                  className="block w-full px-3 py-1.5 text-left text-[var(--bh-text-primary)] hover:bg-[var(--bh-bg-elevated)]"
                >
                  Toggle Orientation
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
