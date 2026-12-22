import type {
  AspectRatioPreset,
  EditionMediaDeduplicationWarning,
  MediaAssetType,
  MediaCategory,
  MediaEvidenceEvaluation,
  MediaOrientation,
  PersistedExtractedFact,
  SegmentType,
  SegmentVisualRequirement,
  Tab,
} from "@/types";
import {
  classifyMediaLicenseRights,
  hasKnownVerifiedLicense,
  isAiReconstructionMedia,
  isFreeEditorialProviderLicense,
  isVectorOrDataScene,
} from "@/lib/renderedMedia";
import {
  normalizeExtractorText,
  parseExplicitFrenchDatesFromText,
  resolveGeoContextFromText,
} from "@/lib/visualExtractors";
import { isBlockedCommercialAutoDomain } from "@/lib/mediaDomainRules";

const EVIDENCE_STOP_WORDS = new Set([
  "le", "la", "les", "un", "une", "des", "du", "de", "au", "aux", "et", "ou",
  "en", "dans", "sur", "pour", "par", "avec", "sans", "sous", "ce", "cet",
  "cette", "ces", "son", "sa", "ses", "leur", "leurs", "qui", "que", "quoi",
  "dont", "est", "sont", "ont", "fait", "faire", "etre", "avoir", "plus",
  "moins", "tres", "bien", "apres", "avant", "selon", "comme", "entre",
  "vers", "chez", "contre", "depuis", "pendant", "tout", "tous", "toute",
  "toutes", "autre", "autres", "cest", "surtout", "alors", "donc", "mais",
  "the", "and", "for", "with", "from", "this", "that", "into", "over", "under",
  "photo", "image", "video", "picture", "file", "wikimedia", "commons",
  "openverse", "unsplash", "pixabay", "europeana", "actualite", "actualites",
  "article", "sujet", "nouveau", "nouvelle", "jour", "france",
]);

const LOW_QUALITY_STOCK_PATTERN =
  /\b(logo|icon|favicon|avatar|placeholder|clipart|watermark|sample|blank|mockup|banner|template|emoji|sticker)\b/i;

const CONCEPTUAL_MISLEADING_CUE_PATTERN =
  /\b(3d\s*render|concept\s*art|conceptual|abstract\s*background|neon\s*sign|question\s*mark|thumbs?\s*up|gold\s*coins|chess\s*piece|puzzle\s*piece|broken\s*chain|smiley|cartoon|caricature|satire|parody|parodie)\b/i;

const EXPLANATORY_MEDIA_CUE_PATTERN =
  /\b(diagram|diagramme|schema|sch[eé]ma|infographic|infographie|chart|graph|graphique|timeline|frise|vector|vecteur|vector\s+illustration|schematic|blueprint|map|carte)\b/i;

const DOCUMENTARY_PRESS_CUE_PATTERN =
  /\b(presse|journalis|reportage|conference\s*de\s*presse|assemblee|parlement|ministere|tribunal|gare|centrale|usine|manifestation|sommet|reunion|signature|palais|aeroport|port|hopital|chantier|archive)\b/i;

const GENERIC_STOCK_REJECT_PATTERN =
  /\b(abstract|abstract\s*art|fond\s*abstrait|handshake|shaking\s*hands|poignee\s*de\s*main|office\s*meeting|business\s*meeting|corporate\s*office|reunion\s+de\s+bureau|teamwork|business\s*people|corporate\s*team|happy\s*employees|desk\s+laptop\s+coffee|stock\s*photo)\b/i;

