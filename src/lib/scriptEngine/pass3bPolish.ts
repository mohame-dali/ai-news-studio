/**
 * AI News Studio — Pass 3b Targeted De-Repetition & Factual Integrity Audit
 *
 * Strictly bounded 1-retry Ollama polish pass triggered ONLY when anti-repetition or lexical
 * diversity thresholds are crossed. Re-runs `scriptDriftAudit` and strict claim/number/date/
 * quote/hedging integrity checks before accepting any rewrite.
 */

import { requestOllamaJsonGenerate } from "@/services/ollamaClient";
import type { BroadcastScriptResult } from "./pass2BroadcastScript";
import type { FactLedgerResult } from "./pass1FactLedger";
import { auditCrossSlotDuplication, detectNgramRepetitions } from "./antiRepetition";
import { analyzeFrenchLexicalMetrics } from "./lexicalMetricsFr";
import { auditScriptDriftAndCompliance } from "./scriptDriftAudit";
import { PASS3B_POLISH_THRESHOLDS } from "./featureFlags";

// "Point de vigilance" peut être injecté n'importe où dans une phrase, pas
// seulement en début de texte : la détection ne doit donc pas être ancrée (^).
const SPOKEN_VIGILANCE_RE = /point\s+de\s+vigilance\s*[:–—-]\s*/i;
const SPOKEN_VIGILANCE_RE_GLOBAL = /point\s+de\s+vigilance\s*[:–—-]\s*/gi;
// Limites de sécurité pour le prompt : un script / ledger trop long tronquerait
// sinon la sortie LLM (num_predict fixe) et produirait invalid_llm_payload.
const MAX_PROMPT_SCRIPT_CHARS = 12_000;
const MAX_PROMPT_LEDGER_CHARS = 8_000;
const VALID_BEAT_ROLES = new Set([
  "HOOK",
  "WHAT_HAPPENED",
  "WHY_HOW",
  "CONCRETE_IMPACT",
  "RE_HOOK",
  "CLOSING",
]);

