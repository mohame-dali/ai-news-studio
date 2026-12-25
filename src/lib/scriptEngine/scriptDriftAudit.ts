/**
 * AI News Studio — Script Drift, Factual Audit, Sensitivity & Temporal Validation
 */

import type { FactLedgerResult } from "./pass1FactLedger";
import type { BroadcastScriptResult } from "./pass2BroadcastScript";
import { isSensitiveTopic, stripEditorialBoilerplate } from "@/lib/constants";

export interface ScriptDriftAuditReport {
  factualDriftFlags: string[];
  temporalWarnings: string[];
  contradictionsDetected: string[];
  isSensitive: boolean;
  editorialNotes: Array<{
    id: string;
    kind: "sensitivity" | "contradiction" | "partial_source" | "rejected_claim" | "opinion_attribution";
    severity: "info" | "warning";
    message: string;
    createdAt: string;
  }>;
  qualityScoreDeductions: Array<{ reason: string; points: number }>;
  adjustedQualityScore: number;
}

const FUTURE_DATE_MARKERS_RE = /\b(?:prochain(?:s|e|es)?|à\s+venir|prévu(?:e|s|es)?|aura\s+lieu|se\s+tiendra|doit\s+avoir\s+lieu|d['’]ici|en\s+vue)\b/i;

const FR_METRIC_STOPWORDS = new Set([
  // Function & framing words
  "pour", "avec", "dans", "sans", "plus", "moins", "vers", "sous", "entre", "apres",
  "avant", "selon", "contre", "tout", "tous", "toute", "toutes", "cette", "cet", "ces",
  "leur", "leurs", "nous", "vous", "elle", "elles", "sont", "etait", "etaient", "sera",
  "seront", "avoir", "etre", "fait", "faire", "mais", "donc", "alors", "ainsi", "aussi",
  "encore", "deja", "bien", "tres", "comme", "meme", "dont", "chez", "hors", "jusqu",
  "soit", "environ", "pres", "depuis", "pendant", "notamment", "egalement", "finalement",
  "desormais", "maintenant", "aujourd", "hier", "demain", "rapport", "etude", "chiffre",
  "chiffres", "montant", "total", "niveau", "valeur", "point", "points", "francais",
  "francaise", "etat", "pays", "gouvernement", "ministre", "ministere", "assemblee",
  "deputes", "senat", "senateurs", "europeen", "europeenne",
  "union", "commission", "agence", "source", "sources", "annonce", "estime", "indique",
  "prevoit", "prevu", "prevue", "fixe", "fixee", "atteint", "atteinte", "passe", "reste",
  "grimpe", "recule", "progresse", "augmente", "diminue", "baisse", "hausse", "recul",
  "progression", "nouveau", "nouvelle", "nouveaux", "nouvelles", "premier", "premiere",
  "second", "seconde", "dernier", "derniere", "prochain", "prochaine", "autre", "autres",
  "plusieurs", "certains", "certaines", "chaque", "toutes", "devrait", "pourrait", "serait",
  "maintient", "enregistre", "affiche", "compte", "represente", "depasse", "francs",
  // Units & magnitudes
  "euro", "euros", "dollar", "dollars", "livre", "livres", "milliard", "milliards",
  "million", "millions", "pourcent", "pourcentage", "cent",
  // Calendar words (prevent date/month overlap between unrelated metrics)
  "annee", "annees", "mois", "jour", "jours", "semaine", "semaines", "trimestre", "semestre",
  "janvier", "fevrier", "mars", "avril", "juin", "juillet", "aout", "septembre", "octobre",
  "novembre", "decembre", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche",
]);

const YEAR_TOKEN_RE = /\b(19|20)\d{2}\b/g;

interface ExtractedNumericClaim {
  raw: string;
  value: number;
  baseUnit: string;
  metricTokens: Set<string>;
  years: Set<string>;
  claimIds: Set<string>;
  beatIndex: number;
  start: number;
  end: number;
}

interface NormalizedUnitAndScale {
  baseUnit: string;
  scale: number;
}

function normalizeUnitAndScale(rawUnit: string): NormalizedUnitAndScale | null {
  const trimmed = rawUnit.trim();
  if (!trimmed) return null;

  const lower = trimmed
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\s\u00a0\u202f]+/g, " ")
    .trim();

  // Percentage
  if (lower === "%" || lower === "pour cent" || lower === "pourcent" || lower === "pourcentage") {
    return { baseUnit: "%", scale: 1 };
  }

  // Scaled currencies (e.g. "1,5 milliard d'euros", "1,5 Md €", "2 M$", "2 millions de dollars")
  if (
    /^(?:milliards?|mds?)\s*(?:d['’]\s*euros?|euros?|eur|€)$/.test(lower)
  ) {
    return { baseUnit: "eur", scale: 1_000_000_000 };
  }
  if (
    /^(?:millions?|m)\s*(?:d['’]\s*euros?|euros?|eur|€)$/.test(lower)
  ) {
    return { baseUnit: "eur", scale: 1_000_000 };
  }
  if (
    /^(?:milliards?|mds?)\s*(?:de\s+dollars?|dollars?|usd|\$)$/.test(lower)
  ) {
    return { baseUnit: "usd", scale: 1_000_000_000 };
  }
  if (
    /^(?:millions?|m)\s*(?:de\s+dollars?|dollars?|usd|\$)$/.test(lower)
  ) {
    return { baseUnit: "usd", scale: 1_000_000 };
  }
  if (
    /^(?:milliards?|mds?)\s*(?:de\s+livres?|livres?|gbp|£)$/.test(lower)
  ) {
    return { baseUnit: "gbp", scale: 1_000_000_000 };
  }
  if (
    /^(?:millions?|m)\s*(?:de\s+livres?|livres?|gbp|£)$/.test(lower)
  ) {
    return { baseUnit: "gbp", scale: 1_000_000 };
  }

  // Plain currencies
  if (lower === "€" || lower === "eur" || lower === "euro" || lower === "euros") {
    return { baseUnit: "eur", scale: 1 };
  }
  if (lower === "$" || lower === "usd" || lower === "dollar" || lower === "dollars") {
    return { baseUnit: "usd", scale: 1 };
  }
  if (lower === "£" || lower === "gbp" || lower === "livre" || lower === "livres") {
    return { baseUnit: "gbp", scale: 1 };
  }

  // Bare magnitudes ("2 M" vs "2 millions", "1,5 Md" vs "1,5 milliard" vs "1 500 millions")
  if (lower === "milliard" || lower === "milliards" || lower === "md" || lower === "mds") {
    return { baseUnit: "count", scale: 1_000_000_000 };
  }
  if (lower === "million" || lower === "millions" || trimmed === "M") {
    return { baseUnit: "count", scale: 1_000_000 };
  }

  return null;
}

function parseFrenchNumber(raw: string): number | null {
  // Le moins Unicode U+2212 (« −5 ») n'est pas le tiret ASCII : le convertir.
  const cleaned = raw.replace(/\u2212/g, "-").replace(/[\s\u00a0\u202f]+/g, "").replace(",", ".");
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function extractYearsFromClause(clause: string): Set<string> {
  const years = new Set<string>();
  YEAR_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = YEAR_TOKEN_RE.exec(clause)) !== null) {
    years.add(match[0]);
  }
  return years;
}

function hasDisjointYears(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const y of a) {
    if (b.has(y)) return false;
  }
  return true;
}

// Sigles économiques de 3 lettres conservés comme jetons métriques : sans eux,
// « PIB 2,1 % » et « PIB 2,8 % » ne partagent aucun jeton et la contradiction
// passe inaperçue.
const FR_ECONOMIC_ACRONYMS = new Set(["pib", "rsa", "tva", "bce"]);

function tokenizeClauseForMetrics(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(
      (tok) =>
        (tok.length >= 4 || FR_ECONOMIC_ACRONYMS.has(tok)) &&
        !/^\d+$/.test(tok) &&
        !FR_METRIC_STOPWORDS.has(tok)
    );
  return new Set(tokens);
}

/**
 * Splits a sentence around numeric claims so adjacent distinct metrics
 * (e.g. "inflation 2,1 %, chômage 7,3 %, croissance 1,2 %") never bleed tokens into each other.
 */
function isolateClauseAroundMatch(
  text: string,
  matchStart: number,
  matchEnd: number,
  prevMatchEnd: number,
  nextMatchStart: number
): string {
  const leftFloor = Math.max(0, prevMatchEnd);
  const rightCeil = Math.min(text.length, nextMatchStart);

  // Stop at sentence/clause delimiters and coordinating conjunctions ("et", "tandis que", "contre")
  let sliceStart = leftFloor;
  for (let i = matchStart - 1; i >= leftFloor; i -= 1) {
    const ch = text[i];
    if (ch === "." || ch === ";" || ch === "!" || ch === "?" || ch === ":" || ch === ",") {
      // Do not break on decimal comma inside a number (already outside matchStart)
      sliceStart = i + 1;
      break;
    }
  }

  let sliceEnd = rightCeil;
  for (let i = matchEnd; i < rightCeil; i += 1) {
    const ch = text[i];
    if (ch === "." || ch === ";" || ch === "!" || ch === "?" || ch === ":" || ch === ",") {
      sliceEnd = i;
      break;
    }
  }

  // Also split on coordinating conjunctions separating distinct metrics within one clause
  const rawLeft = text.slice(sliceStart, matchStart);
  const conjLeftSplit = rawLeft.split(/\b(?:et|mais|tandis\s+que|alors\s+que|contre)\b/i);
  const tightLeft = conjLeftSplit[conjLeftSplit.length - 1] || "";

  const rawRight = text.slice(matchEnd, sliceEnd);
  const conjRightSplit = rawRight.split(/\b(?:et|mais|tandis\s+que|alors\s+que|contre)\b/i);
  const tightRight = conjRightSplit[0] || "";

  return `${tightLeft} ${tightRight}`.trim();
}

function hasTokenOverlap(a: Set<string>, b: Set<string>): boolean {
  for (const tok of a) {
    if (b.has(tok)) return true;
  }
  return false;
}

function valuesAreEquivalent(a: number, b: number): boolean {
  const maxMag = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= 1e-6 * maxMag;
}

// Note: lowercase bare "m" is excluded to avoid false matches like "50 m" (mètres) or "22 mois";
// uppercase "M" is accepted as a bare million shorthand only via explicit check inside normalizeUnitAndScale.
const NUMERIC_CLAIM_RE =
  /([+\-\u2212]?\d{1,3}(?:[\s\u00a0\u202f]\d{3})*(?:[.,]\d+)?|[+\-\u2212]?\d+(?:[.,]\d+)?)\s*(milliards?\s+(?:d['’]\s*euros?|de\s+dollars?|de\s+livres?)|millions?\s+(?:d['’]\s*euros?|de\s+dollars?|de\s+livres?)|mds?\s*(?:€|euros?|eur|\$|dollars?|usd|£|livres?|gbp)|m\s*(?:€|euros?|eur|\$|dollars?|usd|£|livres?|gbp)|pour\s+cent|pourcentage|pourcent|%|milliards?|millions?|mds?|M|euros?|eur|€|dollars?|usd|\$|livres?|gbp|£)(?![a-zA-ZÀ-ÖØ-öø-ÿ])/gi;

function extractNumericClaimsFromBeats(beats: BroadcastScriptResult["beats"]): ExtractedNumericClaim[] {
  const extracted: ExtractedNumericClaim[] = [];

  beats.forEach((beat, beatIndex) => {
    const text = beat.spokenText || "";
    const claimIds = new Set(beat.usedClaimIds || []);
    const rawMatches: Array<{ start: number; end: number; numStr: string; unitStr: string; raw: string }> = [];

    NUMERIC_CLAIM_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = NUMERIC_CLAIM_RE.exec(text)) !== null) {
      const unitStr = match[2];
      // Require uppercase "M" when bare (avoid lowercase "m" = mètres)
      if (unitStr === "m") continue;
      rawMatches.push({
        start: match.index,
        end: match.index + match[0].length,
        numStr: match[1],
        unitStr,
        raw: match[0].trim(),
      });
    }

    for (let idx = 0; idx < rawMatches.length; idx += 1) {
      const cur = rawMatches[idx];
      const baseNum = parseFrenchNumber(cur.numStr);
      if (baseNum === null) continue;
      const unitSpec = normalizeUnitAndScale(cur.unitStr);
      if (!unitSpec) continue;

      const prevEnd = idx > 0 ? rawMatches[idx - 1].end : 0;
      const nextStart = idx + 1 < rawMatches.length ? rawMatches[idx + 1].start : text.length;
      const isolatedClause = isolateClauseAroundMatch(text, cur.start, cur.end, prevEnd, nextStart);

      // Extract years from the enclosing sentence segment (so "En 2026, le déficit atteint 5,1 %." captures 2026)
      let sentenceStart = cur.start;
      while (sentenceStart > 0 && !/[.!?;]/.test(text[sentenceStart - 1])) {
        sentenceStart -= 1;
      }
      let sentenceEnd = cur.end;
      while (sentenceEnd < text.length && !/[.!?;]/.test(text[sentenceEnd])) {
        sentenceEnd += 1;
      }
      const clauseYears = extractYearsFromClause(isolatedClause);
      const years = clauseYears.size > 0
        ? clauseYears
        : extractYearsFromClause(text.slice(sentenceStart, sentenceEnd));

      extracted.push({
        raw: cur.raw,
        value: baseNum * unitSpec.scale,
        baseUnit: unitSpec.baseUnit,
        metricTokens: tokenizeClauseForMetrics(isolatedClause),
        years,
        claimIds,
        beatIndex,
        start: cur.start,
        end: cur.end,
      });
    }
  });

  return extracted;
}

