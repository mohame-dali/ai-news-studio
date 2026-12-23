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
import { auditScriptDriftAndCompliance } from "./scriptEngine/scriptDriftAudit";
import type { FactLedgerResult } from "./scriptEngine/pass1FactLedger";
import type { BroadcastScriptResult } from "./scriptEngine/pass2BroadcastScript";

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

test("8. scriptDriftAudit detects same-metric French numeric contradictions without false positives", () => {
  const emptyLedger: FactLedgerResult = {
    claims: [],
    rejectedCandidates: [],
    totalFacts: 0,
    totalNumbers: 0,
    entities: [],
    dateBounds: { earliest: null, latest: null },
  };

  const makeScript = (spokenLines: string[]): BroadcastScriptResult => ({
    beats: spokenLines.map((spokenText, idx) => ({
      id: `beat-${idx + 1}`,
      beatType: idx === 0 ? "HOOK" : idx === 1 ? "WHAT" : "STAKES",
      onScreenTitle: `Seq ${idx + 1}`,
      spokenText,
      usedClaimIds: [],
      wordCount: spokenText.split(/\s+/).length,
    })),
    totalWords: 0,
    estimatedDurationSec: 20,
    warnings: [],
  });

  // Same metric "déficit" with conflicting values (5,1 % vs 5,8 %) -> flagged
  const conflicting = auditScriptDriftAndCompliance({
    title: "Budget 2026",
    bodyContent: "Le déficit public fait débat.",
    ledger: emptyLedger,
    script: makeScript([
      "Le déficit public atteint 5,1 % cette année.",
      "Selon le rapport, le déficit grimpe finalement à 5,8 %.",
      "Les députés débattront de la trajectoire dès demain.",
    ]),
  });
  assert.strictEqual(conflicting.contradictionsDetected.length, 1);
  assert.match(conflicting.contradictionsDetected[0], /5,1 %/);
  assert.match(conflicting.contradictionsDetected[0], /5,8 %/);

  // 3 unrelated percentages -> zero contradictions
  const unrelated = auditScriptDriftAndCompliance({
    title: "Conjoncture économique",
    bodyContent: "Trois indicateurs distincts.",
    ledger: emptyLedger,
    script: makeScript([
      "L'inflation recule à 2,1 % sur un an.",
      "Le chômage se maintient à 7,3 % en France.",
      "Le budget des transports progresse de +4 %.",
    ]),
  });
  assert.strictEqual(unrelated.contradictionsDetected.length, 0);

  // Equivalent French formatting (5 % vs 5,0 %, 1 000 € vs 1000 euros) -> zero contradictions
  const equivalent = auditScriptDriftAndCompliance({
    title: "Aides énergétiques",
    bodyContent: "Montants et taux constants.",
    ledger: emptyLedger,
    script: makeScript([
      "Le taux d'exonération reste à 5 % pour le dispositif.",
      "Le dispositif maintient un taux d'exonération de 5,0 pour cent.",
      "La prime énergie est fixée à 1\u00a0000 €, soit 1000 euros versés.",
    ]),
  });
  assert.strictEqual(equivalent.contradictionsDetected.length, 0);
});

test("9. scriptDriftAudit handles French thousands, NBSP/narrow-NBSP, and decimal comma/dot separators", () => {
  const emptyLedger: FactLedgerResult = {
    claims: [],
    rejectedCandidates: [],
    totalFacts: 0,
    totalNumbers: 0,
    entities: [],
    dateBounds: { earliest: null, latest: null },
  };
  const makeScript = (lines: string[]): BroadcastScriptResult => ({
    beats: lines.map((spokenText, idx) => ({
      id: `b-${idx + 1}`,
      beatType: idx === 0 ? "HOOK" : idx === 1 ? "WHAT" : "STAKES",
      onScreenTitle: `S${idx + 1}`,
      spokenText,
      usedClaimIds: [],
      wordCount: spokenText.split(/\s+/).length,
    })),
    totalWords: 0,
    estimatedDurationSec: 20,
    warnings: [],
  });

  const report = auditScriptDriftAndCompliance({
    title: "Soutien aux ménages",
    bodyContent: "Mesures fiscales et primes.",
    ledger: emptyLedger,
    script: makeScript([
      "La subvention ménages s'élève à 1 000 € avec un crédit d'impôt de 1,5\u202f%.",
      "Le montant de la subvention ménages est confirmé à 1000 euros et le crédit d'impôt reste à 1.5 pour cent.",
      "La dotation communale atteint 1\u00a0500\u202f€, soit 1\u202f500,0 euros versés.",
    ]),
  });
  assert.strictEqual(report.contradictionsDetected.length, 0, report.contradictionsDetected.join(" | "));
});

