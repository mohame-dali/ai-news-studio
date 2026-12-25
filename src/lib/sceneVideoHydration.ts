import {
  buildMediaRightsAuditEntry,
  isFreeEditorialProviderLicense,
  isOpenCommonsLicense,
} from "@/lib/renderedMedia";
import {
  extractKeywords,
  fetchSegmentVideoBrollCandidates,
  type SegmentBrollSearchOptions,
} from "@/services/mediaService";
import type {
  ImageType,
  MediaAsset,
  MediaAssetType,
  SegmentType,
  Tab,
  VideoType,
} from "@/types";

export type ThumbnailPreviewMode = "video" | "image" | "map" | "canvas";

export interface SegmentThumbnailPreviewResolution {
  mode: ThumbnailPreviewMode;
  videoSrc?: string;
  posterUrl?: string;
  imageSrc?: string;
}

const PROVIDER_SOURCE_LABELS: Record<MediaAsset["provider"], string> = {
  wikimedia: "Wikimedia Commons",
  nasa: "NASA",
  pexels: "Pexels",
  pixabay: "Pixabay",
  unsplash: "Unsplash",
  europeana: "Europeana",
  openverse: "Openverse",
  internet_archive: "Internet Archive",
  eu_av_portal: "Commission européenne (AV Portal)",
  dvids: "DVIDS (U.S. DoD)",
  generated: "Reconstitution visuelle (IA)",
};

function isUsableMediaUrl(url?: string | null): url is string {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed === "undefined" || trimmed === "null") return false;
  if (trimmed.startsWith("data:image/svg+xml")) return false;
  return true;
}

export function formatVideoThumbnailSrc(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  return trimmed.includes("#") ? trimmed : `${trimmed}#t=0.1`;
}

/**
 * Resolves the exact thumbnail preview mode for a segment card:
 * - `"video"` only when a valid non-empty video URL exists and has not errored
 * - `"image"` when a valid image URL exists and has not errored
 * - `"map"` for geographic map assets
 * - `"canvas"` (`renderFrameAtTime` procedural preview) in all empty / fallback / error states
 */
export function resolveSegmentThumbnailPreviewMode(params: {
  media?: MediaAssetType | null;
  segment?: SegmentType | null;
  hasVideoError?: boolean;
  hasImageError?: boolean;
}): SegmentThumbnailPreviewResolution {
  const activeMedia = params.media ?? params.segment?.mainMedia ?? null;
  if (!activeMedia) {
    return { mode: "canvas" };
  }

  if (activeMedia.type === "map") {
    return { mode: "map" };
  }

  if (activeMedia.type === "video") {
    const rawUrl = "url" in activeMedia ? activeMedia.url : "";
    const posterRaw = "posterUrl" in activeMedia ? activeMedia.posterUrl : undefined;
    const posterUrl = isUsableMediaUrl(posterRaw) ? posterRaw.trim() : undefined;

    if (!isUsableMediaUrl(rawUrl) || params.hasVideoError) {
      return {
        mode: "canvas",
        ...(posterUrl ? { posterUrl } : {}),
      };
    }

    return {
      mode: "video",
      videoSrc: formatVideoThumbnailSrc(rawUrl),
      ...(posterUrl ? { posterUrl } : {}),
    };
  }

  const rawImageUrl = "url" in activeMedia ? activeMedia.url : "";
  if (!isUsableMediaUrl(rawImageUrl) || params.hasImageError) {
    return { mode: "canvas" };
  }

  return {
    mode: "image",
    imageSrc: rawImageUrl.trim(),
  };
}

/**
 * Returns true when a loaded segment has neither `subBeatAssets` nor an active `mediaUrl`.
 */
export function segmentNeedsBrollHydration(segment?: SegmentType | null): boolean {
  if (!segment) return false;
  if (segment.narrativeRole === "VIGILANCE" || segment.visualRequirement?.visualIntent === "epistemic_caution") {
    return false;
  }
  const hasSubBeats =
    Array.isArray(segment.subBeatAssets) && segment.subBeatAssets.length > 0;
  if (hasSubBeats) return false;

  const mainMedia = segment.mainMedia;
  const hasMainMediaUrl =
    Boolean(mainMedia) &&
    "url" in (mainMedia as MediaAssetType) &&
    isUsableMediaUrl((mainMedia as { url?: string }).url);

  return !hasMainMediaUrl;
}

export function buildSegmentBrollSearchQuery(
  segment: SegmentType,
  tab?: Tab
): string {
  const reqQuery = segment.visualRequirement?.searchQueries?.find((q) => q?.trim());
  if (reqQuery) return reqQuery.trim();

  const entity =
    segment.visualRequirement?.requiredEntities?.find((e) => e?.trim()) ||
    tab?.sourceMetadata?.facts?.find((f) => f.who || f.where)?.who ||
    tab?.sourceMetadata?.facts?.find((f) => f.where)?.where;

  const headline = (tab?.manuscript?.meta?.title || "").trim();
  const text = (segment.text || "").trim();
  const keywords = extractKeywords(text || headline, headline);

  const parts: string[] = [];
  if (entity) parts.push(entity.trim());
  for (const kw of keywords) {
    if (!parts.some((p) => p.toLowerCase().includes(kw.toLowerCase()))) {
      parts.push(kw);
    }
    if (parts.length >= 3) break;
  }

  return parts.join(" ").trim() || headline || "actualite monde";
}

