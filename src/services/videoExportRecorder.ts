/**
 * AI News Studio — Deterministic Export Frame-Sequence Renderer & Audio Mixer
 * Renders frames at exact timestamps via the shared `renderFrameAtTime` contract
 * (100% visual parity with VideofyPlayer preview), mixes/concatenates sample-accurate
 * PCM WAV audio, and packages an ANFS frame-sequence bundle for `/api/transcode` muxing.
 */

import { motionConfig } from "@/config/motionConfig";
import {
  type AudioBufferLike,
  type AudioBufferLookup,
  type EditionAudioCue,
  type ManuscriptAudioTimelineResult,
  getTabCustomAudioLookupKey,
  parsePronunciationText,
  syncManuscriptAudioTimeline,
} from "@/lib/manuscriptProcessor";
import { getRenderedMedia, isVectorOrDataScene } from "@/lib/renderedMedia";
import {
  buildEstimatedAudioAlignment,
  rescaleSegmentAudioAlignment,
  wordCuesToTimedWords,
} from "@/lib/wordHighlight";
import { createSceneGeometryCache } from "@/scenes/registry";
import {
  findActiveSlotIndex,
  getMediaAssetUrl,
  renderFrameAtTime,
} from "@/scenes/renderFrameAtTime";
import {
  buildTimelineSpecFromCues,
  DEFAULT_RENDER_FPS,
  type TimelineSpec,
} from "@/scenes/renderSpec";
import {
  cleanSpokenText,
  concatenateCueAudioBuffersToWavBlob,
  decodeAudioBase64,
  fetchEdgeTts,
  hasCustomAudioOverride,
  resolveCustomAudioToBlobAndBuffer,
  resolveEffectiveVoice,
  setCachedTtsAudioBuffer,
  TtsWord,
} from "@/services/ttsService";
import { PlayerConfig, ProcessedManuscript } from "@/types";
import type { ExportFrameBundleMetadata } from "@/lib/exportAuthorization";

export const ANFS_MAGIC = "ANFS";
export const ANFS_MIME_TYPE = "application/x-ainews-frame-sequence";

export interface ExportOptions {
  title: string;
  exportType: "Vertical" | "Horizontal" | string;
  logo: boolean;
  audio: boolean;
  voice: boolean;
  music: boolean;
  defaultVoice?: string;
}

export interface ExportProgress {
  percent: number;
  message: string;
}

export interface ScheduledExportCue {
  cue: EditionAudioCue;
  tabIndex: number;
  segmentIndex: number;
  segmentId: string;
  globalStart: number;
  globalEnd: number;
  duration: number;
  audioOffsetSec: number;
  audioBuffer: AudioBufferLike | null;
}

export interface ExportAudioSchedule {
  timeline: ManuscriptAudioTimelineResult;
  cues: EditionAudioCue[];
  scheduledCues: ScheduledExportCue[];
  totalMixedDuration: number;
}

function preloadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (!url.startsWith("data:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => {
      if (url.startsWith("data:")) {
        resolve(null);
        return;
      }
      const fallbackImg = new Image();
      fallbackImg.onload = () => resolve(fallbackImg);
      fallbackImg.onerror = () => resolve(null);
      fallbackImg.src = url;
    };
    img.src = url;
  });
}

function preloadVideo(url: string): Promise<HTMLVideoElement | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.loop = true;
    video.preload = "auto";
    video.src = url;

    let done = false;
    const finish = (ok: boolean) => {
      if (!done) {
        done = true;
        resolve(ok ? video : null);
      }
    };

    video.onloadeddata = () => finish(true);
    video.oncanplay = () => finish(true);
    video.onerror = () => {
      const fallback = document.createElement("video");
      fallback.muted = true;
      fallback.playsInline = true;
      fallback.loop = true;
      fallback.preload = "auto";
      fallback.src = url;
      fallback.onloadeddata = () => finish(true);
      fallback.onerror = () => finish(false);
      fallback.load();
    };

    video.load();

    setTimeout(() => {
      if (!done) {
        done = true;
        resolve(video.readyState >= 1 ? video : null);
      }
    }, 6000);
  });
}

