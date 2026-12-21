import type {
  ApprovalProductionContext,
  Config,
  EditorialStatus,
  MediaAssetType,
  SegmentType,
  Tab,
} from "../types/index.ts";
import { normalizeNewsCategory } from "../types/index.ts";

export interface TabApprovalValidationResult {
  valid: boolean;
  reason?:
    | "not_approved"
    | "missing_snapshot"
    | "script_changed"
    | "metadata_changed"
    | "production_changed";
}

export interface InvalidatedStoryInfo {
  storyId: string;
  index: number;
  title: string;
  reason: "script_changed" | "metadata_changed" | "missing_snapshot" | "production_changed";
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/**
 * Pure TypeScript synchronous SHA-256 implementation (FIPS 180-4) returning 64 lowercase hex chars.
 * Produces identical output in browser and Node.js without external dependencies.
 */
export function sha256Hex(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(utf8);
  padded[utf8.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  const hash = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = hash[0];
    let b = hash[1];
    let c = hash[2];
    let d = hash[3];
    let e = hash[4];
    let f = hash[5];
    let g = hash[6];
    let h = hash[7];

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }

  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += hash[i].toString(16).padStart(8, "0");
  }
  return hex;
}

function normalizeCanonicalValue(value: unknown): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      const normalized = normalizeCanonicalValue(item);
      return normalized === undefined ? null : normalized;
    });
  }
  if (typeof value === "object") {
    if (value instanceof Date) {
      return value.toISOString();
    }
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, val]) => val !== undefined && typeof val !== "function" && typeof val !== "symbol")
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = {};
    for (const [key, val] of entries) {
      const normalized = normalizeCanonicalValue(val);
      if (normalized !== undefined) {
        sorted[key] = normalized;
      }
    }
    return sorted;
  }
  return undefined;
}

/**
 * Deterministic canonical JSON serialization with sorted keys and normalized numbers.
 */
export function canonicalJsonStringify(value: unknown): string {
  const normalized = normalizeCanonicalValue(value);
  return JSON.stringify(normalized === undefined ? null : normalized);
}

/**
 * Resolve a stable, position-independent story identifier for a Tab.
 */
export function getTabStoryId(tab: Tab | undefined | null, fallbackIndex = 0): string {
  if (!tab) return `tab-${fallbackIndex}`;
  const legacyMeta = tab.manuscript?.meta as { uniqueId?: string; uniquId?: string } | undefined;
  const legacyTab = tab as { uniqueId?: string; uniquId?: string };
  return (
    tab.storyId ||
    legacyMeta?.uniqueId ||
    legacyMeta?.uniquId ||
    legacyTab?.uniqueId ||
    legacyTab?.uniquId ||
    tab.projectId ||
    tab.articleUrl ||
    `tab-${fallbackIndex}`
  );
}

/**
 * Ensure every tab in an array has a distinct stable storyId without altering
 * already-unique identifiers (preserving backward compatibility).
 */
export function ensureUniqueTabStoryIds(tabs: Tab[]): Tab[] {
  const seen = new Set<string>();
  return tabs.map((tab, idx) => {
    let candidate = getTabStoryId(tab, idx);
    if (seen.has(candidate)) {
      candidate = `${candidate}-${idx}`;
      let suffix = 1;
      while (seen.has(candidate)) {
        candidate = `${getTabStoryId(tab, idx)}-${idx}-${suffix++}`;
      }
      return {
        ...tab,
        storyId: candidate,
      };
    }
    seen.add(candidate);
    if (tab.storyId === candidate) {
      return tab;
    }
    return {
      ...tab,
      storyId: candidate,
    };
  });
}

