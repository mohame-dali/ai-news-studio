const DANGLING_FRENCH_END_WORDS = new Set([
  "a",
  "au",
  "aux",
  "de",
  "du",
  "des",
  "d",
  "en",
  "dans",
  "sur",
  "sous",
  "pour",
  "par",
  "avec",
  "sans",
  "apres",
  "avant",
  "pendant",
  "depuis",
  "selon",
  "malgre",
  "contre",
  "entre",
  "vers",
  "chez",
  "devant",
  "derriere",
  "jusque",
  "jusqu",
  "le",
  "la",
  "les",
  "l",
  "un",
  "une",
  "ce",
  "cet",
  "cette",
  "ces",
  "mon",
  "ma",
  "mes",
  "ton",
  "ta",
  "tes",
  "son",
  "sa",
  "ses",
  "notre",
  "votre",
  "leur",
  "leurs",
  "nos",
  "vos",
  "et",
  "ou",
  "mais",
  "donc",
  "or",
  "ni",
  "car",
  "que",
  "qui",
  "quoi",
  "dont",
  "si",
  "quand",
  "lorsque",
  "comme",
  "puisque",
  "tandis",
  "alors",
  "est",
  "sont",
  "etait",
  "etaient",
  "sera",
  "seront",
  "ont",
  "avait",
  "avaient",
  "aura",
  "auront",
  "va",
  "vont",
  "peut",
  "peuvent",
  "doit",
  "doivent",
  "veut",
  "veulent",
  "fait",
  "font",
  "reste",
  "restent",
  "semble",
  "semblent",
  "vise",
  "visent",
  "permet",
  "permettent",
  "cherche",
  "cherchent",
  "continue",
  "continuent",
  "commence",
  "commencent",
  "ne",
  "tres",
  "trop",
  "afin",
  "grace",
  "quant",
  "1er",
  "2e",
  "3e",
]);

function normalizeToken(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
}

