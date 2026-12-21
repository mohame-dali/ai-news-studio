import type {
  AspectRatioPreset,
  BroadcastNewsCategory,
  EditorialCausalLink,
  EditorialImpactedGroup,
  GraphicMode,
  ImageBrief,
  ImageBriefMode,
  ImageFitCheck,
  ImageStylePreset,
  MediaCategory,
  MediaEvidenceEvaluation,
  MediaFitScore,
  MediaOrientation,
  NewsSceneSpec,
  PersistedExtractedFact,
  ResolvedStoryFormat,
  SegmentDirectorCue,
  SegmentSlotType,
  SegmentVisualRequirement,
  StoryVisualArchetype,
} from "@/types";
import { trimAtWordBoundary } from "@/lib/frenchSentenceUtils";
import {
  extractBigNumberFromText,
  extractVerifiedChartSpec,
  extractVerifiedTimelineSpec,
  type GeoPairMatch,
  type GeoTargetMatch,
  parseExplicitFrenchDatesFromText,
  resolveGeoContextFromText,
  resolveGeoPairFromText,
} from "@/lib/visualExtractors";
import {
  evaluateMediaCandidateEvidence,
  rankMediaCandidatesWithEvidence,
  selectBestCandidateWithDeduplication,
  type MediaEvidenceCandidateInput,
  type MediaEvidenceContext,
} from "@/lib/mediaIntelligence";
import {
  buildAffectedGroupsLayeredScene,
  buildMultiStepCausalWhiteboardScene,
  classifyStoryVisualArchetype,
  isGeoConflictIncidentText,
} from "@/lib/visualDirector";

export type { GeoPairMatch, GeoTargetMatch, MediaEvidenceCandidateInput, MediaEvidenceContext };
export {
  classifyStoryVisualArchetype,
  evaluateMediaCandidateEvidence,
  extractBigNumberFromText,
  extractVerifiedChartSpec,
  extractVerifiedTimelineSpec,
  rankMediaCandidatesWithEvidence,
  resolveGeoContextFromText,
  resolveGeoPairFromText,
  selectBestCandidateWithDeduplication,
};

const FIT_STOP_WORDS = new Set([
  "le", "la", "les", "un", "une", "des", "du", "de", "au", "aux",
  "et", "ou", "en", "dans", "sur", "pour", "par", "avec", "sans", "sous",
  "ce", "cet", "cette", "ces", "son", "sa", "ses", "leur", "leurs",
  "qui", "que", "quoi", "dont", "est", "sont", "ont", "fait", "faire",
  "plus", "moins", "tres", "bien", "apres", "avant", "selon", "comme",
  "the", "and", "for", "with", "from", "this", "that", "photo", "image",
  "video", "picture", "file", "wikimedia", "commons", "openverse", "unsplash", "pixabay",
]);

const LOW_FIT_PENALTY_RE =
  /\b(logo|icon|favicon|avatar|placeholder|clipart|watermark|sample|blank|mockup)\b/i;

