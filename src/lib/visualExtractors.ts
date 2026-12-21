import type {
  BroadcastNewsCategory,
  NewsSceneSpec,
  PersistedExtractedFact,
} from "@/types";
import { trimAtWordBoundary } from "@/lib/frenchSentenceUtils";

export type VisualFactInput = Pick<
  PersistedExtractedFact,
  "id" | "fact" | "who" | "where" | "when" | "number" | "date" | "numbers"
>;

export interface GeoTargetMatch {
  placeName: string;
  countryCode: string;
  regionFocus: "france" | "europe" | "world";
  lat: number;
  lon: number;
  zoomStart: number;
  isCountryLevel?: boolean;
}

export interface GeoPairMatch {
  primary: GeoTargetMatch;
  secondary?: GeoTargetMatch;
  regionFocus: "france" | "europe" | "world";
  zoomStart: number;
  sourceFactIds: string[];
}

export interface CanonicalUnitInfo {
  unitFamily: string;
  displayUnit: string;
  rawUnit: string;
}

export interface ExtractedNumericMetric {
  label: string;
  value: number;
  formattedValue: string;
  unitFamily: string;
  displayUnit: string;
  measureSubtype: "delta" | "rate" | "share" | "amount" | "duration" | "count" | "index" | "scale";
  sourceFactId?: string;
  sourceText: string;
  isComparativeContext: boolean;
  yearSortKey?: number;
}

export interface ExtractedBigNumberResult {
  formattedValue: string;
  unit?: string;
  unitFamily: string;
  value: number;
  sourceFactIds: string[];
}

export interface ParsedFrenchDate {
  sortKey: number;
  displayDate: string;
  matchedText: string;
  precision: "day" | "month" | "year";
}

export interface ExtractedTimelineMilestone {
  label: string;
  dateLabel: string;
  sortKey: number;
  sourceFactId?: string;
}

