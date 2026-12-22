import type {
  ApprovalProductionContext,
  Config,
  DossierClaimEntry,
  EditorialStatus,
  NewsCategory,
  Tab,
  TranscriptDossier,
} from "../types/index.ts";
import { normalizeNewsCategory } from "../types/index.ts";
import { contentFingerprint } from "./contentHash.ts";
import {
  type TabApprovalValidationResult,
  getTabStoryId,
  isTabApprovalValid,
} from "./scriptFingerprint.ts";
import {
  evaluateEditionMediaRights,
  evaluateSegmentMediaRights,
} from "./renderedMedia.ts";
import {
  evaluateStoryFactualTraceabilityGate,
  type FiveWayEpistemicCategory,
} from "./factualTraceability.ts";

export interface ScriptGenerationReadiness {
  canGenerate: boolean;
  hasExternalSources: boolean;
  hasDossier: boolean;
  dossierReviewed: boolean;
  unresolvedClaimsCount: number;
  unresolvedBlockingClaimsCount: number;
  contradictingUnresolvedCount: number;
  rejectedClaimsCount: number;
  verifiedClaimsCount: number;
  opinionAttributedCount: number;
  provenanceMatchesCurrentSources: boolean;
  externalSourcesFingerprint: string;
  dossierFingerprint: string;
  combinedFingerprint: string;
  blockingReasons: string[];
  warnings: string[];
}

export function computeExternalSourcesFingerprint(tab: Tab | undefined | null): string {
  if (!tab) return contentFingerprint({ empty: true });
  const orig = tab.originalArticle;
  const payload = {
    articleUrl: tab.articleUrl || tab.manuscript?.meta?.articleUrl || "",
    title: orig?.title || tab.manuscript?.meta?.title || "",
    publisher: orig?.publisher || "",
    pubdate: orig?.pubdate || tab.manuscript?.meta?.pubdate || "",
    content: orig?.content || "",
    facts: (tab.sourceMetadata?.facts || []).map((f) => ({
      fact: f.fact,
      who: f.who || "",
      where: f.where || "",
      when: f.when || "",
      number: f.number || "",
      quote: f.quote || "",
    })),
    sources: (tab.sources || tab.manuscript?.meta?.sources || []).map((s) => ({
      name: s.name || "",
      url: s.url || "",
    })),
    clusterArticles: (tab.clusterArticles || []).map((a) => ({
      title: a.title,
      link: a.link,
      source: a.source,
      pubDate: a.pubDate,
    })),
    externalSources: (tab.externalSources || []).map((s) => ({
      id: s.id || "",
      sourceKind: s.sourceKind,
      title: s.title,
      url: s.url || "",
      publisher: s.publisher || "",
      publishedAt: s.publishedAt || "",
      excerpt: s.excerpt || "",
      content: s.content || "",
      facts: s.facts || [],
      verified: Boolean(s.verified),
    })),
  };
  return contentFingerprint(payload);
}

export function computeTranscriptDossierFingerprint(
  dossier: TranscriptDossier | undefined | null
): string {
  if (!dossier) return "none";
  return contentFingerprint({
    videoId: dossier.videoId,
    title: dossier.title || "",
    channelTitle: dossier.channelTitle,
    watchUrl: dossier.watchUrl,
    publishedAt: dossier.publishedAt || "",
    language: dossier.language || "fr",
    sourceKind: dossier.sourceKind || "srt",
    fullText: dossier.fullText,
    reviewed: Boolean(dossier.reviewed),
    claims: (dossier.claims || []).map((c) => ({
      id: c.id,
      claimText: c.claimText,
      speaker: c.speaker || "",
      timecode: c.timecode || "",
      resolution: {
        status: c.resolution.status,
        materialToCentralClaim: c.resolution.materialToCentralClaim,
        contradictsVerifiedSource: c.resolution.contradictsVerifiedSource,
        reason: c.resolution.reason || "",
        sourceRef: c.resolution.sourceRef || "",
      },
    })),
    claimsRequiringVerification: dossier.claimsRequiringVerification || [],
    directQuotes: dossier.directQuotes || [],
    opinions: dossier.opinions || [],
  });
}

export function computeCombinedResearchFingerprint(tab: Tab | undefined | null): string {
  const externalSourcesFingerprint = computeExternalSourcesFingerprint(tab);
  const dossierFingerprint = computeTranscriptDossierFingerprint(tab?.youtubeDossier);
  return contentFingerprint({
    externalSourcesFingerprint,
    dossierFingerprint,
  });
}

