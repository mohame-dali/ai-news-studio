import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeFrenchForTts,
  normalizeFrenchForTtsWithMap,
} from "./frenchTtsNormalizer";
import { alignWordTimingsToDisplay } from "./captionTextProcessor";
import { isTimedWordsCompatibleWithText } from "./wordHighlight";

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

describe("normalizeFrenchForTtsWithMap — carte affichage → parlé", () => {
  it("le texte affiché est inchangé, le texte parlé est normalisé", () => {
    const input = "Le 12 mars 2026, l'ONU annonce une hausse de 50 %.";
    const { displayText, spokenText, displayToSpokenMap } =
      normalizeFrenchForTtsWithMap(input);
    assert.equal(displayText, input);
    assert.equal(
      spokenText,
      "Le douze mars deux mille vingt-six, l'O N U annonce une hausse de cinquante pour cent.",
    );
    assert.equal(displayToSpokenMap.length, 11);
    assert.deepEqual(
      displayToSpokenMap.map((m) => m.displayToken),
      ["Le", "12", "mars", "2026,", "l'ONU", "annonce", "une", "hausse", "de", "50", "%." ],
    );
  });

  it("la carte découpe la date jeton par jeton", () => {
    const { displayToSpokenMap } = normalizeFrenchForTtsWithMap("12 mars 2026");
    assert.deepEqual(displayToSpokenMap, [
      {
        displayIndex: 0,
        displayToken: "12",
        spokenStartIndex: 0,
        spokenEndIndex: 1,
        spokenTokens: ["douze"],
        hasPronunciationHint: true,
      },
      {
        displayIndex: 1,
        displayToken: "mars",
        spokenStartIndex: 1,
        spokenEndIndex: 2,
        spokenTokens: ["mars"],
        hasPronunciationHint: false,
      },
      {
        displayIndex: 2,
        displayToken: "2026",
        spokenStartIndex: 2,
        spokenEndIndex: 5,
        spokenTokens: ["deux", "mille", "vingt-six"],
        hasPronunciationHint: true,
      },
    ]);
  });

  it("la carte découpe devise et pourcentage", () => {
    const { displayToSpokenMap } = normalizeFrenchForTtsWithMap("12 € et 50 %");
    assert.deepEqual(
      displayToSpokenMap.map((m) => [m.displayToken, m.spokenTokens]),
      [
        ["12", ["douze"]],
        ["€", ["euros"]],
        ["et", ["et"]],
        ["50", ["cinquante"]],
        ["%", ["pour", "cent"]],
      ],
    );
  });

  it("la carte répartit les groupes de milliers sur leurs jetons", () => {
    const { displayToSpokenMap } = normalizeFrenchForTtsWithMap("1 234 567");
    assert.deepEqual(
      displayToSpokenMap.map((m) => [m.displayToken, m.spokenTokens]),
      [
        ["1", ["un", "million"]],
        ["234", ["deux", "cent", "trente-quatre", "mille"]],
        ["567", ["cinq", "cent", "soixante-sept"]],
      ],
    );
  });

  it("un groupe « 000 » partage la tranche de son voisin", () => {
    const { displayToSpokenMap, spokenText } =
      normalizeFrenchForTtsWithMap("1 000");
    assert.equal(spokenText, "mille");
    assert.deepEqual(
      displayToSpokenMap.map((m) => [
        m.displayToken,
        m.spokenTokens,
        [m.spokenStartIndex, m.spokenEndIndex],
      ]),
      [
        ["1", ["mille"], [0, 1]],
        ["000", ["mille"], [0, 1]],
      ],
    );
  });

  it("la devise à partie entière nulle partage la tranche du symbole", () => {
    const { displayToSpokenMap, spokenText } =
      normalizeFrenchForTtsWithMap("0,50 €");
    assert.equal(spokenText, "cinquante centimes");
    assert.deepEqual(
      displayToSpokenMap.map((m) => [
        m.displayToken,
        m.spokenTokens,
        [m.spokenStartIndex, m.spokenEndIndex],
      ]),
      [
        ["0,50", ["cinquante", "centimes"], [0, 2]],
        ["€", ["cinquante", "centimes"], [0, 2]],
      ],
    );
  });

  it("la plage reste un seul jeton affiché", () => {
    const { displayToSpokenMap } = normalizeFrenchForTtsWithMap("2026-2027");
    assert.equal(displayToSpokenMap.length, 1);
    assert.deepEqual(displayToSpokenMap[0].spokenTokens, [
      "deux",
      "mille",
      "vingt-six-deux",
      "mille",
      "vingt-sept",
    ]);
  });

  it("le texte sans transformation a une carte identité", () => {
    const { displayText, spokenText, displayToSpokenMap } =
      normalizeFrenchForTtsWithMap("Bonjour le monde");
    assert.equal(displayText, "Bonjour le monde");
    assert.equal(spokenText, "Bonjour le monde");
    assert.ok(displayToSpokenMap.every((m) => !m.hasPronunciationHint));
    assert.deepEqual(
      displayToSpokenMap.map((m) => m.spokenTokens),
      [["Bonjour"], ["le"], ["monde"]],
    );
  });

  it("l'entrée vide renvoie une carte vide", () => {
    assert.deepEqual(normalizeFrenchForTtsWithMap(""), {
      displayText: "",
      spokenText: "",
      displayToSpokenMap: [],
    });
    assert.deepEqual(normalizeFrenchForTtsWithMap("   "), {
      displayText: "   ",
      spokenText: "   ",
      displayToSpokenMap: [],
    });
  });
});