async function seekVideoToTime(
  video: HTMLVideoElement,
  targetTime: number
): Promise<void> {
  if (!video.duration || !Number.isFinite(video.duration) || video.duration <= 0) {
    return;
  }
  const wrapped = ((targetTime % video.duration) + video.duration) % video.duration;
  if (Math.abs(video.currentTime - wrapped) <= 0.015) {
    return;
  }
  await new Promise<void>((resolve) => {
    let finished = false;
    const done = () => {
      if (!finished) {
        finished = true;
        video.removeEventListener("seeked", done);
        resolve();
      }
    };
    video.addEventListener("seeked", done, { once: true });
    video.currentTime = wrapped;
    setTimeout(done, 120);
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type = "image/jpeg",
  quality = 0.92
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Impossible d'encoder l'image Canvas pour l'export."));
          return;
        }
        resolve(blob);
      },
      type,
      quality
    );
  });
}

/**
 * Encodes raw Float32 PCM channel buffers into a standard 16-bit RIFF/WAVE Blob.
 */
export function encodeFloatChannelsToWavBlob(
  channels: Float32Array[],
  sampleRate = 24000
): Blob {
  const numChannels = Math.max(1, channels.length);
  const totalSamples = channels[0]?.length || 0;
  const dataByteLength = totalSamples * numChannels * 2;
  const wavBuffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(wavBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataByteLength, true);

  let byteOffset = 44;
  for (let i = 0; i < totalSamples; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i] || 0));
      const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(byteOffset, Math.round(int16), true);
      byteOffset += 2;
    }
  }

  return new Blob([wavBuffer], { type: "audio/wav" });
}

export function encodeSilentWavBlob(
  durationSec: number,
  sampleRate = 24000
): Blob {
  const totalSamples = Math.max(1, Math.round(durationSec * sampleRate));
  return encodeFloatChannelsToWavBlob([new Float32Array(totalSamples)], sampleRate);
}

/**
 * Packages an exact WAV audio track + ordered frame blobs into the streaming
 * ANFS binary container consumed by `POST /api/transcode`.
 */
export function encodeFrameSequenceBundle(params: {
  fps: number;
  width: number;
  height: number;
  expectedDuration: number;
  frameFormat: "jpeg" | "png" | "webp";
  audioWavBlob: Blob;
  frameBlobs: Blob[];
  authMetadata?: ExportFrameBundleMetadata;
}): Blob {
  const headerJson = JSON.stringify({
    fps: params.fps,
    width: Math.round(params.width),
    height: Math.round(params.height),
    frameCount: params.frameBlobs.length,
    expectedDuration: params.expectedDuration,
    frameFormat: params.frameFormat,
    audioByteLength: params.audioWavBlob.size,
    ...(params.authMetadata ? params.authMetadata : {}),
  });

  const encoder = new TextEncoder();
  const headerBytes = encoder.encode(headerJson);

  const magicAndLen = new ArrayBuffer(8);
  const magicView = new Uint8Array(magicAndLen);
  magicView[0] = ANFS_MAGIC.charCodeAt(0);
  magicView[1] = ANFS_MAGIC.charCodeAt(1);
  magicView[2] = ANFS_MAGIC.charCodeAt(2);
  magicView[3] = ANFS_MAGIC.charCodeAt(3);
  new DataView(magicAndLen).setUint32(4, headerBytes.length, true);

  const parts: BlobPart[] = [magicAndLen, headerBytes, params.audioWavBlob];

  for (const frameBlob of params.frameBlobs) {
    const frameLenBuf = new ArrayBuffer(4);
    new DataView(frameLenBuf).setUint32(0, frameBlob.size, true);
    parts.push(frameLenBuf, frameBlob);
  }

  return new Blob(parts, { type: ANFS_MIME_TYPE });
}

/**
 * Pure deterministic scheduler used by both export recording and unit tests
 * to guarantee 1:1 parity between AudioBuffer cue offsets,
 * visual segment boundaries, and the expected duration sent to /api/transcode.
 */
export function prepareExportAudioSchedule(
  manuscripts: ProcessedManuscript[],
  audioBuffersBySegmentId: AudioBufferLookup,
  audioContextStartTime = 0
): ExportAudioSchedule {
  const timeline = syncManuscriptAudioTimeline(manuscripts, audioBuffersBySegmentId);
  const scheduledCues: ScheduledExportCue[] = timeline.cues.map((cue) => ({
    cue,
    tabIndex: cue.tabIndex,
    segmentIndex: cue.segmentIndex,
    segmentId: cue.segmentId,
    globalStart: cue.start,
    globalEnd: cue.end,
    duration: cue.duration,
    audioOffsetSec: Number((audioContextStartTime + cue.start).toFixed(6)),
    audioBuffer: cue.audioBuffer,
  }));

  const totalMixedDuration =
    scheduledCues.length > 0
      ? scheduledCues[scheduledCues.length - 1].globalEnd
      : 10;

  return {
    timeline,
    cues: timeline.cues,
    scheduledCues,
    totalMixedDuration,
  };
}

