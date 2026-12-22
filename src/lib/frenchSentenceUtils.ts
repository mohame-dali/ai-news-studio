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
  "2eme",
  "3e",
  "3eme",
  "4e",
  "4eme",
  "5e",
  "5eme",
]);

function normalizeToken(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
}

function normalizeSentenceForCheck(raw: string): string {
  return (raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const STANDALONE_INTRO_PATTERNS: RegExp[] = [
  /^(?:concretement|en\s+pratique|en\s+revanche|par\s+ailleurs|en\s+effet|toutefois|cependant|neanmoins|de\s+fait|en\s+clair|pour\s+rappel|autrement\s+dit|de\s+meme|a\s+l['’]inverse|au\s+contraire)\b[.,:;!?…-]*$/i,
  /^(?:selon|d['’]apres|pour)\s+[^.?!,;]{2,70}[.,:;!?…-]*$/i,
  /^(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+(?:a|au|en|matin|soir|apres-midi)\s+[^.?!,;]{2,50}[.,:;!?…-]*$/i,
  /^(?:a\s+partir\s+d[eu']|des\s+l[ea]?|depuis\s+l[ea]?|en\s+france|en\s+europe|a\s+l['’]international|cote\s+[^.?!,;]{2,35}|point\s+de\s+vigilance)\b[^.?!,;]{0,40}[.,:;!?…-]*$/i,
];

const LIKELY_FINITE_VERB_RE =
  /\b(?:est|sont|etait|etaient|sera|seront|ont|a\s+\w+|avait|avaient|aura|auront|va|vont|peut|peuvent|doit|doivent|veut|veulent|fait|font|reste|restent|semble|semblent|prevoit|prevoient|annonce|annoncent|confirme|confirment|indique|indiquent|estime|estiment|explique|expliquent|demande|demandent|augmente|augmentent|baisse|baissent|recule|reculent|progresse|progressent|adopte|adoptent|rejete|rejette|rejettent|vote|votent|maintient|maintiennent|rapporte|rapportent|concerne|concernent|represente|representent|decoule|decoulent|repose|reposent|resulte|resultent|entre|entrent|sort|sortent|ouvre|ouvrent|ferme|ferment|paie|paient|paieront|payeront|devra|devront|pourra|pourront|subit|subissent|touche|touchent|supportera|supporteront|alourdit|compense|applique|appliquent|finance|financent|soutient|soutiennent|propose|proposent|decide|decident|lance|lancent|prepare|preparent|reclame|reclament|atteint|atteignent|depasse|depassent|prend|prennent|met|mettent|donne|donnent|cree|creent|supprime|suppriment|reduit|reduisent|accorde|accordent|verse|versent|fixe|fixent|publie|publient|signe|signent|suspend|suspendent|interdit|interdisent|autorise|autorisent|impose|imposent|renforce|renforcent|modifie|modifient|prolonge|prolongent|reporte|reportent|annule|annulent|valide|valident|refuse|refusent|accepte|acceptent|bloque|bloquent|menace|menacent|perturbe|perturbent|couvre|couvrent|vise|visent|porte|portent|tient|tiennent|vient|viennent|devient|deviennent|recoit|recoivent|affiche|affichent|etablit|etablissent|observe|observent|mesure|mesurent|calcule|calculent|souligne|soulignent|note|notent|precise|precisent|ajoute|ajoutent|assure|assurent|entraine|entrainent|provoque|provoquent|cause|causent|limite|limitent|coute|coutent|vaut|valent|coincide|coincident)\b/i;

function hasLikelyFiniteVerb(raw: string): boolean {
  const prepProtected = (raw || "").replace(/(^|[\s'’])à(?=\s|$)/gi, "$1__prep_a__");
  const norm = normalizeSentenceForCheck(prepProtected);
  return LIKELY_FINITE_VERB_RE.test(norm);
}

/**
 * Returns true when a fragment is solely an introductory adverbial, attribution lead-in,
 * dateline/location stub, or incomplete clause without a predicate (e.g. "Concrètement.",
 * "En pratique.", "Selon le ministère des Finances.", "Jeudi à Francfort.", "À partir du 1er.").
 */
export function isIntroductoryOrOrphanClause(text: string): boolean {
  const withoutEndPunct = (text || "").replace(/[.?!…\s]+$/g, "").trim();
  if (!withoutEndPunct) return true;
  if (endsWithDanglingFrenchWord(withoutEndPunct)) return true;

  const norm = normalizeSentenceForCheck(withoutEndPunct);
  const words = norm.split(/\s+/).filter(Boolean);
  if (words.length <= 1) return true;

  const hasVerb = hasLikelyFiniteVerb(withoutEndPunct);
  if (!hasVerb && STANDALONE_INTRO_PATTERNS.some((re) => re.test(norm))) {
    return true;
  }
  if (
    !hasVerb &&
    words.length <= 8 &&
    /^(?:selon|d['’]apres|a\s+partir\s+d|des\s+le|depuis\s+le|en\s+pratique|concretement|en\s+revanche|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/i.test(
      norm
    )
  ) {
    return true;
  }
  return false;
}

export function endsWithDanglingFrenchWord(text: string): boolean {
  const withoutEndPunct = (text || "").replace(/[.?!…\s]+$/g, "").trim();
  if (!withoutEndPunct) return true;
  if (/[,;:\-–—(«]$/.test(withoutEndPunct)) return true;
  if (/(?:^|[\s(])[dljmntscqu]['’]$/i.test(withoutEndPunct)) return true;
  if (/\b(?:M|Mme|MM|Mlle|Mgr|Dr|Pr|St|art|al|approx|hab|éd|ed|janv|févr|fevr|avr|juill|sept|oct|nov|déc|dec)$/i.test(withoutEndPunct)) return true;
  if (
    /\b(?:a\s+partir\s+du|des\s+le|depuis\s+le|jusqu['’]au|au|du|le)\s+\d{1,2}(?:er|ere|ème|eme|e)?$/i.test(
      normalizeSentenceForCheck(withoutEndPunct)
    )
  ) {
    return true;
  }

  const trimmedClosers = withoutEndPunct.replace(/[»"')\]\s]+$/g, "").trim();
  if (!trimmedClosers) return true;
  const tokens = trimmedClosers.split(/\s+/).filter(Boolean);
  const last = tokens[tokens.length - 1] || "";
  if (/[dljmntscqu]['’]$/i.test(last)) return true;
  if (/^(?:[%€$£°]|°[CF]?)$/i.test(last)) return false;

  const normLast = normalizeToken(last);
  if (!normLast) return true;
  return DANGLING_FRENCH_END_WORDS.has(normLast);
}

export function isCompleteFrenchSentence(text: string): boolean {
  const trimmed = (text || "").trim();
  if (!trimmed) return false;
  if (!/[.?!…]$/.test(trimmed)) return false;
  if (isIntroductoryOrOrphanClause(trimmed)) return false;
  return !endsWithDanglingFrenchWord(trimmed);
}

export function ensureFrenchSentenceTerminal(text: string): string {
  const cleaned = (text || "").replace(/\s+/g, " ").trim().replace(/[,;:\-–—]+$/g, "").trim();
  if (!cleaned) return "";
  const capped = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return /[.?!…]$/.test(capped) ? capped : `${capped}.`;
}

function mergeWithFollowingSentence(intro: string, nextSentence: string): string {
  const cleanIntro = intro.replace(/[.?!…\s]+$/g, "").replace(/[,;:\-–—]+$/g, "").trim();
  const cleanNext = nextSentence.replace(/\s+/g, " ").trim();
  if (!cleanIntro) return cleanNext;
  if (!cleanNext) return ensureFrenchSentenceTerminal(cleanIntro);

  const firstWord = cleanNext.split(/\s+/)[0] || "";
  const keepUpper =
    /^[A-ZÀ-ÖØ-Þ]{2,}/.test(firstWord) ||
    /^(?:France|Europe|Paris|Bruxelles|Washington|Londres|Berlin|Francfort|État|États-Unis|INSEE|BCE|SNCF|EDF|CRE|DARES|PLF|PLFSS|SMIC|APL|CAF|Sénat|Assemblée|Gouvernement|Élysée|Matignon|Bercy)\b/.test(
      cleanNext
    );
  const adjustedNext = keepUpper
    ? cleanNext
    : cleanNext.charAt(0).toLowerCase() + cleanNext.slice(1);
  if (endsWithDanglingFrenchWord(cleanIntro)) {
    return `${cleanIntro} ${adjustedNext}`;
  }
  return `${cleanIntro}, ${adjustedNext}`;
}

export function splitFrenchSentences(raw: string): string[] {
  const normalized = (raw || "").replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  // Protect common French title/month/editorial abbreviation/ordinal dots and multi-dot acronyms before splitting
  const protectedText = normalized
    .replace(
      /\b(M|Mme|MM|Mlle|Mgr|Dr|Pr|St|etc|env|av|apr|cf|vol|fig|p|art|al|approx|hab|éd|ed|janv|févr|fevr|avr|juill|sept|oct|nov|déc|dec)\.\s+/gi,
      "$1\u0000 "
    )
    .replace(/\b([A-ZÀ-ÖØ-Þ])\.(?=[A-ZÀ-ÖØ-Þ]\.)/g, "$1\u0000")
    .replace(/\b([A-ZÀ-ÖØ-Þ](?:\u0000[A-ZÀ-ÖØ-Þ])+)\.\s+/g, "$1\u0000 ")
    .replace(/\b(\d{1,2}(?:er|ère|ere|ème|eme|e))\.\s+(?=(?:janvier|février|fevrier|janv|févr|fevr|mars|avril|avr|mai|juin|juillet|juill|août|aout|septembre|sept|octobre|oct|novembre|nov|décembre|decembre|déc|dec)\b)/gi, "$1\u0000 ")
    .replace(/\b([A-Z]\.)\s+(?=[A-Z])/g, "$1\u0000 ");

  // Split only at sentence-ending punctuation outside quotes/guillemets/parentheses
  const rawParts: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let guillemetDepth = 0;
  let inDoubleQuotes = false;

  for (let i = 0; i < protectedText.length; i++) {
    const ch = protectedText[i];
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "«") guillemetDepth += 1;
    else if (ch === "»" && guillemetDepth > 0) guillemetDepth -= 1;
    else if (ch === '"') inDoubleQuotes = !inDoubleQuotes;

    if (
      parenDepth === 0 &&
      guillemetDepth === 0 &&
      !inDoubleQuotes &&
      (ch === "." || ch === "?" || ch === "!" || ch === "…")
    ) {
      let endIdx = i + 1;
      while (endIdx < protectedText.length && /[»"')\]\s]/.test(protectedText[endIdx]) && !/\s/.test(protectedText[endIdx])) {
        endIdx += 1;
      }
      const nextChar = protectedText[endIdx];
      if (nextChar === undefined || /\s/.test(nextChar)) {
        const slice = protectedText.slice(start, endIdx).replace(/\u0000/g, ".").trim();
        if (slice) rawParts.push(slice);
        while (endIdx < protectedText.length && /\s/.test(protectedText[endIdx])) {
          endIdx += 1;
        }
        start = endIdx;
        i = endIdx - 1;
      }
    }
  }
  const tail = protectedText.slice(start).replace(/\u0000/g, ".").trim();
  if (tail) rawParts.push(tail);

  // Repair orphan introductory stubs (e.g. "Concrètement. Les ménages..." -> "Concrètement, les ménages...")
  const repaired: string[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const current = rawParts[i];
    if (isIntroductoryOrOrphanClause(current) && i + 1 < rawParts.length) {
      rawParts[i + 1] = mergeWithFollowingSentence(current, rawParts[i + 1]);
      continue;
    }
    repaired.push(current);
  }
  return repaired;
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
 * Never truncates mid-clause onto a preposition, article, introductory lead-in,
 * incomplete date/ordinal ("à partir du 1er."), or infinitive lead-in.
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
      if (!candidate || isIntroductoryOrOrphanClause(candidate)) continue;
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
        if (options.ensureQuestion && !joined.endsWith("?")) {
          joined = `${joined.replace(/[.!…]+$/, "")} ?`;
        }
        return joined;
      }
    }
  }

  const single = ensureFrenchSentenceTerminal(sentences[0] || cleaned);
  const words = single.split(/\s+/).filter(Boolean);
  if (words.length <= hardLimit) {
    if (options.ensureQuestion && !single.endsWith("?")) {
      return `${single.replace(/[.!…]+$/, "")} ?`;
    }
    return single;
  }

  // Try stripping a trailing subordinate/appositive clause at ", " / "; " / " — " / " – "
  // ONLY if the prefix itself is a complete, non-introductory French clause.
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
      !endsWithDanglingFrenchWord(prefix) &&
      !isIntroductoryOrOrphanClause(prefix) &&
      hasLikelyFiniteVerb(prefix)
    ) {
      bestClause = ensureFrenchSentenceTerminal(prefix);
      break;
    }
  }

  if (bestClause) {
    if (options.ensureQuestion && !bestClause.endsWith("?")) {
      return `${bestClause.replace(/[.!…]+$/, "")} ?`;
    }
    return bestClause;
  }

  // Keep the complete grammatical sentence rather than cutting mid-phrase
  if (options.ensureQuestion && !single.endsWith("?")) {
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

const RIGHT_SIDE_SENTENCE_STARTERS = new Set([
  "le",
  "la",
  "les",
  "un",
  "une",
  "des",
  "ce",
  "cet",
  "cette",
  "ces",
  "comment",
  "pourquoi",
  "quand",
  "quel",
  "quelle",
  "quels",
  "quelles",
  "tout",
  "tous",
  "toutes",
  "voici",
  "vers",
  "apres",
  "avant",
  "pour",
  "entre",
  "dans",
  "sur",
]);

function extractProperNounKeys(text: string, allowInitialCommonWordSkip: boolean): string[] {
  const matches = text.match(/\b[A-ZÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸ][A-Za-zÀ-ÖØ-öø-ÿ'’-]{1,}\b/g) || [];
  const keys: string[] = [];
  matches.forEach((word, idx) => {
    const clean = word.replace(/^['’]+|['’]+$/g, "");
    if (!clean) return;
    const isAcronym = /^[A-ZÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸ]{2,}$/.test(clean);
    const norm = clean
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    if (
      allowInitialCommonWordSkip &&
      idx === 0 &&
      !isAcronym &&
      RIGHT_SIDE_SENTENCE_STARTERS.has(norm)
    ) {
      return;
    }
    keys.push(norm);
  });
  return keys;
}

/**
 * Extracts a shorter topic title only when cutting at `:`, `|`, `-`, `–`, `—`
 * will not discard digits, currency markers, percentages, or proper nouns absent
 * from the kept side.
 */
export function extractSafeTopicTitle(rawTitle: string): string {
  const clean = (rawTitle || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";

  const match = clean.match(/(?:\s+[-–—|]\s+|[:|–—])/);
  if (!match || typeof match.index !== "number") {
    return clean;
  }

  const left = clean.slice(0, match.index).trim();
  const right = clean.slice(match.index + match[0].length).trim();
  if (!left || !right) return clean;

  const leftWords = left.split(/\s+/).filter(Boolean);
  if (leftWords.length < 2) {
    return clean;
  }

  // Reject cut if removed right side has digits, currency markers, or percentages
  if (/\d/.test(right)) return clean;
  if (/[€$£]|\b(?:euros?|dollars?|livres?|milliards?|millions?|md|m€)\b/i.test(right)) {
    return clean;
  }
  if (/%|\bpourcent(?:age)?s?\b/i.test(right)) return clean;

  // Reject cut if removed right side contains any proper noun absent from kept side
  const leftNorm = left
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const rightProperNouns = extractProperNounKeys(right, true);
  if (rightProperNouns.some((pn) => !leftNorm.includes(pn))) {
    return clean;
  }

  return left.replace(/[,;:\-–—]+$/, "").trim() || clean;
}

