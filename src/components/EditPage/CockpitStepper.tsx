/**
 * AI News Studio — Étapes du cockpit : Script → Sources → Accroche →
 * Aperçu → File d'attente (Milestone 2 Part C, item 1a).
 *
 * Navigation légère par-dessus les panneaux existants : chaque étape fait
 * défiler la page jusqu'à son ancre (`#cockpit-script`, `#cockpit-sources`,
 * `#cockpit-accroche`, `#cockpit-preview`, `#cockpit-queue`), avec repli
 * sur l'ancre parente quand la cible n'existe pas (par exemple la carte
 * d'accroche ne se rend que s'il y a plusieurs variantes). Aucun panneau
 * n'est réécrit, aucun état éditorial n'est touché : c'est un sommaire
 * cliquable, pas un assistant de flux.
 */
import React, { useState } from "react";
import { Steps } from "antd";
import { fr } from "@/lib/i18n";

export interface CockpitStepDef {
  key: "script" | "sources" | "hook" | "preview" | "queue";
  targetId: string;
  fallbackId?: string;
}

export const COCKPIT_STEPS: CockpitStepDef[] = [
  { key: "script", targetId: "cockpit-script", fallbackId: "cockpit-sources" },
  { key: "sources", targetId: "cockpit-sources" },
  { key: "hook", targetId: "cockpit-accroche", fallbackId: "cockpit-sources" },
  { key: "preview", targetId: "cockpit-preview" },
  { key: "queue", targetId: "cockpit-queue", fallbackId: "cockpit-preview" },
];

/** Fait défiler jusqu'à l'ancre (`fallbackId` sinon). `false` si introuvable. */
export function scrollToCockpitStep(targetId: string, fallbackId?: string): boolean {
  if (typeof document === "undefined") return false;
  const element =
    document.getElementById(targetId) ??
    (fallbackId ? document.getElementById(fallbackId) : null);
  if (!element) return false;
  element.scrollIntoView({ behavior: "smooth", block: "start" });
  return true;
}

export const CockpitStepper: React.FC = () => {
  const [current, setCurrent] = useState<number | undefined>(undefined);
  const stepLabels = fr.cockpit.steps;

  return (
    <div className="mb-4" aria-label={fr.cockpit.enable}>
      <Steps
        size="small"
        current={current}
        onChange={(index) => {
          setCurrent(index);
          const step = COCKPIT_STEPS[index];
          if (step) scrollToCockpitStep(step.targetId, step.fallbackId);
        }}
        items={COCKPIT_STEPS.map((step) => ({
          title: stepLabels[step.key],
        }))}
      />
    </div>
  );
};

export default CockpitStepper;
