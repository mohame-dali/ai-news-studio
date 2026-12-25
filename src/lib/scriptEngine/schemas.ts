/**
 * AI News Studio — Zod Schemas & JSON Schema Exporter for Ollama Structured Outputs
 */

import { z } from "zod";

export const pass1ClaimSchema = z.object({
  id: z.string(),
  exactExcerpt: z.string(),
  hedging: z.enum(["confirmed", "reported", "alleged", "conditional", "projected"]),
  timeframe: z.enum(["past", "present", "future"]),
  numbers: z.array(
    z.object({
      value: z.string(),
      unit: z.string().optional(),
      denominator: z.string().optional(),
    })
  ).optional(),
  publisher: z.string().optional(),
  claimType: z.enum(["factual", "statistical", "quoted", "opinion", "prediction", "context"]),
  evidenceStatus: z.enum(["no_evidence", "contradictory_evidence", "verified"]),
});

export const pass1LedgerSchema = z.object({
  claims: z.array(pass1ClaimSchema),
  summary: z.string(),
});

export const pass2EvidenceBlockSchema = z.object({
  type: z.enum(["highlighted_doc", "archival_cutout", "minimal_map", "simple_chart", "pull_quote"]),
  claimId: z.string().optional(),
  highlightSpan: z.string().optional(),
  documentExcerpt: z.string().optional(),
  sourcePublisher: z.string().optional(),
});

export const pass2BeatSchema = z.object({
  role: z.enum(["HOOK", "WHAT_HAPPENED", "WHY_HOW", "CONCRETE_IMPACT", "RE_HOOK", "CLOSING"]),
  onScreenHook: z.string().max(45), // <= 6 words approximately
  spokenText: z.string(),
  usedClaimIds: z.array(z.string()),
  visualCue: z.object({
    subjectKeywords: z.array(z.string()),
    visualType: z.enum(["documentary", "vector_scene", "data_chart", "map", "quote_card", "kinetic_typography"]),
    overlayText: z.string().optional(),
  }),
  evidenceBlock: pass2EvidenceBlockSchema.optional(),
});

export const pass2ScriptSchema = z.object({
  hooks: z.array(
    z.object({
      variant: z.enum(["pattern_interrupt", "tension_or_stakes", "concrete_number_or_fact"]),
      text: z.string(),
    })
  ),
  selectedHookIndex: z.number().int().min(0).max(2),
  beats: z.array(pass2BeatSchema),
  closingSynthesis: z.string(),
  /** P7 — Expression de recherche TikTok (optionnelle, rétro-compatible). */
  searchKeyword: z.string().optional(),
});

/**
 * Converts a Zod schema to JSON Schema for Ollama structured outputs.
 * Compatible with zod v4 / standard zod json schema export patterns.
 */
export function toOllamaFormatSchema(zodSchema: z.ZodType): Record<string, unknown> {
  try {
    if (typeof (zodSchema as any).toJSONSchema === "function") {
      return (zodSchema as any).toJSONSchema();
    }
    // Fallback minimal JSON Schema structure
    return {
      type: "object",
      properties: {},
    };
  } catch {
    return { type: "object" };
  }
}
