import {
  getEditorialStyleTokens,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import type { SceneMediaRole } from "@/types";
import { getSocialSafeZoneGrid } from "../renderSpec";
import type { SafeZoneRect } from "../types";

export interface FramedMediaOverlayOptions {
  primaryImage: HTMLImageElement;
  secondaryImage?: HTMLImageElement | null;
  mediaRole?: SceneMediaRole;
  safeZone: SafeZoneRect;
  canvasWidth: number;
  canvasHeight: number;
  isVertical: boolean;
  progress: number;
  stylePreset?: EditorialStylePresetId;
  /** Screen-space map pin coordinates for drawing a thin white leader line */
  pinPt?: [number, number] | null;
  /** Compact source/license attribution pill (e.g. "Wikimedia Commons", "France 24 · CC BY") */
  attributionText?: string;
  /** Forces mandatory "Illustration IA" / "Reconstitution visuelle" disclosure badge */
  isAiGenerated?: boolean;
  aiDisclosureText?: string;
  /** Optional vertical constraints to avoid press cards, map callout pills, and subtitles */
  minTopY?: number;
  maxBottomY?: number;
  /** Optional bounding box to steer around (e.g., map callout pill) */
  avoidRect?: { x: number; y: number; width: number; height: number } | null;
  /** Inset mode (smaller floating frame on maps) vs hero showcase mode on layered illustrations */
  compactInset?: boolean;
  /** Suppresses the internal attribution pill when an outer layout owns attribution rendering */
  suppressAttributionPill?: boolean;
}

export interface FramedMediaBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  isCircular: boolean;
  isSplit: boolean;
}

/**
 * Computes deterministic leader-line draw progress across [0.0 -> 0.25].
 */
export function computeLeaderLineProgress(progress: number): number {
  if (!Number.isFinite(progress) || progress <= 0) return 0;
  return Math.max(0, Math.min(1, progress / 0.25));
}

export function formatSceneMediaAttribution(
  mediaAttribution?: string | null,
  mediaLicense?: string | null,
  sourceLabel?: string | null
): string {
  const rawAttr = (mediaAttribution || "").trim();
  const rawSource = (sourceLabel || "").trim();
  const rawLicense = (mediaLicense || "").trim();
  if (rawAttr && rawAttr.includes("•")) {
    return rawAttr;
  }
  const primary = rawAttr || rawSource;
  if (primary && rawLicense) {
    if (primary.toLowerCase().includes(rawLicense.toLowerCase())) {
      return primary;
    }
    return `${primary} · ${rawLicense}`;
  }
  return primary || rawLicense || "";
}

const TRAILING_PAREN_LICENSE_RE =
  /^(.*?)\s*(\([^()]{0,30}(?:CC[\s-]?BY|CC0|Public\s+Domain|Domaine\s+public|\bPD\b|Unsplash|Pixabay|Pexels|GFDL|MIT|Apache|licen[cs]e)[^()]{0,20}\))\s*$/i;
const TRAILING_BULLET_LICENSE_RE =
  /^(.*?)\s*([·•|])\s*((?:CC[\s-]?[A-Z0-9 .+-]{1,22}|Public\s+Domain|Domaine\s+public|\bPD\b|Unsplash\s+License|Pixabay\s+License|Pexels\s+License|GFDL))\s*$/i;

/**
 * Truncates long attribution text cleanly on a word boundary while keeping
 * any trailing license tag (e.g. `(CC BY 4.0)` or `· CC BY 4.0`) intact.
 */
