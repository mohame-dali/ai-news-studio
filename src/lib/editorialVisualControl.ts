import type {
  EditionMediaDeduplicationWarning,
  MediaAssetType,
  MediaCategory,
  MediaEvidenceEvaluation,
  MediaRightsUiState,
  SegmentType,
  SegmentVisualRequirement,
  StoryVisualPlan,
  Tab,
  VisualRecommendationStatus,
} from "@/types";
import {
  classifyMediaLicenseRights,
  evaluateSegmentMediaRights,
  isAiReconstructionMedia,
  replaceSegmentMainMedia,
  type MediaLicenseRightsClassification,
} from "@/lib/renderedMedia";
import {
  buildMediaCandidateDeduplicationKeys,
  classifyMediaCandidateCategory,
  evaluateMediaCandidateEvidence,
  type MediaEvidenceCandidateInput,
  type MediaEvidenceContext,
} from "@/lib/mediaIntelligence";
import { buildSegmentVisualRequirement } from "@/lib/visualDirector";
import {
  auditMediaAssetProvenance,
  type TenFieldMediaProvenanceRecord,
} from "@/lib/mediaProvenance";

export interface VisualEditorialExplanation {
  evidenceBasedReasons: string[];
  heuristicReasons: string[];
  epistemicNote?: string;
}

export interface MediaProvenanceSummary {
  providerLabel: string;
  providerId?: string;
  source?: string;
  sourceUrl?: string;
  author?: string;
  license?: string;
  licenseUrl?: string;
  attribution?: string;
  publishedAt?: string;
  capturedAt?: string;
  retrievedAt?: string;
  locationHint?: string;
  dimensionsLabel?: string;
  durationLabel?: string;
  virin?: string;
  nonEndorsementDisclaimer?: string;
  stateOfficialSource?: boolean;
  mediaCategory?: MediaCategory;
  rightsClassification: MediaLicenseRightsClassification;
  missingFields: string[];
  tenFieldRecord?: TenFieldMediaProvenanceRecord;
}

export interface ReplacementCandidateReview {
  evaluation: MediaEvidenceEvaluation;
  rightsClassification: MediaLicenseRightsClassification;
  isThematicBlockedForDocumentaryProof: boolean;
  isSelectableAsReplacement: boolean;
  blockReason?: string;
}

export type VisualControlActionType =
  | "accept_recommendation"
  | "reject_recommendation"
  | "select_alternative_media"
  | "retain_current_media"
  | "retain_manual_scene"
  | "restore_recommendation";

export interface VisualActionConfirmationPlan {
  requiresConfirmation: boolean;
  approvalWillReset: boolean;
  willOverwriteManualMedia: boolean;
  willOverwriteManualScene: boolean;
  reasons: string[];
}

export interface VisualControlMutationResult {
  ok: boolean;
  requiresConfirmation?: boolean;
  confirmationPlan?: VisualActionConfirmationPlan;
  segment: SegmentType;
  message: string;
}

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  pixabay: "Pixabay",
  unsplash: "Unsplash",
  europeana: "Europeana",
  openverse: "Openverse",
  wikimedia: "Wikimedia Commons",
  nasa: "NASA",
  pexels: "Pexels",
  dvids: "DVIDS (U.S. DoD)",
  generated: "Génération IA",
};

export const MEDIA_CATEGORY_LABELS_FR: Record<
  MediaCategory,
  { label: string; color: string; shortDesc: string }
> = {
  documentary_archival: {
    label: "Documentaire / Archive",
    color: "geekblue",
    shortDesc: "Photographie documentaire ou archive identifiable (Wikimedia, Europeana, presse).",
  },
  thematic_stock: {
    label: "Illustration thématique (Stock)",
    color: "orange",
    shortDesc: "Image générique d'ambiance ou d'illustration non probante sur le plan factuel.",
  },
  explanatory_illustration: {
    label: "Illustration explicative",
    color: "cyan",
    shortDesc: "Schéma, diagramme ou visuel pédagogique explicatif.",
  },
  map_or_data_viz: {
    label: "Carte / Visualisation de données",
    color: "purple",
    shortDesc: "Repère cartographique ou graphique de données vérifiées.",
  },
  ai_reconstruction: {
    label: "Reconstitution IA",
    color: "gold",
    shortDesc: "Visuel généré par IA (mention réglementaire obligatoire, jamais probant).",
  },
};

