import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { getSafeZoneRect } from "@/config/motionConfig";
import { buildDefaultConfig } from "@/lib/constants";
import {
  buildDeterministicHookVariants,
  generateManuscriptFromInput,
  resolveEffectiveBroadcastCategory,
  storyInvolvesFrance,
} from "@/lib/articleGenerator";
import {
  assignBroadcastCategories,
  buildStoryTabFromResult,
} from "@/lib/editionBuilder";
import {
  analyzeEditorialResearch,
  buildTraceableResearchDossier,
  composeNaturalSpokenBeat,
} from "@/lib/editorialIntelligence";
import { buildFactGroundedFallbackScript } from "@/lib/editorialVerifier";
import {
  endsWithDanglingFrenchWord,
  isCompleteFrenchSentence,
  trimFrenchSentenceSafely,
} from "@/lib/frenchSentenceUtils";
import { routeSemanticSceneForSegment } from "@/lib/mediaFit";
import { sanitizeSpokenFrenchSentence } from "@/services/ollamaClient";
import {
  drawKineticHeadlineStage,
  drawKineticSubtitles,
} from "@/scenes/kineticTypography";
import {
  buildSceneRenderContext,
  createSceneGeometryCache,
  renderVisualSceneFrame,
} from "@/scenes/registry";
import {
  isDuplicateOrPrefixOverlay,
  sanitizeSceneForCaptionParity,
} from "@/scenes/renderSpec";
import type { NewsSceneSpec, RankedNewsItem, SegmentType } from "@/types";

function makeRecordingCanvasContext(width = 1080, height = 1920): {
  ctx: CanvasRenderingContext2D;
  texts: Array<{ text: string; x: number; y: number }>;
} {
  const texts: Array<{ text: string; x: number; y: number }> = [];
  const noop = () => undefined;

  const ctx = {
    canvas: { width, height },
    font: "700 42px sans-serif",
    fillStyle: "#fff",
    strokeStyle: "#fff",
    lineWidth: 1,
    lineJoin: "round",
    textAlign: "left",
    textBaseline: "middle",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
    globalAlpha: 1,
    filter: "none",
    save: noop,
    restore: noop,
    scale: noop,
    translate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    drawImage: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: (txt: string) => {
      const m = String(ctx.font || "").match(/(\d+(?:\.\d+)?)px/);
      const px = m ? Number(m[1]) : 32;
      return { width: String(txt || "").length * px * 0.56 } as TextMetrics;
    },
    fillText: (txt: string, x: number, y: number) => {
      texts.push({ text: String(txt), x, y });
    },
    strokeText: noop,
  } as unknown as CanvasRenderingContext2D;

  return { ctx, texts };
}

