import React, { useEffect, useRef, useState } from "react";
import {
  motionConfig,
  resolveEditorialStylePresetId,
  type MotionPreset,
} from "@/config/motionConfig";
import type { TimedWord } from "@/lib/wordHighlight";
import {
  drawBroadcastTvChrome,
  drawSameStoryCutComposite,
  drawStoryWipeTransition,
  getCachedChannelLogo,
  type SegmentTransitionState,
} from "@/scenes/kineticTypography";
import {
  buildSceneRenderContext,
  createSceneGeometryCache,
  renderBroadcastOverlayChrome,
  renderVisualSceneFrame,
} from "@/scenes/registry";
import type {
  BroadcastNewsCategory,
  EditorialBeats,
  NewsCategory,
  NewsSceneSpec,
  SceneGeometryCache,
} from "@/scenes/types";
import type { PlayerConfig, SegmentType } from "@/types";

export interface SceneCanvasLayerProps {
  segmentId: string;
  segment: SegmentType;
  spec: NewsSceneSpec | null;
  width: number;
  height: number;
  currentTime: number;
  segmentStart: number;
  segmentEnd: number;
  cleanCaption: string;
  words?: TimedWord[];
  motionPreset?: MotionPreset;
  playerConfig?: PlayerConfig;
  category?: BroadcastNewsCategory | NewsCategory;
  storyNumber?: number;
  sourceDate?: string;
  editorialBeats?: EditorialBeats;
  transitionState?: SegmentTransitionState;
  showChannelLogo?: boolean;
  channelLogoUrl?: string;
  className?: string;
}

export const SceneCanvasLayer: React.FC<SceneCanvasLayerProps> = ({
  segmentId,
  segment,
  spec,
  width,
  height,
  currentTime,
  segmentStart,
  segmentEnd,
  cleanCaption,
  words,
  motionPreset,
  playerConfig,
  category,
  storyNumber,
  sourceDate,
  editorialBeats,
  transitionState,
  showChannelLogo = true,
  channelLogoUrl,
  className = "",
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<SceneGeometryCache | null>(null);
  const prevSegmentIdRef = useRef<string | null>(null);
  const prevSnapshotCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [logoLoadedTick, setLogoLoadedTick] = useState(0);

  if (!cacheRef.current) {
    cacheRef.current = createSceneGeometryCache();
  }

  const resolvedLogoUrl =
    channelLogoUrl?.trim() ||
    playerConfig?.channelLogoUrl?.trim() ||
    motionConfig.editorialTheme.channelBranding.logoUrl;

  useEffect(() => {
    const canvas = canvasRef.current;
    const cache = cacheRef.current;
    if (!canvas || !cache) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Capture the last rendered frame of the previous segment before clearing
    if (prevSegmentIdRef.current !== null && prevSegmentIdRef.current !== segmentId) {
      if (canvas.width === width && canvas.height === height) {
        if (!prevSnapshotCanvasRef.current) {
          prevSnapshotCanvasRef.current = document.createElement("canvas");
        }
        const snap = prevSnapshotCanvasRef.current;
        if (snap.width !== width || snap.height !== height) {
          snap.width = width;
          snap.height = height;
        }
        const snapCtx = snap.getContext("2d");
        if (snapCtx) {
          snapCtx.clearRect(0, 0, width, height);
          snapCtx.drawImage(canvas, 0, 0, width, height);
        }
      }
    }
    prevSegmentIdRef.current = segmentId;

    const channelLogoImage =
      showChannelLogo && resolvedLogoUrl
        ? getCachedChannelLogo(resolvedLogoUrl, () =>
            setLogoLoadedTick((tick) => tick + 1)
          )
        : null;

    ctx.clearRect(0, 0, width, height);

    const effectiveStylePreset = resolveEditorialStylePresetId(undefined, playerConfig);

    const context = buildSceneRenderContext({
      segmentId,
      segment,
      width,
      height,
      currentTime,
      segmentStart,
      segmentEnd,
      cleanCaption,
      words,
      motionPreset,
      stylePreset: effectiveStylePreset,
      cache,
      playerConfig,
      category,
      storyNumber,
      sourceDate,
      editorialBeats,
      showChannelLogo,
      channelLogoUrl: resolvedLogoUrl,
      channelLogoImage,
    });

    if (spec) {
      renderVisualSceneFrame(ctx, spec, context);
    } else {
      renderBroadcastOverlayChrome(ctx, context, null);
    }

    if (transitionState?.active) {
      const outgoing =
        prevSnapshotCanvasRef.current &&
        prevSnapshotCanvasRef.current.width === width &&
        prevSnapshotCanvasRef.current.height === height
          ? prevSnapshotCanvasRef.current
          : null;

      if (transitionState.kind === "cut" && outgoing) {
        drawSameStoryCutComposite(ctx, outgoing, width, height, transitionState.progress);
        drawBroadcastTvChrome(ctx, context);
      } else if (transitionState.kind === "story-wipe") {
        drawStoryWipeTransition(ctx, {
          width,
          height,
          safeZone: context.safeZone,
          progress: transitionState.progress,
          fromStoryNumber: transitionState.fromStoryNumber,
          toStoryNumber: transitionState.toStoryNumber,
          toCategory: transitionState.toCategory,
          outgoingCanvas: outgoing,
          stylePreset: effectiveStylePreset,
        });
        drawBroadcastTvChrome(ctx, context);
      }
    }
  }, [
    segmentId,
    segment,
    spec,
    width,
    height,
    currentTime,
    segmentStart,
    segmentEnd,
    cleanCaption,
    words,
    motionPreset,
    playerConfig,
    category,
    storyNumber,
    sourceDate,
    editorialBeats,
    transitionState,
    showChannelLogo,
    resolvedLogoUrl,
    logoLoadedTick,
  ]);

  return (
    <canvas
      ref={canvasRef}
      width={width}
      height={height}
      className={`absolute inset-0 w-full h-full object-cover pointer-events-none select-none ${className}`}
    />
  );
};

export default SceneCanvasLayer;
