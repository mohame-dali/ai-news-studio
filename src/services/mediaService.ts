/**
 * AI News Studio — Unified Media Acquisition Service
 * Supports Pixabay, Unsplash, Europeana, Openverse, and Wikimedia Commons
 * via backend proxy routes with 24h IndexedDB search caching.
 */

import {
  getCachedMediaSearch,
  setCachedMediaSearch,
} from "@/lib/indexedDbStorage";
import { rankAndFilterMediaCandidates } from "@/lib/mediaFit";
import type {
  AiVisualStatus,
  AspectRatioPreset,
  MediaAsset,
  MediaOrientation,
  MediaProviderId,
} from "@/types";

export type { MediaAsset, MediaProviderId };

export interface MediaProviderStatus {
  openverse: boolean;
  wikimedia: boolean;
  pixabay: boolean;
  unsplash: boolean;
  europeana: boolean;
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
  duration?: number;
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
}

const PROVIDER_DISPLAY_NAMES: Record<MediaProviderId, string> = {
  pixabay: "Pixabay",
  unsplash: "Unsplash",
  europeana: "Europeana",
  openverse: "Openverse",
  wikimedia: "Wikimedia Commons",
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

  return {
    provider,
    mediaId,
    url: item.url,
    ...(item.localPath ? { localPath: item.localPath } : {}),
    license,
    attribution,
    sourceUrl,
    mediaType,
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
    thumbnail: item.thumbnail || item.url,
    duration: item.duration,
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
    ...(item.provenanceSidecarUrl ? { provenanceSidecarUrl: item.provenanceSidecarUrl } : {}),
    ...(item.imageSha256 ? { imageSha256: item.imageSha256 } : {}),
    ...(item.sidecarImageSha256 ? { sidecarImageSha256: item.sidecarImageSha256 } : {}),
    ...(item.aiTypeLabel ? { aiTypeLabel: item.aiTypeLabel } : {}),
    ...(item.promptSummary ? { promptSummary: item.promptSummary } : {}),
    ...(item.aiGeneratorProvider ? { aiGeneratorProvider: item.aiGeneratorProvider } : {}),
    ...(typeof item.seed === "number" ? { seed: item.seed } : {}),
    ...(typeof item.fitScore === "number" ? { fitScore: item.fitScore } : {}),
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
  const cacheKeyQuery = `${cleanQuery}::${limit}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("unsplash", cacheKeyQuery);
    if (cached && cached.length > 0) {
      return cached;
    }

    const endpoint = `/api/media/unsplash?query=${encodeURIComponent(cleanQuery)}&limit=${limit}`;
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

export async function searchUnifiedMedia(
  query: string,
  options: {
    providers?: MediaProviderId[];
    type?: "image" | "video" | "all";
    limit?: number;
  } = {}
): Promise<{
  items: MediaResult[];
  providers?: MediaProviderStatus;
  providerStatus?: Record<string, { configured: boolean; ok: boolean; count: number; error?: string }>;
}> {
  if (!query || !query.trim()) {
    return { items: [] };
  }
  const cleanQuery = query.trim();
  const providers =
    options.providers && options.providers.length > 0
      ? options.providers
      : (["pixabay", "unsplash", "europeana", "openverse", "wikimedia"] as MediaProviderId[]);
  const type = options.type || "all";
  const limit = options.limit || 6;
  const cacheKey = `${providers.slice().sort().join(",")}::${type}::${limit}::${cleanQuery}`;

  try {
    const cached = await getCachedMediaSearch<MediaResult>("unified", cacheKey);
    if (cached && cached.length > 0) {
      const status = await getMediaProvidersStatus();
      return { items: cached, providers: status };
    }

    const endpoint = `/api/media/search?query=${encodeURIComponent(cleanQuery)}&providers=${encodeURIComponent(providers.join(","))}&type=${type}&limit=${limit}`;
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

/**
 * Fetches the best matching Openverse image for an article based on its title and text.
 */
export async function fetchMediaForArticle(
  title: string,
  text: string = "",
  options: {
    orientation?: MediaOrientation;
    aspectRatio?: AspectRatioPreset;
  } = {}
): Promise<MediaResult | null> {
  const keywords = extractKeywords(title, text);
  const primaryQuery = keywords.join(" ");

  let results = await fetchMediaFromOpenverse(primaryQuery);

  if (results.length === 0 && keywords.length > 1) {
    results = await fetchMediaFromOpenverse(keywords[0]);
  }

  const { orientation } = resolveMediaOrientationOptions(options);
  const ranked = rankAndFilterMediaCandidates(results, {
    queryTokens: keywords,
    articleTitle: title,
    segmentText: text.slice(0, 300),
    orientation,
  });
  if (ranked.length === 0) return null;
  return {
    ...ranked[0].item,
    fitScore: ranked[0].fit.score,
  };
}

/**
 * Fetches one Openverse image per script segment. Missing or low-fit results
 * stay null so the caller can render its semantic graphic scene instead of unrelated media.
 */
export async function fetchMediaCollectionForSegments(
  title: string,
  sentences: string[],
  articleText = "",
  options: {
    orientation?: MediaOrientation;
    aspectRatio?: AspectRatioPreset;
  } = {}
): Promise<(MediaResult | null)[]> {
  const results: (MediaResult | null)[] = [];
  const articleKeywords = extractKeywords(title, articleText);
  const { orientation } = resolveMediaOrientationOptions(options);

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    const sentenceKeywords = extractKeywords(sentence);
    const query = sentenceKeywords.length > 0
      ? `${sentenceKeywords[0]} ${articleKeywords[0] || ""}`.trim()
      : articleKeywords.join(" ");

    const mediaList = await fetchMediaFromOpenverse(query);
    const ranked = rankAndFilterMediaCandidates(mediaList, {
      queryTokens: [...sentenceKeywords, ...articleKeywords],
      segmentText: sentence,
      articleTitle: title,
      orientation,
    });
    if (ranked.length === 0) {
      results.push(null);
    } else {
      results.push({
        ...ranked[0].item,
        fitScore: ranked[0].fit.score,
      });
    }
  }

  return results;
}
