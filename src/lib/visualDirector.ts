import type {
  BroadcastNewsCategory,
  EditorialCausalLink,
  EditorialEpistemicStatus,
  EditorialImpactedGroup,
  EditorialReasoningAnalysis,
  MediaAssetType,
  Mood,
  NewsCategory,
  NewsSceneSpec,
  PersistedExtractedFact,
  ResolvedStoryFormat,
  SegmentDirectorCue,
  SegmentType,
  SegmentVisualRequirement,
  StoryVisualArchetype,
  StoryVisualPlan,
  VisualConflictRecord,
  VisualPreferredMedium,
  VisualRequirementIntent,
} from "@/types";
import { trimAtWordBoundary } from "@/lib/frenchSentenceUtils";
import {
  extractBigNumberFromText,
  extractVerifiedChartSpec,
  extractVerifiedTimelineSpec,
  normalizeExtractorText,
  parseExplicitFrenchDatesFromText,
  resolveGeoPairFromText,
} from "@/lib/visualExtractors";
import { expandTargetedDocumentaryQueries } from "@/lib/visualRanker";

export type WhiteboardSceneSpec = Extract<NewsSceneSpec, { type: "whiteboard" }>;
export type LayeredIllustrationSceneSpec = Extract<
  NewsSceneSpec,
  { type: "layered-illustration" }
>;

