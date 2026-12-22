/**
 * AI News Studio — Structural Ingestion Normalizer
 * Strips broadcast prefixes, trailing dates, boilerplate, and rejects uppercase author/role lines.
 */

import { BROADCAST_FORMAT_TAGS_TO_EXCLUDE } from "./newsroomStyleRules";

const PREFIX_REGEXES = [
  new RegExp(`^(?:${BROADCAST_FORMAT_TAGS_TO_EXCLUDE.join("|")})\\s*[:\\-–—|]\\s*`, "i"),
  /^(?:le\s+brief|le\s+journal|l['’]invité|grand\s+angle|flash\s+info|alerte|exclusif)\s*[:\\-–—|]\s*/i,
  /^\d{1,2}\s*(?:min|h)\s*(?:de\s+lecture)?\s*[:\\-–—|]\s*/i,
];

const TRAILING_DATE_REGEX = /\s*[–—\-]\s*(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)?\s*\d{1,2}[\/\.-]\d{1,2}(?:[\/\.-]\d{2,4})?\s*$/i;

const BOILERPLATE_SENTENCES_RE = [
  /écoutez\s+cet?\s+épisode/i,
  /retrouvez\s+ce\s+podcasts?/i,
  /abonnez[- ]vous\s+à\s+notre\s+newsletter/i,
  /tous\s+droits\s+réservés/i,
  /cet\s+article\s+est\s+réservé\s+aux\s+abonnés/i,
  /pour\s+continuer\s+la\s+lecture/i,
  /partager\s+cet\s+article/i,
];

export function normalizeFrenchTypography(text: string): string {
  if (!text) return "";
  return text
    .replace(/["“”„]/g, "« ")
    .replace(/["“”„]/g, " »")
    .replace(/"([^"]+)"/g, "« $1 »")
    .replace(/'([^']+)'/g, "« $1 »")
    .replace(/\s*([:;!?])\s*/g, " \u202f$1 ") // non-breaking space / thin space before punctuation in French typography
    .replace(/\s+/g, " ")
    .trim();
}

export function isUppercaseBylineOrRole(line: string): boolean {
  const trimmed = (line || "").trim();
  if (!trimmed || trimmed.length > 60) return false;
  const words = trimmed.split(/\s+/);
  if (words.length > 7) return false;
  const uppercaseWords = words.filter((w) => w === w.toUpperCase() && /[A-ZÀ-ÖØ-Þ]/.test(w));
  return uppercaseWords.length >= Math.max(1, Math.floor(words.length * 0.7));
}

export function cleanIngestedTitle(rawTitle: string): string {
  let cleaned = (rawTitle || "").trim();
  if (!cleaned) return "";

  // Strip prefix
  let changed = true;
  while (changed) {
    changed = false;
    for (const re of PREFIX_REGEXES) {
      if (re.test(cleaned)) {
        cleaned = cleaned.replace(re, "").trim();
        changed = true;
      }
    }
  }

  // Strip trailing dates
  cleaned = cleaned.replace(TRAILING_DATE_REGEX, "").trim();

  // If title is just an uppercase byline/role, neutralize it
  if (isUppercaseBylineOrRole(cleaned)) {
    return "Actualité vérifiée";
  }

  return normalizeFrenchTypography(cleaned);
}

export function cleanIngestedBody(rawBody: string): string {
  if (!rawBody) return "";
  const paragraphs = rawBody
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const filtered: string[] = [];
  for (const p of paragraphs) {
    if (isUppercaseBylineOrRole(p)) continue;
    if (BOILERPLATE_SENTENCES_RE.some((re) => re.test(p))) continue;
    filtered.push(normalizeFrenchTypography(p));
  }

  return filtered.join("\n\n");
}
