/**
 * AI News Studio — Tests du planificateur de prosodie française.
 *
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  EDGE_RAW_SSML_SUPPORTED,
  PROSODY_KPI_RATE,
  PROSODY_PAUSE_CLAUSE_MS,
  PROSODY_PAUSE_SENTENCE_MS,
  buildProsodyFfmpegFilter,
  buildProsodyPlan,
  frenchNumberToWords,
  normalizeFrenchText,
  planToPlainText,
  splitProsodyUnits,
} from "./prosodyShaper";

describe("normalisation française", () => {
  it("écrit les nombres 0–9999 en lettres", () => {
    assert.equal(frenchNumberToWords(0), "zéro");
    assert.equal(frenchNumberToWords(21), "vingt et un");
    assert.equal(frenchNumberToWords(71), "soixante et onze");
    assert.equal(frenchNumberToWords(80), "quatre-vingts");
    assert.equal(frenchNumberToWords(97), "quatre-vingt-dix-sept");
    assert.equal(frenchNumberToWords(100), "cent");
    assert.equal(frenchNumberToWords(200), "deux cents");
    assert.equal(frenchNumberToWords(201), "deux cent un");
    assert.equal(frenchNumberToWords(1000), "mille");
    assert.equal(frenchNumberToWords(2026), "deux mille vingt-six");
    assert.equal(frenchNumberToWords(9999), "neuf mille neuf cent quatre-vingt-dix-neuf");
  });

  it("convertit % en « pour cent » et € en « euro(s) »", () => {
    assert.equal(normalizeFrenchText("Une hausse de 12 %."), "Une hausse de douze pour cent.");
    assert.equal(normalizeFrenchText("12% de croissance"), "douze pour cent de croissance");
    assert.equal(normalizeFrenchText("Un ticket à 1 €."), "Un ticket à un euro.");
    assert.equal(normalizeFrenchText("1 000 € d'amende."), "mille euros d'amende.");
  });

  it("lit les décimales françaises et les KPI signés", () => {
    assert.equal(normalizeFrenchText("2,5 millions d'euros."), "deux virgule cinq millions d'euros.");
    assert.equal(normalizeFrenchText("+12 % en un an."), "plus douze pour cent en un an.");
    assert.equal(normalizeFrenchText("Une baisse de -3 %."), "Une baisse de moins trois pour cent.");
  });

  it("préserve les acronymes", () => {
    assert.equal(normalizeFrenchText("L'ONU et le PIB progressent."), "L'ONU et le PIB progressent.");
    assert.equal(normalizeFrenchText("Le SMIC augmente de 2 %."), "Le SMIC augmente de deux pour cent.");
  });

  it("ne laisse aucune balise SSML dans le texte brut", () => {
    assert.equal(normalizeFrenchText('Texte <break time="350ms"/> piégé.'), "Texte piégé.");
    assert.equal(normalizeFrenchText("Voix <prosody rate=\"0.9\">lente</prosody>."), "Voix lente.");
    assert.ok(!/[<>]/.test(normalizeFrenchText("12 % <break/> et 3 €.")));
  });
});

describe("plan prosodique", () => {
  it("tague les pauses 350 ms après . ! ? et 200 ms après , ; :", () => {
    const units = splitProsodyUnits("Premier fait. Deuxième, avec une virgule ; puis la fin !");
    assert.equal(units[0].pauseAfterMs, PROSODY_PAUSE_SENTENCE_MS);
    assert.equal(units[1].pauseAfterMs, PROSODY_PAUSE_CLAUSE_MS);
    assert.equal(units[2].pauseAfterMs, PROSODY_PAUSE_CLAUSE_MS);
    assert.equal(units[units.length - 1].pauseAfterMs, 0);
  });

  it("applique le tempo 0,92x sur les chiffres clés seulement", () => {
    const units = splitProsodyUnits("Le chômage recule. Une hausse de 12 % en un an.");
    assert.equal(units[0].rate, 1);
    assert.equal(units[0].hasKeyNumber, false);
    assert.equal(units[1].rate, PROSODY_KPI_RATE);
    assert.equal(units[1].hasKeyNumber, true);
  });

  it("est déterministe : même entrée, même plan", () => {
    const text = "Le déficit atteint 5,4 % du PIB, soit 2,5 millions d'euros.";
    assert.deepEqual(buildProsodyPlan(text), buildProsodyPlan(text));
  });

  it("ne produit aucun texte avec balise en mode texte brut", () => {
    const plan = buildProsodyPlan("Hausse de 12 % <break/> et 1 000 €.");
    assert.ok(!/[<>]/.test(planToPlainText(plan)));
    assert.ok(!/break|prosody|speak/.test(planToPlainText(plan)));
  });

  it("déclare que le SSML brut Edge n'est pas supporté", () => {
    assert.equal(EDGE_RAW_SSML_SUPPORTED, false);
  });
});

describe("filtre FFmpeg prosodique", () => {
  it("applique atempo=0.92 et apad avec les pauses du plan", () => {
    const plan = buildProsodyPlan("Premier fait. Hausse de 12 %.");
    const filter = buildProsodyFfmpegFilter(plan, [2, 3]);
    assert.ok(filter.includes("[0:a]apad=whole_dur=2.350[u0]"));
    assert.ok(filter.includes("[1:a]atempo=0.92,apad=whole_dur=3.261[u1]"));
    assert.ok(filter.includes("[u0][u1]concat=n=2:v=0:a=1[out]"));
  });

  it("retourne une chaîne vide sans unité", () => {
    assert.equal(buildProsodyFfmpegFilter(buildProsodyPlan(""), []), "");
  });
});
