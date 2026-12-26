import {
  getEditorialStyleTokens,
  getSafeZoneRect,
  motionConfig,
  resolveEditorialStylePresetId,
  resolveSubtitleLimits,
  type EditorialStylePresetId,
  type MotionPreset,
  type SafeZoneRect,
} from "@/config/motionConfig";
import {
  fitTextBoxToSafeArea,
  getWordHighlightState,
  reconcileTimedWordsToDisplayTokens,
  resolveActiveWordIndex,
  type SafeTextBox,
  type TimedWord,
} from "@/lib/wordHighlight";
import {
  alignTimedWordsToDisplay,
  parsePronunciationText,
} from "@/lib/captionTextProcessor";
import {
  chunkCaptionWords,
  classifyCaptionTokenEmphasis,
  isArabicOrRtlText,
  type CaptionCue,
  type CaptionEmphasisContext,
} from "@/lib/captionChunker";
import type { DirectorKeyStatCard, EditorialLayoutMode, SceneProvenance } from "@/types";
import type { KineticTypeSceneSpec, SceneRenderContext } from "./types";
import { sampleAnimePreset } from "./animeMotionBridge";
import {
  clampConciseKickerWords,
  getBroadcastSplitGrid,
  getSocialSafeZoneGrid,
  isDuplicateOrPrefixOverlay,
  isOverlayOverlappingSpoken,
  resolveCaptionSafeZoneProfile,
  type CaptionSafeZoneProfileId,
  type KeyStatFlashcardMotion,
  type KeyStatFlashcardRect,
} from "./renderSpec";

export interface SubtitleRenderOptions {
  text: string;
  words?: TimedWord[];
  segmentTime: number;
  segmentDuration: number;
  canvasWidth: number;
  canvasHeight: number;
  placement?: "top" | "middle" | "bottom";
  motionPreset?: MotionPreset;
  stylePreset?: EditorialStylePresetId;
  editorialLayoutMode?: EditorialLayoutMode;
  backgroundColor?: string;
  textColor?: string;
  highlightColor?: string;
  phraseWindow?: boolean | { minWords?: number; maxWords?: number };
  language?: string | null;
  emphasisContext?: CaptionEmphasisContext | null;
  captionProfile?: CaptionSafeZoneProfileId;
}

/**
 * Wraps text into lines constrained by pixel width on the active Canvas 2D font,
 * also capping per-line character count according to motionConfig when appropriate.
 *
 * Découpe sur U+0020 uniquement : les joints insécables français U+202F/U+00A0 ne
 * sont jamais des points de coupure (le moteur typographique français
 * `src/lib/frenchTypography.ts` s'appuie dessus).
 */
