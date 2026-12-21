import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  buildDirectorCueForSegment,
  buildGeographicTransitionBridge,
  buildGroundedClosingSynthesis,
  buildTraceableResearchDossier,
  extractVerifiedKeyStatCard,
  inferEditorialImpactTag,
} from "@/lib/editorialIntelligence";
import { assembleDailyEdition } from "@/lib/editionBuilder";
import { generateManuscriptFromInput } from "@/lib/articleGenerator";
import { defaultBrands } from "@/lib/constants";
import { createSceneGeometryCache } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import {
  buildTimelineSpecFromManuscripts,
  computeKeyStatFlashcardMotion,
  getBroadcastSplitGrid,
  getKeyStatFlashcardRect,
  getSocialSafeZoneGrid,
} from "@/scenes/renderSpec";
import {
  segmentDirectorCueSchema,
  type ProcessedManuscript,
  type RankedNewsItem,
  type SegmentType,
} from "@/types";

interface RecordedRect {
  x: number;
  y: number;
  w: number;
  h: number;
  fillStyle?: unknown;
}

interface RecordedText {
  text: string;
  x: number;
  y: number;
  fillStyle?: unknown;
}

function makeMockCanvas(width = 1080, height = 1920) {
  const rects: RecordedRect[] = [];
  const texts: RecordedText[] = [];
  const ops: string[] = [];

  type State = {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    globalAlpha: number;
    font: string;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  };
  const stack: State[] = [];
  let state: State = {
    fillStyle: "#ffffff",
    strokeStyle: "#ffffff",
    lineWidth: 1,
    globalAlpha: 1,
    font: "700 28px sans-serif",
    tx: 0,
    ty: 0,
    sx: 1,
    sy: 1,
  };
  let pendingRect: RecordedRect | null = null;

  const transformX = (x: number) => state.tx + x * state.sx;
  const transformY = (y: number) => state.ty + y * state.sy;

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
    lineJoin: "round",
    lineCap: "round",
    textAlign: "left",
    textBaseline: "middle",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
    filter: "none",
    save: () => {
      stack.push({ ...state });
    },
    restore: () => {
      const prev = stack.pop();
      if (prev) state = prev;
    },
    translate: (x: number, y: number) => {
      state.tx += x * state.sx;
      state.ty += y * state.sy;
    },
    scale: (sx: number, sy: number) => {
      state.sx *= sx;
      state.sy *= sy;
    },
    rotate: () => undefined,
    setLineDash: () => undefined,
    beginPath: () => {
      pendingRect = null;
    },
    closePath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    quadraticCurveTo: () => undefined,
    bezierCurveTo: () => undefined,
    arc: () => undefined,
    rect: (x: number, y: number, w: number, h: number) => {
      pendingRect = { x: transformX(x), y: transformY(y), w: w * state.sx, h: h * state.sy };
    },
    roundRect: (x: number, y: number, w: number, h: number) => {
      pendingRect = { x: transformX(x), y: transformY(y), w: w * state.sx, h: h * state.sy };
    },
    clip: () => undefined,
    fill: () => {
      if (pendingRect) {
        rects.push({
          ...pendingRect,
          fillStyle: typeof state.fillStyle === "object" ? "<grad>" : state.fillStyle,
        });
      }
      ops.push(`fill:${typeof state.fillStyle === "string" ? state.fillStyle : "grad"}`);
    },
    stroke: () => {
      ops.push("stroke");
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      rects.push({
        x: transformX(x),
        y: transformY(y),
        w: w * state.sx,
        h: h * state.sy,
        fillStyle: typeof state.fillStyle === "object" ? "<grad>" : state.fillStyle,
      });
      ops.push("fillRect");
    },
    strokeRect: () => undefined,
    clearRect: () => undefined,
    drawImage: () => {
      ops.push("drawImage");
    },
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    measureText: (txt: string) => {
      const m = String(state.font || "").match(/(\d+(?:\.\d+)?)px/);
      const px = m ? Number(m[1]) : 24;
      return { width: String(txt || "").length * px * 0.56 } as TextMetrics;
    },
    fillText: (txt: string, x: number, y: number) => {
      texts.push({
        text: String(txt),
        x: transformX(x),
        y: transformY(y),
        fillStyle: state.fillStyle,
      });
      ops.push(`fillText:${txt}@${Math.round(transformX(x))},${Math.round(transformY(y))}`);
    },
    strokeText: (txt: string, x: number, y: number) => {
      texts.push({
        text: String(txt),
        x: transformX(x),
        y: transformY(y),
      });
      ops.push(`strokeText:${txt}`);
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, rects, texts, ops };
}

