/**
 * AI News Studio — Client-Side Video Export Recorder with Pro Edge-TTS Audio
 * Renders the actual preview player frames onto an HTML5 Canvas at 30 FPS.
 * Mixes real neural French voiceover (Edge-TTS) and background music with Web Audio API.
 * Records the resulting video using the MediaRecorder API into a genuine MP4/WebM file.
 */

import { BlurRegion, MediaAssetType, PlayerConfig, ProcessedManuscript, SegmentType } from "@/types";
import {
  type AudioBufferLike,
  type AudioBufferLookup,
  type EditionAudioCue,
  type ManuscriptAudioTimelineResult,
  parsePronunciationText,
  syncManuscriptAudioTimeline,
} from "@/lib/manuscriptProcessor";
import {
  cleanSpokenText,
  decodeAudioBase64,
  fetchEdgeTts,
  setCachedTtsAudioBuffer,
  TtsWord,
} from "@/services/ttsService";
import { motionConfig } from "@/config/motionConfig";
import {
  buildSceneRenderContext,
  createSceneGeometryCache,
  renderBroadcastOverlayChrome,
  renderVisualSceneFrame,
  resolveSceneFromSegment,
} from "@/scenes/registry";
import {
  formatMediaAttributionText,
  getRenderedMedia,
  isVectorOrDataScene,
} from "@/lib/renderedMedia";
import {
  computeSegmentTransitionState,
  drawBroadcastTvChrome,
  drawKineticSubtitles,
  drawMediaAttributionBadge,
  drawSameStoryCutComposite,
  drawStoryWipeTransition,
} from "@/scenes/kineticTypography";

function getMediaUrl(media?: MediaAssetType): string | undefined {
  if (!media) return undefined;
  if ("url" in media && typeof media.url === "string") {
    return media.url;
  }
  return undefined;
}

export interface ExportOptions {
  title: string;
  exportType: "Vertical" | "Horizontal" | string;
  logo: boolean;
  audio: boolean;
  voice: boolean;
  music: boolean;
}

export interface ExportProgress {
  percent: number;
  message: string;
}

/**
 * Preloads an image with crossOrigin anonymous to prevent canvas tainting.
 */
function preloadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => {
      // Retry without crossOrigin
      const fallbackImg = new Image();
      fallbackImg.onload = () => resolve(fallbackImg);
      fallbackImg.onerror = () => resolve(null);
      fallbackImg.src = url;
    };
    img.src = url;
  });
}

/**
 * Preloads and starts an HTML5 Video element with crossOrigin anonymous for Canvas drawing.
 */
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
    const finish = () => {
      if (!done) {
        done = true;
        video.play().catch(() => {});
        resolve(video);
      }
    };

    video.onloadeddata = finish;
    video.oncanplay = finish;
    video.onerror = () => {
      // Fallback without crossOrigin
      const fallback = document.createElement("video");
      fallback.muted = true;
      fallback.playsInline = true;
      fallback.loop = true;
      fallback.preload = "auto";
      fallback.src = url;
      fallback.onloadeddata = () => {
        fallback.play().catch(() => {});
        resolve(fallback);
      };
      fallback.onerror = () => resolve(null);
      fallback.load();
    };

    video.load();

    setTimeout(() => {
      if (!done) {
        done = true;
        if (video.readyState >= 1) {
          video.play().catch(() => {});
          resolve(video);
        } else {
          resolve(null);
        }
      }
    }, 6000);
  });
}

/**
 * Helper to wrap text into multiple lines for Canvas drawing.
 */
function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let currentLine = "";

  for (const word of words) {
    const testLine = currentLine ? `${currentLine} ${word}` : word;
    const metrics = ctx.measureText(testLine);
    if (metrics.width > maxWidth && currentLine) {
      lines.push(currentLine);
      currentLine = word;
    } else {
      currentLine = testLine;
    }
  }
  if (currentLine) {
    lines.push(currentLine);
  }
  return lines;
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