export function endsWithDanglingFrenchWord(text: string): boolean {
  const withoutEndPunct = (text || "").replace(/[.?!…\s]+$/g, "").trim();
  if (!withoutEndPunct) return true;
  if (/[,;:\-–—]$/.test(withoutEndPunct)) return true;
  if (/(?:^|[\s(])[dljmntscqu]['’]$/i.test(withoutEndPunct)) return true;
  if (/\b(?:M|Mme|MM|Dr|Pr|St)$/i.test(withoutEndPunct)) return true;

  const tokens = withoutEndPunct.split(/\s+/).filter(Boolean);
  const last = tokens[tokens.length - 1] || "";
  if (/[dljmntscqu]['’]$/i.test(last)) return true;

  const normLast = normalizeToken(last);
  if (!normLast) return true;
  return DANGLING_FRENCH_END_WORDS.has(normLast);
}

export function isCompleteFrenchSentence(text: string): boolean {
  const trimmed = (text || "").trim();
  if (!trimmed) return false;
  if (!/[.?!…]$/.test(trimmed)) return false;
  return !endsWithDanglingFrenchWord(trimmed);
}

export function ensureFrenchSentenceTerminal(text: string): string {
  const cleaned = (text || "").replace(/\s+/g, " ").trim().replace(/[,;:\-–—]+$/g, "").trim();
  if (!cleaned) return "";
  const capped = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return /[.?!…]$/.test(capped) ? capped : `${capped}.`;
}

export function splitFrenchSentences(raw: string): string[] {
  const normalized = (raw || "").replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  // Protect common French title/abbreviation dots before splitting
  const protectedText = normalized
    .replace(/\b(M|Mme|MM|Dr|Pr|St)\.\s+/g, "$1\u0000 ")
    .replace(/\b([A-Z]\.)\s+(?=[A-Z])/g, "$1\u0000 ");
  const parts = protectedText
    .split(/(?<=[.?!…])\s+/)
    .map((p) => p.replace(/\u0000/g, ".").trim())
    .filter(Boolean);
  return parts;
}

function hasBalancedPairs(text: string): boolean {
  const openParens = (text.match(/\(/g) || []).length;
  const closeParens = (text.match(/\)/g) || []).length;
  if (openParens !== closeParens) return false;
  const openGui = (text.match(/«/g) || []).length;
  const closeGui = (text.match(/»/g) || []).length;
  if (openGui !== closeGui) return false;
  const doubleQuotes = (text.match(/"/g) || []).length;
  if (doubleQuotes % 2 !== 0) return false;
  return true;
}

/**
 * Trims French news prose strictly at grammatical sentence or clean clause boundaries.
 * Never truncates mid-clause onto a preposition, article, or infinitive lead-in
 * (e.g. "...de former." or "...après des.").
 */
export function trimFrenchSentenceSafely(
  raw: string,
  maxWords = 15,
  options: { softSlack?: number; minWords?: number; ensureQuestion?: boolean } = {}
): string {
  const softSlack = options.softSlack ?? 6;
  const minWords = options.minWords ?? 6;
  const hardLimit = maxWords + softSlack;

  const cleaned = (raw || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";

  const sentences = splitFrenchSentences(cleaned);
  if (sentences.length > 1) {
    const selected: string[] = [];
    let runningWords = 0;

    for (const s of sentences) {
      const candidate = ensureFrenchSentenceTerminal(s);
      if (!candidate) continue;
      const wCount = candidate.split(/\s+/).filter(Boolean).length;
      if (selected.length === 0) {
        selected.push(candidate);
        runningWords = wCount;
        if (runningWords >= maxWords) break;
      } else if (runningWords + wCount <= maxWords + Math.min(3, softSlack)) {
        selected.push(candidate);
        runningWords += wCount;
        if (runningWords >= maxWords) break;
      } else {
        break;
      }
    }

    if (selected.length > 0) {
      const firstWords = selected[0].split(/\s+/).filter(Boolean).length;
      if (firstWords <= hardLimit) {
        let joined = selected.join(" ");
        if (options.ensureQuestion && !/\?$/.test(joined)) {
          joined = `${joined.replace(/[.!…]+$/, "")} ?`;
        }
        return joined;
      }
    }
  }

  const single = ensureFrenchSentenceTerminal(sentences[0] || cleaned);
  const words = single.split(/\s+/).filter(Boolean);
  if (words.length <= hardLimit) {
    if (options.ensureQuestion && !/\?$/.test(single)) {
      return `${single.replace(/[.!…]+$/, "")} ?`;
    }
    return single;
  }

  // Try stripping a trailing subordinate/appositive clause at ", " / "; " / " — " / " – "
  const boundaryMatches = Array.from(single.matchAll(/(?:,\s+|;\s+|\s+[—–]\s+)/g));
  let bestClause: string | null = null;
  for (let i = boundaryMatches.length - 1; i >= 0; i--) {
    const m = boundaryMatches[i];
    if (typeof m.index !== "number") continue;
    const prefix = single.slice(0, m.index).trim();
    const prefixWords = prefix.split(/\s+/).filter(Boolean);
    if (
      prefixWords.length >= minWords &&
      prefixWords.length <= hardLimit &&
      hasBalancedPairs(prefix) &&
      !endsWithDanglingFrenchWord(prefix)
    ) {
      bestClause = ensureFrenchSentenceTerminal(prefix);
      break;
    }
  }

  if (bestClause) {
    if (options.ensureQuestion && !/\?$/.test(bestClause)) {
      return `${bestClause.replace(/[.!…]+$/, "")} ?`;
    }
    return bestClause;
  }

  // Keep the complete grammatical sentence rather than cutting mid-phrase
  if (options.ensureQuestion && !/\?$/.test(single)) {
    return `${single.replace(/[.!…]+$/, "")} ?`;
  }
  return single;
}

/**
 * Truncates short display labels (whiteboard callouts/box captions) strictly at word boundaries.
 */
export function trimAtWordBoundary(raw: string, maxChars: number): string {
  const clean = (raw || "").replace(/\s+/g, " ").trim();
  if (!clean || clean.length <= maxChars) return clean;
  const slice = clean.slice(0, maxChars + 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.5) ? slice.slice(0, lastSpace) : clean.slice(0, maxChars);
  return `${cut.replace(/[,;:\-–—]+$/, "").trim()}…`;
}
