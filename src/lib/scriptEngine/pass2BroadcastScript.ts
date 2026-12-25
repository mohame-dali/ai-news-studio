/**
 * AI News Studio — Pass 2: Source-Grounded Broadcast Script Generator
 */

import { requestOllamaJsonGenerate } from "@/services/ollamaClient";
import { pass2ScriptSchema, toOllamaFormatSchema } from "./schemas";
import type { FactLedgerResult } from "./pass1FactLedger";
import type { HybridEditorialFormatMode } from "@/types";
import { BROADCAST_WRITING_CORE_RULES } from "./newsroomStyleRules";

export interface BroadcastScriptResult {
  hooks: Array<{ variant: "pattern_interrupt" | "tension_or_stakes" | "concrete_number_or_fact"; text: string }>;
  selectedHookIndex: number;
  beats: Array<{
    role: "HOOK" | "WHAT_HAPPENED" | "WHY_HOW" | "CONCRETE_IMPACT" | "RE_HOOK" | "CLOSING";
    onScreenHook: string;
    spokenText: string;
    usedClaimIds: string[];
    visualCue: {
      subjectKeywords: string[];
      visualType: "documentary" | "vector_scene" | "data_chart" | "map" | "quote_card" | "kinetic_typography";
      overlayText?: string;
    };
    evidenceBlock?: {
      type: "highlighted_doc" | "archival_cutout" | "minimal_map" | "simple_chart" | "pull_quote";
      claimId?: string;
      highlightSpan?: string;
      documentExcerpt?: string;
      sourcePublisher?: string;
    };
  }>;
  closingSynthesis: string;
  /** P7 — Expression de recherche TikTok (optionnelle, rétro-compatible). */
  searchKeyword?: string;
}

export async function generatePass2BroadcastScript(params: {
  title: string;
  ledger: FactLedgerResult;
  formatMode?: HybridEditorialFormatMode;
  stylePreset?: string;
  /** P7 — Expression de recherche TikTok exacte à verrouiller dans l'ouverture. */
  searchKeyword?: string;
  signal?: AbortSignal;
}): Promise<BroadcastScriptResult> {
  const ledgerJson = JSON.stringify(params.ledger.claims, null, 2);
  const isVox = params.stylePreset?.startsWith("vox_");

  const voxInstructions = isVox
    ? `
Règles spécifiques au format Vox Explainer (${params.stylePreset}) :
- Structure : Amorce par une ancre visuelle concrète → question de curiosité explicite → 3 à 5 séquences de preuves (25 à 40 mots chacune, 1 idée visuelle par séquence) → retour à l'ancre d'ouverture pour la conclusion.
- Renseigne 'evidenceBlock' pour chaque séquence ('highlighted_doc' | 'archival_cutout' | 'minimal_map' | 'simple_chart' | 'pull_quote') en liant un claimId certifié du ledger et un highlightSpan textuel exact extrait du fait.`
    : "";

  const prompt = `Tu es réalisateur et rédacteur en chef pour une chaîne d'information française.
À partir UNIQUEMENT du grand livre de faits (ledger) certifié ci-dessous, rédige un script vidéo broadcast percutant.
Règles strictes :
- Zéro invention de faits, de chiffres, de dates ou d'acteurs absents du ledger.
- Respecte la typographie française (« … », espace insécable avant : ; ! ?).
- Fournis 3 variantes d'accroche (hook) distinctes (pattern_interrupt, tension_or_stakes, concrete_number_or_fact) et sélectionne la meilleure.
- Chaque séquence (beat) doit comporter un onScreenHook (<= 6 mots, complémentaire sans répéter le texte parlé à l'identique), un spokenText (une seule idée claire par phrase), et un visualCue entièrement découplé (sans mots de format de broadcast comme vidéo/podcast).${
    params.searchKeyword?.trim()
      ? `\n- Mot-clé de recherche (SEO TikTok) : « ${params.searchKeyword.trim().slice(0, 80)} » — la première phrase du script doit contenir exactement cette expression, sans la modifier ni la traduire.`
      : ""
  }
${BROADCAST_WRITING_CORE_RULES}
${voxInstructions}

Ledger de faits certifiés :
${ledgerJson}

Titre du sujet : ${params.title}
Format : ${params.formatMode || "AUTO"}

Renvoie un objet JSON conforme au schéma.`;

  const schema = toOllamaFormatSchema(pass2ScriptSchema);
  const res = await requestOllamaJsonGenerate<any>({
    prompt,
    options: {
      temperature: 0.35,
      num_predict: 1600,
    },
    format: schema,
    signal: params.signal,
  });

  const data = res.data || {};
  const hooks = Array.isArray(data.hooks) ? data.hooks : [{ variant: "concrete_number_or_fact", text: params.title }];
  const beats = Array.isArray(data.beats) ? data.beats : [];

  return {
    hooks,
    selectedHookIndex: typeof data.selectedHookIndex === "number" ? data.selectedHookIndex : 0,
    beats: beats.map((b: any) => ({
      role: b.role || "WHAT_HAPPENED",
      onScreenHook: String(b.onScreenHook || "ACTUALITÉ").slice(0, 45),
      spokenText: String(b.spokenText || ""),
      usedClaimIds: Array.isArray(b.usedClaimIds) ? b.usedClaimIds : [],
      visualCue: {
        subjectKeywords: Array.isArray(b.visualCue?.subjectKeywords) ? b.visualCue.subjectKeywords : [],
        visualType: b.visualCue?.visualType || "documentary",
        overlayText: b.visualCue?.overlayText ? String(b.visualCue.overlayText) : undefined,
      },
      evidenceBlock: b.evidenceBlock
        ? {
            type: b.evidenceBlock.type || "highlighted_doc",
            claimId: b.evidenceBlock.claimId,
            highlightSpan: b.evidenceBlock.highlightSpan,
            documentExcerpt: b.evidenceBlock.documentExcerpt,
            sourcePublisher: b.evidenceBlock.sourcePublisher,
          }
        : undefined,
    })),
    closingSynthesis: String(data.closingSynthesis || ""),
    ...(typeof data.searchKeyword === "string" && data.searchKeyword.trim()
      ? { searchKeyword: data.searchKeyword.trim().slice(0, 80) }
      : params.searchKeyword?.trim()
        ? { searchKeyword: params.searchKeyword.trim().slice(0, 80) }
        : {}),
  };
}
