import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  alignWordTimingsToDisplay,
  parsePronunciationText,
} from "@/lib/captionTextProcessor";
import {
  chunkCaptionWords,
  classifyCaptionTokenEmphasis,
  isArabicOrRtlText,
  isWeakTrailingWord,
} from "@/lib/captionChunker";
import {
  buildEditionCaptionCues,
  formatSrtTimestamp,
  formatVttTimestamp,
  normalizeMonotonicCues,
  serializeSrt,
  serializeVtt,
} from "@/lib/subtitleSidecar";
import {
  drawKineticSubtitles,
} from "@/scenes/kineticTypography";
import {
  getCaptionSafeZoneProfile,
} from "@/scenes/renderSpec";
import { createSceneGeometryCache } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { buildTimelineSpecFromManuscripts } from "@/scenes/renderSpec";
import type { ProcessedManuscript, SegmentType } from "@/types";

interface RecordedFillText {
  text: string;
  x: number;
  y: number;
  direction: string;
  fillStyle: unknown;
}

function makeRecordingSubtitleCanvas(width = 1080, height = 1920) {
  const texts: RecordedFillText[] = [];
  const directionsSeen: string[] = [];

  type State = {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    globalAlpha: number;
    font: string;
    direction: string;
    tx: number;
    ty: number;
  };

  const stack: State[] = [];
  let state: State = {
    fillStyle: "#ffffff",
    strokeStyle: "#000000",
    lineWidth: 1,
    globalAlpha: 1,
    font: "700 28px sans-serif",
    direction: "ltr",
    tx: 0,
    ty: 0,
  };

  const ctx = {
    canvas: { width, height },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: unknown) {
      state.fillStyle = v;
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      state.strokeStyle = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      state.globalAlpha = v;
    },
    get font() {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    get direction() {
      return state.direction;
    },
    set direction(v: string) {
      state.direction = v;
      directionsSeen.push(v);
    },
    textAlign: "left" as CanvasTextAlign,
    textBaseline: "alphabetic" as CanvasTextBaseline,
    lineJoin: "miter" as CanvasLineJoin,
    lineCap: "butt" as CanvasLineCap,
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save() {
      stack.push({ ...state });
    },
    restore() {
      const prev = stack.pop();
      if (prev) state = prev;
    },
    translate(x: number, y: number) {
      state.tx += x;
      state.ty += y;
    },
    scale() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    roundRect() {},
    clip() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    measureText(str: string) {
      const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(state.font);
      const px = sizeMatch ? Number(sizeMatch[1]) : 28;
      return { width: [...str].length * px * 0.56 };
    },
    fillText(str: string, x: number, y: number) {
      texts.push({
        text: str,
        x: state.tx + x,
        y: state.ty + y,
        direction: state.direction,
        fillStyle: state.fillStyle,
      });
    },
    strokeText() {},
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;

  return { ctx, texts, directionsSeen };
}

describe("P5.1 — Dual Display/Phonetic Captions, Semantic Chunking, Safe-Zone Profiles & SRT/VTT Sidecars", () => {
  it("Task 1: parsePronunciationText splits displayText vs spokenText cleanly and alignWordTimingsToDisplay preserves native WordBoundary timings", () => {
    const raw = "À Oslo [Oosh-low], l'OTAN [oh-tahn] ouvre le sommet.";
    const parsed = parsePronunciationText(raw);

    assert.equal(parsed.displayText, "À Oslo, l'OTAN ouvre le sommet.");
    assert.equal(parsed.spokenText, "À Oosh-low, oh-tahn ouvre le sommet.");
    assert.ok(!parsed.displayText.includes("["));
    assert.ok(!parsed.displayText.includes("]"));
    assert.equal(parsed.displayToSpokenMap.length, 6);
    assert.equal(parsed.displayToSpokenMap[1].displayToken, "Oslo,");
    assert.deepEqual(parsed.displayToSpokenMap[1].spokenTokens, ["Oosh-low,"]);
    assert.equal(parsed.displayToSpokenMap[1].hasPronunciationHint, true);

    // Simulate Edge-TTS WordBoundary events matching spokenText (including apostrophe/hyphenated tokens)
    const edgeWordBoundaries = [
      { word: "À", startSec: 0.0, endSec: 0.18 },
      { word: "Oosh-low", startSec: 0.2, endSec: 0.74 },
      { word: "oh-tahn", startSec: 0.8, endSec: 1.35 },
      { word: "ouvre", startSec: 1.4, endSec: 1.72 },
      { word: "le", startSec: 1.75, endSec: 1.9 },
      { word: "sommet", startSec: 1.95, endSec: 2.55 },
    ];

    const aligned = alignWordTimingsToDisplay(
      parsed.displayText,
      edgeWordBoundaries,
      3.0,
      {
        displayToSpokenMap: parsed.displayToSpokenMap,
        spokenText: parsed.spokenText,
      }
    );

    assert.deepEqual(
      aligned.map((w) => w.word),
      ["À", "Oslo,", "l'OTAN", "ouvre", "le", "sommet."]
    );
    assert.equal(aligned[1].startSec, 0.2);
    assert.equal(aligned[1].endSec, 0.74);
    assert.equal(aligned[2].startSec, 0.8);
    assert.equal(aligned[2].endSec, 1.35);

    // Multi-word phonetic override collapses back onto single display word cleanly
    const multiHint = parsePronunciationText("Le président Xi [Shee Jin-ping] arrive.");
    assert.equal(multiHint.displayText, "Le président Xi arrive.");
    assert.equal(multiHint.spokenText, "Le président Shee Jin-ping arrive.");

    const multiAligned = alignWordTimingsToDisplay(
      multiHint.displayText,
      [
        { word: "Le", startSec: 0.0, endSec: 0.15 },
        { word: "président", startSec: 0.18, endSec: 0.65 },
        { word: "Shee", startSec: 0.7, endSec: 0.95 },
        { word: "Jin-ping", startSec: 0.95, endSec: 1.4 },
        { word: "arrive", startSec: 1.45, endSec: 2.0 },
      ],
      2.4,
      {
        displayToSpokenMap: multiHint.displayToSpokenMap,
        spokenText: multiHint.spokenText,
      }
    );
    assert.equal(multiAligned[2].word, "Xi");
    assert.equal(multiAligned[2].startSec, 0.7);
    assert.equal(multiAligned[2].endSec, 1.4);

    // Fallback proportional estimation runs strictly when native timings are missing
    const proportionalFallback = alignWordTimingsToDisplay(
      parsed.displayText,
      undefined,
      3.6
    );
    assert.equal(proportionalFallback.length, 6);
    assert.equal(proportionalFallback[0].startSec, 0);
    assert.equal(proportionalFallback[5].endSec, 3.6);
  });

  it("Task 2a: validates all three explicit safe-zone caption profiles (9:16 split, 9:16 bottom, 16:9 broadcast)", () => {
    const split = getCaptionSafeZoneProfile("vertical-broadcast-split", 1080, 1920);
    assert.equal(split.aspect, "9:16");
    assert.equal(split.minWordsPerChunk, 3);
    assert.equal(split.maxWordsPerChunk, 5);
    assert.equal(split.rect.top, 905);
    assert.equal(split.rect.bottom, 1035);

    const classicBottom = getCaptionSafeZoneProfile("vertical-classic-bottom", 1080, 1920);
    assert.equal(classicBottom.aspect, "9:16");
    assert.equal(classicBottom.minWordsPerChunk, 3);
    assert.equal(classicBottom.maxWordsPerChunk, 5);
    assert.ok(classicBottom.rect.top >= 1520 && classicBottom.rect.bottom <= 1740);

    const landscape = getCaptionSafeZoneProfile("landscape-full-broadcast", 1920, 1080);
    assert.equal(landscape.aspect, "16:9");
    assert.equal(landscape.maxLines, 2);
    assert.equal(landscape.minCharsPerLine, 32);
    assert.equal(landscape.maxCharsPerLine, 42);
    assert.ok(
      landscape.bottomTitleSafeMarginRatio >= 0.08 &&
        landscape.bottomTitleSafeMarginRatio <= 0.10,
      `Expected 8%-10% bottom margin, got ${landscape.bottomTitleSafeMarginRatio}`
    );
  });

  it("Task 2b: chunkCaptionWords breaks at semantic punctuation/conjunctions without stranding weak trailing words", () => {
    const sentence =
      "À Paris, le sommet d'urgence réunit des ministres de l'Union européenne et prépare un plan d'action rapide.";
    const cues916 = chunkCaptionWords(sentence, undefined, "vertical-classic-bottom", {
      durationSec: 6.5,
    });

    assert.ok(cues916.length >= 3);
    for (const cue of cues916) {
      assert.ok(
        cue.tokens.length >= 2 && cue.tokens.length <= 5,
        `9:16 chunk size out of bounds (${cue.tokens.length}): "${cue.text}"`
      );
      const lastToken = cue.tokens[cue.tokens.length - 1].text;
      assert.equal(
        isWeakTrailingWord(lastToken),
        false,
        `Weak trailing word "${lastToken}" stranded at end of chunk: "${cue.text}"`
      );
    }

    const cues169 = chunkCaptionWords(sentence, undefined, "landscape-full-broadcast", {
      durationSec: 6.5,
    });
    assert.ok(cues169.length >= 1);
    for (const cue of cues169) {
      assert.ok(cue.lines.length <= 2, `16:9 cue exceeded 2 lines: ${cue.lines.length}`);
      for (const line of cue.lines) {
        assert.ok(
          line.length <= 42,
          `16:9 line exceeded 42 chars (${line.length}): "${line}"`
        );
      }
      if (cue.lines.length > 1) {
        const line1Tokens = cue.lines[0].split(/\s+/);
        assert.equal(
          isWeakTrailingWord(line1Tokens[line1Tokens.length - 1]),
          false,
          `Weak trailing word on line 1 of "${cue.lines.join(" / ")}"`
        );
      }
    }
  });

  it("Task 2c: RTL Arabic detection & drawKineticSubtitles step active highlights right-to-left with ctx.direction='rtl'", () => {
    const arabicText = "أعلنت القاهرة [al-qahira] زيادة التجارة بنسبة 15%";
    assert.equal(isArabicOrRtlText(arabicText, "ar"), true);
    assert.equal(isArabicOrRtlText("Paris réagit", "fr"), false);

    const arabicCues = chunkCaptionWords(
      arabicText,
      undefined,
      "vertical-broadcast-split",
      {
        language: "ar",
        durationSec: 3.5,
        emphasisContext: {
          locations: ["القاهرة"],
          keyStatCard: { value: "15%", label: "نمو" },
        },
      }
    );
    assert.ok(arabicCues.length >= 1);
    assert.equal(arabicCues[0].isRtl, true);
    assert.ok(!arabicCues.some((c) => c.text.includes("[")));

    for (const layoutMode of ["broadcast-split", "classic-bottom"] as const) {
      const { ctx, texts, directionsSeen } = makeRecordingSubtitleCanvas(1080, 1920);
      drawKineticSubtitles(ctx, {
        text: arabicText,
        segmentTime: 0.2,
        segmentDuration: 3.5,
        canvasWidth: 1080,
        canvasHeight: 1920,
        placement: layoutMode === "broadcast-split" ? "middle" : "bottom",
        editorialLayoutMode: layoutMode,
        stylePreset: "e24-modern",
        language: "ar",
        phraseWindow: true,
        emphasisContext: {
          locations: ["القاهرة"],
          keyStatCard: { value: "15%", label: "نمو" },
        },
      });

      assert.ok(
        directionsSeen.includes("rtl"),
        `Expected ctx.direction = "rtl" in ${layoutMode}`
      );
      const rendered = texts.map((t) => t.text).join(" ");
      assert.ok(!rendered.includes("["), `Phonetic bracket leaked into canvas: ${rendered}`);

      const firstTok = texts.find((t) => t.text === "أعلنت");
      const secondTok = texts.find((t) => t.text === "القاهرة");
      assert.ok(firstTok && secondTok, "Expected Arabic tokens on canvas");
      assert.ok(
        firstTok.x > secondTok.x,
        `Expected RTL order (word 0 x=${firstTok.x} strictly right of word 1 x=${secondTok.x})`
      );
    }
  });

  it("Task 2d: classifyCaptionTokenEmphasis deterministically marks entities, locations, impactTag, and stats without randomness", () => {
    const context = {
      entities: ["Union européenne", "Commission"],
      locations: ["Bruxelles"],
      impactTag: "CHOC ENERGETIQUE",
      keyStatCard: { value: "+42%", label: "Hausse" },
    };

    const hitImpact = classifyCaptionTokenEmphasis("CHOC", context);
    const hitStat = classifyCaptionTokenEmphasis("+42%", context);
    const hitLocation = classifyCaptionTokenEmphasis("Bruxelles,", context);
    const hitEntity = classifyCaptionTokenEmphasis("Commission", context);
    const missCommon = classifyCaptionTokenEmphasis("le", context);

    assert.equal(hitImpact.emphasis, "impact");
    assert.equal(hitImpact.accentColor, "#EF4444");
    assert.equal(hitStat.emphasis, "stat");
    assert.equal(hitStat.accentColor, "#FACC15");
    assert.equal(hitLocation.emphasis, "location");
    assert.equal(hitLocation.accentColor, "#FACC15");
    assert.equal(hitEntity.emphasis, "entity");
    assert.equal(hitEntity.accentColor, "#FACC15");
    assert.equal(missCommon.emphasis, "normal");

    // Repeated calls remain 100% identical (deterministic parity)
    assert.deepEqual(
      classifyCaptionTokenEmphasis("Bruxelles,", context),
      hitLocation
    );
  });

  it("Task 3: serializeSrt & serializeVtt format UTF-8 monotonic non-overlapping cues with zero bracket leaks across multi-segment timelines", () => {
    assert.equal(formatSrtTimestamp(65.432), "00:01:05,432");
    assert.equal(formatVttTimestamp(65.432), "00:01:05.432");

    // Ensure overlapping cues and phonetic brackets are sanitized & strictly monotonic
    const rawCues = [
      {
        startSec: 0,
        endSec: 1.52,
        text: "À Oslo [Oosh-low], les négociations s'ouvrent.",
      },
      {
        startSec: 1.48,
        endSec: 3.1,
        text: "La Norvège [Nor-vayzh] renforce l'accord.",
      },
    ];

    const normalized = normalizeMonotonicCues(rawCues);
    assert.equal(normalized.length, 2);
    assert.ok(normalized[0].endSec <= normalized[1].startSec);
    assert.ok(!normalized[0].text.includes("["));
    assert.ok(!normalized[1].text.includes("["));

    const srt = serializeSrt(rawCues);
    assert.ok(srt.startsWith("1\n00:00:00,000 --> "));
    assert.ok(srt.includes("\n2\n"));
    assert.ok(!srt.includes("[Oosh-low]"));
    assert.ok(!srt.includes("[Nor-vayzh]"));

    const vtt = serializeVtt(rawCues);
    assert.ok(vtt.startsWith("WEBVTT\n\n00:00:00.000 --> "));
    assert.ok(!vtt.includes("[Oosh-low]"));

    // Full multi-story edition timeline cue generation
    const segA: SegmentType = {
      id: "seg-a",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      duration: 3.0,
      text: "À Oslo [Oosh-low], l'accord est signé ce matin.",
      texts: [{ displayText: "À Oslo [Oosh-low], l'accord est signé ce matin." }],
      images: [],
      audio: { duration: 3.0 },
      renderSpec: {
        startFrom: 0,
        endAt: 3.0,
        hotspot: { x: 0.5, y: 0.5, scale: 1 },
        fps: 30,
        transitionDuration: 0.3,
      },
    };
    const segB: SegmentType = {
      id: "seg-b",
      type: "segment",
      mood: "dramatic",
      style: "bottom",
      cameraMovement: "pan-right",
      duration: 3.0,
      text: "En Pologne, 42% des capacités basculent vers le solaire.",
      texts: [{ displayText: "En Pologne, 42% des capacités basculent vers le solaire." }],
      images: [],
      audio: { duration: 3.0 },
      renderSpec: {
        startFrom: 3.0,
        endAt: 6.0,
        hotspot: { x: 0.5, y: 0.5, scale: 1 },
        fps: 30,
        transitionDuration: 0.3,
      },
    };

    const manuscript: ProcessedManuscript = {
      meta: {
        title: "Énergie Nordique",
        description: "Test",
        totalDuration: 6.0,
      },
      segments: [segA, segB],
    };

    const editionCues = buildEditionCaptionCues({
      manuscripts: [manuscript],
      width: 1920,
      height: 1080,
    });
    assert.ok(editionCues.length >= 2);
    for (let i = 0; i < editionCues.length; i++) {
      assert.ok(editionCues[i].endSec > editionCues[i].startSec);
      assert.ok(!editionCues[i].text.includes("["));
      if (i > 0) {
        assert.ok(
          editionCues[i - 1].endSec <= editionCues[i].startSec,
          `Overlap detected between cue ${i - 1} (${editionCues[i - 1].endSec}) and ${i} (${editionCues[i].startSec})`
        );
      }
    }

    // Verify renderFrameAtTime renders clean displayText without phonetic brackets
    const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);
    const { ctx: frameCtx, texts: frameTexts } = makeRecordingSubtitleCanvas(1080, 1920);
    const result = renderFrameAtTime(frameCtx, {
      timeSec: 0.6,
      manuscripts: [manuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      sceneCache: createSceneGeometryCache(),
    });
    assert.ok(result.subtitleBox);
    const renderedFrameText = frameTexts.map((t) => t.text).join(" ");
    assert.ok(!renderedFrameText.includes("["));
    assert.ok(renderedFrameText.toLowerCase().includes("oslo"));
  });
});
