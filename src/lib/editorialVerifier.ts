import {
  ArticleSourceData,
  PersistedExtractedFact,
  ScriptQualityCheck,
  SegmentType,
} from "@/types";
import { fr } from "./i18n";
import {
  endsWithDanglingFrenchWord,
  extractSafeTopicTitle,
  isCompleteFrenchSentence,
  trimFrenchSentenceSafely,
} from "./frenchSentenceUtils";

export interface VerificationAlert {
  id: string;
  category: "chiffre" | "entite" | "date" | "citation" | "coherence";
  severity: "warning" | "info";
  segmentIndex: number;
  segmentId: string | number;
  term: string;
  explanation: string;
  suggestedAction: string;
}

export interface VerificationReport {
  alerts: VerificationAlert[];
  totalAlerts: number;
  verifiedSegmentsCount: number;
  totalSegmentsCount: number;
  disclaimer: string;
}

const FRENCH_NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  zéro: 0,
  un: 1,
  une: 1,
  deux: 2,
  trois: 3,
  quatre: 4,
  cinq: 5,
  six: 6,
  sept: 7,
  huit: 8,
  neuf: 9,
  dix: 10,
  onze: 11,
  douze: 12,
  treize: 13,
  quatorze: 14,
  quinze: 15,
  seize: 16,
  vingt: 20,
  trente: 30,
  quarante: 40,
  cinquante: 50,
  soixante: 60,
  cent: 100,
  cents: 100,
  mille: 1000,
  million: 1000000,
  millions: 1000000,
  milliard: 1000000000,
  milliards: 1000000000,
};