/**
 * Deterministically renders the export WAV audio track faster-than-real-time:
 * - Voice-only: exact cue concatenation via P0-B `concatenateCueAudioBuffersToWavBlob`.
 * - Voice + Music (or Music-only): sample-accurate OfflineAudioContext render with EBU ducking.
 * - Muted/no audio: exact-duration silent WAV so FFmpeg always outputs verified H.264/AAC MP4.
 */
async function buildDeterministicExportAudioWav(params: {
  cues: EditionAudioCue[];
  totalDuration: number;
  includeAudio: boolean;
  includeVoice: boolean;
  includeMusic: boolean;
  backgroundMusicUrl?: string;
  backgroundMusicVolume?: number;
  ttsWordsMap: Map<string, TtsWord[]>;
}): Promise<Blob> {
  const {
    cues,
    totalDuration,
    includeAudio,
    includeVoice,
    includeMusic,
    backgroundMusicUrl,
    backgroundMusicVolume = 0.35,
    ttsWordsMap,
  } = params;

  if (!includeAudio || (!includeVoice && !includeMusic)) {
    return encodeSilentWavBlob(totalDuration);
  }

  const hasBufferedVoice =
    includeVoice && cues.some((cue) => cue.audioBuffer !== null);

  if (
    includeMusic &&
    backgroundMusicUrl &&
    typeof window !== "undefined" &&
    typeof OfflineAudioContext !== "undefined"
  ) {
    try {
      const sampleRate = 44100;
      const totalSamples = Math.max(1, Math.round(totalDuration * sampleRate));
      const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);

      const res = await fetch(backgroundMusicUrl);
      if (res.ok) {
        const musicBytes = await res.arrayBuffer();
        const musicBuffer = await offlineCtx.decodeAudioData(musicBytes);

        const musicSource = offlineCtx.createBufferSource();
        musicSource.buffer = musicBuffer;
        musicSource.loop = true;

        const gainNode = offlineCtx.createGain();
        const restoreVol = Math.max(
          backgroundMusicVolume * motionConfig.ducking.restoreLevel,
          0.0001
        );
        const duckVol = Math.max(
          backgroundMusicVolume * motionConfig.ducking.duckLevel,
          0.0001
        );
        gainNode.gain.setValueAtTime(restoreVol, 0);

        if (hasBufferedVoice) {
          const intervals = cues
            .flatMap((cue) => {
              if (!cue.audioBuffer) return [];
              const words = ttsWordsMap.get(`${cue.tabIndex}:${cue.segmentId}`) || [];
              const effectiveWords =
                words.length > 0
                  ? words
                  : [{ text: "", offsetSec: 0, durationSec: cue.audioBuffer.duration }];
              return effectiveWords
                .filter((w) => w.durationSec > 0)
                .map((w) => ({
                  start: cue.start + w.offsetSec,
                  end: cue.start + w.offsetSec + w.durationSec,
                }));
            })
            .sort((a, b) => a.start - b.start);

          const merged: typeof intervals = [];
          for (const interval of intervals) {
            const prev = merged[merged.length - 1];
            if (prev && interval.start <= prev.end + 0.25) {
              prev.end = Math.max(prev.end, interval.end);
            } else {
              merged.push({ ...interval });
            }
          }

          for (const interval of merged) {
            gainNode.gain.setValueAtTime(restoreVol, interval.start);
            gainNode.gain.exponentialRampToValueAtTime(
              duckVol,
              Math.min(
                interval.end,
                interval.start + motionConfig.ducking.rampDownSeconds
              )
            );
            gainNode.gain.setValueAtTime(duckVol, interval.end);
            gainNode.gain.exponentialRampToValueAtTime(
              restoreVol,
              interval.end + motionConfig.ducking.rampUpSeconds
            );
          }
        }

        musicSource.connect(gainNode);
        gainNode.connect(offlineCtx.destination);
        musicSource.start(0);

        if (hasBufferedVoice) {
          for (const cue of cues) {
            const buf = cue.audioBuffer;
            if (!buf || typeof buf.getChannelData !== "function") continue;
            const chCount = Math.max(1, buf.numberOfChannels || 1);
            const bufRate = buf.sampleRate || sampleRate;
            const bufLen = buf.length ?? Math.round(buf.duration * bufRate);
            const webBuf = offlineCtx.createBuffer(chCount, bufLen, bufRate);
            for (let ch = 0; ch < chCount; ch++) {
              webBuf.copyToChannel(new Float32Array(buf.getChannelData(ch)), ch);
            }
            const voiceSource = offlineCtx.createBufferSource();
            voiceSource.buffer = webBuf;
            voiceSource.connect(offlineCtx.destination);
            voiceSource.start(cue.start);
          }
        }

        const rendered = await offlineCtx.startRendering();
        const channelArrays: Float32Array[] = [];
        for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
          channelArrays.push(rendered.getChannelData(ch));
        }
        return encodeFloatChannelsToWavBlob(channelArrays, rendered.sampleRate);
      }
    } catch (err) {
      console.warn(
        "[VideoExport] Offline music mix failed, falling back to voice WAV:",
        err
      );
    }
  }

  if (hasBufferedVoice) {
    return concatenateCueAudioBuffersToWavBlob(cues).blob;
  }

  return encodeSilentWavBlob(totalDuration);
}