export const RIGHTS_UI_STATE_META: Record<
  MediaRightsUiState,
  { label: string; color: string }
> = {
  verified_permitted: { label: "Autorisé et vérifié", color: "success" },
  requires_review: { label: "Vérification requise", color: "warning" },
  rejected: { label: "Refusé / Restreint", color: "error" },
  missing_license: { label: "Licence manquante", color: "error" },
};

export const VISUAL_RECOMMENDATION_STATUS_META: Record<
  VisualRecommendationStatus,
  { label: string; color: string }
> = {
  pending: { label: "Recommandation en attente", color: "blue" },
  accepted: { label: "Recommandation acceptée", color: "success" },
  rejected: { label: "Recommandation refusée", color: "error" },
  manual_override: { label: "Choix manuel conservé", color: "purple" },
  restored: { label: "Recommandation restaurée", color: "geekblue" },
};

/**
 * Resolve the visual requirement for a segment without fabricating new recommendations
 * when a requirement already exists on the segment or story visualPlan.
 * Falls back to the deterministic P3.3-B1 builder only as a read-only preview for legacy tabs.
 */
export function getEffectiveSegmentVisualRequirement(
  segment: SegmentType,
  tab?: Tab,
  segmentIndex = 0
): SegmentVisualRequirement {
  if (segment.visualRequirement) {
    return segment.visualRequirement;
  }
  const segIdStr = String(segment.id ?? segmentIndex);
  const fromPlan = tab?.manuscript?.meta?.visualPlan?.requirements?.find(
    (req) => String(req.segmentId) === segIdStr
  );
  if (fromPlan) {
    return fromPlan;
  }
  return buildSegmentVisualRequirement({
    segment,
    segmentIndex,
    facts: tab?.sourceMetadata?.facts || [],
    title: tab?.manuscript?.meta?.title || tab?.originalArticle?.title,
    storyFormat:
      tab?.appliedStoryFormat ||
      tab?.manuscript?.meta?.appliedStoryFormat ||
      "DAILY_NEWS",
    reasoning: tab?.sourceMetadata?.editorialIntelligence?.reasoning,
    category: tab?.broadcastCategory,
  });
}

/**
 * Separate evidence-based drivers from heuristic/advisory recommendations
 * for transparent editorial inspection.
 */
export function buildVisualEditorialExplanation(
  requirement: SegmentVisualRequirement,
  segment?: SegmentType,
  visualPlan?: StoryVisualPlan
): VisualEditorialExplanation {
  const evidenceBasedReasons: string[] = [];
  const heuristicReasons: string[] = [];

  const sourceFactIds = segment?.sourceFactIds || [];
  if (sourceFactIds.length > 0) {
    evidenceBasedReasons.push(
      `Appuyé sur ${sourceFactIds.length} fait(s) vérifié(s) du dossier (${sourceFactIds.slice(0, 3).join(", ")}).`
    );
  }
  if (requirement.requiredEntities.length > 0) {
    evidenceBasedReasons.push(
      `Entités identifiées dans le segment : ${requirement.requiredEntities.join(", ")}.`
    );
  }
  if (requirement.relevantLocation) {
    evidenceBasedReasons.push(
      `Ancrage géographique sourcé : ${requirement.relevantLocation}.`
    );
  }
  if (requirement.relevantPeriodOrDate) {
    evidenceBasedReasons.push(
      `Repère temporel sourcé : ${requirement.relevantPeriodOrDate}.`
    );
  }
  if (requirement.recommendedScene?.type === "d3-chart") {
    evidenceBasedReasons.push(
      "Série chiffrée ou chronologie comparable extraite de faits vérifiés (graphique D3 recommandé)."
    );
  } else if (requirement.recommendedScene?.type === "quote") {
    evidenceBasedReasons.push(
      "Citation directe attribuée détectée dans la narration (carte de citation vérifiée)."
    );
  } else if (requirement.recommendedScene?.type === "offline-map") {
    evidenceBasedReasons.push(
      "Contexte territorial vérifié justifiant une carte vectorielle dédiée."
    );
  } else if (requirement.recommendedScene?.type === "whiteboard") {
    evidenceBasedReasons.push(
      "Mécanisme causal ou explication structurée dérivée du raisonnement P3.1."
    );
  } else if (requirement.recommendedScene?.type === "big-number") {
    evidenceBasedReasons.push(
      "Indicateur chiffré clé validé mis en évidence."
    );
  }

  if (requirement.conflict) {
    evidenceBasedReasons.push(
      `Conflit détecté (${requirement.conflict.kind}) : ${requirement.conflict.message}`
    );
  }

  // Heuristic recommendations
  if (
    requirement.visualIntent === "conceptual_illustration" ||
    requirement.preferredMedium === "illustration_scene"
  ) {
    heuristicReasons.push(
      "Suggestion heuristique d'illustration thématique : ne constitue pas une preuve factuelle directe."
    );
  }
  if (
    requirement.suggestedSceneType === "kinetic-type" ||
    segment?.slotType === "HOOK" ||
    segment?.slotType === "OUTRO"
  ) {
    heuristicReasons.push(
      "Mise en forme rythmique (accroche/clôture ou typographie dynamique) pour la lisibilité verticale."
    );
  }
  if (
    visualPlan?.diversitySummary?.consecutiveRepeatWarnings &&
    visualPlan.diversitySummary.consecutiveRepeatWarnings.length > 0
  ) {
    heuristicReasons.push(
      "Règle éditoriale de variété visuelle appliquée pour éviter la répétition de scènes consécutives."
    );
  }
  if (requirement.editorialRationale) {
    heuristicReasons.push(`Note du planificateur visuel : ${requirement.editorialRationale}`);
  }

  return {
    evidenceBasedReasons: Array.from(new Set(evidenceBasedReasons)),
    heuristicReasons: Array.from(new Set(heuristicReasons)),
    epistemicNote: requirement.confidenceOrLimitations,
  };
}

