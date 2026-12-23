/**
 * AI News Studio — French Style Rules Linter & Optional Loopback LanguageTool Connector
 */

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
  { pattern: /\bmonter\s+en\s+haut\b/gi, message: "Pléonasme : 'monter en haut' (préférer 'monter')." },
  { pattern: /\bdescendre\s+en\s+bas\b/gi, message: "Pléonasme : 'descendre en bas' (préférer 'descendre')." },
  { pattern: /\bprévoir\s+à\s+l['’]avance\b/gi, message: "Pléonasme : 'prévoir à l'avance' (préférer 'prévoir')." },
  { pattern: /\bau\s+jour\s+d['’]aujourd['’]hui\b/gi, message: "Pléonasme : 'au jour d'aujourd'hui' (préférer 'aujourd'hui')." },
  { pattern: /\bpartir\s+de\s+zéro\s+à\s+partir\b/gi, message: "Pléonasme redondant." },
  { pattern: /\bune\s+fois\s+que\s+c['’]est\s+fait\b/gi, message: "Formulation lourde." },
];

const BLOATED_NOMINALIZATIONS: Array<{ pattern: RegExp; replacement: string; message: string }> = [
  {
    pattern: /\bprocéder\s+à\s+la\s+vérification\s+de\b/gi,
    replacement: "vérifier",
    message: "Nominalisation lourde ('procéder à la vérification de' -> 'vérifier').",
  },
  {
    pattern: /\bmener\s+une\s+enquête\s+sur\b/gi,
    replacement: "enquêter sur",
    message: "Nominalisation alourdie.",
  },
  {
    pattern: /\bprendre\s+la\s+décision\s+de\b/gi,
    replacement: "décider de",
    message: "Préférer le verbe direct.",
  },
];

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

  // Check duplicate consecutive words
  const words = text.toLowerCase().split(/\s+/);
  for (let i = 0; i < words.length - 1; i++) {
    const w1 = words[i].replace(/[^\w]/g, "");
    const w2 = words[i + 1].replace(/[^\w]/g, "");
    if (w1.length > 2 && w1 === w2) {
      issues.push({
        ruleId: "duplicate-consecutive-word",
        message: `Mot consécutif dupliqué : '${w1}'`,
        severity: "error",
      });
    }
  }

  return {
    issues,
    passed: issues.filter((i) => i.severity === "error").length === 0,
    checkedCount: text.length,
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
 * Optional fail-open LanguageTool adapter.
 * Connects to local LanguageTool HTTP endpoint (e.g. http://127.0.0.1:8010/v2/check) if loopback.
 * Fails open (returns empty issues) on timeout, redirect, oversized response, network error, or invalid/non-loopback URL.
 */
export async function checkLanguageToolOptional(text: string, languageToolUrl?: string): Promise<StyleLintIssue[]> {
  const url = languageToolUrl || (typeof process !== "undefined" ? process.env?.LANGUAGETOOL_URL : undefined);
  if (!url || !text || !isLoopbackUrl(url)) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200); // 1.2s timeout fail-open
  try {
    const body = new URLSearchParams({
      text,
      language: "fr",
    });

    const res = await fetch(url, {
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