function hasRssOrPressExternalSources(tab: Tab | undefined | null): boolean {
  if (!tab) return false;
  if ((tab.originalArticle?.content || "").trim().length > 0) return true;
  if ((tab.originalArticle?.title || "").trim().length > 0 && (tab.sources?.length || 0) > 0) {
    return true;
  }
  if ((tab.sourceMetadata?.facts || []).some((f) => Boolean(f?.fact?.trim()))) return true;
  if (
    (tab.externalSources || []).some(
      (s) =>
        s.sourceKind !== "youtube" &&
        Boolean((s.content || s.excerpt || s.title || "").trim())
    )
  ) {
    return true;
  }
  if ((tab.clusterArticles || []).length > 0) return true;
  return false;
}

function isValidBooleanFlag(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function normalizeClaimTextKey(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function evaluateScriptGenerationReadiness(
  tab: Tab | undefined | null
): ScriptGenerationReadiness {
  const externalSourcesFingerprint = computeExternalSourcesFingerprint(tab);
  const dossier = tab?.youtubeDossier;
  const dossierFingerprint = computeTranscriptDossierFingerprint(dossier);
  const combinedFingerprint = contentFingerprint({
    externalSourcesFingerprint,
    dossierFingerprint,
  });

  const hasExternalSources = hasRssOrPressExternalSources(tab);
  const hasDossier = Boolean(dossier);
  const dossierReviewed = Boolean(
    dossier?.reviewed === true && tab?.researchState?.dossierReviewed !== false
  );

  const blockingReasons: string[] = [];
  const warnings: string[] = [];

  if (!hasExternalSources && !hasDossier) {
    blockingReasons.push(
      "Aucune source externe (RSS/article) ni dossier documentaire disponible pour générer un script."
    );
  } else if (hasDossier && !hasExternalSources) {
    blockingReasons.push(
      "Le contenu YouTube ne peut pas servir de preuve documentaire autonome : associez au moins une source RSS, article de presse ou source officielle."
    );
  }

  let unresolvedClaimsCount = 0;
  let unresolvedBlockingClaimsCount = 0;
  let contradictingUnresolvedCount = 0;
  let rejectedClaimsCount = 0;
  let verifiedClaimsCount = 0;
  let opinionAttributedCount = 0;

  if (dossier) {
    if (!dossier.fullText || !dossier.fullText.trim()) {
      blockingReasons.push(
        "Le dossier YouTube ne contient aucun texte de transcription vérifié."
      );
    }
    if (!dossierReviewed) {
      blockingReasons.push(
        "Le dossier YouTube doit être relu et marqué comme vérifié (reviewed) avant génération."
      );
    }

    const claims: DossierClaimEntry[] = Array.isArray(dossier.claims) ? dossier.claims : [];
    const seenClaimTexts = new Set<string>();

    for (const claim of claims) {
      seenClaimTexts.add(normalizeClaimTextKey(claim.claimText));
      const res = claim?.resolution;
      if (
        !res ||
        !isValidBooleanFlag(res.materialToCentralClaim) ||
        !isValidBooleanFlag(res.contradictsVerifiedSource)
      ) {
        unresolvedClaimsCount += 1;
        unresolvedBlockingClaimsCount += 1;
        blockingReasons.push(
          `Décision éditoriale incomplète sur « ${claim.claimText.slice(0, 64)} » (champs booléens requis).`
        );
        continue;
      }

      if (res.status === "verified") {
        verifiedClaimsCount += 1;
        if (res.contradictsVerifiedSource) {
          warnings.push(
            `Attention : l'affirmation « ${claim.claimText.slice(0, 56)} » est marquée vérifiée tout en contredisant une autre source.`
          );
        }
      } else if (res.status === "rejected") {
        rejectedClaimsCount += 1;
      } else if (res.status === "opinion_attributed") {
        opinionAttributedCount += 1;
      } else {
        // unresolved
        unresolvedClaimsCount += 1;
        if (res.contradictsVerifiedSource) {
          contradictingUnresolvedCount += 1;
          unresolvedBlockingClaimsCount += 1;
          blockingReasons.push(
            `Contradiction non résolue avec une source vérifiée : « ${claim.claimText.slice(0, 72)} ».`
          );
        } else if (res.materialToCentralClaim) {
          unresolvedBlockingClaimsCount += 1;
          blockingReasons.push(
            `Affirmation centrale non résolue dans le dossier : « ${claim.claimText.slice(0, 72)} ».`
          );
        } else {
          warnings.push(
            `Affirmation secondaire non résolue (exclue du script) : « ${claim.claimText.slice(0, 64)} ».`
          );
        }
      }
    }

    for (const pendingText of dossier.claimsRequiringVerification || []) {
      const norm = normalizeClaimTextKey(pendingText);
      if (!norm) continue;
      if (!seenClaimTexts.has(norm)) {
        unresolvedClaimsCount += 1;
        unresolvedBlockingClaimsCount += 1;
        blockingReasons.push(
          `Affirmation à vérifier non résolue : « ${pendingText.slice(0, 72)} ».`
        );
      }
    }
  }

  let provenanceMatchesCurrentSources = true;
  if (tab?.scriptProvenance) {
    provenanceMatchesCurrentSources =
      tab.scriptProvenance.externalSourcesFingerprint === externalSourcesFingerprint &&
      tab.scriptProvenance.dossierFingerprint === dossierFingerprint &&
      tab.scriptProvenance.combinedFingerprint === combinedFingerprint;
    if (!provenanceMatchesCurrentSources) {
      warnings.push(
        "Les sources externes ou le dossier YouTube ont été modifiés depuis la dernière génération du script."
      );
    }
  }

  return {
    canGenerate: blockingReasons.length === 0,
    hasExternalSources,
    hasDossier,
    dossierReviewed,
    unresolvedClaimsCount,
    unresolvedBlockingClaimsCount,
    contradictingUnresolvedCount,
    rejectedClaimsCount,
    verifiedClaimsCount,
    opinionAttributedCount,
    provenanceMatchesCurrentSources,
    externalSourcesFingerprint,
    dossierFingerprint,
    combinedFingerprint,
    blockingReasons,
    warnings,
  };
}

export interface StoryGateEvaluation {
  storyId: string;
  index: number;
  order: number;
  title: string;
  category?: NewsCategory;
  editorialStatus: EditorialStatus;
  hasValidScript: boolean;
  isApprovedStatus: boolean;
  isApprovalIntegrityValid: boolean;
  hasUnapprovedAiMedia: boolean;
  aiBlockingReasons: string[];
  hasResearchBlocker: boolean;
  researchBlockingReasons: string[];
  hasFactualBlocker: boolean;
  factualBlockingReasons: string[];
  factualWarnings: string[];
  factualEpistemicCounts?: Record<FiveWayEpistemicCategory, number>;
  invalidationReason?: TabApprovalValidationResult["reason"];
  isReadyForExport: boolean;
}

export interface EditionGateEvaluation {
  canExport: boolean;
  derivedEditorialStatus: EditorialStatus;
  approvedCount: number;
  validCount: number;
  totalCount: number;
  stories: StoryGateEvaluation[];
  blockingReasons: string[];
}

export function hasValidStoryScript(tab: Tab | undefined | null): boolean {
  const segments = tab?.manuscript?.segments;
  if (!segments || segments.length === 0) {
    return false;
  }
  return segments.some((seg) => {
    const primaryText = seg.text || seg.texts?.[0]?.text || seg.texts?.[0]?.displayText || "";
    return primaryText.trim().length > 0;
  });
}

/**
 * Derives the display/editorial NewsCategory for a story queue row, prioritizing the
 * story's resolved `broadcastCategory` (e.g. "International") over a potentially stale
 * source feed `tab.category` (e.g. "france").
 */
export function deriveStoryRowCategoryDisplay(
  tab: Pick<Tab, "broadcastCategory" | "category" | "originalArticle"> | undefined | null
): NewsCategory | undefined {
  if (!tab) return undefined;
  const rawBroadcast = String(tab.broadcastCategory || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
  if (rawBroadcast) {
    if (rawBroadcast.includes("international") || rawBroadcast.includes("monde")) {
      return "international";
    }
    if (rawBroadcast.includes("europe")) return "europe";
    if (rawBroadcast.includes("econom")) return "economie";
    if (rawBroadcast.includes("tech") || rawBroadcast.includes("science")) return "technologie";
    if (rawBroadcast.includes("societ")) return "societe";
    if (rawBroadcast.includes("france") || rawBroadcast.includes("politique")) return "france";
    return normalizeNewsCategory(tab.broadcastCategory);
  }
  if (tab.category) {
    return normalizeNewsCategory(tab.category);
  }
  if (tab.originalArticle?.category) {
    return normalizeNewsCategory(tab.originalArticle.category);
  }
  return undefined;
}

export function evaluateStoryReadiness(
  tab: Tab,
  index: number,
  productionContext?: ApprovalProductionContext | Config | null
): StoryGateEvaluation {
  const storyId = getTabStoryId(tab, index);
  const title = tab.manuscript?.meta?.title?.trim() || `Sujet #${index + 1}`;
  const category = deriveStoryRowCategoryDisplay(tab);
  const editorialStatus: EditorialStatus = tab.editorialStatus || "under_review";
  const validScript = hasValidStoryScript(tab);
  const isApprovedStatus = editorialStatus === "approved";
  const integrity = isTabApprovalValid(tab, productionContext);
  const isApprovalIntegrityValid = isApprovedStatus && integrity.valid;

  const aiBlockingReasons: string[] = [];
  (tab.manuscript?.segments || []).forEach((seg, segmentIndex) => {
    const rights = evaluateSegmentMediaRights(seg, {
      tabIndex: index,
      storyId,
      storyOrder: index + 1,
      storyTitle: title,
      segmentIndex,
      globalSegmentIndex: segmentIndex + 1,
    });
    if (rights.isAiReconstruction && rights.isBlocked) {
      aiBlockingReasons.push(
        `Séquence ${segmentIndex + 1} : ${rights.reason || "Illustration IA en attente de validation."}`
      );
    }
  });
  const hasUnapprovedAiMedia = aiBlockingReasons.length > 0;

  const researchBlockingReasons: string[] = [];
  const hasResearchArtifact = Boolean(
    tab.youtubeDossier || tab.researchState || tab.scriptProvenance
  );
  if (hasResearchArtifact) {
    const genReadiness = evaluateScriptGenerationReadiness(tab);
    if (tab.youtubeDossier && !genReadiness.canGenerate) {
      researchBlockingReasons.push(...genReadiness.blockingReasons);
    }
    if (tab.scriptProvenance && !genReadiness.provenanceMatchesCurrentSources) {
      researchBlockingReasons.push(
        "Les sources externes ou le dossier YouTube ont été modifiés depuis la génération du script — régénérez ou revalidez le script."
      );
    }
  }
  const hasResearchBlocker = researchBlockingReasons.length > 0;

  const factualGate = evaluateStoryFactualTraceabilityGate(tab);
  const factualBlockingReasons = factualGate.hasBlockingUnverifiedClaims
    ? factualGate.blockingReasons
    : [];
  const hasFactualBlocker = factualBlockingReasons.length > 0;

  return {
    storyId,
    index,
    order: index + 1,
    title,
    category,
    editorialStatus,
    hasValidScript: validScript,
    isApprovedStatus,
    isApprovalIntegrityValid,
    hasUnapprovedAiMedia,
    aiBlockingReasons,
    hasResearchBlocker,
    researchBlockingReasons,
    hasFactualBlocker,
    factualBlockingReasons,
    factualWarnings: factualGate.warnings,
    factualEpistemicCounts: factualGate.report.epistemicCounts,
    invalidationReason: integrity.reason,
    isReadyForExport:
      validScript &&
      isApprovedStatus &&
      isApprovalIntegrityValid &&
      !hasUnapprovedAiMedia &&
      !hasResearchBlocker &&
      !hasFactualBlocker,
  };
}

/**
 * Derive overall edition editorial status strictly from individual stories.
 * Never returns "approved" unless every story is individually approved with valid integrity.
 */
export function deriveEditionEditorialStatus(stories: StoryGateEvaluation[]): EditorialStatus {
  if (stories.length === 0) {
    return "under_review";
  }
  if (stories.every((s) => s.isReadyForExport)) {
    return "approved";
  }
  if (stories.some((s) => s.editorialStatus === "corrections_required")) {
    return "corrections_required";
  }
  if (
    stories.some(
      (s) =>
        s.editorialStatus === "under_review" ||
        (s.isApprovedStatus &&
          (!s.isApprovalIntegrityValid ||
            s.hasUnapprovedAiMedia ||
            s.hasResearchBlocker ||
            s.hasFactualBlocker))
    )
  ) {
    return "under_review";
  }
  if (stories.some((s) => s.editorialStatus === "script_generated")) {
    return "script_generated";
  }
  if (stories.some((s) => s.editorialStatus === "imported")) {
    return "imported";
  }
  return "under_review";
}

/**
 * Evaluate strict export eligibility for single-story projects and multi-story Daily Editions.
 */
export function evaluateEditionGate(
  tabs: Tab[] | undefined | null,
  productionContext?: ApprovalProductionContext | Config | null
): EditionGateEvaluation {
  const safeTabs = Array.isArray(tabs) ? tabs : [];
  if (safeTabs.length === 0) {
    return {
      canExport: false,
      derivedEditorialStatus: "under_review",
      approvedCount: 0,
      validCount: 0,
      totalCount: 0,
      stories: [],
      blockingReasons: ["L'édition ne contient aucun sujet."],
    };
  }

  const stories = safeTabs.map((tab, idx) =>
    evaluateStoryReadiness(tab, idx, productionContext)
  );
  const blockingReasons: string[] = [];

  for (const story of stories) {
    const prefix =
      safeTabs.length > 1 ? `Sujet #${story.order} (« ${story.title} »)` : `« ${story.title} »`;

    if (!story.hasValidScript) {
      blockingReasons.push(`${prefix} : aucun script valide.`);
    }
    if (!story.isApprovedStatus) {
      blockingReasons.push(`${prefix} : validation éditoriale requise.`);
    } else if (!story.isApprovalIntegrityValid) {
      if (story.invalidationReason === "metadata_changed") {
        blockingReasons.push(`${prefix} : métadonnées sources modifiées depuis la validation.`);
      } else if (story.invalidationReason === "missing_snapshot") {
        blockingReasons.push(`${prefix} : empreinte de validation manquante, revalidation requise.`);
      } else if (story.invalidationReason === "production_changed") {
        blockingReasons.push(`${prefix} : Modification après validation : l’approbation a été révoquée.`);
      } else {
        blockingReasons.push(`${prefix} : script modifié depuis la validation.`);
      }
    }
    if (story.hasUnapprovedAiMedia) {
      story.aiBlockingReasons.forEach((reason) => {
        blockingReasons.push(`${prefix} : ${reason}`);
      });
    }
    if (story.hasResearchBlocker) {
      story.researchBlockingReasons.forEach((reason) => {
        blockingReasons.push(`${prefix} : ${reason}`);
      });
    }
    if (story.hasFactualBlocker) {
      story.factualBlockingReasons.forEach((reason) => {
        blockingReasons.push(`${prefix} : ${reason}`);
      });
    }
  }

  const approvedCount = stories.filter((s) => s.isApprovedStatus).length;
  const validCount = stories.filter((s) => s.isReadyForExport).length;
  const canExport = stories.length > 0 && stories.every((s) => s.isReadyForExport);

  return {
    canExport,
    derivedEditorialStatus: deriveEditionEditorialStatus(stories),
    approvedCount,
    validCount,
    totalCount: stories.length,
    stories,
    blockingReasons,
  };
}

export interface ExportExecutionCheck {
  allowed: boolean;
  errorMessage?: string;
  gate: EditionGateEvaluation;
}

/**
 * Validate whether an export operation may proceed.
 * Project archive JSON export ("Projet AI News Studio") is treated as an editable backup,
 * whereas all publication formats (Vertical, Horizontal, Piste audio seule) require full approval.
 */
export function validateExportExecution(params: {
  tabs: Tab[];
  exportType: string;
  hasUnvalidatedRights?: boolean;
  mediaRightsReason?: string;
  productionContext?: ApprovalProductionContext | Config | null;
}): ExportExecutionCheck {
  const { tabs, exportType, hasUnvalidatedRights, mediaRightsReason, productionContext } = params;
  const gate = evaluateEditionGate(tabs, productionContext);

  if (exportType === "Projet AI News Studio") {
    return { allowed: true, gate };
  }

  if (!gate.canExport) {
    return {
      allowed: false,
      errorMessage: gate.blockingReasons[0] || "Validation éditoriale requise avant exportation.",
      gate,
    };
  }

  const evaluatedRights =
    hasUnvalidatedRights === undefined ? evaluateEditionMediaRights(tabs) : null;
  const rightsBlocked =
    hasUnvalidatedRights ?? (evaluatedRights ? !evaluatedRights.canExport : false);

  if (rightsBlocked) {
    return {
      allowed: false,
      errorMessage:
        mediaRightsReason ||
        evaluatedRights?.blockingReasons[0] ||
        "Export bloqué : certifiez la licence de tous les médias rendus avant l'export.",
      gate,
    };
  }

  return { allowed: true, gate };
}