export function truncateAttributionText(text: string, maxChars: number): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const limit = Math.max(8, Math.floor(maxChars));
  if (clean.length <= limit) return clean;

  const parenMatch = TRAILING_PAREN_LICENSE_RE.exec(clean);
  const bulletMatch = !parenMatch ? TRAILING_BULLET_LICENSE_RE.exec(clean) : null;
  const suffix = parenMatch
    ? ` ${parenMatch[2].trim()}`
    : bulletMatch
    ? ` · ${bulletMatch[3].trim()}`
    : "";
  const body = parenMatch
    ? parenMatch[1].trim()
    : bulletMatch
    ? bulletMatch[1].trim()
    : clean;

  if (suffix) {
    const bodyBudget = limit - suffix.length - 1;
    if (bodyBudget <= 0) {
      return suffix.trim().slice(0, limit);
    }
    if (body.length <= bodyBudget) {
      return `${body}${suffix}`;
    }
    const rawSlice = body.slice(0, bodyBudget);
    const lastBreak = Math.max(
      rawSlice.lastIndexOf(" "),
      rawSlice.lastIndexOf("·"),
      rawSlice.lastIndexOf("•")
    );
    const trimmed = (lastBreak >= Math.max(3, Math.floor(bodyBudget * 0.35))
      ? rawSlice.slice(0, lastBreak)
      : rawSlice
    ).replace(/[\s,;:·•\-–—]+$/, "");
    return trimmed ? `${trimmed}…${suffix}` : `…${suffix}`;
  }

  const rawSlice = clean.slice(0, limit - 1);
  const lastSpace = rawSlice.lastIndexOf(" ");
  const trimmed = (lastSpace >= Math.max(3, Math.floor((limit - 1) * 0.35))
    ? rawSlice.slice(0, lastSpace)
    : rawSlice
  ).replace(/[\s,;:·•\-–—]+$/, "");
  return `${trimmed || clean.slice(0, Math.max(1, limit - 1))}…`;
}

/**
 * Truncates text so its rendered width fits within `maxTextWidth`, cutting on
 * word boundaries and preserving any trailing license tag.
 */
export function fitAttributionTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxTextWidth: number
): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (maxTextWidth <= 12) return "…";
  if (ctx.measureText(clean).width <= maxTextWidth) return clean;

  let lo = 8;
  let hi = clean.length;
  let best = truncateAttributionText(clean, lo);
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = truncateAttributionText(clean, mid);
    if (ctx.measureText(candidate).width <= maxTextWidth) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export interface PillBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Computes a bounded attribution pill rect strictly inside `stage` / `[topBound, bottomBound]`.
 */
export function computeFramedAttributionPillRect(params: {
  frame: { x: number; y: number; width: number; height: number };
  stage: SafeZoneRect;
  topBound: number;
  bottomBound: number;
  pillH: number;
  maxAttrW: number;
  isLeaderPortrait: boolean;
}): { x: number; y: number; maxWidth: number } {
  const { frame, stage, topBound, bottomBound, pillH, maxAttrW, isLeaderPortrait } = params;
  const attrY = Math.max(
    topBound,
    Math.min(bottomBound - pillH - 2, frame.y + frame.height + 8)
  );
  const rawAttrX = isLeaderPortrait
    ? Math.max(stage.left, frame.x + frame.width / 2 - Math.min(stage.width * 0.45, 160) / 2)
    : frame.x;
  const attrX = Math.max(
    stage.left,
    Math.min(rawAttrX, stage.right - Math.min(maxAttrW, stage.width))
  );
  return {
    x: attrX,
    y: attrY,
    maxWidth: Math.min(maxAttrW, stage.right - attrX),
  };
}

function drawCoverImageInRect(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  zoomScale: number,
  panProgress = 0.5
): void {
  const iw = img.naturalWidth || rw;
  const ih = img.naturalHeight || rh;
  const imgRatio = iw / Math.max(1, ih);
  const boxRatio = rw / Math.max(1, rh);

  let drawW = rw * zoomScale;
  let drawH = rh * zoomScale;
  if (imgRatio > boxRatio) {
    drawW = drawH * imgRatio;
  } else {
    drawH = drawW / Math.max(0.01, imgRatio);
  }
  const maxPanX = Math.max(0, (drawW - rw) / 2);
  const maxPanY = Math.max(0, (drawH - rh) / 2);
  const panShiftX = (panProgress - 0.5) * 0.65 * maxPanX;
  const panShiftY = (0.5 - panProgress) * 0.45 * maxPanY;

  const dx = rx + (rw - drawW) / 2 + panShiftX;
  const dy = ry + (rh - drawH) / 2 + panShiftY;
  try {
    ctx.drawImage(img, dx, dy, drawW, drawH);
  } catch {
    // Graceful no-op for cross-origin tainted frames
  }
}

