/**
 * AI News Studio — Tests du carrousel TikTok Photo Mode (P9).
 *
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCarouselCaption,
  buildCarouselFilename,
  buildCarouselHeadline,
  buildCarouselSlides,
  buildCarouselSourceLine,
  canExportCarouselAsPublished,
  CAROUSEL_DRAFT_WATERMARK_LABEL,
  CAROUSEL_HEIGHT,
  CAROUSEL_HEIGHT_4_5,
  CAROUSEL_WIDTH,
  countSlideWords,
  countWords,
  fitSlideBody,
  resolveCarouselDimensions,
  resolveCarouselExportMode,
  resolveCarouselVisualLabel,
  type CarouselBuildInput,
} from "./carouselExporter";

const LONG_FACT =
  "Le parlement a voté la loi de finances après trois jours de débats animés entre la majorité et l'opposition sur les crédits de l'éducation nationale et de la santé publique dans un contexte budgétaire tendu pour les collectivités locales et les services publics de proximité.";

function makeInput(overrides: Partial<CarouselBuildInput> = {}): CarouselBuildInput {
  return {
    hook: "Pourquoi le budget de l'éducation augmente-t-il cette année ?",
    facts: [
      { fact: LONG_FACT, source: "Le Monde", date: "25 décembre 2026", visualKind: "graphique" },
      {
        fact: "La ville de Tunis a inauguré une nouvelle ligne de métro léger qui relie le centre aux quartiers du nord en vingt minutes.",
        source: "Tunisie Numérique",
        date: "24 décembre 2026",
        visualKind: "carte",
      },
      {
        fact: "Le ministère de la Santé a publié un rapport officiel sur la vaccination qui confirme une couverture en hausse dans toutes les régions du pays.",
        source: "Ministère de la Santé",
        date: "23 décembre 2026",
        visualKind: "document",
      },
    ],
    sources: ["Le Monde", "Tunisie Numérique", "Ministère de la Santé"],
    date: "25 décembre 2026",
    badgeLabel: "ACTUALITÉS",
    disclosureText: null,
    isApproved: true,
    ...overrides,
  };
}

describe("nombre de diapositives du carrousel (5 à 8)", () => {
  it("construit 5 diapositives avec 3 faits vérifiés (1 accroche + 3 faits + 1 sources)", () => {
    const slides = buildCarouselSlides(makeInput());
    assert.ok(slides);
    assert.equal(slides.length, 5);
    assert.deepEqual(
      slides.map((slide) => slide.kind),
      ["accroche", "fait", "fait", "fait", "sources"]
    );
    assert.deepEqual(
      slides.map((slide) => slide.index),
      [0, 1, 2, 3, 4]
    );
    assert.ok(slides.every((slide) => slide.total === 5));
  });

  it("construit 8 diapositives avec 6 faits vérifiés", () => {
    const extra = (n: number) => ({
      fact: `Fait vérifié numéro ${n} sur le dossier suivi par la rédaction avec des chiffres officiels publiés ce jour.`,
      source: "Agence de presse",
      date: "25 décembre 2026",
      visualKind: "visuel" as const,
    });
    const slides = buildCarouselSlides(
      makeInput({ facts: [...makeInput().facts, extra(4), extra(5), extra(6)] })
    );
    assert.ok(slides);
    assert.equal(slides.length, 8);
    assert.equal(slides[7].kind, "sources");
  });

  it("plafonne à 8 diapositives quand plus de 6 faits sont fournis", () => {
    const extra = (n: number) => ({
      fact: `Fait vérifié numéro ${n} sur le dossier suivi par la rédaction avec des chiffres officiels publiés ce jour.`,
      source: "Agence de presse",
      date: "25 décembre 2026",
      visualKind: "visuel" as const,
    });
    const slides = buildCarouselSlides(
      makeInput({ facts: [...makeInput().facts, extra(4), extra(5), extra(6), extra(7)] })
    );
    assert.ok(slides);
    assert.equal(slides.length, 8);
  });

  it("refuse de construire un carrousel avec moins de 3 faits vérifiés (aucun fait inventé)", () => {
    assert.equal(buildCarouselSlides(makeInput({ facts: makeInput().facts.slice(0, 2) })), null);
    assert.equal(buildCarouselSlides(makeInput({ facts: [] })), null);
  });

  it("refuse de construire un carrousel sans accroche (aucun titre inventé)", () => {
    assert.equal(buildCarouselSlides(makeInput({ hook: "" })), null);
    assert.equal(buildCarouselSlides(makeInput({ hook: "   " })), null);
  });
});

describe("P0-A : export publié du carrousel", () => {
  it("bloque l'export publié d'un brouillon non validé", () => {
    assert.equal(canExportCarouselAsPublished(false), false);
    assert.equal(resolveCarouselExportMode(false), "brouillon");
  });

  it("autorise l'export publié après validation", () => {
    assert.equal(canExportCarouselAsPublished(true), true);
    assert.equal(resolveCarouselExportMode(true), "certifie");
  });

  it("marque chaque diapositive d'un brouillon en mode brouillon (filigrane, jamais publié)", () => {
    const slides = buildCarouselSlides(makeInput({ isApproved: false }));
    assert.ok(slides);
    assert.ok(slides.every((slide) => slide.mode === "brouillon"));
    assert.equal(CAROUSEL_DRAFT_WATERMARK_LABEL, "BROUILLON NON CERTIFIÉ");
  });

  it("marque chaque diapositive d'une édition validée en mode certifié", () => {
    const slides = buildCarouselSlides(makeInput({ isApproved: true }));
    assert.ok(slides);
    assert.ok(slides.every((slide) => slide.mode === "certifie"));
  });
});

describe("budget de mots 15 à 25 par diapositive", () => {
  it("compte les mots par espaces", () => {
    assert.equal(countWords("Le parlement a voté"), 4);
    assert.equal(countWords("  "), 0);
    assert.equal(countWords(""), 0);
  });

  it("limite le titre à 3 à 6 mots", () => {
    assert.equal(buildCarouselHeadline(LONG_FACT), "Le parlement a voté la loi");
    assert.equal(countWords(buildCarouselHeadline(LONG_FACT)), 6);
    assert.equal(buildCarouselHeadline("Urgence climatique"), "Urgence climatique");
  });

  it("tronque le corps pour que titre + phrase + ligne source ne dépassent pas 25 mots", () => {
    const headline = buildCarouselHeadline(LONG_FACT);
    const sourceLine = buildCarouselSourceLine("Le Monde", "25 décembre 2026");
    const body = fitSlideBody(headline, LONG_FACT, sourceLine);
    const total = countWords(headline) + countWords(body) + countWords(sourceLine);
    assert.ok(total <= 25, `total ${total} mots, attendu <= 25`);
    assert.ok(total >= 15, `total ${total} mots, attendu >= 15 pour un fait long`);
  });

  it("garde chaque diapositive de fait entre 15 et 25 mots pour un fait long", () => {
    const slides = buildCarouselSlides(makeInput());
    assert.ok(slides);
    const factSlide = slides[1];
    assert.ok(factSlide.kind === "fait");
    assert.ok(countWords(factSlide.headline) >= 3 && countWords(factSlide.headline) <= 6);
    const total = countSlideWords(factSlide);
    assert.ok(total >= 15 && total <= 25, `diapositive de fait : ${total} mots`);
    assert.ok(factSlide.sourceLine.includes("Le Monde"));
    assert.ok(factSlide.sourceLine.includes("25 décembre 2026"));
  });

  it("ne plafonne pas le total du carrousel : 5 diapositives peuvent dépasser 50 mots", () => {
    const slides = buildCarouselSlides(makeInput());
    assert.ok(slides);
    const total = slides.reduce((acc, slide) => acc + countSlideWords(slide), 0);
    assert.ok(total > 50, `total du carrousel : ${total} mots`);
  });

  it("ne complète jamais un fait trop court (aucun mot inventé)", () => {
    const slides = buildCarouselSlides(
      makeInput({
        facts: [
          { fact: "Le vote est reporté.", source: "Le Monde", date: "25 décembre 2026" },
          { fact: "La séance reprend demain matin à neuf heures.", source: "Le Monde" },
          { fact: "Le texte sera examiné en commission la semaine prochaine.", source: "Le Monde" },
        ],
      })
    );
    assert.ok(slides);
    assert.equal(slides[1].headline, "Le vote est reporté.");
    assert.equal(slides[1].body, "");
  });
});

describe("structure des diapositives", () => {
  it("place l'accroche en première diapositive, sans ligne source", () => {
    const slides = buildCarouselSlides(makeInput());
    assert.ok(slides);
    assert.equal(slides[0].kind, "accroche");
    assert.equal(slides[0].sourceLine, "");
    assert.ok(slides[0].headline.length > 0);
  });

  it("dérive le libellé visuel de chaque diapositive de fait", () => {
    assert.equal(resolveCarouselVisualLabel("graphique"), "Graphique");
    assert.equal(resolveCarouselVisualLabel("carte"), "Carte");
    assert.equal(resolveCarouselVisualLabel("document"), "Document");
    assert.equal(resolveCarouselVisualLabel("visuel"), "Visuel");
    const slides = buildCarouselSlides(makeInput());
    assert.ok(slides);
    assert.equal(slides[1].visualLabel, "Graphique");
    assert.equal(slides[2].visualLabel, "Carte");
    assert.equal(slides[3].visualLabel, "Document");
  });

  it("termine par les sources, la date et « Suite en vidéo »", () => {
    const slides = buildCarouselSlides(makeInput());
    assert.ok(slides);
    const last = slides[slides.length - 1];
    assert.equal(last.kind, "sources");
    assert.equal(last.headline, "Sources et suite");
    assert.ok(last.body.includes("Suite en vidéo"));
    assert.ok(last.body.includes("Le Monde"));
    assert.ok(last.body.includes("25 décembre 2026"));
    assert.ok(countSlideWords(last) <= 25);
  });

  it("reprend la mention de transparence (article 50) sur la diapositive finale quand elle existe", () => {
    const disclosure =
      "Contenu généré par IA (article 50 du règlement (UE) 2024/1689) : Voix de synthèse générée par IA — vérifié par la rédaction avant publication.";
    const slides = buildCarouselSlides(makeInput({ disclosureText: disclosure }));
    assert.ok(slides);
    assert.equal(slides[slides.length - 1].disclosureText, disclosure);
    assert.equal(slides[0].disclosureText, undefined);
  });

  it("ne met aucune mention IA quand aucun contenu de synthèse n'est détecté", () => {
    const slides = buildCarouselSlides(makeInput({ disclosureText: null }));
    assert.ok(slides);
    assert.equal(slides[slides.length - 1].disclosureText, null);
  });
});

describe("légende française copiable du carrousel", () => {
  it("contient l'accroche, le renvoi vidéo, les sources et la date", () => {
    const caption = buildCarouselCaption({
      hook: "Pourquoi le budget de l'éducation augmente-t-il cette année ?",
      sources: ["Le Monde", "Tunisie Numérique"],
      date: "25 décembre 2026",
      disclosureText: null,
    });
    assert.ok(caption.includes("Pourquoi le budget de l'éducation augmente-t-il cette année ?"));
    assert.ok(caption.includes("Suite en vidéo"));
    assert.ok(caption.includes("Sources : Le Monde, Tunisie Numérique"));
    assert.ok(caption.includes("25 décembre 2026"));
  });

  it("ajoute la mention de transparence quand elle existe, jamais de phrase figée", () => {
    const disclosure =
      "Contenu généré par IA (article 50 du règlement (UE) 2024/1689) : Voix de synthèse générée par IA.";
    const caption = buildCarouselCaption({
      hook: "Pourquoi le budget augmente-t-il ?",
      sources: ["Le Monde"],
      disclosureText: disclosure,
    });
    assert.ok(caption.includes(disclosure));
    const without = buildCarouselCaption({
      hook: "Pourquoi le budget augmente-t-il ?",
      sources: ["Le Monde"],
      disclosureText: null,
    });
    assert.ok(!without.includes("article 50"));
  });
});

describe("noms de fichiers et formats du carrousel", () => {
  it("nomme les diapositives 01 à 08 avec le suffixe _BROUILLON en brouillon", () => {
    assert.equal(buildCarouselFilename("budget-education", 0, "certifie"), "budget-education-carrousel-01.png");
    assert.equal(buildCarouselFilename("budget-education", 4, "certifie"), "budget-education-carrousel-05.png");
    assert.equal(
      buildCarouselFilename("budget-education", 0, "brouillon"),
      "budget-education-carrousel-01_BROUILLON.png"
    );
    assert.equal(buildCarouselFilename("", 0, "certifie"), "carrousel-carrousel-01.png");
  });

  it("propose 1080x1920 par défaut et 1080x1350 en option", () => {
    assert.deepEqual(resolveCarouselDimensions("1080x1920"), { width: 1080, height: 1920 });
    assert.deepEqual(resolveCarouselDimensions("1080x1350"), { width: 1080, height: 1350 });
    assert.equal(CAROUSEL_WIDTH, 1080);
    assert.equal(CAROUSEL_HEIGHT, 1920);
    assert.equal(CAROUSEL_HEIGHT_4_5, 1350);
  });
});