// Jetons géographiques : si deux claims portent chacun un pays / une zone
// différente, ce ne sont pas deux valeurs du même indicateur — même si elles
// partagent un jeton métrique générique (« déficit »). Retirer « france » /
// « paris » / « europe » / « monde » des stop-words ne suffit pas à lui seul,
// car le jeton partagé « déficit » déclencherait quand même le signalement.
const FR_GEOGRAPHY_TOKENS = new Set([
  "france", "paris", "europe", "monde", "allemagne", "espagne", "italie",
  "belgique", "suisse", "autriche", "royaume", "etats", "unis", "chine",
  "japon", "russie", "ukraine", "canada", "bresil", "inde", "lyon", "marseille",
]);

function detectNumericContradictions(beats: BroadcastScriptResult["beats"]): string[] {
  const claims = extractNumericClaimsFromBeats(beats);
  const seenKeys = new Set<string>();
  const messages: string[] = [];

  for (let i = 0; i < claims.length; i += 1) {
    const a = claims[i];
    for (let j = i + 1; j < claims.length; j += 1) {
      const b = claims[j];
      if (a.baseUnit !== b.baseUnit) continue;
      if (valuesAreEquivalent(a.value, b.value)) continue;
      if (hasDisjointYears(a.years, b.years)) continue;

      const sharedClaim =
        a.claimIds.size > 0 && b.claimIds.size > 0 && hasTokenOverlap(a.claimIds, b.claimIds);
      const sharedTokens = [...a.metricTokens].filter((t) => b.metricTokens.has(t));
      if (!sharedClaim && sharedTokens.length === 0) continue;

      // Pays / zones distincts des deux côtés : pas le même indicateur.
      const geoA = [...a.metricTokens].filter((t) => FR_GEOGRAPHY_TOKENS.has(t));
      const geoB = [...b.metricTokens].filter((t) => FR_GEOGRAPHY_TOKENS.has(t));
      if (geoA.length > 0 && geoB.length > 0 && !geoA.some((t) => geoB.includes(t))) {
        continue;
      }

      const pair = [a.raw, b.raw].sort().join(" vs ");
      const key = `${a.baseUnit}::${pair}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const contextLabel =
        sharedTokens.length > 0
          ? ` (${sharedTokens.slice(0, 3).join(", ")})`
          : " (même fait source)";
      messages.push(
        `Contradiction numérique potentielle${contextLabel} : ${a.raw} (séquence ${a.beatIndex + 1}) vs ${b.raw} (séquence ${b.beatIndex + 1}).`
      );
    }
  }

  return messages;
}

export function auditScriptDriftAndCompliance(params: {
  title: string;
  bodyContent: string;
  ledger: FactLedgerResult;
  script: BroadcastScriptResult;
}): ScriptDriftAuditReport {
  const factualDriftFlags: string[] = [];
  const temporalWarnings: string[] = [];
  const deductions: Array<{ reason: string; points: number }> = [];

  const fullScriptText = params.script.beats.map((b) => b.spokenText || "").join(" ");

  // 1. Hedging & Paraphrase Inflation Check
  const ledgerHedgings = new Map(params.ledger.claims.map((c) => [c.id, c.hedging]));
  for (const beat of params.script.beats) {
    for (const claimId of beat.usedClaimIds || []) {
      const originalHedging = ledgerHedgings.get(claimId);
      if (originalHedging && originalHedging !== "confirmed") {
        if (!/\b(?:selon|pourrait|serait|envisage|rapporte|allegue)\b/i.test(beat.spokenText || "")) {
          factualDriftFlags.push(`paraphrase_inflation: le claim ${claimId} était ${originalHedging} mais présenté comme certitude.`);
        }
      }
    }
  }

  if (factualDriftFlags.length > 0) {
    deductions.push({ reason: "Inflation de paraphrase ou perte de nuance par rapport au ledger source", points: 12 });
  }

  // 2. Temporal Validation (Future vs Historical)
  const hasFutureContent = FUTURE_DATE_MARKERS_RE.test(`${params.title} ${fullScriptText}`);
  if (hasFutureContent) {
    temporalWarnings.push("Échéance ou événement futur identifié : classé sous agenda planifié (pas de rappel historique manquant).");
  }

  // 3. Sensitivity & Decoupled Cautions
  const cleanedContext = stripEditorialBoilerplate(`${params.title} ${params.bodyContent}`);
  const isSensitive = isSensitiveTopic(cleanedContext);

  const editorialNotes: ScriptDriftAuditReport["editorialNotes"] = [];
  if (isSensitive) {
    editorialNotes.push({
      id: `note-${Date.now()}`,
      kind: "sensitivity",
      severity: "warning",
      message: "Sujet sensible ou sécuritaire identifié : relecture renforcée requise (aucun avertissement parlé par défaut).",
      createdAt: new Date().toISOString(),
    });
  }

  // 4. Cross-sequence metric/context-scoped numeric contradiction detector
  const contradictionsDetected = detectNumericContradictions(params.script.beats);
  if (contradictionsDetected.length > 0) {
    deductions.push({
      reason: `${contradictionsDetected.length} contradiction(s) numérique(s) détectée(s) entre séquences`,
      points: 15,
    });
    editorialNotes.push({
      id: `note-contra-${Date.now()}`,
      kind: "contradiction",
      severity: "warning",
      message: contradictionsDetected[0],
      createdAt: new Date().toISOString(),
    });
  }

  // 5. Scoring deductions
  if (params.script.beats.length < 3) {
    deductions.push({ reason: "Nombre de séquences insuffisant pour un format structuré", points: 20 });
  }
  const emptyBeats = params.script.beats.filter((b) => !(b.spokenText || "").trim()).length;
  if (emptyBeats > 0) {
    deductions.push({ reason: `${emptyBeats} séquence(s) vide(s) dans le script`, points: 25 });
  }

  const baseScore = 95;
  const totalDeductions = deductions.reduce((sum, d) => sum + d.points, 0);
  const adjustedQualityScore = Math.max(0, Math.min(100, baseScore - totalDeductions));

  return {
    factualDriftFlags,
    temporalWarnings,
    contradictionsDetected,
    isSensitive,
    editorialNotes,
    qualityScoreDeductions: deductions,
    adjustedQualityScore,
  };
}
