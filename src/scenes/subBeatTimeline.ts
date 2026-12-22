import type { MediaAsset, MediaAssetType, SegmentType } from "@/types";
import { sampleAnimePreset } from "./animeMotionBridge";

export interface SubBeatWindowState {
  windowIndex: number;
  totalWindows: number;
  windowDurationSec: number;
  localTimeSec: number;
  windowProgress: number;
  mode: "single" | "2-up-split";
  primaryAsset: MediaAsset | null;
  secondaryAsset: MediaAsset | null;
  slideInProgress: number;
  dividerWidthPx: number;
  kenBurnsScale: number;
  kenBurnsDirection: "zoom-in" | "zoom-out";
}

function normalizeLegacyMediaToAsset(
  media: MediaAssetType | undefined | null,
  fallbackIndex: number
): MediaAsset | null {
  if (!media || media.type === "map") return null;
  const rawUrl = "url" in media && typeof media.url === "string" ? media.url.trim() : "";
  if (!rawUrl || rawUrl.startsWith("data:image/svg+xml")) return null;

  const isVideo =
    media.type === "video" || rawUrl.includes(".mp4") || rawUrl.includes(".webm");
  const provider =
    "provider" in media && media.provider ? media.provider : "wikimedia";
  const license = (media.license || "").trim() || "Non spécifiée";
  const source = media.source?.trim() || "Archive";
  const author = media.author?.trim() || media.byline?.trim() || source;
  const attribution =
    media.byline?.trim() ||
    `${isVideo ? "Vidéo" : "Photo"} : ${author} · ${license} · ${source}`;

  return {
    provider,
    mediaId: String(("mediaId" in media && media.mediaId) || `${provider}-${fallbackIndex}`),
    url: rawUrl,
    license,
    attribution,
    sourceUrl: ("sourceUrl" in media && media.sourceUrl) || rawUrl,
    mediaType: isVideo ? "video" : "image",
    ...(media.type === "video" && "durationSec" in media && typeof media.durationSec === "number"
      ? { durationSec: media.durationSec }
      : {}),
    ...(media.type === "video" && "posterUrl" in media && media.posterUrl
      ? { posterUrl: media.posterUrl }
      : {}),
    editorialUseAllowed:
      "editorialUseAllowed" in media && typeof media.editorialUseAllowed === "boolean"
        ? media.editorialUseAllowed
        : true,
    ...("provenance" in media && media.provenance ? { provenance: media.provenance } : {}),
    ...("generatedByAi" in media && media.generatedByAi ? { generatedByAi: true } : {}),
    ...("visualStatus" in media && media.visualStatus ? { visualStatus: media.visualStatus } : {}),
  };
}

/**
 * Collects up to 4 deduplicated candidate B-roll assets for a segment, preferring
 * explicit `segment.subBeatAssets` and gracefully falling back to legacy/scene media.
 */
export function collectSegmentSubBeatAssets(segment: SegmentType): MediaAsset[] {
  const seen = new Set<string>();
  const collected: MediaAsset[] = [];

  const pushUnique = (asset: MediaAsset | null | undefined) => {
    if (!asset?.url) return;
    const key = asset.url.trim().toLowerCase();
    if (!key || key.startsWith("data:image/svg+xml") || seen.has(key)) return;
    seen.add(key);
    collected.push(asset);
  };

  if (Array.isArray(segment.subBeatAssets)) {
    for (const asset of segment.subBeatAssets) {
      pushUnique(asset);
      if (collected.length >= 4) return collected;
    }
  }

  pushUnique(normalizeLegacyMediaToAsset(segment.mainMedia, 0));
  if (Array.isArray(segment.images)) {
    segment.images.forEach((img, idx) => {
      if (collected.length < 4) {
        pushUnique(normalizeLegacyMediaToAsset(img, idx + 1));
      }
    });
  }

  const sc = segment.scene;
  if (sc && (sc.type === "offline-map" || sc.type === "layered-illustration")) {
    const primarySceneUrl = (sc.mediaUrl || sc.photoUrl || "").trim();
    if (primarySceneUrl && collected.length < 4) {
      pushUnique({
        provider: sc.isAiGenerated ? "generated" : "wikimedia",
        mediaId: `scene-primary-${String(segment.id)}`,
        url: primarySceneUrl,
        license: sc.mediaLicense || "CC BY",
        attribution:
          sc.mediaAttribution ||
          (sc.sourceLabel ? `Photo : ${sc.sourceLabel}` : "Photo : Archive documentaire"),
        sourceUrl: primarySceneUrl,
        mediaType: "image",
        editorialUseAllowed: true,
        ...(sc.isAiGenerated ? { provenance: "AI_RECONSTRUCTION", generatedByAi: true } : {}),
      });
    }
    const secondarySceneUrl = (sc.secondaryMediaUrl || "").trim();
    if (secondarySceneUrl && collected.length < 4) {
      pushUnique({
        provider: "wikimedia",
        mediaId: `scene-secondary-${String(segment.id)}`,
        url: secondarySceneUrl,
        license: sc.mediaLicense || "CC BY",
        attribution: sc.mediaAttribution || "Photo : Archive documentaire",
        sourceUrl: secondarySceneUrl,
        mediaType: "image",
        editorialUseAllowed: true,
      });
    }
  }

  return collected.slice(0, 4);
}