const UN_QUANTITY_UNIT_WORDS = new Set([
  "million",
  "millions",
  "milliard",
  "milliards",
  "pourcent",
  "pourcents",
  "%",
  "euro",
  "euros",
  "dollar",
  "dollars",
  "livre",
  "livres",
  "franc",
  "francs",
  "point",
  "points",
  "metre",
  "metres",
  "mètre",
  "mètres",
  "centimetre",
  "centimetres",
  "centimètre",
  "centimètres",
  "millimetre",
  "millimetres",
  "millimètre",
  "millimètres",
  "kilometre",
  "kilometres",
  "kilomètre",
  "kilomètres",
  "km",
  "hectare",
  "hectares",
  "tonne",
  "tonnes",
  "kilogramme",
  "kilogrammes",
  "kg",
  "kilo",
  "kilos",
  "gramme",
  "grammes",
  "litre",
  "litres",
  "watt",
  "watts",
  "kilowatt",
  "kilowatts",
  "kw",
  "megawatt",
  "megawatts",
  "mégawatt",
  "mégawatts",
  "mw",
  "gigawatt",
  "gigawatts",
  "gw",
  "degre",
  "degres",
  "degré",
  "degrés",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isUnQuantityCorroborated(
  unitToken: string,
  isPourCent: boolean,
  sourceNumericClean: string
): boolean {
  if (isPourCent || unitToken === "%" || unitToken === "pourcent" || unitToken === "pourcents") {
    return /\b(?:un|une|1)(?:[.,]0+)?\s*(?:%|pour\s+cents?|pourcents?)\b/.test(sourceNumericClean);
  }
  const cleanUnit = cleanText(unitToken);
  if (cleanUnit === "million" || cleanUnit === "millions") {
    return (
      /\b(?:un|une|1)(?:[.,]0+)?\s+millions?\b/.test(sourceNumericClean) ||
      /\b1000000\b/.test(sourceNumericClean)
    );
  }
  if (cleanUnit === "milliard" || cleanUnit === "milliards") {
    return (
      /\b(?:un|une|1)(?:[.,]0+)?\s+milliards?\b/.test(sourceNumericClean) ||
      /\b1000000000\b/.test(sourceNumericClean)
    );
  }
  const unitStem = cleanUnit.replace(/s$/, "");
  if (!unitStem) return false;
  const re = new RegExp(
    `\\b(?:un|une|1)(?:[.,]0+)?\\s+(?:seule?\\s+)?${escapeRegExp(unitStem)}s?\\b`
  );
  return re.test(sourceNumericClean);
}

const MONTH_NAMES = [
  "janvier",
  "février",
  "fevrier",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "aout",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
  "decembre",
];

const FRENCH_INSTITUTIONAL_ACRONYMS = new Set([
  "INSEE",
  "BCE",
  "SMIC",
  "PLF",
  "PLFSS",
  "CAF",
  "ANSM",
  "ARCOM",
  "CNIL",
  "OFCE",
  "HAS",
  "ADEME",
  "ASN",
  "OCDE",
  "FMI",
  "OTAN",
  "ONU",
]);

function cleanText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizeFrenchNumericCorpus(text: string): string {
  return cleanText(text)
    .replace(/(?<=\d)[\s\u00a0\u202f]+(?=\d{3}\b)/g, "")
    .replace(/(\d),(\d)/g, "$1.$2");
}

function matchesNumericValue(sourceNumericClean: string, rawToken: string): boolean {
  const normalizedToken = normalizeFrenchNumericCorpus(rawToken.replace(/%/g, "").trim());
  const digitsOnly = normalizedToken.replace(/[.\s]/g, "");
  if (!digitsOnly) return true;
  if (
    sourceNumericClean.includes(normalizedToken) ||
    sourceNumericClean.replace(/[.\s]/g, "").includes(digitsOnly)
  ) {
    return true;
  }
  return false;
}

export function verifyScriptAgainstSource(
  segments: SegmentType[],
  sourceArticle?: ArticleSourceData,
  sourceFacts?: PersistedExtractedFact[]
): VerificationReport {
  const alerts: VerificationAlert[] = [];
  const sourceContent = sourceArticle?.content || "";
  const sourceTitle = sourceArticle?.title || "";
  const factsText = (sourceFacts || [])
    .map((f) =>
      [f.fact, f.when, f.date, f.who, f.where, f.number, ...(f.numbers || []), f.quote]
        .filter(Boolean)
        .join(" ")
    )
    .join(" ");
  const sourceRawCombined = `${sourceTitle} ${sourceContent} ${sourceArticle?.pubdate || ""} ${factsText}`;
  const sourceFullClean = cleanText(sourceRawCombined);
  const sourceNumericClean = normalizeFrenchNumericCorpus(sourceRawCombined);

  if (!sourceContent.trim() && !factsText.trim()) {
    return {
      alerts: [
        {
          id: "no-source",
          category: "coherence",
          severity: "info",
          segmentIndex: 0,
          segmentId: "all",
          term: "Article source non disponible",
          explanation: "Aucune dépêche source n'a été rattachée à ce projet. La vérification croisée automatique est inactive.",
          suggestedAction: "Rattachez une dépêche source dans l'onglet source ou vérifiez manuellement le texte.",
        },
      ],
      totalAlerts: 1,
      verifiedSegmentsCount: 0,
      totalSegmentsCount: segments.length,
      disclaimer: fr.editorial.disclaimer,
    };
  }

  let verifiedCount = 0;

  segments.forEach((seg, index) => {
    const segText = seg.text || (seg.texts && seg.texts[0]?.text) || "";
    if (!segText.trim()) return;

    let segmentHadAlert = false;

    // 1. Détection des chiffres numériques (y compris séparateurs de milliers français : 1 500, 12,5%)
    const digitMatches =
      segText.match(/\b\d{1,3}(?:[\s\u00a0\u202f]\d{3})+(?:[.,]\d+)?%?\b|\b\d+(?:[.,]\d+)?%?\b/g) ||
      [];
    for (const rawDigit of digitMatches) {
      if (!matchesNumericValue(sourceNumericClean, rawDigit)) {
        segmentHadAlert = true;
        alerts.push({
          id: `alert-num-${index}-${rawDigit.replace(/\s+/g, "_")}`,
          category: "chiffre",
          severity: "warning",
          segmentIndex: index + 1,
          segmentId: seg.id,
          term: rawDigit,
          explanation: `Le chiffre « ${rawDigit} » présent dans cette séquence n'apparaît pas dans la dépêche source.`,
          suggestedAction: "Vérifiez dans la dépêche originale si cette valeur est exacte ou provient d'une estimation.",
        });
      }
    }

    // 1b. Ordinaux français (1er, 2e, 3ème...)
    const ordinalMatches = segText.match(/\b(\d+)(?:er|ère|ere|ème|eme|e)\b/gi) || [];
    for (const rawOrd of ordinalMatches) {
      const baseNum = rawOrd.match(/\d+/)?.[0];
      if (baseNum && !matchesNumericValue(sourceNumericClean, baseNum)) {
        segmentHadAlert = true;
        alerts.push({
          id: `alert-ord-${index}-${rawOrd}`,
          category: "chiffre",
          severity: "warning",
          segmentIndex: index + 1,
          segmentId: seg.id,
          term: rawOrd,
          explanation: `L'ordinal « ${rawOrd} » présent dans cette séquence n'apparaît pas dans la dépêche source.`,
          suggestedAction: "Vérifiez ce rang ou cette date ordinale dans la source d'origine.",
        });
      }
    }

    // 2. Détection des nombres écrits en lettres (simples et composés : vingt-deux, soixante-dix, quatre-vingts...)
    const compoundMatches =
      segText
        .toLowerCase()
        .match(/\b(?:quatre-vingt(?:s|-dix(?:-(?:sept|huit|neuf))?|-(?:un|deux|trois|quatre|cinq|six|sept|huit|neuf))?|soixante-(?:et-onze|dix(?:-(?:sept|huit|neuf))?|onze|douze|treize|quatorze|quinze|seize)|(?:vingt|trente|quarante|cinquante|soixante)(?:-et-un|-(?:deux|trois|quatre|cinq|six|sept|huit|neuf)))\b/gi) ||
      [];
    const COMPOUND_VALUES: Record<string, number> = {
      "quatre-vingt": 80,
      "quatre-vingts": 80,
      "quatre-vingt-dix": 90,
      "soixante-dix": 70,
    };
    const coveredByCompound = new Set<string>();
    for (const comp of compoundMatches) {
      const compNorm = comp.toLowerCase();
      compNorm.split("-").forEach((part) => coveredByCompound.add(part));
      let val = COMPOUND_VALUES[compNorm];
      if (val === undefined) {
        if (compNorm.startsWith("quatre-vingt-dix-")) {
          val = 90 + (FRENCH_NUMBER_WORDS[compNorm.split("-").pop() || ""] || 0);
        } else if (compNorm.startsWith("quatre-vingt-")) {
          val = 80 + (FRENCH_NUMBER_WORDS[compNorm.split("-").pop() || ""] || 0);
        } else if (compNorm.startsWith("soixante-")) {
          const tail = compNorm.replace(/^soixante-(?:et-)?/, "");
          val = 60 + (FRENCH_NUMBER_WORDS[tail] || 0);
        } else {
          const parts = compNorm.split("-");
          const tens = FRENCH_NUMBER_WORDS[parts[0]] || 0;
          const unit = FRENCH_NUMBER_WORDS[parts[parts.length - 1]] || 0;
          val = tens + unit;
        }
      }
      if (val > 0) {
        const hasCompound = sourceFullClean.includes(cleanText(compNorm));
        const hasDigit = sourceNumericClean.includes(String(val));
        if (!hasCompound && !hasDigit) {
          segmentHadAlert = true;
          alerts.push({
            id: `alert-wordnum-${index}-${compNorm}`,
            category: "chiffre",
            severity: "warning",
            segmentIndex: index + 1,
            segmentId: seg.id,
            term: comp,
            explanation: `Le nombre composé « ${comp} » (${val}) ne figure pas dans la source.`,
            suggestedAction: "Validez la conformité de ce montant avec l'article d'origine.",
          });
        }
      }
    }

    const tokens = segText.toLowerCase().match(/[\wà-öø-ÿ]+|%/g) || [];
    for (let wi = 0; wi < tokens.length; wi++) {
      const w = tokens[wi];
      if (!w || w === "%" || coveredByCompound.has(w)) continue;
      if ((w === "cent" || w === "cents") && tokens[wi - 1] === "pour") continue;

      if (w === "un" || w === "une") {
        const next = tokens[wi + 1] || "";
        const next2 = tokens[wi + 2] || "";
        const isPourCent = next === "pour" && (next2 === "cent" || next2 === "cents");
        const isUnitOrMultiplier = isPourCent || UN_QUANTITY_UNIT_WORDS.has(next);
        if (!isUnitOrMultiplier) {
          continue;
        }
        if (!isUnQuantityCorroborated(next, isPourCent, sourceNumericClean)) {
          segmentHadAlert = true;
          alerts.push({
            id: `alert-wordnum-${index}-${w}`,
            category: "chiffre",
            severity: "warning",
            segmentIndex: index + 1,
            segmentId: seg.id,
            term: w,
            explanation: `Le nombre en toutes lettres « ${w} » (1) ne figure pas textuellement dans la source.`,
            suggestedAction: "Validez la conformité de ce montant avec l'article d'origine.",
          });
        }
        continue;
      }

      if (FRENCH_NUMBER_WORDS[w] !== undefined && w.length > 2) {
        const val = FRENCH_NUMBER_WORDS[w];
        const cleanWord = cleanText(w);
        let hasWord: boolean;
        if (cleanWord === "million" || cleanWord === "millions") {
          hasWord = /\bmillions?\b/.test(sourceFullClean);
        } else if (cleanWord === "milliard" || cleanWord === "milliards") {
          hasWord = /\bmilliards?\b/.test(sourceFullClean);
        } else if (cleanWord === "cent" || cleanWord === "cents") {
          hasWord = /\bcents?\b/.test(sourceFullClean);
        } else {
          hasWord = sourceFullClean.includes(cleanWord);
        }
        const hasDigit = sourceNumericClean.includes(String(val));
        if (!hasWord && !hasDigit) {
          segmentHadAlert = true;
          alerts.push({
            id: `alert-wordnum-${index}-${w}`,
            category: "chiffre",
            severity: "warning",
            segmentIndex: index + 1,
            segmentId: seg.id,
            term: w,
            explanation: `Le nombre en toutes lettres « ${w} » (${val}) ne figure pas textuellement dans la source.`,
            suggestedAction: "Validez la conformité de ce montant avec l'article d'origine.",
          });
        }
      }
    }

    // 3. Détection des dates et mois
    for (const month of MONTH_NAMES) {
      if (cleanText(segText).includes(month) && !sourceFullClean.includes(month)) {
        segmentHadAlert = true;
        alerts.push({
          id: `alert-month-${index}-${month}`,
          category: "date",
          severity: "info",
          segmentIndex: index + 1,
          segmentId: seg.id,
          term: month,
          explanation: `La mention du mois « ${month} » n'est pas corroborée dans l'article source.`,
          suggestedAction: "Assurez-vous que l'événement ou le rapport s'est bien déroulé à cette période.",
        });
      }
    }

    // Détection des années (19xx / 20xx)
    const yearMatches = segText.match(/\b(19\d\d|20\d\d)\b/g) || [];
    for (const yr of yearMatches) {
      if (!sourceFullClean.includes(yr)) {
        segmentHadAlert = true;
        alerts.push({
          id: `alert-year-${index}-${yr}`,
          category: "date",
          severity: "warning",
          segmentIndex: index + 1,
          segmentId: seg.id,
          term: yr,
          explanation: `L'année « ${yr} » n'est pas mentionnée dans la source.`,
          suggestedAction: "Confirmez la chronologie auprès de la source originale.",
        });
      }
    }

    // 4. Sigles institutionnels français / européens (INSEE, BCE, SMIC, etc.)
    const acronymMatches = segText.match(/\b[A-Z]{2,8}\b/g) || [];
    for (const acronym of acronymMatches) {
      if (
        FRENCH_INSTITUTIONAL_ACRONYMS.has(acronym) &&
        !sourceFullClean.includes(cleanText(acronym))
      ) {
        segmentHadAlert = true;
        alerts.push({
          id: `alert-acronym-${index}-${acronym}`,
          category: "entite",
          severity: "warning",
          segmentIndex: index + 1,
          segmentId: seg.id,
          term: acronym,
          explanation: `L'organisme ou sigle « ${acronym} » n'apparaît pas dans la dépêche source.`,
          suggestedAction: "Vérifiez si cet organisme est bien mentionné dans les faits source.",
        });
      }
    }

    // 5. Détection des citations entre guillemets
    const quoteMatches = segText.match(/(?:«([^»]+)»|"([^"]+)")/g) || [];
    for (const q of quoteMatches) {
      const cleanQuote = cleanText(q.replace(/[«»"]/g, "").trim()).replace(/[.,;:!?…]+$/g, "").trim();
      if (cleanQuote.length > 5 && !sourceFullClean.includes(cleanQuote)) {
        segmentHadAlert = true;
        alerts.push({
          id: `alert-quote-${index}-${cleanQuote.slice(0, 10)}`,
          category: "citation",
          severity: "warning",
          segmentIndex: index + 1,
          segmentId: seg.id,
          term: q,
          explanation: `La citation ${q} ne correspond pas exactement à une phrase de la dépêche source.`,
          suggestedAction: "En journalisme, une citation entre guillemets doit être textuellement exacte. Vérifiez la formulation d'origine.",
        });
      }
    }

    if (!segmentHadAlert) {
      verifiedCount++;
    }
  });

  return {
    alerts,
    totalAlerts: alerts.length,
    verifiedSegmentsCount: verifiedCount,
    totalSegmentsCount: segments.length,
    disclaimer: fr.editorial.disclaimer,
  };
}

// ============================================================================
// P1-B: Script Quality Engine & Fact-Grounded Fallback
// ============================================================================

const QUALITY_STOP_WORDS = new Set([
  "avec", "pour", "dans", "sans", "sous", "entre", "vers", "chez", "selon", "apres", "avant",
  "pendant", "depuis", "contre", "mais", "donc", "alors", "ainsi", "comme", "cette", "ceux",
  "celles", "leur", "leurs", "nous", "vous", "elles", "plus", "moins", "tres", "bien", "fait",
  "sont", "etait", "seront", "etre", "avoir", "peut", "doit", "faut", "reste", "sujet", "dossier",
  "point", "quelles", "quels", "quelle", "quel", "touche", "directement", "decisif", "journal",
  "autorites", "poursuivent", "suivi", "situation", "prochaines", "etapes", "connues", "encore",
  "france", "aujourd", "aujourdhui", "direct", "impact", "consequence", "information", "retenir",
]);

const VAGUE_EVALUATIVE_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bincroyable(?:ment)?\b/i, label: "incroyable" },
  { pattern: /\benorme(?:s|ment)?\b/i, label: "énorme" },
  { pattern: /\bcatastrophique(?:s|ment)?\b/i, label: "catastrophique" },
  { pattern: /\brevolutionnaire(?:s)?\b/i, label: "révolutionnaire" },
  { pattern: /\bspectaculaire(?:s|ment)?\b/i, label: "spectaculaire" },
  { pattern: /\bhistorique(?:s|ment)?\b/i, label: "historique" },
  { pattern: /\bmassif(?:s|ve|ves|vement)?\b/i, label: "massif" },
  { pattern: /\bdramatique(?:s|ment)?\b/i, label: "dramatique" },
  { pattern: /\bchoquant(?:e|es|s)?\b/i, label: "choquant" },
  { pattern: /\bbouleversant(?:e|es|s)?\b/i, label: "bouleversant" },
  { pattern: /\bsans\s+precedent\b/i, label: "sans précédent" },
  { pattern: /\btres\s+important(?:e|es|s)?\b/i, label: "très important" },
  { pattern: /\bbeaucoup\s+de\s+gens\b/i, label: "beaucoup de gens" },
  { pattern: /\btout\s+le\s+monde\s+sait\b/i, label: "tout le monde sait" },
  { pattern: /\bde\s+nombreux\s+observateurs\b/i, label: "de nombreux observateurs" },
  { pattern: /\bcertains\s+experts\b/i, label: "certains experts" },
  { pattern: /\bfou\b|\bdingue\b/i, label: "familier/sensationnaliste" },
  { pattern: /\bprobablement\b|\bsans\s+doute\b|\bevidemment\b/i, label: "spéculation" },
];

const ROBOTIC_INTRO_REGEX =
  /^(?:bonjour(?:\s+a\s+tous)?|bienvenue|dans\s+cette\s+video|voici\s+(?:les\s+\d+\s+informations?|l['’]actualite|notre\s+sujet)|aujourd['’]hui,?\s+nous\s+allons)\b/i;

const CLICKBAIT_REGEX =
  /(?:vous\s+n['’]allez\s+pas\s+croire|ce\s+que\s+personne\s+ne\s+vous\s+dit|scandale\s+cache|la\s+verite\s+choquante)/i;

const FILLER_TRANSITION_REGEX =
  /\b(?:en\s+effet|par\s+ailleurs|il\s+est\s+a\s+noter\s+que|il\s+convient\s+de\s+noter\s+que|a\s+cet\s+egard|de\s+surcroit|force\s+est\s+de\s+constater\s+que)\b/i;

function extractSignificantTokens(text: string): string[] {
  return cleanText(text)
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 4 && !QUALITY_STOP_WORDS.has(t));
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function cleanSpokenLine(raw: string, maxWords = 14): string {
  const cleaned = (raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:voici\s+les\s+\d+\s+informations?[^:]*[:\-]\s*|bonjour(?:\s+à\s+tous)?[.,!\s-]*|bienvenue[.,!\s-]*|dans\s+cette\s+vidéo[.,!\s-]*)/i, "")
    .replace(/\b(?:en effet|par ailleurs|il est à noter que|à cet égard|de surcroît)\b[,:\s]*/gi, " ")
    .replace(/^[,;:\-–—\s]+/, "")
    .replace(/\s+([.,])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return trimFrenchSentenceSafely(cleaned, maxWords, { softSlack: 6, minWords: 7 });
}

/**
 * Hardcoded boilerplate/filler phrases that add zero sourced factual substance
 * and must be blocked during generation and penalized in quality scoring.
 */
export const GENERIC_BOILERPLATE_FILLER_REGEX =
  /\b(?:un\s+exemple\s+concret\s+de(?:\s+politique\s+economique)?|politique\s+economique\s+au\s+service\s+des\s+metiers\s+traditionnels|illustre\s+(?:parfaitement|bien)\s+(?:l['’]importance|les\s+enjeux)|montre\s+(?:a\s+quel\s+point|combien)\s+[\w\s'-]{0,30}\s+important|s['’]inscrit\s+dans\s+une\s+dynamique\s+plus\s+large)\b/i;

const ANTI_REP_FRENCH_STOPWORDS = new Set([
  "les", "des", "une", "pour", "par", "dans", "sur", "avec", "sans", "sous", "entre",
  "vers", "chez", "plus", "moins", "tres", "bien", "tout", "tous", "toute", "toutes",
  "est", "sont", "etait", "etaient", "sera", "seront", "etre", "avoir", "ont", "aux",
  "que", "qui", "quoi", "dont", "ou", "mais", "donc", "car", "ni", "or", "ce", "cet",
  "cette", "ces", "son", "sa", "ses", "leur", "leurs", "nos", "vos", "notre", "votre",
  "ici", "comme", "aussi", "encore", "deja", "meme", "autre", "autres", "peut", "doit",
  "fait", "faits", "apres", "avant", "depuis", "pendant", "contre", "alors", "ainsi",
]);

function normalizeAntiRepTokens(text: string, stripStopWords = true): string[] {
  const cleaned = cleanText(text || "");
  if (!cleaned) return [];
  const raw = cleaned.split(/\s+/).filter(Boolean);
  if (!stripStopWords) return raw;
  return raw.filter((tok) => tok.length >= 3 && !ANTI_REP_FRENCH_STOPWORDS.has(tok));
}

export function computeContentWordOverlap(a: string, b: string): number {
  const setA = new Set(normalizeAntiRepTokens(a, true));
  const setB = new Set(normalizeAntiRepTokens(b, true));
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const tok of setA) {
    if (setB.has(tok)) shared += 1;
  }
  return shared / Math.min(setA.size, setB.size);
}

export function computeContentWordJaccard(a: string, b: string): number {
  const setA = new Set(normalizeAntiRepTokens(a, true));
  const setB = new Set(normalizeAntiRepTokens(b, true));
  if (setA.size === 0 || setB.size === 0) return 0;
  let shared = 0;
  for (const tok of setA) {
    if (setB.has(tok)) shared += 1;
  }
  const unionSize = setA.size + setB.size - shared;
  return unionSize === 0 ? 0 : shared / unionSize;
}

export function hasRepeatedNgram(a: string, b: string, n = 4): boolean {
  const wordsA = normalizeAntiRepTokens(a, false);
  const wordsB = normalizeAntiRepTokens(b, false);
  if (wordsA.length < n || wordsB.length < n) return false;
  const ngramsA = new Set<string>();
  for (let i = 0; i + n <= wordsA.length; i += 1) {
    ngramsA.add(wordsA.slice(i, i + n).join(" "));
  }
  for (let j = 0; j + n <= wordsB.length; j += 1) {
    if (ngramsA.has(wordsB.slice(j, j + n).join(" "))) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if `candidate` duplicates `reference` via >= `overlapThreshold`
 * normalized content-word overlap or a repeated `ngramSize`+-word phrase.
 *
 * Uses Jaccard (`shared / |A ∪ B|`) by default so distinct story beats sharing
 * a few topical entity words are not falsely dropped, and `"min"` (`shared / min(|A|, |B|)`)
 * when checking whether a short subtitle is echoed verbatim inside a longer card.
 */
export function isRedundantEditorialText(
  candidate: string,
  reference: string,
  options: { overlapThreshold?: number; ngramSize?: number; overlapMetric?: "jaccard" | "min" } = {}
): boolean {
  const a = (candidate || "").trim();
  const b = (reference || "").trim();
  if (!a || !b) return false;
  const overlapThreshold = options.overlapThreshold ?? 0.5;
  const ngramSize = options.ngramSize ?? 4;
  const overlapMetric = options.overlapMetric ?? "jaccard";
  if (cleanText(a) === cleanText(b)) return true;
  if (hasRepeatedNgram(a, b, ngramSize)) return true;
  const toksA = normalizeAntiRepTokens(a, true);
  const toksB = normalizeAntiRepTokens(b, true);
  if (toksA.length >= 3 && toksB.length >= 3) {
    const score =
      overlapMetric === "min"
        ? computeContentWordOverlap(a, b)
        : computeContentWordJaccard(a, b);
    if (score >= overlapThreshold) return true;
  }
  return false;
}

/**
 * Resolves a lower-viewport editorial card headline that never echoes the active
 * spoken caption/subtitle verbatim (>= 50% content-word overlap or 4+-gram).
 */
export function resolveNonRedundantLowerCardText(params: {
  activeCaption: string;
  distinctCandidates?: Array<string | undefined | null>;
  fallbackLabel?: string;
}): string | null {
  const caption = (params.activeCaption || "").trim();
  const candidates = (params.distinctCandidates || [])
    .map((c) => (c || "").trim())
    .filter((c) => c.length > 0 && !GENERIC_BOILERPLATE_FILLER_REGEX.test(cleanText(c)));

  for (const cand of candidates) {
    if (
      !caption ||
      !isRedundantEditorialText(cand, caption, {
        overlapThreshold: 0.5,
        ngramSize: 4,
        overlapMetric: "min",
      })
    ) {
      return cand;
    }
  }

  const label = (params.fallbackLabel || "").trim();
  if (
    label &&
    (!caption ||
      !isRedundantEditorialText(label, caption, {
        overlapThreshold: 0.5,
        ngramSize: 4,
        overlapMetric: "min",
      }))
  ) {
    return label;
  }
  return null;
}

/**
 * Drops generated beats that contain generic boilerplate filler or repeat an earlier
 * beat in the same story (>= 50% content-word overlap or repeated 4+-gram).
 */
export function deduplicateEditorialBeats(
  segments: SegmentType[],
  options: { overlapThreshold?: number; ngramSize?: number } = {}
): SegmentType[] {
  const kept: SegmentType[] = [];
  const keptTexts: string[] = [];
  for (const seg of segments || []) {
    const txt = (seg.text || seg.texts?.[0]?.displayText || seg.texts?.[0]?.text || "").trim();
    if (!txt) continue;
    if (GENERIC_BOILERPLATE_FILLER_REGEX.test(cleanText(txt))) {
      continue;
    }
    const isDup = keptTexts.some((prev) =>
      isRedundantEditorialText(txt, prev, {
        overlapThreshold: options.overlapThreshold ?? 0.5,
        ngramSize: options.ngramSize ?? 4,
      })
    );
    if (isDup) continue;
    kept.push(seg);
    keptTexts.push(txt);
  }
  return kept;
}

export interface EvaluateScriptQualityOptions {
  isSensitive?: boolean;
  maxWordsPerSentence?: number;
  targetDurationSec?: number;
  broadcastStyle?: string;
  sourceCount?: number;
}

export function evaluateScriptQuality(
  segments: SegmentType[],
  sourceArticle?: ArticleSourceData,
  sourceFacts?: PersistedExtractedFact[],
  options: EvaluateScriptQualityOptions = {}
): ScriptQualityCheck {
  const segmentTexts = (segments || [])
    .map((s) => (s.text || s.texts?.[0]?.displayText || s.texts?.[0]?.text || "").trim())
    .filter(Boolean);

  if (segmentTexts.length === 0) {
    return {
      hookStrength: 0,
      factualDensity: 0,
      unsupportedClaims: 0,
      vagueLanguage: 0,
      readability: 0,
      contextCoverage: 0,
      warnings: ["Le script ne contient aucune séquence de narration exploitable."],
    };
  }

  const maxWords = options.maxWordsPerSentence ?? 15;
  const factsText = (sourceFacts || [])
    .map((f) =>
      [f.fact, f.who, f.where, f.when, f.date, f.number, ...(f.numbers || []), f.quote]
        .filter(Boolean)
        .join(" ")
    )
    .join(" ");
  const sourceCombined = `${sourceArticle?.title || ""} ${sourceArticle?.content || ""} ${sourceArticle?.publisher || ""} ${sourceArticle?.pubdate || ""} ${factsText}`.trim();
  const sourceClean = cleanText(sourceCombined);
  const sourceTokenSet = new Set(extractSignificantTokens(sourceCombined));
  const hasSourceGround = sourceClean.length > 0;

  // 1. Hook strength (segment 0)
  const hookRaw = segmentTexts[0];
  const hookClean = cleanText(hookRaw);
  const hookWords = hookRaw.split(/\s+/).filter(Boolean);
  let hookScore = 55;
  if (hookWords.length >= 4 && hookWords.length <= 15) {
    hookScore += 18;
  } else {
    hookScore -= hookWords.length > 15 ? 25 : 20;
  }
  if (/\d/.test(hookRaw)) {
    hookScore += 15;
  } else if (/\b[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]{2,}\b/.test(hookRaw.slice(1))) {
    hookScore += 10;
  }
  if (
    sourceTokenSet.size > 0 &&
    extractSignificantTokens(hookRaw).some((tok) => sourceTokenSet.has(tok))
  ) {
    hookScore += 12;
  }
  if (ROBOTIC_INTRO_REGEX.test(hookClean)) {
    hookScore -= 45;
  }
  if (CLICKBAIT_REGEX.test(hookClean)) {
    hookScore -= 45;
  }
  const hookVagueHit = VAGUE_EVALUATIVE_PATTERNS.some(
    ({ pattern }) => pattern.test(hookClean) && !pattern.test(sourceClean)
  );
  if (hookVagueHit) {
    hookScore -= 20;
  }
  const hookStrength = clampScore(hookScore);

  // 2. Unsupported claims (cross-checked via verifyScriptAgainstSource + lexical fact grounding)
  let unsupportedClaims = 0;
  if (hasSourceGround) {
    const report = verifyScriptAgainstSource(segments, sourceArticle, sourceFacts);
    unsupportedClaims += report.alerts.filter((a) => a.severity === "warning").length;

    segmentTexts.forEach((segText, idx) => {
      const segClean = cleanText(segText);
      const isNonSensitiveClosingQuestion =
        idx === segmentTexts.length - 1 && !options.isSensitive && /\?\s*$/.test(segText);
      const isEmptyFutureDisclaimer = /prochaines etapes ne sont pas encore connues/i.test(segClean);
      if (isNonSensitiveClosingQuestion || isEmptyFutureDisclaimer) {
        return;
      }
      const textWithoutDisclaimer = segText
        .replace(/cette information n['’]a pas [ée]t[ée] v[ée]rifi[ée]e de mani[èe]re ind[ée]pendante\.?/gi, "")
        .trim();
      if (!textWithoutDisclaimer) {
        return;
      }
      const sigTokens = extractSignificantTokens(textWithoutDisclaimer);
      if (sigTokens.length >= 3) {
        const overlapCount = sigTokens.filter((t) => sourceTokenSet.has(t)).length;
        if (overlapCount === 0) {
          unsupportedClaims += 1;
        }
      }
    });
  }

  // 3. Vague / unattributed evaluative language
  let vagueLanguage = 0;
  const matchedVagueLabels: string[] = [];
  for (const segText of segmentTexts) {
    const segClean = cleanText(segText);
    for (const { pattern, label } of VAGUE_EVALUATIVE_PATTERNS) {
      if (pattern.test(segClean) && (!hasSourceGround || !pattern.test(sourceClean))) {
        vagueLanguage += 1;
        if (!matchedVagueLabels.includes(label)) {
          matchedVagueLabels.push(label);
        }
      }
    }
  }

  // 4. Factual density
  let denseSegmentCount = 0;
  for (const segText of segmentTexts) {
    const hasNumberOrDate = /\b\d+(?:[.,]\d+)?\b/.test(segText);
    const hasAcronymOrProperEntity =
      /\b[A-Z]{2,8}\b/.test(segText) ||
      /\b[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]{2,}\b/.test(segText.slice(1));
    const sigTokens = extractSignificantTokens(segText);
    const groundedMatches = hasSourceGround
      ? sigTokens.filter((t) => sourceTokenSet.has(t)).length
      : sigTokens.length >= 2
        ? 2
        : 0;
    if (hasNumberOrDate || (hasAcronymOrProperEntity && sigTokens.length >= 2) || groundedMatches >= 2) {
      denseSegmentCount += 1;
    }
  }
  const baseDensity = (denseSegmentCount / segmentTexts.length) * 100;
  const factualDensity = clampScore(baseDensity - unsupportedClaims * 18 - vagueLanguage * 6);

  // 5. Readability (short spoken French sentences, 1 idea/sentence, zero filler transitions)
  let readabilityScore = 100;
  let longSentenceCount = 0;
  let fillerCount = 0;
  let boilerplateCount = 0;
  for (const segText of segmentTexts) {
    const segClean = cleanText(segText);
    const subSentences = segText
      .split(/[.!?;]+/)
      .map((s) => s.trim())
      .filter((s) => s.split(/\s+/).filter(Boolean).length >= 2);
    for (const sub of subSentences) {
      const subWords = sub.split(/\s+/).filter(Boolean);
      if (subWords.length > maxWords + 5) {
        longSentenceCount += 1;
        readabilityScore -= subWords.length > 26 ? 20 : 10;
      }
    }
    if (subSentences.length >= 4 || (segText.match(/,/g) || []).length >= 4) {
      readabilityScore -= 10;
    }
    if (FILLER_TRANSITION_REGEX.test(segClean)) {
      fillerCount += 1;
      readabilityScore -= 15;
    }
    if (GENERIC_BOILERPLATE_FILLER_REGEX.test(segClean)) {
      fillerCount += 1;
      boilerplateCount += 1;
      readabilityScore -= 24;
    }
    if (ROBOTIC_INTRO_REGEX.test(segClean)) {
      readabilityScore -= 20;
    }
  }

  // Penalize verbatim repetition across segments (>= 50% content-word overlap or shared 4-word phrase)
  let verbatimRepetitionPairs = 0;
  for (let i = 0; i < segmentTexts.length; i += 1) {
    for (let j = i + 1; j < segmentTexts.length; j += 1) {
      if (isRedundantEditorialText(segmentTexts[i], segmentTexts[j], { overlapThreshold: 0.5, ngramSize: 4 })) {
        verbatimRepetitionPairs += 1;
        readabilityScore -= 18;
      }
    }
  }
  const readability = clampScore(readabilityScore);

  // 6. Context coverage (early source/timeframe + concrete ending/viewer impact)
  const openingWindow = cleanText(segmentTexts.slice(0, 2).join(" "));
  const closingWindow = cleanText(segmentTexts.slice(-2).join(" "));
  const hasEarlySourceOrActor =
    /\b(?:selon|d['’]apres|annonce|publie|confirme|indique|adopte|insee|bce|etat|gouvernement|parlement|commission|ministere|cour|tribunal|agence)\b/i.test(
      openingWindow
    ) ||
    (sourceFacts || []).some(
      (f) => Boolean(f.who && openingWindow.includes(cleanText(f.who)))
    ) ||
    Boolean(
      sourceArticle?.publisher &&
        openingWindow.includes(cleanText(sourceArticle.publisher.split(/\s+/)[0] || ""))
    );
  const hasEarlyTimeframe =
    /\b(?:19\d\d|20\d\d|aujourd['’]hui|hier|cette semaine|ce mois|ce matin|desormais|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\b/i.test(
      openingWindow
    ) ||
    (sourceFacts || []).some(
      (f) =>
        Boolean(f.when && openingWindow.includes(cleanText(f.when))) ||
        Boolean(f.date && openingWindow.includes(cleanText(f.date)))
    );

  const hasConcreteEnding =
    /\b(?:menage|menages|facture|pouvoir d['’]achat|citoyen|usager|francais|france|budget|tarif|salarie|impot|prix|logement|emploi|sante|ecole|transport|impact|consequence|suivi|autorites|mesure|entree en vigueur|calendrier|etapes)\b/i.test(
      closingWindow
    ) ||
    (segmentTexts.length >= 2 &&
      !options.isSensitive &&
      /\?\s*$/.test(segmentTexts[segmentTexts.length - 1]) &&
      extractSignificantTokens(segmentTexts[segmentTexts.length - 1]).some((t) =>
        sourceTokenSet.has(t)
      ));

  const earlyPts =
    hasEarlySourceOrActor && hasEarlyTimeframe
      ? 50
      : hasEarlySourceOrActor || hasEarlyTimeframe
        ? 30
        : 10;
  const endingPts = hasConcreteEnding ? 50 : 20;
  const contextCoverage = clampScore(earlyPts + endingPts);

  const totalSpokenWords = segmentTexts
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
  const resolvedTargetSec =
    typeof options.targetDurationSec === "number" && options.targetDurationSec > 0
      ? options.targetDurationSec
      : options.broadcastStyle === "ONE_MINUTE_BRIEF"
        ? 60
        : undefined;
  const estimatedDurationSec = totalSpokenWords / 2.4;
  let durationShortfallPenalty = 0;
  if (resolvedTargetSec && estimatedDurationSec < resolvedTargetSec - 8) {
    const shortfallRatio = Math.max(
      0,
      Math.min(1, (resolvedTargetSec - estimatedDurationSec) / resolvedTargetSec)
    );
    durationShortfallPenalty = Math.round(shortfallRatio * 55);
  }
  const isSingleSourceOneMinBrief =
    (options.broadcastStyle === "ONE_MINUTE_BRIEF" || resolvedTargetSec === 60) &&
    typeof options.sourceCount === "number" &&
    options.sourceCount <= 1;
  const singleSourcePenalty = isSingleSourceOneMinBrief ? 12 : 0;

  const adjustedFactualDensity = clampScore(
    factualDensity - Math.round(durationShortfallPenalty * 0.6) - singleSourcePenalty
  );
  const adjustedContextCoverage = clampScore(
    contextCoverage - durationShortfallPenalty - singleSourcePenalty
  );
  const adjustedHookStrength = clampScore(
    hookStrength - Math.round(durationShortfallPenalty * 0.25)
  );

  // 7. Actionable French editorial warnings
  const warnings: string[] = [];
  if (durationShortfallPenalty > 0 && resolvedTargetSec) {
    warnings.push(
      `Durée nettement inférieure à la cible (~${Math.round(estimatedDurationSec)} s / ${totalSpokenWords} mots pour ${resolvedTargetSec} s) : enrichissez avec des faits ou réactions sourcés.`
    );
  }
  if (isSingleSourceOneMinBrief) {
    warnings.push(
      "Source unique sur un brief 60 s : ajoutez au moins une source secondaire corroborante (avis, réaction ou contexte)."
    );
  }
  if (unsupportedClaims > 0) {
    warnings.push(
      `${unsupportedClaims} affirmation(s), chiffre(s) ou entité(s) non corroboré(s) par les faits sources.`
    );
  }
  if (vagueLanguage > 0) {
    warnings.push(
      `Langage vague ou évaluatif non sourcé (${vagueLanguage} occurrence(s) : ${matchedVagueLabels.slice(0, 3).join(", ")}).`
    );
  }
  if (boilerplateCount > 0) {
    warnings.push(
      `Formule de remplissage générique détectée (${boilerplateCount} occurrence(s)) : remplacez par un fait ou une réaction sourcée.`
    );
  }
  if (verbatimRepetitionPairs > 0) {
    warnings.push(
      `Répétition détectée entre séquences (${verbatimRepetitionPairs} paire(s) quasi identique(s)).`
    );
  }
  if (adjustedHookStrength < 60) {
    warnings.push(
      "Accroche d'ouverture à renforcer : formulez un fait concret en 15 mots max, sans formule générique ni sensationnalisme."
    );
  }
  if (adjustedFactualDensity < 50) {
    warnings.push(
      "Densité factuelle faible : ancrez chaque séquence sur un chiffre, un acteur ou un lieu tiré des faits vérifiés."
    );
  }
  if (readability < 65) {
    warnings.push(
      `Lisibilité orale perfectible (${longSentenceCount} phrase(s) longue(s), ${fillerCount} transition(s) creuse(s)) : visez 1 idée et 14 mots max par phrase.`
    );
  }
  if (adjustedContextCoverage < 60) {
    warnings.push(
      "Couverture de contexte insuffisante : précisez la source ou la période dès l'ouverture et la portée concrète en clôture."
    );
  }

  return {
    hookStrength: adjustedHookStrength,
    factualDensity: adjustedFactualDensity,
    unsupportedClaims,
    vagueLanguage,
    readability,
    contextCoverage: adjustedContextCoverage,
    warnings,
  };
}

export interface FactGroundedFallbackScript {
  hook: string;
  quoi: string;
  pourquoi: string;
  pourLaFrance: string;
  flashLines: [string, string];
  closing: string;
  sectionLines: [string, string, string, string];
  quality: ScriptQualityCheck;
}

export function buildFactGroundedFallbackScript(params: {
  title: string;
  facts: PersistedExtractedFact[];
  sourceArticle?: ArticleSourceData;
  isSensitive?: boolean;
  teaseStoryTitle?: string;
}): FactGroundedFallbackScript {
  const { title, facts, sourceArticle, isSensitive = false, teaseStoryTitle } = params;
  const safeFacts = (facts || []).filter((f) => Boolean(f?.fact && f.fact.trim()));

  const tokenOverlapRatio = (a: string, b: string): number => {
    const tokensA = new Set(
      cleanText(a)
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3)
    );
    const tokensB = new Set(
      cleanText(b)
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3)
    );
    if (tokensA.size === 0 || tokensB.size === 0) return 0;
    let intersection = 0;
    tokensA.forEach((t) => {
      if (tokensB.has(t)) intersection += 1;
    });
    const union = new Set([...tokensA, ...tokensB]).size;
    return union === 0 ? 0 : intersection / union;
  };

  const isNearDuplicate = (candidate: string, against: string[]): boolean => {
    const cleanCand = cleanText(candidate);
    if (!cleanCand) return true;
    return against.some((existing) => {
      const cleanEx = cleanText(existing);
      if (!cleanEx) return false;
      if (cleanCand === cleanEx) return true;
      return tokenOverlapRatio(cleanCand, cleanEx) >= 0.72;
    });
  };

  const formatGroundedSentence = (
    factItem: PersistedExtractedFact | undefined,
    fallbackText: string,
    maxWords = 14
  ): string => {
    if (!factItem) {
      return fallbackText ? cleanSpokenLine(fallbackText, maxWords) : "";
    }
    const baseFact = factItem.fact.trim();
    const baseClean = cleanText(baseFact);
    let enriched = baseFact;
    if (factItem.who && !baseClean.includes(cleanText(factItem.who))) {
      enriched = `Selon ${factItem.who}, ${baseFact.charAt(0).toLowerCase()}${baseFact.slice(1)}`;
    }
    if (factItem.when && !cleanText(enriched).includes(cleanText(factItem.when))) {
      const candidate = `${enriched.replace(/[.?!]+$/, "")} (${factItem.when}).`;
      if (candidate.split(/\s+/).length <= maxWords) {
        enriched = candidate;
      }
    }
    return cleanSpokenLine(enriched, maxWords) || cleanSpokenLine(baseFact, maxWords);
  };

  const usedFactIndexes = new Set<number>();
  const usedNonHookTexts: string[] = [];

  // WHAT_HAPPENED states the main verified fact in full
  const quoiFactIdx = safeFacts.length > 0 ? 0 : -1;
  const quoi =
    quoiFactIdx >= 0
      ? formatGroundedSentence(safeFacts[quoiFactIdx], title, 14)
      : cleanSpokenLine(title, 14);
  if (quoiFactIdx >= 0) usedFactIndexes.add(quoiFactIdx);
  if (quoi) usedNonHookTexts.push(quoi);

  const pickUnusedFactIndex = (
    predicate?: (f: PersistedExtractedFact, idx: number) => boolean
  ): number => {
    for (let i = 0; i < safeFacts.length; i++) {
      if (usedFactIndexes.has(i)) continue;
      const candidateFact = safeFacts[i];
      if (predicate && !predicate(candidateFact, i)) continue;
      const formatted = formatGroundedSentence(candidateFact, "", 14);
      if (!formatted || isNearDuplicate(formatted, usedNonHookTexts)) continue;
      return i;
    }
    return -1;
  };

  // WHY_HOW uses a distinct unused fact (never repeats quoi)
  const pourquoiIdx = pickUnusedFactIndex();
  const pourquoi =
    pourquoiIdx >= 0 ? formatGroundedSentence(safeFacts[pourquoiIdx], "", 14) : "";
  if (pourquoiIdx >= 0 && pourquoi) {
    usedFactIndexes.add(pourquoiIdx);
    usedNonHookTexts.push(pourquoi);
  }

  // CONCRETE_IMPACT uses another distinct unused fact (never repeats quoi/pourquoi)
  const pourLaFranceIdx = pickUnusedFactIndex();
  const pourLaFrance =
    pourLaFranceIdx >= 0
      ? formatGroundedSentence(safeFacts[pourLaFranceIdx], "", 14)
      : "";
  if (pourLaFranceIdx >= 0 && pourLaFrance) {
    usedFactIndexes.add(pourLaFranceIdx);
    usedNonHookTexts.push(pourLaFrance);
  }

  // CLOSING only if an unused fact provides a concrete pending deadline, tradeoff, or next step
  const deadlineOrTradeoffRe =
    /\b(?:d['’]ici|avant|vote|audience|reunion|sommet|echeance|calendrier|prevu|attendu|a\s+partir\s+du|en\s+attente|a\s+confirmer|enquete|provisoire|risque|sans\s+accord|reserve|condition|prochain|etape|suite)\b/i;
  const closingDeadlineIdx = pickUnusedFactIndex((f) =>
    deadlineOrTradeoffRe.test(cleanText(f.fact))
  );
  const closingIdx =
    closingDeadlineIdx >= 0
      ? closingDeadlineIdx
      : safeFacts.length >= 4
        ? pickUnusedFactIndex()
        : -1;
  const closing =
    closingIdx >= 0 ? formatGroundedSentence(safeFacts[closingIdx], "", 14) : "";
  if (closingIdx >= 0 && closing) {
    usedFactIndexes.add(closingIdx);
    usedNonHookTexts.push(closing);
  }

  // HOOK teasers the main fact/topic without identical duplication or >= 0.72 overlap with WHAT_HAPPENED
  const safeTopic = extractSafeTopicTitle(title);
  const primaryFact = safeFacts[0];
  const hookCandidates: string[] = [];

  if (safeTopic) {
    const topicLine = cleanSpokenLine(safeTopic, 11);
    if (topicLine) hookCandidates.push(topicLine);
  }
  if (primaryFact) {
    const shortClause = trimFrenchSentenceSafely(primaryFact.fact, 8, {
      softSlack: 2,
      minWords: 4,
    });
    if (shortClause) hookCandidates.push(shortClause);
    if (primaryFact.number && safeTopic) {
      const numericAngle = cleanSpokenLine(`${safeTopic} : ${primaryFact.number}.`, 11);
      if (numericAngle) hookCandidates.push(numericAngle);
    }
    if (primaryFact.who && safeTopic) {
      const actorAngle = cleanSpokenLine(`${primaryFact.who} : ${safeTopic}.`, 11);
      if (actorAngle) hookCandidates.push(actorAngle);
    }
    const rawPrimary = formatGroundedSentence(primaryFact, title, 14);
    if (rawPrimary) hookCandidates.push(rawPrimary);
  } else {
    const titleFallback = cleanSpokenLine(title, 12);
    if (titleFallback) hookCandidates.push(titleFallback);
  }

  let hook =
    hookCandidates.find(
      (cand) =>
        isCompleteFrenchSentence(cand) &&
        cleanText(cand) !== cleanText(quoi) &&
        tokenOverlapRatio(cand, quoi) < 0.72
    ) ||
    hookCandidates.find(
      (cand) => isCompleteFrenchSentence(cand) && cleanText(cand) !== cleanText(quoi)
    ) ||
    hookCandidates.find((cand) => isCompleteFrenchSentence(cand)) ||
    quoi;

  if (teaseStoryTitle) {
    const hookWords = hook.split(/\s+/).filter(Boolean);
    const shortTopic = extractSafeTopicTitle(teaseStoryTitle)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 4)
      .join(" ");
    if (hookWords.length <= 9 && shortTopic && !endsWithDanglingFrenchWord(shortTopic)) {
      const candidate = cleanSpokenLine(
        `${hook.replace(/[.?!]+$/, "")} — et à suivre : ${shortTopic}.`,
        15
      );
      if (candidate && isCompleteFrenchSentence(candidate)) hook = candidate;
    }
  }

  const secondFlash =
    pourLaFrance ||
    (pourquoi && !isNearDuplicate(pourquoi, [quoi]) ? pourquoi : "");

  const sectionLines: [string, string, string, string] = [
    cleanSpokenLine(hook, 12) || hook,
    pourquoi,
    pourLaFrance,
    closing,
  ];

  const syntheticSegments: SegmentType[] = [quoi, pourquoi, pourLaFrance, closing]
    .filter((txt) => Boolean(txt && txt.trim()))
    .map((txt, idx) => ({
      id: `grounded-${idx + 1}`,
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: txt,
      texts: [{ type: "text", line_id: idx + 1, text: txt }],
    }));

  const quality = evaluateScriptQuality(
    syntheticSegments,
    sourceArticle,
    safeFacts,
    { isSensitive }
  );

  return {
    hook,
    quoi,
    pourquoi,
    pourLaFrance,
    flashLines: [quoi, secondFlash],
    closing,
    sectionLines,
    quality,
  };
}

