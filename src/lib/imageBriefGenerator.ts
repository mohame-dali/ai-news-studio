import type {
  AiVisualStatus,
  AspectRatioPreset,
  ImageBrief,
  ImageBriefMode,
  ImageStylePreset,
  MediaOrientation,
  PersistedExtractedFact,
  SegmentType,
  Tab,
  VisualIntent,
} from "../types/index.ts";
import { evaluateScriptGenerationReadiness } from "./editorialGate.ts";
import { detectNamedPersonLikenessRisk } from "./mediaFit.ts";

export const MANDATORY_RECONSTRUCTION_DISCLOSURE =
  "Reconstitution visuelle générée par IA";

export const MANDATORY_ILLUSTRATION_DISCLOSURE =
  "Illustration générée par IA";

export interface ImageStylePresetDefinition {
  id: ImageStylePreset;
  name: string;
  labelFr: string;
  requiresVisualIntent?: VisualIntent;
  disclosureLabel: string;
  aspectRatio: AspectRatioPreset;
  bottomSafeAreaRatio: number;
  negativeConstraints: string[];
}

export const EDITORIAL_ILLUSTRATION_PRESET: ImageStylePresetDefinition = {
  id: "editorial_illustration",
  name: "Editorial Illustration",
  labelFr: "Illustration éditoriale (non photoréaliste)",
  disclosureLabel: MANDATORY_ILLUSTRATION_DISCLOSURE,
  aspectRatio: "9:16",
  bottomSafeAreaRatio: 0.25,
  negativeConstraints: [
    "no embedded text",
    "no logos",
    "no watermarks",
    "no news chyrons",
    "no fake documentary stamps",
  ],
};

export const PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET: ImageStylePresetDefinition = {
  id: "photorealistic_editorial_reconstruction",
  name: "Photorealistic Editorial Reconstruction",
  labelFr: "Reconstitution éditoriale photoréaliste",
  requiresVisualIntent: "reconstitution",
  disclosureLabel: MANDATORY_RECONSTRUCTION_DISCLOSURE,
  aspectRatio: "9:16",
  bottomSafeAreaRatio: 0.25,
  negativeConstraints: [
    "no embedded text",
    "no logos",
    "no watermarks",
    "no news chyrons",
    "no photorealistic likenesses of real named individuals presented as documentary proof",
  ],
};

export const IMAGE_STYLE_PRESETS: Record<
  ImageStylePreset,
  ImageStylePresetDefinition
> = {
  editorial_illustration: EDITORIAL_ILLUSTRATION_PRESET,
  photorealistic_editorial_reconstruction:
    PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET,
};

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
): { lines: string[]; factIds: string[]; contextParts: string[] } {
  const lines: string[] = [];
  const factIds: string[] = [];
  const contextParts: string[] = [];

  const beats = segment.editorialBeats || tab?.editorialBeats;
  if (beats?.quoi) {
    lines.push(beats.quoi);
    factIds.push("beat:quoi");
    contextParts.push(beats.quoi);
  }
  if (beats?.pourquoi) {
    lines.push(beats.pourquoi);
    factIds.push("beat:pourquoi");
  }
  if (beats?.pourLaFrance) {
    lines.push(beats.pourLaFrance);
    factIds.push("beat:pourLaFrance");
  }

  const verifiedFacts: PersistedExtractedFact[] = tab?.sourceMetadata?.facts || [];
  verifiedFacts.slice(0, 3).forEach((f, index) => {
    if (f?.fact?.trim()) {
      lines.push(f.fact.trim());
      factIds.push(`fact-${index}`);
    }
  });

  // Only include explicitly verified claims from YouTube dossier (never unreviewed/raw fullText)
  if (tab?.youtubeDossier?.reviewed) {
    for (const c of tab.youtubeDossier.claims || []) {
      if (c.resolution.status === "verified" && c.claimText?.trim()) {
        lines.push(c.claimText.trim());
        factIds.push(c.id || `claim:${factIds.length}`);
      }
    }
  }

  if (tab?.manuscript?.meta?.title?.trim()) {
    contextParts.unshift(tab.manuscript.meta.title.trim());
  }

  return {
    lines: Array.from(new Set(lines)).slice(0, 6),
    factIds: Array.from(new Set(factIds)),
    contextParts: Array.from(new Set(contextParts)),
  };
}

