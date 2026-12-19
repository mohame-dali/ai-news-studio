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
import {
  alignTimedWordsToDisplay,
  parsePronunciationText as parsePronunciationStructured,
} from "@/lib/captionTextProcessor";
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
import { resolveSubBeatState } from "@/scenes/subBeatTimeline";
import { waitAndSeekVideoForExport } from "@/scenes/videoFrameSampler";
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
export const MULTI_PASS_DURATION_THRESHOLD_SEC = 55;
export const MULTI_PASS_FRAME_THRESHOLD = 1650;
export const MAX_BATCH_SEGMENT_FRAMES = 1650;

export const DRAFT_WATERMARK_TEXT = "BROUILLON NON CERTIFIÉ";

export interface ExportOptions {
  title: string;
  exportType: "Vertical" | "Horizontal" | string;
  logo: boolean;
  audio: boolean;
  voice: boolean;
  music: boolean;
  defaultVoice?: string;
  isDraft?: boolean;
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

export interface EditionExportBatch {
  batchIndex: number;
  tabIndices: number[];
  startFrame: number;
  endFrame: number;
  frameCount: number;
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface EditionExportPlan {
  strategy: "single_pass" | "segmented_concat";
  totalDuration: number;
  totalFrames: number;
  fps: number;
  batches: EditionExportBatch[];
}

export interface ExportAudioMixMetadata {
  backgroundMusicAsset?: string;
  musicVolume?: number;
  musicStartOffsetSec?: number;
  transitionCueTimestampsSec?: number[];
}

export interface PreparedExportSession {
  width: number;
  height: number;
  fps: number;
  totalMixedDuration: number;
  totalFrames: number;
  audioSchedule: ExportAudioSchedule;
  syncedManuscripts: ProcessedManuscript[];
  cues: EditionAudioCue[];
  timelineSpec: TimelineSpec;
  fullAudioWavBlob: Blob;
  audioMixMetadata?: ExportAudioMixMetadata;
  plan: EditionExportPlan;
  playerConfig: PlayerConfig | undefined;
  options: ExportOptions;
  ttsWordsMap: Map<string, TtsWord[]>;
  preloadedImages: Map<string, HTMLImageElement | null>;
  preloadedVideos: Map<string, HTMLVideoElement | null>;
  preloadedLogo: HTMLImageElement | null;
  preloadedChannelLogo: HTMLImageElement | null;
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
 * Slices a RIFF/WAVE PCM Blob accurately over [startSec, endSec) without
 * decoding/re-encoding through WebAudio, keeping byte offsets block-aligned.
 */
export async function sliceWavBlobByTimeRange(
  wavBlob: Blob,
  startSec: number,
  endSec: number
): Promise<Blob> {
  const buf = await wavBlob.arrayBuffer();
  if (buf.byteLength < 44) {
    return encodeSilentWavBlob(Math.max(0.1, endSec - startSec));
  }

  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);

  const readTag = (offset: number) =>
    String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    );

  if (readTag(0) !== "RIFF" || readTag(8) !== "WAVE") {
    return encodeSilentWavBlob(Math.max(0.1, endSec - startSec));
  }

  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 24000;
  let byteRate = 48000;
  let blockAlign = 2;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataLength = 0;

  let cursor = 12;
  while (cursor + 8 <= buf.byteLength) {
    const chunkId = readTag(cursor);
    const chunkSize = view.getUint32(cursor + 4, true);
    const bodyStart = cursor + 8;
    if (chunkId === "fmt " && chunkSize >= 16 && bodyStart + 16 <= buf.byteLength) {
      audioFormat = view.getUint16(bodyStart, true);
      numChannels = view.getUint16(bodyStart + 2, true);
      sampleRate = view.getUint32(bodyStart + 4, true);
      byteRate = view.getUint32(bodyStart + 8, true);
      blockAlign = Math.max(1, view.getUint16(bodyStart + 12, true));
      bitsPerSample = view.getUint16(bodyStart + 14, true);
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataLength = Math.min(chunkSize, buf.byteLength - bodyStart);
      break;
    }
    cursor = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataLength <= 0 || byteRate <= 0) {
    return encodeSilentWavBlob(Math.max(0.1, endSec - startSec), sampleRate || 24000);
  }