export function normalizeExtractorText(text: string): string {
  return (text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

// ============================================================================
// Consolidated Geographic Extraction & Bilateral / Route Relationship Logic
// ============================================================================

const GEO_LOOKUP: Array<GeoTargetMatch & { keys: string[] }> = [
  // French cities / landmarks (prioritized over generic "France")
  {
    keys: ["paris", "elysee", "matignon", "assemblee nationale", "senat", "bercy", "quai d'orsay"],
    placeName: "Paris",
    countryCode: "FR",
    regionFocus: "france",
    lat: 48.8566,
    lon: 2.3522,
    zoomStart: 6,
  },
  { keys: ["lyon", "rhone"], placeName: "Lyon", countryCode: "FR", regionFocus: "france", lat: 45.764, lon: 4.8357, zoomStart: 6 },
  { keys: ["marseille", "bouches-du-rhone"], placeName: "Marseille", countryCode: "FR", regionFocus: "france", lat: 43.2965, lon: 5.3698, zoomStart: 6 },
  { keys: ["toulouse", "occitanie"], placeName: "Toulouse", countryCode: "FR", regionFocus: "france", lat: 43.6047, lon: 1.4442, zoomStart: 6 },
  { keys: ["bordeaux", "nouvelle-aquitaine"], placeName: "Bordeaux", countryCode: "FR", regionFocus: "france", lat: 44.8378, lon: -0.5792, zoomStart: 6 },
  { keys: ["lille", "hauts-de-france"], placeName: "Lille", countryCode: "FR", regionFocus: "france", lat: 50.6292, lon: 3.0573, zoomStart: 6 },
  { keys: ["nantes", "loire-atlantique"], placeName: "Nantes", countryCode: "FR", regionFocus: "france", lat: 47.2184, lon: -1.5536, zoomStart: 6 },
  { keys: ["nice", "alpes-maritimes"], placeName: "Nice", countryCode: "FR", regionFocus: "france", lat: 43.7102, lon: 7.262, zoomStart: 6 },
  { keys: ["strasbourg", "alsace"], placeName: "Strasbourg", countryCode: "FR", regionFocus: "europe", lat: 48.5734, lon: 7.7521, zoomStart: 5.5 },

  // Specific European cities / institutions
  {
    keys: [
      "bruxelles",
      "union europeenne",
      "commission europeenne",
      "conseil europeen",
      "parlement europeen",
      "l'ue",
      "ue",
    ],
    placeName: "Bruxelles · UE",
    countryCode: "BE",
    regionFocus: "europe",
    lat: 50.8503,
    lon: 4.3517,
    zoomStart: 5,
  },
  { keys: ["anvers", "belgique", "belge"], placeName: "Bruxelles · Belgique", countryCode: "BE", regionFocus: "europe", lat: 50.8503, lon: 4.3517, zoomStart: 5, isCountryLevel: true },
  { keys: ["francfort", "bce", "banque centrale europeenne"], placeName: "Francfort · BCE", countryCode: "DE", regionFocus: "europe", lat: 50.1109, lon: 8.6821, zoomStart: 5 },
  { keys: ["berlin", "munich", "hambourg", "allemagne", "allemand", "allemande"], placeName: "Berlin · Allemagne", countryCode: "DE", regionFocus: "europe", lat: 52.52, lon: 13.405, zoomStart: 4.5 },
  { keys: ["londres", "royaume-uni", "angleterre", "britannique", "westminster"], placeName: "Londres · Royaume-Uni", countryCode: "GB", regionFocus: "europe", lat: 51.5072, lon: -0.1276, zoomStart: 4.5 },
  { keys: ["madrid", "barcelone", "espagne", "espagnol", "espagnole"], placeName: "Madrid · Espagne", countryCode: "ES", regionFocus: "europe", lat: 40.4168, lon: -3.7038, zoomStart: 4.5 },
  { keys: ["rome", "milan", "italie", "italien", "italienne"], placeName: "Rome · Italie", countryCode: "IT", regionFocus: "europe", lat: 41.9028, lon: 12.4964, zoomStart: 4.5 },
  { keys: ["la haye", "amsterdam", "pays-bas", "neerlandais", "neerlandaise"], placeName: "La Haye · Pays-Bas", countryCode: "NL", regionFocus: "europe", lat: 52.0705, lon: 4.3007, zoomStart: 5 },
  { keys: ["geneve", "zurich", "davos", "berne", "suisse"], placeName: "Genève · Suisse", countryCode: "CH", regionFocus: "europe", lat: 46.2044, lon: 6.1432, zoomStart: 5 },
  { keys: ["varsovie", "pologne", "polonais", "polonaise"], placeName: "Varsovie · Pologne", countryCode: "PL", regionFocus: "europe", lat: 52.2297, lon: 21.0122, zoomStart: 4.5 },
  { keys: ["oslo", "norvege", "norvegien", "norvegienne"], placeName: "Oslo · Norvège", countryCode: "NO", regionFocus: "europe", lat: 59.9139, lon: 10.7522, zoomStart: 4.8 },
  { keys: ["tcherniiv", "tchernihiv", "chernihiv"], placeName: "Tcherniïv · Ukraine", countryCode: "UA", regionFocus: "europe", lat: 51.4982, lon: 31.2893, zoomStart: 5 },
  { keys: ["kharkiv"], placeName: "Kharkiv · Ukraine", countryCode: "UA", regionFocus: "europe", lat: 49.9935, lon: 36.2304, zoomStart: 5 },
  { keys: ["odessa", "odesa"], placeName: "Odessa · Ukraine", countryCode: "UA", regionFocus: "europe", lat: 46.4825, lon: 30.7233, zoomStart: 5 },
  { keys: ["kyiv", "kiev"], placeName: "Kyiv · Ukraine", countryCode: "UA", regionFocus: "europe", lat: 50.4501, lon: 30.5234, zoomStart: 4.2 },
  { keys: ["ukraine", "ukrainien", "ukrainienne"], placeName: "Kyiv · Ukraine", countryCode: "UA", regionFocus: "europe", lat: 50.4501, lon: 30.5234, zoomStart: 4.2, isCountryLevel: true },
  { keys: ["moscou", "kremlin"], placeName: "Moscou · Russie", countryCode: "RU", regionFocus: "europe", lat: 55.7558, lon: 37.6173, zoomStart: 4 },
  { keys: ["russie", "russe"], placeName: "Moscou · Russie", countryCode: "RU", regionFocus: "europe", lat: 55.7558, lon: 37.6173, zoomStart: 4, isCountryLevel: true },

  // International hubs & countries (specific US cities before country-level Washington fallback)
  { keys: ["new york", "manhattan", "brooklyn"], placeName: "New York · États-Unis", countryCode: "US", regionFocus: "world", lat: 40.7128, lon: -74.006, zoomStart: 4.5 },
  { keys: ["los angeles"], placeName: "Los Angeles · États-Unis", countryCode: "US", regionFocus: "world", lat: 34.0522, lon: -118.2437, zoomStart: 4.5 },
  { keys: ["chicago"], placeName: "Chicago · États-Unis", countryCode: "US", regionFocus: "world", lat: 41.8781, lon: -87.6298, zoomStart: 4.5 },
  { keys: ["miami", "floride"], placeName: "Miami · États-Unis", countryCode: "US", regionFocus: "world", lat: 25.7617, lon: -80.1918, zoomStart: 4.5 },
  { keys: ["boston"], placeName: "Boston · États-Unis", countryCode: "US", regionFocus: "world", lat: 42.3601, lon: -71.0589, zoomStart: 4.5 },
  { keys: ["san francisco", "silicon valley"], placeName: "San Francisco · États-Unis", countryCode: "US", regionFocus: "world", lat: 37.7749, lon: -122.4194, zoomStart: 4.5 },
  { keys: ["houston"], placeName: "Houston · États-Unis", countryCode: "US", regionFocus: "world", lat: 29.7604, lon: -95.3698, zoomStart: 4.5 },
  { keys: ["dallas"], placeName: "Dallas · États-Unis", countryCode: "US", regionFocus: "world", lat: 32.7767, lon: -96.797, zoomStart: 4.5 },
  { keys: ["atlanta"], placeName: "Atlanta · États-Unis", countryCode: "US", regionFocus: "world", lat: 33.749, lon: -84.388, zoomStart: 4.5 },
  { keys: ["seattle"], placeName: "Seattle · États-Unis", countryCode: "US", regionFocus: "world", lat: 47.6062, lon: -122.3321, zoomStart: 4.5 },
  { keys: ["denver", "colorado"], placeName: "Denver · États-Unis", countryCode: "US", regionFocus: "world", lat: 39.7392, lon: -104.9903, zoomStart: 4.5 },
  { keys: ["philadelphie", "philadelphia"], placeName: "Philadelphie · États-Unis", countryCode: "US", regionFocus: "world", lat: 39.9526, lon: -75.1652, zoomStart: 4.5 },
  { keys: ["phoenix", "arizona"], placeName: "Phoenix · États-Unis", countryCode: "US", regionFocus: "world", lat: 33.4484, lon: -112.074, zoomStart: 4.5 },
  { keys: ["detroit michigan", "ville de detroit", "michigan"], placeName: "Détroit · États-Unis", countryCode: "US", regionFocus: "world", lat: 42.3314, lon: -83.0458, zoomStart: 4.5 },
  { keys: ["minneapolis", "minnesota"], placeName: "Minneapolis · États-Unis", countryCode: "US", regionFocus: "world", lat: 44.9778, lon: -93.265, zoomStart: 4.5 },
  { keys: ["las vegas", "nevada"], placeName: "Las Vegas · États-Unis", countryCode: "US", regionFocus: "world", lat: 36.1699, lon: -115.1398, zoomStart: 4.5 },
  { keys: ["new haven", "connecticut"], placeName: "New Haven · États-Unis", countryCode: "US", regionFocus: "world", lat: 41.3083, lon: -72.9279, zoomStart: 5 },
  { keys: ["providence", "rhode island"], placeName: "Providence · États-Unis", countryCode: "US", regionFocus: "world", lat: 41.824, lon: -71.4128, zoomStart: 5 },
  { keys: ["washington", "maison-blanche", "maison blanche", "pentagone", "fed", "capitol", "capitole"], placeName: "Washington · États-Unis", countryCode: "US", regionFocus: "world", lat: 38.9072, lon: -77.0369, zoomStart: 4 },
  { keys: ["etats-unis", "americain", "americaine"], placeName: "Washington · États-Unis", countryCode: "US", regionFocus: "world", lat: 38.9072, lon: -77.0369, zoomStart: 3.5, isCountryLevel: true },
  { keys: ["pekin", "beijing", "shanghai", "chine", "chinois", "chinoise"], placeName: "Pékin · Chine", countryCode: "CN", regionFocus: "world", lat: 39.9042, lon: 116.4074, zoomStart: 3.5 },
  { keys: ["jerusalem", "tel-aviv", "tel aviv", "gaza", "israel", "israelien", "proche-orient"], placeName: "Proche-Orient", countryCode: "IL", regionFocus: "world", lat: 31.7683, lon: 35.2137, zoomStart: 5 },
  { keys: ["beyrouth", "liban", "libanais"], placeName: "Beyrouth · Liban", countryCode: "LB", regionFocus: "world", lat: 33.8938, lon: 35.5018, zoomStart: 5 },
  { keys: ["teheran", "iran", "iranien", "iranienne"], placeName: "Téhéran · Iran", countryCode: "IR", regionFocus: "world", lat: 35.6892, lon: 51.389, zoomStart: 4.5 },
  { keys: ["tokyo", "japon", "japonais", "japonaise"], placeName: "Tokyo · Japon", countryCode: "JP", regionFocus: "world", lat: 35.6762, lon: 139.6503, zoomStart: 4 },
  { keys: ["ottawa", "montreal", "canada", "canadien", "canadienne"], placeName: "Ottawa · Canada", countryCode: "CA", regionFocus: "world", lat: 45.4215, lon: -75.6972, zoomStart: 3.5 },
  { keys: ["brasilia", "rio", "sao paulo", "bresil", "bresilien"], placeName: "Brasília · Brésil", countryCode: "BR", regionFocus: "world", lat: -15.7975, lon: -47.8919, zoomStart: 3.5 },
  { keys: ["new delhi", "inde", "indien", "indienne"], placeName: "New Delhi · Inde", countryCode: "IN", regionFocus: "world", lat: 28.6139, lon: 77.209, zoomStart: 3.8 },
  { keys: ["ankara", "istanbul", "turquie", "turc", "turque"], placeName: "Ankara · Turquie", countryCode: "TR", regionFocus: "world", lat: 39.9334, lon: 32.8597, zoomStart: 4.2 },
  { keys: ["le caire", "egypte", "egyptien"], placeName: "Le Caire · Égypte", countryCode: "EG", regionFocus: "world", lat: 30.0444, lon: 31.2357, zoomStart: 4.5 },
  { keys: ["rabat", "casablanca", "maroc", "marocain"], placeName: "Rabat · Maroc", countryCode: "MA", regionFocus: "world", lat: 34.0209, lon: -6.8416, zoomStart: 4.5 },
  { keys: ["alger", "algerie", "algerien"], placeName: "Alger · Algérie", countryCode: "DZ", regionFocus: "world", lat: 36.7538, lon: 3.0588, zoomStart: 4.5 },
  { keys: ["tunis", "tunisie", "tunisien"], placeName: "Tunis · Tunisie", countryCode: "TN", regionFocus: "world", lat: 36.8065, lon: 10.1815, zoomStart: 4.8 },

  // Country-level France checked last so specific French cities take precedence
  { keys: ["france", "francais", "francaise", "hexagone"], placeName: "France", countryCode: "FR", regionFocus: "france", lat: 46.6034, lon: 1.8883, zoomStart: 5, isCountryLevel: true },
];

function escapeRegexLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findGeoMatchesWithOffsets(text: string): Array<{ match: GeoTargetMatch; index: number }> {
  const normalized = normalizeExtractorText(text);
  if (!normalized) return [];

  const found: Array<{ match: GeoTargetMatch; index: number }> = [];
  const seenPlaceNames = new Set<string>();

  for (const entry of GEO_LOOKUP) {
    let earliestIdx = -1;
    for (const rawKey of entry.keys) {
      const cleanK = normalizeExtractorText(rawKey);
      if (!cleanK) continue;
      const re = new RegExp(`(^|[^a-z0-9])${escapeRegexLiteral(cleanK)}([^a-z0-9]|$)`, "i");
      const m = re.exec(normalized);
      if (m) {
        const hitIdx = m.index + (m[1]?.length || 0);
        if (earliestIdx === -1 || hitIdx < earliestIdx) {
          earliestIdx = hitIdx;
        }
      }
    }
    if (earliestIdx !== -1 && !seenPlaceNames.has(entry.placeName)) {
      seenPlaceNames.add(entry.placeName);
      found.push({ match: entry, index: earliestIdx });
    }
  }

  // Sort by earliest mention in the text; filter redundant country-level fallback
  // when a specific city/institution in the same country already matched, while
  // letting the earliest specific city inherit the country mention's opening offset.
  const specificCountries = new Set(
    found.filter((f) => !f.match.isCountryLevel).map((f) => f.match.countryCode)
  );
  const countryEarliestIndex = new Map<string, number>();
  for (const f of found) {
    if (f.match.isCountryLevel) {
      const prev = countryEarliestIndex.get(f.match.countryCode);
      if (prev === undefined || f.index < prev) {
        countryEarliestIndex.set(f.match.countryCode, f.index);
      }
    }
  }
  const filtered = found
    .filter((f) => !f.match.isCountryLevel || !specificCountries.has(f.match.countryCode))
    .map((f) => {
      if (f.match.isCountryLevel) return f;
      const countryIdx = countryEarliestIndex.get(f.match.countryCode);
      return countryIdx !== undefined && countryIdx < f.index
        ? { ...f, index: countryIdx }
        : f;
    });

  filtered.sort((a, b) => a.index - b.index);
  return filtered;
}

const BILATERAL_OR_ROUTE_CUE_RE =
  /\b(?:entre|vers|depuis|contre|face\s+a|liaison|ligne|route|vol|vols|axe|corridor|trajet|reliant|relie|relier|bilateral|bilaterale|bilateraux|sommet|traite|exportation|exportations|importation|importations|frontiere|frontieres|sanction|sanctions|tension|tensions|conflit|sommet\s+de)\b/i;

function computeGeoDistanceDeg(a: GeoTargetMatch, b: GeoTargetMatch): number {
  return Math.hypot(a.lat - b.lat, a.lon - b.lon);
}

function computeSpanRegionAndZoom(
  primary: GeoTargetMatch,
  secondary?: GeoTargetMatch
): { regionFocus: "france" | "europe" | "world"; zoomStart: number } {
  if (!secondary) {
    return {
      regionFocus: primary.regionFocus,
      zoomStart: primary.zoomStart,
    };
  }
  const bothFrance = primary.countryCode === "FR" && secondary.countryCode === "FR";
  if (bothFrance) {
    return { regionFocus: "france", zoomStart: 5 };
  }
  const inEuropeBounds = (loc: GeoTargetMatch) =>
    loc.lat >= 34 && loc.lat <= 71 && loc.lon >= -12 && loc.lon <= 42;
  if (inEuropeBounds(primary) && inEuropeBounds(secondary)) {
    const span = computeGeoDistanceDeg(primary, secondary);
    return {
      regionFocus: "europe",
      zoomStart: span > 18 ? 3.5 : 4.2,
    };
  }
  return { regionFocus: "world", zoomStart: 2.6 };
}

/**
 * Resolve a single primary location from grounded text.
 * Deliberately does NOT map broad "Europe" or category === "Europe" blindly to Bruxelles.
 */
export function resolveGeoContextFromText(
  text: string,
  _category?: BroadcastNewsCategory
): GeoTargetMatch | null {
  const hits = findGeoMatchesWithOffsets(text);
  return hits[0]?.match || null;
}

/**
 * Resolve primary + optional verified secondary location for bilateral / corridor / two-location maps.
 * Secondary location is populated ONLY when two genuinely distinct grounded places co-occur with
 * explicit relational/route/bilateral evidence in the same sentence/fact/headline.
 */
export function resolveGeoPairFromText(params: {
  text: string;
  facts?: VisualFactInput[];
  category?: BroadcastNewsCategory;
}): GeoPairMatch | null {
  const textHits = findGeoMatchesWithOffsets(params.text);
  const facts = params.facts || [];
  const factHitRecords = facts.map((f, idx) => ({
    factId: f.id || `fact-${idx}`,
    raw: `${f.where || ""} ${f.fact}`.trim(),
    hits: findGeoMatchesWithOffsets(`${f.where || ""} ${f.fact}`),
  }));

  const primary =
    textHits[0]?.match ||
    factHitRecords.find((r) => r.hits.length > 0)?.hits[0]?.match ||
    null;
  if (!primary) return null;

  const sourceFactIds: string[] = [];
  for (const r of factHitRecords) {
    if (r.hits.some((h) => h.match.placeName === primary.placeName)) {
      sourceFactIds.push(r.factId);
    }
  }

  // Check for a genuinely supported secondary location within the same sentence or same fact
  // with explicit bilateral / route / corridor cues (never infer from a single location).
  let secondary: GeoTargetMatch | undefined;

  const inspectCandidateSegment = (rawText: string, factId?: string): GeoTargetMatch | undefined => {
    const clauses = rawText
      .split(/(?<=[.?!;])\s+/)
      .map((c) => c.trim())
      .filter(Boolean);
    for (const clause of clauses) {
      const clauseHits = findGeoMatchesWithOffsets(clause);
      if (clauseHits.length < 2) continue;
      const normClause = normalizeExtractorText(clause);
      const hasDashPair =
        /\s[-–—]\s/.test(normClause) || /[a-z0-9]\s*[–—]\s*[a-z0-9]/i.test(normClause);
      if (!hasDashPair && !BILATERAL_OR_ROUTE_CUE_RE.test(normClause)) {
        continue;
      }
      const first = clauseHits[0].match;
      const candidate = clauseHits.find(
        (h) =>
          h.match.placeName !== first.placeName &&
          computeGeoDistanceDeg(first, h.match) > 0.5
      )?.match;
      if (candidate) {
        if (factId && !sourceFactIds.includes(factId)) {
          sourceFactIds.push(factId);
        }
        return candidate;
      }
    }
    return undefined;
  };

  secondary = inspectCandidateSegment(params.text);
  if (!secondary) {
    for (const rec of factHitRecords) {
      const foundSec = inspectCandidateSegment(rec.raw, rec.factId);
      if (foundSec && foundSec.placeName !== primary.placeName) {
        secondary = foundSec;
        break;
      }
    }
  }

  // If secondary equals primary by edge case, discard it
  if (
    secondary &&
    (secondary.placeName === primary.placeName ||
      computeGeoDistanceDeg(primary, secondary) <= 0.5)
  ) {
    secondary = undefined;
  }

  const { regionFocus, zoomStart } = computeSpanRegionAndZoom(primary, secondary);

  return {
    primary,
    ...(secondary ? { secondary } : {}),
    regionFocus,
    zoomStart,
    sourceFactIds: Array.from(new Set(sourceFactIds)),
  };
}

// ============================================================================
// Canonical Unit Classifier & Comparable Numeric Chart Extraction
// ============================================================================

const NUMERIC_METRIC_RE =
  /(\d{1,3}(?:[\s\u00A0\u202F]\d{3})+|\d+(?:[.,]\d+)?)\s*(points?\s+de\s+pourcentage|pour\s+cent|%|Md€|M€|k€|€|euros?|milliards?\s+d['’]euros?|millions?\s+d['’]euros?|milliers?\s+d['’]euros?|Md\$|M\$|\$|dollars?|milliards?\s+de\s+dollars?|millions?\s+de\s+dollars?|GW|MW|TWh|GWh|kWh|Mt|tonnes?|barils?|pts|points?|(?:millions?|milliards?)\s+(?:d['’]|de\s+)(?:habitants?|personnes?|salariés?|foyers?|ménages?|utilisateurs?|voyageurs?|véhicules?|logements?|emplois?|postes?|sièges?|voix|abonnés?|élèves?)|habitants?|personnes?|salariés?|foyers?|ménages?|utilisateurs?|voyageurs?|véhicules?|logements?|emplois?|postes?|sièges?|abonnés?|élèves?|ans?|mois|jours?|heures?)(?![A-Za-zÀ-ÖØ-öø-ÿ0-9])/gi;

const PERCENT_WORD_RE = /(?:\d+(?:[.,]\d+)?)\s*(%|pour\s+cent)(?![A-Za-zÀ-ÖØ-öø-ÿ0-9])/gi;

function parseFrenchNumericToken(raw: string): number {
  const cleaned = raw.replace(/[\s\u00A0\u202F]/g, "").replace(",", ".");
  return Number(cleaned);
}

export function classifyCanonicalUnit(rawUnit: string): CanonicalUnitInfo | null {
  const clean = (rawUnit || "").trim();
  if (!clean) return null;
  const norm = normalizeExtractorText(clean);

  if (norm === "%" || norm === "pour cent") {
    return { unitFamily: "percent", displayUnit: "%", rawUnit: clean };
  }
  if (/^points?\s+de\s+pourcentage$/.test(norm)) {
    return { unitFamily: "percentage_points", displayUnit: "pts", rawUnit: clean };
  }
  if (norm === "pts" || norm === "point" || norm === "points") {
    return { unitFamily: "points", displayUnit: "pts", rawUnit: clean };
  }
  if (norm === "md€" || /^milliards?\s+d'euros?$/.test(norm)) {
    return { unitFamily: "eur_bn", displayUnit: "Md€", rawUnit: clean };
  }
  if (norm === "m€" || /^millions?\s+d'euros?$/.test(norm)) {
    return { unitFamily: "eur_m", displayUnit: "M€", rawUnit: clean };
  }
  if (norm === "k€" || /^milliers?\s+d'euros?$/.test(norm)) {
    return { unitFamily: "eur_k", displayUnit: "k€", rawUnit: clean };
  }
  if (norm === "€" || norm === "euro" || norm === "euros") {
    return { unitFamily: "eur", displayUnit: "€", rawUnit: clean };
  }
  if (norm === "md$" || /^milliards?\s+de\s+dollars?$/.test(norm)) {
    return { unitFamily: "usd_bn", displayUnit: "Md$", rawUnit: clean };
  }
  if (norm === "m$" || /^millions?\s+de\s+dollars?$/.test(norm)) {
    return { unitFamily: "usd_m", displayUnit: "M$", rawUnit: clean };
  }
  if (norm === "$" || norm === "dollar" || norm === "dollars") {
    return { unitFamily: "usd", displayUnit: "$", rawUnit: clean };
  }
  if (norm === "gw" || norm === "mw" || norm === "twh" || norm === "gwh" || norm === "kwh") {
    const upper =
      norm === "gw"
        ? "GW"
        : norm === "mw"
          ? "MW"
          : norm === "twh"
            ? "TWh"
            : norm === "gwh"
              ? "GWh"
              : "kWh";
    return { unitFamily: `energy_${norm}`, displayUnit: upper, rawUnit: clean };
  }
  if (norm === "mt") {
    return { unitFamily: "mass_mt", displayUnit: "Mt", rawUnit: clean };
  }
  if (norm === "tonne" || norm === "tonnes") {
    return { unitFamily: "mass_t", displayUnit: "t", rawUnit: clean };
  }
  if (norm === "baril" || norm === "barils") {
    return { unitFamily: "vol_barrels", displayUnit: "barils", rawUnit: clean };
  }
  if (norm === "an" || norm === "ans") {
    return { unitFamily: "duration_years", displayUnit: "ans", rawUnit: clean };
  }
  if (norm === "mois") {
    return { unitFamily: "duration_months", displayUnit: "mois", rawUnit: clean };
  }
  if (norm === "jour" || norm === "jours") {
    return { unitFamily: "duration_days", displayUnit: "j", rawUnit: clean };
  }
  if (norm === "heure" || norm === "heures") {
    return { unitFamily: "duration_hours", displayUnit: "h", rawUnit: clean };
  }

  const scaledCountMatch = norm.match(
    /^(millions?|milliards?)\s+(?:d'|de\s+)([a-z]+)$/
  );
  if (scaledCountMatch) {
    const scalePrefix = scaledCountMatch[1].startsWith("milliard") ? "bn" : "m";
    const noun = scaledCountMatch[2].replace(/s$/, "");
    const shortScale = scalePrefix === "bn" ? "Md" : "M";
    return {
      unitFamily: `count_${scalePrefix}:${noun}`,
      displayUnit: `${shortScale} ${noun}`,
      rawUnit: clean,
    };
  }

  const bareCountNoun = norm.replace(/s$/, "");
  if (
    [
      "habitant",
      "personne",
      "salarie",
      "foyer",
      "menage",
      "utilisateur",
      "voyageur",
      "vehicule",
      "logement",
      "emploi",
      "poste",
      "siege",
      "abonne",
      "eleve",
    ].includes(bareCountNoun)
  ) {
    return {
      unitFamily: `count:${bareCountNoun}`,
      displayUnit: clean,
      rawUnit: clean,
    };
  }

  return null;
}

const DELTA_CONTEXT_RE =
  /\b(?:hausse|baisse|recul|progression|chute|augmentation|diminution|rebond|ralentissement|envolee|bond|ecart)\s+(?:de|d')\s*$/i;
const RATE_CONTEXT_RE =
  /\b(?:taux|inflation|chomage|interet|rendement|endettement|marge|croissance|deficit|dette)\b/i;
const SHARE_CONTEXT_RE =
  /\b(?:part|proportion|participation|abstention|couverture|objectif|menages?|electeurs?|salaries?|francais|population)\b/i;

function classifyMeasureSubtype(
  unitInfo: CanonicalUnitInfo,
  beforeText: string,
  afterText: string
): ExtractedNumericMetric["measureSubtype"] {
  if (unitInfo.unitFamily.startsWith("eur") || unitInfo.unitFamily.startsWith("usd")) {
    return "amount";
  }
  if (unitInfo.unitFamily.startsWith("duration_")) {
    return "duration";
  }
  if (unitInfo.unitFamily.startsWith("count")) {
    return "count";
  }
  if (unitInfo.unitFamily === "points" || unitInfo.unitFamily === "percentage_points") {
    return "index";
  }
  if (unitInfo.unitFamily === "percent") {
    const normBefore = normalizeExtractorText(beforeText.slice(-64));
    const normAfter = normalizeExtractorText(afterText.slice(0, 48));
    if (DELTA_CONTEXT_RE.test(normBefore) || /[+-]\s*$/.test(normBefore)) {
      return "delta";
    }
    if (SHARE_CONTEXT_RE.test(`${normBefore} ${normAfter}`)) {
      return "share";
    }
    if (RATE_CONTEXT_RE.test(normBefore)) {
      return "rate";
    }
    return "rate";
  }
  return "scale";
}

function cleanMetricLabel(raw: string): string {
  let cleaned = (raw || "")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:–—-]+|[\s,;:–—.!?]+$/g, "")
    .trim();

  // Strip leading French connectors / articles repeatedly (up to 3 passes)
  for (let i = 0; i < 3; i++) {
    cleaned = cleaned
      .replace(
        /^(?:et|ou|contre|avec|sans|pour|par|en|à|au|aux|de|du|des|d['’]|le|la|les|l['’]|un|une|tandis\s+que|alors\s+que|chez|sur|dans|entre|vers|selon|soit)\s+/i,
        ""
      )
      .trim();
  }

  cleaned = cleaned.replace(/^(?:atteint|s['’]élève\s+à|passe\s+à|reste\s+à|représente|pèse|coûte|est\s+à)\s+/i, "").trim();
  if (!cleaned) return "";
  const capped = trimAtWordBoundary(cleaned, 28);
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}

function deriveLocalMetricLabel(
  text: string,
  matchStart: number,
  matchEnd: number,
  fallbackFactLabel?: string
): string {
  const before = text.slice(Math.max(0, matchStart - 70), matchStart);
  const after = text.slice(matchEnd, Math.min(text.length, matchEnd + 55));

  // Prefer explicit geographic/entity/year cue immediately after ("6,1 % en Allemagne", "12 Md€ pour la défense")
  const afterClauseMatch = after.match(
    /^\s*(?:en|à|au|aux|pour|dans|chez|sur)\s+([A-ZÀ-ÖØ-Þa-zà-öø-ÿ0-9'’\-\s]{2,28}?)(?=[,.;:!?\)]|\s+(?:et|contre|tandis|alors|face)\b|$)/i
  );
  if (afterClauseMatch?.[1]) {
    const candidate = cleanMetricLabel(afterClauseMatch[1]);
    if (candidate && candidate.length >= 2 && !/^\d+$/.test(candidate)) {
      return candidate;
    }
  }

  // Check explicit year right before ("En 2025 : 2,8 %", "en 2024 à 7,4 %")
  // or sentence-initial French year clause ("En 2025, la croissance s'établit à 1,6 %")
  const beforeSegments = before.split(/[,;:.!?()–—]|\b(?:contre|tandis\s+que|alors\s+que|face\s+à|versus|et)\b/i);
  const immediateBefore = (beforeSegments[beforeSegments.length - 1] || "").trim();
  const yearBefore = immediateBefore.match(/\b((?:19|20)\d{2})\b/);
  if (yearBefore?.[1] && immediateBefore.length <= 24) {
    return yearBefore[1];
  }
  const leadingYearMatch = before.match(/(?:^|[.;!?]\s*)(?:en|pour|sur|dès)\s+((?:19|20)\d{2})\s*,/i);
  if (leadingYearMatch?.[1] && !resolveGeoContextFromText(immediateBefore)) {
    return leadingYearMatch[1];
  }

  // Strip verb tail from immediateBefore ("la France atteint" -> "France", "le budget défense s'établit à" -> "Budget défense")
  const strippedBefore = immediateBefore
    .replace(
      /\b(?:atteint|passe\s+à|s['’]établit\s+à|s['’]élève\s+à|grimpe\s+à|recule\s+à|chute\s+à|reste\s+à|est\s+de|est\s+à|représente|coûte|monte\s+à|descend\s+à|progresse\s+de|recule\s+de|baisse\s+de|augmente\s+de)\s*$/i,
      ""
    )
    .trim();

  const words = cleanMetricLabel(strippedBefore).split(/\s+/).filter(Boolean);
  if (words.length > 0 && words.length <= 4) {
    return words.join(" ");
  }
  if (words.length > 4) {
    return cleanMetricLabel(words.slice(-3).join(" "));
  }

  if (fallbackFactLabel) {
    const fallbackWords = cleanMetricLabel(fallbackFactLabel).split(/\s+/).filter(Boolean);
    if (fallbackWords.length > 0) {
      return cleanMetricLabel(fallbackWords.slice(0, 3).join(" "));
    }
  }

  return "";
}

function extractMetricsFromSourceText(
  text: string,
  options: {
    sourceFactId?: string;
    fallbackLabel?: string;
  } = {}
): ExtractedNumericMetric[] {
  const results: ExtractedNumericMetric[] = [];
  if (!text || !text.trim()) return results;

  const isComparativeClause =
    /\b(?:contre|face\s+à|tandis\s+que|alors\s+que|versus|vs|en\s+20\d{2}.*en\s+20\d{2})\b/i.test(
      text
    );

  // Use both general regex and explicit percent regex so `%` immediately following digits works reliably
  const matches: Array<{ index: number; end: number; numRaw: string; unitRaw: string }> = [];
  const regexCopy = new RegExp(NUMERIC_METRIC_RE.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = regexCopy.exec(text)) !== null) {
    matches.push({
      index: m.index,
      end: m.index + m[0].length,
      numRaw: m[1],
      unitRaw: m[2],
    });
  }

  // Fallback check for `%` when immediately adjacent to punctuation without \b after `%`
  const pctCopy = new RegExp(PERCENT_WORD_RE.source, "gi");
  while ((m = pctCopy.exec(text)) !== null) {
    const start = m.index;
    const end = m.index + m[0].length;
    if (!matches.some((existing) => Math.abs(existing.index - start) <= 1)) {
      matches.push({
        index: start,
        end,
        numRaw: m[0].replace(/\s*(%|pour\s+cent)\s*$/i, "").trim(),
        unitRaw: m[1],
      });
    }
  }

  matches.sort((a, b) => a.index - b.index);

  for (const hit of matches) {
    const value = parseFrenchNumericToken(hit.numRaw);
    if (!Number.isFinite(value) || value <= 0) continue;

    const unitInfo = classifyCanonicalUnit(hit.unitRaw);
    if (!unitInfo) continue;

    const before = text.slice(Math.max(0, hit.index - 70), hit.index);
    const after = text.slice(hit.end, Math.min(text.length, hit.end + 60));

    // Skip date durations like "il y a 2 ans" when clearly an incidental time reference without numeric context
    if (
      unitInfo.unitFamily.startsWith("duration_") &&
      /\bil\s+y\s+a\s*$/i.test(normalizeExtractorText(before))
    ) {
      continue;
    }

    const normBefore = normalizeExtractorText(before);
    const normAfter = normalizeExtractorText(after);
    const isPersonAgeDuration =
      unitInfo.unitFamily === "duration_years" &&
      (
        /\b(?:age[e]?|agee|homme|femme|jeune|suspect|accuse[e]?|prevenu[e]?|victime|condamne[e]?|detenu[e]?|auteur|individu|enfant|ado|adolescent[e]?|fille|garcon|mere|pere|epoux|epouse|migrant[e]?|conducteur|passager|habitant[e]?|citizen|citoyen[ne]?|patient[e]?|resident[e]?)\s+(?:de|d')\s*$/i.test(
          normBefore
        ) ||
        /\b(?:age[e]?|agee)\s+de\s*$/i.test(normBefore) ||
        /(?:^|[\s,(])[a-z]{3,}\s+de\s*$/i.test(normBefore) &&
          !/\b(?:peine|condamne|condamnation|prison|reclusion|emprisonnement|mandat|contrat|duree|delai|hausse|baisse|plan|programme|accord|report|suspension|interdiction)\s+(?:a|de|d')\s*$/i.test(
            normBefore
          ) &&
          !/^\s*(?:de\s+)?(?:prison|reclusion|ferme|sursis|emprisonnement|peine|d['’]emprisonnement|d['’]amende|d['’]interdiction|de\s+detention)/i.test(
            normAfter
          )
      );

    if (isPersonAgeDuration) {
      // Skip bare person ages like "un homme de 28 ans", "âgé de 28 ans", "accusé de 28 ans"
      continue;
    }

    const label = deriveLocalMetricLabel(text, hit.index, hit.end, options.fallbackLabel);
    if (!label) continue;

    const yearMatch = label.match(/^\b((?:19|20)\d{2})\b$/);
    const subtype = classifyMeasureSubtype(unitInfo, before, after);
    const formattedValue =
      unitInfo.displayUnit === "%"
        ? `${hit.numRaw} %`
        : `${hit.numRaw} ${unitInfo.displayUnit}`;

    results.push({
      label,
      value,
      formattedValue,
      unitFamily: unitInfo.unitFamily,
      displayUnit: unitInfo.displayUnit,
      measureSubtype: subtype,
      ...(options.sourceFactId ? { sourceFactId: options.sourceFactId } : {}),
      sourceText: text,
      isComparativeContext: isComparativeClause,
      ...(yearMatch ? { yearSortKey: Number(yearMatch[1]) } : {}),
    });
  }

  return results;
}

function areMetricsComparable(group: ExtractedNumericMetric[]): boolean {
  if (group.length < 2) return false;
  const firstFamily = group[0].unitFamily;
  if (!group.every((g) => g.unitFamily === firstFamily)) {
    return false;
  }

  // Labels must all be meaningful and distinct (case/accent insensitive)
  const labelKeys = new Set<string>();
  for (const item of group) {
    const key = normalizeExtractorText(item.label);
    if (!key || key.length < 2 || /^(?:indicateur|donnee|fait|chiffre)\s*\d*$/.test(key)) {
      return false;
    }
    if (labelKeys.has(key)) {
      return false;
    }
    labelKeys.add(key);
  }

  // Check measure subtype compatibility (never mix e.g. delta "% hausse" with unrelated share "% des ménages"
  // unless both come from an explicit single-sentence comparative clause)
  const subtypes = new Set(group.map((g) => g.measureSubtype));
  if (subtypes.size > 1) {
    const allFromSameSource =
      group.every((g) => g.sourceText === group[0].sourceText) &&
      group[0].isComparativeContext;
    if (!allFromSameSource) {
      return false;
    }
  }

  return true;
}

export function extractBigNumberFromText(
  text: string,
  facts: VisualFactInput[] = []
): ExtractedBigNumberResult | null {
  const candidates: Array<{
    metric: ExtractedNumericMetric;
    factId?: string;
  }> = [];

  for (const metric of extractMetricsFromSourceText(text)) {
    candidates.push({ metric });
  }

  facts.forEach((f, idx) => {
    const factId = f.id || `fact-${idx}`;
    const combined = [f.number || "", ...(f.numbers || []), f.fact].filter(Boolean).join(" ");
    for (const metric of extractMetricsFromSourceText(combined, {
      sourceFactId: factId,
      fallbackLabel: f.who || f.where || f.when || f.fact,
    })) {
      candidates.push({ metric, factId });
    }
  });

  if (candidates.length === 0) return null;

  const scoreCandidate = (cand: { metric: ExtractedNumericMetric }): number => {
    const m = cand.metric;
    const normCtx = normalizeExtractorText(m.sourceText || "");
    let score = 0;

    // Prioritize high-impact monetary/percent/count metrics over bare durations
    if (
      m.unitFamily === "percent" ||
      m.unitFamily.startsWith("eur") ||
      m.unitFamily.startsWith("usd") ||
      m.unitFamily.startsWith("count_") ||
      m.unitFamily.startsWith("energy_") ||
      m.unitFamily.startsWith("mass_") ||
      m.unitFamily.startsWith("vol_")
    ) {
      score += 30;
    }

    // Prioritize legal sentences / fines / penalties when duration appears in sentencing context
    if (m.unitFamily === "duration_years") {
      if (
        /\b(?:prison|reclusion|ferme|sursis|emprisonnement|peine|condamne|condamnation|ecope|risque|encourt|detention|amende)\b/i.test(
          normCtx
        )
      ) {
        score += 40;
      } else {
        score -= 5;
      }
    } else if (m.unitFamily.startsWith("duration_")) {
      score -= 10;
    }

    return score;
  };

  let top = candidates[0];
  let bestScore = scoreCandidate(top);
  for (let i = 1; i < candidates.length; i += 1) {
    const s = scoreCandidate(candidates[i]);
    if (s > bestScore) {
      bestScore = s;
      top = candidates[i];
    }
  }

  const matchedIds = candidates
    .filter((c) => c.metric.value === top.metric.value && c.metric.unitFamily === top.metric.unitFamily)
    .map((c) => c.factId)
    .filter((id): id is string => Boolean(id));

  return {
    formattedValue: top.metric.formattedValue,
    unit: top.metric.displayUnit,
    unitFamily: top.metric.unitFamily,
    value: top.metric.value,
    sourceFactIds: Array.from(new Set(matchedIds)),
  };
}

/**
 * Extract a verified, single-unit comparable D3ChartSceneSpec (`bar`, `line`, or `comparison`).
 * Rejects mixed-unit combinations (e.g. % + Md€, M€ + Md€, pts + €) and uncomparable numbers.
 */
export function extractVerifiedChartSpec(
  facts: VisualFactInput[],
  headline: string,
  contextText = ""
): Extract<NewsSceneSpec, { type: "d3-chart" }> | null {
  const allMetrics: ExtractedNumericMetric[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (metric: ExtractedNumericMetric) => {
    const dedupKey = `${metric.unitFamily}::${normalizeExtractorText(metric.label)}::${metric.value}`;
    if (seenKeys.has(dedupKey)) return;
    // Also skip exact same value+unit from the same fact where label overlaps
    if (
      metric.sourceFactId &&
      allMetrics.some(
        (existing) =>
          existing.sourceFactId === metric.sourceFactId &&
          existing.unitFamily === metric.unitFamily &&
          existing.value === metric.value
      )
    ) {
      return;
    }
    seenKeys.add(dedupKey);
    allMetrics.push(metric);
  };

  facts.forEach((fact, idx) => {
    const factId = fact.id || `fact-${idx}`;
    const fallbackLabel = fact.who || fact.where || fact.when || fact.fact;
    const raw = [fact.number || "", ...(fact.numbers || []), fact.fact]
      .filter(Boolean)
      .join(" · ");
    const extracted = extractMetricsFromSourceText(raw, {
      sourceFactId: factId,
      fallbackLabel,
    });
    for (const metric of extracted) {
      pushUnique(metric);
    }
  });

  if (contextText.trim()) {
    const contextMetrics = extractMetricsFromSourceText(contextText);
    for (const metric of contextMetrics) {
      // Only add context-text metric if no fact already covered the same unit+value
      if (
        !allMetrics.some(
          (existing) =>
            existing.unitFamily === metric.unitFamily && existing.value === metric.value
        )
      ) {
        pushUnique(metric);
      }
    }
  }

  if (allMetrics.length < 2) {
    return null;
  }

  // Group strictly by canonical (unitFamily, measureSubtype) so incompatible families never share an axis
  const groups = new Map<string, ExtractedNumericMetric[]>();
  for (const metric of allMetrics) {
    const key = `${metric.unitFamily}::${metric.measureSubtype}`;
    const list = groups.get(key) || [];
    // Keep unique labels inside each candidate group
    const labelKey = normalizeExtractorText(metric.label);
    if (!list.some((item) => normalizeExtractorText(item.label) === labelKey)) {
      list.push(metric);
      groups.set(key, list);
    }
  }

  // Pick the strongest genuinely comparable group (>= 2 items)
  const validGroups = Array.from(groups.values())
    .map((grp) => grp.slice(0, 4))
    .filter((grp) => areMetricsComparable(grp))
    .sort((a, b) => b.length - a.length);

  if (validGroups.length === 0) {
    return null;
  }

  const chosen = [...validGroups[0]];
  const isYearlySeries =
    chosen.length >= 3 && chosen.every((item) => typeof item.yearSortKey === "number");
  if (isYearlySeries) {
    chosen.sort((a, b) => (a.yearSortKey || 0) - (b.yearSortKey || 0));
  }

  const chartKind: "bar" | "line" | "comparison" = isYearlySeries
    ? "line"
    : chosen.length === 2
      ? "comparison"
      : "bar";

  const sourceFactIds = Array.from(
    new Set(
      chosen
        .map((d) => d.sourceFactId)
        .filter((id): id is string => Boolean(id))
    )
  );

  return {
    type: "d3-chart",
    provenance: "PUBLIC_DATA",
    chartKind,
    title: trimAtWordBoundary(headline || contextText || "Données vérifiées", 64),
    ...(contextText.trim() ? { subtitle: trimAtWordBoundary(contextText, 96) } : {}),
    unit: chosen[0].displayUnit,
    ...(sourceFactIds.length > 0 ? { sourceFactIds } : {}),
    data: chosen.map((d, idx) => ({
      label: d.label,
      value: d.value,
      formattedValue: d.formattedValue,
      highlight: idx === (isYearlySeries ? chosen.length - 1 : 0),
      ...(d.sourceFactId ? { sourceFactId: d.sourceFactId } : {}),
    })),
  };
}

// ============================================================================
// Verified Chronological Timeline Extraction (D3ChartScene chartKind: "timeline")
// ============================================================================

const FRENCH_MONTHS: Array<{ pattern: RegExp; month: number; canonical: string }> = [
  { pattern: /^janvier$|^janv\.?$/i, month: 1, canonical: "janvier" },
  { pattern: /^fevrier$|^févr\.?$|^fevr\.?$/i, month: 2, canonical: "février" },
  { pattern: /^mars$/i, month: 3, canonical: "mars" },
  { pattern: /^avril$|^avr\.?$/i, month: 4, canonical: "avril" },
  { pattern: /^mai$/i, month: 5, canonical: "mai" },
  { pattern: /^juin$/i, month: 6, canonical: "juin" },
  { pattern: /^juillet$|^juil\.?$/i, month: 7, canonical: "juillet" },
  { pattern: /^aout$/i, month: 8, canonical: "août" },
  { pattern: /^septembre$|^sept\.?$/i, month: 9, canonical: "septembre" },
  { pattern: /^octobre$|^oct\.?$/i, month: 10, canonical: "octobre" },
  { pattern: /^novembre$|^nov\.?$/i, month: 11, canonical: "novembre" },
  { pattern: /^decembre$|^déc\.?$|^dec\.?$/i, month: 12, canonical: "décembre" },
];

const MONTH_CANONICAL_NAMES = [
  "",
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

function resolveFrenchMonth(rawToken: string): { month: number; canonical: string } | null {
  const norm = normalizeExtractorText(rawToken);
  for (const entry of FRENCH_MONTHS) {
    if (entry.pattern.test(norm)) {
      return { month: entry.month, canonical: entry.canonical };
    }
  }
  return null;
}

const RELATIVE_NON_EXPLICIT_DATE_RE =
  /^(?:hier|avant-hier|aujourd'hui|demain|cette semaine|ce mois-ci|bientot|prochainement|recemment|l'an dernier|l'annee derniere)$/i;

export function parseExplicitFrenchDatesFromText(raw: string): ParsedFrenchDate[] {
  const text = (raw || "").trim();
  if (!text) return [];
  if (RELATIVE_NON_EXPLICIT_DATE_RE.test(normalizeExtractorText(text))) {
    return [];
  }

  const results: ParsedFrenchDate[] = [];
  const usedSpans: Array<{ start: number; end: number }> = [];
  const overlapsExisting = (start: number, end: number) =>
    usedSpans.some((s) => !(end <= s.start || start >= s.end));

  // 1. ISO date: YYYY-MM-DD
  const isoRe = /\b((?:19|20)\d{2})-(\d{2})-(\d{2})\b/g;
  let m: RegExpExecArray | null;
  while ((m = isoRe.exec(text)) !== null) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      usedSpans.push({ start: m.index, end: m.index + m[0].length });
      results.push({
        sortKey: year * 10000 + month * 100 + day,
        displayDate: `${day} ${MONTH_CANONICAL_NAMES[month]} ${year}`,
        matchedText: m[0],
        precision: "day",
      });
    }
  }

  // 2. Numeric FR date: DD/MM/YYYY or DD.MM.YYYY
  const dmyNumRe = /\b(\d{1,2})[/.](\d{1,2})[/.]((?:19|20)\d{2})\b/g;
  while ((m = dmyNumRe.exec(text)) !== null) {
    if (overlapsExisting(m.index, m.index + m[0].length)) continue;
    const day = Number(m[1]);
    const month = Number(m[2]);
    const year = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      usedSpans.push({ start: m.index, end: m.index + m[0].length });
      results.push({
        sortKey: year * 10000 + month * 100 + day,
        displayDate: `${day} ${MONTH_CANONICAL_NAMES[month]} ${year}`,
        matchedText: m[0],
        precision: "day",
      });
    }
  }

  // 3. French Day + Month + Year ("14 mai 2026", "1er janvier 2025")
  const frDayMonthYearRe =
    /\b(\d{1,2})(?:er|re)?\s+(janvier|janv\.?|f[eé]vrier|f[eé]vr\.?|mars|avril|avr\.?|mai|juin|juillet|juil\.?|ao[uû]t|septembre|sept\.?|octobre|oct\.?|novembre|nov\.?|d[eé]cembre|d[eé]c\.?)\s+((?:19|20)\d{2})\b/gi;
  while ((m = frDayMonthYearRe.exec(text)) !== null) {
    if (overlapsExisting(m.index, m.index + m[0].length)) continue;
    const day = Number(m[1]);
    const monthInfo = resolveFrenchMonth(m[2]);
    const year = Number(m[3]);
    if (monthInfo && day >= 1 && day <= 31) {
      usedSpans.push({ start: m.index, end: m.index + m[0].length });
      results.push({
        sortKey: year * 10000 + monthInfo.month * 100 + day,
        displayDate: `${day === 1 ? "1er" : String(day)} ${monthInfo.canonical} ${year}`,
        matchedText: m[0],
        precision: "day",
      });
    }
  }

  // 4. French Month + Year ("mai 2026", "février 2024")
  const frMonthYearRe =
    /\b(janvier|janv\.?|f[eé]vrier|f[eé]vr\.?|mars|avril|avr\.?|mai|juin|juillet|juil\.?|ao[uû]t|septembre|sept\.?|octobre|oct\.?|novembre|nov\.?|d[eé]cembre|d[eé]c\.?)\s+((?:19|20)\d{2})\b/gi;
  while ((m = frMonthYearRe.exec(text)) !== null) {
    if (overlapsExisting(m.index, m.index + m[0].length)) continue;
    const monthInfo = resolveFrenchMonth(m[1]);
    const year = Number(m[2]);
    if (monthInfo) {
      usedSpans.push({ start: m.index, end: m.index + m[0].length });
      const capMonth =
        monthInfo.canonical.charAt(0).toUpperCase() + monthInfo.canonical.slice(1);
      results.push({
        sortKey: year * 10000 + monthInfo.month * 100,
        displayDate: `${capMonth} ${year}`,
        matchedText: m[0],
        precision: "month",
      });
    }
  }

  // 5. Explicit 4-digit year ("en 2022", "dès 2025", "2030") not immediately followed by numeric units
  const yearRe = /\b((?:19[5-9]\d|20[0-9]\d))\b/g;
  while ((m = yearRe.exec(text)) !== null) {
    if (overlapsExisting(m.index, m.index + m[0].length)) continue;
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 20);
    if (/^\s*(?:%|€|Md€|M€|\$|milliards?|millions?|habitants?|emplois?|MW|GW|km|mètres?)\b/i.test(after)) {
      continue;
    }
    const year = Number(m[1]);
    usedSpans.push({ start: m.index, end: m.index + m[0].length });
    results.push({
      sortKey: year * 10000,
      displayDate: String(year),
      matchedText: m[0],
      precision: "year",
    });
  }

  results.sort((a, b) => a.sortKey - b.sortKey);
  return results;
}

function summarizeTimelineEventLabel(factText: string, matchedDateText?: string): string {
  let clean = (factText || "").trim();
  if (matchedDateText) {
    clean = clean.replace(
      new RegExp(
        `\\b(?:le|en|au|dès|depuis|avant|après|pour|vers)?\\s*${escapeRegexLiteral(matchedDateText)}\\b`,
        "i"
      ),
      " "
    );
  }
  clean = clean
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:–—-]+|[\s,;:–—.!?]+$/g, "")
    .trim();
  clean = clean.replace(/^(?:que|qu'|il|elle|on)\s+/i, "").trim();
  if (!clean) clean = factText.trim();
  const capped = trimAtWordBoundary(clean, 44);
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}

/**
 * Extract a chronological D3ChartSceneSpec (`chartKind: "timeline"`) from verified dated facts.
 * Reads explicit dates from `fact.when`, `fact.date`, or `fact.fact`.
 * Preserves exact date-to-event pairing & `sourceFactIds`, never inventing dates.
 * Requires >= 3 distinct chronological dated events.
 */
export function extractVerifiedTimelineSpec(
  facts: VisualFactInput[],
  headline: string,
  contextText = ""
): Extract<NewsSceneSpec, { type: "d3-chart" }> | null {
  if (!facts || facts.length < 3) {
    return null;
  }

  const milestones: ExtractedTimelineMilestone[] = [];
  const seenSortAndLabel = new Set<string>();

  facts.forEach((fact, idx) => {
    const factId = fact.id || `fact-${idx}`;
    const eventText = (fact.fact || "").trim();
    if (!eventText || eventText.length < 8) return;

    // Prioritize explicit date fields (`fact.date`, `fact.when`), then explicit date in `fact.fact`
    const explicitFieldDates = [
      ...parseExplicitFrenchDatesFromText(fact.date || ""),
      ...parseExplicitFrenchDatesFromText(fact.when || ""),
    ];
    const inlineDates = parseExplicitFrenchDatesFromText(eventText);
    const chosenDate = explicitFieldDates[0] || inlineDates[0];
    if (!chosenDate) return;

    const eventLabel = summarizeTimelineEventLabel(eventText, chosenDate.matchedText);
    if (!eventLabel || eventLabel.length < 4) return;

    const dedupKey = `${chosenDate.sortKey}::${normalizeExtractorText(eventLabel)}`;
    if (seenSortAndLabel.has(dedupKey)) return;
    // Also ensure each chronological milestone represents a distinct date anchor
    if (milestones.some((m) => m.sortKey === chosenDate.sortKey)) {
      return;
    }

    seenSortAndLabel.add(dedupKey);
    milestones.push({
      label: eventLabel,
      dateLabel: chosenDate.displayDate,
      sortKey: chosenDate.sortKey,
      sourceFactId: factId,
    });
  });

  if (milestones.length < 3) {
    return null;
  }

  milestones.sort((a, b) => a.sortKey - b.sortKey);
  const selected = milestones.slice(0, 5);
  const sourceFactIds = Array.from(
    new Set(
      selected
        .map((m) => m.sourceFactId)
        .filter((id): id is string => Boolean(id))
    )
  );

  return {
    type: "d3-chart",
    provenance: "PUBLIC_DATA",
    chartKind: "timeline",
    title: trimAtWordBoundary(headline || contextText || "Chronologie des faits", 64),
    ...(contextText.trim() ? { subtitle: trimAtWordBoundary(contextText, 96) } : {}),
    unit: "",
    ...(sourceFactIds.length > 0 ? { sourceFactIds } : {}),
    data: selected.map((m, idx) => ({
      label: m.label,
      value: idx + 1,
      formattedValue: m.dateLabel,
      highlight: idx === selected.length - 1,
      ...(m.sourceFactId ? { sourceFactId: m.sourceFactId } : {}),
    })),
  };
}
