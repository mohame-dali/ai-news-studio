import type {
  MediaAssetType,
  MediaRightsUiState,
  SegmentType,
  Tab,
} from "../types/index.ts";
import {
  classifyMediaLicenseRights,
  evaluateEditionMediaRights,
  evaluateSegmentMediaRights,
  isAiReconstructionMedia,
  type MediaLicenseRightsClassification,
} from "./renderedMedia.ts";

export type TenFieldMediaProvenanceKey =
  | "originalUrl"
  | "sourcePlatform"
  | "creator"
  | "license"
  | "attributionRequirements"
  | "retrievedAt"
  | "originalFilename"
  | "localAssetLocation"
  | "mediaType"
  | "editorialUsage";

export interface TenFieldMediaProvenanceRecord {
  originalUrl: string | null;
  sourcePlatform: string | null;
  creator: string | null;
  license: string | null;
  attributionRequirements: {
    required: boolean;
    text: string | null;
    licenseUrl: string | null;
  };
  retrievedAt: string | null;
  originalFilename: string | null;
  localAssetLocation: string | null;
  mediaType: "image" | "video" | "ai_reconstruction" | "entity_vault" | "map";
  editorialUsage: {
    state: MediaRightsUiState;
    allowed: boolean;
    blocksExport: boolean;
    reason: string;
    commercialUseRestricted: boolean;
    noDerivativesRestriction: boolean;
    shareAlikeRequired: boolean;
  };
  rightsClassification: MediaLicenseRightsClassification;
  missingFields: TenFieldMediaProvenanceKey[];
  isCompleteProvenance: boolean;
  hasUnclearRights: boolean;
}

export interface SegmentMediaProvenanceAudit {
  tabIndex: number;
  storyId: string;
  segmentIndex: number;
  segmentId: string;
  hasRenderedMedia: boolean;
  media: TenFieldMediaProvenanceRecord | null;
  blocksExport: boolean;
  rightsReason?: string;
}

export interface EditionMediaProvenanceAudit {
  canExport: boolean;
  totalRenderedMedia: number;
  completeProvenanceCount: number;
  incompleteProvenanceCount: number;
  blockedMediaCount: number;
  segments: SegmentMediaProvenanceAudit[];
  blockingReasons: string[];
  warnings: string[];
}

export interface MediaReplacementProvenanceCheck {
  previousProvenance: TenFieldMediaProvenanceRecord | null;
  nextProvenance: TenFieldMediaProvenanceRecord;
  staledPreviousApproval: boolean;
  nextAssetClearedRightsGate: boolean;
  warnings: string[];
}

function isLocalUrlOrPath(raw?: string | null): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:")
  );
}

function extractFilenameFromUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return null;
  }
  try {
    const u = /^https?:\/\//i.test(trimmed)
      ? new URL(trimmed)
      : new URL(trimmed, "https://local.ainews");
    const lastSeg = u.pathname.split("/").filter(Boolean).pop() || "";
    const decoded = decodeURIComponent(lastSeg).trim();
    return decoded || null;
  } catch {
    const fallback = trimmed.split("?")[0].split("/").filter(Boolean).pop();
    return fallback?.trim() || null;
  }
}

function resolveMediaCategoryType(
  media: MediaAssetType
): "image" | "video" | "ai_reconstruction" | "entity_vault" | "map" {
  if (media.type === "map") return "map";
  if (isAiReconstructionMedia(media)) return "ai_reconstruction";
  const url = "url" in media ? media.url || "" : "";
  const mediaId = "mediaId" in media ? media.mediaId || "" : "";
  if (
    url.startsWith("/assets/entities/") ||
    mediaId.startsWith("local-vault-")
  ) {
    return "entity_vault";
  }
  return media.type === "video" ? "video" : "image";
}

