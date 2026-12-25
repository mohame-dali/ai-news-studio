/**
 * AI News Studio — French Style Rules Linter & Optional Loopback LanguageTool Connector
 */

import { getScriptEngineFlags } from "./featureFlags.ts";

export interface StyleLintIssue {
  ruleId: string;
  message: string;
  severity: "error" | "warning" | "info";
  snippet?: string;
}

export interface StyleLintReport {
  issues: StyleLintIssue[];
  passed: boolean;
  checkedCount: number;
}

const PLEONASMS_PATTERNS: Array<{ pattern: RegExp; message: string }> = [
  { pattern: /\bmonter\s+en\s+haut\b/i, message: "Pléonasme : 'monter en haut' (préférer 'monter')." },
  { pattern: /\bdescendre\s+en\s+bas\b/i, message: "Pléonasme : 'descendre en bas' (préférer 'descendre')." },
  { pattern: /\bprévoir\s+à\s+l['’]avance\b/i, message: "Pléonasme : 'prévoir à l'avance' (préférer 'prévoir')." },
  { pattern: /\bau\s+jour\s+d['’]aujourd['’]hui\b/i, message: "Pléonasme : 'au jour d'aujourd'hui' (préférer 'aujourd'hui')." },
  { pattern: /\bune\s+fois\s+que\s+c['’]est\s+fait\b/i, message: "Formulation lourde." },
];

const BLOATED_NOMINALIZATIONS: Array<{ pattern: RegExp; replacement: string; message: string }> = [
  {
    pattern: /\bprocéder\s+à\s+la\s+vérification\s+de\b/i,
    replacement: "vérifier",
    message: "Nominalisation lourde ('procéder à la vérification de' -> 'vérifier').",
  },
  {
    pattern: /\bmener\s+une\s+enquête\s+sur\b/i,
    replacement: "enquêter sur",
    message: "Nominalisation alourdie.",
  },
  {
    pattern: /\bprendre\s+la\s+décision\s+de\b/i,
    replacement: "décider de",
    message: "Préférer le verbe direct.",
  },
];

const FRENCH_ANGLICISMS: Array<{ pattern: RegExp; replacement: string; message: string }> = [
  {
    pattern: /\bfaire\s+(?:du\s+)?sens\b/i,
    replacement: "avoir du sens",
    message: "Anglicisme : « faire sens » (préférer « avoir du sens »).",
  },
  {
    pattern: /\bimpactant(?:e|s|es)?\b/i,
    replacement: "marquant",
    message: "Anglicisme fréquent : « impactant » (préférer « marquant » ou « déterminant »).",
  },
  {
    pattern: /\bsolutionner\b/i,
    replacement: "résoudre",
    message: "Préférer « résoudre » à « solutionner ».",
  },
  {
    pattern: /\b(?:un|le|des|les)\s+challenges?\b/i,
    replacement: "défi",
    message: "Anglicisme : « challenge » (préférer « défi » ou « enjeu »).",
  },
  {
    pattern: /\b(?:une|la|des|les)\s+updates?\b/i,
    replacement: "mise à jour",
    message: "Anglicisme : « update » (préférer « mise à jour »).",
  },
  {
    pattern: /\b(?:monde|transformation|outil|secteur|marché)\s+digital(?:e|s|es)?\b/i,
    replacement: "numérique",
    message: "Anglicisme : en français journalistique, préférer « numérique » à « digital ».",
  },
];

const MAX_SPOKEN_SENTENCE_WORDS = 34;

export function lintFrenchTextRules(text: string): StyleLintReport {
  if (!text) return { issues: [], passed: true, checkedCount: 0 };
  const issues: StyleLintIssue[] = [];

  for (const pleo of PLEONASMS_PATTERNS) {
    if (pleo.pattern.test(text)) {
      issues.push({
        ruleId: "french-pleonasm",
        message: pleo.message,
        severity: "warning",
      });
    }
  }

  for (const nom of BLOATED_NOMINALIZATIONS) {
    if (nom.pattern.test(text)) {
      issues.push({
        ruleId: "bloated-nominalization",
        message: nom.message,
        severity: "info",
        snippet: nom.replacement,
      });
    }
  }

  for (const ang of FRENCH_ANGLICISMS) {
    if (ang.pattern.test(text)) {
      issues.push({
        ruleId: "french-anglicism",
        message: ang.message,
        severity: "info",
        snippet: ang.replacement,
      });
    }
  }

  // Spoken broadcast pacing: flag overly long sentences (> 34 words).
  // Les abréviations (M., Dr., Mme. …) ne terminent pas une phrase : leur
  // point est neutralisé avant le découpage pour éviter les faux positifs.
  const sentences = text
    .replace(/\b(M|Mme|Mlle|Dr|Pr|St|Me|Mgr)\./g, "$1")
    .split(/[.!?…]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const sentence of sentences) {
    const wordCount = sentence.split(/\s+/).filter(Boolean).length;
    if (wordCount > MAX_SPOKEN_SENTENCE_WORDS) {
      issues.push({
        ruleId: "long-spoken-sentence",
        message: `Phrase longue pour la voix off (${wordCount} mots ; viser ≤ ${MAX_SPOKEN_SENTENCE_WORDS}).`,
        severity: "warning",
        snippet: `${sentence.slice(0, 80)}${sentence.length > 80 ? "…" : ""}`,
      });
    }
  }

  // French high-punctuation typography spacing (ignore URLs and clock times like 12:30)
  const sanitizedForPunct = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\b\d{1,2}:\d{2}\b/g, " ");
  if (/[\p{L}\p{N}][;!?]/u.test(sanitizedForPunct) || /[\p{L}]:(?=\s|$)/u.test(sanitizedForPunct)) {
    issues.push({
      ruleId: "french-typography-spacing",
      message: "Typographie française : insérer une espace insécable avant « : », « ; », « ! » et « ? ».",
      severity: "info",
    });
  }

  // Check duplicate consecutive words (Unicode-safe for French accents).
  // Uniquement à l'intérieur d'une même phrase : « … fin. Fin … » n'est pas
  // une duplication, c'est une reprise en début de phrase.
  for (const sentence of sentences) {
    const words = sentence.toLowerCase().split(/\s+/);
    for (let i = 0; i < words.length - 1; i++) {
      const w1 = words[i].replace(/[^\p{L}\p{N}]/gu, "");
      const w2 = words[i + 1].replace(/[^\p{L}\p{N}]/gu, "");
      if (w1.length > 2 && w1 === w2) {
        issues.push({
          ruleId: "duplicate-consecutive-word",
          message: `Mot consécutif dupliqué : '${w1}'`,
          severity: "error",
        });
      }
    }
  }

  // checkedCount compte les règles réellement exécutées, pas la longueur du
  // texte : un groupe de motifs + découpage des phrases + typographie +
  // détection des doublons.
  const checkedCount =
    PLEONASMS_PATTERNS.length +
    BLOATED_NOMINALIZATIONS.length +
    FRENCH_ANGLICISMS.length +
    3;

  return {
    issues,
    passed: issues.filter((i) => i.severity === "error").length === 0,
    checkedCount,
  };
}

const MAX_LANGUAGETOOL_RESPONSE_BYTES = 512 * 1024;

function isLoopbackIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  return nums[0] === 127;
}

function isIpv4MappedLoopback(hostname: string): boolean {
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (!bare.startsWith("::ffff:")) return false;
  const suffix = bare.slice("::ffff:".length);
  if (isLoopbackIpv4(suffix)) return true;
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(suffix);
  if (!hexMatch) return false;
  const hi = Number.parseInt(hexMatch[1], 16);
  return (hi >> 8) === 127;
}

/**
 * Validates that an optional LanguageTool URL points strictly to loopback (SSRF defense).
 */
export function isLoopbackUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const hostname = parsed.hostname.toLowerCase();
    return (
      hostname === "localhost" ||
      hostname === "::1" ||
      hostname === "[::1]" ||
      isLoopbackIpv4(hostname) ||
      isIpv4MappedLoopback(hostname)
    );
  } catch {
    return false;
  }
}