/**
 * Executes a deterministic frame-sequence render + WAV audio generation via the shared
 * `renderFrameAtTime` contract, ready for server-side `/api/transcode` MP4 muxing.
 */
export async function recordPlayerVideo(
  manuscripts: ProcessedManuscript[],
  playerConfig: PlayerConfig | undefined,
  options: ExportOptions,
  onProgress?: (progress: ExportProgress) => void
): Promise<{
  blob: Blob;
  url: string;
  filename: string;
  totalMixedDuration: number;
  syncedManuscripts: ProcessedManuscript[];
  cues: EditionAudioCue[];
  timelineSpec: TimelineSpec;
  frameCount: number;
  fps: number;
  width: number;
  height: number;
  audioWavBlob: Blob;
  frameBlobs: Blob[];
}> {
  const isVertical = options.exportType === "Vertical";
  const width = isVertical ? 1080 : 1920;
  const height = isVertical ? 1920 : 1080;
  const fps = DEFAULT_RENDER_FPS;

  onProgress?.({ percent: 5, message: "Préparation des visuels et médias..." });

  // 1. Preload image & video B-roll assets across manuscripts
  const preloadedImages = new Map<string, HTMLImageElement | null>();
  const preloadedVideos = new Map<string, HTMLVideoElement | null>();

  for (const m of manuscripts) {
    for (const seg of m.segments || []) {
      const media =
        getRenderedMedia(seg)[0] ??
        (!isVectorOrDataScene(seg) ? seg.mainMedia : undefined);
      const mediaUrl = getMediaAssetUrl(media);
      const isVideoMedia =
        media?.type === "video" ||
        Boolean(mediaUrl && (mediaUrl.includes(".mp4") || mediaUrl.includes(".webm")));

      if (mediaUrl) {
        if (isVideoMedia && !preloadedVideos.has(mediaUrl)) {
          const loadedVideo = await preloadVideo(mediaUrl);
          preloadedVideos.set(mediaUrl, loadedVideo);
        } else if (!isVideoMedia && !preloadedImages.has(mediaUrl)) {
          const loaded = await preloadImage(mediaUrl);
          preloadedImages.set(mediaUrl, loaded);
        }
      }
    }
  }

  // Preload top-right brand logo & top-left channel logo
  let preloadedLogo: HTMLImageElement | null = null;
  if (options.logo && playerConfig?.logo) {
    preloadedLogo = await preloadImage(playerConfig.logo);
  }
  const channelLogoUrl =
    playerConfig?.channelLogoUrl?.trim() ||
    motionConfig.editorialTheme.channelBranding.logoUrl;
  const preloadedChannelLogo =
    options.logo && channelLogoUrl ? await preloadImage(channelLogoUrl) : null;

  // 2. Decode custom voiceovers and per-segment Edge-TTS AudioBuffers BEFORE scheduling timeline
  const audioBuffersBySegmentId: Record<string, AudioBufferLike> = {};
  const ttsWordsMap = new Map<string, TtsWord[]>();

  if (options.audio && options.voice) {
    onProgress?.({
      percent: 12,
      message: "Préparation et mesure des voix off (Enregistrement / Edge-TTS)...",
    });

    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const decodeCtx = AudioContextClass ? new AudioContextClass() : null;
    if (!decodeCtx) {
      throw new Error("Impossible d'initialiser le décodeur audio Web Audio.");
    }

    try {
      for (let mIdx = 0; mIdx < manuscripts.length; mIdx++) {
        const m = manuscripts[mIdx];
        const tabVoice = resolveEffectiveVoice({
          manuscriptVoice: m?.meta?.voice,
          configVoice: options.defaultVoice,
        });
        const tabCustom = m?.meta?.customAudio;
        const hasTabOverride = hasCustomAudioOverride(tabCustom);

        if (hasTabOverride && tabCustom) {
          const resolvedTab = await resolveCustomAudioToBlobAndBuffer(tabCustom, decodeCtx);
          if (!resolvedTab?.buffer) {
            throw new Error(
              `Impossible de décoder la voix off enregistrée pour l'onglet #${mIdx + 1}.`
            );
          }
          audioBuffersBySegmentId[getTabCustomAudioLookupKey(mIdx)] = resolvedTab.buffer;
        }

        const segs = m?.segments || [];
        for (let sIdx = 0; sIdx < segs.length; sIdx++) {
          const seg = segs[sIdx];
          const segId = String(seg?.id ?? `tab-${mIdx}-seg-${sIdx}`);
          const scopedKey = `${mIdx}:${segId}`;

          if (hasCustomAudioOverride(seg?.customAudio)) {
            const resolvedSeg = await resolveCustomAudioToBlobAndBuffer(
              seg.customAudio,
              decodeCtx
            );
            if (!resolvedSeg?.buffer) {
              throw new Error(
                `Impossible de décoder l'enregistrement vocal de la séquence #${sIdx + 1}.`
              );
            }
            audioBuffersBySegmentId[scopedKey] = resolvedSeg.buffer;
            if (!(segId in audioBuffersBySegmentId)) {
              audioBuffersBySegmentId[segId] = resolvedSeg.buffer;
            }
            continue;
          }

          if (hasTabOverride) {
            continue;
          }

          const rawText = seg.text || (seg.texts && seg.texts[0]?.displayText) || "";
          const [, spokenText] = parsePronunciationText(rawText);
          const clean = cleanSpokenText(spokenText);

          if (clean) {
            const ttsData = await fetchEdgeTts(clean, tabVoice);
            let audioBuffer: AudioBuffer | null = null;
            if (ttsData.audioBase64) {
              audioBuffer = await decodeAudioBase64(decodeCtx, ttsData.audioBase64);
            }
            if (!audioBuffer) {
              throw new Error("La réponse TTS ne contient pas d'audio décodable.");
            }
            setCachedTtsAudioBuffer(clean, tabVoice, audioBuffer);
            audioBuffersBySegmentId[scopedKey] = audioBuffer;
            if (!(segId in audioBuffersBySegmentId)) {
              audioBuffersBySegmentId[segId] = audioBuffer;
            }
            const exportAlignment = ttsData.alignment?.words?.length
              ? rescaleSegmentAudioAlignment(ttsData.alignment, audioBuffer.duration)
              : ttsData.words?.length
              ? undefined
              : buildEstimatedAudioAlignment(clean, audioBuffer.duration);
            ttsWordsMap.set(
              scopedKey,
              exportAlignment
                ? wordCuesToTimedWords(exportAlignment.words)
                : ttsData.words || []
            );
          }
        }
      }
    } finally {
      await decodeCtx.close().catch(() => {});
    }
  }

  // 3. Build shared P0-B / P0-C timeline contract
  const audioSchedule = prepareExportAudioSchedule(
    manuscripts,
    audioBuffersBySegmentId,
    0
  );
  const timelineSpec = buildTimelineSpecFromCues(audioSchedule.cues);
  const totalDuration = audioSchedule.totalMixedDuration;

  onProgress?.({
    percent: 22,
    message: "Mixage déterministe de la piste audio WAV...",
  });

  const audioWavBlob = await buildDeterministicExportAudioWav({
    cues: audioSchedule.cues,
    totalDuration,
    includeAudio: options.audio,
    includeVoice: options.voice,
    includeMusic: options.music,
    backgroundMusicUrl: playerConfig?.backgroundMusic,
    backgroundMusicVolume: playerConfig?.backgroundMusicVolume,
    ttsWordsMap,
  });

  // 4. Deterministic Canvas 2D frame-by-frame rendering via shared `renderFrameAtTime`
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("Impossible d'initialiser le contexte de rendu Canvas 2D.");
  }

  const outgoingCanvas = document.createElement("canvas");
  outgoingCanvas.width = width;
  outgoingCanvas.height = height;
  const outgoingCtx = outgoingCanvas.getContext("2d", { alpha: false });

  const sceneCache = createSceneGeometryCache();
  const totalFrames = Math.max(1, Math.round(totalDuration * fps));
  const frameBlobs: Blob[] = [];
  let lastRenderedSegIdx = -1;

  for (let frameIndex = 0; frameIndex < totalFrames; frameIndex++) {
    const timeSec = frameIndex / fps;
    const activeCueIdx = findActiveSlotIndex(
      audioSchedule.cues.map((c) => ({ globalStart: c.start, globalEnd: c.end })),
      timeSec
    );

    if (activeCueIdx !== lastRenderedSegIdx) {
      if (lastRenderedSegIdx >= 0 && outgoingCtx) {
        outgoingCtx.drawImage(canvas, 0, 0, width, height);
      }
      lastRenderedSegIdx = activeCueIdx;
    }

    // Ensure any B-roll HTMLVideoElement seeks deterministically before capture
    if (activeCueIdx >= 0) {
      const activeCue = audioSchedule.cues[activeCueIdx];
      const seg = activeCue.segment;
      const media =
        getRenderedMedia(seg)[0] ??
        (!isVectorOrDataScene(seg) ? seg.mainMedia : undefined);
      const mediaUrl = getMediaAssetUrl(media);
      const isVideoMedia =
        media?.type === "video" ||
        Boolean(mediaUrl && (mediaUrl.includes(".mp4") || mediaUrl.includes(".webm")));
      const videoElem =
        isVideoMedia && mediaUrl ? preloadedVideos.get(mediaUrl) ?? null : null;
      if (videoElem) {
        await seekVideoToTime(videoElem, Math.max(0, timeSec - activeCue.start));
      }
    }

    renderFrameAtTime(ctx, {
      timeSec,
      manuscripts: audioSchedule.timeline.manuscripts,
      timelineSpec,
      width,
      height,
      fps,
      playerConfig,
      showLogo: options.logo,
      ttsWordsBySegment: ttsWordsMap,
      loadedImages: preloadedImages,
      loadedVideos: preloadedVideos,
      brandLogoImage: preloadedLogo,
      channelLogoImage: preloadedChannelLogo,
      sceneCache,
      outgoingCanvas,
      syncVideoElementTime: false,
    });

    const frameBlob = await canvasToBlob(canvas, "image/jpeg", 0.92);
    frameBlobs.push(frameBlob);

    if (frameIndex % 4 === 0 || frameIndex === totalFrames - 1) {
      const percent = Math.min(
        94,
        24 + Math.round(((frameIndex + 1) / totalFrames) * 70)
      );
      onProgress?.({
        percent,
        message: `Rendu image par image déterministe (${frameIndex + 1}/${totalFrames} @ ${fps} FPS)...`,
      });
      // Yield to UI event loop without wall-clock frame jitter
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  onProgress?.({
    percent: 95,
    message: "Empaquetage de la séquence d'images pour muxage FFmpeg...",
  });

  const bundleBlob = encodeFrameSequenceBundle({
    fps,
    width,
    height,
    expectedDuration: totalDuration,
    frameFormat: "jpeg",
    audioWavBlob,
    frameBlobs,
  });
  const url = URL.createObjectURL(bundleBlob);
  const filename = `${options.title || "video-actualite"}-${options.exportType.toLowerCase()}.mp4`;

  return {
    blob: bundleBlob,
    url,
    filename,
    totalMixedDuration: totalDuration,
    syncedManuscripts: audioSchedule.timeline.manuscripts,
    cues: audioSchedule.cues,
    timelineSpec,
    frameCount: frameBlobs.length,
    fps,
    width,
    height,
    audioWavBlob,
    frameBlobs,
  };
}
