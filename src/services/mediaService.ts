/**
 * AI News Studio — Unified Media Acquisition Service
 * Supports Pixabay, Unsplash, Europeana, Openverse, and Wikimedia Commons
 * via backend proxy routes with 24h IndexedDB search caching.
 */

import {
  getCachedMediaSearch,
  setCachedMediaSearch,
} from "@/lib/indexedDbStorage";
import {
  buildMediaCandidateDeduplicationKeys,
  inferDocumentaryMediaRole,
  selectBestCandidateWithDeduplication,
} from "@/lib/mediaIntelligence";
import type {
  AiVisualStatus,
  AspectRatioPreset,
  EditionMediaDeduplicationWarning,
  MediaAsset,
  MediaCategory,
  MediaEvidenceEvaluation,
  MediaOrientation,
  MediaProviderId,
  PersistedExtractedFact,
  SegmentVisualRequirement,
  StoryVisualArchetype,
  StoryVisualPlan,
} from "@/types";

export type { MediaAsset, MediaProviderId };

export interface MediaProviderStatus {
  openverse: boolean;
  wikimedia: boolean;
  nasa?: boolean;
  pixabay: boolean;
  unsplash: boolean;
  europeana: boolean;
  pexels?: boolean;
  generated?: boolean;
}

export type AiGeneratorId =
  | "comfyui"
  | "cloudflare-ai"
  | "pollinations"
  | "google-ai-studio"
  | "azure_mai";

export interface AiProviderEntryStatus {
  configured: boolean;
  available: boolean;
  label: string;
  comfyVersion?: string;
  error?: string;
}

export interface AiProvidersStatus {
  comfyui: AiProviderEntryStatus;
  "cloudflare-ai": AiProviderEntryStatus;
  pollinations: AiProviderEntryStatus;
  "google-ai-studio": AiProviderEntryStatus;
  azure_mai: AiProviderEntryStatus;
}

export interface ComfyUiHealthStatus {
  configured: boolean;
  available: boolean;
  comfyVersion?: string;
  devicesCount?: number;
  error?: string;
}

export interface MediaResult {
  id?: string | number;
  provider?: MediaProviderId;
  provenance?: "VERIFIED_PRESS" | "PUBLIC_DATA" | "ORIGINAL_GRAPHIC" | "AI_RECONSTRUCTION";
  mediaId?: string;
  url: string;
  localPath?: string;
  type: "video" | "image";
  mediaType?: "image" | "video";
  attribution: string;
  author: string;
  thumbnail: string;
  posterUrl?: string;
  duration?: number;
  durationSec?: number;
  width?: number;
  height?: number;
  license?: string;
  licenseUrl?: string;
  source?: string;
  sourceUrl?: string;
  editorialUseAllowed?: boolean;
  description?: string;
  title?: string;
  downloadLocation?: string;
  visualStatus?: AiVisualStatus;
  generatedByAi?: boolean;
  provenanceSidecarUrl?: string;
  imageSha256?: string;
  sidecarImageSha256?: string;
  aiTypeLabel?: "Illustration générée par IA" | "Reconstitution visuelle";
  disclosureLabel?: string;
  stylePreset?: "editorial_illustration" | "photorealistic_editorial_reconstruction";
  promptSummary?: string;
  aiGeneratorProvider?: string;
  seed?: number;
  fitScore?: number;
  publishedAt?: string;
  capturedAt?: string;
  retrievedAt?: string;
  tags?: string[];
  locationHint?: string;
  mediaCategory?: MediaCategory;
  mediaEvaluation?: MediaEvidenceEvaluation;
  mediaRole?: "documentary-photo" | "split-comparison" | "leader-portrait";
  artist?: string;
  downloadLocationUrl?: string;
  isGenericStock?: boolean;
}

const PROVIDER_DISPLAY_NAMES: Record<MediaProviderId, string> = {
  pixabay: "Pixabay",
  unsplash: "Unsplash",
  europeana: "Europeana",
  openverse: "Openverse",
  wikimedia: "Wikimedia Commons",
  nasa: "NASA",
  pexels: "Pexels",
  generated: "Reconstitution visuelle (IA)",
};

function inferProviderFromResult(item: Partial<MediaResult>): MediaProviderId {
  if (item.provider) return item.provider;
  const src = (item.source || "").toLowerCase();
  const url = (item.url || "").toLowerCase();
  if (
    src.includes("comfyui") ||
    src.includes("cloudflare") ||
    src.includes("pollinations") ||
    src.includes("google ai studio") ||
    src.includes("gemini") ||
    src.includes("microsoft foundry") ||
    src.includes("mai-image") ||
    src.includes("azure") ||
    url.includes("/api/media/cached/") ||
    url.includes("/api/media/generated/")
  ) {
    return "generated";
  }
  if (src.includes("nasa") || url.includes("nasa.gov") || url.includes("nasa_centre_spatial")) return "nasa";
  if (src.includes("pexels") || url.includes("pexels.com")) return "pexels";
  if (src.includes("pixabay") || url.includes("pixabay.com")) return "pixabay";
  if (src.includes("unsplash") || url.includes("unsplash.com")) return "unsplash";
  if (src.includes("europeana") || url.includes("europeana.eu")) return "europeana";
  if (src.includes("openverse") || url.includes("openverse")) return "openverse";
  return "wikimedia";
}

export function toNormalizedMediaAsset(item: MediaResult): MediaAsset {
  const provider = inferProviderFromResult(item);
  const mediaType: "image" | "video" =
    item.mediaType || (item.type === "video" ? "video" : "image");
  const license = (item.license || "").trim() || "Non spécifiée";
  const mediaId = String(item.mediaId || item.id || item.url);
  const sourceUrl = (item.sourceUrl || item.url).trim();
  const attribution =
    (item.attribution || "").trim() ||
    `${mediaType === "video" ? "Vidéo" : "Photo"} : ${item.author || "Créateur"} / ${license} / ${PROVIDER_DISPLAY_NAMES[provider]}`;
  const durationSec =
    typeof item.durationSec === "number" && Number.isFinite(item.durationSec)
      ? item.durationSec
      : typeof item.duration === "number" && Number.isFinite(item.duration)
        ? item.duration
        : undefined;
  const posterUrl =
    (item.posterUrl || (mediaType === "video" ? item.thumbnail : undefined) || "").trim() || undefined;

  return {
    provider,
    mediaId,
    url: item.url,
    ...(item.localPath ? { localPath: item.localPath } : {}),
    license,
    attribution,
    sourceUrl,
    mediaType,
    ...(typeof durationSec === "number" ? { durationSec } : {}),
    ...(posterUrl ? { posterUrl } : {}),
    editorialUseAllowed: item.editorialUseAllowed ?? true,
    ...(provider === "generated" || item.provenance === "AI_RECONSTRUCTION" || item.generatedByAi
      ? {
          provenance: "AI_RECONSTRUCTION" as const,
          generatedByAi: true,
          visualStatus: item.visualStatus || "pending_review",
        }
      : item.provenance
        ? { provenance: item.provenance }
        : {}),
    ...(item.provenanceSidecarUrl ? { provenanceSidecarUrl: item.provenanceSidecarUrl } : {}),
    ...(item.imageSha256 ? { imageSha256: item.imageSha256 } : {}),
    ...(item.sidecarImageSha256 ? { sidecarImageSha256: item.sidecarImageSha256 } : {}),
    ...(item.aiTypeLabel ? { aiTypeLabel: item.aiTypeLabel } : {}),
    ...(item.promptSummary ? { promptSummary: item.promptSummary } : {}),
    ...(item.aiGeneratorProvider ? { aiGeneratorProvider: item.aiGeneratorProvider } : {}),
    ...(typeof item.fitScore === "number" ? { fitScore: item.fitScore } : {}),
    ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
    ...(item.capturedAt ? { capturedAt: item.capturedAt } : {}),
    ...(item.retrievedAt ? { retrievedAt: item.retrievedAt } : {}),
    ...(Array.isArray(item.tags) && item.tags.length > 0 ? { tags: item.tags } : {}),
    ...(item.locationHint ? { locationHint: item.locationHint } : {}),
    ...(item.mediaCategory ? { mediaCategory: item.mediaCategory } : {}),
    ...(item.mediaEvaluation ? { mediaEvaluation: item.mediaEvaluation } : {}),
    ...(item.artist ? { artist: item.artist } : {}),
    ...(item.downloadLocationUrl ? { downloadLocationUrl: item.downloadLocationUrl } : {}),
    ...(typeof item.isGenericStock === "boolean" ? { isGenericStock: item.isGenericStock } : {}),
  };
}

