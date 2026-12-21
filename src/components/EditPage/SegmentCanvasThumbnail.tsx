import React, { FC, useEffect, useMemo, useRef, useState } from "react";
import { createSceneGeometryCache } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { buildTimelineSpecFromManuscripts } from "@/scenes/renderSpec";
import type { SceneGeometryCache } from "@/scenes/types";
import { useGlobalState } from "@/state/globalState";
import type { ProcessedManuscript, SegmentType, Tab } from "@/types";

interface SegmentCanvasThumbnailProps {
  segment?: SegmentType | null;
  tab?: Tab;
  forceProceduralFallback?: boolean;
  posterUrl?: string;
  className?: string;
}

const THUMB_WIDTH = 270;
const THUMB_HEIGHT = 480;

export const SegmentCanvasThumbnail: FC<SegmentCanvasThumbnailProps> = ({
  segment,
  tab,
  forceProceduralFallback = false,
  posterUrl,
  className = "w-full h-full object-cover block",
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneCacheRef = useRef<SceneGeometryCache | null>(null);
  if (!sceneCacheRef.current) {
    sceneCacheRef.current = createSceneGeometryCache();
  }

  const { config } = useGlobalState();
  const playerConfig = config?.config?.player;
  const [loadedImageTick, setLoadedImageTick] = useState(0);
  const loadedImagesRef = useRef<Map<string, HTMLImageElement | null>>(new Map());

  const candidateImageUrl = useMemo(() => {
    if (posterUrl && posterUrl.trim() && !posterUrl.startsWith("data:image/svg+xml")) {
      return posterUrl.trim();
    }
    if (
      segment?.scene &&
      "mediaUrl" in segment.scene &&
      typeof segment.scene.mediaUrl === "string" &&
      segment.scene.mediaUrl.trim()
    ) {
      return segment.scene.mediaUrl.trim();
    }
    if (
      !forceProceduralFallback &&
      segment?.mainMedia?.type === "image" &&
      segment.mainMedia.url?.trim()
    ) {
      return segment.mainMedia.url.trim();
    }
    return undefined;
  }, [forceProceduralFallback, posterUrl, segment]);

  useEffect(() => {
    if (!candidateImageUrl) return;
    const cache = loadedImagesRef.current;
    if (cache.has(candidateImageUrl)) return;

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      cache.set(candidateImageUrl, img);
      setLoadedImageTick((t) => t + 1);
    };
    img.onerror = () => {
      if (cancelled) return;
      cache.set(candidateImageUrl, null);
    };
    img.src = candidateImageUrl;

    return () => {
      cancelled = true;
    };
  }, [candidateImageUrl]);

  const syntheticManuscript = useMemo<ProcessedManuscript>(() => {
    const rawSeg = segment || ({
      id: "preview-empty",
      text: tab?.manuscript?.meta?.title || "Édition d'actualité",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "none",
      graphicMode: "auto",
    } as SegmentType);

    const rawDuration =
      typeof rawSeg.audioDuration === "number" && rawSeg.audioDuration > 0.2
        ? rawSeg.audioDuration
        : typeof rawSeg.start === "number" &&
            typeof rawSeg.end === "number" &&
            rawSeg.end - rawSeg.start > 0.2
          ? rawSeg.end - rawSeg.start
          : 5;

    const shouldStripVideo =
      forceProceduralFallback || rawSeg.mainMedia?.type === "video";

    const previewSegment: SegmentType = {
      ...rawSeg,
      start: 0,
      end: rawDuration,
      audioDuration: rawDuration,
      ...(shouldStripVideo
        ? {
            mainMedia:
              posterUrl && posterUrl.trim()
                ? {
                    type: "image",
                    url: posterUrl.trim(),
                    imageAsset: {
                      id: `poster-${String(rawSeg.id || "preview")}`,
                      size: { width: 1080, height: 1920 },
                      url: posterUrl.trim(),
                    },
                    source:
                      rawSeg.mainMedia && "source" in rawSeg.mainMedia
                        ? rawSeg.mainMedia.source
                        : undefined,
                    license:
                      rawSeg.mainMedia && "license" in rawSeg.mainMedia
                        ? rawSeg.mainMedia.license
                        : undefined,
                  }
                : undefined,
            images: [],
            subBeatAssets: undefined,
          }
        : {}),
    };

    const meta = tab?.manuscript?.meta || {
      title: rawSeg.text?.slice(0, 72) || "Édition vidéo",
      pubdate: "",
      byline: "",
    };

    return {
      meta,
      segments: [previewSegment],
    };
  }, [forceProceduralFallback, posterUrl, segment, tab]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const seg = syntheticManuscript.segments[0];
    const duration =
      typeof seg?.end === "number" && seg.end > 0.2 ? seg.end : 5;
    const timeSec = Math.max(0.1, duration * 0.35);

    try {
      const { timelineSpec } = buildTimelineSpecFromManuscripts([
        syntheticManuscript,
      ]);
      renderFrameAtTime(ctx, {
        timeSec,
        manuscripts: [syntheticManuscript],
        timelineSpec,
        width: THUMB_WIDTH,
        height: THUMB_HEIGHT,
        fps: 30,
        playerConfig,
        showLogo: false,
        loadedImages: loadedImagesRef.current,
        sceneCache: sceneCacheRef.current!,
        syncVideoElementTime: false,
      });
    } catch {
      const grad = ctx.createLinearGradient(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
      grad.addColorStop(0, "#0f172a");
      grad.addColorStop(1, "#1e293b");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.font = "bold 18px sans-serif";
      ctx.fillText("Édition Studio", 20, THUMB_HEIGHT / 2);
    }
  }, [loadedImageTick, playerConfig, syntheticManuscript]);

  return (
    <canvas
      ref={canvasRef}
      width={THUMB_WIDTH}
      height={THUMB_HEIGHT}
      className={className}
      aria-label="Aperçu Canvas de la scène"
    />
  );
};

export default SegmentCanvasThumbnail;
