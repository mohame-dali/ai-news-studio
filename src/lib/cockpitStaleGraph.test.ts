/**
 * Tests d'intégration cockpit ↔ graphe de péremption
 * (Milestone 2 Part C, piste t10).
 *
 * Couvre l'unification des deux contrats `StaleInfo` :
 * - l'adaptateur `staleInfoFromGraph` (noms d'entrées, ms → ISO),
 * - le constructeur `buildSegmentInputs` (miroir de
 *   `collectBatchSegmentInputs`, `src/services/videoExportRecorder.ts`),
 * - la précédence graphe-sur-local (`preferGraphStaleInfo`) avec le
 *   vrai graphe (`src/lib/staleGraph.ts`).
 *
 * Exécution : `npx tsx --test src/lib/cockpitStaleGraph.test.ts`
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  STALE_INPUT_LABELS,
  buildSegmentInputs,
  deriveLocalStaleInfo,
  preferGraphStaleInfo,
  staleInfoFromGraph,
  type StaleInfo,
} from "./cockpitStale";
import {
  checkSegmentStale,
  recordSegmentInputs,
  resetStaleGraphForTesting,
  type SegmentInputs,
  type StaleInfo as GraphStaleInfo,
} from "./staleGraph";

const RENDERED_AT_MS = 1700000000000; // 2023-11-14T22:13:20.000Z
const CHANGED_AT_MS = 1700000001000; // 2023-11-14T22:13:21.000Z

function graphInfo(overrides: Partial<GraphStaleInfo> = {}): GraphStaleInfo {
  return {
    segmentId: "seg-1",
    stale: false,
    staleInputs: [],
    renderedAt: null,
    inputsChangedAt: null,
    ...overrides,
  };
}

describe("staleInfoFromGraph — traduction du vocabulaire du graphe", () => {
  it("traduit les cinq noms d'entrées, dans l'ordre du graphe", () => {
    const adapted = staleInfoFromGraph(
      graphInfo({
        stale: true,
        staleInputs: ["script", "sources", "media", "voice", "preset"],
        renderedAt: RENDERED_AT_MS,
        inputsChangedAt: CHANGED_AT_MS,
      })
    );
    assert.deepEqual(adapted.staleInputs, [
      "text",
      "sources",
      "media",
      "voice",
      "preset",
    ]);
    // Chaque nature traduite a un libellé français (badge).
    for (const kind of adapted.staleInputs) {
      assert.equal(typeof STALE_INPUT_LABELS[kind], "string");
      assert.ok(STALE_INPUT_LABELS[kind].length > 0);
    }
    assert.equal(STALE_INPUT_LABELS.sources, "Sources");
    assert.equal(STALE_INPUT_LABELS.preset, "Format");
  });

  it("convertit les horodatages ms en dates ISO", () => {
    const adapted = staleInfoFromGraph(
      graphInfo({ renderedAt: RENDERED_AT_MS, inputsChangedAt: CHANGED_AT_MS })
    );
    assert.equal(adapted.renderedAt, "2023-11-14T22:13:20.000Z");
    assert.equal(adapted.inputsChangedAt, "2023-11-14T22:13:21.000Z");
  });

  it("conserve les horodatages null", () => {
    const adapted = staleInfoFromGraph(graphInfo());
    assert.equal(adapted.renderedAt, null);
    assert.equal(adapted.inputsChangedAt, null);
    assert.equal(adapted.stale, false);
    assert.deepEqual(adapted.staleInputs, []);
  });

  it("conserve l'identifiant et le drapeau périmé", () => {
    const adapted = staleInfoFromGraph(
      graphInfo({ segmentId: "seg-42", stale: true, staleInputs: ["media"] })
    );
    assert.equal(adapted.segmentId, "seg-42");
    assert.equal(adapted.stale, true);
    assert.deepEqual(adapted.staleInputs, ["media"]);
  });
});

describe("buildSegmentInputs — miroir de l'enregistreur d'export", () => {
  it("joint le texte et les displayText avec \\n, comme l'enregistreur", () => {
    const inputs = buildSegmentInputs({
      segment: {
        id: "seg-1",
        text: "Bonjour.",
        texts: [{ text: "Bonjour.", displayText: "Bonjour !" }],
      },
    });
    assert.equal(inputs.script, "Bonjour.\nBonjour !");
  });

  it("préfère le segment traité pour le script (texts réécrits)", () => {
    const inputs = buildSegmentInputs({
      segment: {
        id: "seg-1",
        text: "Bonjour.",
        texts: [{ text: "ancien", displayText: "Ancien affichage." }],
        mainMedia: { url: "https://exemple.fr/a.jpg" },
      },
      processedSegment: {
        id: "seg-1",
        text: "Bonjour.",
        texts: [{ text: "Bonjour.", displayText: "Bonjour." }],
      },
    });
    assert.equal(inputs.script, "Bonjour.\nBonjour.");
    // Le média vient du segment brut : le traitement ne le réécrit pas
    // (`mainMedia` vaut `mainMedia ?? images[0]`), donc même un traité
    // partiel ne fausse pas l'empreinte du média.
    assert.deepEqual(inputs.media, { url: "https://exemple.fr/a.jpg" });
  });

  it("reprend sources, média, voix et preset comme l'enregistreur", () => {
    const inputs = buildSegmentInputs({
      segment: {
        id: "seg-1",
        text: "Texte.",
        mainMedia: { url: "https://exemple.fr/a.jpg" },
        images: [{ url: "https://exemple.fr/b.jpg" }],
      },
      meta: {
        sources: [{ name: "AFP", url: "https://afp.example" }],
        voice: "fr-FR-DeniseNeural",
        editorialFormat: "ACTU_65S",
      },
      defaultVoice: "fr-FR-RemyMultilingualNeural",
      stylePreset: "vox_classic",
    });
    assert.deepEqual(inputs.sources, [
      { name: "AFP", url: "https://afp.example" },
    ]);
    assert.deepEqual(inputs.media, { url: "https://exemple.fr/a.jpg" });
    // La voix par défaut prime sur la voix du manuscrit (comme l'enregistreur).
    assert.equal(inputs.voice, "fr-FR-RemyMultilingualNeural");
    // Le preset du lecteur prime sur le format éditorial (comme l'enregistreur).
    assert.equal(inputs.preset, "vox_classic");
  });

  it("retombe sur le média images[0], puis null, et sur les replis voix/preset", () => {
    const inputs = buildSegmentInputs({
      segment: {
        id: "seg-1",
        text: "Texte.",
        images: [{ url: "https://exemple.fr/b.jpg" }],
      },
      meta: { voice: "fr-FR-DeniseNeural", editorialFormat: "ACTU_65S" },
    });
    assert.deepEqual(inputs.media, { url: "https://exemple.fr/b.jpg" });
    assert.equal(inputs.voice, "fr-FR-DeniseNeural");
    assert.equal(inputs.preset, "ACTU_65S");

    const empty = buildSegmentInputs({ segment: { id: "seg-2", text: "" } });
    assert.equal(empty.media, null);
    assert.deepEqual(empty.sources, []);
    assert.equal(empty.voice, "");
    assert.equal(empty.preset, "");
  });
});

describe("preferGraphStaleInfo — précédence graphe sur local", () => {
  it("préfère le graphe quand il a enregistré un rendu", () => {
    const local: StaleInfo = {
      segmentId: "seg-1",
      stale: true,
      staleInputs: ["text"],
      renderedAt: null,
      inputsChangedAt: null,
    };
    const preferred = preferGraphStaleInfo(
      local,
      graphInfo({ stale: false, renderedAt: RENDERED_AT_MS })
    );
    assert.equal(preferred.stale, false);
    assert.deepEqual(preferred.staleInputs, []);
    assert.equal(preferred.renderedAt, "2023-11-14T22:13:20.000Z");
  });

  it("retombe sur la dérivation locale sans enregistrement (jamais rendu)", () => {
    const local: StaleInfo = {
      segmentId: "seg-1",
      stale: true,
      staleInputs: ["text"],
      renderedAt: null,
      inputsChangedAt: null,
    };
    assert.deepEqual(preferGraphStaleInfo(local, graphInfo()), local);
    assert.deepEqual(preferGraphStaleInfo(local, null), local);
    assert.deepEqual(preferGraphStaleInfo(local, undefined), local);
  });
});

describe("intégration — vrai graphe, précédence de bout en bout", () => {
  beforeEach(() => {
    resetStaleGraphForTesting();
  });

  const recorded: SegmentInputs = {
    segmentId: "seg-1",
    script: "Bonjour.\nBonjour.",
    sources: [{ name: "AFP" }],
    media: { url: "https://exemple.fr/a.jpg" },
    voice: "fr-FR-RemyMultilingualNeural",
    preset: "ACTU_65S",
  };

  it("le graphe frais corrige une dérivation locale périmée (rendu connu)", () => {
    recordSegmentInputs(recorded, RENDERED_AT_MS);
    // Segment avec texte mais sans audio : la dérivation locale dit « périmé ».
    const local = deriveLocalStaleInfo({ id: "seg-1", text: "Bonjour." });
    assert.equal(local.stale, true);
    // Mêmes entrées qu'au rendu : le graphe dit « frais » et prime.
    const preferred = preferGraphStaleInfo(
      local,
      checkSegmentStale("seg-1", recorded, RENDERED_AT_MS)
    );
    assert.equal(preferred.stale, false);
    assert.equal(preferred.renderedAt, "2023-11-14T22:13:20.000Z");
  });

  it("le graphe périmé prime sur une dérivation locale fraîche", () => {
    recordSegmentInputs(recorded, RENDERED_AT_MS);
    // Segment avec audio : la dérivation locale dit « frais ».
    const local = deriveLocalStaleInfo({
      id: "seg-1",
      text: "Bonsoir.",
      audioDuration: 5,
    });
    assert.equal(local.stale, false);
    // Texte modifié depuis le rendu : le graphe dit « périmé » et prime.
    const changed: SegmentInputs = {
      ...recorded,
      script: "Bonsoir.\nBonsoir.",
    };
    const preferred = preferGraphStaleInfo(
      local,
      checkSegmentStale("seg-1", changed, CHANGED_AT_MS)
    );
    assert.equal(preferred.stale, true);
    assert.deepEqual(preferred.staleInputs, ["text"]);
    assert.equal(preferred.inputsChangedAt, "2023-11-14T22:13:21.000Z");
  });

  it("sans enregistrement, la dérivation locale est utilisée", () => {
    const local = deriveLocalStaleInfo({ id: "seg-9", text: "Bonjour." });
    const preferred = preferGraphStaleInfo(
      local,
      checkSegmentStale("seg-9", recorded, RENDERED_AT_MS)
    );
    assert.deepEqual(preferred, local);
    assert.equal(preferred.stale, true);
    assert.deepEqual(preferred.staleInputs, ["text"]);
  });

  it("aller-retour constructeur → enregistrement → vérification", () => {
    const context = {
      segment: {
        id: "seg-1",
        text: "Bonjour.",
        texts: [{ text: "Bonjour.", displayText: "Bonjour." }],
        mainMedia: { url: "https://exemple.fr/a.jpg" },
      },
      meta: {
        sources: [{ name: "AFP" }],
        voice: "fr-FR-DeniseNeural",
        editorialFormat: "ACTU_65S",
      },
      defaultVoice: "fr-FR-RemyMultilingualNeural",
    };
    recordSegmentInputs(buildSegmentInputs(context), RENDERED_AT_MS);
    // État éditeur inchangé : frais.
    const fresh = preferGraphStaleInfo(
      deriveLocalStaleInfo({ id: "seg-1", text: "Bonjour." }),
      checkSegmentStale("seg-1", buildSegmentInputs(context), RENDERED_AT_MS)
    );
    assert.equal(fresh.stale, false);
    // Texte édité : périmé sur le texte.
    const edited = {
      ...context,
      segment: { ...context.segment, text: "Bonsoir." },
      processedSegment: {
        id: "seg-1",
        text: "Bonsoir.",
        texts: [{ text: "Bonsoir.", displayText: "Bonsoir." }],
      },
    };
    const stale = preferGraphStaleInfo(
      deriveLocalStaleInfo({ id: "seg-1", text: "Bonsoir." }),
      checkSegmentStale("seg-1", buildSegmentInputs(edited), CHANGED_AT_MS)
    );
    assert.equal(stale.stale, true);
    assert.deepEqual(stale.staleInputs, ["text"]);
  });
});
