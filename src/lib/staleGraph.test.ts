/**
 * AI News Studio — Tests du graphe de dépendances « entrées → segment rendu »
 * (`src/lib/staleGraph.ts`, Milestone 2 Part C, item 1c).
 *
 * Couvre : frais après enregistrement, péremption nommée par entrée
 * (script, sources, média, voix, preset), retour au frais après annulation,
 * segment jamais enregistré, horodatage de première détection et
 * vérification en lot. Aucun accès réseau, aucun rendu.
 *
 * Exécution : `npx tsx --test src/lib/staleGraph.test.ts`
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  checkSegmentsStale,
  checkSegmentStale,
  diffInputFingerprints,
  fingerprintSegmentInputs,
  getRecordedSegmentIds,
  recordSegmentInputs,
  resetStaleGraphForTesting,
  type SegmentInputs,
  type StaleInfo,
} from "./staleGraph";

const RENDERED_AT = 1_000_000;
const CHECK_AT = 2_000_000;

const BASE_INPUTS: SegmentInputs = {
  segmentId: "story-1:seg-0",
  script: "Bonjour, voici les titres du jour.",
  sources: [
    { name: "AFP", url: "https://example.invalid/depeche" },
    { name: "France Info", url: "https://example.invalid/article" },
  ],
  media: { id: "media-42", url: "https://example.invalid/image.jpg", license: "CC BY" },
  voice: "fr-FR-DeniseNeural",
  preset: "vox_classic",
};

function variant(patch: Partial<SegmentInputs>): SegmentInputs {
  return { ...BASE_INPUTS, ...patch };
}

describe("fingerprintSegmentInputs / diffInputFingerprints", () => {
  it("est déterministe et ignore l’ordre des clés des objets imbriqués", () => {
    assert.deepEqual(
      fingerprintSegmentInputs(BASE_INPUTS),
      fingerprintSegmentInputs(BASE_INPUTS)
    );
    const reordered = variant({
      media: { license: "CC BY", url: "https://example.invalid/image.jpg", id: "media-42" },
      sources: [
        { url: "https://example.invalid/depeche", name: "AFP" },
        { url: "https://example.invalid/article", name: "France Info" },
      ],
    });
    assert.deepEqual(
      fingerprintSegmentInputs(BASE_INPUTS),
      fingerprintSegmentInputs(reordered)
    );
  });

  it("diffInputFingerprints nomme les entrées modifiées dans l’ordre fixe", () => {
    const before = fingerprintSegmentInputs(BASE_INPUTS);
    const after = fingerprintSegmentInputs(
      variant({ preset: "vox_modern", script: "Texte modifié." })
    );
    assert.deepEqual(diffInputFingerprints(before, after), ["script", "preset"]);
    assert.deepEqual(diffInputFingerprints(before, before), []);
  });
});

describe("staleGraph — frais / périmé", () => {
  beforeEach(() => {
    resetStaleGraphForTesting();
  });
  afterEach(() => {
    resetStaleGraphForTesting();
  });

  it("jamais enregistré ⇒ pas périmé, renderedAt null", () => {
    const info = checkSegmentStale(BASE_INPUTS.segmentId, BASE_INPUTS, CHECK_AT);
    assert.deepEqual(info, {
      segmentId: BASE_INPUTS.segmentId,
      stale: false,
      staleInputs: [],
      renderedAt: null,
      inputsChangedAt: null,
    } satisfies StaleInfo);
  });

  it("enregistré puis inchangé ⇒ frais", () => {
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    const info = checkSegmentStale(BASE_INPUTS.segmentId, BASE_INPUTS, CHECK_AT);
    assert.deepEqual(info, {
      segmentId: BASE_INPUTS.segmentId,
      stale: false,
      staleInputs: [],
      renderedAt: RENDERED_AT,
      inputsChangedAt: null,
    } satisfies StaleInfo);
  });

  it("changement de script ⇒ périmé avec `script` nommé", () => {
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    const info = checkSegmentStale(
      BASE_INPUTS.segmentId,
      variant({ script: "Bonjour, voici les titres du soir." }),
      CHECK_AT
    );
    assert.equal(info.stale, true);
    assert.deepEqual(info.staleInputs, ["script"]);
    assert.equal(info.renderedAt, RENDERED_AT);
    assert.equal(info.inputsChangedAt, CHECK_AT);
  });

  it("changement de média ⇒ périmé avec `media` nommé", () => {
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    const info = checkSegmentStale(
      BASE_INPUTS.segmentId,
      variant({
        media: { id: "media-43", url: "https://example.invalid/image.jpg", license: "CC BY" },
      }),
      CHECK_AT
    );
    assert.equal(info.stale, true);
    assert.deepEqual(info.staleInputs, ["media"]);
  });

  it("chaque entrée (sources, voix, preset) est nommée séparément", () => {
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    const cases: Array<[Partial<SegmentInputs>, string]> = [
      [{ sources: [{ name: "AFP", url: "https://example.invalid/autre" }] }, "sources"],
      [{ voice: "fr-FR-HenriNeural" }, "voice"],
      [{ preset: "vox_modern" }, "preset"],
    ];
    for (const [patch, name] of cases) {
      const info = checkSegmentStale(BASE_INPUTS.segmentId, variant(patch), CHECK_AT);
      assert.equal(info.stale, true, `attendu périmé pour ${name}`);
      assert.deepEqual(info.staleInputs, [name], `attendu [${name}]`);
    }
  });

  it("plusieurs changements ⇒ toutes les entrées nommées", () => {
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    const info = checkSegmentStale(
      BASE_INPUTS.segmentId,
      variant({ script: "Autre texte.", voice: "fr-FR-HenriNeural", media: null }),
      CHECK_AT
    );
    assert.deepEqual(info.staleInputs, ["script", "media", "voice"]);
  });

  it("annulation de la modification ⇒ frais de nouveau", () => {
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    const stale = checkSegmentStale(
      BASE_INPUTS.segmentId,
      variant({ script: "Texte modifié." }),
      CHECK_AT
    );
    assert.equal(stale.stale, true);
    assert.equal(stale.inputsChangedAt, CHECK_AT);
    const fresh = checkSegmentStale(BASE_INPUTS.segmentId, BASE_INPUTS, CHECK_AT + 1_000);
    assert.equal(fresh.stale, false);
    assert.deepEqual(fresh.staleInputs, []);
    assert.equal(fresh.inputsChangedAt, null);
    assert.equal(fresh.renderedAt, RENDERED_AT);
  });

  it("inputsChangedAt est fixé à la première détection et reste stable", () => {
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    const first = checkSegmentStale(
      BASE_INPUTS.segmentId,
      variant({ preset: "vox_modern" }),
      CHECK_AT
    );
    const second = checkSegmentStale(
      BASE_INPUTS.segmentId,
      variant({ preset: "vox_modern" }),
      CHECK_AT + 60_000
    );
    assert.equal(first.inputsChangedAt, CHECK_AT);
    assert.equal(second.inputsChangedAt, CHECK_AT);
  });

  it("un nouvel enregistrement écrase l’ancien (nouveau rendu = frais)", () => {
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    const changed = variant({ script: "Texte modifié." });
    assert.equal(checkSegmentStale(BASE_INPUTS.segmentId, changed, CHECK_AT).stale, true);
    recordSegmentInputs(changed, CHECK_AT + 5_000);
    const info = checkSegmentStale(BASE_INPUTS.segmentId, changed, CHECK_AT + 6_000);
    assert.equal(info.stale, false);
    assert.equal(info.renderedAt, CHECK_AT + 5_000);
  });

  it("checkSegmentsStale vérifie un lot en une passe", () => {
    const second = variant({ segmentId: "story-1:seg-1", script: "Deuxième segment." });
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    recordSegmentInputs(second, RENDERED_AT);
    const infos = checkSegmentsStale(
      [variant({ script: "Modifié." }), second],
      CHECK_AT
    );
    assert.equal(infos.length, 2);
    assert.equal(infos[0]?.stale, true);
    assert.deepEqual(infos[0]?.staleInputs, ["script"]);
    assert.equal(infos[1]?.stale, false);
    assert.deepEqual(getRecordedSegmentIds().sort(), [
      "story-1:seg-0",
      "story-1:seg-1",
    ]);
  });

  it("les segments sont indépendants les uns des autres", () => {
    const second = variant({ segmentId: "story-2:seg-0", script: "Autre histoire." });
    recordSegmentInputs(BASE_INPUTS, RENDERED_AT);
    recordSegmentInputs(second, RENDERED_AT);
    const changed = checkSegmentStale(
      BASE_INPUTS.segmentId,
      variant({ script: "Modifié." }),
      CHECK_AT
    );
    const untouched = checkSegmentStale(second.segmentId, second, CHECK_AT);
    assert.equal(changed.stale, true);
    assert.equal(untouched.stale, false);
  });
});
