/**
 * AI News Studio — French Anti-Repetition & MMR Diversity Engine
 */

export interface NgramReport {
  repeated2Grams: Array<{ ngram: string; count: number }>;
  repeated3Grams: Array<{ ngram: string; count: number }>;
  repeated4Grams: Array<{ ngram: string; count: number }>;
  repeatedOpenings: Array<{ opening: string; count: number }>;
}

export interface CrossSlotSimilarity {
  slotA: string;
  slotB: string;
  jaccardSimilarity: number;
  isFlagged: boolean;
}

const FRENCH_STOPWORDS = new Set([
  "le", "la", "les", "un", "une", "des", "et", "ou", "mais", "donc", "or", "ni", "car",
  "à", "de", "du", "en", "dans", "par", "pour", "sur", "sous", "avec", "sans", "que",
  "qui", "quoi", "dont", "où", "ce", "cette", "ces", "son", "sa", "ses", "leur", "leurs",
  "il", "elle", "ils", "elles", "on", "nous", "vous", "je", "tu", "se", "y", "en", "ne",
  "pas", "plus", "moins", "très", "bien", "tout", "tous", "toute", "toutes", "est", "sont",
  "ont", "a", "été", "être", "avoir", "fait", "faire", "comme", "ainsi", "aussi", "entre"
]);

export function tokenizeFrenchText(text: string, includeStopwords = false): string[] {
  if (!text) return [];
  const tokens = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s']/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^['']|['']$/g, ""))
    .filter((w) => w.length > 0);

  if (includeStopwords) {
    return tokens;
  }
  return tokens.filter((w) => w.length > 1 && !FRENCH_STOPWORDS.has(w));
}

export function detectNgramRepetitions(texts: string[]): NgramReport {
  const allTokens = texts.map((t) => tokenizeFrenchText(t, true));
  const ngrams2 = new Map<string, number>();
  const ngrams3 = new Map<string, number>();
  const ngrams4 = new Map<string, number>();
  const openings = new Map<string, number>();

  for (const tokens of allTokens) {
    if (tokens.length >= 3) {
      const openingKey = tokens.slice(0, 3).join(" ");
      openings.set(openingKey, (openings.get(openingKey) || 0) + 1);
    }

    for (let i = 0; i < tokens.length - 1; i++) {
      const g2 = `${tokens[i]} ${tokens[i+1]}`;
      ngrams2.set(g2, (ngrams2.get(g2) || 0) + 1);
    }
    for (let i = 0; i < tokens.length - 2; i++) {
      const g3 = `${tokens[i]} ${tokens[i+1]} ${tokens[i+2]}`;
      ngrams3.set(g3, (ngrams3.get(g3) || 0) + 1);
    }
    for (let i = 0; i < tokens.length - 3; i++) {
      const g4 = `${tokens[i]} ${tokens[i+1]} ${tokens[i+2]} ${tokens[i+3]}`;
      ngrams4.set(g4, (ngrams4.get(g4) || 0) + 1);
    }
  }

  const filterRepeated = (map: Map<string, number>, keyName = "ngram") =>
    Array.from(map.entries())
      .filter(([_, count]) => count > 1)
      .map(([k, count]) => (keyName === "opening" ? { opening: k, count } : { ngram: k, count }))
      .sort((a, b) => b.count - a.count);

  return {
    repeated2Grams: filterRepeated(ngrams2, "ngram") as Array<{ ngram: string; count: number }>,
    repeated3Grams: filterRepeated(ngrams3, "ngram") as Array<{ ngram: string; count: number }>,
    repeated4Grams: filterRepeated(ngrams4, "ngram") as Array<{ ngram: string; count: number }>,
    repeatedOpenings: filterRepeated(openings, "opening") as Array<{ opening: string; count: number }>,
  };
}

export function computeJaccardSimilarity(textA: string, textB: string): number {
  const setA = new Set(tokenizeFrenchText(textA));
  const setB = new Set(tokenizeFrenchText(textB));
  if (setA.size === 0 && setB.size === 0) return 1.0;
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function auditCrossSlotDuplication(slots: Record<string, string>, threshold = 0.55): CrossSlotSimilarity[] {
  const keys = Object.keys(slots);
  const results: CrossSlotSimilarity[] = [];

  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const keyA = keys[i];
      const keyB = keys[j];
      const valA = slots[keyA] || "";
      const valB = slots[keyB] || "";
      const jaccard = computeJaccardSimilarity(valA, valB);
      results.push({
        slotA: keyA,
        slotB: keyB,
        jaccardSimilarity: Number(jaccard.toFixed(3)),
        isFlagged: jaccard >= threshold,
      });
    }
  }

  return results;
}

export interface FactItem {
  id: string;
  text: string;
  relevanceScore: number;
}

export function selectDiverseFactsMMR(facts: FactItem[], maxCount: number, lambda = 0.7): FactItem[] {
  if (!facts || facts.length === 0) return [];
  const selected: FactItem[] = [];
  const remaining = [...facts];

  while (selected.length < maxCount && remaining.length > 0) {
    let bestIdx = -1;
    let bestMmrScore = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const fact = remaining[i];
      const relevance = fact.relevanceScore ?? 0.5;

      let maxSimilarityToSelected = 0;
      for (const sel of selected) {
        const sim = computeJaccardSimilarity(fact.text, sel.text);
        if (sim > maxSimilarityToSelected) {
          maxSimilarityToSelected = sim;
        }
      }

      const mmrScore = lambda * relevance - (1 - lambda) * maxSimilarityToSelected;
      if (mmrScore > bestMmrScore) {
        bestMmrScore = mmrScore;
        bestIdx = i;
      }
    }

    if (bestIdx !== -1) {
      selected.push(remaining[bestIdx]);
      remaining.splice(bestIdx, 1);
    } else {
      break;
    }
  }

  return selected;
}
