import {
  ArticleSourceData,
  BroadcastNewsCategory,
  CameraMovement,
  Config,
  DossierClaimEntry,
  EditorialBeats,
  EditorialFormatId,
  ManuscriptType,
  MediaAssetType,
  Mood,
  NewsSceneSpec,
  ScriptProvenance,
  ScriptQualityCheck,
  SegmentSlotType,
  SegmentType,
  SourceAccessStatus,
  SourceTier,
  Tab,
  TabSourceMetadata,
  TextPlacement,
} from "@/types";
import {
  checkOllamaConnection,
  ExtractedFact,
  extractFactsWithOllama,
  generateSectionWithOllama,
  sanitizeSpokenFrenchSentence,
} from "@/services/ollamaClient";
import { DURATION_PRESETS, EDITORIAL_RULES_PROMPT, isSensitiveTopic } from "./constants";
import { fetchMediaCollectionForSegments, MediaResult } from "@/services/mediaService";
import { validateHookCandidate } from "@/lib/editorialRules";
import {
  buildFactGroundedFallbackScript,
  evaluateScriptQuality,
} from "@/lib/editorialVerifier";
import { routeSemanticSceneForSegment } from "@/lib/mediaFit";
import {
  evaluateScriptGenerationReadiness,
  type ScriptGenerationReadiness,
} from "./editorialGate.ts";

export const PAYWALL_PARTIAL_WARNING =
  "Contenu partiel (source protégée / extrait RSS) — vérification manuelle requise";

export interface ScrapeArticleResult {
  ok: boolean;
  status: number;
  errorCode?: string;
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  paywallReason?: string;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
  extractionMethod?:
    | "readability"
    | "json-ld"
    | "dom-paragraphs"
    | "meta-fallback"
    | "worldnews-extract"
    | "worldnews-api";
  title?: string;
  content?: string;
  image?: string;
  publisher?: string;
  author?: string;
  pubdate?: string;
  url: string;
  message?: string;
}

/**
 * Queries /api/scrape-url without throwing on paywalls (402/403/451) or short scrapes
 * so callers (like editionBuilder.ts) can execute RSS snippet fallbacks.
 */
export async function scrapeArticleViaApi(targetUrl: string): Promise<ScrapeArticleResult> {
  const endpoint = `/api/scrape-url?url=${encodeURIComponent(targetUrl)}`;
  const response = await fetch(endpoint);

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok || (!data?.ok && !data?.success)) {
    const isPaywalled = Boolean(
      data?.isPaywalled ||
        data?.accessStatus === "paywalled" ||
        data?.errorCode === "PAYWALL_BLOCKED" ||
        response.status === 402 ||
        response.status === 403 ||
        response.status === 451
    );
    return {
      ok: false,
      status: data?.status || response.status,
      errorCode: data?.errorCode || (isPaywalled ? "PAYWALL_BLOCKED" : undefined),
      accessStatus: data?.accessStatus || (isPaywalled ? "paywalled" : undefined),
      isPaywalled,
      paywallReason: data?.paywallReason,
      canonicalPublisher: data?.canonicalPublisher,
      sourceTier: data?.sourceTier,
      url: targetUrl,
      title: data?.title,
      publisher: data?.publisher,
      pubdate: data?.pubdate,
      image: data?.image,
      message: data?.message || data?.error || `Code HTTP ${response.status} (${response.statusText})`,
    };
  }

  return {
    ok: true,
    status: response.status,
    extractionMethod: data.extractionMethod,
    accessStatus: data.accessStatus || (data.extractionMethod === "worldnews-extract" ? "api_fulltext" : "readable"),
    isPaywalled: Boolean(data.isPaywalled),
    canonicalPublisher: data.canonicalPublisher,
    sourceTier: data.sourceTier,
    title: data.title,
    content: data.content,
    image: data.image,
    publisher: data.publisher,
    author: data.author,
    pubdate: data.pubdate,
    url: data.url || targetUrl,
  };
}

/**
 * Scrapes a real web article using the Vite backend proxy /api/scrape-url
 */
async function scrapeRealArticle(targetUrl: string): Promise<{
  title: string;
  content: string;
  image?: string;
  publisher?: string;
  author?: string;
  pubdate?: string;
  url: string;
  accessStatus?: SourceAccessStatus;
  isPaywalled?: boolean;
  paywallReason?: string;
  canonicalPublisher?: string;
  sourceTier?: SourceTier;
  extractionMethod?:
    | "readability"
    | "json-ld"
    | "dom-paragraphs"
    | "meta-fallback"
    | "worldnews-extract"
    | "worldnews-api";
}> {
  const res = await scrapeArticleViaApi(targetUrl);
  if (!res.ok) {
    if (res.isPaywalled || res.accessStatus === "paywalled" || res.errorCode === "PAYWALL_BLOCKED") {
      throw new Error(
        `Article réservé aux abonnés (paywalled) — aucun contournement effectué. ${res.paywallReason || res.message || ""}`.trim()
      );
    }
    throw new Error(`Échec de l'extraction de l'article : ${res.message || `Code HTTP ${res.status}`}`);
  }
  if (!res.content || res.content.trim().length < 200) {
    throw new Error(
      res.message ||
        "Le texte extrait contient moins de 200 caractères. Collez manuellement le texte de l'article pour poursuivre."
    );
  }

  return {
    title: res.title || "Actualité Web",
    content: res.content,
    image: res.image,
    publisher: res.publisher,
    author: res.author,
    pubdate: res.pubdate,
    url: res.url,
    accessStatus: res.accessStatus,
    isPaywalled: res.isPaywalled,
    paywallReason: res.paywallReason,
    canonicalPublisher: res.canonicalPublisher,
    sourceTier: res.sourceTier,
    extractionMethod: res.extractionMethod,
  };
}

/**
 * Fetches real RSS items using the Vite backend proxy /api/fetch-rss
 */
async function fetchRealRss(rssUrl: string): Promise<{
  title: string;
  description: string;
  link: string;
  items: Array<{
    title: string;
    link: string;
    pubDate: string;
    content: string;
    contentSnippet: string;
    author?: string;
    image?: string;
  }>;
}> {
  const endpoint = `/api/fetch-rss?url=${encodeURIComponent(rssUrl)}`;
  const response = await fetch(endpoint);

  if (!response.ok) {
    let errorDetail = `Code HTTP ${response.status}`;
    try {
      const errJson = await response.json();
      if (errJson?.error) errorDetail = errJson.error;
    } catch {
      // ignore
    }
    throw new Error(`Échec du chargement du flux RSS : ${errorDetail}`);
  }

  const data = await response.json();
  if (!data.success || !data.items || data.items.length === 0) {
    throw new Error(data.error || "Le flux RSS est valide mais ne contient aucun article récent.");
  }

  return data;
}

export interface GenerateManuscriptOptions {
  durationOption?: "court" | "standard" | "long";
  onProgress?: (message: string) => void;
  editorialFormat?: EditorialFormatId;
  storyNumber?: number;
  broadcastCategory?: BroadcastNewsCategory;
  pacingMode?: "deep-dive" | "flash" | "standard";
  includeColdOpenHook?: boolean;
  teaseStoryTitle?: string;
  includePunchyClosing?: boolean;
  overrideArticle?: {
    title: string;
    content: string;
    publisher?: string;
    author?: string;
    pubdate?: string;
    eventDate?: string;
    url?: string;
    image?: string;
    extractionMethod?: ArticleSourceData["extractionMethod"];
    extractionWarning?: string;
    accessStatus?: SourceAccessStatus;
    isPaywalled?: boolean;
    paywallReason?: string;
    canonicalPublisher?: string;
    sourceTier?: SourceTier;
  };
}

