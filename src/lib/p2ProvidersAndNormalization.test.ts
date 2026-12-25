import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { assembleDailyEdition } from "@/lib/editionBuilder";
import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
  getCachedMediaSearch,
} from "@/lib/indexedDbStorage";
import {
  applySegmentLicenseCertification,
  evaluateSegmentMediaRights,
  formatMediaAttributionText,
  hasKnownVerifiedLicense,
  isFreeEditorialProviderLicense,
  isOpenCommonsLicense,
} from "@/lib/renderedMedia";
import {
  getMediaProvidersStatus,
  searchEuropeanaMedia,
  searchPixabayMedia,
  searchUnifiedMedia,
  searchUnsplashMedia,
  toNormalizedMediaAsset,
  trackUnsplashDownload,
} from "@/services/mediaService";
import type { RankedNewsItem, SegmentType } from "@/types";
import { createAppServer } from "../../server.ts";
import { resetNewsDiscoveryCachesForTesting } from "../../server/handlers/scrapingHandler.ts";
import {
  classifyEuropeanaRights,
  resetMediaProviderCachesForTesting,
} from "../../server/handlers/mediaHandler.ts";

const originalFetch = globalThis.fetch;
const ENV_KEYS = [
  "WORLD_NEWS_API_KEY",
  "MEDIASTACK_API_KEY",
  "MEDIASTACK_USAGE_FILE",
  "PIXABAY_API_KEY",
  "UNSPLASH_ACCESS_KEY",
  "EUROPEANA_API_KEY",
  "NEWS_CUSTOM_SOURCES_FILE",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) {
  savedEnv[key] = process.env[key];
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

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  return {
    id: overrides.id ?? "seg-p2",
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text: "Séquence de test éditorial P2.",
    texts: [
      {
        type: "text",
        line_id: 1,
        text: "Séquence de test éditorial P2.",
        displayText: "Séquence de test éditorial P2.",
        who: "default",
        start: 0,
        end: 4,
      },
    ],
    start: 0,
    end: 4,
    ...overrides,
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  configureIndexedDbFactory(null);
  clearIndexedDbMemoryFallback();
  resetNewsDiscoveryCachesForTesting();
  resetMediaProviderCachesForTesting();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

describe("P2 News Discovery, Normalized Media Providers & Rights Compliance", () => {
  it("1. Enforces World News API quota tracking, 45m caching, 1.1s rate spacing, full-text pass-through, and /api/scrape(-url) 402/403/451 & <200 char fallback", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p2-worldnews-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    process.env.WORLD_NEWS_API_KEY = "wn-secret-test-key";

    const upstreamCalls: Array<{ url: string; at: number; apiKeyHeader?: string | null }> = [];
    let quotaLeft = 40;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("http://127.0.0.1:")) {
        return originalFetch(input, init);
      }

      if (urlStr.startsWith("https://api.worldnewsapi.com/search-news")) {
        const headers = new Headers(init?.headers);
        upstreamCalls.push({ url: urlStr, at: Date.now(), apiKeyHeader: headers.get("x-api-key") });
        quotaLeft -= 1.25;
        return new Response(
          JSON.stringify({
            news: [
              {
                id: 901,
                title: "Plan climat européen à Bruxelles",
                url: "https://lemonde.fr/plan-climat",
                text: "La Commission européenne dévoile un plan d'investissement de 50 milliards d'euros pour décarboner l'industrie française et européenne d'ici 2030. Plusieurs ministres ont salué l'accord conclu à Bruxelles après six mois de négociations intenses entre les vingt-sept États membres.",
                summary: "Accord européen sur la décarbonation industrielle.",
                authors: ["Claire Martin"],
                publish_date: "2026-12-01T08:00:00Z",
                source_country: "fr",
                category: "business",
                image: "https://img.lemonde.fr/climat.jpg",
              },
            ],
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "X-API-Quota-Request": "1.25",
              "X-API-Quota-Used": String(50 - quotaLeft),
              "X-API-Quota-Left": String(quotaLeft),
            },
          }
        );
      }

      if (urlStr.startsWith("https://api.worldnewsapi.com/extract-news")) {
        upstreamCalls.push({ url: urlStr, at: Date.now() });
        quotaLeft -= 2;
        return new Response(
          JSON.stringify({
            title: "Article extrait via World News",
            text: "Ce texte complet récupéré par le service de secours permet d'éviter le mur d'abonnement sur les médias protégés et fournit plus de deux cents caractères d'information factuelle vérifiée pour la rédaction du journal télévisé quotidien français.",
            image: "https://publisher.example.fr/fallback-cover.jpg",
            authors: ["Sophie Bernard"],
            publish_date: "2026-12-01T09:00:00Z",
            source_country: "fr",
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "X-API-Quota-Request": "2",
              "X-API-Quota-Used": String(50 - quotaLeft),
              "X-API-Quota-Left": String(quotaLeft),
            },
          }
        );
      }

      if (urlStr === "https://example.com/paywall-451") {
        return new Response("Unavailable For Legal Reasons", { status: 451 });
      }
      if (urlStr === "https://example.com/paywall-403") {
        return new Response("Forbidden", { status: 403 });
      }
      if (urlStr === "https://example.com/short-html") {
        return new Response("<html><body><article><p>Trop court.</p></article></body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }

      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const { server, baseUrl } = await makeServer(tmpDir, { fetchImpl: mockFetch });
    try {
      // 1a. First /api/news/worldnews request hits upstream with x-api-key header
      const res1 = await originalFetch(`${baseUrl}/api/news/worldnews?language=fr`);
      assert.equal(res1.status, 200);
      const data1 = await res1.json();
      assert.equal(data1.success, true);
      assert.equal(data1.isCached, false);
      assert.equal(data1.items.length, 1);
      assert.equal(data1.items[0].broadcastCategory, "Économie");
      assert.equal(data1.items[0].licenseValidated, false);
      assert.equal(upstreamCalls[0].apiKeyHeader, "wn-secret-test-key");

      // 1b. Second request without refresh=true uses 45m server cache (zero upstream calls)
      const res2 = await originalFetch(`${baseUrl}/api/news/worldnews?language=fr`);
      const data2 = await res2.json();
      assert.equal(data2.isCached, true);
      assert.equal(upstreamCalls.length, 1);

      // 1c. Refresh request honors >= 1.1s min spacing
      const res3 = await originalFetch(`${baseUrl}/api/news/worldnews?language=fr&refresh=true`);
      assert.equal(res3.status, 200);
      assert.equal(upstreamCalls.length, 2);
      assert.ok(upstreamCalls[1].at - upstreamCalls[0].at >= 1000);

      // 1d. Quota status updated properly
      const quotaRes = await originalFetch(`${baseUrl}/api/news/worldnews-quota`);
      const quotaJson = await quotaRes.json();
      assert.equal(quotaJson.configured, true);
      assert.equal(quotaJson.quotaLeft, 37.5);

      // 1e. /api/scrape and /api/scrape-url fallback to /extract-news on 451, 403, and <200 char HTML
      const extract451 = await originalFetch(
        `${baseUrl}/api/scrape?url=${encodeURIComponent("https://example.com/paywall-451")}`
      );
      const json451 = await extract451.json();
      assert.equal(json451.ok, true);
      assert.equal(json451.extractionMethod, "worldnews-extract");
      assert.equal(json451.imageLicenseValidated, false);

      const extract403 = await originalFetch(
        `${baseUrl}/api/scrape-url?url=${encodeURIComponent("https://example.com/paywall-403")}`
      );
      assert.equal((await extract403.json()).extractionMethod, "worldnews-extract");

      const extractShort = await originalFetch(
        `${baseUrl}/api/scrape-url?url=${encodeURIComponent("https://example.com/short-html")}`
      );
      assert.equal((await extractShort.json()).extractionMethod, "worldnews-extract");

      // 1f. World News >= 250 char full-text pass-through in editionBuilder.ts (zero /api/scrape-url calls)
      const clientScrapeCalls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.startsWith("/api/scrape")) {
          clientScrapeCalls.push(urlStr);
        }
        return originalFetch(urlStr.startsWith("/") ? `${baseUrl}${urlStr}` : input, init);
      }) as typeof fetch;

      const wnStory: RankedNewsItem = {
        ...data1.groupedItems[0],
        score: 9,
        reason: "Full text World News story",
        isAiRanked: false,
      };
      let capturedExtractionMethod: string | undefined;
      await assembleDailyEdition({
        stories: [wnStory],
        generateStory: async (_s, _cfg, _i, _t, opts) => {
          capturedExtractionMethod = opts?.overrideArticle?.extractionMethod;
          return {
            projectId: "proj-wn",
            manuscript: {
              meta: { title: wnStory.title, pubdate: wnStory.pubDate, byline: "Rédaction" },
              segments: [makeSegment()],
            },
            sourceArticle: {
              title: wnStory.title,
              content: opts?.overrideArticle?.content || "",
              importedAt: new Date().toISOString(),
              fetcherId: "web",
              extractionMethod: opts?.overrideArticle?.extractionMethod,
              image: opts?.overrideArticle?.image,
              imageLicenseValidated: false,
            },
          };
        },
      });
      assert.equal(clientScrapeCalls.length, 0);
      assert.equal(capturedExtractionMethod, "worldnews-api");
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("2. Implements Mediastack manual-only discovery, 4h cache, persistent monthly YYYY-MM quota store, key redaction, and /api/scrape-url routing", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p2-mediastack-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    const usageFile = path.join(tmpDir, "mediastack-usage.json");
    const customSourcesFile = path.join(tmpDir, "custom-sources.json");

    process.env.MEDIASTACK_API_KEY = "ms-super-secret-999";
    process.env.MEDIASTACK_USAGE_FILE = usageFile;
    process.env.NEWS_CUSTOM_SOURCES_FILE = customSourcesFile;
    delete process.env.WORLD_NEWS_API_KEY;

    const mediastackCalls: string[] = [];
    let shouldFailUpstream = false;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("http://127.0.0.1:")) {
        return originalFetch(input, init);
      }
      if (urlStr.startsWith("https://api.mediastack.com/v1/news")) {
        mediastackCalls.push(urlStr);
        if (shouldFailUpstream) {
          return new Response(
            `Upstream rejected request for ${urlStr} key=ms-super-secret-999`,
            { status: 500 }
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                title: "Réforme des transports franciliens en 2026",
                description:
                  "La région Île-de-France annonce un calendrier d'extension des lignes automatisées pour 2026.",
                url: "https://example.com/transports-2026",
                source: "Le Parisien",
                category: "general",
                country: "fr",
                author: "Luc Moreau",
                image: "https://example.com/photo.jpg",
                published_at: "2026-12-02T07:30:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (urlStr === "https://example.com/transports-2026") {
        return new Response(
          "<html><body><article><p>La région Île-de-France confirme ce mardi le calendrier de mise en service des nouvelles rames automatiques sur trois lignes majeures dès l'automne 2026, avec un financement public de 1,4 milliard d'euros validé par le conseil régional.</p></article></body></html>",
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const { server, baseUrl } = await makeServer(tmpDir, { fetchImpl: mockFetch });
    try {
      // 2a. /api/news/trending MUST NEVER auto-poll Mediastack
      const trendingRes = await originalFetch(`${baseUrl}/api/news/trending`);
      assert.equal(trendingRes.status, 200);
      assert.equal(mediastackCalls.length, 0);

      // 2b. Initial quota status is 0/100
      const q0 = await (await originalFetch(`${baseUrl}/api/news/mediastack-quota`)).json();
      assert.equal(q0.configured, true);
      assert.equal(q0.requestsUsed, 0);
      assert.equal(q0.monthlyLimit, 100);
      assert.equal(q0.delayedNotice, "données différées • non commercial");

      // 2c. Manual fetch triggers Mediastack with languages=fr, limit=50, sort=published_desc
      const msRes1 = await originalFetch(`${baseUrl}/api/news/mediastack`);
      const msJson1 = await msRes1.json();
      assert.equal(msJson1.success, true);
      assert.equal(msJson1.isCached, false);
      assert.equal(mediastackCalls.length, 1);
      const parsedCall = new URL(mediastackCalls[0]);
      assert.equal(parsedCall.searchParams.get("languages"), "fr");
      assert.equal(parsedCall.searchParams.get("limit"), "50");
      assert.equal(parsedCall.searchParams.get("sort"), "published_desc");
      assert.equal(msJson1.items[0].sourceProvider, "mediastack");
      assert.equal(msJson1.items[0].licenseValidated, false);
      assert.equal(msJson1.quota.requestsUsed, 1);

      // Verify persistent usage JSON file exists and incremented
      assert.equal(fs.existsSync(usageFile), true);
      const storedUsage = JSON.parse(fs.readFileSync(usageFile, "utf-8"));
      const monthKey = msJson1.quota.month;
      assert.equal(storedUsage[monthKey].count, 1);

      // 2d. 4h cache avoids redundant quota consumption
      const msRes2 = await originalFetch(`${baseUrl}/api/news/mediastack`);
      const msJson2 = await msRes2.json();
      assert.equal(msJson2.isCached, true);
      assert.equal(mediastackCalls.length, 1);
      assert.equal(msJson2.quota.requestsUsed, 1);

      // 2e. Secret key is never leaked on upstream error
      shouldFailUpstream = true;
      const errRes = await originalFetch(`${baseUrl}/api/news/mediastack?refresh=true`);
      const errJson = await errRes.json();
      assert.equal(errJson.success, false);
      assert.equal(String(errJson.error).includes("ms-super-secret-999"), false);
      shouldFailUpstream = false;

      // 2f. Exhausted monthly quota (100/100) blocks further upstream calls
      await fs.promises.writeFile(
        usageFile,
        JSON.stringify({ [monthKey]: { count: 100, updatedAt: new Date().toISOString() } }),
        "utf-8"
      );
      const qMax = await (await originalFetch(`${baseUrl}/api/news/mediastack-quota`)).json();
      assert.equal(qMax.exhausted, true);
      assert.equal(qMax.requestsRemaining, 0);

      const callsBeforeExhausted = mediastackCalls.length;
      const blockedRes = await originalFetch(`${baseUrl}/api/news/mediastack?refresh=true`);
      const blockedJson = await blockedRes.json();
      assert.equal(blockedJson.exhausted, true);
      assert.equal(mediastackCalls.length, callsBeforeExhausted);

      // 2g. Mediastack article in editionBuilder routes through /api/scrape-url
      const scrapedUrls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.startsWith("/api/scrape-url")) {
          scrapedUrls.push(urlStr);
          return originalFetch(`${baseUrl}${urlStr}`, init);
        }
        if (urlStr === "https://example.com/transports-2026") {
          return new Response(
            "<html><body><article><p>La région Île-de-France confirme ce mardi le calendrier de mise en service des nouvelles rames automatiques sur trois lignes majeures dès l'automne 2026, avec un financement public de 1,4 milliard d'euros validé par le conseil régional.</p></article></body></html>",
            { status: 200, headers: { "Content-Type": "text/html" } }
          );
        }
        return originalFetch(urlStr.startsWith("/") ? `${baseUrl}${urlStr}` : input, init);
      }) as typeof fetch;

      const msStory: RankedNewsItem = {
        ...msJson1.groupedItems[0],
        score: 8,
        reason: "Mediastack story",
        isAiRanked: false,
      };
      let scrapedTitle: string | undefined;
      await assembleDailyEdition({
        stories: [msStory],
        generateStory: async (_s, _cfg, _i, _t, opts) => {
          scrapedTitle = opts?.overrideArticle?.content;
          return {
            projectId: "proj-ms",
            manuscript: {
              meta: { title: msStory.title, pubdate: msStory.pubDate, byline: "Rédaction" },
              segments: [makeSegment()],
            },
          };
        },
      });
      assert.equal(scrapedUrls.length, 1);
      assert.match(scrapedTitle || "", /1,4 milliard d'euros/);
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("3. Normalizes Pixabay, Unsplash, Europeana, Openverse & Wikimedia into unified MediaAsset records, enforces Unsplash SSRF allowlist, and caches searches in IndexedDB", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p2-media-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    process.env.PIXABAY_API_KEY = "pb-secret-key-111";
    process.env.UNSPLASH_ACCESS_KEY = "us-secret-key-222";
    process.env.EUROPEANA_API_KEY = "eu-secret-key-333";

    const unsplashDownloads: string[] = [];

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("http://127.0.0.1:")) {
        return originalFetch(input, init);
      }

      if (urlStr.startsWith("https://pixabay.com/api/videos/")) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                id: 702,
                user: "StudioVideo",
                tags: "paris, seine",
                pageURL: "https://pixabay.com/videos/id-702/",
                duration: 12,
                picture_id: "pic702",
                videos: {
                  medium: {
                    url: "https://cdn.pixabay.com/vid-702.mp4",
                    thumbnail: "https://cdn.pixabay.com/vid-702.jpg",
                    width: 1280,
                    height: 720,
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (urlStr.startsWith("https://pixabay.com/api/")) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                id: 701,
                user: "JeanPix",
                tags: "paris, architecture",
                pageURL: "https://pixabay.com/photos/id-701/",
                largeImageURL: "https://cdn.pixabay.com/img-701.jpg",
                previewURL: "https://cdn.pixabay.com/img-701-prev.jpg",
                imageWidth: 1920,
                imageHeight: 1280,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (urlStr.startsWith("https://api.unsplash.com/search/photos")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: "u-501",
                description: "Assemblée nationale Paris",
                urls: {
                  regular: "https://images.unsplash.com/photo-u-501.jpg",
                  small: "https://images.unsplash.com/photo-u-501-sm.jpg",
                },
                links: {
                  html: "https://unsplash.com/photos/u-501",
                  download_location: "https://api.unsplash.com/photos/u-501/download",
                },
                user: { name: "Camille Laurent" },
                width: 1600,
                height: 1066,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (urlStr === "https://api.unsplash.com/photos/u-501/download") {
        unsplashDownloads.push(urlStr);
        return new Response(JSON.stringify({ url: "https://images.unsplash.com/photo-u-501.jpg" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (urlStr.startsWith("https://api.europeana.eu/record/v2/search.json")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "/904/open_1",
                title: ["Archives Paris 1920"],
                type: "IMAGE",
                rights: ["http://creativecommons.org/publicdomain/mark/1.0/"],
                edmIsShownBy: ["https://europeana.example.eu/open-1.jpg"],
                edmPreview: ["https://europeana.example.eu/open-1-prev.jpg"],
                dataProvider: ["BnF"],
                guid: "https://www.europeana.eu/item/904/open_1",
              },
              {
                id: "/904/nc_2",
                title: ["Œuvre non commerciale"],
                type: "IMAGE",
                rights: ["https://creativecommons.org/licenses/by-nc/4.0/"],
                edmIsShownBy: ["https://europeana.example.eu/nc-2.jpg"],
                dcCreator: ["Musée Test"],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (urlStr.startsWith("https://api.openverse.org/v1/images/")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: "ov-11",
                url: "https://cdn.openverse.org/ov-11.jpg",
                foreign_landing_url: "https://flickr.com/photos/ov-11",
                creator: "Alex Open",
                license: "cc-by",
                license_url: "https://creativecommons.org/licenses/by/4.0/",
                title: "Sénat français",
                width: 1200,
                height: 800,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (urlStr.startsWith("https://commons.wikimedia.org/w/api.php")) {
        return new Response(
          JSON.stringify({
            query: {
              pages: {
                "88": {
                  pageid: 88,
                  title: "File:Palais_Bourbon.jpg",
                  imageinfo: [
                    {
                      url: "https://upload.wikimedia.org/wikipedia/commons/Palais_Bourbon.jpg",
                      thumburl: "https://upload.wikimedia.org/thumb/Palais_Bourbon.jpg",
                      descriptionurl: "https://commons.wikimedia.org/wiki/File:Palais_Bourbon.jpg",
                      width: 1400,
                      height: 900,
                      extmetadata: {
                        Artist: { value: "Pierre Wiki" },
                        LicenseShortName: { value: "CC BY-SA 4.0" },
                        LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0/" },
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

      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const { server, baseUrl } = await makeServer(tmpDir, { fetchImpl: mockFetch });
    try {
      // Proxy relative /api/* calls from client mediaService directly to our standalone server
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.startsWith("/api/")) {
          return originalFetch(`${baseUrl}${urlStr}`, init);
        }
        return mockFetch(input, init);
      }) as typeof fetch;

      // 3a. Providers status endpoint
      const status = await getMediaProvidersStatus();
      assert.deepEqual(status, {
        openverse: true,
        wikimedia: true,
        pixabay: true,
        unsplash: true,
        europeana: true,
      });

      // 3b. Pixabay images & videos
      const pixResults = await searchPixabayMedia("paris", { type: "all", limit: 4 });
      assert.equal(pixResults.length, 2);
      assert.equal(pixResults[0].provider, "pixabay");
      assert.equal(pixResults[0].mediaType, "image");
      assert.equal(pixResults[1].mediaType, "video");
      assert.equal(toNormalizedMediaAsset(pixResults[0]).license, "Pixabay Content License");

      // 3c. Unsplash UTM links & SSRF-protected downloadLocation ping
      const usResults = await searchUnsplashMedia("paris", 4);
      assert.equal(usResults.length, 1);
      assert.match(usResults[0].sourceUrl || "", /utm_source=ai_news_studio/);
      assert.match(usResults[0].sourceUrl || "", /utm_medium=referral/);
      await trackUnsplashDownload(usResults[0].downloadLocation);
      assert.equal(unsplashDownloads.length, 1);

      const ssrfBadHost = await originalFetch(`${baseUrl}/api/media/unsplash/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ downloadLocation: "https://evil.example.com/photos/u-501/download" }),
      });
      // Statut 400 intentionnel (vérifié dans server/handlers/mediaHandler.ts) :
      // le handler /api/media/unsplash/download rejette lui-même en 400 toute
      // downloadLocation hors api.unsplash.com/photos/* AVANT tout appel
      // safeFetch — le 403 de SafeFetchError pour un hôte interdit ne peut
      // donc pas être atteint ici. Ne pas « corriger » en 403.
      assert.equal(ssrfBadHost.status, 400);

      // 3d. Europeana rights classification (open vs non-commercial/in-copyright)
      const euResults = await searchEuropeanaMedia("paris", { limit: 5, reusability: "open" });
      assert.equal(euResults.length, 2);
      assert.equal(euResults[0].license, "Public Domain Mark 1.0");
      assert.equal(euResults[0].editorialUseAllowed, true);
      assert.equal(euResults[1].license, "CC-BY-NC");
      assert.equal(euResults[1].editorialUseAllowed, false);

      assert.equal(
        classifyEuropeanaRights("http://rightsstatements.org/vocab/InC/1.0/").editorialUseAllowed,
        false
      );
      assert.equal(
        classifyEuropeanaRights("http://rightsstatements.org/vocab/CNE/1.0/").editorialUseAllowed,
        false
      );

      // 3e. Unified search interleaves providers & caches in IndexedDB
      const unified = await searchUnifiedMedia("paris", { type: "all", limit: 4 });
      assert.ok(unified.items.length >= 5);
      const providersPresent = new Set(unified.items.map((item) => item.provider));
      assert.ok(providersPresent.has("pixabay"));
      assert.ok(providersPresent.has("unsplash"));
      assert.ok(providersPresent.has("europeana"));
      assert.ok(providersPresent.has("openverse"));
      assert.ok(providersPresent.has("wikimedia"));

      const cachedPix = await getCachedMediaSearch("pixabay", "paris::all::4");
      assert.ok(cachedPix && cachedPix.length === 2);
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("4. Blocks restricted licenses and editorialUseAllowed=false in renderedMedia.ts while supporting Pixabay, Unsplash, and open Europeana licenses", () => {
    assert.equal(hasKnownVerifiedLicense("In Copyright"), false);
    assert.equal(hasKnownVerifiedLicense("Copyright Not Evaluated"), false);
    assert.equal(hasKnownVerifiedLicense("All Rights Reserved"), false);
    assert.equal(isOpenCommonsLicense("CC-BY-NC"), false);
    assert.equal(isOpenCommonsLicense("CC-BY-ND"), false);
    assert.equal(isOpenCommonsLicense("CC0 1.0"), true);
    assert.equal(isFreeEditorialProviderLicense("Pixabay Content License"), true);
    assert.equal(isFreeEditorialProviderLicense("Unsplash License"), true);

    const restrictedSeg = makeSegment({
      id: "seg-restricted",
      mainMedia: {
        type: "image",
        provider: "europeana",
        mediaId: "/904/nc_2",
        url: "https://europeana.example.eu/nc-2.jpg",
        author: "Musée Test",
        source: "Europeana",
        license: "CC-BY-NC",
        licenseUrl: "https://creativecommons.org/licenses/by-nc/4.0/",
        licenseValidated: true,
        editorialUseAllowed: false,
        imageAsset: { id: "eu-nc-2", size: { width: 1000, height: 800 } },
      },
    });

    const restrictedEval = evaluateSegmentMediaRights(restrictedSeg);
    assert.equal(restrictedEval.isBlocked, true);
    assert.equal(restrictedEval.status, "unlicensed");

    const certifyAttempt = applySegmentLicenseCertification(restrictedSeg, true);
    assert.equal(certifyAttempt.ok, false);
    assert.equal(certifyAttempt.segment.licenseValidated, false);

    const openUnsplashSeg = makeSegment({
      id: "seg-unsplash",
      mainMedia: {
        type: "image",
        provider: "unsplash",
        mediaId: "u-501",
        url: "https://images.unsplash.com/photo-u-501.jpg",
        sourceUrl: "https://unsplash.com/photos/u-501?utm_source=ai_news_studio&utm_medium=referral",
        author: "Camille Laurent",
        license: "Unsplash License",
        licenseUrl: "https://unsplash.com/license",
        editorialUseAllowed: true,
        imageAsset: { id: "u-501", size: { width: 1600, height: 1066 } },
      },
    });

    const certified = applySegmentLicenseCertification(openUnsplashSeg, true);
    assert.equal(certified.ok, true);
    assert.equal(
      evaluateSegmentMediaRights(certified.segment).isBlocked,
      false
    );
    assert.equal(
      formatMediaAttributionText(certified.segment.mainMedia),
      "📷 Photo : Camille Laurent · Unsplash License · Unsplash"
    );
  });
});
