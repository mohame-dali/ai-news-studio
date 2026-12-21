import {
  buildMediaRightsAuditEntry,
  evaluateSegmentMediaRights,
  isFreeEditorialProviderLicense,
  isOpenCommonsLicense,
  type MediaRightsStatus,
} from "@/lib/renderedMedia";
import type {
  MediaAsset,
  SegmentType,
  Tab,
  VideoType,
} from "@/types";

export const ALLOWLISTED_MEDIA_PROXY_HOSTS = new Set<string>([
  "commons.wikimedia.org",
  "upload.wikimedia.org",
  "fr.wikipedia.org",
  "en.wikipedia.org",
  "images-api.nasa.gov",
  "images-assets.nasa.gov",
  "api.pexels.com",
  "videos.pexels.com",
  "images.pexels.com",
  "cdn.pixabay.com",
  "pixabay.com",
  "vod-progressive.akamaized.net",
  "images.unsplash.com",
  "api.openverse.org",
]);

function isUsableUrl(raw?: string | null): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "undefined" || trimmed === "null") return false;
  return true;
}

/**
 * Routes allowlisted remote HTTPS media URLs through `/api/media/proxy`
 * when direct browser playback encounters CORS or network restrictions.
 */
export function buildMediaProxyUrl(rawUrl?: string | null): string | null {
  if (!isUsableUrl(rawUrl)) return null;
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith("/api/media/")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (!ALLOWLISTED_MEDIA_PROXY_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    return `/api/media/proxy?url=${encodeURIComponent(parsed.toString())}`;
  } catch {
    return null;
  }
}

export interface ClampedVideoTrimBounds {
  startSec: number;
  endSec: number;
  durationSec: number;
}

/**
 * Clamps trim bounds strictly against a real positive `durationSec`.
 * Returns `null` when duration is unknown or invalid (never invents a 15.0s fallback).
 */
export function clampVideoTrimBounds(params: {
  startSec?: number | null;
  endSec?: number | null;
  durationSec?: number | null;
  minSpanSec?: number;
}): ClampedVideoTrimBounds | null {
  const rawDuration = params.durationSec;
  if (
    typeof rawDuration !== "number" ||
    !Number.isFinite(rawDuration) ||
    rawDuration <= 0
  ) {
    return null;
  }

  const duration = Number(rawDuration.toFixed(2));
  const requestedMinSpan =
    typeof params.minSpanSec === "number" &&
    Number.isFinite(params.minSpanSec) &&
    params.minSpanSec > 0
      ? params.minSpanSec
      : 0.5;
  const minSpan = Math.min(requestedMinSpan, Math.max(0.05, duration * 0.5));

  const rawStart =
    typeof params.startSec === "number" && Number.isFinite(params.startSec)
      ? params.startSec
      : 0;
  const maxStart = Math.max(0, Number((duration - minSpan).toFixed(2)));
  const startSec = Number(Math.max(0, Math.min(rawStart, maxStart)).toFixed(2));

  const defaultEnd = Math.min(duration, Math.max(startSec + minSpan, 8));
  const rawEnd =
    typeof params.endSec === "number" &&
    Number.isFinite(params.endSec) &&
    params.endSec > startSec
      ? params.endSec
      : defaultEnd;

  const minEnd = Math.min(duration, Number((startSec + minSpan).toFixed(2)));
  const endSec = Number(Math.max(minEnd, Math.min(rawEnd, duration)).toFixed(2));

  return {
    startSec,
    endSec,
    durationSec: duration,
  };
}

/**
 * Clamps preview `currentTime` safely away from the dead tail frame (`duration`)
 * so the player never lands on a blank black frame at `duration / duration`.
 */
export function clampPreviewTimestamp(
  timeSec: number,
  totalDuration: number
): number {
  if (!Number.isFinite(totalDuration) || totalDuration <= 0) {
    return 0;
  }
  const safeInput = Number.isFinite(timeSec) ? timeSec : 0;
  const safeTailCeiling = Math.max(0, totalDuration - 0.05);
  return Math.min(Math.max(0, safeInput), safeTailCeiling);
}

export interface InitialVideoModalState {
  url: string;
  posterUrl?: string;
  startFrom: number;
  endAt?: number;
  durationSec: number | null;
  byline: string;
  author: string;
  source: string;
  license: string;
  licenseUrl: string;
  description: string;
  provider?: VideoType["provider"];
  mediaId?: string;
  sourceUrl?: string;
  localPath?: string;
  licenseValidated: boolean;
  editorialUseAllowed?: boolean;
  rightsAudit?: VideoType["rightsAudit"];
  blurRegions?: VideoType["blurRegions"];
  virin?: string;
  nonEndorsementDisclaimer?: string;
  stateOfficialSource?: boolean;
  videoAssetId?: string;
  videoAssetTitle?: string;
}