export function auditMediaAssetProvenance(
  media: MediaAssetType,
  segmentContext?: { segment?: SegmentType }
): TenFieldMediaProvenanceRecord {
  const isAi = isAiReconstructionMedia(media);
  const rawUrl = "url" in media ? (media.url || "").trim() : "";
  const rawSourceUrl = "sourceUrl" in media ? (media.sourceUrl || "").trim() : "";
  const rawLocalPath = "localPath" in media ? (media.localPath || "").trim() : "";

  const originalUrl =
    (rawSourceUrl && /^https?:\/\//i.test(rawSourceUrl)
      ? rawSourceUrl
      : /^https?:\/\//i.test(rawUrl)
        ? rawUrl
        : rawSourceUrl || rawUrl) || null;

  const localAssetLocation =
    rawLocalPath ||
    (isLocalUrlOrPath(rawUrl) ? rawUrl : null) ||
    ("provenanceSidecarUrl" in media && media.provenanceSidecarUrl
      ? media.provenanceSidecarUrl
      : null);

  const sourcePlatform =
    ("provider" in media && media.provider ? media.provider : null) ||
    (media.source ? media.source : null) ||
    null;

  const creator =
    (media.author || ("artist" in media ? media.artist : undefined) || media.byline || "")
      .trim() || null;

  const rawLicense = (media.license || "").trim();
  const license = rawLicense || null;

  const rightsClassification = classifyMediaLicenseRights(rawLicense, {
    editorialUseAllowed:
      "editorialUseAllowed" in media ? media.editorialUseAllowed : undefined,
    licenseValidated:
      ("licenseValidated" in media ? media.licenseValidated : undefined) ??
      segmentContext?.segment?.licenseValidated,
    isAiReconstruction: isAi,
    aiVisualStatus: "visualStatus" in media ? media.visualStatus : undefined,
  });

  const attributionText =
    ("attribution" in media && typeof media.attribution === "string"
      ? media.attribution.trim()
      : "") ||
    (media.byline ? media.byline.trim() : "") ||
    (creator && license && sourcePlatform
      ? `${creator} / ${license} / ${sourcePlatform}`
      : null);

  const retrievedAt =
    ("retrievedAt" in media && media.retrievedAt ? media.retrievedAt.trim() : "") ||
    ("createdAt" in media && typeof (media as Record<string, unknown>).createdAt === "string"
      ? String((media as Record<string, unknown>).createdAt).trim()
      : "") ||
    media.rightsAudit?.validatedAt ||
    null;

  const originalFilename =
    extractFilenameFromUrl(originalUrl) ||
    extractFilenameFromUrl(rawUrl) ||
    extractFilenameFromUrl(localAssetLocation);

  const mediaType = resolveMediaCategoryType(media);

  const editorialBlocked =
    rightsClassification.state === "missing_license" ||
    rightsClassification.state === "rejected" ||
    !rightsClassification.editorialUseAllowed;

  const missingFields: TenFieldMediaProvenanceKey[] = [];
  if (!originalUrl) missingFields.push("originalUrl");
  if (!sourcePlatform) missingFields.push("sourcePlatform");
  if (!creator) missingFields.push("creator");
  if (!license && !isAi) missingFields.push("license");
  if (rightsClassification.attributionRequired && !attributionText) {
    missingFields.push("attributionRequirements");
  }
  if (!retrievedAt) missingFields.push("retrievedAt");
  if (!originalFilename && mediaType !== "map") missingFields.push("originalFilename");
  if (!localAssetLocation && mediaType === "entity_vault") {
    missingFields.push("localAssetLocation");
  }

  return {
    originalUrl,
    sourcePlatform,
    creator,
    license,
    attributionRequirements: {
      required: rightsClassification.attributionRequired,
      text: attributionText,
      licenseUrl: (media.licenseUrl || "").trim() || null,
    },
    retrievedAt,
    originalFilename,
    localAssetLocation,
    mediaType,
    editorialUsage: {
      state: rightsClassification.state,
      allowed: !editorialBlocked,
      blocksExport: editorialBlocked || rightsClassification.state === "requires_review",
      reason: rightsClassification.reason,
      commercialUseRestricted: rightsClassification.commercialUseRestricted,
      noDerivativesRestriction: rightsClassification.noDerivativesRestriction,
      shareAlikeRequired: rightsClassification.shareAlikeRequired,
    },
    rightsClassification,
    missingFields,
    isCompleteProvenance:
      missingFields.filter((f) => f !== "localAssetLocation").length === 0,
    hasUnclearRights:
      rightsClassification.state === "missing_license" ||
      rightsClassification.state === "requires_review" ||
      rightsClassification.state === "rejected" ||
      !rightsClassification.editorialUseAllowed,
  };
}

