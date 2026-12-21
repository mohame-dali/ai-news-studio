export const FALLBACK_OLLAMA_MODEL = "jpacifico/chocolatine-2.1:q4_k_m";

function readProcessEnv(key: string): string | undefined {
  const proc = (
    globalThis as typeof globalThis & {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process;
  const raw = proc?.env?.[key];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
}

function readImportMetaEnv(key: string): string | undefined {
  try {
    const metaEnv = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
    const raw = metaEnv?.[key];
    return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function resolveDefaultOllamaModel(overrides?: {
  viteEnv?: Record<string, string | undefined>;
  processEnv?: Record<string, string | undefined>;
}): string {
  const viteOverride = overrides?.viteEnv?.VITE_OLLAMA_MODEL;
  if (typeof viteOverride === "string" && viteOverride.trim().length > 0) {
    return viteOverride.trim();
  }

  const procOverride = overrides?.processEnv?.OLLAMA_MODEL;
  if (typeof procOverride === "string" && procOverride.trim().length > 0) {
    return procOverride.trim();
  }

  if (!overrides) {
    const viteModel = readImportMetaEnv("VITE_OLLAMA_MODEL");
    if (viteModel) return viteModel;
    const procModel = readProcessEnv("OLLAMA_MODEL");
    if (procModel) return procModel;
  }

  return FALLBACK_OLLAMA_MODEL;
}

export const DEFAULT_MODEL = resolveDefaultOllamaModel();
export const OLLAMA_URL = (
  readImportMetaEnv("VITE_OLLAMA_HOST") ||
  readProcessEnv("OLLAMA_HOST") ||
  "http://127.0.0.1:11434"
).replace(/\/+$/u, "");