const GEO_LOOKUP: Array<{
  keys: string[];
  placeName: string;
  countryCode: string;
  regionFocus: "france" | "europe" | "world";
  lat: number;
  lon: number;
  zoomStart: number;
}> = [
  { keys: ["paris", "elysee", "élysée", "matignon", "assemblee nationale", "assemblée nationale", "senat", "sénat"], placeName: "Paris", countryCode: "FR", regionFocus: "france", lat: 48.8566, lon: 2.3522, zoomStart: 6 },
  { keys: ["lyon", "rhone", "rhône"], placeName: "Lyon", countryCode: "FR", regionFocus: "france", lat: 45.764, lon: 4.8357, zoomStart: 6 },
  { keys: ["marseille", "bouches-du-rhone"], placeName: "Marseille", countryCode: "FR", regionFocus: "france", lat: 43.2965, lon: 5.3698, zoomStart: 6 },
  { keys: ["toulouse", "occitanie"], placeName: "Toulouse", countryCode: "FR", regionFocus: "france", lat: 43.6047, lon: 1.4442, zoomStart: 6 },
  { keys: ["bordeaux", "nouvelle-aquitaine"], placeName: "Bordeaux", countryCode: "FR", regionFocus: "france", lat: 44.8378, lon: -0.5792, zoomStart: 6 },
  { keys: ["lille", "hauts-de-france"], placeName: "Lille", countryCode: "FR", regionFocus: "france", lat: 50.6292, lon: 3.0573, zoomStart: 6 },
  { keys: ["nantes", "loire-atlantique"], placeName: "Nantes", countryCode: "FR", regionFocus: "france", lat: 47.2184, lon: -1.5536, zoomStart: 6 },
  { keys: ["strasbourg", "alsace"], placeName: "Strasbourg", countryCode: "FR", regionFocus: "europe", lat: 48.5734, lon: 7.7521, zoomStart: 5.5 },
  { keys: ["france", "francais", "français", "francaise", "française", "hexagone"], placeName: "France", countryCode: "FR", regionFocus: "france", lat: 46.6034, lon: 1.8883, zoomStart: 5 },
  { keys: ["bruxelles", "union europeenne", "union européenne", "commission europeenne", "ue"], placeName: "Bruxelles · UE", countryCode: "BE", regionFocus: "europe", lat: 50.8503, lon: 4.3517, zoomStart: 5 },
  { keys: ["allemagne", "berlin", "francfort", "bce"], placeName: "Berlin · Allemagne", countryCode: "DE", regionFocus: "europe", lat: 52.52, lon: 13.405, zoomStart: 4.5 },
  { keys: ["londres", "royaume-uni", "angleterre", "britannique"], placeName: "Londres · Royaume-Uni", countryCode: "GB", regionFocus: "europe", lat: 51.5072, lon: -0.1276, zoomStart: 4.5 },
  { keys: ["madrid", "espagne", "espagnol"], placeName: "Madrid · Espagne", countryCode: "ES", regionFocus: "europe", lat: 40.4168, lon: -3.7038, zoomStart: 4.5 },
  { keys: ["rome", "italie", "italien"], placeName: "Rome · Italie", countryCode: "IT", regionFocus: "europe", lat: 41.9028, lon: 12.4964, zoomStart: 4.5 },
  { keys: ["ukraine", "kyiv", "kiev", "ukrainien"], placeName: "Kyiv · Ukraine", countryCode: "UA", regionFocus: "europe", lat: 50.4501, lon: 30.5234, zoomStart: 4.2 },
  { keys: ["russie", "moscou", "kremlin", "russe"], placeName: "Moscou · Russie", countryCode: "RU", regionFocus: "europe", lat: 55.7558, lon: 37.6173, zoomStart: 4 },
  { keys: ["etats-unis", "états-unis", "washington", "new york", "americain", "américain", "trump", "fed"], placeName: "Washington · États-Unis", countryCode: "US", regionFocus: "world", lat: 38.9072, lon: -77.0369, zoomStart: 3.5 },
  { keys: ["chine", "pekin", "pékin", "beijing", "chinois"], placeName: "Pékin · Chine", countryCode: "CN", regionFocus: "world", lat: 39.9042, lon: 116.4074, zoomStart: 3.5 },
  { keys: ["israel", "israël", "gaza", "jerusalem", "jérusalem", "proche-orient"], placeName: "Proche-Orient", countryCode: "IL", regionFocus: "world", lat: 31.7683, lon: 35.2137, zoomStart: 5 },
  { keys: ["liban", "beyrouth"], placeName: "Beyrouth · Liban", countryCode: "LB", regionFocus: "world", lat: 33.8938, lon: 35.5018, zoomStart: 5 },
  { keys: ["iran", "teheran", "téhéran"], placeName: "Téhéran · Iran", countryCode: "IR", regionFocus: "world", lat: 35.6892, lon: 51.389, zoomStart: 4.5 },
  { keys: ["japon", "tokyo"], placeName: "Tokyo · Japon", countryCode: "JP", regionFocus: "world", lat: 35.6762, lon: 139.6503, zoomStart: 4 },
  { keys: ["europe", "europeen", "européen"], placeName: "Europe", countryCode: "EU", regionFocus: "europe", lat: 48.85, lon: 9.0, zoomStart: 4 },
];

function resolveGeoFromText(text: string, category?: BroadcastNewsCategory) {
  const normalized = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  for (const entry of GEO_LOOKUP) {
    if (entry.keys.some((k) => {
      const cleanK = k.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      return new RegExp(`(^|[^a-z0-9])${cleanK}([^a-z0-9]|$)`, "i").test(normalized);
    })) {
      return entry;
    }
  }

  if (category === "Europe") {
    return GEO_LOOKUP.find((g) => g.placeName.includes("Bruxelles")) || null;
  }
  return null;
}

function extractBigNumberFromText(text: string, facts: ExtractedFact[]): {
  formattedValue: string;
  unit?: string;
} | null {
  const corpus = [text, ...facts.map((f) => `${f.number || ""} ${f.fact}`)].join(" ");
  const match = corpus.match(
    /\b(\d+(?:[.,]\d+)?)\s*(%|pour cent|€|euros?|Md€|M€|milliards?|millions?|ans?|jours?|heures?)\b/i
  );
  if (!match) return null;
  const rawNum = match[1];
  const rawUnit = match[2];
  return {
    formattedValue: `${rawNum} ${rawUnit === "pour cent" ? "%" : rawUnit}`.trim(),
    unit: rawUnit === "pour cent" ? "%" : rawUnit,
  };
}

