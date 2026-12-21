import type {
  BroadcastNewsCategory,
  EditorialBeats,
  EditorialFormatId,
  EditorialLayoutMode,
  EditorialStylePresetId,
  NewsCategory,
  NewsSceneSpec,
  PlayerConfig,
  SceneProvenance,
  SegmentType,
} from "@/types";
import type { MotionPreset, SafeZoneRect } from "@/config/motionConfig";
import type { TimedWord } from "@/lib/wordHighlight";

export type {
  BroadcastNewsCategory,
  EditorialBeats,
  EditorialFormatId,
  EditorialStylePresetId,
  NewsCategory,
  NewsSceneSpec,
  SceneProvenance,
  SafeZoneRect,
};

export type SceneTemplateType = NewsSceneSpec["type"];

export type BigNumberSceneSpec = Extract<NewsSceneSpec, { type: "big-number" }>;
export type QuoteSceneSpec = Extract<NewsSceneSpec, { type: "quote" }>;
export type OfflineMapSceneSpec = Extract<NewsSceneSpec, { type: "offline-map" }>;
export type D3ChartSceneSpec = Extract<NewsSceneSpec, { type: "d3-chart" }>;
export type WhiteboardSceneSpec = Extract<NewsSceneSpec, { type: "whiteboard" }>;
export type LayeredIllustrationSceneSpec = Extract<
  NewsSceneSpec,
  { type: "layered-illustration" }
>;
export type KineticTypeSceneSpec = Extract<NewsSceneSpec, { type: "kinetic-type" }>;
export type ActuDirectSceneSpec = Extract<NewsSceneSpec, { type: "actu-direct" }>;

/**
 * Memoized heavy-geometry cache shared across frames during 30 FPS playback/export.
 * Each template computes static geometry (D3 scales/paths, TopoJSON projections,
 * Rough.js drawables, wrapped text lines) at most once per (segmentId, cacheKey)
 * so per-frame drawing stays well within the <33 ms budget.
 */
export interface SceneGeometryCache {
  get<T>(segmentId: string, cacheKey: string, factory: () => T): T;
  has(segmentId: string, cacheKey: string): boolean;
  invalidate(segmentId?: string): void;
  clear(): void;
  size(): number;
}

export interface SceneRenderContext {
  segmentId: string;
  segment: SegmentType;
  width: number;
  height: number;
  isVertical: boolean;
  currentTime: number;
  segmentTime: number;
  segmentDuration: number;
  progress: number;
  cleanCaption: string;
  words: TimedWord[];
  motionPreset: MotionPreset;
  stylePreset: EditorialStylePresetId;
  safeZone: SafeZoneRect;
  isDramatic: boolean;
  cache: SceneGeometryCache;
  playerConfig?: PlayerConfig;
  category?: BroadcastNewsCategory | NewsCategory;
  storyNumber?: number;
  sourceDate?: string;
  editorialBeats?: EditorialBeats;
  showChannelLogo?: boolean;
  channelLogoUrl?: string;
  channelLogoImage?: HTMLImageElement | null;
  backgroundImage?: HTMLImageElement | null;
  secondaryBackgroundImage?: HTMLImageElement | null;
  totalStories?: number;
  activeStoryIndex?: number;
  activeStoryProgress?: number;
  worldRoundupHeadlines?: string[];
  worldRoundupDate?: string;
  editorialLayoutMode?: EditorialLayoutMode;
  mapViewportRect?: SafeZoneRect;
  brandLogoLeftX?: number;
  /** When true, nested templates skip drawing their own attribution pill so a single owner renders it. */
  suppressAttributionPill?: boolean;
}

export interface SceneTemplateRenderer<
  TSpec extends NewsSceneSpec = NewsSceneSpec,
> {
  type: TSpec["type"];
  label: string;
  render: (
    ctx: CanvasRenderingContext2D,
    spec: TSpec,
    context: SceneRenderContext
  ) => void;
}