function mapApiItemToMediaResult(
  item: any,
  fallbackProvider?: MediaProviderId
): MediaResult {
  const provider: MediaProviderId = item.provider || fallbackProvider || inferProviderFromResult(item);
  const mediaType: "image" | "video" =
    item.mediaType === "video" || item.type === "video" ? "video" : "image";
  const license = item.license || "";
  const author = item.author || "Créateur non indiqué";
  const source = item.source || PROVIDER_DISPLAY_NAMES[provider];
  const mediaId = String(item.mediaId || item.id || item.url);
  const durationSec =
    typeof item.durationSec === "number" && Number.isFinite(item.durationSec)
      ? item.durationSec
      : typeof item.duration === "number" && Number.isFinite(item.duration)
        ? item.duration
        : undefined;
  const posterUrl =
    typeof item.posterUrl === "string" && item.posterUrl.trim()
      ? item.posterUrl.trim()
      : mediaType === "video" && typeof item.thumbnail === "string" && item.thumbnail.trim()
        ? item.thumbnail.trim()
        : undefined;

  return {
    id: item.id || mediaId,
    provider,
    ...(provider === "generated" || item.provenance === "AI_RECONSTRUCTION" || item.generatedByAi
      ? {
          provenance: "AI_RECONSTRUCTION" as const,
          generatedByAi: true,
          visualStatus: item.visualStatus || "pending_review",
        }
      : item.provenance
        ? { provenance: item.provenance }
        : {}),
    mediaId,
    url: item.url,
    ...(item.localPath ? { localPath: item.localPath } : {}),
    type: mediaType,
    mediaType,
    attribution:
      item.attribution ||
      `${mediaType === "video" ? "Vidéo" : "Photo"} : ${author}${license ? ` / ${license}` : ""} / ${source}`,
    author,
    thumbnail: item.thumbnail || posterUrl || item.url,
    ...(posterUrl ? { posterUrl } : {}),
    duration: durationSec ?? item.duration,
    ...(typeof durationSec === "number" ? { durationSec } : {}),
    width: item.width,
    height: item.height,
    license,
    licenseUrl: item.licenseUrl || "",
    source,
    sourceUrl: item.sourceUrl || item.url,
    editorialUseAllowed:
      typeof item.editorialUseAllowed === "boolean" ? item.editorialUseAllowed : true,
    title: item.title,
    description: item.description,
    ...(item.downloadLocation ? { downloadLocation: item.downloadLocation } : {}),
    ...(item.downloadLocationUrl ? { downloadLocationUrl: item.downloadLocationUrl } : {}),
    ...(item.artist ? { artist: item.artist } : {}),
    ...(typeof item.isGenericStock === "boolean"
      ? { isGenericStock: item.isGenericStock }
      : provider === "unsplash" || provider === "pixabay"
        ? { isGenericStock: true }
        : {}),
    ...(item.provenanceSidecarUrl ? { provenanceSidecarUrl: item.provenanceSidecarUrl } : {}),
    ...(item.imageSha256 ? { imageSha256: item.imageSha256 } : {}),
    ...(item.sidecarImageSha256 ? { sidecarImageSha256: item.sidecarImageSha256 } : {}),
    ...(item.aiTypeLabel ? { aiTypeLabel: item.aiTypeLabel } : {}),
    ...(item.promptSummary ? { promptSummary: item.promptSummary } : {}),
    ...(item.aiGeneratorProvider ? { aiGeneratorProvider: item.aiGeneratorProvider } : {}),
    ...(typeof item.seed === "number" ? { seed: item.seed } : {}),
    ...(typeof item.fitScore === "number" ? { fitScore: item.fitScore } : {}),
    ...(typeof item.publishedAt === "string" && item.publishedAt.trim()
      ? { publishedAt: item.publishedAt.trim() }
      : {}),
    ...(typeof item.capturedAt === "string" && item.capturedAt.trim()
      ? { capturedAt: item.capturedAt.trim() }
      : {}),
    ...(typeof item.retrievedAt === "string" && item.retrievedAt.trim()
      ? { retrievedAt: item.retrievedAt.trim() }
      : {}),
    ...(Array.isArray(item.tags) && item.tags.length > 0
      ? { tags: item.tags.filter((t: unknown): t is string => typeof t === "string" && Boolean(t.trim())) }
      : {}),
    ...(typeof item.locationHint === "string" && item.locationHint.trim()
      ? { locationHint: item.locationHint.trim() }
      : {}),
    ...(typeof item.mediaCategory === "string" && item.mediaCategory.trim()
      ? { mediaCategory: item.mediaCategory as MediaCategory }
      : {}),
    ...(item.mediaRole ? { mediaRole: item.mediaRole } : {}),
  };
}

export async function getAiProvidersStatus(): Promise<AiProvidersStatus> {
  const fallback: AiProvidersStatus = {
    comfyui: { configured: true, available: false, label: "ComfyUI (Local)" },
    "cloudflare-ai": {
      configured: false,
      available: false,
      label: "Cloudflare Workers AI (FLUX)",
    },
    pollinations: {
      configured: false,
      available: true,
      label: "Pollinations (FLUX)",
    },
    "google-ai-studio": {
      configured: false,
      available: false,
      label: "Google AI Studio",
    },
    azure_mai: {
      configured: false,
      available: false,
      label: "Microsoft Foundry (MAI-Image-2.6-Flash)",
    },
  };
  try {
    const res = await fetch("/api/media/ai-providers");
    if (!res.ok) return fallback;
    const data = (await res.json()) as {
      providers?: Partial<AiProvidersStatus>;
    };
    if (!data?.providers) return fallback;
    return {
      comfyui: data.providers.comfyui || fallback.comfyui,
      "cloudflare-ai": data.providers["cloudflare-ai"] || fallback["cloudflare-ai"],
      pollinations: data.providers.pollinations || fallback.pollinations,
      "google-ai-studio": data.providers["google-ai-studio"] || fallback["google-ai-studio"],
      azure_mai: data.providers.azure_mai || fallback.azure_mai,
    };
  } catch {
    return fallback;
  }
}