function extractVerifiedChartSpec(
  facts: ExtractedFact[],
  headline: string,
  pourquoiText: string
): NewsSceneSpec | null {
  const candidates: Array<{ label: string; value: number; formattedValue: string; unit?: string }> = [];

  for (const fact of facts) {
    const src = `${fact.number || ""} ${fact.fact}`;
    const m = src.match(/\b(\d+(?:[.,]\d+)?)\s*(%|€|Md€|M€|milliards?|millions?|pts|points)\b/i);
    if (!m) continue;
    const val = Number(m[1].replace(",", "."));
    if (!Number.isFinite(val) || val <= 0) continue;

    const unit = m[2];
    const cleanLabel = (fact.who || fact.where || fact.when || fact.fact)
      .split(/\s+/)
      .slice(0, 3)
      .join(" ")
      .replace(/[.,;:]+$/, "");

    if (!candidates.some((c) => c.value === val && c.label === cleanLabel)) {
      candidates.push({
        label: cleanLabel || `Fait ${candidates.length + 1}`,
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
    title: headline.slice(0, 64),
    subtitle: pourquoiText,
    unit: topData[0]?.unit || "",
    data: topData.map((d, idx) => ({
      label: d.label,
      value: d.value,
      formattedValue: d.formattedValue,
      highlight: idx === 0,
    })),
  };
}

function formatFrenchSourceDate(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toLocaleDateString("fr-FR", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }
  return trimmed;
}

function formatCategoryBadge(category?: BroadcastNewsCategory): string {
  switch (category) {
    case "France":
      return "FRANCE";
    case "Europe":
      return "EUROPE";
    case "International":
      return "INTERNATIONAL";
    case "Économie":
      return "ÉCONOMIE";
    case "À ne pas manquer":
      return "À NE PAS MANQUER";
    default:
      return "ACTU";
  }
}

function makeSlotLabel(storyNumber: number | undefined, category: BroadcastNewsCategory | undefined, slotName: string): string {
  const numStr = typeof storyNumber === "number" ? String(storyNumber).padStart(2, "0") : "01";
  return `${numStr} • ${formatCategoryBadge(category)} • ${slotName}`;
}

function estimateSpokenDuration(text: string, minSec: number, maxSec: number): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  // ~2.35 spoken words/sec for clear French Edge-TTS cadence + brief beat pause
  const estimated = words / 2.35 + 0.55;
  return Math.round(Math.max(minSec, Math.min(maxSec, estimated)) * 10) / 10;
}

function pickHighlightWords(sentence: string): string[] {
  const tokens = sentence
    .split(/\s+/)
    .map((t) => t.replace(/[.,!?;:«»"()]/g, ""))
    .filter((t) => t.length >= 4 || /^\d+/.test(t));
  const numeric = tokens.filter((t) => /\d/.test(t));
  const longest = [...tokens].sort((a, b) => b.length - a.length);
  return Array.from(new Set([...numeric, ...longest])).slice(0, 3);
}

interface SynthesizedTikTokBeats {
  hook: string;
  hookVariants: string[];
  beats: EditorialBeats;
  flashLines: [string, string];
  closing: string;
}

function normalizeHookKey(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

export function buildDeterministicHookVariants(params: {
  primaryHook: string;
  title: string;
  facts: ExtractedFact[];
  beats?: Partial<EditorialBeats>;
  teaseStoryTitle?: string;
}): string[] {
  const { primaryHook, title, facts, beats, teaseStoryTitle } = params;
  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (raw?: string) => {
    if (!raw) return;
    const cleaned = sanitizeSpokenFrenchSentence(raw, 15);
    if (!cleaned) return;
    const key = normalizeHookKey(cleaned);
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push(cleaned);
  };

  pushUnique(primaryHook);

  const numberFact = facts.find((f) => f.number) || facts[0];
  if (numberFact?.number) {
    const cleanTopic = title
      .replace(/[:\-–|].*$/, "")
      .split(/\s+/)
      .slice(0, 6)
      .join(" ");
    pushUnique(`${numberFact.number} : ${cleanTopic || numberFact.fact}`);
  }

  for (const fact of facts) {
    pushUnique(fact.fact);
    if (candidates.length >= 4) break;
  }

  if (beats?.pourLaFrance) {
    pushUnique(`En France : ${beats.pourLaFrance}`);
  }
  if (beats?.pourquoi) {
    pushUnique(`Pourquoi maintenant ? ${beats.pourquoi}`);
  }

  if (teaseStoryTitle) {
    const shortTopic = teaseStoryTitle
      .replace(/[:\-–|].*$/, "")
      .split(/\s+/)
      .slice(0, 5)
      .join(" ");
    if (shortTopic) {
      const base = (facts[0]?.fact || title).replace(/[.?!]+$/, "");
      pushUnique(`${base.split(/\s+/).slice(0, 7).join(" ")} — et à suivre : ${shortTopic}.`);
    }
  }

  const shortTitle = title.replace(/[:\-–|].*$/, "").trim();
  if (shortTitle) {
    pushUnique(`${shortTitle} : ce qui change dès aujourd'hui.`);
    pushUnique(`Ce que révèle l'actualité sur ${shortTitle}.`);
  }

  return candidates.slice(0, 3);
}

async function synthesizeTikTokStoryBeats(params: {
  title: string;
  facts: ExtractedFact[];
  sourceArticle?: ArticleSourceData;
  isSensitive: boolean;
  broadcastCategory?: BroadcastNewsCategory;
  teaseStoryTitle?: string;
}): Promise<SynthesizedTikTokBeats> {
  const { title, facts, sourceArticle, isSensitive, broadcastCategory, teaseStoryTitle } = params;

  const factsSummary = facts
    .map(
      (f, idx) =>
        `${idx + 1}. ${f.fact}${f.number ? ` [Chiffre: ${f.number}]` : ""}${f.where ? ` [Lieu: ${f.where}]` : ""}${f.when ? ` [Date: ${f.when}]` : ""}`
    )
    .join("\n");

  const teaseHint = teaseStoryTitle
    ? `Tu peux optionnellement évoquer en boucle ouverte ce sujet final : "${teaseStoryTitle}".`
    : "";

  const prompt = `Tu es rédacteur en chef d'un JT TikTok quotidien français ("LE JOUR EN CLAIR").
Rédige des phrases ORALES en français actif, direct et percutant.
RÈGLES STRICTES :
- N'invente AUCUN fait, chiffre, date ou conséquence absent des faits ci-dessous.
- Zéro formule de bienvenue ou d'intro robotique ("Voici les 5 informations à retenir aujourd'hui", "Bonjour").
- Zéro transition creuse ("en effet", "par ailleurs", "il est à noter que").
- 1 idée = 1 phrase courte (8 à 14 mots maximum par phrase).
- Accroche ("hook") : 0-3s, maximum 15 mots, basée sur le chiffre le plus marquant, la tension ou la conséquence directe en France. ${teaseHint}
- Propose aussi "hookVariants" : exactement 3 variantes distinctes d'accroche 0-3s (<= 15 mots chacune : angle chiffre/fait, angle impact direct, angle enjeu/tension).
- Sujet sensible (${isSensitive ? "OUI — ton sobre, aucune question d'engagement" : "NON"}).

Catégorie : ${broadcastCategory || "Actualité"}
Titre : ${title}
Faits vérifiés :
${factsSummary}

Réponds UNIQUEMENT en JSON strict :
{
  "hook": "...",
  "hookVariants": ["...", "...", "..."],
  "quoi": "...",
  "pourquoi": "...",
  "pourLaFrance": "...",
  "flash1": "...",
  "flash2": "...",
  "closing": "..."
}`;

  try {
    const status = await checkOllamaConnection(2000);
    if (status.reachable) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 90000);
      const res = await fetch("/api/ollama/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          model: "jpacifico/chocolatine-2.1:q4_k_m",
          prompt,
          stream: false,
          format: "json",
          options: { temperature: 0.2, num_predict: 640 },
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        let raw = typeof data === "string" ? data : data?.response || data?.message?.content || "";
        raw = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
        const match = raw.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]) as {
            hook?: string;
            hookVariants?: unknown;
            quoi?: string;
            pourquoi?: string;
            pourLaFrance?: string;
            flash1?: string;
            flash2?: string;
            closing?: string;
          };
          const hook = sanitizeSpokenFrenchSentence(parsed.hook || "", 15);
          const quoi = sanitizeSpokenFrenchSentence(parsed.quoi || "", 14);
          const pourquoi = sanitizeSpokenFrenchSentence(parsed.pourquoi || "", 14);
          const pourLaFrance = sanitizeSpokenFrenchSentence(parsed.pourLaFrance || "", 14);
          const flash1 = sanitizeSpokenFrenchSentence(parsed.flash1 || quoi, 14);
          const flash2 = sanitizeSpokenFrenchSentence(parsed.flash2 || pourLaFrance, 14);
          const closing = sanitizeSpokenFrenchSentence(parsed.closing || "", 14);

          if (hook && quoi && pourquoi && pourLaFrance) {
            const finalClosing =
              closing ||
              (isSensitive
                ? "Les autorités poursuivent le suivi de cette situation."
                : "Quel point vous semble le plus décisif aujourd'hui ?");
            const candidateSegments: SegmentType[] = [
              hook,
              quoi,
              pourquoi,
              pourLaFrance,
              finalClosing,
            ].map((txt, idx) => ({
              id: `cand-${idx}`,
              type: "segment",
              mood: "neutral",
              style: "bottom",
              cameraMovement: "zoom-in",
              text: txt,
              texts: [{ type: "text", line_id: idx + 1, text: txt }],
            }));
            const qualityCheck = evaluateScriptQuality(
              candidateSegments,
              sourceArticle,
              facts,
              { isSensitive }
            );
            const isLowQuality =
              qualityCheck.unsupportedClaims > 0 ||
              qualityCheck.hookStrength < 45 ||
              qualityCheck.factualDensity < 35;

            if (!isLowQuality) {
              const rawVariants = Array.isArray(parsed.hookVariants)
                ? parsed.hookVariants.filter((v): v is string => typeof v === "string")
                : [];
              const fallbackVariants = buildDeterministicHookVariants({
                primaryHook: hook,
                title,
                facts,
                beats: { quoi, pourquoi, pourLaFrance },
                teaseStoryTitle,
              });
              const mergedVariants: string[] = [];
              const seenKeys = new Set<string>();
              for (const candidate of [hook, ...rawVariants, ...fallbackVariants]) {
                const cleanVar = sanitizeSpokenFrenchSentence(candidate, 15);
                const k = normalizeHookKey(cleanVar);
                if (cleanVar && k && !seenKeys.has(k)) {
                  seenKeys.add(k);
                  mergedVariants.push(cleanVar);
                }
                if (mergedVariants.length >= 3) break;
              }
              return {
                hook,
                hookVariants: mergedVariants,
                beats: { quoi, pourquoi, pourLaFrance },
                flashLines: [flash1 || quoi, flash2 || pourLaFrance],
                closing: finalClosing,
              };
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn("[TikTok Scriptwriter] Repli déterministe :", err);
  }

  // Deterministic high-retention offline fallback grounded strictly in extracted facts (P1-B)
  const grounded = buildFactGroundedFallbackScript({
    title,
    facts,
    sourceArticle,
    isSensitive,
    teaseStoryTitle,
  });

  const fallbackBeats: EditorialBeats = {
    quoi: grounded.quoi,
    pourquoi: grounded.pourquoi,
    pourLaFrance: grounded.pourLaFrance,
  };

  return {
    hook: grounded.hook,
    hookVariants: buildDeterministicHookVariants({
      primaryHook: grounded.hook,
      title,
      facts,
      beats: fallbackBeats,
      teaseStoryTitle,
    }),
    beats: fallbackBeats,
    flashLines: grounded.flashLines,
    closing: grounded.closing,
  };
}

function buildMainMediaFromOpenverse(
  openverseItem: MediaResult | null | undefined,
  index: number,
  fallbackTitle: string
): MediaAssetType {
  if (openverseItem?.url) {
    return {
      type: "image",
      url: openverseItem.url,
      byline: openverseItem.attribution,
      author: openverseItem.author,
      license: openverseItem.license,
      licenseUrl: openverseItem.licenseUrl,
      licenseValidated: false,
      source: openverseItem.source || "Openverse",
      provider: openverseItem.provider || "openverse",
      ...(openverseItem.mediaId ? { mediaId: openverseItem.mediaId } : {}),
      ...(openverseItem.sourceUrl ? { sourceUrl: openverseItem.sourceUrl } : {}),
      ...(typeof openverseItem.editorialUseAllowed === "boolean"
        ? { editorialUseAllowed: openverseItem.editorialUseAllowed }
        : { editorialUseAllowed: true }),
      ...(typeof openverseItem.fitScore === "number"
        ? { fitScore: openverseItem.fitScore }
        : {}),
      description: openverseItem.description || openverseItem.title || fallbackTitle,
      imageAsset: {
        id: `img-openverse-${index}-${Date.now()}`,
        size: { width: openverseItem.width || 1200, height: openverseItem.height || 800 },
      },
      hotspot: {
        x: 200,
        y: 100,
        width: 800,
        height: 600,
        x_norm: 0.16,
        y_norm: 0.12,
        width_norm: 0.66,
        height_norm: 0.75,
      },
    };
  }

  return {
    type: "image",
    url: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='1080' height='1920'><rect width='100%' height='100%' fill='%230f172a'/></svg>",
    byline: "Rédaction AI News Studio",
    description: fallbackTitle,
    imageAsset: {
      id: `img-fallback-${index}`,
      size: { width: 1080, height: 1920 },
    },
  };
}

export async function generateManuscriptFromInput(
  fetcherId: string,
  inputs: Record<string, string>,
  config: Config,
  options: GenerateManuscriptOptions = {}
): Promise<{
  projectId: string;
  manuscript: ManuscriptType;
  sourceArticle?: ArticleSourceData;
  facts?: ExtractedFact[];
  sourceMetadata?: TabSourceMetadata;
  editorialBeats?: EditorialBeats;
  broadcastCategory?: BroadcastNewsCategory;
}> {
  let title = "";
  let byline = "Rédaction AI News Studio";
  let content = "";
  let publisher: string | undefined = undefined;
  let author: string | undefined = undefined;
  let sourceUrl: string | undefined = undefined;
  let pubdate = new Date().toISOString();
  let eventDate: string | undefined = undefined;
  let articleImage: string | undefined = undefined;
  let extractionMethod: ArticleSourceData["extractionMethod"] = undefined;
  let extractionWarning: string | undefined = undefined;
  let accessStatus: SourceAccessStatus | undefined = undefined;
  let isPaywalled: boolean | undefined = undefined;
  let paywallReason: string | undefined = undefined;
  let canonicalPublisher: string | undefined = undefined;
  let sourceTier: SourceTier | undefined = undefined;
  const randomSuffix = Math.floor(1000 + Math.random() * 9000);
  let projectId = `proj-${fetcherId}-${randomSuffix}`;

  // STEP 1 — STRICT REAL DATA ACQUISITION (NO MOCK DATA)
  if (options.overrideArticle) {
    const ov = options.overrideArticle;
    title = ov.title || "Actualité Web";
    content = ov.content;
    publisher = ov.publisher;
    author = ov.author;
    pubdate = ov.pubdate || pubdate;
    eventDate = ov.eventDate;
    sourceUrl = ov.url || inputs.url;
    articleImage = ov.image;
    extractionMethod = ov.extractionMethod;
    extractionWarning = ov.extractionWarning;
    accessStatus = ov.accessStatus;
    isPaywalled = ov.isPaywalled;
    paywallReason = ov.paywallReason;
    canonicalPublisher = ov.canonicalPublisher;
    sourceTier = ov.sourceTier;
    byline = author ? `${author} / ${publisher || "Rédaction"}` : `Rédaction / ${publisher || "Presse"}`;
    if (sourceUrl) {
      try {
        const pathnameParts = new URL(sourceUrl).pathname.split("/").filter(Boolean);
        const slug = pathnameParts[pathnameParts.length - 1] || "article";
        projectId = `web-${slug.slice(0, 30).replace(/[^a-zA-Z0-9-]/g, "") || randomSuffix}`;
      } catch {
        // keep default projectId
      }
    }
  } else if (fetcherId === "web") {
    const rawUrl = inputs.url?.trim();
    if (!rawUrl) {
      throw new Error("L'URL de l'article est obligatoire pour l'importation web.");
    }
    try {
      const parsedUrl = new URL(rawUrl);
      if (!parsedUrl.protocol.startsWith("http")) {
        throw new Error("Protocole web non supporté. L'adresse doit débuter par http:// ou https://.");
      }
    } catch (e: any) {
      throw new Error(`Format d'URL web invalide : ${e.message || rawUrl}`);
    }

    const scraped = await scrapeRealArticle(rawUrl);
    title = scraped.title || "Actualité Web";
    content = scraped.content;
    articleImage = scraped.image;
    publisher = scraped.publisher || new URL(rawUrl).hostname.replace(/^www\./, "");
    author = scraped.author;
    pubdate = scraped.pubdate || pubdate;
    sourceUrl = scraped.url || rawUrl;
    extractionMethod = scraped.extractionMethod;
    accessStatus = scraped.accessStatus;
    isPaywalled = scraped.isPaywalled;
    paywallReason = scraped.paywallReason;
    canonicalPublisher = scraped.canonicalPublisher;
    sourceTier = scraped.sourceTier;
    byline = author ? `${author} / ${publisher}` : `Rédaction Web / ${publisher}`;

    const pathnameParts = new URL(rawUrl).pathname.split("/").filter(Boolean);
    const slug = pathnameParts[pathnameParts.length - 1] || "article";
    projectId = `web-${slug.slice(0, 30).replace(/[^a-zA-Z0-9-]/g, "") || randomSuffix}`;
  } else if (fetcherId === "rss") {
    const rssUrl = inputs.rss_url?.trim();
    if (!rssUrl) {
      throw new Error("L'adresse URL du flux RSS est requise.");
    }
    try {
      const parsed = new URL(rssUrl);
      if (!parsed.protocol.startsWith("http")) {
        throw new Error("L'adresse du flux RSS doit commencer par http:// ou https://.");
      }
    } catch {
      throw new Error("Format d'URL du flux RSS invalide.");
    }

    const rssData = await fetchRealRss(rssUrl);
    const topItem = rssData.items[0];

    title = topItem.title || "Actualité du flux RSS";
    sourceUrl = topItem.link || rssUrl;
    pubdate = topItem.pubDate || pubdate;
    author = topItem.author;
    publisher = rssData.title || new URL(rssUrl).hostname.replace(/^www\./, "");
    articleImage = topItem.image;

    let itemContent = topItem.content || topItem.contentSnippet || "";
    extractionMethod = "rss-fallback";

    if (topItem.link && itemContent.length < 200) {
      try {
        const fullArticle = await scrapeRealArticle(topItem.link);
        if (fullArticle.content && fullArticle.content.length > itemContent.length) {
          itemContent = fullArticle.content;
          if (fullArticle.image && !articleImage) articleImage = fullArticle.image;
          if (fullArticle.author && !author) author = fullArticle.author;
          if (fullArticle.title) title = fullArticle.title;
          extractionMethod = fullArticle.extractionMethod;
        }
      } catch {
        extractionWarning = PAYWALL_PARTIAL_WARNING;
      }
    }

    if (!itemContent || itemContent.trim().length < 40) {
      throw new Error(
        `Le flux RSS a renvoyé l'article "${title}", mais son contenu textuel est vide ou insuffisant pour générer un sujet.`
      );
    }

    content = itemContent;
    byline = author ? `${author} / ${publisher}` : `Flux RSS / ${publisher}`;
    projectId = `rss-${publisher.slice(0, 20).replace(/[^a-zA-Z0-9-]/g, "")}-${randomSuffix}`;
  } else if (fetcherId === "reuters") {
    const ref = inputs.story_id?.trim();
    if (!ref) {
      throw new Error("L'URL, mot-clé ou identifiant de dépêche Reuters est requis.");
    }

    if (ref.startsWith("http://") || ref.startsWith("https://")) {
      const scraped = await scrapeRealArticle(ref);
      title = scraped.title || `Dépêche Reuters : ${ref}`;
      content = scraped.content;
      articleImage = scraped.image;
      publisher = "Reuters News Agency";
      author = scraped.author || "Bureau Reuters";
      sourceUrl = ref;
      pubdate = scraped.pubdate || pubdate;
      extractionMethod = scraped.extractionMethod;
      byline = author ? `${author} / Reuters` : "Fil d'Agence Reuters";
      projectId = `reuters-${(inputs.project_id || randomSuffix).toString().replace(/[^a-zA-Z0-9-]/g, "")}`;
    } else {
      const searchRssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(ref + " site:reuters.com")}&hl=fr&gl=FR&ceid=FR:fr`;
      let rssResult;
      try {
        rssResult = await fetchRealRss(searchRssUrl);
      } catch {
        const fallbackRss = `https://news.google.com/rss/search?q=${encodeURIComponent("Reuters " + ref)}&hl=en-US&gl=US&ceid=US:en`;
        rssResult = await fetchRealRss(fallbackRss);
      }

      if (!rssResult.items || rssResult.items.length === 0) {
        throw new Error(`Aucune dépêche réelle Reuters trouvée pour la recherche : "${ref}".`);
      }

      const topItem = rssResult.items[0];
      title = topItem.title;
      sourceUrl = topItem.link;
      pubdate = topItem.pubDate || pubdate;
      publisher = "Reuters News Agency";
      author = topItem.author || "Correspondants Reuters";
      byline = "Fil d'Agence Reuters";
      articleImage = topItem.image;

      let extracted = topItem.content || topItem.contentSnippet || "";
      extractionMethod = "rss-fallback";
      if (topItem.link) {
        try {
          const scraped = await scrapeRealArticle(topItem.link);
          if (scraped.content && scraped.content.length > extracted.length) {
            extracted = scraped.content;
            if (scraped.image) articleImage = scraped.image;
            if (scraped.title) title = scraped.title;
            extractionMethod = scraped.extractionMethod;
          }
        } catch {
          extractionWarning = PAYWALL_PARTIAL_WARNING;
        }
      }

      if (!extracted || extracted.length < 40) {
        throw new Error(
          `La dépêche Reuters trouvée ("${title}") ne contient aucun texte suffisant pour générer un script d'actualité.`
        );
      }

      content = extracted;
      projectId = `reuters-${ref.replace(/[^a-zA-Z0-9-]/g, "") || randomSuffix}`;
    }
  } else if (fetcherId === "ap") {
    const rawRef = inputs.article_url?.trim();
    if (!rawRef) {
      throw new Error("L'URL ou l'identifiant de la dépêche AP est requise.");
    }

    const targetUrl = rawRef.startsWith("http") ? rawRef : `https://apnews.com/article/${rawRef}`;
    const scraped = await scrapeRealArticle(targetUrl);

    title = scraped.title || "Associated Press : Dépêche d'actualité";
    content = scraped.content;
    articleImage = scraped.image;
    publisher = "Associated Press (AP)";
    author = scraped.author || "Bureau AP";
    sourceUrl = targetUrl;
    pubdate = scraped.pubdate || pubdate;
    extractionMethod = scraped.extractionMethod;
    byline = author ? `${author} / AP` : "Correspondants Bureau AP";
    projectId = `ap-${(inputs.project_id || "alerte").replace(/[^a-zA-Z0-9-]/g, "")}-${randomSuffix}`;
  } else if (fetcherId === "manual") {
    const manualTitle = inputs.title?.trim();
    const manualBody = inputs.body?.trim();
    if (!manualTitle || manualTitle.length < 3) {
      throw new Error("Le titre de l'article est requis et doit être explicite.");
    }
    if (!manualBody || manualBody.length < 20) {
      throw new Error(
        "Le corps de l'article est trop court (minimum 20 caractères). Veuillez insérer un texte d'actualité complet."
      );
    }
    title = manualTitle;
    content = manualBody;
    byline = "Rédaction AI News Studio";
    publisher = "Saisie directe rédaction";
    extractionMethod = "manual";
    projectId = `sujet-${Date.now().toString(36)}`;
  } else {
    throw new Error(`Source d'importation inconnue ou non prise en charge : ${fetcherId}`);
  }

  if (!content || content.trim().length < 30) {
    throw new Error(
      "Impossible de poursuivre : le contenu textuel extrait de la source est vide. Aucune donnée fictive autorisée."
    );
  }

  const sourceArticle: ArticleSourceData = {
    title,
    publisher,
    author,
    pubdate,
    eventDate,
    url: sourceUrl,
    ...(articleImage ? { image: articleImage, imageLicenseValidated: false as const } : {}),
    content,
    importedAt: new Date().toISOString(),
    fetcherId,
    extractionMethod,
    extractionWarning,
    ...(accessStatus ? { accessStatus } : {}),
    ...(typeof isPaywalled === "boolean" ? { isPaywalled } : {}),
    ...(paywallReason ? { paywallReason } : {}),
    ...(canonicalPublisher ? { canonicalPublisher } : {}),
    ...(sourceTier ? { sourceTier } : {}),
  };

  const durationOption = options.durationOption || "standard";
  const duration = DURATION_PRESETS[durationOption];
  const isSensitive = isSensitiveTopic(`${title} ${content}`);
  const isPartialSource = Boolean(
    extractionWarning || extractionMethod === "rss-fallback" || content.trim().length < 220
  );

  options.onProgress?.("Extraction des faits");
  const facts = await extractFactsWithOllama(content, undefined, {
    allowPartialFallback: isPartialSource,
  });

  const formattedSourceDate = formatFrenchSourceDate(eventDate || pubdate);
  const broadcastCategory = options.broadcastCategory;
  const storyNumber = options.storyNumber;

  // ============================================================================
  // LE JOUR EN CLAIR — High-Retention TikTok Script & Multi-Segment Pacing
  // ============================================================================
  if (options.editorialFormat === "LE_JOUR_EN_CLAIR") {
    options.onProgress?.("Rédaction TikTok (« LE JOUR EN CLAIR »)");
    const synthesized = await synthesizeTikTokStoryBeats({
      title,
      facts,
      sourceArticle,
      isSensitive,
      broadcastCategory,
      teaseStoryTitle: options.includeColdOpenHook ? options.teaseStoryTitle : undefined,
    });

    const pacingMode =
      options.pacingMode ||
      (typeof storyNumber === "number" && storyNumber <= 2 ? "deep-dive" : "flash");

    interface PlannedSlot {
      slotType: SegmentSlotType;
      slotLabel: string;
      text: string;
      mood: Mood;
      cameraMovement: CameraMovement;
      style: TextPlacement;
      minSec: number;
      maxSec: number;
      preferArchivalMedia: boolean;
      sceneFactory: (hasArchivalPhoto: boolean) => NewsSceneSpec | undefined;
    }

    const plannedSlots: PlannedSlot[] = [];

    if (options.includeColdOpenHook) {
      plannedSlots.push({
        slotType: "HOOK",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "ACCROCHE 0-3s"),
        text: synthesized.hook,
        mood: "dramatic",
        cameraMovement: "zoom-in",
        style: "bottom",
        minSec: 2.5,
        maxSec: 3.3,
        preferArchivalMedia: false,
        sceneFactory: () => ({
          type: "kinetic-type",
          provenance: "ORIGINAL_GRAPHIC",
          kicker: broadcastCategory ? `LE JOUR EN CLAIR · ${broadcastCategory.toUpperCase()}` : "LE JOUR EN CLAIR",
          headline: synthesized.hook,
          highlightWords: pickHighlightWords(synthesized.hook),
          alignment: "center",
        }),
      });
    }

    if (pacingMode === "deep-dive") {
      // 1. QUOI ? (4-5s) -> ARCHIVAL photo or kinetic-type fallback
      plannedSlots.push({
        slotType: "QUOI",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "QUOI"),
        text: synthesized.beats.quoi,
        mood: "neutral",
        cameraMovement: "zoom-in",
        style: "bottom",
        minSec: 4.0,
        maxSec: 5.2,
        preferArchivalMedia: true,
        sceneFactory: (hasArchival) =>
          hasArchival
            ? undefined
            : routeSemanticSceneForSegment({
                caption: synthesized.beats.quoi,
                facts,
                category: broadcastCategory,
                slotType: "QUOI",
                hasFittedExternalMedia: false,
                title,
              }) || {
                type: "kinetic-type",
                provenance: "ORIGINAL_GRAPHIC",
                kicker: "QUOI ?",
                headline: synthesized.beats.quoi,
                highlightWords: pickHighlightWords(synthesized.beats.quoi),
                alignment: "left",
              },
      });

      // 2. POURQUOI ? (6-8s) -> offline-map (geo) | d3-chart (>=2 numbers) | whiteboard
      const geoTarget = resolveGeoFromText(
        `${title} ${synthesized.beats.pourquoi} ${facts.map((f) => `${f.where || ""} ${f.fact}`).join(" ")}`,
        broadcastCategory
      );
      const chartSpec = extractChartDataFromSpecs(
        facts,
        title,
        synthesized.beats.pourquoi
      );

      plannedSlots.push({
        slotType: "POURQUOI",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "POURQUOI"),
        text: synthesized.beats.pourquoi,
        mood: "dramatic",
        cameraMovement: "pan-right",
        style: "bottom",
        minSec: 6.0,
        maxSec: 7.8,
        preferArchivalMedia: false,
        sceneFactory: () => {
          if (geoTarget) {
            return {
              type: "offline-map",
              provenance: "PUBLIC_DATA",
              location: {
                lat: geoTarget.lat,
                lon: geoTarget.lon,
                zoomStart: geoTarget.zoomStart,
                zoomEnd: geoTarget.zoomStart + 1.2,
              },
              placeName: geoTarget.placeName,
              countryCode: geoTarget.countryCode,
              regionFocus: geoTarget.regionFocus,
              title: "POURQUOI ?",
              subtitle: synthesized.beats.pourquoi,
            };
          }
          if (chartSpec) {
            return chartSpec;
          }
          return {
            type: "whiteboard",
            provenance: "ORIGINAL_GRAPHIC",
            headline: "Comprendre les causes",
            paperStyle: "grid",
            elements: [
              {
                kind: "box",
                label: `FAIT : ${synthesized.beats.quoi.slice(0, 56)}`,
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
                label: `CAUSE : ${synthesized.beats.pourquoi.slice(0, 62)}`,
                xNorm: 0.08,
                yNorm: 0.53,
                wNorm: 0.84,
                hNorm: 0.18,
              },
            ],
          };
        },
      });

      // 3. ET POUR LA FRANCE ? (5-7s) -> big-number or kinetic-type
      const pourLaFranceText = synthesized.beats.pourLaFrance || synthesized.beats.quoi;
      const franceNum = extractBigNumberFromText(pourLaFranceText, facts);
      plannedSlots.push({
        slotType: "FRANCE",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "ET POUR LA FRANCE ?"),
        text: pourLaFranceText,
        mood: "hopeful",
        cameraMovement: "zoom-out",
        style: "bottom",
        minSec: 5.0,
        maxSec: 6.8,
        preferArchivalMedia: false,
        sceneFactory: () =>
          franceNum
            ? {
                type: "big-number",
                provenance: "ORIGINAL_GRAPHIC",
                formattedValue: franceNum.formattedValue,
                unit: franceNum.unit,
                badgeLabel: "🇫🇷 ET POUR LA FRANCE ?",
                contextText: pourLaFranceText,
              }
            : {
                type: "kinetic-type",
                provenance: "ORIGINAL_GRAPHIC",
                kicker: "ET POUR LA FRANCE ?",
                headline: pourLaFranceText,
                highlightWords: pickHighlightWords(pourLaFranceText),
                alignment: "center",
              },
      });
    } else {
      // Rapid-Fire Flash (Stories 3, 4 & 5 — 1 Segment, ~8-10s)
      const flashText = `${synthesized.flashLines[0]} ${synthesized.flashLines[1]}`.trim();
      const flashNum = extractBigNumberFromText(flashText, facts);
      const flashGeo = resolveGeoFromText(`${title} ${flashText}`, broadcastCategory);

      plannedSlots.push({
        slotType: "FLASH",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "FLASH"),
        text: flashText,
        mood: isSensitive ? "neutral" : "upbeat",
        cameraMovement: "zoom-in",
        style: "bottom",
        minSec: 8.0,
        maxSec: 9.8,
        preferArchivalMedia: true,
        sceneFactory: (hasArchival) => {
          if (hasArchival) return undefined;
          const semanticFlash = routeSemanticSceneForSegment({
            caption: flashText,
            facts,
            category: broadcastCategory,
            slotType: "FLASH",
            hasFittedExternalMedia: false,
            title,
          });
          if (semanticFlash && semanticFlash.type !== "kinetic-type") {
            return semanticFlash;
          }
          if (flashNum) {
            return {
              type: "big-number",
              provenance: "ORIGINAL_GRAPHIC",
              formattedValue: flashNum.formattedValue,
              unit: flashNum.unit,
              badgeLabel: `FLASH · ${formatCategoryBadge(broadcastCategory)}`,
              contextText: synthesized.flashLines[0],
            };
          }
          if (flashGeo) {
            return {
              type: "offline-map",
              provenance: "PUBLIC_DATA",
              location: {
                lat: flashGeo.lat,
                lon: flashGeo.lon,
                zoomStart: flashGeo.zoomStart,
              },
              placeName: flashGeo.placeName,
              countryCode: flashGeo.countryCode,
              regionFocus: flashGeo.regionFocus,
              subtitle: synthesized.flashLines[0],
            };
          }
          return {
            type: "kinetic-type",
            provenance: "ORIGINAL_GRAPHIC",
            kicker: formatCategoryBadge(broadcastCategory),
            headline: synthesized.flashLines[0],
            highlightWords: pickHighlightWords(synthesized.flashLines[0]),
            alignment: "center",
          };
        },
      });
    }

    if (options.includePunchyClosing) {
      plannedSlots.push({
        slotType: "OUTRO",
        slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "CLÔTURE"),
        text: synthesized.closing,
        mood: isSensitive ? "neutral" : "hopeful",
        cameraMovement: "zoom-out",
        style: "middle",
        minSec: 2.8,
        maxSec: 3.9,
        preferArchivalMedia: false,
        sceneFactory: () => ({
          type: "kinetic-type",
          provenance: "ORIGINAL_GRAPHIC",
          kicker: isSensitive ? "À RETENIR" : "VOTRE AVIS",
          headline: synthesized.closing,
          highlightWords: pickHighlightWords(synthesized.closing),
          alignment: "center",
        }),
      });
    }

    const sentences = plannedSlots.map((slot) => slot.text);
    let openverseMediaList: (MediaResult | null)[] = [];
    try {
      openverseMediaList = await fetchMediaCollectionForSegments(title, sentences, content);
    } catch (mediaErr) {
      console.warn("[ArticleGenerator] Échec de la recherche d’images Openverse :", mediaErr);
    }

    let currentTime = 0;
    const segments: SegmentType[] = plannedSlots.map((slot, index) => {
      const segDuration = estimateSpokenDuration(slot.text, slot.minSec, slot.maxSec);
      const start = Math.round(currentTime * 10) / 10;
      const end = Math.round((currentTime + segDuration) * 10) / 10;
      currentTime = end;

      const openverseItem = slot.preferArchivalMedia ? openverseMediaList[index] : null;
      const hasArchival = Boolean(openverseItem?.url);
      const mainMedia = buildMainMediaFromOpenverse(openverseItem, index, title);
      const scene = slot.sceneFactory(hasArchival);

      return {
        id: `${storyNumber || 1}-${slot.slotType.toLowerCase()}-${index + 1}`,
        type: "segment",
        mood: slot.mood,
        style: slot.style,
        cameraMovement: slot.cameraMovement,
        text: slot.text,
        texts: [
          {
            type: "text",
            line_id: index + 1,
            text: slot.text,
            who: "default",
            start,
            end,
            displayText: slot.text,
          },
        ],
        mainMedia,
        images: [mainMedia],
        scene,
        category: broadcastCategory,
        storyNumber,
        sourceDate: formattedSourceDate,
        editorialBeats: synthesized.beats,
        slotType: slot.slotType,
        slotLabel: slot.slotLabel,
        ...(index === 0 && synthesized.hookVariants.length > 0
          ? { hookVariants: synthesized.hookVariants }
          : {}),
        start,
        end,
      };
    });

    const scriptQuality = evaluateScriptQuality(segments, sourceArticle, facts, {
      isSensitive,
    });

    const manuscript: ManuscriptType = {
      meta: {
        title,
        pubdate: pubdate || new Date().toISOString(),
        byline,
        articleUrl: projectId,
        uniqueId: `tab-${projectId}-${Date.now()}`,
        durationOption,
        editorialFormat: "LE_JOUR_EN_CLAIR",
        isSensitive,
        scriptQuality,
        sources: sourceUrl ? [{ name: publisher || "Source originale", url: sourceUrl }] : [],
        audio: {
          src: "/assets/voice-sample.wav",
        },
      },
      segments,
      media: segments.map((s) => s.mainMedia!).filter(Boolean),
    };

    const sourceMetadata: TabSourceMetadata = {
      facts,
      extractedAt: new Date().toISOString(),
      sourceTitle: title,
      scriptQuality,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(accessStatus ? { accessStatus } : {}),
      ...(canonicalPublisher ? { canonicalPublisher } : {}),
    };

    return {
      projectId,
      manuscript,
      sourceArticle,
      facts,
      sourceMetadata,
      editorialBeats: synthesized.beats,
      broadcastCategory,
    };
  }

  // ============================================================================
  // STANDARD SINGLE-STORY GENERATION (Preserved + Spoken French Sanitization)
  // ============================================================================
  const sectionDefinitions = [
    ["accroche", "Accroche"],
    ["faits_cles", "Faits clés"],
    ["impact", "Impact"],
    ["suite", isSensitive ? "Clôture factuelle (sujet sensible)" : "Question finale"],
  ] as const;
  const sectionLines: string[] = [];
  for (const [key, label] of sectionDefinitions) {
    options.onProgress?.(`Rédaction : ${label.toLowerCase()}`);
    const modelSectionLabel = `${label}\n${EDITORIAL_RULES_PROMPT}`;
    const lines = await generateSectionWithOllama(
      key,
      modelSectionLabel,
      facts,
      duration.sectionsBudget[key],
      isSensitive
    );
    if (lines.length !== 1) {
      throw new Error(`La section « ${label} » doit produire une phrase unique.`);
    }
    if (key === "accroche") {
      const hook = sanitizeSpokenFrenchSentence(lines[0]?.trim() || "", 12);
      const isGenericIntro =
        /^(?:bonjour|bienvenue|dans cette vidéo|voici (?:l'actualité|notre sujet|les \d+ informations)|aujourd'hui,? nous)\b/i.test(
          hook
        );
      const isSupported = facts.some(
        (_, index) =>
          validateHookCandidate({ text: hook, supportingFactId: `fact-${index + 1}` }, facts) === null
      );
      if (!isSupported || isGenericIntro) {
        // Fallback strictly to grounded fact #1 sanitized to <= 12 words if LLM deviated
        const fallbackHook = sanitizeSpokenFrenchSentence(facts[0]?.fact || "", 12);
        const fallbackValid = facts.some(
          (_, index) =>
            validateHookCandidate({ text: fallbackHook, supportingFactId: `fact-${index + 1}` }, facts) === null
        );
        if (!fallbackValid) {
          throw new Error("Accroche refusée : elle ne correspond pas assez clairement à un fait source vérifié.");
        }
        sectionLines.push(fallbackHook);
        continue;
      }
      sectionLines.push(hook);
      continue;
    }
    sectionLines.push(...lines);
  }
  const candidateStandardSegments: SegmentType[] = sectionLines.map((txt, idx) => ({
    id: idx + 1,
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text: txt,
    texts: [{ type: "text", line_id: idx + 1, text: txt }],
  }));
  const preliminaryStandardQuality = evaluateScriptQuality(
    candidateStandardSegments,
    sourceArticle,
    facts,
    { isSensitive }
  );
  const sentences =
    preliminaryStandardQuality.unsupportedClaims > 0 ||
    preliminaryStandardQuality.hookStrength < 45 ||
    preliminaryStandardQuality.factualDensity < 35
      ? buildFactGroundedFallbackScript({
          title,
          facts,
          sourceArticle,
          isSensitive,
        }).sectionLines
      : sectionLines;

  let openverseMediaList: (MediaResult | null)[] = [];
  try {
    openverseMediaList = await fetchMediaCollectionForSegments(title, sentences, content);
  } catch (mediaErr) {
    console.warn("[ArticleGenerator] Échec de la recherche d’images Openverse :", mediaErr);
  }

  const moodsList: Mood[] = ["neutral", "dramatic", "hopeful", "upbeat"];
  const cameraMovementsList: CameraMovement[] = [
    "zoom-in",
    "pan-right",
    "zoom-out",
    "pan-left",
  ];
  const stylesList: TextPlacement[] = ["bottom", "middle", "bottom", "top"];
  const standardSlotTypes: SegmentSlotType[] = ["HOOK", "QUOI", "FRANCE", "OUTRO"];
  const standardSlotNames = ["ACCROCHE", "FAITS CLÉS", "IMPACT", "CLÔTURE"];

  const derivedBeats: EditorialBeats = {
    quoi: sentences[1] || sentences[0] || "",
    pourquoi: facts[1]?.fact || sentences[1] || "",
    pourLaFrance: sentences[2] || "",
  };

  let currentTime = 0;
  const segments: SegmentType[] = sentences.map((sentence, index) => {
    const wordCount = sentence.split(/\s+/).length;
    const segDur = Math.max(3.2, Math.min(6.5, wordCount * 0.42));
    const start = currentTime;
    const end = Math.round((currentTime + segDur) * 10) / 10;
    currentTime = end;

    const openverseItem = openverseMediaList[index];
    const hasArchival = Boolean(openverseItem?.url);
    const mainMedia = buildMainMediaFromOpenverse(openverseItem, index, title);
    const semanticScene = !hasArchival
      ? routeSemanticSceneForSegment({
          caption: sentence,
          facts,
          category: broadcastCategory,
          slotType: standardSlotTypes[index],
          hasFittedExternalMedia: false,
          title,
        })
      : null;

    return {
      id: index + 1,
      type: "segment",
      mood: moodsList[index % moodsList.length],
      style: stylesList[index % stylesList.length],
      cameraMovement: cameraMovementsList[index % cameraMovementsList.length],
      text: sentence,
      texts: [
        {
          type: "text",
          line_id: index + 1,
          text: sentence,
          who: "default",
          start,
          end,
          displayText: sentence,
        },
      ],
      mainMedia,
      images: [mainMedia],
      ...(semanticScene ? { scene: semanticScene } : {}),
      category: broadcastCategory,
      storyNumber,
      sourceDate: formattedSourceDate,
      editorialBeats: derivedBeats,
      slotType: standardSlotTypes[index],
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, standardSlotNames[index] || `SÉQUENCE ${index + 1}`),
      ...(index === 0
        ? {
            hookVariants: buildDeterministicHookVariants({
              primaryHook: sentence,
              title,
              facts,
              beats: derivedBeats,
            }),
          }
        : {}),
      start,
      end,
    };
  });

  const scriptQuality = evaluateScriptQuality(segments, sourceArticle, facts, {
    isSensitive,
  });

  const manuscript: ManuscriptType = {
    meta: {
      title,
      pubdate: pubdate || new Date().toISOString(),
      byline,
      articleUrl: projectId,
      uniqueId: `tab-${projectId}-${Date.now()}`,
      durationOption,
      editorialFormat: options.editorialFormat,
      isSensitive,
      scriptQuality,
      sources: sourceUrl ? [{ name: publisher || "Source originale", url: sourceUrl }] : [],
      audio: {
        src: "/assets/voice-sample.wav",
      },
    },
    segments,
    media: segments.map((s) => s.mainMedia!).filter(Boolean),
  };

  const sourceMetadata: TabSourceMetadata = {
    facts,
    extractedAt: new Date().toISOString(),
    sourceTitle: title,
    scriptQuality,
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(accessStatus ? { accessStatus } : {}),
    ...(canonicalPublisher ? { canonicalPublisher } : {}),
  };

  return {
    projectId,
    manuscript,
    sourceArticle,
    facts,
    sourceMetadata,
    editorialBeats: derivedBeats,
    broadcastCategory,
  };
}

