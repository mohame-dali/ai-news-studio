/**
 * AI News Studio — Tests de la feuille cockpit
 * (`src/lib/cockpitStale.ts`, Milestone 2 Part C, item 1a).
 *
 * Couvre : contrat `StaleInfo` et dérivation locale de secours, statuts de
 * la pellicule, éléments de la pellicule (durées, accroche, repères mots),
 * géométrie du cadre de recadrage et formatage français des durées.
 *
 * Exécution : `npx tsx --test src/lib/cockpitStale.test.ts`
 * (aussi couvert par `npm test`).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildFilmstripItems,
  computeCrossCropRectPct,
  deriveLocalStaleInfo,
  formatDurationFr,
  statusForSegment,
  wordPinsForSegment,
  type CockpitSegmentInput,
  type StaleInfo,
} from "./cockpitStale";

const freshSegment: CockpitSegmentInput = {
  id: "seg-1",
  text: "Le sommet sur le climat s'ouvre aujourd'hui.",
  audioDuration: 4.2,
};

const editedSegment: CockpitSegmentInput = {
  id: "seg-2",
  text: "Le sommet sur le climat s'ouvre aujourd'hui.",
};

const emptySegment: CockpitSegmentInput = {
  id: "seg-3",
  text: "",
};

describe("deriveLocalStaleInfo — dérivation locale de secours", () => {
  it("segment avec audio : frais, aucune entrée obsolète", () => {
    const info = deriveLocalStaleInfo(freshSegment);
    assert.equal(info.segmentId, "seg-1");
    assert.equal(info.stale, false);
    assert.deepEqual(info.staleInputs, []);
    assert.equal(info.renderedAt, null);
    assert.equal(info.inputsChangedAt, null);
  });

  it("texte non vide sans aucune donnée audio : obsolète, entrée texte", () => {
    const info = deriveLocalStaleInfo(editedSegment);
    assert.equal(info.stale, true);
    assert.deepEqual(info.staleInputs, ["text"]);
  });

  it("texte vide : pas obsolète (en attente, pas à actualiser)", () => {
    assert.equal(deriveLocalStaleInfo(emptySegment).stale, false);
  });

  it("wordTimings présents : frais", () => {
    assert.equal(
      deriveLocalStaleInfo({
        id: "seg-4",
        text: "Bonjour.",
        wordTimings: [{ word: "Bonjour.", startSec: 0, endSec: 0.6 }],
      }).stale,
      false
    );
  });

  it("audioAlignment présent : frais", () => {
    assert.equal(
      deriveLocalStaleInfo({
        id: "seg-5",
        text: "Bonjour.",
        audioAlignment: {
          audioDuration: 0.6,
          words: [{ word: "Bonjour.", start: 0, end: 0.6 }],
        },
      }).stale,
      false
    );
  });

  it("segment sans id : identifiant de repli, pas obsolète sans texte", () => {
    const info = deriveLocalStaleInfo({});
    assert.equal(info.segmentId, "inconnu");
    assert.equal(info.stale, false);
  });

  it("texte dans texts[0] sans audio : obsolète", () => {
    assert.equal(
      deriveLocalStaleInfo({ id: "seg-6", texts: [{ text: "Bonjour." }] }).stale,
      true
    );
  });
});

describe("statusForSegment — statuts de la pellicule", () => {
  it("obsolète prime sur rendu", () => {
    const stale: StaleInfo = {
      segmentId: "seg-2",
      stale: true,
      staleInputs: ["text"],
      renderedAt: "2026-12-26T10:00:00.000Z",
      inputsChangedAt: "2026-12-26T11:00:00.000Z",
    };
    assert.equal(statusForSegment(freshSegment, stale), "stale");
  });

  it("audio présent sans obsolescence : rendu", () => {
    assert.equal(statusForSegment(freshSegment, null), "rendered");
  });

  it("ni texte ni audio : en attente", () => {
    assert.equal(statusForSegment(emptySegment, null), "pending");
  });
});

describe("buildFilmstripItems — éléments de la pellicule", () => {
  const tabs = [
    {
      manuscript: {
        segments: [
          {
            id: "seg-1",
            text: "Accroche du sujet.",
            audioDuration: 3,
            hookVariants: ["Variante A", "Variante B"],
          },
          {
            id: "seg-2",
            text: "Deuxième séquence du sujet.",
            narrativeRole: "HOOK",
            wordTimings: [
              { word: "Deuxième", startSec: 0, endSec: 0.5 },
              { word: "séquence", startSec: 0.5, endSec: 1.1 },
            ],
          },
        ],
      },
    },
  ];
  const processed = [
    {
      segments: [
        { id: "seg-1", text: "Accroche du sujet.", audioDuration: 3 },
        { id: "seg-2", text: "Deuxième séquence du sujet.", start: 3, end: 13 },
      ],
    },
  ];

  it("durée : audioDuration du traité prime, sinon end - start", () => {
    const items = buildFilmstripItems(tabs, processed);
    assert.equal(items.length, 2);
    assert.equal(items[0].durationSec, 3);
    assert.equal(items[1].durationSec, 10);
  });

  it("accroche : première séquence, et rôle narratif HOOK", () => {
    const items = buildFilmstripItems(tabs, processed);
    assert.equal(items[0].isHook, true);
    assert.equal(items[1].isHook, true);
  });

  it("titres : début du texte, repli Séquence N", () => {
    const items = buildFilmstripItems(tabs, processed);
    assert.equal(items[0].title, "Accroche du sujet.");
    assert.equal(items[1].title, "Deuxième séquence du sujet.");
  });

  it("repères mots : pourcentages exacts de la durée", () => {
    const items = buildFilmstripItems(tabs, processed);
    assert.deepEqual(items[1].wordPins, [
      { word: "Deuxième", startPct: 0, endPct: 5 },
      { word: "séquence", startPct: 5, endPct: 11 },
    ]);
  });

  it("sans durée ni minutage : aucun repère inventé", () => {
    const items = buildFilmstripItems(
      [{ manuscript: { segments: [{ id: "x", text: "Texte." }] } }],
      []
    );
    assert.deepEqual(items[0].wordPins, []);
    assert.equal(items[0].durationSec, null);
    assert.equal(items[0].status, "stale");
  });

  it("staleById fourni prime sur la dérivation locale", () => {
    const graphInfo: StaleInfo = {
      segmentId: "seg-1",
      stale: true,
      staleInputs: ["media"],
      renderedAt: "2026-12-26T10:00:00.000Z",
      inputsChangedAt: "2026-12-26T11:00:00.000Z",
    };
    const items = buildFilmstripItems(tabs, processed, { "seg-1": graphInfo });
    assert.equal(items[0].status, "stale");
    assert.deepEqual(items[0].staleInfo, graphInfo);
  });
});

describe("wordPinsForSegment — repères mots", () => {
  it("audioAlignment.words sert de repli à wordTimings", () => {
    const pins = wordPinsForSegment(
      {
        id: "s",
        text: "Bonjour le monde.",
        audioAlignment: {
          audioDuration: 4,
          words: [
            { word: "Bonjour", start: 0, end: 1 },
            { word: "le", start: 1, end: 1.5 },
            { word: "monde.", start: 1.5, end: 3 },
          ],
        },
      },
      4
    );
    assert.deepEqual(pins, [
      { word: "Bonjour", startPct: 0, endPct: 25 },
      { word: "le", startPct: 25, endPct: 37.5 },
      { word: "monde.", startPct: 37.5, endPct: 75 },
    ]);
  });

  it("sans durée : aucun repère", () => {
    assert.deepEqual(
      wordPinsForSegment(
        {
          id: "s",
          wordTimings: [{ word: "Bonjour.", startSec: 0, endSec: 0.6 }],
        },
        null
      ),
      []
    );
  });

  it("plafonné à 60 repères par segment", () => {
    const spans = Array.from({ length: 80 }, (_, i) => ({
      word: `mot${i}`,
      startSec: i * 0.1,
      endSec: i * 0.1 + 0.08,
    }));
    assert.equal(
      wordPinsForSegment({ id: "s", wordTimings: spans }, 10).length,
      60
    );
  });
});

describe("computeCrossCropRectPct — cadre de recadrage", () => {
  it("canevas vertical 1080×1920 : cadre 16:9 centré", () => {
    assert.deepEqual(computeCrossCropRectPct(1080, 1920, "Vertical"), {
      left: 0,
      top: 34.18,
      width: 100,
      height: 31.64,
    });
  });

  it("canevas horizontal 1920×1080 : cadre 9:16 centré", () => {
    assert.deepEqual(computeCrossCropRectPct(1920, 1080, "Horizontal"), {
      left: 34.18,
      top: 0,
      width: 31.64,
      height: 100,
    });
  });
});

describe("formatDurationFr — durées en français", () => {
  it("12,5 s avec une virgule décimale", () => {
    assert.equal(formatDurationFr(12.5), "12,5 s");
  });

  it("entier sans décimale superflue", () => {
    assert.equal(formatDurationFr(10), "10 s");
  });

  it("durée inconnue : tiret", () => {
    assert.equal(formatDurationFr(null), "–");
    assert.equal(formatDurationFr(undefined), "–");
  });
});