/**
 * Pure deterministic scheduler used by both export recording and unit tests
 * to guarantee 1:1 parity between AudioBufferSourceNode start offsets,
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
 * Executes a full client-side recording of the news video with real Edge-TTS audio.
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
}> {
  const isMultiStory = manuscripts.length > 1;
  const isVertical = options.exportType === "Vertical";

  // Canvas dimensions (HD quality)
  const width = isVertical ? 1080 : 1920;
  const height = isVertical ? 1920 : 1080;

  onProgress?.({ percent: 5, message: "Préparation des visuels et médias..." });

  // 1. Preload images and video B-roll assets across manuscripts
  const preloadedImages = new Map<string, HTMLImageElement | null>();
  const preloadedVideos = new Map<string, HTMLVideoElement | null>();

  for (const m of manuscripts) {
    for (const seg of m.segments || []) {
      const media =
        getRenderedMedia(seg)[0] ??
        (!isVectorOrDataScene(seg) ? seg.mainMedia : undefined);
      const mediaUrl = getMediaUrl(media);
      const isVideoMedia =
        media?.type === "video" ||
        (mediaUrl && (mediaUrl.includes(".mp4") || mediaUrl.includes(".webm")));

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

  // Preload top-right brand logo & optional top-left channel logo
  let preloadedLogo: HTMLImageElement | null = null;
  if (options.logo && playerConfig?.logo) {
    preloadedLogo = await preloadImage(playerConfig.logo);
  }
  const channelLogoUrl =
    playerConfig?.channelLogoUrl?.trim() ||
    motionConfig.editorialTheme.channelBranding.logoUrl;
  const preloadedChannelLogo =
    options.logo && channelLogoUrl ? await preloadImage(channelLogoUrl) : null;

  // 2. Setup AudioContext and Destination
  const AudioContextClass =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  let audioCtx: AudioContext | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let backgroundMusicElement: HTMLAudioElement | null = null;

  if (options.audio && (options.voice || options.music)) {
    try {
      audioCtx = new AudioContextClass();
      audioDest = audioCtx.createMediaStreamDestination();
      await audioCtx.resume();
    } catch (err) {
      console.error("[VideoExport] AudioContext initialization failed:", err);
      if (options.voice) throw new Error("Impossible d'initialiser l'audio pour la voix off.");
      audioCtx = null;
      audioDest = null;
    }
  }

  // 3. Synthesize / reuse cached Edge-TTS audio & decode AudioBuffers BEFORE scheduling timeline
  const audioBuffersBySegmentId: Record<string, AudioBuffer> = {};
  const ttsWordsMap = new Map<string, TtsWord[]>();

  if (options.audio && options.voice && audioCtx && audioDest) {
    onProgress?.({ percent: 12, message: "Génération de la voix off neurale (Edge-TTS)..." });

    for (let mIdx = 0; mIdx < manuscripts.length; mIdx++) {
      const m = manuscripts[mIdx];
      const segs = m?.segments || [];
      for (let sIdx = 0; sIdx < segs.length; sIdx++) {
        const seg = segs[sIdx];
        const segId = String(seg?.id ?? `tab-${mIdx}-seg-${sIdx}`);
        const scopedKey = `${mIdx}:${segId}`;
        const rawText = seg.text || (seg.texts && seg.texts[0]?.displayText) || "";
        const [, spokenText] = parsePronunciationText(rawText);
        const clean = cleanSpokenText(spokenText);

        if (clean) {
          try {
            const ttsData = await fetchEdgeTts(clean, "fr-FR-DeniseNeural");
            let audioBuffer: AudioBuffer | null = null;
            if (ttsData.audioBase64) {
              audioBuffer = await decodeAudioBase64(audioCtx, ttsData.audioBase64);
            }
            if (!audioBuffer) throw new Error("La réponse TTS ne contient pas d'audio décodable.");
            setCachedTtsAudioBuffer(clean, "fr-FR-DeniseNeural", audioBuffer);
            audioBuffersBySegmentId[scopedKey] = audioBuffer;
            if (!(segId in audioBuffersBySegmentId)) {
              audioBuffersBySegmentId[segId] = audioBuffer;
            }
            ttsWordsMap.set(scopedKey, ttsData.words || []);
          } catch (ttsErr) {
            await audioCtx.close().catch(() => {});
            throw ttsErr instanceof Error ? ttsErr : new Error("Échec de la génération audio (TTS)");
          }
        }
      }
    }
  }

  // 4. Build unified gapless audio + visual schedule from measured AudioBuffer durations
  const audioStartTime = audioCtx ? audioCtx.currentTime + 0.04 : 0;
  const audioSchedule = prepareExportAudioSchedule(
    manuscripts,
    audioBuffersBySegmentId,
    audioStartTime
  );
  const totalDuration = audioSchedule.totalMixedDuration;

  const allSegments: (SegmentType & {
    globalStart: number;
    globalEnd: number;
    manuscriptIndex: number;
    scopedKey: string;
  })[] = audioSchedule.scheduledCues.map((item) => {
    const m = manuscripts[item.tabIndex];
    const storySourceDate =
      m?.meta?.pubdate && !Number.isNaN(Date.parse(m.meta.pubdate))
        ? new Date(m.meta.pubdate).toLocaleDateString("fr-FR")
        : undefined;
    const s = item.cue.segment;
    return {
      ...s,
      id: item.segmentId,
      storyNumber: s.storyNumber ?? (isMultiStory ? item.tabIndex + 1 : undefined),
      sourceDate: s.sourceDate ?? storySourceDate,
      globalStart: item.globalStart,
      globalEnd: item.globalEnd,
      manuscriptIndex: item.tabIndex,
      scopedKey: `${item.tabIndex}:${item.segmentId}`,
    };
  });

  onProgress?.({ percent: 20, message: "Mixage des pistes audio et synchronisation..." });

  // 5. Pipe Audio Tracks to Destination in exact cue order
  if (options.audio && audioCtx && audioDest) {
    // A) Background Music
    if (options.music && playerConfig?.backgroundMusic) {
      try {
        const bgAudio = new Audio(playerConfig.backgroundMusic);
        backgroundMusicElement = bgAudio;
        bgAudio.crossOrigin = "anonymous";
        bgAudio.loop = true;
        const source = audioCtx.createMediaElementSource(bgAudio);
        const gainNode = audioCtx.createGain();
        const baseVolume = playerConfig.backgroundMusicVolume ?? 0.35;
        const restoreVolume = Math.max(baseVolume * motionConfig.ducking.restoreLevel, 0.0001);
        gainNode.gain.value = restoreVolume;
        source.connect(gainNode);
        gainNode.connect(audioDest);
        bgAudio.play().catch(() => {});

        if (options.voice) {
          const intervals = audioSchedule.scheduledCues.flatMap((item) => {
            if (!item.audioBuffer) return [];
            const segWords = ttsWordsMap.get(`${item.tabIndex}:${item.segmentId}`) || [];
            const words = segWords.length
              ? segWords
              : [{ text: "", offsetSec: 0, durationSec: item.audioBuffer.duration }];
            return words
              .filter((word) => word.durationSec > 0)
              .map((word) => ({
                start: item.audioOffsetSec + word.offsetSec,
                end: item.audioOffsetSec + word.offsetSec + word.durationSec,
              }));
          }).sort((a, b) => a.start - b.start);
          const mergedIntervals: typeof intervals = [];
          for (const interval of intervals) {
            const previous = mergedIntervals[mergedIntervals.length - 1];
            if (previous && interval.start <= previous.end + 0.25) previous.end = Math.max(previous.end, interval.end);
            else mergedIntervals.push({ ...interval });
          }
          const gain = gainNode.gain;
          gain.setValueAtTime(restoreVolume, audioStartTime);
          for (const interval of mergedIntervals) {
            const duckVolume = Math.max(baseVolume * motionConfig.ducking.duckLevel, 0.0001);
            gain.setValueAtTime(restoreVolume, interval.start);
            gain.exponentialRampToValueAtTime(
              duckVolume,
              Math.min(interval.end, interval.start + motionConfig.ducking.rampDownSeconds)
            );
            gain.setValueAtTime(duckVolume, interval.end);
            gain.exponentialRampToValueAtTime(
              restoreVolume,
              interval.end + motionConfig.ducking.rampUpSeconds
            );
          }
        }
      } catch (err) {
        console.warn("[VideoExport] Background music audio pipe failed:", err);
      }
    }

    // B) Voice Narration AudioBuffers scheduled in exact synchronized cue order
    if (options.voice) {
      audioSchedule.scheduledCues.forEach((item) => {
        if (item.audioBuffer && audioCtx && audioDest) {
          const source = audioCtx.createBufferSource();
          source.buffer = item.audioBuffer as AudioBuffer;
          const voiceGain = audioCtx.createGain();
          voiceGain.gain.value = 1.0;
          source.connect(voiceGain);
          voiceGain.connect(audioDest);
          source.start(item.audioOffsetSec);
        }
      });
    }
  }

  // 6. Setup Canvas
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("Impossible d'initialiser le contexte de rendu Canvas 2D.");
  }

  // 7. Capture Stream & Merge Audio Tracks
  const videoStream = canvas.captureStream(30);
  const streamTracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];

  if (audioDest && audioDest.stream.getAudioTracks().length > 0) {
    streamTracks.push(...audioDest.stream.getAudioTracks());
  }

  const combinedStream = new MediaStream(streamTracks);

  // 8. Select MediaRecorder MIME Type
  const mimeTypes = [
    "video/mp4;codecs=avc1,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  const chosenMimeType = mimeTypes.find((t) => MediaRecorder.isTypeSupported(t)) || "video/webm";
  const fileExtension = chosenMimeType.includes("mp4") ? "mp4" : "webm";

  const recorder = new MediaRecorder(combinedStream, {
    mimeType: chosenMimeType,
    videoBitsPerSecond: 6000000,
  });

  const recordedChunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) {
      recordedChunks.push(e.data);
    }
  };

  recorder.start(100);

  // Colors
  const textBgColor = playerConfig?.colors?.text?.background || "#002664";
  const textColor = playerConfig?.colors?.text?.text || "#ffffff";
  const progressActiveBg = playerConfig?.colors?.progress?.active?.background || "#ED1C24";
  const progressInactiveBg = playerConfig?.colors?.progress?.inactive?.background || "rgba(0,0,0,0.5)";

  // 9. Render frames against the audio scheduling clock (30 FPS).
  const fps = 30;
  const frameDuration = 1 / fps;
  const totalFrames = Math.ceil(totalDuration * fps);
  let pausedDurationMs = 0;
  const renderStartTime = performance.now();
  const pauseWhileHidden = async () => {
    if (!document.hidden) return;
    const pauseStart = performance.now();
    if (recorder.state === "recording") recorder.pause();
    backgroundMusicElement?.pause();
    preloadedVideos.forEach((video) => video?.pause());
    if (audioCtx?.state === "running") await audioCtx.suspend();
    onProgress?.({
      percent: 25,
      message: "Veuillez garder cet onglet ouvert pendant l'export.",
    });
    await new Promise<void>((resolve) => {
      const onVisibilityChange = () => {
        if (!document.hidden) {
          document.removeEventListener("visibilitychange", onVisibilityChange);
          resolve();
        }
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
    });
    if (audioCtx?.state === "suspended") await audioCtx.resume();
    if (backgroundMusicElement) backgroundMusicElement.play().catch(() => {});
    preloadedVideos.forEach((video) => video?.play().catch(() => {}));
    if (recorder.state === "paused") recorder.resume();
    pausedDurationMs += performance.now() - pauseStart;
  };

  const sceneCache = createSceneGeometryCache();
  const outgoingCanvas = document.createElement("canvas");
  outgoingCanvas.width = width;
  outgoingCanvas.height = height;
  const outgoingCtx = outgoingCanvas.getContext("2d", { alpha: false });
  let lastRenderedSegIdx = -1;

  let frame = 0;
  while (true) {
    await pauseWhileHidden();
    const frameTarget = renderStartTime + pausedDurationMs + frame * frameDuration * 1000;
    const frameDelay = frameTarget - performance.now();
    if (frameDelay > 0) await new Promise((resolve) => setTimeout(resolve, frameDelay));
    const currentTime = audioCtx
      ? Math.max(0, audioCtx.currentTime - audioStartTime)
      : Math.max(0, (performance.now() - renderStartTime - pausedDurationMs) / 1000);
    if (currentTime >= totalDuration) break;
    frame = Math.max(frame, Math.floor(currentTime * fps));

    // Find current segment
    let segIdx = allSegments.findIndex((s) => currentTime >= s.globalStart && currentTime < s.globalEnd);
    if (segIdx === -1) segIdx = allSegments.length - 1;
    const seg = allSegments[segIdx];

    // Capture last complete frame before switching segments for smooth Canvas transitions
    if (segIdx !== lastRenderedSegIdx) {
      if (lastRenderedSegIdx >= 0 && outgoingCtx) {
        outgoingCtx.drawImage(canvas, 0, 0, width, height);
      }
      lastRenderedSegIdx = segIdx;
    }

    const transitionState = computeSegmentTransitionState(allSegments, segIdx, currentTime);

    const segDuration = seg.globalEnd - seg.globalStart;
    const progress = Math.max(0, Math.min(1, (currentTime - seg.globalStart) / segDuration));

    // Clear background
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, width, height);

    // Parse segment caption
    const rawSegText = seg.text || (seg.texts && seg.texts[0]?.displayText) || "";
    const [cleanCaption] = parsePronunciationText(rawSegText);

    // DRAW MEDIA (Video B-roll, Scraped Image, or Unified Canvas 2D Visual Scene)
    const media =
      getRenderedMedia(seg)[0] ??
      (!isVectorOrDataScene(seg) ? seg.mainMedia : undefined);
    const mediaUrl = getMediaUrl(media);
    const isVideoMedia = media?.type === "video" || (mediaUrl && (mediaUrl.includes(".mp4") || mediaUrl.includes(".webm")));
    const isFallbackDataUrl = Boolean(mediaUrl && mediaUrl.startsWith("data:image/svg+xml"));
    const videoElem = isVideoMedia && mediaUrl ? preloadedVideos.get(mediaUrl) : null;
    const imgElem = !isVideoMedia && mediaUrl && !isFallbackDataUrl ? preloadedImages.get(mediaUrl) : null;

    const hasRealExternalMedia = Boolean(
      (videoElem && (videoElem.readyState >= 2 || videoElem.videoWidth > 0)) ||
        (imgElem && imgElem.naturalWidth > 0)
    );
    const resolvedScene = resolveSceneFromSegment(seg, {
      cleanCaption,
      hasRealExternalMedia,
    });
    const segWords = ttsWordsMap.get(seg.scopedKey);
    const sceneContext = buildSceneRenderContext({
      segmentId: String(seg.id ?? `seg-${segIdx}`),
      segment: seg,
      width,
      height,
      currentTime,
      segmentStart: seg.globalStart,
      segmentEnd: seg.globalEnd,
      cleanCaption,
      words: segWords,
      cache: sceneCache,
      playerConfig,
      showChannelLogo: options.logo,
      channelLogoUrl,
      channelLogoImage: preloadedChannelLogo,
    });

    const hasActiveMediaRender = !resolvedScene && hasRealExternalMedia;
    const isCutTransition = transitionState.active && transitionState.kind === "cut";
    if (isCutTransition) {
      const easeOut = 1 - Math.pow(1 - transitionState.progress, 3);
      const slideX = Math.round((1 - easeOut) * width * 0.035);
      ctx.save();
      ctx.translate(slideX, 0);
    }

    if (hasActiveMediaRender && videoElem && (videoElem.readyState >= 2 || videoElem.videoWidth > 0)) {
      ctx.save();

      // Subtle Ken Burns motion on B-roll video
      let scale = 1.04;
      let transX = 0;
      let transY = 0;

      switch (seg.cameraMovement) {
        case "zoom-in":
          scale = 1.0 + progress * 0.12;
          break;
        case "zoom-out":
          scale = 1.12 - progress * 0.12;
          break;
        case "pan-left":
          scale = 1.08;
          transX = (0.5 - progress) * (width * 0.05);
          break;
        case "pan-right":
          scale = 1.08;
          transX = -(0.5 - progress) * (width * 0.05);
          break;
        default:
          scale = 1.03;
      }

      ctx.translate(width / 2 + transX, height / 2 + transY);
      ctx.scale(scale, scale);

      // Keep video looping and aligned with segment time
      const segTime = currentTime - seg.globalStart;
      if (videoElem.duration && Number.isFinite(videoElem.duration) && videoElem.duration > 0) {
        videoElem.currentTime = segTime % videoElem.duration;
      }

      const vW = videoElem.videoWidth || 1080;
      const vH = videoElem.videoHeight || 1920;
      const vidRatio = vW / vH;
      const canvasRatio = width / height;
      let renderW = width;
      let renderH = height;

      if (vidRatio > canvasRatio) {
        renderW = height * vidRatio;
      } else {
        renderH = width / vidRatio;
      }

      try {
        ctx.drawImage(videoElem, -renderW / 2, -renderH / 2, renderW, renderH);

        // STEP 4: Real Blur Tool — apply ctx.filter = 'blur(16px)' on blur regions (visages, plaques)
        const videoBlurRegions = (media && "blurRegions" in media ? media.blurRegions : undefined) || seg.blurRegions;
        if (videoBlurRegions && videoBlurRegions.length > 0) {
          videoBlurRegions.forEach((r: BlurRegion) => {
            const rx = -renderW / 2 + r.x * renderW;
            const ry = -renderH / 2 + r.y * renderH;
            const rw = r.w * renderW;
            const rh = r.h * renderH;

            ctx.save();
            ctx.beginPath();
            ctx.rect(rx, ry, rw, rh);
            ctx.clip();
            ctx.filter = "blur(18px)";
            try {
              ctx.drawImage(videoElem, -renderW / 2, -renderH / 2, renderW, renderH);
            } catch (e) {}
            ctx.restore();
          });
        }
      } catch (err) {
        // Silent fallback if cross-origin policy prevents canvas reading
      }

      ctx.restore();
      renderBroadcastOverlayChrome(ctx, sceneContext, null);
    } else if (hasActiveMediaRender && imgElem && imgElem.naturalWidth > 0) {
      ctx.save();

      // Ken Burns camera movement
      let scale = 1.05;
      let transX = 0;
      let transY = 0;

      switch (seg.cameraMovement) {
        case "zoom-in":
          scale = 1.0 + progress * 0.15;
          break;
        case "zoom-out":
          scale = 1.15 - progress * 0.15;
          break;
        case "pan-left":
          scale = 1.1;
          transX = (0.5 - progress) * (width * 0.06);
          break;
        case "pan-right":
          scale = 1.1;
          transX = -(0.5 - progress) * (width * 0.06);
          break;
        case "pan-up":
          scale = 1.1;
          transY = (0.5 - progress) * (height * 0.06);
          break;
        case "pan-down":
          scale = 1.1;
          transY = -(0.5 - progress) * (height * 0.06);
          break;
        case "zoom-rotate-left":
          scale = 1.0 + progress * 0.12;
          ctx.rotate((-progress * 1.5 * Math.PI) / 180);
          break;
        case "zoom-rotate-right":
          scale = 1.0 + progress * 0.12;
          ctx.rotate((progress * 1.5 * Math.PI) / 180);
          break;
        default:
          scale = 1.03;
      }

      ctx.translate(width / 2 + transX, height / 2 + transY);
      ctx.scale(scale, scale);

      // Object cover calculation
      const imgRatio = imgElem.naturalWidth / imgElem.naturalHeight;
      const canvasRatio = width / height;
      let renderW = width;
      let renderH = height;

      if (imgRatio > canvasRatio) {
        renderW = height * imgRatio;
      } else {
        renderH = width / imgRatio;
      }

      ctx.drawImage(imgElem, -renderW / 2, -renderH / 2, renderW, renderH);

      // STEP 4: Real Blur Tool — apply ctx.filter = 'blur(16px)' on blur regions (visages, plaques)
      const imgBlurRegions = (media && "blurRegions" in media ? media.blurRegions : undefined) || seg.blurRegions;
      if (imgBlurRegions && imgBlurRegions.length > 0) {
        imgBlurRegions.forEach((r: BlurRegion) => {
          const rx = -renderW / 2 + r.x * renderW;
          const ry = -renderH / 2 + r.y * renderH;
          const rw = r.w * renderW;
          const rh = r.h * renderH;

          ctx.save();
          ctx.beginPath();
          ctx.rect(rx, ry, rw, rh);
          ctx.clip();
          ctx.filter = "blur(18px)";
          try {
            ctx.drawImage(imgElem, -renderW / 2, -renderH / 2, renderW, renderH);
          } catch (e) {}
          ctx.restore();
        });
      }

      ctx.restore();
      renderBroadcastOverlayChrome(ctx, sceneContext, null);
    } else {
      renderVisualSceneFrame(
        ctx,
        resolvedScene || { type: "actu-direct", provenance: "ORIGINAL_GRAPHIC" },
        sceneContext
      );
    }

    if (isCutTransition) {
      ctx.restore();
    }

    // DRAW VIGNETTE GRADIENTS
    const topGrad = ctx.createLinearGradient(0, 0, 0, height * 0.22);
    topGrad.addColorStop(0, "rgba(0,0,0,0.65)");
    topGrad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, width, height * 0.22);

    const botGrad = ctx.createLinearGradient(0, height * 0.7, 0, height);
    botGrad.addColorStop(0, "rgba(0,0,0,0)");
    botGrad.addColorStop(1, "rgba(0,0,0,0.85)");
    ctx.fillStyle = botGrad;
    ctx.fillRect(0, height * 0.7, width, height * 0.3);

    // DRAW CAPTION CARTOUCHE WITH WORD-LEVEL SYNCHRONIZATION (shared safe-zone renderer)
    const renderedSubtitleBox = cleanCaption.trim()
      ? drawKineticSubtitles(ctx, {
          text: cleanCaption,
          words: segWords,
          segmentTime: currentTime - seg.globalStart,
          segmentDuration: segDuration,
          canvasWidth: width,
          canvasHeight: height,
          placement: seg.style || "bottom",
          motionPreset: "Actu",
          backgroundColor: textBgColor,
          textColor,
        })
      : null;

    // 10-FRAME (0.33s) ANIMATED CUT OR DIRECTIONAL STORY WIPE TRANSITION
    if (transitionState.active) {
      if (transitionState.kind === "cut") {
        drawSameStoryCutComposite(ctx, outgoingCanvas, width, height, transitionState.progress);
      } else if (transitionState.kind === "story-wipe") {
        drawStoryWipeTransition(ctx, {
          width,
          height,
          safeZone: sceneContext.safeZone,
          progress: transitionState.progress,
          fromStoryNumber: transitionState.fromStoryNumber,
          toStoryNumber: transitionState.toStoryNumber,
          toCategory: transitionState.toCategory,
          outgoingCanvas,
        });
      }
      drawBroadcastTvChrome(ctx, sceneContext);
    }

    // DRAW PROGRESS BARS AT TOP
    const barMargin = width * 0.04;
    const barTop = height * 0.025;
    const barHeight = height * 0.006;
    const availableW = width - barMargin * 2;
    const barCount = allSegments.length;
    const barGap = width * 0.012;
    const barW = (availableW - barGap * (barCount - 1)) / barCount;

    allSegments.forEach((s, idx) => {
      const sDur = s.globalEnd - s.globalStart;
      const isDone = currentTime >= s.globalEnd;
      const isCur = currentTime >= s.globalStart && currentTime < s.globalEnd;
      const fill = isDone ? 1 : isCur ? (currentTime - s.globalStart) / sDur : 0;
      const barX = barMargin + idx * (barW + barGap);

      ctx.fillStyle = progressInactiveBg;
      ctx.beginPath();
      ctx.roundRect(barX, barTop, barW, barHeight, barHeight / 2);
      ctx.fill();

      if (fill > 0) {
        ctx.fillStyle = progressActiveBg;
        ctx.beginPath();
        ctx.roundRect(barX, barTop, barW * fill, barHeight, barHeight / 2);
        ctx.fill();
      }
    });

    // DRAW TOP-RIGHT BRAND LOGO
    if (preloadedLogo && preloadedLogo.naturalWidth > 0) {
      const logoH = height * 0.045;
      const logoW = (preloadedLogo.naturalWidth / preloadedLogo.naturalHeight) * logoH;
      const logoX = width - barMargin - logoW;
      const logoY = barTop + barHeight + height * 0.02;
      ctx.drawImage(preloadedLogo, logoX, logoY, logoW, logoH);
    }

    // DRAW PHOTO / FOOTAGE LEGAL ATTRIBUTION BADGE (Bottom-left safe area above subtitle box, separated from top channel branding)
    const legalBadge = formatMediaAttributionText(media);
    if (legalBadge && hasActiveMediaRender) {
      drawMediaAttributionBadge(ctx, {
        canvasWidth: width,
        canvasHeight: height,
        text: legalBadge,
        subtitleBox: renderedSubtitleBox,
        subtitlePlacement: seg.style || "bottom",
      });
    }

    // Update progress callback every few frames
    if (frame % 6 === 0 || currentTime + frameDuration >= totalDuration) {
      const percent = Math.min(95, 25 + Math.round((currentTime / totalDuration) * 70));
      onProgress?.({
        percent,
        message: `Rendu HD avec synchronisation vocale (${currentTime.toFixed(1)}s / ${totalDuration.toFixed(1)}s)...`,
      });
    }
    frame = Math.max(frame + 1, Math.floor(currentTime * fps) + 1);
  }

  onProgress?.({ percent: 96, message: "Finalisation du fichier vidéo et audio..." });

  // 10. Stop recorder and produce Blob
  return new Promise((resolve, reject) => {
    recorder.onstop = () => {
      try {
        const blob = new Blob(recordedChunks, { type: chosenMimeType });
        const url = URL.createObjectURL(blob);
        const filename = `${options.title || "video-actualite"}-${options.exportType.toLowerCase()}.${fileExtension}`;
        onProgress?.({ percent: 100, message: "Rendu vidéo & audio terminé avec succès !" });
        resolve({
          blob,
          url,
          filename,
          totalMixedDuration: totalDuration,
          syncedManuscripts: audioSchedule.timeline.manuscripts,
          cues: audioSchedule.cues,
        });
      } catch (err) {
        reject(err);
      } finally {
        if (audioCtx) {
          audioCtx.close().catch(() => {});
        }
      }
    };

    recorder.onerror = (e) => {
      reject(new Error(`Erreur lors de l'enregistrement MediaRecorder : ${e}`));
    };

    recorder.stop();
  });
}
