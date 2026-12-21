import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  extractKeywords,
  extractKeywordsWithMeta,
  fetchMediaCollectionForSegments,
} from "@/services/mediaService";
import { SENSITIVE_GENERIC_STOCK_PENALTY } from "@/lib/visualRanker";

describe("Stabilization Batch 1 — P0-2 SSRF, visualRanker Wiring & FR/AR->EN Query Mapping", () => {
  let savedFetch: typeof globalThis.fetch;

  beforeEach(() => {
    savedFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = savedFetch;
  });

  it("1. Routes Europeana, World News API, and Mediastack exclusively through fetchWithValidatedRedirects with explicit allowedHosts", async () => {
    const mediaHandlerSrc = await fs.promises.readFile(
      path.resolve(process.cwd(), "server/handlers/mediaHandler.ts"),
      "utf8"
    );
    const scrapingHandlerSrc = await fs.promises.readFile(
      path.resolve(process.cwd(), "server/handlers/scrapingHandler.ts"),
      "utf8"
    );

    // Zero raw fetch() calls remain inside mediaHandler.ts and scrapingHandler.ts
    const rawFetchMedia = mediaHandlerSrc.match(/\bfetch\(/g) || [];
    const rawFetchScraping = scrapingHandlerSrc.match(/\bfetch\(/g) || [];
    assert.equal(rawFetchMedia.length, 0, "mediaHandler.ts must contain zero raw fetch() calls");
    assert.equal(
      rawFetchScraping.length,
      0,
      "scrapingHandler.ts must contain zero raw fetch() calls"
    );

    // Explicit host allowlists & bounded reads present for all 3 APIs
    assert.match(mediaHandlerSrc, /allowedHosts:\s*\[\s*'api\.europeana\.eu'\s*\]/);
    assert.match(scrapingHandlerSrc, /allowedHosts:\s*\[\s*'api\.worldnewsapi\.com'\s*\]/);
    assert.match(scrapingHandlerSrc, /allowedHosts:\s*\[\s*'api\.mediastack\.com'\s*\]/);

    // Verify all 3 upstream URLs use HTTPS
    assert.match(mediaHandlerSrc, /https:\/\/api\.europeana\.eu\/record\/v2\/search\.json/);
    assert.match(scrapingHandlerSrc, /const WORLD_NEWS_BASE_URL = 'https:\/\/api\.worldnewsapi\.com'/);
    assert.match(
      scrapingHandlerSrc,
      /const MEDIASTACK_BASE_URL = 'https:\/\/api\.mediastack\.com\/v1\/news'/
    );

    // Confirm src/services/mediaService.ts stays browser-safe (zero node:crypto)
    const mediaServiceSrc = await fs.promises.readFile(
      path.resolve(process.cwd(), "src/services/mediaService.ts"),
      "utf8"
    );
    assert.equal(mediaServiceSrc.includes("node:crypto"), false);
  });

  it("2. Wires visualRanker into fetchMediaCollectionForSegments, deduplicates across segments via usedAssetKeys, and penalizes generic stock on sensitive judicial beats", async () => {
    const usedAssetKeys = new Set<string>();

    // Return two verified Wikimedia archival photos + one generic Unsplash stock photo
    const pool = [
      {
        id: "stock-court",
        provider: "unsplash",
        mediaType: "image",
        type: "image",
        url: "https://images.unsplash.com/photo-generic-person-gavel",
        sourceUrl: "https://unsplash.com/photos/generic-gavel",
        title: "Trial courthouse judge gavel",
        description: "Generic stock trial courthouse photo",
        author: "Stock Artist",
        license: "Unsplash License",
        width: 1920,
        height: 1080,
        isGenericStock: true,
        tags: ["trial", "courthouse", "justice", "Paris"],
        editorialUseAllowed: true,
      },
      {
        id: "wiki-court-1",
        provider: "wikimedia",
        mediaType: "image",
        type: "image",
        url: "https://upload.wikimedia.org/wikipedia/commons/palais-justice-paris-1.jpg",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Palais_justice_Paris_1.jpg",
        title: "Palais de Justice de Paris tribunal audience",
        description: "Vue du tribunal judiciaire de Paris lors d'un procès pour fraude.",
        author: "Archiviste",
        license: "CC BY 4.0",
        width: 1600,
        height: 1000,
        mediaCategory: "documentary_archival",
        tags: ["tribunal", "Paris", "fraude", "justice"],
        editorialUseAllowed: true,
      },
      {
        id: "wiki-court-2",
        provider: "wikimedia",
        mediaType: "image",
        type: "image",
        url: "https://upload.wikimedia.org/wikipedia/commons/palais-justice-paris-2.jpg",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Palais_justice_Paris_2.jpg",
        title: "Façade du tribunal correctionnel de Paris",
        description: "Entrée du tribunal correctionnel à Paris pour le verdict.",
        author: "Photographe Public",
        license: "CC BY-SA 4.0",
        width: 1600,
        height: 1000,
        mediaCategory: "documentary_archival",
        tags: ["tribunal", "Paris", "verdict", "courthouse"],
        editorialUseAllowed: true,
      },
    ];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/media/search")) {
        return new Response(JSON.stringify({ success: true, items: pool }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const results = await fetchMediaCollectionForSegments(
      "Procès pour fraude devant le tribunal de Paris",
      [
        "Le procès pour fraude débute devant le tribunal judiciaire de Paris.",
        "Le verdict du tribunal correctionnel de Paris est attendu cette semaine.",
      ],
      "Audience judiciaire au tribunal de Paris.",
      {
        editorialLayoutMode: "broadcast-split",
        orientation: "landscape",
        usedAssetKeys,
        fetchAllSegments: true,
      }
    );

    assert.equal(results.length, 2);
    assert.ok(results[0] && results[1], "Both segments should resolve verified non-duplicate media");
    assert.equal(results[0]!.provider, "wikimedia");
    assert.equal(results[1]!.provider, "wikimedia");
    assert.notEqual(
      results[0]!.url,
      results[1]!.url,
      "Edition-wide usedAssetKeys must prevent reusing the exact same asset across segments"
    );
    assert.equal(results[0]!.rankerTier, 1);
    assert.equal(results[0]!.penalizedForSensitivity, false);
    assert.ok(usedAssetKeys.size >= 2);

    // When only generic stock exists on a sensitive judicial beat, verify -60 penalty metadata propagates
    const stockOnlyUsed = new Set<string>();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/media/search")) {
        return new Response(JSON.stringify({ success: true, items: [pool[0]] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const stockOnlyRes = await fetchMediaCollectionForSegments(
      "Mise en examen pour corruption financière",
      ["Le procureur requiert une enquête pénale pour corruption."],
      "Audience pénale.",
      {
        editorialLayoutMode: "broadcast-split",
        usedAssetKeys: stockOnlyUsed,
        fetchAllSegments: true,
      }
    );

    if (stockOnlyRes[0]) {
      assert.equal(stockOnlyRes[0].penalizedForSensitivity, true);
      assert.equal(stockOnlyRes[0].sensitivePenalty, SENSITIVE_GENERIC_STOCK_PENALTY);
    }
  });

  it("3. Maps French and Arabic topical keywords deterministically to English stock terms, preserves proper nouns, and signals generic fallback", () => {
    // French judicial + politics + proper noun preservation
    const fr = extractKeywordsWithMeta(
      "Procès devant le tribunal de Paris sur la réforme économique",
      "Le gouvernement et la BCE surveillent l'inflation."
    );
    assert.equal(fr.usedGenericFallbackQuery, false);
    assert.ok(fr.keywords.includes("trial"), `Expected 'trial' in ${fr.keywords.join(", ")}`);
    assert.ok(
      fr.keywords.includes("courthouse"),
      `Expected 'courthouse' in ${fr.keywords.join(", ")}`
    );
    assert.ok(fr.keywords.includes("Paris"), `Expected proper noun 'Paris' in ${fr.keywords.join(", ")}`);
    assert.ok(fr.keywords.includes("BCE"), `Expected acronym 'BCE' in ${fr.keywords.join(", ")}`);

    // French military/defense terms map cleanly
    const mil = extractKeywords("Frappe de missile et drone militaire à la frontière");
    assert.ok(mil.includes("missile"));
    assert.ok(mil.includes("drone"));
    assert.ok(mil.includes("military"));

    // Arabic with diacritics (tashkeel), alef/hamza variants, and "ال" prefix
    const ar = extractKeywordsWithMeta("اقتصادُ وَ التَّضَخُّم والبنك المركزي", "ارتفاع أسعار النفط والغاز");
    assert.equal(ar.usedGenericFallbackQuery, false);
    assert.ok(ar.stockKeywords.includes("economy"), `Expected 'economy' in ${ar.stockKeywords.join(", ")}`);
    assert.ok(
      ar.stockKeywords.includes("inflation"),
      `Expected 'inflation' in ${ar.stockKeywords.join(", ")}`
    );
    assert.ok(ar.stockKeywords.includes("bank"), `Expected 'bank' in ${ar.stockKeywords.join(", ")}`);

    // Empty / stop-word-only input triggers explicit generic fallback flag
    const fallback = extractKeywordsWithMeta("Le la les de du et ou à", "en dans sur pour");
    assert.equal(fallback.usedGenericFallbackQuery, true);
    assert.deepEqual(fallback.keywords, ["world", "news"]);
    assert.deepEqual(fallback.stockKeywords, ["world", "news"]);

    // Determinism: repeated calls return exact same ordered array
    const firstCall = extractKeywords("Sommet diplomatique à Bruxelles sur le climat");
    const secondCall = extractKeywords("Sommet diplomatique à Bruxelles sur le climat");
    assert.deepEqual(firstCall, ["summit", "diplomacy", "Bruxelles", "climate"]);
    assert.deepEqual(secondCall, firstCall);
  });
});