  const clampedStart = Math.max(0, startSec);
  const clampedEnd = Math.max(clampedStart + 0.02, endSec);
  const rawByteStart = Math.floor((clampedStart * byteRate) / blockAlign) * blockAlign;
  const rawByteEnd = Math.ceil((clampedEnd * byteRate) / blockAlign) * blockAlign;

  const sliceStart = Math.min(dataLength, Math.max(0, rawByteStart));
  const sliceEnd = Math.min(dataLength, Math.max(sliceStart, rawByteEnd));
  const pcmSlice = bytes.subarray(dataOffset + sliceStart, dataOffset + sliceEnd);

  // Guarantee non-empty valid WAV body (> 44 bytes) even if slice hits exact end boundary
  const effectivePcm =
    pcmSlice.length > 0 ? pcmSlice : new Uint8Array(Math.max(blockAlign * 16, 64));

  const outBuf = new ArrayBuffer(44 + effectivePcm.length);
  const outView = new DataView(outBuf);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      outView.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  outView.setUint32(4, 36 + effectivePcm.length, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  outView.setUint32(16, 16, true);
  outView.setUint16(20, audioFormat, true);
  outView.setUint16(22, numChannels, true);
  outView.setUint32(24, sampleRate, true);
  outView.setUint32(28, byteRate, true);
  outView.setUint16(32, blockAlign, true);
  outView.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  outView.setUint32(40, effectivePcm.length, true);

  new Uint8Array(outBuf, 44).set(effectivePcm);
  return new Blob([outBuf], { type: "audio/wav" });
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
  audioMixMetadata?: ExportAudioMixMetadata;
  isDraft?: boolean;
}): Blob {
  const headerJson = JSON.stringify({
    fps: params.fps,
    width: Math.round(params.width),
    height: Math.round(params.height),
    frameCount: params.frameBlobs.length,
    expectedDuration: params.expectedDuration,
    frameFormat: params.frameFormat,
    audioByteLength: params.audioWavBlob.size,
    ...(params.isDraft ? { isDraft: true } : {}),
    ...(params.audioMixMetadata ? params.audioMixMetadata : {}),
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
 * Pure export partition planner:
 * - Single-story exports <= 55s stay on the fast single-pass `/api/transcode` path.
 * - Multi-story editions or renders exceeding 55s (> 1,650 frames @ 30fps) partition
 *   per-story (or into <= MAX_BATCH_SEGMENT_FRAMES contiguous windows) so browser RAM
 *   holds only one story's JPEG frames at a time and server FFmpeg concats all MP4s cleanly.
 */
export function planEditionExportBatches(
  cues: EditionAudioCue[],
  fps = DEFAULT_RENDER_FPS,
  options: { storyCount?: number; maxBatchFrames?: number } = {}
): EditionExportPlan {
  const maxBatchFrames = Math.min(
    MAX_BATCH_SEGMENT_FRAMES,
    Math.max(30, options.maxBatchFrames ?? MAX_BATCH_SEGMENT_FRAMES)
  );
  const totalDuration = cues.length > 0 ? cues[cues.length - 1].end : 10;
  const totalFrames = Math.max(1, Math.round(totalDuration * fps));

  const uniqueTabIndices = Array.from(new Set(cues.map((c) => c.tabIndex))).sort((a, b) => a - b);
  const storyCount = Math.max(options.storyCount ?? 0, uniqueTabIndices.length, 1);

  const needsSegmentedExport =
    (totalDuration > MULTI_PASS_DURATION_THRESHOLD_SEC ||
      totalFrames > MULTI_PASS_FRAME_THRESHOLD) &&
    (storyCount > 1 || totalFrames > maxBatchFrames);

  if (!needsSegmentedExport && totalFrames <= maxBatchFrames) {
    return {
      strategy: "single_pass",
      totalDuration,
      totalFrames,
      fps,
      batches: [
        {
          batchIndex: 0,
          tabIndices: uniqueTabIndices.length > 0 ? uniqueTabIndices : [0],
          startFrame: 0,
          endFrame: totalFrames,
          frameCount: totalFrames,
          startSec: 0,
          endSec: totalFrames / fps,
          durationSec: totalFrames / fps,
        },
      ],
    };
  }

  // Group contiguous frame windows cleanly per story tab
  const batches: EditionExportBatch[] = [];
  if (uniqueTabIndices.length > 1) {
    let cursorFrame = 0;
    for (let idx = 0; idx < uniqueTabIndices.length; idx++) {
      const tabIdx = uniqueTabIndices[idx];
      const tabCues = cues.filter((c) => c.tabIndex === tabIdx);
      const isLastTab = idx === uniqueTabIndices.length - 1;
      const tabEndSec = tabCues[tabCues.length - 1]?.end ?? (cursorFrame + 1) / fps;
      const targetEndFrame = isLastTab
        ? totalFrames
        : Math.min(totalFrames - (uniqueTabIndices.length - 1 - idx), Math.max(cursorFrame + 1, Math.round(tabEndSec * fps)));

      // If a single story itself exceeds maxBatchFrames, slice cleanly into contiguous sub-batches
      let localStart = cursorFrame;
      while (localStart < targetEndFrame) {
        const localEnd = Math.min(targetEndFrame, localStart + maxBatchFrames);
        const startSec = localStart / fps;
        const endSec = localEnd / fps;
        batches.push({
          batchIndex: batches.length,
          tabIndices: [tabIdx],
          startFrame: localStart,
          endFrame: localEnd,
          frameCount: localEnd - localStart,
          startSec,
          endSec,
          durationSec: endSec - startSec,
        });
        localStart = localEnd;
      }
      cursorFrame = targetEndFrame;
    }
  } else {
    let localStart = 0;
    const onlyTab = uniqueTabIndices[0] ?? 0;
    while (localStart < totalFrames) {
      const localEnd = Math.min(totalFrames, localStart + maxBatchFrames);
      const startSec = localStart / fps;
      const endSec = localEnd / fps;
      batches.push({
        batchIndex: batches.length,
        tabIndices: [onlyTab],
        startFrame: localStart,
        endFrame: localEnd,
        frameCount: localEnd - localStart,
        startSec,
        endSec,
        durationSec: endSec - startSec,
      });
      localStart = localEnd;
    }
  }

  return {
    strategy: "segmented_concat",
    totalDuration,
    totalFrames,
    fps,
    batches,
  };
}

function isBundledServerMusicAsset(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  return /^\/assets\/[a-zA-Z0-9._-]+\.(?:wav|mp3|aac|ogg|flac)$/i.test(trimmed);
}

function collectStoryTransitionTimestamps(cues: EditionAudioCue[]): number[] {
  const timestamps: number[] = [];
  for (let i = 1; i < cues.length; i++) {
    if (cues[i].tabIndex !== cues[i - 1].tabIndex && cues[i].start > 0.05) {
      timestamps.push(Number(cues[i].start.toFixed(3)));
    }
  }
  return timestamps;
}

/**
 * Deterministically renders the export WAV audio track faster-than-real-time:
 * - Voice-only (or bundled `/assets/` music handled server-side by FFmpeg sidechaincompress):
 *   exact cue concatenation via P0-B `concatenateCueAudioBuffersToWavBlob`.
 * - Non-bundled custom music URL: sample-accurate OfflineAudioContext render with ducking.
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
    !isBundledServerMusicAsset(backgroundMusicUrl) &&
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
/**
 * Preloads media assets, decodes/measures TTS + custom audio, computes the shared P0-C
 * timeline and WAV master audio track, and builds the single-pass vs. segmented export plan.
 */
export async function prepareExportSession(
  manuscripts: ProcessedManuscript[],
  playerConfig: PlayerConfig | undefined,
  options: ExportOptions,
  onProgress?: (progress: ExportProgress) => void
): Promise<PreparedExportSession> {
  const isVertical = options.exportType === "Vertical";
  const isDraft = Boolean(options.isDraft);
  const width = isDraft ? (isVertical ? 540 : 960) : isVertical ? 1080 : 1920;
  const height = isDraft ? (isVertical ? 960 : 540) : isVertical ? 1920 : 1080;
  const fps = DEFAULT_RENDER_FPS;

  onProgress?.({ percent: 5, message: "Préparation des visuels et médias..." });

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

      const sc = seg.scene;
      if (sc && (sc.type === "offline-map" || sc.type === "layered-illustration")) {
        const sceneUrls = [sc.mediaUrl, sc.photoUrl, sc.secondaryMediaUrl].filter(
          (u): u is string =>
            typeof u === "string" &&
            u.trim().length > 0 &&
            !u.startsWith("data:image/svg+xml")
        );
        for (const sUrl of sceneUrls) {
          if (!preloadedImages.has(sUrl)) {
            const loaded = await preloadImage(sUrl);
            preloadedImages.set(sUrl, loaded);
          }
        }
      }

      for (const sub of seg.subBeatAssets || []) {
        const subUrl = sub.url?.trim();
        if (subUrl && !subUrl.startsWith("data:image/svg+xml")) {
          const isSubVideo =
            sub.mediaType === "video" ||
            subUrl.includes(".mp4") ||
            subUrl.includes(".webm");
          if (isSubVideo && !preloadedVideos.has(subUrl)) {
            const loadedVideo = await preloadVideo(subUrl);
            preloadedVideos.set(subUrl, loadedVideo);
          } else if (!isSubVideo && !preloadedImages.has(subUrl)) {
            const loaded = await preloadImage(subUrl);
            preloadedImages.set(subUrl, loaded);
          }
        }
        const posterUrl = sub.posterUrl?.trim();
        if (
          posterUrl &&
          !posterUrl.startsWith("data:image/svg+xml") &&
          !preloadedImages.has(posterUrl)
        ) {
          const loadedPoster = await preloadImage(posterUrl);
          preloadedImages.set(posterUrl, loadedPoster);
        }
      }
    }
  }

  let preloadedLogo: HTMLImageElement | null = null;
  if (options.logo && playerConfig?.logo) {
    preloadedLogo = await preloadImage(playerConfig.logo);
  }
  const channelLogoUrl =
    playerConfig?.channelLogoUrl?.trim() ||
    motionConfig.editorialTheme.channelBranding.logoUrl;
  const preloadedChannelLogo =
    options.logo && channelLogoUrl ? await preloadImage(channelLogoUrl) : null;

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
          const parsedSpeech = parsePronunciationStructured(rawText);
          const clean = cleanSpokenText(parsedSpeech.spokenText);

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
              : buildEstimatedAudioAlignment(parsedSpeech.displayText, audioBuffer.duration);
            const rawWordsForDisplay = exportAlignment
              ? exportAlignment.words
              : ttsData.words || [];
            ttsWordsMap.set(
              scopedKey,
              alignTimedWordsToDisplay(
                parsedSpeech.displayText,
                rawWordsForDisplay,
                audioBuffer.duration,
                {
                  displayToSpokenMap: parsedSpeech.displayToSpokenMap,
                  spokenText: parsedSpeech.spokenText,
                }
              )
            );
          }
        }
      }
    } finally {
      await decodeCtx.close().catch(() => {});
    }
  }

  const audioSchedule = prepareExportAudioSchedule(
    manuscripts,
    audioBuffersBySegmentId,
    0
  );
  const timelineSpec = buildTimelineSpecFromCues(audioSchedule.cues);
  const totalDuration = audioSchedule.totalMixedDuration;
  const basePlan = planEditionExportBatches(audioSchedule.cues, fps, {
    storyCount: manuscripts.length,
  });
  const plan =
    isDraft && basePlan.totalFrames <= 1800
      ? {
          ...basePlan,
          strategy: "single_pass" as const,
          batches: [
            {
              batchIndex: 0,
              tabIndices: Array.from(new Set(audioSchedule.cues.map((c) => c.tabIndex))),
              startFrame: 0,
              endFrame: basePlan.totalFrames,
              frameCount: basePlan.totalFrames,
              startSec: 0,
              endSec: totalDuration,
              durationSec: totalDuration,
            },
          ],
        }
      : basePlan;

  onProgress?.({
    percent: 22,
    message: "Mixage déterministe de la piste audio WAV...",
  });

  const fullAudioWavBlob = await buildDeterministicExportAudioWav({
    cues: audioSchedule.cues,
    totalDuration,
    includeAudio: options.audio,
    includeVoice: options.voice,
    includeMusic: options.music,
    backgroundMusicUrl: playerConfig?.backgroundMusic,
    backgroundMusicVolume: playerConfig?.backgroundMusicVolume,
    ttsWordsMap,
  });

  const resolvedMusicAsset =
    options.audio &&
    options.music &&
    isBundledServerMusicAsset(playerConfig?.backgroundMusic)
      ? playerConfig?.backgroundMusic?.trim()
      : undefined;
  const resolvedMusicVolume =
    resolvedMusicAsset !== undefined
      ? Math.max(0, Math.min(1, Number(playerConfig?.backgroundMusicVolume ?? 0.35) || 0))
      : 0;
  const transitionCueTimestampsSec = collectStoryTransitionTimestamps(audioSchedule.cues);
  const audioMixMetadata: ExportAudioMixMetadata | undefined =
    resolvedMusicAsset && resolvedMusicVolume > 0
      ? {
          backgroundMusicAsset: resolvedMusicAsset,
          musicVolume: resolvedMusicVolume,
          ...(transitionCueTimestampsSec.length > 0 ? { transitionCueTimestampsSec } : {}),
        }
      : undefined;

  return {
    width,
    height,
    fps,
    totalMixedDuration: totalDuration,
    totalFrames: plan.totalFrames,
    audioSchedule,
    syncedManuscripts: audioSchedule.timeline.manuscripts,
    cues: audioSchedule.cues,
    timelineSpec,
    fullAudioWavBlob,
    audioMixMetadata,
    plan,
    playerConfig,
    options,
    ttsWordsMap,
    preloadedImages,
    preloadedVideos,
    preloadedLogo,
    preloadedChannelLogo,
  };
}

