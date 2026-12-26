/**
 * voxTextures.seededGrain.test.ts — pilote grain déterministe (item 3b).
 *
 * Emplacement prévu dans le dépôt : `src/lib/voxTextures.seededGrain.test.ts`
 * (convention du dépôt : les tests vivent dans `src/lib/`, commande
 * `npx tsx --test src/lib/*.test.ts`). Aucun DOM : le contexte canvas est
 * un faux minimal qui enregistre les appels.
 *
 * Ce que prouvent les tests :
 *  - même graine + mêmes dimensions = mêmes points de grain, deux appels
 *    distincts et deux contextes distincts ;
 *  - une graine différente donne une séquence différente ;
 *  - sans graine, drawVoxPaperBackground ne dessine aucun grain et son
 *    journal d'appels est identique à avant (comportement par défaut
 *    inchangé) ; avec graine, le grain est ajouté APRÈS le fond.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  drawSeededFilmGrain,
  drawVoxPaperBackground,
} from "../scenes/vox/voxTextures";

interface FillRectCall {
  op: "fillRect";
  fillStyle: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

type Call =
  | { op: string }
  | FillRectCall;

/** Faux contexte 2D minimal : enregistre chaque appel. */
class MockCtx {
  fillStyle: string | object = "";
  strokeStyle = "";
  lineWidth = 1;
  calls: Call[] = [];

  save(): void {
    this.calls.push({ op: "save" });
  }

  restore(): void {
    this.calls.push({ op: "restore" });
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.calls.push({
      op: "fillRect",
      fillStyle: String(this.fillStyle),
      x,
      y,
      w,
      h,
    });
  }

  beginPath(): void {
    this.calls.push({ op: "beginPath" });
  }

  moveTo(): void {
    this.calls.push({ op: "moveTo" });
  }

  lineTo(): void {
    this.calls.push({ op: "lineTo" });
  }

  stroke(): void {
    this.calls.push({ op: "stroke" });
  }

  arc(): void {
    this.calls.push({ op: "arc" });
  }

  fill(): void {
    this.calls.push({ op: "fill" });
  }

  drawImage(): void {
    this.calls.push({ op: "drawImage" });
  }

  createLinearGradient(): { addColorStop: () => void } {
    return { addColorStop: () => {} };
  }

  createRadialGradient(): { addColorStop: () => void } {
    return { addColorStop: () => {} };
  }
}

function asCtx(mock: MockCtx): CanvasRenderingContext2D {
  return mock as unknown as CanvasRenderingContext2D;
}

/** Points de grain : fillStyle `rgba(0, 0, 0, 0.0xx)` — aucun fond n'utilise ce motif. */
function grainCalls(mock: MockCtx): FillRectCall[] {
  return mock.calls.filter(
    (c): c is FillRectCall =>
      c.op === "fillRect" &&
      typeof (c as FillRectCall).fillStyle === "string" &&
      (c as FillRectCall).fillStyle.startsWith("rgba(0, 0, 0, 0.0"),
  );
}

describe("drawSeededFilmGrain — déterminisme", () => {
  it("même graine + mêmes dimensions = mêmes points, sur deux contextes", () => {
    const a = new MockCtx();
    const b = new MockCtx();
    drawSeededFilmGrain(asCtx(a), 1080, 1920, "seg-42");
    drawSeededFilmGrain(asCtx(b), 1080, 1920, "seg-42");
    const ga = grainCalls(a);
    const gb = grainCalls(b);
    // 1080 x 1920 / 12000 = 172,8 → 173 points.
    assert.equal(ga.length, 173);
    assert.deepEqual(ga, gb);
  });

  it("une graine différente donne une séquence différente", () => {
    const a = new MockCtx();
    const b = new MockCtx();
    drawSeededFilmGrain(asCtx(a), 1080, 1920, "seg-42");
    drawSeededFilmGrain(asCtx(b), 1080, 1920, "seg-43");
    assert.notDeepEqual(grainCalls(a), grainCalls(b));
  });

  it("petit canvas : le plancher de 24 points s'applique", () => {
    const mock = new MockCtx();
    drawSeededFilmGrain(asCtx(mock), 100, 100, "seg-42");
    assert.equal(grainCalls(mock).length, 24);
  });

  it("les points restent dans le canvas, alpha entre 0,02 et 0,07, taille 1 ou 2", () => {
    const mock = new MockCtx();
    drawSeededFilmGrain(asCtx(mock), 1080, 1920, "seg-42");
    for (const call of grainCalls(mock)) {
      assert.ok(call.x >= 0 && call.x < 1080);
      assert.ok(call.y >= 0 && call.y < 1920);
      const alpha = Number(call.fillStyle.slice("rgba(0, 0, 0, ".length, -1));
      // Borne haute incluse : nextRange(0,02 ; 0,07) renvoie < 0,07, mais
      // toFixed(3) arrondit 0,0699… à « 0.070 » dans la chaîne.
      assert.ok(alpha >= 0.02 && alpha <= 0.07, `alpha ${alpha}`);
      assert.ok(call.w === 1 || call.w === 2);
    }
  });
});

describe("drawVoxPaperBackground — grain en option, fond inchangé", () => {
  it("sans graine : aucun point de grain n'est dessiné", () => {
    const mock = new MockCtx();
    drawVoxPaperBackground(asCtx(mock), 1080, 1920, "vox_classic");
    assert.equal(grainCalls(mock).length, 0);
  });

  it("avec graine : le grain est ajouté après le fond, fond identique", () => {
    const plain = new MockCtx();
    const seeded = new MockCtx();
    const direct = new MockCtx();
    drawVoxPaperBackground(asCtx(plain), 1080, 1920, "vox_classic");
    drawVoxPaperBackground(asCtx(seeded), 1080, 1920, "vox_classic", {
      grainSeed: "seg-42",
    });
    drawSeededFilmGrain(asCtx(direct), 1080, 1920, "seg-42");
    // Le journal avec graine = journal sans graine + points de grain.
    assert.deepEqual(seeded.calls.slice(0, plain.calls.length), plain.calls);
    assert.deepEqual(grainCalls(seeded), grainCalls(direct));
    assert.equal(grainCalls(seeded).length, 173);
  });

  it("avec graine : le même résultat sur le preset moderne", () => {
    const a = new MockCtx();
    const b = new MockCtx();
    drawVoxPaperBackground(asCtx(a), 540, 960, "vox_modern", {
      grainSeed: "seg-7",
    });
    drawVoxPaperBackground(asCtx(b), 540, 960, "vox_modern", {
      grainSeed: "seg-7",
    });
    assert.deepEqual(grainCalls(a), grainCalls(b));
    assert.ok(grainCalls(a).length > 0);
  });
});