const OFF_TOPIC_SEASONAL_NATURE_PATTERN =
  /\b(autumn\s+leaves|fall\s+leaves|maple\s+leaf|maple\s+leaves|autumn\s+foliage|feuilles\s+mortes|feuilles\s+d[\s'’]+automne|falling\s+leaves|autumn\s+forest|winter\s+forest|snowy\s+forest)\b/i;

const STORY_NATURE_SEASON_CUE_PATTERN =
  /\b(automne|autumn|foret|forest|arbre|arbres|feuille|feuilles|climat|meteo|weather|agriculture|recolte|parc|nature|ecologie|environnement|incendie|secheresse|neige|hiver|printemps|saison)\b/i;

const PORTRAIT_CUE_PATTERN =
  /\b(portrait|headshot|official\s*portrait|portrait\s*officiel|face|visage|president|presidente|ministre|premier\s*ministre|prime\s*minister|chancelier|chanceliere|chancellor|maire|mayor|senateur|depute|dirigeant|leader|diplomate|gouverneur|pdg|ceo)\b/i;

export interface MediaEvidenceCandidateInput {
  id?: string | number;
  mediaId?: string;
  url?: string;
  sourceUrl?: string;
  title?: string;
  description?: string;
  attribution?: string;
  author?: string;
  source?: string;
  provider?: string;
  provenance?: string;
  generatedByAi?: boolean;
  license?: string;
  licenseUrl?: string;
  editorialUseAllowed?: boolean;
  type?: "image" | "video" | "map";
  mediaType?: "image" | "video";
  width?: number;
  height?: number;
  duration?: number;
  imageSha256?: string;
  publishedAt?: string;
  capturedAt?: string;
  retrievedAt?: string;
  tags?: string[];
  locationHint?: string;
  mediaCategory?: MediaCategory;
  stylePreset?: string;
  visualIntent?: string;
  visualStatus?: "pending_review" | "approved" | "rejected";
  manualCleared?: boolean;
  virin?: string;
  nonEndorsementDisclaimer?: string;
  stateOfficialSource?: boolean;
}

export interface MediaEvidenceContext {
  queryTokens?: string[];
  segmentText?: string;
  articleTitle?: string;
  facts?: PersistedExtractedFact[];
  visualRequirement?: SegmentVisualRequirement;
  orientation?: MediaOrientation;
  aspectRatio?: AspectRatioPreset;
  minWidth?: number;
  minHeight?: number;
  minScore?: number;
  requireVerifiedLicense?: boolean;
  requireDocumentaryProof?: boolean;
  strictDocumentaryOnly?: boolean;
  usedExactKeys?: ReadonlySet<string>;
  usedNearKeys?: ReadonlySet<string>;
  continuityEntities?: string[];
}

export interface RankedMediaEvidenceResult<T extends MediaEvidenceCandidateInput> {
  item: T;
  evaluation: MediaEvidenceEvaluation;
}

function normalizeTermText(raw?: string | null): string {
  return normalizeExtractorText(raw || "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeEvidenceTerms(raw?: string | null): string[] {
  return normalizeTermText(raw)
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !EVIDENCE_STOP_WORDS.has(t) && !/^\d+$/.test(t));
}

function normalizeFrenchStem(token: string): string {
  let s = token.toLowerCase();
  if (s.length <= 4) return s;
  if (s.endsWith("eaux") || s.endsWith("aux")) return `${s.slice(0, -3)}al`;
  if (s.endsWith("ions") || s.endsWith("tion")) return s.slice(0, -3);
  if (s.endsWith("ements")) return s.slice(0, -6);
  if (s.endsWith("ement")) return s.slice(0, -5);
  if (s.endsWith("es") && s.length > 5) return s.slice(0, -2);
  if (s.endsWith("s") || s.endsWith("x")) return s.slice(0, -1);
  return s;
}

function termsMatchSafely(a: string, b: string): boolean {
  if (a === b) return true;
  const stemA = normalizeFrenchStem(a);
  const stemB = normalizeFrenchStem(b);
  if (stemA === stemB && stemA.length >= 4) return true;
  if (a.length >= 6 && b.length >= 6 && (a.startsWith(b) || b.startsWith(a))) {
    const shorter = Math.min(a.length, b.length);
    const longer = Math.max(a.length, b.length);
    return shorter / longer >= 0.72;
  }
  return false;
}

function extractCapitalizedEntities(raw?: string | null): string[] {
  const text = (raw || "").trim();
  if (!text) return [];
  const matches = text.match(/\b([A-ZÀ-Ö][A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]{2,}(?:\s+[A-ZÀ-Ö][A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]{2,})*)/g) || [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of matches) {
    const cleaned = m.trim();
    const norm = normalizeTermText(cleaned);
    if (!norm || EVIDENCE_STOP_WORDS.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push(cleaned);
  }
  return out;
}

function extractYearsFromText(raw?: string | null): number[] {
  if (!raw) return [];
  const matches = raw.match(/\b(18\d{2}|19\d{2}|20\d{2})\b/g) || [];
  return Array.from(new Set(matches.map((y) => Number(y)).filter((y) => y >= 1800 && y <= 2100)));
}

function extractIsoYear(raw?: string | null): number | null {
  if (!raw) return null;
  const m = raw.match(/\b(18\d{2}|19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

function extractYearSet(inputs: Array<string | undefined | null>): number[] {
  const years = new Set<number>();
  for (const inp of inputs) {
    if (!inp) continue;
    const direct = extractIsoYear(inp);
    if (direct !== null) years.add(direct);
    for (const y of extractYearsFromText(inp)) years.add(y);
    for (const parsed of parseExplicitFrenchDatesFromText(inp)) {
      const y = extractIsoYear(parsed.displayDate);
      if (y !== null) years.add(y);
    }
  }
  return Array.from(years).sort((a, b) => a - b);
}

/**
 * Normalize a media URL for edition-level duplicate detection while keeping distinct assets separate.
 */
export function normalizeCanonicalMediaUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const trackingParams = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "w",
      "h",
      "width",
      "height",
      "auto",
      "fit",
      "q",
    ];
    for (const key of trackingParams) {
      parsed.searchParams.delete(key);
    }
    parsed.hash = "";
    const normalizedPath = parsed.pathname.replace(/\/+$/, "");
    const qs = parsed.searchParams.toString();
    return `${parsed.protocol.toLowerCase()}//${parsed.hostname.toLowerCase()}${normalizedPath}${qs ? `?${qs}` : ""}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

export function buildMediaCandidateDeduplicationKeys(
  candidate: MediaEvidenceCandidateInput
): {
  exactKeys: string[];
  nearKeys: string[];
  primaryKey: string;
} {
  const exactKeys: string[] = [];
  const nearKeys: string[] = [];

  if (candidate.imageSha256?.trim()) {
    exactKeys.push(`sha:${candidate.imageSha256.trim().toLowerCase()}`);
  }
  const canonicalUrl = normalizeCanonicalMediaUrl(candidate.url);
  if (canonicalUrl) {
    exactKeys.push(`url:${canonicalUrl}`);
  }
  const provider = (candidate.provider || "").trim().toLowerCase();
  const mediaId = String(candidate.mediaId || candidate.id || "").trim();
  if (mediaId && mediaId !== candidate.url) {
    exactKeys.push(`id:${provider || "any"}:${mediaId.toLowerCase()}`);
  }

  const titleTokens = tokenizeEvidenceTerms(candidate.title || candidate.description || "")
    .slice(0, 6)
    .sort()
    .join("-");
  if (titleTokens.length >= 6) {
    nearKeys.push(`near:${provider || "any"}:${titleTokens}`);
  }

  return {
    exactKeys,
    nearKeys,
    primaryKey: exactKeys[0] || nearKeys[0] || "unknown",
  };
}

/**
 * Deterministic media category classification without relying on provider names alone.
 */
export function classifyMediaCandidateCategory(
  candidate: MediaEvidenceCandidateInput
): MediaCategory {
  if (
    candidate.provider === "generated" ||
    candidate.provenance === "AI_RECONSTRUCTION" ||
    candidate.generatedByAi === true ||
    isAiReconstructionMedia(candidate as unknown as MediaAssetType)
  ) {
    return "ai_reconstruction";
  }

  if (candidate.type === "map") {
    return "map_or_data_viz";
  }

  if (candidate.mediaCategory) {
    return candidate.mediaCategory;
  }

  const combinedText = [
    candidate.title || "",
    candidate.description || "",
    ...(candidate.tags || []),
    candidate.url || "",
  ]
    .join(" ")
    .trim();

  if (
    (/\.svg(?:\?|$)/i.test(candidate.url || "") &&
      !(candidate.url || "").startsWith("/assets/entities/")) ||
    /\b(infographic|infographie|chart|graphique|timeline|frise)\b/i.test(combinedText)
  ) {
    return EXPLANATORY_MEDIA_CUE_PATTERN.test(combinedText)
      ? "explanatory_illustration"
      : "map_or_data_viz";
  }

  if (EXPLANATORY_MEDIA_CUE_PATTERN.test(combinedText)) {
    return "explanatory_illustration";
  }

  if (
    candidate.provider === "wikimedia" ||
    candidate.provider === "nasa" ||
    candidate.provider === "dvids" ||
    candidate.provider === "europeana" ||
    candidate.provenance === "VERIFIED_PRESS" ||
    candidate.provenance === "PUBLIC_DATA"
  ) {
    return "documentary_archival";
  }

  if (
    candidate.provider === "openverse" &&
    (Boolean(candidate.capturedAt) ||
      Boolean(candidate.locationHint) ||
      DOCUMENTARY_PRESS_CUE_PATTERN.test(normalizeExtractorText(combinedText)))
  ) {
    return "documentary_archival";
  }

  return "thematic_stock";
}

function computeRequiredEntityList(context: MediaEvidenceContext): string[] {
  const fromReq = context.visualRequirement?.requiredEntities || [];
  const fromFacts = (context.facts || []).flatMap((f) => [f.who || "", f.where || ""]);
  const fromTitle = extractCapitalizedEntities(context.articleTitle);
  const fromSeg = extractCapitalizedEntities(context.segmentText);

  const combined = [...fromReq, ...fromFacts, ...fromTitle, ...fromSeg]
    .map((e) => e.trim())
    .filter((e) => {
      const norm = normalizeTermText(e);
      return norm.length >= 3 && !EVIDENCE_STOP_WORDS.has(norm);
    });

  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const item of combined) {
    const key = normalizeTermText(item);
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(item);
    }
  }
  return deduped.slice(0, 8);
}

/**
 * Evidence-aware 10-dimension deterministic evaluation of a media candidate.
 */
export function evaluateMediaCandidateEvidence(
  candidate: MediaEvidenceCandidateInput,
  context: MediaEvidenceContext = {}
): MediaEvidenceEvaluation {
  const warnings: string[] = [];
  const reasons: string[] = [];

  const mediaCategory = classifyMediaCandidateCategory(candidate);
  const isAi = mediaCategory === "ai_reconstruction";

  const visualIntent = context.visualRequirement?.visualIntent;
  const preferredMedium = context.visualRequirement?.preferredMedium;
  const epistemicStatus = context.visualRequirement?.epistemicStatus;
  const requiresDocumentaryProof =
    context.requireDocumentaryProof ??
    (visualIntent === "documentary_proof" ||
      preferredMedium === "documentary_media" ||
      preferredMedium === "archival_media");

  const cleanUrl = (candidate.url || "").trim();
  const rawEditorialAllowed = candidate.editorialUseAllowed !== false;
  const licenseText = (candidate.license || "").trim();
  const hasExplicitLicense = licenseText.length > 0;
  const normLicense = normalizeExtractorText(licenseText);
  const licenseRights = classifyMediaLicenseRights(licenseText, {
    editorialUseAllowed: rawEditorialAllowed,
    isAiReconstruction: isAi,
    aiVisualStatus: candidate.visualStatus,
  });
  const verifiedRights = hasExplicitLicense
    ? hasKnownVerifiedLicense(licenseText) &&
      !licenseRights.commercialUseRestricted &&
      !licenseRights.noDerivativesRestriction &&
      (isFreeEditorialProviderLicense(licenseText) ||
        /^creative commons\s+(?:cc0|zero|by(?:\s|$|-sa)|attribution(?:\s|$))/i.test(
          normLicense
        ))
    : false;
  const rightsRejected =
    !rawEditorialAllowed ||
    (hasExplicitLicense && !hasKnownVerifiedLicense(licenseText)) ||
    (Boolean(context.requireVerifiedLicense) && !verifiedRights);

  if (
    !rightsRejected &&
    licenseRights.noDerivativesRestriction &&
    !licenseRights.commercialUseRestricted
  ) {
    warnings.push(
      `Licence sans modification (${licenseText}) : usage commercial autorisé, mais recadrage/transformation dérivée soumis à vérification.`
    );
  }

  if (
    !cleanUrl ||
    cleanUrl.startsWith("data:image/svg+xml") ||
    isBlockedCommercialAutoDomain(cleanUrl, { manualCleared: candidate.manualCleared }) ||
    isBlockedCommercialAutoDomain(candidate.sourceUrl, { manualCleared: candidate.manualCleared })
  ) {
    const isBlockedDomain =
      isBlockedCommercialAutoDomain(cleanUrl, { manualCleared: candidate.manualCleared }) ||
      isBlockedCommercialAutoDomain(candidate.sourceUrl, { manualCleared: candidate.manualCleared });
    const msg = isBlockedDomain
      ? "Domaine exclu de l'ingestion commerciale automatique (licence de diffusion restreinte)."
      : "URL média absente ou placeholder SVG interne non exploitable.";
    return {
      overallScore: 0,
      accepted: false,
      mediaCategory,
      requiresDocumentaryProof,
      isThematicIllustrationOnly: mediaCategory === "thematic_stock",
      editorialEligible: false,
      hasVerifiedRights: false,
      scores: {
        entityRelevance: 0,
        eventSubjectRelevance: 0,
        geographicRelevance: 0,
        temporalRelevance: 0,
        visualRequirementCompatibility: 0,
        documentarySuitability: 0,
        aspectRatioFit: 0,
        resolutionUsability: 0,
        rightsProvenanceScore: 0,
        deduplicationPenalty: 0,
      },
      matchedEntities: [],
      warnings: [msg],
      reasons: [msg],
      advisoryOnly: true,
    };
  }

  if (rightsRejected) {
    reasons.push(
      !rawEditorialAllowed
        ? licenseRights.reason
        : `Licence absente, restreinte ou non vérifiée (${licenseText || "non renseignée"}).`
    );
    return {
      overallScore: 0,
      accepted: false,
      mediaCategory,
      requiresDocumentaryProof,
      isThematicIllustrationOnly: mediaCategory === "thematic_stock",
      editorialEligible: false,
      hasVerifiedRights: false,
      scores: {
        entityRelevance: 0,
        eventSubjectRelevance: 0,
        geographicRelevance: 0,
        temporalRelevance: 0,
        visualRequirementCompatibility: 0,
        documentarySuitability: 0,
        aspectRatioFit: 0,
        resolutionUsability: 0,
        rightsProvenanceScore: 0,
        deduplicationPenalty: 0,
      },
      matchedEntities: [],
      warnings: [...reasons],
      reasons,
      advisoryOnly: true,
    };
  }

  // Never auto-select AI imagery as documentary evidence
  if (isAi && requiresDocumentaryProof) {
    const aiMsg =
      "Reconstitution générée par IA exclue de la sélection automatique : ne peut pas servir de preuve documentaire.";
    return {
      overallScore: 0,
      accepted: false,
      mediaCategory,
      requiresDocumentaryProof,
      isThematicIllustrationOnly: false,
      editorialEligible: true,
      hasVerifiedRights: false,
      scores: {
        entityRelevance: 0,
        eventSubjectRelevance: 0,
        geographicRelevance: 0,
        temporalRelevance: 0,
        visualRequirementCompatibility: 0,
        documentarySuitability: 0,
        aspectRatioFit: 0,
        resolutionUsability: 0,
        rightsProvenanceScore: 20,
        deduplicationPenalty: 0,
      },
      matchedEntities: [],
      warnings: [aiMsg],
      reasons: [aiMsg],
      advisoryOnly: true,
    };
  }

  // Candidate structured corpus (weighting title, tags, locationHint, description)
  const titleStr = candidate.title || "";
  const tagsStr = (candidate.tags || []).join(" ");
  const descStr = candidate.description || "";
  const locHintStr = candidate.locationHint || "";
  const attrStr = candidate.attribution || "";
  const candidateCorpus = [titleStr, tagsStr, descStr, locHintStr, attrStr].join(" ").trim();
  const candidateTokens = tokenizeEvidenceTerms(candidateCorpus);
  const titleTagTokens = tokenizeEvidenceTerms(`${titleStr} ${tagsStr} ${locHintStr}`);

  // 1. Entity relevance
  const expectedEntities = computeRequiredEntityList(context);
  const candidateNormCorpus = normalizeTermText(candidateCorpus);
  const matchedEntities: string[] = [];
  for (const entity of expectedEntities) {
    const entNorm = normalizeTermText(entity);
    const entTokens = tokenizeEvidenceTerms(entity);
    if (
      (entNorm.length >= 3 && candidateNormCorpus.includes(entNorm)) ||
      (entTokens.length > 0 &&
        entTokens.every((et) => candidateTokens.some((ct) => termsMatchSafely(et, ct))))
    ) {
      matchedEntities.push(entity);
    }
  }
  let entityRelevance = 60;
  if (expectedEntities.length > 0) {
    if (matchedEntities.length > 0) {
      entityRelevance = Math.min(100, 68 + Math.round((matchedEntities.length / Math.min(3, expectedEntities.length)) * 32));
    } else {
      entityRelevance = candidateTokens.length >= 2 ? 25 : 40;
      reasons.push("Aucune entité clé attendue retrouvée dans les métadonnées du média.");
    }
  }

  // 2. Event / subject relevance (grounding against query, segment, title, and verified facts who/where/what)
  const factEntityTerms = (context.facts || []).flatMap((f) => [
    ...tokenizeEvidenceTerms(f.who),
    ...tokenizeEvidenceTerms(f.where),
    ...tokenizeEvidenceTerms(f.fact),
  ]);
  const whoWhereWhatTerms = Array.from(
    new Set([
      ...(context.visualRequirement?.requiredEntities || []).flatMap((e) =>
        tokenizeEvidenceTerms(e)
      ),
      ...factEntityTerms,
      ...(context.queryTokens || []).flatMap((q) => tokenizeEvidenceTerms(q)),
      ...tokenizeEvidenceTerms(context.segmentText),
      ...tokenizeEvidenceTerms(context.articleTitle),
    ])
  );
  const queryTerms = whoWhereWhatTerms;
  let matchedTermsCount = 0;
  let strongTitleTagMatches = 0;
  for (const qt of queryTerms) {
    const inTitleOrTags = titleTagTokens.some((ct) => termsMatchSafely(qt, ct));
    const inAny = inTitleOrTags || candidateTokens.some((ct) => termsMatchSafely(qt, ct));
    if (inAny) matchedTermsCount += 1;
    if (inTitleOrTags) strongTitleTagMatches += 1;
  }

  let eventSubjectRelevance = 58;
  if (queryTerms.length > 0 && candidateTokens.length > 0) {
    if (matchedTermsCount === 0) {
      eventSubjectRelevance = 5;
      reasons.push("Aucun chevauchement sémantique pertinent avec le sujet ou la séquence.");
    } else {
      const denom = Math.min(4, queryTerms.length);
      const coverage = Math.min(1, matchedTermsCount / denom);
      const titleBonus = Math.min(14, strongTitleTagMatches * 6);
      eventSubjectRelevance = Math.min(100, Math.round(45 + coverage * 41 + titleBonus));
    }
  } else if (candidateTokens.length === 0) {
    eventSubjectRelevance = 40;
    reasons.push("Métadonnées descriptives insuffisantes pour vérifier le sujet.");
  }

  const isGenericStockProvider =
    candidate.provider === "pixabay" ||
    candidate.provider === "unsplash" ||
    mediaCategory === "thematic_stock";
  const genericStockRejected = GENERIC_STOCK_REJECT_PATTERN.test(candidateNormCorpus);
  if (genericStockRejected) {
    eventSubjectRelevance = Math.max(0, eventSubjectRelevance - 48);
    reasons.push(
      "Visuel générique ou abstrait rejeté (poignée de main, réunion de bureau ou fond abstrait)."
    );
  }
  const storyContextCorpus = normalizeTermText(
    [context.articleTitle || "", context.segmentText || "", ...(context.queryTokens || [])].join(" ")
  );
  const seasonalNatureOffTopic =
    isGenericStockProvider &&
    OFF_TOPIC_SEASONAL_NATURE_PATTERN.test(candidateNormCorpus) &&
    !STORY_NATURE_SEASON_CUE_PATTERN.test(storyContextCorpus);
  if (seasonalNatureOffTopic) {
    eventSubjectRelevance = Math.max(0, eventSubjectRelevance - 50);
    reasons.push(
      "B-roll naturel/saisonnier hors sujet rejeté (aucun lien avec la météo, l'environnement ou la saison du sujet)."
    );
  }
  const genericStockZeroOverlap =
    isGenericStockProvider &&
    candidateTokens.length > 0 &&
    (queryTerms.length > 0 || expectedEntities.length > 0) &&
    matchedTermsCount === 0 &&
    matchedEntities.length === 0;
  if (genericStockZeroOverlap) {
    reasons.push(
      "Image stock générique rejetée : aucun chevauchement avec les entités vérifiées (qui/où/quoi)."
    );
  }

  if (LOW_QUALITY_STOCK_PATTERN.test(candidateNormCorpus)) {
    eventSubjectRelevance = Math.max(0, eventSubjectRelevance - 42);
    reasons.push("Visuel générique suspecté (logo, icône, filigrane ou maquette).");
  }
  if (CONCEPTUAL_MISLEADING_CUE_PATTERN.test(candidateNormCorpus)) {
    eventSubjectRelevance = Math.max(0, eventSubjectRelevance - 38);
    warnings.push("Visuel conceptuel ou satirique inadapté à une illustration factuelle.");
    reasons.push("Imagerie conceptuelle ou métaphorique peu fiable pour l'actualité.");
  }

  // 3. Geographic relevance (using verified geo context without inventing locations)
  const storyGeo = resolveGeoContextFromText(
    [
      context.visualRequirement?.relevantLocation || "",
      ...(context.facts || []).map((f) => f.where || ""),
      context.segmentText || "",
      context.articleTitle || "",
    ]
      .filter(Boolean)
      .join(" ")
  );
  const candidateGeo = resolveGeoContextFromText(
    [candidate.locationHint || "", candidate.title || "", ...(candidate.tags || [])]
      .filter(Boolean)
      .join(" ")
  );

  let geographicRelevance = 65;
  let matchedLocation: string | undefined;
  let conflictingLocation: string | undefined;
  if (storyGeo && candidateGeo) {
    const samePlace =
      normalizeTermText(storyGeo.placeName) === normalizeTermText(candidateGeo.placeName);
    const sameCountry = storyGeo.countryCode === candidateGeo.countryCode;
    const sameRegion =
      storyGeo.isCountryLevel &&
      candidateGeo.regionFocus === storyGeo.regionFocus &&
      storyGeo.countryCode === "EU";

    if (samePlace || sameCountry || sameRegion) {
      geographicRelevance = samePlace ? 100 : 88;
      matchedLocation = candidateGeo.placeName;
    } else {
      geographicRelevance = 10;
      conflictingLocation = candidateGeo.placeName;
      const geoMsg = `Décalage géographique détecté : média situé à ${candidateGeo.placeName} (${candidateGeo.countryCode}) pour un sujet portant sur ${storyGeo.placeName} (${storyGeo.countryCode}).`;
      warnings.push(geoMsg);
      reasons.push(geoMsg);
    }
  } else if (storyGeo && !candidateGeo) {
    geographicRelevance = 58;
  }

  // 4. Temporal relevance (strictly when reliable date metadata exists — never fabricated)
  const storyYears = extractYearSet([
    context.visualRequirement?.relevantPeriodOrDate,
    ...(context.facts || []).map((f) => f.when || f.date || ""),
    context.segmentText,
    context.articleTitle,
  ]);
  const candidateYears = extractYearSet([
    candidate.capturedAt,
    candidate.publishedAt,
    candidate.title,
    ...(candidate.tags || []),
  ]);

  let temporalRelevance = 60;
  let matchedPeriod: string | undefined;
  let conflictingPeriod: string | undefined;
  if (storyYears.length > 0 && candidateYears.length > 0) {
    const minStoryYear = Math.min(...storyYears);
    const maxStoryYear = Math.max(...storyYears);
    const minCandYear = Math.min(...candidateYears);
    const maxCandYear = Math.max(...candidateYears);

    const exactOverlap = storyYears.some((sy) => candidateYears.includes(sy));
    const closeCurrent = candidateYears.some((cy) => Math.abs(cy - maxStoryYear) <= 1);
    if (exactOverlap || closeCurrent) {
      temporalRelevance = exactOverlap ? 100 : 82;
      matchedPeriod = String(exactOverlap ? maxStoryYear : maxCandYear);
    } else if (minStoryYear - maxCandYear >= 5) {
      // Old archive photo presented for a recent event
      temporalRelevance = 12;
      conflictingPeriod = String(maxCandYear);
      const timeMsg = `Décalage chronologique important : média daté de ${maxCandYear} pour un événement daté de ${maxStoryYear}.`;
      warnings.push(timeMsg);
      reasons.push(timeMsg);
    } else if (minCandYear > maxStoryYear + 2 || maxCandYear < minStoryYear - 2) {
      temporalRelevance = 25;
      conflictingPeriod = String(maxCandYear);
      const timeMsg = `Décalage temporel détecté (${maxCandYear} vs ${maxStoryYear}).`;
      warnings.push(timeMsg);
      reasons.push(timeMsg);
    }
  }

  // 5 & 6. Visual requirement compatibility + documentary vs thematic suitability
  let visualRequirementCompatibility = 75;
  let documentarySuitability =
    candidate.provider === "wikimedia"
      ? 98
      : mediaCategory === "documentary_archival"
        ? 94
        : mediaCategory === "explanatory_illustration"
          ? 72
          : mediaCategory === "map_or_data_viz"
            ? 70
            : 48;

  const isThematicIllustrationOnly = mediaCategory === "thematic_stock";

  if (requiresDocumentaryProof) {
    if (mediaCategory === "documentary_archival") {
      documentarySuitability = candidate.provider === "wikimedia" ? 99 : 95;
      visualRequirementCompatibility = 94;
    } else if (mediaCategory === "thematic_stock") {
      documentarySuitability = 32;
      visualRequirementCompatibility = 40;
      warnings.push(
        "Image d'illustration thématique générique : ne doit pas être présentée comme une preuve documentaire de l'événement."
      );
      reasons.push(
        "Stock thématique déclassé : une preuve documentaire ou d'archive est attendue."
      );
    } else if (mediaCategory === "explanatory_illustration") {
      documentarySuitability = 42;
      visualRequirementCompatibility = 48;
      warnings.push("Illustration schématique : ne remplace pas une photographie documentaire.");
    }
  } else if (
    visualIntent === "causal_diagram" ||
    visualIntent === "quantitative_chart" ||
    preferredMedium === "vector_scene"
  ) {
    if (mediaCategory === "explanatory_illustration" || mediaCategory === "map_or_data_viz") {
      visualRequirementCompatibility = 92;
      documentarySuitability = 82;
    } else {
      visualRequirementCompatibility = 46;
      reasons.push("La séquence privilégie un schéma explicatif ou un graphique vectoriel.");
    }
  } else if (visualIntent === "location_context") {
    visualRequirementCompatibility = geographicRelevance >= 80 ? 94 : conflictingLocation ? 15 : 62;
  }

  // Epistemic caution: prevent speculative stock/reconstructions on disputed or breaking claims
  if (
    visualIntent === "epistemic_caution" ||
    epistemicStatus === "disputed_or_unknown" ||
    epistemicStatus === "hypothesis"
  ) {
    if (mediaCategory === "thematic_stock") {
      visualRequirementCompatibility = Math.min(visualRequirementCompatibility, 25);
      documentarySuitability = Math.min(documentarySuitability, 25);
      warnings.push(
        "Prudence épistémique : éviter toute image stock spéculative sur un point contesté ou non confirmé."
      );
      reasons.push("Risque spéculatif sur fait non confirmé.");
    }
  }

  // 7. Aspect ratio fit (9:16 vs 16:9)
  const hasWidth = typeof candidate.width === "number" && Number.isFinite(candidate.width) && candidate.width > 0;
  const hasHeight = typeof candidate.height === "number" && Number.isFinite(candidate.height) && candidate.height > 0;
  const orientation: MediaOrientation =
    context.orientation || (context.aspectRatio === "16:9" ? "landscape" : "portrait");

  let aspectRatioFit = 68;
  let extremeBanner = false;
  if (hasWidth && hasHeight) {
    const ratio = candidate.width! / candidate.height!;
    if (ratio > 2.8 || ratio < 0.22) {
      aspectRatioFit = 15;
      extremeBanner = true;
      reasons.push("Ratio d'aspect extrême (bannière ou icône).");
    } else if (orientation === "portrait") {
      if (ratio >= 0.45 && ratio <= 0.85) {
        aspectRatioFit = 100;
      } else if (ratio > 0.85 && ratio <= 1.55) {
        aspectRatioFit = 76;
      } else {
        aspectRatioFit = 54;
        reasons.push("Cadrage paysage moins adapté au format vertical 9:16.");
      }
    } else {
      if (ratio >= 1.25 && ratio <= 2.15) {
        aspectRatioFit = 100;
      } else if (ratio >= 0.85 && ratio < 1.25) {
        aspectRatioFit = 74;
      } else {
        aspectRatioFit = 44;
        reasons.push("Cadrage vertical moins adapté au format horizontal 16:9.");
      }
    }
  }

  // 8. Resolution & usability (strict >= 640px width threshold when dimensions are present)
  const minWidth = context.minWidth ?? 640;
  const minHeight = context.minHeight ?? 300;
  let resolutionUsability = 70;
  let tooSmall = false;
  if (hasWidth && hasHeight) {
    const w = candidate.width!;
    const h = candidate.height!;
    if (w < minWidth || h < minHeight) {
      resolutionUsability = 15;
      tooSmall = true;
      reasons.push(`Résolution insuffisante (${w}×${h}, minimum ${minWidth}×${minHeight}).`);
    } else if (w >= 1000 || h >= 1000) {
      resolutionUsability = 100;
    } else {
      resolutionUsability = 78;
    }
  } else if (hasWidth && candidate.width! < minWidth) {
    resolutionUsability = 15;
    tooSmall = true;
    reasons.push(`Largeur insuffisante (${candidate.width}px < ${minWidth}px).`);
  }

  // 9. Rights & provenance completeness
  let rightsProvenanceScore = 55;
  if (verifiedRights) {
    rightsProvenanceScore = 82;
    if (candidate.author?.trim()) rightsProvenanceScore += 6;
    if (candidate.licenseUrl?.trim()) rightsProvenanceScore += 6;
    if (candidate.sourceUrl?.trim()) rightsProvenanceScore += 6;
  } else if (rawEditorialAllowed) {
    rightsProvenanceScore = 52;
  }
  rightsProvenanceScore = Math.min(100, rightsProvenanceScore);

  // 10. Deduplication & continuity check
  const dedupKeys = buildMediaCandidateDeduplicationKeys(candidate);
  const exactDuplicate = Boolean(
    context.usedExactKeys && dedupKeys.exactKeys.some((k) => context.usedExactKeys!.has(k))
  );
  const nearDuplicate = Boolean(
    !exactDuplicate &&
      context.usedNearKeys &&
      dedupKeys.nearKeys.some((k) => context.usedNearKeys!.has(k))
  );
  const continuityEntities = (context.continuityEntities || []).filter((e) => normalizeTermText(e).length >= 3);
  const continuitySupported =
    continuityEntities.length > 0 &&
    (matchedEntities.some((me) =>
      continuityEntities.some((ce) => normalizeTermText(me) === normalizeTermText(ce))
    ) ||
      continuityEntities.some((ce) => {
        const ceNorm = normalizeTermText(ce);
        const ceTokens = tokenizeEvidenceTerms(ce);
        return (
          (ceNorm.length >= 3 && candidateNormCorpus.includes(ceNorm)) ||
          (ceTokens.length > 0 &&
            ceTokens.every((ct) => candidateTokens.some((candTok) => termsMatchSafely(ct, candTok))))
        );
      }));

  let deduplicationPenalty = 0;
  if (exactDuplicate) {
    deduplicationPenalty = continuitySupported ? 8 : 42;
    warnings.push(
      continuitySupported
        ? "Continuité visuelle intentionnelle possible sur une entité récurrente."
        : "Média déjà utilisé dans un autre segment ou sujet de l'édition."
    );
  } else if (nearDuplicate) {
    deduplicationPenalty = continuitySupported ? 5 : 28;
    warnings.push("Visuel très proche d'un média déjà retenu dans l'édition.");
  }

  const zeroSubjectMismatch =
    queryTerms.length >= 2 && candidateTokens.length >= 2 && matchedTermsCount === 0;
  const severeGeoConflict = Boolean(conflictingLocation);
  const severeTemporalConflict = Boolean(conflictingPeriod) && temporalRelevance <= 25;
  const strictDocBlocked = Boolean(context.strictDocumentaryOnly) && mediaCategory !== "documentary_archival";
  const epistemicSpeculativeStockBlocked =
    (visualIntent === "epistemic_caution" || epistemicStatus === "disputed_or_unknown") &&
    mediaCategory === "thematic_stock";

  const contradictionPenalty =
    (severeGeoConflict ? 35 : 0) +
    (severeTemporalConflict ? 30 : 0) +
    (epistemicSpeculativeStockBlocked ? 30 : 0);

  const providerTierBonus =
    (candidate.provider === "wikimedia" || candidate.provider === "nasa") &&
    mediaCategory === "documentary_archival"
      ? 6
      : mediaCategory === "documentary_archival"
        ? 3
        : isGenericStockProvider
          ? -5
          : 0;

  // Weighted overall evidence score
  const rawWeighted =
    eventSubjectRelevance * 0.25 +
    entityRelevance * 0.14 +
    geographicRelevance * 0.12 +
    temporalRelevance * 0.08 +
    visualRequirementCompatibility * 0.12 +
    documentarySuitability * 0.11 +
    aspectRatioFit * 0.08 +
    resolutionUsability * 0.05 +
    rightsProvenanceScore * 0.05 +
    providerTierBonus -
    deduplicationPenalty * 0.45 -
    contradictionPenalty;

  const overallScore = Math.max(0, Math.min(100, Math.round(rawWeighted)));
  const minScore = context.minScore ?? 42;

  const accepted =
    !rightsRejected &&
    !(isAi && requiresDocumentaryProof) &&
    !tooSmall &&
    !extremeBanner &&
    !zeroSubjectMismatch &&
    !genericStockRejected &&
    !seasonalNatureOffTopic &&
    !genericStockZeroOverlap &&
    !severeGeoConflict &&
    !severeTemporalConflict &&
    !strictDocBlocked &&
    !epistemicSpeculativeStockBlocked &&
    overallScore >= minScore;

  return {
    overallScore,
    accepted,
    mediaCategory,
    requiresDocumentaryProof,
    isThematicIllustrationOnly,
    editorialEligible: !rightsRejected,
    hasVerifiedRights: verifiedRights,
    scores: {
      entityRelevance,
      eventSubjectRelevance,
      geographicRelevance,
      temporalRelevance,
      visualRequirementCompatibility,
      documentarySuitability,
      aspectRatioFit,
      resolutionUsability,
      rightsProvenanceScore,
      deduplicationPenalty,
    },
    matchedEntities,
    ...(matchedLocation ? { matchedLocation } : {}),
    ...(conflictingLocation ? { conflictingLocation } : {}),
    ...(matchedPeriod ? { matchedPeriod } : {}),
    ...(conflictingPeriod ? { conflictingPeriod } : {}),
    ...(exactDuplicate || nearDuplicate ? { isDuplicateWarning: true } : {}),
    ...(continuitySupported && (exactDuplicate || nearDuplicate) ? { intentionalContinuity: true } : {}),
    warnings: Array.from(new Set(warnings)),
    reasons: Array.from(new Set(reasons)),
    advisoryOnly: true,
  };
}

function getDocumentaryProviderPriority(
  candidate: MediaEvidenceCandidateInput,
  evaluation: MediaEvidenceEvaluation
): number {
  if (
    (candidate.provider === "wikimedia" || candidate.provider === "nasa") &&
    evaluation.mediaCategory === "documentary_archival"
  ) {
    return 4;
  }
  if (evaluation.mediaCategory === "documentary_archival") {
    return 3;
  }
  if (!evaluation.isThematicIllustrationOnly) {
    return 2;
  }
  if (candidate.provider === "openverse") {
    return 1;
  }
  return 0;
}

export function inferDocumentaryMediaRole(
  candidate: MediaEvidenceCandidateInput & {
    mediaRole?: "documentary-photo" | "split-comparison" | "leader-portrait";
  },
  facts?: PersistedExtractedFact[],
  segmentText?: string
): "leader-portrait" | "documentary-photo" {
  if (candidate.mediaRole === "leader-portrait") {
    return "leader-portrait";
  }

  // Portrait orientation (height noticeably exceeds width) -> circular portrait badge framing
  if (
    typeof candidate.width === "number" &&
    typeof candidate.height === "number" &&
    candidate.width > 0 &&
    candidate.height > candidate.width * 1.05
  ) {
    return "leader-portrait";
  }

  const candidateNorm = normalizeTermText(
    [
      candidate.title || "",
      candidate.description || "",
      ...(candidate.tags || []),
      candidate.url || "",
    ].join(" ")
  );
  if (PORTRAIT_CUE_PATTERN.test(candidateNorm)) {
    return "leader-portrait";
  }

  // Also check if candidate explicitly names a person/leader found in facts.who or segment
  const whoValues = (facts || [])
    .map((f) => (f.who || "").trim())
    .filter((w) => w.length >= 4);
  for (const who of whoValues) {
    const tokens = tokenizeEvidenceTerms(who);
    if (
      tokens.length >= 2 &&
      tokens.every((tok) => candidateNorm.includes(tok)) &&
      PORTRAIT_CUE_PATTERN.test(normalizeTermText(`${who} ${segmentText || ""}`))
    ) {
      return "leader-portrait";
    }
  }

  return "documentary-photo";
}

export function rankMediaCandidatesWithEvidence<T extends MediaEvidenceCandidateInput>(
  candidates: T[],
  context: MediaEvidenceContext = {}
): Array<RankedMediaEvidenceResult<T>> {
  return (candidates || [])
    .map((item) => ({
      item,
      evaluation: evaluateMediaCandidateEvidence(item, context),
    }))
    .filter((entry) => entry.evaluation.accepted)
    .sort((a, b) => {
      const docA = a.evaluation.mediaCategory === "documentary_archival";
      const docB = b.evaluation.mediaCategory === "documentary_archival";
      // Verified documentary/Wikimedia photos always take precedence over generic thematic stock
      if (docA !== docB) {
        if (docB && a.evaluation.isThematicIllustrationOnly) return 1;
        if (docA && b.evaluation.isThematicIllustrationOnly) return -1;
      }
      if (b.evaluation.overallScore !== a.evaluation.overallScore) {
        return b.evaluation.overallScore - a.evaluation.overallScore;
      }
      return (
        getDocumentaryProviderPriority(b.item, b.evaluation) -
        getDocumentaryProviderPriority(a.item, a.evaluation)
      );
    });
}

/**
 * Select the best non-duplicate candidate when available, preserving intentional continuity
 * or emitting an advisory warning when no acceptable alternative exists (never picking unrelated media).
 */
export function selectBestCandidateWithDeduplication<T extends MediaEvidenceCandidateInput>(
  candidates: T[],
  context: MediaEvidenceContext & { segmentId?: string; storyId?: string } = {}
): {
  selected: RankedMediaEvidenceResult<T> | null;
  warning?: EditionMediaDeduplicationWarning;
} {
  const baseRanked = rankMediaCandidatesWithEvidence(candidates, {
    ...context,
    usedExactKeys: undefined,
    usedNearKeys: undefined,
  });
  if (baseRanked.length === 0) {
    return { selected: null };
  }

  const usedExact = context.usedExactKeys;
  const usedNear = context.usedNearKeys;
  const topCandidate = baseRanked[0];
  const topKeys = buildMediaCandidateDeduplicationKeys(topCandidate.item);
  const topExactDup = Boolean(usedExact && topKeys.exactKeys.some((k) => usedExact.has(k)));
  const topNearDup = Boolean(!topExactDup && usedNear && topKeys.nearKeys.some((k) => usedNear.has(k)));

  if (!topExactDup && !topNearDup) {
    return { selected: topCandidate };
  }

  const dedupedEvaluation = evaluateMediaCandidateEvidence(topCandidate.item, context);
  const segmentId = context.segmentId || context.visualRequirement?.segmentId || "seg";

  // Preserve intentional continuity if the same core entity legitimately recurs AND top candidate isn't massively beaten
  if (dedupedEvaluation.intentionalContinuity && topCandidate.evaluation.overallScore >= 65) {
    return {
      selected: {
        item: topCandidate.item,
        evaluation: dedupedEvaluation,
      },
      warning: {
        segmentId,
        ...(context.storyId ? { storyId: context.storyId } : {}),
        assetKey: topKeys.primaryKey,
        mediaUrl: topCandidate.item.url || "",
        kind: "intentional_continuity",
        message: "Continuité visuelle conservée pour un sujet ou une entité récurrente.",
        replacedWithAlternative: false,
      },
    };
  }

  // Otherwise try to find the best valid non-duplicate alternative
  for (let i = 1; i < baseRanked.length; i++) {
    const alt = baseRanked[i];
    const altKeys = buildMediaCandidateDeduplicationKeys(alt.item);
    const altExactDup = Boolean(usedExact && altKeys.exactKeys.some((k) => usedExact.has(k)));
    const altNearDup = Boolean(!altExactDup && usedNear && altKeys.nearKeys.some((k) => usedNear.has(k)));
    if (altExactDup || altNearDup) continue;

    // Never sacrifice documentary relevance solely for diversity
    if (alt.evaluation.overallScore >= Math.max(context.minScore ?? 42, 48)) {
      const enrichedEval: MediaEvidenceEvaluation = {
        ...alt.evaluation,
        deduplicatedFromUrl: topCandidate.item.url,
        warnings: Array.from(
          new Set([
            ...alt.evaluation.warnings,
            "Doublon d'édition évité : alternative pertinente sélectionnée.",
          ])
        ),
      };
      return {
        selected: { item: alt.item, evaluation: enrichedEval },
        warning: {
          segmentId,
          ...(context.storyId ? { storyId: context.storyId } : {}),
          assetKey: topKeys.primaryKey,
          mediaUrl: alt.item.url || "",
          kind: topExactDup ? "exact_duplicate" : "near_duplicate",
          message: `Visuel alternatif retenu afin d'éviter la répétition de « ${topCandidate.item.title || topCandidate.item.url || "média"} ».`,
          replacedWithAlternative: true,
        },
      };
    }
  }

  // No meaningful alternative exists -> retain relevant candidate with advisory warning
  return {
    selected: {
      item: topCandidate.item,
      evaluation: {
        ...dedupedEvaluation,
        isDuplicateWarning: true,
        warnings: Array.from(
          new Set([
            ...dedupedEvaluation.warnings,
            "Média réutilisé dans l'édition faute d'alternative documentaire pertinente.",
          ])
        ),
      },
    },
    warning: {
      segmentId,
      ...(context.storyId ? { storyId: context.storyId } : {}),
      assetKey: topKeys.primaryKey,
      mediaUrl: topCandidate.item.url || "",
      kind: "no_alternative_available",
      message:
        "Image réutilisée à l'échelle de l'édition : aucune alternative suffisamment pertinente disponible.",
      replacedWithAlternative: false,
    },
  };
}

