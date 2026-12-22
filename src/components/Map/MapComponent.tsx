import React, { useCallback, useEffect, useRef, useState } from "react";
import * as d3 from "d3";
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
  onLocationChange?: (coords: { lat: number; lon: number }) => void;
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
  onLocationChange,
  styles,
  onClick,
  interactive = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<SceneGeometryCache | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragStartLocationRef = useRef<{ lat: number; lon: number } | null>(null);

  if (!cacheRef.current) {
    cacheRef.current = createSceneGeometryCache();
  }

  const hasValidLocation = Boolean(
    location && typeof location.lat === "number" && typeof location.lon === "number"
  );

  const invertClientPointToLatLon = useCallback(
    (clientX: number, clientY: number): { lat: number; lon: number } | null => {
      const canvas = canvasRef.current;
      const anchor = dragStartLocationRef.current || location;
      if (!canvas || !anchor) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      const canvasX = ((clientX - rect.left) / rect.width) * canvas.width;
      const canvasY = ((clientY - rect.top) / rect.height) * canvas.height;
      const baseDim = Math.min(canvas.width, canvas.height);
      const effectiveZoom = anchor === location ? (location?.zoomStart ?? zoom) : zoom;
      const focus = regionFocus || "europe";
      const scaleFactor =
        focus === "france"
          ? baseDim * (1.8 + (effectiveZoom - 4) * 0.38)
          : focus === "europe"
            ? baseDim * (0.82 + (effectiveZoom - 3) * 0.25)
            : baseDim * (0.42 + effectiveZoom * 0.18);

      const projection = d3
        .geoMercator()
        .center([anchor.lon, anchor.lat])
        .scale(Math.max(baseDim * 0.28, scaleFactor))
        .translate([canvas.width / 2, canvas.height * 0.45]);

      const inverted = projection.invert?.([canvasX, canvasY]);
      if (!inverted) return null;
      const [rawLon, rawLat] = inverted;
      if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) return null;
      return {
        lat: Math.max(-85, Math.min(85, Math.round(rawLat * 10000) / 10000)),
        lon: Math.max(-180, Math.min(180, Math.round(rawLon * 10000) / 10000)),
      };
    },
    [location, zoom, regionFocus]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactive || !onLocationChange || !location) return;
    dragStartLocationRef.current = { lat: location.lat, lon: location.lon };
    setDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore unsupported capture
    }
    const next = invertClientPointToLatLon(e.clientX, e.clientY);
    if (next) {
      onLocationChange(next);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !interactive || !onLocationChange) return;
    const next = invertClientPointToLatLon(e.clientX, e.clientY);
    if (next) {
      onLocationChange(next);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    dragStartLocationRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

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
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        minHeight: "180px",
        borderRadius: "0.5rem",
        overflow: "hidden",
        backgroundColor: "#08152b",
        cursor: interactive ? (dragging ? "grabbing" : "crosshair") : onClick ? "pointer" : "default",
        touchAction: interactive ? "none" : undefined,
        ...styles,
      }}
      className="group"
      role={interactive ? "application" : undefined}
      aria-label={interactive ? "Carte interactive hors-ligne : cliquez ou glissez pour déplacer le marqueur" : undefined}
    >
      <canvas
        ref={canvasRef}
        width={720}
        height={440}
        className="w-full h-full object-cover block pointer-events-none"
      />
      <div className="absolute bottom-2 left-2 bg-black/70 text-white text-[11px] px-2 py-0.5 rounded backdrop-blur-xs font-mono">
        {location.lat.toFixed(4)}°, {location.lon.toFixed(4)}° · Hors-ligne
        {interactive ? " · Cliquez/glissez pour placer" : ""}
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
