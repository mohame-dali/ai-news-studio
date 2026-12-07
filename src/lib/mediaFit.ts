import type {
  BroadcastNewsCategory,
  GraphicMode,
  ImageBrief,
  ImageBriefMode,
  ImageFitCheck,
  ImageStylePreset,
  MediaFitScore,
  NewsSceneSpec,
  PersistedExtractedFact,
  SegmentSlotType,
} from "@/types";
import { trimAtWordBoundary } from "@/lib/frenchSentenceUtils";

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
  url?: string;
  title?: string;
  description?: string;
  attribution?: string;
  source?: string;
  width?: number;
  height?: number;
  editorialUseAllowed?: boolean;
  type?: "image" | "video";
  mediaType?: "image" | "video";
  provider?: string;
  stylePreset?: ImageStylePreset;
  visualIntent?: ImageBriefMode;
}

export interface MediaFitContext {
  queryTokens?: string[];
  segmentText?: string;
  articleTitle?: string;
  orientation?: "portrait" | "landscape";
  minWidth?: number;
  minHeight?: number;
  minScore?: number;
  stylePreset?: ImageStylePreset;
  visualIntent?: ImageBriefMode;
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
  const minWidth = context.minWidth ?? 400;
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
  }

  // Aspect ratio fit
  const orientation = context.orientation || "portrait";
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
        aspectScore = 58;
      }
    } else {
      if (ratio >= 1.25 && ratio <= 2.15) {
        aspectScore = 100;
      } else if (ratio >= 0.85 && ratio < 1.25) {
        aspectScore = 74;
      } else {
        aspectScore = 48;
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
): Array<{ item: T; fit: MediaFitScore }> {
  return (candidates || [])
    .map((item) => ({ item, fit: scoreMediaCandidateFit(item, context) }))
    .filter((entry) => entry.fit.accepted)
    .sort((a, b) => b.fit.score - a.fit.score);
}

// ============================================================================
// P1-D: Semantic Scene Routing
// ============================================================================

export interface GeoTargetMatch {
  placeName: string;
  countryCode: string;
  regionFocus: "france" | "europe" | "world";
  lat: number;
  lon: number;
  zoomStart: number;
}

const SEMANTIC_GEO_LOOKUP: Array<GeoTargetMatch & { keys: string[] }> = [
  { keys: ["paris", "elysee", "matignon", "assemblee nationale", "senat"], placeName: "Paris", countryCode: "FR", regionFocus: "france", lat: 48.8566, lon: 2.3522, zoomStart: 6 },
  { keys: ["lyon", "rhone"], placeName: "Lyon", countryCode: "FR", regionFocus: "france", lat: 45.764, lon: 4.8357, zoomStart: 6 },
  { keys: ["marseille", "bouches-du-rhone"], placeName: "Marseille", countryCode: "FR", regionFocus: "france", lat: 43.2965, lon: 5.3698, zoomStart: 6 },
  { keys: ["toulouse", "occitanie"], placeName: "Toulouse", countryCode: "FR", regionFocus: "france", lat: 43.6047, lon: 1.4442, zoomStart: 6 },
  { keys: ["bordeaux", "nouvelle-aquitaine"], placeName: "Bordeaux", countryCode: "FR", regionFocus: "france", lat: 44.8378, lon: -0.5792, zoomStart: 6 },
  { keys: ["lille", "hauts-de-france"], placeName: "Lille", countryCode: "FR", regionFocus: "france", lat: 50.6292, lon: 3.0573, zoomStart: 6 },
  { keys: ["nantes", "loire-atlantique"], placeName: "Nantes", countryCode: "FR", regionFocus: "france", lat: 47.2184, lon: -1.5536, zoomStart: 6 },
  { keys: ["strasbourg", "alsace"], placeName: "Strasbourg", countryCode: "FR", regionFocus: "europe", lat: 48.5734, lon: 7.7521, zoomStart: 5.5 },
  { keys: ["france", "francais", "francaise", "hexagone"], placeName: "France", countryCode: "FR", regionFocus: "france", lat: 46.6034, lon: 1.8883, zoomStart: 5 },
  { keys: ["bruxelles", "union europeenne", "commission europeenne", "ue"], placeName: "Bruxelles · UE", countryCode: "BE", regionFocus: "europe", lat: 50.8503, lon: 4.3517, zoomStart: 5 },
  { keys: ["allemagne", "berlin", "francfort", "bce"], placeName: "Berlin · Allemagne", countryCode: "DE", regionFocus: "europe", lat: 52.52, lon: 13.405, zoomStart: 4.5 },
  { keys: ["londres", "royaume-uni", "angleterre", "britannique"], placeName: "Londres · Royaume-Uni", countryCode: "GB", regionFocus: "europe", lat: 51.5072, lon: -0.1276, zoomStart: 4.5 },
  { keys: ["madrid", "espagne", "espagnol"], placeName: "Madrid · Espagne", countryCode: "ES", regionFocus: "europe", lat: 40.4168, lon: -3.7038, zoomStart: 4.5 },
  { keys: ["rome", "italie", "italien"], placeName: "Rome · Italie", countryCode: "IT", regionFocus: "europe", lat: 41.9028, lon: 12.4964, zoomStart: 4.5 },
  { keys: ["ukraine", "kyiv", "kiev", "ukrainien"], placeName: "Kyiv · Ukraine", countryCode: "UA", regionFocus: "europe", lat: 50.4501, lon: 30.5234, zoomStart: 4.2 },
  { keys: ["russie", "moscou", "kremlin", "russe"], placeName: "Moscou · Russie", countryCode: "RU", regionFocus: "europe", lat: 55.7558, lon: 37.6173, zoomStart: 4 },
  { keys: ["etats-unis", "washington", "new york", "americain", "fed"], placeName: "Washington · États-Unis", countryCode: "US", regionFocus: "world", lat: 38.9072, lon: -77.0369, zoomStart: 3.5 },
  { keys: ["chine", "pekin", "beijing", "chinois"], placeName: "Pékin · Chine", countryCode: "CN", regionFocus: "world", lat: 39.9042, lon: 116.4074, zoomStart: 3.5 },
  { keys: ["israel", "gaza", "jerusalem", "proche-orient"], placeName: "Proche-Orient", countryCode: "IL", regionFocus: "world", lat: 31.7683, lon: 35.2137, zoomStart: 5 },
  { keys: ["liban", "beyrouth"], placeName: "Beyrouth · Liban", countryCode: "LB", regionFocus: "world", lat: 33.8938, lon: 35.5018, zoomStart: 5 },
  { keys: ["iran", "teheran"], placeName: "Téhéran · Iran", countryCode: "IR", regionFocus: "world", lat: 35.6892, lon: 51.389, zoomStart: 4.5 },
  { keys: ["japon", "tokyo"], placeName: "Tokyo · Japon", countryCode: "JP", regionFocus: "world", lat: 35.6762, lon: 139.6503, zoomStart: 4 },
  { keys: ["europe", "europeen"], placeName: "Europe", countryCode: "EU", regionFocus: "europe", lat: 48.85, lon: 9.0, zoomStart: 4 },
];

export function resolveGeoContextFromText(
  text: string,
  category?: BroadcastNewsCategory
): GeoTargetMatch | null {
  const normalized = normalizeFitText(text);
  for (const entry of SEMANTIC_GEO_LOOKUP) {
    if (
      entry.keys.some((k) =>
        new RegExp(`(^|[^a-z0-9])${k}([^a-z0-9]|$)`, "i").test(normalized)
      )
    ) {
      return entry;
    }
  }
  if (category === "Europe") {
    return SEMANTIC_GEO_LOOKUP.find((g) => g.placeName.includes("Bruxelles")) || null;
  }
  return null;
}

const SINGLE_NUMBER_UNIT_RE =
  /\b(\d+(?:[.,]\d+)?)\s*(%|pour cent|€|euros?|Md€|M€|milliards?|millions?|pts|points|ans?|jours?|heures?)\b/i;

const QUOTE_WITH_MARKS_RE = /[«"“]([^»"”]{8,})[»"”]/;

const CAUSAL_MECHANISM_RE =
  /\b(?:parce que|pourquoi|en raison de|a cause de|mecanisme|consequence|entraine|provoque|explique|etape|comment|fonctionnement|sous l['’]effet)\b/i;

function extractComparativeChartSpec(
  caption: string,
  facts: PersistedExtractedFact[],
  headline: string
): NewsSceneSpec | null {
  const candidates: Array<{ label: string; value: number; formattedValue: string; unit?: string }> = [];
  const sources = [
    ...facts.map((f) => ({
      text: `${f.number || ""} ${f.fact}`,
      label: f.who || f.where || f.when || f.fact,
    })),
    ...Array.from(caption.matchAll(/\b(\d+(?:[.,]\d+)?)\s*(%|€|Md€|M€|milliards?|millions?|pts|points)\b/gi)).map(
      (m, idx) => ({
        text: m[0],
        label: `Indicateur ${idx + 1}`,
      })
    ),
  ];

  for (const src of sources) {
    const m = src.text.match(
      /\b(\d+(?:[.,]\d+)?)\s*(%|€|Md€|M€|milliards?|millions?|pts|points)\b/i
    );
    if (!m) continue;
    const val = Number(m[1].replace(",", "."));
    if (!Number.isFinite(val) || val <= 0) continue;
    const unit = m[2];
    const cleanLabel = src.label
      .split(/\s+/)
      .slice(0, 3)
      .join(" ")
      .replace(/[.,;:]+$/, "");
    if (!candidates.some((c) => c.value === val && c.label === cleanLabel)) {
      candidates.push({
        label: cleanLabel || `Donnée ${candidates.length + 1}`,
        value: val,
        formattedValue: `${m[1]} ${unit}`,
        unit,
      });
    }
  }

  if (candidates.length < 2) {
    return null;
  }

  const topData = candidates.slice(0, 4);
  return {
    type: "d3-chart",
    provenance: "PUBLIC_DATA",
    chartKind: topData.length === 2 ? "comparison" : "bar",
    title: (headline || caption).slice(0, 64),
    subtitle: caption,
    unit: topData[0]?.unit || "",
    data: topData.map((d, idx) => ({
      label: d.label,
      value: d.value,
      formattedValue: d.formattedValue,
      highlight: idx === 0,
    })),
  };
}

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

  // Hooks & closings without fitted media use concise kicker badge only (spoken sentence lives in bottom subtitles)
  if (params.slotType === "HOOK" || params.slotType === "OUTRO") {
    const words = caption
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

  // 1. Comparative numerical figures -> d3-chart
  const chartSpec = extractComparativeChartSpec(caption, facts, headline);
  if (chartSpec && (params.slotType === "POURQUOI" || /\d/.test(caption))) {
    return chartSpec;
  }

  // 2. Attributed direct speech -> quote
  const quoteMatch = caption.match(QUOTE_WITH_MARKS_RE);
  if (quoteMatch) {
    return {
      type: "quote",
      provenance: "VERIFIED_PRESS",
      quote: quoteMatch[1].trim(),
      speaker: extractSpeakerFromQuoteCaption(caption),
    };
  }

  // 3. Geographic / spatial context -> offline-map
  const geoTarget = resolveGeoContextFromText(
    `${headline} ${caption}`,
    params.category
  );
  if (geoTarget) {
    return {
      type: "offline-map",
      provenance: "PUBLIC_DATA",
      location: {
        lat: geoTarget.lat,
        lon: geoTarget.lon,
        zoomStart: geoTarget.zoomStart,
        zoomEnd: geoTarget.zoomStart + 1.1,
      },
      placeName: geoTarget.placeName,
      countryCode: geoTarget.countryCode,
      regionFocus: geoTarget.regionFocus,
      title: trimAtWordBoundary(headline, 54),
    };
  }

  // 4. Single prominent metric -> big-number
  const singleNum = caption.match(SINGLE_NUMBER_UNIT_RE);
  if (singleNum) {
    return {
      type: "big-number",
      provenance: "ORIGINAL_GRAPHIC",
      formattedValue: `${singleNum[1]} ${singleNum[2] === "pour cent" ? "%" : singleNum[2]}`.trim(),
      unit: singleNum[2] === "pour cent" ? "%" : singleNum[2],
    };
  }

  // 5. Mechanism / cause-effect explanation -> whiteboard
  if (params.slotType === "POURQUOI" || CAUSAL_MECHANISM_RE.test(normalizeFitText(caption))) {
    return {
      type: "whiteboard",
      provenance: "ORIGINAL_GRAPHIC",
      headline: "Mécanisme et causes",
      paperStyle: "grid",
      elements: [
        {
          kind: "box",
          label: trimAtWordBoundary(headline, 54),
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
          label: trimAtWordBoundary(caption, 64),
          xNorm: 0.08,
          yNorm: 0.53,
          wNorm: 0.84,
          hNorm: 0.18,
        },
      ],
    };
  }

  // 6. Fallback without well-fitting documentary media -> concise kicker only (avoid duplicating bottom caption)
  const highlightWords = caption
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
      width: context.orientation === "landscape" ? 1920 : 1080,
      height: context.orientation === "landscape" ? 1080 : 1920,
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
      segmentText: inferredSegmentText,
      stylePreset: briefCandidate.stylePreset,
      visualIntent: briefCandidate.visualIntent,
    });
  }

  return evaluateImageFitAndRisk(input, context);
}