export function auditEditionMediaProvenance(
  tabs: Tab[]
): EditionMediaProvenanceAudit {
  const rightsEval = evaluateEditionMediaRights(tabs);
  const segments: SegmentMediaProvenanceAudit[] = [];
  const warnings: string[] = [];

  let totalRenderedMedia = 0;
  let completeProvenanceCount = 0;
  let incompleteProvenanceCount = 0;
  let blockedMediaCount = 0;

  tabs.forEach((tab, tabIndex) => {
    const storyId = tab.storyId || tab.projectId || `story-${tabIndex + 1}`;
    const storyTitle = tab.manuscript?.meta?.title || tab.originalArticle?.title || `Sujet #${tabIndex + 1}`;
    (tab.manuscript?.segments || []).forEach((seg, segmentIndex) => {
      const segRights = evaluateSegmentMediaRights(seg, {
        tabIndex,
        storyId,
        storyOrder: tabIndex + 1,
        storyTitle,
        segmentIndex,
        globalSegmentIndex: segmentIndex + 1,
      });
      const rendered = segRights.renderedMedia;
      if (!rendered) {
        segments.push({
          tabIndex,
          storyId,
          segmentIndex,
          segmentId: String(seg.id ?? segmentIndex + 1),
          hasRenderedMedia: false,
          media: null,
          blocksExport: false,
        });
        return;
      }

      totalRenderedMedia += 1;
      const provenance = auditMediaAssetProvenance(rendered, { segment: seg });
      const blocks = segRights.isBlocked || provenance.editorialUsage.blocksExport;
      if (provenance.isCompleteProvenance) {
        completeProvenanceCount += 1;
      } else {
        incompleteProvenanceCount += 1;
        warnings.push(
          `Scène ${seg.id ?? segmentIndex + 1} (${storyId}) : métadonnées de provenance incomplètes (${provenance.missingFields.join(", ")}).`
        );
      }
      if (blocks) {
        blockedMediaCount += 1;
      }

      segments.push({
        tabIndex,
        storyId,
        segmentIndex,
        segmentId: String(seg.id ?? segmentIndex + 1),
        hasRenderedMedia: true,
        media: provenance,
        blocksExport: blocks,
        rightsReason: segRights.reason || provenance.editorialUsage.reason,
      });
    });
  });

  return {
    canExport: rightsEval.canExport && blockedMediaCount === 0,
    totalRenderedMedia,
    completeProvenanceCount,
    incompleteProvenanceCount,
    blockedMediaCount,
    segments,
    blockingReasons: rightsEval.blockingReasons,
    warnings: Array.from(new Set(warnings)),
  };
}

export function auditMediaReplacementTransition(
  previousMedia: MediaAssetType | undefined | null,
  nextMedia: MediaAssetType,
  tabAfterReplacement?: Tab
): MediaReplacementProvenanceCheck {
  const previousProvenance = previousMedia
    ? auditMediaAssetProvenance(previousMedia)
    : null;
  const nextProvenance = auditMediaAssetProvenance(nextMedia);
  const warnings: string[] = [];

  if (nextProvenance.hasUnclearRights) {
    warnings.push(
      `Le média de remplacement présente des droits non validés (${nextProvenance.editorialUsage.reason}).`
    );
  }
  if (!nextProvenance.isCompleteProvenance) {
    warnings.push(
      `Provenance incomplète sur le média de remplacement : ${nextProvenance.missingFields.join(", ")}.`
    );
  }

  const staledPreviousApproval = tabAfterReplacement
    ? !tabAfterReplacement.approval && !tabAfterReplacement.approvedFingerprint
    : true;

  return {
    previousProvenance,
    nextProvenance,
    staledPreviousApproval,
    nextAssetClearedRightsGate: !nextProvenance.hasUnclearRights,
    warnings,
  };
}
