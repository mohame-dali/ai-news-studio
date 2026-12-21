import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import {
  extractBigNumberFromText,
  extractVerifiedChartSpec,
  extractVerifiedTimelineSpec,
  resolveGeoContextFromText,
  resolveGeoPairFromText,
} from "@/lib/visualExtractors";
import {
  evaluateImageFit,
  routeSemanticSceneForSegment,
  scoreMediaCandidateFit,
} from "@/lib/mediaFit";
import {
  applyPhotorealisticEditorialReconstructionPreset,
  generateImageBriefFromSegment,
} from "@/lib/imageBriefGenerator";
import {
  generateAiReconstruction,
  resolveMediaOrientationOptions,
} from "@/services/mediaService";
import { createSceneGeometryCache } from "@/scenes/registry";
import { d3ChartRenderer } from "@/scenes/templates/D3ChartScene";
import { createAppServer } from "../../server.ts";
import {
  buildAzureMaiImagePayload,
  buildCloudflareImagePayload,
  generateAzureMaiImageServer,
  generateComfyUiImageServer,
  generateGoogleAiStudioImageServer,
  generatePollinationsImageServer,
  resetMediaProviderCachesForTesting,
  resolveAiProviderGeometry,
} from "../../server/handlers/mediaHandler.ts";
import type { PersistedExtractedFact, SegmentType, Tab } from "@/types";

const PNG_1X1_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const originalFetch = globalThis.fetch;
const ENV_KEYS = [
  "POLLINATIONS_API_KEY",
  "GEMINI_API_KEY",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "AZURE_MAI_ENDPOINT",
  "AZURE_MAI_API_KEY",
  "COMFYUI_BASE_URL",
  "MEDIA_CACHE_DIR",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) {
  savedEnv[key] = process.env[key];
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetMediaProviderCachesForTesting();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

function makeFact(
  id: string,
  fact: string,
  extra: Partial<PersistedExtractedFact> = {}
): PersistedExtractedFact {
  return {
    id,
    fact,
    confidence: "verified",
    ...extra,
  };
}

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  const text =
    overrides.text ||
    "La réindustrialisation ferroviaire progresse dans les ateliers européens.";
  return {
    id: overrides.id ?? "seg-p33a",
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text,
    texts: [
      {
        type: "text",
        line_id: 1,
        text,
        displayText: text,
        who: "default",
        start: 0,
        end: 4,
      },
    ],
    start: 0,
    end: 4,
    ...overrides,
  };
}

