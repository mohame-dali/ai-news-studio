/**
 * Deterministic Visual Priority Cascade Ranker (`src/lib/visualRanker.ts`).
 *
 * Enforces a strict, browser-safe, zero-randomness ranking cascade:
 *   Tier 1 (Exact factual match): Verified Wikimedia Commons (video/still), NASA,
 *          DVIDS (military/defense beats), and ECB Data Portal (`d3-chart` / `big-number`).
 *   Tier 2 (Generic video B-Roll): Pexels Videos, then Pixabay Videos.
 *   Tier 3 (Generic still images, Ken-Burns): Entity Vault, Wikimedia/NASA stills,
 *          then Unsplash (`orientation=landscape`) and Pixabay images — used when
 *          Tier 1 and Tier 2 return insufficient assets.
 *   Tier 4 (Procedural fallback): `offline-map`, `d3-chart`, `big-number`.
 *
 * Applies a deterministic penalty to `isGenericStock: true` assets on legal/judicial,
 * criminal, or named-leader portrait beats so unrelated faces are never placed over
 * sensitive stories.
 */

import { buildMediaCandidateDeduplicationKeys } from "@/lib/mediaIntelligence";
import type { MediaCategory } from "@/types";

export type VisualRankerTier = 1 | 2 | 3 | 4;

/**
 * Audit marker for external Tier 1 provider slots whose ranking weights are reserved
 * in classifyVisualTier(), while live fetch connectors remain intentionally unimplemented
 * until post-smoke rollout.
 */
export const PLANNED_EXTERNAL_RANKER_PROVIDERS = {
  dvids: {
    implemented: false,
    tier: 1 as VisualRankerTier,
    note: "Inert ranking placeholder only; live DVIDS API connector deferred post-smoke.",
  },
  ecb: {
    implemented: false,
    tier: 1 as VisualRankerTier,
    note: "Inert ranking placeholder only; live ECB Data Portal API connector deferred post-smoke.",
  },
} as const;

export interface VisualRankerCandidate {
  id?: string | number;
  mediaId?: string;
  provider?: string;
  source?: string;
  url?: string;
  title?: string;
  description?: string;
  mediaType?: "image" | "video";
  type?: "image" | "video" | "map" | "d3-chart" | "big-number" | "offline-map";
  sceneType?: "offline-map" | "d3-chart" | "big-number" | string;
  mediaCategory?: MediaCategory;
  mediaRole?: "documentary-photo" | "split-comparison" | "leader-portrait";
  width?: number;
  height?: number;
  license?: string;
  editorialUseAllowed?: boolean;
  isGenericStock?: boolean;
  isExactFactualMatch?: boolean;
  isEntityVault?: boolean;
  isDataPortal?: boolean;
  fitScore?: number;
  tags?: string[];
}

export interface VisualRankerContext {
  beatText?: string;
  isMilitaryOrDefenseBeat?: boolean;
  isLegalOrJudicial?: boolean;
  isCriminal?: boolean;
  isNamedLeaderPortrait?: boolean;
  expectedEntities?: string[];
  preferredOrientation?: "landscape" | "portrait" | "any";
  usedAssetKeys?: Set<string>;
  publishedAt?: string;
  referenceDate?: string;
}

export interface RankedVisualCandidate<T extends VisualRankerCandidate = VisualRankerCandidate> {
  item: T;
  tier: VisualRankerTier;
  subPriority: number;
  score: number;
  baseScore: number;
  sensitivePenalty: number;
  archivalPenalty: number;
  penalizedForSensitivity: boolean;
  penalizedForArchival: boolean;
  isDuplicate: boolean;
  assetKey: string;
  reasons: string[];
}

export const SENSITIVE_GENERIC_STOCK_PENALTY = 60;
export const ARCHIVAL_DOCUMENT_PENALTY = 65;

