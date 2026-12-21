import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  generateManuscriptFromInput,
  generateScriptFromCombinedResearch,
} from "./articleGenerator";
import { assembleDailyEdition } from "./editionBuilder";
import { routeSemanticSceneForSegment } from "./mediaFit";
import {
  buildStoryVisualPlan,
  classifyStoryVisualArchetype,
} from "./visualDirector";
import {
  buildSceneRenderContext,
  createSceneGeometryCache,
  renderVisualSceneFrame,
} from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { buildTimelineSpecFromManuscripts } from "@/scenes/renderSpec";
import {
  offlineMapSceneSchema,
  type Config,
  type ProcessedManuscript,
  type RankedNewsItem,
  type SegmentType,
  type Tab,
} from "@/types";

async function withOfflineFetch<T>(fn: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("Offline test mode");
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

interface RecordedDrawState {
  fillStyles: string[];
  strokeStyles: string[];
  texts: string[];
  clipCount: number;
  drawImageCount: number;
  scaleCalls: Array<[number, number]>;
}

function createRecordingCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  log: string[];
  state: RecordedDrawState;
} {
  const log: string[] = [];
  const state: RecordedDrawState = {
    fillStyles: [],
    strokeStyles: [],
    texts: [],
    clipCount: 0,
    drawImageCount: 0,
    scaleCalls: [],
  };

  let _fillStyle: string | CanvasGradient | CanvasPattern = "#000000";
  let _strokeStyle: string | CanvasGradient | CanvasPattern = "#000000";

  const ctx = {
    font: "16px sans-serif",
    lineWidth: 1,
    lineJoin: "round",
    textAlign: "left",
    textBaseline: "middle",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
    globalAlpha: 1,
    filter: "none",
    get fillStyle() {
      return _fillStyle;
    },
    set fillStyle(val: string | CanvasGradient | CanvasPattern) {
      _fillStyle = val;
      if (typeof val === "string") {
        state.fillStyles.push(val);
      }
    },
    get strokeStyle() {
      return _strokeStyle;
    },
    set strokeStyle(val: string | CanvasGradient | CanvasPattern) {
      _strokeStyle = val;
      if (typeof val === "string") {
        state.strokeStyles.push(val);
      }
    },
    save: () => {
      log.push("save");
    },
    restore: () => {
      log.push("restore");
    },
    beginPath: () => {
      log.push("beginPath");
    },
    closePath: () => {
      log.push("closePath");
    },
    moveTo: (x: number, y: number) => {
      log.push(`moveTo:${Math.round(x)},${Math.round(y)}`);
    },
    lineTo: (x: number, y: number) => {
      log.push(`lineTo:${Math.round(x)},${Math.round(y)}`);
    },
    bezierCurveTo: () => {
      log.push("bezierCurveTo");
    },
    rect: (x: number, y: number, w: number, h: number) => {
      log.push(`rect:${Math.round(x)},${Math.round(y)},${Math.round(w)},${Math.round(h)}`);
    },
    roundRect: (x: number, y: number, w: number, h: number) => {
      log.push(`roundRect:${Math.round(x)},${Math.round(y)},${Math.round(w)},${Math.round(h)}`);
    },
    clip: () => {
      state.clipCount += 1;
      log.push("clip");
    },
    fill: () => {
      log.push(`fill:${typeof _fillStyle === "string" ? _fillStyle : "grad"}`);
    },
    stroke: () => {
      log.push(`stroke:${typeof _strokeStyle === "string" ? _strokeStyle : "grad"}`);
    },
    arc: (x: number, y: number, r: number) => {
      log.push(`arc:${Math.round(x)},${Math.round(y)},${Math.round(r)}`);
    },
    setLineDash: () => {
      log.push("setLineDash");
    },
    translate: (x: number, y: number) => {
      log.push(`translate:${Math.round(x)},${Math.round(y)}`);
    },
    scale: (sx: number, sy: number) => {
      state.scaleCalls.push([sx, sy]);
      log.push(`scale:${sx.toFixed(3)},${sy.toFixed(3)}`);
    },
    rotate: () => {
      log.push("rotate");
    },
    fillText: (text: string, x: number, y: number) => {
      state.texts.push(text);
      log.push(`fillText:${text}@${Math.round(x)},${Math.round(y)}`);
    },
    strokeText: (text: string) => {
      state.texts.push(text);
      log.push(`strokeText:${text}`);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      log.push(
        `fillRect:${Math.round(x)},${Math.round(y)},${Math.round(w)},${Math.round(h)}:${
          typeof _fillStyle === "string" ? _fillStyle : "grad"
        }`
      );
    },
    clearRect: () => {
      log.push("clearRect");
    },
    drawImage: () => {
      state.drawImageCount += 1;
      log.push("drawImage");
    },
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    measureText: (text: string) => {
      const match = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
      const px = match ? Number(match[1]) : 16;
      return { width: text.length * px * 0.56 } as TextMetrics;
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    log,
    state,
  };
}

describe("P3.5a Adaptive Story-Nature Visual Routing, Relief Flag-Fill Maps & Press Clipping Cards", () => {
  test("1. classifyStoryVisualArchetype distinguishes Economy, Tech/Science, Politics, and Geo-Incident stories", () => {
    assert.equal(
      classifyStoryVisualArchetype({
        title: "Banque centrale : la BCE abaisse ses taux directeurs à 2,25 % à Francfort",
        text: "L'inflation recule à 2,1 % et les marchés obligataires réagissent.",
        category: "economy",
      }),
      "ECONOMY_MARKETS"
    );

    assert.equal(
      classifyStoryVisualArchetype({
        title: "OpenAI et Mistral dévoilent un nouveau modèle de recherche médicale à Paris",
        text: "Les hôpitaux testent ce système d'intelligence artificielle sur 12 000 diagnostics.",
        category: "tech",
      }),
      "TECH_SCIENCE_SOCIETY"
    );

    assert.equal(
      classifyStoryVisualArchetype({
        title: "Assemblée nationale : le projet de loi de finances adopté après le vote des députés",
        text: "Le ministre précise le calendrier parlementaire avant l'examen au Sénat.",
        category: "politics",
      }),
      "POLITICAL_INSTITUTIONAL"
    );

    assert.equal(
      classifyStoryVisualArchetype({
        title: "Ukraine : des frappes de drones russes coupent l'électricité à Kharkiv",
        text: "Vingt-quatre drones lancés depuis la Russie ont touché deux sous-stations.",
        category: "international",
      }),
      "GEO_INCIDENT"
    );
  });

  test("2. Economy & Tech stories NEVER route to offline-map or globe across all pipelines (even when cities appear)", async () => {
    // 2a. routeSemanticSceneForSegment must refuse offline-map even with a mapFocus cue on an Economy story
    const econScene = routeSemanticSceneForSegment({
      caption: "À Francfort, la BCE réduit ses taux directeurs à 2,25 % face au repli de l'inflation.",
      title: "Taux directeurs : la BCE abaisse son taux à 2,25 % à Francfort",
      category: "Économie",
      slotType: "QUOI",
      storyArchetype: "ECONOMY_MARKETS",
      directorCue: {
        kineticWords: ["2,25 %", "BCE", "Taux"],
        mapFocus: {
          locationLabel: "FRANCFORT",
          countryOrRegion: "Allemagne",
        },
        pressCard: {
          publisher: "Les Échos",
          dateLabel: "18 mars 2026",
          headline: "Taux : Francfort amorce une détente monétaire mesurée",
          highlightWords: ["Francfort", "détente", "monétaire"],
        },
        rhythmPattern: "context-bridge",
      },
    });
    assert.ok(econScene);
    assert.notEqual(econScene.type, "offline-map");

    // 2b. buildStoryVisualPlan for TECH_SCIENCE_SOCIETY never selects offline-map
    const techPlan = buildStoryVisualPlan({
      title: "Intelligence artificielle : un modèle médical déployé dans les CHU à Paris",
      category: "Société",
      storyArchetype: "TECH_SCIENCE_SOCIETY",
      segments: [
        {
          id: "b1",
          type: "segment",
          mood: "neutral",
          style: "bottom",
          cameraMovement: "zoom-in",
          narrativeRole: "WHAT_HAPPENED",
          text: "À Paris, trois hôpitaux testent un outil d'intelligence artificielle pour trier 14 000 radiographies.",
          factIds: ["f1"],
          directorCue: {
            kineticWords: ["14 000", "CHU", "Diagnostic"],
            pressCard: {
              publisher: "Le Figaro",
              dateLabel: "18 mars 2026",
              headline: "IA médicale : premiers essais encadrés à l'AP-HP",
              highlightWords: ["IA", "médicale", "AP-HP"],
            },
            rhythmPattern: "context-bridge",
          },
          start: 0,
          end: 4,
        },
        {
          id: "b2",
          type: "segment",
          mood: "neutral",
          style: "bottom",
          cameraMovement: "zoom-in",
          narrativeRole: "WHY_IT_MATTERS",
          text: "En pratique, les délais passent de 48 heures en 2024 à 18 heures en 2026 selon l'étude.",
          factIds: ["f2"],
          start: 4,
          end: 8,
        },
      ],
    });
    assert.equal(techPlan.storyArchetype, "TECH_SCIENCE_SOCIETY");
    assert.notEqual(techPlan.isWorldRoundup, true);
    assert.ok(
      techPlan.requirements.every((s) => s.suggestedSceneType !== "offline-map"),
      "TECH_SCIENCE_SOCIETY must never select offline-map"
    );

    // 2c. Full generateManuscriptFromInput on Economy story never emits offline-map
    const econManuscriptRes = await withOfflineFetch(() =>
      generateManuscriptFromInput(
        "manual",
        {
          title: "Inflation : la BCE réduit ses taux à 2,25 % à Francfort",
          body:
            "À Francfort, la Banque centrale européenne abaisse son principal taux directeur à 2,25 % contre 2,50 % fin 2025. " +
            "L'inflation annuelle en zone euro revient à 2,1 % au premier trimestre 2026. " +
            "Le gouverneur François Villeroy de Galhau estime que « la désinflation reste durable en Europe ». " +
            "En France, les taux des crédits immobiliers s'établissent en moyenne à 3,05 % sur vingt ans.",
        },
        { player: {} } as unknown as Config,
        {
          broadcastCategory: "Économie",
          fetchMedia: false,
        }
      )
    );
    const econManuscript = econManuscriptRes.manuscript;
    assert.equal(econManuscript.meta?.visualPlan?.storyArchetype, "ECONOMY_MARKETS");
    assert.notEqual(econManuscript.meta?.visualPlan?.isWorldRoundup, true);
    for (const seg of econManuscript.segments) {
      assert.notEqual(
        seg.scene?.type,
        "offline-map",
        `Economy segment "${seg.id}" must not use offline-map`
      );
    }

    // 2d. Combined Research on Economy story never emits offline-map & never repeats consecutive scene types
    const econTab: Tab = {
      storyId: "econ-combined-p35",
      articleUrl: "https://example.org/bce-francfort",
      projectId: "proj-p35",
      editorialStatus: "draft",
      category: "economy",
      broadcastCategory: "Économie",
      durationOption: "standard",
      manuscript: { meta: { title: "BCE Francfort" }, segments: [], media: [] },
      originalArticle: {
        title: "BCE : taux abaissé à 2,25 % à Francfort",
        publisher: "Les Échos",
        pubdate: "2026-03-18T11:00:00Z",
        url: "https://example.org/bce-francfort",
        content:
          "À Francfort, la BCE réduit son taux directeur à 2,25 % ce jeudi. " +
          "L'inflation recule de 2,8 % en 2024 à 2,1 % en 2026 selon Eurostat. " +
          "Le ministre des Finances a déclaré : « Cette baisse redonne de l'air aux PME françaises. »",
        importedAt: "2026-03-18T11:05:00Z",
        fetcherId: "web",
        accessStatus: "readable",
      },
    };
    const combinedEcon = await withOfflineFetch(() =>
      generateScriptFromCombinedResearch(econTab, { fetchMedia: false })
    );
    assert.equal(combinedEcon.visualPlan?.storyArchetype, "ECONOMY_MARKETS");
    assert.equal(
      combinedEcon.tab.manuscript.meta?.visualPlan?.storyArchetype,
      "ECONOMY_MARKETS"
    );
    for (let i = 0; i < combinedEcon.segments.length; i++) {
      const seg = combinedEcon.segments[i];
      assert.notEqual(seg.scene?.type, "offline-map");
      if (i > 0) {
        const prevType = combinedEcon.segments[i - 1].scene?.type;
        if (prevType && seg.scene?.type) {
          assert.notEqual(
            seg.scene.type,
            prevType,
            "Consecutive segments must not repeat identical scene.type"
          );
        }
      }
    }
  });

  test("3. Geo-Incident routing builds flag/conflict offline-map, prevents consecutive repetition, and restricts isWorldRoundup to multi-story International editions", async () => {
    const geoMap = routeSemanticSceneForSegment({
      caption: "En Ukraine, vingt-quatre drones russes frappent le réseau de Kharkiv ce mercredi.",
      title: "Ukraine : frappes sur Kharkiv",
      category: "International",
      slotType: "QUOI",
      storyArchetype: "GEO_INCIDENT",
      isWorldRoundup: false,
      directorCue: {
        geoAnchor: "En Ukraine",
        kineticWords: ["Kharkiv", "24 drones", "Moscou"],
        mapFocus: {
          locationLabel: "KHARKIV",
          countryOrRegion: "Ukraine",
          routeTarget: "MOSCOU",
        },
        pressCard: {
          publisher: "Reuters",
          dateLabel: "18 mars 2026",
          headline: "Ukraine : frappes nocturnes sur les infrastructures de Kharkiv",
          highlightWords: ["Ukraine", "Kharkiv", "infrastructures"],
        },
        rhythmPattern: "geo-lead",
      },
    });
    assert.ok(geoMap);
    offlineMapSceneSchema.parse(geoMap);
    assert.equal(geoMap.type, "offline-map");
    assert.equal(geoMap.countryCode, "UA");
    assert.equal(geoMap.conflictTint, true);
    assert.equal(geoMap.isWorldRoundup, undefined);
    assert.equal(geoMap.dateLabel, "18 mars 2026");
    assert.ok(geoMap.pressCard);

    // Anti-repetition: passing previousSceneType = "offline-map" forces a non-map visual on next beat
    const nextGeoBeat = routeSemanticSceneForSegment({
      caption: "À Kyiv, 65 000 foyers sont privés de chauffage selon les autorités.",
      title: "Ukraine : frappes sur Kharkiv",
      category: "International",
      slotType: "FRANCE",
      storyArchetype: "GEO_INCIDENT",
      previousSceneType: "offline-map",
      directorCue: {
        kineticWords: ["65 000", "Kyiv"],
        mapFocus: {
          locationLabel: "KYIV",
          countryOrRegion: "Ukraine",
        },
        pressCard: {
          publisher: "Reuters",
          dateLabel: "18 mars 2026",
          headline: "Coupures de chauffage pour des milliers d'habitants",
          highlightWords: ["Chauffage", "Kyiv"],
        },
        rhythmPattern: "context-bridge",
      },
    });
    assert.ok(nextGeoBeat);
    assert.notEqual(nextGeoBeat.type, "offline-map");

    // LE_JOUR_EN_CLAIR with >= 2 International stories sets isWorldRoundup = true on visualPlan
    const intlStories: RankedNewsItem[] = [
      {
        id: "geo-ukr-1",
        title: "Ukraine : frappes sur les sous-stations électriques de Kharkiv",
        link: "https://example.org/ukr",
        source: "Reuters",
        pubDate: "2026-03-18T08:00:00Z",
        category: "international",
        broadcastCategory: "International",
        score: 96,
        text:
          "En Ukraine, vingt-quatre drones russes ont frappé les sous-stations électriques de Kharkiv ce mercredi matin. " +
          "Les autorités municipales recensent 65 000 foyers privés de chauffage avant l'intervention des équipes techniques qui déploient des générateurs d'urgence.",
      },
      {
        id: "geo-nor-2",
        title: "Mer du Nord : Oslo déploie quatre patrouilleurs près des câbles sous-marins",
        link: "https://example.org/nor",
        source: "AFP",
        pubDate: "2026-03-18T09:00:00Z",
        category: "international",
        broadcastCategory: "International",
        score: 92,
        text:
          "En Norvège, la marine déploie quatre navires patrouilleurs au large d'Oslo face aux passages répétés de navires russes non identifiés près des gazoducs. " +
          "Un budget de 420 millions d'euros protège les infrastructures et les capteurs acoustiques sous-marins.",
      },
    ];
    const edition = await withOfflineFetch(() =>
      assembleDailyEdition({
        stories: intlStories,
        durationOption: "standard",
        editionTitle: "Monde P3.5a",
      })
    );
    assert.equal(edition.succeededCount, 2);
    const tabs = edition.generationRecord?.data || [];
    assert.equal(tabs.length, 2);
    assert.equal(tabs[0].manuscript.meta?.visualPlan?.isWorldRoundup, true);
    for (const tab of tabs) {
      const sceneTypes = tab.manuscript.segments
        .map((s) => s.scene?.type)
        .filter((t): t is NonNullable<typeof t> => Boolean(t));
      for (let i = 1; i < sceneTypes.length; i++) {
        assert.notEqual(
          sceneTypes[i],
          sceneTypes[i - 1],
          `Tab "${tab.storyId}" must not repeat scene.type (${sceneTypes[i]}) on consecutive segments`
        );
      }
    }
  });

  test("4. OfflineMapScene & LayeredIllustrationScene render clipped flag fills, conflict tints, press cards with #FACC15 highlights, deterministic frames, and non-mirrored logos", () => {
    const originalPath2D = globalThis.Path2D;
    // Provide minimal Path2D stub in Node so OfflineMapScene exercises ctx.clip + flag fill path
    if (typeof originalPath2D === "undefined") {
      globalThis.Path2D = class MockPath2D {
        d: string;
        constructor(d = "") {
          this.d = d;
        }
      } as unknown as typeof Path2D;
    }

    try {
      const cache = createSceneGeometryCache();
      const mapSeg: SegmentType = {
        id: "p35-map-seg",
        type: "segment",
        mood: "dramatic",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: "À Kyiv, la défense aérienne intercepte plusieurs vecteurs avant l'aube.",
        start: 0,
        end: 4,
      };
      const mapSpec = {
        type: "offline-map" as const,
        provenance: "PUBLIC_DATA" as const,
        location: { lat: 50.45, lon: 30.52, zoomStart: 4.8 },
        secondaryLocation: { lat: 55.7558, lon: 37.6173 },
        placeName: "KYIV",
        secondaryLabel: "MOSCOU",
        countryCode: "UA",
        regionFocus: "europe" as const,
        conflictTint: true,
        dateLabel: "18 mars 2026",
        pressCard: {
          publisher: "Reuters",
          dateLabel: "18 mars 2026",
          headline: "Ukraine : la défense aérienne active autour de Kyiv",
          excerpt: "Les sirènes ont retenti pendant trois heures sur la capitale.",
          highlightWords: ["Ukraine", "Kyiv", "défense"],
        },
      };

      const recMap = createRecordingCanvasContext();
      const mapCtx = buildSceneRenderContext({
        segmentId: mapSeg.id,
        segment: mapSeg,
        width: 1080,
        height: 1920,
        currentTime: 2.0,
        segmentStart: 0,
        segmentEnd: 4,
        cleanCaption: mapSeg.text || "",
        cache,
      });
      renderVisualSceneFrame(recMap.ctx, mapSpec, mapCtx);

      assert.ok(recMap.state.clipCount >= 1, "Flag fill must clip to country polygon");
      assert.ok(
        recMap.state.fillStyles.includes("#0057B7") &&
          recMap.state.fillStyles.includes("#FFD700"),
        "Ukraine flag colors must be drawn inside clipped polygon"
      );
      assert.ok(
        recMap.state.fillStyles.some((c) => c.includes("217, 43, 43") || c === "#D92B2B"),
        "Conflict tint / beacon red (#D92B2B) must be rendered"
      );
      assert.ok(
        recMap.state.fillStyles.includes("#FACC15"),
        "Press clipping card must render soft #FACC15 yellow highlights"
      );
      assert.ok(
        recMap.state.texts.includes("REUTERS"),
        "Press clipping card must render publisher badge"
      );

      // Verify LayeredIllustrationScene renders verified photo backdrop + press card without caption duplication
      const mockPhoto = {
        naturalWidth: 1600,
        naturalHeight: 900,
      } as unknown as HTMLImageElement;
      const layeredSeg: SegmentType = {
        id: "p35-press-seg",
        type: "segment",
        mood: "neutral",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: "Les hôpitaux publics lancent un essai clinique national sur le dépistage.",
        start: 4,
        end: 8,
        scene: {
          type: "layered-illustration",
          provenance: "VERIFIED_PRESS",
          sourceLabel: "Le Monde",
          photoUrl: "https://upload.wikimedia.org/wikipedia/commons/hospital-test.jpg",
          pressCard: {
            publisher: "Le Monde",
            dateLabel: "18 mars 2026",
            headline: "Diagnostic assisté : bilan d'étape dans douze CHU",
            excerpt: "Les hôpitaux publics lancent un essai clinique national sur le dépistage.",
            highlightWords: ["Diagnostic", "CHU"],
          },
          layers: [
            { id: "bg-sky", shape: "sky", xNorm: 0.5, yNorm: 0.25, scale: 1 },
          ],
        },
      };

      const loadedImages = new Map<string, HTMLImageElement | null>([
        ["https://upload.wikimedia.org/wikipedia/commons/hospital-test.jpg", mockPhoto],
      ]);
      const mockBrandLogo = {
        naturalWidth: 240,
        naturalHeight: 80,
      } as unknown as HTMLImageElement;

      const manuscript: ProcessedManuscript = {
        meta: {
          title: "Essai clinique national",
          pubdate: "2026-03-18T10:00:00Z",
          visualPlan: {
            storyArchetype: "TECH_SCIENCE_SOCIETY",
            isWorldRoundup: false,
            segments: [],
          },
        },
        segments: [mapSeg, layeredSeg],
        media: [],
      };
      const { timelineSpec } = buildTimelineSpecFromManuscripts([manuscript]);

      const previewRec = createRecordingCanvasContext();
      const exportRec = createRecordingCanvasContext();
      const sharedCacheA = createSceneGeometryCache();
      const sharedCacheB = createSceneGeometryCache();

      // Render during cut transition (t = 4.05s) on both preview & export contexts
      const resA = renderFrameAtTime(previewRec.ctx, {
        timeSec: 4.05,
        manuscripts: [manuscript],
        timelineSpec,
        width: 1080,
        height: 1920,
        loadedImages,
        brandLogoImage: mockBrandLogo,
        showLogo: true,
        sceneCache: sharedCacheA,
      });
      const resB = renderFrameAtTime(exportRec.ctx, {
        timeSec: 4.05,
        manuscripts: [manuscript],
        timelineSpec,
        width: 1080,
        height: 1920,
        loadedImages,
        brandLogoImage: mockBrandLogo,
        showLogo: true,
        sceneCache: sharedCacheB,
      });

      assert.ok(resA && resB);
      assert.deepEqual(
        previewRec.log,
        exportRec.log,
        "Preview and export renderFrameAtTime draw-call sequences must match identically"
      );
      assert.ok(
        previewRec.state.drawImageCount >= 2,
        "Verified background photo and brand logo must both be drawn"
      );
      assert.ok(
        previewRec.state.fillStyles.includes("#FACC15"),
        "Press card yellow highlight marker must render in LayeredIllustrationScene"
      );
      // Duplicate spoken excerpt must have been sanitized away so it does not repeat subtitle text
      assert.equal(
        resA.resolvedScene?.type === "layered-illustration"
          ? resA.resolvedScene.pressCard?.excerpt
          : "unexpected",
        undefined,
        "Press card excerpt overlapping bottom spoken caption must be stripped"
      );
      // Corner logo watermark must NEVER be horizontally mirrored during transitions
      assert.ok(
        previewRec.state.scaleCalls.every(([sx, sy]) => sx > 0 && sy > 0),
        "Canvas scale() must never flip negative and mirror corner brand watermark"
      );
    } finally {
      globalThis.Path2D = originalPath2D;
    }
  });
});