function makeCanvasRecorder(width: number, height: number) {
  const texts: string[] = [];
  const noop = () => {};
  const grad = { addColorStop: noop };
  const ctx = {
    canvas: { width, height },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "16px sans-serif",
    textAlign: "left",
    textBaseline: "top",
    globalAlpha: 1,
    shadowColor: "",
    shadowBlur: 0,
    shadowOffsetY: 0,
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clip: noop,
    clearRect: noop,
    setLineDash: noop,
    getLineDash: () => [],
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    fill: noop,
    stroke: noop,
    drawImage: noop,
    fillRect: noop,
    rect: noop,
    roundRect: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (txt: string) => ({ width: txt.length * 8 }),
    fillText: (txt: string) => {
      texts.push(String(txt));
    },
    strokeText: (txt: string) => {
      texts.push(String(txt));
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, texts };
}

async function startTempServer(cwd: string): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const server = createAppServer({ distDir: path.join(cwd, "dist"), cwd });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe("P3.3-A — Visual Production Foundation & Correctness Upgrade", () => {
  it("1. Rejects mixed-unit chart combinations (% vs Md€, M€ vs Md€, pts vs %) rather than mixing axes or fabricating conversions", () => {
    const percentVsEuroFacts = [
      makeFact("fact-inflation", "En France, l'inflation atteint 2,4 % sur un an."),
      makeFact("fact-budget", "Le plan d'investissement mobilise 12 Md€ pour l'énergie."),
    ];
    const rejectedPctEur = extractVerifiedChartSpec(
      percentVsEuroFacts,
      "Inflation et plan d'investissement"
    );
    assert.equal(rejectedPctEur, null);

    const millionVsBillionFacts = [
      makeFact("fact-a", "La dotation régionale atteint 450 M€ pour les lycées."),
      makeFact("fact-b", "L'enveloppe nationale représente 18 Md€ cette année."),
    ];
    const rejectedScaleMix = extractVerifiedChartSpec(
      millionVsBillionFacts,
      "Budgets éducatifs"
    );
    assert.equal(rejectedScaleMix, null);

    const ptsVsPercentFacts = [
      makeFact("fact-p1", "L'indice progresse de 42 points en janvier."),
      makeFact("fact-p2", "La part des ménages équipés atteint 68 %."),
    ];
    const rejectedPtsPct = extractVerifiedChartSpec(ptsVsPercentFacts, "Indicateurs");
    assert.equal(rejectedPtsPct, null);

    // Confirm router also skips chart when units are incompatible and falls back cleanly
    const routed = routeSemanticSceneForSegment({
      caption: "L'inflation atteint 2,4 % tandis que le fonds mobilise 12 Md€.",
      facts: percentVsEuroFacts,
      slotType: "POURQUOI",
    });
    assert.ok(routed);
    assert.notEqual(routed.type, "d3-chart");
  });

  it("2. Generates single-unit comparable charts (%, Md€, yearly series) and preserves verified values & sourceFactIds", () => {
    const euroFacts = [
      makeFact("fact-def", "En France, le budget défense atteint 50,5 Md€ en 2025."),
      makeFact("fact-edu", "En Allemagne, le fonds spécial s'élève à 42,0 Md€."),
      makeFact("fact-infra", "En Italie, l'investissement public pèse 28,5 Md€."),
    ];

    const barSpec = extractVerifiedChartSpec(
      euroFacts,
      "Dépenses européennes comparées",
      "Comparaison en milliards d'euros"
    );
    assert.ok(barSpec);
    assert.equal(barSpec.type, "d3-chart");
    assert.equal(barSpec.chartKind, "bar");
    assert.equal(barSpec.unit, "Md€");
    assert.equal(barSpec.data.length, 3);
    assert.deepEqual(
      barSpec.data.map((d) => d.value),
      [50.5, 42, 28.5]
    );
    assert.deepEqual(barSpec.sourceFactIds, ["fact-def", "fact-edu", "fact-infra"]);
    assert.equal(barSpec.data[0].sourceFactId, "fact-def");

    // Two comparable % values -> comparison chart; yearly % series -> line chart
    const pctComparison = extractVerifiedChartSpec(
      [
        makeFact("f-fr", "Le taux de chômage atteint 7,4 % en France."),
        makeFact("f-de", "Le taux de chômage atteint 6,1 % en Allemagne."),
      ],
      "Chômage comparé"
    );
    assert.ok(pctComparison);
    assert.equal(pctComparison.chartKind, "comparison");
    assert.equal(pctComparison.unit, "%");

    const yearlySeries = extractVerifiedChartSpec(
      [
        makeFact("y-2025", "En 2025, la croissance s'établit à 1,6 %."),
        makeFact("y-2023", "En 2023, la croissance s'établit à 0,9 %."),
        makeFact("y-2024", "En 2024, la croissance s'établit à 1,1 %."),
      ],
      "Trajectoire de croissance"
    );
    assert.ok(yearlySeries);
    assert.equal(yearlySeries.chartKind, "line");
    assert.deepEqual(
      yearlySeries.data.map((d) => d.label),
      ["2023", "2024", "2025"]
    );
  });

  it("3. Builds chronological D3ChartScene timeline specs from >=3 verified dated facts, preserves manual timelines, and renders dates cleanly", () => {
    const datedFacts = [
      makeFact("fact-3", "Vote définitif du projet de loi au Parlement.", {
        when: "14 mai 2026",
      }),
      makeFact("fact-1", "Dépôt initial de la réforme industrielle.", {
        date: "2024-11-03",
      }),
      makeFact("fact-2", "Accord interministériel signé en février 2025 à Lyon."),
    ];

    const timeline = extractVerifiedTimelineSpec(
      datedFacts,
      "Chronologie de la réforme",
      "Les étapes clés"
    );
    assert.ok(timeline);
    assert.equal(timeline.type, "d3-chart");
    assert.equal(timeline.chartKind, "timeline");
    assert.equal(timeline.unit, "");
    assert.equal(timeline.data.length, 3);
    assert.deepEqual(timeline.sourceFactIds, ["fact-1", "fact-2", "fact-3"]);
    assert.equal(timeline.data[0].formattedValue, "3 novembre 2024");
    assert.equal(timeline.data[0].sourceFactId, "fact-1");
    assert.equal(timeline.data[1].formattedValue, "Février 2025");
    assert.equal(timeline.data[2].formattedValue, "14 mai 2026");
    assert.equal(timeline.data[2].highlight, true);

    // Manual timeline scene is never overwritten by semantic router
    const manualTimeline = {
      ...timeline,
      title: "Calendrier éditorial validé",
    };
    const routedExisting = routeSemanticSceneForSegment({
      caption: "Rappel des étapes depuis 2024.",
      facts: datedFacts,
      existingScene: manualTimeline,
    });
    assert.strictEqual(routedExisting, manualTimeline);

    // Verify D3ChartScene renders formattedValue dates during progressive animation (no numeric NaN/0)
    const { ctx, texts } = makeCanvasRecorder(1920, 1080);
    d3ChartRenderer.render(ctx, timeline, {
      width: 1920,
      height: 1080,
      safeZone: { top: 80, right: 1840, bottom: 960, left: 80, width: 1760, height: 880 },
      durationSec: 4,
      elapsedSec: 1.8,
      progress: 0.45,
      fps: 30,
      stylePreset: "e24-modern",
      cache: createSceneGeometryCache(),
      segmentId: "seg-timeline",
    });
    assert.ok(texts.includes("3 novembre 2024"));
    assert.ok(texts.includes("Février 2025"));
    assert.ok(texts.includes("14 mai 2026"));
  });

  it("4. Does NOT invent timeline dates when facts lack >=3 explicit chronological anchors or contain only relative cues", () => {
    const relativeFacts = [
      makeFact("r-1", "Annonce d'un plan d'urgence gouvernemental.", { when: "hier" }),
      makeFact("r-2", "Réunion syndicale prévue au ministère.", { when: "demain" }),
      makeFact("r-3", "Publication du décret d'application.", { when: "cette semaine" }),
      makeFact("r-4", "Entrée en vigueur annoncée.", { date: "prochainement" }),
    ];
    assert.equal(
      extractVerifiedTimelineSpec(relativeFacts, "Chronologie"),
      null
    );

    const tooFewDatedFacts = [
      makeFact("s-1", "Signature du protocole initial.", { when: "12 janvier 2025" }),
      makeFact("s-2", "Publication du rapport.", { when: "3 mars 2026" }),
    ];
    assert.equal(
      extractVerifiedTimelineSpec(tooFewDatedFacts, "Chronologie partielle"),
      null
    );
  });

  it("5. Consolidated geo extractor preserves known places and does NOT blindly map broad Europe or category==='Europe' to Bruxelles", () => {
    const kyiv = resolveGeoContextFromText(
      "À Kyiv, les autorités renforcent la protection des infrastructures."
    );
    assert.ok(kyiv);
    assert.equal(kyiv.placeName, "Kyiv · Ukraine");
    assert.equal(kyiv.countryCode, "UA");

    const parisOverFrance = resolveGeoContextFromText(
      "En France, la réunion s'est tenue à Paris dès ce matin."
    );
    assert.ok(parisOverFrance);
    assert.equal(parisOverFrance.placeName, "Paris");

    const broadEurope = resolveGeoContextFromText(
      "En Europe, la transition industrielle soulève de nouveaux débats.",
      "Europe"
    );
    assert.equal(broadEurope, null);

    const broadEuropePair = resolveGeoPairFromText({
      text: "L'Europe cherche à sécuriser ses approvisionnements.",
      category: "Europe",
    });
    assert.equal(broadEuropePair, null);

    const explicitEu = resolveGeoContextFromText(
      "La Commission européenne propose un nouveau règlement à Bruxelles."
    );
    assert.ok(explicitEu);
    assert.equal(explicitEu.placeName, "Bruxelles · UE");
  });

  it("6. Populates secondaryLocation/secondaryLabel only for genuine two-location/bilateral cues and never from a single place", () => {
    const bilateral = resolveGeoPairFromText({
      text: "Nouvel accord ferroviaire entre Paris et Berlin sur la ligne à grande vitesse.",
      facts: [
        makeFact(
          "f-pb",
          "L'axe Paris - Berlin doit réduire les temps de trajet dès 2027."
        ),
      ],
    });
    assert.ok(bilateral);
    assert.equal(bilateral.primary.placeName, "Paris");
    assert.equal(bilateral.secondary?.placeName, "Berlin · Allemagne");
    assert.equal(bilateral.regionFocus, "europe");
    assert.deepEqual(bilateral.sourceFactIds, ["f-pb"]);

    const routedBilateral = routeSemanticSceneForSegment({
      caption: "Liaison directe entre Paris et Lyon renforcée cet automne.",
      facts: [makeFact("f-pl", "La ligne Paris - Lyon gagne quatre rames.")],
    });
    assert.ok(routedBilateral);
    assert.equal(routedBilateral.type, "offline-map");
    if (routedBilateral.type === "offline-map") {
      assert.equal(routedBilateral.placeName, "Paris");
      assert.equal(routedBilateral.secondaryLabel, "Lyon");
      assert.ok(routedBilateral.secondaryLocation);
    }

    // Single city mentioning its parent country MUST NOT fabricate a secondary pin
    const singlePlace = resolveGeoPairFromText({
      text: "Paris reste le premier pôle universitaire de France.",
      facts: [makeFact("f-fr", "À Paris, la fréquentation augmente en France.")],
    });
    assert.ok(singlePlace);
    assert.equal(singlePlace.primary.placeName, "Paris");
    assert.equal(singlePlace.secondary, undefined);

    // Two places without relational/bilateral cue must not invent a route either
    const unrelatedMentions = resolveGeoPairFromText({
      text: "Le salon ouvre à Tokyo. Le rapport est commenté à Madrid.",
    });
    assert.ok(unrelatedMentions);
    assert.equal(unrelatedMentions.secondary, undefined);
  });

  it("7. Portrait media scoring prefers 9:16 vertical assets over 16:9 horizontal assets", () => {
    const verticalCandidate = {
      url: "https://example.org/train-vertical.jpg",
      title: "Gare ferroviaire modernisation train",
      width: 1080,
      height: 1920,
      editorialUseAllowed: true,
    };
    const horizontalCandidate = {
      url: "https://example.org/train-horizontal.jpg",
      title: "Gare ferroviaire modernisation train",
      width: 1920,
      height: 1080,
      editorialUseAllowed: true,
    };

    const verticalScore = scoreMediaCandidateFit(verticalCandidate, {
      segmentText: "Modernisation ferroviaire en gare",
      orientation: "portrait",
    });
    const horizontalScore = scoreMediaCandidateFit(horizontalCandidate, {
      segmentText: "Modernisation ferroviaire en gare",
      orientation: "portrait",
    });

    assert.equal(verticalScore.aspectScore, 100);
    assert.ok(horizontalScore.aspectScore < verticalScore.aspectScore);
    assert.ok(verticalScore.score > horizontalScore.score);
  });

  it("8. Landscape media scoring prefers 16:9 horizontal assets over 9:16 vertical assets and evaluateImageFit honors brief aspectRatio", () => {
    const horizontalCandidate = {
      url: "https://example.org/energy-wide.jpg",
      title: "Réseau électrique solaire en France",
      width: 1920,
      height: 1080,
      editorialUseAllowed: true,
    };
    const verticalCandidate = {
      url: "https://example.org/energy-tall.jpg",
      title: "Réseau électrique solaire en France",
      width: 1080,
      height: 1920,
      editorialUseAllowed: true,
    };

    const landscapeFit = scoreMediaCandidateFit(horizontalCandidate, {
      segmentText: "Déploiement du réseau solaire en France",
      orientation: "landscape",
      aspectRatio: "16:9",
    });
    const portraitUnderLandscapeFit = scoreMediaCandidateFit(verticalCandidate, {
      segmentText: "Déploiement du réseau solaire en France",
      orientation: "landscape",
      aspectRatio: "16:9",
    });

    assert.equal(landscapeFit.aspectScore, 100);
    assert.ok(portraitUnderLandscapeFit.aspectScore < 60);
    assert.ok(landscapeFit.score > portraitUnderLandscapeFit.score);

    const brief169 = generateImageBriefFromSegment({
      segment: makeSegment({ text: "Déploiement du réseau solaire en France." }),
      requireReadyDossier: false,
      orientation: "landscape",
    });
    const fitMatched = evaluateImageFit(brief169, { orientation: "landscape" });
    const fitMismatched = evaluateImageFit(brief169, { orientation: "portrait" });
    assert.ok(fitMatched.overallFit > fitMismatched.overallFit);
  });

  it("9. Portrait AI brief generation defaults to 9:16 and enforces portrait composition & safe area", () => {
    const brief = generateImageBriefFromSegment({
      segment: makeSegment({
        text: "Le plan de modernisation du réseau ferré accélère en 2026.",
      }),
      requireReadyDossier: false,
    });

    assert.equal(brief.aspectRatio, "9:16");
    assert.equal(brief.bottomSafeAreaReserved, true);
    assert.match(brief.scenePrompt, /9:16/);

    const photoPortrait = applyPhotorealisticEditorialReconstructionPreset(brief, {
      visualIntent: "reconstitution",
    });
    assert.equal(photoPortrait.aspectRatio, "9:16");
    assert.match(photoPortrait.scenePrompt, /vertical 9:16/i);
    assert.match(photoPortrait.scenePrompt, /25%/);
  });

  it("10. Landscape AI brief generation outputs 16:9 metadata, widescreen framing, and lower-third safe area while preserving grounded fields", () => {
    const tab: Tab = {
      id: "tab-169",
      title: "Réseau électrique",
      url: "https://example.org",
      manuscript: {
        meta: {
          title: "Réseau électrique européen",
          description: "Modernisation des interconnexions.",
          tags: ["énergie"],
        },
        segments: [],
      },
      sourceMetadata: {
        articleTitle: "Réseau électrique européen",
        facts: [makeFact("fact-grid", "350 km de câbles rénovés en 2026.")],
      },
    };

    const brief = generateImageBriefFromSegment({
      segment: makeSegment({
        slotType: "POURQUOI",
        text: "Les interconnexions du réseau électrique se renforcent.",
      }),
      tab,
      requireReadyDossier: false,
      aspectRatio: "16:9",
      orientation: "landscape",
    });

    assert.equal(brief.aspectRatio, "16:9");
    assert.equal(brief.bottomSafeAreaReserved, true);
    assert.match(brief.scenePrompt, /16:9/);
    assert.ok(brief.styleDirectives.some((d) => d.includes("16:9")));

    const photoLandscape = applyPhotorealisticEditorialReconstructionPreset(brief, {
      visualIntent: "reconstitution",
      aspectRatio: "16:9",
    });
    assert.equal(photoLandscape.aspectRatio, "16:9");
    assert.equal(photoLandscape.subject, brief.subject);
    assert.equal(photoLandscape.context, brief.context);
    assert.deepEqual(photoLandscape.requiredElements, brief.requiredElements);
    assert.deepEqual(photoLandscape.sourceFactIds, brief.sourceFactIds);
    assert.match(photoLandscape.scenePrompt, /horizontal 16:9 widescreen/i);
    assert.match(photoLandscape.scenePrompt, /lower-third/i);
  });

  it("11. Respects provider aspect-ratio/dimension limits across 16:9, 9:16, unsupported fallbacks, and HTTP /api/media/ai/generate", async () => {
    // 11a. resolveAiProviderGeometry preserves proportional 16:9 inside provider bounds (never 5:4)
    const cfLandscapeGeo = resolveAiProviderGeometry({
      aspectRatio: "16:9",
      maxWidth: 1344,
      maxHeight: 1920,
    });
    assert.equal(cfLandscapeGeo.width, 1344);
    assert.equal(cfLandscapeGeo.height, 756);
    assert.ok(Math.abs(cfLandscapeGeo.width / cfLandscapeGeo.height - 16 / 9) < 0.01);

    // Unsupported aspectRatio falls back cleanly to 16:9 or 9:16
    const unsupportedFallback = resolveAiProviderGeometry({
      aspectRatio: "21:9",
      orientation: "landscape",
      maxWidth: 1920,
      maxHeight: 1920,
    });
    assert.equal(unsupportedFallback.aspectRatio, "16:9");

    // 11b. Cloudflare & Azure payloads respect 16:9 vs 9:16
    const cfSdxlLandscape = buildCloudflareImagePayload({
      prompt: "Port commercial européen au lever du jour",
      model: "@cf/stabilityai/stable-diffusion-xl-base-1.0",
      aspectRatio: "16:9",
    });
    assert.equal(cfSdxlLandscape.width, 1344);
    assert.equal(cfSdxlLandscape.height, 756);

    const azureLandscape = buildAzureMaiImagePayload({
      prompt: "Centrales solaires en plein air",
      aspectRatio: "16:9",
    });
    assert.equal(azureLandscape.width, 1280);
    assert.equal(azureLandscape.height, 720);

    const tmpMediaDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p33a-media-"));
    try {
      // 11c. Pollinations 16:9 requests 1344x756 (proportional 16:9)
      let pollinationsUrl = "";
      process.env.POLLINATIONS_API_KEY = "test-poll-key";
      const pollRes = await generatePollinationsImageServer({
        prompt: "Train à grande vitesse en gare",
        orientation: "landscape",
        mediaDir: tmpMediaDir,
        fetchImpl: (async (url: RequestInfo | URL) => {
          pollinationsUrl = String(url);
          return new Response(PNG_1X1_BYTES, {
            status: 200,
            headers: { "Content-Type": "image/png" },
          });
        }) as typeof fetch,
      });
      assert.equal(pollRes.ok, true);
      assert.ok(pollinationsUrl.includes("width=1344&height=756"));
      assert.equal(pollRes.item?.width, 1344);
      assert.equal(pollRes.item?.height, 756);

      // 11d. Google AI Studio passes aspectRatio: "16:9" in imageConfig and preserves 1920x1080 metadata
      process.env.GEMINI_API_KEY = "test-gemini-key";
      let geminiBody: any = null;
      const geminiRes = await generateGoogleAiStudioImageServer({
        prompt: "Pont ferroviaire au crépuscule",
        aspectRatio: "16:9",
        mediaDir: tmpMediaDir,
        fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
          geminiBody = JSON.parse(String(init?.body || "{}"));
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        inlineData: {
                          mimeType: "image/png",
                          data: PNG_1X1_BYTES.toString("base64"),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }) as typeof fetch,
      });
      assert.equal(geminiRes.ok, true);
      assert.equal(geminiBody.generationConfig.imageConfig.aspectRatio, "16:9");
      assert.equal(geminiRes.item?.width, 1920);
      assert.equal(geminiRes.item?.height, 1080);

      // 11e. ComfyUI 16:9 requests 1280x720 workflow geometry
      process.env.COMFYUI_BASE_URL = "http://127.0.0.1:8188";
      let comfyLatentInputs: any = null;
      const comfyRes = await generateComfyUiImageServer({
        prompt: "Zone portuaire européenne",
        aspectRatio: "16:9",
        mediaDir: tmpMediaDir,
        pollIntervalMs: 25,
        fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
          const u = String(url);
          if (u.includes("/object_info/CheckpointLoaderSimple")) {
            return new Response(
              JSON.stringify({
                CheckpointLoaderSimple: {
                  input: { required: { ckpt_name: [["sdxl_base.safetensors"]] } },
                },
              }),
              { status: 200 }
            );
          }
          if (u.endsWith("/prompt")) {
            const parsed = JSON.parse(String(init?.body || "{}"));
            comfyLatentInputs = parsed.prompt["5"].inputs;
            return new Response(JSON.stringify({ prompt_id: "p-169" }), { status: 200 });
          }
          if (u.includes("/history/p-169")) {
            return new Response(
              JSON.stringify({
                "p-169": {
                  status: { completed: true },
                  outputs: { "9": { images: [{ filename: "out.png", type: "output" }] } },
                },
              }),
              { status: 200 }
            );
          }
          if (u.includes("/view")) {
            return new Response(PNG_1X1_BYTES, { status: 200 });
          }
          return new Response("not found", { status: 404 });
        }) as typeof fetch,
      });
      assert.equal(comfyRes.ok, true);
      assert.equal(comfyLatentInputs.width, 1280);
      assert.equal(comfyLatentInputs.height, 720);

      // 11f. End-to-end HTTP POST /api/media/ai/generate forwards aspectRatio & orientation
      const tmpCwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p33a-srv-"));
      await fs.promises.mkdir(path.join(tmpCwd, "dist"), { recursive: true });
      process.env.MEDIA_CACHE_DIR = tmpMediaDir;
      let capturedHttpUrl = "";
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (u.startsWith("http://127.0.0.1:")) {
          return originalFetch(input, init);
        }
        capturedHttpUrl = u;
        return new Response(PNG_1X1_BYTES, {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }) as typeof fetch;

      const { server, baseUrl } = await startTempServer(tmpCwd);
      try {
        const httpRes = await originalFetch(`${baseUrl}/api/media/ai/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: "pollinations",
            prompt: "Vue large d'une centrale hydroélectrique",
            aspectRatio: "16:9",
            orientation: "landscape",
          }),
        });
        assert.equal(httpRes.status, 200);
        const httpJson = await httpRes.json();
        assert.equal(httpJson.success, true);
        assert.ok(capturedHttpUrl.includes("width=1344&height=756"));
        assert.equal(httpJson.item.width, 1344);
        assert.equal(httpJson.item.height, 756);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await fs.promises.rm(tmpCwd, { recursive: true, force: true });
      }
    } finally {
      await fs.promises.rm(tmpMediaDir, { recursive: true, force: true });
    }
  });

  it("12. Preserves legacy vertical (9:16 / portrait) fallback whenever orientation or aspectRatio is omitted", async () => {
    const resolvedDefault = resolveMediaOrientationOptions();
    assert.equal(resolvedDefault.orientation, "portrait");
    assert.equal(resolvedDefault.aspectRatio, "9:16");
    assert.equal(resolvedDefault.width, 1080);
    assert.equal(resolvedDefault.height, 1920);

    const azureDefault = buildAzureMaiImagePayload({
      prompt: "Façade institutionnelle à Paris",
    });
    assert.equal(azureDefault.width, 768);
    assert.equal(azureDefault.height, 1344);

    // Client generateAiReconstruction without orientation/aspectRatio still sends portrait 9:16 (1080x1920)
    let postedBody: any = null;
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      postedBody = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          success: true,
          item: {
            id: "gen-1",
            url: "/api/media/cached/gen-1.png",
            author: "Pollinations",
            attribution: "ⓘ Reconstitution visuelle",
            width: 1080,
            height: 1920,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const genRes = await generateAiReconstruction({
      prompt: "Atelier ferroviaire moderne",
      provider: "pollinations",
    });
    assert.equal(genRes.ok, true);
    assert.equal(postedBody.aspectRatio, "9:16");
    assert.equal(postedBody.orientation, "portrait");
    assert.equal(postedBody.width, 1080);
    assert.equal(postedBody.height, 1920);
  });
});
