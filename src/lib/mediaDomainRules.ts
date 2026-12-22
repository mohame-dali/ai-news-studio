/**
 * Pure leaf domain rules for media auto-ingestion (`R-05`).
 * Extracted from `visualRanker.ts` to break the runtime circular dependency
 * `mediaIntelligence.ts <-> visualRanker.ts` without changing any public API.
 */

export const BLOCKED_COMMERCIAL_AUTO_DOMAINS = [
  "parliamentlive.tv",
  "cgtn.com",
  "webtv.un.org",
  "media.un.org",
] as const;

/**
 * Blocks domains excluded from commercial auto-ingestion (e.g. Parliament Live TV,
 * CGTN, UN Web TV) unless explicitly cleared manually by the editor.
 */
export function isBlockedCommercialAutoDomain(
  url?: string | null,
  options: { manualCleared?: boolean } = {}
): boolean {
  if (options.manualCleared) return false;
  const clean = String(url || "").trim().toLowerCase();
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.replace(/^www\./, "");
    return BLOCKED_COMMERCIAL_AUTO_DOMAINS.some(
      (domain) => host === domain || host.endsWith(`.${domain}`)
    );
  } catch {
    return BLOCKED_COMMERCIAL_AUTO_DOMAINS.some((domain) => clean.includes(domain));
  }
}
