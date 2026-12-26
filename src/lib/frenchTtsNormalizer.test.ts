import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeFrenchForTts } from "./frenchTtsNormalizer";

describe("normalizeFrenchForTts — cardinaux", () => {
  it("convertit zéro", () => {
    assert.equal(normalizeFrenchForTts("0"), "zéro");
  });

  it("convertit les petits cardinaux et les cas particuliers (21, 71, 80, 99)", () => {
    assert.equal(normalizeFrenchForTts("21"), "vingt et un");
    assert.equal(normalizeFrenchForTts("42"), "quarante-deux");
    assert.equal(normalizeFrenchForTts("71"), "soixante et onze");
    assert.equal(normalizeFrenchForTts("77"), "soixante-dix-sept");
    assert.equal(normalizeFrenchForTts("80"), "quatre-vingts");
    assert.equal(normalizeFrenchForTts("99"), "quatre-vingt-dix-neuf");
    assert.equal(normalizeFrenchForTts("200"), "deux cents");
    assert.equal(normalizeFrenchForTts("201"), "deux cent un");
  });

  it("convertit 9999", () => {
    assert.equal(
      normalizeFrenchForTts("9999"),
      "neuf mille neuf cent quatre-vingt-dix-neuf",
    );
  });

  it("convertit les grands nombres par groupes (milliers, millions)", () => {
    assert.equal(normalizeFrenchForTts("1 000"), "mille");
    assert.equal(normalizeFrenchForTts("1 234 567"), "un million deux cent trente-quatre mille cinq cent soixante-sept");
  });
});

describe("normalizeFrenchForTts — décimales et années", () => {
  it("convertit une décimale à virgule française", () => {
    assert.equal(normalizeFrenchForTts("12,5"), "douze virgule cinq");
  });

  it("lit une année comme un cardinal", () => {
    assert.equal(normalizeFrenchForTts("2026"), "deux mille vingt-six");
    assert.equal(normalizeFrenchForTts("1999"), "mille neuf cent quatre-vingt-dix-neuf");
  });
});

describe("normalizeFrenchForTts — dates et ordinaux", () => {
  it("convertit une date complète", () => {
    assert.equal(
      normalizeFrenchForTts("12 mars 2026"),
      "douze mars deux mille vingt-six",
    );
  });

  it("lit le 1er du mois comme « premier »", () => {
    assert.equal(normalizeFrenchForTts("1er mars"), "premier mars");
    assert.equal(
      normalizeFrenchForTts("1er mars 2026"),
      "premier mars deux mille vingt-six",
    );
  });

  it("convertit les ordinaux 2e et 3e", () => {
    assert.equal(normalizeFrenchForTts("2e"), "deuxième");
    assert.equal(normalizeFrenchForTts("3e"), "troisième");
    assert.equal(normalizeFrenchForTts("le 10e jour"), "le dixième jour");
  });
});

describe("normalizeFrenchForTts — devises et pourcentages", () => {
  it("accorde euro au singulier et au pluriel", () => {
    assert.equal(normalizeFrenchForTts("1 €"), "un euro");
    assert.equal(normalizeFrenchForTts("12 €"), "douze euros");
  });

  it("convertit les dollars (symbole avant ou après le nombre)", () => {
    assert.equal(normalizeFrenchForTts("1 $"), "un dollar");
    assert.equal(normalizeFrenchForTts("5 $"), "cinq dollars");
    assert.equal(normalizeFrenchForTts("$12"), "douze dollars");
  });

  it("convertit les pourcentages, avec ou sans espace", () => {
    assert.equal(normalizeFrenchForTts("50 %"), "cinquante pour cent");
    assert.equal(normalizeFrenchForTts("50%"), "cinquante pour cent");
  });

  it("convertit un montant décimal en euros avec centimes", () => {
    assert.equal(normalizeFrenchForTts("1,50 €"), "un euro cinquante centimes");
  });
});

describe("normalizeFrenchForTts — sigles", () => {
  it("épelle les sigles lettre par lettre", () => {
    assert.equal(normalizeFrenchForTts("ONU"), "O N U");
    assert.equal(normalizeFrenchForTts("UE"), "U E");
    assert.equal(normalizeFrenchForTts("SNCF"), "S N C F");
    assert.equal(normalizeFrenchForTts("AFP"), "A F P");
  });

  it("ne développe pas les sigles en noms complets", () => {
    assert.equal(
      normalizeFrenchForTts("L'ONU et l'OTAN"),
      "L'O N U et l'O T A N",
    );
  });
});

describe("normalizeFrenchForTts — intégration et propriétés", () => {
  it("convertit une phrase complète", () => {
    assert.equal(
      normalizeFrenchForTts(
        "Le 12 mars 2026, l'ONU a annoncé une hausse de 50 % et un budget de 12 €.",
      ),
      "Le douze mars deux mille vingt-six, l'O N U a annoncé une hausse de cinquante pour cent et un budget de douze euros.",
    );
  });

  it("est déterministe : même entrée, même sortie", () => {
    const input =
      "Le 1er janvier 2026, 2 500 manifestants et 12,5 % des votants, soit 1 € par personne.";
    assert.equal(
      normalizeFrenchForTts(input),
      normalizeFrenchForTts(input),
    );
    assert.equal(
      normalizeFrenchForTts(input),
      "Le premier janvier deux mille vingt-six, deux mille cinq cents manifestants et douze virgule cinq pour cent des votants, soit un euro par personne.",
    );
  });

  it("renvoie telle quelle une entrée vide ou composée d'espaces", () => {
    assert.equal(normalizeFrenchForTts(""), "");
    assert.equal(normalizeFrenchForTts("   "), "   ");
  });

  it("préserve la ponctuation et la structure des phrases", () => {
    assert.equal(
      normalizeFrenchForTts("Bonjour ! Il y a 3 chats, vraiment ?"),
      "Bonjour ! Il y a trois chats, vraiment ?",
    );
  });
});
