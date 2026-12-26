/**
 * AI News Studio — Tests de l'image de couverture 1080x1920 (P3).
 *
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCoverFilename,
  buildCoverHeadline,
  canExportCoverAsPublished,
  computeCoverProfileGridRect,
  computeCoverSafeZone,
  COVER_DEFAULT_TOKENS,
  COVER_FRAME_HEIGHT,
  COVER_FRAME_WIDTH,
  COVER_HEADLINE_FALLBACK,
  isRectInside,
  renderCoverFrame,
  resolveCoverBadgeLabel,
  resolveCoverExportMode,
} from "./coverFrame";

describe("zone sûre de la couverture", () => {
  it("place le carré 1080x1080 au centre du 1080x1920 (x=0, y=420)", () => {
    assert.deepEqual(computeCoverSafeZone(COVER_FRAME_WIDTH, COVER_FRAME_HEIGHT), {
      x: 0,
      y: 420,
      width: 1080,
      height: 1080,
    });
    assert.deepEqual(computeCoverSafeZone(), {
      x: 0,
      y: 420,
      width: 1080,
      height: 1080,
    });
  });

  it("reste un carré 1:1 centré, contenu dans le cadre", () => {
    const safe = computeCoverSafeZone(1080, 1920);
    assert.equal(safe.width, safe.height);
    assert.equal(safe.x + safe.width / 2, 540);
    assert.equal(safe.y + safe.height / 2, 960);
    assert.ok(isRectInside({ x: 0, y: 0, width: 1080, height: 1920 }, safe));
  });

  it("est entièrement visible en grille 1:1 comme en grille 3:4", () => {
    const safe = computeCoverSafeZone(1080, 1920);
    // Grille 1:1 : 1080x1080 visible (rognage 420 px haut/bas) = zone sûre.
    assert.ok(isRectInside(computeCoverSafeZone(1080, 1920), safe));
    // Grille 3:4 : 1080x1440 visible (rognage 240 px haut/bas).
    const grid34 = computeCoverProfileGridRect(1080, 1920);
    assert.deepEqual(grid34, { x: 0, y: 240, width: 1080, height: 1440 });
    assert.ok(isRectInside(grid34, safe));
  });

  it("est déterministe : deux appels donnent le même rectangle", () => {
    assert.deepEqual(computeCoverSafeZone(1080, 1920), computeCoverSafeZone(1080, 1920));
    assert.deepEqual(
      computeCoverProfileGridRect(1080, 1920),
      computeCoverProfileGridRect(1080, 1920)
    );
  });
});

describe("titre de couverture", () => {
  it("tronque l'accroche à 5 mots", () => {
    assert.equal(
      buildCoverHeadline("Un séisme frappe la région ce matin vite", "Titre de secours"),
      "Un séisme frappe la région"
    );
  });

  it("conserve une accroche de 2 à 5 mots telle quelle", () => {
    assert.equal(buildCoverHeadline("La ville se relève", "Titre"), "La ville se relève");
    assert.equal(buildCoverHeadline("Urgence climatique", "Titre"), "Urgence climatique");
  });

  it("reprend les premiers mots du titre quand l'accroche est vide", () => {
    assert.equal(buildCoverHeadline("", "Le Parlement vote la loi de finances"), "Le Parlement vote la loi");
    assert.equal(buildCoverHeadline(null, "Crise de l'eau"), "Crise de l'eau");
  });

  it("retombe sur « À la une » sans accroche ni titre", () => {
    assert.equal(buildCoverHeadline("", ""), COVER_HEADLINE_FALLBACK);
    assert.equal(buildCoverHeadline(null, null), "À la une");
  });

  it("n'invente aucun mot : un seul mot source donne un seul mot", () => {
    assert.equal(buildCoverHeadline("", "Séisme"), "Séisme");
  });

  it("applique l'espacement français avant la troncature à 5 mots", () => {
    // « ! » joint par U+202F compte pour un seul mot : « Paris » survit.
    assert.equal(
      buildCoverHeadline("Bravo ! Victoire totale pour Paris", "Titre"),
      "Bravo\u202F! Victoire totale pour Paris"
    );
    assert.equal(
      buildCoverHeadline("Titre : la suite", ""),
      "Titre\u00A0: la suite"
    );
  });
});

describe("rendu de la couverture : espacement français (Milestone 2 Part C)", () => {
  // Contexte 2D simulé : 10 px par caractère, `fillText` enregistré.
  function createFakeCoverCanvas(width: number, height: number) {
    const fillTextCalls: string[] = [];
    const ctx = {
      fillText(text: string) {
        fillTextCalls.push(text);
      },
      measureText(text: string) {
        return { width: text.length * 10 };
      },
      save() {},
      restore() {},
      beginPath() {},
      roundRect() {},
      fill() {},
      fillRect() {},
      clip() {},
      drawImage() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
    };
    const canvas = {
      width,
      height,
      getContext() {
        return ctx;
      },
    };
    return { canvas: canvas as unknown as HTMLCanvasElement, fillTextCalls };
  }

  it("rend « Victoire ! » avec U+202F devant `!`", () => {
    const { canvas, fillTextCalls } = createFakeCoverCanvas(1080, 1920);
    assert.equal(
      renderCoverFrame(canvas, {
        headline: "Victoire !",
        badgeLabel: "ACTUALITÉS",
        tokens: { ...COVER_DEFAULT_TOKENS, uppercase: false },
      }),
      true
    );
    const headlineLines = fillTextCalls.filter((t) => t !== "ACTUALITÉS");
    assert.deepEqual(headlineLines, ["Victoire\u202F!"]);
  });

  it("ne laisse jamais un mot seul sur la dernière ligne", () => {
    const { canvas, fillTextCalls } = createFakeCoverCanvas(300, 533);
    assert.equal(
      renderCoverFrame(canvas, {
        headline: "Le grand voyage de Youssef et Pablo !",
        badgeLabel: "ACTUALITÉS",
      }),
      true
    );
    const headlineLines = fillTextCalls.filter((t) => t !== "ACTUALITÉS");
    assert.equal(headlineLines.length, 2);
    assert.ok(headlineLines.join(" ").includes("\u202F!"), headlineLines.join(" / "));
    const lastWords = headlineLines[headlineLines.length - 1]
      .split(/[ \u00A0\u202F]+/)
      .filter(Boolean);
    assert.ok(lastWords.length >= 2, headlineLines.join(" / "));
  });
});


describe("badge rubrique", () => {
  it("dérive le libellé du format éditorial", () => {
    assert.equal(resolveCoverBadgeLabel("ACTU_65S"), "ACTUALITÉS");
    assert.equal(resolveCoverBadgeLabel("ONE_MINUTE_BRIEF"), "BRIEF ACTU");
    assert.equal(resolveCoverBadgeLabel("EXPLICATION_150S"), "EXPLICATION");
  });

  it("retombe sur « ACTUALITÉS » pour un format inconnu ou absent", () => {
    assert.equal(resolveCoverBadgeLabel("FORMAT_INCONNU"), "ACTUALITÉS");
    assert.equal(resolveCoverBadgeLabel(undefined), "ACTUALITÉS");
    assert.equal(resolveCoverBadgeLabel(null), "ACTUALITÉS");
  });
});

describe("P0-A : export publié de la couverture", () => {
  it("bloque l'export publié d'un brouillon non validé", () => {
    assert.equal(canExportCoverAsPublished(false), false);
    assert.equal(resolveCoverExportMode(false), "brouillon");
  });

  it("autorise l'export publié après validation", () => {
    assert.equal(canExportCoverAsPublished(true), true);
    assert.equal(resolveCoverExportMode(true), "certifie");
  });
});

describe("nom de fichier de la couverture", () => {
  it("nomme la couverture certifiée sans suffixe brouillon", () => {
    assert.equal(buildCoverFilename("video-actualite", "certifie"), "video-actualite-couverture.png");
  });

  it("ajoute le suffixe _BROUILLON en mode brouillon", () => {
    assert.equal(
      buildCoverFilename("video-actualite", "brouillon"),
      "video-actualite-couverture_BROUILLON.png"
    );
  });

  it("assainit la base et retombe sur image-couverture sans titre", () => {
    assert.equal(buildCoverFilename("  Le titre : à la une ! ", "certifie"), "Le-titre-à-la-une-couverture.png");
    assert.equal(buildCoverFilename("", "certifie"), "image-couverture.png");
    assert.equal(buildCoverFilename(null, "brouillon"), "image-couverture_BROUILLON.png");
  });
});