/**
 * Build a strictly factual provenance summary for any media asset without
 * inventing missing dates, authors, licenses, or locations.
 */
export function extractMediaProvenanceSummary(
  media?: MediaAssetType | null,
  segment?: SegmentType
): MediaProvenanceSummary | null {
  if (!media) return null;

  if (media.type === "map") {
    const tenFieldRecord = auditMediaAssetProvenance(media, segment ? { segment } : undefined);
    return {
      providerLabel: "Carte vectorielle hors-ligne",
      source: media.byline || "Données cartographiques intégrées",
      attribution: media.byline,
      license: "Données cartographiques internes / OpenStreetMap",
      locationHint: `${media.location.lat.toFixed(4)}, ${media.location.lon.toFixed(4)}`,
      mediaCategory: "map_or_data_viz",
      rightsClassification: {
        state: "verified_permitted",
        commercialUseRestricted: false,
        noDerivativesRestriction: false,
        shareAlikeRequired: false,
        attributionRequired: true,
        editorialUseAllowed: true,
        hasKnownLicense: true,
        isOpenCommons: true,
        isFreeEditorialProvider: true,
        reason: "Carte vectorielle interne autorisée sans média externe tiers.",
        restrictionDetails: [],
      },
      missingFields: [],
      tenFieldRecord,
    };
  }

  const providerId = "provider" in media ? media.provider : undefined;
  const providerLabel =
    (providerId && PROVIDER_DISPLAY_NAMES[providerId]) ||
    media.source ||
    "Fournisseur non renseigné";
  const isAi = isAiReconstructionMedia(media);
  const segRights = segment ? evaluateSegmentMediaRights(segment) : null;
  const licenseValidated = Boolean(
    media.licenseValidated || segment?.licenseValidated
  );

  const rightsClassification = classifyMediaLicenseRights(media.license, {
    editorialUseAllowed:
      "editorialUseAllowed" in media ? media.editorialUseAllowed : undefined,
    licenseValidated,
    isAiReconstruction: isAi,
    aiVisualStatus: "visualStatus" in media ? media.visualStatus : undefined,
    requireManualCertification: !isAi,
  });

  const author =
    ("author" in media ? media.author : undefined)?.trim() ||
    media.byline?.trim() ||
    undefined;
  const source = media.source?.trim() || undefined;
  const sourceUrl =
    ("sourceUrl" in media ? media.sourceUrl : undefined)?.trim() || undefined;
  const license = media.license?.trim() || undefined;
  const licenseUrl = media.licenseUrl?.trim() || undefined;
  const publishedAt =
    "publishedAt" in media && media.publishedAt?.trim()
      ? media.publishedAt.trim()
      : undefined;
  const capturedAt =
    "capturedAt" in media && media.capturedAt?.trim()
      ? media.capturedAt.trim()
      : undefined;
  const retrievedAt =
    "retrievedAt" in media && media.retrievedAt?.trim()
      ? media.retrievedAt.trim()
      : undefined;
  const locationHint =
    "locationHint" in media && media.locationHint?.trim()
      ? media.locationHint.trim()
      : undefined;
  const dimensionsLabel =
    media.type === "image" && media.imageAsset?.size
      ? `${media.imageAsset.size.width} × ${media.imageAsset.size.height} px`
      : undefined;
  const durationLabel =
    media.type === "video" && typeof media.videoAsset?.duration === "number"
      ? `${media.videoAsset.duration.toFixed(1)} s`
      : undefined;

  const attribution =
    media.byline?.trim() ||
    (author && source ? `${author} / ${source}` : author || source);

  const mediaCategory: MediaCategory =
    ("mediaCategory" in media && media.mediaCategory) ||
    classifyMediaCandidateCategory({
      provider: providerId,
      source,
      provenance: "provenance" in media ? media.provenance : undefined,
      generatedByAi: "generatedByAi" in media ? media.generatedByAi : undefined,
      title: media.description,
      description: media.description,
      type: media.type,
    });

  const missingFields: string[] = [];
  if (!author) missingFields.push("Auteur");
  if (!license) missingFields.push("Licence");
  if (!sourceUrl) missingFields.push("URL source");
  if (!publishedAt && !capturedAt) missingFields.push("Date d'origine / de prise de vue");
  if (!locationHint) missingFields.push("Localisation");

  // Keep segment-level blocked state authoritative if stricter
  if (segRights?.isBlocked && rightsClassification.state === "verified_permitted") {
    rightsClassification.state = isAi ? "requires_review" : "rejected";
    rightsClassification.reason = segRights.reason || rightsClassification.reason;
  }

  const virin =
    "virin" in media && typeof media.virin === "string" && media.virin.trim()
      ? media.virin.trim()
      : undefined;
  const nonEndorsementDisclaimer =
    "nonEndorsementDisclaimer" in media &&
    typeof media.nonEndorsementDisclaimer === "string" &&
    media.nonEndorsementDisclaimer.trim()
      ? media.nonEndorsementDisclaimer.trim()
      : undefined;
  const stateOfficialSource =
    "stateOfficialSource" in media && media.stateOfficialSource === true
      ? true
      : undefined;

  return {
    providerLabel,
    providerId,
    source,
    sourceUrl,
    author,
    license,
    licenseUrl,
    attribution,
    publishedAt,
    capturedAt,
    retrievedAt,
    locationHint,
    dimensionsLabel,
    durationLabel,
    ...(virin ? { virin } : {}),
    ...(nonEndorsementDisclaimer ? { nonEndorsementDisclaimer } : {}),
    ...(stateOfficialSource ? { stateOfficialSource } : {}),
    mediaCategory,
    rightsClassification,
    missingFields,
    tenFieldRecord: auditMediaAssetProvenance(media, segment ? { segment } : undefined),
  };
}

