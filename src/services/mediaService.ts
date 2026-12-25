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
import {
  isMilitaryDefenseBeat,
  rankVisualCandidatesDeterministic,
  type RankedVisualCandidate,
  type VisualRankerContext,
} from "@/lib/visualRanker";
import type {
  AiVisualStatus,
  AspectRatioPreset,
  EditorialLayoutMode,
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
  internet_archive?: boolean;
  eu_av_portal?: boolean;
  dvids?: boolean;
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
  rankerTier?: 1 | 2 | 3 | 4;
  rankerScore?: number;
  penalizedForSensitivity?: boolean;
  sensitivePenalty?: number;
  usedGenericFallbackQuery?: boolean;
  clipStartSec?: number;
  virin?: string;
  nonEndorsementDisclaimer?: string;
  stateOfficialSource?: boolean;
}

const PROVIDER_DISPLAY_NAMES: Record<MediaProviderId, string> = {
  pixabay: "Pixabay",
  unsplash: "Unsplash",
  europeana: "Europeana",
  openverse: "Openverse",
  wikimedia: "Wikimedia Commons",
  nasa: "NASA",
  pexels: "Pexels",
  internet_archive: "Internet Archive",
  eu_av_portal: "Commission européenne (AV Portal)",
  dvids: "DVIDS",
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
  if (src.includes("internet archive") || url.includes("archive.org")) return "internet_archive";
  if (
    src.includes("av portal") ||
    src.includes("commission européenne") ||
    url.includes("audiovisual.ec.europa.eu") ||
    url.includes("data.europa.eu")
  ) {
    return "eu_av_portal";
  }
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
  providerStatus?: Record<
    string,
    {
      configured: boolean;
      ok: boolean;
      degraded?: boolean;
      cooldownRemainingSec?: number;
      count: number;
      error?: string;
    }
  >;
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
  "devant", "hors", "lors", "afin", "ainsi", "aussi", "meme", "même", "peut", "doit",
  "etait", "était", "sera", "avoir", "etre", "être", "deux", "trois",
  "nous", "vous", "ils", "elles", "tout", "tous", "toute", "toutes", "autre", "autres",
  "france", "info", "direct", "actualite", "actualités", "journal", "video", "vidéo", "reportage",
  "edition", "dossier", "flash", "alerte", "live", "news",
]);

const ARABIC_STOP_WORDS = new Set([
  "في", "من", "على", "الى", "عن", "مع", "هذا", "هذه", "ذلك", "تلك", "التي", "الذي",
  "الذين", "كما", "لكن", "او", "ان", "أن", "إلى", "ما", "لا", "لم", "لن", "قد", "بعد",
  "قبل", "عند", "بين", "حول", "ضد", "نحو", "خلال", "منذ", "بسبب", "رغم", "ضمان",
  "قال", "قالت", "أكد", "اكد", "أعلن", "اعلن", "اليوم", "امس", "غدا", "جديد", "جديدة",
  "اخبار", "عاجل", "مباشر", "تقرير", "المزيد", "ايضا", "هناك", "هنا", "وهي", "وهو",
]);

/**
 * Deterministic zero-dependency FR/AR -> EN news-topic dictionary for English-biased
 * stock media APIs (Pexels, Pixabay, Unsplash, NASA). Keys must be normalized via
 * `normalizeTopicLookupToken`.
 */
