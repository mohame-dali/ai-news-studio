import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { buildDefaultConfig } from "@/lib/constants";
import { applyTabEditorialStatus } from "@/lib/storage";
import { assembleDailyEdition } from "@/lib/editionBuilder";
import { generateManuscriptFromInput } from "@/lib/articleGenerator";
import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
} from "@/lib/indexedDbStorage";
import {
  applyEditionMediaDeduplication,
  buildMediaCandidateDeduplicationKeys,
  classifyMediaCandidateCategory,
  evaluateMediaCandidateEvidence,
  rankMediaCandidatesWithEvidence,
  selectBestCandidateWithDeduplication,
} from "@/lib/mediaIntelligence";
import {
  computeTabApprovalFingerprint,
  isTabApprovalValid,
} from "@/lib/scriptFingerprint";
import { buildSegmentVisualRequirement } from "@/lib/visualDirector";
import {
  fetchMediaCollectionForSegments,
  fetchMediaForArticle,
  searchUnifiedMedia,
  toNormalizedMediaAsset,
} from "@/services/mediaService";
import {
  editionMediaDeduplicationWarningSchema,
  imageSchema,
  mediaEvidenceEvaluationSchema,
  storyVisualPlanSchema,
  type PersistedExtractedFact,
  type RankedNewsItem,
  type SegmentType,
  type Tab,
} from "@/types";
import { createAppServer } from "../../server.ts";
import { resetMediaProviderCachesForTesting } from "../../server/handlers/mediaHandler.ts";

const originalFetch = globalThis.fetch;
const ENV_KEYS = [
  "PIXABAY_API_KEY",
  "UNSPLASH_ACCESS_KEY",
  "EUROPEANA_API_KEY",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  const text = overrides.text || "Séquence de reportage vérifiée à Paris.";
  return {
    id: overrides.id ?? "seg-1",
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text,
    texts: [{ type: "text", line_id: 1, text, displayText: text, who: "default", start: 0, end: 4 }],
    start: 0,
    end: 4,
    ...overrides,
  };
}

const publicDnsLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function makeServer(
  cwd: string,
  opts?: { fetchImpl?: typeof fetch }
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = createAppServer({
    distDir: path.join(cwd, "dist"),
    cwd,
    ...(opts?.fetchImpl ? { fetchImpl: opts.fetchImpl, lookupImpl: publicDnsLookup } : {}),
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  configureIndexedDbFactory(null);
  clearIndexedDbMemoryFallback();
  resetMediaProviderCachesForTesting();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("P3.3-B2 — Evidence-Aware Multi-Provider Media Intelligence", () => {
  it("1. Multi-provider server normalization preserves provenance without fabricating missing dates/locations and degrades gracefully on partial failure", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p33b2-prov-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    process.env.PIXABAY_API_KEY = "test-pixabay-key";
    process.env.EUROPEANA_API_KEY = "test-europeana-key";
    delete process.env.UNSPLASH_ACCESS_KEY;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (u.startsWith("http://127.0.0.1:")) {
        return originalFetch(input, init);
      }
      if (u.includes("commons.wikimedia.org")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "101": {
                  pageid: 101,
                  title: "File:Assemblee nationale Paris 2026.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/an-paris-2026.jpg",
                      thumburl: "https://upload.wikimedia.org/wikipedia/commons/thumb/an-paris-2026.jpg",
                      width: 1080,
                      height: 1920,
                      extmetadata: {
                        Artist: { value: "Jean Photographe" },
                        LicenseShortName: { value: "CC BY 4.0" },
                        LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0/" },
                        ImageDescription: { value: "Séance publique à l'Assemblée nationale à Paris." },
                        DateTimeOriginal: { value: "2026-02-12 10:15:00" },
                        Categories: { value: "Assemblée nationale|Paris|2026" },
                      },
                    },
                  ],
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("api.openverse.org")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: "ov-1",
                title: "Paris Assemblée nationale débats",
                url: "https://images.openverse.org/paris-debat.jpg",
                thumbnail: "https://images.openverse.org/paris-debat-thumb.jpg",
                creator: "Atelier Public",
                license: "cc-by",
                license_version: "4.0",
                license_url: "https://creativecommons.org/licenses/by/4.0/",
                foreign_landing_url: "https://example.org/paris-debat",
                width: 1200,
                height: 1600,
                tags: [{ name: "paris" }, { name: "parlement" }],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("pixabay.com/api")) {
        // Simulate upstream failure on Pixabay -> others must still succeed
        return new Response("Upstream Pixabay error", { status: 500 });
      }
      if (u.includes("api.europeana.eu")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "/999/eu-paris",
                title: ["Palais Bourbon archives"],
                edmIsShownBy: ["https://europeana.eu/media/palais-bourbon.jpg"],
                guid: "https://www.europeana.eu/item/999/eu-paris",
                rights: ["http://creativecommons.org/licenses/by-sa/4.0/"],
                dataProvider: ["BnF"],
                year: ["1998"],
                country: ["France"],
                edmPlaceLabel: [{ def: "Paris" }],
                dcSubject: [{ def: "Parlement" }],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      throw new Error(`Unexpected upstream URL: ${u}`);
    }) as typeof fetch;

    const { server, baseUrl } = await makeServer(tmpDir, { fetchImpl: mockFetch });

    try {
      // Rewrite relative /api calls to temp server baseUrl
      const res = await originalFetch(
        `${baseUrl}/api/media/search?query=${encodeURIComponent("Assemblée nationale Paris")}&providers=wikimedia,openverse,pixabay,unsplash,europeana&type=image&limit=6`
      );
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.ok(Array.isArray(data.items) && data.items.length >= 3);
      assert.equal(data.providerStatus.wikimedia.ok, true);
      assert.equal(data.providerStatus.openverse.ok, true);
      assert.equal(data.providerStatus.europeana.ok, true);
      assert.equal(data.providerStatus.pixabay.ok, false);
      assert.equal(data.providerStatus.unsplash.configured, false);

      const wikiItem = data.items.find((it: any) => it.provider === "wikimedia");
      assert.ok(wikiItem);
      assert.equal(wikiItem.capturedAt, "2026-02-12 10:15:00");
      assert.ok(wikiItem.retrievedAt);
      assert.ok(wikiItem.tags.includes("Paris"));

      const ovItem = data.items.find((it: any) => it.provider === "openverse");
      assert.ok(ovItem);
      assert.equal(ovItem.capturedAt, undefined);
      assert.equal(ovItem.publishedAt, undefined);
      assert.equal(ovItem.locationHint, undefined);
      assert.deepEqual(ovItem.tags, ["paris", "parlement"]);

      const euItem = data.items.find((it: any) => it.provider === "europeana");
      assert.ok(euItem);
      assert.equal(euItem.capturedAt, "1998");
      assert.equal(euItem.publishedAt, undefined);
      assert.ok(euItem.locationHint.includes("Paris"));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("2. Automated multi-provider acquisition ranks documentary media over thematic stock, excludes AI imagery, and falls back deterministically offline", async () => {
    const req = buildSegmentVisualRequirement({
      segment: makeSegment({
        id: "seg-quoi",
        slotType: "QUOI",
        narrativeRole: "WHAT_HAPPENED",
        text: "Le gouvernement annonce un plan de rénovation ferroviaire à Lyon en 2026.",
        sourceFactIds: ["f1"],
      }),
      title: "Plan ferroviaire Lyon 2026",
      facts: [
        {
          id: "f1",
          fact: "Le ministère des Transports lance 3 milliards d'euros de travaux à Lyon en 2026.",
          who: "Ministère des Transports",
          where: "Lyon",
          when: "2026",
          number: "3 milliards d'euros",
        },
      ],
      storyFormat: "DAILY_NEWS",
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = typeof input === "string" ? input : input.toString();
      if (u.includes("/api/media/search")) {
        return new Response(
          JSON.stringify({
            success: true,
            items: [
              {
                id: "ai-1",
                provider: "generated",
                provenance: "AI_RECONSTRUCTION",
                generatedByAi: true,
                url: "/api/media/cached/ai-train.png",
                title: "Gare de Lyon 2026 train",
                description: "Reconstitution IA ferroviaire Lyon 2026",
                author: "AI",
                license: "AI Reconstruction",
                width: 1080,
                height: 1920,
                editorialUseAllowed: true,
              },
              {
                id: "px-stock-1",
                provider: "pixabay",
                url: "https://cdn.pixabay.com/photo/train-generic.jpg",
                sourceUrl: "https://pixabay.com/photos/train-generic/",
                title: "Rail transport logistics 3D concept",
                description: "Illustration générique transport ferroviaire",
                author: "StockCreator",
                license: "Pixabay License",
                licenseUrl: "https://pixabay.com/service/license/",
                width: 1200,
                height: 800,
                tags: ["train", "transport", "concept"],
                editorialUseAllowed: true,
              },
              {
                id: "wk-doc-1",
                provider: "wikimedia",
                url: "https://upload.wikimedia.org/wikipedia/commons/lyon-part-dieu-2026.jpg",
                sourceUrl: "https://commons.wikimedia.org/wiki/File:Lyon_2026.jpg",
                title: "Gare de Lyon-Part-Dieu chantier ferroviaire 2026",
                description: "Reportage sur les voies ferrées et le ministère des Transports à Lyon en 2026.",
                author: "Marc Reporter",
                license: "CC BY 4.0",
                licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
                width: 1080,
                height: 1920,
                capturedAt: "2026-03-04",
                locationHint: "Lyon, France",
                tags: ["Lyon", "ferroviaire", "2026"],
                editorialUseAllowed: true,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ success: true, items: [] }), { status: 200 });
    }) as typeof fetch;

    const picked = await fetchMediaForArticle(
      "Plan ferroviaire Lyon 2026",
      "Le ministère des Transports lance 3 milliards d'euros de travaux à Lyon en 2026.",
      {
        orientation: "portrait",
        visualRequirement: req,
        facts: [
          {
            id: "f1",
            fact: "Travaux ferroviaires à Lyon en 2026.",
            who: "Ministère des Transports",
            where: "Lyon",
            when: "2026",
          },
        ],
      }
    );

    assert.ok(picked);
    assert.equal(picked.provider, "wikimedia");
    assert.equal(picked.url, "https://upload.wikimedia.org/wikipedia/commons/lyon-part-dieu-2026.jpg");
    assert.equal(picked.mediaCategory, "documentary_archival");
    assert.equal(picked.capturedAt, "2026-03-04");
    assert.equal(picked.locationHint, "Lyon, France");
    assert.ok(picked.mediaEvaluation);
    mediaEvidenceEvaluationSchema.parse(picked.mediaEvaluation);
    assert.equal(picked.mediaEvaluation.accepted, true);
    assert.ok(picked.mediaEvaluation.overallScore >= 80);

    // Offline fallback degrades deterministically without throwing
    globalThis.fetch = (async () => {
      throw new Error("Network down");
    }) as typeof fetch;
    const offlineResults = await fetchMediaCollectionForSegments(
      "Plan ferroviaire Lyon 2026",
      ["Le gouvernement lance un plan à Lyon en 2026."],
      "Travaux ferroviaires à Lyon.",
      { orientation: "portrait" }
    );
    assert.deepEqual(offlineResults, [null]);

    const offlineGen = await generateManuscriptFromInput(
      "manual",
      {
        title: "Plan ferroviaire Lyon 2026",
        body: "Le ministère des Transports lance un programme de modernisation ferroviaire de 3 milliards d'euros à Lyon en 2026. Cette décision vise à désengorger la gare de la Part-Dieu et à augmenter la fréquence des trains régionaux. Les collectivités locales et les usagers bénéficieront de nouvelles rames dès l'automne.",
      },
      buildDefaultConfig("p33b2-offline"),
      { storyFormatMode: "AUTO" }
    );
    assert.ok(offlineGen.manuscript.segments.length >= 2);
  });

  it("3. Evaluates the 3 concrete scenarios accurately: documentary photo, thematic stock illustration, and visually related misleading image", () => {
    const facts: PersistedExtractedFact[] = [
      {
        id: "f-bud-1",
        fact: "Le ministère de l'Économie présente le plan de sobriété énergétique à Paris en mars 2026.",
        who: "Ministère de l'Économie",
        where: "Paris",
        when: "mars 2026",
      },
    ];
    const req = buildSegmentVisualRequirement({
      segment: makeSegment({
        id: "seg-ev",
        slotType: "QUOI",
        narrativeRole: "WHAT_HAPPENED",
        text: "Le ministère de l'Économie dévoile le plan de sobriété énergétique à Paris en mars 2026.",
        sourceFactIds: ["f-bud-1"],
      }),
      title: "Plan de sobriété énergétique à Paris",
      facts,
      storyFormat: "DAILY_NEWS",
    });

    const commonCtx = {
      articleTitle: "Plan de sobriété énergétique à Paris en 2026",
      segmentText: "Le ministère de l'Économie dévoile le plan de sobriété énergétique à Paris en mars 2026.",
      facts,
      visualRequirement: req,
      orientation: "portrait" as const,
    };

    // Example A: Authentic documentary photo matching entity, place, and year
    const documentaryPhoto = evaluateMediaCandidateEvidence(
      {
        id: "doc-paris-2026",
        provider: "wikimedia",
        url: "https://upload.wikimedia.org/wikipedia/commons/bercy-paris-2026.jpg",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Bercy_2026.jpg",
        title: "Conférence au Ministère de l'Économie sur la sobriété énergétique à Paris",
        description: "Point presse à Paris en mars 2026 sur le plan énergétique.",
        author: "Claire Martin",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        width: 1080,
        height: 1920,
        capturedAt: "2026-03-11",
        locationHint: "Paris, France",
        tags: ["Paris", "Économie", "énergie", "2026"],
        editorialUseAllowed: true,
      },
      commonCtx
    );
    assert.equal(documentaryPhoto.accepted, true);
    assert.equal(documentaryPhoto.mediaCategory, "documentary_archival");
    assert.equal(documentaryPhoto.isThematicIllustrationOnly, false);
    assert.equal(documentaryPhoto.scores.geographicRelevance, 100);
    assert.equal(documentaryPhoto.scores.temporalRelevance, 100);
    assert.ok(documentaryPhoto.overallScore >= 85);

    // Example B: Generic thematic stock photo (never labelled documentary proof)
    const thematicStock = evaluateMediaCandidateEvidence(
      {
        id: "stock-bulb-1",
        provider: "unsplash",
        url: "https://images.unsplash.com/photo-energy-bulb",
        sourceUrl: "https://unsplash.com/photos/energy-bulb",
        title: "Ampoule électrique et économie d'énergie",
        description: "Illustration générique d'énergie et de sobriété.",
        author: "PhotoStock",
        license: "Unsplash License",
        licenseUrl: "https://unsplash.com/license",
        width: 1080,
        height: 1620,
        tags: ["énergie", "économie", "sobriété"],
        editorialUseAllowed: true,
      },
      commonCtx
    );
    assert.equal(thematicStock.mediaCategory, "thematic_stock");
    assert.equal(thematicStock.isThematicIllustrationOnly, true);
    assert.ok(thematicStock.warnings.some((w) => /illustration thématique/i.test(w)));
    assert.ok(documentaryPhoto.overallScore > thematicStock.overallScore + 15);

    // Example C1: Geographic mismatch (Tokyo image on Paris story)
    const misleadingGeo = evaluateMediaCandidateEvidence(
      {
        id: "geo-tokyo",
        provider: "wikimedia",
        url: "https://upload.wikimedia.org/wikipedia/commons/tokyo-energy-2026.jpg",
        title: "Ministère de l'Économie et réseau électrique à Tokyo",
        description: "Conférence sur l'énergie à Tokyo.",
        author: "Kenji",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        width: 1080,
        height: 1920,
        locationHint: "Tokyo, Japan",
        capturedAt: "2026-03-01",
        editorialUseAllowed: true,
      },
      commonCtx
    );
    assert.equal(misleadingGeo.accepted, false);
    assert.ok(misleadingGeo.conflictingLocation?.includes("Tokyo"));
    assert.ok(misleadingGeo.scores.geographicRelevance <= 15);

    // Example C2: Temporal mismatch (1995 archival photo for a 2026 story)
    const misleadingOldArchive = evaluateMediaCandidateEvidence(
      {
        id: "old-1995",
        provider: "europeana",
        url: "https://europeana.eu/paris-1995.jpg",
        title: "Ministère de l'Économie à Paris plan énergétique",
        description: "Archives Paris 1995.",
        author: "Archives Nationales",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        width: 1080,
        height: 1920,
        capturedAt: "1995-04-18",
        locationHint: "Paris",
        editorialUseAllowed: true,
      },
      commonCtx
    );
    assert.equal(misleadingOldArchive.accepted, false);
    assert.equal(misleadingOldArchive.conflictingPeriod, "1995");
    assert.ok(misleadingOldArchive.scores.temporalRelevance <= 20);
  });

  it("4. Blocks AI-generated assets for documentary proof, blocks restricted licenses, and respects 9:16 vs 16:9 orientation fit", () => {
    const aiDocEval = evaluateMediaCandidateEvidence(
      {
        provider: "generated",
        provenance: "AI_RECONSTRUCTION",
        generatedByAi: true,
        url: "/api/media/cached/reconstituted.png",
        title: "Sénat Paris 2026",
        width: 1080,
        height: 1920,
        editorialUseAllowed: true,
      },
      {
        articleTitle: "Vote au Sénat à Paris",
        requireDocumentaryProof: true,
      }
    );
    assert.equal(aiDocEval.mediaCategory, "ai_reconstruction");
    assert.equal(aiDocEval.accepted, false);

    const restrictedLicenseEval = evaluateMediaCandidateEvidence(
      {
        provider: "europeana",
        url: "https://europeana.eu/protected.jpg",
        title: "Sénat Paris",
        license: "In Copyright",
        editorialUseAllowed: false,
        width: 1080,
        height: 1920,
      },
      { articleTitle: "Sénat Paris" }
    );
    assert.equal(restrictedLicenseEval.accepted, false);
    assert.equal(restrictedLicenseEval.editorialEligible, false);

    const ncEval = evaluateMediaCandidateEvidence(
      {
        provider: "openverse",
        url: "https://openverse.org/nc.jpg",
        title: "Sénat Paris",
        license: "CC-BY-NC 4.0",
        editorialUseAllowed: true,
        width: 1080,
        height: 1920,
      },
      { articleTitle: "Sénat Paris", requireVerifiedLicense: true }
    );
    assert.equal(ncEval.accepted, false);
    assert.equal(ncEval.hasVerifiedRights, false);

    // 9:16 vs 16:9 orientation check
    const portraitPhoto = {
      provider: "wikimedia",
      url: "https://upload.wikimedia.org/p.jpg",
      title: "Parlement européen Strasbourg",
      license: "CC BY 4.0",
      width: 1080,
      height: 1920,
      editorialUseAllowed: true,
    };
    const landscapePhoto = {
      provider: "wikimedia",
      url: "https://upload.wikimedia.org/l.jpg",
      title: "Parlement européen Strasbourg",
      license: "CC BY 4.0",
      width: 1920,
      height: 1080,
      editorialUseAllowed: true,
    };
    const inPortrait = evaluateMediaCandidateEvidence(portraitPhoto, {
      articleTitle: "Parlement européen Strasbourg",
      orientation: "portrait",
    });
    const inLandscape = evaluateMediaCandidateEvidence(landscapePhoto, {
      articleTitle: "Parlement européen Strasbourg",
      orientation: "landscape",
    });
    const wrongOrient = evaluateMediaCandidateEvidence(portraitPhoto, {
      articleTitle: "Parlement européen Strasbourg",
      orientation: "landscape",
    });
    assert.equal(inPortrait.scores.aspectRatioFit, 100);
    assert.equal(inLandscape.scores.aspectRatioFit, 100);
    assert.ok(wrongOrient.scores.aspectRatioFit < 60);
  });

  it("5. Edition-level deduplication chooses valid alternatives, emits warnings when none exist, preserves intentional continuity, and never mutates approved assets", () => {
    const candA = {
      id: "cand-a",
      provider: "wikimedia",
      mediaId: "wm-100",
      url: "https://upload.wikimedia.org/commons/reforme-a.jpg",
      title: "Débat Assemblée nationale réforme retraites députés texte Paris 2026",
      license: "CC BY 4.0",
      width: 1080,
      height: 1920,
      locationHint: "Paris",
      capturedAt: "2026-02-01",
      editorialUseAllowed: true,
    };
    const candB = {
      id: "cand-b",
      provider: "wikimedia",
      mediaId: "wm-200",
      url: "https://upload.wikimedia.org/commons/reforme-b.jpg",
      title: "Hémicycle réforme retraites Paris 2026",
      license: "CC BY 4.0",
      width: 1080,
      height: 1920,
      locationHint: "Paris",
      capturedAt: "2026-02-02",
      editorialUseAllowed: true,
    };

    const usedExact = new Set<string>();
    const usedNear = new Set<string>();
    const keysA = buildMediaCandidateDeduplicationKeys(candA);
    keysA.exactKeys.forEach((k) => usedExact.add(k));
    keysA.nearKeys.forEach((k) => usedNear.add(k));

    // When candA was already used, candB (a valid documentary alternative) is chosen instead
    const altResult = selectBestCandidateWithDeduplication([candA, candB], {
      articleTitle: "Débat sur les retraites à Paris en 2026",
      segmentText: "Les députés votent le texte à Paris.",
      usedExactKeys: usedExact,
      usedNearKeys: usedNear,
      segmentId: "seg-2",
      storyId: "story-2",
    });
    assert.ok(altResult.selected);
    assert.equal(altResult.selected.item.url, candB.url);
    assert.equal(altResult.warning?.kind, "exact_duplicate");
    assert.equal(altResult.warning?.replacedWithAlternative, true);
    editionMediaDeduplicationWarningSchema.parse(altResult.warning);

    // When only candA exists and no continuity entity is set -> reuse with advisory no_alternative_available warning
    const noAltResult = selectBestCandidateWithDeduplication([candA], {
      articleTitle: "Débat sur les retraites à Paris en 2026",
      segmentText: "Les députés votent le texte à Paris.",
      usedExactKeys: usedExact,
      usedNearKeys: usedNear,
      segmentId: "seg-3",
      storyId: "story-3",
    });
    assert.ok(noAltResult.selected);
    assert.equal(noAltResult.selected.item.url, candA.url);
    assert.equal(noAltResult.warning?.kind, "no_alternative_available");
    assert.equal(noAltResult.warning?.replacedWithAlternative, false);

    // When the recurring entity legitimizes continuity -> intentional_continuity
    const continuityResult = selectBestCandidateWithDeduplication([candA], {
      articleTitle: "Débat à l'Assemblée nationale à Paris",
      segmentText: "L'Assemblée nationale examine le projet à Paris.",
      usedExactKeys: usedExact,
      usedNearKeys: usedNear,
      continuityEntities: ["Assemblée nationale"],
      segmentId: "seg-4",
      storyId: "story-4",
    });
    assert.ok(continuityResult.selected);
    assert.equal(continuityResult.warning?.kind, "intentional_continuity");
    assert.equal(continuityResult.selected.evaluation.intentionalContinuity, true);

    // applyEditionMediaDeduplication never mutates approved stories
    const approvedTab: Tab = {
      storyId: "tab-app",
      editorialStatus: "approved",
      manuscript: {
        meta: { title: "Sujet approuvé" },
        segments: [
          makeSegment({
            id: "s1",
            licenseValidated: true,
            mainMedia: {
              type: "image",
              url: candA.url,
              license: "CC BY 4.0",
              licenseValidated: true,
              imageAsset: { id: "a1", size: { width: 1080, height: 1920 } },
            },
          }),
        ],
      },
    };
    const duplicateTab: Tab = {
      storyId: "tab-dup",
      editorialStatus: "under_review",
      manuscript: {
        meta: { title: "Sujet suivant" },
        segments: [
          makeSegment({
            id: "s2",
            mainMedia: {
              type: "image",
              url: candA.url,
              license: "CC BY 4.0",
              licenseValidated: true,
              imageAsset: { id: "a2", size: { width: 1080, height: 1920 } },
            },
          }),
        ],
      },
    };

    const deduped = applyEditionMediaDeduplication([approvedTab, duplicateTab]);
    assert.strictEqual(deduped.tabs[0], approvedTab);
    assert.equal(deduped.tabs[1].manuscript.segments[0].mainMedia?.url, candA.url);
    assert.equal(deduped.warnings.length, 1);
    assert.equal(deduped.tabs[1].editionMediaWarnings?.length, 1);
  });

  it("6. Preserves existing v3 approval fingerprints when provenance and evaluation metadata are attached, while invalidating on real media change", () => {
    const cfg = buildDefaultConfig("p33b2-fp");
    const seg = makeSegment({
      id: "seg-fp",
      licenseValidated: true,
      mainMedia: {
        type: "image",
        url: "https://upload.wikimedia.org/commons/doc-1.jpg",
        provider: "wikimedia",
        mediaId: "doc-1",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Doc_1.jpg",
        author: "Studio",
        byline: "Studio · CC BY 4.0",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        licenseValidated: true,
        editorialUseAllowed: true,
        imageAsset: { id: "img-doc-1", size: { width: 1080, height: 1920 } },
      },
    });
    const baseTab: Tab = {
      storyId: "fp-b2",
      articleUrl: "fp-b2",
      manuscript: {
        meta: { title: "Énergie renouvelable en France", pubdate: "2026-05-01T08:00:00Z" },
        segments: [seg],
      },
    };

    const fp = computeTabApprovalFingerprint(baseTab, cfg);
    const [approvedTab] = applyTabEditorialStatus([baseTab], "fp-b2", "approved", "Validé", undefined, {
      productionContext: cfg,
    });
    assert.equal(isTabApprovalValid(approvedTab, cfg).valid, true);

    const evalObj = evaluateMediaCandidateEvidence(
      {
        provider: "wikimedia",
        url: "https://upload.wikimedia.org/commons/doc-1.jpg",
        title: "Énergie renouvelable en France",
        license: "CC BY 4.0",
        width: 1080,
        height: 1920,
        editorialUseAllowed: true,
      },
      { articleTitle: "Énergie renouvelable en France" }
    );

    const enrichedTab: Tab = {
      ...approvedTab,
      editionMediaWarnings: [
        {
          segmentId: "seg-fp",
          assetKey: "url:https://upload.wikimedia.org/commons/doc-1.jpg",
          mediaUrl: "https://upload.wikimedia.org/commons/doc-1.jpg",
          kind: "no_alternative_available",
          message: "Note informative uniquement",
          replacedWithAlternative: false,
        },
      ],
      manuscript: {
        ...approvedTab.manuscript,
        segments: [
          {
            ...approvedTab.manuscript.segments[0],
            mainMedia: {
              ...(approvedTab.manuscript.segments[0].mainMedia as Extract<SegmentType["mainMedia"], { type: "image" }>),
              publishedAt: "2026-05-01",
              capturedAt: "2026-04-30",
              retrievedAt: "2026-05-02T10:00:00Z",
              tags: ["énergie", "france"],
              locationHint: "France",
              mediaCategory: "documentary_archival",
              mediaEvaluation: evalObj,
            },
          },
        ],
      },
    };

    // Zod schema check on enriched Image asset
    imageSchema.parse(enrichedTab.manuscript.segments[0].mainMedia);

    // Fingerprint & approval remain 100% intact
    assert.equal(computeTabApprovalFingerprint(enrichedTab, cfg), fp);
    assert.equal(isTabApprovalValid(enrichedTab, cfg).valid, true);

    // Changing actual mainMedia URL STILL invalidates approval
    const mutatedTab: Tab = {
      ...enrichedTab,
      manuscript: {
        ...enrichedTab.manuscript,
        segments: [
          {
            ...enrichedTab.manuscript.segments[0],
            mainMedia: {
              ...(enrichedTab.manuscript.segments[0].mainMedia as Extract<SegmentType["mainMedia"], { type: "image" }>),
              url: "https://upload.wikimedia.org/commons/doc-DIFFERENT.jpg",
            },
          },
        ],
      },
    };
    assert.equal(isTabApprovalValid(mutatedTab, cfg).valid, false);
  });

  it("7. assembleDailyEdition deduplicates media across multiple stories and keeps epistemic caution blocking speculative stock", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = typeof input === "string" ? input : input.toString();
      if (u.includes("/api/media/search")) {
        return new Response(
          JSON.stringify({
            success: true,
            items: [
              {
                id: "m-1",
                provider: "wikimedia",
                url: "https://upload.wikimedia.org/commons/transport-paris-1.jpg",
                sourceUrl: "https://commons.wikimedia.org/wiki/File:Transport_1.jpg",
                title: "Réseau transport ferroviaire énergie industrie Paris 2026",
                description: "SNCF réseau ferroviaire énergie et industrie à Paris en 2026.",
                author: "Photo A",
                license: "CC BY 4.0",
                licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
                width: 1080,
                height: 1920,
                capturedAt: "2026-05-09",
                locationHint: "Paris",
                editorialUseAllowed: true,
              },
              {
                id: "m-2",
                provider: "openverse",
                url: "https://images.openverse.org/transport-paris-2.jpg",
                sourceUrl: "https://openverse.org/image/m-2",
                title: "Infrastructure rail énergie France 2026",
                description: "Infrastructure rail réseau électrique France 2026.",
                author: "Photo B",
                license: "CC BY-SA 4.0",
                licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
                width: 1080,
                height: 1920,
                locationHint: "France",
                editorialUseAllowed: true,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ success: true, items: [] }), { status: 200 });
    }) as typeof fetch;

    const stories: RankedNewsItem[] = [
      {
        id: "st-1",
        title: "Ferroviaire : modernisation du réseau à Paris en 2026",
        link: "https://example.org/s1",
        source: "AFP",
        sourceId: "afp",
        pubDate: "2026-05-10T06:00:00Z",
        region: "france",
        category: "france",
        relatedSources: [],
        sourceCount: 2,
        score: 9,
        reason: "Transport",
        isAiRanked: false,
        text: "Le réseau ferroviaire de Paris engage 2 milliards d'euros de travaux de signalisation et d'infrastructure en mai 2026 pour moderniser les lignes à grande vitesse et fiabiliser les dessertes quotidiennes des voyageurs en Île-de-France et vers les grandes métropoles.",
      },
      {
        id: "st-2",
        title: "Énergie : raccordement ferroviaire et infrastructure en France",
        link: "https://example.org/s2",
        source: "Reuters",
        sourceId: "reuters",
        pubDate: "2026-05-10T07:00:00Z",
        region: "economie",
        category: "economie",
        relatedSources: [],
        sourceCount: 2,
        score: 8.5,
        reason: "Énergie",
        isAiRanked: false,
        text: "Les gestionnaires de réseau électrique adaptent dès 2026 les lignes à haute tension alimentant l'infrastructure ferroviaire et les sites industriels en France afin de soutenir la hausse de capacité de transport et de réduire l'empreinte carbone du secteur.",
      },
    ];

    const edition = await assembleDailyEdition({ stories, durationOption: "standard" });
    assert.equal(edition.succeededCount, 2);
    const tabs = edition.generationRecord!.data;

    const story1Urls = tabs[0].manuscript.segments
      .map((s) => (s.mainMedia && "url" in s.mainMedia ? s.mainMedia.url : ""))
      .filter((u) => u && !u.startsWith("data:image/svg+xml"));
    const story2Urls = tabs[1].manuscript.segments
      .map((s) => (s.mainMedia && "url" in s.mainMedia ? s.mainMedia.url : ""))
      .filter((u) => u && !u.startsWith("data:image/svg+xml"));

    assert.ok(story1Urls.length >= 1);
    assert.ok(story2Urls.length >= 1);
    // Story 2 should pick alternative m-2 instead of repeating m-1
    assert.notEqual(story1Urls[0], story2Urls[0]);

    // Check schema validity of story visualPlans
    storyVisualPlanSchema.parse(tabs[0].visualPlan);
    storyVisualPlanSchema.parse(tabs[1].visualPlan);

    // Epistemic caution rejects speculative thematic stock
    const cautionReq = buildSegmentVisualRequirement({
      segment: makeSegment({
        id: "vig-1",
        narrativeRole: "VIGILANCE",
        slotType: "OUTRO",
        text: "L'origine exacte de l'incident reste incertaine et non confirmée.",
      }),
      isBreakingLimitedUpdate: true,
    });
    assert.equal(cautionReq.visualIntent, "epistemic_caution");
    const speculativeStock = evaluateMediaCandidateEvidence(
      {
        provider: "pixabay",
        url: "https://cdn.pixabay.com/photo/incident-smoke.jpg",
        title: "Incident ferroviaire fumée hypothèse",
        license: "Pixabay License",
        width: 1080,
        height: 1920,
        editorialUseAllowed: true,
      },
      {
        articleTitle: "Incident ferroviaire",
        visualRequirement: cautionReq,
      }
    );
    assert.equal(speculativeStock.accepted, false);

    // Normalized asset conversion keeps provenance fields intact
    const unified = await searchUnifiedMedia("Paris 2026", { providers: ["wikimedia"], limit: 2 });
    assert.ok(unified.items.length >= 1);
    const normalized = toNormalizedMediaAsset(unified.items[0]);
    assert.equal(normalized.provider, "wikimedia");
    assert.equal(normalized.capturedAt, "2026-05-09");
  });

  it("8. mediaIntelligence.ts remains strictly browser-safe without Node crypto/fs imports", () => {
    const sourceCode = fs
      .readFileSync(path.resolve(process.cwd(), "src/lib/mediaIntelligence.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.equal(
      /node:crypto|node:fs|from\s+["'](?:crypto|fs|path)["']|require\(["'](?:node:)?(?:crypto|fs|path)["']\)/.test(
        sourceCode
      ),
      false
    );

    // Also verify rankMediaCandidatesWithEvidence does not crash on sparse metadata
    const sparse = rankMediaCandidatesWithEvidence(
      [
        {
          provider: "openverse",
          url: "https://openverse.org/sparse.jpg",
          title: "Pont sur la Seine",
          license: "CC BY 4.0",
          editorialUseAllowed: true,
        },
      ],
      { articleTitle: "Pont sur la Seine" }
    );
    assert.equal(sparse.length, 1);
    assert.equal(classifyMediaCandidateCategory({ url: "https://pixabay.com/a.jpg", provider: "pixabay" }), "thematic_stock");
  });
});
