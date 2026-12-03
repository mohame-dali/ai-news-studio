import type {
  ImageBrief,
  ImageBriefMode,
  PersistedExtractedFact,
  SegmentType,
  Tab,
} from "../types/index.ts";
import { evaluateScriptGenerationReadiness } from "./editorialGate.ts";

/**
 * Resolve and normalize the active spoken narration for a segment
 * without reading raw unverified article scrapes or raw YouTube transcripts.
 */
export function getActiveSegmentText(segment: SegmentType | undefined | null): string {
  if (!segment) return "";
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

export function normalizeNarrationForImageBrief(rawText: string): string {
  return (rawText || "")
    .replace(/\[[^\]]{1,48}\]/g, " ")
    .replace(/[«»"“”]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const DEFAULT_FORBIDDEN_ELEMENTS = [
  "texte incrusté dans l'image",
  "fausse étiquette ou tampon d'archive",
  "logo ou filigrane de média d'actualité",
  "visage photoréaliste d'une personnalité non sourcée",
  "chiffres ou graphiques inventés",
];

function inferBriefVisualMode(
  segment: SegmentType,
  narration: string
): ImageBriefMode {
  if (
    segment.scene?.type === "d3-chart" ||
    segment.scene?.type === "big-number" ||
    segment.graphicMode === "number"
  ) {
    return "data_visual";
  }
  if (
    /\b(?:reconstitution|scénario|hypothèse|simulation|crise|incident|infrastructure|frontière|réseau|système)\b/i.test(
      narration
    ) ||
    segment.slotType === "POURQUOI"
  ) {
    return "reconstitution";
  }
  return "illustration";
}

function collectVerifiedEditorialFacts(
  segment: SegmentType,
  tab?: Tab | null
): string[] {
  const lines: string[] = [];
  const beats = segment.editorialBeats || tab?.editorialBeats;
  if (beats?.quoi) lines.push(beats.quoi);
  if (beats?.pourquoi) lines.push(beats.pourquoi);
  if (beats?.pourLaFrance) lines.push(beats.pourLaFrance);

  const verifiedFacts: PersistedExtractedFact[] = tab?.sourceMetadata?.facts || [];
  for (const f of verifiedFacts.slice(0, 3)) {
    if (f?.fact?.trim()) {
      lines.push(f.fact.trim());
    }
  }

  // Only include explicitly verified claims from YouTube dossier (never unreviewed/raw fullText)
  if (tab?.youtubeDossier?.reviewed) {
    for (const c of tab.youtubeDossier.claims || []) {
      if (c.resolution.status === "verified" && c.claimText?.trim()) {
        lines.push(c.claimText.trim());
      }
    }
  }

  return Array.from(new Set(lines)).slice(0, 6);
}

export interface GenerateImageBriefParams {
  segment: SegmentType;
  tab?: Tab | null;
  requireReadyDossier?: boolean;
  customFocus?: string;
}

/**
 * Generate a grounded editorial ImageBrief strictly from verified beats, verified facts,
 * and `getActiveSegmentText(segment)` — never from raw scraped article HTML or unreviewed YouTube transcripts.
 */
export function generateImageBriefFromSegment(
  params: GenerateImageBriefParams
): ImageBrief {
  const { segment, tab, requireReadyDossier = true, customFocus } = params;

  if (requireReadyDossier && tab?.youtubeDossier) {
    const readiness = evaluateScriptGenerationReadiness(tab);
    if (!readiness.canGenerate) {
      throw new Error(
        readiness.blockingReasons[0] ||
          "Brief image bloqué : validez d'abord le dossier documentaire et les affirmations."
      );
    }
  }

  const activeText = getActiveSegmentText(segment);
  const normalizedNarration = normalizeNarrationForImageBrief(activeText);
  const verifiedLines = collectVerifiedEditorialFacts(segment, tab);

  if (!normalizedNarration && verifiedLines.length === 0) {
    throw new Error(
      "Impossible de créer un brief visuel : la narration de la séquence et les repères vérifiés sont vides."
    );
  }

  const visualMode = inferBriefVisualMode(segment, normalizedNarration);
  const subjectBase =
    customFocus?.trim() ||
    normalizedNarration ||
    verifiedLines[0] ||
    "Illustration éditoriale d'actualité";
  const subjectSummary = subjectBase.slice(0, 160);

  const styleDirectives =
    visualMode === "data_visual"
      ? [
          "Composition verticale 9:16 claire et sobre",
          "Esthétique de schéma éditorial sans texte ni chiffres générés",
          "Palette bleu nuit, ardoise et accents or/ambre contrastés",
        ]
      : visualMode === "reconstitution"
        ? [
            "Reconstitution conceptuelle en format vertical 9:16",
            "Lumière journalistique réaliste mais stylisée, sans effet caméra de presse",
            "Aucun texte, panneau lisible, visage identifiable ou logo",
          ]
        : [
            "Illustration éditoriale moderne en format vertical 9:16",
            "Sujet centré avec espace libre en bas pour les sous-titres",
            "Style sobre et informatif, sans texte ni filigrane",
          ];

  const beatHint =
    segment.slotLabel ||
    segment.slotType ||
    (tab?.broadcastCategory ? `${tab.broadcastCategory}` : "SÉQUENCE");

  const scenePrompt = [
    `Illustration éditoriale verticale 9:16 pour un sujet d'actualité (${beatHint})`,
    `Thème : ${subjectSummary}`,
    visualMode === "reconstitution"
      ? "Reconstitution conceptuelle sobre, angle large cinématographique"
      : "Composition épurée et lisible sur mobile, espace négatif en bas de cadre",
    "Sans texte, sans lettres, sans chiffres, sans logo, sans filigrane, sans visages identifiables.",
  ].join(". ");

  const editorialJustification =
    verifiedLines.length > 0
      ? `Brief dérivé du texte actif de la séquence et de ${verifiedLines.length} repère(s) éditorial(aux) vérifié(s).`
      : "Brief dérivé strictement du texte actif de la séquence.";

  return {
    segmentId: String(segment.id),
    visualMode,
    subjectSummary,
    scenePrompt,
    styleDirectives,
    forbiddenElements: [...DEFAULT_FORBIDDEN_ELEMENTS],
    normalizedNarration,
    editorialJustification,
    groundedBeatType: segment.slotType,
    generatedAt: new Date().toISOString(),
  };
}