/**
 * Evaluate a candidate asset for replacement selection and enforce:
 * - Thematic stock cannot serve as a replacement when documentary proof is required.
 * - Restricted / non-editorial assets cannot be selected blindly.
 * - AI reconstructions cannot serve as documentary proof.
 */
export function evaluateCandidateForSegmentReplacement(
  candidate: MediaEvidenceCandidateInput,
  context: MediaEvidenceContext = {}
): ReplacementCandidateReview {
  const evaluation = evaluateMediaCandidateEvidence(candidate, context);
  const isAi =
    evaluation.mediaCategory === "ai_reconstruction" ||
    Boolean(candidate.generatedByAi) ||
    candidate.provider === "generated";
  const rightsClassification = classifyMediaLicenseRights(candidate.license, {
    editorialUseAllowed: candidate.editorialUseAllowed,
    isAiReconstruction: isAi,
    aiVisualStatus: candidate.visualStatus,
  });

  const isThematicBlockedForDocumentaryProof = Boolean(
    evaluation.requiresDocumentaryProof && evaluation.isThematicIllustrationOnly
  );
  const isAiBlockedForDocumentaryProof = Boolean(
    evaluation.requiresDocumentaryProof && isAi
  );

  let isSelectableAsReplacement = true;
  let blockReason: string | undefined;

  if (!evaluation.editorialEligible || rightsClassification.state === "rejected") {
    isSelectableAsReplacement = false;
    blockReason =
      rightsClassification.reason ||
      "Droits éditoriaux refusés ou restreints pour ce média.";
  } else if (isThematicBlockedForDocumentaryProof) {
    isSelectableAsReplacement = false;
    blockReason =
      "Illustration thématique uniquement : non autorisée comme remplacement documentaire pour cette séquence.";
  } else if (isAiBlockedForDocumentaryProof) {
    isSelectableAsReplacement = false;
    blockReason =
      "Reconstitution IA non admissible comme preuve documentaire.";
  }

  return {
    evaluation,
    rightsClassification,
    isThematicBlockedForDocumentaryProof,
    isSelectableAsReplacement,
    blockReason,
  };
}