function makeFakeImage(w = 1280, h = 720): HTMLImageElement {
  return { naturalWidth: w, naturalHeight: h, width: w, height: h } as unknown as HTMLImageElement;
}

describe("P4.2 — Connected Narrative Chain, Geo Transition Bridges & 3-Second Decisive Stat Flashcard", () => {
  it("1. buildGeographicTransitionBridge supports fr/en/ar, omits identical or missing locations, and obeys LOT-2 anti-filler rules", () => {
    const teheranBeat = {
      text: "À Téhéran, les exportations pétrolières ralentissent cette semaine.",
      geoAnchor: "À Téhéran",
    };
    const moscouBeat = {
      text: "À Moscou, le ministère de l'Énergie ajuste ses volumes d'exportation.",
      geoAnchor: "À Moscou",
    };

    const bridgeFr = buildGeographicTransitionBridge(teheranBeat, moscouBeat, "fr");
    assert.equal(bridgeFr, "De Téhéran à Moscou");
    assert.ok(!/\b(?:en effet|par ailleurs|il est a noter)\b/i.test(bridgeFr!));

    const bridgeEn = buildGeographicTransitionBridge(
      { text: "In Tehran, crude shipments slowed.", geoAnchor: "In Tehran" },
      { text: "In Moscow, energy officials updated output quotas.", geoAnchor: "In Moscow" },
      "en"
    );
    assert.equal(bridgeEn, "From Tehran to Moscow");

    const bridgeAr = buildGeographicTransitionBridge(
      { text: "في طهران، تراجعت شحنات النفط هذا الأسبوع." },
      { text: "في موسكو، عدلت الوزارة حصص التصدير." },
      "ar"
    );
    assert.equal(bridgeAr, "من طهران إلى موسكو");

    // Identical locations (including cross-spelling) MUST return undefined
    assert.equal(
      buildGeographicTransitionBridge(
        { text: "À Paris, le budget est examiné." },
        { text: "In Paris, lawmakers vote tonight.", geoAnchor: "In Paris" },
        "fr"
      ),
      undefined
    );
    assert.equal(
      buildGeographicTransitionBridge(teheranBeat, { text: "In Tehran, talks resume." }, "en"),
      undefined
    );

    // Missing location MUST return undefined
    assert.equal(
      buildGeographicTransitionBridge(
        { text: "Un rapport technique annuel est publié ce matin." },
        moscouBeat,
        "fr"
      ),
      undefined
    );

    // Never duplicates currentBeat's opening sentence
    assert.equal(
      buildGeographicTransitionBridge(
        teheranBeat,
        { text: "De Téhéran à Moscou, les discussions reprennent ce mardi." },
        "fr"
      ),
      undefined
    );
  });

  it("2. extractVerifiedKeyStatCard extracts grounded metrics with source and returns undefined when no grounded stat exists", () => {
    const dossier = buildTraceableResearchDossier({
      title: "Fret maritime en mer Rouge",
      publisher: "Reuters",
      pubdate: "2026-12-15T08:00:00Z",
      facts: [
        {
          id: "f-stat-1",
          fact: "En mer Rouge, le coût du conteneur grimpe de 28 % sur les routes Asie-Europe.",
          number: "28 %",
          sourceId: "src-primary",
          sourceTitle: "Fret maritime en mer Rouge",
        },
      ],
    });

    const statCard = extractVerifiedKeyStatCard({
      text: "En mer Rouge, le coût du conteneur grimpe de 28 % sur les routes Asie-Europe.",
      facts: dossier.facts,
      dossier,
    });
    assert.ok(statCard);
    assert.equal(statCard.value, "28 %");
    assert.ok(statCard.label.length >= 4 && statCard.label.length <= 44);
    assert.equal(statCard.source, "Reuters");

    // Compact unit normalization on billion figures preserves exact value digits
    const billionStat = extractVerifiedKeyStatCard({
      text: "À Paris, la SNCF engage 1,8 milliard d'euros pour moderniser trois lignes régionales.",
      sourceLabel: "Les Échos",
    });
    assert.ok(billionStat);
    assert.equal(billionStat.value, "1,8 Md€");
    assert.equal(billionStat.source, "Les Échos");

    // Zero grounded metric -> strictly returns undefined (LOT-2)
    const noStat = extractVerifiedKeyStatCard({
      text: "À Bruxelles, les ministres européens poursuivent leurs consultations diplomatiques aujourd'hui.",
      facts: [
        {
          id: "f-no-num",
          fact: "Les ministres européens poursuivent leurs consultations diplomatiques sans chiffrage publié.",
        },
      ],
    });
    assert.equal(noStat, undefined);

    // buildDirectorCueForSegment integrates impactTag, keyStatCard, geoBridge and passes zod schema
    const cue = buildDirectorCueForSegment({
      segmentText: "En mer Rouge, le coût du conteneur grimpe de 28 % cette semaine.",
      role: "WHAT_HAPPENED",
      factIds: ["f-stat-1"],
      dossier,
      category: "Économie",
      previousBeat: { text: "À Francfort, la BCE abaisse ses taux directeurs." },
    });
    segmentDirectorCueSchema.parse(cue);
    assert.equal(cue.impactTag, "MARCHÉS");
    assert.equal(cue.keyStatCard?.value, "28 %");
    assert.equal(cue.geoBridge, "De Francfort à la mer Rouge");
  });

  it("3. inferEditorialImpactTag & assembleDailyEdition build grounded closingSynthesis and cross-story geoBridges", async () => {
    assert.equal(
      inferEditorialImpactTag({ text: "Des frappes de drones visent le réseau électrique d'Odessa." }),
      "ESCALADE MILITAIRE"
    );
    assert.equal(
      inferEditorialImpactTag({ text: "Les cours du pétrole grimpent face aux tensions sur les barils." }),
      "CHOC ÉNERGÉTIQUE"
    );
    assert.equal(
      inferEditorialImpactTag({ text: "Le parlement adopte une réforme institutionnelle après le vote." }),
      "BASCULE POLITIQUE"
    );
    assert.equal(
      inferEditorialImpactTag({ text: "L'Union européenne impose des audits aux modèles d'IA et puces." }),
      "TECH & DÉFENSE"
    );
    assert.equal(
      inferEditorialImpactTag({ text: "La BCE réduit ses taux face au repli des marchés." }),
      "MARCHÉS"
    );

    assert.equal(
      buildGroundedClosingSynthesis({ impactTags: ["MARCHÉS", "CHOC ÉNERGÉTIQUE"], storyCount: 2 }),
      undefined,
      "Closing synthesis requires >= 3 stories"
    );

    const stories: RankedNewsItem[] = [
      {
        id: "p42-s1",
        title: "Ukraine : des frappes de drones touchent le réseau énergétique à Odessa",
        link: "https://www.reuters.com/world/p42-s1",
        pubDate: "2026-12-16T07:00:00Z",
        source: "Reuters",
        category: "international",
        broadcastCategory: "International",
        score: 98,
        sourceCount: 3,
        reason: "Alerte énergie",
        text: "À Odessa, quatorze drones ont visé des sous-stations électriques stratégiques ce mardi matin selon les autorités locales. Les coupures d'électricité touchent 38 000 foyers dans la région portuaire selon l'opérateur régional. Des équipes techniques rétablissent les lignes prioritaires avant la tombée de la nuit.",
      },
      {
        id: "p42-s2",
        title: "Francfort : la BCE abaisse son taux directeur à 2,75 %",
        link: "https://www.reuters.com/world/p42-s2",
        pubDate: "2026-12-16T08:00:00Z",
        source: "AFP",
        category: "economie",
        broadcastCategory: "Économie",
        score: 94,
        sourceCount: 3,
        reason: "Politique monétaire",
        text: "À Francfort, la Banque centrale européenne réduit son taux directeur de 25 points de base à 2,75 % jeudi pour soutenir l'activité. L'ajustement répond à un recul de 0,4 % du crédit industriel en zone euro selon les dernières données officielles publiées ce matin. Les banques révisent leurs grilles de financement dès ce mois-ci.",
      },
      {
        id: "p42-s3",
        title: "Bruxelles : le Parlement vote des audits pour les grands modèles d'IA",
        link: "https://www.reuters.com/world/p42-s3",
        pubDate: "2026-12-16T09:00:00Z",
        source: "Euractiv",
        category: "europe",
        broadcastCategory: "Europe",
        score: 90,
        sourceCount: 2,
        reason: "Régulation numérique",
        text: "À Bruxelles, le Parlement valide des audits obligatoires de sécurité pour les grands modèles d'intelligence artificielle déployés en Europe. Les groupes concernés risquent jusqu'à 3 % de chiffre d'affaires mondial en cas d'infraction documentée par le régulateur. Les contrôles débutent officiellement sous six mois.",
      },
    ];

    const assembly = await assembleDailyEdition({
      stories,
      brand: defaultBrands[0],
      broadcastStyle: "TOP_5_24H",
      generateStory: async (story, baseConfig, _idx, _total, storyOptions) =>
        generateManuscriptFromInput("web", { url: story.link }, baseConfig, {
          ...storyOptions,
          mediaProviders: [],
        }),
    });

    assert.equal(assembly.succeededCount, 3);
    assert.ok(assembly.generationRecord);

    // Cross-story geoBridges wired cleanly across stories
    const tabs = assembly.generationRecord!.data;
    assert.equal(tabs[1].manuscript.segments[0].directorCue?.geoBridge, "D'Odessa à Francfort");
    assert.equal(tabs[2].manuscript.segments[0].directorCue?.geoBridge, "De Francfort à Bruxelles");

    // Grounded closingSynthesis strictly reflects actual covered impactTag categories without filler
    const synthesis = assembly.generationRecord!.edition?.closingSynthesis;
    assert.ok(synthesis);
    assert.ok(!/restez connect|abonnez|merci de nous avoir suivis/i.test(synthesis!));
    assert.match(synthesis!, /escalade militaire/i);
    assert.match(synthesis!, /marchés/i);
    assert.equal(
      tabs[tabs.length - 1].manuscript.meta.closingSynthesis,
      synthesis
    );
  });

  it("4. 3-second Decisive Stat Flashcard & impactTag render deterministically only inside [0.30, 0.70] in non-overlapping broadcast-split & classic-bottom rects", () => {
    // Pure motion curve boundaries
    assert.equal(computeKeyStatFlashcardMotion(0.15).alpha, 0);
    assert.equal(computeKeyStatFlashcardMotion(0.15).visible, false);
    assert.equal(computeKeyStatFlashcardMotion(0.30).alpha, 0);
    assert.equal(computeKeyStatFlashcardMotion(0.50).alpha, 1);
    assert.equal(computeKeyStatFlashcardMotion(0.50).slideOffsetY, 0);
    assert.equal(computeKeyStatFlashcardMotion(0.70).alpha, 0);
    assert.equal(computeKeyStatFlashcardMotion(0.85).alpha, 0);
    assert.equal(computeKeyStatFlashcardMotion(0.85).visible, false);

    // Exact designated geometry at 1080x1920
    const splitRect = getKeyStatFlashcardRect(1080, 1920, "broadcast-split");
    assert.deepEqual(splitRect, { x: 610, y: 1075, width: 395, height: 160, right: 1005, bottom: 1235 });
    const classicRect = getKeyStatFlashcardRect(1080, 1920, "classic-bottom");
    assert.deepEqual(classicRect, { x: 64, y: 315, width: 396, height: 160, right: 460, bottom: 475 });

    const splitGrid = getBroadcastSplitGrid(1080, 1920);
    const classicGrid = getSocialSafeZoneGrid(1080, 1920);

    const seg: SegmentType = {
      id: "p42-render-seg",
      type: "segment",
      mood: "dramatic",
      style: "bottom",
      cameraMovement: "zoom-in",
      category: "Économie",
      storyNumber: 2,
      text: "À Francfort, la BCE réduit son taux directeur à 2,75 %.",
      start: 0,
      end: 10,
      mainMedia: {
        provider: "wikimedia",
        mediaId: "bce-frankfurt",
        url: "https://example.org/bce-frankfurt.jpg",
        mediaType: "image",
        license: "CC BY 4.0",
        attribution: "Wikimedia Commons • Archive BCE • CC BY 4.0",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Eurotower.jpg",
        editorialUseAllowed: true,
      },
      directorCue: {
        geoAnchor: "À Francfort",
        impactTag: "CHOC ÉNERGÉTIQUE",
        keyStatCard: {
          value: "2,75 %",
          label: "Taux de dépôt abaissé par la BCE",
          source: "Reuters",
        },
        kineticWords: ["Francfort", "BCE", "2,75 %"],
        rhythmPattern: "impact-stat",
      },
    };

    const splitManuscript: ProcessedManuscript = {
      meta: {
        title: "BCE : taux à 2,75 %",
        pubdate: "2026-12-16T08:00:00Z",
        broadcastStyle: "TOP_5_24H",
      },
      segments: [seg],
      media: [],
    };
    const { timelineSpec } = buildTimelineSpecFromManuscripts([splitManuscript]);
    const loadedImages = new Map<string, HTMLImageElement | null>([
      ["https://example.org/bce-frankfurt.jpg", makeFakeImage(1280, 720)],
    ]);
    const brandLogo = makeFakeImage(200, 60);

    // A) broadcast-split OUTSIDE active window (progress = 0.15 => t = 1.5s) -> card hidden
    const splitEarlyRec = makeMockCanvas(1080, 1920);
    const splitEarlyRes = renderFrameAtTime(splitEarlyRec.ctx, {
      timeSec: 1.5,
      manuscripts: [splitManuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      loadedImages,
      brandLogoImage: brandLogo,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "broadcast-split",
    });
    assert.equal(splitEarlyRes?.keyStatCardRender?.alpha, 0);
    assert.equal(splitEarlyRes?.keyStatCardRender?.rendered, false);
    assert.equal(splitEarlyRec.texts.some((t) => t.text === "2,75 %"), false);

    // B) broadcast-split LATE outside window (progress = 0.85 => t = 8.5s) -> card hidden
    const splitLateRec = makeMockCanvas(1080, 1920);
    const splitLateRes = renderFrameAtTime(splitLateRec.ctx, {
      timeSec: 8.5,
      manuscripts: [splitManuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      loadedImages,
      brandLogoImage: brandLogo,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "broadcast-split",
    });
    assert.equal(splitLateRes?.keyStatCardRender?.alpha, 0);
    assert.equal(splitLateRes?.keyStatCardRender?.rendered, false);
    assert.equal(splitLateRec.texts.some((t) => t.text === "2,75 %"), false);

    // C) broadcast-split INSIDE active window (progress = 0.50 => t = 5.0s) -> rendered & preview/export identical
    const splitMidPreview = makeMockCanvas(1080, 1920);
    const splitMidExport = makeMockCanvas(1080, 1920);
    const splitMidRes = renderFrameAtTime(splitMidPreview.ctx, {
      timeSec: 5.0,
      manuscripts: [splitManuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      loadedImages,
      brandLogoImage: brandLogo,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "broadcast-split",
    });
    renderFrameAtTime(splitMidExport.ctx, {
      timeSec: 5.0,
      manuscripts: [splitManuscript],
      timelineSpec,
      width: 1080,
      height: 1920,
      loadedImages,
      brandLogoImage: brandLogo,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "broadcast-split",
    });
    assert.deepEqual(splitMidPreview.ops, splitMidExport.ops);
    assert.equal(splitMidRes?.keyStatCardRender?.rendered, true);
    assert.equal(splitMidRes?.keyStatCardRender?.alpha, 1);
    assert.deepEqual(splitMidRes?.keyStatCardRender?.rect, splitRect);

    // Card background & text sit inside [610..1005, 1075..1235], clear of subtitles & attribution pill
    assert.ok(
      splitMidPreview.rects.some(
        (r) =>
          r.fillStyle === "rgba(11, 15, 25, 0.92)" &&
          r.x === 610 &&
          r.y === 1075 &&
          r.w === 395 &&
          r.h === 160
      )
    );
    const statValueDraw = splitMidPreview.texts.find((t) => t.text === "2,75 %");
    assert.ok(statValueDraw);
    assert.ok(statValueDraw.x >= 610 && statValueDraw.x <= 1005);
    assert.ok(statValueDraw.y >= 1075 && statValueDraw.y <= 1235);
    assert.ok(splitRect.y > splitGrid.subtitleZone.bottom);
    assert.ok(splitRect.bottom < splitGrid.attributionPos.y);

    // Impact tag pill in top safe header (y: 92..144) & no text spills past y >= 1700
    const impactDraw = splitMidPreview.texts.find((t) => t.text === "CHOC ÉNERGÉTIQUE");
    assert.ok(impactDraw);
    assert.ok(impactDraw.y >= 92 && impactDraw.y <= 144);
    assert.ok(splitMidPreview.texts.every((t) => t.y < splitGrid.bottomClearTopY));

    // D) classic-bottom INSIDE active window (progress = 0.50 => t = 5.0s)
    const classicManuscript: ProcessedManuscript = {
      meta: { title: "BCE classique", pubdate: "2026-12-16T08:00:00Z" },
      segments: [seg],
      media: [],
    };
    const classicTimeline = buildTimelineSpecFromManuscripts([classicManuscript]).timelineSpec;
    const classicMidRec = makeMockCanvas(1080, 1920);
    const classicMidRes = renderFrameAtTime(classicMidRec.ctx, {
      timeSec: 5.0,
      manuscripts: [classicManuscript],
      timelineSpec: classicTimeline,
      width: 1080,
      height: 1920,
      loadedImages,
      brandLogoImage: brandLogo,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "classic-bottom",
    });
    assert.equal(classicMidRes?.keyStatCardRender?.rendered, true);
    assert.equal(classicMidRes?.keyStatCardRender?.alpha, 1);
    assert.deepEqual(classicMidRes?.keyStatCardRender?.rect, classicRect);
    assert.ok(classicRect.y > classicGrid.topHeader.bottom);
    assert.ok(classicRect.bottom < classicGrid.subtitleZone.top);
    assert.ok(classicMidRec.texts.every((t) => t.x <= classicGrid.maxContentRightX + 2));

    // Classic-bottom outside window (progress = 0.15 & 0.85) -> alpha === 0 & not rendered
    const classicEarlyRec = makeMockCanvas(1080, 1920);
    const classicEarlyRes = renderFrameAtTime(classicEarlyRec.ctx, {
      timeSec: 1.5,
      manuscripts: [classicManuscript],
      timelineSpec: classicTimeline,
      width: 1080,
      height: 1920,
      loadedImages,
      sceneCache: createSceneGeometryCache(),
      editorialLayoutMode: "classic-bottom",
    });
    assert.equal(classicEarlyRes?.keyStatCardRender?.alpha, 0);
    assert.equal(classicEarlyRes?.keyStatCardRender?.rendered, false);
    assert.equal(classicEarlyRec.texts.some((t) => t.text === "2,75 %"), false);
  });
});