test("10. scriptDriftAudit normalizes unit synonyms and magnitude scaling (2 M vs 2 millions, 1,5 Md vs 1,5 milliard)", () => {
  const emptyLedger: FactLedgerResult = {
    claims: [],
    rejectedCandidates: [],
    totalFacts: 0,
    totalNumbers: 0,
    entities: [],
    dateBounds: { earliest: null, latest: null },
  };
  const makeScript = (lines: string[]): BroadcastScriptResult => ({
    beats: lines.map((spokenText, idx) => ({
      id: `b-${idx + 1}`,
      beatType: idx === 0 ? "HOOK" : idx === 1 ? "WHAT" : "STAKES",
      onScreenTitle: `S${idx + 1}`,
      spokenText,
      usedClaimIds: [],
      wordCount: spokenText.split(/\s+/).length,
    })),
    totalWords: 0,
    estimatedDurationSec: 20,
    warnings: [],
  });

  const eq = auditScriptDriftAndCompliance({
    title: "Investissements industriels",
    bodyContent: "Comparaison des montants.",
    ledger: emptyLedger,
    script: makeScript([
      "L'enveloppe spatiale totalise 2 M de foyers et 1,5 Md d'euros.",
      "Ce plan touche 2 millions de foyers avec 1,5 milliard d'euros mobilisés.",
      "La filière américaine investit 300 $ et le fonds européen confirme 300 dollars.",
    ]),
  });
  assert.strictEqual(eq.contradictionsDetected.length, 0, eq.contradictionsDetected.join(" | "));

  const eqCrossScale = auditScriptDriftAndCompliance({
    title: "Plan ferroviaire",
    bodyContent: "Financements.",
    ledger: emptyLedger,
    script: makeScript([
      "Le financement ferroviaire atteint 1,5 Md€.",
      "Le financement ferroviaire mobilise 1 500 millions d'euros.",
      "Les travaux démarrent au printemps.",
    ]),
  });
  assert.strictEqual(eqCrossScale.contradictionsDetected.length, 0, eqCrossScale.contradictionsDetected.join(" | "));

  const conflictScaled = auditScriptDriftAndCompliance({
    title: "Plan ferroviaire",
    bodyContent: "Financements.",
    ledger: emptyLedger,
    script: makeScript([
      "Le financement ferroviaire atteint 1,5 Md€.",
      "Le financement ferroviaire atteint 2,1 milliards d'euros.",
      "Le calendrier reste à préciser.",
    ]),
  });
  assert.strictEqual(conflictScaled.contradictionsDetected.length, 1);
});

test("11. scriptDriftAudit excludes calendar dates, disjoint years, and bare lowercase meters", () => {
  const emptyLedger: FactLedgerResult = {
    claims: [],
    rejectedCandidates: [],
    totalFacts: 0,
    totalNumbers: 0,
    entities: [],
    dateBounds: { earliest: null, latest: null },
  };
  const makeScript = (lines: string[]): BroadcastScriptResult => ({
    beats: lines.map((spokenText, idx) => ({
      id: `b-${idx + 1}`,
      beatType: idx === 0 ? "HOOK" : idx === 1 ? "WHAT" : "STAKES",
      onScreenTitle: `S${idx + 1}`,
      spokenText,
      usedClaimIds: [],
      wordCount: spokenText.split(/\s+/).length,
    })),
    totalWords: 0,
    estimatedDurationSec: 20,
    warnings: [],
  });

  const datesReport = auditScriptDriftAndCompliance({
    title: "Calendrier budgétaire",
    bodyContent: "Réunions prévues fin 2026.",
    ledger: emptyLedger,
    script: makeScript([
      "Le 22 décembre 2026, le déficit public est estimé à 5,1 %.",
      "Le 10 décembre, un projet vise une trajectoire 2027 à 4,6 % du déficit public.",
      "Un tunnel de 50 m de long et une piste de 200 m complètent le chantier de 2026.",
    ]),
  });
  assert.strictEqual(datesReport.contradictionsDetected.length, 0, datesReport.contradictionsDetected.join(" | "));
});

