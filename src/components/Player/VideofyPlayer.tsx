import React, { useEffect, useMemo, useRef, useState } from "react";
import { motionConfig } from "@/config/motionConfig";
import {
  getTabCustomAudioLookupKey,
  parsePronunciationText,
} from "@/lib/manuscriptProcessor";
import { getRenderedMedia, isVectorOrDataScene } from "@/lib/renderedMedia";
import {
  rescaleSegmentAudioAlignment,
  wordCuesToTimedWords,
} from "@/lib/wordHighlight";
import {
  alignTimedWordsToDisplay,
  parsePronunciationText as parsePronunciationStructured,
} from "@/lib/captionTextProcessor";
import {
  buildMediaProxyUrl,
  clampPreviewTimestamp,
} from "@/lib/videoModalUtils";
import { createSceneGeometryCache } from "@/scenes/registry";
import {
  getMediaAssetUrl,
  renderFrameAtTime,
} from "@/scenes/renderFrameAtTime";
import {
  buildTimelineSpecFromManuscripts,
  DEFAULT_RENDER_FPS,
} from "@/scenes/renderSpec";
import { resolveSubBeatState } from "@/scenes/subBeatTimeline";
import type { SceneGeometryCache } from "@/scenes/types";
import {
  type AudioBufferLike,
  cleanSpokenText,
  decodeAndCacheTtsAudioBuffer,
  fetchEdgeTts,
  hasCustomAudioOverride,
  resolveCustomAudioToBlobAndBuffer,
  resolveEffectiveVoice,
  TtsSpeechData,
  TtsUnavailableError,
  type TtsWord,
} from "@/services/ttsService";
import { PlayerConfig, ProcessedManuscript } from "@/types";
import {
  CaretRightOutlined,
  PauseOutlined,
  ReloadOutlined,
  SoundOutlined,
} from "@ant-design/icons";

interface Props {
  manuscripts: ProcessedManuscript[];
  width?: number;
  height?: number;
  playerConfig?: PlayerConfig;
  defaultVoice?: string;
  editionKey?: string | null;
  refreshKey?: number;
  style?: React.CSSProperties;
  voice?: boolean;
  backgroundMusic?: boolean;
  /** Son coupé par la bascule « Couper le son de l'aperçu » de l'éditeur. */
  muted?: boolean;
  disabledLogo?: boolean;
  onAudioBuffersMeasured?: (buffersBySegmentId: Record<string, AudioBufferLike>) => void;
}

