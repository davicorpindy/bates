/**
 * Copyright (c) 2026 XMihura (adapted from XMihura/Kanvas v0.5.0, MIT License)
 * Copyright (c) 2026 DaviCorp (Bates modifications, Apache-2.0)
 *
 * SPDX-License-Identifier: Apache-2.0 AND MIT
 *
 * See root THIRD_PARTY_NOTICES.md for the full MIT license text.
 */

import { projectLanes, suggestLanes } from './graph-lanes.js';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
  type CubicSegment,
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
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  Columns3,
  Crosshair,
  Eye,
  EyeOff,
  Flame,
  Hand,
  History,
  Layers,
  Lock,
  Maximize2,
  Minus,
  OctagonAlert,
  Plus,
  Rows3,
  SlidersHorizontal,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import {
  type BoardCardView,
  type Department,
  getWaitingDepartmentCapacity,
} from '../api/client.js';

export interface GraphContextMenuState {
  x: number;
  y: number;
  kind: 'card' | 'edge' | 'canvas';
  card?: BoardCardView | undefined;
  edge?: PlacedEdge | undefined;
  groupId?: string | null | undefined;
}

export interface GraphViewProps {
  workspaceKey?: string;
  allCards?: ReadonlyArray<BoardCardView>;
  onChangeGroup?: (card: BoardCardView, groupId: string | null) => Promise<void>;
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
  onApproveAllProposals?: (() => Promise<void> | void) | undefined;
  onStartTask?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onMarkDone?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onSetYoloMode?: ((card: BoardCardView, mode: YoloMode) => Promise<void> | void) | undefined;
  onWithdrawOrDelete?: ((card: BoardCardView) => Promise<void> | void) | undefined;
  onCreateTaskInGroup?: ((groupId: string | null) => void) | undefined;
  departments?: ReadonlyArray<Department> | undefined;
  onOpenWorkerLimits?: (() => void) | undefined;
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

export function cardCenter(pos: Point): Point {
  return {
    x: pos.x + GRAPH_CONSTANTS.CW / 2,
    y: pos.y + GRAPH_CONSTANTS.CH / 2,
  };
}

function lineSegment(a: Point, b: Point): CubicSegment {
  return [
    a,
    { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 },
    { x: a.x + ((b.x - a.x) * 2) / 3, y: a.y + ((b.y - a.y) * 2) / 3 },
    b,
  ];
}

/**
 * Re-anchors an edge so its path originates from the source card's center
 * (behind the card node), emerges through `outPort`, and terminates `ARROW`
 * units before the target boundary where the arrowhead base attaches.
 */
export function buildGraphEdgeSegments(
  edge: PlacedEdge,
  pos: ReadonlyMap<string, Point>,
  vertical: boolean,
): CubicSegment[] {
  const firstSeg = edge.segs[0];
  const fromPos = pos.get(edge.from);
  if (!firstSeg || !fromPos) return [...edge.segs];

  const center = cardCenter(fromPos);
  const originPort = outPort(fromPos, vertical);
  const isSingleSegment = edge.segs.length === 1;
  const nextTarget = isSingleSegment
    ? vertical
      ? { x: firstSeg[3].x, y: firstSeg[3].y + GRAPH_CONSTANTS.ARROW }
      : { x: firstSeg[3].x + GRAPH_CONSTANTS.ARROW, y: firstSeg[3].y }
    : firstSeg[3];
  const exitCurve = edgeCurve(
    originPort,
    nextTarget,
    vertical,
    36,
    isSingleSegment ? GRAPH_CONSTANTS.ARROW : 0,
  );

  return [lineSegment(center, originPort), exitCurve, ...edge.segs.slice(1)];
}

export function buildDragConnectSegments(
  dragConnect: {
    fromId: string;
    incoming: boolean;
    startPoint: Point;
    cursorPoint: Point;
  },
  pos: ReadonlyMap<string, Point>,
  vertical: boolean,
): CubicSegment[] {
  if (dragConnect.incoming) {
    return [
      edgeCurve(
        dragConnect.cursorPoint,
        dragConnect.startPoint,
        vertical,
        36,
        GRAPH_CONSTANTS.ARROW,
      ),
    ];
  }
  const fromPos = pos.get(dragConnect.fromId);
  if (!fromPos) {
    return [
      edgeCurve(
        dragConnect.startPoint,
        dragConnect.cursorPoint,
        vertical,
        36,
        GRAPH_CONSTANTS.ARROW,
      ),
    ];
  }
  const center = cardCenter(fromPos);
  const originPort = outPort(fromPos, vertical);
  return [
    lineSegment(center, originPort),
    edgeCurve(originPort, dragConnect.cursorPoint, vertical, 36, GRAPH_CONSTANTS.ARROW),
  ];
}

const ARROW_MARKERS = [
  { id: 'bh-arrow', fill: 'var(--bh-text-muted)' },
  { id: 'bh-arrow-live', fill: 'var(--bh-dept-core)' },
  { id: 'bh-arrow-yolo', fill: 'var(--bh-state-yolo)' },
] as const;

const DEFAULT_LEVEL_GAP = 90;
const MIN_LEVEL_GAP = 30;
const MAX_LEVEL_GAP = 240;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.0;

const TOOLBAR_PILL_BASE =
  'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors';
const TOOLBAR_PILL_IDLE =
  'border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]';
const TOOLBAR_PILL_ACTIVE =
  'border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] text-[var(--bh-on-accent)]';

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
      return 'Ready';
    case 'in_progress':
      return 'In progress';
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
    'group absolute select-none rounded-lg border text-left shadow-sm transition-[opacity,box-shadow,border-color] duration-150 hover:shadow-md',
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
    classes.push('border-[color-mix(in_srgb,var(--bh-state-blocked)_55%,var(--bh-border-hairline))]');
  } else if (state === 'review') {
    classes.push('border-[color-mix(in_srgb,var(--bh-state-review)_65%,var(--bh-border-hairline))]');
  } else if (state === 'doing') {
    classes.push('border-[color-mix(in_srgb,var(--bh-state-doing)_65%,var(--bh-border-hairline))]');
  } else {
    classes.push('border-[var(--bh-border-hairline)] hover:border-[var(--bh-text-muted)]');
  }

  if (dimmed) {
    classes.push('opacity-30');
  }

  return classes.join(' ');
}