export function resolveMediaOrientationOptions(params: {
  orientation?: MediaOrientation;
  aspectRatio?: AspectRatioPreset;
  width?: number;
  height?: number;
} = {}): {
  orientation: MediaOrientation;
  aspectRatio: AspectRatioPreset;
  width: number;
  height: number;
} {
  const orientation: MediaOrientation =
    params.orientation ||
    (params.aspectRatio === "16:9"
      ? "landscape"
      : params.aspectRatio === "9:16"
        ? "portrait"
        : typeof params.width === "number" &&
            typeof params.height === "number" &&
            params.width > params.height
          ? "landscape"
          : "portrait");
  const aspectRatio: AspectRatioPreset =
    params.aspectRatio || (orientation === "landscape" ? "16:9" : "9:16");
  const width =
    typeof params.width === "number" && Number.isFinite(params.width)
      ? params.width
      : orientation === "landscape"
        ? 1920
        : 1080;
  const height =
    typeof params.height === "number" && Number.isFinite(params.height)
      ? params.height
      : orientation === "landscape"
        ? 1080
        : 1920;

  return { orientation, aspectRatio, width, height };
}

export async function generateAiReconstruction(params: {
  prompt: string;
  provider?: AiGeneratorId;
  negativePrompt?: string;
  width?: number;
  height?: number;
  aspectRatio?: AspectRatioPreset;
  orientation?: MediaOrientation;
  steps?: number;
  seed?: number;
}): Promise<{ ok: boolean; item?: MediaResult; error?: string }> {
  const prompt = params.prompt.trim();
  if (!prompt) {
    return { ok: false, error: "Veuillez saisir une description visuelle." };
  }
  const provider: AiGeneratorId = params.provider || "comfyui";
  const resolvedGeo = resolveMediaOrientationOptions({
    orientation: params.orientation,
    aspectRatio: params.aspectRatio,
    width: params.width,
    height: params.height,
  });
  try {
    const res = await fetch("/api/media/ai/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...params,
        provider,
        width: resolvedGeo.width,
        height: resolvedGeo.height,
        aspectRatio: resolvedGeo.aspectRatio,
        orientation: resolvedGeo.orientation,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      item?: any;
      error?: string;
    };
    if (!res.ok || !data.success || !data.item) {
      return {
        ok: false,
        error: data.error || `Génération IA indisponible (HTTP ${res.status}).`,
      };
    }
    const mapped = mapApiItemToMediaResult(
      {
        ...data.item,
        provider: "generated",
        provenance: "AI_RECONSTRUCTION",
        generatedByAi: true,
        visualStatus: "pending_review",
        editorialUseAllowed: true,
        license: data.item.license || `AI Reconstruction (${provider})`,
      },
      "generated"
    );
    return { ok: true, item: mapped };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Erreur réseau génération IA.",
    };
  }
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export async function verifyCachedAiMediaSidecar(
  sidecarUrl: string,
  expectedImageSha256?: string
): Promise<{
  ok: boolean;
  imageSha256?: string;
  digitalSourceType?: string;
  status?: number;
  error?: string;
}> {
  const cleanUrl = (sidecarUrl || "").trim();
  if (
    (!cleanUrl.startsWith("/api/media/cached/") && !cleanUrl.startsWith("/api/media/generated/")) ||
    !cleanUrl.endsWith(".meta.json")
  ) {
    return {
      ok: false,
      status: 400,
      error: "URL de sidecar IA invalide (chemin /api/media/cached/*.meta.json requis).",
    };
  }
  try {
    const res = await fetch(cleanUrl, { cache: "no-store" });
    const data = (await res.json().catch(() => ({}))) as {
      imageSha256?: string;
      digitalSourceType?: string;
      error?: string;
    };
    if (res.status === 409) {
      return {
        ok: false,
        status: 409,
        error:
          data?.error ||
          "Intégrité SHA-256 non concordante entre l'image IA et son sidecar .meta.json.",
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.error || `Sidecar IA indisponible (HTTP ${res.status}).`,
      };
    }
    const sidecarSha =
      typeof data.imageSha256 === "string" ? data.imageSha256.trim().toLowerCase() : "";
    if (!SHA256_HEX_RE.test(sidecarSha)) {
      return {
        ok: false,
        status: 409,
        error: "Empreinte SHA-256 absente ou invalide dans le sidecar .meta.json.",
      };
    }
    if (
      expectedImageSha256 &&
      expectedImageSha256.trim().toLowerCase() !== sidecarSha
    ) {
      return {
        ok: false,
        status: 409,
        error:
          "L'empreinte SHA-256 du sidecar ne correspond pas à l'empreinte attendue du visuel.",
      };
    }
    return {
      ok: true,
      status: 200,
      imageSha256: sidecarSha,
      digitalSourceType: data.digitalSourceType,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Erreur réseau lors de la vérification du sidecar IA.",
    };
  }
}

export async function getComfyUiHealth(): Promise<ComfyUiHealthStatus> {
  try {
    const res = await fetch("/api/media/comfyui/health");
    if (!res.ok) {
      return { configured: true, available: false, error: `HTTP ${res.status}` };
    }
    return (await res.json()) as ComfyUiHealthStatus;
  } catch {
    return { configured: true, available: false, error: "ComfyUI local hors ligne." };
  }
}

export async function generateComfyUiReconstruction(params: {
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
}): Promise<{ ok: boolean; item?: MediaResult; error?: string }> {
  return generateAiReconstruction({ ...params, provider: "comfyui" });
}

export async function getMediaProvidersStatus(): Promise<MediaProviderStatus> {
  try {
    const res = await fetch("/api/media/providers");
    if (!res.ok) {
      return {
        openverse: true,
        wikimedia: true,
        pixabay: false,
        unsplash: false,
        europeana: false,
      };
    }
    const data = await res.json();
    if (data?.providers) {
      return data.providers as MediaProviderStatus;
    }
  } catch {
    // ignore fetch error
  }
  return {
    openverse: true,
    wikimedia: true,
    pixabay: false,
    unsplash: false,
    europeana: false,
  };
}

/**
 * Searches for free, legally licensed media on Wikimedia Commons.
 */
export async function searchWikimediaMedia(query: string, limit = 10): Promise<MediaResult[]> {
  if (!query || !query.trim()) return [];
  const cleanQuery = query.trim();
  const cacheKeyQuery = `${cleanQuery}::${limit}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("wikimedia", cacheKeyQuery);
    if (cached && cached.length > 0) {
      return cached;
    }

    const endpoint = `/api/media/wikimedia?query=${encodeURIComponent(cleanQuery)}&limit=${limit}`;
    const res = await fetch(endpoint);

    if (!res.ok) {
      console.warn(`[MediaService] Wikimedia search failed HTTP ${res.status}`);
      return [];
    }

    const data = await res.json();
    if (!data.success || !data.items || data.items.length === 0) {
      return [];
    }

    const mapped = (data.items as any[]).map((item) =>
      mapApiItemToMediaResult(item, "wikimedia")
    );

    if (mapped.length > 0) {
      await setCachedMediaSearch("wikimedia", cacheKeyQuery, mapped);
    }
    return mapped;
  } catch (err) {
    console.warn("[MediaService] Failed to fetch media from Wikimedia API:", err);
    return [];
  }
}

/**
 * Searches commercial-safe open-source MP4/WebM video B-roll on Wikimedia Commons.
 */
export async function searchWikimediaVideos(query: string, limit = 8): Promise<MediaResult[]> {
  if (!query || !query.trim()) return [];
  const cleanQuery = query.trim();
  const cacheKeyQuery = `video::${cleanQuery}::${limit}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("wikimedia", cacheKeyQuery);
    if (cached && cached.length > 0) {
      return cached;
    }

    const endpoint = `/api/media/wikimedia/videos?query=${encodeURIComponent(cleanQuery)}&limit=${limit}`;
    const res = await fetch(endpoint);
    if (!res.ok) return [];

    const data = await res.json();
    if (!data.success || !Array.isArray(data.items) || data.items.length === 0) {
      return [];
    }

    const mapped = (data.items as any[]).map((item) =>
      mapApiItemToMediaResult({ ...item, mediaType: "video", type: "video" }, "wikimedia")
    );
    if (mapped.length > 0) {
      await setCachedMediaSearch("wikimedia", cacheKeyQuery, mapped);
    }
    return mapped;
  } catch {
    return [];
  }
}