const ARCHIVAL_DOCUMENT_RE =
  /\b(?:imprimeur|affiche|placard|broadside|gravure|engraving|manuscrit|manuscript|litographie|lithographie|lithograph|estampe|eaux-fortes|eau-forte|anonyme|incunable|parchemin|bnf\s+gallica|gallica|archives\s+nationales|bibliotheque\s+nationale|scan\s+d['’]archive|feuille\s+volante|bulletin\s+officiel\s+1[6-9]\d{2}|communique\s+(?:officiel\s+)?(?:de\s+)?1[6-9]\d{2})\b/i;

const ARCHIVAL_PRE_2000_YEAR_RE = /(?<!\d)(?:1[5-9]\d{2})(?!(?:\d|px|x\d|p\b))/i;

const ARCHIVAL_COMMUNIQUE_RE =
  /\bcommunique\b.*\b(?:imprime|scan|archive|anonyme|cc0|1[5-9]\d{2}|ancien)\b|\b(?:cc0|public\s+domain)\b.*\b(?:affiche|placard|gravure|communique|manuscrit|document\s+ancien|1[5-9]\d{2})\b/i;

const LEGAL_JUDICIAL_RE =
  /\b(?:tribunal|proc[èe]s|justice|judiciaire|juge|magistrat|cour\s+d['’]appel|cour\s+supr[êe]me|cour\s+de\s+cassation|conseil\s+constitutionnel|parquet|procureur|avocat|plainte|mise\s+en\s+examen|condamn[ée]|inculp[ée]|verdict|jugement|perquisition|assignation|litige|sanction\s+judiciaire|garde\s+[àa]\s+vue|d[ée]tention)\b/i;

const CRIMINAL_RE =
  /\b(?:crime|criminel|meurtre|homicide|assassinat|agression|violence|fraude|corruption|d[ée]tournement|escroquerie|blanchiment|trafic|attentat|terroris(?:me|te)|arrestation|interpellation|accus[ée]|suspect|pr[ée]venu|enqu[êe]te\s+p[ée]nale|p[ée]nal|prison|incarc[ée]r)\b/i;

const MILITARY_DEFENSE_RE =
  /\b(?:arm[ée]e|militaire|d[ée]fense|otan|nato|pentagone|navire\s+de\s+guerre|porte-avions|fr[ée]gate|chasseur|rafale|missile|radar|exercice\s+militaire|soldat|troupes|base\s+militaire|blind[ée]|drone\s+militaire|artillerie|dvids)\b/i;

const LEADER_PORTRAIT_RE =
  /\b(?:portrait|pr[ée]sident|premier\s+ministre|chancelier|ministre|chef\s+d['’][ée]tat|dirigeant|s[ée]nateur|d[ée]put[ée]|gouverneur|maire|pdg|ceo)\b/i;

function normalizeForMatch(value?: string | null): string {
  return (value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

export function isMilitaryDefenseBeat(text?: string, explicitFlag?: boolean): boolean {
  if (explicitFlag === true) return true;
  if (!text) return false;
  return MILITARY_DEFENSE_RE.test(text);
}

/**
 * Returns true when a beat is modern breaking news (published within the last 365 days
 * relative to referenceDate / now, or undated modern beat with no explicit historical cue).
 */
export function isModernBreakingBeat(context: VisualRankerContext = {}): boolean {
  const pubRaw = context.publishedAt?.trim();
  if (!pubRaw) {
    // Check if beatText explicitly signals a pre-2000 historical topic
    const beatNorm = normalizeForMatch(context.beatText);
    if (beatNorm && ARCHIVAL_PRE_2000_YEAR_RE.test(beatNorm)) {
      return false;
    }
    return true;
  }
  const pubMs = Date.parse(pubRaw);
  if (Number.isNaN(pubMs)) return true;
  const refMs = context.referenceDate ? Date.parse(context.referenceDate) : Date.now();
  const anchorMs = Number.isNaN(refMs) ? Date.now() : refMs;
  const ageDays = Math.abs(anchorMs - pubMs) / (1000 * 60 * 60 * 24);
  return ageDays <= 365;
}

/**
 * Detects historical broadsides, engravings, old printed proclamations, anonymous
 * archival scans, and pre-2000 documents that should never illustrate breaking news.
 */
export function isHistoricalArchivalDocumentAsset(candidate: VisualRankerCandidate): boolean {
  const textParts = [
    candidate.title || "",
    candidate.description || "",
    candidate.url || "",
    candidate.license || "",
    ...(candidate.tags || []),
  ];
  const combined = normalizeForMatch(textParts.join(" "));
  if (!combined) return false;

  if (ARCHIVAL_DOCUMENT_RE.test(combined)) return true;
  if (ARCHIVAL_COMMUNIQUE_RE.test(combined)) return true;
  if (
    ARCHIVAL_PRE_2000_YEAR_RE.test(combined) &&
    /\b(?:imprim|affiche|placard|gravure|engrav|broadside|litho|manusc|anonyme|archive|document|communique|scan|cc0|public\s+domain|bnf|gallica|wikimedia|file:)\b/i.test(
      combined
    )
  ) {
    return true;
  }
  // Old century year alone inside Wikimedia/archive asset metadata
  const prov = normalizeForMatch(candidate.provider || candidate.source || "");
  if (
    (prov.includes("wikimedia") || prov.includes("europeana") || prov.includes("openverse") || prov.includes("archive")) &&
    /(?<!\d)(?:1[6-8]\d{2}|19[0-8]\d)(?!(?:\d|px|x\d|p\b))/i.test(combined)
  ) {
    return true;
  }
  return false;
}

export function isSensitiveVisualBeat(context: VisualRankerContext = {}): {
  sensitive: boolean;
  legalOrJudicial: boolean;
  criminal: boolean;
  namedLeaderPortrait: boolean;
  reasons: string[];
} {
  const text = context.beatText || "";
  const legalOrJudicial = Boolean(context.isLegalOrJudicial || LEGAL_JUDICIAL_RE.test(text));
  const criminal = Boolean(context.isCriminal || CRIMINAL_RE.test(text));
  const namedLeaderPortrait = Boolean(
    context.isNamedLeaderPortrait ||
      ((context.expectedEntities || []).length > 0 && LEADER_PORTRAIT_RE.test(text))
  );
  const reasons: string[] = [];
  if (legalOrJudicial) reasons.push("Séquence judiciaire / juridique détectée.");
  if (criminal) reasons.push("Séquence pénale / criminelle détectée.");
  if (namedLeaderPortrait) reasons.push("Portrait de dirigeant ou personnalité nommée détecté.");

  return {
    sensitive: legalOrJudicial || criminal || namedLeaderPortrait,
    legalOrJudicial,
    criminal,
    namedLeaderPortrait,
    reasons,
  };
}

export function isGenericStockAsset(candidate: VisualRankerCandidate): boolean {
  if (candidate.isGenericStock === true) return true;
  if (candidate.isGenericStock === false) return false;
  const prov = normalizeForMatch(candidate.provider || candidate.source);
  return prov === "unsplash" || prov === "pixabay" || prov === "pexels";
}

function getCandidateMediaType(candidate: VisualRankerCandidate): "image" | "video" | "procedural" {
  const sceneType = normalizeForMatch(candidate.sceneType || candidate.type);
  if (
    sceneType === "offline-map" ||
    sceneType === "d3-chart" ||
    sceneType === "big-number" ||
    sceneType === "map"
  ) {
    return "procedural";
  }
  if (candidate.mediaType === "video" || candidate.type === "video") return "video";
  return "image";
}

function matchesEntityOrCorpus(candidate: VisualRankerCandidate, entities: string[] = []): boolean {
  if (entities.length === 0) return false;
  const corpus = normalizeForMatch(
    [
      candidate.title || "",
      candidate.description || "",
      ...(candidate.tags || []),
    ].join(" ")
  );
  if (!corpus) return false;
  return entities.some((entity) => {
    const norm = normalizeForMatch(entity);
    return norm.length >= 3 && corpus.includes(norm);
  });
}

/**
 * Classifies a candidate into Tiers 1..4 per the deterministic visual priority cascade.
 */
export function classifyVisualTier(
  candidate: VisualRankerCandidate,
  context: VisualRankerContext = {}
): { tier: VisualRankerTier; subPriority: number; tierLabel: string } {
  const prov = normalizeForMatch(candidate.provider || candidate.source);
  const sceneType = normalizeForMatch(candidate.sceneType || candidate.type);
  const mediaType = getCandidateMediaType(candidate);
  const militaryBeat = isMilitaryDefenseBeat(context.beatText, context.isMilitaryOrDefenseBeat);
  const hasEntityMatch =
    candidate.isExactFactualMatch === true ||
    matchesEntityOrCorpus(candidate, context.expectedEntities);

  // Tier 1 placeholder (implemented: false): ECB Data Portal (`d3-chart` / `big-number`).
  // Kept inert until live ECB API ingestion is added post-smoke.
  if (
    (prov === "ecb" || prov === "ecb-data-portal" || candidate.isDataPortal === true) &&
    (sceneType === "d3-chart" || sceneType === "big-number" || !sceneType)
  ) {
    return { tier: 1, subPriority: 4, tierLabel: "Tier 1 — ECB Data Portal" };
  }

  // Tier 4: Procedural fallback (`offline-map`, `d3-chart`, `big-number`)
  if (mediaType === "procedural") {
    const procSub = sceneType === "offline-map" || sceneType === "map" ? 1 : sceneType === "d3-chart" ? 2 : 3;
    return { tier: 4, subPriority: procSub, tierLabel: `Tier 4 — Fallback procédural (${sceneType})` };
  }

  // Tier 1 placeholder (implemented: false): DVIDS (on military/defense beats).
  // Kept inert until live DVIDS API connector is added post-smoke.
  if (
    prov === "dvids" &&
    (militaryBeat || candidate.isExactFactualMatch === true)
  ) {
    return { tier: 1, subPriority: 3, tierLabel: "Tier 1 — DVIDS (défense/militaire)" };
  }

  if (
    (prov === "wikimedia" || prov === "wikimedia commons") &&
    (candidate.isExactFactualMatch === true ||
      hasEntityMatch ||
      (candidate.mediaCategory === "documentary_archival" && candidate.isExactFactualMatch !== false))
  ) {
    return {
      tier: 1,
      subPriority: mediaType === "video" ? 0 : 1,
      tierLabel: mediaType === "video" ? "Tier 1 — Wikimedia Commons (vidéo factuelle)" : "Tier 1 — Wikimedia Commons (archive factuelle)",
    };
  }

  if (
    prov === "nasa" &&
    (candidate.isExactFactualMatch === true ||
      hasEntityMatch ||
      (candidate.mediaCategory === "documentary_archival" && candidate.isExactFactualMatch !== false))
  ) {
    return { tier: 1, subPriority: 2, tierLabel: "Tier 1 — NASA (archive factuelle)" };
  }

  // Tier 2: Generic video B-Roll — Pexels Videos first, then Pixabay Videos
  if (mediaType === "video" && prov === "pexels") {
    return { tier: 2, subPriority: 1, tierLabel: "Tier 2 — Pexels Vidéo (B-Roll)" };
  }
  if (mediaType === "video" && prov === "pixabay") {
    return { tier: 2, subPriority: 2, tierLabel: "Tier 2 — Pixabay Vidéo (B-Roll)" };
  }
  if (mediaType === "video") {
    return { tier: 2, subPriority: 3, tierLabel: "Tier 2 — Vidéo B-Roll" };
  }

  // Tier 3: Generic still images (Ken-Burns) — Entity Vault, Wikimedia/NASA stills, Unsplash landscape, Pixabay images
  if (candidate.isEntityVault === true || prov === "entity-vault" || prov === "entity_vault") {
    return { tier: 3, subPriority: 1, tierLabel: "Tier 3 — Entity Vault (photo)" };
  }
  if (prov === "wikimedia" || prov === "wikimedia commons" || prov === "nasa") {
    return { tier: 3, subPriority: 2, tierLabel: "Tier 3 — Archive photo générique" };
  }
  if (prov === "unsplash") {
    return { tier: 3, subPriority: 3, tierLabel: "Tier 3 — Unsplash (paysage)" };
  }
  if (prov === "pixabay") {
    return { tier: 3, subPriority: 4, tierLabel: "Tier 3 — Pixabay (image)" };
  }

  return { tier: 3, subPriority: 5, tierLabel: "Tier 3 — Image générique" };
}

function buildStableCandidateKey(candidate: VisualRankerCandidate): string {
  if (candidate.url) {
    const keys = buildMediaCandidateDeduplicationKeys({
      url: candidate.url,
      mediaId: candidate.mediaId || (candidate.id !== undefined ? String(candidate.id) : undefined),
      provider: candidate.provider,
      title: candidate.title,
    });
    if (keys.primaryKey) return keys.primaryKey;
  }
  const prov = normalizeForMatch(candidate.provider || candidate.source || "unknown");
  const id = String(candidate.mediaId || candidate.id || candidate.sceneType || candidate.title || "item");
  return `${prov}:${id}`;
}

function computeOrientationAdjustment(
  candidate: VisualRankerCandidate,
  preferred: "landscape" | "portrait" | "any" = "landscape"
): number {
  if (preferred === "any") return 0;
  const { width, height } = candidate;
  if (typeof width !== "number" || typeof height !== "number" || width <= 0 || height <= 0) {
    return 0;
  }
  if (preferred === "landscape") {
    return width > height ? 10 : -15;
  }
  return height > width ? 10 : -15;
}

/**
 * Ranks visual candidates deterministically (zero randomness), enforcing:
 *   1. Strict Tier 1 > Tier 2 > Tier 3 > Tier 4 cascade
 *   2. Heavy penalty on `isGenericStock` assets for sensitive judicial/criminal/leader beats
 *   3. Edition-wide `usedAssetKeys` deduplication
 *   4. Landscape orientation preference for `broadcast-split`
 */
export function rankVisualCandidatesDeterministic<T extends VisualRankerCandidate>(
  candidates: T[],
  context: VisualRankerContext = {}
): RankedVisualCandidate<T>[] {
  const sensitivity = isSensitiveVisualBeat(context);
  const modernBreaking = isModernBreakingBeat(context);
  const usedKeys = context.usedAssetKeys;
  const preferredOrientation = context.preferredOrientation ?? "landscape";

  const evaluated = candidates
    .filter((candidate) => candidate && candidate.editorialUseAllowed !== false)
    .map((candidate): RankedVisualCandidate<T> => {
      const { tier, subPriority, tierLabel } = classifyVisualTier(candidate, context);
      const assetKey = buildStableCandidateKey(candidate);
      const isDuplicate = Boolean(usedKeys && usedKeys.has(assetKey));
      const genericStock = isGenericStockAsset(candidate);
      const isArchivalDoc = modernBreaking && isHistoricalArchivalDocumentAsset(candidate);

      const baseScore =
        typeof candidate.fitScore === "number" && Number.isFinite(candidate.fitScore)
          ? Math.max(0, Math.min(100, candidate.fitScore))
          : tier === 1
            ? 90
            : tier === 2
              ? 75
              : tier === 3
                ? 60
                : 45;

      const orientationDelta = computeOrientationAdjustment(candidate, preferredOrientation);
      const sensitivePenalty = sensitivity.sensitive && genericStock ? SENSITIVE_GENERIC_STOCK_PENALTY : 0;
      const archivalPenalty = isArchivalDoc ? ARCHIVAL_DOCUMENT_PENALTY : 0;
      const duplicatePenalty = isDuplicate ? 35 : 0;
      const score = Math.max(
        0,
        Math.min(100, baseScore + orientationDelta - sensitivePenalty - archivalPenalty - duplicatePenalty)
      );

      const reasons: string[] = [tierLabel];
      if (orientationDelta > 0) reasons.push("Format horizontal adapté au cadre 960x620.");
      if (orientationDelta < 0) reasons.push("Format vertical pénalisé pour le cadre horizontal.");
      if (sensitivePenalty > 0) {
        reasons.push(
          `Média stock générique pénalisé (-${sensitivePenalty} pts) : ${sensitivity.reasons.join(" ")}`
        );
      }
      if (archivalPenalty > 0) {
        reasons.push(
          `Document/gravure d'archive pénalisé (-${archivalPenalty} pts) sur un sujet d'actualité récent.`
        );
      }
      if (isDuplicate) {
        reasons.push("Actif déjà utilisé dans l'édition (déduplication).");
      }

      return {
        item: candidate,
        tier,
        subPriority,
        score,
        baseScore,
        sensitivePenalty,
        archivalPenalty,
        penalizedForSensitivity: sensitivePenalty > 0,
        penalizedForArchival: archivalPenalty > 0,
        isDuplicate,
        assetKey,
        reasons,
      };
    });

  return evaluated.sort((a, b) => {
    // Prefer non-duplicate assets before duplicates inside the same sensitivity band
    if (a.penalizedForSensitivity !== b.penalizedForSensitivity) {
      return a.penalizedForSensitivity ? 1 : -1;
    }
    if (a.penalizedForArchival !== b.penalizedForArchival) {
      return a.penalizedForArchival ? 1 : -1;
    }
    if (a.isDuplicate !== b.isDuplicate) {
      return a.isDuplicate ? 1 : -1;
    }
    // Strict Tier 1 -> Tier 2 -> Tier 3 -> Tier 4 cascade
    if (a.tier !== b.tier) {
      return a.tier - b.tier;
    }
    // Sub-priority inside tier (e.g. Pexels Video before Pixabay Video, Unsplash before Pixabay)
    if (a.subPriority !== b.subPriority) {
      return a.subPriority - b.subPriority;
    }
    // Deterministic score tie-breaker
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    // Final deterministic lexicographical tie-breaker
    return a.assetKey.localeCompare(b.assetKey);
  });
}

export function selectTopVisualCandidate<T extends VisualRankerCandidate>(
  candidates: T[],
  context: VisualRankerContext = {}
): RankedVisualCandidate<T> | null {
  const ranked = rankVisualCandidatesDeterministic(candidates, context);
  if (ranked.length === 0) return null;
  const top = ranked[0];
  if (context.usedAssetKeys && !top.isDuplicate) {
    context.usedAssetKeys.add(top.assetKey);
  }
  return top;
}

const BLOCKED_COMMERCIAL_AUTO_DOMAINS = [
  "parliamentlive.tv",
  "cgtn.com",
  "webtv.un.org",
  "media.un.org",
];

/**
 * Blocks domains excluded from commercial auto-ingestion (e.g. Parliament Live TV,
 * CGTN, UN Web TV) unless explicitly cleared manually by the editor.
 */
export function isBlockedCommercialAutoDomain(
  url?: string | null,
  options: { manualCleared?: boolean } = {}
): boolean {
  if (options.manualCleared) return false;
  const clean = String(url || "").trim().toLowerCase();
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.replace(/^www\./, "");
    return BLOCKED_COMMERCIAL_AUTO_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`)
    );
  } catch {
    return BLOCKED_COMMERCIAL_AUTO_DOMAINS.some((domain) => clean.includes(domain));
  }
}

/**
 * Generates targeted documentary Wikimedia search queries for institutional,
 * judicial, European Parliament, Russian, and Chinese beats.
 */
export function expandTargetedDocumentaryQueries(params: {
  title?: string;
  caption?: string;
  entities?: string[];
  location?: string;
  periodOrDate?: string;
  category?: string;
}): string[] {
  const combined = normalizeForMatch(
    [params.title, params.caption, params.location, params.category, ...(params.entities || [])]
      .filter(Boolean)
      .join(" ")
  );
  const queries: string[] = [];

  if (/\b(parlement europeen|european parliament|strasbourg|hemicycle|eurodepute)\b/i.test(combined)) {
    queries.push("European Parliament Strasbourg plenary");
  }
  if (/\b(cour de justice|cjue|cedh|echr|cour europeenne|la haye|icj|cpi|icc)\b/i.test(combined)) {
    queries.push("International Court of Justice The Hague");
  }
  if (/\b(kremlin|moscou|russie|duma|poutine)\b/i.test(combined)) {
    queries.push("Moscow Kremlin Red Square");
  }
  if (/\b(pekin|beijing|chine|assemblee populaire|zhongnanhai|xi jinping)\b/i.test(combined)) {
    queries.push("Great Hall of the People Beijing");
  }

  return Array.from(new Set(queries));
}

