/**
 * AI News Studio — Pass 3b Targeted De-Repetition & Factual Integrity Audit
 */

import { requestOllamaJsonGenerate } from "@/services/ollamaClient";
import type { BroadcastScriptResult } from "./pass2BroadcastScript";
import type { FactLedgerResult } from "./pass1FactLedger";
import { auditCrossSlotDuplication, detectNgramRepetitions } from "./antiRepetition";
import { auditScriptDriftAndCompliance } from "./scriptDriftAudit";

export async function polishPass3bScript(params: {
  title: string;
  script: BroadcastScriptResult;
  ledger: FactLedgerResult;
  bodyContent: string;
  signal?: AbortSignal;
}): Promise<BroadcastScriptResult> {
  const slots: Record<string, string> = {
    hook: params.script.hooks[params.script.selectedHookIndex]?.text || "",
  };
  params.script.beats.forEach((b, idx) => {
    slots[`beat_${idx}_onScreen`] = b.onScreenHook;
    slots[`beat_${idx}_spoken`] = b.spokenText;
  });

  const duplication = auditCrossSlotDuplication(slots, 0.55);
  const ngrams = detectNgramRepetitions(params.script.beats.map((b) => b.spokenText));

  const hasOverlap = duplication.some((d) => d.isFlagged) || ngrams.repeated3Grams.length > 2;
  if (!hasOverlap) {
    return params.script; // Clean, no polish needed
  }

  // Targeted Ollama rewrite prompt for de-repetition
  const prompt = `Tu es rédacteur en chef expert en journalisme audiovisuel français.
Le script actuel présente des redondances de formulation ou des répétitions de séquences.
Règles impératives :
1. Réécris les textes des séquences (beats) et des accroches pour éliminer les répétitions lexicales et les redondances entre les slots.
2. CONSERVE 100% des identifiants de faits (usedClaimIds), des chiffres, des dates, des noms propres, des citations et des nuances de hedging du ledger source.
3. Zéro invention de faits nouveaux.
4. Vocabulaire français varié, actif, sans clichés d'IA.

Script original à polir :
${JSON.stringify(params.script, null, 2)}

Ledger de faits certifiés :
${JSON.stringify(params.ledger.claims, null, 2)}

Renvoie l'objet JSON complet mis à jour au même format BroadcastScriptResult.`;

  try {
    const res = await requestOllamaJsonGenerate<any>({
      prompt,
      options: { temperature: 0.25, num_predict: 1600 },
      signal: params.signal,
    });

    if (!res.data || !Array.isArray(res.data.beats)) {
      return params.script;
    }

    const polishedScript: BroadcastScriptResult = {
      hooks: Array.isArray(res.data.hooks) ? res.data.hooks : params.script.hooks,
      selectedHookIndex: typeof res.data.selectedHookIndex === "number" ? res.data.selectedHookIndex : params.script.selectedHookIndex,
      beats: res.data.beats.map((b: any, idx: number) => ({
        role: b.role || params.script.beats[idx]?.role || "WHAT_HAPPENED",
        onScreenHook: String(b.onScreenHook || params.script.beats[idx]?.onScreenHook || "ACTUALITÉ").slice(0, 45),
        spokenText: String(b.spokenText || params.script.beats[idx]?.spokenText || ""),
        usedClaimIds: Array.isArray(b.usedClaimIds) ? b.usedClaimIds : (params.script.beats[idx]?.usedClaimIds || []),
        visualCue: b.visualCue || params.script.beats[idx]?.visualCue || { subjectKeywords: [], visualType: "documentary" },
        evidenceBlock: b.evidenceBlock || params.script.beats[idx]?.evidenceBlock,
      })),
      closingSynthesis: String(res.data.closingSynthesis || params.script.closingSynthesis),
    };

    // Audit factual drift on polished script
    const audit = auditScriptDriftAndCompliance({
      title: params.title,
      bodyContent: params.bodyContent,
      ledger: params.ledger,
      script: polishedScript,
    });

    if (audit.factualDriftFlags.length > 0) {
      // Reject polish if factual drift detected, keep original script
      return params.script;
    }

    return polishedScript;
  } catch {
    return params.script;
  }
}
