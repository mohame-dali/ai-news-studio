import {
  animate,
  stagger,
  svg,
  type JSAnimation,
  type TargetsParam,
} from "animejs";

export type UiMotionCleanup = () => void;

export interface UiMotionReducedOptions {
  reducedMotionOverride?: boolean;
}

export function prefersReducedMotion(override?: boolean): boolean {
  if (typeof override === "boolean") return override;
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function resolveElements(targets: HTMLElement | HTMLElement[] | NodeListOf<Element> | string | null | undefined): Element[] {
  if (!targets || typeof document === "undefined") return [];
  if (typeof targets === "string") {
    return Array.from(document.querySelectorAll(targets));
  }
  if (Array.isArray(targets)) {
    return targets.filter((el): el is HTMLElement => Boolean(el));
  }
  if ("length" in (targets as object) && typeof (targets as NodeListOf<Element>).item === "function") {
    return Array.from(targets as NodeListOf<Element>);
  }
  return [targets as HTMLElement];
}

function applyImmediateHtmlState(
  elements: Element[],
  styles: Partial<Record<"opacity" | "transform", string>>
): void {
  for (const el of elements) {
    if ("style" in el && (el as HTMLElement).style) {
      const htmlEl = el as HTMLElement;
      if (styles.opacity !== undefined) htmlEl.style.opacity = styles.opacity;
      if (styles.transform !== undefined) htmlEl.style.transform = styles.transform;
    }
  }
}

function buildCleanup(animations: JSAnimation[]): UiMotionCleanup {
  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    for (const anim of animations) {
      try {
        anim.revert(false);
      } catch {
        // Ignore teardown errors on unmounted nodes
      }
    }
  };
}

/**
 * Staggered entry animation for cards and newsroom queue tiles.
 * Respects `prefers-reduced-motion: reduce` and returns a StrictMode-safe cleanup.
 */
export function animateCardStaggerEntry(
  targets: HTMLElement | HTMLElement[] | NodeListOf<Element> | string | null | undefined,
  options: UiMotionReducedOptions & {
    staggerMs?: number;
    durationMs?: number;
    distancePx?: number;
  } = {}
): UiMotionCleanup {
  const elements = resolveElements(targets);
  if (elements.length === 0) return () => {};

  if (prefersReducedMotion(options.reducedMotionOverride)) {
    applyImmediateHtmlState(elements, {
      opacity: "1",
      transform: "translateY(0px) scale(1)",
    });
    return () => {};
  }

  const distance = options.distancePx ?? 18;
  const duration = options.durationMs ?? 480;
  const delayStep = options.staggerMs ?? 55;

  const anim = animate(elements as TargetsParam, {
    opacity: [0, 1],
    translateY: [distance, 0],
    scale: [0.97, 1],
    duration,
    delay: stagger(delayStep),
    ease: "outCubic",
  });

  return buildCleanup([anim]);
}

/**
 * Lightweight panel / drawer / modal surface reveal for web UI controls.
 */
export function animatePanelReveal(
  target: HTMLElement | null | undefined,
  options: UiMotionReducedOptions & {
    durationMs?: number;
    distancePx?: number;
  } = {}
): UiMotionCleanup {
  if (!target || typeof document === "undefined") return () => {};

  if (prefersReducedMotion(options.reducedMotionOverride)) {
    applyImmediateHtmlState([target], {
      opacity: "1",
      transform: "translateY(0px) scale(1)",
    });
    return () => {};
  }

  const anim = animate(target, {
    opacity: [0, 1],
    translateY: [options.distancePx ?? 12, 0],
    scale: [0.985, 1],
    duration: options.durationMs ?? 380,
    ease: "outExpo",
  });

  return buildCleanup([anim]);
}

/**
 * SVG accent line-draw transition using `svg.createDrawable`.
 * Strictly browser-only UI helper (never used inside MP4 Canvas rendering).
 */
export function animateSvgLineDraw(
  targets: SVGGeometryElement | SVGGeometryElement[] | NodeListOf<SVGGeometryElement> | string | null | undefined,
  options: UiMotionReducedOptions & {
    durationMs?: number;
    staggerMs?: number;
  } = {}
): UiMotionCleanup {
  if (!targets || typeof document === "undefined") return () => {};

  const drawables = svg.createDrawable(targets as TargetsParam);
  if (!drawables || drawables.length === 0) return () => {};

  if (prefersReducedMotion(options.reducedMotionOverride)) {
    for (const drawable of drawables) {
      drawable.setAttribute("draw", "0 1");
      drawable.style.opacity = "1";
    }
    return () => {};
  }

  const anim = animate(drawables, {
    draw: ["0 0", "0 1"],
    duration: options.durationMs ?? 720,
    delay: stagger(options.staggerMs ?? 90),
    ease: "inOutCubic",
  });

  return buildCleanup([anim]);
}