export interface GenerateImageBriefParams {
  segment: SegmentType;
  tab?: Tab | null;
  requireReadyDossier?: boolean;
  customFocus?: string;
  visualIntent?: VisualIntent;
  stylePreset?: ImageStylePreset;
  aspectRatio?: AspectRatioPreset;
  orientation?: MediaOrientation;
}

export interface TransformPhotorealisticBriefOptions {
  visualIntent?: VisualIntent;
  aspectRatio?: AspectRatioPreset;
  orientation?: MediaOrientation;
}

function resolveBriefAspectRatio(params: {
  aspectRatio?: string;
  orientation?: MediaOrientation;
}): AspectRatioPreset {
  if (params.aspectRatio === "16:9" || params.orientation === "landscape") {
    return "16:9";
  }
  return "9:16";
}

/**
 * Transform an ImageBrief into a vertical 9:16 or horizontal 16:9 Photorealistic Editorial Reconstruction
 * prompt when `visualIntent === "reconstitution"` is explicitly selected.
 *
 * Preserves the brief's exact `subject`, `context`, `requiredElements`, and `sourceFactIds`
 * without introducing unverified factual claims, enforces orientation-appropriate framing + bottom safe area
 * for subtitles/lower-thirds, and rejects named-person photorealistic likenesses.
 */
export function applyPhotorealisticEditorialReconstructionPreset(
  brief: ImageBrief,
  options: TransformPhotorealisticBriefOptions = {}
): ImageBrief {
  const effectiveVisualIntent = options.visualIntent ?? brief.visualIntent;
  if (effectiveVisualIntent !== "reconstitution") {
    throw new Error(
      'Le préréglage « Reconstitution éditoriale photoréaliste » ne peut être activé que lorsque visualIntent === "reconstitution" est explicitement sélectionné.'
    );
  }

  const preservedSubject = (brief.subject ?? brief.subjectSummary ?? "").trim();
  if (!preservedSubject) {
    throw new Error(
      "Impossible d'appliquer la reconstitution éditoriale photoréaliste : le sujet du brief est vide."
    );
  }

  const preservedContext = (
    brief.context ??
    brief.editorialJustification ??
    ""
  ).trim();
  const preservedRequiredElements = Array.isArray(brief.requiredElements)
    ? [...brief.requiredElements]
    : [];
  const preservedSourceFactIds = Array.isArray(brief.sourceFactIds)
    ? [...brief.sourceFactIds]
    : [];

  // Reject any named-person photorealistic likeness or documentary proof claim
  const likenessCheck = detectNamedPersonLikenessRisk(
    [
      preservedSubject,
      preservedContext,
      ...preservedRequiredElements,
    ]
      .filter(Boolean)
      .join(". "),
    { checkCapitalizedNames: true }
  );
  if (likenessCheck.flagged) {
    throw new Error(
      likenessCheck.reason ||
        "Reconstitution photoréaliste refusée : la génération de ressemblances photoréalistes d'individus réels nommés est interdite."
    );
  }

  const targetRatio = resolveBriefAspectRatio({
    aspectRatio: options.aspectRatio ?? brief.aspectRatio,
    orientation: options.orientation,
  });
  const isLandscape = targetRatio === "16:9";

  const promptSections = [
    isLandscape
      ? `${PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET.name} in horizontal 16:9 widescreen editorial format`
      : `${PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET.name} in vertical 9:16 mobile editorial format`,
    `Subject: ${preservedSubject}`,
    preservedContext ? `Context: ${preservedContext}` : "",
    preservedRequiredElements.length > 0
      ? `Required elements: ${preservedRequiredElements.join(", ")}`
      : "",
    isLandscape
      ? "Composition: horizontal 16:9 widescreen frame with the primary focal subject clearly framed across the upper and center two-thirds, natural editorial lighting, authentic environmental textures, shallow depth of field, and an uncluttered, low-contrast bottom lower-third safe area (~20%) reserved for subtitles and news chyrons"
      : "Composition: vertical 9:16 frame with the primary focal subject positioned in the upper two-thirds, natural editorial lighting, authentic environmental textures, shallow depth of field, and an uncluttered, low-contrast bottom ~25% safe area reserved for subtitles and lower-third banners",
    `Negative constraints: ${PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET.negativeConstraints.join(", ")}`,
  ].filter(Boolean);

  return {
    ...brief,
    visualMode: "reconstitution",
    visualIntent: "reconstitution",
    stylePreset: "photorealistic_editorial_reconstruction",
    subject: preservedSubject,
    subjectSummary: preservedSubject,
    context: preservedContext,
    requiredElements: preservedRequiredElements,
    sourceFactIds: preservedSourceFactIds,
    aspectRatio: targetRatio,
    bottomSafeAreaReserved: true,
    disclosureLabel: MANDATORY_RECONSTRUCTION_DISCLOSURE,
    scenePrompt: `${promptSections.join(". ")}.`,
    styleDirectives: isLandscape
      ? [
          "Format horizontal 16:9 grand écran avec sujet focal principal cadré dans les deux tiers supérieurs et centraux",
          "Zone de sécurité inférieure (tiers inférieur ~20% du bas du cadre) épurée et peu contrastée réservée aux sous-titres et bandeaux",
          "Reconstitution photographique éditoriale sobre, lumière naturelle réaliste et grain documentaire maîtrisé",
          `Mention obligatoire associée : ${MANDATORY_RECONSTRUCTION_DISCLOSURE}`,
        ]
      : [
          "Format vertical mobile 9:16 avec sujet focal principal dans les deux tiers supérieurs",
          "Zone de sécurité inférieure (~25% du bas du cadre) épurée et peu contrastée réservée aux sous-titres et bandeaux",
          "Reconstitution photographique éditoriale sobre, lumière naturelle réaliste et grain documentaire maîtrisé",
          `Mention obligatoire associée : ${MANDATORY_RECONSTRUCTION_DISCLOSURE}`,
        ],
    forbiddenElements: [
      ...PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET.negativeConstraints,
    ],
  };
}