/**
 * Build deduplication key sets from sibling segments in a tab / edition
 * excluding the active segment itself.
 */
export function collectSiblingUsedMediaKeys(
  segments: SegmentType[],
  excludeSegmentIndex: number
): {
  usedExactKeys: Set<string>;
  usedNearKeys: Set<string>;
} {
  const usedExactKeys = new Set<string>();
  const usedNearKeys = new Set<string>();

  segments.forEach((seg, idx) => {
    if (idx === excludeSegmentIndex) return;
    const media = seg.mainMedia;
    if (!media || media.type === "map" || !("url" in media) || !media.url) return;
    const keys = buildMediaCandidateDeduplicationKeys({
      url: media.url,
      mediaId: "mediaId" in media ? media.mediaId : undefined,
      provider: "provider" in media ? media.provider : undefined,
      sourceUrl: "sourceUrl" in media ? media.sourceUrl : undefined,
      imageSha256: "imageSha256" in media ? media.imageSha256 : undefined,
      title: media.description,
      description: media.description,
      author: "author" in media ? media.author : media.byline,
    });
    keys.exactKeys.forEach((k) => usedExactKeys.add(k));
    keys.nearKeys.forEach((k) => usedNearKeys.add(k));
  });

  return { usedExactKeys, usedNearKeys };
}

export function getSegmentEditionWarnings(
  segment: SegmentType,
  tab?: Tab
): EditionMediaDeduplicationWarning[] {
  const warnings = tab?.manuscript?.meta?.visualPlan?.editionMediaWarnings || [];
  const segIdStr = String(segment.id);
  return warnings.filter((w) => String(w.segmentId) === segIdStr);
}

export function hasManualMediaOverride(segment: SegmentType): boolean {
  if (segment.visualControl?.manualMediaProtected) return true;
  return Boolean(segment.mainMedia);
}

export function hasManualSceneOverride(segment: SegmentType): boolean {
  if (segment.visualControl?.manualSceneProtected) return true;
  if (segment.graphicMode && segment.graphicMode !== "auto") return true;
  if (!segment.scene) return false;
  const recommended = segment.visualRequirement?.recommendedScene;
  if (!recommended) return true;
  return JSON.stringify(segment.scene) !== JSON.stringify(recommended);
}

/**
 * Determine whether a visual control action requires explicit editor confirmation
 * before mutating an approved tab or overwriting manual choices.
 */
export function planVisualControlActionConfirmation(params: {
  tab?: Tab;
  segment: SegmentType;
  action: VisualControlActionType;
  preserveManualScene?: boolean;
  preserveManualMedia?: boolean;
}): VisualActionConfirmationPlan {
  const { tab, segment, action, preserveManualScene, preserveManualMedia } = params;
  const isApproved = tab?.editorialStatus === "approved";
  const manualMedia = hasManualMediaOverride(segment);
  const manualScene = hasManualSceneOverride(segment);
  const req = getEffectiveSegmentVisualRequirement(segment, tab);

  const willOverwriteManualScene = Boolean(
    manualScene &&
      !preserveManualScene &&
      ((action === "accept_recommendation" && req.recommendedScene) ||
        action === "restore_recommendation")
  );
  const willOverwriteManualMedia = Boolean(
    manualMedia &&
      !preserveManualMedia &&
      action === "select_alternative_media"
  );

  // Actions that mutate production output fields (scene, graphicMode, mainMedia) on an approved tab
  const modifiesProductionOnApproved = Boolean(
    isApproved &&
      (action === "select_alternative_media" ||
        (action === "accept_recommendation" && Boolean(req.recommendedScene) && !preserveManualScene) ||
        (action === "restore_recommendation" &&
          (Boolean(req.recommendedScene) || Boolean(segment.scene)) &&
          !preserveManualScene))
  );

  const reasons: string[] = [];
  if (modifiesProductionOnApproved) {
    reasons.push(
      "Ce sujet est actuellement validé éditorialement : modifier la scène ou le média révoquera la validation et exigera une nouvelle approbation."
    );
  }
  if (willOverwriteManualScene) {
    reasons.push(
      `Une scène manuelle (${segment.scene?.type || segment.graphicMode || "personnalisée"}) est active sur cette séquence.`
    );
  }
  if (willOverwriteManualMedia) {
    reasons.push(
      "Un média actif est déjà présent sur cette séquence et sera remplacé."
    );
  }

  return {
    requiresConfirmation:
      modifiesProductionOnApproved || willOverwriteManualScene || willOverwriteManualMedia,
    approvalWillReset: modifiesProductionOnApproved,
    willOverwriteManualMedia,
    willOverwriteManualScene,
    reasons,
  };
}