const QUOTE_WITH_MARKS_RE = /[«"“]([^»"”]{8,})[»"”]/;
const UNCERTAINTY_CUE_RE =
  /\b(?:incertain|indetermine|en cours|non confirme|reste flou|conteste|diverge|prudence|hypothese|suppose|vigilance|sans preuve|enquete)\b/i;

function getSegmentNarrationText(segment: SegmentType): string {
  const raw =
    segment.text ||
    segment.texts?.[0]?.displayText ||
    segment.texts?.[0]?.text ||
    "";
  return raw
    .replace(/\[[^\]]{1,48}\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatEpistemicBadgeFr(status?: EditorialEpistemicStatus): string {
  switch (status) {
    case "confirmed_fact":
      return "Fait confirmé";
    case "official_explanation":
      return "Explication officielle";
    case "expert_interpretation":
      return "Analyse d'expert";
    case "correlation":
      return "Corrélation relevée";
    case "hypothesis":
      return "Hypothèse avancée";
    case "disputed_or_unknown":
      return "Point contesté / inconnu";
    default:
      return "Élément documenté";
  }
}

export function isUncertainEpistemicStatus(
  status?: EditorialEpistemicStatus
): boolean {
  return (
    status === "hypothesis" ||
    status === "correlation" ||
    status === "disputed_or_unknown"
  );
}

function isRealExternalMediaAsset(media?: MediaAssetType | null): boolean {
  if (!media) return false;
  if (media.type === "map") return true;
  if ("url" in media && typeof media.url === "string") {
    const u = media.url.trim();
    if (!u) return false;
    if (u.startsWith("data:image/svg+xml")) return false;
    return true;
  }
  return false;
}

function pickSignificantTokens(text: string): string[] {
  return normalizeExtractorText(text)
    .split(/[^a-z0-9]+/i)
    .filter((t) => t.length >= 4);
}

function textMatchesSegment(candidate: string, segmentText: string): boolean {
  const segTokens = new Set(pickSignificantTokens(segmentText));
  if (segTokens.size === 0) return false;
  const candTokens = pickSignificantTokens(candidate);
  let hits = 0;
  for (const tok of candTokens) {
    if (segTokens.has(tok)) hits += 1;
  }
  return hits >= Math.min(2, Math.max(1, candTokens.length));
}

function extractSegmentHighlightWords(caption: string): string[] {
  return caption
    .split(/\s+/)
    .map((w) => w.replace(/[.,!?;:«»"()]/g, ""))
    .filter((w) => w.length >= 4 || /\d/.test(w))
    .slice(0, 3);
}

function extractSpeakerFromCaption(caption: string): string | undefined {
  const m = caption.match(
    /(?:selon|d['’]après|pour)\s+([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’\-\s]{2,35})|^([A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’\-\s]{2,35})\s+(?:déclare|affirme|estime|annonce|souligne)\b/i
  );
  return (m?.[1] || m?.[2])?.trim();
}

// ============================================================================
// Automated Scene Builders (WhiteboardScene & LayeredIllustrationScene)
// ============================================================================

export function buildMultiStepCausalWhiteboardScene(params: {
  title?: string;
  causalLinks: EditorialCausalLink[];
  unknownOrDisputedCauses?: string[];
  sourceFactIds?: string[];
  accentColor?: string;
}): WhiteboardSceneSpec | null {
  const usableLinks = (params.causalLinks || [])
    .filter((l) => Boolean((l.mechanism || l.label || "").trim()))
    .slice(0, 3);

  const unknownCauses = (params.unknownOrDisputedCauses || [])
    .map((u) => u.trim())
    .filter(Boolean);

  if (usableLinks.length < 2 && !(usableLinks.length === 1 && unknownCauses.length >= 1)) {
    return null;
  }

  const factIds = Array.from(
    new Set([
      ...(params.sourceFactIds || []),
      ...usableLinks.flatMap((l) => l.supportingFactIds || []),
    ])
  );

  const elements: WhiteboardSceneSpec["elements"] = [];
  const stepLinks = usableLinks.slice(0, 3);

  if (stepLinks.length === 2) {
    const first = stepLinks[0];
    const second = stepLinks[1];
    const firstUncertain = isUncertainEpistemicStatus(first.status);
    const secondUncertain = isUncertainEpistemicStatus(second.status);

    elements.push({
      kind: "box",
      label: `[${formatEpistemicBadgeFr(first.status)}] ${trimAtWordBoundary(first.mechanism || first.label, 52)}`,
      xNorm: 0.08,
      yNorm: 0.22,
      wNorm: 0.84,
      hNorm: 0.17,
      ...(firstUncertain ? { color: "#b45309" } : {}),
    });
    elements.push({
      kind: "arrow",
      label: secondUncertain ? "lien évoqué" : "entraîne",
      xNorm: 0.5,
      yNorm: 0.4,
      toXNorm: 0.5,
      toYNorm: 0.49,
      ...(secondUncertain ? { color: "#b45309" } : {}),
    });
    elements.push({
      kind: secondUncertain ? "callout" : "box",
      label: `[${formatEpistemicBadgeFr(second.status)}] ${trimAtWordBoundary(second.mechanism || second.label, 52)}`,
      xNorm: 0.08,
      yNorm: 0.5,
      wNorm: 0.84,
      hNorm: 0.17,
      ...(secondUncertain ? { color: "#b45309" } : {}),
    });
  } else if (stepLinks.length >= 3) {
    const yPositions = [0.2, 0.41, 0.62];
    stepLinks.forEach((link, idx) => {
      const uncertain = isUncertainEpistemicStatus(link.status);
      const y = yPositions[idx];
      elements.push({
        kind: uncertain && idx === stepLinks.length - 1 ? "callout" : "box",
        label: `[${formatEpistemicBadgeFr(link.status)}] ${trimAtWordBoundary(link.mechanism || link.label, 48)}`,
        xNorm: 0.08,
        yNorm: y,
        wNorm: 0.84,
        hNorm: 0.14,
        ...(uncertain ? { color: "#b45309" } : {}),
      });
      if (idx < stepLinks.length - 1) {
        elements.push({
          kind: "arrow",
          xNorm: 0.5,
          yNorm: y + 0.145,
          toXNorm: 0.5,
          toYNorm: yPositions[idx + 1] - 0.01,
          ...(isUncertainEpistemicStatus(stepLinks[idx + 1].status)
            ? { color: "#b45309" }
            : {}),
        });
      }
    });
  } else {
    // 1 causal link + explicit unknown/disputed cause
    const first = stepLinks[0];
    elements.push({
      kind: "box",
      label: `[${formatEpistemicBadgeFr(first.status)}] ${trimAtWordBoundary(first.mechanism || first.label, 54)}`,
      xNorm: 0.08,
      yNorm: 0.23,
      wNorm: 0.84,
      hNorm: 0.17,
    });
    elements.push({
      kind: "arrow",
      label: "limite",
      xNorm: 0.5,
      yNorm: 0.41,
      toXNorm: 0.5,
      toYNorm: 0.5,
      color: "#b45309",
    });
    elements.push({
      kind: "callout",
      label: `[Point contesté / inconnu] ${trimAtWordBoundary(unknownCauses[0], 52)}`,
      xNorm: 0.08,
      yNorm: 0.51,
      wNorm: 0.84,
      hNorm: 0.18,
      color: "#b45309",
    });
  }

  const uncertainLink = stepLinks.find((l) => isUncertainEpistemicStatus(l.status));
  const callout = unknownCauses[0]
    ? {
        term: "Zone d'incertitude",
        definition: trimAtWordBoundary(unknownCauses[0], 86),
      }
    : uncertainLink
      ? {
          term: formatEpistemicBadgeFr(uncertainLink.status),
          definition: trimAtWordBoundary(
            uncertainLink.attributedTo
              ? `Selon ${uncertainLink.attributedTo} — lien non présenté comme certitude absolue.`
              : "Lien présenté comme corrélation ou hypothèse selon les sources disponibles.",
            86
          ),
        }
      : {
          term: formatEpistemicBadgeFr(stepLinks[0].status),
          definition: trimAtWordBoundary(
            stepLinks[0].attributedTo
              ? `Source : ${stepLinks[0].attributedTo}`
              : stepLinks[0].label,
            82
          ),
        };

  return {
    type: "whiteboard",
    provenance: "ORIGINAL_GRAPHIC",
    headline: trimAtWordBoundary(
      params.title || "Mécanisme et chaîne causale",
      48
    ),
    paperStyle: "grid",
    ...(params.accentColor ? { accentColor: params.accentColor } : {}),
    ...(factIds.length > 0 ? { sourceFactIds: factIds } : {}),
    elements,
    callout,
  };
}

export function buildComparisonWhiteboardScene(params: {
  headline: string;
  leftTitle: string;
  leftBody: string;
  rightTitle: string;
  rightBody: string;
  callout?: { term: string; definition: string };
  sourceFactIds?: string[];
  paperStyle?: "warm" | "grid" | "blueprint";
}): WhiteboardSceneSpec {
  const elements: WhiteboardSceneSpec["elements"] = [
    {
      kind: "underline",
      xNorm: 0.14,
      yNorm: 0.19,
      wNorm: 0.72,
    },
    {
      kind: "box",
      label: `${trimAtWordBoundary(params.leftTitle, 24)} : ${trimAtWordBoundary(params.leftBody, 54)}`,
      xNorm: 0.06,
      yNorm: 0.25,
      wNorm: 0.41,
      hNorm: 0.36,
    },
    {
      kind: "arrow",
      xNorm: 0.48,
      yNorm: 0.43,
      toXNorm: 0.52,
      toYNorm: 0.43,
    },
    {
      kind: "callout",
      label: `${trimAtWordBoundary(params.rightTitle, 24)} : ${trimAtWordBoundary(params.rightBody, 54)}`,
      xNorm: 0.53,
      yNorm: 0.25,
      wNorm: 0.41,
      hNorm: 0.36,
    },
  ];

  return {
    type: "whiteboard",
    provenance: "ORIGINAL_GRAPHIC",
    headline: trimAtWordBoundary(params.headline, 48),
    paperStyle: params.paperStyle || "warm",
    ...(params.sourceFactIds && params.sourceFactIds.length > 0
      ? { sourceFactIds: Array.from(new Set(params.sourceFactIds)) }
      : {}),
    elements,
    ...(params.callout ? { callout: params.callout } : {}),
  };
}

export function buildAffectedGroupsLayeredScene(params: {
  title?: string;
  affectedGroups: EditorialImpactedGroup[];
  moodTone?: Mood;
  periodOrDate?: string;
  sourceFactIds?: string[];
}): LayeredIllustrationSceneSpec | null {
  const groups = (params.affectedGroups || []).filter(
    (g) => Boolean(g.group?.trim()) && Boolean(g.description?.trim())
  );
  if (groups.length === 0) {
    return null;
  }

  const primary = groups[0];
  const secondary = groups[1];
  const factIds = Array.from(
    new Set([
      ...(params.sourceFactIds || []),
      ...groups.flatMap((g) => g.factIds || []),
    ])
  );

  const silhouetteIdForGroup = (g: EditorialImpactedGroup, slotIdx: number) => {
    if (g.impactType === "institutional") {
      return `institution-public-${slotIdx}`;
    }
    if (g.impactType === "economic") {
      return `ville-economie-${slotIdx}`;
    }
    return `citoyens-impact-${slotIdx}`;
  };

  const propId = groups.some((g) => g.impactType === "institutional")
    ? "prop-rapport-public"
    : groups.some((g) => g.impactType === "economic")
      ? "prop-monde-economie"
      : "prop-cadre-civique";

  const layers: LayeredIllustrationSceneSpec["layers"] = [
    {
      id: "sky-backdrop",
      shape: "sky",
      xNorm: 0.5,
      yNorm: 0.36,
      parallaxSpeed: 0.18,
    },
    {
      id: "horizon-ground",
      shape: "horizon",
      xNorm: 0.5,
      yNorm: 0.78,
      parallaxSpeed: 0.35,
    },
    {
      id: silhouetteIdForGroup(primary, 1),
      shape: "silhouette",
      label: trimAtWordBoundary(primary.group, 28),
      xNorm: secondary ? 0.3 : 0.5,
      yNorm: 0.66,
      scale: 0.95,
      parallaxSpeed: 0.5,
    },
  ];

  if (secondary) {
    layers.push({
      id: silhouetteIdForGroup(secondary, 2),
      shape: "silhouette",
      label: trimAtWordBoundary(secondary.group, 28),
      xNorm: 0.72,
      yNorm: 0.67,
      scale: 0.88,
      parallaxSpeed: 0.55,
    });
  }

  layers.push({
    id: propId,
    shape: "prop",
    label: params.periodOrDate || trimAtWordBoundary(primary.figuresOrDates[0] || "", 24) || undefined,
    xNorm: 0.5,
    yNorm: 0.44,
    scale: 0.9,
    parallaxSpeed: 0.42,
  });

  layers.push({
    id: "badge-affected",
    shape: "badge",
    label: params.periodOrDate
      ? `PUBLICS CONCERNÉS · ${params.periodOrDate}`
      : "PUBLICS CONCERNÉS",
    xNorm: 0.5,
    yNorm: 0.22,
    parallaxSpeed: 0.25,
  });

  groups.slice(0, 2).forEach((g, idx) => {
    const figureOrNote = g.figuresOrDates[0]
      ? `${g.group} (${g.figuresOrDates[0]})`
      : `${g.group} : ${trimAtWordBoundary(g.description, 32)}`;
    layers.push({
      id: `caption-tag-${idx + 1}`,
      shape: "caption-tag",
      label: trimAtWordBoundary(figureOrNote, 42),
      xNorm: 0.5,
      yNorm: idx === 0 ? 0.56 : 0.68,
      parallaxSpeed: 0.3,
    });
  });

  return {
    type: "layered-illustration",
    provenance: "ORIGINAL_GRAPHIC",
    title: trimAtWordBoundary(
      params.title || `Impact : ${groups.map((g) => g.group).join(" & ")}`,
      52
    ),
    moodTone: params.moodTone || "neutral",
    ...(factIds.length > 0 ? { sourceFactIds: factIds } : {}),
    layers,
  };
}

// ============================================================================
// P3.5a: Deterministic Story Visual Archetype Classifier
// ============================================================================

const GEO_INCIDENT_KINETIC_RE =
  /\b(?:frappe|frappes|drone|drones|missile|missiles|armee|militaire|troupe|troupes|front|conflit|guerre|offensive|cessez-le-feu|navire|patrouilleur|sous-marin|detroit|mer\s+(?:du\s+nord|rouge|noire|baltique)|seisme|tremblement\s+de\s+terre|cyclone|ouragan|inondation|incendie|eruption|attentat|attaque|otage|evacuation|frontiere|corridor|ferroviaire|liaison\s+directe)\b/i;

const GEO_CONFLICT_TINT_RE =
  /\b(?:frappe|frappes|drone|drones|missile|missiles|armee|militaire|conflit|guerre|offensive|attaque|attentat|crise|alerte|seisme|tremblement|inondation|incendie|urgence|sanction|patrouilleur|sous-marin)\b/i;

const ECONOMY_MARKETS_RE =
  /\b(?:inflation|bce|fed|banque\s+centrale|taux\s+(?:d'interet|directeur)|livret\s+a|cac\s*40|bourse|nasdaq|wall\s+street|dow\s+jones|bitcoin|crypto|cryptomonnaie|pib|croissance\s+economique|recession|deficit|dette\s+publique|budget\s+de\s+l['’]etat|marche\s+financier|marches\s+financiers|actionnaires|obligation|pouvoir\s+d'achat|smic|salaire|chomage|emploi|tarif|douan|impot|fiscalite|epargnant|epargne)\b/i;

const TECH_SCIENCE_SOCIETY_RE =
  /\b(?:intelligence\s+artificielle|\bia\b|openai|mistral|algorithme|puce|semi-conducteur|spatial|nasa|esa|fusee|orbite|telescope|chercheur|chercheurs|etude\s+scientifique|recherche\s+medicale|diagnostics?|decouverte|universite|vaccin|sante\s+publique|hopital|hopitaux|medecin|biodiversite|rechauffement\s+climatique|climat|ecole|lycee|reseau\s+social|reseaux\s+sociaux|smartphone|logiciel|cyberattaque|donnees\s+personnelles|rgpd|numerique|robot|quantique)\b/i;

const POLITICAL_INSTITUTIONAL_RE =
  /\b(?:parlement|assemblee\s+nationale|senat|gouvernement|ministre|premier\s+ministre|elysee|matignon|conseil\s+constitutionnel|commission\s+europeenne|projet\s+de\s+loi|proposition\s+de\s+loi|decret|reforme|election|scrutin|presidentielle|legislatives|motion\s+de\s+censure|syndicat|greve|sommet|diplomatie|conseil\s+des\s+ministres|collectivite)\b/i;

export function classifyStoryVisualArchetype(params: {
  title?: string;
  facts?: Array<Pick<PersistedExtractedFact, "fact" | "where">>;
  category?: BroadcastNewsCategory | NewsCategory | string;
  broadcastCategory?: BroadcastNewsCategory;
  content?: string;
  text?: string;
  directorCue?: SegmentDirectorCue;
}): StoryVisualArchetype {
  const rawCorpus = [
    params.title || "",
    params.content ? params.content.slice(0, 900) : "",
    params.text ? params.text.slice(0, 900) : "",
    ...(params.facts || []).slice(0, 8).map((f) => `${f.fact || ""} ${f.where || ""}`),
  ]
    .join(" ")
    .trim();
  const normCorpus = normalizeExtractorText(rawCorpus);
  const cat = String(params.broadcastCategory || params.category || "").trim();
  const normCat = normalizeExtractorText(cat);

  if (
    (normCat === "economie" || normCat === "economy" || ECONOMY_MARKETS_RE.test(normCorpus)) &&
    !GEO_INCIDENT_KINETIC_RE.test(normCorpus)
  ) {
    return "ECONOMY_MARKETS";
  }

  if (GEO_INCIDENT_KINETIC_RE.test(normCorpus)) {
    return "GEO_INCIDENT";
  }

  if (
    (normCat === "technologie" ||
      normCat === "tech" ||
      normCat === "technology" ||
      normCat === "science" ||
      normCat === "sante" ||
      normCat === "societe" ||
      TECH_SCIENCE_SOCIETY_RE.test(normCorpus)) &&
    !POLITICAL_INSTITUTIONAL_RE.test(normCorpus)
  ) {
    return "TECH_SCIENCE_SOCIETY";
  }

  if (TECH_SCIENCE_SOCIETY_RE.test(normCorpus)) {
    return "TECH_SCIENCE_SOCIETY";
  }

  if (
    normCat === "politique" ||
    normCat === "politics" ||
    POLITICAL_INSTITUTIONAL_RE.test(normCorpus)
  ) {
    return "POLITICAL_INSTITUTIONAL";
  }

  const geoPair = resolveGeoPairFromText({
    text: rawCorpus,
    facts: params.facts as PersistedExtractedFact[] | undefined,
    category: params.category as BroadcastNewsCategory | undefined,
  });

  if (
    (normCat === "international" || normCat === "europe") &&
    (geoPair || params.directorCue?.mapFocus)
  ) {
    return "GEO_INCIDENT";
  }

  if (geoPair || params.directorCue?.mapFocus) {
    return "GEO_INCIDENT";
  }

  return "POLITICAL_INSTITUTIONAL";
}

export function isGeoConflictIncidentText(text?: string | null): boolean {
  if (!text) return false;
  return GEO_CONFLICT_TINT_RE.test(normalizeExtractorText(text));
}

// ============================================================================
// P3.3-B1 Visual Requirement Planner & Story Visual Plan
// ============================================================================

export interface BuildSegmentVisualRequirementParams {
  segment: SegmentType;
  segmentIndex?: number;
  title?: string;
  facts?: PersistedExtractedFact[];
  reasoning?: EditorialReasoningAnalysis;
  storyFormat?: ResolvedStoryFormat;
  isBreakingLimitedUpdate?: boolean;
  category?: BroadcastNewsCategory;
  avoidSceneTypes?: Set<NewsSceneSpec["type"]>;
  storyArchetype?: StoryVisualArchetype;
  isWorldRoundup?: boolean;
}

function buildDocumentarySearchQueries(params: {
  entities: string[];
  location?: string;
  periodOrDate?: string;
  title?: string;
  caption: string;
  category?: string;
}): string[] {
  const targetedQueries = expandTargetedDocumentaryQueries({
    title: params.title,
    caption: params.caption,
    entities: params.entities,
    location: params.location,
    periodOrDate: params.periodOrDate,
    category: params.category,
  });

  const queries: string[] = [...targetedQueries];
  const entityChunk = params.entities.slice(0, 2).join(" ").trim();
  const baseTopic = trimAtWordBoundary(params.title || params.caption, 42);

  if (entityChunk && params.location) {
    queries.push(`${entityChunk} ${params.location}`.trim());
  }
  if (entityChunk && params.periodOrDate) {
    queries.push(`${entityChunk} ${params.periodOrDate}`.trim());
  }
  if (params.location && baseTopic) {
    queries.push(`${params.location} ${trimAtWordBoundary(baseTopic, 28)}`.trim());
  }
  if (baseTopic) {
    queries.push(baseTopic);
  }
  if (queries.length === 0 && params.caption) {
    queries.push(trimAtWordBoundary(params.caption, 40));
  }

  return Array.from(new Set(queries.filter((q) => q.length >= 3))).slice(
    0,
    targetedQueries.length > 0 ? 5 : 3
  );
}

function detectAdvisoryConflict(params: {
  segment: SegmentType;
  suggestedSceneType?: NewsSceneSpec["type"];
  preferredMedium: VisualPreferredMedium;
  isBreakingLimitedUpdate: boolean;
}): VisualConflictRecord | undefined {
  const { segment, suggestedSceneType, preferredMedium, isBreakingLimitedUpdate } =
    params;
  const existingScene = segment.scene;
  const primaryMedia = segment.mainMedia || segment.images?.[0];
  const hasRealMedia = isRealExternalMediaAsset(primaryMedia);

  if (hasRealMedia && existingScene) {
    return {
      kind: "media_shadowed_by_scene",
      message:
        "Un média externe réel est attaché mais masqué au rendu par une scène vectorielle.",
      existingSceneType: existingScene.type,
      suggestedSceneType,
    };
  }

  if (
    isBreakingLimitedUpdate &&
    existingScene?.type === "whiteboard"
  ) {
    return {
      kind: "breaking_evidence_caution",
      message:
        "Alerte / information limitée : privilégier des preuves vérifiées plutôt qu'un schéma causal.",
      existingSceneType: existingScene.type,
      suggestedSceneType,
    };
  }

  if (
    existingScene &&
    suggestedSceneType &&
    existingScene.type !== suggestedSceneType
  ) {
    return {
      kind: "manual_scene_differs",
      message: `La scène actuelle (${existingScene.type}) est conservée ; le plan suggère ${suggestedSceneType}.`,
      existingSceneType: existingScene.type,
      suggestedSceneType,
    };
  }

  if (
    hasRealMedia &&
    Boolean(segment.licenseValidated || primaryMedia?.licenseValidated) &&
    preferredMedium !== "documentary_media" &&
    preferredMedium !== "archival_media"
  ) {
    return {
      kind: "manual_media_differs",
      message:
        "Un média validé manuellement est présent et conservé en priorité devant toute suggestion.",
      suggestedSceneType,
    };
  }

  return undefined;
}

export function buildSegmentVisualRequirement(
  params: BuildSegmentVisualRequirementParams
): SegmentVisualRequirement {
  const { segment, reasoning, title } = params;
  const segmentId = String(segment.id ?? `seg-${params.segmentIndex ?? 0}`);
  const caption = getSegmentNarrationText(segment);
  const facts =
    params.facts ||
    reasoning?.traceableFacts ||
    [];
  const storyFormat: ResolvedStoryFormat =
    params.storyFormat ||
    reasoning?.narrativePlan.formatDecision?.resolvedFormat ||
    reasoning?.narrativePlan.recommendedFormatHint ||
    "DAILY_NEWS";
  const isBreakingLimitedUpdate =
    params.isBreakingLimitedUpdate ??
    Boolean(reasoning?.narrativePlan.isBreakingLimitedUpdate);
  const category = (params.category ?? segment.category) as
    | BroadcastNewsCategory
    | undefined;
  const avoidTypes = params.avoidSceneTypes || new Set<NewsSceneSpec["type"]>();
  const storyArchetype: StoryVisualArchetype =
    params.storyArchetype ||
    classifyStoryVisualArchetype({
      title: title || caption,
      facts,
      category,
      content: caption,
      directorCue: segment.directorCue,
    });
  const isGeoArchetype = storyArchetype === "GEO_INCIDENT";
  const isWorldRoundup = Boolean(params.isWorldRoundup && isGeoArchetype);

  const matchedFacts =
    segment.sourceFactIds && segment.sourceFactIds.length > 0
      ? facts.filter((f) => f.id && segment.sourceFactIds!.includes(f.id))
      : facts.filter((f) => textMatchesSegment(f.fact, caption));
  const prioritizedFacts = matchedFacts.length > 0 ? matchedFacts : facts;

  // Date & location extraction strictly via visualExtractors.ts
  const rawDateCandidates = [
    ...prioritizedFacts.flatMap((f) =>
      parseExplicitFrenchDatesFromText(`${f.date || ""} ${f.when || ""} ${f.fact || ""}`)
    ),
    ...parseExplicitFrenchDatesFromText(`${caption} ${title || ""}`),
  ];
  const relevantPeriodOrDate = rawDateCandidates[0]?.displayDate;

  const geoPair = isGeoArchetype
    ? resolveGeoPairFromText({
        text: `${title || ""} ${caption}`,
        facts: prioritizedFacts,
        category,
      })
    : null;
  const conflictTint = isGeoArchetype && isGeoConflictIncidentText(`${title || ""} ${caption}`);
  const relevantLocation = geoPair
    ? geoPair.secondary
      ? `${geoPair.primary.placeName} ↔ ${geoPair.secondary.placeName}`
      : geoPair.primary.placeName
    : undefined;

  const entities = Array.from(
    new Set(
      [
        ...(reasoning?.centralStory.actorsAndInstitutions || []).filter(
          (actor) =>
            textMatchesSegment(actor, caption) ||
            prioritizedFacts.some((f) => f.who && normalizeExtractorText(f.who).includes(normalizeExtractorText(actor)))
        ),
        ...prioritizedFacts.map((f) => f.who).filter((w): w is string => Boolean(w?.trim())),
        ...(reasoning?.consequencesAndImpact.affectedGroups || [])
          .filter((g) => textMatchesSegment(`${g.group} ${g.description}`, caption))
          .map((g) => g.group),
        ...(geoPair ? [geoPair.primary.placeName] : []),
        ...(geoPair?.secondary ? [geoPair.secondary.placeName] : []),
      ]
        .map((e) => e.trim())
        .filter(Boolean)
    )
  ).slice(0, 6);

  const searchQueries = buildDocumentarySearchQueries({
    entities,
    location: geoPair?.primary.placeName,
    periodOrDate: relevantPeriodOrDate,
    title,
    caption,
    category,
  });

  const role = segment.narrativeRole;
  const slotType = segment.slotType;
  const normCaption = normalizeExtractorText(caption);

  const hasQuote =
    role === "QUOTES" ||
    QUOTE_WITH_MARKS_RE.test(caption) ||
    segment.scene?.type === "quote";

  const chartSpec =
    extractVerifiedChartSpec(facts, title || caption, caption) ||
    extractVerifiedTimelineSpec(facts, title || caption, caption);
  const bigNumberSpec = extractBigNumberFromText(caption, prioritizedFacts);

  const causalLinks = reasoning?.causalAnalysis.links || [];
  const supportedCausalLinks = causalLinks.filter(
    (l) => l.status !== "disputed_or_unknown"
  );
  const unknownCauses = reasoning?.causalAnalysis.unknownOrDisputedCauses || [];
  const affectedGroups = reasoning?.consequencesAndImpact.affectedGroups || [];
  const contradictions = reasoning?.uncertaintyAndNextSteps.contradictions || [];
  const unconfirmedPoints =
    reasoning?.uncertaintyAndNextSteps.unconfirmedPoints || [];

  const isUncertaintyBeat =
    role === "VIGILANCE" ||
    (isBreakingLimitedUpdate &&
      (role === "WHY_HOW" ||
        role === "WHAT_HAPPENS_NEXT" ||
        unknownCauses.length > 0 ||
        UNCERTAINTY_CUE_RE.test(normCaption))) ||
    (contradictions.length > 0 &&
      (role === "WHAT_HAPPENS_NEXT" || UNCERTAINTY_CUE_RE.test(normCaption)));

  // Determine epistemic status
  let epistemicStatus: EditorialEpistemicStatus =
    prioritizedFacts.find((f) => f.epistemicStatus)?.epistemicStatus ||
    "confirmed_fact";
  if (isUncertaintyBeat || unknownCauses.length > 0 && UNCERTAINTY_CUE_RE.test(normCaption)) {
    epistemicStatus = "disputed_or_unknown";
  } else if (role === "WHY_HOW" && causalLinks[0]) {
    epistemicStatus = causalLinks[0].status;
  } else if (role === "QUOTES") {
    epistemicStatus = "expert_interpretation";
  }

  let visualIntent: VisualRequirementIntent = "documentary_proof";
  let preferredMedium: VisualPreferredMedium = "documentary_media";
  let suggestedSceneType: NewsSceneSpec["type"] | undefined = "kinetic-type";
  let recommendedScene: NewsSceneSpec | undefined;
  let editorialRationale = "";
  let confidenceOrLimitations: string | undefined;

  const hasRealMedia = isRealExternalMediaAsset(
    segment.mainMedia || segment.images?.[0]
  );

  // 1) Breaking / limited-update strict governance: NO speculative causal diagrams
  if (isBreakingLimitedUpdate && isUncertaintyBeat) {
    visualIntent = "epistemic_caution";
    preferredMedium = "kinetic_typography";
    suggestedSceneType = "whiteboard";
    recommendedScene = {
      type: "whiteboard",
      provenance: "ORIGINAL_GRAPHIC",
      headline: "Point de vigilance · Faits en cours",
      paperStyle: "blueprint",
      elements: [
        {
          kind: "box",
          label: `[Fait confirmé] ${trimAtWordBoundary(reasoning?.centralStory.mostImportantFact || caption, 52)}`,
          xNorm: 0.08,
          yNorm: 0.24,
          wNorm: 0.84,
          hNorm: 0.16,
        },
        {
          kind: "callout",
          label: `[Point contesté / inconnu] ${trimAtWordBoundary(unknownCauses[0] || unconfirmedPoints[0] || caption, 56)}`,
          xNorm: 0.08,
          yNorm: 0.47,
          wNorm: 0.84,
          hNorm: 0.2,
          color: "#b45309",
        },
      ],
      callout: {
        term: "Information provisoire",
        definition:
          "Les causes ou bilans incomplets ne sont pas extrapolés à ce stade.",
      },
    };
    editorialRationale =
      "Alerte ou dépêche à preuves limitées : mise en scène prudente rendant l'incertitude explicite sans schéma causal spéculatif.";
    confidenceOrLimitations =
      unknownCauses[0] ||
      unconfirmedPoints[0] ||
      "Données partielles en attente de confirmation officielle.";
  } else if (role === "VIGILANCE" || isUncertaintyBeat) {
    visualIntent = "epistemic_caution";
    preferredMedium = "kinetic_typography";
    suggestedSceneType = "kinetic-type";
    recommendedScene = {
      type: "kinetic-type",
      provenance: "ORIGINAL_GRAPHIC",
      kicker: "POINT DE VIGILANCE",
      headline: "",
      highlightWords: extractSegmentHighlightWords(caption),
      alignment: "center",
    };
    editorialRationale =
      "Séquence dédiée aux réserves, contradictions ou limites documentaires : affichage sobre sans extrapolation.";
    confidenceOrLimitations =
      contradictions[0] || unconfirmedPoints[0] || unknownCauses[0];
  } else if (hasQuote) {
    const qMatch = caption.match(QUOTE_WITH_MARKS_RE);
    visualIntent = "verified_quote";
    preferredMedium = "quote_card";
    suggestedSceneType = "quote";
    recommendedScene = {
      type: "quote",
      provenance: "VERIFIED_PRESS",
      quote: qMatch?.[1]?.trim() || caption,
      speaker: extractSpeakerFromCaption(caption),
      badgeLabel: "CITATION ATTRIBUÉE",
    };
    editorialRationale =
      "Prise de parole attribuée ou citation directe vérifiée : carte citation dédiée.";
  } else if (slotType === "HOOK" || role === "HOOK") {
    if (
      isGeoArchetype &&
      geoPair &&
      storyFormat === "DAILY_NEWS" &&
      !avoidTypes.has("offline-map")
    ) {
      visualIntent = "location_context";
      preferredMedium = hasRealMedia ? "documentary_media" : "vector_scene";
      suggestedSceneType = "offline-map";
      recommendedScene = {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: {
          lat: geoPair.primary.lat,
          lon: geoPair.primary.lon,
          zoomStart: geoPair.zoomStart,
          zoomEnd: geoPair.zoomStart + 1.1,
        },
        placeName: geoPair.primary.placeName,
        countryCode: geoPair.primary.countryCode,
        regionFocus: geoPair.regionFocus,
        ...(isWorldRoundup ? { isWorldRoundup: true } : {}),
        ...(conflictTint ? { conflictTint: true } : {}),
        ...(relevantPeriodOrDate ? { dateLabel: relevantPeriodOrDate } : {}),
        ...(segment.directorCue?.pressCard
          ? { pressCard: segment.directorCue.pressCard }
          : {}),
        ...(geoPair.secondary
          ? {
              secondaryLocation: {
                lat: geoPair.secondary.lat,
                lon: geoPair.secondary.lon,
              },
              secondaryLabel: geoPair.secondary.placeName,
            }
          : {}),
        ...(geoPair.sourceFactIds.length > 0
          ? { sourceFactIds: geoPair.sourceFactIds }
          : {}),
        title: trimAtWordBoundary(title || caption, 52),
      };
      editorialRationale =
        "Accroche brève ancrée géographiquement : localisation immédiate ou image documentaire.";
    } else {
      visualIntent = hasRealMedia ? "documentary_proof" : "conceptual_illustration";
      preferredMedium = hasRealMedia ? "documentary_media" : "kinetic_typography";
      suggestedSceneType = "kinetic-type";
      recommendedScene = {
        type: "kinetic-type",
        provenance: "ORIGINAL_GRAPHIC",
        kicker: storyFormat === "DAILY_NEWS" ? "À LA UNE" : "LE JOUR EN CLAIR",
        headline: "",
        highlightWords: extractSegmentHighlightWords(caption),
        alignment: "center",
      };
      editorialRationale =
        "Accroche d'ouverture : mise en relief typographique concise ou média documentaire fort.";
    }
  } else if (
    (role === "WHAT_HAPPENED" || slotType === "QUOI" || slotType === "FLASH") &&
    !(
      storyFormat === "EXPLAINER" &&
      chartSpec &&
      /\d/.test(caption) &&
      !avoidTypes.has("d3-chart")
    )
  ) {
    // Documentary media preferred for core factual beat
    visualIntent = "documentary_proof";
    preferredMedium = "documentary_media";
    if (isGeoArchetype && geoPair && !hasRealMedia && !avoidTypes.has("offline-map")) {
      visualIntent = "location_context";
      suggestedSceneType = "offline-map";
      recommendedScene = {
        type: "offline-map",
        provenance: "PUBLIC_DATA",
        location: {
          lat: geoPair.primary.lat,
          lon: geoPair.primary.lon,
          zoomStart: geoPair.zoomStart,
          zoomEnd: geoPair.zoomStart + 1.1,
        },
        placeName: geoPair.primary.placeName,
        countryCode: geoPair.primary.countryCode,
        regionFocus: geoPair.regionFocus,
        ...(isWorldRoundup ? { isWorldRoundup: true } : {}),
        ...(conflictTint ? { conflictTint: true } : {}),
        ...(relevantPeriodOrDate ? { dateLabel: relevantPeriodOrDate } : {}),
        ...(segment.directorCue?.pressCard
          ? { pressCard: segment.directorCue.pressCard }
          : {}),
        ...(geoPair.secondary
          ? {
              secondaryLocation: {
                lat: geoPair.secondary.lat,
                lon: geoPair.secondary.lon,
              },
              secondaryLabel: geoPair.secondary.placeName,
            }
          : {}),
        ...(geoPair.sourceFactIds.length > 0
          ? { sourceFactIds: geoPair.sourceFactIds }
          : {}),
        title: trimAtWordBoundary(title || caption, 54),
      };
      editorialRationale =
        "Fait central situé géographiquement : média documentaire prioritaire, repli carte vérifiée.";
    } else if (
      !isGeoArchetype &&
      segment.directorCue?.pressCard &&
      !hasRealMedia &&
      !avoidTypes.has("layered-illustration") &&
      storyArchetype !== "ECONOMY_MARKETS"
    ) {
      visualIntent = "documentary_proof";
      preferredMedium = "illustration_scene";
      suggestedSceneType = "layered-illustration";
      recommendedScene = {
        type: "layered-illustration",
        provenance: "VERIFIED_PRESS",
        sourceLabel: segment.directorCue.pressCard.publisher,
        title: trimAtWordBoundary(segment.directorCue.pressCard.headline, 64),
        pressCard: segment.directorCue.pressCard,
        moodTone: segment.mood || "neutral",
        layers: [],
      };
      editorialRationale =
        "Fait central documenté : fiche de presse sourcée avec mots-clés surlignés sans carte inutile.";
    } else if (bigNumberSpec && !hasRealMedia && !avoidTypes.has("big-number")) {
      suggestedSceneType = "big-number";
      recommendedScene = {
        type: "big-number",
        provenance: "ORIGINAL_GRAPHIC",
        formattedValue: bigNumberSpec.formattedValue,
        unit: bigNumberSpec.unit,
        ...(bigNumberSpec.sourceFactIds.length > 0
          ? { sourceFactIds: bigNumberSpec.sourceFactIds }
          : {}),
      };
      editorialRationale =
        "Fait central chiffré : média documentaire prioritaire ou indicateur clé si aucun média n'est retenu.";
    } else if (
      storyArchetype === "ECONOMY_MARKETS" &&
      segment.directorCue?.pressCard &&
      !hasRealMedia &&
      !avoidTypes.has("layered-illustration")
    ) {
      visualIntent = "documentary_proof";
      preferredMedium = "illustration_scene";
      suggestedSceneType = "layered-illustration";
      recommendedScene = {
        type: "layered-illustration",
        provenance: "VERIFIED_PRESS",
        sourceLabel: segment.directorCue.pressCard.publisher,
        title: trimAtWordBoundary(segment.directorCue.pressCard.headline, 64),
        pressCard: segment.directorCue.pressCard,
        moodTone: segment.mood || "neutral",
        layers: [],
      };
      editorialRationale =
        "Sujet économie/marchés : carte documentaire de presse privilégiée en l'absence de graphique.";
    } else {
      suggestedSceneType = "kinetic-type";
      recommendedScene = {
        type: "kinetic-type",
        provenance: "ORIGINAL_GRAPHIC",
        kicker: "FAITS ÉTABLIS",
        headline: "",
        highlightWords: extractSegmentHighlightWords(caption),
        alignment: "left",
      };
      editorialRationale =
        "Fait principal établi : média documentaire ou d'archive privilégié pour ancrer la preuve visuelle.";
    }
  } else if (
    storyFormat === "EXPLAINER" &&
    !isBreakingLimitedUpdate &&
    (role === "WHY_HOW" || slotType === "POURQUOI" || role === "CONTEXT") &&
    supportedCausalLinks.length >= 2 &&
    (!chartSpec || !avoidTypes.has("whiteboard"))
  ) {
    // Rich EXPLAINER causal mechanism -> multi-step WhiteboardScene preserving epistemic labels
    const causalScene = buildMultiStepCausalWhiteboardScene({
      title: "Mécanisme et chaîne causale",
      causalLinks: causalLinks.slice(0, 3),
      unknownOrDisputedCauses: unknownCauses,
      sourceFactIds: segment.sourceFactIds,
    });
    if (causalScene) {
      visualIntent = "causal_diagram";
      preferredMedium = "vector_scene";
      suggestedSceneType = "whiteboard";
      recommendedScene = causalScene;
      editorialRationale =
        "Sujet explicatif appuyé sur plusieurs liens causaux documentés : schéma tableau blanc multi-étapes conservant le statut épistémique de chaque lien.";
      if (causalLinks.some((l) => isUncertainEpistemicStatus(l.status))) {
        confidenceOrLimitations =
          "Certains liens relèvent d'une corrélation ou d'une hypothèse et sont explicitement étiquetés comme tels.";
      }
    }
  } else if (
    chartSpec &&
    !avoidTypes.has("d3-chart") &&
    (role === "WHY_HOW" ||
      slotType === "POURQUOI" ||
      role === "CONCRETE_IMPACT" ||
      /\d/.test(caption))
  ) {
    visualIntent = "quantitative_chart";
    preferredMedium = "vector_scene";
    suggestedSceneType = "d3-chart";
    recommendedScene = chartSpec;
    editorialRationale =
      chartSpec.chartKind === "timeline"
        ? "Jalons datés vérifiés dans les faits : frise chronologique structurée."
        : "Données numériques comparables de même unité : graphique D3 vérifié.";
  } else if (
    storyFormat === "EXPLAINER" &&
    !isBreakingLimitedUpdate &&
    (role === "WHO_IS_AFFECTED" ||
      role === "CONCRETE_IMPACT" ||
      slotType === "FRANCE") &&
    affectedGroups.length >= 1 &&
    !avoidTypes.has("layered-illustration")
  ) {
    // Compare overlooked gap or render affected groups layered illustration
    const overlooked = reasoning?.overlookedDimension;
    if (
      overlooked?.grounded &&
      (overlooked.angleType === "claims_vs_facts_gap" ||
        overlooked.angleType === "announcement_vs_implementation") &&
      !avoidTypes.has("whiteboard")
    ) {
      visualIntent = "causal_diagram";
      preferredMedium = "vector_scene";
      suggestedSceneType = "whiteboard";
      recommendedScene = buildComparisonWhiteboardScene({
        headline:
          overlooked.angleType === "claims_vs_facts_gap"
            ? "Déclarations vs faits vérifiés"
            : "Annonce vs mise en œuvre",
        leftTitle: "Annonce / cadre",
        leftBody: reasoning?.centralStory.mainEvent || title || caption,
        rightTitle: "Constat vérifié",
        rightBody: overlooked.explanation,
        sourceFactIds: overlooked.factIds,
      });
      editorialRationale =
        "Mise en regard explicite entre l'annonce ou les déclarations et la réalité documentée.";
    } else {
      const layeredScene = buildAffectedGroupsLayeredScene({
        title:
          affectedGroups.length >= 2
            ? "Qui est concerné ?"
            : `Impact : ${affectedGroups[0].group}`,
        affectedGroups,
        moodTone: segment.mood,
        periodOrDate: relevantPeriodOrDate,
        sourceFactIds: segment.sourceFactIds,
      });
      if (layeredScene) {
        visualIntent = "conceptual_illustration";
        preferredMedium = "illustration_scene";
        suggestedSceneType = "layered-illustration";
        recommendedScene = layeredScene;
        editorialRationale =
          "Illustration éditoriale stratifiée présentant les publics et secteurs concernés.";
      }
    }
  } else if (isGeoArchetype && geoPair && !avoidTypes.has("offline-map")) {
    visualIntent = "location_context";
    preferredMedium = "vector_scene";
    suggestedSceneType = "offline-map";
    recommendedScene = {
      type: "offline-map",
      provenance: "PUBLIC_DATA",
      location: {
        lat: geoPair.primary.lat,
        lon: geoPair.primary.lon,
        zoomStart: geoPair.zoomStart,
        zoomEnd: geoPair.zoomStart + 1.1,
      },
      placeName: geoPair.primary.placeName,
      countryCode: geoPair.primary.countryCode,
      regionFocus: geoPair.regionFocus,
      ...(isWorldRoundup ? { isWorldRoundup: true } : {}),
      ...(conflictTint ? { conflictTint: true } : {}),
      ...(relevantPeriodOrDate ? { dateLabel: relevantPeriodOrDate } : {}),
      ...(segment.directorCue?.pressCard
        ? { pressCard: segment.directorCue.pressCard }
        : {}),
      ...(geoPair.secondary
        ? {
            secondaryLocation: {
              lat: geoPair.secondary.lat,
              lon: geoPair.secondary.lon,
            },
            secondaryLabel: geoPair.secondary.placeName,
          }
        : {}),
      ...(geoPair.sourceFactIds.length > 0
        ? { sourceFactIds: geoPair.sourceFactIds }
        : {}),
      title: trimAtWordBoundary(title || caption, 54),
    };
    editorialRationale =
      geoPair.secondary
        ? "Relation géographique documentée entre deux lieux vérifiés : carte contextuelle."
        : "Ancrage territorial explicite : carte hors ligne centrée sur le lieu concerné.";
  } else if (bigNumberSpec && !avoidTypes.has("big-number")) {
    visualIntent = "impact_kpi";
    preferredMedium = "vector_scene";
    suggestedSceneType = "big-number";
    recommendedScene = {
      type: "big-number",
      provenance: "ORIGINAL_GRAPHIC",
      formattedValue: bigNumberSpec.formattedValue,
      unit: bigNumberSpec.unit,
      ...(bigNumberSpec.sourceFactIds.length > 0
        ? { sourceFactIds: bigNumberSpec.sourceFactIds }
        : {}),
      badgeLabel:
        role === "CONCRETE_IMPACT" ? "IMPACT CONCRET" : "CHIFFRE CLÉ",
    };
    editorialRationale =
      "Indicateur chiffré vérifié mis en exergue pour ancrer la portée du fait.";
  } else if (segment.directorCue?.pressCard && !avoidTypes.has("layered-illustration")) {
    visualIntent = "documentary_proof";
    preferredMedium = "illustration_scene";
    suggestedSceneType = "layered-illustration";
    recommendedScene = {
      type: "layered-illustration",
      provenance: "VERIFIED_PRESS",
      sourceLabel: segment.directorCue.pressCard.publisher,
      title: trimAtWordBoundary(segment.directorCue.pressCard.headline, 64),
      pressCard: segment.directorCue.pressCard,
      moodTone: segment.mood || "neutral",
      layers: [],
    };
    editorialRationale =
      "Coupure de presse vérifiée associée aux mots-clés surlignés de la séquence.";
  } else {
    visualIntent =
      storyFormat === "DAILY_NEWS"
        ? "documentary_proof"
        : "conceptual_illustration";
    preferredMedium = hasRealMedia ? "documentary_media" : "kinetic_typography";
    suggestedSceneType = "kinetic-type";
    recommendedScene = {
      type: "kinetic-type",
      provenance: "ORIGINAL_GRAPHIC",
      kicker:
        slotType === "OUTRO" || role === "WHAT_HAPPENS_NEXT"
          ? "À SUIVRE"
          : (category ? String(category).toUpperCase() : "ESSENTIEL"),
      headline: "",
      highlightWords: extractSegmentHighlightWords(caption),
      alignment: "center",
    };
    editorialRationale =
      storyFormat === "DAILY_NEWS"
        ? "Format JT concis : visuel direct lisible immédiatement sans surcharge explicative."
        : "Complément visuel sobre en cohérence avec la séquence éditoriale.";
  }

  // DAILY_NEWS safety check: never recommend multi-step causal diagrams in DAILY_NEWS
  if (
    storyFormat === "DAILY_NEWS" &&
    visualIntent === "causal_diagram"
  ) {
    const canFallbackMap = isGeoArchetype && Boolean(geoPair) && !avoidTypes.has("offline-map");
    const canFallbackNumber = Boolean(bigNumberSpec) && !avoidTypes.has("big-number");
    visualIntent = canFallbackMap
      ? "location_context"
      : canFallbackNumber
        ? "impact_kpi"
        : "documentary_proof";
    preferredMedium = "documentary_media";
    suggestedSceneType = canFallbackMap
      ? "offline-map"
      : canFallbackNumber
        ? "big-number"
        : "kinetic-type";
    recommendedScene = undefined;
    editorialRationale =
      "Brève JT : priorité aux repères visuels directs (média documentaire, carte ou chiffre clé) sans schéma causal complexe.";
  }

  if (isBreakingLimitedUpdate && !confidenceOrLimitations) {
    confidenceOrLimitations =
      "Dépêche ou alerte à périmètre limité : vérifier chaque nouveau bilan avant enrichissement visuel.";
  }

  const conflict = detectAdvisoryConflict({
    segment,
    suggestedSceneType,
    preferredMedium,
    isBreakingLimitedUpdate,
  });

  return {
    segmentId,
    visualIntent,
    preferredMedium,
    requiredEntities: entities,
    ...(relevantLocation ? { relevantLocation } : {}),
    ...(relevantPeriodOrDate ? { relevantPeriodOrDate } : {}),
    epistemicStatus,
    ...(suggestedSceneType ? { suggestedSceneType } : {}),
    ...(recommendedScene ? { recommendedScene } : {}),
    searchQueries,
    editorialRationale,
    ...(confidenceOrLimitations ? { confidenceOrLimitations } : {}),
    ...(conflict ? { conflict } : {}),
    advisoryOnly: true,
  };
}

export function buildStoryVisualPlan(params: {
  segments: SegmentType[];
  title?: string;
  facts?: PersistedExtractedFact[];
  reasoning?: EditorialReasoningAnalysis;
  storyFormat?: ResolvedStoryFormat;
  isBreakingLimitedUpdate?: boolean;
  category?: BroadcastNewsCategory;
  storyArchetype?: StoryVisualArchetype;
  isWorldRoundup?: boolean;
}): StoryVisualPlan {
  const storyFormat: ResolvedStoryFormat =
    params.storyFormat ||
    params.reasoning?.narrativePlan.formatDecision?.resolvedFormat ||
    params.reasoning?.narrativePlan.recommendedFormatHint ||
    "DAILY_NEWS";
  const isBreakingLimitedUpdate =
    params.isBreakingLimitedUpdate ??
    Boolean(params.reasoning?.narrativePlan.isBreakingLimitedUpdate);
  const storyArchetype: StoryVisualArchetype =
    params.storyArchetype ||
    classifyStoryVisualArchetype({
      title: params.title,
      facts: params.facts || params.reasoning?.traceableFacts,
      category: params.category,
      content: params.segments.map((s) => s.text || "").join(" "),
    });

  const requirements: SegmentVisualRequirement[] = [];
  const usedSubstantiveTypes = new Set<NewsSceneSpec["type"]>();
  let previousSuggestedType: string | undefined;

  params.segments.forEach((segment, idx) => {
    // In EXPLAINER mode, discourage repeating substantive templates across segments;
    // in all modes, prevent immediately consecutive scene type repetition.
    const avoidSceneTypes =
      storyFormat === "EXPLAINER"
        ? new Set<NewsSceneSpec["type"]>(
            Array.from(usedSubstantiveTypes).filter((t) => t !== "kinetic-type")
          )
        : previousSuggestedType && previousSuggestedType !== "kinetic-type"
          ? new Set<NewsSceneSpec["type"]>([
              previousSuggestedType as NewsSceneSpec["type"],
            ])
          : new Set<NewsSceneSpec["type"]>();

    const req = buildSegmentVisualRequirement({
      segment,
      segmentIndex: idx,
      title: params.title,
      facts: params.facts,
      reasoning: params.reasoning,
      storyFormat,
      isBreakingLimitedUpdate,
      category: params.category,
      avoidSceneTypes,
      storyArchetype,
      isWorldRoundup: params.isWorldRoundup,
    });

    requirements.push(req);
    if (req.suggestedSceneType && req.suggestedSceneType !== "kinetic-type") {
      usedSubstantiveTypes.add(req.suggestedSceneType);
    }
    previousSuggestedType = req.suggestedSceneType;
  });

  const templateSequence = requirements.map((r) =>
    r.preferredMedium === "documentary_media" || r.preferredMedium === "archival_media"
      ? `${r.preferredMedium}:${r.suggestedSceneType || r.visualIntent}`
      : r.suggestedSceneType || r.visualIntent
  );

  const consecutiveRepeatWarnings: string[] = [];
  for (let i = 1; i < requirements.length; i++) {
    const prev = requirements[i - 1];
    const curr = requirements[i];
    if (
      prev.suggestedSceneType &&
      curr.suggestedSceneType &&
      prev.suggestedSceneType === curr.suggestedSceneType &&
      prev.suggestedSceneType !== "kinetic-type" &&
      prev.preferredMedium !== "documentary_media"
    ) {
      consecutiveRepeatWarnings.push(
        `Répétition visuelle potentielle (${curr.suggestedSceneType}) sur les séquences ${i} et ${i + 1}.`
      );
    }
  }

  const uniqueVisualTypes = new Set(templateSequence).size;
  const conflictsCount = requirements.filter((r) => Boolean(r.conflict)).length;

  return {
    resolvedFormat: storyFormat,
    isBreakingLimitedUpdate,
    storyArchetype,
    ...(params.isWorldRoundup ? { isWorldRoundup: true } : {}),
    requirements,
    templateSequence,
    diversitySummary: {
      uniqueVisualTypes,
      consecutiveRepeatWarnings,
      conflictsCount,
    },
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Attaches advisory visual requirements onto segments WITHOUT modifying any
 * existing `scene`, `mainMedia`, manual edits, or approval fields.
 */
export function attachAdvisoryVisualPlanToSegments(
  segments: SegmentType[],
  visualPlan: StoryVisualPlan
): SegmentType[] {
  return segments.map((seg, idx) => {
    const req =
      visualPlan.requirements[idx] ||
      visualPlan.requirements.find((r) => r.segmentId === String(seg.id));
    if (!req) return seg;
    return {
      ...seg,
      visualRequirement: req,
    };
  });
}