async function renderFrameRangeFromPrepared(
  session: PreparedExportSession,
  startFrame: number,
  endFrame: number,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  outgoingCanvas: HTMLCanvasElement,
  outgoingCtx: CanvasRenderingContext2D | null,
  sceneCache: ReturnType<typeof createSceneGeometryCache>,
  stateRef: { lastRenderedSegIdx: number },
  onFrameProgress?: (globalFrameIndex: number) => void
): Promise<Blob[]> {
  const { width, height, fps, audioSchedule, timelineSpec } = session;
  const slotBounds = audioSchedule.cues.map((c) => ({
    globalStart: c.start,
    globalEnd: c.end,
  }));
  const frameBlobs: Blob[] = [];

  for (let frameIndex = startFrame; frameIndex < endFrame; frameIndex++) {
    const timeSec = frameIndex / fps;
    const activeCueIdx = findActiveSlotIndex(slotBounds, timeSec);

    if (activeCueIdx !== stateRef.lastRenderedSegIdx) {
      if (stateRef.lastRenderedSegIdx >= 0 && outgoingCtx) {
        outgoingCtx.drawImage(canvas, 0, 0, width, height);
      }
      stateRef.lastRenderedSegIdx = activeCueIdx;
    }

    if (activeCueIdx >= 0) {
      const activeCue = audioSchedule.cues[activeCueIdx];
      const seg = activeCue.segment;
      const localSegTime = Math.max(0, timeSec - activeCue.start);
      const media =
        getRenderedMedia(seg)[0] ??
        (!isVectorOrDataScene(seg) ? seg.mainMedia : undefined);
      const mediaUrl = getMediaAssetUrl(media);
      const isVideoMedia =
        media?.type === "video" ||
        Boolean(mediaUrl && (mediaUrl.includes(".mp4") || mediaUrl.includes(".webm")));
      const videoElem =
        isVideoMedia && mediaUrl
          ? session.preloadedVideos.get(mediaUrl) ?? null
          : null;
      if (videoElem) {
        await seekVideoToTime(videoElem, localSegTime);
      }

      const subBeat = resolveSubBeatState(seg, localSegTime, {
        durationSec: Math.max(0.1, activeCue.end - activeCue.start),
      });
      if (subBeat.primaryAsset?.mediaType === "video") {
        const pVid = session.preloadedVideos.get(subBeat.primaryAsset.url) ?? null;
        if (pVid) {
          await waitAndSeekVideoForExport(pVid, subBeat.localTimeSec, {
            durationSec: subBeat.primaryAsset.durationSec,
          });
        }
      }
      if (
        subBeat.mode === "2-up-split" &&
        subBeat.secondaryAsset?.mediaType === "video"
      ) {
        const sVid = session.preloadedVideos.get(subBeat.secondaryAsset.url) ?? null;
        if (sVid) {
          await waitAndSeekVideoForExport(sVid, subBeat.localTimeSec, {
            durationSec: subBeat.secondaryAsset.durationSec,
          });
        }
      }
    }

    renderFrameAtTime(ctx, {
      timeSec,
      manuscripts: audioSchedule.timeline.manuscripts,
      timelineSpec,
      width,
      height,
      fps,
      playerConfig: session.playerConfig,
      showLogo: session.options.logo,
      ttsWordsBySegment: session.ttsWordsMap,
      loadedImages: session.preloadedImages,
      loadedVideos: session.preloadedVideos,
      brandLogoImage: session.preloadedLogo,
      channelLogoImage: session.preloadedChannelLogo,
      sceneCache,
      outgoingCanvas,
      syncVideoElementTime: false,
    });

    if (session.options.isDraft) {
      drawDraftWatermark(ctx, width, height);
    }

    const frameBlob = await canvasToBlob(
      canvas,
      "image/jpeg",
      session.options.isDraft ? 0.78 : 0.92
    );
    frameBlobs.push(frameBlob);

    if ((frameIndex - startFrame) % 4 === 0 || frameIndex === endFrame - 1) {
      onFrameProgress?.(frameIndex);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  return frameBlobs;
}

/**
 * Draws a deterministic, persistent full-frame watermark on draft/test MP4 exports
 * so uncertified drafts can never be mistaken for approved broadcast videos.
 */
export function drawDraftWatermark(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): void {
  const minDim = Math.min(width, height);
  const bannerH = Math.max(28, Math.round(minDim * 0.065));
  const bannerFont = Math.max(12, Math.round(bannerH * 0.48));
  ctx.save();

  // Top red/amber draft banner
  ctx.fillStyle = "rgba(180, 83, 9, 0.88)";
  ctx.fillRect(0, 0, width, bannerH);
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `800 ${bannerFont}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(DRAFT_WATERMARK_TEXT, width / 2, bannerH / 2 + 0.5);

  // Diagonal translucent center watermark across the frame
  ctx.translate(width / 2, height / 2);
  ctx.rotate((-24 * Math.PI) / 180);
  const diagFont = Math.max(22, Math.round(minDim * 0.062));
  ctx.font = `900 ${diagFont}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.fillStyle = "rgba(255, 255, 255, 0.34)";
  ctx.strokeStyle = "rgba(15, 23, 42, 0.38)";
  ctx.lineWidth = Math.max(2, Math.round(diagFont * 0.08));
  ctx.strokeText(DRAFT_WATERMARK_TEXT, 0, 0);
  ctx.fillText(DRAFT_WATERMARK_TEXT, 0, 0);

  ctx.restore();
}

/**
 * Renders an authorized single-pass export bundle (`<= 55s` or single-story).
 */
export async function renderPreparedSinglePass(
  session: PreparedExportSession,
  authMetadata?: ExportFrameBundleMetadata,
  onProgress?: (progress: ExportProgress) => void
): Promise<Blob> {
  const { width, height, fps, totalFrames, totalMixedDuration } = session;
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
  const stateRef = { lastRenderedSegIdx: -1 };

  const frameBlobs = await renderFrameRangeFromPrepared(
    session,
    0,
    totalFrames,
    canvas,
    ctx,
    outgoingCanvas,
    outgoingCtx,
    sceneCache,
    stateRef,
    (frameIndex) => {
      const percent = Math.min(94, 24 + Math.round(((frameIndex + 1) / totalFrames) * 70));
      onProgress?.({
        percent,
        message: `Rendu image par image déterministe (${frameIndex + 1}/${totalFrames} @ ${fps} FPS)...`,
      });
    }
  );

  onProgress?.({
    percent: 95,
    message: "Empaquetage de la séquence d'images pour muxage FFmpeg...",
  });

  const bundleBlob = encodeFrameSequenceBundle({
    fps,
    width,
    height,
    expectedDuration: totalMixedDuration,
    frameFormat: "jpeg",
    audioWavBlob: session.fullAudioWavBlob,
    frameBlobs,
    authMetadata,
    audioMixMetadata: session.audioMixMetadata,
    isDraft: Boolean(session.options.isDraft),
  });
  frameBlobs.length = 0;
  return bundleBlob;
}

/**
 * Renders a long (> 55s) multi-story edition one story/batch at a time,
 * uploading each ANFS batch sequentially and immediately clearing `frameBlobs`
 * from memory so only one batch's frames reside in browser RAM at once.
 */
export async function renderPreparedBatchesSequentially(
  session: PreparedExportSession,
  authMetadata: ExportFrameBundleMetadata,
  onBatchBundleReady: (bundleBlob: Blob, batch: EditionExportBatch) => Promise<void>,
  onProgress?: (progress: ExportProgress) => void
): Promise<void> {
  const { width, height, fps, totalFrames, plan } = session;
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
  const stateRef = { lastRenderedSegIdx: -1 };

  for (let bIdx = 0; bIdx < plan.batches.length; bIdx++) {
    const batch = plan.batches[bIdx];
    const batchLabel = `lot ${bIdx + 1}/${plan.batches.length}`;

    const frameBlobs = await renderFrameRangeFromPrepared(
      session,
      batch.startFrame,
      batch.endFrame,
      canvas,
      ctx,
      outgoingCanvas,
      outgoingCtx,
      sceneCache,
      stateRef,
      (frameIndex) => {
        const percent = Math.min(
          92,
          24 + Math.round(((frameIndex + 1) / totalFrames) * 68)
        );
        onProgress?.({
          percent,
          message: `Rendu ${batchLabel} (${frameIndex + 1}/${totalFrames} @ ${fps} FPS)...`,
        });
      }
    );

    const slicedWavBlob = await sliceWavBlobByTimeRange(
      session.fullAudioWavBlob,
      batch.startSec,
      batch.endSec
    );

    const batchTransitionCues = session.audioMixMetadata?.transitionCueTimestampsSec
      ?.filter((ts) => ts > batch.startSec + 0.05 && ts < batch.endSec - 0.15)
      .map((ts) => Number((ts - batch.startSec).toFixed(3)));
    const batchAudioMixMetadata: ExportAudioMixMetadata | undefined =
      session.audioMixMetadata
        ? {
            backgroundMusicAsset: session.audioMixMetadata.backgroundMusicAsset,
            musicVolume: session.audioMixMetadata.musicVolume,
            musicStartOffsetSec: Number(batch.startSec.toFixed(3)),
            ...(batchTransitionCues && batchTransitionCues.length > 0
              ? { transitionCueTimestampsSec: batchTransitionCues }
              : {}),
          }
        : undefined;

    const bundleBlob = encodeFrameSequenceBundle({
      fps,
      width,
      height,
      expectedDuration: batch.durationSec,
      frameFormat: "jpeg",
      audioWavBlob: slicedWavBlob,
      frameBlobs,
      authMetadata,
      audioMixMetadata: batchAudioMixMetadata,
    });

    // Release frame JPEG buffers immediately before awaiting next upload/story
    frameBlobs.length = 0;

    onProgress?.({
      percent: Math.min(95, 24 + Math.round(((batch.endFrame) / totalFrames) * 71)),
      message: `Envoi & encodage serveur du ${batchLabel}...`,
    });

    await onBatchBundleReady(bundleBlob, batch);
  }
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
  const session = await prepareExportSession(
    manuscripts,
    playerConfig,
    options,
    onProgress
  );

  const canvas = document.createElement("canvas");
  canvas.width = session.width;
  canvas.height = session.height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("Impossible d'initialiser le contexte de rendu Canvas 2D.");
  }

  const outgoingCanvas = document.createElement("canvas");
  outgoingCanvas.width = session.width;
  outgoingCanvas.height = session.height;
  const outgoingCtx = outgoingCanvas.getContext("2d", { alpha: false });

  const sceneCache = createSceneGeometryCache();
  const stateRef = { lastRenderedSegIdx: -1 };
  const frameBlobs = await renderFrameRangeFromPrepared(
    session,
    0,
    session.totalFrames,
    canvas,
    ctx,
    outgoingCanvas,
    outgoingCtx,
    sceneCache,
    stateRef,
    (frameIndex) => {
      const percent = Math.min(
        94,
        24 + Math.round(((frameIndex + 1) / session.totalFrames) * 70)
      );
      onProgress?.({
        percent,
        message: `Rendu image par image déterministe (${frameIndex + 1}/${session.totalFrames} @ ${session.fps} FPS)...`,
      });
    }
  );

  onProgress?.({
    percent: 95,
    message: "Empaquetage de la séquence d'images pour muxage FFmpeg...",
  });

  const bundleBlob = encodeFrameSequenceBundle({
    fps: session.fps,
    width: session.width,
    height: session.height,
    expectedDuration: session.totalMixedDuration,
    frameFormat: "jpeg",
    audioWavBlob: session.fullAudioWavBlob,
    frameBlobs,
    audioMixMetadata: session.audioMixMetadata,
  });
  const url = URL.createObjectURL(bundleBlob);
  const filename = `${options.title || "video-actualite"}-${options.exportType.toLowerCase()}.mp4`;

  return {
    blob: bundleBlob,
    url,
    filename,
    totalMixedDuration: session.totalMixedDuration,
    syncedManuscripts: session.syncedManuscripts,
    cues: session.cues,
    timelineSpec: session.timelineSpec,
    frameCount: frameBlobs.length,
    fps: session.fps,
    width: session.width,
    height: session.height,
    audioWavBlob: session.fullAudioWavBlob,
    frameBlobs,
  };
}