export function isCommercialSafeLicenseForAutoCert(license?: string | null): boolean {
  const raw = (license || "").trim();
  if (!raw) return false;
  if (/\b(?:nc|nd|non-?commercial|no-?derivatives?|all rights reserved|tous droits|copyright)\b/i.test(raw)) {
    return false;
  }
  return isOpenCommonsLicense(raw) || isFreeEditorialProviderLicense(raw);
}

export function mediaAssetToSegmentMedia(asset: MediaAsset): MediaAssetType {
  const sourceLabel = PROVIDER_SOURCE_LABELS[asset.provider] || "Archive";
  const license = (asset.license || "").trim() || "Non spécifiée";
  const isAi = asset.provider === "generated" || asset.provenance === "AI_RECONSTRUCTION" || asset.generatedByAi === true;
  const shouldCertify =
    !isAi &&
    asset.editorialUseAllowed !== false &&
    isCommercialSafeLicenseForAutoCert(license);

  if (asset.mediaType === "video") {
    const duration =
      typeof asset.durationSec === "number" && Number.isFinite(asset.durationSec) && asset.durationSec > 0
        ? asset.durationSec
        : 8;
    const rawClipStart =
      typeof asset.clipStartSec === "number" && Number.isFinite(asset.clipStartSec) && asset.clipStartSec > 0
        ? asset.clipStartSec
        : 0;
    const startFrom = rawClipStart < duration ? rawClipStart : 0;
    const baseVideo: VideoType = {
      type: "video",
      url: asset.url,
      provider: asset.provider,
      mediaId: asset.mediaId,
      sourceUrl: asset.sourceUrl,
      ...(asset.localPath ? { localPath: asset.localPath } : {}),
      ...(asset.posterUrl ? { posterUrl: asset.posterUrl } : {}),
      durationSec: duration,
      ...(rawClipStart > 0 ? { clipStartSec: rawClipStart } : {}),
      startFrom,
      endAt: Math.min(duration, startFrom + 8),
      source: sourceLabel,
      license,
      byline: asset.attribution,
      description: asset.attribution,
      editorialUseAllowed: asset.editorialUseAllowed ?? true,
      ...(asset.virin ? { virin: asset.virin } : {}),
      ...(asset.nonEndorsementDisclaimer
        ? { nonEndorsementDisclaimer: asset.nonEndorsementDisclaimer }
        : {}),
      ...(asset.stateOfficialSource ? { stateOfficialSource: true } : {}),
      licenseValidated: shouldCertify,
      videoAsset: {
        id: asset.mediaId || `video-${Date.now()}`,
        title: asset.attribution || "Extrait vidéo B-Roll",
        duration,
        streamUrls: { mp4: asset.url },
      },
    };
    return shouldCertify
      ? { ...baseVideo, rightsAudit: buildMediaRightsAuditEntry(baseVideo) }
      : baseVideo;
  }

  const baseImage: ImageType = {
    type: "image",
    url: asset.url,
    imageAsset: {
      id: asset.mediaId || `image-${Date.now()}`,
      size: {
        width: 1080,
        height: 1920,
      },
      url: asset.url,
    },
    provider: asset.provider,
    mediaId: asset.mediaId,
    sourceUrl: asset.sourceUrl,
    ...(asset.localPath ? { localPath: asset.localPath } : {}),
    source: sourceLabel,
    license,
    byline: asset.attribution,
    description: asset.attribution,
    editorialUseAllowed: asset.editorialUseAllowed ?? true,
    ...(asset.virin ? { virin: asset.virin } : {}),
    ...(asset.nonEndorsementDisclaimer
      ? { nonEndorsementDisclaimer: asset.nonEndorsementDisclaimer }
      : {}),
    ...(asset.stateOfficialSource ? { stateOfficialSource: true } : {}),
    ...(isAi
      ? {
          provenance: "AI_RECONSTRUCTION" as const,
          generatedByAi: true,
          visualStatus: asset.visualStatus || "pending_review",
        }
      : {}),
    licenseValidated: shouldCertify,
  };
  return shouldCertify
    ? { ...baseImage, rightsAudit: buildMediaRightsAuditEntry(baseImage) }
    : baseImage;
}

function dedupeSubBeatAssets(assets: MediaAsset[]): MediaAsset[] {
  const seen = new Set<string>();
  const out: MediaAsset[] = [];
  for (const item of assets) {
    if (!item || !isUsableMediaUrl(item.url)) continue;
    const key = item.url.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= 4) break;
  }
  return out;
}