export function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxCharsPerLine = Number.POSITIVE_INFINITY
): string[] {
  const tokens = text.trim().split(/ +/u).filter(Boolean); // U+0020 uniquement : préserve U+202F/U+00A0.
  if (tokens.length === 0) return [];

  const lines: string[] = [];
  let currentLine = "";

  for (const token of tokens) {
    const candidate = currentLine ? `${currentLine} ${token}` : token;
    const fitsWidth = ctx.measureText(candidate).width <= maxWidth;
    const fitsChars = candidate.length <= maxCharsPerLine;

    if (currentLine && (!fitsWidth || !fitsChars)) {
      lines.push(currentLine);
      currentLine = token;
    } else {
      currentLine = candidate;
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines;
}

export function drawKineticSubtitles(
  ctx: CanvasRenderingContext2D,
  options: SubtitleRenderOptions
): SafeTextBox | null {
  const {
    text,
    words,
    segmentTime,
    segmentDuration,
    canvasWidth,
    canvasHeight,
    placement = "bottom",
    motionPreset = "Actu",
    stylePreset,
  } = options;

  const parsedCaption = parsePronunciationText(text);
  const trimmed = parsedCaption.displayText.trim();
  if (!trimmed) return null;

  const tokens = getEditorialStyleTokens(stylePreset);
  const sub = tokens.subtitle;
  // Limites de sous-titres : source unique de vérité = preset éditorial
  // (resolveSubtitleLimits), jamais les globales de motionConfig et jamais
  // un plancher arbitraire. Avant ce correctif, les deux chemins ci-dessous
  // autorisaient jusqu'à 6 lignes (Math.max(sub.maxLines, 6)) alors que
  // chaque preset déclare maxLines: 2 (5 pour e24-modern).
  const subtitleLimits = resolveSubtitleLimits(stylePreset);
  const backgroundColor = options.backgroundColor ?? sub.backgroundColor;
  const textColor = options.textColor ?? sub.textColor;
  const highlightColor = options.highlightColor ?? sub.highlightColor;

  const isVertical = canvasHeight >= canvasWidth;
  const fontSize = Math.round(
    canvasWidth * (isVertical ? sub.verticalFontRatio : sub.horizontalFontRatio)
  );

  const isBroadcastSplit = options.editorialLayoutMode === "broadcast-split";
  const hasPronunciationHint = parsedCaption.displayToSpokenMap.some(
    (entry) => entry.hasPronunciationHint
  );
  const timedWords =
    words && words.length > 0 && hasPronunciationHint
      ? alignTimedWordsToDisplay(trimmed, words, Math.max(0.5, segmentDuration), {
          displayToSpokenMap: parsedCaption.displayToSpokenMap,
          spokenText: parsedCaption.spokenText,
        })
      : reconcileTimedWordsToDisplayTokens(
          trimmed,
          words,
          Math.max(0.5, segmentDuration)
        );

  const isRtl = isArabicOrRtlText(trimmed, options.language);
  const resolvedProfile = resolveCaptionSafeZoneProfile({
    width: canvasWidth,
    height: canvasHeight,
    editorialLayoutMode: options.editorialLayoutMode,
    explicitProfile: options.captionProfile,
  });

  const usePhraseWindow = isBroadcastSplit || Boolean(options.phraseWindow);
  const activeCue: CaptionCue | null = usePhraseWindow
    ? (() => {
        const cues = chunkCaptionWords(timedWords, undefined, resolvedProfile, {
          language: options.language,
          emphasisContext: options.emphasisContext,
          durationSec: Math.max(0.5, segmentDuration),
        });
        if (cues.length === 0) return null;
        const activeWordIdx = resolveActiveWordIndex(
          timedWords,
          Math.max(0, segmentTime)
        );
        if (activeWordIdx >= 0) {
          const matchedCue = cues.find((cue) =>
            cue.tokens.some((tok) => tok.index === activeWordIdx)
          );
          if (matchedCue) return matchedCue;
        }
        const t = Math.max(0, segmentTime);
        for (let i = cues.length - 1; i >= 0; i--) {
          if (t >= cues[i].startSec) return cues[i];
        }
        return cues[0];
      })()
    : null;

  const activeWordsForRender: TimedWord[] = activeCue
    ? activeCue.tokens.map((tok) => ({
        text: tok.text,
        offsetSec: tok.startSec,
        durationSec: Math.max(0, tok.endSec - tok.startSec),
      }))
    : timedWords;
  const effectiveSourceText = activeCue ? activeCue.text : trimmed;

  const highlightState = getWordHighlightState(
    activeWordsForRender,
    Math.max(0, segmentTime),
    motionPreset,
    sub.popScale
  );

  const formatDisplayText = (value: string, uppercase: boolean): string =>
    uppercase && !isRtl ? value.toUpperCase() : value;

  const getTokenEmphasis = (token: string) =>
    classifyCaptionTokenEmphasis(token, options.emphasisContext);

  if (isBroadcastSplit) {
    const splitGrid = getBroadcastSplitGrid(canvasWidth, canvasHeight);
    const band = splitGrid.subtitleZone;
    const baseSize = Math.round(canvasWidth * (isVertical ? 0.044 : 0.028));
    const displayText = formatDisplayText(effectiveSourceText, true);
    const activeColor = options.highlightColor ?? "#EF4444";
    const baseTextColor = options.textColor ?? "#FFFFFF";

    ctx.save();
    ctx.direction = isRtl ? "rtl" : "ltr";
    let effectiveFontSize = baseSize;
    let lineH = Math.round(effectiveFontSize * 1.18);
    let visibleLines: string[] = [];

    for (const sFactor of [1, 0.88, 0.78, 0.68, 0.58]) {
      effectiveFontSize = Math.max(18, Math.round(baseSize * sFactor));
      lineH = Math.round(effectiveFontSize * 1.18);
      ctx.font = `900 ${effectiveFontSize}px ${sub.fontFamily}`;
      const maxLinePx = Math.max(120, band.width * 0.94);
      const semanticLines =
        activeCue && activeCue.lines.length > 0 && resolvedProfile.aspect === "16:9"
          ? activeCue.lines.map((ln) => formatDisplayText(ln, true))
          : null;
      visibleLines =
        semanticLines &&
        semanticLines.every((ln) => ctx.measureText(ln).width <= maxLinePx)
          ? semanticLines
          : wrapCanvasLines(ctx, displayText, maxLinePx);
      const totalH = visibleLines.length * lineH;
      if ((visibleLines.length <= 2 && totalH <= band.height) || sFactor === 0.58) {
        break;
      }
    }

    if (visibleLines.length > 2) {
      const maxFit = Math.max(1, Math.min(2, Math.floor(band.height / Math.max(1, lineH))));
      visibleLines = visibleLines.slice(0, maxFit);
    }

    let widest = 0;
    for (const ln of visibleLines) {
      widest = Math.max(widest, ctx.measureText(ln).width);
    }

    const desiredH = Math.min(band.height, Math.max(lineH, visibleLines.length * lineH));
    const desiredW = Math.min(band.width, Math.max(120, Math.ceil(widest) + 16));
    const boxX = band.left + (band.width - desiredW) / 2;
    const boxY = band.top + Math.max(0, (band.height - desiredH) / 2);

    const safeBox: SafeTextBox = {
      x: Math.max(band.left, boxX),
      y: Math.max(band.top, boxY),
      width: Math.min(desiredW, band.right - Math.max(band.left, boxX)),
      height: Math.min(desiredH, band.bottom - Math.max(band.top, boxY)),
    };

    const rowStep = safeBox.height / Math.max(1, visibleLines.length);
    const outlineWidth = Math.max(7, Math.round(effectiveFontSize * 0.24));
    const centerX = safeBox.x + safeBox.width / 2;
    let wordCursor = 0;

    ctx.textBaseline = "middle";
    visibleLines.forEach((lineText, lineIdx) => {
      const lineTokens = lineText.split(/\s+/u).filter(Boolean);
      const lineY = safeBox.y + lineIdx * rowStep + rowStep / 2;
      const lineW = ctx.measureText(lineText).width;
      const spaceW = ctx.measureText(" ").width;
      let cursorX = isRtl ? centerX + lineW / 2 : centerX - lineW / 2;

      lineTokens.forEach((token, tokenIdx) => {
        const tokenW = ctx.measureText(token).width;
        const tokenCenterX = isRtl ? cursorX - tokenW / 2 : cursorX + tokenW / 2;
        const isActive = wordCursor === highlightState.wordIndex && highlightState.highlighted;
        const emp = getTokenEmphasis(token);
        const scale = isActive ? Math.min(1.1, highlightState.scale) : 1;

        ctx.save();
        ctx.direction = isRtl ? "rtl" : "ltr";
        ctx.translate(tokenCenterX, lineY);
        if (scale !== 1) {
          ctx.scale(scale, scale);
        }
        ctx.textAlign = "center";
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.lineWidth = outlineWidth;
        ctx.strokeStyle = "#0B0F19";
        ctx.shadowColor = "rgba(2, 6, 23, 0.85)";
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 3;
        ctx.strokeText(token, 0, 0);

        ctx.shadowColor = isActive
          ? "rgba(239, 68, 68, 0.45)"
          : emp.emphasis !== "normal"
          ? "rgba(2, 6, 23, 0.65)"
          : "transparent";
        ctx.shadowBlur = isActive ? 6 : emp.emphasis !== "normal" ? 4 : 0;
        ctx.shadowOffsetY = 0;
        ctx.fillStyle = isActive
          ? activeColor
          : emp.emphasis !== "normal" && emp.accentColor
          ? emp.accentColor
          : baseTextColor;
        ctx.fillText(token, 0, 0);
        ctx.restore();

        const stepW = tokenW + (tokenIdx < lineTokens.length - 1 ? spaceW : 0);
        cursorX = isRtl ? cursorX - stepW : cursorX + stepW;
        wordCursor += 1;
      });
    });

    ctx.restore();
    return safeBox;
  }

  const needsDarkWordChip =
    /^#(?:facc15|ffe500)$/i.test(highlightColor.trim()) &&
    /^#(?:fdfaf3|ffffff|f8fafc|faf7f0)$/i.test(backgroundColor.trim());

  if (sub.layoutMode === "per-line-pills") {
    const safeZone = getSafeZoneRect(canvasWidth, canvasHeight);
    const socialGrid = getSocialSafeZoneGrid(canvasWidth, canvasHeight, safeZone);
    const subtitleBand = socialGrid.subtitleZone;
    const maxSafeBoxHeight = safeZone.height * (isVertical ? 0.44 : 0.48);
    const displayText = formatDisplayText(effectiveSourceText, sub.uppercase);
    const maxCandidateWidth = Math.min(subtitleBand.width * 0.94, canvasWidth * 0.78);

    ctx.save();
    ctx.direction = isRtl ? "rtl" : "ltr";
    let effectiveFontSize = fontSize;
    let padX = Math.round(effectiveFontSize * sub.pillPadXRatio);
    let padY = Math.round(effectiveFontSize * sub.pillPadYRatio);
    let pillH = Math.round(effectiveFontSize * 1.15 + padY * 2);
    let lineGap = Math.max(4, Math.round(effectiveFontSize * sub.lineGapRatio));
    let allLines: string[] = [];

    const scaleFactors = isVertical && placement === "bottom" ? [1, 0.9, 0.82, 0.72] : [1, 0.9, 0.82, 0.74];
    for (let sIdx = 0; sIdx < scaleFactors.length; sIdx++) {
      const scaleFactor = scaleFactors[sIdx];
      effectiveFontSize = Math.max(18, Math.round(fontSize * scaleFactor));
      padX = Math.round(effectiveFontSize * sub.pillPadXRatio);
      padY = Math.round(effectiveFontSize * sub.pillPadYRatio);
      pillH = Math.round(effectiveFontSize * 1.15 + padY * 2);
      lineGap = Math.max(4, Math.round(effectiveFontSize * sub.lineGapRatio));
      ctx.font = `${sub.fontWeight} ${effectiveFontSize}px ${sub.fontFamily}`;
      const effectiveMaxChars =
        resolvedProfile.aspect === "16:9"
          ? resolvedProfile.maxCharsPerLine
          : scaleFactor < 1
          ? Math.round(sub.maxCharsPerLine / scaleFactor)
          : sub.maxCharsPerLine;
      const maxLinePx = Math.max(120, maxCandidateWidth - padX * 2);
      const semanticLines =
        activeCue && activeCue.lines.length > 0 && resolvedProfile.aspect === "16:9"
          ? activeCue.lines.map((ln) => formatDisplayText(ln, sub.uppercase))
          : null;
      allLines =
        semanticLines &&
        semanticLines.every(
          (ln) =>
            ctx.measureText(ln).width <= maxLinePx &&
            ln.length <= effectiveMaxChars
        )
          ? semanticLines
          : wrapCanvasLines(ctx, displayText, maxLinePx, effectiveMaxChars);
      const totalH =
        allLines.length * pillH + Math.max(0, allLines.length - 1) * lineGap;
      const fitsSubtitleBand =
        !(isVertical && placement === "bottom") || totalH <= subtitleBand.height;
      const isLastScale = sIdx === scaleFactors.length - 1;
      if (
        (fitsSubtitleBand || isLastScale) &&
        (allLines.length <= sub.maxLines || totalH <= maxSafeBoxHeight) &&
        allLines.length <= subtitleLimits.maxLines
      ) {
        break;
      }
    }

    ctx.textBaseline = "middle";

    const maxFitLinesByHeight = Math.max(
      sub.maxLines,
      Math.floor((maxSafeBoxHeight + lineGap) / Math.max(1, pillH + lineGap))
    );
    const maxDisplayLines = Math.min(subtitleLimits.maxLines, maxFitLinesByHeight);
    let visibleLines = allLines;
    let wordOffsetBeforeWindow = 0;

    if (allLines.length > maxDisplayLines) {
      let activeLineIdx = 0;
      if (highlightState.wordIndex >= 0) {
        let runningWords = 0;
        for (let i = 0; i < allLines.length; i++) {
          const count = allLines[i].split(/\s+/u).filter(Boolean).length;
          if (highlightState.wordIndex < runningWords + count) {
            activeLineIdx = i;
            break;
          }
          runningWords += count;
        }
      }
      const windowStart = Math.min(
        Math.max(0, activeLineIdx - (maxDisplayLines - 1)),
        allLines.length - maxDisplayLines
      );
      for (let i = 0; i < windowStart; i++) {
        wordOffsetBeforeWindow += allLines[i].split(/\s+/u).filter(Boolean).length;
      }
      visibleLines = allLines.slice(windowStart, windowStart + maxDisplayLines);
    }

    const pillWidths = visibleLines.map((line) =>
      Math.min(subtitleBand.width, Math.ceil(ctx.measureText(line).width) + padX * 2)
    );
    const widestPill = pillWidths.reduce((acc, w) => Math.max(acc, w), 0);
    const desiredBoxHeight =
      visibleLines.length * pillH + Math.max(0, visibleLines.length - 1) * lineGap;

    const rawX = isRtl
      ? Math.max(subtitleBand.left, subtitleBand.right - widestPill)
      : subtitleBand.left;
    let rawY =
      Math.min(subtitleBand.bottom, canvasHeight * sub.bottomAnchorRatio) - desiredBoxHeight;
    if (placement === "top") {
      rawY = safeZone.top + Math.round(canvasHeight * 0.04);
    } else if (placement === "middle") {
      rawY = (canvasHeight - desiredBoxHeight) / 2;
    } else if (desiredBoxHeight <= subtitleBand.height) {
      rawY = Math.max(subtitleBand.top, Math.min(subtitleBand.bottom - desiredBoxHeight, rawY));
    }

    const safeBox = fitTextBoxToSafeArea(
      {
        x: rawX,
        y: rawY,
        width: Math.min(widestPill, subtitleBand.width),
        height: desiredBoxHeight,
      },
      canvasWidth,
      canvasHeight
    );

    const rowStep =
      visibleLines.length > 1
        ? (safeBox.height - pillH) / (visibleLines.length - 1)
        : pillH;

    let globalWordCursor = wordOffsetBeforeWindow;

    visibleLines.forEach((lineText, lineIdx) => {
      const pillW = Math.min(safeZone.right - safeBox.x, pillWidths[lineIdx]);
      const pillX = isRtl
        ? Math.max(safeZone.left, safeBox.x + safeBox.width - pillW)
        : safeBox.x;
      const pillY = safeBox.y + lineIdx * rowStep;

      // Per-line crisp newsroom paper pill (#FDFAF3)
      ctx.save();
      ctx.shadowColor = sub.shadowColor;
      ctx.shadowBlur = sub.shadowBlur;
      ctx.shadowOffsetY = 2;
      ctx.fillStyle = backgroundColor;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, sub.boxRadius);
      ctx.fill();
      ctx.restore();

      const lineTokens = lineText.split(/\s+/u).filter(Boolean);
      const lineY = pillY + pillH / 2 + 0.5;
      let cursorX = isRtl ? pillX + pillW - padX : pillX + padX;
      const spaceWidth = ctx.measureText(" ").width;

      lineTokens.forEach((token, tokenIdx) => {
        const tokenWidth = ctx.measureText(token).width;
        const tokenCenterX = isRtl ? cursorX - tokenWidth / 2 : cursorX + tokenWidth / 2;
        const isActiveWord = globalWordCursor === highlightState.wordIndex;
        const emp = getTokenEmphasis(token);
        const wordScale = isActiveWord ? highlightState.scale : 1;

        ctx.save();
        ctx.direction = isRtl ? "rtl" : "ltr";
        ctx.translate(tokenCenterX, lineY);
        if (wordScale !== 1) {
          ctx.scale(wordScale, wordScale);
        }

        ctx.textAlign = "center";
        if (isActiveWord && highlightState.highlighted) {
          if (needsDarkWordChip) {
            const chipPadX = Math.max(4, Math.round(effectiveFontSize * 0.18));
            const chipW = tokenWidth + chipPadX * 2;
            const chipH = Math.max(effectiveFontSize + 6, pillH - Math.max(4, Math.round(padY * 0.45)));
            ctx.fillStyle = "#0D0D09";
            ctx.beginPath();
            ctx.roundRect(-chipW / 2, -chipH / 2 - 0.5, chipW, chipH, Math.max(4, sub.boxRadius - 1));
            ctx.fill();
            ctx.fillStyle = highlightColor;
          } else {
            ctx.fillStyle = highlightColor;
            ctx.shadowColor = sub.highlightGlowColor;
            ctx.shadowBlur = 4;
          }
        } else if (emp.emphasis !== "normal" && emp.accentColor) {
          if (emp.accentColor === "#FACC15" && needsDarkWordChip) {
            const chipPadX = Math.max(3, Math.round(effectiveFontSize * 0.14));
            const chipW = tokenWidth + chipPadX * 2;
            const chipH = Math.max(effectiveFontSize + 4, pillH - Math.max(6, Math.round(padY * 0.55)));
            ctx.fillStyle = "rgba(13, 13, 9, 0.88)";
            ctx.beginPath();
            ctx.roundRect(-chipW / 2, -chipH / 2 - 0.5, chipW, chipH, Math.max(4, sub.boxRadius - 1));
            ctx.fill();
          }
          ctx.fillStyle = emp.accentColor;
        } else {
          ctx.fillStyle = textColor;
        }
        ctx.fillText(token, 0, 0);
        ctx.restore();

        const stepW = tokenWidth + (tokenIdx < lineTokens.length - 1 ? spaceWidth : 0);
        cursorX = isRtl ? cursorX - stepW : cursorX + stepW;
        globalWordCursor += 1;
      });
    });

    ctx.restore();
    return safeBox;
  }

  // Default "cartouche" layout ("Le Jour en Clair")
  const safeZone = getSafeZoneRect(canvasWidth, canvasHeight);
  const socialGrid = getSocialSafeZoneGrid(canvasWidth, canvasHeight, safeZone);
  const subtitleBand = socialGrid.subtitleZone;
  const maxSafeBoxHeight = safeZone.height * (isVertical ? 0.44 : 0.48);

  ctx.save();
  ctx.direction = isRtl ? "rtl" : "ltr";
  let effectiveFontSize = fontSize;
  let lineHeight = effectiveFontSize * sub.lineHeightRatio;
  let padY = effectiveFontSize * sub.pillPadYRatio;
  let padX = effectiveFontSize * sub.pillPadXRatio;
  let allLines: string[] = [];

  const scaleFactors = isVertical && placement === "bottom" ? [1, 0.9, 0.82, 0.72] : [1, 0.9, 0.82, 0.74];
  for (let sIdx = 0; sIdx < scaleFactors.length; sIdx++) {
    const scaleFactor = scaleFactors[sIdx];
    effectiveFontSize = Math.max(18, Math.round(fontSize * scaleFactor));
    lineHeight = effectiveFontSize * sub.lineHeightRatio;
    padY = effectiveFontSize * sub.pillPadYRatio;
    padX = effectiveFontSize * sub.pillPadXRatio;
    ctx.font = `${sub.fontWeight} ${effectiveFontSize}px ${sub.fontFamily}`;
    const maxCandidateWidth = Math.max(
      140,
      Math.min(subtitleBand.width - padX * 2, canvasWidth * 0.85 - padX * 2)
    );
    const effectiveMaxChars =
      resolvedProfile.aspect === "16:9"
        ? resolvedProfile.maxCharsPerLine
        : scaleFactor < 1
        ? Math.round(sub.maxCharsPerLine / scaleFactor)
        : sub.maxCharsPerLine;
    const semanticLines =
      activeCue && activeCue.lines.length > 0 && resolvedProfile.aspect === "16:9"
        ? activeCue.lines
        : null;
    allLines =
      semanticLines &&
      semanticLines.every(
        (ln) =>
          ctx.measureText(ln).width <= maxCandidateWidth &&
          ln.length <= effectiveMaxChars
      )
        ? semanticLines
        : wrapCanvasLines(
            ctx,
            effectiveSourceText,
            maxCandidateWidth,
            effectiveMaxChars
          );
    const totalH = allLines.length * lineHeight + padY * 2;
    const fitsSubtitleBand =
      !(isVertical && placement === "bottom") || totalH <= subtitleBand.height;
    const isLastScale = sIdx === scaleFactors.length - 1;
    if (
      (fitsSubtitleBand || isLastScale) &&
      (allLines.length <= sub.maxLines || totalH <= maxSafeBoxHeight) &&
      allLines.length <= subtitleLimits.maxLines
    ) {
      break;
    }
  }

  ctx.textBaseline = "middle";

  const maxFitLinesByHeight = Math.max(
    sub.maxLines,
    Math.floor((maxSafeBoxHeight - padY * 2) / Math.max(1, lineHeight))
  );
  const maxDisplayLines = Math.min(subtitleLimits.maxLines, maxFitLinesByHeight);
  let visibleLines = allLines;
  let wordOffsetBeforeWindow = 0;

  if (allLines.length > maxDisplayLines) {
    let activeLineIdx = 0;
    if (highlightState.wordIndex >= 0) {
      let runningWords = 0;
      for (let i = 0; i < allLines.length; i++) {
        const count = allLines[i].split(/\s+/u).filter(Boolean).length;
        if (highlightState.wordIndex < runningWords + count) {
          activeLineIdx = i;
          break;
        }
        runningWords += count;
      }
    }
    const windowStart = Math.min(
      Math.max(0, activeLineIdx - (maxDisplayLines - 1)),
      allLines.length - maxDisplayLines
    );
    for (let i = 0; i < windowStart; i++) {
      wordOffsetBeforeWindow += allLines[i].split(/\s+/u).filter(Boolean).length;
    }
    visibleLines = allLines.slice(windowStart, windowStart + maxDisplayLines);
  }

  let widestLine = 0;
  for (const line of visibleLines) {
    widestLine = Math.max(widestLine, ctx.measureText(line).width);
  }

  const desiredBoxWidth = Math.min(subtitleBand.width, canvasWidth * 0.9, widestLine + padX * 2);
  const desiredBoxHeight = visibleLines.length * lineHeight + padY * 2;
  const rawX = subtitleBand.left + (subtitleBand.width - desiredBoxWidth) / 2;
  let rawY =
    Math.min(subtitleBand.bottom, canvasHeight * sub.bottomAnchorRatio) - desiredBoxHeight;
  if (placement === "top") {
    rawY = canvasHeight * 0.14;
  } else if (placement === "middle") {
    rawY = (canvasHeight - desiredBoxHeight) / 2;
  } else if (desiredBoxHeight <= subtitleBand.height) {
    rawY = Math.max(subtitleBand.top, Math.min(subtitleBand.bottom - desiredBoxHeight, rawY));
  }

  const safeBox = fitTextBoxToSafeArea(
    {
      x: rawX,
      y: rawY,
      width: desiredBoxWidth,
      height: desiredBoxHeight,
    },
    canvasWidth,
    canvasHeight
  );

  // Rounded cartouche container
  ctx.save();
  ctx.shadowColor = sub.shadowColor;
  ctx.shadowBlur = sub.shadowBlur;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = backgroundColor;
  ctx.beginPath();
  ctx.roundRect(safeBox.x, safeBox.y, safeBox.width, safeBox.height, sub.boxRadius);
  ctx.fill();
  ctx.restore();

  const outlineWidth = Math.max(
    sub.outlineWidthPx,
    fontSize * sub.outlineWidthRatio
  );

  let globalWordCursor = wordOffsetBeforeWindow;
  const centerX = safeBox.x + safeBox.width / 2;

  visibleLines.forEach((lineText, lineIdx) => {
    const lineTokens = lineText.split(/\s+/u).filter(Boolean);
    const lineY = safeBox.y + padY + lineIdx * lineHeight + lineHeight / 2;
    const lineWidth = ctx.measureText(lineText).width;
    let cursorX = isRtl ? centerX + lineWidth / 2 : centerX - lineWidth / 2;
    const spaceWidth = ctx.measureText(" ").width;

    lineTokens.forEach((token, tokenIdx) => {
      const tokenWidth = ctx.measureText(token).width;
      const tokenCenterX = isRtl ? cursorX - tokenWidth / 2 : cursorX + tokenWidth / 2;
      const isActiveWord = globalWordCursor === highlightState.wordIndex;
      const emp = getTokenEmphasis(token);
      const wordScale = isActiveWord ? highlightState.scale : 1;

      ctx.save();
      ctx.direction = isRtl ? "rtl" : "ltr";
      ctx.translate(tokenCenterX, lineY);
      if (wordScale !== 1) {
        ctx.scale(wordScale, wordScale);
      }

      ctx.textAlign = "center";
      if (outlineWidth > 0) {
        ctx.lineJoin = "round";
        ctx.lineWidth = outlineWidth;
        ctx.strokeStyle = sub.outlineColor;
        ctx.strokeText(token, 0, 0);
      }

      if (isActiveWord && highlightState.highlighted) {
        ctx.fillStyle = highlightColor;
        ctx.shadowColor = sub.highlightGlowColor;
        ctx.shadowBlur = 8;
      } else if (emp.emphasis !== "normal" && emp.accentColor) {
        ctx.fillStyle = emp.accentColor;
      } else {
        ctx.fillStyle = textColor;
      }
      ctx.fillText(token, 0, 0);
      ctx.restore();

      const stepW = tokenWidth + (tokenIdx < lineTokens.length - 1 ? spaceWidth : 0);
      cursorX = isRtl ? cursorX - stepW : cursorX + stepW;
      globalWordCursor += 1;
    });
  });

  ctx.restore();
  return safeBox;
}

export interface MediaAttributionLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  padX: number;
  padY: number;
}