/**
 * Pure deterministic sub-beat state resolver across ~4.5s visual windows within a segment:
 * - Window 0: `single` full-frame asset #0 with subtle zoom-in
 * - Window 1 (when segment >= 6.75s & >= 2 assets): `2-up-split` side-by-side (3px white divider, 0.25s slide-in)
 * - Window 2+: `single` alternating asset & Ken Burns direction
 * Zero Math.random() — purely determined by `(segment, timeSec)`.
 */
export function resolveSubBeatState(
  segment: SegmentType,
  timeSec: number,
  options: { durationSec?: number; targetWindowSec?: number } = {}
): SubBeatWindowState {
  const assets = collectSegmentSubBeatAssets(segment);
  const rawDuration =
    typeof options.durationSec === "number" && Number.isFinite(options.durationSec)
      ? options.durationSec
      : typeof segment.end === "number" && typeof segment.start === "number"
        ? segment.end - segment.start
        : 4.5;
  const segDuration = Math.max(0.1, rawDuration);
  const targetWindowSec = Math.max(2.5, options.targetWindowSec ?? 4.5);

  const totalWindows = Math.max(1, Math.min(4, Math.round(segDuration / targetWindowSec)));
  const windowDurationSec = segDuration / totalWindows;

  const safeTime = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0);
  const isAtEnd = safeTime >= segDuration;
  const clampedTime = isAtEnd ? segDuration : safeTime;
  const windowIndex = isAtEnd
    ? totalWindows - 1
    : Math.min(totalWindows - 1, Math.floor(clampedTime / windowDurationSec));
  const windowStartSec = windowIndex * windowDurationSec;
  const localTimeSec = isAtEnd
    ? windowDurationSec
    : Math.max(0, clampedTime - windowStartSec);
  const windowProgress = Math.max(0, Math.min(1, localTimeSec / Math.max(0.1, windowDurationSec)));

  const kbRawScale = sampleAnimePreset("ken-burns-drift", windowProgress, 1).scale;
  const kbNormalized = Math.max(0, Math.min(1, (kbRawScale - 1) / 0.08));

  if (windowIndex === 1 && assets.length >= 2) {
    const slideInProgress = sampleAnimePreset("split-curtain-in", localTimeSec, 0.25).clipProgress;
    return {
      windowIndex,
      totalWindows,
      windowDurationSec,
      localTimeSec,
      windowProgress,
      mode: "2-up-split",
      primaryAsset: assets[0] ?? null,
      secondaryAsset: assets[1] ?? null,
      slideInProgress,
      dividerWidthPx: 3,
      kenBurnsScale: 1.04 - kbNormalized * 0.03,
      kenBurnsDirection: "zoom-out",
    };
  }

  const assetIndex =
    assets.length === 0 ? 0 : Math.min(windowIndex, assets.length - 1);
  const zoomIn = windowIndex % 2 === 0;
  const kenBurnsScale = zoomIn
    ? 1.0 + kbNormalized * 0.05
    : 1.05 - kbNormalized * 0.05;

  return {
    windowIndex,
    totalWindows,
    windowDurationSec,
    localTimeSec,
    windowProgress,
    mode: "single",
    primaryAsset: assets[assetIndex] ?? null,
    secondaryAsset: null,
    slideInProgress: 1,
    dividerWidthPx: 3,
    kenBurnsScale,
    kenBurnsDirection: zoomIn ? "zoom-in" : "zoom-out",
  };
}