test("12. scriptDriftAudit separates adjacent distinct metrics in the same sentence", () => {
  const emptyLedger: FactLedgerResult = {
    claims: [],
    rejectedCandidates: [],
    totalFacts: 0,
    totalNumbers: 0,
    entities: [],
    dateBounds: { earliest: null, latest: null },
  };
  const makeScript = (lines: string[]): BroadcastScriptResult => ({
    beats: lines.map((spokenText, idx) => ({
      id: `b-${idx + 1}`,
      beatType: idx === 0 ? "HOOK" : idx === 1 ? "WHAT" : "STAKES",
      onScreenTitle: `S${idx + 1}`,
      spokenText,
      usedClaimIds: [],
      wordCount: spokenText.split(/\s+/).length,
    })),
    totalWords: 0,
    estimatedDurationSec: 20,
    warnings: [],
  });

  const adjacentClean = auditScriptDriftAndCompliance({
    title: "Bilan macroéconomique",
    bodyContent: "Indicateurs mensuels.",
    ledger: emptyLedger,
    script: makeScript([
      "En décembre 2026, l'inflation atteint 2,1 %, le chômage s'établit à 7,3 % et la croissance reste à 1,2 %.",
      "En décembre 2026, le pouvoir d'achat progresse de 0,8 %.",
      "La consommation alimentaire évolue de 1,4 %.",
    ]),
  });
  assert.strictEqual(adjacentClean.contradictionsDetected.length, 0, adjacentClean.contradictionsDetected.join(" | "));

  const adjacentConflict = auditScriptDriftAndCompliance({
    title: "Alerte budgétaire",
    bodyContent: "Divergence sur le déficit.",
    ledger: emptyLedger,
    script: makeScript([
      "L'inflation atteint 2,1 %, le chômage est à 7,3 % et le déficit culmine à 5,1 %.",
      "Dans la seconde note, le déficit public grimpe à 5,8 %.",
      "L'examen parlementaire commence lundi.",
    ]),
  });
  assert.strictEqual(adjacentConflict.contradictionsDetected.length, 1);
  assert.match(adjacentConflict.contradictionsDetected[0], /5,1 %/);
  assert.match(adjacentConflict.contradictionsDetected[0], /5,8 %/);
});