const FR_AR_TO_EN_TOPIC_MAP: Record<string, string> = {
  // Politics & Governance
  politique: "politics",
  parlement: "parliament",
  parlementaire: "parliament",
  election: "election",
  elections: "elections",
  electoral: "election",
  scrutin: "voting",
  gouvernement: "government",
  gouvernemental: "government",
  president: "president",
  presidentiel: "president",
  ministre: "minister",
  ministere: "ministry",
  senat: "senate",
  assemblee: "parliament",
  depute: "lawmaker",
  loi: "legislation",
  reforme: "reform",
  vote: "vote",
  democratie: "democracy",
  سياسه: "politics",
  برلمان: "parliament",
  انتخاب: "election",
  انتخابات: "elections",
  حكومه: "government",
  رييس: "president",
  وزير: "minister",
  قانون: "law",
  تصويت: "vote",
  مجلس: "parliament",

  // Justice, Courts & Crime
  tribunal: "courthouse",
  proces: "trial",
  justice: "justice",
  judiciaire: "court",
  juge: "judge",
  magistrat: "judge",
  cour: "courthouse",
  verdict: "verdict",
  jugement: "verdict",
  avocat: "lawyer",
  parquet: "prosecutor",
  procureur: "prosecutor",
  enquete: "investigation",
  prison: "prison",
  detention: "prison",
  arrestation: "arrest",
  fraude: "fraud",
  corruption: "corruption",
  crime: "crime",
  criminel: "crime",
  penal: "court",
  محكمه: "courthouse",
  محاكمه: "trial",
  قضاء: "justice",
  قاضي: "judge",
  حكم: "verdict",
  سجن: "prison",
  اعتقال: "arrest",
  فساد: "corruption",
  جريمه: "crime",
  تحقيق: "investigation",

  // Economy, Finance & Energy
  economie: "economy",
  economique: "economy",
  inflation: "inflation",
  taux: "interest-rates",
  marche: "stock-market",
  marches: "stock-market",
  bourse: "stock-market",
  banque: "bank",
  banques: "bank",
  bancaire: "banking",
  finance: "finance",
  financier: "finance",
  budget: "budget",
  dette: "debt",
  petrole: "oil",
  gaz: "natural-gas",
  energie: "energy",
  electricite: "electricity",
  nucleaire: "nuclear",
  solaire: "solar-energy",
  eolien: "wind-energy",
  commerce: "trade",
  industrie: "industry",
  usine: "factory",
  logement: "housing",
  immobilier: "real-estate",
  emploi: "employment",
  chomage: "unemployment",
  prix: "prices",
  salaires: "wages",
  croissance: "economic-growth",
  tarif: "tariff",
  douane: "customs",
  اقتصاد: "economy",
  تضخم: "inflation",
  فائده: "interest-rates",
  سوق: "market",
  اسواق: "stock-market",
  بنك: "bank",
  مصرف: "bank",
  نفط: "oil",
  بترول: "oil",
  غاز: "natural-gas",
  طاقه: "energy",
  كهرباء: "electricity",
  ميزانيه: "budget",
  ديون: "debt",
  تجاره: "trade",
  صناعه: "industry",

  // Military & Defense
  militaire: "military",
  armee: "army",
  defense: "defense",
  missile: "missile",
  missiles: "missiles",
  drone: "drone",
  drones: "drones",
  navire: "warship",
  fregate: "warship",
  avion: "aircraft",
  chasseur: "fighter-jet",
  base: "airbase",
  frontiere: "border",
  frontieres: "border",
  soldat: "soldiers",
  soldats: "soldiers",
  troupes: "troops",
  guerre: "war",
  frappe: "airstrike",
  artillerie: "artillery",
  radar: "radar",
  جيش: "army",
  عسكري: "military",
  عسكريه: "military",
  دفاع: "defense",
  صاروخ: "missile",
  صواريخ: "missiles",
  طايره: "aircraft",
  مسيره: "drone",
  حدود: "border",
  حرب: "war",
  جنود: "soldiers",
  اسطول: "navy",
  سفينه: "warship",

  // Tech, Cyber & Space
  technologie: "technology",
  numerique: "digital",
  intelligence: "artificial-intelligence",
  artificielle: "ai",
  robot: "robot",
  robots: "robotics",
  robotique: "robotics",
  cyber: "cybersecurity",
  cyberattaque: "cybersecurity",
  piratage: "cybersecurity",
  espace: "space",
  spatial: "space",
  satellite: "satellite",
  satellites: "satellites",
  fusee: "rocket",
  semiconducteur: "semiconductor",
  puce: "microchip",
  puces: "microchip",
  donnees: "data",
  logiciel: "software",
  تكنولوجيا: "technology",
  تقنيه: "technology",
  ذكاء: "ai",
  اصطناعي: "artificial-intelligence",
  روبوت: "robot",
  سيبراني: "cybersecurity",
  فضاء: "space",
  صاروخي: "rocket",
  قمر: "satellite",
  رقاقه: "microchip",
  بيانات: "data",

  // Diplomacy & International
  diplomatie: "diplomacy",
  diplomatique: "diplomacy",
  sommet: "summit",
  sanction: "sanctions",
  sanctions: "sanctions",
  traite: "treaty",
  accord: "agreement",
  cessez: "ceasefire",
  treve: "ceasefire",
  paix: "peace",
  negociation: "negotiations",
  negociations: "negotiations",
  ambassade: "embassy",
  alliance: "alliance",
  coalition: "coalition",
  دبلوماسيه: "diplomacy",
  قمه: "summit",
  عقوبات: "sanctions",
  معاهده: "treaty",
  اتفاق: "agreement",
  هدنه: "ceasefire",
  سلام: "peace",
  مفاوضات: "negotiations",
  سفاره: "embassy",
  تحالف: "alliance",

  // Protests, Security & Society
  manifestation: "protest",
  manifestations: "protest",
  manifestant: "protest",
  manifestants: "protest",
  greve: "strike",
  police: "police",
  policier: "police",
  securite: "security",
  emeute: "riot",
  syndicat: "union",
  pompiers: "firefighters",
  مظاهره: "protest",
  مظاهرات: "protest",
  احتجاج: "protest",
  احتجاجات: "protest",
  اضراب: "strike",
  شرطه: "police",
  امن: "security",

  // Climate & Disasters
  climat: "climate",
  climatique: "climate",
  inondation: "flood",
  inondations: "flood",
  seisme: "earthquake",
  tremblement: "earthquake",
  incendie: "wildfire",
  incendies: "wildfire",
  secheresse: "drought",
  tempete: "storm",
  ouragan: "hurricane",
  canicule: "heatwave",
  pollution: "pollution",
  emissions: "emissions",
  glacier: "glacier",
  مناخ: "climate",
  فيضان: "flood",
  فيضانات: "flood",
  زلزال: "earthquake",
  حريق: "wildfire",
  حرايق: "wildfire",
  جفاف: "drought",
  عاصفه: "storm",
  اعصار: "hurricane",
  تلوث: "pollution",

  // Health & Transport
  sante: "healthcare",
  hopital: "hospital",
  hopitaux: "hospital",
  vaccin: "vaccine",
  epidemie: "outbreak",
  ferroviaire: "railway",
  train: "train",
  trains: "train",
  aviation: "aviation",
  aeroport: "airport",
  port: "port",
  autoroute: "highway",
  صحه: "healthcare",
  مستشفي: "hospital",
  لقاح: "vaccine",
  قطار: "train",
  مطار: "airport",
  ميناء: "port",
};

