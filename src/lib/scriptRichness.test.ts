/**
 * AI News Studio — Comprehensive Regression Test Suite for Script Richness, Anti-Repetition & Enrichment
 */

import test from "node:test";
import assert from "node:assert";
import {
  tokenizeFrenchText,
  detectNgramRepetitions,
  computeJaccardSimilarity,
  auditCrossSlotDuplication,
  selectDiverseFactsMMR,
} from "./scriptEngine/antiRepetition";
import {
  tokenizeLexicalFrench,
  estimateFrenchSyllables,
  computeMATTR,
  computeMTLD,
  computeKandelMolesReadability,
  analyzeFrenchLexicalMetrics,
} from "./scriptEngine/lexicalMetricsFr";
import { lintFrenchTextRules, checkLanguageToolOptional } from "./scriptEngine/frenchStyleRulesLinter";
import { fetchFrenchWikipediaBackground } from "./scriptEngine/contextEnricher";

test("1. Cross-slot duplication detection flags high overlap and passes differentiated slots", () => {
  const badSlots = {
    headline: "Le gouvernement annonce une baisse historique des impôts.",
    angle: "Le gouvernement annonce une baisse historique des impôts.",
    onScreenHook: "Baisse historique des impôts",
    spokenHook: "Le gouvernement annonce une baisse historique des impôts pour les ménages.",
  };

  const goodSlots = {
    headline: "Hausse du budget de la défense pour 2026",
    angle: "Face aux tensions géopolitiques, Paris renforce ses capacités de cyberdéfense.",
    onScreenHook: "+12% pour la défense",
    spokenHook: "Le conseil des ministres vient de valider une rallonge budgétaire majeure.",
  };

  const badAudit = auditCrossSlotDuplication(badSlots, 0.55);
  const goodAudit = auditCrossSlotDuplication(goodSlots, 0.55);

  assert.ok(badAudit.some((item) => item.isFlagged), "Expected overlap flags in bad slots");
  assert.ok(!goodAudit.some((item) => item.isFlagged), "Expected zero flags in differentiated slots");
});

test("2. selectDiverseFactsMMR selects relevant facts with low redundancy", () => {
  const facts = [
    { id: "f1", text: "Le taux d'inflation atteint 2,4% en France en novembre.", relevanceScore: 0.95 },
    { id: "f2", text: "Le taux d'inflation atteint 2,4% en France en novembre selon l'Insee.", relevanceScore: 0.90 }, // Near identical paraphrase of f1
    { id: "f3", text: "Le prix des produits alimentaires enregistre un léger recul de 0,3%.", relevanceScore: 0.85 },
    { id: "f4", text: "Les tarifs de l'énergie augmentent de 4,1% en raison du gaz.", relevanceScore: 0.80 },
  ];

  const selected = selectDiverseFactsMMR(facts, 3, 0.7);
  assert.strictEqual(selected.length, 3);
  const ids = selected.map((f) => f.id);
  assert.ok(ids.includes("f1"), "Must include f1");
  assert.ok(ids.includes("f3") || ids.includes("f4"), "Must select diverse non-redundant facts");
  assert.ok(!(ids.includes("f1") && ids.includes("f2")), "Should not pick both redundant paraphrases f1 and f2");
});

test("3. Lexical metrics (MATTR, MTLD, Kandel & Moles) compute correctly with French elisions", () => {
  const sampleText = "L'économie française fait face à des défis inédits. D'après l'Insee, la croissance résiste malgré l'inflation. Qu'en sera-t-il l'an prochain ? S'il le faut, des mesures ciblées seront prises par le ministère de l'Économie.";
  
  const tokens = tokenizeLexicalFrench(sampleText);
  assert.ok(tokens.length > 15, "Expected tokens extracted");
  assert.ok(!tokens.includes("l'") && !tokens.includes("d'"), "Elisions should be cleanly unlinked or normalized");

  const mattr = computeMATTR(tokens, 15);
  assert.ok(mattr > 0.3 && mattr <= 1.0, `Expected valid MATTR, got ${mattr}`);

  const mtld = computeMTLD(tokens, 0.72);
  assert.ok(mtld > 10, `Expected valid MTLD, got ${mtld}`);

  const readability = computeKandelMolesReadability(sampleText);
  assert.ok(readability.score >= 0 && readability.score <= 100, `Readability score out of range: ${readability.score}`);

  const metrics = analyzeFrenchLexicalMetrics(sampleText);
  assert.ok(metrics.lexicalRichnessScore >= 0 && metrics.lexicalRichnessScore <= 100);
});

test("4. Style linter detects pleonasms, nominalizations, and duplicate consecutive words", () => {
  const badText = "Il faut monter en haut pour procéder à la vérification de la note note de service.";
  const report = lintFrenchTextRules(badText);

  assert.ok(!report.passed, "Expected lint failures");
  assert.ok(report.issues.some((i) => i.ruleId === "french-pleonasm"));
  assert.ok(report.issues.some((i) => i.ruleId === "bloated-nominalization"));
  assert.ok(report.issues.some((i) => i.ruleId === "duplicate-consecutive-word"));
});

test("5. Optional LanguageTool adapter fails open cleanly when offline", async () => {
  const issues = await checkLanguageToolOptional("Ceci est un test", "http://127.0.0.1:1/invalid-languagetool");
  assert.deepStrictEqual(issues, [], "Expected empty array on connection failure (fail-open)");
});

test("6. Optional Wikipedia background enricher handles timeouts/404 gracefully", async () => {
  const result = await fetchFrenchWikipediaBackground("ObjetAbsolumentInexistantXYZ123998877");
  assert.strictEqual(result, null, "Expected null on missing Wikipedia page");
});

test("7. N-gram repetition detector finds repeated 2-grams and 3-grams", () => {
  const texts = [
    "Le conseil des ministres a adopté le projet de loi hier.",
    "Le conseil des ministres a examiné le budget ce matin.",
  ];
  const report = detectNgramRepetitions(texts);
  assert.ok(report.repeated3Grams.length > 0, "Expected repeated 3-grams across sentences");
  assert.strictEqual(report.repeated3Grams[0].ngram, "le conseil des");
});