function extractChartDataFromSpecs(
  facts: ExtractedFact[],
  headline: string,
  pourquoiText: string
): NewsSceneSpec | null {
  return extractVerifiedChartSpec(facts, headline, pourquoiText);
}

export interface CombinedResearchScriptResult {
  tab: Tab;
  readiness: ScriptGenerationReadiness;
  segments: SegmentType[];
  editorialBeats: EditorialBeats;
  scriptProvenance: ScriptProvenance;
  scriptQuality: ScriptQualityCheck;
}

function normalizeSentenceForExclusion(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatAttributedQuoteLine(params: {
  quote: string;
  speaker?: string;
  channelTitle?: string;
}): string {
  const cleanQuote = params.quote.replace(/[«»"“”]/g, "").replace(/\s+/g, " ").trim();
  const speaker = (params.speaker || params.channelTitle || "un intervenant").trim();
  const channel = params.channelTitle?.trim();
  const prefix =
    channel && !speaker.toLowerCase().includes(channel.toLowerCase())
      ? `Selon ${speaker} (${channel}) : `
      : `Selon ${speaker} : `;
  const words = cleanQuote.split(/\s+/).filter(Boolean).slice(0, 14).join(" ");
  return `${prefix}« ${words} ».`;
}

export async function generateScriptFromCombinedResearch(
  tab: Tab,
  options: {
    teaseStoryTitle?: string;
    includeOpinionQuotes?: boolean;
    fetchMedia?: boolean;
  } = {}
): Promise<CombinedResearchScriptResult> {
  const readiness = evaluateScriptGenerationReadiness(tab);
  if (!readiness.canGenerate) {
    throw new Error(
      readiness.blockingReasons[0] ||
        "Génération bloquée : vérifiez les sources externes et le dossier YouTube."
    );
  }

  const title = (
    tab.originalArticle?.title ||
    tab.manuscript?.meta?.title ||
    tab.externalSources?.[0]?.title ||
    "Actualité vérifiée"
  ).trim();
  const publisher =
    tab.originalArticle?.publisher ||
    tab.externalSources?.find((s) => s.sourceKind !== "youtube")?.publisher ||
    tab.sources?.[0]?.name ||
    "Rédaction";
  const pubdate =
    tab.originalArticle?.pubdate ||
    tab.manuscript?.meta?.pubdate ||
    new Date().toISOString();
  const formattedSourceDate = formatFrenchSourceDate(tab.eventDate || pubdate);
  const broadcastCategory = tab.broadcastCategory;
  const storyNumber = tab.storyOrder;
  const isSensitive = Boolean(
    tab.isSensitive ||
      tab.manuscript?.meta?.isSensitive ||
      isSensitiveTopic(`${title} ${tab.originalArticle?.content || ""}`)
  );

  const dossier = tab.youtubeDossier;
  const dossierClaims: DossierClaimEntry[] = dossier?.claims || [];
  const rejectedClaims = dossierClaims.filter((c) => c.resolution.status === "rejected");
  const verifiedClaims = dossierClaims.filter((c) => c.resolution.status === "verified");
  const opinionClaims = dossierClaims.filter(
    (c) => c.resolution.status === "opinion_attributed"
  );
  const rejectedNormSet = new Set(
    rejectedClaims.map((c) => normalizeSentenceForExclusion(c.claimText)).filter(Boolean)
  );
  const isNotRejected = (text: string): boolean => {
    const norm = normalizeSentenceForExclusion(text);
    if (!norm) return false;
    for (const rej of rejectedNormSet) {
      if (rej.length >= 12 && (norm.includes(rej) || rej.includes(norm))) {
        return false;
      }
    }
    return true;
  };

  // Combine verified facts from external RSS/article sources + verified YouTube dossier claims
  const baseFacts: ExtractedFact[] = [
    ...(tab.sourceMetadata?.facts || []).filter((f) => isNotRejected(f.fact)),
    ...(tab.externalSources || [])
      .filter((s) => s.sourceKind !== "youtube")
      .flatMap((s) => s.facts || [])
      .filter((f) => isNotRejected(f.fact)),
  ];

  if (baseFacts.length === 0 && tab.originalArticle?.content) {
    const sentences = tab.originalArticle.content
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 20 && isNotRejected(s))
      .slice(0, 4);
    sentences.forEach((s) => {
      baseFacts.push({
        fact: s,
        who: publisher,
      });
    });
  }

  for (const vc of verifiedClaims) {
    baseFacts.push({
      fact: vc.claimText,
      who: vc.speaker || dossier?.channelTitle,
      when: vc.timecode,
    });
  }

  const combinedFacts: ExtractedFact[] =
    baseFacts.length > 0
      ? baseFacts
      : [{ fact: title, who: publisher }];

  const syntheticSourceArticle: ArticleSourceData = tab.originalArticle || {
    title,
    publisher,
    pubdate,
    url: tab.articleUrl,
    content: [
      ...combinedFacts.map((f) => f.fact),
      ...(tab.externalSources || []).map((s) => s.excerpt || s.content || s.title),
    ]
      .filter(Boolean)
      .join(" "),
    importedAt: new Date().toISOString(),
    fetcherId: "combined-research",
  };

  const fallback = buildFactGroundedFallbackScript({
    title,
    facts: combinedFacts,
    sourceArticle: syntheticSourceArticle,
    isSensitive,
    teaseStoryTitle: options.teaseStoryTitle,
  });

  // 1. HOOK (0-3s)
  const hookText = sanitizeSpokenFrenchSentence(fallback.hook, 15) || fallback.hook;

  // 2. FAITS ÉTABLIS (QUOI)
  const verifiedPrimary =
    verifiedClaims[0]?.claimText || combinedFacts[0]?.fact || fallback.quoi;
  const factsEstablishedText =
    sanitizeSpokenFrenchSentence(verifiedPrimary, 18) || fallback.quoi;

  // 3. CONTEXTE & MÉCANISMES (POURQUOI)
  const contextCandidate =
    combinedFacts[1]?.fact ||
    tab.externalSources?.find((s) => s.sourceKind !== "youtube")?.excerpt ||
    fallback.pourquoi;
  const contextText =
    sanitizeSpokenFrenchSentence(contextCandidate, 18) || fallback.pourquoi;

  // 4. CITATIONS & POINTS DE VUE (capped at 1–2 quotes with explicit attribution)
  const rawQuoteEntries: Array<{ quote: string; speaker?: string; channelTitle?: string }> = [];
  if (dossier && options.includeOpinionQuotes !== false) {
    for (const q of dossier.directQuotes || []) {
      if (rawQuoteEntries.length >= 2) break;
      if (typeof q === "string") {
        if (isNotRejected(q)) {
          rawQuoteEntries.push({ quote: q, channelTitle: dossier.channelTitle });
        }
      } else if (q?.quote && isNotRejected(q.quote)) {
        rawQuoteEntries.push({
          quote: q.quote,
          speaker: q.speaker,
          channelTitle: dossier.channelTitle,
        });
      }
    }
    if (rawQuoteEntries.length === 0) {
      for (const op of opinionClaims) {
        if (rawQuoteEntries.length >= 2) break;
        rawQuoteEntries.push({
          quote: op.claimText,
          speaker: op.speaker || dossier.channelTitle,
          channelTitle: dossier.channelTitle,
        });
      }
    }
  }

  const cappedQuotes = rawQuoteEntries.slice(0, 2);
  const quotesBeatText =
    cappedQuotes.length > 0
      ? cappedQuotes.map((q) => formatAttributedQuoteLine(q)).join(" ")
      : `Selon ${publisher}, ces éléments restent encadrés par les vérifications officielles.`;

  // 5. IMPACT CONCRET (FRANCE / OUTRO)
  const impactCandidate =
    combinedFacts[2]?.fact || fallback.pourLaFrance || fallback.closing;
  const impactText =
    sanitizeSpokenFrenchSentence(impactCandidate, 16) || fallback.pourLaFrance;

  // 6. POINT DE VIGILANCE (conditional when contradictions, paywalled/partial source, sensitive topic, or attributed opinion)
  const hasContradiction = dossierClaims.some(
    (c) => c.resolution.contradictsVerifiedSource && c.resolution.status !== "rejected"
  );
  const isPaywalledOrPartial =
    tab.accessStatus === "paywalled" ||
    tab.accessStatus === "partial_rss" ||
    Boolean(tab.originalArticle?.isPaywalled) ||
    Boolean(tab.extractionWarning);
  const needsVigilanceBeat =
    hasContradiction ||
    isPaywalledOrPartial ||
    isSensitive ||
    opinionClaims.length > 0 ||
    rejectedClaims.length > 0;

  let vigilanceText = "";
  if (needsVigilanceBeat) {
    if (hasContradiction) {
      vigilanceText =
        "Point de vigilance : certaines déclarations divergent des bilans publics vérifiés.";
    } else if (isPaywalledOrPartial) {
      vigilanceText =
        "Point de vigilance : synthèse établie sur extraits sourcés et dossier vérifié.";
    } else if (opinionClaims.length > 0) {
      vigilanceText =
        "Point de vigilance : ces analyses reflètent le point de vue de leur auteur.";
    } else {
      vigilanceText =
        "Point de vigilance : dossier suivi avec prudence par la rédaction.";
    }
  }

  const beatsSpec: Array<{
    slotType: SegmentSlotType;
    slotLabel: string;
    text: string;
    mood: Mood;
    cameraMovement: CameraMovement;
    style: TextPlacement;
    minSec: number;
    maxSec: number;
    scene?: NewsSceneSpec;
  }> = [
    {
      slotType: "HOOK",
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "ACCROCHE 0-3s"),
      text: hookText,
      mood: "dramatic",
      cameraMovement: "zoom-in",
      style: "bottom",
      minSec: 2.6,
      maxSec: 3.4,
      scene: {
        type: "kinetic-type",
        provenance: "ORIGINAL_GRAPHIC",
        kicker: "LE JOUR EN CLAIR",
        headline: hookText,
        highlightWords: pickHighlightWords(hookText),
        alignment: "center",
      },
    },
    {
      slotType: "QUOI",
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "FAITS ÉTABLIS"),
      text: factsEstablishedText,
      mood: "neutral",
      cameraMovement: "zoom-in",
      style: "bottom",
      minSec: 4.5,
      maxSec: 6.0,
      scene:
        routeSemanticSceneForSegment({
          caption: factsEstablishedText,
          facts: combinedFacts,
          category: broadcastCategory,
          slotType: "QUOI",
          hasFittedExternalMedia: false,
          title,
        }) || {
          type: "kinetic-type",
          provenance: "ORIGINAL_GRAPHIC",
          kicker: "FAITS ÉTABLIS",
          headline: factsEstablishedText,
          highlightWords: pickHighlightWords(factsEstablishedText),
          alignment: "left",
        },
    },
    {
      slotType: "POURQUOI",
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "CONTEXTE & MÉCANISMES"),
      text: contextText,
      mood: "dramatic",
      cameraMovement: "pan-right",
      style: "bottom",
      minSec: 5.5,
      maxSec: 7.5,
      scene:
        extractVerifiedChartSpec(combinedFacts, title, contextText) ||
        routeSemanticSceneForSegment({
          caption: contextText,
          facts: combinedFacts,
          category: broadcastCategory,
          slotType: "POURQUOI",
          hasFittedExternalMedia: false,
          title,
        }) || {
          type: "whiteboard",
          provenance: "ORIGINAL_GRAPHIC",
          headline: "Contexte et mécanismes",
          paperStyle: "grid",
          elements: [
            {
              kind: "box",
              label: factsEstablishedText.slice(0, 56),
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
              label: contextText.slice(0, 62),
              xNorm: 0.08,
              yNorm: 0.53,
              wNorm: 0.84,
              hNorm: 0.18,
            },
          ],
        },
    },
    {
      slotType: "QUOI",
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "CITATIONS & POINTS DE VUE"),
      text: quotesBeatText,
      mood: "mellow",
      cameraMovement: "pan-left",
      style: "middle",
      minSec: 4.5,
      maxSec: 6.5,
      scene:
        cappedQuotes.length > 0
          ? {
              type: "quote",
              provenance: "VERIFIED_PRESS",
              quote: cappedQuotes[0].quote,
              speaker: cappedQuotes[0].speaker || cappedQuotes[0].channelTitle || publisher,
              badgeLabel: "CITATION ATTRIBUÉE",
            }
          : {
              type: "kinetic-type",
              provenance: "ORIGINAL_GRAPHIC",
              kicker: "POINTS DE VUE",
              headline: quotesBeatText,
              highlightWords: pickHighlightWords(quotesBeatText),
              alignment: "left",
            },
    },
    {
      slotType: "FRANCE",
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "IMPACT CONCRET"),
      text: impactText,
      mood: isSensitive ? "neutral" : "hopeful",
      cameraMovement: "zoom-out",
      style: "bottom",
      minSec: 4.5,
      maxSec: 6.2,
      scene: (() => {
        const num = extractBigNumberFromText(impactText, combinedFacts);
        if (num) {
          return {
            type: "big-number" as const,
            provenance: "ORIGINAL_GRAPHIC" as const,
            formattedValue: num.formattedValue,
            unit: num.unit,
            badgeLabel: "IMPACT CONCRET",
            contextText: impactText,
          };
        }
        return {
          type: "kinetic-type" as const,
          provenance: "ORIGINAL_GRAPHIC" as const,
          kicker: "IMPACT CONCRET",
          headline: impactText,
          highlightWords: pickHighlightWords(impactText),
          alignment: "center" as const,
        };
      })(),
    },
  ];

  if (needsVigilanceBeat && vigilanceText) {
    beatsSpec.push({
      slotType: "OUTRO",
      slotLabel: makeSlotLabel(storyNumber, broadcastCategory, "POINT DE VIGILANCE"),
      text: vigilanceText,
      mood: "neutral",
      cameraMovement: "none",
      style: "bottom",
      minSec: 3.2,
      maxSec: 4.5,
      scene: {
        type: "kinetic-type",
        provenance: "ORIGINAL_GRAPHIC",
        kicker: "POINT DE VIGILANCE",
        headline: vigilanceText,
        highlightWords: pickHighlightWords(vigilanceText),
        alignment: "center",
      },
    });
  }

  const derivedBeats: EditorialBeats = {
    quoi: factsEstablishedText,
    pourquoi: contextText,
    pourLaFrance: impactText,
  };

  let openverseMediaList: (MediaResult | null)[] = [];
  if (options.fetchMedia) {
    try {
      openverseMediaList = await fetchMediaCollectionForSegments(
        title,
        beatsSpec.map((b) => b.text),
        syntheticSourceArticle.content
      );
    } catch {
      openverseMediaList = [];
    }
  }

  let currentTime = 0;
  const segments: SegmentType[] = beatsSpec.map((beat, index) => {
    const segDuration = estimateSpokenDuration(beat.text, beat.minSec, beat.maxSec);
    const start = Math.round(currentTime * 10) / 10;
    const end = Math.round((currentTime + segDuration) * 10) / 10;
    currentTime = end;

    const mainMedia = buildMainMediaFromOpenverse(
      openverseMediaList[index] || null,
      index,
      title
    );

    return {
      id: `${storyNumber || 1}-research-${beat.slotType.toLowerCase()}-${index + 1}`,
      type: "segment",
      mood: beat.mood,
      style: beat.style,
      cameraMovement: beat.cameraMovement,
      text: beat.text,
      texts: [
        {
          type: "text",
          line_id: index + 1,
          text: beat.text,
          who: "default",
          start,
          end,
          displayText: beat.text,
        },
      ],
      mainMedia,
      images: [mainMedia],
      scene: beat.scene,
      category: broadcastCategory,
      storyNumber,
      sourceDate: formattedSourceDate,
      editorialBeats: derivedBeats,
      slotType: beat.slotType,
      slotLabel: beat.slotLabel,
      start,
      end,
    };
  });

  const scriptQuality = evaluateScriptQuality(
    segments,
    syntheticSourceArticle,
    combinedFacts,
    { isSensitive }
  );

  const generatedAt = new Date().toISOString();
  const scriptProvenance: ScriptProvenance = {
    fingerprintAlgorithm: "fnv1a64",
    externalSourcesFingerprint: readiness.externalSourcesFingerprint,
    dossierFingerprint: readiness.dossierFingerprint,
    combinedFingerprint: readiness.combinedFingerprint,
    generatedAt,
    generatorMode: "deterministic",
    sourceCount:
      1 +
      (tab.externalSources?.length || 0) +
      (dossier ? 1 : 0),
    verifiedClaimIds: verifiedClaims.map((c) => c.id),
    rejectedClaimIds: rejectedClaims.map((c) => c.id),
    quotedCount: cappedQuotes.length,
    attributionNotes: cappedQuotes.map((q) =>
      q.speaker ? `${q.speaker} (${q.channelTitle || publisher})` : q.channelTitle || publisher
    ),
  };

  const nextTab: Tab = {
    ...tab,
    editorialStatus: "script_generated",
    approvedFingerprint: undefined,
    approvedAt: undefined,
    approval: undefined,
    editorialBeats: derivedBeats,
    scriptQuality,
    scriptProvenance,
    researchState: {
      ...tab.researchState,
      dossierReviewed: readiness.dossierReviewed,
      externalSourcesFingerprint: readiness.externalSourcesFingerprint,
      dossierFingerprint: readiness.dossierFingerprint,
      combinedFingerprint: readiness.combinedFingerprint,
      lastUpdatedAt: generatedAt,
    },
    sourceMetadata: {
      ...tab.sourceMetadata,
      facts: combinedFacts,
      extractedAt: tab.sourceMetadata?.extractedAt || generatedAt,
      sourceTitle: tab.sourceMetadata?.sourceTitle || title,
      scriptQuality,
    },
    manuscript: {
      ...tab.manuscript,
      meta: {
        ...tab.manuscript.meta,
        title: tab.manuscript?.meta?.title || title,
        pubdate: tab.manuscript?.meta?.pubdate || pubdate,
        byline: tab.manuscript?.meta?.byline || publisher,
        isSensitive,
        scriptQuality,
      },
      segments,
      media: segments.map((s) => s.mainMedia!).filter(Boolean),
    },
  };

  return {
    tab: nextTab,
    readiness,
    segments,
    editorialBeats: derivedBeats,
    scriptProvenance,
    scriptQuality,
  };
}