export function acceptSegmentVisualRecommendation(
  segment: SegmentType,
  tab?: Tab,
  options: {
    confirmed?: boolean;
    preserveManualScene?: boolean;
    preserveManualMedia?: boolean;
  } = {}
): VisualControlMutationResult {
  const plan = planVisualControlActionConfirmation({
    tab,
    segment,
    action: "accept_recommendation",
    preserveManualScene: options.preserveManualScene,
    preserveManualMedia: options.preserveManualMedia,
  });

  if (plan.requiresConfirmation && !options.confirmed) {
    return {
      ok: false,
      requiresConfirmation: true,
      confirmationPlan: plan,
      segment,
      message: plan.reasons.join(" "),
    };
  }

  const req = getEffectiveSegmentVisualRequirement(segment, tab);
  const shouldApplyRecommendedScene = Boolean(
    req.recommendedScene &&
      (!hasManualSceneOverride(segment) ||
        (!options.preserveManualScene && options.confirmed))
  );

  const nextSegment: SegmentType = {
    ...segment,
    visualRequirement: segment.visualRequirement || req,
    ...(shouldApplyRecommendedScene && req.recommendedScene
      ? {
          scene: req.recommendedScene,
          graphicMode: "auto" as const,
        }
      : {}),
    visualControl: {
      ...segment.visualControl,
      recommendationStatus: "accepted",
      rejectionReason: undefined,
      updatedAt: new Date().toISOString(),
      manualSceneProtected: shouldApplyRecommendedScene
        ? false
        : segment.visualControl?.manualSceneProtected,
      appliedSceneType:
        (shouldApplyRecommendedScene && req.recommendedScene?.type) ||
        segment.scene?.type ||
        req.suggestedSceneType,
    },
  };

  return {
    ok: true,
    confirmationPlan: plan,
    segment: nextSegment,
    message: shouldApplyRecommendedScene
      ? "Recommandation visuelle acceptée et scène recommandée appliquée."
      : "Recommandation visuelle acceptée (média et scène actuels conservés).",
  };
}

export function rejectSegmentVisualRecommendation(
  segment: SegmentType,
  tab?: Tab,
  reason?: string
): VisualControlMutationResult {
  const req = getEffectiveSegmentVisualRequirement(segment, tab);
  const nextSegment: SegmentType = {
    ...segment,
    visualRequirement: segment.visualRequirement || req,
    visualControl: {
      ...segment.visualControl,
      recommendationStatus: "rejected",
      rejectionReason: reason?.trim() || "Recommandation écartée par la rédaction.",
      updatedAt: new Date().toISOString(),
    },
  };

  return {
    ok: true,
    segment: nextSegment,
    message: "Recommandation visuelle marquée comme refusée.",
  };
}

export function retainCurrentSegmentMedia(
  segment: SegmentType,
  tab?: Tab
): VisualControlMutationResult {
  const req = getEffectiveSegmentVisualRequirement(segment, tab);
  const mediaUrl =
    segment.mainMedia && "url" in segment.mainMedia
      ? segment.mainMedia.url
      : segment.mainMedia?.type === "map"
        ? "map"
        : undefined;

  const nextSegment: SegmentType = {
    ...segment,
    visualRequirement: segment.visualRequirement || req,
    visualControl: {
      ...segment.visualControl,
      recommendationStatus: "manual_override",
      manualMediaProtected: true,
      retainedMediaUrl: mediaUrl,
      updatedAt: new Date().toISOString(),
    },
  };

  return {
    ok: true,
    segment: nextSegment,
    message: "Média actuel verrouillé en choix manuel (protégé contre tout remplacement automatique).",
  };
}

