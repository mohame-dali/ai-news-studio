import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  analyzeEditorialResearch,
  buildDirectorCueForSegment,
  buildTraceableResearchDossier,
} from "./editorialIntelligence";
import { generateScriptFromCombinedResearch } from "./articleGenerator";
import { assembleDailyEdition } from "./editionBuilder";
import { routeSemanticSceneForSegment } from "./mediaFit";
import {
  clampConciseKickerWords,
  sanitizeSceneForCaptionParity,
} from "@/scenes/renderSpec";
import {
  buildSceneRenderContext,
  createSceneGeometryCache,
  renderVisualSceneFrame,
  resolveSceneFromSegment,
} from "@/scenes/registry";
import {
  computeTabScriptFingerprint,
  isTabApprovalValid,
} from "./scriptFingerprint";
import { applyTabEditorialStatus } from "./storage";
import {
  layeredIllustrationSceneSchema,
  manuscriptSchema,
  offlineMapSceneSchema,
  quoteSceneSchema,
  segmentDirectorCueSchema,
  segmentSchema,
  type RankedNewsItem,
  type SegmentType,
  type Tab,
  type TranscriptDossier,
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

function createRecordingCanvasContext(): CanvasRenderingContext2D {
  const noop = () => {};
  const ctx = {
    font: "16px sans-serif",
    fillStyle: "#000",
    strokeStyle: "#000",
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
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    arc: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    fillText: noop,
    strokeText: noop,
    fillRect: noop,
    clearRect: noop,
    drawImage: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: (text: string) => {
      const match = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
      const px = match ? Number(match[1]) : 16;
      return { width: text.length * px * 0.56 } as TextMetrics;
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

describe("P3.4 Pro Broadcast Script Writer & Structured Director Cues", () => {
  test("1. buildDirectorCueForSegment extracts kinetic words, grounded geoAnchor/mapFocus, pressCard, and pullQuote", () => {
    const dossier = buildTraceableResearchDossier({
      title: "Ukraine : des frappes de drones russes visent le réseau électrique de Tcherniïv",
      publisher: "Reuters",
      pubdate: "2026-03-18T09:30:00Z",
      facts: [
        {
          id: "f-1",
          fact: "À Tcherniïv, quatorze drones lancés depuis la Russie ont coupé le courant pour 42 000 foyers.",
          where: "Tcherniïv",
          when: "18 mars 2026",
          number: "42 000",
          sourceId: "src-primary",
          sourceTitle: "Ukraine : des frappes de drones russes visent le réseau électrique de Tcherniïv",
        },
        {
          id: "f-2",
          fact: "Le gouverneur Viacheslav Chaus a indiqué : « Les équipes d'urgence rétablissent les lignes prioritaires avant la nuit. »",
          who: "Viacheslav Chaus",
          quote: "Les équipes d'urgence rétablissent les lignes prioritaires avant la nuit.",
          sourceId: "src-primary",
        },
      ],
    });

    const leadCue = buildDirectorCueForSegment({
      segmentText:
        "En Ukraine, quatorze drones lancés depuis la Russie frappent le réseau de Tcherniïv ce mardi.",
      role: "WHAT_HAPPENED",
      factIds: ["f-1"],
      sourceIds: ["src-primary"],
      dossier,
    });

    segmentDirectorCueSchema.parse(leadCue);
    assert.equal(leadCue.rhythmPattern, "geo-lead");
    assert.ok(leadCue.kineticWords.length >= 1 && leadCue.kineticWords.length <= 3);
    assert.ok(leadCue.kineticWords.every((w) => w.split(/\s+/).length <= 2));

    assert.ok(leadCue.geoAnchor);
    assert.ok(leadCue.mapFocus);
    assert.equal(leadCue.mapFocus.locationLabel, "TCHERNIÏV");
    assert.equal(leadCue.mapFocus.countryOrRegion, "Ukraine");
    assert.equal(leadCue.mapFocus.routeTarget, "MOSCOU");

    assert.ok(leadCue.pressCard);
    assert.equal(leadCue.pressCard.publisher, "Reuters");
    assert.match(leadCue.pressCard.dateLabel, /2026/);
    assert.ok(leadCue.pressCard.highlightWords.length >= 2 && leadCue.pressCard.highlightWords.length <= 5);
    for (const hw of leadCue.pressCard.highlightWords) {
      assert.ok(
        leadCue.pressCard.headline.toLowerCase().includes(hw.toLowerCase()),
        `Highlight word "${hw}" must appear verbatim in headline`
      );
    }

    const quoteCue = buildDirectorCueForSegment({
      segmentText: "Le gouverneur régional appelle les habitants à préserver la chaleur.",
      role: "QUOTES",
      factIds: ["f-2"],
      sourceIds: ["src-primary"],
      dossier,
    });
    assert.equal(quoteCue.rhythmPattern, "quote-proof");
    assert.ok(quoteCue.pullQuote);
    assert.equal(
      quoteCue.pullQuote.quote,
      "Les équipes d'urgence rétablissent les lignes prioritaires avant la nuit."
    );
    assert.equal(quoteCue.pullQuote.speaker, "Viacheslav Chaus");

    const osloCue = buildDirectorCueForSegment({
      segmentText: "À Oslo, le parlement vote une enveloppe énergétique d'urgence.",
      role: "HOOK",
      dossier: buildTraceableResearchDossier({
        title: "Norvège : vote budgétaire à Oslo",
        publisher: "AFP",
        pubdate: "2026-03-19T12:00:00Z",
        facts: [{ id: "f-oslo", fact: "À Oslo, le parlement adopte une aide de 3,2 milliards d'euros." }],
      }),
    });
    assert.equal(osloCue.mapFocus?.locationLabel, "OSLO");
    assert.equal(osloCue.mapFocus?.countryOrRegion, "Norvège");
  });

  test("2. Zero hallucinated metadata: omits pressCard when date/publisher/headline is missing and omits ungrounded or rejected pullQuotes", () => {
    // No pubdate provided anywhere -> buildTraceableResearchDossier must NOT spoof sources[0].publishedAt
    const undatedDossier = buildTraceableResearchDossier({
      title: "Incident portuaire majeur",
      publisher: "Rédaction",
      facts: [
        { id: "f-u1", fact: "Un cargo a heurté le quai principal à l'aube sans faire de blessés." },
      ],
      youtubeDossier: {
        videoId: "yt-p34-1",
        watchUrl: "https://www.youtube.com/watch?v=yt-p34-1",
        title: "Analyse vidéo",
        channelTitle: "Chaîne Test",
        language: "fr",
        reviewed: true,
        fetchedAt: "2026-03-18T10:00:00Z",
        fullText: "Texte complet.",
        claims: [
          {
            id: "c-rej",
            claimText: "Le port fermera définitivement pendant six mois selon des rumeurs.",
            resolution: {
              status: "rejected",
              materialToCentralClaim: false,
              contradictsVerifiedSource: true,
              reason: "Décalé par les faits officiels",
            },
          },
        ],
        claimsRequiringVerification: [],
        directQuotes: [],
        opinions: [],
      } as TranscriptDossier,
    });

    assert.equal(undatedDossier.sources[0].publishedAt, undefined);

    const cueMissingDate = buildDirectorCueForSegment({
      segmentText: "Un cargo a heurté le quai principal à l'aube sans faire de blessés.",
      role: "WHAT_HAPPENED",
      factIds: ["f-u1"],
      dossier: undatedDossier,
      quoteOnBeat: {
        quote: "Le port fermera définitivement pendant six mois selon des rumeurs.",
        speaker: "Internaute",
      },
    });

    assert.equal(cueMissingDate.pressCard, undefined);
    assert.equal(cueMissingDate.pullQuote, undefined);

    // Even with a valid publisher and headline, missing publishedAt still omits pressCard
    const datelessPressDossier = buildTraceableResearchDossier({
      title: "Accord industriel signé dans la filière hydrogène",
      publisher: "Les Échos",
      facts: [{ id: "f-d1", fact: "Trois groupes européens mutualisent leurs électrolyseurs." }],
    });
    assert.equal(datelessPressDossier.sources[0].publishedAt, undefined);
    const cueNoDate = buildDirectorCueForSegment({
      segmentText: "Trois groupes européens mutualisent leurs électrolyseurs.",
      role: "WHAT_HAPPENED",
      dossier: datelessPressDossier,
    });
    assert.equal(cueNoDate.pressCard, undefined);
  });

  test("3. clampConciseKickerWords and sanitizeSceneForCaptionParity preserve world kicker and enforce <= 3 short kinetic bursts", () => {
    const worldKicker = "GÉOPOLITIQUE • 24 HEURES DANS LE MONDE";
    assert.equal(clampConciseKickerWords(worldKicker, 6), worldKicker);

    const spoken = "À Kyiv, la défense aérienne intercepte dix-huit missiles avant l'aube.";
    const sanitized = sanitizeSceneForCaptionParity(
      {
        type: "kinetic-type",
        provenance: "ORIGINAL_GRAPHIC",
        kicker: worldKicker,
        headline: "À Kyiv, la défense aérienne intercepte dix-huit missiles avant l'aube.",
        highlightWords: [
          "Kyiv",
          "18 missiles",
          "défense aérienne intercepte",
          "À Kyiv, la défense aérienne",
          "Aube",
        ],
        alignment: "center",
      },
      spoken
    );

    assert.equal(sanitized.type, "kinetic-type");
    assert.equal(sanitized.kicker, worldKicker);
    assert.equal(sanitized.headline, "");
    assert.deepEqual(sanitized.highlightWords, ["Kyiv", "18 missiles", "Aube"]);
  });

  test("4. routeSemanticSceneForSegment maps directorCue.mapFocus -> offline-map and pressCard -> VERIFIED_PRESS layered-illustration (never automatic whiteboard)", () => {
    const mapScene = routeSemanticSceneForSegment({
      caption: "La tension monte autour du détroit stratégique.",
      title: "Alerte maritime",
      slotType: "QUOI",
      storyFormat: "DAILY_NEWS",
      isBreakingLimitedUpdate: true,
      directorCue: {
        geoAnchor: "En Norvège",
        kineticWords: ["Oslo", "Détroit", "Alerte"],
        mapFocus: {
          locationLabel: "OSLO",
          countryOrRegion: "Norvège",
          routeTarget: "Moscou",
        },
        rhythmPattern: "geo-lead",
      },
    });
    assert.ok(mapScene);
    offlineMapSceneSchema.parse(mapScene);
    assert.equal(mapScene.type, "offline-map");
    assert.equal(mapScene.placeName, "OSLO");
    assert.equal(mapScene.secondaryLabel, "Moscou");

    // Press card in DAILY_NEWS / breaking mode -> layered-illustration VERIFIED_PRESS, never whiteboard
    const pressScene = routeSemanticSceneForSegment({
      caption: "Les discussions commerciales reprennent sous la pression des tarifs.",
      title: "Sommet commercial",
      slotType: "POURQUOI",
      storyFormat: "DAILY_NEWS",
      isBreakingLimitedUpdate: true,
      directorCue: {
        kineticWords: ["Tarifs", "Accord", "Douanes"],
        pressCard: {
          publisher: "Financial Times",
          dateLabel: "18 mars 2026",
          headline: "Tarifs douaniers : les négociations s'ouvrent sous tension",
          highlightWords: ["Tarifs", "douaniers", "négociations"],
        },
        rhythmPattern: "context-bridge",
      },
    });
    assert.ok(pressScene);
    assert.notEqual(pressScene.type, "whiteboard");
    layeredIllustrationSceneSchema.parse(pressScene);
    assert.equal(pressScene.type, "layered-illustration");
    assert.equal(pressScene.provenance, "VERIFIED_PRESS");
    assert.equal(pressScene.sourceLabel, "Financial Times");
    const badgeLayer = pressScene.layers.find((l) => l.shape === "badge");
    assert.equal(badgeLayer?.label, "Financial Times · 18 mars 2026");
    const highlightTags = pressScene.layers.filter((l) => l.shape === "caption-tag");
    assert.ok(highlightTags.length >= 2);
    assert.ok(highlightTags.every((l) => l.color === "#FACC15"));

    // Pull quote on beat -> quote scene
    const pullQuoteScene = routeSemanticSceneForSegment({
      caption: "Le ministre précise le calendrier budgétaire.",
      slotType: "QUOI",
      storyFormat: "DAILY_NEWS",
      directorCue: {
        kineticWords: ["Budget", "Calendrier"],
        pullQuote: {
          quote: "Chaque euro engagé sera contrôlé trimestriellement.",
          speaker: "Ministre du Budget",
          sourceLabel: "Reuters",
        },
        rhythmPattern: "quote-proof",
      },
    });
    assert.ok(pullQuoteScene);
    quoteSceneSchema.parse(pullQuoteScene);
    assert.equal(pullQuoteScene.type, "quote");
    assert.equal(pullQuoteScene.provenance, "VERIFIED_PRESS");
  });

  test("5. Backward compatibility: legacy segments without directorCue validate and render deterministically", () => {
    const legacySegmentInput: SegmentType = {
      id: "legacy-1",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "La réforme des tarifs ferroviaires entre en vigueur le 1er avril 2026.",
      texts: [
        {
          type: "text",
          line_id: 1,
          text: "La réforme des tarifs ferroviaires entre en vigueur le 1er avril 2026.",
          who: "default",
          start: 0,
          end: 4,
          displayText: "La réforme des tarifs ferroviaires entre en vigueur le 1er avril 2026.",
        },
      ],
      start: 0,
      end: 4,
    };

    const parsedSeg = segmentSchema.parse(legacySegmentInput);
    assert.equal(parsedSeg.directorCue, undefined);

    const parsedManuscript = manuscriptSchema.parse({
      meta: {
        title: "Tarifs ferroviaires",
        pubdate: "2026-03-18T10:00:00Z",
        byline: "Rédaction AI News Studio",
      },
      segments: [legacySegmentInput],
      media: [],
    });
    assert.equal(parsedManuscript.segments.length, 1);

    const resolvedScene = resolveSceneFromSegment(parsedSeg, {
      cleanCaption: parsedSeg.text || "",
      hasRealExternalMedia: false,
      title: "Tarifs ferroviaires",
    });
    assert.ok(resolvedScene);

    const ctx2d = createRecordingCanvasContext();
    const renderCtx = buildSceneRenderContext({
      segmentId: "legacy-1",
      segment: parsedSeg,
      width: 1080,
      height: 1920,
      currentTime: 1.5,
      segmentStart: 0,
      segmentEnd: 4,
      cleanCaption: parsedSeg.text || "",
      cache: createSceneGeometryCache(),
    });
    renderVisualSceneFrame(ctx2d, resolvedScene, renderCtx);
  });

  test("6. End-to-end assembleDailyEdition with >= 2 International stories sets worldRoundupKicker, cold-open kicker, and directorCue on segments", async () => {
    const stories: RankedNewsItem[] = [
      {
        id: "intl-ukr",
        title: "Ukraine : frappes massives de drones sur le réseau électrique de Kharkiv",
        link: "https://example.org/ukraine-kharkiv",
        source: "Reuters",
        pubDate: "2026-03-18T08:00:00Z",
        category: "international",
        broadcastCategory: "International",
        score: 96,
        text:
          "En Ukraine, une attaque nocturne de vingt-quatre drones russes a endommagé trois sous-stations électriques à Kharkiv ce mercredi matin. " +
          "Les autorités municipales indiquent que 65 000 foyers sont privés de chauffage tandis que les équipes techniques déploient des générateurs d'urgence. " +
          "Le président ukrainien Volodymyr Zelensky réclame de nouveaux systèmes antiaériens aux partenaires européens avant la fin du mois.",
      },
      {
        id: "intl-nor",
        title: "Norvège : Oslo renforce la surveillance sous-marine en mer du Nord",
        link: "https://example.org/oslo-mer-du-nord",
        source: "AFP",
        pubDate: "2026-03-18T09:15:00Z",
        category: "international",
        broadcastCategory: "International",
        score: 92,
        text:
          "À Oslo, le ministère de la Défense annonce le déploiement de quatre navires patrouilleurs supplémentaires en mer du Nord dès cette semaine. " +
          "La décision vise à protéger les gazoducs et les câbles de télécommunication après le passage répété de navires russes non identifiés. " +
          "Un budget de 420 millions d'euros est affecté aux capteurs acoustiques sous-marins pour 2026.",
      },
    ];

    const editionResult = await withOfflineFetch(() =>
      assembleDailyEdition({
        stories,
        durationOption: "standard",
        editionTitle: "Édition Monde P3.4",
      })
    );

    assert.equal(editionResult.succeededCount, 2);
    assert.ok(editionResult.generationRecord);
    assert.equal(
      editionResult.generationRecord.edition?.worldRoundupKicker,
      "GÉOPOLITIQUE • 24 HEURES DANS LE MONDE"
    );

    const tabs = editionResult.generationRecord.data;
    assert.equal(tabs.length, 2);

    const storyOneHook = tabs[0].manuscript.segments.find((s) => s.slotType === "HOOK");
    assert.ok(storyOneHook);
    assert.equal(storyOneHook.scene?.type, "kinetic-type");
    assert.equal(storyOneHook.scene?.kicker, "GÉOPOLITIQUE • 24 HEURES DANS LE MONDE");

    for (const tab of tabs) {
      for (const beat of tab.editorialIntelligence?.reasoning.narrativePlan.beats || []) {
        assert.ok(beat.directorCue, "Each planned beat must carry a directorCue");
        segmentDirectorCueSchema.parse(beat.directorCue);
      }
      for (const seg of tab.manuscript.segments) {
        assert.ok(seg.directorCue, "Each generated segment must carry a directorCue");
        segmentDirectorCueSchema.parse(seg.directorCue);
      }
    }

    // Verify P0-C / P3.2 approval fingerprint contract stays intact when directorCue is present
    const [approvedTab] = applyTabEditorialStatus(tabs, 0, "approved", "Chef d'édition");
    const fp = computeTabScriptFingerprint(approvedTab);
    assert.ok(fp.length > 0);
    assert.equal(isTabApprovalValid(approvedTab).valid, true);
  });

  test("7. End-to-end generateScriptFromCombinedResearch attaches directorCue & verified pullQuote while rejecting unverified claims", async () => {
    const combinedTab: Tab = {
      storyId: "story-p34-combined",
      articleUrl: "https://example.org/oslo-accord",
      projectId: "proj-p34-combined",
      editorialStatus: "draft",
      category: "international",
      broadcastCategory: "International",
      durationOption: "standard",
      manuscript: {
        meta: { title: "Accord énergétique entre Oslo et Bruxelles" },
        segments: [],
        media: [],
      },
      originalArticle: {
        title: "Accord énergétique entre Oslo et Bruxelles",
        publisher: "Le Monde",
        pubdate: "2026-03-20T10:00:00Z",
        url: "https://example.org/oslo-accord",
        content:
          "À Oslo, la Norvège et l'Union européenne signent un corridor d'approvisionnement gazier sécurisé de 18 milliards de mètres cubes par an. " +
          "Ce mécanisme repose sur des contrats pluriannuels indexés sur les prix de gros européens pour stabiliser les factures des ménages.",
        importedAt: "2026-03-20T10:05:00Z",
        fetcherId: "web",
        accessStatus: "readable",
      },
      sourceMetadata: {
        facts: [
          {
            id: "cf-1",
            fact: "À Oslo, la Norvège et Bruxelles valident un corridor de 18 milliards de mètres cubes par an.",
            where: "Oslo",
            number: "18 milliards",
            sourceId: "src-primary",
          },
          {
            id: "cf-2",
            fact: "Le mécanisme est indexé sur les prix de gros européens pour stabiliser les factures des ménages.",
            sourceId: "src-primary",
          },
        ],
      },
      externalSources: [
        {
          id: "ext-off-1",
          title: "Communiqué officiel du ministère norvégien de l'Énergie",
          publisher: "Ministère de l'Énergie (Norvège)",
          url: "https://regjeringen.no/energy-2026",
          sourceKind: "official",
          publishedAt: "2026-03-20T09:00:00Z",
          facts: [
            {
              id: "cf-3",
              fact: "Les livraisons prioritaires démarrent le 1er mai 2026 vers les terminaux européens.",
              when: "1er mai 2026",
            },
          ],
        },
      ],
      youtubeDossier: {
        videoId: "yt-p34-combined",
        watchUrl: "https://www.youtube.com/watch?v=yt-p34-combined",
        title: "Décryptage énergétique",
        channelTitle: "Éco Europe",
        language: "fr",
        reviewed: true,
        fetchedAt: "2026-03-20T10:10:00Z",
        fullText: "Intervention analysée.",
        claims: [
          {
            id: "vc-1",
            claimText: "Les contrats sécurisent 15 % des importations hivernales européennes.",
            resolution: {
              status: "verified",
              materialToCentralClaim: true,
              contradictsVerifiedSource: false,
            },
          },
          {
            id: "rc-1",
            claimText: "Les prix vont chuter de 90 % dès demain matin.",
            resolution: {
              status: "rejected",
              materialToCentralClaim: false,
              contradictsVerifiedSource: true,
              reason: "Non vérifié",
            },
          },
        ],
        claimsRequiringVerification: [],
        directQuotes: [
          {
            quote: "Cet accord sécurise nos réserves avant le prochain hiver.",
            speaker: "Terje Aasland",
          },
        ],
        opinions: [],
      } as TranscriptDossier,
    };

    const result = await withOfflineFetch(() =>
      generateScriptFromCombinedResearch(combinedTab, {
        fetchMedia: false,
        includeOpinionQuotes: true,
      })
    );

    assert.ok(result.segments.length >= 3);
    for (const seg of result.segments) {
      assert.ok(seg.directorCue);
      segmentDirectorCueSchema.parse(seg.directorCue);
      assert.equal(
        (seg.text || "").toLowerCase().includes("chuter de 90 %"),
        false,
        "Rejected claim must remain excluded"
      );
    }

    const quoteSeg = result.segments.find((s) => s.narrativeRole === "QUOTES");
    assert.ok(quoteSeg);
    assert.ok(quoteSeg.directorCue?.pullQuote);
    assert.equal(quoteSeg.directorCue?.pullQuote?.speaker, "Terje Aasland");
  });
});