function roundTiming(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Frozen legacy speaking-rate divisor for fallback segment duration inside canonical
 * approval fingerprints. Intentionally differs from `WORDS_PER_SECOND` (2.4 in
 * `src/lib/constants.ts:38`) to avoid invalidating existing approval fingerprints.
 */
export const FINGERPRINT_LEGACY_WPS = 2.5;

function computeSegmentEffectiveDuration(seg: SegmentType): number {
  const audioDuration =
    typeof seg.audioDuration === "number" && Number.isFinite(seg.audioDuration) && seg.audioDuration > 0
      ? roundTiming(seg.audioDuration)
      : undefined;
  if (audioDuration !== undefined) {
    return Math.max(0.1, audioDuration);
  }
  const span =
    typeof seg.start === "number" &&
    typeof seg.end === "number" &&
    Number.isFinite(seg.end - seg.start) &&
    seg.end - seg.start > 0
      ? roundTiming(seg.end - seg.start)
      : undefined;
  if (span !== undefined) {
    return Math.max(0.1, span);
  }
  const text = (seg.text || seg.texts?.[0]?.text || seg.texts?.[0]?.displayText || "").trim();
  const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
  return Math.max(2.0, roundTiming(words / FINGERPRINT_LEGACY_WPS));
}

function isMediaAiAsset(media: MediaAssetType | undefined | null): boolean {
  if (!media || media.type === "map") return false;
  if ("provider" in media && media.provider === "generated") return true;
  if ("provenance" in media && media.provenance === "AI_RECONSTRUCTION") return true;
  if ("generatedByAi" in media && media.generatedByAi === true) return true;
  const norm = (media.license || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return norm.includes("ai reconstruction") || norm.includes("reconstitution");
}

function canonicalizeMediaAssetForApproval(media: MediaAssetType | undefined | null) {
  if (!media) return null;
  if (media.type === "map") {
    return {
      type: "map",
      location: {
        lat: media.location.lat,
        lon: media.location.lon,
      },
      byline: (media.byline || "").trim(),
      author: (media.author || "").trim(),
      source: (media.source || "").trim(),
      license: (media.license || "").trim(),
      licenseUrl: (media.licenseUrl || "").trim(),
      licenseValidated: Boolean(media.licenseValidated),
      blurRegions: (media.blurRegions || []).map((r) => ({
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
      })),
    };
  }

  const base = {
    type: media.type,
    url: (media.url || "").trim(),
    provider: media.provider || null,
    mediaId: media.mediaId || null,
    sourceUrl: (media.sourceUrl || "").trim(),
    localPath: (media.localPath || "").trim(),
    source: (media.source || "").trim(),
    author: (media.author || "").trim(),
    byline: (media.byline || "").trim(),
    description: (media.description || "").trim(),
    license: (media.license || "").trim(),
    licenseUrl: (media.licenseUrl || "").trim(),
    licenseValidated: Boolean(media.licenseValidated),
    editorialUseAllowed:
      typeof media.editorialUseAllowed === "boolean" ? media.editorialUseAllowed : null,
    rightsAudit: media.rightsAudit
      ? {
          mediaId: media.rightsAudit.mediaId,
          mediaUrl: media.rightsAudit.mediaUrl || null,
          license: media.rightsAudit.license,
          hash: media.rightsAudit.hash,
        }
      : null,
    isAi: isMediaAiAsset(media),
    generatedByAi: media.generatedByAi ?? null,
    provenance: media.provenance || null,
    visualStatus: media.visualStatus || null,
    aiReviewedAt: media.aiReviewedAt || null,
    aiReviewedBy: media.aiReviewedBy || null,
    aiGeneratorProvider: media.aiGeneratorProvider || null,
    promptSummary: media.promptSummary || null,
    provenanceSidecarUrl: media.provenanceSidecarUrl || null,
    imageSha256: media.imageSha256 || null,
    sidecarImageSha256: media.sidecarImageSha256 || null,
    aiTypeLabel: media.aiTypeLabel || null,
    blurRegions: (media.blurRegions || []).map((r) => ({
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
    })),
  };

  if (media.type === "image") {
    return {
      ...base,
      imageAsset: media.imageAsset
        ? {
            id: media.imageAsset.id,
            url: media.imageAsset.url || null,
            width: media.imageAsset.width ?? media.imageAsset.size?.width ?? null,
            height: media.imageAsset.height ?? media.imageAsset.size?.height ?? null,
          }
        : null,
      hotspot: media.hotspot
        ? {
            x: media.hotspot.x,
            y: media.hotspot.y,
            width: media.hotspot.width,
            height: media.hotspot.height,
            x_norm: media.hotspot.x_norm ?? null,
            y_norm: media.hotspot.y_norm ?? null,
            width_norm: media.hotspot.width_norm ?? null,
            height_norm: media.hotspot.height_norm ?? null,
          }
        : null,
    };
  }

  return {
    ...base,
    startFrom: media.startFrom ?? null,
    endAt: media.endAt ?? null,
    videoAsset: media.videoAsset
      ? {
          id: media.videoAsset.id,
          title: media.videoAsset.title,
          duration: media.videoAsset.duration,
          streamUrls: media.videoAsset.streamUrls || null,
        }
      : null,
  };
}

function canonicalizeCustomAudio(customAudio: SegmentType["customAudio"] | Tab["customAudio"]) {
  if (!customAudio) return null;
  if (!customAudio.id && !customAudio.src && !customAudio.name) return null;
  return {
    id: customAudio.id || null,
    src: customAudio.src || null,
    name: customAudio.name || null,
    duration: typeof customAudio.duration === "number" ? roundTiming(customAudio.duration) : null,
    type: customAudio.type || null,
    volume: typeof customAudio.volume === "number" ? customAudio.volume : null,
    mimeType: customAudio.mimeType || null,
  };
}

/**
 * Extract production-relevant global render/voice/captions settings from Config.
 */
export function extractApprovalProductionContext(
  config: Partial<Config> | undefined | null
): ApprovalProductionContext | undefined {
  if (!config) return undefined;
  const player = config.player;
  const peopleDefault = config.people?.default;
  const audio = config.audio;

  const ctx: ApprovalProductionContext = {
    ...(peopleDefault || audio?.tts
      ? {
          voiceSettings: {
            defaultVoice: peopleDefault?.voice || undefined,
            stability: peopleDefault?.stability,
            similarityBoost: peopleDefault?.similarity_boost,
            style: peopleDefault?.style,
            useSpeakerBoost: peopleDefault?.use_speaker_boost,
            ttsEngine: audio?.tts,
          },
        }
      : {}),
    ...(player?.stylePreset ? { stylePreset: player.stylePreset } : {}),
    ...(player?.colors?.text || player?.fonts
      ? {
          captionsSettings: {
            textColors: player?.colors?.text
              ? { text: player.colors.text.text, background: player.colors.text.background }
              : undefined,
            fonts: player?.fonts,
            showCaptions: true,
          },
        }
      : {}),
    renderSettings: {
      logo: player?.logo,
      channelLogoUrl: player?.channelLogoUrl,
      logoStyle: player?.logoStyle,
      showLogo: config.exportDefaults?.logo,
      backgroundMusic: player?.backgroundMusic,
      backgroundMusicVolume: player?.backgroundMusicVolume,
      intro: player?.intro
        ? {
            portrait: player.intro.portrait,
            landscape: player.intro.landscape,
            duration: player.intro.duration,
            offset: player.intro.offset,
          }
        : undefined,
      outro: player?.outro
        ? {
            portrait: player.outro.portrait,
            landscape: player.outro.landscape,
            duration: player.outro.duration,
            offset: player.outro.offset,
          }
        : undefined,
      wipe: player?.wipe
        ? {
            portrait: player.wipe.portrait,
            landscape: player.wipe.landscape,
            duration: player.wipe.duration,
            offset: player.wipe.offset,
          }
        : undefined,
      reporterVideos: player?.reporterVideos,
      audioMix: audio
        ? {
            syncSilence: audio.sync_silence,
            segmentPause: audio.segment_pause,
            segmentPauseSilence: audio.segment_pause_silence,
            maxVolume: audio.background?.max_volume,
            minVolume: audio.background?.min_volume,
          }
        : undefined,
    },
  };

  return ctx;
}

/**
 * Canonical fingerprint of a single story's script content.
 * Intentionally excludes array position (`tabIndex`) and `storyOrder`
 * so reordering stories in an edition never invalidates unchanged stories.
 */
export function computeTabScriptFingerprint(tab: Tab): string {
  const segments = tab?.manuscript?.segments || [];
  return canonicalJsonStringify({
    title: (tab?.manuscript?.meta?.title || "").trim(),
    segments: segments.map((seg, segIndex) => ({
      id: String(seg.id ?? segIndex),
      text: seg.text || "",
      texts: (seg.texts || []).map((t) => ({
        text: t.text || "",
        displayText: t.displayText || "",
      })),
    })),
  });
}

/**
 * Canonical fingerprint of relevant source & editorial metadata for a single story.
 * Intentionally excludes `storyOrder`, array index, and internal review/revision notes.
 */
export function computeTabMetadataFingerprint(tab: Tab): string {
  const rawSources = tab?.sources || tab?.manuscript?.meta?.sources || [];
  const orig = tab?.originalArticle;

  return canonicalJsonStringify({
    articleUrl: tab?.manuscript?.meta?.articleUrl || tab?.articleUrl || "",
    byline: tab?.manuscript?.meta?.byline || "",
    pubdate: tab?.manuscript?.meta?.pubdate || "",
    isSensitive: Boolean(tab?.isSensitive ?? tab?.manuscript?.meta?.isSensitive),
    category: tab?.category ? normalizeNewsCategory(tab.category) : "",
    eventDate: tab?.eventDate || orig?.eventDate || "",
    sources: rawSources.map((s) => ({
      name: s.name || "",
      url: s.url || "",
    })),
    originalArticle: orig
      ? {
          title: orig.title || "",
          publisher: orig.publisher || "",
          author: orig.author || "",
          pubdate: orig.pubdate || "",
          eventDate: orig.eventDate || "",
          url: orig.url || "",
          content: orig.content || "",
          category: orig.category ? normalizeNewsCategory(orig.category) : "",
        }
      : null,
  });
}

/**
 * Build the complete deterministic production payload for a Tab.
 * Includes every production-relevant field (script, order, durations, effectiveDuration,
 * editorial beats, scenes + editable data, active media + crop/hotspot/trim/blur,
 * custom audio, voice, style preset, captions, intro/outro/logo/music, media rights,
 * and AI visual review status) while intentionally excluding internal notes, revision history,
 * raw source extraction scores, and edition `storyOrder`.
 */
export function buildTabApprovalCanonicalPayload(
  tab: Tab,
  productionContext?: ApprovalProductionContext | Config | null
) {
  const resolvedContext: ApprovalProductionContext | undefined =
    productionContext && "people" in productionContext
      ? extractApprovalProductionContext(productionContext)
      : (productionContext as ApprovalProductionContext | undefined) ?? undefined;

  const segments = tab?.manuscript?.segments || [];

  const canonicalAppliedFormat =
    tab?.appliedStoryFormat || tab?.manuscript?.meta?.appliedStoryFormat;

  return {
    v: 3,
    title: (tab?.manuscript?.meta?.title || "").trim(),
    voice: (tab?.voice || tab?.manuscript?.meta?.voice || "").trim(),
    editorialFormat: tab?.manuscript?.meta?.editorialFormat || null,
    ...(canonicalAppliedFormat ? { appliedStoryFormat: canonicalAppliedFormat } : {}),
    durationOption: tab?.durationOption || tab?.manuscript?.meta?.durationOption || null,
    editorialBeats: tab?.editorialBeats
      ? {
          quoi: tab.editorialBeats.quoi || "",
          pourquoi: tab.editorialBeats.pourquoi || "",
          pourLaFrance: tab.editorialBeats.pourLaFrance || "",
        }
      : null,
    tabCustomAudio: canonicalizeCustomAudio(
      tab?.customAudio || tab?.manuscript?.meta?.customAudio
    ),
    metaAudioSrc: tab?.manuscript?.meta?.audio?.src || null,
    sourceMetadataDigest: computeTabMetadataFingerprint(tab),
    productionContext: resolvedContext || null,
    segments: segments.map((seg, segIndex) => {
      const activeCandidate = seg.mainMedia || seg.images?.[0] || null;
      return {
        orderIndex: segIndex,
        id: String(seg.id ?? segIndex),
        text: seg.text || "",
        texts: (seg.texts || []).map((t) => ({
          line_id: t.line_id,
          type: t.type,
          text: t.text || "",
          displayText: t.displayText || "",
          who: t.who || "",
          start: typeof t.start === "number" ? roundTiming(t.start) : null,
          end: typeof t.end === "number" ? roundTiming(t.end) : null,
        })),
        start: typeof seg.start === "number" ? roundTiming(seg.start) : null,
        end: typeof seg.end === "number" ? roundTiming(seg.end) : null,
        audioDuration:
          typeof seg.audioDuration === "number" ? roundTiming(seg.audioDuration) : null,
        effectiveDuration: computeSegmentEffectiveDuration(seg),
        editorialBeats: seg.editorialBeats
          ? {
              quoi: seg.editorialBeats.quoi || "",
              pourquoi: seg.editorialBeats.pourquoi || "",
              pourLaFrance: seg.editorialBeats.pourLaFrance || "",
            }
          : null,
        style: seg.style || null,
        mood: seg.mood || null,
        cameraMovement: seg.cameraMovement || null,
        graphicMode: seg.graphicMode || null,
        scene: seg.scene || null,
        category: seg.category || null,
        storyNumber: seg.storyNumber ?? null,
        sourceDate: seg.sourceDate || null,
        slotType: seg.slotType || null,
        slotLabel: seg.slotLabel || null,
        segmentLicenseValidated: Boolean(seg.licenseValidated),
        segmentRightsAuditHash: seg.rightsAudit?.hash || null,
        segmentBlurRegions: (seg.blurRegions || []).map((r) => ({
          x: r.x,
          y: r.y,
          w: r.w,
          h: r.h,
        })),
        renderSpec: seg.renderSpec || null,
        customAudio: canonicalizeCustomAudio(seg.customAudio),
        activeMedia: canonicalizeMediaAssetForApproval(activeCandidate),
      };
    }),
    ...(tab?.youtubeDossier
      ? {
          youtubeDossier: {
            videoId: tab.youtubeDossier.videoId,
            channelTitle: tab.youtubeDossier.channelTitle,
            watchUrl: tab.youtubeDossier.watchUrl,
            publishedAt: tab.youtubeDossier.publishedAt || null,
            fullText: tab.youtubeDossier.fullText,
            reviewed: Boolean(tab.youtubeDossier.reviewed),
            claims: (tab.youtubeDossier.claims || []).map((c) => ({
              id: c.id,
              claimText: c.claimText,
              resolution: {
                status: c.resolution.status,
                materialToCentralClaim: Boolean(c.resolution.materialToCentralClaim),
                contradictsVerifiedSource: Boolean(c.resolution.contradictsVerifiedSource),
                reason: c.resolution.reason || null,
                sourceRef: c.resolution.sourceRef || null,
              },
            })),
            claimsRequiringVerification: tab.youtubeDossier.claimsRequiringVerification || [],
            directQuotes: tab.youtubeDossier.directQuotes || [],
            opinions: tab.youtubeDossier.opinions || [],
          },
        }
      : {}),
    ...(tab?.externalSources && tab.externalSources.length > 0
      ? { externalSources: tab.externalSources }
      : {}),
    ...(tab?.researchState ? { researchState: tab.researchState } : {}),
    ...(tab?.scriptProvenance ? { scriptProvenance: tab.scriptProvenance } : {}),
  };
}

/**
 * Combined canonical SHA-256 fingerprint stored on a Tab and its approval record
 * at the moment of human editorial sign-off.
 */
export function computeTabApprovalFingerprint(
  tab: Tab,
  productionContext?: ApprovalProductionContext | Config | null
): string {
  const payload = buildTabApprovalCanonicalPayload(tab, productionContext);
  return sha256Hex(canonicalJsonStringify(payload));
}

/**
 * Validate whether a single Tab's editorial approval is still intact against its
 * stored complete production fingerprint.
 */
export function isTabApprovalValid(
  tab: Tab | undefined | null,
  productionContext?: ApprovalProductionContext | Config | null
): TabApprovalValidationResult {
  if (!tab || tab.editorialStatus !== "approved") {
    return { valid: false, reason: "not_approved" };
  }

  const storedFingerprint =
    tab.approval?.approvalFingerprint || tab.approvedFingerprint;

  if (storedFingerprint) {
    // Legacy v2 structured JSON fingerprints are rejected/re-verified if schema migrated
    if (storedFingerprint.startsWith("{")) {
      try {
        const parsed = JSON.parse(storedFingerprint) as {
          v?: number;
          script?: string;
          meta?: string;
        };
        if (parsed && parsed.v === 2 && typeof parsed.script === "string" && typeof parsed.meta === "string") {
          return { valid: false, reason: "production_changed" };
        }
      } catch {
        return { valid: false, reason: "production_changed" };
      }
    }

    const effectiveContext =
      productionContext !== undefined
        ? productionContext
        : tab.approval?.productionContext;

    const currentFingerprint = computeTabApprovalFingerprint(tab, effectiveContext);
    if (currentFingerprint === storedFingerprint) {
      return { valid: true };
    }

    const snapshot = tab.approvedScriptSnapshot;
    if (snapshot && snapshot.length > 0) {
      const currentTexts = (tab.manuscript?.segments || []).map((s) => s.text || "");
      if (
        currentTexts.length !== snapshot.length ||
        currentTexts.some((txt, idx) => txt !== snapshot[idx])
      ) {
        return { valid: false, reason: "script_changed" };
      }
    }

    return { valid: false, reason: "production_changed" };
  }

  return { valid: false, reason: "missing_snapshot" };
}

export function revalidateApprovedTabs(
  tabs: Tab[],
  productionContext?: ApprovalProductionContext | Config | null
): {
  tabs: Tab[];
  invalidatedStories: InvalidatedStoryInfo[];
} {
  const invalidatedStories: InvalidatedStoryInfo[] = [];
  let changed = false;

  const nextTabs = tabs.map((tab, idx) => {
    if (tab.editorialStatus !== "approved") {
      return tab;
    }

    const check = isTabApprovalValid(tab, productionContext);
    if (check.valid || !check.reason || check.reason === "not_approved") {
      return tab;
    }

    changed = true;
    const storyId = getTabStoryId(tab, idx);
    const title = tab.manuscript?.meta?.title?.trim() || `Sujet #${idx + 1}`;
    invalidatedStories.push({
      storyId,
      index: idx,
      title,
      reason: check.reason,
    });

    const note =
      check.reason === "missing_snapshot"
        ? "Modification après validation : l’approbation a été révoquée (empreinte manquante)."
        : "Modification après validation : l’approbation a été révoquée.";

    return {
      ...tab,
      storyId,
      editorialStatus: "under_review" as EditorialStatus,
      approvedFingerprint: undefined,
      approvedAt: undefined,
      approval: undefined,
      revisions: [
        ...(tab.revisions || []),
        {
          timestamp: new Date().toISOString(),
          status: "under_review" as EditorialStatus,
          note,
          snapshotTexts: (tab.manuscript?.segments || []).map((s) => s.text || ""),
        },
      ],
    };
  });

  return {
    tabs: changed ? nextTabs : tabs,
    invalidatedStories,
  };
}

/**
 * Create a snapshot of script segment texts (used for single-tab or edition snapshots).
 */
export function createScriptSnapshot(tabs: Tab[]): string[] {
  const snapshot: string[] = [];

  (tabs || []).forEach((tab) => {
    const segments = tab?.manuscript?.segments || [];
    segments.forEach((seg) => {
      snapshot.push(seg.text || "");
    });
  });

  return snapshot;
}

/**
 * Legacy helper kept for compatibility — matches `createScriptSnapshot(tabs).join("|||")`.
 */
export function generateScriptFingerprint(tabs: Tab[]): string {
  if (!tabs || tabs.length === 0) {
    return "empty";
  }
  return createScriptSnapshot(tabs).join("|||");
}

/**
 * Compare current script segment texts with a stored snapshot.
 */
export function isScriptUnchanged(tabs: Tab[], approvedSnapshot: string[]): boolean {
  if (!approvedSnapshot || approvedSnapshot.length === 0) {
    return false;
  }

  const currentTexts = createScriptSnapshot(tabs);
  if (currentTexts.length !== approvedSnapshot.length) {
    return false;
  }
  return currentTexts.every((text, idx) => text === approvedSnapshot[idx]);
}

/**
 * Synchronous deterministic 64-bit FNV-1a dual-lane hash encoded as 16-char hex.
 * Kept for internal callers; media rights and approval fingerprints use SHA-256.
 */
export function computeDeterministicHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

/**
 * Resolve a stable per-asset identifier for binding media rights certification.
 */
export function getMediaAssetId(media: MediaAssetType | undefined | null): string {
  if (!media) return "";
  if (media.type === "image") {
    return media.imageAsset?.id || media.url || "";
  }
  if (media.type === "video") {
    return media.videoAsset?.id || media.url || "";
  }
  if (media.type === "map") {
    return `map:${media.location.lat.toFixed(4)},${media.location.lon.toFixed(4)}`;
  }
  return "";
}

/**
 * Compute a deterministic synchronous audit hash strictly bound to the active media asset's identity and license fields.
 */
export function computeMediaRightsHash(media: MediaAssetType | undefined | null): string {
  if (!media) return "";
  const url = "url" in media && typeof media.url === "string" ? media.url.trim() : "";
  const payload = canonicalJsonStringify({
    id: getMediaAssetId(media),
    type: media.type,
    url,
    source: (media.source || "").trim(),
    license: (media.license || "").trim(),
    licenseUrl: (media.licenseUrl || "").trim(),
    author: (media.author || "").trim(),
    byline: (media.byline || "").trim(),
  });
  return sha256Hex(payload);
}
