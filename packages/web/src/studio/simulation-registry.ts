import {
  type StudioHitTarget,
  StudioSimulation,
  type StudioSimulationOptions,
} from './renderer.js';

export const STUDIO_TICK_MS = 40;
export const MAX_REMOUNT_CATCHUP_MS = 1000;
export const MAX_REMOUNT_CATCHUP_TICKS = Math.floor(MAX_REMOUNT_CATCHUP_MS / STUDIO_TICK_MS);

export interface StudioRegistryKeyOptions {
  readonly showDemoCrew?: boolean | undefined;
  readonly isPreviewMode?: boolean | undefined;
}

export interface StudioSimulationRegistryOptions
  extends StudioSimulationOptions,
    StudioRegistryKeyOptions {}

export interface StudioAttachOptions extends StudioSimulationRegistryOptions {
  readonly nowMs?: number | undefined;
  readonly paused?: boolean | undefined;
}

export interface StudioDetachOptions extends StudioRegistryKeyOptions {
  readonly nowMs?: number | undefined;
}

export interface StudioViewState {
  readonly zoomMode: 'fit' | 'manual';
  readonly manualZoom: number;
  readonly panOffset: { readonly x: number; readonly y: number };
  readonly lightingMode: 'manual' | 'live';
  readonly manualHour: number;
  readonly showDemoCrew: boolean;
  readonly userPaused: boolean | null;
  readonly pinnedTarget: StudioHitTarget | null;
}

interface SimulationRegistryEntry {
  readonly simulation: StudioSimulation;
  isAttached: boolean;
  lastActiveAtMs: number | null;
}

const simulationRegistry = new Map<string, SimulationRegistryEntry>();
const viewStateRegistry = new Map<string, StudioViewState>();

function normalizeBaseProjectKey(projectId?: string | null): string {
  const trimmed = projectId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : 'default';
}

export function resolveStudioViewKey(
  projectId?: string | null,
  options: Pick<StudioRegistryKeyOptions, 'isPreviewMode'> = {},
): string {
  const base = normalizeBaseProjectKey(projectId);
  const segments = base.split('::');
  if (options.isPreviewMode && !segments.includes('preview')) {
    segments.push('preview');
  }
  return segments.join('::');
}

export function resolveStudioSimulationKey(
  projectId?: string | null,
  options: StudioRegistryKeyOptions = {},
): string {
  const base = normalizeBaseProjectKey(projectId);
  const segments = base.split('::');
  if (options.isPreviewMode && !segments.includes('preview')) {
    segments.push('preview');
  }
  if (options.showDemoCrew && !segments.includes('demo')) {
    segments.push('demo');
  }
  return segments.join('::');
}

function getOrCreateEntry(
  projectKey?: string | null,
  options: StudioSimulationRegistryOptions = {},
): { readonly key: string; readonly entry: SimulationRegistryEntry } {
  const key = resolveStudioSimulationKey(projectKey, options);
  let entry = simulationRegistry.get(key);
  if (!entry) {
    const showDemoCrew = options.showDemoCrew ?? key.split('::').includes('demo');
    entry = {
      simulation: new StudioSimulation({
        ...options,
        showDemoCrew,
      }),
      isAttached: false,
      lastActiveAtMs: null,
    };
    simulationRegistry.set(key, entry);
  }
  return { key, entry };
}

export function getOrCreateStudioSimulation(
  projectKey?: string | null,
  options: StudioSimulationRegistryOptions = {},
): StudioSimulation {
  return getOrCreateEntry(projectKey, options).entry.simulation;
}

export function getStudioSimulation(
  projectKey?: string | null,
  options: StudioRegistryKeyOptions = {},
): StudioSimulation | null {
  const key = resolveStudioSimulationKey(projectKey, options);
  return simulationRegistry.get(key)?.simulation ?? null;
}

export function computeRemountCatchUpTicks(
  lastActiveAtMs: number | null,
  nowMs: number,
  paused = false,
): number {
  if (paused || lastActiveAtMs === null) {
    return 0;
  }
  const elapsedMs = Math.max(0, nowMs - lastActiveAtMs);
  const rawTicks = Math.floor(elapsedMs / STUDIO_TICK_MS);
  return Math.min(MAX_REMOUNT_CATCHUP_TICKS, rawTicks);
}

export function attachStudioSimulation(
  projectKey?: string | null,
  options: StudioAttachOptions = {},
): { readonly key: string; readonly simulation: StudioSimulation; readonly catchUpTicks: number } {
  const { key, entry } = getOrCreateEntry(projectKey, options);
  const nowMs = options.nowMs ?? Date.now();
  let catchUpTicks = 0;

  if (!entry.isAttached) {
    catchUpTicks = computeRemountCatchUpTicks(entry.lastActiveAtMs, nowMs, options.paused === true);
    if (catchUpTicks > 0) {
      entry.simulation.step(catchUpTicks);
    }
    entry.isAttached = true;
    entry.lastActiveAtMs = nowMs;
  }

  return {
    key,
    simulation: entry.simulation,
    catchUpTicks,
  };
}

export function touchStudioSimulation(
  projectKey?: string | null,
  options: StudioDetachOptions = {},
): void {
  const key = resolveStudioSimulationKey(projectKey, options);
  const entry = simulationRegistry.get(key);
  if (entry) {
    entry.lastActiveAtMs = options.nowMs ?? Date.now();
  }
}

export function detachStudioSimulation(
  projectKey?: string | null,
  options: StudioDetachOptions = {},
): void {
  const key = resolveStudioSimulationKey(projectKey, options);
  const entry = simulationRegistry.get(key);
  if (entry) {
    entry.isAttached = false;
    entry.lastActiveAtMs = options.nowMs ?? Date.now();
  }
}

export function getStudioViewState(viewKey: string): StudioViewState | null {
  return viewStateRegistry.get(viewKey) ?? null;
}

export function setStudioViewState(viewKey: string, state: StudioViewState): void {
  viewStateRegistry.set(viewKey, state);
}

export function resetStudioSimulationRegistry(): void {
  simulationRegistry.clear();
  viewStateRegistry.clear();
}