function computeClosestBorderPoint(
  pin: [number, number],
  rect: { x: number; y: number; width: number; height: number },
  isCircular: boolean
): [number, number] {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  if (isCircular) {
    const r = Math.min(rect.width, rect.height) / 2;
    const dx = pin[0] - cx;
    const dy = pin[1] - cy;
    const dist = Math.hypot(dx, dy) || 1;
    return [cx + (dx / dist) * r, cy + (dy / dist) * r];
  }
  const clampedX = Math.max(rect.x, Math.min(rect.x + rect.width, pin[0]));
  const clampedY = Math.max(rect.y, Math.min(rect.y + rect.height, pin[1]));
  return [clampedX, clampedY];
}

function drawCompactPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  fontSize: number,
  fontFamily: string,
  options: {
    bg: string;
    border: string;
    fg: string;
    alignRight?: boolean;
  }
): { width: number; height: number; x: number; y: number } {
  const clean = text.trim();
  ctx.save();
  ctx.font = `700 ${fontSize}px ${fontFamily}`;
  const padX = Math.max(8, Math.round(fontSize * 0.65));
  const padY = Math.max(4, Math.round(fontSize * 0.35));
  const maxTextW = Math.max(12, maxWidth - padX * 2);
  const display = fitAttributionTextToWidth(ctx, clean, maxTextW);
  const measured = ctx.measureText(display).width;
  const pillW = Math.min(maxWidth, Math.round(measured + padX * 2));
  const pillH = Math.round(fontSize + padY * 2);
  const pillX = options.alignRight ? x - pillW : x;

  ctx.fillStyle = options.bg;
  ctx.beginPath();
  ctx.roundRect(pillX, y, pillW, pillH, 6);
  ctx.fill();

  ctx.lineWidth = 1.25;
  ctx.strokeStyle = options.border;
  ctx.stroke();

  ctx.beginPath();
  ctx.rect(pillX + 2, y, Math.max(8, pillW - 4), pillH);
  ctx.clip();

  ctx.fillStyle = options.fg;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(display, pillX + padX, y + pillH / 2 + 0.5, maxTextW);
  ctx.restore();

  return { x: pillX, y, width: pillW, height: pillH };
}

/**
 * Renders a broadcast-grade framed documentary photo, 2-panel side-by-side split comparison,
 * or circular leader portrait badge with a crisp 3px white border, optional thin white connector
 * line to a map pin, compact source/license attribution pill, and AI disclosure badge.
 */