export function applyBrollAssetsToSegment(
  segment: SegmentType,
  assets: MediaAsset[],
  options: {
    activeIndex?: number;
    activateExternalMedia?: boolean;
  } = {}
): SegmentType {
  const normalizedAssets = dedupeSubBeatAssets(assets);
  if (normalizedAssets.length === 0) {
    return segment;
  }

  const rawIdx = options.activeIndex ?? 0;
  const activeIdx =
    rawIdx >= 0 && rawIdx < normalizedAssets.length ? rawIdx : 0;
  const primaryMedia = mediaAssetToSegmentMedia(normalizedAssets[activeIdx]);
  const isCertified = Boolean(primaryMedia.licenseValidated);

  const shouldClearBlockingScene = Boolean(
    options.activateExternalMedia === true ||
      (options.activateExternalMedia !== false &&
        (!segment.scene || segment.scene.type === "kinetic-type"))
  );

  const nextGraphicMode =
    shouldClearBlockingScene &&
    (segment.graphicMode === "number" ||
      segment.graphicMode === "quote" ||
      segment.graphicMode === "map")
      ? "auto"
      : segment.graphicMode;

  return {
    ...segment,
    subBeatAssets: normalizedAssets,
    mainMedia: primaryMedia,
    images: primaryMedia.type === "image" ? [primaryMedia] : [],
    ...(shouldClearBlockingScene ? { scene: undefined } : {}),
    ...(nextGraphicMode ? { graphicMode: nextGraphicMode } : {}),
    licenseValidated: isCertified,
    rightsAudit: isCertified ? primaryMedia.rightsAudit : undefined,
  };
}

export function selectSubBeatAssetOnSegment(
  segment: SegmentType,
  index: number
): SegmentType {
  const assets = segment.subBeatAssets || [];
  if (index < 0 || index >= assets.length) {
    return segment;
  }
  return applyBrollAssetsToSegment(segment, assets, {
    activeIndex: index,
    activateExternalMedia: true,
  });
}

export function removeSubBeatAssetOnSegment(
  segment: SegmentType,
  index: number
): SegmentType {
  const assets = [...(segment.subBeatAssets || [])];
  if (index < 0 || index >= assets.length) {
    return segment;
  }
  const [removed] = assets.splice(index, 1);
  if (assets.length === 0) {
    return {
      ...segment,
      subBeatAssets: undefined,
      mainMedia: undefined,
      images: [],
      licenseValidated: false,
      rightsAudit: undefined,
    };
  }

  const currentUrl =
    segment.mainMedia && "url" in segment.mainMedia
      ? (segment.mainMedia.url || "").trim().toLowerCase()
      : "";
  const removedWasActive =
    Boolean(removed?.url) && removed.url.trim().toLowerCase() === currentUrl;

  if (removedWasActive) {
    return applyBrollAssetsToSegment(segment, assets, {
      activeIndex: 0,
      activateExternalMedia: true,
    });
  }

  return {
    ...segment,
    subBeatAssets: assets,
  };
}

export async function hydrateSegmentBroll(params: {
  segment: SegmentType;
  tab?: Tab;
  fetchCandidates?: (opts: SegmentBrollSearchOptions) => Promise<MediaAsset[]>;
  queryOverride?: string;
  force?: boolean;
  activeIndex?: number;
}): Promise<{
  hydrated: boolean;
  segment: SegmentType;
  assets: MediaAsset[];
  reason?: string;
}> {
  const { segment, tab, queryOverride, force = false, activeIndex = 0 } = params;
  if (!force && !segmentNeedsBrollHydration(segment)) {
    return {
      hydrated: false,
      segment,
      assets: segment.subBeatAssets || [],
      reason: "segment_already_has_media",
    };
  }

  const query = (queryOverride || "").trim() || buildSegmentBrollSearchQuery(segment, tab);
  const entityNames = [
    ...(segment.visualRequirement?.requiredEntities || []),
    ...((tab?.sourceMetadata?.facts || []).flatMap((f) =>
      [f.who, f.where].filter((v): v is string => Boolean(v && v.trim()))
    )),
  ];

  const fetcher = params.fetchCandidates || fetchSegmentVideoBrollCandidates;
  const candidates = await fetcher({
    query,
    headline: tab?.manuscript?.meta?.title,
    segmentText: segment.text,
    entityNames,
    visualRequirement: segment.visualRequirement,
    limit: 4,
    includeImageFallback: true,
  });

  const normalized = dedupeSubBeatAssets(candidates);
  if (normalized.length === 0) {
    return {
      hydrated: false,
      segment,
      assets: [],
      reason: "no_verified_broll_found",
    };
  }

  const updatedSegment = applyBrollAssetsToSegment(segment, normalized, {
    activeIndex,
    activateExternalMedia: true,
  });

  return {
    hydrated: true,
    segment: updatedSegment,
    assets: updatedSegment.subBeatAssets || normalized,
  };
}