function isSegmentMediaLocked(tab: Tab, segment: SegmentType): boolean {
  if (tab.editorialStatus === "approved") return true;
  if (segment.licenseValidated === true || Boolean(segment.rightsAudit)) return true;
  const media = segment.mainMedia;
  if (!media) return false;
  if ("licenseValidated" in media && media.licenseValidated === true) return true;
  if ("rightsAudit" in media && Boolean(media.rightsAudit)) return true;
  if (isAiReconstructionMedia(media)) return true;
  return false;
}

/**
 * Advisory cross-story edition deduplication.
 * Never mutates approved stories, certified assets, AI visuals, or manual locks;
 * attaches `editionMediaWarnings` and advisory duplicate flags on `mediaEvaluation`.
 */
export function applyEditionMediaDeduplication(tabs: Tab[]): {
  tabs: Tab[];
  warnings: EditionMediaDeduplicationWarning[];
} {
  const seenExact = new Set<string>();
  const seenNear = new Set<string>();
  const allWarnings: EditionMediaDeduplicationWarning[] = [];

  const updatedTabs = tabs.map((tab, tabIdx) => {
    const storyId = tab.storyId || tab.projectId || `tab-${tabIdx}`;
    const storyWarnings: EditionMediaDeduplicationWarning[] = [];

    const nextSegments = (tab.manuscript?.segments || []).map((seg, segIdx) => {
      if (isVectorOrDataScene(seg)) return seg;
      const media = seg.mainMedia;
      if (!media || media.type === "map") return seg;
      const url = "url" in media ? media.url : "";
      if (!url || url.startsWith("data:image/svg+xml")) return seg;

      const candidateLike: MediaEvidenceCandidateInput = {
        url,
        mediaId: "mediaId" in media ? media.mediaId : undefined,
        provider: "provider" in media ? media.provider : undefined,
        title: media.description,
        description: media.description,
        imageSha256: "imageSha256" in media ? media.imageSha256 : undefined,
      };
      const keys = buildMediaCandidateDeduplicationKeys(candidateLike);
      const isExactDup = keys.exactKeys.some((k) => seenExact.has(k));
      const isNearDup = !isExactDup && keys.nearKeys.some((k) => seenNear.has(k));

      keys.exactKeys.forEach((k) => seenExact.add(k));
      keys.nearKeys.forEach((k) => seenNear.add(k));

      if (!isExactDup && !isNearDup) {
        return seg;
      }

      const segmentId = String(seg.id ?? `seg-${segIdx + 1}`);
      const warning: EditionMediaDeduplicationWarning = {
        segmentId,
        storyId,
        assetKey: keys.primaryKey,
        mediaUrl: url,
        kind: isExactDup ? "exact_duplicate" : "near_duplicate",
        message: `Ce média est déjà utilisé dans un autre segment ou sujet de l'édition.`,
        replacedWithAlternative: false,
      };
      storyWarnings.push(warning);
      allWarnings.push(warning);

      // Do not mutate certified/approved mainMedia directly if locked; warn at story/edition level only
      if (isSegmentMediaLocked(tab, seg)) {
        return seg;
      }

      const existingEval =
        "mediaEvaluation" in media ? media.mediaEvaluation : undefined;
      if (!existingEval) {
        return seg;
      }
      return {
        ...seg,
        mainMedia: {
          ...media,
          mediaEvaluation: {
            ...existingEval,
            isDuplicateWarning: true,
            warnings: Array.from(new Set([...existingEval.warnings, warning.message])),
          },
        },
      };
    });

    if (storyWarnings.length === 0) {
      return tab;
    }

    return {
      ...tab,
      editionMediaWarnings: storyWarnings,
      manuscript: {
        ...tab.manuscript,
        segments: nextSegments,
        ...(tab.manuscript.meta.visualPlan
          ? {
              meta: {
                ...tab.manuscript.meta,
                visualPlan: {
                  ...tab.manuscript.meta.visualPlan,
                  editionMediaWarnings: storyWarnings,
                },
              },
            }
          : {}),
      },
      ...(tab.visualPlan
        ? {
            visualPlan: {
              ...tab.visualPlan,
              editionMediaWarnings: storyWarnings,
            },
          }
        : {}),
    };
  });

  return { tabs: updatedTabs, warnings: allWarnings };
}