export async function searchPixabayMedia(
  query: string,
  options: { type?: "image" | "video" | "all"; limit?: number } = {}
): Promise<MediaResult[]> {
  if (!query || !query.trim()) return [];
  const cleanQuery = query.trim();
  const type = options.type || "image";
  const limit = options.limit || 10;
  const cacheKeyQuery = `${cleanQuery}::${type}::${limit}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("pixabay", cacheKeyQuery);
    if (cached && cached.length > 0) {
      return cached;
    }

    const endpoint = `/api/media/pixabay?query=${encodeURIComponent(cleanQuery)}&type=${type}&limit=${limit}`;
    const res = await fetch(endpoint);
    if (!res.ok) return [];

    const data = await res.json();
    if (!data.success || !Array.isArray(data.items) || data.items.length === 0) {
      return [];
    }

    const mapped = (data.items as any[]).map((item) => mapApiItemToMediaResult(item, "pixabay"));
    if (mapped.length > 0) {
      await setCachedMediaSearch("pixabay", cacheKeyQuery, mapped);
    }
    return mapped;
  } catch (err) {
    console.warn("[MediaService] Pixabay search failed:", err);
    return [];
  }
}

export async function searchUnsplashMedia(query: string, limit = 10): Promise<MediaResult[]> {
  if (!query || !query.trim()) return [];
  const cleanQuery = query.trim();
  const safeLimit = Math.min(10, Math.max(1, limit));
  const cacheKeyQuery = `${cleanQuery}::${safeLimit}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("unsplash", cacheKeyQuery);
    if (cached && cached.length > 0) {
      return cached;
    }

    const endpoint = `/api/media/unsplash?query=${encodeURIComponent(cleanQuery)}&limit=${safeLimit}`;
    const res = await fetch(endpoint);
    if (!res.ok) return [];

    const data = await res.json();
    if (!data.success || !Array.isArray(data.items) || data.items.length === 0) {
      return [];
    }

    const mapped = (data.items as any[]).map((item) => mapApiItemToMediaResult(item, "unsplash"));
    if (mapped.length > 0) {
      await setCachedMediaSearch("unsplash", cacheKeyQuery, mapped);
    }
    return mapped;
  } catch (err) {
    console.warn("[MediaService] Unsplash search failed:", err);
    return [];
  }
}

export async function trackUnsplashDownload(downloadLocation?: string): Promise<void> {
  if (!downloadLocation || !downloadLocation.startsWith("https://api.unsplash.com/")) {
    return;
  }
  try {
    await fetch("/api/media/unsplash/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ downloadLocation }),
    });
  } catch {
    // non-blocking telemetry compliance ping
  }
}

export async function searchEuropeanaMedia(
  query: string,
  options: { limit?: number; reusability?: "open" | "all" } = {}
): Promise<MediaResult[]> {
  if (!query || !query.trim()) return [];
  const cleanQuery = query.trim();
  const limit = options.limit || 10;
  const reusability = options.reusability || "open";
  const cacheKeyQuery = `${cleanQuery}::${reusability}::${limit}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("europeana", cacheKeyQuery);
    if (cached && cached.length > 0) {
      return cached;
    }

    const endpoint = `/api/media/europeana?query=${encodeURIComponent(cleanQuery)}&limit=${limit}&reusability=${reusability}`;
    const res = await fetch(endpoint);
    if (!res.ok) return [];

    const data = await res.json();
    if (!data.success || !Array.isArray(data.items) || data.items.length === 0) {
      return [];
    }

    const mapped = (data.items as any[]).map((item) => mapApiItemToMediaResult(item, "europeana"));
    if (mapped.length > 0) {
      await setCachedMediaSearch("europeana", cacheKeyQuery, mapped);
    }
    return mapped;
  } catch (err) {
    console.warn("[MediaService] Europeana search failed:", err);
    return [];
  }
}

export async function searchNasaMedia(query: string, limit = 8): Promise<MediaResult[]> {
  if (!query || !query.trim()) return [];
  const cleanQuery = query.trim();
  const cacheKeyQuery = `${cleanQuery}::${limit}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("nasa", cacheKeyQuery);
    if (cached && cached.length > 0) {
      return cached;
    }

    const endpoint = `/api/media/nasa?query=${encodeURIComponent(cleanQuery)}&limit=${limit}`;
    const res = await fetch(endpoint);
    if (!res.ok) return [];

    const data = await res.json();
    if (!data.success || !Array.isArray(data.items) || data.items.length === 0) {
      return [];
    }

    const mapped = (data.items as any[]).map((item) => mapApiItemToMediaResult(item, "nasa"));
    if (mapped.length > 0) {
      await setCachedMediaSearch("nasa", cacheKeyQuery, mapped);
    }
    return mapped;
  } catch (err) {
    console.warn("[MediaService] NASA search failed:", err);
    return [];
  }
}

/**
 * Searches Public Domain video B-roll from NASA Image & Video Library.
 */
export async function searchNasaVideos(query: string, limit = 6): Promise<MediaResult[]> {
  if (!query || !query.trim()) return [];
  const cleanQuery = query.trim();
  const cacheKeyQuery = `video::${cleanQuery}::${limit}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("nasa", cacheKeyQuery);
    if (cached && cached.length > 0) {
      return cached;
    }

    const endpoint = `/api/media/nasa?query=${encodeURIComponent(cleanQuery)}&mediaType=video&limit=${limit}`;
    const res = await fetch(endpoint);
    if (!res.ok) return [];

    const data = await res.json();
    if (!data.success || !Array.isArray(data.items) || data.items.length === 0) {
      return [];
    }

    const mapped = (data.items as any[]).map((item) =>
      mapApiItemToMediaResult({ ...item, mediaType: "video", type: "video" }, "nasa")
    );
    if (mapped.length > 0) {
      await setCachedMediaSearch("nasa", cacheKeyQuery, mapped);
    }
    return mapped;
  } catch {
    return [];
  }
}

export async function searchUnifiedMedia(
  query: string,
  options: {
    providers?: MediaProviderId[];
    type?: "image" | "video" | "all";
    limit?: number;
    entity?: string;
    archetype?: StoryVisualArchetype;
  } = {}
): Promise<{
  items: MediaResult[];
  providers?: MediaProviderStatus;
  providerStatus?: Record<string, { configured: boolean; ok: boolean; count: number; error?: string }>;
}> {
  if ((!query || !query.trim()) && (!options.entity || !options.entity.trim())) {
    return { items: [] };
  }
  const cleanQuery = (query || "").trim();
  const cleanEntity = (options.entity || "").trim();
  const providers =
    options.providers && options.providers.length > 0
      ? options.providers
      : (["pixabay", "unsplash", "europeana", "openverse", "wikimedia"] as MediaProviderId[]);
  const type = options.type || "all";
  const limit = options.limit || 6;
  const cacheKey = `${providers.slice().sort().join(",")}::${type}::${limit}::${options.archetype || ""}::${cleanEntity}::${cleanQuery}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("unified", cacheKey);
    if (cached && cached.length > 0) {
      const status = await getMediaProvidersStatus();
      return { items: cached, providers: status };
    }

    const params = new URLSearchParams({
      query: cleanQuery || cleanEntity,
      providers: providers.join(","),
      type,
      limit: String(limit),
    });
    if (cleanEntity) params.set("entity", cleanEntity);
    if (options.archetype) params.set("archetype", options.archetype);

    const endpoint = `/api/media/search?${params.toString()}`;
    const res = await fetch(endpoint);
    if (!res.ok) {
      return { items: [] };
    }

    const data = await res.json();
    const mapped = Array.isArray(data.items)
      ? (data.items as any[]).map((item) => mapApiItemToMediaResult(item))
      : [];

    if (mapped.length > 0) {
      await setCachedMediaSearch("unified", cacheKey, mapped);
    }

    return {
      items: mapped,
      providers: data.providers as MediaProviderStatus | undefined,
      providerStatus: data.providerStatus,
    };
  } catch (err) {
    console.warn("[MediaService] Unified search failed:", err);
    return { items: [] };
  }
}