test("13. Evaluates numeric contradiction detector across 20 synthetic French news scripts", () => {
  const emptyLedger: FactLedgerResult = {
    claims: [],
    rejectedCandidates: [],
    totalFacts: 0,
    totalNumbers: 0,
    entities: [],
    dateBounds: { earliest: null, latest: null },
  };
  const makeScript = (lines: string[]): BroadcastScriptResult => ({
    beats: lines.map((spokenText, idx) => ({
      id: `b-${idx + 1}`,
      beatType: idx === 0 ? "HOOK" : idx === 1 ? "WHAT" : "STAKES",
      onScreenTitle: `S${idx + 1}`,
      spokenText,
      usedClaimIds: [],
      wordCount: spokenText.split(/\s+/).length,
    })),
    totalWords: 0,
    estimatedDurationSec: 20,
    warnings: [],
  });

  const corpus: Array<{ id: string; domain: string; expectContradiction: boolean; lines: string[] }> = [
    // 15 clean scripts (should produce 0 false positives)
    { id: "S01", domain: "economy", expectContradiction: false, lines: ["L'inflation s'établit à 2,1 %, le chômage à 7,3 % et la croissance à 1,2 %.", "Les salaires progressent de 2,8 % sur un an.", "Le pouvoir d'achat demeure sous surveillance."] },
    { id: "S02", domain: "budget", expectContradiction: false, lines: ["Le budget défense atteint 47,2 Md€ en 2026.", "Pour 2027, la trajectoire défense prévoit 50,5 Md€.", "La loi de programmation reste inchangée."] },
    { id: "S03", domain: "budget", expectContradiction: false, lines: ["La subvention agricole s'élève à 1\u202f000\u00a0€ par exploitation.", "Chaque exploitant perçoit 1000 euros d'aide directe.", "Le versement intervient le 22 décembre 2026."] },
    { id: "S04", domain: "economy", expectContradiction: false, lines: ["Le taux directeur reste fixé à 3,0 %.", "Les banques appliquent un taux directeur de 3 % depuis juin.", "Le crédit immobilier se stabilise."] },
    { id: "S05", domain: "politics", expectContradiction: false, lines: ["Le 10 décembre 2026, 285 députés ont approuvé le texte.", "La réforme vise un gain administratif de 15 %.", "Le Sénat examine le projet le 18 janvier 2027."] },
    { id: "S06", domain: "politics", expectContradiction: false, lines: ["La participation électorale atteint 52,4 % au premier tour.", "Les listes écologistes recueillent 13,1 % et les centristes 19,8 %.", "Les résultats définitifs sont publiés ce soir."] },
    { id: "S07", domain: "science", expectContradiction: false, lines: ["Le télescope spatial coûte 10 milliards de dollars.", "Son miroir mesure 6,5 m de diamètre et capte 98 % des infrarouges.", "Le programme mobilise 1,5 Md$ en 2027."] },
    { id: "S08", domain: "science", expectContradiction: false, lines: ["L'efficacité vaccinale atteint 84 % chez les seniors.", "Le laboratoire prévoit 2 M de doses livrées en février.", "Ces 2 millions de doses couvriront la campagne hivernale."] },
    { id: "S09", domain: "sport", expectContradiction: false, lines: ["Le transfert du joueur s'élève à 45 millions d'euros.", "Son salaire annuel atteint 6 M€ et la billetterie progresse de 12 %.", "Le stade accueille 52\u00a0000 spectateurs."] },
    { id: "S10", domain: "sport", expectContradiction: false, lines: ["Le coureur boucle les 100 m en 9,92 secondes.", "Les droits TV progressent de 18,5 % pour la saison 2026.", "La finale a lieu le 14 juillet 2026."] },
    { id: "S11", domain: "tech", expectContradiction: false, lines: ["La start-up lève 1,5 Md de dollars cette semaine.", "Cette levée représente 1,5 milliard de dollars valorisant le groupe.", "Elle recrute 400 ingénieurs à Lyon."] },
    { id: "S12", domain: "tech", expectContradiction: false, lines: ["Les ventes de puces bondissent de 24 %.", "Les serveurs dédiés réduisent la consommation énergétique de 31 %.", "Le chiffre d'affaires cloud atteint 8,4 Md€."] },
    { id: "S13", domain: "economy", expectContradiction: false, lines: ["Le tarif électrique recule de 1,5 % en décembre.", "L'abonnement gaz augmente de 2,3 % la même semaine.", "Le bouclier tarifaire protège 60 % des foyers."] },
    { id: "S14", domain: "budget", expectContradiction: false, lines: ["Le fonds vert dispose de 1,5 Md€ pour les communes.", "Ce fonds vert mobilise 1 500 millions d'euros au total.", "Les dossiers sont déposés avant le 30 novembre 2026."] },
    { id: "S15", domain: "tech", expectContradiction: false, lines: ["Le modèle consomme 40 % de mémoire en moins.", "La latence réseau baisse de 18 % et la précision grimpe à 94,5 %.", "Le déploiement est prévu le 5 mars 2027."] },
    // 5 deliberately contradictory scripts (should produce 0 false negatives)
    { id: "S16", domain: "budget", expectContradiction: true, lines: ["Le déficit public atteint 5,1 % cette année.", "Selon une synthèse parallèle, le déficit public grimpe à 5,8 %.", "Les économistes demandent une clarification."] },
    { id: "S17", domain: "economy", expectContradiction: true, lines: ["L'inflation alimentaire s'élève à 3,2 %.", "D'après le dernier paragraphe, l'inflation alimentaire atteint 4,7 %.", "Les ménages subissent la hausse en rayon."] },
    { id: "S18", domain: "tech", expectContradiction: true, lines: ["La levée de fonds de la start-up totalise 120 millions d'euros.", "La levée de fonds de la start-up atteint finalement 185 M€.", "Les investisseurs américains mènent le tour."] },
    { id: "S19", domain: "sport", expectContradiction: true, lines: ["L'indemnité de transfert atteint 40 millions de dollars.", "L'indemnité de transfert est évaluée à 55 M$ dans le communiqué.", "Le club signe pour quatre saisons."] },
    { id: "S20", domain: "politics", expectContradiction: true, lines: ["La dotation énergie représente 1,2 Md€.", "En fin de note, la dotation énergie tombe à 0,9 milliard d'euros.", "Les maires réclament des garanties."] },
  ];

  let falsePositives = 0;
  let falseNegatives = 0;
  for (const sample of corpus) {
    const report = auditScriptDriftAndCompliance({
      title: sample.id,
      bodyContent: sample.lines.join(" "),
      ledger: emptyLedger,
      script: makeScript(sample.lines),
    });
    const flagged = report.contradictionsDetected.length > 0;
    if (flagged && !sample.expectContradiction) falsePositives += 1;
    if (!flagged && sample.expectContradiction) falseNegatives += 1;
  }

  assert.strictEqual(falsePositives, 0, `Expected 0 false positives across 20 scripts, got ${falsePositives}`);
  assert.strictEqual(falseNegatives, 0, `Expected 0 false negatives across 20 scripts, got ${falseNegatives}`);
});