describe("normalizeFrenchForTtsWithMap — aller-retour des décalages", () => {
  const corpus = [
    "Le 12 mars 2026, l'ONU annonce une hausse de 50 %.",
    "Un plan de 1 234 567 € pour 2 500 logements.",
    "Hausse de 12,5 % : 3 000 emplois créés en 2026.",
    "Le 1er janvier 2026, 2 500 manifestants et 12,5 % des votants, soit 1 € par personne.",
    "0,50 € et 1 000 000 $ pour 2026-2027.",
    "Bonjour ! Il y a 3 chats, vraiment ?",
    "L'inflation recule de 2,1 % en France.",
    "«12 mars 2026» (50 %) : 1.234,5 €.",
  ];
  for (const input of corpus) {
    it(`aller-retour cohérent pour ${JSON.stringify(input)}`, () => {
      const { displayText, spokenText, displayToSpokenMap } =
        normalizeFrenchForTtsWithMap(input);
      const displayTokens = displayText.split(" ");
      const spokenTokens = spokenText.split(" ");
      // Affiché identique à l'entrée, parlé identique au normaliseur historique.
      assert.equal(displayText, input);
      assert.equal(spokenText, normalizeFrenchForTts(input));
      // Une entrée par jeton affiché, dans l'ordre.
      assert.equal(displayToSpokenMap.length, displayTokens.length);
      displayToSpokenMap.forEach((entry, i) => {
        assert.equal(entry.displayIndex, i);
        assert.equal(entry.displayToken, displayTokens[i]);
        // La tranche désigne exactement les jetons parlés de l'entrée.
        assert.deepEqual(
          spokenTokens.slice(entry.spokenStartIndex, entry.spokenEndIndex),
          entry.spokenTokens,
        );
        assert.ok(entry.spokenStartIndex < entry.spokenEndIndex);
      });
      // La concaténation des tranches reconstitue le texte parlé, sans
      // trou ni répétition (les tranches partagées se recouvrent).
      const covered = new Set<number>();
      for (const entry of displayToSpokenMap) {
        for (let k = entry.spokenStartIndex; k < entry.spokenEndIndex; k++) {
          covered.add(k);
        }
      }
      assert.equal(covered.size, spokenTokens.length);
    });
  }
});

describe("carte affichage → parlé — alignement des timings", () => {
  it("les timings parlés simulés se réalignent sur les jetons affichés", () => {
    const input = "Le 12 mars 2026, l'ONU annonce une hausse de 50 %.";
    const { displayText, spokenText, displayToSpokenMap } =
      normalizeFrenchForTtsWithMap(input);
    const spokenTokens = spokenText.split(" ");
    assert.equal(spokenTokens.length, 16);
    // Limites Edge simulées : un mot parlé toutes les 0,2 s à partir de 0,1 s.
    const rawBoundaries = spokenTokens.map((word, k) => ({
      word,
      startSec: 0.1 + k * 0.2,
      endSec: 0.1 + (k + 1) * 0.2,
    }));
    const aligned = alignWordTimingsToDisplay(displayText, rawBoundaries, 3.3, {
      displayToSpokenMap,
    });
    assert.deepEqual(
      aligned.map((s) => [s.word, s.startSec, s.endSec]),
      [
        ["Le", 0.1, 0.3],
        ["12", 0.3, 0.5],
        ["mars", 0.5, 0.7],
        ["2026,", 0.7, 1.3],
        ["l'ONU", 1.3, 1.9],
        ["annonce", 1.9, 2.1],
        ["une", 2.1, 2.3],
        ["hausse", 2.3, 2.5],
        ["de", 2.5, 2.7],
        ["50", 2.7, 2.9],
        ["%.", 2.9, 3.3],
      ],
    );
    // La porte de compatibilité du rendu accepte ces timings affichés…
    assert.equal(isTimedWordsCompatibleWithText(aligned, displayText), true);
    // …alors qu'elle rejette les timings parlés bruts (preuve Part B).
    assert.equal(
      isTimedWordsCompatibleWithText(rawBoundaries, displayText),
      false,
    );
  });
});
