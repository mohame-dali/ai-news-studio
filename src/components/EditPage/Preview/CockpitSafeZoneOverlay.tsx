/**
 * AI News Studio — Surcouche des zones sûres du cockpit
 * (Milestone 2 Part C, item 1a).
 *
 * Superposition visuelle non bloquante sur l'aperçu, sous la même bascule
 * de session que l'overlay existant (« Afficher les zones de sécurité »,
 * `PreviewOutput`). Affiche deux cadres :
 *
 * - le rectangle « zone de sécurité » du studio (`motionConfig.safeZones`,
 *   via `getSafeZoneRect`, comme l'overlay historique) ;
 * - le cadre de recadrage de l'autre orientation (`computeCrossCropRectPct`,
 *   `src/lib/cockpitStale.ts`) : ce qui survivrait à un recadrage 16:9
 *   quand l'aperçu est vertical, et inversement.
 *
 * Aperçu uniquement : aucun blocage d'export, aucune règle publicitaire.
 */
import React, { useMemo } from "react";
import { getSafeZoneRect } from "@/config/motionConfig";
import { computeCrossCropRectPct } from "@/lib/cockpitStale";
import { fr } from "@/lib/i18n";

interface CockpitSafeZoneOverlayProps {
  previewType: "Vertical" | "Horizontal";
  visible: boolean;
}

function toPercentStyle(rect: {
  left: number;
  top: number;
  width: number;
  height: number;
}): React.CSSProperties {
  return {
    left: `${rect.left}%`,
    top: `${rect.top}%`,
    width: `${rect.width}%`,
    height: `${rect.height}%`,
  };
}

export const CockpitSafeZoneOverlay: React.FC<CockpitSafeZoneOverlayProps> = ({
  previewType,
  visible,
}) => {
  const guides = useMemo(() => {
    if (!visible) return null;
    const canvasWidth = previewType === "Vertical" ? 1080 : 1920;
    const canvasHeight = previewType === "Vertical" ? 1920 : 1080;
    const studio = getSafeZoneRect(canvasWidth, canvasHeight);
    return {
      studioPct: {
        left: (studio.left / canvasWidth) * 100,
        top: (studio.top / canvasHeight) * 100,
        width: (studio.width / canvasWidth) * 100,
        height: (studio.height / canvasHeight) * 100,
      },
      crossCropPct: computeCrossCropRectPct(canvasWidth, canvasHeight, previewType),
    };
  }, [previewType, visible]);

  if (!guides) return null;

  const crossCropLabel =
    previewType === "Vertical"
      ? fr.cockpit.crossCropVertical
      : fr.cockpit.crossCropHorizontal;

  return (
    <div aria-hidden="true" className="z-20 pointer-events-none absolute inset-0 rounded-xl">
      <div
        className="absolute border-2 border-dashed border-yellow-400"
        style={toPercentStyle(guides.studioPct)}
      >
        <span className="absolute -top-5 left-0 text-[10px] font-semibold text-yellow-300 bg-black/70 px-1.5 py-0.5 rounded whitespace-nowrap">
          {fr.cockpit.safeZoneLabel}
        </span>
      </div>
      <div
        className="absolute border border-dashed border-sky-400"
        style={toPercentStyle(guides.crossCropPct)}
      >
        <span className="absolute -bottom-5 right-0 text-[10px] font-semibold text-sky-300 bg-black/70 px-1.5 py-0.5 rounded whitespace-nowrap">
          {crossCropLabel}
        </span>
      </div>
    </div>
  );
};

export default CockpitSafeZoneOverlay;
