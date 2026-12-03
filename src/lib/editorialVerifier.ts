import { ArticleSourceData, PersistedExtractedFact, SegmentType } from "@/types";
import { fr } from "./i18n";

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
  mille: 1000,
  million: 1000000,
  milliards: 1000000000,
};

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

    // 2. Détection des nombres écrits en lettres (ex: douze, vingt)
    const words = segText.toLowerCase().split(/[^\wà-öø-ÿ]+/);
    for (const w of words) {
      if (FRENCH_NUMBER_WORDS[w] !== undefined && w.length > 2) {
        const val = FRENCH_NUMBER_WORDS[w];
        const hasWord = sourceFullClean.includes(cleanText(w));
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
      const cleanQuote = cleanText(q.replace(/[«»"]/g, "").trim());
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
