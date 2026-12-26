/**
 * Mention de transparence — article 50 du règlement (UE) 2024/1689
 * (règlement européen sur l'IA).
 *
 * La mention est calculée dynamiquement à partir des métadonnées réelles
 * du projet, jamais à partir d'une phrase figée :
 * - voix de synthèse : uniquement si un segment porte une piste TTS
 *   mesurée (`audioDuration` / `audioAlignment`) sans `customAudio`
 *   (une voix enregistrée par un humain n'est pas une voix de synthèse) ;
 * - visuels IA : uniquement si l'évaluation des droits médias signale
 *   des segments `isAiReconstruction` (provenance `AI_RECONSTRUCTION`) ;
 * - « vérifié par la rédaction » : uniquement si la relecture humaine
 *   P0-A est terminée (`gate.canExport` / `isApproved` côté export).
 * Si aucun contenu de synthèse n'est détecté, `text` vaut `null` et
 * aucune mention IA n'est affichée : on ne labellise pas un contenu
 * qui n'en contient pas. La mention est informative uniquement :
 * elle ne bloque jamais un export.
 */
import type { ProcessedManuscript } from "@/types";

export interface AiActDisclosureInput {
  hasSyntheticVoice: boolean;
  hasAiVisuals: boolean;
  aiVisualCount?: number;
  humanReviewComplete: boolean;
}

export interface AiActDisclosure {
  text: string | null;
  clauses: string[];
  syntheticVoice: boolean;
  aiVisuals: boolean;
  aiVisualCount: number;
  humanReviewComplete: boolean;
}

export interface AiVisualDetection {
  hasAiVisuals: boolean;
  aiVisualCount: number;
}

/**
 * Détecte une voix de synthèse dans les manuscrits traités : un segment
 * est compté comme voix TTS s'il porte une durée audio mesurée ou un
 * alignement audio, et s'il n'a pas de `customAudio` (voix humaine
 * enregistrée, exclue ici).
 */
export function detectSyntheticVoice(
  manuscripts: ReadonlyArray<ProcessedManuscript> | undefined | null
): boolean {
  if (!Array.isArray(manuscripts)) return false;
  return manuscripts.some((manuscript) =>
    (manuscript?.segments || []).some((segment: ProcessedManuscript["segments"][number]) => {
      if (!segment || segment.customAudio) return false;
      if (typeof segment.audioDuration === "number" && segment.audioDuration > 0) {
        return true;
      }
      const alignment = segment.audioAlignment;
      return Boolean(
        alignment &&
          ((typeof alignment.audioDuration === "number" && alignment.audioDuration > 0) ||
            (Array.isArray(alignment.words) && alignment.words.length > 0))
      );
    })
  );
}

/**
 * Détecte les visuels IA à partir de l'évaluation des droits médias
 * déjà calculée pour l'édition (`mediaRights.segments`, dont chaque
 * entrée porte `isAiReconstruction`).
 */
export function detectAiVisuals(
  mediaRightsSegments:
    | ReadonlyArray<{ isAiReconstruction?: boolean }>
    | undefined
    | null
): AiVisualDetection {
  if (!Array.isArray(mediaRightsSegments)) {
    return { hasAiVisuals: false, aiVisualCount: 0 };
  }
  const aiVisualCount = mediaRightsSegments.filter(
    (segment) => segment?.isAiReconstruction === true
  ).length;
  return { hasAiVisuals: aiVisualCount > 0, aiVisualCount };
}

/**
 * Compose la mention de transparence à partir des seuls signaux
 * constatés. Aucune clause n'est ajoutée pour un contenu absent, et
 * la vérification rédactionnelle n'est affirmée que si la relecture
 * humaine P0-A est terminée.
 */