export const transformImageBriefToPhotorealisticReconstruction =
  applyPhotorealisticEditorialReconstructionPreset;

export function resolveReconstructionPresetPair(params: {
  aiTypeLabel: "Illustration générée par IA" | "Reconstitution visuelle";
  requestedStylePreset?: ImageStylePreset;
}): {
  visualIntent: VisualIntent;
  aiTypeLabel: "Illustration générée par IA" | "Reconstitution visuelle";
  stylePreset: ImageStylePreset;
  disclosureLabel: string;
  initialVisualStatus: AiVisualStatus;
} {
  if (params.aiTypeLabel !== "Reconstitution visuelle") {
    return {
      visualIntent: "illustration",
      aiTypeLabel: "Illustration générée par IA",
      stylePreset: "editorial_illustration",
      disclosureLabel: MANDATORY_ILLUSTRATION_DISCLOSURE,
      initialVisualStatus: "pending_review",
    };
  }

  const resolvedPreset: ImageStylePreset =
    params.requestedStylePreset === "photorealistic_editorial_reconstruction"
      ? "photorealistic_editorial_reconstruction"
      : "editorial_illustration";

  return {
    visualIntent: "reconstitution",
    aiTypeLabel: "Reconstitution visuelle",
    stylePreset: resolvedPreset,
    disclosureLabel:
      resolvedPreset === "photorealistic_editorial_reconstruction"
        ? MANDATORY_RECONSTRUCTION_DISCLOSURE
        : "Reconstitution visuelle",
    initialVisualStatus: "pending_review",
  };
}

/**
 * Generate a grounded editorial ImageBrief strictly from verified beats, verified facts,
 * and `getActiveSegmentText(segment)` — never from raw scraped article HTML or unreviewed YouTube transcripts.
 */