function normalizeFitText(raw?: string | null): string {
  return (raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function tokenizeFitTerms(raw?: string | null): string[] {
  return normalizeFitText(raw)
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !FIT_STOP_WORDS.has(t) && !/^\d+$/.test(t));
}

export interface MediaFitCandidateInput {
  id?: string | number;
  mediaId?: string;
  url?: string;
  sourceUrl?: string;
  title?: string;
  description?: string;
  attribution?: string;
  author?: string;
  source?: string;
  width?: number;
  height?: number;
  editorialUseAllowed?: boolean;
  license?: string;
  licenseUrl?: string;
  type?: "image" | "video" | "map";
  mediaType?: "image" | "video";
  provider?: string;
  provenance?: string;
  generatedByAi?: boolean;
  imageSha256?: string;
  publishedAt?: string;
  capturedAt?: string;
  retrievedAt?: string;
  tags?: string[];
  locationHint?: string;
  mediaCategory?: MediaCategory;
  stylePreset?: ImageStylePreset;
  visualIntent?: ImageBriefMode;
}

export interface MediaFitContext {
  queryTokens?: string[];
  segmentText?: string;
  articleTitle?: string;
  orientation?: MediaOrientation;
  aspectRatio?: AspectRatioPreset;
  minWidth?: number;
  minHeight?: number;
  minScore?: number;
  stylePreset?: ImageStylePreset;
  visualIntent?: ImageBriefMode;
  facts?: PersistedExtractedFact[];
  visualRequirement?: SegmentVisualRequirement;
  requireVerifiedLicense?: boolean;
  requireDocumentaryProof?: boolean;
  strictDocumentaryOnly?: boolean;
  usedExactKeys?: ReadonlySet<string>;
  usedNearKeys?: ReadonlySet<string>;
  continuityEntities?: string[];
}

export function scoreMediaCandidateFit(
  candidate: MediaFitCandidateInput,
  context: MediaFitContext = {}
): MediaFitScore {
  const reasons: string[] = [];
  const editorialEligible = candidate.editorialUseAllowed !== false;
  const cleanUrl = (candidate.url || "").trim();

  if (!editorialEligible) {
    return {
      score: 0,
      accepted: false,
      keywordScore: 0,
      aspectScore: 0,
      resolutionScore: 0,
      editorialEligible: false,
      reasons: ["Droits éditoriaux restreints (editorialUseAllowed = false)."],
    };
  }

  if (!cleanUrl || cleanUrl.startsWith("data:image/svg+xml")) {
    return {
      score: 0,
      accepted: false,
      keywordScore: 0,
      aspectScore: 0,
      resolutionScore: 0,
      editorialEligible: true,
      reasons: ["URL média absente ou placeholder SVG non documentaire."],
    };
  }

  const queryTokenSet = new Set<string>([
    ...(context.queryTokens || []).flatMap((q) => tokenizeFitTerms(q)),
    ...tokenizeFitTerms(context.segmentText),
    ...tokenizeFitTerms(context.articleTitle),
  ]);
  const queryTokens = Array.from(queryTokenSet);

  const candidateCorpusRaw = [
    candidate.title || "",
    candidate.description || "",
    candidate.attribution || "",
  ]
    .join(" ")
    .trim();
  const candidatePositiveRaw = stripNegatedEditorialClauses(candidateCorpusRaw);
  const candidateCorpusClean = normalizeFitText(candidatePositiveRaw);
  const candidateTokens = tokenizeFitTerms(candidateCorpusRaw);

  let matchedCount = 0;
  let keywordScore = 60;
  if (queryTokens.length > 0 && candidateTokens.length > 0) {
    for (const qt of queryTokens) {
      const hit = candidateTokens.some(
        (ct) =>
          ct === qt ||
          (qt.length >= 4 && ct.startsWith(qt.slice(0, 4))) ||
          (ct.length >= 4 && qt.startsWith(ct.slice(0, 4)))
      );
      if (hit) matchedCount += 1;
    }
    if (matchedCount === 0) {
      keywordScore = 5;
      reasons.push("Aucun chevauchement thématique avec le segment ou le titre.");
    } else {
      const coverage = Math.min(1, matchedCount / Math.min(3, queryTokens.length));
      keywordScore = Math.round(55 + coverage * 45);
    }
  } else if (candidateTokens.length === 0) {
    keywordScore = 45;
    reasons.push("Métadonnées descriptives limitées sur le candidat.");
  }

  if (LOW_FIT_PENALTY_RE.test(candidateCorpusClean)) {
    keywordScore = Math.max(0, keywordScore - 40);
    reasons.push("Visuel générique suspecté (logo/icône/filigrane/placeholder).");
  }

  // Resolution adequacy
  const minWidth = context.minWidth ?? 640;
  const minHeight = context.minHeight ?? 300;
  const hasWidth = typeof candidate.width === "number" && Number.isFinite(candidate.width) && candidate.width > 0;
  const hasHeight = typeof candidate.height === "number" && Number.isFinite(candidate.height) && candidate.height > 0;
  let resolutionScore = 70;
  let tooSmall = false;

  if (hasWidth && hasHeight) {
    const w = candidate.width!;
    const h = candidate.height!;
    if (w < minWidth || h < minHeight) {
      resolutionScore = 15;
      tooSmall = true;
      reasons.push(`Résolution insuffisante (${w}×${h}, minimum ${minWidth}×${minHeight}).`);
    } else if (w >= 1000 || h >= 1000) {
      resolutionScore = 100;
    } else {
      resolutionScore = 78;
    }
  } else if (hasWidth && candidate.width! < minWidth) {
    resolutionScore = 15;
    tooSmall = true;
    reasons.push(`Largeur insuffisante (${candidate.width}px < ${minWidth}px).`);
  }

  // Aspect ratio fit
  const orientation: MediaOrientation =
    context.orientation ||
    (context.aspectRatio === "16:9" ? "landscape" : "portrait");
  let aspectScore = 68;
  let extremeBanner = false;
  if (hasWidth && hasHeight) {
    const ratio = candidate.width! / candidate.height!;
    if (ratio > 2.8 || ratio < 0.22) {
      aspectScore = 15;
      extremeBanner = true;
      reasons.push("Ratio d'aspect extrême (bannière ou icône).");
    } else if (orientation === "portrait") {
      if (ratio >= 0.45 && ratio <= 0.85) {
        aspectScore = 100;
      } else if (ratio > 0.85 && ratio <= 1.55) {
        aspectScore = 76;
      } else {
        aspectScore = 54;
        reasons.push("Cadrage paysage moins adapté au format vertical 9:16.");
      }
    } else {
      if (ratio >= 1.25 && ratio <= 2.15) {
        aspectScore = 100;
      } else if (ratio >= 0.85 && ratio < 1.25) {
        aspectScore = 74;
      } else {
        aspectScore = 44;
        reasons.push("Cadrage vertical moins adapté au format horizontal 16:9.");
      }
    }
  }

  const totalScore = Math.max(
    0,
    Math.min(100, Math.round(keywordScore * 0.55 + aspectScore * 0.25 + resolutionScore * 0.2))
  );
  const minScore = context.minScore ?? 40;
  const zeroKeywordMismatch =
    queryTokens.length >= 2 && candidateTokens.length >= 2 && matchedCount === 0;
  const accepted =
    editorialEligible &&
    !tooSmall &&
    !extremeBanner &&
    !zeroKeywordMismatch &&
    totalScore >= minScore;

  const hasEvidenceContext = Boolean(
    context.visualRequirement ||
      (context.facts && context.facts.length > 0) ||
      context.requireVerifiedLicense ||
      context.requireDocumentaryProof ||
      context.strictDocumentaryOnly ||
      context.usedExactKeys ||
      context.usedNearKeys
  );

  if (hasEvidenceContext) {
    const ev = evaluateMediaCandidateEvidence(candidate, {
      queryTokens: context.queryTokens,
      segmentText: context.segmentText,
      articleTitle: context.articleTitle,
      facts: context.facts,
      visualRequirement: context.visualRequirement,
      orientation: context.orientation,
      aspectRatio: context.aspectRatio,
      minWidth: context.minWidth,
      minHeight: context.minHeight,
      minScore: context.minScore,
      requireVerifiedLicense: context.requireVerifiedLicense,
      requireDocumentaryProof: context.requireDocumentaryProof,
      strictDocumentaryOnly: context.strictDocumentaryOnly,
      usedExactKeys: context.usedExactKeys,
      usedNearKeys: context.usedNearKeys,
      continuityEntities: context.continuityEntities,
    });
    return {
      score: ev.overallScore,
      accepted: accepted && ev.accepted,
      keywordScore,
      aspectScore,
      resolutionScore,
      editorialEligible: ev.editorialEligible,
      reasons: Array.from(new Set([...reasons, ...ev.reasons])),
    };
  }

  return {
    score: totalScore,
    accepted,
    keywordScore,
    aspectScore,
    resolutionScore,
    editorialEligible,
    reasons,
  };
}

export function rankAndFilterMediaCandidates<T extends MediaFitCandidateInput>(
  candidates: T[],
  context: MediaFitContext = {}
): Array<{ item: T; fit: MediaFitScore; evaluation?: MediaEvidenceEvaluation }> {
  const hasEvidenceContext = Boolean(
    context.visualRequirement ||
      (context.facts && context.facts.length > 0) ||
      context.requireVerifiedLicense ||
      context.requireDocumentaryProof ||
      context.strictDocumentaryOnly ||
      context.usedExactKeys ||
      context.usedNearKeys
  );

  if (hasEvidenceContext) {
    return rankMediaCandidatesWithEvidence(candidates, context).map((entry) => ({
      item: entry.item,
      fit: scoreMediaCandidateFit(entry.item, context),
      evaluation: entry.evaluation,
    }));
  }

  return (candidates || [])
    .map((item) => ({ item, fit: scoreMediaCandidateFit(item, context) }))
    .filter((entry) => entry.fit.accepted)
    .sort((a, b) => b.fit.score - a.fit.score);
}

// ============================================================================
// P1-D + P3.3-A: Semantic Scene Routing
// ============================================================================

const QUOTE_WITH_MARKS_RE = /[«"“]([^»"”]{8,})[»"”]/;

const CAUSAL_MECHANISM_RE =
  /\b(?:parce que|pourquoi|en raison de|a cause de|mecanisme|consequence|entraine|provoque|explique|etape|comment|fonctionnement|sous l['’]effet)\b/i;

const TIMELINE_HINT_RE =
  /\b(?:chronologie|etape|calendrier|depuis\s+(?:19|20)\d{2}|entre\s+(?:19|20)\d{2}\s+et\s+(?:19|20)\d{2}|d'ici\s+(?:19|20)\d{2}|en\s+(?:janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre))\b/i;

function extractSpeakerFromQuoteCaption(caption: string): string | undefined {
  const m = caption.match(
    /(?:selon|d['’]après|pour)\s+([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’\-\s]{2,35})|^([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’\-\s]{2,35})\s+(?:déclare|affirme|estime|annonce|souligne)\b/i
  );
  return (m?.[1] || m?.[2])?.trim();
}

export interface RouteSemanticSceneParams {
  caption: string;
  facts?: PersistedExtractedFact[];
  category?: BroadcastNewsCategory;
  slotType?: SegmentSlotType;
  hasFittedExternalMedia?: boolean;
  existingScene?: NewsSceneSpec;
  explicitGraphicMode?: GraphicMode;
  title?: string;
  storyFormat?: ResolvedStoryFormat;
  isBreakingLimitedUpdate?: boolean;
  causalLinks?: EditorialCausalLink[];
  affectedGroups?: EditorialImpactedGroup[];
  unknownOrDisputedCauses?: string[];
  directorCue?: SegmentDirectorCue;
  storyArchetype?: StoryVisualArchetype;
  previousSceneType?: NewsSceneSpec["type"];
  isWorldRoundup?: boolean;
  photoUrl?: string;
}

function buildPressCardLayeredIllustration(
  pressCard: NonNullable<SegmentDirectorCue["pressCard"]>,
  photoUrl?: string
): NewsSceneSpec {
  const tags = pressCard.highlightWords
    .map((w) => w.trim())
    .filter(Boolean)
    .slice(0, 4);
  const tagPositions = [
    { xNorm: 0.28, yNorm: 0.56 },
    { xNorm: 0.72, yNorm: 0.56 },
    { xNorm: 0.28, yNorm: 0.74 },
    { xNorm: 0.72, yNorm: 0.74 },
  ];
  return {
    type: "layered-illustration",
    provenance: "VERIFIED_PRESS",
    sourceLabel: pressCard.publisher,
    title: trimAtWordBoundary(pressCard.headline, 64),
    moodTone: "neutral",
    pressCard,
    ...(photoUrl ? { photoUrl } : {}),
    layers: [
      {
        id: "press-sky",
        shape: "sky",
        xNorm: 0.5,
        yNorm: 0.28,
        scale: 1.1,
        parallaxSpeed: 0.2,
      },
      {
        id: "press-badge",
        shape: "badge",
        label: `${pressCard.publisher} · ${pressCard.dateLabel}`,
        xNorm: 0.5,
        yNorm: 0.2,
        scale: 1,
        parallaxSpeed: 0.4,
      },
      {
        id: "press-doc-prop",
        shape: "prop",
        label: "DOCUMENT DE PRESSE",
        xNorm: 0.5,
        yNorm: 0.39,
        scale: 0.95,
        parallaxSpeed: 0.6,
      },
      ...tags.map((word, idx) => ({
        id: `press-hl-${idx + 1}`,
        shape: "caption-tag" as const,
        label: word,
        xNorm: tagPositions[idx]?.xNorm ?? 0.5,
        yNorm: tagPositions[idx]?.yNorm ?? 0.65,
        scale: 1,
        parallaxSpeed: 0.85,
        color: "#FACC15",
      })),
    ],
  };
}

/**
 * Deterministic semantic scene router (P1-D).
 * Never overrides an explicit `existingScene` or explicit non-auto `graphicMode`.
 */
export function routeSemanticSceneForSegment(
  params: RouteSemanticSceneParams
): NewsSceneSpec | null {
  if (params.existingScene) {
    return params.existingScene;
  }
  if (params.explicitGraphicMode && params.explicitGraphicMode !== "auto") {
    return null;
  }

  const caption = (params.caption || "").trim();
  const facts = params.facts || [];
  const headline = (params.title || caption).trim();

  // Preserve well-fitted documentary media on QUOI / FLASH / standard photo segments
  if (
    params.hasFittedExternalMedia &&
    params.slotType !== "HOOK" &&
    params.slotType !== "OUTRO" &&
    params.slotType !== "POURQUOI" &&
    params.slotType !== "FRANCE"
  ) {
    return null;
  }

  // Hooks & closings without fitted media use concise kicker badge + 1–3 kinetic words only
  if (params.slotType === "HOOK" || params.slotType === "OUTRO") {
    const cueWords = params.directorCue?.kineticWords?.filter(Boolean).slice(0, 3) || [];
    const words =
      cueWords.length > 0
        ? cueWords
        : caption
            .split(/\s+/)
            .map((w) => w.replace(/[.,!?;:«»"()]/g, ""))
            .filter((w) => w.length >= 4 || /\d/.test(w))
            .slice(0, 3);
    return {
      type: "kinetic-type",
      provenance: "ORIGINAL_GRAPHIC",
      kicker: params.slotType === "HOOK" ? "LE JOUR EN CLAIR" : "À RETENIR",
      headline: "",
      highlightWords: words,
      alignment: "center",
    };
  }

  const storyArchetype: StoryVisualArchetype =
    params.storyArchetype ||
    classifyStoryVisualArchetype({
      title: headline,
      facts,
      category: params.category,
      content: caption,
      directorCue: params.directorCue,
    });
  const isGeoArchetype = storyArchetype === "GEO_INCIDENT";
  const isWorldRoundup = Boolean(params.isWorldRoundup && isGeoArchetype);
  const canUseType = (candidateType: NewsSceneSpec["type"]): boolean => {
    if (!params.previousSceneType) return true;
    return params.previousSceneType !== candidateType;
  };

  const chartSpec = extractVerifiedChartSpec(facts, headline, caption);
  const timelineSpec = extractVerifiedTimelineSpec(facts, headline, caption);
  const quoteMatch = caption.match(QUOTE_WITH_MARKS_RE);
  const singleNum = extractBigNumberFromText(caption, facts);
  const explicitDates = parseExplicitFrenchDatesFromText(
    `${facts.map((f) => `${f.date || ""} ${f.when || ""} ${f.fact}`).join(" ")} ${caption} ${headline}`
  );
  const dateLabel =
    params.directorCue?.pressCard?.dateLabel || explicitDates[0]?.displayDate;
  const conflictTint =
    isGeoArchetype && isGeoConflictIncidentText(`${headline} ${caption}`);

  const buildQuoteCandidate = (): NewsSceneSpec | null => {
    if (!canUseType("quote")) return null;
    if (quoteMatch) {
      return {
        type: "quote",
        provenance: "VERIFIED_PRESS",
        quote: quoteMatch[1].trim(),
        speaker: extractSpeakerFromQuoteCaption(caption),
      };
    }
    if (params.directorCue?.pullQuote) {
      return {
        type: "quote",
        provenance: "VERIFIED_PRESS",
        quote: params.directorCue.pullQuote.quote,
        ...(params.directorCue.pullQuote.speaker
          ? { speaker: params.directorCue.pullQuote.speaker }
          : {}),
        ...(params.directorCue.pullQuote.sourceLabel
          ? { sourceLabel: params.directorCue.pullQuote.sourceLabel }
          : {}),
      };
    }
    return null;
  };

  const buildChartCandidate = (): NewsSceneSpec | null => {
    if (!canUseType("d3-chart")) return null;
    if (chartSpec && (params.slotType === "POURQUOI" || /\d/.test(caption) || storyArchetype === "ECONOMY_MARKETS")) {
      return chartSpec;
    }
    if (
      timelineSpec &&
      (params.slotType === "POURQUOI" || TIMELINE_HINT_RE.test(normalizeFitText(caption)))
    ) {
      return timelineSpec;
    }
    return null;
  };

  const buildBigNumberCandidate = (): NewsSceneSpec | null => {
    if (!canUseType("big-number") || !singleNum) return null;
    return {
      type: "big-number",
      provenance: "ORIGINAL_GRAPHIC",
      formattedValue: singleNum.formattedValue,
      unit: singleNum.unit,
      ...(singleNum.sourceFactIds.length > 0
        ? { sourceFactIds: singleNum.sourceFactIds }
        : {}),
    };
  };

  const buildPressOrLayeredCandidate = (): NewsSceneSpec | null => {
    if (!canUseType("layered-illustration")) return null;
    if (
      params.storyFormat === "EXPLAINER" &&
      !params.isBreakingLimitedUpdate &&
      params.slotType === "FRANCE" &&
      (params.affectedGroups || []).length >= 1
    ) {
      const layered = buildAffectedGroupsLayeredScene({
        title: trimAtWordBoundary(headline, 50),
        affectedGroups: params.affectedGroups || [],
      });
      if (layered) return layered;
    }
    if (params.directorCue?.pressCard && !params.hasFittedExternalMedia) {
      return buildPressCardLayeredIllustration(
        params.directorCue.pressCard,
        params.photoUrl
      );
    }
    return null;
  };

  const buildOfflineMapCandidate = (): NewsSceneSpec | null => {
    // Strictly forbid offline-map / globe visuals outside GEO_INCIDENT
    if (!isGeoArchetype || !canUseType("offline-map")) return null;

    const geoPair = resolveGeoPairFromText({
      text: `${headline} ${caption}`,
      facts,
      category: params.category,
    });
    if (geoPair) {
      const primary = geoPair.primary;
      const cueRouteTarget = params.directorCue?.mapFocus?.routeTarget;
      const resolvedCueSecondary =
        !geoPair.secondary && cueRouteTarget
          ? resolveGeoContextFromText(cueRouteTarget, params.category)
          : null;
      const secondary = geoPair.secondary || resolvedCueSecondary || undefined;
      return {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: {
          lat: primary.lat,
          lon: primary.lon,
          zoomStart: geoPair.zoomStart,
          zoomEnd: geoPair.zoomStart + 1.1,
        },
        placeName: primary.placeName,
        countryCode: primary.countryCode,
        regionFocus: geoPair.regionFocus,
        ...(isWorldRoundup ? { isWorldRoundup: true } : {}),
        ...(conflictTint ? { conflictTint: true } : {}),
        ...(dateLabel ? { dateLabel } : {}),
        ...(params.directorCue?.pressCard
          ? { pressCard: params.directorCue.pressCard }
          : {}),
        ...(secondary
          ? {
              secondaryLocation: {
                lat: secondary.lat,
                lon: secondary.lon,
              },
              secondaryLabel:
                !geoPair.secondary && cueRouteTarget ? cueRouteTarget : secondary.placeName,
            }
          : {}),
        ...(geoPair.sourceFactIds.length > 0
          ? { sourceFactIds: geoPair.sourceFactIds }
          : {}),
        title: trimAtWordBoundary(headline, 54),
      };
    }

    if (params.directorCue?.mapFocus) {
      const mapPrimary = resolveGeoContextFromText(
        `${params.directorCue.mapFocus.locationLabel} ${params.directorCue.mapFocus.countryOrRegion}`,
        params.category
      );
      if (mapPrimary) {
        const mapSecondary = params.directorCue.mapFocus.routeTarget
          ? resolveGeoContextFromText(params.directorCue.mapFocus.routeTarget, params.category)
          : null;
        return {
          type: "offline-map",
          provenance: "PUBLIC_DATA",
          location: {
            lat: mapPrimary.lat,
            lon: mapPrimary.lon,
            zoomStart: mapPrimary.zoomStart,
            zoomEnd: mapPrimary.zoomStart + 1.1,
          },
          placeName: params.directorCue.mapFocus.locationLabel,
          countryCode: mapPrimary.countryCode,
          regionFocus: mapPrimary.regionFocus,
          ...(isWorldRoundup ? { isWorldRoundup: true } : {}),
          ...(conflictTint ? { conflictTint: true } : {}),
          ...(dateLabel ? { dateLabel } : {}),
          ...(params.directorCue?.pressCard
            ? { pressCard: params.directorCue.pressCard }
            : {}),
          ...(mapSecondary
            ? {
                secondaryLocation: {
                  lat: mapSecondary.lat,
                  lon: mapSecondary.lon,
                },
                secondaryLabel: params.directorCue.mapFocus.routeTarget || mapSecondary.placeName,
              }
            : {}),
          title: trimAtWordBoundary(headline, 54),
        };
      }
    }

    return null;
  };

  const buildWhiteboardCandidate = (): NewsSceneSpec | null => {
    if (!canUseType("whiteboard")) return null;
    if (
      !params.isBreakingLimitedUpdate &&
      (params.slotType === "POURQUOI" || CAUSAL_MECHANISM_RE.test(normalizeFitText(caption)))
    ) {
      const supportedCausal = (params.causalLinks || []).filter(
        (l) => l.status !== "disputed_or_unknown"
      );
      if (params.storyFormat === "EXPLAINER" && supportedCausal.length >= 2) {
        const multiStep = buildMultiStepCausalWhiteboardScene({
          title: "Mécanisme et causes",
          causalLinks: params.causalLinks || [],
          unknownOrDisputedCauses: params.unknownOrDisputedCauses,
        });
        if (multiStep) return multiStep;
      }

      if (params.storyFormat !== "DAILY_NEWS") {
        const boxSnippet = headline
          .replace(/[.?!…]+$/g, "")
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 4)
          .join(" ");
        const calloutWords = caption
          .replace(/[.?!…]+$/g, "")
          .split(/\s+/)
          .filter(Boolean);
        const calloutSnippet = (
          calloutWords.length > 7
            ? calloutWords.slice(calloutWords.length - 4)
            : calloutWords.slice(0, 4)
        ).join(" ");
        return {
          type: "whiteboard",
          provenance: "ORIGINAL_GRAPHIC",
          headline: "Mécanisme et causes",
          paperStyle: "grid",
          elements: [
            {
              kind: "box",
              label: trimAtWordBoundary(boxSnippet ? `Sujet : ${boxSnippet}` : "Sujet clé", 38),
              xNorm: 0.08,
              yNorm: 0.25,
              wNorm: 0.84,
              hNorm: 0.16,
            },
            {
              kind: "arrow",
              xNorm: 0.5,
              yNorm: 0.42,
              toXNorm: 0.5,
              toYNorm: 0.51,
            },
            {
              kind: "callout",
              label: trimAtWordBoundary(
                calloutSnippet ? `Cause : ${calloutSnippet}` : "Mécanisme vérifié",
                42
              ),
              xNorm: 0.08,
              yNorm: 0.53,
              wNorm: 0.84,
              hNorm: 0.18,
            },
          ],
        };
      }
    }
    return null;
  };

  if (storyArchetype === "ECONOMY_MARKETS") {
    const economyOrder = [
      buildChartCandidate,
      buildBigNumberCandidate,
      buildQuoteCandidate,
      buildPressOrLayeredCandidate,
      buildWhiteboardCandidate,
    ];
    for (const pick of economyOrder) {
      const candidate = pick();
      if (candidate) return candidate;
    }
  } else if (
    storyArchetype === "POLITICAL_INSTITUTIONAL" ||
    storyArchetype === "TECH_SCIENCE_SOCIETY"
  ) {
    const editorialOrder = [
      buildQuoteCandidate,
      buildPressOrLayeredCandidate,
      buildChartCandidate,
      buildBigNumberCandidate,
      buildWhiteboardCandidate,
    ];
    for (const pick of editorialOrder) {
      const candidate = pick();
      if (candidate) return candidate;
    }
  } else {
    // GEO_INCIDENT: prioritize geo-anchored offline-map on primary beat, while allowing chart/quote/number/pressCard alternation
    const geoOrder =
      params.slotType === "POURQUOI"
        ? [
            buildChartCandidate,
            buildQuoteCandidate,
            buildOfflineMapCandidate,
            buildBigNumberCandidate,
            buildPressOrLayeredCandidate,
            buildWhiteboardCandidate,
          ]
        : [
            buildQuoteCandidate,
            buildOfflineMapCandidate,
            buildChartCandidate,
            buildBigNumberCandidate,
            buildPressOrLayeredCandidate,
            buildWhiteboardCandidate,
          ];
    for (const pick of geoOrder) {
      const candidate = pick();
      if (candidate) return candidate;
    }
  }

  // Fallback without repeating kinetic-type unnecessarily when another option wasn't hit
  const cueWords = params.directorCue?.kineticWords?.filter(Boolean).slice(0, 3) || [];
  const highlightWords =
    cueWords.length > 0
      ? cueWords
      : caption
          .split(/\s+/)
          .map((w) => w.replace(/[.,!?;:«»"()]/g, ""))
          .filter((w) => w.length >= 4 || /\d/.test(w))
          .slice(0, 3);
  return {
    type: "kinetic-type",
    provenance: "ORIGINAL_GRAPHIC",
    kicker: params.category ? params.category.toUpperCase() : "À RETENIR",
    headline: "",
    highlightWords,
    alignment: "center",
  };
}

// ============================================================================
// P1-G: AI & Editorial Image Fit + Misleading-Risk Evaluation
// ============================================================================

export function stripNegatedEditorialClauses(rawText?: string | null): string {
  const input = (rawText || "").trim();
  if (!input) return "";
  return input
    .replace(
      /(?:^|[.;\n])\s*(?:negative\s+constraints?|contraintes?\s+n[eé]gatives?|negatives?|exclusions?)\s*:[^.;\n]*/gi,
      " "
    )
    .replace(
      /\b(?:no|without|sans|aucun|aucune|avoid|exclure)\s+[^.,;\n]+/gi,
      " "
    )
    .replace(
      /\b(?:reserved|r[eé]serv[eé]e?)\s+(?:for|aux?)\s+(?:subtitles|captions|sous[- ]?titres?|lower[- ]?thirds?(?:\s+banners?)?|bandeaux?)[^.,;\n]*/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

const NON_PERSON_PROPER_WORDS = new Set([
  "le", "la", "les", "un", "une", "des", "du", "de", "au", "aux", "en", "dans",
  "sur", "sous", "pour", "par", "avec", "sans", "vers", "chez", "entre", "selon",
  "apres", "avant", "pendant", "the", "a", "an", "in", "on", "at", "for", "by",
  "with", "from", "of", "to", "into",
  "paris", "lyon", "marseille", "toulouse", "bordeaux", "lille", "nantes", "strasbourg",
  "nice", "rennes", "dunkerque", "flamanville", "france", "europe", "bruxelles", "brussels",
  "berlin", "londres", "london", "madrid", "rome", "washington", "pekin", "beijing",
  "tokyo", "kyiv", "kiev", "moscou", "ukraine", "russie", "chine", "allemagne",
  "italie", "espagne", "etats", "unis", "royaume", "uni", "proche", "orient", "moyen",
  "normandie", "bretagne", "occitanie", "aquitaine", "provence", "alsace", "corse",
  "ile", "defense", "champs", "elysees", "notre", "dame", "tour", "eiffel", "gare",
  "nord", "sud", "est", "ouest", "port", "havre", "maison", "blanche", "white", "house",
  "wall", "street", "downing", "palais", "elysee", "kremlin", "monde", "figaro",
  "liberation", "reuters", "afp", "bloomberg", "bfmtv", "franceinfo",
  "union", "europeenne", "european", "parlement", "parliament", "commission", "banque",
  "centrale", "central", "bank", "conseil", "council", "constitutionnel", "municipal",
  "assemblee", "assembly", "nationale", "national", "senat", "senate", "cour", "court",
  "supreme", "comptes", "gouvernement", "government", "ministere", "ministry", "agence",
  "agency", "nations", "unies", "united", "world", "mondiale", "fond", "monetaire",
  "croix", "rouge", "red", "cross", "air", "credit", "agricole",
  "transition", "energetique", "plan", "climat", "climate", "budget", "accord", "sommet",
  "summit", "crise", "crisis", "loi", "projet", "project", "rapport", "report", "etude",
  "study", "secteur", "sector", "marche", "market", "systeme", "system", "reseau",
  "network", "centrale", "usine", "factory", "hopital", "hospital", "universite",
  "university", "tribunal", "justice", "economie", "economy", "industrie", "industry",
  "energie", "energy", "agriculture", "transport", "sante", "health", "securite", "security",
  "editorial", "photographic", "reconstruction", "illustration", "reconstitution",
  "visuelle", "visual", "subject", "sujet", "context", "contexte", "required", "elements",
  "composition", "negative", "constraints", "format", "mobile", "frame", "cadre",
  "jour", "clair", "actu", "direct", "news", "press", "media",
  "janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout", "septembre",
  "octobre", "novembre", "decembre", "january", "february", "march", "april", "may",
  "june", "july", "august", "september", "october", "november", "december",
]);

const EXPLICIT_LIKENESS_CUE_RE =
  /\b(?:photorealistic\s+(?:portrait|likeness|face)|portrait\s+photorealiste|portrait\s+realiste|exact\s+likeness|likeness\s+of|deepfake|sosie|ressemblance\s+exacte|identifiable\s+(?:person|individual|face|politician)|visage\s+identifiable|real\s+named\s+individual)\b/i;

const HONORIFIC_PERSON_RE =
  /(?:^|[\s'’"«(])(?:M\.|Mme|Monsieur|Madame|Pr[eé]sident(?:e)?|Ministre|Premier\s+ministre|Prime\s+Minister|Chancelier|Chanceli[eè]re|Chancellor|S[eé]nateur|D[eé]put[eé]|Maire|Mayor|PDG|CEO|Juge|Judge|Procureur|G[eé]n[eé]ral|Dr|Prof)\s+([A-ZÀ-Ö][a-zà-ö'’-]{2,20}(?:\s+(?:von|van|de|du|des|la|le|der|den|ten|ter|del|da|dos|das)){0,2}(?:\s+[A-ZÀ-Ö][a-zà-ö'’-]{2,20})?)/;

const CAPITALIZED_PERSON_PAIR_RE =
  /(?:^|[\s'’"«(])([A-ZÀ-Ö][a-zà-ö-]{2,20}(?:\s+(?:von|van|de|du|des|la|le|der|den|ten|ter|del|da|dos|das)){0,2}\s+[A-ZÀ-Ö][a-zà-ö-]{2,20})(?=$|[\s.,;:!?)'"»])/g;

const NAMED_PORTRAIT_OF_RE =
  /\b(?:portrait|face|visage|likeness|photo(?:graph(?:ie)?)?|headshot)\s+(?:of|de|d['’])\s+([A-ZÀ-Ö][a-zà-ö-]{2,20}(?:(?:\s+(?:von|van|de|du|des|la|le|der|den|ten|ter|del|da|dos|das)){0,2}\s+[A-ZÀ-Ö][a-zà-ö-]{2,20})?)/;

const SURNAME_PARTICLES = new Set([
  "von", "van", "de", "du", "des", "la", "le", "der", "den", "ten", "ter", "del", "da", "dos", "das",
]);

export function detectNamedPersonLikenessRisk(
  rawText?: string | null,
  options: { checkCapitalizedNames?: boolean } = {}
): { flagged: boolean; reason?: string; matchedName?: string } {
  const positiveText = stripNegatedEditorialClauses(rawText);
  if (!positiveText) return { flagged: false };

  const normalizedPositive = normalizeFitText(positiveText);
  if (EXPLICIT_LIKENESS_CUE_RE.test(normalizedPositive)) {
    return {
      flagged: true,
      reason:
        "Risque de ressemblance photoréaliste d'une personne réelle ou d'un portrait non documentaire.",
    };
  }

  const portraitMatch = positiveText.match(NAMED_PORTRAIT_OF_RE);
  if (portraitMatch?.[1]) {
    const tokens = normalizeFitText(portraitMatch[1])
      .split(/\s+/)
      .filter((t) => !SURNAME_PARTICLES.has(t));
    const hasNonStop = tokens.some((t) => !NON_PERSON_PROPER_WORDS.has(t));
    if (hasNonStop) {
      return {
        flagged: true,
        matchedName: portraitMatch[1].trim(),
        reason: `Portrait ou ressemblance photoréaliste d'une personne nommée (${portraitMatch[1].trim()}) interdit.`,
      };
    }
  }

  if (options.checkCapitalizedNames !== false) {
    const honorificMatch = positiveText.match(HONORIFIC_PERSON_RE);
    if (honorificMatch?.[1]) {
      const candidateName = honorificMatch[1].trim();
      const tokens = normalizeFitText(candidateName)
        .split(/\s+/)
        .filter((t) => !SURNAME_PARTICLES.has(t));
      if (tokens.some((t) => !NON_PERSON_PROPER_WORDS.has(t))) {
        return {
          flagged: true,
          matchedName: candidateName,
          reason: `Représentation photoréaliste d'une personne réelle nommée (${candidateName}) interdite.`,
        };
      }
    }

    CAPITALIZED_PERSON_PAIR_RE.lastIndex = 0;
    let pairMatch: RegExpExecArray | null;
    while ((pairMatch = CAPITALIZED_PERSON_PAIR_RE.exec(positiveText)) !== null) {
      const rawCandidate = pairMatch[1].trim();
      const tokens = normalizeFitText(rawCandidate)
        .split(/\s+/)
        .filter((t) => !SURNAME_PARTICLES.has(t));
      if (
        tokens.length >= 2 &&
        tokens.every((t) => t.length >= 2 && !NON_PERSON_PROPER_WORDS.has(t))
      ) {
        return {
          flagged: true,
          matchedName: rawCandidate,
          reason: `Représentation photoréaliste d'une personne réelle nommée (${rawCandidate}) interdite.`,
        };
      }
    }
  }

  return { flagged: false };
}

const VISIBLE_TEXT_RISK_RE =
  /\b(?:text|texte|letters?|typography|headline|banner|newspaper|journal|caption|watermark|filigrane|panneau|pancarte|ecrit|chiffres|chyron)\b/i;

const FAKE_ARCHIVE_CLAIM_RE =
  /\b(?:archive\s*photo|photo\s*d['’]?archive|breaking\s*news|live\s*cam|surveillance\s*footage|videosurveillance|photo\s*afp|afp\s*photo|reuters\s*photo|ap\s*photo|authentic\s*photo|photo\s*authentique|photo\s*reelle|photo\s*officielle|documentary\s*proof|preuve\s*documentaire|documentary\s*stamp|tampon\s*d['’]?archive)\b/i;

const LIKENESS_RISK_RE =
  /\b(?:photorealistic\s+(?:portrait|likeness|face)|exact\s+likeness|deepfake|sosie|portrait\s+realiste|portrait\s+photorealiste)\b/i;

export function evaluateImageFitAndRisk(
  candidate: MediaFitCandidateInput & {
    prompt?: string;
    isAiGenerated?: boolean;
  },
  context: MediaFitContext = {}
): ImageFitCheck {
  const effectiveStylePreset = candidate.stylePreset || context.stylePreset;
  const effectiveVisualIntent = candidate.visualIntent || context.visualIntent;

  const baseFit = scoreMediaCandidateFit(
    {
      ...candidate,
      description: candidate.description || candidate.prompt,
      stylePreset: effectiveStylePreset,
      visualIntent: effectiveVisualIntent,
    },
    {
      ...context,
      stylePreset: effectiveStylePreset,
      visualIntent: effectiveVisualIntent,
      minScore: context.minScore ?? 60,
    }
  );

  const combinedRaw = [
    candidate.prompt || "",
    candidate.title || "",
    candidate.description || "",
    candidate.attribution || "",
  ].join(" ");
  const positiveRaw = stripNegatedEditorialClauses(combinedRaw);
  const combinedText = normalizeFitText(positiveRaw);

  const reasons = [...baseFit.reasons];
  let misleadingRisk = 0;
  const hasVisibleTextRisk = VISIBLE_TEXT_RISK_RE.test(combinedText);

  if (hasVisibleTextRisk) {
    misleadingRisk += 30;
    reasons.push("Risque d'artefacts textuels visibles ou de faux bandeaux dans l'image.");
  }

  if (FAKE_ARCHIVE_CLAIM_RE.test(combinedText)) {
    misleadingRisk += 65;
    reasons.push(
      "Risque trompeur élevé : mention d'archive photo authentique, de tampon documentaire ou de direct incompatible avec un visuel généré."
    );
  }

  const likenessResult = detectNamedPersonLikenessRisk(positiveRaw, {
    checkCapitalizedNames:
      effectiveStylePreset === "photorealistic_editorial_reconstruction" ||
      Boolean(candidate.isAiGenerated),
  });

  if (LIKENESS_RISK_RE.test(combinedText) || likenessResult.flagged) {
    misleadingRisk += 65;
    reasons.push(
      likenessResult.reason ||
        "Risque critique de ressemblance photoréaliste trompeuse avec une personne réelle."
    );
  }

  if (!baseFit.editorialEligible) {
    misleadingRisk = Math.max(misleadingRisk, 80);
  }

  if (baseFit.keywordScore < 20) {
    misleadingRisk += 35;
    reasons.push("Décalage thématique fort entre le visuel proposé et la narration du segment.");
  }

  const clampedMisleadingRisk = Math.max(0, Math.min(100, misleadingRisk));
  const overallFit = Math.max(
    0,
    Math.min(100, Math.round(baseFit.score - (hasVisibleTextRisk ? 10 : 0)))
  );
  const needsReview = overallFit < 60;
  const blocked = clampedMisleadingRisk >= 60;

  if (needsReview && !reasons.some((r) => r.includes("60"))) {
    reasons.push(
      `Score d'adéquation insuffisant (${overallFit}/100 < 60) : révision ou nouveau cadrage requis.`
    );
  }

  return {
    overallFit,
    misleadingRisk: clampedMisleadingRisk,
    hasVisibleTextRisk,
    needsReview,
    blocked,
    reasons: Array.from(new Set(reasons)),
  };
}

function isImageBriefLike(
  input: (MediaFitCandidateInput & { prompt?: string; isAiGenerated?: boolean }) | ImageBrief
): input is ImageBrief {
  return "scenePrompt" in input && typeof input.scenePrompt === "string";
}

export function evaluateImageFit(
  input:
    | (MediaFitCandidateInput & { prompt?: string; isAiGenerated?: boolean })
    | ImageBrief,
  context: MediaFitContext = {}
): ImageFitCheck {
  if (isImageBriefLike(input)) {
    const briefOrientation: MediaOrientation =
      input.aspectRatio === "16:9"
        ? "landscape"
        : input.aspectRatio === "9:16"
          ? "portrait"
          : context.orientation ||
            (context.aspectRatio === "16:9" ? "landscape" : "portrait");

    const targetOrientation: MediaOrientation =
      context.orientation ||
      (context.aspectRatio === "16:9"
        ? "landscape"
        : context.aspectRatio === "9:16"
          ? "portrait"
          : briefOrientation);

    const briefCandidate: MediaFitCandidateInput & {
      prompt?: string;
      isAiGenerated?: boolean;
    } = {
      url: "/api/media/cached/brief-preview.png",
      prompt: input.scenePrompt,
      title: input.subject || input.subjectSummary,
      description: [
        input.subject || input.subjectSummary,
        input.context || "",
        ...(input.requiredElements || []),
      ]
        .filter(Boolean)
        .join(" "),
      width: briefOrientation === "landscape" ? 1920 : 1080,
      height: briefOrientation === "landscape" ? 1080 : 1920,
      isAiGenerated: true,
      stylePreset: input.stylePreset || context.stylePreset,
      visualIntent: input.visualIntent || input.visualMode || context.visualIntent,
    };

    const inferredSegmentText =
      context.segmentText ||
      input.normalizedNarration ||
      input.subject ||
      input.subjectSummary;

    return evaluateImageFitAndRisk(briefCandidate, {
      ...context,
      orientation: targetOrientation,
      segmentText: inferredSegmentText,
      stylePreset: briefCandidate.stylePreset,
      visualIntent: briefCandidate.visualIntent,
    });
  }

  return evaluateImageFitAndRisk(input, context);
}

