import type { ApprovalProductionContext, Config, Tab } from "../types/index.ts";
import {
  ONE_MINUTE_BRIEF_MIN_WORDS,
  ONE_MINUTE_BRIEF_TARGET_SEC,
  getSpeechWordsPerSecond,
} from "./constants.ts";
import {
  type EditionGateEvaluation,
  evaluateEditionGate,
} from "./editorialGate.ts";
import {
  type EditionMediaRightsEvaluation,
  evaluateEditionMediaRights,
} from "./renderedMedia.ts";
import {
  ONE_MINUTE_BRIEF_EDITION_TITLE,
  TOP_5_24H_EDITION_TITLE,
} from "./editorialIntelligence.ts";

export type ExportBlockerKind =
  | "empty_edition"
  | "missing_script"
  | "approval_required"
  | "approval_invalidated"
  | "unapproved_ai_media"
  | "research_blocker"
  | "factual_unverified"
  | "media_rights";

export type ExportBlockerActionTarget =
  | "approve_story"
  | "open_segment_rights"
  | "open_story";

export interface ExportBlockerItem {
  id: string;
  kind: ExportBlockerKind;
  severity: "blocking";
  storyId?: string;
  storyIndex?: number;
  storyOrder?: number;
  storyTitle?: string;
  segmentId?: string;
  segmentIndex?: number;
  message: string;
  actionLabel: string;
  actionTarget: ExportBlockerActionTarget;
}

export interface InformativeEditorialNote {
  id: string;
  severity: "info";
  storyOrder?: number;
  storyTitle?: string;
  label: string;
  detail?: string;
}

export type MediaRightsMode = "strict" | "warn_only";

export interface EditionExportBlockerSummary {
  canExportCertified: boolean;
  gate: EditionGateEvaluation;
  mediaRights: EditionMediaRightsEvaluation;
  mediaRightsMode: MediaRightsMode;
  hasMediaRightsWarnings: boolean;
  mediaRightsWarnings: ExportBlockerItem[];
  blockers: ExportBlockerItem[];
  informativeNotes: InformativeEditorialNote[];
  headline: string;
}

export interface EditionDurationSummary {
  totalWords: number;
  estimatedSec: number;
  hasMeasuredAudio: boolean;
  targetSec: number | null;
  isBelowTarget: boolean;
  displayLabel: string;
  shortfallWarning: string | null;
}