async function readBoundedTextResponse(res: Response, maxBytes: number): Promise<string | null> {
  const contentLength = res.headers?.get("content-length");
  if (contentLength && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
  }
  if (!res.body) {
    // Sans flux, on ne peut pas appliquer le plafond sans tout mettre en
    // mémoire. On n'accepte res.text() que si l'en-tête Content-Length (déjà
    // vérifié ci-dessus) garantit que le corps tient dans le plafond ; sinon
    // refus fail-open.
    if (!contentLength || !/^\d+$/.test(contentLength.trim())) return null;
    const text = await res.text();
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : null;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let totalBytes = 0;
  let result = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        result += decoder.decode(value, { stream: true });
      }
    }
    result += decoder.decode();
    return result;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Optional fail-open LanguageTool adapter (loopback URL must be explicitly supplied by caller).
 * Kept for server-side callers and direct loopback unit tests; browser code should use `checkLanguageToolViaServer`.
 * Fails open (returns empty issues) on timeout, redirect, oversized response, network error, or invalid/non-loopback URL.
 */
export async function checkLanguageToolOptional(
  text: string,
  languageToolUrl?: string,
  fetchImpl: typeof fetch = fetch
): Promise<StyleLintIssue[]> {
  const url = languageToolUrl?.trim();
  if (!url || !text || !isLoopbackUrl(url)) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200); // 1.2s timeout fail-open
  try {
    const body = new URLSearchParams({
      text,
      language: "fr",
    });

    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      redirect: "manual",
      signal: controller.signal,
    });

    // Reject any redirect so callers cannot bounce off loopback to arbitrary targets
    if (res.status >= 300 && res.status < 400) return [];
    if (!res.ok) return [];

    const rawBody = await readBoundedTextResponse(res, MAX_LANGUAGETOOL_RESPONSE_BYTES);
    if (!rawBody) return [];

    const data = JSON.parse(rawBody) as { matches?: Array<{ message: string; rule?: { id: string } }> };
    if (!Array.isArray(data.matches)) return [];

    return data.matches.map((m) => ({
      ruleId: m.rule?.id || "languagetool-rule",
      message: m.message,
      severity: "warning",
    }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Browser-safe LanguageTool check routed strictly through backend `/api/context/languagetool`.
 * Disabled by default unless `VITE_SCRIPT_ENGINE_LANGUAGETOOL` or `options.enabled` is true.
 * Fails open (returns empty issues) on any error or offline backend.
 */
export async function checkLanguageToolViaServer(
  text: string,
  options?: { enabled?: boolean; fetchImpl?: typeof fetch; apiBase?: string }
): Promise<StyleLintIssue[]> {
  const flags = getScriptEngineFlags(
    typeof options?.enabled === "boolean"
      ? { enableLanguageToolCheck: options.enabled }
      : undefined
  );
  if (!flags.enableLanguageToolCheck || !text?.trim()) return [];

  const base = (options?.apiBase || "").replace(/\/+$/, "");
  // Une apiBase explicite doit être loopback (même garde SSRF que
  // checkLanguageToolOptional) ; une base vide donne un endpoint relatif
  // same-origin, autorisé.
  if (base && !isLoopbackUrl(base)) return [];
  const endpoint = `${base}/api/context/languagetool`;
  const fetchFn = options?.fetchImpl || (typeof fetch === "function" ? fetch : undefined);
  if (!fetchFn) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text.slice(0, 20_000) }),
      redirect: "manual",
      signal: controller.signal,
    });
    // Rejeter toute redirection : un loopback ne doit pas rebondir vers une
    // cible arbitraire.
    if (res.status >= 300 && res.status < 400) return [];
    if (!res.ok) return [];
    const rawBody = await readBoundedTextResponse(res, MAX_LANGUAGETOOL_RESPONSE_BYTES);
    if (!rawBody) return [];
    const data = JSON.parse(rawBody) as { issues?: StyleLintIssue[] };
    return Array.isArray(data?.issues) ? data.issues : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