export function computeMediaAttributionLayout(params: {
  canvasWidth: number;
  canvasHeight: number;
  textWidth: number;
  subtitleBox?: SafeTextBox | null;
  subtitlePlacement?: "top" | "middle" | "bottom";
  topChromeBottomY?: number;
}): MediaAttributionLayout {
  const {
    canvasWidth,
    canvasHeight,
    textWidth,
    subtitleBox,
    subtitlePlacement = "bottom",
    topChromeBottomY,
  } = params;

  const safeZone = getSafeZoneRect(canvasWidth, canvasHeight);
  const isVertical = canvasHeight >= canvasWidth;
  const fontSize = Math.max(
    13,
    Math.round(isVertical ? canvasWidth * 0.017 : canvasWidth * 0.0125)
  );
  const padX = Math.round(fontSize * 0.8);
  const padY = Math.round(fontSize * 0.45);
  const height = fontSize + padY * 2;
  const maxBadgeW = Math.min(
    safeZone.width * 0.82,
    canvasWidth * motionConfig.sourceBadgeMaxWidthSafeAreaRatio
  );
  const width = Math.min(maxBadgeW, Math.max(fontSize * 4, Math.ceil(textWidth) + padX * 2));
  const x = safeZone.left;

  const gap = Math.round(canvasHeight * 0.012);
  const minY = Math.max(safeZone.top, topChromeBottomY ?? safeZone.top);

  let y: number;
  if (subtitleBox && subtitlePlacement === "bottom") {
    y = Math.max(minY, subtitleBox.y - gap - height);
  } else {
    y = Math.max(minY, safeZone.bottom - height);
  }

  return {
    x,
    y,
    width,
    height,
    fontSize,
    padX,
    padY,
  };
}

export function drawMediaAttributionBadge(
  ctx: CanvasRenderingContext2D,
  options: {
    canvasWidth: number;
    canvasHeight: number;
    text: string;
    subtitleBox?: SafeTextBox | null;
    subtitlePlacement?: "top" | "middle" | "bottom";
    topChromeBottomY?: number;
  }
): MediaAttributionLayout | null {
  const cleanText = options.text.trim();
  if (!cleanText) return null;

  const isVertical = options.canvasHeight >= options.canvasWidth;
  const fontSize = Math.max(
    13,
    Math.round(isVertical ? options.canvasWidth * 0.017 : options.canvasWidth * 0.0125)
  );

  ctx.save();
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  const measuredWidth = ctx.measureText(cleanText).width;
  const layout = computeMediaAttributionLayout({
    canvasWidth: options.canvasWidth,
    canvasHeight: options.canvasHeight,
    textWidth: measuredWidth,
    subtitleBox: options.subtitleBox,
    subtitlePlacement: options.subtitlePlacement,
    topChromeBottomY: options.topChromeBottomY,
  });

  ctx.fillStyle = "rgba(0, 0, 0, 0.82)";
  ctx.beginPath();
  ctx.roundRect(layout.x, layout.y, layout.width, layout.height, 6);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.stroke();

  ctx.beginPath();
  ctx.rect(layout.x, layout.y, layout.width - layout.padX * 0.5, layout.height);
  ctx.clip();

  ctx.fillStyle = "#f3f4f6";
  ctx.fillText(cleanText, layout.x + layout.padX, layout.y + layout.height / 2);
  ctx.restore();

  return layout;
}

