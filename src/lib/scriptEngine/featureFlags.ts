/**
 * AI News Studio — Safe Feature Flags for Script Engine (Vite & Node/tsx compatible)
 *
 * Uses guarded `import.meta.env` access ONLY (never bare `process.env` in browser bundles).
 * Server-side connector flags live exclusively under `server/`.
 */

export interface ScriptEngineFlags {
  /** Pure, zero-cost, non-mutating diagnostics (antiRepetition, lexicalMetricsFr, deterministic French rules). */
  enableRichnessDiagnostics: boolean;
  /** Bounded 1-retry Ollama polish pass when repetition or lexical diversity thresholds are crossed. */
  enablePass3bPolish: boolean;
  /** Optional French Wikipedia REST summary enrichment via backend `/api/context/wikipedia`. */
  enableWikipediaContextEnrichment: boolean;
  /** Optional LanguageTool check via backend loopback-only `/api/context/languagetool`. */
  enableLanguageToolCheck: boolean;
}

export const PASS3B_POLISH_THRESHOLDS = {
  crossSlotJaccard: 0.55,
  repeated3GramsCount: 2,
  minMtld: 32,
  minMattr: 0.55,
  minWordCountForLexicalCheck: 20,
} as const;

export function readSafeClientEnv(key: string): string | undefined {
  try {
    const meta =
      typeof import.meta !== "undefined"
        ? (import.meta as unknown as { env?: Record<string, unknown> })
        : undefined;
    const value = meta?.env?.[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
  } catch {
    // Gracefully ignore runtimes where import.meta is unavailable
  }
  return undefined;
}

function parseBoolEnv(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined) return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") {
    return false;
  }
  return defaultValue;
}

export function getScriptEngineFlags(overrides?: Partial<ScriptEngineFlags>): ScriptEngineFlags {
  return {
    enableRichnessDiagnostics:
      typeof overrides?.enableRichnessDiagnostics === "boolean"
        ? overrides.enableRichnessDiagnostics
        : parseBoolEnv(readSafeClientEnv("VITE_SCRIPT_ENGINE_DIAGNOSTICS"), true),
    enablePass3bPolish:
      typeof overrides?.enablePass3bPolish === "boolean"
        ? overrides.enablePass3bPolish
        : parseBoolEnv(readSafeClientEnv("VITE_SCRIPT_ENGINE_PASS3B_POLISH"), false),
    enableWikipediaContextEnrichment:
      typeof overrides?.enableWikipediaContextEnrichment === "boolean"
        ? overrides.enableWikipediaContextEnrichment
        : parseBoolEnv(readSafeClientEnv("VITE_SCRIPT_ENGINE_WIKIPEDIA_CONTEXT"), false),
    enableLanguageToolCheck:
      typeof overrides?.enableLanguageToolCheck === "boolean"
        ? overrides.enableLanguageToolCheck
        : parseBoolEnv(readSafeClientEnv("VITE_SCRIPT_ENGINE_LANGUAGETOOL"), false),
  };
}
