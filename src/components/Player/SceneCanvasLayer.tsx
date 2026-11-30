import React, { useEffect, useRef } from "react";
import type { MotionPreset } from "@/config/motionConfig";
import type { TimedWord } from "@/lib/wordHighlight";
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
  className = "",
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<SceneGeometryCache | null>(null);
  if (!cacheRef.current) {
    cacheRef.current = createSceneGeometryCache();
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    const cache = cacheRef.current;
    if (!canvas || !cache) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);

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
      cache,
      playerConfig,
      category,
      storyNumber,
      sourceDate,
      editorialBeats,
    });

    if (spec) {
      renderVisualSceneFrame(ctx, spec, context);
    } else {
      renderBroadcastOverlayChrome(ctx, context, null);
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