describe("Editorial Display, Sentence Completeness, and International Classification", () => {
  it("1. Suppresses duplicate center headlines/subtitles when matching bottom spoken caption while preserving <=6-word kicker/metric", () => {
    const spokenHook =
      "Le prix du baril dépasse 119 dollars à Londres et relance l'alerte inflation.";

    assert.equal(isDuplicateOrPrefixOverlay(spokenHook, spokenHook), true);
    assert.equal(
      isDuplicateOrPrefixOverlay(
        "Le prix du baril dépasse 119 dollars à Londres",
        spokenHook
      ),
      true
    );

    const kineticSanitized = sanitizeSceneForCaptionParity(
      {
        type: "kinetic-type",
        provenance: "ORIGINAL_GRAPHIC",
        kicker: "LE JOUR EN CLAIR · INTERNATIONAL",
        headline: spokenHook,
        alignment: "center",
      },
      spokenHook
    );
    assert.equal(kineticSanitized.type, "kinetic-type");
    if (kineticSanitized.type === "kinetic-type") {
      assert.equal(kineticSanitized.headline, "");
      assert.ok(kineticSanitized.kicker);
      assert.ok(kineticSanitized.kicker.split(/\s+/).length <= 6);
    }

    const bigNumSanitized = sanitizeSceneForCaptionParity(
      {
        type: "big-number",
        provenance: "ORIGINAL_GRAPHIC",
        formattedValue: "119 $",
        unit: "$",
        badgeLabel: "🌍 PORTÉE & ENJEUX",
        contextText: spokenHook,
      },
      spokenHook
    );
    assert.equal(bigNumSanitized.type, "big-number");
    if (bigNumSanitized.type === "big-number") {
      assert.equal(bigNumSanitized.contextText, undefined);
      assert.equal(bigNumSanitized.formattedValue, "119 $");
    }

    const mapSanitized = sanitizeSceneForCaptionParity(
      {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: { lat: 51.5, lon: -0.12, zoomStart: 4.5 },
        placeName: "Londres",
        countryCode: "GB",
        regionFocus: "europe",
        title: "POURQUOI ?",
        subtitle: spokenHook,
      },
      spokenHook
    );
    assert.equal(mapSanitized.type, "offline-map");
    if (mapSanitized.type === "offline-map") {
      assert.equal(mapSanitized.subtitle, undefined);
    }

    // Visual stage renders ONLY concise kicker pill in center when headline mirrors cleanCaption
    const { ctx, texts } = makeRecordingCanvasContext(1080, 1920);
    const segment: SegmentType = {
      id: "seg-dup",
      type: "segment",
      mood: "dramatic",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: spokenHook,
      start: 0,
      end: 3.5,
      scene: {
        type: "kinetic-type",
        provenance: "ORIGINAL_GRAPHIC",
        kicker: "INTERNATIONAL",
        headline: spokenHook,
      },
    };
    const safeZone = getSafeZoneRect(1080, 1920);
    const sceneCtx = buildSceneRenderContext({
      segment,
      width: 1080,
      height: 1920,
      currentTime: 1.2,
      segmentStart: 0,
      segmentEnd: 3.5,
      cleanCaption: spokenHook,
      safeZone,
      cache: createSceneGeometryCache(),
      stylePreset: "e24-modern",
    });

    drawKineticHeadlineStage(
      ctx,
      segment.scene as Extract<NewsSceneSpec, { type: "kinetic-type" }>,
      sceneCtx
    );
    assert.equal(
      texts.some((t) => t.text.toLowerCase().includes("relance")),
      false,
      "Duplicate spoken headline must not render in center stage"
    );
    assert.equal(
      texts.some((t) => t.text === "INTERNATIONAL"),
      true,
      "Concise <= 6 word kicker must still render"
    );

    // Semantic router also omits duplicating caption inside center overlays
    const routed = routeSemanticSceneForSegment({
      caption: spokenHook,
      facts: [{ fact: spokenHook, number: "119 $" }],
      category: "International",
      slotType: "HOOK",
      hasFittedExternalMedia: false,
      title: "Pétrole à 119 dollars",
    });
    assert.ok(routed && routed.type === "kinetic-type");
    if (routed && routed.type === "kinetic-type") {
      assert.equal(routed.headline, "");
    }
  });

  it("2. Wraps full selected hook sentences across subtitle lines without clipping trailing words in both presets", () => {
    const selectedHook =
      "Les ministres européens négocient un accord énergétique d'urgence pour contenir la flambée du gouvernement pour demain.";

    for (const stylePreset of ["e24-modern", "le-jour-en-clair"] as const) {
      const { ctx, texts } = makeRecordingCanvasContext(1080, 1920);
      drawKineticSubtitles(ctx, {
        text: selectedHook,
        segmentTime: 1.0,
        segmentDuration: 3.4,
        canvasWidth: 1080,
        canvasHeight: 1920,
        placement: "bottom",
        stylePreset,
      });

      const renderedJoined = texts.map((t) => t.text).join(" ").replace(/\s+/g, " ").trim();
      assert.ok(
        renderedJoined.includes("demain."),
        `Expected trailing word 'demain.' in ${stylePreset}, got: ${renderedJoined}`
      );
    }

    // Combined renderVisualSceneFrame + bottom subtitle guarantees caption isn't duplicated in center
    const { ctx: frameCtx, texts: frameTexts } = makeRecordingCanvasContext(1080, 1920);
    const seg: SegmentType = {
      id: "seg-render-parity",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: selectedHook,
      start: 0,
      end: 3.4,
      scene: {
        type: "big-number",
        provenance: "ORIGINAL_GRAPHIC",
        formattedValue: "15 %",
        unit: "%",
        contextText: selectedHook,
      },
    };
    const rCtx = buildSceneRenderContext({
      segment: seg,
      width: 1080,
      height: 1920,
      currentTime: 1.0,
      segmentStart: 0,
      segmentEnd: 3.4,
      cleanCaption: selectedHook,
      safeZone: getSafeZoneRect(1080, 1920),
      cache: createSceneGeometryCache(),
      stylePreset: "e24-modern",
    });
    renderVisualSceneFrame(frameCtx, seg.scene!, rCtx);
    assert.equal(
      frameTexts.some((t) => t.text.includes("négocient")),
      false,
      "Big-number scene must drop duplicate caption contextText via caption parity guard"
    );
  });

  it("3. Prevents mid-sentence truncation and dangling endings across French story fields and hook variants", () => {
    const awkward =
      "Le premier ministre néerlandais tente après des semaines de négociations difficiles de former un gouvernement minoritaire au parlement";
    const safeTrim = trimFrenchSentenceSafely(awkward, 14);
    assert.equal(endsWithDanglingFrenchWord(safeTrim), false);
    assert.equal(isCompleteFrenchSentence(safeTrim), true);
    assert.doesNotMatch(safeTrim, /\b(de|des|du|un|une|pour|après|par)\s*[.?!]?$/i);

    const sanitized = sanitizeSpokenFrenchSentence(
      "Le parlement examine un plan d'urgence pour contenir la hausse des prix de l'énergie en Europe dès cet hiver.",
      15
    );
    assert.equal(endsWithDanglingFrenchWord(sanitized), false);
    assert.equal(isCompleteFrenchSentence(sanitized), true);

    const longBeat = composeNaturalSpokenBeat(
      [
        "La coalition discute depuis trois mois afin de former une majorité parlementaire stable. Les partis opposés rejettent pour l'instant le compromis budgétaire présenté hier soir.",
      ],
      22,
      { maxSentenceWords: 16 }
    );
    assert.equal(endsWithDanglingFrenchWord(longBeat), false);
    assert.equal(isCompleteFrenchSentence(longBeat), true);

    // P3.1 reasoning + fallback + deterministic hook variants must never emit standalone "Usagers et citoyens concernés."
    const dossier = buildTraceableResearchDossier({
      title: "Pays-Bas : impasse politique pour former un gouvernement",
      publisher: "AFP",
      pubdate: "2026-04-02T09:00:00Z",
      isSensitive: false,
      isPartialOrPaywalled: false,
      sourceArticle: {
        title: "Pays-Bas : impasse politique pour former un gouvernement",
        publisher: "AFP",
        url: "https://example.org/nl",
        content:
          "À La Haye, les partis négocient depuis quatre mois pour former un gouvernement de coalition. Sans accord avant vendredi, de nouvelles élections pourraient être convoquées aux Pays-Bas. Les entreprises attendent le vote du budget 2026.",
        importedAt: "2026-04-02T09:00:00Z",
        fetcherId: "web",
      },
      facts: [
        {
          fact: "Les partis néerlandais négocient depuis quatre mois pour former un gouvernement de coalition.",
          where: "Pays-Bas",
          when: "avril 2026",
        },
        {
          fact: "Sans accord avant vendredi, de nouvelles élections pourraient être convoquées pour les électeurs et entreprises.",
          where: "La Haye",
        },
      ],
    });

    const reasoning = analyzeEditorialResearch(dossier, { durationOption: "standard" });
    for (const angle of reasoning.narrativePlan.hookAngles) {
      assert.equal(endsWithDanglingFrenchWord(angle), false);
      assert.notEqual(angle.trim(), "Usagers et citoyens concernés.");
    }

    const fallback = buildFactGroundedFallbackScript({
      title: dossier.title,
      facts: dossier.facts,
      sourceArticle: {
        title: dossier.title,
        publisher: "AFP",
        url: "https://example.org/nl",
        content: dossier.rawSourceText,
        importedAt: "2026-04-02T09:00:00Z",
        fetcherId: "web",
      },
      isSensitive: false,
    });
    for (const requiredField of [fallback.hook, fallback.quoi]) {
      assert.ok(requiredField.trim().length > 0, "Expected non-empty required field");
      assert.equal(endsWithDanglingFrenchWord(requiredField), false, `Dangling word in: ${requiredField}`);
      assert.equal(isCompleteFrenchSentence(requiredField), true, `Incomplete sentence: ${requiredField}`);
    }
    for (const optionalField of [
      fallback.pourquoi,
      fallback.pourLaFrance,
      fallback.closing,
    ]) {
      if (!optionalField.trim()) continue;
      assert.equal(endsWithDanglingFrenchWord(optionalField), false, `Dangling word in: ${optionalField}`);
      assert.equal(isCompleteFrenchSentence(optionalField), true, `Incomplete sentence: ${optionalField}`);
    }

    const hookVariants = buildDeterministicHookVariants({
      primaryHook: fallback.hook,
      title: dossier.title,
      facts: dossier.facts,
      beats: {
        quoi: fallback.quoi,
        pourquoi: fallback.pourquoi,
        pourLaFrance: fallback.pourLaFrance,
      },
      involvesFrance: false,
    });
    for (const variant of hookVariants) {
      assert.equal(endsWithDanglingFrenchWord(variant), false);
      assert.equal(variant.startsWith("En France :"), false);
      assert.notEqual(variant.trim(), "Usagers et citoyens concernés.");
    }
  });

  it("4. Classifies non-France dispatches (even mentioning AFP / France 24) as International with PORTÉE & ENJEUX", async () => {
    const intlTitle = "Des manifestations éclatent à Téhéran face à l'inflation";
    const intlContent =
      "Selon l'AFP et France 24, des milliers de manifestants se sont rassemblés à Téhéran en Iran après une hausse de 18 % des prix alimentaires. Les autorités iraniennes ont renforcé les contrôles dans la capitale.";
    const intlFacts = [
      {
        fact: "Des milliers de manifestants se sont rassemblés à Téhéran après une hausse de 18 % des prix.",
        where: "Iran",
        number: "18 %",
      },
      {
        fact: "Les autorités iraniennes ont renforcé les contrôles à Téhéran.",
        where: "Téhéran",
      },
    ];

    assert.equal(
      storyInvolvesFrance({
        title: intlTitle,
        content: intlContent,
        facts: intlFacts,
        category: "international",
        broadcastCategory: "France",
      }),
      false
    );

    assert.equal(
      resolveEffectiveBroadcastCategory({
        requestedBroadcastCategory: "France",
        newsCategory: "international",
        title: intlTitle,
        content: intlContent,
        facts: intlFacts,
      }),
      "International"
    );

    // Real French story still resolves to France
    assert.equal(
      storyInvolvesFrance({
        title: "La SNCF lance un plan de 2 milliards d'euros en France",
        content: "À Paris, le gouvernement débloque 2 milliards d'euros pour les trains régionaux.",
        facts: [{ fact: "2 milliards d'euros débloqués en France.", where: "Paris" }],
        category: "france",
      }),
      true
    );

    // Edition builder must never force an international story into "France" during multi-story slot fill
    const intlStory: RankedNewsItem = {
      id: "intl-1",
      title: intlTitle,
      link: "https://example.org/iran",
      source: "AFP",
      sourceId: "afp",
      pubDate: "2026-04-02T08:00:00Z",
      region: "international",
      category: "international",
      text: intlContent,
      relatedSources: [],
      sourceCount: 1,
      score: 9,
      reason: "International",
      isAiRanked: false,
    };
    const euroStory: RankedNewsItem = {
      ...intlStory,
      id: "intl-2",
      title: "Tension énergétique à Tokyo : le Japon révise ses stocks",
      text: "Le gouvernement japonais augmente ses réserves stratégiques à Tokyo.",
    };
    const assigned = assignBroadcastCategories([intlStory, euroStory]);
    assert.equal(assigned.includes("France"), false);
    assert.equal(assigned[0], "International");

    // End-to-end generation labels slot 3 as PORTÉE & ENJEUX and category as International
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Offline in unit test");
    }) as typeof fetch;

    try {
      const cfg = buildDefaultConfig("test-intl");
      const generated = await generateManuscriptFromInput(
        "web",
        { url: "https://example.org/iran" },
        cfg,
        {
          durationOption: "standard",
          editorialFormat: "LE_JOUR_EN_CLAIR",
          storyNumber: 1,
          broadcastCategory: "France",
          newsCategory: "international",
          pacingMode: "deep-dive",
          includeColdOpenHook: true,
          overrideArticle: {
            title: intlTitle,
            content: intlContent,
            publisher: "France 24",
            url: "https://example.org/iran",
            extractionMethod: "manual",
          },
        }
      );

      assert.equal(generated.broadcastCategory, "International");
      const slotLabels = generated.manuscript.segments.map((s) => s.slotLabel || "");
      assert.ok(
        slotLabels.some((lbl) => lbl.includes("01 • INTERNATIONAL")),
        `Expected 01 • INTERNATIONAL slot label, got: ${slotLabels.join(" | ")}`
      );
      assert.equal(
        slotLabels.some((lbl) => lbl.includes("01 • FRANCE") || lbl.includes("ET POUR LA FRANCE")),
        false
      );
      if (generated.manuscript.editorialBeats?.pourLaFrance) {
        assert.ok(
          slotLabels.some((lbl) => lbl.includes("PORTÉE & ENJEUX")),
          `Expected PORTÉE & ENJEUX when distinct impact exists, got: ${slotLabels.join(" | ")}`
        );
      }

      const builtTab = buildStoryTabFromResult(
        { ...intlStory, broadcastCategory: "France" },
        generated,
        0,
        "standard",
        "France"
      );
      assert.equal(builtTab.broadcastCategory, "International");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("5. Requires PORTÉE & ENJEUX on International deep-dive story with >= 3 distinct facts including concrete impact", async () => {
    const richTitle = "L'énergie grimpe à Berlin : hausse de 14 % sur les tarifs régulés";
    const richContent =
      "À Berlin, l'agence fédérale des réseaux annonce une hausse de 14 % des tarifs régulés d'électricité en Allemagne dès janvier 2026. " +
      "Cette hausse découle de la fin des subventions fédérales décidée par le gouvernement allemand sur les coûts de transport. " +
      "Environ 18 millions de ménages et d'entreprises allemandes sont directement concernés par une hausse moyenne de 190 euros sur leur facture annuelle.";

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Offline in unit test");
    }) as typeof fetch;

    try {
      const cfg = buildDefaultConfig("test-intl-rich");
      const generated = await generateManuscriptFromInput(
        "web",
        { url: "https://example.org/berlin-energy" },
        cfg,
        {
          durationOption: "standard",
          editorialFormat: "LE_JOUR_EN_CLAIR",
          storyNumber: 2,
          broadcastCategory: "France",
          newsCategory: "international",
          pacingMode: "deep-dive",
          includeColdOpenHook: true,
          overrideArticle: {
            title: richTitle,
            content: richContent,
            publisher: "Deutsche Presse",
            url: "https://example.org/berlin-energy",
            extractionMethod: "manual",
          },
        }
      );

      assert.equal(generated.broadcastCategory, "International");
      const slotLabels = generated.manuscript.segments.map((s) => s.slotLabel || "");
      assert.ok(
        slotLabels.some((lbl) => lbl.includes("PORTÉE & ENJEUX")),
        `Expected PORTÉE & ENJEUX for rich 3-fact International story, got: ${slotLabels.join(" | ")}`
      );
      assert.equal(
        slotLabels.some((lbl) => lbl.includes("ET POUR LA FRANCE")),
        false
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
