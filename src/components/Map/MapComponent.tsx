import React, { useEffect, useRef } from "react";
import {
  buildSceneRenderContext,
  createSceneGeometryCache,
  renderVisualSceneFrame,
} from "@/scenes/registry";
import type { OfflineMapSceneSpec, SceneGeometryCache } from "@/scenes/types";
import type { LocationType } from "@/types";

interface Props {
  location?: LocationType;
  zoom?: number;
  placeName?: string;
  countryCode?: string;
  regionFocus?: "france" | "europe" | "world";
  secondaryLocation?: LocationType;
  secondaryLabel?: string;
  onEdit?: () => void;
  styles?: React.CSSProperties;
  onClick?: () => void;
  interactive?: boolean;
}

export const MapComponent: React.FC<Props> = ({
  location,
  zoom = 6,
  placeName,
  countryCode,
  regionFocus,
  secondaryLocation,
  secondaryLabel,
  onEdit,
  styles,
  onClick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<SceneGeometryCache | null>(null);
  if (!cacheRef.current) {
    cacheRef.current = createSceneGeometryCache();
  }

  const hasValidLocation = Boolean(
    location && typeof location.lat === "number" && typeof location.lon === "number"
  );

  useEffect(() => {
    if (!hasValidLocation || !location) return;
    const canvas = canvasRef.current;
    const cache = cacheRef.current;
    if (!canvas || !cache) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);

    const spec: OfflineMapSceneSpec = {
      type: "offline-map",
      provenance: "PUBLIC_DATA",
      location: {
        ...location,
        zoomStart: location.zoomStart ?? zoom,
      },
      placeName,
      countryCode,
      regionFocus,
      secondaryLocation,
      secondaryLabel,
    };

    const segmentId = `map-preview:${location.lat.toFixed(4)}:${location.lon.toFixed(4)}:${zoom}`;
    const context = buildSceneRenderContext({
      segmentId,
      segment: {
        id: segmentId,
        mood: "neutral",
        type: "map",
        style: "bottom",
        texts: [],
        cameraMovement: "none",
      },
      width,
      height,
      currentTime: 0.65,
      segmentStart: 0,
      segmentEnd: 1,
      cleanCaption: placeName || "",
      cache,
    });

    renderVisualSceneFrame(ctx, spec, context);
  }, [
    hasValidLocation,
    location,
    zoom,
    placeName,
    countryCode,
    regionFocus,
    secondaryLocation,
    secondaryLabel,
  ]);

  if (!hasValidLocation || !location) {
    return (
      <div className="flex items-center justify-center p-4 bg-gray-100 dark:bg-gray-800 rounded-lg text-gray-500 text-sm">
        Veuillez renseigner des coordonnées cartographiques valides.
      </div>
    );
  }

  return (
    <div
      onClick={onClick}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        minHeight: "180px",
        borderRadius: "0.5rem",
        overflow: "hidden",
        backgroundColor: "#08152b",
        ...styles,
      }}
      className="group"
    >
      <canvas
        ref={canvasRef}
        width={720}
        height={440}
        className="w-full h-full object-cover block pointer-events-none"
      />
      <div className="absolute bottom-2 left-2 bg-black/70 text-white text-[11px] px-2 py-0.5 rounded backdrop-blur-xs font-mono">
        {location.lat.toFixed(4)}°, {location.lon.toFixed(4)}° · Hors-ligne
      </div>

      {onEdit && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          className="absolute top-2 right-2 z-10 bg-white/90 hover:bg-white text-gray-800 text-xs font-semibold px-2.5 py-1.5 rounded shadow transition-all cursor-pointer"
        >
          Modifier la carte
        </button>
      )}
    </div>
  );
};

export default MapComponent;