export function formatBroadcastCategoryLabel(
  category?: string,
  stylePreset?: EditorialStylePresetId
): { label: string; accent: string } | null {
  if (!category) return null;
  const trimmed = category.trim();
  if (!trimmed) return null;

  const accents = getEditorialStyleTokens(stylePreset).theme.tvChrome.categoryAccents;
  const normalized = trimmed.toLowerCase();

  if (normalized === "france") {
    return { label: "FRANCE", accent: accents.France };
  }
  if (normalized === "europe") {
    return { label: "EUROPE", accent: accents.Europe };
  }
  if (normalized === "international") {
    return { label: "INTERNATIONAL", accent: accents.International };
  }
  if (normalized === "economie" || normalized === "économie") {
    return { label: "ÉCONOMIE", accent: accents.Économie };
  }
  if (normalized === "à ne pas manquer" || normalized === "a ne pas manquer") {
    return { label: "À NE PAS MANQUER", accent: accents["À ne pas manquer"] };
  }
  if (normalized === "technologie") {
    return { label: "TECH", accent: accents.Europe };
  }
  if (normalized === "societe" || normalized === "société") {
    return { label: "SOCIÉTÉ", accent: accents.France };
  }

  return { label: trimmed.toUpperCase(), accent: accents.France };
}

type ChannelLogoEntry = {
  status: "loading" | "loaded" | "error";
  img: HTMLImageElement | null;
  listeners: Set<() => void>;
};

const channelLogoCache = new Map<string, ChannelLogoEntry>();

/**
 * Loads and caches an optional channel logo image (e.g. /brand-logo.png or a
 * configured URL/data-URI) without triggering per-frame reloads or errors.
 */