export function generateImageBriefFromSegment(
  params: GenerateImageBriefParams
): ImageBrief {
  const {
    segment,
    tab,
    requireReadyDossier = true,
    customFocus,
    visualIntent,
    stylePreset = "editorial_illustration",
    aspectRatio,
    orientation,
  } = params;

  const targetRatio = resolveBriefAspectRatio({
    aspectRatio,
    orientation,
  });
  const isLandscape = targetRatio === "16:9";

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
  const verifiedData = collectVerifiedEditorialFacts(segment, tab);
  const verifiedLines = verifiedData.lines;

  if (!normalizedNarration && verifiedLines.length === 0) {
    throw new Error(
      "Impossible de créer un brief visuel : la narration de la séquence et les repères vérifiés sont vides."
    );
  }

  const resolvedVisualMode = visualIntent ?? inferBriefVisualMode(segment, normalizedNarration);
  const subjectBase =
    customFocus?.trim() ||
    normalizedNarration ||
    verifiedLines[0] ||
    "Illustration éditoriale d'actualité";
  const subjectSummary = subjectBase.slice(0, 160);

  const styleDirectives =
    resolvedVisualMode === "data_visual"
      ? isLandscape
        ? [
            "Composition horizontale 16:9 claire et sobre",
            "Esthétique de schéma éditorial sans texte ni chiffres générés",
            "Palette bleu nuit, ardoise et accents or/ambre contrastés",
          ]
        : [
            "Composition verticale 9:16 claire et sobre",
            "Esthétique de schéma éditorial sans texte ni chiffres générés",
            "Palette bleu nuit, ardoise et accents or/ambre contrastés",
          ]
      : resolvedVisualMode === "reconstitution"
        ? isLandscape
          ? [
              "Reconstitution conceptuelle en format horizontal 16:9",
              "Lumière journalistique réaliste mais stylisée, sans effet caméra de presse",
              "Aucun texte, panneau lisible, visage identifiable ou logo",
            ]
          : [
              "Reconstitution conceptuelle en format vertical 9:16",
              "Lumière journalistique réaliste mais stylisée, sans effet caméra de presse",
              "Aucun texte, panneau lisible, visage identifiable ou logo",
            ]
        : isLandscape
          ? [
              "Illustration éditoriale moderne en format horizontal 16:9",
              "Sujet équilibré en plans larges avec zone épurée en tiers inférieur pour les sous-titres",
              "Style sobre et informatif, sans texte ni filigrane",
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

  const contextValue =
    verifiedData.contextParts.join(" · ") ||
    `${beatHint} : ${normalizedNarration || verifiedLines[0] || subjectSummary}`;

  const requiredElements = Array.from(
    new Set(verifiedLines.slice(0, 3).filter((line) => line !== subjectSummary))
  );

  const sourceFactIds =
    verifiedData.factIds.length > 0
      ? verifiedData.factIds
      : [`segment:${String(segment.id)}`];

  const scenePrompt = [
    isLandscape
      ? `Illustration éditoriale horizontale 16:9 pour un sujet d'actualité (${beatHint})`
      : `Illustration éditoriale verticale 9:16 pour un sujet d'actualité (${beatHint})`,
    `Thème : ${subjectSummary}`,
    resolvedVisualMode === "reconstitution"
      ? "Reconstitution conceptuelle sobre, angle large cinématographique"
      : isLandscape
        ? "Composition large et lisible sur écran 16:9, espace négatif dans le tiers inférieur"
        : "Composition épurée et lisible sur mobile, espace négatif en bas de cadre",
    "Sans texte, sans lettres, sans chiffres, sans logo, sans filigrane, sans visages identifiables.",
  ].join(". ");

  const editorialJustification =
    verifiedLines.length > 0
      ? `Brief dérivé du texte actif de la séquence et de ${verifiedLines.length} repère(s) éditorial(aux) vérifié(s).`
      : "Brief dérivé strictement du texte actif de la séquence.";

  const baseBrief: ImageBrief = {
    segmentId: String(segment.id),
    visualMode: resolvedVisualMode,
    visualIntent: visualIntent ?? resolvedVisualMode,
    stylePreset: "editorial_illustration",
    subject: subjectSummary,
    subjectSummary,
    context: contextValue,
    requiredElements,
    sourceFactIds,
    aspectRatio: targetRatio,
    bottomSafeAreaReserved: true,
    disclosureLabel:
      resolvedVisualMode === "reconstitution"
        ? MANDATORY_RECONSTRUCTION_DISCLOSURE
        : MANDATORY_ILLUSTRATION_DISCLOSURE,
    scenePrompt,
    styleDirectives,
    forbiddenElements: [...DEFAULT_FORBIDDEN_ELEMENTS],
    normalizedNarration,
    editorialJustification,
    groundedBeatType: segment.slotType,
    generatedAt: new Date().toISOString(),
  };

  if (stylePreset === "photorealistic_editorial_reconstruction") {
    return applyPhotorealisticEditorialReconstructionPreset(baseBrief, {
      visualIntent,
      aspectRatio: targetRatio,
      orientation: isLandscape ? "landscape" : "portrait",
    });
  }

  return baseBrief;
}
