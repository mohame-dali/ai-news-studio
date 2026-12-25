/**
 * AI News Studio — Tests du graphique animé vérifié Vox (P4).
 *
 * La garde P0-A doit refuser toute donnée sans source ou sans date, et
 * l'adaptateur ne doit alimenter le compteur qu'à partir des champs
 * vérifiés qui atteignent le rendu (scène `big-number`, `keyStatCard`).
 * Les barres et la frise n'ont aujourd'hui AUCUNE source vérifiée
 * multi-points côté rendu : l'adaptateur renvoie `null` pour elles et le
 * rendu retombe sur `keyStatCard` — ces tests verrouillent ce refus.
 *
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  VOX_CHART_COUNTER_SECONDS,
  chartBuildProgress,
  counterValueAt,
  drawVoxChart,
  easeOutCubic,
  formatFrenchNumber,
  parseFrenchChartNumber,
  resolveChartBuildSeconds,
  resolveChartDataForSegment,
  resolveVerifiedChartData,
  revealedTimelinePointCount,
  type VerifiedChartData,
} from "../scenes/vox/voxChart";

const COUNTER_VALIDE: VerifiedChartData = {
  kind: "counter",
  title: "Hausse des prix",
  source: "INSEE",
  dateLabel: "janvier 2026",
  counter: { value: 12.5, unit: "%", label: "Hausse des prix" },
};

const BARRES_VALIDES: VerifiedChartData = {
  kind: "bars",
  title: "Répartition",
  source: "INSEE",
  dateLabel: "2025",
  bars: [
    { label: "Nord", value: 42 },
    { label: "Sud", value: 27 },
    { label: "Est", value: 31 },
  ],
};

const FRISE_VALIDE: VerifiedChartData = {
  kind: "timeline",
  title: "Chronologie",
  source: "AFP",
  dateLabel: "2026",
  points: [
    { dateLabel: "2023", label: "Première annonce" },
    { dateLabel: "2024", label: "Vote de la loi" },
    { dateLabel: "2025", label: "Entrée en vigueur" },
    { dateLabel: "2026", label: "Premier bilan" },
  ],
};

describe("garde P0-A : resolveVerifiedChartData refuse les données non sourcées", () => {
  it("refuse un compteur sans source", () => {
    assert.equal(
      resolveVerifiedChartData({ ...COUNTER_VALIDE, source: "  " }),
      null
    );
  });

  it("refuse un compteur sans date", () => {
    assert.equal(
      resolveVerifiedChartData({ ...COUNTER_VALIDE, dateLabel: "" }),
      null
    );
  });

  it("refuse un compteur sans titre", () => {
    assert.equal(
      resolveVerifiedChartData({ ...COUNTER_VALIDE, title: "" }),
      null
    );
  });

  it("refuse les valeurs non finies (NaN / Infini)", () => {
    assert.equal(
      resolveVerifiedChartData({
        ...COUNTER_VALIDE,
        counter: { value: Number.NaN, label: "X" },
      }),
      null
    );
    assert.equal(
      resolveVerifiedChartData({
        ...COUNTER_VALIDE,
        counter: { value: Number.POSITIVE_INFINITY, label: "X" },
      }),
      null
    );
    assert.equal(
      resolveVerifiedChartData({
        ...BARRES_VALIDES,
        bars: [
          { label: "A", value: 10 },
          { label: "B", value: Number.NaN },
        ],
      }),
      null
    );
  });

  it("refuse les barres hors de [2, 6] et les barres toutes à zéro", () => {
    assert.equal(
      resolveVerifiedChartData({
        ...BARRES_VALIDES,
        bars: [{ label: "Seule", value: 10 }],
      }),
      null
    );
    assert.equal(
      resolveVerifiedChartData({
        ...BARRES_VALIDES,
        bars: Array.from({ length: 7 }, (_, i) => ({
          label: `B${i}`,
          value: i + 1,
        })),
      }),
      null
    );
    assert.equal(
      resolveVerifiedChartData({
        ...BARRES_VALIDES,
        bars: [
          { label: "A", value: 0 },
          { label: "B", value: 0 },
        ],
      }),
      null
    );
  });

  it("refuse une frise hors de [3, 5] points et un point sans date", () => {
    assert.equal(
      resolveVerifiedChartData({
        ...FRISE_VALIDE,
        points: FRISE_VALIDE.points!.slice(0, 2),
      }),
      null
    );
    assert.equal(
      resolveVerifiedChartData({
        ...FRISE_VALIDE,
        points: [
          ...FRISE_VALIDE.points!,
          { dateLabel: "2027", label: "Trop" },
          { dateLabel: "2028", label: "Trop" },
        ],
      }),
      null
    );
    assert.equal(
      resolveVerifiedChartData({
        ...FRISE_VALIDE,
        points: [
          { dateLabel: "2023", label: "OK" },
          { dateLabel: "", label: "Sans date" },
          { dateLabel: "2025", label: "OK" },
        ],
      }),
      null
    );
  });

  it("refuse toute incohérence entre kind et données fournies", () => {
    assert.equal(
      resolveVerifiedChartData({ ...COUNTER_VALIDE, kind: "bars" }),
      null
    );
    assert.equal(
      resolveVerifiedChartData({ ...BARRES_VALIDES, kind: "counter" }),
      null
    );
    assert.equal(resolveVerifiedChartData({ ...COUNTER_VALIDE, kind: "camembert" }), null);
    assert.equal(resolveVerifiedChartData(null), null);
    assert.equal(resolveVerifiedChartData("42 %"), null);
  });

  it("accepte les trois modèles valides et renvoie une copie normalisée", () => {
    for (const data of [COUNTER_VALIDE, BARRES_VALIDES, FRISE_VALIDE]) {
      const resolved = resolveVerifiedChartData({
        ...data,
        title: `  ${data.title}  `,
      });
      assert.notEqual(resolved, null);
      assert.equal(resolved!.title, data.title);
      assert.notEqual(resolved, data);
    }
  });
});

describe("parseFrenchChartNumber : analyse stricte d'une valeur de carte", () => {
  it("accepte un entier, une décimale à virgule et un nombre groupé", () => {
    assert.deepEqual(parseFrenchChartNumber("42"), { value: 42, unit: "" });
    assert.deepEqual(parseFrenchChartNumber("12,5 %"), { value: 12.5, unit: "%" });
    assert.deepEqual(parseFrenchChartNumber("1 234"), { value: 1234, unit: "" });
    assert.deepEqual(parseFrenchChartNumber("1,2 Md€"), { value: 1.2, unit: "Md€" });
  });

  it("refuse fourchettes, approximations, nombres multiples et fractions", () => {
    assert.equal(parseFrenchChartNumber("12-15"), null);
    assert.equal(parseFrenchChartNumber("environ 12"), null);
    assert.equal(parseFrenchChartNumber("12 et 15"), null);
    assert.equal(parseFrenchChartNumber("12/100"), null);
    assert.equal(parseFrenchChartNumber(""), null);
    assert.equal(parseFrenchChartNumber("abc"), null);
    assert.equal(parseFrenchChartNumber("≈12"), null);
  });
});

describe("rythme Vox : construction 1-2 s, compteur 1,5 s, pas de 12 i/s", () => {
  it("easeOutCubic vaut 1 - (1 - p)^3", () => {
    assert.equal(easeOutCubic(0), 0);
    assert.equal(easeOutCubic(1), 1);
    assert.equal(easeOutCubic(0.5), 0.875);
  });

  it("borne la construction entre 1 et 2 s", () => {
    assert.equal(resolveChartBuildSeconds(10), 2);
    assert.equal(resolveChartBuildSeconds(3), 1.2);
    assert.equal(resolveChartBuildSeconds(1), 1);
  });

  it("quantifie la progression à 12 i/s en vox_classic seulement", () => {
    // t = 0,05 s -> 0 image à 12 i/s ; t = 0,1 s -> 1 image (1/12 s).
    assert.equal(chartBuildProgress(0.05, 10, "vox_classic"), 0);
    assert.equal(chartBuildProgress(0.1, 10, "vox_classic"), 1 / 24);
    assert.equal(chartBuildProgress(0.05, 10, "vox_modern"), 0.025);
    assert.equal(chartBuildProgress(2, 10, "vox_classic"), 1);
  });

  it("anime le compteur en 1,5 s puis le fige sur la valeur finale", () => {
    assert.equal(VOX_CHART_COUNTER_SECONDS, 1.5);
    assert.equal(counterValueAt(100, 0, "vox_modern"), 0);
    assert.equal(counterValueAt(100, 0.75, "vox_modern"), 87.5);
    assert.equal(counterValueAt(100, 1.5, "vox_modern"), 100);
    assert.equal(counterValueAt(100, 9, "vox_modern"), 100);
  });

  it("révèle un point de frise par battement", () => {
    assert.equal(revealedTimelinePointCount(0, 4), 0);
    assert.equal(revealedTimelinePointCount(1, 4), 4);
    assert.equal(revealedTimelinePointCount(0.5, 4), 3);
    assert.equal(revealedTimelinePointCount(0.24, 4), 1);
  });

  it("formate les nombres en français", () => {
    assert.equal(formatFrenchNumber(1234567).replace(/[\s  ]/g, ""), "1234567");
    assert.equal(formatFrenchNumber(12.5), "12,5");
  });
});

describe("adaptateur : seules les sources vérifiées alimentent le compteur", () => {
  it("alimente le compteur depuis une scène big-number sourcée et datée", () => {
    const resolved = resolveChartDataForSegment({
      resolvedScene: {
        type: "big-number",
        value: 42,
        unit: "%",
        contextText: "Hausse des prix",
        asOfDate: "janvier 2026",
        sourceLabel: "INSEE",
      },
      sourceDate: "2026",
    });
    assert.notEqual(resolved, null);
    assert.equal(resolved!.kind, "counter");
    assert.equal(resolved!.counter!.value, 42);
    assert.equal(resolved!.source, "INSEE");
    assert.equal(resolved!.dateLabel, "janvier 2026");
  });

  it("refuse une scène big-number sans source, même avec une date", () => {
    assert.equal(
      resolveChartDataForSegment({
        resolvedScene: {
          type: "big-number",
          value: 42,
          asOfDate: "janvier 2026",
        },
        sourceDate: "2026",
      }),
      null
    );
  });

  it("refuse une scène big-number sans date (ni asOfDate ni sourceDate)", () => {
    assert.equal(
      resolveChartDataForSegment({
        resolvedScene: {
          type: "big-number",
          value: 42,
          sourceLabel: "INSEE",
        },
      }),
      null
    );
  });

  it("alimente le compteur depuis keyStatCard + date du segment", () => {
    const resolved = resolveChartDataForSegment({
      keyStatCard: { value: "12,5 %", label: "Hausse des prix", source: "INSEE" },
      sourceDate: "janvier 2026",
    });
    assert.notEqual(resolved, null);
    assert.equal(resolved!.kind, "counter");
    assert.equal(resolved!.counter!.value, 12.5);
    assert.equal(resolved!.counter!.unit, "%");
    assert.equal(resolved!.dateLabel, "janvier 2026");
  });

  it("préfère la date de pressCard à celle du segment", () => {
    const resolved = resolveChartDataForSegment({
      keyStatCard: { value: "8", label: "Baisse", source: "AFP" },
      pressCard: { dateLabel: "12 décembre 2025" },
      sourceDate: "2026",
    });
    assert.equal(resolved!.dateLabel, "12 décembre 2025");
  });

  it("refuse keyStatCard sans source, avec une valeur ambiguë, ou sans rien", () => {
    assert.equal(
      resolveChartDataForSegment({
        keyStatCard: { value: "12,5 %", label: "Hausse", source: "" },
        sourceDate: "2026",
      }),
      null
    );
    assert.equal(
      resolveChartDataForSegment({
        keyStatCard: { value: "12-15", label: "Fourchette", source: "INSEE" },
        sourceDate: "2026",
      }),
      null
    );
    assert.equal(
      resolveChartDataForSegment({
        keyStatCard: { value: "12,5 %", label: "Hausse", source: "INSEE" },
      }),
      null
    );
    assert.equal(resolveChartDataForSegment({}), null);
  });

  it("fait passer big-number avant keyStatCard", () => {
    const resolved = resolveChartDataForSegment({
      keyStatCard: { value: "9", label: "Carte", source: "AFP" },
      resolvedScene: {
        type: "big-number",
        value: 42,
        sourceLabel: "INSEE",
        asOfDate: "2026",
      },
      sourceDate: "2026",
    });
    assert.equal(resolved!.source, "INSEE");
    assert.equal(resolved!.counter!.value, 42);
  });
});

describe("drawVoxChart : refus propre sans canvas réel (contexte factice)", () => {
  function fakeCtx(): CanvasRenderingContext2D {
    const noop = () => {};
    return {
      canvas: {} as HTMLCanvasElement,
      globalAlpha: 1,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left",
      textBaseline: "middle",
      save: noop,
      restore: noop,
      beginPath: noop,
      closePath: noop,
      fill: noop,
      stroke: noop,
      fillText: noop,
      strokeText: noop,
      measureText: (text: string) =>
        ({ width: text.length * 7 }) as TextMetrics,
      roundRect: noop,
      arc: noop,
      moveTo: noop,
      lineTo: noop,
      rect: noop,
      clip: noop,
    } as unknown as CanvasRenderingContext2D;
  }

  const rect = { left: 64, top: 300, right: 1016, bottom: 1480, width: 952, height: 1180 };

  it("dessine un compteur vérifié", () => {
    assert.equal(
      drawVoxChart({
        ctx: fakeCtx(),
        data: COUNTER_VALIDE,
        rect,
        segmentTime: 2,
        segmentDuration: 6,
        presetId: "vox_classic",
        stylePreset: "vox_classic",
      }),
      true
    );
  });

  it("dessine barres et frise quand les données validées sont fournies", () => {
    for (const data of [BARRES_VALIDES, FRISE_VALIDE]) {
      assert.equal(
        drawVoxChart({
          ctx: fakeCtx(),
          data,
          rect,
          segmentTime: 2,
          segmentDuration: 6,
          presetId: "vox_modern",
          stylePreset: "vox_modern",
        }),
        true
      );
    }
  });

  it("refuse de dessiner sans source et sur une scène trop petite", () => {
    assert.equal(
      drawVoxChart({
        ctx: fakeCtx(),
        data: { ...COUNTER_VALIDE, source: "" },
        rect,
        segmentTime: 2,
        segmentDuration: 6,
        presetId: "vox_classic",
      }),
      false
    );
    assert.equal(
      drawVoxChart({
        ctx: fakeCtx(),
        data: COUNTER_VALIDE,
        rect: { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 },
        segmentTime: 2,
        segmentDuration: 6,
        presetId: "vox_classic",
      }),
      false
    );
  });
});