/**
 * Pre-fills the video trim modal exclusively from the active segment's real media
 * (`video`, `segment.mainMedia`, or `segment.subBeatAssets[activeIndex]`).
 * Returns empty fields and `durationSec: null` when no video is attached.
 */
export function resolveInitialVideoModalState(params: {
  video?: VideoType | null;
  segment?: SegmentType | null;
}): InitialVideoModalState {
  const seg = params.segment ?? undefined;
  const segMainVideo =
    seg?.mainMedia?.type === "video" ? seg.mainMedia : undefined;
  const activeVideo =
    params.video && isUsableUrl(params.video.url)
      ? params.video
      : segMainVideo && isUsableUrl(segMainVideo.url)
        ? segMainVideo
        : undefined;

  const activeUrl = activeVideo?.url?.trim() || "";
  const matchedSubBeat =
    activeUrl && Array.isArray(seg?.subBeatAssets)
      ? seg.subBeatAssets.find(
          (item) =>
            item.url?.trim().toLowerCase() === activeUrl.toLowerCase()
        )
      : undefined;

  const rawDuration =
    activeVideo?.durationSec ??
    activeVideo?.videoAsset?.duration ??
    matchedSubBeat?.durationSec ??
    null;

  const validDuration =
    typeof rawDuration === "number" &&
    Number.isFinite(rawDuration) &&
    rawDuration > 0
      ? Number(rawDuration.toFixed(2))
      : null;

  const initialStartCandidate =
    activeVideo?.startFrom ?? matchedSubBeat?.clipStartSec ?? 0;

  const clamped =
    validDuration !== null
      ? clampVideoTrimBounds({
          startSec: initialStartCandidate,
          endSec: activeVideo?.endAt ?? Math.min(validDuration, 8),
          durationSec: validDuration,
        })
      : null;

  return {
    url: activeUrl,
    posterUrl:
      (isUsableUrl(activeVideo?.posterUrl) ? activeVideo.posterUrl.trim() : undefined) ||
      (isUsableUrl(matchedSubBeat?.posterUrl) ? matchedSubBeat.posterUrl.trim() : undefined),
    startFrom: clamped
      ? clamped.startSec
      : typeof initialStartCandidate === "number" && Number.isFinite(initialStartCandidate)
        ? Math.max(0, initialStartCandidate)
        : 0,
    endAt: clamped
      ? clamped.endSec
      : typeof activeVideo?.endAt === "number" &&
          Number.isFinite(activeVideo.endAt) &&
          activeVideo.endAt > 0
        ? activeVideo.endAt
        : undefined,
    durationSec: validDuration,
    byline: activeVideo?.byline || matchedSubBeat?.attribution || "",
    author: activeVideo?.author || "",
    source: activeVideo?.source || "",
    license: activeVideo?.license || matchedSubBeat?.license || "",
    licenseUrl: activeVideo?.licenseUrl || "",
    description: activeVideo?.description || matchedSubBeat?.attribution || "",
    provider: activeVideo?.provider || matchedSubBeat?.provider,
    mediaId: activeVideo?.mediaId || matchedSubBeat?.mediaId,
    sourceUrl: activeVideo?.sourceUrl || matchedSubBeat?.sourceUrl,
    localPath: activeVideo?.localPath || matchedSubBeat?.localPath,
    licenseValidated: Boolean(activeVideo?.licenseValidated),
    editorialUseAllowed:
      activeVideo?.editorialUseAllowed ?? matchedSubBeat?.editorialUseAllowed,
    rightsAudit: activeVideo?.rightsAudit,
    blurRegions: activeVideo?.blurRegions,
    virin: activeVideo?.virin || matchedSubBeat?.virin,
    nonEndorsementDisclaimer:
      activeVideo?.nonEndorsementDisclaimer ||
      matchedSubBeat?.nonEndorsementDisclaimer,
    stateOfficialSource:
      activeVideo?.stateOfficialSource ?? matchedSubBeat?.stateOfficialSource,
    videoAssetId: activeVideo?.videoAsset?.id,
    videoAssetTitle: activeVideo?.videoAsset?.title,
  };
}

