/**
 * AI News Studio — French Lexical Richness & Readability Metrics (MATTR, MTLD, Kandel & Moles)
 */

import { detectNgramRepetitions, type NgramReport } from "./antiRepetition";

export interface LexicalMetricsResult {
  wordCount: number;
  sentenceCount: number;
  mattr: number; // Moving-Average Type-Token Ratio (window = 25)
  mtld: number; // Measure of Textual Lexical Diversity (threshold 0.72)
  kandelMoles: number; // French readability score (0 - 100)
  avgSentenceWords: number;
  longSentenceFlags: string[];
  ngramReport: NgramReport;
  lexicalRichnessScore: number; // 0 - 100 aggregate
}

/**
 * Tokenizes text for lexical analysis, properly handling French elisions (l', d', qu', n', s', c', j', m', t').
 */
export function tokenizeLexicalFrench(text: string): string[] {
  if (!text) return [];
  const normalized = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  // Expand or clean French elisions like l'homme -> homme, d'action -> action, qu'il -> il
  const cleaned = normalized.replace(/\b([ldqncjsmt]['’])([a-zàâäéèêëîïôöùûüç]+)/gi, "$2");

  const rawTokens = cleaned
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1);

  return rawTokens;
}

/**
 * Estimates French syllable count for a word using heuristic vowel group rules.
 */
export function estimateFrenchSyllables(word: string): number {
  const w = word.toLowerCase().trim();
  if (w.length <= 3) return 1;
  // Match vowel groups (a, e, i, o, u, y, é, è, ê, ë, à, â, ä, î, ï, ô, ö, ù, û, ü)
  const vowels = w.match(/[aeiouyàâäéèêëîïôöùûüÿ]+/g);
  if (!vowels) return 1;
  let count = vowels.length;
  // Silent final 'e' or 'es' or 'ent' heuristic in French
  if (w.endsWith("e") && count > 1) {
    count -= 1;
  } else if ((w.endsWith("es") || w.endsWith("ent")) && count > 1) {
    count -= 1;
  }
  return Math.max(1, count);
}

export function computeMATTR(tokens: string[], windowSize = 25): number {
  if (tokens.length === 0) return 0;
  if (tokens.length <= windowSize) {
    const types = new Set(tokens);
    return Number((types.size / tokens.length).toFixed(3));
  }

  let ttrSum = 0;
  let windowsCount = 0;
  for (let i = 0; i <= tokens.length - windowSize; i++) {
    const window = tokens.slice(i, i + windowSize);
    const uniqueTypes = new Set(window);
    ttrSum += uniqueTypes.size / windowSize;
    windowsCount++;
  }

  return windowsCount > 0 ? Number((ttrSum / windowsCount).toFixed(3)) : 0;
}

export function computeMTLD(tokens: string[], threshold = 0.72): number {
  if (tokens.length === 0) return 0;

  function calculateFactor(tokenList: string[], startDir: number): number {
    let factors = 0;
    let currentTokens = 0;
    const types = new Set<string>();
    let i = startDir === 1 ? 0 : tokenList.length - 1;

    while (startDir === 1 ? i < tokenList.length : i >= 0) {
      types.add(tokenList[i]);
      currentTokens++;
      const ttr = types.size / currentTokens;
      if (ttr <= threshold) {
        factors++;
        types.clear();
        currentTokens = 0;
      }
      i += startDir;
    }

    if (currentTokens > 0) {
      const partialTtr = types.size / currentTokens;
      factors += (1 - partialTtr) / (1 - threshold);
    }

    return factors === 0 ? tokenList.length : tokenList.length / factors;
  }

  const forward = calculateFactor(tokens, 1);
  const backward = calculateFactor(tokens, -1);
  return Number(((forward + backward) / 2).toFixed(2));
}

export function computeKandelMolesReadability(text: string): { score: number; avgSentenceWords: number; longSentences: string[] } {
  if (!text) return { score: 50, avgSentenceWords: 0, longSentences: [] };

  const sentences = text
    .split(/[.?!]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const sentenceCount = Math.max(1, sentences.length);
  const allTokens = tokenizeLexicalFrench(text);
  const wordCount = allTokens.length;
  const avgSentenceWords = wordCount / sentenceCount;

  let totalSyllables = 0;
  for (const token of allTokens) {
    totalSyllables += estimateFrenchSyllables(token);
  }
  const syllablesPerWord = wordCount > 0 ? totalSyllables / wordCount : 1.5;

  // Kandel & Moles French Readability formula: 207 - 1.015 * (words/sentence) - 73.6 * (syllables/word)
  const rawScore = 207 - 1.015 * avgSentenceWords - 73.6 * syllablesPerWord;
  const clampedScore = Math.max(0, Math.min(100, rawScore));

  const longSentences = sentences
    .filter((s) => tokenizeLexicalFrench(s).length > 22)
    .map((s) => s.slice(0, 80) + "...");

  return {
    score: Number(clampedScore.toFixed(1)),
    avgSentenceWords: Number(avgSentenceWords.toFixed(1)),
    longSentences,
  };
}

export function analyzeFrenchLexicalMetrics(text: string): LexicalMetricsResult {
  const tokens = tokenizeLexicalFrench(text);
  const sentences = text.split(/[.?!]+/).filter((s) => s.trim().length > 0);
  const wordCount = tokens.length;
  const sentenceCount = sentences.length;

  const mattr = computeMATTR(tokens, 25);
  const mtld = computeMTLD(tokens, 0.72);
  const readability = computeKandelMolesReadability(text);
  const ngramReport = detectNgramRepetitions([text]);

  // Aggregate richness score (0 - 100)
  // Weighted blend of MATTR (normalized to 0-100), MTLD (normalized), readability, and penalty for repeated n-grams
  const mattrNormalized = Math.min(100, mattr * 180);
  const mtldNormalized = Math.min(100, (mtld / 100) * 120);
  const repetitionPenalty = Math.min(40, (ngramReport.repeated2Grams.length * 3 + ngramReport.repeated3Grams.length * 5));
  const aggregate = Math.max(0, Math.min(100, (mattrNormalized * 0.4 + mtldNormalized * 0.4 + readability.score * 0.2) - repetitionPenalty));

  return {
    wordCount,
    sentenceCount,
    mattr,
    mtld,
    kandelMoles: readability.score,
    avgSentenceWords: readability.avgSentenceWords,
    longSentenceFlags: readability.longSentences,
    ngramReport,
    lexicalRichnessScore: Number(aggregate.toFixed(1)),
  };
}
