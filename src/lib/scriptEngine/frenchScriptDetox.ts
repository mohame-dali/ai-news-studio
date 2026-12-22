/**
 * AI News Studio — Deterministic French Script Detox (AI-Tell & Slop Removal)
 */

import { NEWSROOM_STYLE_PROFILES, type NewsroomStyleProfile } from "./newsroomStyleRules";

export interface DetoxResult {
  cleanedText: string;
  modificationsCount: number;
  warnings: string[];
}

export function detoxFrenchScript(
  text: string,
  profileId: NewsroomStyleProfile = "neutre_jt"
): DetoxResult {
  if (!text) return { cleanedText: "", modificationsCount: 0, warnings: [] };
  const profile = NEWSROOM_STYLE_PROFILES[profileId] || NEWSROOM_STYLE_PROFILES.neutre_jt;

  let working = text;
  let count = 0;
  const warnings: string[] = [];

  for (const slop of profile.aiSlopCatalog) {
    if (slop.pattern.test(working)) {
      working = working.replace(slop.pattern, slop.replacement);
      count += 1;
      warnings.push(`AI-tell détecté (« ${slop.reason} ») corrigé.`);
    }
  }

  // Remove excessive em-dashes or robotic transition phrases
  const beforeLength = working.length;
  working = working
    .replace(/\b(?:en\s+effet|par\s+ailleurs|il\s+convient\s+de\s+noter)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  if (working.length !== beforeLength) {
    count += 1;
  }

  return {
    cleanedText: working,
    modificationsCount: count,
    warnings,
  };
}