export const VideofyPlayer: React.FC<Props> = ({
  manuscripts,
  width = 1080,
  height = 1920,
  playerConfig,
  defaultVoice,
  editionKey,
  refreshKey,
  style,
  voice = true,
  backgroundMusic = true,
  muted,
  disabledLogo = false,
  onAudioBuffersMeasured,
}) => {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  // `muted` contrôlé par l'aperçu de l'éditeur ; sinon, le bouton muet
  // interne du lecteur garde la main.
  const [internalMuted, setInternalMuted] = useState(false);
  const isMuted = muted ?? internalMuted;
  const isMuteControlled = typeof muted === "boolean";
  const [assetRevision, setAssetRevision] = useState(0);

  // Segment-level TTS & custom voiceover caches
  const [ttsMap, setTtsMap] = useState<Record<string, TtsSpeechData>>({});
  const [audioBufferMap, setAudioBufferMap] = useState<Record<string, AudioBufferLike>>({});
  const [tabCustomSrcMap, setTabCustomSrcMap] = useState<
    Record<number, { trackKey: string; src: string }>
  >({});
  const [segCustomSrcMap, setSegCustomSrcMap] = useState<Record<string, string>>({});
  const [currentSpeech, setCurrentSpeech] = useState<TtsSpeechData | null>(null);
  const [ttsNotice, setTtsNotice] = useState<{
    type: "fallback" | "degraded";
    message: string;
  } | null>(null);
  const ownedCustomAudioUrlsRef = useRef<string[]>([]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const outgoingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneCacheRef = useRef<SceneGeometryCache | null>(null);
  const lastRenderedSegIdxRef = useRef<number>(-1);
  const lastRenderedTimeRef = useRef<number>(0);

  const loadedImagesRef = useRef<Map<string, HTMLImageElement | null>>(new Map());
  const loadedVideosRef = useRef<Map<string, HTMLVideoElement | null>>(new Map());
  const brandLogoImageRef = useRef<HTMLImageElement | null>(null);
  const channelLogoImageRef = useRef<HTMLImageElement | null>(null);

  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const bgMusicRef = useRef<HTMLAudioElement | null>(null);
  const musicAudioContextRef = useRef<AudioContext | null>(null);
  const musicGainNodeRef = useRef<GainNode | null>(null);
  const musicSourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const lastTimestampRef = useRef<number | null>(null);
  const currentSegmentIdRef = useRef<string | number | null>(null);
  const activeTrackStartRef = useRef<number>(0);
  const [isVoiceSpeaking, setIsVoiceSpeaking] = useState(false);

  if (!sceneCacheRef.current) {
    sceneCacheRef.current = createSceneGeometryCache();
  }

  // Build continuous, gapless edition timeline & shared TimelineSpec contract
  const { timelineSpec, rawTimeline } = useMemo(
    () => buildTimelineSpecFromManuscripts(manuscripts || [], audioBufferMap),
    [manuscripts, audioBufferMap]
  );

  const allSegments = useMemo(() => {
    const safeManuscripts = manuscripts || [];
    const isMultiStory = safeManuscripts.length > 1;
    return rawTimeline.cues.map((cue) => {
      const m = safeManuscripts[cue.tabIndex];
      const storySourceDate =
        m?.meta?.pubdate && !Number.isNaN(Date.parse(m.meta.pubdate))
          ? new Date(m.meta.pubdate).toLocaleDateString("fr-FR")
          : undefined;
      const seg = cue.segment;
      return {
        ...seg,
        id: cue.segmentId,
        uniqueId: cue.segmentId,
        uniquId: cue.segmentId,
        storyNumber: seg.storyNumber ?? (isMultiStory ? cue.tabIndex + 1 : undefined),
        sourceDate: seg.sourceDate ?? storySourceDate,
        globalStart: cue.start,
        globalEnd: cue.end,
        manuscriptIndex: cue.tabIndex,
      };
    });
  }, [manuscripts, rawTimeline]);

  const tabStartMap = useMemo(() => {
    const map: Record<number, number> = {};
    for (const cue of rawTimeline.cues) {
      if (map[cue.tabIndex] === undefined) {
        map[cue.tabIndex] = cue.start;
      }
    }
    return map;
  }, [rawTimeline.cues]);

  const totalDuration = rawTimeline.totalDuration;

  // Stable signature of spoken narration texts + custom audio overrides
  const spokenSegmentsSignature = useMemo(() => {
    const resolvedDefault = resolveEffectiveVoice({ configVoice: defaultVoice });
    return (manuscripts || [])
      .map((m, mIdx) => {
        const tabCa = m?.meta?.customAudio;
        const tabCaSig = `${tabCa?.id || ""}:${tabCa?.src || ""}:${tabCa?.duration || ""}`;
        const tabVoice = resolveEffectiveVoice({
          manuscriptVoice: m?.meta?.voice,
          configVoice: resolvedDefault,
        });
        const segSigs = (m?.segments || [])
          .map((s, sIdx) => {
            const segId = String(
              s?.id ??
                (s as any)?.uniqueId ??
                (s as any)?.uniquId ??
                `tab-${mIdx}-seg-${sIdx}`
            );
            const rawText = s?.text || (s?.texts && s.texts[0]?.displayText) || "";
            const [, spokenText] = parsePronunciationText(rawText);
            const segCa = s?.customAudio;
            const segCaSig = `${segCa?.id || ""}:${segCa?.src || ""}:${segCa?.duration || ""}`;
            return `${mIdx}:${tabVoice}:${segId}:${cleanSpokenText(spokenText)}:${segCaSig}`;
          })
          .join("|");
        return `${tabVoice}#${tabCaSig}#${segSigs}`;
      })
      .join("||");
  }, [manuscripts, defaultVoice]);

  const currentSegmentIndex = useMemo(() => {
    if (allSegments.length === 0) return -1;
    const idx = allSegments.findIndex(
      (s) => currentTime >= s.globalStart && currentTime < s.globalEnd
    );
    return idx !== -1 ? idx : allSegments.length - 1;
  }, [allSegments, currentTime]);

  const currentSegment =
    currentSegmentIndex >= 0 ? allSegments[currentSegmentIndex] : null;

  // Preload images, B-roll videos, top-right brand logo, and top-left channel logo
  useEffect(() => {
    let cancelled = false;
    const bump = () => {
      if (!cancelled) setAssetRevision((r) => r + 1);
    };

    const loadImg = (
      url: string,
      onDone: (img: HTMLImageElement | null) => void
    ) => {
      const img = new Image();
      if (!url.startsWith("data:")) {
        img.crossOrigin = "anonymous";
      }
      img.onload = () => onDone(img);
      img.onerror = () => {
        if (url.startsWith("data:")) {
          onDone(null);
          return;
        }
        const retry = new Image();
        retry.onload = () => onDone(retry);
        retry.onerror = () => onDone(null);
        retry.src = url;
      };
      img.src = url;
    };

    const preloadVideoWithFallback = (targetUrl: string) => {
      if (loadedVideosRef.current.has(targetUrl)) return;
      loadedVideosRef.current.set(targetUrl, null);
      const video = document.createElement("video");
      video.crossOrigin = "anonymous";
      video.muted = true;
      video.playsInline = true;
      video.loop = true;
      video.preload = "auto";
      video.src = targetUrl;
      const onReady = (readyVideo: HTMLVideoElement) => {
        loadedVideosRef.current.set(targetUrl, readyVideo);
        bump();
      };
      video.addEventListener("loadeddata", () => onReady(video), { once: true });
      video.addEventListener("canplay", () => onReady(video), { once: true });
      video.addEventListener(
        "error",
        () => {
          const fallback = document.createElement("video");
          fallback.muted = true;
          fallback.playsInline = true;
          fallback.loop = true;
          fallback.preload = "auto";
          fallback.src = targetUrl;
          fallback.addEventListener("loadeddata", () => onReady(fallback), { once: true });
          fallback.addEventListener(
            "error",
            () => {
              const proxiedUrl = buildMediaProxyUrl(targetUrl);
              if (!proxiedUrl) return;
              const proxiedVideo = document.createElement("video");
              proxiedVideo.muted = true;
              proxiedVideo.playsInline = true;
              proxiedVideo.loop = true;
              proxiedVideo.preload = "auto";
              proxiedVideo.src = proxiedUrl;
              proxiedVideo.addEventListener(
                "loadeddata",
                () => onReady(proxiedVideo),
                { once: true }
              );
              proxiedVideo.load();
            },
            { once: true }
          );
          fallback.load();
        },
        { once: true }
      );
      video.load();
    };

    for (const m of manuscripts || []) {
      for (const seg of m?.segments || []) {
        const media =
          getRenderedMedia(seg)[0] ??
          (!isVectorOrDataScene(seg) ? seg.mainMedia : undefined);
        const mediaUrl = getMediaAssetUrl(media);
        if (mediaUrl && !mediaUrl.startsWith("data:image/svg+xml")) {
          const isVideo =
            media?.type === "video" ||
            mediaUrl.includes(".mp4") ||
            mediaUrl.includes(".webm");

          if (isVideo) {
            preloadVideoWithFallback(mediaUrl);
            const mainPosterUrl =
              media && "posterUrl" in media && typeof media.posterUrl === "string"
                ? media.posterUrl.trim()
                : "";
            if (
              mainPosterUrl &&
              !mainPosterUrl.startsWith("data:image/svg+xml") &&
              !loadedImagesRef.current.has(mainPosterUrl)
            ) {
              loadedImagesRef.current.set(mainPosterUrl, null);
              loadImg(mainPosterUrl, (img) => {
                loadedImagesRef.current.set(mainPosterUrl, img);
                bump();
              });
            }
          } else if (!loadedImagesRef.current.has(mediaUrl)) {
            loadedImagesRef.current.set(mediaUrl, null);
            loadImg(mediaUrl, (img) => {
              loadedImagesRef.current.set(mediaUrl, img);
              bump();
            });
          }
        }
        const subAssets = seg.subBeatAssets || [];
        for (const sub of subAssets) {
          const subUrl = sub.url?.trim();
          if (!subUrl || subUrl.startsWith("data:image/svg+xml")) continue;
          const isSubVideo =
            sub.mediaType === "video" ||
            subUrl.includes(".mp4") ||
            subUrl.includes(".webm");
          if (isSubVideo) {
            preloadVideoWithFallback(subUrl);
          } else if (!loadedImagesRef.current.has(subUrl)) {
            loadedImagesRef.current.set(subUrl, null);
            loadImg(subUrl, (img) => {
              loadedImagesRef.current.set(subUrl, img);
              bump();
            });
          }

          const posterUrl = sub.posterUrl?.trim();
          if (
            posterUrl &&
            !posterUrl.startsWith("data:image/svg+xml") &&
            !loadedImagesRef.current.has(posterUrl)
          ) {
            loadedImagesRef.current.set(posterUrl, null);
            loadImg(posterUrl, (img) => {
              loadedImagesRef.current.set(posterUrl, img);
              bump();
            });
          }
        }
      }
    }

    for (const m of manuscripts || []) {
      for (const seg of m?.segments || []) {
        const sc = seg.scene;
        if (!sc || (sc.type !== "offline-map" && sc.type !== "layered-illustration")) {
          continue;
        }
        const sceneUrls = [sc.mediaUrl, sc.photoUrl, sc.secondaryMediaUrl].filter(
          (u): u is string =>
            typeof u === "string" &&
            u.trim().length > 0 &&
            !u.startsWith("data:image/svg+xml")
        );
        for (const sUrl of sceneUrls) {
          if (!loadedImagesRef.current.has(sUrl)) {
            loadedImagesRef.current.set(sUrl, null);
            loadImg(sUrl, (img) => {
              loadedImagesRef.current.set(sUrl, img);
              bump();
            });
          }
        }
      }
    }

    const brandLogoUrl = playerConfig?.logo?.trim();
    if (brandLogoUrl) {
      loadImg(brandLogoUrl, (img) => {
        brandLogoImageRef.current = img;
        bump();
      });
    } else {
      brandLogoImageRef.current = null;
    }

    const channelLogoUrl =
      playerConfig?.channelLogoUrl?.trim() ||
      motionConfig.editorialTheme.channelBranding.logoUrl;
    if (channelLogoUrl) {
      loadImg(channelLogoUrl, (img) => {
        channelLogoImageRef.current = img;
        bump();
      });
    } else {
      channelLogoImageRef.current = null;
    }

    return () => {
      cancelled = true;
    };
  }, [manuscripts, playerConfig?.logo, playerConfig?.channelLogoUrl]);

  const activeVideoUrlsSig = useMemo(() => {
    if (!currentSegment) return "";
    const urls = new Set<string>();
    const activeMedia =
      getRenderedMedia(currentSegment)[0] ??
      (!isVectorOrDataScene(currentSegment) ? currentSegment.mainMedia : undefined);
    const activeUrl = getMediaAssetUrl(activeMedia);
    if (
      activeUrl &&
      (activeMedia?.type === "video" ||
        activeUrl.includes(".mp4") ||
        activeUrl.includes(".webm"))
    ) {
      urls.add(activeUrl);
    }
    const subBeat = resolveSubBeatState(
      currentSegment,
      Math.max(0, currentTime - currentSegment.globalStart),
      { durationSec: Math.max(0.1, currentSegment.globalEnd - currentSegment.globalStart) }
    );
    if (
      subBeat.primaryAsset &&
      (subBeat.primaryAsset.mediaType === "video" ||
        subBeat.primaryAsset.url.includes(".mp4") ||
        subBeat.primaryAsset.url.includes(".webm"))
    ) {
      urls.add(subBeat.primaryAsset.url);
    }
    if (
      subBeat.mode === "2-up-split" &&
      subBeat.secondaryAsset &&
      (subBeat.secondaryAsset.mediaType === "video" ||
        subBeat.secondaryAsset.url.includes(".mp4") ||
        subBeat.secondaryAsset.url.includes(".webm"))
    ) {
      urls.add(subBeat.secondaryAsset.url);
    }
    return Array.from(urls).join("|");
  }, [currentSegment, currentTime]);

  // Keep active B-roll & sub-beat <video> elements playing smoothly during preview playback
  useEffect(() => {
    const activeSet = new Set(activeVideoUrlsSig ? activeVideoUrlsSig.split("|") : []);

    loadedVideosRef.current.forEach((vid, url) => {
      if (!vid) return;
      if (isPlaying && activeSet.has(url)) {
        vid.play().catch(() => {});
      } else {
        vid.pause();
      }
    });
  }, [isPlaying, activeVideoUrlsSig, assetRevision]);

  // Cleanup owned custom-audio object URLs on unmount
  useEffect(() => {
    return () => {
      for (const url of ownedCustomAudioUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      ownedCustomAudioUrlsRef.current = [];
    };
  }, []);

  // Preload custom voiceovers + Edge-TTS speech, decode AudioBuffer durations, and propagate to unified timeline
  useEffect(() => {
    let isCancelled = false;
    const createdUrls: string[] = [];

    const revokeCreatedUrls = (urls: string[]) => {
      for (const url of urls) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
    };

    const preloadAllTts = async () => {
      const measuredBuffers: Record<string, AudioBufferLike> = {};
      const nextTtsBatch: Record<string, TtsSpeechData> = {};
      const nextTabCustomSrcMap: Record<number, { trackKey: string; src: string }> = {};
      const nextSegCustomSrcMap: Record<string, string> = {};
      const safeManuscripts = manuscripts || [];

      for (let mIdx = 0; mIdx < safeManuscripts.length; mIdx++) {
        const m = safeManuscripts[mIdx];
        if (!m) continue;
        const tabVoice = resolveEffectiveVoice({
          manuscriptVoice: m.meta?.voice,
          configVoice: defaultVoice,
        });

        const tabCustom = m.meta?.customAudio;
        const hasTabOverride = hasCustomAudioOverride(tabCustom);
        if (hasTabOverride && tabCustom) {
          const resolvedTab = await resolveCustomAudioToBlobAndBuffer(tabCustom);
          if (isCancelled) {
            revokeCreatedUrls(createdUrls);
            return;
          }
          const trackKey = `tab:${mIdx}:${tabCustom.id || tabCustom.src || "custom"}`;
          if (resolvedTab?.blob) {
            const url = URL.createObjectURL(resolvedTab.blob);
            createdUrls.push(url);
            nextTabCustomSrcMap[mIdx] = { trackKey, src: url };
          } else if (tabCustom.src) {
            nextTabCustomSrcMap[mIdx] = { trackKey, src: tabCustom.src };
          }
          if (resolvedTab?.buffer && resolvedTab.buffer.duration > 0) {
            measuredBuffers[getTabCustomAudioLookupKey(mIdx)] = resolvedTab.buffer;
          }
        }

        for (let sIdx = 0; sIdx < (m.segments || []).length; sIdx++) {
          const seg = m.segments[sIdx];
          if (!seg) continue;

          const segId = String(
            seg.id ??
              (seg as any)?.uniqueId ??
              (seg as any)?.uniquId ??
              `tab-${mIdx}-seg-${sIdx}`
          );
          const scopedKey = `${mIdx}:${segId}`;

          if (hasCustomAudioOverride(seg.customAudio)) {
            const resolvedSeg = await resolveCustomAudioToBlobAndBuffer(seg.customAudio);
            if (isCancelled) {
              revokeCreatedUrls(createdUrls);
              return;
            }
            if (resolvedSeg?.blob) {
              const url = URL.createObjectURL(resolvedSeg.blob);
              createdUrls.push(url);
              nextSegCustomSrcMap[scopedKey] = url;
            } else if (seg.customAudio?.src) {
              nextSegCustomSrcMap[scopedKey] = seg.customAudio.src;
            }
            if (resolvedSeg?.buffer && resolvedSeg.buffer.duration > 0) {
              measuredBuffers[scopedKey] = resolvedSeg.buffer;
              if (!(segId in measuredBuffers)) {
                measuredBuffers[segId] = resolvedSeg.buffer;
              }
            }
            continue;
          }

          // Tab-level recorded voiceover overrides TTS for uncovered segments
          if (hasTabOverride) {
            continue;
          }

          const rawText = seg.text || (seg.texts && seg.texts[0]?.displayText) || "";
          const parsedSpeech = parsePronunciationStructured(rawText);
          const hasPhoneticHints = parsedSpeech.displayToSpokenMap.some(
            (m) => m.hasPronunciationHint
          );
          const clean = cleanSpokenText(parsedSpeech.spokenText);
          if (!clean) continue;

          try {
            const data = await fetchEdgeTts(clean, tabVoice);
            if (isCancelled) {
              revokeCreatedUrls(createdUrls);
              return;
            }
            if (data.audioBase64) {
              const buffer = await decodeAndCacheTtsAudioBuffer(clean, {
                ...data,
                voice: tabVoice,
              });
              if (isCancelled) {
                revokeCreatedUrls(createdUrls);
                return;
              }
              const effectiveDuration =
                buffer && buffer.duration > 0 ? buffer.duration : data.durationSec || 0;
              const alignedSpeechData: TtsSpeechData = hasPhoneticHints
                ? {
                    ...data,
                    words: alignTimedWordsToDisplay(
                      parsedSpeech.displayText,
                      data.alignment?.words?.length ? data.alignment.words : data.words,
                      effectiveDuration,
                      {
                        displayToSpokenMap: parsedSpeech.displayToSpokenMap,
                        spokenText: parsedSpeech.spokenText,
                      }
                    ),
                    alignment: data.alignment
                      ? {
                          ...data.alignment,
                          words: alignTimedWordsToDisplay(
                            parsedSpeech.displayText,
                            data.alignment.words,
                            effectiveDuration,
                            {
                              displayToSpokenMap: parsedSpeech.displayToSpokenMap,
                              spokenText: parsedSpeech.spokenText,
                            }
                          ).map((w) => ({
                            word: w.text,
                            start: w.offsetSec,
                            end: w.offsetSec + w.durationSec,
                            confidence: 0.9,
                          })),
                        }
                      : undefined,
                  }
                : data;

              nextTtsBatch[scopedKey] = alignedSpeechData;
              if (!(segId in nextTtsBatch)) {
                nextTtsBatch[segId] = alignedSpeechData;
              }
              if (data.fallbackUsed && data.providerUsed === "kokoro") {
                setTtsNotice({
                  type: "fallback",
                  message:
                    data.fallbackReason ||
                    "Edge TTS indisponible — bascule locale vers Kokoro-82M.",
                });
              } else if (!data.fallbackUsed) {
                setTtsNotice(null);
              }
              if (buffer && buffer.duration > 0) {
                measuredBuffers[scopedKey] = buffer;
                if (!(segId in measuredBuffers)) {
                  measuredBuffers[segId] = buffer;
                }
              }
            }
          } catch (err) {
            if (err instanceof TtsUnavailableError) {
              setTtsNotice({
                type: "degraded",
                message: err.message,
              });
              if (err.edgeCircuitOpen) {
                break;
              }
              continue;
            }
            console.warn(
              `[VideofyPlayer] Preload TTS failed for segment ${scopedKey}:`,
              err
            );
          }
        }
      }

      if (isCancelled) {
        revokeCreatedUrls(createdUrls);
        return;
      }

      revokeCreatedUrls(ownedCustomAudioUrlsRef.current);
      ownedCustomAudioUrlsRef.current = createdUrls;
      setTabCustomSrcMap(nextTabCustomSrcMap);
      setSegCustomSrcMap(nextSegCustomSrcMap);

      if (Object.keys(nextTtsBatch).length > 0) {
        setTtsMap((prev) => ({ ...prev, ...nextTtsBatch }));
      }
      if (Object.keys(measuredBuffers).length > 0) {
        setAudioBufferMap((prev) => ({ ...prev, ...measuredBuffers }));
        onAudioBuffersMeasured?.(measuredBuffers);
      }
    };

    preloadAllTts();
    return () => {
      isCancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spokenSegmentsSignature]);

  // Unified deterministic Canvas frame rendering via shared `renderFrameAtTime`
  useEffect(() => {
    const canvas = canvasRef.current;
    const cache = sceneCacheRef.current;
    if (!canvas || !cache) return;

    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const resolveSpeechWords = (lookupKey: string, speech: TtsSpeechData | null | undefined): TtsWord[] | undefined => {
      if (!speech) return undefined;
      const measuredDuration = audioBufferMap[lookupKey]?.duration;
      if (speech.alignment?.words?.length) {
        const effectiveAlignment =
          typeof measuredDuration === "number" &&
          measuredDuration > 0 &&
          Math.abs(speech.alignment.audioDuration - measuredDuration) > 0.02
            ? rescaleSegmentAudioAlignment(speech.alignment, measuredDuration)
            : speech.alignment;
        return wordCuesToTimedWords(effectiveAlignment.words);
      }
      return speech.words?.length ? speech.words : undefined;
    };

    const wordsRecord: Record<string, TtsWord[]> = {};
    Object.entries(ttsMap).forEach(([key, speech]) => {
      const resolved = resolveSpeechWords(key, speech);
      if (resolved?.length) {
        wordsRecord[key] = resolved;
      }
    });
    if (currentSegment && currentSpeech) {
      const segId = String(
        currentSegment.id ??
          currentSegment.uniqueId ??
          currentSegment.uniquId ??
          "seg-0"
      );
      const scopedKey = `${currentSegment.manuscriptIndex}:${segId}`;
      const resolved = resolveSpeechWords(scopedKey, currentSpeech);
      if (resolved?.length) {
        if (!wordsRecord[scopedKey]) wordsRecord[scopedKey] = resolved;
        if (!wordsRecord[segId]) wordsRecord[segId] = resolved;
      }
    }

    const timeJump = Math.abs(currentTime - lastRenderedTimeRef.current);
    if (
      currentSegmentIndex !== lastRenderedSegIdxRef.current &&
      lastRenderedSegIdxRef.current >= 0 &&
      timeJump < 0.5
    ) {
      if (!outgoingCanvasRef.current) {
        outgoingCanvasRef.current = document.createElement("canvas");
      }
      const out = outgoingCanvasRef.current;
      if (out.width !== width || out.height !== height) {
        out.width = width;
        out.height = height;
      }
      const outCtx = out.getContext("2d", { alpha: false });
      if (outCtx) {
        outCtx.drawImage(canvas, 0, 0, width, height);
      }
    } else if (timeJump >= 0.5 && outgoingCanvasRef.current) {
      const outCtx = outgoingCanvasRef.current.getContext("2d", { alpha: false });
      outCtx?.clearRect(0, 0, width, height);
    }

    lastRenderedSegIdxRef.current = currentSegmentIndex;
    lastRenderedTimeRef.current = currentTime;

    const safeRenderTime = clampPreviewTimestamp(currentTime, totalDuration);
    renderFrameAtTime(ctx, {
      timeSec: safeRenderTime,
      manuscripts: rawTimeline.manuscripts,
      timelineSpec,
      width,
      height,
      fps: DEFAULT_RENDER_FPS,
      playerConfig,
      showLogo: !disabledLogo,
      ttsWordsBySegment: wordsRecord,
      loadedImages: loadedImagesRef.current,
      loadedVideos: loadedVideosRef.current,
      brandLogoImage: brandLogoImageRef.current,
      channelLogoImage: channelLogoImageRef.current,
      sceneCache: cache,
      outgoingCanvas: outgoingCanvasRef.current,
      syncVideoElementTime: !isPlaying,
    });
  }, [
    currentTime,
    totalDuration,
    currentSegmentIndex,
    currentSegment,
    currentSpeech,
    rawTimeline.manuscripts,
    timelineSpec,
    width,
    height,
    playerConfig,
    disabledLogo,
    ttsMap,
    audioBufferMap,
    assetRevision,
    isPlaying,
  ]);

  // Reset playback clock to 0 when switching editions; clamp away from tail frame on refresh/duration changes
  useEffect(() => {
    setIsPlaying(false);
    currentSegmentIdRef.current = null;
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      try {
        ttsAudioRef.current.currentTime = 0;
      } catch {
        // ignore
      }
    }
    setCurrentTime(0);
  }, [editionKey]);

  useEffect(() => {
    setCurrentTime((prev) => clampPreviewTimestamp(prev, totalDuration));
  }, [refreshKey, totalDuration]);

  // The narration element is the preview clock while speech is playing.
  useEffect(() => {
    if (!isPlaying) {
      lastTimestampRef.current = null;
      return;
    }

    const timer = window.setInterval(() => {
      const now = performance.now();
      const delta =
        lastTimestampRef.current === null
          ? 0
          : (now - lastTimestampRef.current) / 1000;
      lastTimestampRef.current = now;
      setCurrentTime((previousTime) => {
        const segment = allSegments.find(
          (item) => previousTime >= item.globalStart && previousTime < item.globalEnd
        );
        const narration = ttsAudioRef.current;
        const audioClockTime =
          voice &&
          !isMuted &&
          segment &&
          narration &&
          !narration.paused &&
          narration.readyState >= 2
            ? activeTrackStartRef.current + narration.currentTime
            : previousTime + delta;
        if (audioClockTime >= totalDuration) {
          setIsPlaying(false);
          return clampPreviewTimestamp(totalDuration, totalDuration);
        }
        return audioClockTime;
      });
    }, 30);

    return () => window.clearInterval(timer);
  }, [allSegments, isMuted, isPlaying, totalDuration, voice]);

  // Custom voiceover + Edge-TTS audio playback & synchronization
  useEffect(() => {
    if (!ttsAudioRef.current) return;

    if (!isPlaying || isMuted || !voice) {
      ttsAudioRef.current.pause();
      return;
    }

    if (!currentSegment) return;

    const segId = String(
      currentSegment.id ??
        (currentSegment as any).uniqueId ??
        (currentSegment as any).uniquId ??
        "seg-0"
    );
    const scopedSegKey = `${currentSegment.manuscriptIndex}:${segId}`;
    const segCustomSrc =
      segCustomSrcMap[scopedSegKey] ||
      (hasCustomAudioOverride(currentSegment.customAudio)
        ? currentSegment.customAudio?.src
        : undefined);
    const tabCustomEntry = tabCustomSrcMap[currentSegment.manuscriptIndex];
    const hasTabOverride = Boolean(
      !segCustomSrc &&
        (tabCustomEntry?.src ||
          hasCustomAudioOverride(
            manuscripts?.[currentSegment.manuscriptIndex]?.meta?.customAudio
          ))
    );

    if (segCustomSrc) {
      const trackKey = `seg:${scopedSegKey}:${segCustomSrc}`;
      activeTrackStartRef.current = currentSegment.globalStart;
      if (currentSegmentIdRef.current !== trackKey) {
        currentSegmentIdRef.current = trackKey;
        setCurrentSpeech(null);
        ttsAudioRef.current.src = segCustomSrc;
        ttsAudioRef.current.currentTime = Math.max(
          0,
          currentTime - currentSegment.globalStart
        );
        ttsAudioRef.current.play().catch(() => {});
      } else if (ttsAudioRef.current.paused) {
        ttsAudioRef.current.play().catch(() => {});
      }
      return;
    }

    if (hasTabOverride) {
      const tabStart =
        tabStartMap[currentSegment.manuscriptIndex] ?? currentSegment.globalStart;
      const trackSrc =
        tabCustomEntry?.src ||
        manuscripts?.[currentSegment.manuscriptIndex]?.meta?.customAudio?.src;
      const trackKey =
        tabCustomEntry?.trackKey ||
        `tab:${currentSegment.manuscriptIndex}:${trackSrc || "custom"}`;
      activeTrackStartRef.current = tabStart;

      if (trackSrc && currentSegmentIdRef.current !== trackKey) {
        currentSegmentIdRef.current = trackKey;
        setCurrentSpeech(null);
        ttsAudioRef.current.src = trackSrc;
        ttsAudioRef.current.currentTime = Math.max(0, currentTime - tabStart);
        ttsAudioRef.current.play().catch(() => {});
      } else if (trackSrc && ttsAudioRef.current.paused) {
        ttsAudioRef.current.play().catch(() => {});
      }
      return;
    }

    const speechData = ttsMap[scopedSegKey] || ttsMap[segId];
    activeTrackStartRef.current = currentSegment.globalStart;

    const currentSegId = scopedSegKey;
    if (currentSegmentIdRef.current !== currentSegId) {
      currentSegmentIdRef.current = currentSegId;

      if (speechData && speechData.audioBase64) {
        setCurrentSpeech(speechData);
        ttsAudioRef.current.src = speechData.audioBase64;
        const relTime = Math.max(0, currentTime - currentSegment.globalStart);
        ttsAudioRef.current.currentTime = relTime;
        ttsAudioRef.current.play().catch(() => {});
      } else {
        const rawText =
          currentSegment.text ||
          (currentSegment.texts && currentSegment.texts[0]?.displayText) ||
          "";
        const parsedSpeech = parsePronunciationStructured(rawText);
        const hasPhoneticHints = parsedSpeech.displayToSpokenMap.some(
          (m) => m.hasPronunciationHint
        );
        const clean = cleanSpokenText(parsedSpeech.spokenText);
        if (clean) {
          const segVoice = resolveEffectiveVoice({
            manuscriptVoice: manuscripts?.[currentSegment.manuscriptIndex]?.meta?.voice,
            configVoice: defaultVoice,
          });
          fetchEdgeTts(clean, segVoice)
            .then(async (data) => {
              if (data.audioBase64 && ttsAudioRef.current) {
                const buffer = await decodeAndCacheTtsAudioBuffer(clean, {
                  ...data,
                  voice: segVoice,
                });
                const effectiveDuration =
                  buffer && buffer.duration > 0 ? buffer.duration : data.durationSec || 0;
                const alignedSpeechData: TtsSpeechData = hasPhoneticHints
                  ? {
                      ...data,
                      words: alignTimedWordsToDisplay(
                        parsedSpeech.displayText,
                        data.alignment?.words?.length ? data.alignment.words : data.words,
                        effectiveDuration,
                        {
                          displayToSpokenMap: parsedSpeech.displayToSpokenMap,
                          spokenText: parsedSpeech.spokenText,
                        }
                      ),
                    }
                  : data;
                setTtsMap((prev) => ({
                  ...prev,
                  [scopedSegKey]: alignedSpeechData,
                  [segId]: alignedSpeechData,
                }));
                setCurrentSpeech(alignedSpeechData);
                if (data.fallbackUsed && data.providerUsed === "kokoro") {
                  setTtsNotice({
                    type: "fallback",
                    message:
                      data.fallbackReason ||
                      "Edge TTS indisponible — bascule locale vers Kokoro-82M.",
                  });
                } else if (!data.fallbackUsed) {
                  setTtsNotice(null);
                }
                ttsAudioRef.current.src = data.audioBase64;
                const relTime = Math.max(0, currentTime - currentSegment.globalStart);
                ttsAudioRef.current.currentTime = relTime;
                ttsAudioRef.current.play().catch(() => {});
                if (buffer && buffer.duration > 0) {
                  const update = { [scopedSegKey]: buffer, [segId]: buffer };
                  setAudioBufferMap((prev) => ({ ...prev, ...update }));
                  onAudioBuffersMeasured?.(update);
                }
              }
            })
            .catch((err) => {
              if (err instanceof TtsUnavailableError) {
                setTtsNotice({
                  type: "degraded",
                  message: err.message,
                });
                return;
              }
              console.warn(
                `[VideofyPlayer] On-demand TTS failed for segment ${scopedSegKey}:`,
                err
              );
            });
        }
      }
    } else if (
      ttsAudioRef.current.paused &&
      speechData &&
      speechData.audioBase64
    ) {
      ttsAudioRef.current.play().catch(() => {});
    }
  }, [
    isPlaying,
    isMuted,
    voice,
    currentSegment,
    ttsMap,
    segCustomSrcMap,
    tabCustomSrcMap,
    tabStartMap,
    manuscripts,
    onAudioBuffersMeasured,
  ]);

  useEffect(() => {
    const musicElement = bgMusicRef.current;
    if (!musicElement) return;

    try {
      let audioContext = musicAudioContextRef.current;
      let source = musicSourceNodeRef.current;
      let gain = musicGainNodeRef.current;
      if (!audioContext || !source || !gain) {
        const AudioContextClass =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        audioContext = new AudioContextClass();
        source = audioContext.createMediaElementSource(musicElement);
        gain = audioContext.createGain();
        musicAudioContextRef.current = audioContext;
        musicSourceNodeRef.current = source;
        musicGainNodeRef.current = gain;
      }
      source.connect(gain);
      gain.connect(audioContext.destination);
      musicElement.volume = 1;
    } catch (err) {
      console.warn("[VideofyPlayer] Music gain setup failed:", err);
    }

    return () => {
      musicSourceNodeRef.current?.disconnect();
      musicGainNodeRef.current?.disconnect();
    };
  }, [playerConfig?.backgroundMusic]);

  // Sync background music with audio ducking when TTS is talking
  useEffect(() => {
    if (!bgMusicRef.current) return;
    if (isPlaying && backgroundMusic && !isMuted) {
      const audioContext = musicAudioContextRef.current;
      const gain = musicGainNodeRef.current?.gain;
      if (audioContext && gain) {
        void audioContext.resume();
        const baseVol = playerConfig?.backgroundMusicVolume ?? 0.35;
        const ducking = motionConfig.ducking;
        const speaking = voice && isVoiceSpeaking;
        const targetVolume = Math.max(
          baseVol * (speaking ? ducking.duckLevel : ducking.restoreLevel),
          0.0001
        );
        const now = audioContext.currentTime;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(Math.max(gain.value, 0.0001), now);
        gain.exponentialRampToValueAtTime(
          targetVolume,
          now + (speaking ? ducking.rampDownSeconds : ducking.rampUpSeconds)
        );
      }
      bgMusicRef.current.play().catch(() => {});
    } else {
      bgMusicRef.current.pause();
    }
  }, [
    isPlaying,
    backgroundMusic,
    isMuted,
    voice,
    isVoiceSpeaking,
    playerConfig?.backgroundMusicVolume,
  ]);

  const togglePlay = () => {
    const tailFloor = clampPreviewTimestamp(totalDuration, totalDuration);
    if (totalDuration > 0 && currentTime >= tailFloor - 0.01) {
      currentSegmentIdRef.current = null;
      if (ttsAudioRef.current) {
        ttsAudioRef.current.pause();
        ttsAudioRef.current.currentTime = 0;
      }
      setCurrentTime(0);
      setIsPlaying(true);
      return;
    }

    if (isPlaying && ttsAudioRef.current) {
      ttsAudioRef.current.pause();
    }
    setIsPlaying(!isPlaying);
  };

  const seek = (time: number) => {
    const clamped = clampPreviewTimestamp(time, totalDuration);
    setCurrentTime(clamped);

    const targetSeg = allSegments.find(
      (item) => clamped >= item.globalStart && clamped < item.globalEnd
    );
    if (targetSeg && ttsAudioRef.current) {
      const segId = String(
        targetSeg.id ??
          (targetSeg as any).uniqueId ??
          (targetSeg as any).uniquId ??
          "seg-0"
      );
      const scopedSegKey = `${targetSeg.manuscriptIndex}:${segId}`;
      const isSegCustom = Boolean(
        segCustomSrcMap[scopedSegKey] || hasCustomAudioOverride(targetSeg.customAudio)
      );
      const isTabCustom = Boolean(
        !isSegCustom &&
          (tabCustomSrcMap[targetSeg.manuscriptIndex]?.src ||
            hasCustomAudioOverride(
              manuscripts?.[targetSeg.manuscriptIndex]?.meta?.customAudio
            ))
      );
      const trackStart = isTabCustom
        ? tabStartMap[targetSeg.manuscriptIndex] ?? targetSeg.globalStart
        : targetSeg.globalStart;
      activeTrackStartRef.current = trackStart;
      const relTime = Math.max(0, clamped - trackStart);
      try {
        ttsAudioRef.current.currentTime = relTime;
      } catch {
        // audio element may still be buffering
      }
    }
  };

  const formatTime = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const remainingSecs = Math.floor(secs % 60);
    return `${mins.toString().padStart(2, "0")}:${remainingSecs
      .toString()
      .padStart(2, "0")}`;
  };

  return (
    <div
      className="relative flex flex-col items-center justify-center bg-black overflow-hidden select-none rounded-xl shadow-2xl"
      style={style}
    >
      {/* Background audio tracks */}
      {playerConfig?.backgroundMusic && (
        <audio
          ref={bgMusicRef}
          src={playerConfig.backgroundMusic}
          loop
          preload="none"
        />
      )}

      {/* Pro Edge-TTS Audio Narration Track */}
      <audio
        ref={ttsAudioRef}
        preload="auto"
        className="hidden"
        onPlay={() => setIsVoiceSpeaking(true)}
        onPause={() => setIsVoiceSpeaking(false)}
        onEnded={() => {
          setIsVoiceSpeaking(false);
        }}
        onTimeUpdate={() => {
          const audio = ttsAudioRef.current;
          if (!audio || !voice || isMuted || audio.paused) return;
          const nextTime = activeTrackStartRef.current + audio.currentTime;
          if (totalDuration > 0 && nextTime >= totalDuration) {
            setIsPlaying(false);
            setCurrentTime(clampPreviewTimestamp(totalDuration, totalDuration));
          } else {
            setCurrentTime(nextTime);
          }
        }}
      />

      {/* Unified Deterministic Canvas 2D Stage (100% parity with export) */}
      <div className="relative w-full h-full overflow-hidden flex items-center justify-center">
        <canvas
          ref={canvasRef}
          width={width}
          height={height}
          className="w-full h-full object-contain pointer-events-none select-none block"
        />
        {ttsNotice && (
          <div
            role="status"
            aria-live="polite"
            className={`absolute top-2.5 left-3 right-3 z-30 rounded-lg px-3 py-1.5 text-[11px] font-medium backdrop-blur-md border ${
              ttsNotice.type === "degraded"
                ? "bg-amber-950/85 border-amber-500/60 text-amber-100"
                : "bg-slate-900/80 border-slate-500/50 text-slate-100"
            }`}
          >
            {ttsNotice.message}
          </div>
        )}
      </div>

      {/* Floating Bottom Control Bar */}
      <div className="absolute bottom-2 left-3 right-3 z-30 flex items-center justify-between bg-black/60 hover:bg-black/80 backdrop-blur-md rounded-lg px-3 py-1.5 text-white transition-all text-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="hover:text-blue-400 p-1 cursor-pointer transition-colors"
            title={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? (
              <PauseOutlined className="text-base" />
            ) : (
              <CaretRightOutlined className="text-base" />
            )}
          </button>
          <button
            type="button"
            onClick={() => seek(0)}
            className="hover:text-blue-400 p-1 cursor-pointer transition-colors"
            title="Recommencer la vidéo"
          >
            <ReloadOutlined />
          </button>
          <span className="font-mono text-[11px] text-gray-300">
            {formatTime(currentTime)} / {formatTime(totalDuration)}
          </span>
        </div>

        {/* Progress Scrubber */}
        <div className="flex-1 mx-3 flex items-center">
          <input
            type="range"
            min={0}
            max={totalDuration || 1}
            step={0.05}
            value={currentTime}
            onChange={(e) => seek(parseFloat(e.target.value))}
            className="w-full h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-blue-500"
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setInternalMuted(!isMuted)}
            disabled={isMuteControlled}
            className={`p-1 cursor-pointer ${
              isMuted ? "text-red-400" : "text-gray-300 hover:text-white"
            }`}
            title={
              isMuteControlled
                ? "Son coupé depuis les bascules d'aperçu"
                : isMuted
                  ? "Activer le son"
                  : "Couper le son"
            }
          >
            <SoundOutlined />
          </button>
        </div>
      </div>
    </div>
  );
};

export default VideofyPlayer;
