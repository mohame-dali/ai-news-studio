import type {
  ApprovalProductionContext,
  Config,
  EditorialStatus,
  NewsCategory,
  Tab,
} from "../types/index.ts";
import { normalizeNewsCategory } from "../types/index.ts";
import {
  type TabApprovalValidationResult,
  getTabStoryId,
  isTabApprovalValid,
} from "./scriptFingerprint.ts";
import {
  evaluateEditionMediaRights,
  evaluateSegmentMediaRights,
} from "./renderedMedia.ts";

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

export function evaluateStoryReadiness(
  tab: Tab,
  index: number,
  productionContext?: ApprovalProductionContext | Config | null
): StoryGateEvaluation {
  const storyId = getTabStoryId(tab, index);
  const title = tab.manuscript?.meta?.title?.trim() || `Sujet #${index + 1}`;
  const category = tab.category
    ? normalizeNewsCategory(tab.category)
    : tab.originalArticle?.category
    ? normalizeNewsCategory(tab.originalArticle.category)
    : undefined;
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
    invalidationReason: integrity.reason,
    isReadyForExport:
      validScript && isApprovedStatus && isApprovalIntegrityValid && !hasUnapprovedAiMedia,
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
        (s.isApprovedStatus && (!s.isApprovalIntegrityValid || s.hasUnapprovedAiMedia))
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