const FRENCH_STOP_WORDS = new Set([
  "le", "la", "les", "l", "un", "une", "des", "du", "de", "d", "au", "aux",
  "et", "ou", "a", "à", "en", "dans", "sur", "pour", "par", "avec", "sans", "sous",
  "ce", "cet", "cette", "ces", "son", "sa", "ses", "leur", "leurs", "mon", "ma", "mes",
  "qui", "que", "quoi", "dont", "où", "est", "sont", "ont", "fait", "faire", "ete", "été",
  "plus", "moins", "tres", "très", "bien", "apres", "après", "avant", "pendant", "depuis",
  "contre", "entre", "vers", "chez", "selon", "comme", "alors", "donc", "mais", "car", "ni",
  "nous", "vous", "ils", "elles", "tout", "tous", "toute", "toutes", "autre", "autres",
  "france", "info", "direct", "actualite", "actualités", "journal", "video", "vidéo", "reportage",
  "edition", "dossier", "flash", "alerte", "live", "news",
]);

/**
 * Extracts 2 to 3 strong topical keywords from the article title and text.
 */
export function extractKeywords(title: string, text: string = ""): string[] {
  const combined = `${title} ${text.slice(0, 300)}`;

  const tokens = combined
    .toLowerCase()
    .replace(/[«»"'\(\)\[\],.;:!?\/\\]/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 3 && !FRENCH_STOP_WORDS.has(w) && !/^\d+$/.test(w));

  const freqMap = new Map<string, number>();
  tokens.forEach((t) => {
    freqMap.set(t, (freqMap.get(t) || 0) + 1);
  });

  const titleTokens = title
    .replace(/[«»"'\(\)\[\],.;:!?\/\\]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3 && !FRENCH_STOP_WORDS.has(w.toLowerCase()));

  const prioritized: string[] = [];

  for (const t of titleTokens) {
    const clean = t.toLowerCase();
    if (!prioritized.includes(clean)) {
      prioritized.push(clean);
      if (prioritized.length >= 2) break;
    }
  }

  const sortedByFreq = Array.from(freqMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([w]) => w);

  for (const w of sortedByFreq) {
    if (!prioritized.includes(w)) {
      prioritized.push(w);
      if (prioritized.length >= 3) break;
    }
  }

  return prioritized.length > 0 ? prioritized.slice(0, 3) : ["actualite", "monde"];
}

/**
 * Searches Openverse for openly licensed images matching the given query.
 */
export async function fetchMediaFromOpenverse(query: string): Promise<MediaResult[]> {
  if (!query || !query.trim()) return [];
  const cleanQuery = query.trim();

  try {
    const cached = await getCachedMediaSearch<MediaResult>("openverse", cleanQuery);
    if (cached && cached.length > 0) {
      return cached;
    }

    const endpoint = `/api/media/openverse?query=${encodeURIComponent(cleanQuery)}`;
    const res = await fetch(endpoint);

    if (!res.ok) {
      console.warn(`[MediaService] Recherche Openverse échouée (HTTP ${res.status}).`);
      return [];
    }

    const data = await res.json();
    if (!data.success || !Array.isArray(data.items) || data.items.length === 0) {
      return [];
    }

    const mapped = data.items.map((item: any): MediaResult =>
      mapApiItemToMediaResult(item, "openverse")
    );

    if (mapped.length > 0) {
      await setCachedMediaSearch("openverse", cleanQuery, mapped);
    }
    return mapped;
  } catch (err) {
    console.warn("[MediaService] Échec de la recherche Openverse :", err);
    return [];
  }
}

const DEFAULT_AUTOMATED_PROVIDERS: MediaProviderId[] = [
  "wikimedia",
  "openverse",
  "europeana",
  "pixabay",
  "unsplash",
];

const NASA_TOPIC_PATTERN =
  /\b(nasa|espace|spatial|fus[eé]e|satellite|orbite|climat|m[eé]t[eé]o|ast[eé]ro[iï]de|lune|mars|t[eé]lescope|aviation|a[eé]ronautique|astronomie|soleil|oc[eé]an|atmosph[eè]re)\b/i;

export interface LocalEntityVaultEntry {
  key: string;
  label: string;
  aliases: string[];
  entityType?: "who" | "where";
  mediaRole?: "documentary-photo" | "leader-portrait";
  url: string;
  thumbnail?: string;
  width?: number;
  height?: number;
  provider?: MediaProviderId;
  author?: string;
  license?: string;
  licenseUrl?: string;
  source?: string;
  sourceUrl?: string;
  attribution?: string;
}

export interface LocalEntityVaultManifest {
  schemaVersion?: string;
  entities: LocalEntityVaultEntry[];
}

let cachedLocalEntityVault: LocalEntityVaultManifest | null = null;

function normalizeVaultEntityKey(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function resetLocalEntityVaultCacheForTesting(): void {
  cachedLocalEntityVault = null;
}

export async function loadLocalEntityVaultManifest(
  manifestOverride?: LocalEntityVaultManifest
): Promise<LocalEntityVaultManifest> {
  if (manifestOverride) return manifestOverride;
  if (cachedLocalEntityVault) return cachedLocalEntityVault;

  if (typeof window === "undefined" && typeof process !== "undefined" && Boolean(process.versions?.node)) {
    try {
      const nodeFsMod = "node:" + "fs";
      const nodePathMod = "node:" + "path";
      const fs = await import(/* @vite-ignore */ nodeFsMod);
      const path = await import(/* @vite-ignore */ nodePathMod);
      const manifestPath = path.resolve(process.cwd(), "public", "assets", "entities", "manifest.json");
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as LocalEntityVaultManifest;
        if (Array.isArray(parsed?.entities)) {
          cachedLocalEntityVault = parsed;
          return parsed;
        }
      }
    } catch {
      // Fallback to fetch if Node fs read fails
    }
  }

  try {
    const res = await fetch("/assets/entities/manifest.json");
    if (res.ok) {
      const parsed = (await res.json()) as LocalEntityVaultManifest;
      if (Array.isArray(parsed?.entities)) {
        cachedLocalEntityVault = parsed;
        return parsed;
      }
    }
  } catch {
    // Offline/non-browser environments without manifest route gracefully yield empty vault
  }

  return { entities: [] };
}

export async function lookupLocalEntityVault(
  entities: string[],
  options: { manifestOverride?: LocalEntityVaultManifest } = {}
): Promise<MediaResult[]> {
  const normalizedQueries = Array.from(
    new Set(entities.map(normalizeVaultEntityKey).filter((k) => k.length >= 2))
  );
  if (normalizedQueries.length === 0) return [];

  const manifest = await loadLocalEntityVaultManifest(options.manifestOverride);
  if (!Array.isArray(manifest.entities) || manifest.entities.length === 0) return [];

  const matched: MediaResult[] = [];
  const seenUrls = new Set<string>();
  const retrievedAt = new Date().toISOString();

  for (const entry of manifest.entities) {
    const candidates = [entry.key, entry.label, ...(entry.aliases || [])]
      .map(normalizeVaultEntityKey)
      .filter(Boolean);
    const isHit = normalizedQueries.some((q) =>
      candidates.some((c) => c === q || (q.length >= 4 && (c.includes(q) || q.includes(c))))
    );
    if (!isHit || !entry.url || seenUrls.has(entry.url)) continue;
    seenUrls.add(entry.url);

    const provider: MediaProviderId = entry.provider || "wikimedia";
    const license = entry.license || "Public Domain";
    const author = entry.author || "Archives institutionnelles";
    const source = entry.source || PROVIDER_DISPLAY_NAMES[provider];
    const attribution = entry.attribution || `${source} • ${author} • ${license}`;

    matched.push({
      id: `local-vault-${entry.key}`,
      mediaId: `local-vault-${entry.key}`,
      provider,
      type: "image",
      mediaType: "image",
      url: entry.url,
      thumbnail: entry.thumbnail || entry.url,
      width: entry.width || 1200,
      height: entry.height || 800,
      author,
      license,
      licenseUrl: entry.licenseUrl || "https://creativecommons.org/publicdomain/zero/1.0/",
      source,
      sourceUrl: entry.sourceUrl || entry.url,
      attribution,
      editorialUseAllowed: true,
      title: entry.label,
      description: `${entry.label} — référentiel local vérifié`,
      retrievedAt,
      mediaCategory: "documentary_archival",
      mediaRole: entry.mediaRole || (entry.entityType === "who" ? "leader-portrait" : "documentary-photo"),
      tags: [entry.label, ...(entry.aliases || [])],
    });
  }

  return matched;
}

function dedupeMediaCandidatePool(items: MediaResult[]): MediaResult[] {
  const seenUrls = new Set<string>();
  const out: MediaResult[] = [];
  for (const item of items) {
    if (!item?.url) continue;
    // Never allow AI-generated media into automated documentary candidate pools
    if (
      item.provider === "generated" ||
      item.provenance === "AI_RECONSTRUCTION" ||
      item.generatedByAi === true
    ) {
      continue;
    }
    const key = item.url.trim().toLowerCase();
    if (!key || seenUrls.has(key)) continue;
    seenUrls.add(key);
    out.push(item);
  }
  return out;
}

function extractSegmentEntityNames(
  text: string,
  facts?: PersistedExtractedFact[],
  req?: SegmentVisualRequirement
): string[] {
  const rawEntities: string[] = [
    ...(req?.requiredEntities || []),
    ...(facts || []).flatMap((f) => [f.who || "", f.where || ""]),
  ];
  const capMatches =
    text.match(/\b([A-ZÀ-Ö][A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]{2,}(?:\s+[A-ZÀ-Ö][A-Za-zÀ-ÖØ-öø-ÿ0-9'’-]{2,})*)/g) ||
    [];
  for (const m of capMatches) {
    rawEntities.push(m);
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const entity of rawEntities) {
    const clean = entity.replace(/\s+/g, " ").trim();
    const norm = normalizeVaultEntityKey(clean);
    if (!clean || norm.length < 3 || FRENCH_STOP_WORDS.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push(clean);
  }
  return out.slice(0, 6);
}

async function acquireMultiProviderMediaCandidates(
  queries: string[],
  options: {
    providers?: MediaProviderId[];
    type?: "image" | "video" | "all";
    limit?: number;
    storyArchetype?: StoryVisualArchetype;
    entityNames?: string[];
    entityVaultManifest?: LocalEntityVaultManifest;
  } = {}
): Promise<MediaResult[]> {
  const cleanQueries = Array.from(
    new Set(queries.map((q) => q.trim()).filter((q) => q.length >= 2))
  ).slice(0, 3);
  const entityNames = (options.entityNames || []).map((e) => e.trim()).filter(Boolean);
  if (cleanQueries.length === 0 && entityNames.length === 0) return [];

  const vaultMatches =
    entityNames.length > 0
      ? await lookupLocalEntityVault(entityNames, {
          manifestOverride: options.entityVaultManifest,
        })
      : [];

  const shouldIncludeNasa =
    options.storyArchetype === "TECH_SCIENCE_SOCIETY" ||
    cleanQueries.some((q) => NASA_TOPIC_PATTERN.test(q)) ||
    entityNames.some((e) => NASA_TOPIC_PATTERN.test(e));

  const baseProviders =
    options.providers && options.providers.length > 0
      ? options.providers.filter((p) => p !== "generated")
      : DEFAULT_AUTOMATED_PROVIDERS;
  const providers: MediaProviderId[] =
    shouldIncludeNasa && !baseProviders.includes("nasa")
      ? [...baseProviders, "nasa"]
      : baseProviders;
  const limit = options.limit ?? 6;
  const mediaType = options.type || "image";
  const primaryEntity = entityNames[0];

  const collected: MediaResult[] = [...vaultMatches];

  for (let qi = 0; qi < cleanQueries.length; qi++) {
    const q = cleanQueries[qi];
    const unified = await searchUnifiedMedia(q, {
      providers,
      type: mediaType,
      limit,
      entity: qi === 0 ? primaryEntity : undefined,
      archetype: options.storyArchetype,
    });
    if (unified.items.length > 0) {
      collected.push(...unified.items);
      const hasDocumentary = collected.some(
        (c) =>
          c.provider === "wikimedia" ||
          c.provider === "nasa" ||
          c.mediaCategory === "documentary_archival"
      );
      if (collected.length >= limit && hasDocumentary) break;
    }
  }

  // Deterministic fallback to legacy Openverse route when unified search is unavailable
  // or returns empty (preserves offline mocks & partial-provider resilience)
  if (collected.length === 0) {
    for (const q of cleanQueries) {
      const ov = await fetchMediaFromOpenverse(q);
      if (ov.length > 0) {
        collected.push(...ov);
        break;
      }
    }
  }

  return dedupeMediaCandidatePool(collected);
}

export interface AutomatedArticleMediaOptions {
  orientation?: MediaOrientation;
  aspectRatio?: AspectRatioPreset;
  providers?: MediaProviderId[];
  facts?: PersistedExtractedFact[];
  visualRequirement?: SegmentVisualRequirement;
  storyArchetype?: StoryVisualArchetype;
  entityVaultManifest?: LocalEntityVaultManifest;
  usedExactKeys?: ReadonlySet<string>;
  usedNearKeys?: ReadonlySet<string>;
  continuityEntities?: string[];
  requireVerifiedLicense?: boolean;
  requireDocumentaryProof?: boolean;
  strictDocumentaryOnly?: boolean;
}

/**
 * Fetches the best evidence-evaluated image for an article using multi-provider
 * search (Wikimedia, NASA, Openverse, Europeana, Pixabay, Unsplash) + local Entity Vault.
 */
export async function fetchMediaForArticle(
  title: string,
  text: string = "",
  options: AutomatedArticleMediaOptions = {}
): Promise<MediaResult | null> {
  const keywords = extractKeywords(title, text);
  const queryCandidates = [
    ...(options.visualRequirement?.searchQueries || []),
    keywords.join(" "),
    keywords.length > 1 ? keywords[0] : "",
  ];
  const entityNames = extractSegmentEntityNames(
    `${title} ${text.slice(0, 250)}`,
    options.facts,
    options.visualRequirement
  );

  const results = await acquireMultiProviderMediaCandidates(queryCandidates, {
    providers: options.providers,
    type: "image",
    limit: 8,
    storyArchetype: options.storyArchetype,
    entityNames,
    entityVaultManifest: options.entityVaultManifest,
  });
  if (results.length === 0) return null;

  const { orientation, aspectRatio } = resolveMediaOrientationOptions(options);
  const { selected } = selectBestCandidateWithDeduplication(results, {
    queryTokens: keywords,
    articleTitle: title,
    segmentText: text.slice(0, 300),
    facts: options.facts,
    visualRequirement: options.visualRequirement,
    orientation,
    aspectRatio,
    usedExactKeys: options.usedExactKeys,
    usedNearKeys: options.usedNearKeys,
    continuityEntities: options.continuityEntities,
    requireVerifiedLicense: options.requireVerifiedLicense,
    requireDocumentaryProof: options.requireDocumentaryProof,
    strictDocumentaryOnly: options.strictDocumentaryOnly,
  });
  if (!selected) return null;

  return {
    ...selected.item,
    fitScore: selected.evaluation.overallScore,
    mediaCategory: selected.evaluation.mediaCategory,
    mediaEvaluation: selected.evaluation,
    mediaRole: inferDocumentaryMediaRole(selected.item, options.facts, text),
  };
}

export interface SegmentMediaAcquisitionOptions {
  orientation?: MediaOrientation;
  aspectRatio?: AspectRatioPreset;
  providers?: MediaProviderId[];
  facts?: PersistedExtractedFact[];
  visualRequirements?: SegmentVisualRequirement[];
  visualPlan?: StoryVisualPlan;
  storyArchetype?: StoryVisualArchetype;
  entityVaultManifest?: LocalEntityVaultManifest;
  usedExactKeys?: Set<string>;
  usedNearKeys?: Set<string>;
  continuityEntities?: string[];
  requireVerifiedLicense?: boolean;
  requireDocumentaryProof?: boolean;
  strictDocumentaryOnly?: boolean;
  skipSegmentIndices?: ReadonlySet<number>;
  fetchAllSegments?: boolean;
  storyId?: string;
  segmentIds?: string[];
  deduplicationWarningsOut?: EditionMediaDeduplicationWarning[];
}

function shouldSkipSegmentMediaByRequirement(
  req: SegmentVisualRequirement | undefined
): boolean {
  if (!req) return false;
  if (req.visualIntent === "epistemic_caution") return true;
  return (
    req.preferredMedium === "vector_scene" ||
    req.preferredMedium === "quote_card" ||
    req.preferredMedium === "illustration_scene" ||
    req.preferredMedium === "kinetic_typography"
  );
}

/**
 * Fetches one evidence-scored, deduplicated visual asset per documentary script segment.
 * Missing, low-fit, or vector-scene segments stay null so the caller renders its
 * deterministic graphic scene instead of unrelated or shadowed stock imagery.
 */
export async function fetchMediaCollectionForSegments(
  title: string,
  sentences: string[],
  articleText = "",
  options: SegmentMediaAcquisitionOptions = {}
): Promise<(MediaResult | null)[]> {
  const results: (MediaResult | null)[] = [];
  const articleKeywords = extractKeywords(title, articleText);
  const { orientation, aspectRatio } = resolveMediaOrientationOptions(options);
  const usedExactKeys = options.usedExactKeys ?? new Set<string>();
  const usedNearKeys = options.usedNearKeys ?? new Set<string>();

  const defaultContinuity =
    options.continuityEntities ||
    (options.visualRequirements || [])
      .flatMap((r) => r.requiredEntities || [])
      .slice(0, 6);

  for (let i = 0; i < sentences.length; i++) {
    if (options.skipSegmentIndices?.has(i)) {
      results.push(null);
      continue;
    }

    const req =
      options.visualRequirements?.[i] || options.visualPlan?.requirements?.[i];
    if (!options.fetchAllSegments && shouldSkipSegmentMediaByRequirement(req)) {
      results.push(null);
      continue;
    }

    const sentence = sentences[i];
    const sentenceKeywords = extractKeywords(sentence);
    const fallbackQuery =
      sentenceKeywords.length > 0
        ? `${sentenceKeywords[0]} ${articleKeywords[0] || ""}`.trim()
        : articleKeywords.join(" ");

    const segmentQueries = [
      ...(req?.searchQueries || []),
      fallbackQuery,
      ...(articleKeywords.length > 0 ? [articleKeywords.join(" ")] : []),
    ];
    const entityNames = extractSegmentEntityNames(`${title} ${sentence}`, options.facts, req);

    const mediaList = await acquireMultiProviderMediaCandidates(segmentQueries, {
      providers: options.providers,
      type: "image",
      limit: 6,
      storyArchetype: options.storyArchetype || options.visualPlan?.storyArchetype,
      entityNames,
      entityVaultManifest: options.entityVaultManifest,
    });

    if (mediaList.length === 0) {
      results.push(null);
      continue;
    }

    const { selected, warning } = selectBestCandidateWithDeduplication(mediaList, {
      queryTokens: [...sentenceKeywords, ...articleKeywords],
      segmentText: sentence,
      articleTitle: title,
      facts: options.facts,
      visualRequirement: req,
      orientation,
      aspectRatio,
      usedExactKeys,
      usedNearKeys,
      continuityEntities: defaultContinuity,
      requireVerifiedLicense: options.requireVerifiedLicense,
      requireDocumentaryProof: options.requireDocumentaryProof,
      strictDocumentaryOnly: options.strictDocumentaryOnly,
      segmentId: options.segmentIds?.[i] || req?.segmentId || `seg-${i + 1}`,
      storyId: options.storyId,
    });

    if (!selected) {
      results.push(null);
      continue;
    }

    const chosenKeys = buildMediaCandidateDeduplicationKeys(selected.item);
    chosenKeys.exactKeys.forEach((k) => usedExactKeys.add(k));
    chosenKeys.nearKeys.forEach((k) => usedNearKeys.add(k));

    if (warning && options.deduplicationWarningsOut) {
      options.deduplicationWarningsOut.push(warning);
    }

    results.push({
      ...selected.item,
      fitScore: selected.evaluation.overallScore,
      mediaCategory: selected.evaluation.mediaCategory,
      mediaEvaluation: selected.evaluation,
      mediaRole: inferDocumentaryMediaRole(selected.item, options.facts, sentence),
    });
  }

  return results;
}

function isCommercialSafeSubBeatCandidate(item: MediaResult): boolean {
  if (!item?.url || item.url.startsWith("data:image/svg+xml")) return false;
  if (
    item.provider === "generated" ||
    item.provenance === "AI_RECONSTRUCTION" ||
    item.generatedByAi === true
  ) {
    return false;
  }
  if (item.editorialUseAllowed === false) return false;
  const lic = (item.license || "").toLowerCase();
  if (/\b(?:nc|nd|non-?commercial|no-?derivatives?|all rights reserved|tous droits|copyright)\b/i.test(lic)) {
    return false;
  }
  return true;
}

/**
 * Acquires up to `maxAssetsPerSegment` (default 4) deduplicated open-source B-roll assets
 * per segment, prioritizing verified Wikimedia/NASA/Pexels video clips before falling back to
 * documentary images so each ~4.5s sub-beat window can switch cleanly.
 */
export async function fetchSubBeatMediaForSegments(
  title: string,
  sentences: string[],
  articleText = "",
  options: SegmentMediaAcquisitionOptions & { maxAssetsPerSegment?: number } = {}
): Promise<MediaAsset[][]> {
  const maxPerSeg = Math.max(1, Math.min(4, options.maxAssetsPerSegment ?? 4));
  const articleKeywords = extractKeywords(title, articleText);
  const usedUrls = new Set<string>();
  const out: MediaAsset[][] = [];

  for (let i = 0; i < sentences.length; i++) {
    if (options.skipSegmentIndices?.has(i)) {
      out.push([]);
      continue;
    }

    const req = options.visualRequirements?.[i] || options.visualPlan?.requirements?.[i];
    const sentence = sentences[i] || "";
    const sentenceKeywords = extractKeywords(sentence);
    const primaryQuery =
      req?.searchQueries?.[0] ||
      (sentenceKeywords.length > 0
        ? `${sentenceKeywords[0]} ${articleKeywords[0] || ""}`.trim()
        : articleKeywords.join(" ")) ||
      title;
    const entityNames = extractSegmentEntityNames(`${title} ${sentence}`, options.facts, req);

    const videoProviders = (
      options.providers && options.providers.length > 0
        ? options.providers
        : (["wikimedia", "nasa", "pixabay", "europeana", "pexels"] as MediaProviderId[])
    ).filter((p) => p !== "generated");

    const shouldTryNasaVideo =
      options.storyArchetype === "TECH_SCIENCE_SOCIETY" ||
      NASA_TOPIC_PATTERN.test(`${title} ${sentence}`) ||
      entityNames.some((e) => NASA_TOPIC_PATTERN.test(e));

    const videoPool: MediaResult[] = [];
    try {
      const [wikiVideos, unifiedVideos, nasaVideos] = await Promise.all([
        videoProviders.includes("wikimedia") ? searchWikimediaVideos(primaryQuery, 6) : Promise.resolve([]),
        searchUnifiedMedia(primaryQuery, {
          providers: videoProviders,
          type: "video",
          limit: 6,
          entity: entityNames[0],
          archetype: options.storyArchetype || options.visualPlan?.storyArchetype,
        }),
        shouldTryNasaVideo || videoProviders.includes("nasa")
          ? searchNasaVideos(primaryQuery, 4)
          : Promise.resolve([]),
      ]);
      videoPool.push(...wikiVideos, ...(unifiedVideos.items || []), ...nasaVideos);
    } catch {
      // Offline / network errors degrade silently to image candidates
    }

    let imagePool: MediaResult[] = [];
    try {
      imagePool = await acquireMultiProviderMediaCandidates(
        [
          ...(req?.searchQueries || []),
          primaryQuery,
          ...(articleKeywords.length > 0 ? [articleKeywords.join(" ")] : []),
        ],
        {
          providers: options.providers,
          type: "image",
          limit: 6,
          storyArchetype: options.storyArchetype || options.visualPlan?.storyArchetype,
          entityNames,
          entityVaultManifest: options.entityVaultManifest,
        }
      );
    } catch {
      imagePool = [];
    }

    const prioritizedPool = [
      ...dedupeMediaCandidatePool(videoPool).filter(isCommercialSafeSubBeatCandidate),
      ...dedupeMediaCandidatePool(imagePool).filter(isCommercialSafeSubBeatCandidate),
    ];

    const segAssets: MediaAsset[] = [];
    for (const candidate of prioritizedPool) {
      if (segAssets.length >= maxPerSeg) break;
      const urlKey = candidate.url.trim().toLowerCase();
      if (!urlKey || usedUrls.has(urlKey)) continue;
      usedUrls.add(urlKey);
      segAssets.push(toNormalizedMediaAsset(candidate));
    }

    out.push(segAssets);
  }

  return out;
}

export interface SegmentBrollSearchOptions {
  query?: string;
  headline?: string;
  segmentText?: string;
  entityNames?: string[];
  visualRequirement?: SegmentVisualRequirement;
  providers?: MediaProviderId[];
  limit?: number;
  includeImageFallback?: boolean;
}

/**
 * Fetches up to `limit` (default 4) deduplicated, commercial-safe B-roll assets for
 * a single segment, querying Wikimedia Commons Videos, NASA Video Library, and unified
 * Pexels/Pixabay video search before optionally falling back to documentary images.
 */
export async function fetchSegmentVideoBrollCandidates(
  options: SegmentBrollSearchOptions
): Promise<MediaAsset[]> {
  const maxAssets = Math.max(1, Math.min(4, options.limit ?? 4));
  const headline = (options.headline || "").trim();
  const segmentText = (options.segmentText || "").trim();
  const req = options.visualRequirement;
  const keywords = extractKeywords(
    [options.query || "", segmentText, headline].filter(Boolean).join(" "),
    `${headline} ${segmentText}`
  );
  const entityNames =
    options.entityNames && options.entityNames.length > 0
      ? options.entityNames
      : extractSegmentEntityNames(`${headline} ${segmentText}`, undefined, req);

  const primaryQuery =
    (options.query || "").trim() ||
    req?.searchQueries?.[0]?.trim() ||
    entityNames[0] ||
    keywords.join(" ").trim() ||
    headline;

  if (!primaryQuery) return [];

  const videoProviders = (
    options.providers && options.providers.length > 0
      ? options.providers
      : (["wikimedia", "nasa", "pexels", "pixabay"] as MediaProviderId[])
  ).filter((p) => p !== "generated");

  const videoPool: MediaResult[] = [];
  try {
    const [wikiVideos, nasaVideos, unifiedVideos] = await Promise.all([
      videoProviders.includes("wikimedia") ? searchWikimediaVideos(primaryQuery, 6) : Promise.resolve([]),
      videoProviders.includes("nasa") ? searchNasaVideos(primaryQuery, 4) : Promise.resolve([]),
      searchUnifiedMedia(primaryQuery, {
        providers: videoProviders,
        type: "video",
        limit: 6,
        entity: entityNames[0],
      }),
    ]);
    videoPool.push(...wikiVideos, ...nasaVideos, ...(unifiedVideos.items || []));
  } catch {
    // Degrade gracefully when offline or upstream APIs fail
  }

  const safeVideos = dedupeMediaCandidatePool(videoPool)
    .filter(isCommercialSafeSubBeatCandidate)
    .sort((a, b) => {
      const aVid = a.mediaType === "video" || a.type === "video" ? 0 : 1;
      const bVid = b.mediaType === "video" || b.type === "video" ? 0 : 1;
      return aVid - bVid;
    });

  let combinedPool = [...safeVideos];

  if (combinedPool.length < maxAssets && options.includeImageFallback !== false) {
    try {
      const imagePool = await acquireMultiProviderMediaCandidates(
        [
          primaryQuery,
          ...(req?.searchQueries || []),
          ...(keywords.length > 0 ? [keywords.join(" ")] : []),
        ],
        {
          providers: options.providers,
          type: "image",
          limit: 6,
          entityNames,
        }
      );
      const safeImages = dedupeMediaCandidatePool(imagePool).filter(
        isCommercialSafeSubBeatCandidate
      );
      combinedPool = [...combinedPool, ...safeImages];
    } catch {
      // Ignore secondary image fallback error
    }
  }

  const seenUrls = new Set<string>();
  const normalized: MediaAsset[] = [];
  for (const candidate of combinedPool) {
    if (normalized.length >= maxAssets) break;
    const key = candidate.url.trim().toLowerCase();
    if (!key || seenUrls.has(key)) continue;
    seenUrls.add(key);
    normalized.push(toNormalizedMediaAsset(candidate));
  }

  return normalized;
}

