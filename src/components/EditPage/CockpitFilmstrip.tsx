/**
 * AI News Studio — Pellicule de contrôle du cockpit
 * (Milestone 2 Part C, item 1a).
 *
 * Bande horizontale sous l'aperçu, visible uniquement en mode cockpit :
 * une vignette par séquence (rendu canvas via `SegmentCanvasThumbnail`),
 * son statut (rendu / à actualiser / en attente / échec), sa durée, un
 * marqueur « Accroche » sur la séquence d'ouverture et les repères mots
 * (atWord) quand le segment porte un minutage réel (`wordTimings` ou
 * `audioAlignment.words`).
 *
 * Le minutage de lecture n'est pas synchronisé en direct : `VideofyPlayer`
 * garde son `currentTime` en interne sans `onTimeUpdate` / `onProgress`
 * (voir `src/components/Player/VideofyPlayer.tsx`), donc aucun curseur de
 * lecture live n'est branché ici. Un clic sur une vignette fait défiler
 * l'éditeur jusqu'à la carte de la séquence (`#segment-<id>`).
 */
import React, { useMemo } from "react";
import { Tag } from "antd";
import type { ProcessedManuscript, Tab } from "@/types";
import {
  buildFilmstripItems,
  FILMSTRIP_STATUS_LABELS,
  formatDurationFr,
  type FilmstripStatus,
  type StaleInfo,
} from "@/lib/cockpitStale";
import SegmentCanvasThumbnail from "./SegmentCanvasThumbnail";
import { fr } from "@/lib/i18n";

const STATUS_COLORS: Record<FilmstripStatus, string> = {
  rendered: "green",
  stale: "orange",
  pending: "default",
  failed: "red",
};

interface CockpitFilmstripProps {
  tabs: Tab[];
  processedManuscripts: ProcessedManuscript[];
  staleById: Record<string, StaleInfo>;
  onSelectSegment?: (segmentId: string) => void;
}

export const CockpitFilmstrip: React.FC<CockpitFilmstripProps> = ({
  tabs,
  processedManuscripts,
  staleById,
  onSelectSegment,
}) => {
  const items = useMemo(
    () => buildFilmstripItems(tabs, processedManuscripts, staleById),
    [tabs, processedManuscripts, staleById]
  );
  const staleCount = useMemo(
    () => items.filter((item) => item.status === "stale").length,
    [items]
  );

  if (items.length === 0) {
    return (
      <div className="mt-3 w-full text-xs text-gray-500">
        {fr.cockpit.noSequences}
      </div>
    );
  }

  return (
    <div className="mt-3 w-full min-w-0">
      <div className="flex items-baseline justify-between gap-2 mb-2">
        <span className="text-xs font-semibold">{fr.cockpit.filmstripTitle}</span>
        <span className="text-[11px] text-gray-500">
          {items.length} {fr.cockpit.sequences}
          {staleCount > 0 ? ` · ${staleCount} ${fr.cockpit.toRefresh}` : ""}
        </span>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1" role="list">
        {items.map((item) => {
          const tab = tabs[item.tabIndex];
          return (
            <button
              key={`${item.tabIndex}-${item.segmentId}`}
              type="button"
              role="listitem"
              title={item.title}
              onClick={() => onSelectSegment?.(item.segmentId)}
              className="shrink-0 w-[76px] text-left rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden bg-white dark:bg-gray-900 hover:border-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <div className="relative w-[76px] h-[135px] bg-gray-900 overflow-hidden">
                <SegmentCanvasThumbnail
                  segment={item.segment}
                  tab={tab}
                  className="w-full h-full object-cover block"
                />
                {item.isHook && (
                  <span className="absolute top-1 left-1 text-[9px] font-bold text-amber-900 bg-amber-300 px-1 py-px rounded">
                    {fr.cockpit.steps.hook}
                  </span>
                )}
              </div>
              <div className="p-1 space-y-1">
                <Tag color={STATUS_COLORS[item.status]} className="!mr-0 text-[10px]">
                  {FILMSTRIP_STATUS_LABELS[item.status]}
                </Tag>
                <div className="text-[10px] text-gray-500 truncate">
                  {formatDurationFr(item.durationSec)}
                </div>
                {item.wordPins.length > 0 && (
                  <div
                    className="relative h-1.5 rounded bg-gray-200 dark:bg-gray-700 overflow-hidden"
                    aria-hidden="true"
                    title={`${item.wordPins.length} repère(s) mot`}
                  >
                    {item.wordPins.map((pin, pinIdx) => (
                      <span
                        key={`${item.segmentId}-pin-${pinIdx}`}
                        className="absolute top-0 h-full w-[2px] bg-blue-500"
                        style={{ left: `${pin.startPct}%` }}
                        title={pin.word}
                      />
                    ))}
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default CockpitFilmstrip;
