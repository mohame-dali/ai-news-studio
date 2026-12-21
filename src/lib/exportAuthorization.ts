import type { ApprovalProductionContext, Config, Tab } from "../types/index.ts";
import { evaluateEditionMediaRights, hasRequiredAiDisclosure, isAiReconstructionMedia } from "./renderedMedia.ts";
import {
  canonicalJsonStringify,
  computeTabApprovalFingerprint,
  extractApprovalProductionContext,
  getTabStoryId,
  sha256Hex,
} from "./scriptFingerprint.ts";

/**
 * Shared client/server ExportAuthorization token contract.
 *
 * Fingerprint payload structure (identical on browser and Node server):
 * - `approvalFingerprint`: SHA-256 hex of canonical `{ v: 1, stories: [{ storyId, approvalFingerprint }] }`
 *   where each `approvalFingerprint` is `computeTabApprovalFingerprint(tab, productionContext)`.
 * - `mediaRightsFingerprint`: SHA-256 hex of canonical `{ v: 1, segments: [...] }` covering active
 *   rendered media asset identity, license, validation state, rightsAudit hash, and blur region count.
 * - `aiReviewFingerprint`: SHA-256 hex of canonical `{ v: 1, aiSegments: [...] }` covering every active
 *   AI-generated asset's `generatedByAi`, `provenance`, `visualStatus`, `aiReviewedAt`, and disclosure flag.
 */
export type ExportAuthorization = {
  generationId: string;
  approvalFingerprint: string;
  mediaRightsFingerprint: string;
  aiReviewFingerprint: string;
  issuedAt: number;
  expiresAt: number;
  nonce: string;
  signature: string;
};

export type ExportFingerprints = {
  approvalFingerprint: string;
  mediaRightsFingerprint: string;
  aiReviewFingerprint: string;
};

export type ExportFrameBundleMetadata = {
  generationId: string;
  approvalFingerprint: string;
  mediaRightsFingerprint: string;
  aiReviewFingerprint: string;
  nonce: string;
};

export type ExportAuthorizeRequest = {
  generationId: string;
  tabs: Tab[];
  config?: Partial<Config> | null;
  productionContext?: ApprovalProductionContext | null;
  expectedFingerprints?: Partial<ExportFingerprints>;
};

export const EXPORT_AUTH_HEADER = "x-export-authorization";
export const EXPORT_AUTH_TTL_MS = 5 * 60 * 1000;

export function resolveProductionContextInput(
  configOrContext?: ApprovalProductionContext | Partial<Config> | null
): ApprovalProductionContext | undefined {
  if (!configOrContext) return undefined;
  if ("people" in configOrContext || "audio" in configOrContext || "player" in configOrContext) {
    return extractApprovalProductionContext(configOrContext as Partial<Config>);
  }
  return configOrContext as ApprovalProductionContext;
}

export function computeEditionApprovalFingerprint(
  tabs: Tab[],
  productionContext?: ApprovalProductionContext | Partial<Config> | null
): string {
  const ctx = resolveProductionContextInput(productionContext);
  const stories = (Array.isArray(tabs) ? tabs : []).map((tab, idx) => ({
    storyId: getTabStoryId(tab, idx),
    approvalFingerprint: computeTabApprovalFingerprint(tab, ctx),
  }));
  return sha256Hex(canonicalJsonStringify({ v: 1, stories }));
}

export function computeEditionMediaRightsFingerprint(tabs: Tab[]): string {
  const evalResult = evaluateEditionMediaRights(tabs);
  const segments = evalResult.segments.map((seg) => ({
    storyId: seg.storyId,
    segmentId: seg.segmentId,
    status: seg.status,
    requiresCertification: seg.requiresCertification,
    isBlocked: seg.isBlocked,
    assetId: seg.assetId,
    mediaUrl: seg.mediaUrl,
    license: seg.license,
    expectedHash: seg.expectedHash,
    auditHash: seg.audit?.hash ?? null,
    blurRegionsCount: seg.blurRegionsCount,
  }));
  return sha256Hex(canonicalJsonStringify({ v: 1, segments }));
}

export function computeEditionAiReviewFingerprint(tabs: Tab[]): string {
  const evalResult = evaluateEditionMediaRights(tabs);
  const aiSegments = evalResult.segments
    .filter((seg) => seg.isAiReconstruction || (seg.renderedMedia && isAiReconstructionMedia(seg.renderedMedia)))
    .map((seg) => {
      const media = seg.renderedMedia;
      return {
        storyId: seg.storyId,
        segmentId: seg.segmentId,
        assetId: seg.assetId,
        mediaUrl: seg.mediaUrl,
        provider: media && "provider" in media ? media.provider ?? null : null,
        provenance: media && "provenance" in media ? media.provenance ?? null : null,
        generatedByAi: media && "generatedByAi" in media ? Boolean(media.generatedByAi) : false,
        visualStatus: seg.aiVisualStatus ?? (media && "visualStatus" in media ? media.visualStatus ?? "pending_review" : "pending_review"),
        aiReviewedAt: media && "aiReviewedAt" in media ? media.aiReviewedAt ?? null : null,
        disclosurePresent: hasRequiredAiDisclosure(media),
        isBlocked: seg.isBlocked,
      };
    });
  return sha256Hex(canonicalJsonStringify({ v: 1, aiSegments }));
}

export function computeEditionExportFingerprints(
  tabs: Tab[],
  productionContext?: ApprovalProductionContext | Partial<Config> | null
): ExportFingerprints {
  return {
    approvalFingerprint: computeEditionApprovalFingerprint(tabs, productionContext),
    mediaRightsFingerprint: computeEditionMediaRightsFingerprint(tabs),
    aiReviewFingerprint: computeEditionAiReviewFingerprint(tabs),
  };
}