export function drawFramedDocumentaryMedia(
  ctx: CanvasRenderingContext2D,
  opts: FramedMediaOverlayOptions
): FramedMediaBounds {
  const {
    primaryImage,
    secondaryImage,
    mediaRole,
    safeZone,
    canvasWidth,
    canvasHeight,
    isVertical,
    progress,
    stylePreset,
    pinPt,
    attributionText,
    isAiGenerated,
    aiDisclosureText,
    minTopY,
    maxBottomY,
    avoidRect,
    compactInset = false,
    suppressAttributionPill = false,
  } = opts;

  const styleTokens = getEditorialStyleTokens(stylePreset);
  const fontFamily = styleTokens.subtitle.fontFamily;
  const hasSecondary = Boolean(secondaryImage && secondaryImage.naturalWidth > 0);
  const isSplit = hasSecondary || mediaRole === "split-comparison";
  const isPortraitRatio =
    primaryImage.naturalWidth > 0 &&
    primaryImage.naturalHeight > primaryImage.naturalWidth * 1.05;
  const isLeaderPortrait = !isSplit && (mediaRole === "leader-portrait" || isPortraitRatio);

  const grid = getSocialSafeZoneGrid(canvasWidth, canvasHeight, safeZone);
  const stage = grid.primaryStage;
  const topBound = Math.max(stage.top, minTopY ?? stage.top + 8);
  const bottomBound = Math.max(
    topBound + 110,
    Math.min(stage.bottom, maxBottomY ?? stage.bottom - 12)
  );
  const availH = Math.max(100, bottomBound - topBound);

  let frameX = stage.left;
  let frameY = topBound;
  let frameW = stage.width;
  let frameH = availH;

  if (isLeaderPortrait) {
    const baseDiam = Math.min(
      stage.width * (compactInset ? (isVertical ? 0.34 : 0.24) : isVertical ? 0.42 : 0.28),
      availH * 0.72
    );
    const diam = Math.round(Math.max(92, Math.min(isVertical ? 320 : 280, baseDiam)));
    frameW = diam;
    frameH = diam;

    const pinOnLeft = pinPt ? pinPt[0] < stage.left + stage.width * 0.5 : false;
    frameX = pinOnLeft
      ? Math.round(stage.right - diam - 10)
      : compactInset
        ? Math.round(stage.left + 10)
        : Math.round(stage.left + (stage.width - diam) / 2);

    const preferLower =
      avoidRect && avoidRect.y < topBound + availH * 0.48
        ? Math.round(bottomBound - diam - 28)
        : Math.round(topBound + Math.max(10, (availH - diam) * 0.32));
    frameY = Math.max(
      topBound + 8,
      Math.min(preferLower, Math.max(topBound + 8, bottomBound - diam - 28))
    );
  } else if (compactInset) {
    const widthRatio = isSplit ? (isVertical ? 0.84 : 0.56) : isVertical ? 0.54 : 0.38;
    frameW = Math.round(Math.min(stage.width * 0.92, stage.width * widthRatio));
    const aspectRatio = isSplit ? 0.56 : 0.68;
    frameH = Math.round(
      Math.max(104, Math.min(availH * 0.68, frameW * aspectRatio))
    );

    if (isSplit) {
      frameX = Math.round(stage.left + (stage.width - frameW) / 2);
    } else {
      const pinOnLeft = pinPt ? pinPt[0] < stage.left + stage.width * 0.5 : true;
      frameX = pinOnLeft
        ? Math.round(stage.right - frameW - 6)
        : Math.round(stage.left + 6);
    }

    const pinUpper = pinPt ? pinPt[1] < topBound + availH * 0.5 : true;
    const desiredY = pinUpper
      ? bottomBound - frameH - 32
      : topBound + 10;
    frameY = Math.max(
      topBound + 8,
      Math.min(desiredY, Math.max(topBound + 8, bottomBound - frameH - 30))
    );
  } else {
    frameW = Math.round(
      Math.min(stage.width * (isVertical ? 0.94 : 0.72), canvasWidth * 0.88)
    );
    const aspectRatio = isSplit ? (isVertical ? 0.58 : 0.5) : isVertical ? 0.62 : 0.54;
    frameH = Math.round(
      Math.max(130, Math.min(availH * 0.78, frameW * aspectRatio))
    );
    frameX = Math.round(stage.left + (stage.width - frameW) / 2);
    frameY = Math.round(
      topBound + Math.max(6, (availH - frameH - 28) * 0.42)
    );
  }

  const clampedProgress = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));

  // 1. Animated 2px white leader line from map pin to framed documentary media (0.0 -> 0.25)
  if (pinPt && Number.isFinite(pinPt[0]) && Number.isFinite(pinPt[1])) {
    const [targetX, targetY] = computeClosestBorderPoint(
      pinPt,
      { x: frameX, y: frameY, width: frameW, height: frameH },
      isLeaderPortrait
    );
    const lineT = computeLeaderLineProgress(clampedProgress);
    const lineEase = 1 - Math.pow(1 - lineT, 2);
    if (lineEase > 0.01) {
      const endX = pinPt[0] + (targetX - pinPt[0]) * lineEase;
      const endY = pinPt[1] + (targetY - pinPt[1]) * lineEase;
      ctx.save();
      ctx.shadowColor = "rgba(2, 6, 23, 0.7)";
      ctx.shadowBlur = 6;
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pinPt[0], pinPt[1]);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.arc(endX, endY, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  const radius = isLeaderPortrait ? frameW / 2 : 12;
  const motionZoom = 1.0 + clampedProgress * 0.07;

  // 2. Drop shadow + clipped photo / split / circular portrait fill
  ctx.save();
  ctx.shadowColor = "rgba(2, 6, 23, 0.68)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = "#0F172A";
  ctx.beginPath();
  if (isLeaderPortrait) {
    ctx.arc(frameX + frameW / 2, frameY + frameH / 2, frameW / 2, 0, Math.PI * 2);
  } else {
    ctx.roundRect(frameX, frameY, frameW, frameH, radius);
  }
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  if (isLeaderPortrait) {
    ctx.arc(frameX + frameW / 2, frameY + frameH / 2, frameW / 2, 0, Math.PI * 2);
  } else {
    ctx.roundRect(frameX, frameY, frameW, frameH, radius);
  }
  ctx.clip();

  if (isSplit && hasSecondary && secondaryImage) {
    const halfW = Math.floor(frameW / 2);
    ctx.save();
    ctx.beginPath();
    ctx.rect(frameX, frameY, halfW, frameH);
    ctx.clip();
    drawCoverImageInRect(
      ctx,
      primaryImage,
      frameX,
      frameY,
      halfW,
      frameH,
      motionZoom,
      clampedProgress
    );
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(frameX + halfW, frameY, frameW - halfW, frameH);
    ctx.clip();
    drawCoverImageInRect(
      ctx,
      secondaryImage,
      frameX + halfW,
      frameY,
      frameW - halfW,
      frameH,
      motionZoom,
      clampedProgress
    );
    ctx.restore();

    // 3px white vertical split divider
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(frameX + halfW, frameY);
    ctx.lineTo(frameX + halfW, frameY + frameH);
    ctx.stroke();
  } else {
    drawCoverImageInRect(
      ctx,
      primaryImage,
      frameX,
      frameY,
      frameW,
      frameH,
      motionZoom,
      clampedProgress
    );
  }
  ctx.restore();

  // 3. Crisp 3px white border (#FFFFFF)
  ctx.save();
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 3;
  ctx.beginPath();
  if (isLeaderPortrait) {
    ctx.arc(frameX + frameW / 2, frameY + frameH / 2, frameW / 2, 0, Math.PI * 2);
  } else {
    ctx.roundRect(frameX, frameY, frameW, frameH, radius);
  }
  ctx.stroke();
  ctx.restore();

  // 4. Mandatory AI disclosure badge when isAiGenerated / aiProvenance is active
  const badgeFontSize = Math.max(
    11,
    Math.round(canvasWidth * (isVertical ? 0.018 : 0.0125))
  );
  if (isAiGenerated || (aiDisclosureText && aiDisclosureText.trim())) {
    const aiLabel = `ⓘ ${aiDisclosureText?.trim() || styleTokens.theme.disclosureBadge.text || "Illustration IA"}`;
    const aiX = isLeaderPortrait ? frameX + frameW / 2 - Math.min(frameW, 180) / 2 : frameX + 10;
    const aiY = frameY + 10;
    drawCompactPill(ctx, aiLabel, Math.max(safeZone.left, aiX), aiY, Math.max(140, frameW - 12), badgeFontSize, fontFamily, {
      bg: styleTokens.theme.disclosureBadge.background,
      border: styleTokens.theme.disclosureBadge.border,
      fg: styleTokens.theme.disclosureBadge.foreground,
    });
  }

  // 5. Compact source/license attribution pill directly below frame corner (strictly inside primaryStage)
  const cleanAttr = (attributionText || "").trim();
  if (cleanAttr && !suppressAttributionPill) {
    const estPillH = Math.round(badgeFontSize + Math.max(4, Math.round(badgeFontSize * 0.35)) * 2);
    const maxAttrW = Math.max(
      180,
      Math.min(
        stage.width,
        Math.max(frameW, Math.round(canvasWidth * (isVertical ? 0.55 : 0.45)))
      )
    );
    const placed = computeFramedAttributionPillRect({
      frame: { x: frameX, y: frameY, width: frameW, height: frameH },
      stage,
      topBound,
      bottomBound,
      pillH: estPillH,
      maxAttrW,
      isLeaderPortrait,
    });
    drawCompactPill(
      ctx,
      cleanAttr,
      placed.x,
      placed.y,
      placed.maxWidth,
      badgeFontSize,
      fontFamily,
      {
        bg: "rgba(2, 6, 23, 0.88)",
        border: "rgba(255, 255, 255, 0.35)",
        fg: "#F8FAFC",
      }
    );
  }

  return {
    x: frameX,
    y: frameY,
    width: frameW,
    height: frameH,
    isCircular: isLeaderPortrait,
    isSplit,
  };
}