export function retainManualSegmentScene(
  segment: SegmentType,
  tab?: Tab
): VisualControlMutationResult {
  const req = getEffectiveSegmentVisualRequirement(segment, tab);
  const sceneType = segment.scene?.type || segment.graphicMode || "manual";

  const nextSegment: SegmentType = {
    ...segment,
    visualRequirement: segment.visualRequirement || req,
    visualControl: {
      ...segment.visualControl,
      recommendationStatus: "manual_override",
      manualSceneProtected: true,
      retainedSceneType: sceneType,
      updatedAt: new Date().toISOString(),
    },
  };

  return {
    ok: true,
    segment: nextSegment,
    message: "Scène manuelle conservée et protégée.",
  };
}

export function restoreSystemVisualRecommendation(
  segment: SegmentType,
  tab?: Tab,
  options: { confirmed?: boolean } = {}
): VisualControlMutationResult {
  const plan = planVisualControlActionConfirmation({
    tab,
    segment,
    action: "restore_recommendation",
  });

  if (plan.requiresConfirmation && !options.confirmed) {
    return {
      ok: false,
      requiresConfirmation: true,
      confirmationPlan: plan,
      segment,
      message: plan.reasons.join(" "),
    };
  }

  const req = getEffectiveSegmentVisualRequirement(segment, tab);
  const nextSegment: SegmentType = {
    ...segment,
    visualRequirement: segment.visualRequirement || req,
    scene: req.recommendedScene ?? undefined,
    graphicMode: "auto",
    visualControl: {
      recommendationStatus: "restored",
      updatedAt: new Date().toISOString(),
      manualSceneProtected: false,
      manualMediaProtected: false,
      appliedSceneType: req.recommendedScene?.type || req.suggestedSceneType,
    },
  };

  return {
    ok: true,
    confirmationPlan: plan,
    segment: nextSegment,
    message: "Recommandation système restaurée pour cette séquence.",
  };
}

export function applyValidatedReplacementMediaToSegment(
  segment: SegmentType,
  tab: Tab | undefined,
  nextMedia: MediaAssetType | undefined,
  options: { confirmed?: boolean } = {}
): VisualControlMutationResult {
  const plan = planVisualControlActionConfirmation({
    tab,
    segment,
    action: "select_alternative_media",
  });

  if (plan.requiresConfirmation && !options.confirmed) {
    return {
      ok: false,
      requiresConfirmation: true,
      confirmationPlan: plan,
      segment,
      message: plan.reasons.join(" "),
    };
  }

  // Strictly enforce P0-A / P0-S media rights & AI pending_review guards via replaceSegmentMainMedia
  const replaced = replaceSegmentMainMedia(segment, nextMedia);
  const mediaUrl =
    replaced.mainMedia && "url" in replaced.mainMedia
      ? replaced.mainMedia.url
      : undefined;

  const nextSegment: SegmentType = {
    ...replaced,
    visualControl: {
      ...segment.visualControl,
      recommendationStatus: "manual_override",
      manualMediaProtected: Boolean(nextMedia),
      retainedMediaUrl: mediaUrl,
      updatedAt: new Date().toISOString(),
    },
  };

  return {
    ok: true,
    confirmationPlan: plan,
    segment: nextSegment,
    message: nextMedia
      ? "Média de remplacement appliqué (droits et revue IA conservés sous contrôle)."
      : "Média retiré de la séquence.",
  };
}

export interface EditionVisualWarningItem {
  kind: string;
  segmentId: string;
  segmentIndex: number;
  message: string;
  isContinuity?: boolean;
}

export interface EditionVisualSummary {
  hasVisualPlan: boolean;
  uniqueVisualTypes: number;
  conflictsCount: number;
  repeatWarnings: string[];
  dedupWarnings: EditionMediaDeduplicationWarning[];
  actionableWarnings: EditionVisualWarningItem[];
  repeatedMediaCount: number;
  intentionalContinuityCount: number;
  noAlternativeCount: number;
  segmentsWithoutSuitableMedia: number;
  segmentsNeedingAttention: number;
  documentaryMediaCount: number;
  illustrativeMediaCount: number;
  aiMediaCount: number;
  dataVizMediaCount: number;
}