export function countSpokenWordsSimple(text: string): number {
  const cleaned = (text || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[^\p{L}\p{N}'’-]+/gu, " ")
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

/**
 * Ensures draft export filenames always carry the `_BROUILLON` marker
 * immediately before the file extension without duplicating it.
 */
export function buildDraftFilename(baseTitle: string | null | undefined, extension: string): string {
  const cleanExt = extension.replace(/^\.+/, "").trim() || "mp4";
  const rawBase = (baseTitle || "video-actualite")
    .trim()
    .replace(new RegExp(`\\.${cleanExt}$`, "i"), "");
  const safeBase = rawBase || "video-actualite";
  const withSuffix = /_BROUILLON$/i.test(safeBase) ? safeBase : `${safeBase}_BROUILLON`;
  return `${withSuffix}.${cleanExt}`;
}

/**
 * Generates a clean default export filename slug from the edition's lead headline
 * rather than falling back to generic boilerplate titles like
 * "L'actualité mondiale en 1 minute". Truncates cleanly on a word/hyphen boundary
 * and reserves space for `_BROUILLON` when `isDraft` is true.
 */
export function buildExportFilenameSlug(params: {
  editionTitle?: string | null;
  leadHeadline?: string | null;
  storyCount?: number;
  isDraft?: boolean;
  maxLength?: number;
}): string {
  const ed = (params.editionTitle || "").trim();
  const lead = (params.leadHeadline || "").trim();
  const isGenericDefault =
    !ed ||
    ed === ONE_MINUTE_BRIEF_EDITION_TITLE ||
    ed === TOP_5_24H_EDITION_TITLE ||
    /^édition\s+(?:du\s+)?\d/i.test(ed);

  const chosen =
    (params.storyCount !== undefined && params.storyCount <= 1 && lead) || (isGenericDefault && lead)
      ? lead
      : ed || lead || "sujet-actualite";

  const DRAFT_SUFFIX = "_BROUILLON";
  const maxTotal = Math.max(16, Math.floor(params.maxLength ?? 72));
  const maxBaseLength = Math.max(
    12,
    maxTotal - (params.isDraft ? DRAFT_SUFFIX.length : 0)
  );

  const normalized = chosen
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  let slug = normalized;
  if (slug.length > maxBaseLength) {
    const slice = slug.slice(0, maxBaseLength);
    if (normalized[maxBaseLength] !== "-") {
      const lastHyphen = slice.lastIndexOf("-");
      slug = lastHyphen > 0 ? slice.slice(0, lastHyphen) : slice;
    } else {
      slug = slice;
    }
    slug = slug.replace(/-+$/g, "");
  }

  return slug || "sujet-actualite";
}

/**
 * Determines whether cached TikTok metadata in DownloadModal must be reset
 * when switching editions or reopening the modal for a different edition.
 */
export function shouldResetModalMetadata(params: {
  prevGenerationId: string | null | undefined;
  nextGenerationId: string | null | undefined;
  prevOpen: boolean;
  nextOpen: boolean;
}): boolean {
  const prevId = params.prevGenerationId || null;
  const nextId = params.nextGenerationId || null;
  if (prevId !== nextId) return true;
  if (!params.prevOpen && params.nextOpen && prevId !== nextId) return true;
  return false;
}

/**
 * Returns true when switching to a different edition ID without unmounting EditPage,
 * requiring pending saves to flush, in-flight generation to abort, and notices to reset.
 */
export function shouldResetEditionSwitchState(
  previousTargetId: string | null | undefined,
  nextTargetId: string | null | undefined
): boolean {
  return Boolean(previousTargetId && nextTargetId && previousTargetId !== nextTargetId);
}

/**
 * Computes estimated vs target duration for a project or edition.
 * Prefers measured TTS `seg.audioDuration` when available, otherwise uses the single
 * shared `getSpeechWordsPerSecond` rate.
 */
export function estimateEditionDurationSummary(params: {
  tabs: Tab[];
  broadcastStyle?: string;
  targetDurationSec?: number | null;
}): EditionDurationSummary {
  const { tabs, broadcastStyle } = params;
  const wps = getSpeechWordsPerSecond(broadcastStyle);
  let totalWords = 0;
  let totalEstimatedSec = 0;
  let hasMeasuredAudio = false;

  for (const tab of tabs || []) {
    for (const seg of tab?.manuscript?.segments || []) {
      const text = seg.text || seg.texts?.[0]?.displayText || seg.texts?.[0]?.text || "";
      const wc = countSpokenWordsSimple(text);
      totalWords += wc;
      if (typeof seg.audioDuration === "number" && Number.isFinite(seg.audioDuration) && seg.audioDuration > 0) {
        hasMeasuredAudio = true;
        totalEstimatedSec += seg.audioDuration;
      } else if (wc > 0) {
        totalEstimatedSec += wc / wps;
      }
    }
  }

  const estimatedSec = Math.round(totalEstimatedSec);
  const resolvedTarget =
    params.targetDurationSec !== undefined
      ? params.targetDurationSec
      : broadcastStyle === "ONE_MINUTE_BRIEF"
        ? ONE_MINUTE_BRIEF_TARGET_SEC
        : null;

  const isOneMinuteBrief = broadcastStyle === "ONE_MINUTE_BRIEF" || resolvedTarget === ONE_MINUTE_BRIEF_TARGET_SEC;
  const isBelowTarget =
    resolvedTarget !== null &&
    (isOneMinuteBrief
      ? estimatedSec < resolvedTarget - 8 || totalWords < ONE_MINUTE_BRIEF_MIN_WORDS
      : estimatedSec < resolvedTarget * 0.8);

  const displayLabel =
    resolvedTarget !== null
      ? `${estimatedSec} s estimées / ${resolvedTarget} s cible`
      : `${estimatedSec} s estimées`;

  const shortfallWarning =
    resolvedTarget !== null && isBelowTarget
      ? `Durée estimée insuffisante (${estimatedSec} s / ${resolvedTarget} s cible) : matière source factuelle limitée, aucun fait inventé.`
      : null;

  return {
    totalWords,
    estimatedSec,
    hasMeasuredAudio,
    targetSec: resolvedTarget,
    isBelowTarget,
    displayLabel,
    shortfallWarning,
  };
}

/**
 * Single shared source of truth summarizing true export blockers (which lock certified export)
 * separately from informative editorial indicators (which never block export).
 */
export function summarizeEditionExportBlockers(params: {
  tabs: Tab[];
  productionContext?: ApprovalProductionContext | Config | null;
  gate?: EditionGateEvaluation;
  mediaRights?: EditionMediaRightsEvaluation;
  mediaRightsMode?: MediaRightsMode;
}): EditionExportBlockerSummary {
  const safeTabs = Array.isArray(params.tabs) ? params.tabs : [];
  const gate = params.gate ?? evaluateEditionGate(safeTabs, params.productionContext);
  const mediaRights = params.mediaRights ?? evaluateEditionMediaRights(safeTabs);
  const mediaRightsMode: MediaRightsMode = params.mediaRightsMode ?? "warn_only";
  const blockers: ExportBlockerItem[] = [];
  const mediaRightsWarnings: ExportBlockerItem[] = [];
  const informativeNotes: InformativeEditorialNote[] = [];

  if (safeTabs.length === 0) {
    blockers.push({
      id: "empty-edition",
      kind: "empty_edition",
      severity: "blocking",
      message: "L'édition ne contient aucun sujet.",
      actionLabel: "Retour à l'éditeur",
      actionTarget: "open_story",
    });
  }

  for (const story of gate.stories) {
    const prefix =
      safeTabs.length > 1 ? `Sujet #${story.order} (« ${story.title} »)` : `« ${story.title} »`;

    if (!story.hasValidScript) {
      blockers.push({
        id: `missing-script-${story.storyId}`,
        kind: "missing_script",
        severity: "blocking",
        storyId: story.storyId,
        storyIndex: story.index,
        storyOrder: story.order,
        storyTitle: story.title,
        message: `${prefix} : aucun script valide.`,
        actionLabel: "Ouvrir le sujet",
        actionTarget: "open_story",
      });
    }

    if (!story.isApprovedStatus) {
      blockers.push({
        id: `approval-req-${story.storyId}`,
        kind: "approval_required",
        severity: "blocking",
        storyId: story.storyId,
        storyIndex: story.index,
        storyOrder: story.order,
        storyTitle: story.title,
        message: `${prefix} : validation éditoriale requise.`,
        actionLabel: safeTabs.length > 1 ? `Valider #${story.order}` : "Valider le sujet",
        actionTarget: "approve_story",
      });
    } else if (!story.isApprovalIntegrityValid) {
      const reasonMsg =
        story.invalidationReason === "metadata_changed"
          ? "métadonnées sources modifiées depuis la validation."
          : story.invalidationReason === "missing_snapshot"
            ? "empreinte de validation manquante, revalidation requise."
            : story.invalidationReason === "production_changed"
              ? "modification après validation : l’approbation a été révoquée."
              : "script modifié depuis la validation.";
      blockers.push({
        id: `approval-inv-${story.storyId}`,
        kind: "approval_invalidated",
        severity: "blocking",
        storyId: story.storyId,
        storyIndex: story.index,
        storyOrder: story.order,
        storyTitle: story.title,
        message: `${prefix} : ${reasonMsg}`,
        actionLabel: safeTabs.length > 1 ? `Revalider #${story.order}` : "Revalider",
        actionTarget: "approve_story",
      });
    }

    if (story.hasUnapprovedAiMedia) {
      story.aiBlockingReasons.forEach((reason, idx) => {
        blockers.push({
          id: `ai-media-${story.storyId}-${idx}`,
          kind: "unapproved_ai_media",
          severity: "blocking",
          storyId: story.storyId,
          storyIndex: story.index,
          storyOrder: story.order,
          storyTitle: story.title,
          message: `${prefix} : ${reason}`,
          actionLabel: "Vérifier l'IA",
          actionTarget: "open_story",
        });
      });
    }

    if (story.hasResearchBlocker) {
      story.researchBlockingReasons.forEach((reason, idx) => {
        blockers.push({
          id: `research-${story.storyId}-${idx}`,
          kind: "research_blocker",
          severity: "blocking",
          storyId: story.storyId,
          storyIndex: story.index,
          storyOrder: story.order,
          storyTitle: story.title,
          message: `${prefix} : ${reason}`,
          actionLabel: "Ouvrir le dossier",
          actionTarget: "open_story",
        });
      });
    }

    if (story.hasFactualBlocker) {
      story.factualBlockingReasons.forEach((reason, idx) => {
        blockers.push({
          id: `factual-${story.storyId}-${idx}`,
          kind: "factual_unverified",
          severity: "blocking",
          storyId: story.storyId,
          storyIndex: story.index,
          storyOrder: story.order,
          storyTitle: story.title,
          message: `${prefix} : ${reason}`,
          actionLabel: "Vérifier les faits",
          actionTarget: "open_story",
        });
      });
    }

    if (story.factualWarnings && story.factualWarnings.length > 0) {
      informativeNotes.push({
        id: `info-factual-${story.storyId}`,
        severity: "info",
        storyOrder: safeTabs.length > 1 ? story.order : undefined,
        storyTitle: story.title,
        label: `Traçabilité factuelle : ${story.factualWarnings.length} avertissement(s)`,
        detail: story.factualWarnings.join(" · "),
      });
    }

    // Collect informative (non-blocking) quality / attention indicators separately
    const tab = safeTabs[story.index];
    const sq = tab?.manuscript?.meta?.scriptQuality ?? tab?.sourceMetadata?.scriptQuality;
    if (sq) {
      const sqScore = Math.round(
        (sq.hookStrength + sq.factualDensity + sq.readability + sq.contextCoverage) / 4
      );
      informativeNotes.push({
        id: `info-sq-${story.storyId}`,
        severity: "info",
        storyOrder: safeTabs.length > 1 ? story.order : undefined,
        storyTitle: story.title,
        label: `Qualité script : ${sqScore}%`,
        detail:
          sq.warnings?.length > 0
            ? `${sq.warnings.length} point(s) d'attention (non bloquant)`
            : "Indicateur éditorial non bloquant",
      });
    }

    const ei = tab?.editorialIntelligence ?? tab?.manuscript?.meta?.editorialIntelligence;
    if (ei?.valueAssessment) {
      informativeNotes.push({
        id: `info-ei-${story.storyId}`,
        severity: "info",
        storyOrder: safeTabs.length > 1 ? story.order : undefined,
        storyTitle: story.title,
        label: `Valeur éditoriale : ${Math.round(ei.valueAssessment.overallScore)}%`,
        detail:
          ei.valueAssessment.warnings?.length > 0
            ? `${ei.valueAssessment.warnings.length} point(s) d'attention (non bloquant)`
            : "Indicateur éditorial non bloquant",
      });
    }
  }

  for (const item of mediaRights.blockingIssues) {
    const entry: ExportBlockerItem = {
      id: `rights-${item.storyId}-${item.segmentId}`,
      kind: "media_rights",
      severity: "blocking",
      storyId: item.storyId,
      storyIndex: item.tabIndex,
      storyOrder: item.storyOrder,
      storyTitle: item.storyTitle,
      segmentId: item.segmentId,
      segmentIndex: item.globalSegmentIndex,
      message: `${safeTabs.length > 1 ? `Sujet #${item.storyOrder} · ` : ""}Séquence ${item.globalSegmentIndex} (${item.segmentTitle}) : ${item.source} · ${item.license} — ${item.reason}`,
      actionLabel: `Séquence #${item.globalSegmentIndex}`,
      actionTarget: "open_segment_rights",
    };
    mediaRightsWarnings.push(entry);
    if (mediaRightsMode === "strict") {
      blockers.push(entry);
    }
  }

  const hasMediaRightsWarnings = mediaRightsWarnings.length > 0;
  const canExportCertified =
    mediaRightsMode === "warn_only"
      ? gate.canExport
      : gate.canExport && mediaRights.canExport;
  const headline = canExportCertified
    ? hasMediaRightsWarnings
      ? `Export autorisé avec ${mediaRightsWarnings.length} avertissement(s) droits médias.`
      : "Tous les verrous de publication certifiée sont levés."
    : !mediaRights.canExport && !gate.canExport && mediaRightsMode === "strict"
      ? `Export certifié bloqué : ${blockers.length} verrou(x) (validation éditoriale et droits médias)`
      : !mediaRights.canExport && mediaRightsMode === "strict"
        ? `Export certifié bloqué : droits médias non certifiés (${mediaRights.blockingIssues.length})`
        : gate.totalCount > 1
          ? `Export certifié bloqué : ${gate.validCount}/${gate.totalCount} ${gate.validCount > 1 ? "sujets validés" : "sujet validé"}`
          : "Export certifié bloqué : validation éditoriale requise";

  return {
    canExportCertified,
    gate,
    mediaRights,
    mediaRightsMode,
    hasMediaRightsWarnings,
    mediaRightsWarnings,
    blockers,
    informativeNotes,
    headline,
  };
}