function isAutoCertifiableOpenLicense(license?: string | null): boolean {
  const raw = (license || "").trim();
  if (!raw) return false;
  if (
    /\b(?:nc|nd|non-?commercial|no-?derivatives?|all rights reserved|tous droits|copyright)\b/i.test(
      raw
    )
  ) {
    return false;
  }
  return isOpenCommonsLicense(raw) || isFreeEditorialProviderLicense(raw);
}

export interface AppliedVideoSegmentResult {
  segment: SegmentType;
  video: VideoType;
  rightsStatus: MediaRightsStatus;
  missingSourceOrLicense: boolean;
}

/**
 * Applies saved video clip settings to a segment, synchronizing `mainMedia`,
 * `subBeatAssets`, clearing blocking internal scenes so external media rights become active,
 * and evaluating P0-A rights status.
 */
export function buildAppliedVideoSegmentUpdate(params: {
  segment: SegmentType;
  videoPayload: VideoType;
  subBeatAssets?: MediaAsset[];
  tab?: Tab;
}): AppliedVideoSegmentResult {
  const { segment, videoPayload } = params;
  const source = videoPayload.source?.trim() || "";
  const license = videoPayload.license?.trim() || "";
  const missingSourceOrLicense = !source || !license;

  const canAutoCertify =
    !missingSourceOrLicense &&
    videoPayload.editorialUseAllowed !== false &&
    isAutoCertifiableOpenLicense(license);

  const normalizedVideo: VideoType = {
    ...videoPayload,
    type: "video",
    url: videoPayload.url.trim(),
    ...(source ? { source } : { source: undefined }),
    ...(license ? { license } : { license: undefined }),
    licenseValidated: canAutoCertify
      ? true
      : missingSourceOrLicense
        ? false
        : Boolean(videoPayload.licenseValidated),
  };

  const auditedVideo: VideoType = normalizedVideo.licenseValidated
    ? {
        ...normalizedVideo,
        rightsAudit:
          normalizedVideo.rightsAudit || buildMediaRightsAuditEntry(normalizedVideo),
      }
    : {
        ...normalizedVideo,
        rightsAudit: undefined,
      };

  const baseSubBeats = [...(params.subBeatAssets ?? segment.subBeatAssets ?? [])];
  const existingIdx = baseSubBeats.findIndex(
    (item) => item.url?.trim().toLowerCase() === auditedVideo.url.toLowerCase()
  );
  const clipAsset: MediaAsset = {
    provider: auditedVideo.provider || "wikimedia",
    mediaId: auditedVideo.mediaId || auditedVideo.videoAsset?.id || `vid-${Date.now()}`,
    url: auditedVideo.url,
    ...(auditedVideo.localPath ? { localPath: auditedVideo.localPath } : {}),
    license: license || "Licence à vérifier",
    attribution:
      auditedVideo.byline ||
      auditedVideo.author ||
      source ||
      auditedVideo.description ||
      "Extrait vidéo",
    sourceUrl: auditedVideo.sourceUrl || auditedVideo.url,
    mediaType: "video",
    ...(typeof auditedVideo.durationSec === "number" && auditedVideo.durationSec > 0
      ? { durationSec: auditedVideo.durationSec }
      : typeof auditedVideo.videoAsset?.duration === "number" &&
          auditedVideo.videoAsset.duration > 0
        ? { durationSec: auditedVideo.videoAsset.duration }
        : {}),
    ...(auditedVideo.posterUrl ? { posterUrl: auditedVideo.posterUrl } : {}),
    editorialUseAllowed: auditedVideo.editorialUseAllowed ?? true,
  };

  if (existingIdx >= 0) {
    baseSubBeats[existingIdx] = { ...baseSubBeats[existingIdx], ...clipAsset };
  } else {
    baseSubBeats.unshift(clipAsset);
  }
  const nextSubBeats = baseSubBeats.slice(0, 4);

  const nextGraphicMode =
    segment.graphicMode === "number" ||
    segment.graphicMode === "quote" ||
    segment.graphicMode === "map"
      ? "auto"
      : segment.graphicMode;

  const nextSegment: SegmentType = {
    ...segment,
    mainMedia: auditedVideo,
    images: [],
    subBeatAssets: nextSubBeats,
    scene: undefined,
    ...(nextGraphicMode ? { graphicMode: nextGraphicMode } : {}),
    licenseValidated: Boolean(auditedVideo.licenseValidated),
    rightsAudit: auditedVideo.rightsAudit,
  };

  const rightsEval = evaluateSegmentMediaRights(nextSegment);

  return {
    segment: nextSegment,
    video: auditedVideo,
    rightsStatus: rightsEval.status,
    missingSourceOrLicense,
  };
}