export function getCachedChannelLogo(
  url?: string,
  onLoad?: () => void
): HTMLImageElement | null {
  const cleanUrl = url?.trim();
  if (!cleanUrl || typeof window === "undefined" || typeof Image === "undefined") {
    return null;
  }

  const existing = channelLogoCache.get(cleanUrl);
  if (existing) {
    if (existing.status === "loaded" && existing.img && existing.img.naturalWidth > 0) {
      return existing.img;
    }
    if (existing.status === "loading" && onLoad) {
      existing.listeners.add(onLoad);
    }
    return null;
  }

  const entry: ChannelLogoEntry = {
    status: "loading",
    img: null,
    listeners: new Set(onLoad ? [onLoad] : []),
  };
  channelLogoCache.set(cleanUrl, entry);

  const loadWithCrossOrigin = (useCors: boolean) => {
    const img = new Image();
    if (useCors && !cleanUrl.startsWith("data:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => {
      if (img.naturalWidth > 0) {
        entry.status = "loaded";
        entry.img = img;
        entry.listeners.forEach((cb) => cb());
        entry.listeners.clear();
      } else {
        entry.status = "error";
        entry.listeners.clear();
      }
    };
    img.onerror = () => {
      if (useCors && !cleanUrl.startsWith("data:")) {
        loadWithCrossOrigin(false);
        return;
      }
      entry.status = "error";
      entry.listeners.clear();
    };
    img.src = cleanUrl;
  };

  loadWithCrossOrigin(true);
  return null;
}

export interface StoryProgressSegmentRect {
  storyNumber: number;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  state: "completed" | "active" | "upcoming";
  progress: number;
}

export interface StoryProgressIndicatorLayout {
  container: { x: number; y: number; width: number; height: number };
  segments: StoryProgressSegmentRect[];
  fontSize: number;
}

export function computeStoryProgressIndicatorLayout(params: {
  safeZone: SafeZoneRect;
  canvasWidth: number;
  isVertical: boolean;
  totalStories: number;
  activeStoryIndex: number;
  storyProgress?: number;
  leftOccupiedRightX?: number;
  rowY?: number;
  rowHeight?: number;
}): StoryProgressIndicatorLayout | null {
  const count = Math.min(8, Math.max(0, Math.floor(params.totalStories)));
  if (count < 2) return null;

  const {
    safeZone,
    canvasWidth,
    isVertical,
    activeStoryIndex,
    storyProgress = 0,
    leftOccupiedRightX,
    rowY,
    rowHeight,
  } = params;

  const baseFont = Math.max(10, Math.round(canvasWidth * (isVertical ? 0.0155 : 0.0105)));
  const pillH = Math.max(22, Math.round((rowHeight ?? baseFont * 2.1) * 0.84));
  const minGapFromLeftChrome = Math.round(baseFont * 0.8);
  const minLeftX =
    typeof leftOccupiedRightX === "number"
      ? leftOccupiedRightX + minGapFromLeftChrome
      : safeZone.left;

  const availableW = Math.floor(safeZone.right - minLeftX);
  if (availableW < count * 20) {
    return null;
  }

  const outerPadX = Math.max(4, Math.round(baseFont * 0.45));
  const outerPadY = Math.max(3, Math.round(pillH * 0.14));
  const segGap = Math.max(3, Math.round(baseFont * 0.3));
  const desiredSegW = Math.round(baseFont * (isVertical ? 2.5 : 2.7));
  const maxContainerW = Math.min(availableW, Math.round(safeZone.width * 0.46));
  const segW = Math.max(
    18,
    Math.min(
      desiredSegW,
      Math.floor((maxContainerW - outerPadX * 2 - segGap * (count - 1)) / count)
    )
  );
  const containerW = outerPadX * 2 + segW * count + segGap * (count - 1);
  const containerH = pillH;
  const containerX = Math.max(minLeftX, safeZone.right - containerW);
  const baseRowY = typeof rowY === "number" ? rowY : safeZone.top + Math.round(baseFont * 0.2);
  const containerY =
    typeof rowHeight === "number"
      ? Math.max(safeZone.top, baseRowY + (rowHeight - containerH) / 2)
      : Math.max(safeZone.top, baseRowY);

  const clampedActive = Math.max(0, Math.min(count - 1, Math.floor(activeStoryIndex)));
  const clampedProgress = Math.max(0, Math.min(1, storyProgress));
  const segH = Math.max(14, containerH - outerPadY * 2);
  const segY = containerY + outerPadY;

  const segments: StoryProgressSegmentRect[] = [];
  for (let i = 0; i < count; i++) {
    const state: StoryProgressSegmentRect["state"] =
      i < clampedActive ? "completed" : i === clampedActive ? "active" : "upcoming";
    segments.push({
      storyNumber: i + 1,
      label: String(i + 1).padStart(2, "0"),
      x: containerX + outerPadX + i * (segW + segGap),
      y: segY,
      width: segW,
      height: segH,
      state,
      progress: state === "completed" ? 1 : state === "active" ? clampedProgress : 0,
    });
  }

  return {
    container: {
      x: containerX,
      y: containerY,
      width: containerW,
      height: containerH,
    },
    segments,
    fontSize: Math.max(9, Math.min(baseFont, Math.round(segH * 0.56))),
  };
}

export function drawStoryProgressIndicator(
  ctx: CanvasRenderingContext2D,
  layout: StoryProgressIndicatorLayout,
  stylePreset?: EditorialStylePresetId
): void {
  const { container, segments, fontSize } = layout;
  const resolvedPreset = resolveEditorialStylePresetId(stylePreset);
  const styleTokens = getEditorialStyleTokens(resolvedPreset);
  const isE24 = resolvedPreset === "e24-modern";
  const accentBlue = styleTokens.theme.accent.brightBlue;

  ctx.save();
  ctx.fillStyle = isE24 ? styleTokens.theme.tvChrome.pillBg : "rgba(10, 18, 36, 0.86)";
  ctx.beginPath();
  ctx.roundRect(
    container.x,
    container.y,
    container.width,
    container.height,
    isE24 ? styleTokens.cards.smallRadius : 8
  );
  ctx.fill();
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = styleTokens.theme.tvChrome.pillBorder;
  ctx.stroke();

  ctx.font = `800 ${fontSize}px ${styleTokens.subtitle.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const seg of segments) {
    const segRadius = isE24 ? 4 : 4;
    if (isE24) {
      ctx.fillStyle =
        seg.state === "active"
          ? "#FDFAF3"
          : seg.state === "completed"
          ? "rgba(51, 35, 196, 0.65)"
          : "rgba(255, 255, 255, 0.12)";
    } else {
      ctx.fillStyle =
        seg.state === "active"
          ? "rgba(56, 189, 248, 0.22)"
          : seg.state === "completed"
          ? "rgba(37, 99, 235, 0.55)"
          : "rgba(255, 255, 255, 0.08)";
    }
    ctx.beginPath();
    ctx.roundRect(seg.x, seg.y, seg.width, seg.height, segRadius);
    ctx.fill();

    if (seg.progress > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(seg.x, seg.y, seg.width, seg.height, segRadius);
      ctx.clip();
      if (isE24) {
        if (seg.state === "completed") {
          ctx.fillStyle = styleTokens.theme.accent.primary;
          ctx.fillRect(seg.x, seg.y, seg.width * seg.progress, seg.height);
        } else {
          ctx.fillStyle = styleTokens.theme.accent.alertRed;
          ctx.fillRect(
            seg.x,
            seg.y + Math.max(0, seg.height - 3),
            seg.width * seg.progress,
            3
          );
        }
      } else {
        ctx.fillStyle =
          seg.state === "completed"
            ? "rgba(37, 99, 235, 0.85)"
            : "rgba(237, 28, 36, 0.78)";
        ctx.fillRect(seg.x, seg.y, seg.width * seg.progress, seg.height);
      }
      ctx.restore();
    }

    if (seg.state === "active") {
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = isE24 ? styleTokens.theme.accent.alertRed : accentBlue;
      ctx.beginPath();
      ctx.roundRect(seg.x, seg.y, seg.width, seg.height, segRadius);
      ctx.stroke();
    }

    ctx.fillStyle =
      seg.state === "active"
        ? isE24
          ? "#0D0D09"
          : "#ffffff"
        : seg.state === "completed"
        ? "#e2e8f0"
        : isE24
        ? "rgba(253, 250, 243, 0.72)"
        : "rgba(226, 232, 240, 0.58)";
    ctx.fillText(seg.label, seg.x + seg.width / 2, seg.y + seg.height / 2 + 0.5);
  }

  ctx.restore();
}

/**
 * Renders the custom channel logo + "LE JOUR EN CLAIR" broadcast badge and the
 * story header pill (e.g. `01 • FRANCE`) + optional source/date tag inside the
 * top-left 9:16 safe zone.
 * Returns the pixel height consumed at the top of `safeZone` so subsequent
 * badges stack cleanly without overlap.
 */
export function drawBroadcastTvChrome(
  ctx: CanvasRenderingContext2D,
  context: Pick<
    SceneRenderContext,
    | "safeZone"
    | "width"
    | "isVertical"
    | "category"
    | "storyNumber"
    | "sourceDate"
    | "showChannelLogo"
    | "channelLogoUrl"
    | "channelLogoImage"
    | "totalStories"
    | "activeStoryIndex"
    | "activeStoryProgress"
    | "progress"
    | "segment"
    | "brandLogoLeftX"
  > & { stylePreset?: EditorialStylePresetId }
): number {
  const {
    safeZone,
    width,
    isVertical,
    category,
    storyNumber,
    sourceDate,
    showChannelLogo,
    channelLogoUrl,
    channelLogoImage,
    totalStories,
    activeStoryIndex,
    activeStoryProgress,
    progress,
    segment,
    brandLogoLeftX,
    stylePreset,
  } = context;
  const resolvedPreset = resolveEditorialStylePresetId(stylePreset);
  const styleTokens = getEditorialStyleTokens(resolvedPreset);
  const isE24 = resolvedPreset === "e24-modern";
  const catInfo = formatBroadcastCategoryLabel(category, resolvedPreset);
  const hasStoryNum = typeof storyNumber === "number" && Number.isFinite(storyNumber) && storyNumber > 0;
  const cleanDate = sourceDate?.trim();
  const branding = styleTokens.theme.channelBranding;
  const resolvedLogoUrl = channelLogoUrl?.trim() || branding.logoUrl;
  const logoImg =
    showChannelLogo === false
      ? null
      : channelLogoImage && channelLogoImage.naturalWidth > 0
      ? channelLogoImage
      : getCachedChannelLogo(resolvedLogoUrl);

  const estimatedCanvasHeight = isVertical
    ? Math.max(safeZone.bottom + safeZone.top, Math.round(width * (1920 / 1080)))
    : Math.max(safeZone.bottom + safeZone.top, Math.round(width * (1080 / 1920)));
  const headerZone = getSocialSafeZoneGrid(
    width,
    estimatedCanvasHeight,
    safeZone
  ).topHeader;

  const fontSize = Math.max(13, Math.round(width * (isVertical ? 0.023 : 0.014)));
  const brandFontSize = Math.max(11, Math.round(width * (isVertical ? 0.0195 : 0.012)));
  const brandPillH = Math.round(brandFontSize * 1.9);
  const brandPadX = Math.round(brandFontSize * 0.78);
  const row1Y = headerZone.top + Math.round(brandFontSize * 0.15);

  let maxRowBottom = headerZone.top;

  ctx.save();
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";

  // Row 1 (Top-Left 9:16 Safe Zone): Optional local/configured Channel Logo + "LE JOUR EN CLAIR" broadcast badge
  let row1CursorX = headerZone.left;
  if (logoImg && logoImg.naturalWidth > 0 && logoImg.naturalHeight > 0) {
    const maxLogoW = headerZone.width * motionConfig.logoMaxWidthSafeAreaRatio;
    const rawLogoW = (logoImg.naturalWidth / logoImg.naturalHeight) * brandPillH;
    const logoW = Math.min(maxLogoW, rawLogoW);
    const logoH =
      rawLogoW > maxLogoW
        ? (logoImg.naturalHeight / logoImg.naturalWidth) * logoW
        : brandPillH;
    const logoY = row1Y + (brandPillH - logoH) / 2;

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = 8;
    ctx.drawImage(logoImg, row1CursorX, logoY, logoW, logoH);
    ctx.restore();

    row1CursorX += logoW + Math.round(brandFontSize * 0.6);
  }

  let row1RightOccupiedX = row1CursorX;
  const broadcastTitle = branding.broadcastLabel;
  if (broadcastTitle) {
    ctx.font = `900 ${brandFontSize}px ${styleTokens.subtitle.fontFamily}`;
    const accentW = Math.max(3, Math.round(brandFontSize * 0.28));
    const accentH = Math.round(brandPillH * 0.54);
    const accentGap = Math.round(brandFontSize * 0.52);
    const titleW = ctx.measureText(broadcastTitle).width;
    const maxRemainingW = Math.max(60, headerZone.right - row1CursorX);
    const badgeW = Math.min(maxRemainingW, brandPadX * 2 + accentW + accentGap + titleW);

    ctx.fillStyle = branding.badgeBg;
    ctx.beginPath();
    ctx.roundRect(row1CursorX, row1Y, badgeW, brandPillH, styleTokens.cards.smallRadius);
    ctx.fill();

    ctx.lineWidth = 1.25;
    ctx.strokeStyle = branding.badgeBorder;
    ctx.stroke();

    // Accent broadcast bar
    ctx.fillStyle = branding.badgeAccent;
    ctx.beginPath();
    ctx.roundRect(
      row1CursorX + brandPadX,
      row1Y + (brandPillH - accentH) / 2,
      accentW,
      accentH,
      isE24 ? 1 : accentW / 2
    );
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.rect(row1CursorX, row1Y, badgeW - brandPadX * 0.4, brandPillH);
    ctx.clip();
    ctx.fillStyle = branding.badgeText;
    ctx.fillText(
      broadcastTitle,
      row1CursorX + brandPadX + accentW + accentGap,
      row1Y + brandPillH / 2 + 0.5
    );
    ctx.restore();

    row1RightOccupiedX = row1CursorX + badgeW;
  }

  // Row 1 Right (inside Top Safe Header <= 960px): 5-story segmented broadcast progress indicator
  let storyLayout: StoryProgressIndicatorLayout | null = null;
  if (typeof totalStories === "number" && totalStories > 1) {
    storyLayout = computeStoryProgressIndicatorLayout({
      safeZone: headerZone,
      canvasWidth: width,
      isVertical,
      totalStories,
      activeStoryIndex:
        typeof activeStoryIndex === "number"
          ? activeStoryIndex
          : Math.max(0, (storyNumber ?? 1) - 1),
      storyProgress: activeStoryProgress ?? progress ?? 0,
      leftOccupiedRightX: row1RightOccupiedX,
      rowY: row1Y,
      rowHeight: brandPillH,
    });
    if (storyLayout) {
      drawStoryProgressIndicator(ctx, storyLayout, resolvedPreset);
    }
  }

  // Row 1 Center/Right Gap (y: 92..144 on 1080x1920): Tactical Editorial Impact Pill
  const rawImpactTag = segment?.directorCue?.impactTag?.trim();
  if (rawImpactTag) {
    const impactLabel = rawImpactTag.toUpperCase();
    const gapPx = Math.max(6, Math.round(brandFontSize * 0.45));
    const leftBound = row1RightOccupiedX + gapPx;
    const rightBound = Math.min(
      headerZone.right,
      storyLayout ? storyLayout.container.x - gapPx : headerZone.right,
      typeof brandLogoLeftX === "number" ? brandLogoLeftX - gapPx : headerZone.right
    );
    const availableGap = rightBound - leftBound;
    if (availableGap >= 78) {
      const impFontSize = Math.max(10, Math.round(brandFontSize * 0.84));
      const impPadX = Math.max(7, Math.round(impFontSize * 0.65));
      const impBarW = Math.max(3, Math.round(impFontSize * 0.24));
      const impBarGap = Math.max(5, Math.round(impFontSize * 0.45));
      ctx.font = `900 ${impFontSize}px ${styleTokens.subtitle.fontFamily}`;
      const labelW = ctx.measureText(impactLabel).width;
      const impW = Math.min(availableGap, impPadX * 2 + impBarW + impBarGap + labelW);
      const impX =
        storyLayout || typeof brandLogoLeftX === "number"
          ? Math.max(leftBound, Math.round((leftBound + rightBound - impW) / 2))
          : Math.max(leftBound, rightBound - impW);
      const isAlertTag = /(?:MILITAIRE|MILITARY|ESCALAD|عسكري|CHOC|SHOCK|صدمة|CRISE)/i.test(impactLabel);
      const accentHex = isAlertTag ? styleTokens.theme.accent.alertRed : styleTokens.theme.accent.highlightYellow;

      ctx.fillStyle = "rgba(11, 15, 25, 0.92)";
      ctx.beginPath();
      ctx.roundRect(impX, row1Y, impW, brandPillH, styleTokens.cards.smallRadius);
      ctx.fill();

      ctx.lineWidth = 1.25;
      ctx.strokeStyle = isAlertTag ? "rgba(237, 28, 36, 0.68)" : "rgba(250, 204, 21, 0.62)";
      ctx.stroke();

      const barH = Math.round(brandPillH * 0.52);
      ctx.fillStyle = accentHex;
      ctx.beginPath();
      ctx.roundRect(impX + impPadX, row1Y + (brandPillH - barH) / 2, impBarW, barH, 1.5);
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.rect(impX, row1Y, impW - impPadX * 0.45, brandPillH);
      ctx.clip();
      ctx.fillStyle = "#FDFAF3";
      ctx.fillText(
        impactLabel,
        impX + impPadX + impBarW + impBarGap,
        row1Y + brandPillH / 2 + 0.5
      );
      ctx.restore();
    }
  }

  maxRowBottom = row1Y + brandPillH;

  if (!catInfo && !hasStoryNum && !cleanDate) {
    ctx.restore();
    return Math.max(0, Math.min(headerZone.bottom, maxRowBottom) - safeZone.top + Math.round(fontSize * 0.25));
  }

  const tv = styleTokens.theme.tvChrome;
  const pillH = Math.round(fontSize * 1.85);
  const pillRadius = isE24 ? tv.radius : pillH / 2;
  const padX = Math.round(fontSize * 0.85);
  const baseY = maxRowBottom + Math.round(fontSize * 0.28);
  let cursorX = headerZone.left;
  maxRowBottom = baseY;

  if (catInfo || hasStoryNum) {
    const numPart = hasStoryNum ? String(storyNumber).padStart(2, "0") : "";
    const textPart =
      numPart && catInfo
        ? `${numPart} • ${catInfo.label}`
        : numPart
        ? `SUJET ${numPart}`
        : catInfo!.label;

    ctx.font = `800 ${fontSize}px ${styleTokens.subtitle.fontFamily}`;
    const dotSize = Math.round(fontSize * 0.45);
    const dotGap = Math.round(fontSize * 0.55);
    const textW = ctx.measureText(textPart).width;
    const pillW = Math.min(headerZone.width * 0.82, padX * 2 + dotSize + dotGap + textW);

    ctx.fillStyle = tv.pillBg;
    ctx.beginPath();
    ctx.roundRect(cursorX, baseY, pillW, pillH, pillRadius);
    ctx.fill();

    ctx.lineWidth = 1.5;
    ctx.strokeStyle = tv.pillBorder;
    ctx.stroke();

    // Accent indicator dot/square
    ctx.fillStyle = catInfo?.accent || tv.storyNumberBg;
    ctx.beginPath();
    if (isE24) {
      ctx.roundRect(cursorX + padX, baseY + (pillH - dotSize) / 2, dotSize, dotSize, 2);
    } else {
      ctx.arc(cursorX + padX + dotSize / 2, baseY + pillH / 2, dotSize / 2, 0, Math.PI * 2);
    }
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.rect(cursorX, baseY, pillW - padX * 0.5, pillH);
    ctx.clip();
    ctx.fillStyle = tv.pillText;
    ctx.fillText(textPart, cursorX + padX + dotSize + dotGap, baseY + pillH / 2 + 0.5);
    ctx.restore();

    cursorX += pillW + Math.round(fontSize * 0.55);
    maxRowBottom = Math.max(maxRowBottom, baseY + pillH);
  }

  if (cleanDate) {
    const dateFontSize = Math.max(11, Math.round(fontSize * 0.8));
    const datePadX = Math.round(dateFontSize * 0.72);
    const datePillH = Math.round(dateFontSize * 1.8);
    const dateRadius = isE24 ? tv.radius : datePillH / 2;
    ctx.font = `600 ${dateFontSize}px ${styleTokens.subtitle.fontFamily}`;
    const dateW = Math.min(headerZone.width * 0.65, ctx.measureText(cleanDate).width + datePadX * 2);

    const fitsSameRow = cursorX + dateW <= headerZone.right;
    const dateX = fitsSameRow ? cursorX : headerZone.left;
    const dateY = fitsSameRow
      ? baseY + (pillH - datePillH) / 2
      : Math.min(headerZone.bottom - datePillH, maxRowBottom + Math.round(fontSize * 0.24));

    ctx.fillStyle = tv.sourceDateBg;
    ctx.beginPath();
    ctx.roundRect(dateX, dateY, dateW, datePillH, dateRadius);
    ctx.fill();

    ctx.lineWidth = 1;
    ctx.strokeStyle = isE24 ? tv.pillBorder : "rgba(148, 163, 184, 0.32)";
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.rect(dateX, dateY, dateW - datePadX * 0.4, datePillH);
    ctx.clip();
    ctx.fillStyle = tv.sourceDateText;
    ctx.fillText(cleanDate, dateX + datePadX, dateY + datePillH / 2 + 0.5);
    ctx.restore();

    maxRowBottom = Math.max(maxRowBottom, dateY + datePillH);
  }

  ctx.restore();
  return Math.max(
    0,
    Math.min(headerZone.bottom, maxRowBottom) - safeZone.top + Math.round(fontSize * 0.25)
  );
}

/**
 * Mandatory editorial disclosure pill rendered inside the 9:16 top-safe header
 * whenever a scene uses AI-assisted visual reconstruction.
 */
export function drawProvenanceDisclosureBadge(
  ctx: CanvasRenderingContext2D,
  provenance: SceneProvenance,
  safeZone: SafeZoneRect,
  canvasWidth: number,
  sourceLabel?: string,
  topOffsetPx = 0,
  stylePreset?: EditorialStylePresetId
): void {
  const styleTokens = getEditorialStyleTokens(stylePreset);
  const resolvedPreset = resolveEditorialStylePresetId(stylePreset);
  const disclosure = styleTokens.theme.disclosureBadge;
  const isAi = provenance === "AI_RECONSTRUCTION";
  const label = isAi ? disclosure.text : sourceLabel?.trim();

  if (!label) return;

  const isVertical = canvasWidth <= 1200;
  const maxSocialRight = isVertical
    ? Math.min(safeZone.right, Math.round(canvasWidth * (960 / 1080)))
    : safeZone.right;
  const effectiveWidth = Math.max(80, maxSocialRight - safeZone.left);
  const maxHeaderBottom = isVertical
    ? Math.min(safeZone.bottom, Math.round((canvasWidth * 1920) / 1080 * (280 / 1920)))
    : safeZone.bottom;

  const fontSize = Math.max(12, Math.round(canvasWidth * (isVertical ? 0.02 : 0.014)));
  const padX = fontSize * 0.8;
  const padY = fontSize * 0.4;

  ctx.save();
  ctx.font = `700 ${fontSize}px ${styleTokens.subtitle.fontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  const displayLabel = isAi ? `ⓘ ${label}` : label;
  const textWidth = ctx.measureText(displayLabel).width;
  const badgeW = Math.min(effectiveWidth * 0.86, textWidth + padX * 2);
  const badgeH = fontSize + padY * 2;
  const badgeX = safeZone.left;
  const badgeY = Math.min(
    Math.max(safeZone.top, maxHeaderBottom - badgeH),
    safeZone.top + Math.max(Math.round(fontSize * 0.35), topOffsetPx)
  );
  const radius = resolvedPreset === "e24-modern" ? styleTokens.cards.badgeRadius : badgeH / 2;

  ctx.fillStyle = isAi ? disclosure.background : styleTokens.theme.tvChrome.sourceDateBg;
  ctx.beginPath();
  ctx.roundRect(badgeX, badgeY, badgeW, badgeH, radius);
  ctx.fill();

  ctx.lineWidth = 1.5;
  ctx.strokeStyle = isAi
    ? disclosure.border
    : styleTokens.theme.tvChrome.pillBorder;
  ctx.stroke();

  ctx.beginPath();
  ctx.rect(badgeX, badgeY, badgeW - padX * 0.5, badgeH);
  ctx.clip();

  ctx.fillStyle = isAi ? disclosure.foreground : styleTokens.theme.text.secondary;
  ctx.fillText(displayLabel, badgeX + padX, badgeY + badgeH / 2);
  ctx.restore();
}

/**
 * Renders the 3-second "Decisive Stat" Tactical HUD Flashcard inside its designated
 * non-overlapping bounding rect, purely driven by `motion.alpha` and `motion.slideOffsetY`.
 */
export function drawKeyStatFlashcard(
  ctx: CanvasRenderingContext2D,
  params: {
    card: DirectorKeyStatCard;
    rect: KeyStatFlashcardRect;
    motion: KeyStatFlashcardMotion;
    stylePreset?: EditorialStylePresetId;
    impactTag?: string;
    isDramatic?: boolean;
  }
): boolean {
  const { card, rect, motion, stylePreset, impactTag, isDramatic } = params;
  if (!card?.value || !card?.label || !motion.visible || motion.alpha <= 0) {
    return false;
  }

  const styleTokens = getEditorialStyleTokens(stylePreset);
  const isCrimson =
    Boolean(isDramatic) ||
    /(?:MILITAIRE|MILITARY|ESCALAD|عسكري|CHOC|SHOCK|صدمة)/i.test(impactTag || "");
  const accentHex = isCrimson
    ? styleTokens.theme.accent.alertRed
    : styleTokens.theme.accent.highlightYellow;
  const borderColor = isCrimson
    ? "rgba(237, 28, 36, 0.58)"
    : "rgba(250, 204, 21, 0.54)";

  const x = rect.x;
  const y = rect.y + motion.slideOffsetY;
  const w = rect.width;
  const h = rect.height;
  const radius = Math.max(8, Math.round(h * 0.08));
  const barW = Math.max(5, Math.round(w * 0.018));
  const padX = Math.max(14, Math.round(w * 0.048));
  const innerX = x + barW + padX;
  const innerMaxW = Math.max(40, x + w - innerX - Math.round(padX * 0.7));

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, ctx.globalAlpha * motion.alpha));
  if (typeof motion.scale === "number" && Number.isFinite(motion.scale) && Math.abs(motion.scale - 1) > 0.001) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    ctx.translate(cx, cy);
    ctx.scale(motion.scale, motion.scale);
    ctx.translate(-cx, -cy);
  }

  // Tactical HUD backdrop
  ctx.fillStyle = "rgba(11, 15, 25, 0.92)";
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fill();

  ctx.lineWidth = 1.5;
  ctx.strokeStyle = borderColor;
  ctx.stroke();

  // Left gold/crimson vertical HUD accent bar
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.clip();
  ctx.fillStyle = accentHex;
  ctx.fillRect(x, y, barW, h);
  ctx.restore();

  // Micro header + optional source badge
  const microSize = Math.max(10, Math.round(h * 0.082));
  ctx.font = `800 ${microSize}px ${styleTokens.subtitle.fontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = accentHex;
  const headerTag = card.source?.trim()
    ? `CHIFFRE CLÉ • ${card.source.trim().toUpperCase()}`
    : "CHIFFRE DÉCISIF";
  ctx.fillText(headerTag, innerX, y + Math.round(h * 0.19), innerMaxW);

  // Bold primary metric value
  const valSize = Math.max(18, Math.round(h * 0.275));
  ctx.font = `900 ${valSize}px ${styleTokens.subtitle.fontFamily}`;
  ctx.fillStyle = "#FDFAF3";
  ctx.fillText(card.value.trim(), innerX, y + Math.round(h * 0.48), innerMaxW);

  // Concise wrapped contextual label (up to 2 crisp lines)
  const labelSize = Math.max(11, Math.round(h * 0.105));
  ctx.font = `600 ${labelSize}px ${styleTokens.subtitle.fontFamily}`;
  ctx.fillStyle = "#CBD5E1";
  const labelLines = wrapCanvasLines(ctx, card.label.trim(), innerMaxW).slice(0, 2);
  const lineH = Math.round(labelSize * 1.24);
  const labelStartY = y + Math.round(h * 0.72);
  labelLines.forEach((line, idx) => {
    ctx.fillText(line, innerX, labelStartY + idx * lineH, innerMaxW);
  });

  ctx.restore();
  return true;
}

/**
 * Full-frame kinetic typography stage ("kinetic-type" template) constrained to
 * the primary 9:16 social safe-zone stage, including the Dynamic World-Roundup
 * Opener Card for multi-story editions.
 */
export function drawKineticHeadlineStage(
  ctx: CanvasRenderingContext2D,
  spec: KineticTypeSceneSpec,
  context: SceneRenderContext
): void {
  const { width, height, safeZone, progress, isDramatic, cache, segmentId, stylePreset, cleanCaption } = context;
  const styleTokens = getEditorialStyleTokens(stylePreset);
  const theme = styleTokens.theme;
  const socialGrid = getSocialSafeZoneGrid(width, height, safeZone);
  const stage = socialGrid.primaryStage;

  const stops = isDramatic ? theme.backdrop.dramaticStops : theme.backdrop.neutralStops;
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, stops[0]);
  bg.addColorStop(0.5, stops[1]);
  bg.addColorStop(1, stops[2]);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const align = spec.alignment ?? "center";
  const conciseKicker = clampConciseKickerWords(spec.kicker, 6);
  const cleanHeadline = (spec.headline || "").trim();
  const suppressHeadline =
    !cleanHeadline || isDuplicateOrPrefixOverlay(cleanHeadline, cleanCaption);

  const baseFontSize = Math.round(
    stage.width * (context.isVertical ? 0.088 : 0.056)
  );
  const kickerSize = Math.max(20, Math.round(baseFontSize * 0.34));

  const roundup = spec.worldRoundup;
  const candidateTickers = (
    roundup?.headlines ??
    context.worldRoundupHeadlines ??
    []
  )
    .map((h) => (h || "").replace(/\s+/g, " ").trim())
    .filter(
      (h) =>
        h.length > 0 &&
        !isDuplicateOrPrefixOverlay(h, cleanCaption) &&
        !isOverlayOverlappingSpoken(h, cleanCaption)
    )
    .slice(0, 3);
  const isWorldRoundupOpener =
    Boolean(roundup) ||
    ((context.worldRoundupHeadlines?.length ?? 0) >= 2 &&
      /24 heures|g[ée]opolitique|monde/i.test(spec.kicker || ""));

  ctx.save();

  if (suppressHeadline && isWorldRoundupOpener) {
    const heroMotion = sampleAnimePreset("broadcast-slide-up", clamp01(progress / 0.25), 1);
    const entryEase = heroMotion.opacity;
    const badgeLabel = (roundup?.badge || "GÉOPOLITIQUE").toUpperCase();
    const accentNumber = (roundup?.accentNumber || "24").trim();
    const accentLabel = (roundup?.accentLabel || "HEURES").toUpperCase();
    const dateStamp = (
      roundup?.dateStamp ||
      context.worldRoundupDate ||
      context.sourceDate ||
      ""
    ).trim();

    const cardPadX = Math.round(stage.width * 0.045);
    const cardW = stage.width;
    const cardX = stage.left;
    const centerX = cardX + cardW / 2;

    // 1. Top broadcast badge pill ("GÉOPOLITIQUE")
    const badgeFontSize = Math.max(16, Math.round(stage.width * 0.028));
    ctx.font = `900 ${badgeFontSize}px ${styleTokens.subtitle.fontFamily}`;
    const badgePadX = Math.round(badgeFontSize * 0.9);
    const badgeH = Math.round(badgeFontSize * 2.0);
    const badgeW = Math.min(cardW * 0.82, ctx.measureText(badgeLabel).width + badgePadX * 2);
    const badgeX = centerX - badgeW / 2;
    const contentTopY = stage.top + Math.round(stage.height * (context.isVertical ? 0.08 : 0.05));
    const badgeY = contentTopY + heroMotion.translateY * 0.55;

    ctx.globalAlpha = entryEase;
    ctx.fillStyle = theme.accent.primary;
    ctx.beginPath();
    ctx.roundRect(badgeX, badgeY, badgeW, badgeH, styleTokens.cards.badgeRadius);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.stroke();

    ctx.fillStyle = "#FFFFFF";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeLabel, centerX, badgeY + badgeH / 2 + 0.5, badgeW - badgePadX);

    // 2. Hero Lockup: Bold red "24" + white "HEURES"
    const heroNumSize = Math.round(stage.width * (context.isVertical ? 0.165 : 0.095));
    const heroWordSize = Math.round(heroNumSize * 0.52);
    const heroCenterY =
      badgeY + badgeH + Math.round(heroNumSize * (context.isVertical ? 0.72 : 0.65));

    ctx.save();
    const scalePop = 0.92 + 0.08 * entryEase;
    ctx.translate(centerX, heroCenterY);
    ctx.scale(scalePop, scalePop);

    ctx.font = `900 ${heroNumSize}px ${styleTokens.subtitle.fontFamily}`;
    const numW = ctx.measureText(accentNumber).width;
    ctx.font = `900 ${heroWordSize}px ${styleTokens.subtitle.fontFamily}`;
    const wordW = ctx.measureText(accentLabel).width;
    const lockupGap = Math.round(heroWordSize * 0.34);
    const totalLockupW = numW + lockupGap + wordW;
    const lockupStartX = -totalLockupW / 2;

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `900 ${heroNumSize}px ${styleTokens.subtitle.fontFamily}`;
    ctx.fillStyle = theme.accent.alertRed || "#FF2944";
    ctx.fillText(accentNumber, lockupStartX, 0);

    ctx.font = `900 ${heroWordSize}px ${styleTokens.subtitle.fontFamily}`;
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText(accentLabel, lockupStartX + numW + lockupGap, heroNumSize * 0.06);

    // Crisp underline sweep under "24 HEURES"
    const underlineW = Math.min(cardW * 0.76, totalLockupW) * entryEase;
    ctx.fillStyle = theme.accent.alertRed || "#FF2944";
    ctx.fillRect(-underlineW / 2, heroNumSize * 0.5, underlineW, 4);
    ctx.restore();

    let tickerStartY = heroCenterY + heroNumSize * 0.74;

    // 3. Date stamp pill
    if (dateStamp) {
      const dateSize = Math.max(15, Math.round(stage.width * 0.024));
      ctx.font = `700 ${dateSize}px ${styleTokens.subtitle.fontFamily}`;
      const dPadX = Math.round(dateSize * 0.85);
      const dH = Math.round(dateSize * 1.9);
      const dW = Math.min(cardW * 0.7, ctx.measureText(dateStamp).width + dPadX * 2);
      const dX = centerX - dW / 2;
      const dY = tickerStartY;

      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.beginPath();
      ctx.roundRect(dX, dY, dW, dH, styleTokens.cards.smallRadius);
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
      ctx.stroke();

      ctx.fillStyle = "#E2E8F0";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(dateStamp, centerX, dY + dH / 2 + 0.5, dW - dPadX);

      tickerStartY = dY + dH + Math.round(stage.height * 0.032);
    }

    // 4. Staggered top 3 story headline tickers (strictly constrained inside primaryStage)
    const remainingH = Math.max(80, stage.bottom - tickerStartY - 12);
    const tickerGap = Math.max(10, Math.round(stage.height * 0.016));
    const maxTickerCount = candidateTickers.length;
    if (maxTickerCount > 0) {
      const tickerH = Math.min(
        context.isVertical ? 148 : 88,
        Math.max(54, Math.floor((remainingH - tickerGap * (maxTickerCount - 1)) / maxTickerCount))
      );
      const tickerFontSize = Math.max(15, Math.min(26, Math.round(tickerH * 0.23)));
      const numBadgeSize = Math.max(30, Math.round(tickerH * 0.44));

      candidateTickers.forEach((headlineText, idx) => {
        const appearStart = 0.14 + idx * 0.18;
        const tickerProgress = clamp01((progress - appearStart) / 0.24);
        if (tickerProgress <= 0.01) return;
        const tickerMotion = sampleAnimePreset("lower-third-wipe", tickerProgress, 1);
        const tickerEase = tickerMotion.opacity;
        if (tickerEase <= 0.01) return;

        const boxY = tickerStartY + idx * (tickerH + tickerGap);
        if (boxY + tickerH > stage.bottom) return;

        const slideOffsetX = Math.max(0, -tickerMotion.translateX * 0.78);
        const boxX = cardX + cardPadX + slideOffsetX;
        const boxW = cardW - cardPadX * 2 - slideOffsetX;
        if (boxW < 120) return;

        ctx.save();
        ctx.globalAlpha = tickerEase;
        ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
        ctx.beginPath();
        ctx.roundRect(boxX, boxY, boxW, tickerH, styleTokens.cards.smallRadius);
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
        ctx.stroke();

        // Story number badge (01, 02, 03)
        const numBoxX = boxX + Math.round(tickerH * 0.2);
        const numBoxY = boxY + (tickerH - numBadgeSize) / 2;
        ctx.fillStyle = idx === 0 ? theme.accent.alertRed : theme.accent.primary;
        ctx.beginPath();
        ctx.roundRect(numBoxX, numBoxY, numBadgeSize, numBadgeSize, 6);
        ctx.fill();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = `900 ${Math.round(numBadgeSize * 0.46)}px ${styleTokens.subtitle.fontFamily}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(
          String(idx + 1).padStart(2, "0"),
          numBoxX + numBadgeSize / 2,
          numBoxY + numBadgeSize / 2 + 0.5
        );

        // Headline text clamped to 2 lines
        const textLeftX = numBoxX + numBadgeSize + Math.round(tickerH * 0.2);
        const textMaxW = Math.max(80, boxX + boxW - textLeftX - Math.round(tickerH * 0.2));
        ctx.font = `700 ${tickerFontSize}px ${styleTokens.subtitle.fontFamily}`;
        const lines = wrapCanvasLines(ctx, headlineText, textMaxW).slice(0, 2);
        const lineH = tickerFontSize * 1.24;
        const textStartY =
          boxY + (tickerH - lines.length * lineH) / 2 + lineH / 2;

        ctx.fillStyle = "#F8FAFC";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        lines.forEach((ln, lIdx) => {
          ctx.fillText(ln, textLeftX, textStartY + lIdx * lineH, textMaxW);
        });
        ctx.restore();
      });
    }

    ctx.restore();
    return;
  }

  if (suppressHeadline) {
    if (conciseKicker) {
      const kickerMotion = sampleAnimePreset("broadcast-slide-up", progress, 0.45);
      const kickerLabel = conciseKicker.toUpperCase();
      ctx.font = `800 ${kickerSize}px ${styleTokens.subtitle.fontFamily}`;
      const padX = Math.round(kickerSize * 0.72);
      const padY = Math.round(kickerSize * 0.38);
      const textW = Math.min(stage.width * 0.9, ctx.measureText(kickerLabel).width);
      const pillW = Math.min(stage.width, textW + padX * 2);
      const pillH = kickerSize + padY * 2;
      const pillX =
        align === "left"
          ? stage.left
          : stage.left + (stage.width - pillW) / 2;
      const pillY = Math.max(
        stage.top,
        Math.min(
          stage.bottom - pillH,
          stage.top + stage.height * 0.36 - pillH / 2 + kickerMotion.translateY * 0.45
        )
      );

      ctx.globalAlpha = Math.max(0.15, kickerMotion.opacity);
      ctx.fillStyle = theme.tvChrome.pillBg || "rgba(15, 23, 42, 0.84)";
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, Math.round(pillH * 0.28));
      ctx.fill();

      ctx.strokeStyle = spec.accentColor || theme.accent.brightBlue;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = theme.text.primary;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(kickerLabel, pillX + pillW / 2, pillY + pillH / 2, stage.width * 0.88);
    }
    ctx.restore();
    return;
  }

  // Fit headline inside primaryStage so it never collides with top header or bottom subtitles
  const maxHeadlineHeight = stage.height * 0.72;
  let fontSize = baseFontSize;
  let cachedLines: string[] = [];

  for (const scale of [1, 0.88, 0.78, 0.68]) {
    fontSize = Math.round(baseFontSize * scale);
    ctx.font = `900 ${fontSize}px ${styleTokens.subtitle.fontFamily}`;
    cachedLines = cache.get(
      segmentId,
      `kinetic-type:${stylePreset}:${cleanHeadline}:${width}x${height}:s${scale}`,
      () => wrapCanvasLines(ctx, cleanHeadline, stage.width * 0.94)
    );
    if (cachedLines.length * (fontSize * 1.18) <= maxHeadlineHeight) {
      break;
    }
  }

  const highlightSet = new Set(
    (spec.highlightWords || []).map((w) => w.toLowerCase().trim())
  );

  const lineHeight = fontSize * 1.18;
  const blockHeight = cachedLines.length * lineHeight;
  const startY = Math.max(
    stage.top + (conciseKicker ? kickerSize * 1.8 : 12),
    stage.top + (stage.height - blockHeight) * 0.45
  );

  if (conciseKicker) {
    ctx.font = `800 ${kickerSize}px ${styleTokens.subtitle.fontFamily}`;
    ctx.fillStyle = spec.accentColor || theme.accent.brightBlue;
    ctx.textAlign = align === "left" ? "left" : "center";
    ctx.textBaseline = "bottom";
    const kx = align === "left" ? stage.left : stage.left + stage.width / 2;
    ctx.fillText(
      conciseKicker.toUpperCase(),
      kx,
      Math.max(stage.top + kickerSize, startY - kickerSize * 0.45)
    );
  }

  ctx.font = `900 ${fontSize}px ${styleTokens.subtitle.fontFamily}`;
  ctx.textBaseline = "middle";

  cachedLines.forEach((line, idx) => {
    const appearStart = (idx / Math.max(1, cachedLines.length)) * 0.45;
    const localProgress = Math.max(0, Math.min(1, (progress - appearStart) / 0.35));
    const lineMotion = sampleAnimePreset("headline-reveal", localProgress, 1);
    const eased = lineMotion.opacity;

    const lineY = Math.min(
      stage.bottom - lineHeight * 0.45,
      startY + idx * lineHeight + lineHeight / 2 + lineMotion.translateY * 1.33
    );
    const tokens = line.split(/\s+/u).filter(Boolean);
    const totalLineW = ctx.measureText(line).width;
    let cursorX =
      align === "left"
        ? stage.left
        : stage.left + (stage.width - totalLineW) / 2;
    const spaceW = ctx.measureText(" ").width;

    ctx.globalAlpha = eased;
    tokens.forEach((token, tIdx) => {
      const normalized = token.toLowerCase().replace(/[.,!?;:«»"()]/g, "");
      const isHighlighted = highlightSet.has(normalized);
      const tokenW = ctx.measureText(token).width;

      ctx.fillStyle = isHighlighted
        ? spec.accentColor || theme.accent.highlightYellow
        : theme.text.primary;
      ctx.textAlign = "left";
      ctx.fillText(token, cursorX, lineY);
      cursorX += tokenW + (tIdx < tokens.length - 1 ? spaceW : 0);
    });
  });

  ctx.restore();
}

// ============================================================================
// SHARED 10-FRAME (0.33s) BROADCAST SCENE & STORY TRANSITIONS
// ============================================================================

export interface SegmentTransitionInput {
  storyNumber?: number;
  manuscriptIndex?: number;
  category?: string;
  globalStart: number;
  globalEnd: number;
}

export interface SegmentTransitionState {
  active: boolean;
  progress: number;
  kind: "cut" | "story-wipe";
  fromStoryNumber?: number;
  toStoryNumber?: number;
  toCategory?: string;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function easeOutBack(t: number): number {
  const c = clamp01(t);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

/**
 * Computes whether the current playback timestamp falls within the 10-frame
 * (0.33s) entry transition of `allSegments[segIdx]`, distinguishing between
 * same-story cuts ("cut") and multi-story transitions ("story-wipe").
 */
export function computeSegmentTransitionState(
  allSegments: SegmentTransitionInput[],
  segIdx: number,
  currentTime: number,
  transitionDurationSeconds: number = motionConfig.transitionDurationSeconds
): SegmentTransitionState {
  if (segIdx <= 0 || segIdx >= allSegments.length) {
    return { active: false, progress: 1, kind: "cut" };
  }

  const seg = allSegments[segIdx];
  const prev = allSegments[segIdx - 1];
  const duration = Math.max(0, transitionDurationSeconds);
  const segTime = currentTime - seg.globalStart;

  if (duration <= 0 || segTime < 0 || segTime >= duration) {
    return { active: false, progress: 1, kind: "cut" };
  }

  const hasExplicitStoryChange =
    typeof prev.storyNumber === "number" &&
    typeof seg.storyNumber === "number" &&
    prev.storyNumber !== seg.storyNumber;
  const hasManuscriptChange =
    typeof prev.manuscriptIndex === "number" &&
    typeof seg.manuscriptIndex === "number" &&
    prev.manuscriptIndex !== seg.manuscriptIndex;
  const isStoryChange = hasExplicitStoryChange || hasManuscriptChange;

  return {
    active: true,
    progress: clamp01(segTime / duration),
    kind: isStoryChange ? "story-wipe" : "cut",
    fromStoryNumber:
      typeof prev.storyNumber === "number"
        ? prev.storyNumber
        : typeof prev.manuscriptIndex === "number"
        ? prev.manuscriptIndex + 1
        : undefined,
    toStoryNumber:
      typeof seg.storyNumber === "number"
        ? seg.storyNumber
        : typeof seg.manuscriptIndex === "number"
        ? seg.manuscriptIndex + 1
        : undefined,
    toCategory: seg.category,
  };
}

/**
 * Composites a smooth 10-frame (0.33s) crossfade + subtle horizontal slide
 * between `outgoingCanvas` and the incoming frame already drawn on `ctx`.
 */
export function drawSameStoryCutComposite(
  ctx: CanvasRenderingContext2D,
  outgoingCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  progress: number
): void {
  const eased = easeOutCubic(progress);
  const outgoingAlpha = Math.max(0, 1 - eased);
  if (outgoingAlpha <= 0.005) return;

  const slideShift = Math.round(eased * width * 0.035);
  ctx.save();
  ctx.globalAlpha = outgoingAlpha;
  ctx.drawImage(outgoingCanvas, -slideShift, 0, width, height);
  ctx.restore();
}

export interface StoryWipeTransitionOptions {
  width: number;
  height: number;
  safeZone: SafeZoneRect;
  progress: number;
  fromStoryNumber?: number;
  toStoryNumber?: number;
  toCategory?: string;
  outgoingCanvas?: HTMLCanvasElement | null;
  stylePreset?: EditorialStylePresetId;
}

/**
 * Renders the 10-frame (0.33s / 0.28s) branded directional wipe + rolling story number
 * bump (`01` -> `05`) when transitioning to a new story.
 */
export function drawStoryWipeTransition(
  ctx: CanvasRenderingContext2D,
  options: StoryWipeTransitionOptions
): void {
  const {
    width,
    height,
    safeZone,
    progress,
    fromStoryNumber,
    toStoryNumber,
    toCategory,
    outgoingCanvas,
    stylePreset,
  } = options;

  const resolvedPreset = resolveEditorialStylePresetId(stylePreset);
  const styleTokens = getEditorialStyleTokens(resolvedPreset);
  const wipeTokens = styleTokens.wipe;
  const isE24 = resolvedPreset === "e24-modern";
  const p = clamp01(progress);
  const skew = Math.round(width * wipeTokens.skewRatio);
  const catInfo = formatBroadcastCategoryLabel(toCategory, resolvedPreset);
  const accentColor = catInfo?.accent || styleTokens.theme.accent.alertRed;

  // Phase 1 [0..0.46]: Directional wipe sweeps left -> right over outgoing frame
  // Phase 2 [0.46..1.0]: Trailing edge sweeps off right, revealing incoming story
  let curtainLeft = 0;
  let curtainRight = 0;

  if (p < 0.46) {
    const enterT = easeOutCubic(p / 0.46);
    curtainLeft = -skew;
    curtainRight = enterT * (width + skew * 2);

    if (outgoingCanvas && enterT < 0.98) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(curtainRight, 0);
      ctx.lineTo(width + skew, 0);
      ctx.lineTo(width + skew, height);
      ctx.lineTo(curtainRight - skew, height);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(outgoingCanvas, 0, 0, width, height);
      ctx.restore();
    }
  } else {
    const exitT = easeInOutCubic((p - 0.46) / 0.54);
    curtainLeft = -skew + exitT * (width + skew * 2);
    curtainRight = width + skew * 2;
  }

  // Branded wipe ribbon (flat E24 two-tone split or skewed broadcast ribbon)
  if (curtainRight > curtainLeft) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(curtainLeft, 0);
    ctx.lineTo(curtainRight, 0);
    ctx.lineTo(curtainRight - skew, height);
    ctx.lineTo(curtainLeft - skew, height);
    ctx.closePath();

    if (isE24) {
      ctx.clip();
      const midX = curtainLeft + (curtainRight - curtainLeft) * 0.46;
      ctx.fillStyle = wipeTokens.primaryStops[0];
      ctx.fillRect(curtainLeft, 0, Math.max(0, midX - curtainLeft), height);

      const indigoGrad = ctx.createLinearGradient(midX, 0, curtainRight, height);
      indigoGrad.addColorStop(0, wipeTokens.primaryStops[1]);
      indigoGrad.addColorStop(1, wipeTokens.primaryStops[2]);
      ctx.fillStyle = indigoGrad;
      ctx.fillRect(midX, 0, Math.max(0, curtainRight - midX), height);

      const stripeW = Math.max(6, Math.round(width * 0.01));
      if (wipeTokens.trailingAccent) {
        ctx.fillStyle = wipeTokens.trailingAccent;
        ctx.fillRect(curtainRight - stripeW, 0, stripeW, height);
      }
      ctx.fillStyle = wipeTokens.leadingAccent;
      ctx.fillRect(curtainLeft, 0, stripeW, height);
    } else {
      const grad = ctx.createLinearGradient(curtainLeft, 0, curtainRight, height);
      grad.addColorStop(0, wipeTokens.primaryStops[0]);
      grad.addColorStop(0.55, wipeTokens.primaryStops[1]);
      grad.addColorStop(1, wipeTokens.primaryStops[2]);
      ctx.fillStyle = grad;
      ctx.fill();

      // Trailing edge stripe
      const stripeW = Math.max(10, Math.round(width * 0.018));
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.moveTo(curtainRight - stripeW, 0);
      ctx.lineTo(curtainRight, 0);
      ctx.lineTo(curtainRight - skew, height);
      ctx.lineTo(curtainRight - skew - stripeW, height);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = wipeTokens.leadingAccent;
      ctx.beginPath();
      ctx.moveTo(curtainLeft, 0);
      ctx.lineTo(curtainLeft + stripeW, 0);
      ctx.lineTo(curtainLeft + stripeW - skew, height);
      ctx.lineTo(curtainLeft - skew, height);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // Story Number Bump Card (e.g. 01 -> 02 ... 05)
  if (typeof toStoryNumber === "number" && toStoryNumber > 0) {
    let badgeAlpha = 1;
    if (p < 0.14) {
      badgeAlpha = clamp01(p / 0.14);
    } else if (p > 0.72) {
      badgeAlpha = clamp01((1 - p) / 0.28);
    }

    if (badgeAlpha > 0.02) {
      const isVertical = height >= width;
      const centerX = safeZone.left + safeZone.width / 2;
      const centerY = safeZone.top + safeZone.height * 0.44;
      const numSize = Math.round(isVertical ? width * 0.17 : width * 0.11);
      const cardW = Math.min(safeZone.width * 0.72, numSize * 2.9);
      const cardH = Math.round(numSize * 1.95);
      const bumpT = clamp01((p - 0.16) / 0.56);
      const popScale = 1 + Math.sin(bumpT * Math.PI) * (isE24 ? 0.08 : 0.14);
      const rollEase = easeOutBack(bumpT);
      const shieldRadius = wipeTokens.shieldRadius;

      ctx.save();
      ctx.globalAlpha = badgeAlpha;
      ctx.translate(centerX, centerY);
      ctx.scale(popScale, popScale);

      // Broadcast shield container
      ctx.shadowColor = styleTokens.cards.shadowColor;
      ctx.shadowBlur = styleTokens.cards.shadowBlur;
      ctx.fillStyle = wipeTokens.shieldBg;
      ctx.beginPath();
      ctx.roundRect(-cardW / 2, -cardH / 2, cardW, cardH, shieldRadius);
      ctx.fill();

      ctx.lineWidth = 3;
      ctx.strokeStyle = isE24 ? "#FDFAF3" : accentColor;
      ctx.stroke();

      // Clip interior for vertical number roll
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(-cardW / 2, -cardH / 2, cardW, cardH, shieldRadius);
      ctx.clip();

      const nextStr = String(toStoryNumber).padStart(2, "0");
      const prevStr =
        typeof fromStoryNumber === "number" && fromStoryNumber > 0
          ? String(fromStoryNumber).padStart(2, "0")
          : null;

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `900 ${numSize}px ${styleTokens.subtitle.fontFamily}`;

      const numCenterY = catInfo ? -numSize * 0.14 : 0;
      const travelY = numSize * 1.15;

      if (prevStr && prevStr !== nextStr && bumpT < 0.7) {
        ctx.save();
        ctx.globalAlpha = badgeAlpha * clamp01(1 - bumpT * 1.6);
        ctx.fillStyle = isE24 ? "#C5B9FF" : "#94a3b8";
        ctx.fillText(prevStr, 0, numCenterY - rollEase * travelY);
        ctx.restore();
      }

      ctx.fillStyle = isE24 ? "#FDFAF3" : "#ffffff";
      ctx.fillText(nextStr, 0, numCenterY + (1 - rollEase) * travelY);

      if (catInfo) {
        const catSize = Math.max(14, Math.round(numSize * 0.2));
        ctx.font = `800 ${catSize}px ${styleTokens.subtitle.fontFamily}`;
        ctx.fillStyle = isE24 ? "#C5B9FF" : accentColor;
        ctx.fillText(catInfo.label, 0, cardH * 0.31);
      }

      ctx.restore();
      ctx.restore();
    }
  }
}
