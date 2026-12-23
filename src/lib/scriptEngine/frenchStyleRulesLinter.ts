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

/**
 * Validates that an optional LanguageTool URL points strictly to loopback (SSRF defense).
 */
export function isLoopbackUrl(urlString: string): boolean {
  try {
    const parsed = new URL(urlString);
    const hostname = parsed.hostname.toLowerCase();
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

/**
 * Optional fail-open LanguageTool adapter.
 * Connects to local LanguageTool HTTP endpoint (e.g. http://127.0.0.1:8010/v2/check) if loopback.
 * Fails open (returns empty issues) on timeout, network error, or invalid/non-loopback URL.
 */
export async function checkLanguageToolOptional(text: string, languageToolUrl?: string): Promise<StyleLintIssue[]> {
  const url = languageToolUrl || (typeof process !== "undefined" ? process.env?.LANGUAGETOOL_URL : undefined);
  if (!url || !text || !isLoopbackUrl(url)) return [];

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200); // 1.2s timeout fail-open

    const body = new URLSearchParams({
      text,
      language: "fr",
    });

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) return [];
    const data = (await res.json()) as { matches?: Array<{ message: string; rule?: { id: string } }> };

    if (!Array.isArray(data.matches)) return [];

    return data.matches.map((m) => ({
      ruleId: m.rule?.id || "languagetool-rule",
      message: m.message,
      severity: "warning",
    }));
  } catch {
    return [];
  }
}
