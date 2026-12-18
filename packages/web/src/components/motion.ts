import { useEffect, type RefObject } from 'react';
import { animate, stagger, type JSAnimation } from 'animejs';

export const MOTION_DURATION_FAST = 160;
export const MOTION_DURATION_BASE = 220;
export const MOTION_DURATION_SETTLE = 260;
export const MOTION_MAX_OFFSET_PX = 8;

export interface SlideInOptions {
  fromX?: number | undefined;
  fromY?: number | undefined;
  duration?: number | undefined;
}

export interface PopoverInOptions {
  fromY?: number | undefined;
  fromScale?: number | undefined;
  duration?: number | undefined;
}

export interface StaggerInOptions {
  fromY?: number | undefined;
  staggerMs?: number | undefined;
  duration?: number | undefined;
  maxItems?: number | undefined;
}

export interface NumericTweenOptions {
  duration?: number | undefined;
  onComplete?: (() => void) | undefined;
}

/**
 * Returns true when the user or environment requests reduced motion.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function snapVisible(el: HTMLElement): void {
  el.style.opacity = '';
  el.style.transform = '';
}

function canAnimateDom(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && !prefersReducedMotion();
}

/**
 * Smooth slide + fade entrance for drawers and side panels.
 * Snaps immediately to its final visible state under reduced motion.
 */
export function animateSlideIn(
  target: HTMLElement | null,
  options: SlideInOptions = {},
): JSAnimation | null {
  if (!target) return null;
  if (!canAnimateDom()) {
    snapVisible(target);
    return null;
  }
  const fromX = options.fromX ?? 20;
  const fromY = options.fromY ?? 0;
  const duration = options.duration ?? MOTION_DURATION_BASE;
  return animate(target, {
    opacity: [0, 1],
    translateX: [fromX, 0],
    translateY: [fromY, 0],
    duration,
    ease: 'outCubic',
    onComplete: () => snapVisible(target),
  });
}

/**
 * Crisp scale + vertical settle for anchored popovers and dropdowns.
 */
export function animatePopoverIn(
  target: HTMLElement | null,
  options: PopoverInOptions = {},
): JSAnimation | null {
  if (!target) return null;
  if (!canAnimateDom()) {
    snapVisible(target);
    return null;
  }
  const fromY = Math.min(Math.abs(options.fromY ?? 6), MOTION_MAX_OFFSET_PX) * (options.fromY !== undefined && options.fromY < 0 ? -1 : 1);
  const fromScale = options.fromScale ?? 0.97;
  const duration = options.duration ?? MOTION_DURATION_FAST;
  return animate(target, {
    opacity: [0, 1],
    translateY: [fromY, 0],
    scale: [fromScale, 1],
    duration,
    ease: 'outCubic',
    onComplete: () => snapVisible(target),
  });
}

/**
 * Subtle staggered settle (`opacity` + `translateY <= 8px`) for lists and card grids.
 */
export function animateStaggerIn(
  container: HTMLElement | null,
  selector: string,
  options: StaggerInOptions = {},
): JSAnimation | null {
  if (!container) return null;
  const all = Array.from(container.querySelectorAll<HTMLElement>(selector));
  const maxItems = options.maxItems ?? 18;
  const targets = all.slice(0, maxItems);
  if (targets.length === 0) return null;

  if (!canAnimateDom()) {
    for (const el of targets) {
      snapVisible(el);
    }
    return null;
  }

  const rawY = options.fromY ?? 6;
  const clampedY = Math.sign(rawY) * Math.min(Math.abs(rawY), MOTION_MAX_OFFSET_PX);
  const duration = options.duration ?? MOTION_DURATION_SETTLE;
  const staggerMs = options.staggerMs ?? 24;

  return animate(targets, {
    opacity: [0, 1],
    translateY: [clampedY, 0],
    duration,
    delay: stagger(staggerMs),
    ease: 'outCubic',
    onComplete: () => {
      for (const el of targets) {
        snapVisible(el);
      }
    },
  });
}

/**
 * Smoothly eases a numeric value between `from` and `to`.
 * Immediately invokes `onUpdate(to)` under reduced motion or non-DOM environments.
 */
export function animateNumericValue(
  from: number,
  to: number,
  onUpdate: (value: number) => void,
  options: NumericTweenOptions = {},
): JSAnimation | null {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to || !canAnimateDom()) {
    onUpdate(to);
    options.onComplete?.();
    return null;
  }
  const state = { value: from };
  return animate(state, {
    value: to,
    duration: options.duration ?? MOTION_DURATION_BASE,
    ease: 'outCubic',
    onUpdate: () => onUpdate(state.value),
    onComplete: () => {
      onUpdate(to);
      options.onComplete?.();
    },
  });
}

/**
 * Runs a slide-in entrance animation when the referenced element mounts or `triggerKey` changes.
 */
export function useSlideIn(
  ref: RefObject<HTMLElement | null>,
  options: SlideInOptions = {},
  triggerKey?: string | number | boolean,
): void {
  const { fromX, fromY, duration } = options;
  useEffect(() => {
    const anim = animateSlideIn(ref.current, { fromX, fromY, duration });
    return () => {
      anim?.cancel();
    };
  }, [ref, fromX, fromY, duration, triggerKey]);
}

/**
 * Runs a popover entrance animation when the referenced element mounts or `active` becomes true.
 */
export function usePopoverIn(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  options: PopoverInOptions = {},
): void {
  const { fromY, fromScale, duration } = options;
  useEffect(() => {
    if (!active) return;
    const anim = animatePopoverIn(ref.current, { fromY, fromScale, duration });
    return () => {
      anim?.cancel();
    };
  }, [ref, active, fromY, fromScale, duration]);
}

/**
 * Runs a subtle staggered entrance on matching descendant elements inside `ref`.
 */
export function useStaggerIn(
  ref: RefObject<HTMLElement | null>,
  selector: string,
  options: StaggerInOptions = {},
  triggerKey?: string | number,
): void {
  const { fromY, staggerMs, duration, maxItems } = options;
  useEffect(() => {
    const anim = animateStaggerIn(ref.current, selector, {
      fromY,
      staggerMs,
      duration,
      maxItems,
    });
    return () => {
      anim?.cancel();
    };
  }, [ref, selector, fromY, staggerMs, duration, maxItems, triggerKey]);
}