function readGraphView(key: string | null) {
  if (!key) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as {
      laneOrder?: string[];
      orientation: GraphOrientation;
      manualMode: boolean;
      levelGap: number;
      showDone: boolean;
      expandedDoneGroups?: string[];
      camera: { k: number; x: number; y: number };
    } | null;
    if (!saved || !['horizontal', 'vertical'].includes(saved.orientation)
      || typeof saved.manualMode !== 'boolean' || typeof saved.showDone !== 'boolean'
      || !Number.isFinite(saved.levelGap) || saved.levelGap < MIN_LEVEL_GAP || saved.levelGap > MAX_LEVEL_GAP
      || !saved.camera || ![saved.camera.k, saved.camera.x, saved.camera.y].every(Number.isFinite)
      || saved.camera.k < MIN_ZOOM || saved.camera.k > MAX_ZOOM) return null;
    return saved;
  } catch {
    return null;
  }
}

export function GraphView({
  workspaceKey,
  allCards,
  onChangeGroup,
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
  onApproveAllProposals,
  onStartTask,
  onMarkDone,
  onSetYoloMode,
  onWithdrawOrDelete,
  onCreateTaskInGroup,
  departments,
  onOpenWorkerLimits,
}: GraphViewProps) {
  // App keys GraphView by workspace so preferences and camera never cross projects.
  const storageKey = workspaceKey ? 'bates.graph.v1.' + workspaceKey : null;
  const [saved] = useState(() => readGraphView(storageKey));
  const [orientation, setOrientation] = useState<GraphOrientation>(saved?.orientation ?? 'horizontal');
  const [manualMode, setManualMode] = useState<boolean>(saved?.manualMode ?? false);
  const [levelGap, setLevelGap] = useState<number>(saved?.levelGap ?? DEFAULT_LEVEL_GAP);
  const [showDone, setShowDone] = useState<boolean>(saved?.showDone ?? true);
  const [expandedDoneGroups, setExpandedDoneGroups] = useState<Set<string>>(() =>
    Array.isArray(saved?.expandedDoneGroups)
      ? new Set(saved.expandedDoneGroups.filter((id): id is string => typeof id === 'string'))
      : new Set(),
  );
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
    incoming: boolean;
    pointerId: number;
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

  const [laneOrder, setLaneOrder] = useState<string[]>(() =>
    Array.isArray(saved?.laneOrder) && saved.laneOrder.every(id => typeof id === 'string') ? saved.laneOrder : []);
  const { tasks, graphGroups: originalGroups, cardById } = useMemo(
    () => buildGraphLayoutInput(cards, groups, dependencies),
    [cards, groups, dependencies],
  );

  const graphGroups = useMemo(() => {
    if (!manualMode || !laneOrder.length) return originalGroups;
    const order = new Map(laneOrder.map((id, i) => [id, i]));
    return [...originalGroups].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  }, [originalGroups, laneOrder, manualMode]);
  const focusedTaskId = hoveredCardId ?? selectedCardId;

  const normalizedGroupFilter = useMemo(() => {
    if (groupFilter === 'all') return undefined;
    return groupFilter;
  }, [groupFilter]);

  const [panel, setPanel] = useState<'history' | 'suggest' | null>(null);
  const [historyQuery, setHistoryQuery] = useState('');
  const history = useMemo(() => (allCards ?? cards).filter(c => c.column === 'done'), [allCards, cards]);
  const suggestions = useMemo(() => suggestLanes(tasks, graphGroups), [tasks, graphGroups]);
  const projection = useMemo(() => projectLanes(tasks, normalizedGroupFilter, expandedDoneGroups, showDone),
    [tasks, normalizedGroupFilter, expandedDoneGroups, showDone]);
  const layout: GraphLayoutResult = useMemo(
    () =>
      layoutGraph(projection.visible, graphGroups, {
        allTasks: projection.allTasks,
        stubs: projection.stubs,
        emptyLanes: manualMode,
        orientation,
        levelGap,
        manualMode,
        showDone,
        expandedDoneGroups,
        groupFilter: normalizedGroupFilter,
        focusedTaskId,
      }),
    [
      projection,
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

  const frameKey = JSON.stringify([orientation, groupFilter, showDone]);
  const framedOrientation = useRef(frameKey);
  useLayoutEffect(() => {
    const changed = framedOrientation.current !== frameKey;
    if ((initialFramedRef.current && !changed) || tasks.length === 0) return;
    const el = viewportRef.current;
    if (!el) return;
    const frame = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const prior = !initialFramedRef.current ? saved?.camera : undefined;
      initialFramedRef.current = true;
      framedOrientation.current = frameKey;
      // Ignore obsolete positions that would open on a blank canvas.
      if (prior) {
        const { k, x, y } = prior;
        for (const point of layout.pos.values()) {
          const centerX = x + (point.x + GRAPH_CONSTANTS.CW / 2) * k;
          const centerY = y + (point.y + GRAPH_CONSTANTS.CH / 2) * k;
          if (centerX > 0 && centerX < rect.width && centerY > 0 && centerY < rect.height) {
            applyCamera(prior, false);
            return true;
          }
        }
      }
      applyCamera(readableView(
        { left: 20, top: 20, right: rect.width - 20, bottom: rect.height - 20 },
        layout, buildActionableTiers(cards), 0.65,
      ), false);
      return true;
    };
    if (frame() || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (frame()) observer.disconnect();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [applyCamera, cards, layout, tasks.length, frameKey, saved]);

  const flushCamera = useRef<(() => void) | null>(null);
  const lastAllCameraRef = useRef(camera);
  if (groupFilter === 'all') {
    lastAllCameraRef.current = camera;
  }
  useEffect(() => () => flushCamera.current?.(), []);
  useEffect(() => {
    if (!storageKey || !initialFramedRef.current) return;
    const persistCamera = groupFilter === 'all' ? camera : lastAllCameraRef.current;
    const save = () => {
      try {
        localStorage.setItem(storageKey, JSON.stringify({
          camera: persistCamera,
          orientation,
          manualMode,
          levelGap,
          showDone,
          expandedDoneGroups: [...expandedDoneGroups],
          laneOrder,
        }));
      } catch {
        // Storage may be unavailable in private browsing.
      }
    };
    flushCamera.current = save;
    const timer = window.setTimeout(save, 180);
    window.addEventListener('pagehide', save);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', save);
    };
  }, [
    storageKey,
    camera,
    orientation,
    manualMode,
    levelGap,
    showDone,
    expandedDoneGroups,
    groupFilter,
    laneOrder,
  ]);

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

  // Traverse once per drag, including links hidden by filters or collapsed lanes.
  const anchor = dragConnect?.fromId;
  const incomingPort = dragConnect?.incoming;
  const forbidden = useMemo(() => {
    const reasons = new Map<string, string>();
    if (!anchor) return reasons;
    const links = new Map<string, Set<string>>();
    const add = (task: string, prerequisite: string) => {
      const [a, b] = incomingPort ? [task, prerequisite] : [prerequisite, task];
      if (a === anchor) reasons.set(b, 'Already connected');
      const next = links.get(b) ?? new Set<string>();
      next.add(a);
      links.set(b, next);
    };
    for (const dep of dependencies) add(dep.card_id, dep.depends_on_id);
    for (const task of cards) for (const id of task.blocked_by) add(task.id, id);
    const seen = new Set([anchor]);
    for (const id of seen) {
      for (const next of links.get(id) ?? []) {
        seen.add(next);
        reasons.set(next, 'Would create a dependency cycle');
      }
    }
    reasons.set(anchor, 'A task cannot depend on itself');
    return reasons;
  }, [anchor, incomingPort, cards, dependencies]);

  const handleViewportPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragConnect) {
      if (dragConnect.pointerId !== e.pointerId) return;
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
      if (dragConnect.pointerId !== e.pointerId) return;
      const { fromId, incoming } = dragConnect;
      const targetId = document.elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>('[data-graph-card-id]')?.dataset.graphCardId;
      setDragConnect(null);
      if (targetId && !forbidden.has(targetId)) {
        if (incoming) void onAddDependency(fromId, targetId);
        else void onAddDependency(targetId, fromId);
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

  const handleManualShift = (card: BoardCardView, delta: -1 | 1 | string) => {
    const gid = card.group_id ?? null;
    const laneCards = (allCards ?? cards)
      .filter((c) => c.column !== 'archived' && (c.group_id ?? null) === gid)
      .sort(
        (a, b) =>
          (a.manual_order ?? 0) - (b.manual_order ?? 0) ||
          a.rank.localeCompare(b.rank) ||
          a.id.localeCompare(b.id),
      );
    const idx = laneCards.findIndex((c) => c.id === card.id);
    if (idx < 0) return;
    const nextIdx = typeof delta === 'string' ? laneCards.findIndex(c => c.id === delta) : idx + delta;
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

  const dragItem = useRef<{ kind: 'lane' | 'card'; id: string } | null>(null);
  const dropItem = (groupId: string | null, target?: string) => {
    const item = dragItem.current;
    dragItem.current = null;
    if (!item || !manualMode) return;
    if (item.kind === 'lane') {
      if (!groupId || groupId === item.id) return;
      const ids = graphGroups.map(g => g.id);
      const from = ids.indexOf(item.id);
      const to = ids.indexOf(groupId);
      if (from < 0 || to < 0) return;
      ids.splice(from, 1);
      ids.splice(to, 0, item.id);
      setLaneOrder(ids);
      return;
    }
    const source = cardById.get(item.id);
    if (!source) return;
    if ((source.group_id ?? null) !== groupId) {
      void onChangeGroup?.(source, groupId);
    } else if (target && target !== item.id) {
      const axis = layout.vertical ? 'y' : 'x';
      if (layout.pos.get(item.id)?.[axis] === layout.pos.get(target)?.[axis]) handleManualShift(source, target);
    }
  };

  const yoloActiveCount = useMemo(
    () => (layout.yolo?.targets.length ?? 0) + (layout.yolo?.stopBefore.length ?? 0),
    [layout.yolo],
  );
  const doneCount = useMemo(
    () => cards.filter((c) => c.column === 'done').length,
    [cards],
  );
  const doneGroupKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const t of tasks) {
      if (t.state === 'done') keys.add(t.groupId ?? '');
    }
    return [...keys];
  }, [tasks]);
  const allDoneExpanded =
    doneGroupKeys.length > 0 && doneGroupKeys.every((key) => expandedDoneGroups.has(key));
  const proposedCards = useMemo(
    () => cards.filter((c) => c.column === 'backlog'),
    [cards],
  );
  const progressTotal = projection.allTasks.length;
  const progressDone = useMemo(
    () => projection.allTasks.filter((t) => t.state === 'done').length,
    [projection.allTasks],
  );
  const progressPercent =
    progressTotal > 0 ? Math.round((progressDone / progressTotal) * 100) : 0;
  const hasUngrouped = useMemo(
    () =>
      groupFilter === null ||
      cards.some(
        (c) =>
          c.column !== 'archived' &&
          (showDone || c.column !== 'done') &&
          !c.group_id,
      ),
    [cards, groupFilter, showDone],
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
        className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-3 py-2 text-xs"
        data-graph-toolbar="true"
      >
        <div className="flex min-w-0 flex-1 basis-[280px] flex-wrap items-center gap-1.5 [&>button]:shrink-0">
          <button
            type="button"
            onClick={() => setGroupFilter('all')}
            className={`${TOOLBAR_PILL_BASE} ${
              groupFilter === 'all' ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_IDLE
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            All lanes (<span className="tabular-nums">{String(tasks.length)}</span>)
          </button>

          {graphGroups.map((g) => {
            const active = groupFilter === g.id;
            if (
              !manualMode &&
              !active &&
              !tasks.some((t) => t.groupId === g.id && (showDone || t.state !== 'done'))
            ) {
              return null;
            }
            const count = tasks.filter((t) => t.groupId === g.id).length;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => setGroupFilter((prev) => (prev === g.id ? 'all' : g.id))}
                className={`${TOOLBAR_PILL_BASE} hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]`}
                style={{
                  borderColor: active ? g.color : 'var(--bh-border-hairline)',
                  backgroundColor: active
                    ? `color-mix(in srgb, ${g.color} 18%, var(--bh-bg-elevated))`
                    : 'var(--bh-bg-elevated)',
                  color: active ? 'var(--bh-text-primary)' : 'var(--bh-text-secondary)',
                }}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: g.color }}
                />
                {g.name}
                <span
                  className={`tabular-nums ${
                    active ? 'text-[var(--bh-text-secondary)]' : 'text-[var(--bh-text-muted)]'
                  }`}
                >
                  {String(count)}
                </span>
              </button>
            );
          })}

          {hasUngrouped && (
            <button
              type="button"
              onClick={() => setGroupFilter((prev) => (prev === null ? 'all' : null))}
              className={`${TOOLBAR_PILL_BASE} ${
                groupFilter === null ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_IDLE
              }`}
            >
              Ungrouped
            </button>
          )}
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <div
            data-testid="graph-progress"
            className="inline-flex items-center gap-2 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)] px-2.5 py-1"
          >
            <div
              role="progressbar"
              aria-label="Graph completion"
              aria-valuemin={0}
              aria-valuemax={progressTotal}
              aria-valuenow={progressDone}
              className="h-2 w-16 overflow-hidden rounded-full bg-[var(--bh-bg-elevated)]"
            >
              <div
                className="h-full rounded-full bg-[var(--bh-state-todo)] transition-all duration-300"
                style={{ width: `${String(progressPercent)}%` }}
              />
            </div>
            <span className="text-[11px] font-medium text-[var(--bh-text-secondary)] tabular-nums">
              {String(progressDone)}/{String(progressTotal)} done ({String(progressPercent)}%)
            </span>
          </div>

          {proposedCards.length > 0 && (onApproveAllProposals || onApproveProposal) && (
            <button
              type="button"
              data-testid="graph-approve-all-btn"
              onClick={() => {
                if (onApproveAllProposals) {
                  void onApproveAllProposals();
                } else if (onApproveProposal) {
                  for (const card of proposedCards) {
                    void onApproveProposal(card);
                  }
                }
              }}
              title="Approve all pending proposals into To do"
              className={`${TOOLBAR_PILL_BASE} ${TOOLBAR_PILL_IDLE} text-[var(--bh-state-todo)] hover:border-[var(--bh-state-todo)]`}
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Approve all proposals (<span className="tabular-nums">{String(proposedCards.length)}</span>)
            </button>
          )}

          {suggestions.size > 0 && onChangeGroup && (
            <button
              type="button"
              aria-expanded={panel === 'suggest'}
              onClick={() => setPanel(panel === 'suggest' ? null : 'suggest')}
              className={`${TOOLBAR_PILL_BASE} ${
                panel === 'suggest' ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_IDLE
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              Suggestions (<span className="tabular-nums">{String(suggestions.size)}</span>)
            </button>
          )}

          <button
            type="button"
            aria-expanded={panel === 'history'}
            onClick={() => setPanel(panel === 'history' ? null : 'history')}
            className={`${TOOLBAR_PILL_BASE} ${
              panel === 'history' ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_IDLE
            }`}
          >
            <History className="h-3.5 w-3.5" />
            History (<span className="tabular-nums">{String(history.length)}</span>)
          </button>

          <button
            type="button"
            onClick={() => setManualMode((m) => !m)}
            aria-pressed={manualMode}
            title="Toggle Auto vs Manual lane ordering (M)"
            className={`${TOOLBAR_PILL_BASE} ${
              manualMode ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_IDLE
            }`}
          >
            <Hand className="h-3.5 w-3.5" />
            Manual
            <kbd
              className={`rounded border px-1 text-[9px] ${
                manualMode
                  ? 'border-[var(--bh-on-accent)]/40 text-[var(--bh-on-accent)]'
                  : 'border-[var(--bh-border-hairline)] text-[var(--bh-text-muted)]'
              }`}
            >
              M
            </kbd>
          </button>

          {yoloActiveCount > 0 && (
            <span
              data-testid="yolo-chip"
              className="inline-flex items-center gap-1 rounded-md border bg-[var(--bh-priority-p1-bg)] px-2 py-1 text-[10px] font-semibold text-[var(--bh-state-yolo)] tabular-nums"
              style={{
                borderColor: 'color-mix(in srgb, var(--bh-state-yolo) 55%, var(--bh-border-hairline))',
              }}
            >
              <Flame className="h-3 w-3" />
              YOLO · {String(yoloActiveCount)}
            </span>
          )}

          <details
            className="group relative z-30"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }}
          >
            <summary
              className={`${TOOLBAR_PILL_BASE} ${TOOLBAR_PILL_IDLE} cursor-pointer list-none text-[var(--bh-text-primary)] [&::-webkit-details-marker]:hidden`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--bh-text-secondary)]" />
              Display
              <ChevronDown className="h-3.5 w-3.5 text-[var(--bh-text-muted)] transition-transform group-open:rotate-180" />
            </summary>
            <div className="absolute right-0 top-full mt-2 grid w-72 gap-2 rounded-lg border border-[var(--bh-border-strong)] bg-[var(--bh-bg-surface)] p-3 shadow-xl [&>button]:justify-start [&>button]:py-1.5">
              <button
                type="button"
                onClick={() =>
                  setOrientation((o) => (o === 'horizontal' ? 'vertical' : 'horizontal'))
                }
                aria-label="Toggle graph orientation"
                title="Toggle Horizontal / Vertical orientation (L)"
                className={`${TOOLBAR_PILL_BASE} ${TOOLBAR_PILL_IDLE} justify-between`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {isVertical ? <Rows3 className="h-3.5 w-3.5" /> : <Columns3 className="h-3.5 w-3.5" />}
                  {isVertical ? 'Vertical' : 'Horizontal'}
                </span>
                <kbd className="ml-auto rounded border border-[var(--bh-border-hairline)] px-1 text-[9px] text-[var(--bh-text-muted)]">
                  L
                </kbd>
              </button>

              <button
                type="button"
                data-testid="graph-toggle-done-btn"
                onClick={() => setShowDone((s) => !s)}
                aria-pressed={showDone}
                title="Show or hide Done tasks (H)"
                className={`${TOOLBAR_PILL_BASE} ${
                  showDone ? TOOLBAR_PILL_ACTIVE : TOOLBAR_PILL_IDLE
                } justify-between`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {showDone ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  Done (<span className="tabular-nums">{String(doneCount)}</span>)
                </span>
                <kbd
                  className={`ml-auto rounded border px-1 text-[9px] ${
                    showDone
                      ? 'border-[var(--bh-on-accent)]/40 text-[var(--bh-on-accent)]'
                      : 'border-[var(--bh-border-hairline)] text-[var(--bh-text-muted)]'
                  }`}
                >
                  H
                </kbd>
              </button>

              <div
                role="group"
                aria-label="Done cards display mode"
                className="grid grid-cols-3 gap-1 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] p-0.5"
              >
                <button
                  type="button"
                  data-testid="graph-done-mode-hide"
                  aria-pressed={!showDone}
                  title="Hide all Done tasks and stubs"
                  onClick={() => setShowDone(false)}
                  className={`rounded px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors ${
                    !showDone
                      ? 'bg-[var(--bh-state-doing)] text-[var(--bh-on-accent)]'
                      : 'text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                  }`}
                >
                  Hide Done
                </button>
                <button
                  type="button"
                  data-testid="graph-done-mode-fold"
                  aria-pressed={showDone && expandedDoneGroups.size === 0}
                  disabled={doneCount === 0}
                  title="Collapse Done tasks into per-lane stubs"
                  onClick={() => {
                    setShowDone(true);
                    setExpandedDoneGroups(new Set());
                  }}
                  className={`rounded px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    showDone && expandedDoneGroups.size === 0
                      ? 'bg-[var(--bh-state-doing)] text-[var(--bh-on-accent)]'
                      : 'text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                  }`}
                >
                  Fold Done
                </button>
                <button
                  type="button"
                  data-testid="graph-done-mode-show-all"
                  aria-pressed={showDone && allDoneExpanded}
                  disabled={doneCount === 0}
                  title="Expand all Done cards across every lane"
                  onClick={() => {
                    setShowDone(true);
                    setExpandedDoneGroups(new Set(doneGroupKeys));
                  }}
                  className={`rounded px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    showDone && allDoneExpanded
                      ? 'bg-[var(--bh-state-doing)] text-[var(--bh-on-accent)]'
                      : 'text-[var(--bh-text-secondary)] hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]'
                  }`}
                >
                  Show All Done
                </button>
              </div>

              <div className="inline-flex items-center gap-1 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-elevated)] px-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setLevelGap((g) => clamp(g - 30, MIN_LEVEL_GAP, MAX_LEVEL_GAP))}
                  title="Tighten depth gap ([)"
                  aria-label="Tighten depth spacing"
                  className="rounded p-1 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <input
                  type="range"
                  data-testid="graph-gap-slider"
                  aria-label="Depth spacing"
                  min={MIN_LEVEL_GAP}
                  max={MAX_LEVEL_GAP}
                  step={30}
                  value={levelGap}
                  onChange={(e) =>
                    setLevelGap(clamp(Number(e.target.value), MIN_LEVEL_GAP, MAX_LEVEL_GAP))
                  }
                  className="bh-slider w-20"
                />
                <span className="min-w-[44px] text-center text-[10px] text-[var(--bh-text-secondary)] tabular-nums">
                  gap {String(levelGap)}
                </span>
                <button
                  type="button"
                  onClick={() => setLevelGap((g) => clamp(g + 30, MIN_LEVEL_GAP, MAX_LEVEL_GAP))}
                  title="Widen depth gap (])"
                  aria-label="Widen depth spacing"
                  className="rounded p-1 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            </div>
          </details>
        </div>
      </div>

      {panel && (
        <section className="absolute inset-x-0 top-12 z-30 mx-auto max-h-[70%] max-w-xl overflow-auto rounded-lg border border-[var(--bh-border-strong)] bg-[var(--bh-bg-surface)] p-4 text-sm shadow-xl"
          onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setPanel(null); } }}>
          <div className="mb-3 flex items-center justify-between">
            <strong className="text-[var(--bh-text-primary)]">
              {panel === 'history' ? 'Completed across all groups' : 'Suggested groups'}
            </strong>
            <button
              type="button"
              aria-label="Close panel"
              onClick={() => setPanel(null)}
              className={`${TOOLBAR_PILL_BASE} ${TOOLBAR_PILL_IDLE}`}
            >
              <X className="h-3.5 w-3.5" />
              Close
            </button>
          </div>
          {panel === 'history' ? (
            <>
              <input autoFocus type="search" aria-label="Search completed tasks" placeholder="Search by task, ID or group"
                className="mb-2 w-full rounded border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-canvas)] p-2 text-[var(--bh-text-primary)] placeholder:text-[var(--bh-text-muted)]" value={historyQuery}
                onChange={e => setHistoryQuery(e.target.value)} />
              <div className="empty:after:content-['No_matches']">
                {history.map(card => {
                  const name = groups.find(g => g.id === card.group_id)?.name ?? 'Ungrouped';
                  if (![card.id, card.display_id, card.title, name].join(' ').toLowerCase().includes(historyQuery.trim().toLowerCase())) return null;
                  return <button key={card.id} type="button" className="block w-full rounded p-2 text-left text-[var(--bh-text-primary)] transition-colors hover:bg-[var(--bh-surface-hover)]"
                    onClick={() => { setPanel(null); onSelectCard(card); }}>
                    <span className="block text-xs text-[var(--bh-text-secondary)]">{name} · {card.display_id ?? card.id}</span>
                    {card.title}
                  </button>;
                })}
              </div>
            </>
          ) : (
            <div className="empty:after:content-['No_suggestions']">
              {[...suggestions].map(([id, match]) => {
                const card = cardById.get(id);
                if (!card) return null;
                return <div key={id} className="flex items-center justify-between gap-3 py-2 text-[var(--bh-text-primary)]">
                  <div>{card.title}<span className="block text-xs text-[var(--bh-text-secondary)]">{match.reason}</span></div>
                  <button
                    type="button"
                    className={`${TOOLBAR_PILL_BASE} ${TOOLBAR_PILL_IDLE} shrink-0`}
                    onClick={() => void onChangeGroup?.(card, match.group.id)}
                  >
                    Move to {match.group.name}
                  </button>
                </div>;
              })}
            </div>
          )}
        </section>
      )}
      {/* Interactive pan/zoom canvas */}
      <div
        ref={viewportRef}
        onWheel={handleViewportWheel}
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerUp}
        onPointerCancel={() => { setDragConnect(null); panStateRef.current = null; }}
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
        style={{
          backgroundImage: 'radial-gradient(circle, color-mix(in srgb, var(--bh-text-muted) 18%, transparent) 1px, transparent 1px)',
          backgroundSize: '22px 22px',
        }}
      >
        {dragConnect && (
          <div role="status" className="pointer-events-none absolute left-1/2 top-3 z-50 -translate-x-1/2 rounded-md bg-[var(--bh-bg-surface)] px-3 py-2 text-xs shadow">
            {forbidden.get(dragConnect.hoverTargetId ?? '') ??
              (dragConnect.incoming ? 'Choose a prerequisite' : 'Choose a task this blocks')}
          </div>
        )}
        {layout.pos.size === 0 && layout.stubs.length === 0 ? (
          panel !== 'history' && (
            <div className="flex h-full items-center justify-center p-8 text-center">
              <div
                data-testid="graph-empty-state"
                className="max-w-sm space-y-3 rounded-lg border border-dashed border-[var(--bh-border-strong)] bg-[var(--bh-bg-surface)] p-6 shadow-sm"
              >
                <p className="text-sm font-semibold text-[var(--bh-text-primary)]">
                  No active tasks to display
                </p>
                <p className="text-xs text-[var(--bh-text-secondary)]">
                  {history.length > 0
                    ? `${String(history.length)} completed ${history.length === 1 ? 'task is' : 'tasks are'} archived in History. Open History or propose a new task.`
                    : 'Propose a new task or adjust lane filters to get started.'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {!showDone && history.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowDone(true)}
                      className={`${TOOLBAR_PILL_BASE} ${TOOLBAR_PILL_IDLE}`}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Show Done
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setShowDone(true);
                      setPanel('history');
                    }}
                    className={`${TOOLBAR_PILL_BASE} ${TOOLBAR_PILL_IDLE}`}
                  >
                    <History className="h-3.5 w-3.5" />
                    Open History
                  </button>
                  <button
                    type="button"
                    disabled={!onCreateTaskInGroup}
                    onClick={() => onCreateTaskInGroup?.(null)}
                    className={`${TOOLBAR_PILL_BASE} border-[var(--bh-state-doing)] bg-[var(--bh-state-doing)] text-[var(--bh-on-accent)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Propose Task
                  </button>
                  {groupFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setGroupFilter('all')}
                      className={`${TOOLBAR_PILL_BASE} ${TOOLBAR_PILL_IDLE}`}
                    >
                      <Layers className="h-3.5 w-3.5" />
                      All lanes
                    </button>
                  )}
                </div>
              </div>
            </div>
          )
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
              const laneColor = lane.color === UNGROUPED_COLOR ? 'var(--bh-text-muted)' : lane.color;
              return (
                <div
                  key={lane.id ?? '__ungrouped__'}
                  data-lane-id={lane.id ?? ''}
                  onDragOver={e => { if (dragItem.current) e.preventDefault(); }}
                  onDrop={e => { e.preventDefault(); dropItem(lane.id); }}
                  style={{
                    left: lane.left,
                    top: lane.top,
                    width: Math.max(220, lane.width),
                    height: Math.max(120, lane.height),
                    borderColor: `color-mix(in srgb, ${laneColor} 32%, var(--bh-border-hairline))`,
                    backgroundColor: `color-mix(in srgb, ${laneColor} 4%, transparent)`,
                  }}
                  className="absolute rounded-lg border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]/55"
                >
                  <div
                    draggable={manualMode && lane.id !== null}
                    data-graph-interactive={manualMode ? 'true' : undefined}
                    onDragStart={e => {
                      if (!manualMode || !lane.id) return;
                      dragItem.current = { kind: 'lane', id: lane.id };
                      e.dataTransfer.setData('text/plain', lane.id);
                    }}
                    onDragEnd={() => { dragItem.current = null; }}
                    className="flex items-center justify-between gap-2 border-b border-[var(--bh-border-hairline)]/60 px-3 py-1.5 text-[11px]"
                    style={{ backgroundColor: `color-mix(in srgb, ${laneColor} 8%, transparent)` }}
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
                    <span className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--bh-text-secondary)] tabular-nums">
                      <span
                        role="progressbar"
                        aria-label={`${lane.name} completion`}
                        aria-valuemin={0}
                        aria-valuemax={lane.total}
                        aria-valuenow={lane.done}
                        className="h-1.5 w-12 overflow-hidden rounded-full bg-[var(--bh-bg-elevated)]"
                      >
                        <span
                          className="block h-full rounded-full transition-all duration-300"
                          style={{
                            backgroundColor: laneColor,
                            width: `${String(Math.round((100 * lane.done) / Math.max(1, lane.total)))}%`,
                          }}
                        />
                      </span>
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
                {ARROW_MARKERS.map((marker) => (
                  <marker
                    key={marker.id}
                    id={marker.id}
                    viewBox={`0 0 ${String(GRAPH_CONSTANTS.ARROW)} 10`}
                    refX={0}
                    refY={5}
                    markerWidth={GRAPH_CONSTANTS.ARROW}
                    markerHeight={10}
                    markerUnits="userSpaceOnUse"
                    orient="auto-start-reverse"
                  >
                    <path
                      d={`M 0 1 L ${String(GRAPH_CONSTANTS.ARROW)} 5 L 0 9 z`}
                      fill={marker.fill}
                    />
                  </marker>
                ))}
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
                const d = curvePath(buildGraphEdgeSegments(edge, layout.pos, isVertical));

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
                      strokeWidth={edge.yolo ? 3 : hoveredEdgeKey === key || edge.focused ? 2.5 : 1.75}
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
                      onClick={(e) => {
                        e.stopPropagation();
                        setContextMenu({ x: e.clientX, y: e.clientY, kind: 'edge', edge });
                      }}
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
                  d={curvePath(buildDragConnectSegments(dragConnect, layout.pos, isVertical))}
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

              const accent = card.waiting_for_human ? 'var(--bh-state-ask)'
                : card.column === 'blocked' || (card.column === 'ready' && card.derived_blocked) ? 'var(--bh-state-blocked)'
                : card.column === 'ready' ? 'var(--bh-state-todo)'
                : card.column === 'in_progress' ? 'var(--bh-state-doing)'
                : card.column === 'review' ? 'var(--bh-state-review)'
                : 'var(--bh-text-muted)';
              const waitingCapacity = getWaitingDepartmentCapacity(
                card,
                departments,
                allCards ?? cards,
              );
              return (
                <div
                  key={card.id}
                  data-graph-interactive="true"
                  data-graph-card-id={card.id}
                  draggable={manualMode && !dragConnect}
                  onDragStart={e => {
                    if (!manualMode || dragConnect) { e.preventDefault(); return; }
                    dragItem.current = { kind: 'card', id: card.id };
                    e.dataTransfer.setData('text/plain', card.id);
                  }}
                  onDragEnd={() => { dragItem.current = null; }}
                  onDragOver={e => { if (dragItem.current) e.preventDefault(); }}
                  onDrop={e => { e.preventDefault(); dropItem(card.group_id ?? null, card.id); }}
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
                  )} ${isDropTarget && forbidden.has(card.id) ? 'ring-2 ring-[var(--bh-priority-p0)]' : isDropTarget ? 'ring-2 ring-[var(--bh-dept-core)]' : ''} cursor-pointer p-2.5 pl-3 flex flex-col justify-between`}
                >
                  <div
                    aria-hidden="true"
                    data-testid="graph-card-accent-bar"
                    className="pointer-events-none absolute inset-y-2 left-0 w-0.5 rounded-r"
                    style={{ backgroundColor: accent }}
                  />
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
                      {waitingCapacity && (
                        <button
                          type="button"
                          data-graph-interactive="true"
                          data-testid="graph-waiting-capacity-pill"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenWorkerLimits?.();
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.stopPropagation();
                            }
                          }}
                          title={`Department ${waitingCapacity.department.id} is at worker capacity (${String(waitingCapacity.active)}/${String(waitingCapacity.limit)}). Click to adjust limits.`}
                          className="inline-flex cursor-pointer whitespace-nowrap shrink-0 items-center rounded border px-1.5 py-0.5 text-xs font-medium tabular-nums transition-opacity hover:opacity-90"
                          style={{
                            borderColor: 'color-mix(in srgb, var(--bh-state-review) 48%, transparent)',
                            backgroundColor: 'color-mix(in srgb, var(--bh-state-review) 14%, var(--bh-bg-elevated))',
                            color: 'var(--bh-state-review)',
                          }}
                        >
                          Waiting · {waitingCapacity.department.id} {String(waitingCapacity.active)}/{String(waitingCapacity.limit)}
                        </button>
                      )}
                      {card.waiting_for_human && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded border bg-[var(--bh-priority-p0-bg)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--bh-state-ask)]"
                          style={{
                            borderColor: 'color-mix(in srgb, var(--bh-state-ask) 55%, var(--bh-border-hairline))',
                          }}
                        >
                          Waiting
                        </span>
                      )}
                      {isStopBefore && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded border bg-[var(--bh-priority-p1-bg)] px-1 py-0.5 text-[9px] font-bold text-[var(--bh-state-yolo)]"
                          style={{
                            borderColor: 'color-mix(in srgb, var(--bh-state-yolo) 55%, var(--bh-border-hairline))',
                          }}
                        >
                          <OctagonAlert className="h-2.5 w-2.5" />
                          STOP
                        </span>
                      )}
                      {!isStopBefore && (card.yolo_mode === 'yolo' || isYoloCovered) && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded border bg-[var(--bh-priority-p1-bg)] px-1 py-0.5 text-[9px] font-bold text-[var(--bh-state-yolo)]"
                          style={{
                            borderColor: 'color-mix(in srgb, var(--bh-state-yolo) 55%, var(--bh-border-hairline))',
                          }}
                        >
                          <Flame className="h-2.5 w-2.5" />
                          YOLO
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="line-clamp-2 text-[13px] font-semibold leading-tight text-[var(--bh-text-primary)]">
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

                  {[false, true].map((incoming) => (
                  <button
                    type="button"
                    data-graph-interactive="true"
                    key={incoming ? 'in' : 'out'}
                    aria-label={`Connect dependency ${incoming ? 'to' : 'from'} ${card.display_id ?? card.id}`}
                    title={incoming ? 'Drag to a prerequisite' : 'Drag to a task this blocks'}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      if (e.button !== 0 || !e.isPrimary) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      const output = outPort(coord, isVertical);
                      const startPoint = incoming
                        ? { x: isVertical ? output.x : coord.x, y: isVertical ? coord.y : output.y }
                        : output;
                      setDragConnect({
                        fromId: card.id,
                        incoming,
                        pointerId: e.pointerId,
                        startPoint,
                        cursorPoint: startPoint,
                        hoverTargetId: null,
                      });
                    }}
                    onClick={(e) => e.stopPropagation()}
                    style={
                      isVertical
                        ? { [incoming ? 'top' : 'bottom']: -6, left: '50%', transform: 'translateX(-50%)' }
                        : { [incoming ? 'left' : 'right']: -6, top: '50%', transform: 'translateY(-50%)' }
                    }
                    className="bh-port-handle touch-none absolute h-3 w-3 rounded-full border border-[var(--bh-dept-core)] bg-[var(--bh-bg-surface)] opacity-60 transition-opacity group-hover:opacity-100 hover:scale-125 hover:bg-[var(--bh-dept-core)]"
                  />
                  ))}
                </div>
              );
            })}
          </div>
        )}

        {/* Floating zoom & fit controls */}
        <div
          data-graph-interactive="true"
          data-testid="graph-zoom-bar"
          className="absolute bottom-3 right-3 flex items-center gap-1 rounded-md border border-[var(--bh-border-hairline)] bg-[var(--bh-bg-surface)]/95 p-1 shadow-lg backdrop-blur-xs"
          style={{ fontFamily: 'var(--bh-font-mono)' }}
        >
          <button
            type="button"
            onClick={() => applyCamera({ ...camera, k: camera.k - 0.15 }, true)}
            aria-label="Zoom out"
            title="Zoom out (-)"
            className="bh-touch-target inline-flex items-center justify-center rounded p-1.5 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <input
            type="range"
            data-testid="graph-zoom-slider"
            aria-label="Zoom level"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.05}
            value={camera.k}
            onChange={(e) =>
              applyCamera(
                { ...camera, k: clamp(Number(e.target.value), MIN_ZOOM, MAX_ZOOM) },
                false,
              )
            }
            className="bh-slider hidden w-20 sm:block"
          />
          <span className="min-w-[42px] text-center text-[10px] text-[var(--bh-text-secondary)] tabular-nums">
            {String(Math.round(camera.k * 100))}%
          </span>
          <button
            type="button"
            onClick={() => applyCamera({ ...camera, k: camera.k + 0.15 }, true)}
            aria-label="Zoom in"
            title="Zoom in (+)"
            className="bh-touch-target inline-flex items-center justify-center rounded p-1.5 text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => fitGraphToViewport(false)}
            aria-label="Fit graph to screen"
            title="Fit graph (F)"
            className="bh-touch-target inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] text-[var(--bh-text-secondary)] transition-colors hover:bg-[var(--bh-surface-hover)] hover:text-[var(--bh-text-primary)]"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            Fit
          </button>
          <button
            type="button"
            onClick={() => fitGraphToViewport(true)}
            aria-label="Focus actionable tasks"
            title="Frame actionable tasks"
            className="bh-touch-target inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] text-[var(--bh-state-todo)] transition-colors hover:bg-[var(--bh-surface-hover)]"
          >
            <Crosshair className="h-3.5 w-3.5" />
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