function isArabicToken(value: string): boolean {
  return /[\u0600-\u06FF]/.test(value);
}

function normalizeTopicLookupToken(raw: string): string {
  let clean = raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/^['’`-]+|['’`-]+$/g, "");
  // Strip Arabic conjunction + definite article ("وال") or definite article ("ال")
  if (isArabicToken(clean)) {
    if (clean.length > 5 && clean.startsWith("وال")) {
      clean = clean.slice(3);
    } else if (clean.length > 4 && clean.startsWith("ال")) {
      clean = clean.slice(2);
    }
  }
  return clean;
}

function isProperNounToken(rawToken: string, normalized: string, tokenIndex: number): boolean {
  if (!rawToken || isArabicToken(rawToken)) return false;
  if (FR_AR_TO_EN_TOPIC_MAP[normalized]) return false;
  if (FRENCH_STOP_WORDS.has(normalized)) return false;
  // All-caps acronyms (BCE, OTAN, NASA, UE, ONU) or capitalized non-stop words
  if (/^[A-Z]{2,}$/.test(rawToken)) return true;
  if (tokenIndex > 0 && /^[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ'-]{2,}$/.test(rawToken)) return true;
  return false;
}

export interface ExtractedKeywordResult {
  keywords: string[];
  originalKeywords: string[];
  stockKeywords: string[];
  usedGenericFallbackQuery: boolean;
}

/**
 * Extracts deterministic topical keywords with FR/AR -> EN mapping for English-biased
 * stock APIs, preserving proper nouns intact and explicitly signaling generic fallback mode.
 */
export function extractKeywordsWithMeta(
  title: string,
  text: string = ""
): ExtractedKeywordResult {
  const combined = `${title} ${text.slice(0, 300)}`.trim();
  const tokenize = (src: string) =>
    src
      .replace(/[«»"“”„()[\],.;:!?/\\|•—–]+/g, " ")
      .replace(/\b(?:l|d|j|n|m|t|s|c|qu)['’]/gi, " ")
      .split(/\s+/)
      .map((w) => w.trim().replace(/^['’`-]+|['’`-]+$/g, ""))
      .filter(Boolean);

  const titleRawTokens = tokenize(title);
  const allRawTokens = tokenize(combined);

  const properNouns: string[] = [];
  const properNounKeys = new Set<string>();
  const englishMapped: string[] = [];
  const englishMappedKeys = new Set<string>();
  const originalTokens: string[] = [];
  const originalKeys = new Set<string>();
  const freqMap = new Map<string, { display: string; count: number; isMapped: boolean }>();

  const pushUnique = (arr: string[], seen: Set<string>, value: string) => {
    const key = normalizeTopicLookupToken(value);
    if (!key || seen.has(key)) return;
    seen.add(key);
    arr.push(value);
  };

  allRawTokens.forEach((rawToken, idx) => {
    const norm = normalizeTopicLookupToken(rawToken);
    if (!norm || /^\d+$/.test(norm)) return;
    if (FRENCH_STOP_WORDS.has(norm) || ARABIC_STOP_WORDS.has(norm)) return;
    if (norm.length < 3) return;
    // Allow 3-char all-caps acronyms (BCE, ONU) and mapped 3-char nouns (gaz, loi, cpu, ai),
    // but skip generic 3-char unmapped lowercase words.
    const mapped = FR_AR_TO_EN_TOPIC_MAP[norm];
    const isAcronym = /^[A-Z]{2,}$/.test(rawToken);
    if (!mapped && !isAcronym && norm.length <= 3) return;

    const isProper = isProperNounToken(rawToken, norm, idx);
    if (isProper) {
      pushUnique(properNouns, properNounKeys, rawToken);
    }

    const display = mapped || (isProper ? rawToken : norm);
    const existing = freqMap.get(display.toLowerCase());
    if (existing) {
      existing.count += 1;
    } else {
      freqMap.set(display.toLowerCase(), { display, count: 1, isMapped: Boolean(mapped) });
    }
  });

  // Prioritize title proper nouns & mapped English topical terms first
  titleRawTokens.forEach((rawToken, idx) => {
    const norm = normalizeTopicLookupToken(rawToken);
    if (!norm || /^\d+$/.test(norm)) return;
    if (FRENCH_STOP_WORDS.has(norm) || ARABIC_STOP_WORDS.has(norm)) return;
    const mapped = FR_AR_TO_EN_TOPIC_MAP[norm];
    const isProper = isProperNounToken(rawToken, norm, idx);
    if (mapped) {
      pushUnique(englishMapped, englishMappedKeys, mapped);
      pushUnique(originalTokens, originalKeys, rawToken.toLowerCase());
    } else if (isProper) {
      pushUnique(englishMapped, englishMappedKeys, rawToken);
      pushUnique(originalTokens, originalKeys, rawToken);
    } else if (norm.length > 3) {
      pushUnique(englishMapped, englishMappedKeys, norm);
      pushUnique(originalTokens, originalKeys, rawToken.toLowerCase());
    }
  });

  // Add remaining body tokens sorted deterministically by (mapped first, freq desc, key asc)
  const sortedBody = Array.from(freqMap.entries()).sort((a, b) => {
    if (a[1].isMapped !== b[1].isMapped) return a[1].isMapped ? -1 : 1;
    if (b[1].count !== a[1].count) return b[1].count - a[1].count;
    return a[0].localeCompare(b[0]);
  });
  for (const [, entry] of sortedBody) {
    if (englishMapped.length >= 4) break;
    pushUnique(englishMapped, englishMappedKeys, entry.display);
  }
  for (const p of properNouns) {
    if (englishMapped.length >= 4) break;
    pushUnique(englishMapped, englishMappedKeys, p);
  }

  // Re-ensure preserved proper nouns aren't crowded out of the top 4
  const finalStockKeywords: string[] = [];
  const finalSeen = new Set<string>();
  const properKeys = new Set(properNouns.map((p) => normalizeTopicLookupToken(p)));
  for (const tok of englishMapped) {
    if (finalStockKeywords.length >= 4) break;
    pushUnique(finalStockKeywords, finalSeen, tok);
  }
  for (const p of properNouns) {
    const pKey = normalizeTopicLookupToken(p);
    if (finalSeen.has(pKey)) continue;
    if (finalStockKeywords.length < 4) {
      pushUnique(finalStockKeywords, finalSeen, p);
      continue;
    }
    // Prefer evicting an unmapped lowercase token, then the last non-proper-noun token
    let replaceIdx = -1;
    for (let j = finalStockKeywords.length - 1; j >= 0; j--) {
      const k = normalizeTopicLookupToken(finalStockKeywords[j]);
      if (!properKeys.has(k)) {
        replaceIdx = j;
        break;
      }
    }
    if (replaceIdx >= 0) {
      finalSeen.delete(normalizeTopicLookupToken(finalStockKeywords[replaceIdx]));
      finalStockKeywords[replaceIdx] = p;
      finalSeen.add(pKey);
    }
  }

  if (finalStockKeywords.length === 0) {
    return {
      keywords: ["world", "news"],
      originalKeywords: ["actualite", "monde"],
      stockKeywords: ["world", "news"],
      usedGenericFallbackQuery: true,
    };
  }

  return {
    keywords: finalStockKeywords.slice(0, 4),
    originalKeywords:
      originalTokens.length > 0 ? originalTokens.slice(0, 4) : finalStockKeywords.slice(0, 4),
    stockKeywords: finalStockKeywords.slice(0, 4),
    usedGenericFallbackQuery: false,
  };
}

/**
 * Extracts 2 to 4 deterministic topical keywords from the article title and text,
 * mapping common French and Arabic news topics to English stock keywords while
 * preserving proper nouns.
 */
export function extractKeywords(title: string, text: string = ""): string[] {
  return extractKeywordsWithMeta(title, text).keywords;
}

/**
 * Searches Openverse for openly licensed images matching the given query.
 */
export interface OpenverseClientSearchResult {
  items: MediaResult[];
  degraded: boolean;
  error?: string;
  cooldownRemainingSec?: number;
}

export async function fetchMediaFromOpenverseWithStatus(
  query: string
): Promise<OpenverseClientSearchResult> {
  if (!query || !query.trim()) return { items: [], degraded: false };
  const cleanQuery = query.trim();

  try {
    const cached = await getCachedMediaSearch<MediaResult>("openverse", cleanQuery);
    if (cached && cached.length > 0) {
      return { items: cached, degraded: false };
    }

    const endpoint = `/api/media/openverse?query=${encodeURIComponent(cleanQuery)}`;
    const res = await fetch(endpoint);

    if (!res.ok) {
      const msg = `Recherche Openverse échouée (HTTP ${res.status}).`;
      console.warn(`[MediaService] ${msg}`);
      return {
        items: [],
        degraded: res.status === 429 || res.status >= 500,
        error: msg,
      };
    }

    const data = await res.json();
    if (data.degraded) {
      return {
        items: [],
        degraded: true,
        error:
          typeof data.error === "string" && data.error.trim()
            ? data.error.trim()
            : "Openverse temporairement indisponible (mode dégradé 60 s).",
        cooldownRemainingSec:
          typeof data.cooldownRemainingSec === "number" && Number.isFinite(data.cooldownRemainingSec)
            ? data.cooldownRemainingSec
            : undefined,
      };
    }
    if (!data.success || !Array.isArray(data.items) || data.items.length === 0) {
      return { items: [], degraded: false };
    }

    const mapped = data.items.map((item: any): MediaResult =>
      mapApiItemToMediaResult(item, "openverse")
    );

    if (mapped.length > 0) {
      await setCachedMediaSearch("openverse", cleanQuery, mapped);
    }
    return { items: mapped, degraded: false };
  } catch (err) {
    console.warn("[MediaService] Échec de la recherche Openverse :", err);
    return {
      items: [],
      degraded: true,
      error: "Openverse temporairement inaccessible.",
    };
  }
}

export async function fetchMediaFromOpenverse(query: string): Promise<MediaResult[]> {
  const result = await fetchMediaFromOpenverseWithStatus(query);
  return result.items;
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
  usedAssetKeys?: Set<string>;
  editorialLayoutMode?: EditorialLayoutMode;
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
  const articleMeta = extractKeywordsWithMeta(title, articleText);
  const articleKeywords = articleMeta.keywords;
  const { orientation, aspectRatio } = resolveMediaOrientationOptions(options);
  const usedExactKeys = options.usedExactKeys ?? new Set<string>();
  const usedNearKeys = options.usedNearKeys ?? new Set<string>();
  const usedAssetKeys = options.usedAssetKeys ?? new Set<string>();
  const preferredOrientation: VisualRankerContext["preferredOrientation"] =
    options.editorialLayoutMode === "broadcast-split"
      ? "landscape"
      : orientation === "portrait"
        ? "portrait"
        : "landscape";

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
    const sentenceMeta = extractKeywordsWithMeta(sentence);
    const sentenceKeywords = sentenceMeta.keywords;
    const usedGenericFallbackQuery =
      sentenceMeta.usedGenericFallbackQuery && articleMeta.usedGenericFallbackQuery;
    if (usedGenericFallbackQuery) {
      console.warn(
        `[MediaService] Requête générique de repli utilisée pour le segment ${i + 1} (« world news »).`
      );
    }

    const fallbackQuery = !sentenceMeta.usedGenericFallbackQuery
      ? `${sentenceKeywords[0]} ${!articleMeta.usedGenericFallbackQuery ? articleKeywords[0] || "" : ""}`.trim()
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

    const beatText = `${title} ${sentence}`.trim();
    const rankerContext: VisualRankerContext = {
      beatText,
      isMilitaryOrDefenseBeat: isMilitaryDefenseBeat(beatText),
      expectedEntities: entityNames,
      preferredOrientation,
      usedAssetKeys,
    };

    const rankedCandidates = rankVisualCandidatesDeterministic(mediaList, rankerContext);
    if (rankedCandidates.length === 0) {
      results.push(null);
      continue;
    }

    const rankedByUrl = new Map<string, RankedVisualCandidate<MediaResult>>();
    for (const rc of rankedCandidates) {
      if (rc.item.url) {
        rankedByUrl.set(rc.item.url.trim().toLowerCase(), rc);
      }
    }

    const nonDuplicateRanked = rankedCandidates.filter((rc) => !rc.isDuplicate);
    const unpenalizedNonDup = nonDuplicateRanked.filter((rc) => !rc.penalizedForSensitivity);
    const candidatePoolForSelection = (
      unpenalizedNonDup.length > 0
        ? unpenalizedNonDup
        : nonDuplicateRanked.length > 0
          ? nonDuplicateRanked
          : rankedCandidates
    ).map((rc) => rc.item);

    const { selected, warning } = selectBestCandidateWithDeduplication(candidatePoolForSelection, {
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

    const rankedMeta = rankedByUrl.get(selected.item.url.trim().toLowerCase());
    if (rankedMeta?.assetKey) {
      usedAssetKeys.add(rankedMeta.assetKey);
    } else if (chosenKeys.primaryKey) {
      usedAssetKeys.add(chosenKeys.primaryKey);
    }

    if (warning && options.deduplicationWarningsOut) {
      options.deduplicationWarningsOut.push(warning);
    }

    results.push({
      ...selected.item,
      fitScore: selected.evaluation.overallScore,
      mediaCategory: selected.evaluation.mediaCategory,
      mediaEvaluation: selected.evaluation,
      mediaRole: inferDocumentaryMediaRole(selected.item, options.facts, sentence),
      ...(rankedMeta
        ? {
            rankerTier: rankedMeta.tier,
            rankerScore: rankedMeta.score,
            penalizedForSensitivity: rankedMeta.penalizedForSensitivity,
            sensitivePenalty: rankedMeta.sensitivePenalty,
          }
        : {}),
      ...(usedGenericFallbackQuery ? { usedGenericFallbackQuery: true } : {}),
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