export function computeEditionVisualSummary(tab?: Tab): EditionVisualSummary | null {
  if (!tab) return null;
  const segments = tab.manuscript?.segments || [];
  const vp = tab.manuscript?.meta?.visualPlan;

  const dedupWarnings = vp?.editionMediaWarnings || [];
  const repeatWarnings = vp?.diversitySummary?.consecutiveRepeatWarnings || [];

  let documentaryMediaCount = 0;
  let illustrativeMediaCount = 0;
  let aiMediaCount = 0;
  let dataVizMediaCount = 0;
  let segmentsWithoutSuitableMedia = 0;
  let segmentsNeedingAttention = 0;

  const sceneTypesSeen = new Set<string>();
  const actionableWarnings: EditionVisualWarningItem[] = [];

  segments.forEach((seg, idx) => {
    const segIdStr = String(seg.id ?? idx);
    if (seg.scene?.type) {
      sceneTypesSeen.add(seg.scene.type);
    } else if (seg.visualRequirement?.suggestedSceneType) {
      sceneTypesSeen.add(seg.visualRequirement.suggestedSceneType);
    }

    const prov = extractMediaProvenanceSummary(seg.mainMedia, seg);
    if (prov?.mediaCategory === "documentary_archival") {
      documentaryMediaCount += 1;
    } else if (prov?.mediaCategory === "thematic_stock") {
      illustrativeMediaCount += 1;
    } else if (prov?.mediaCategory === "ai_reconstruction") {
      aiMediaCount += 1;
    } else if (prov?.mediaCategory === "map_or_data_viz") {
      dataVizMediaCount += 1;
    }

    const segRights = evaluateSegmentMediaRights(seg, { segmentIndex: idx });
    const req = getEffectiveSegmentVisualRequirement(seg, tab, idx);
    const requiresDoc =
      req.visualIntent === "documentary_proof" ||
      req.preferredMedium === "documentary_media" ||
      req.preferredMedium === "archival_media";
    const thematicOnDoc = Boolean(
      requiresDoc && prov?.mediaCategory === "thematic_stock"
    );

    if (segRights.isBlocked || thematicOnDoc || (!seg.mainMedia && !seg.scene && !req.recommendedScene)) {
      segmentsWithoutSuitableMedia += 1;
    }

    if (
      segRights.isBlocked ||
      thematicOnDoc ||
      Boolean(req.conflict) ||
      seg.visualControl?.recommendationStatus === "rejected"
    ) {
      segmentsNeedingAttention += 1;
    }

    if (req.conflict) {
      actionableWarnings.push({
        kind: req.conflict.kind,
        segmentId: segIdStr,
        segmentIndex: idx,
        message: req.conflict.message,
      });
    }
    if (thematicOnDoc) {
      actionableWarnings.push({
        kind: "thematic_on_documentary",
        segmentId: segIdStr,
        segmentIndex: idx,
        message: `Séquence ${idx + 1} : illustration thématique utilisée alors qu'une preuve documentaire est attendue.`,
      });
    }
  });

  dedupWarnings.forEach((dw) => {
    const matchedIdx = segments.findIndex((s, i) => String(s.id ?? i) === String(dw.segmentId));
    actionableWarnings.push({
      kind: dw.kind,
      segmentId: String(dw.segmentId),
      segmentIndex: matchedIdx >= 0 ? matchedIdx : 0,
      message: dw.message,
      isContinuity: dw.kind === "intentional_continuity",
    });
  });

  const repeatedMediaCount = dedupWarnings.filter(
    (w) =>
      w.kind === "exact_duplicate" ||
      w.kind === "near_duplicate" ||
      w.kind === "no_alternative_available"
  ).length;
  const intentionalContinuityCount = dedupWarnings.filter(
    (w) => w.kind === "intentional_continuity"
  ).length;
  const noAlternativeCount = dedupWarnings.filter(
    (w) => w.kind === "no_alternative_available"
  ).length;

  return {
    hasVisualPlan: Boolean(vp),
    uniqueVisualTypes: vp?.diversitySummary?.uniqueVisualTypes ?? sceneTypesSeen.size,
    conflictsCount:
      vp?.diversitySummary?.conflictsCount ??
      segments.filter((s) => Boolean(s.visualRequirement?.conflict)).length,
    repeatWarnings,
    dedupWarnings,
    actionableWarnings,
    repeatedMediaCount,
    intentionalContinuityCount,
    noAlternativeCount,
    segmentsWithoutSuitableMedia,
    segmentsNeedingAttention,
    documentaryMediaCount,
    illustrativeMediaCount,
    aiMediaCount,
    dataVizMediaCount,
  };
}