export function computeAiActDisclosure(input: AiActDisclosureInput): AiActDisclosure {
  const aiVisualCount = Math.max(0, Math.floor(input.aiVisualCount ?? 0));
  const clauses: string[] = [];
  if (input.hasSyntheticVoice) {
    clauses.push("Voix de synthèse générée par IA");
  }
  if (input.hasAiVisuals) {
    clauses.push(
      aiVisualCount > 1
        ? `Reconstitutions visuelles générées par IA (${aiVisualCount} visuels)`
        : "Reconstitution visuelle générée par IA"
    );
  }
  if (clauses.length === 0) {
    return {
      text: null,
      clauses,
      syntheticVoice: false,
      aiVisuals: false,
      aiVisualCount: 0,
      humanReviewComplete: input.humanReviewComplete,
    };
  }
  const verifiedSuffix = input.humanReviewComplete
    ? " — vérifié par la rédaction avant publication."
    : "";
  return {
    text:
      `Contenu généré par IA (article 50 du règlement (UE) 2024/1689) : ` +
      `${clauses.join(" ; ")}${verifiedSuffix}`,
    clauses,
    syntheticVoice: input.hasSyntheticVoice,
    aiVisuals: input.hasAiVisuals,
    aiVisualCount,
    humanReviewComplete: input.humanReviewComplete,
  };
}

/**
 * Première phrase d'un texte, tronquée proprement à la limite de mots
 * si besoin. Sert d'accroche et de résumé court, sans rien inventer :
 * le texte provient du script ou des faits sourcés du projet.
 */
export function extractFirstSentence(raw: string | undefined | null, maxLength = 140): string {
  const cleaned = (raw || "").replace(/\s+/gu, " ").trim();
  if (!cleaned) return "";
  const first = cleaned.split(/(?<=[.!?…])\s+/u)[0] || cleaned;
  if (first.length <= maxLength) return first;
  const truncated = first.slice(0, maxLength);
  const lastSpace = truncated.lastIndexOf(" ");
  return `${(lastSpace > 40 ? truncated.slice(0, lastSpace) : truncated).trim()}…`;
}

/**
 * Attribution « Sources : … — date … » à partir des noms de sources
 * et des dates déjà présents dans les métadonnées du projet.
 * Renvoie "" si aucune source ni date n'est disponible.
 */
export function buildSourceAttribution(
  sources: ReadonlyArray<string> | undefined | null,
  dates: ReadonlyArray<string> | undefined | null
): string {
  const cleanSources = [...new Set((sources || []).map((s) => (s || "").trim()).filter(Boolean))];
  const cleanDates = [...new Set((dates || []).map((d) => (d || "").trim()).filter(Boolean))];
  if (cleanSources.length === 0 && cleanDates.length === 0) return "";
  const sourcePart = cleanSources.length > 0 ? `Sources : ${cleanSources.join(", ")}` : "";
  const datePart = cleanDates.length > 0 ? cleanDates.join(", ") : "";
  return [sourcePart, datePart].filter(Boolean).join(" — ");
}

export interface SocialMetadataPackInput {
  title?: string;
  hook?: string;
  summary?: string;
  caption?: string;
  hashtags?: ReadonlyArray<string>;
  sourceAttribution?: string;
  disclosureText?: string | null;
}

/**
 * Pack réseaux sociaux copiable, en français : titre, accroche, résumé
 * court, description, hashtags, attribution source/date et, le cas
 * échéant, mention de transparence IA. Les champs vides sont omis.
 */
export function buildSocialMetadataPack(input: SocialMetadataPackInput): string {
  const lines: Array<[string, string]> = [
    ["Titre", (input.title || "").trim()],
    ["Accroche", (input.hook || "").trim()],
    ["Résumé", (input.summary || "").trim()],
    ["Description", (input.caption || "").trim()],
    ["Hashtags", (input.hashtags || []).map((tag) => tag.trim()).filter(Boolean).join(" ")],
    ["Source", (input.sourceAttribution || "").trim()],
    ["Mention IA (article 50)", (input.disclosureText || "").trim()],
  ];
  return lines
    .filter(([, value]) => value.length > 0)
    .map(([label, value]) => `${label} : ${value}`)
    .join("\n");
}