function truncateForPrompt(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n[… tronqué pour le prompt : ${value.length - maxChars} caractères omis …]`;
}
const HEDGING_MARKER_RE =
  /\b(?:selon|d['’]apr[eè]s|pourrait|pourraient|devrait|devraient|serait|seraient|aurait|auraient|pr[eé]sum[eé]|all[eé]gu[eé]|estim[eé]|conditionnel|[eé]ventuel(?:le|s|les)?|soup[cç]onn[eé]|susceptible|si\s+confirme|sous\s+r[eé]serve|annonc[eé]\s+comme|selon\s+des\s+sources)\b/i;

export interface Pass3bPolishOutcome {
  script: BroadcastScriptResult;
  triggered: boolean;
  applied: boolean;
  rejectedReason?: string;
}

export function stripSpokenVigilanceInjection(text: string): string {
  if (!text) return text;
  if (!SPOKEN_VIGILANCE_RE.test(text)) return text;
  return text.replace(SPOKEN_VIGILANCE_RE_GLOBAL, " ").replace(/\s{2,}/g, " ").trim();
}

function collectNumericTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const matches = text.match(/\d+(?:[\s\u00a0\u202f]\d{3})*(?:[.,]\d+)?/g) || [];
  for (const m of matches) {
    tokens.add(m.replace(/[\s\u00a0\u202f]/g, "").replace(",", "."));
  }
  return tokens;
}

function collectQuotedSpans(text: string): string[] {
  const spans: string[] = [];
  const guillemetRe = /«\s*([^»]{4,})\s*»/g;
  const quoteRe = /"([^"]{4,})"/g;
  let match: RegExpExecArray | null;
  while ((match = guillemetRe.exec(text)) !== null) {
    spans.push(match[1].trim().toLowerCase());
  }
  while ((match = quoteRe.exec(text)) !== null) {
    spans.push(match[1].trim().toLowerCase());
  }
  return spans;
}

function verifyPolishIntegrity(
  original: BroadcastScriptResult,
  polished: BroadcastScriptResult,
  ledger: FactLedgerResult
): string | null {
  const nonConfirmedClaimIds = new Set(
    ledger.claims.filter((c) => c.hedging !== "confirmed").map((c) => c.id)
  );

  // 0. Le polissage ne doit ni ajouter ni supprimer de séquence, ni changer
  //    le rôle d'une séquence existante.
  if (polished.beats.length !== original.beats.length) {
    return `beat_count_changed:${original.beats.length}->${polished.beats.length}`;
  }
  for (let i = 0; i < original.beats.length; i++) {
    const polRole = polished.beats[i]?.role;
    if (!VALID_BEAT_ROLES.has(polRole as string) || polRole !== original.beats[i]?.role) {
      return `beat_role_changed:${i}`;
    }
  }

  // 1. All original claim IDs must be preserved across beats
  const originalClaimIds = new Set(original.beats.flatMap((b) => b.usedClaimIds || []));
  const polishedClaimIds = new Set(polished.beats.flatMap((b) => b.usedClaimIds || []));
  for (const id of originalClaimIds) {
    if (!polishedClaimIds.has(id)) {
      return `claim_id_dropped:${id}`;
    }
  }

  // 2. Numeric tokens (numbers & years/dates) must not be altered or dropped
  const originalSpokenAll = original.beats.map((b) => b.spokenText).join(" ");
  const polishedSpokenAll = polished.beats.map((b) => b.spokenText).join(" ");
  const origNumbers = collectNumericTokens(originalSpokenAll);
  const polNumbers = collectNumericTokens(polishedSpokenAll);
  for (const num of origNumbers) {
    if (!polNumbers.has(num)) {
      return `number_or_date_drifted:${num}`;
    }
  }
  for (const num of polNumbers) {
    if (!origNumbers.has(num)) {
      return `number_or_date_added:${num}`;
    }
  }

  // 3. Quoted spans must remain intact
  const origQuotes = collectQuotedSpans(originalSpokenAll);
  const polLower = polishedSpokenAll.toLowerCase();
  for (const q of origQuotes) {
    if (!polLower.includes(q)) {
      return "quote_altered_or_dropped";
    }
  }

  // 4. Hedging qualifiers on beats tied to non-confirmed claims must not be dropped
  for (let i = 0; i < original.beats.length; i++) {
    const origBeat = original.beats[i];
    const hasNonConfirmedClaim = (origBeat.usedClaimIds || []).some((id) =>
      nonConfirmedClaimIds.has(id)
    );
    const origHasHedging = HEDGING_MARKER_RE.test(origBeat.spokenText || "");
    if (origHasHedging || hasNonConfirmedClaim) {
      const polBeat = polished.beats[i];
      // Exiger le hedging dans les deux cas : un claim non confirmé sans
      // marqueur d'origine doit en gagner un, pas seulement le conserver.
      if (!polBeat || !HEDGING_MARKER_RE.test(polBeat.spokenText || "")) {
        return `hedging_dropped_beat_${i}`;
      }
    }
  }

  // 5. Guarantee zero spoken "Point de vigilance" injection introduced by rewrite
  const origHasVigilance = original.beats.some((b) => SPOKEN_VIGILANCE_RE.test(b.spokenText));
  const polHasVigilance = polished.beats.some((b) => SPOKEN_VIGILANCE_RE.test(b.spokenText));
  if (!origHasVigilance && polHasVigilance) {
    return "spoken_vigilance_injected";
  }

  return null;
}

export async function polishPass3bScriptWithReport(params: {
  title: string;
  script: BroadcastScriptResult;
  ledger: FactLedgerResult;
  bodyContent: string;
  signal?: AbortSignal;
  generateFn?: (args: {
    prompt: string;
    options: { temperature: number; num_predict: number };
    signal?: AbortSignal;
  }) => Promise<{ data?: any }>;
}): Promise<Pass3bPolishOutcome> {
  const slots: Record<string, string> = {
    hook: params.script.hooks[params.script.selectedHookIndex]?.text || "",
  };
  params.script.beats.forEach((b, idx) => {
    slots[`beat_${idx}_onScreen`] = b.onScreenHook;
    slots[`beat_${idx}_spoken`] = b.spokenText;
  });

  const duplication = auditCrossSlotDuplication(slots, PASS3B_POLISH_THRESHOLDS.crossSlotJaccard);
  const spokenTexts = params.script.beats.map((b) => b.spokenText);
  const ngrams = detectNgramRepetitions(spokenTexts);
  const lexical = analyzeFrenchLexicalMetrics(spokenTexts.join(" "));

  const crossesLexicalThreshold =
    lexical.wordCount >= PASS3B_POLISH_THRESHOLDS.minWordCountForLexicalCheck &&
    (lexical.mtld < PASS3B_POLISH_THRESHOLDS.minMtld ||
      lexical.mattr < PASS3B_POLISH_THRESHOLDS.minMattr);

  const hasOverlap =
    duplication.some((d) => d.isFlagged) ||
    ngrams.repeated3Grams.length >= PASS3B_POLISH_THRESHOLDS.repeated3GramsCount ||
    crossesLexicalThreshold;

  if (!hasOverlap) {
    return { script: params.script, triggered: false, applied: false };
  }

  const prompt = `Tu es rédacteur en chef expert en journalisme audiovisuel français.
Le script actuel présente des redondances de formulation ou des répétitions de séquences.
Règles impératives :
1. Réécris les textes des séquences (beats) et des accroches pour éliminer les répétitions lexicales et les redondances entre les slots.
2. CONSERVE 100 % des identifiants de faits (usedClaimIds), des chiffres, des dates, des noms propres, des citations et des nuances de hedging du ledger source.
3. Zéro invention de faits nouveaux. N'ajoute JAMAIS de formule orale « Point de vigilance : ».
4. Vocabulaire français varié, actif, sans clichés d'IA.

Script original à polir :
${truncateForPrompt(JSON.stringify(params.script, null, 2), MAX_PROMPT_SCRIPT_CHARS)}

Ledger de faits certifiés :
${truncateForPrompt(JSON.stringify(params.ledger.claims, null, 2), MAX_PROMPT_LEDGER_CHARS)}

Renvoie l'objet JSON complet mis à jour au même format BroadcastScriptResult.`;

  try {
    const caller = params.generateFn || requestOllamaJsonGenerate;
    const res = await caller({
      prompt,
      options: { temperature: 0.25, num_predict: 1600 },
      signal: params.signal,
    });

    if (!res.data || !Array.isArray(res.data.beats)) {
      return {
        script: params.script,
        triggered: true,
        applied: false,
        rejectedReason: "invalid_llm_payload",
      };
    }

    const polishedScript: BroadcastScriptResult = {
      hooks: Array.isArray(res.data.hooks) ? res.data.hooks : params.script.hooks,
      selectedHookIndex:
        typeof res.data.selectedHookIndex === "number"
          ? res.data.selectedHookIndex
          : params.script.selectedHookIndex,
      beats: res.data.beats.map((b: any, idx: number) => ({
        role: b.role || params.script.beats[idx]?.role || "WHAT_HAPPENED",
        onScreenHook: String(
          b.onScreenHook || params.script.beats[idx]?.onScreenHook || "ACTUALITÉ"
        ).slice(0, 45),
        spokenText: String(b.spokenText ?? params.script.beats[idx]?.spokenText ?? ""),
        usedClaimIds: Array.isArray(b.usedClaimIds)
          ? b.usedClaimIds
          : params.script.beats[idx]?.usedClaimIds || [],
        visualCue: b.visualCue ||
          params.script.beats[idx]?.visualCue || {
            subjectKeywords: [],
            visualType: "documentary",
          },
        evidenceBlock: b.evidenceBlock || params.script.beats[idx]?.evidenceBlock,
      })),
      closingSynthesis: stripSpokenVigilanceInjection(
        String(res.data.closingSynthesis || params.script.closingSynthesis)
      ),
    };

    const integrityRejection = verifyPolishIntegrity(
      params.script,
      polishedScript,
      params.ledger
    );
    if (integrityRejection) {
      return {
        script: params.script,
        triggered: true,
        applied: false,
        rejectedReason: integrityRejection,
      };
    }

    const audit = auditScriptDriftAndCompliance({
      title: params.title,
      bodyContent: params.bodyContent,
      ledger: params.ledger,
      script: polishedScript,
    });

    if (audit.factualDriftFlags.length > 0 || audit.contradictionsDetected.length > 0) {
      return {
        script: params.script,
        triggered: true,
        applied: false,
        rejectedReason:
          audit.factualDriftFlags.length > 0
            ? `factual_drift:${audit.factualDriftFlags[0]}`
            : `numeric_contradiction:${audit.contradictionsDetected[0]}`,
      };
    }

    return {
      script: {
        ...polishedScript,
        beats: polishedScript.beats.map((b) => ({
          ...b,
          spokenText: stripSpokenVigilanceInjection(b.spokenText),
        })),
      },
      triggered: true,
      applied: true,
    };
  } catch {
    return {
      script: params.script,
      triggered: true,
      applied: false,
      rejectedReason: "llm_error",
    };
  }
}

export async function polishPass3bScript(params: {
  title: string;
  script: BroadcastScriptResult;
  ledger: FactLedgerResult;
  bodyContent: string;
  signal?: AbortSignal;
}): Promise<BroadcastScriptResult> {
  const outcome = await polishPass3bScriptWithReport(params);
  return outcome.script;
}
