/**
 * AI News Studio — Badge d'obsolescence d'une séquence (cockpit)
 * (Milestone 2 Part C, item 1a).
 *
 * Affiche « À actualiser » quand le `StaleInfo` du segment dit `stale`.
 * Le badge ne sait pas d'où vient l'information : dérivation locale de
 * secours (`deriveLocalStaleInfo`) aujourd'hui, graphe de dépendances
 * demain. Rien n'est affiché quand le segment est frais ou en attente.
 */
import React from "react";
import { Tag, Tooltip } from "antd";
import { STALE_INPUT_LABELS, type StaleInfo } from "@/lib/cockpitStale";
import { fr } from "@/lib/i18n";

interface CockpitStaleBadgeProps {
  staleInfo?: StaleInfo | null;
}

export const CockpitStaleBadge: React.FC<CockpitStaleBadgeProps> = ({
  staleInfo,
}) => {
  if (!staleInfo?.stale) return null;
  const inputs = staleInfo.staleInputs
    .map((kind) => STALE_INPUT_LABELS[kind])
    .join(", ");
  return (
    <Tooltip title={`${fr.cockpit.staleTooltip} (${inputs})`}>
      <Tag color="orange" className="!mr-0 text-[11px] shrink-0">
        {fr.cockpit.staleBadge}
      </Tag>
    </Tooltip>
  );
};

export default CockpitStaleBadge;
