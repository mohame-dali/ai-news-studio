import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  extractBigNumberFromText,
  resolveGeoContextFromText,
} from "./visualExtractors.ts";
import { formatDynamicSlotLabel } from "./editorialRules.ts";
import { deriveStoryRowCategoryDisplay } from "./editorialGate.ts";
import { shouldRenderMapDateStampPill } from "../scenes/templates/OfflineMapScene.ts";

describe("edition-mxtmdcs9 preview & UI defect fixes", () => {
  it("skips person age patterns like 'de 28 ans' in favor of sentence/impact numbers", () => {
    const text =
      "Un homme de 28 ans a été condamné par le tribunal fédéral à 35 ans de prison ferme.";
    const extracted = extractBigNumberFromText(text);
    assert.ok(extracted, "Expected an extracted big number");
    assert.equal(extracted.value, 35);
    assert.equal(extracted.formattedValue, "35 ans");

    const ageOnlyText =
      "Le suspect, âgé de 28 ans, risque jusqu'à 250 000 dollars d'amende.";
    const extractedFine = extractBigNumberFromText(ageOnlyText);
    assert.ok(extractedFine, "Expected an extracted fine figure");
    assert.equal(extractedFine.unitFamily, "usd");
    assert.equal(extractedFine.value, 250000);
  });

  it("drops contradictory '0-3s' from hook sequence labels when duration exceeds 3.5s", () => {
    assert.equal(
      formatDynamicSlotLabel("01 • INTERNATIONAL • ACCROCHE 0-3s", 9.5),
      "01 • INTERNATIONAL • ACCROCHE"
    );
    assert.equal(
      formatDynamicSlotLabel("01 • INTERNATIONAL • ACCROCHE 0-3s", 2.9),
      "01 • INTERNATIONAL • ACCROCHE 0-3s"
    );
    assert.equal(
      formatDynamicSlotLabel("01 • FRANCE • ACCROCHE 0-3s", 3.5),
      "01 • FRANCE • ACCROCHE 0-3s"
    );
    assert.equal(
      formatDynamicSlotLabel("01 • FRANCE • ACCROCHE 0-3s", 3.6),
      "01 • FRANCE • ACCROCHE"
    );
  });

  it("suppresses duplicate top-right map date stamp pill when matching top-left chrome date", () => {
    assert.equal(
      shouldRenderMapDateStampPill({
        dateLabel: "18 décembre",
        sourceDate: "18 décembre",
        hasBroadcastChromeDate: true,
      }),
      false
    );
    assert.equal(
      shouldRenderMapDateStampPill({
        dateLabel: "18 décembre 2025",
        sourceDate: "18 decembre",
        hasBroadcastChromeDate: true,
      }),
      false
    );
    assert.equal(
      shouldRenderMapDateStampPill({
        dateLabel: "12 mars 2024",
        sourceDate: "18 décembre",
        hasBroadcastChromeDate: true,
      }),
      true
    );
    assert.equal(
      shouldRenderMapDateStampPill({
        dateLabel: "18 décembre",
        sourceDate: "18 décembre",
        hasBroadcastChromeDate: false,
      }),
      true
    );
  });

  it("derives story row category from resolved broadcastCategory over stale tab.category", () => {
    assert.equal(
      deriveStoryRowCategoryDisplay({
        broadcastCategory: "International",
        category: "france",
      }),
      "international"
    );
    assert.equal(
      deriveStoryRowCategoryDisplay({
        broadcastCategory: "Europe",
        category: "france",
      }),
      "europe"
    );
    assert.equal(
      deriveStoryRowCategoryDisplay({
        category: "economie",
      }),
      "economie"
    );
  });

  it("prefers exact US city pins ahead of the Washington capital fallback", () => {
    const nyGeo = resolveGeoContextFromText(
      "Procès fédéral à New York aux États-Unis. La décision a été rendue à New York."
    );
    assert.ok(nyGeo, "Expected primary geo target");
    assert.equal(nyGeo.placeName, "New York · États-Unis");

    const laGeo = resolveGeoContextFromText(
      "Audience judiciaire aux États-Unis à Los Angeles. Le tribunal de Los Angeles s'est prononcé."
    );
    assert.ok(laGeo, "Expected primary geo target");
    assert.equal(laGeo.placeName, "Los Angeles · États-Unis");

    const usFallback = resolveGeoContextFromText(
      "Décision judiciaire aux États-Unis. Le département américain de la Justice a réagi."
    );
    assert.ok(usFallback, "Expected fallback geo target");
    assert.equal(usFallback.placeName, "Washington · États-Unis");
  });
});
