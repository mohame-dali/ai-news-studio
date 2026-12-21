import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  OPEN_SOURCE_MEDIA_ALLOWED_HOSTS,
  MEDIA_PROXY_ALLOWED_HOSTS,
  getPixabayAllowedMediaHosts,
  isUnsplashPlusOrPremiumAsset,
  parsePixabayImagesPayload,
  parsePixabayVideosPayload,
  parseUnsplashPhotosPayload,
  resetMediaProviderCachesForTesting,
  searchPixabayServer,
  searchUnsplashServer,
} from "../../server/handlers/mediaHandler.ts";
import {
  classifyMediaLicenseRights,
  hasKnownVerifiedLicense,
  isFreeEditorialProviderLicense,
  isOpenCommonsLicense,
} from "@/lib/renderedMedia";
import {
  SENSITIVE_GENERIC_STOCK_PENALTY,
  classifyVisualTier,
  isSensitiveVisualBeat,
  rankVisualCandidatesDeterministic,
  selectTopVisualCandidate,
  type VisualRankerCandidate,
} from "@/lib/visualRanker";

const PUBLIC_DNS_LOOKUP = async () => [{ address: "104.16.123.96", family: 4 }];

describe("Unsplash (Landscape Images), Pixabay (Video/Image B-Roll) & Deterministic VisualRanker", () => {
  const prevUnsplash = process.env.UNSPLASH_ACCESS_KEY;
  const prevPixabay = process.env.PIXABAY_API_KEY;
  const prevPixHosts = process.env.PIXABAY_MEDIA_HOST_ALLOWLIST;
  const prevSkipDotenv = process.env.STUDIO_SKIP_DOTENV;

  beforeEach(() => {
    resetMediaProviderCachesForTesting();
    process.env.STUDIO_SKIP_DOTENV = "1";
    delete process.env.UNSPLASH_ACCESS_KEY;
    delete process.env.PIXABAY_API_KEY;
    delete process.env.PIXABAY_MEDIA_HOST_ALLOWLIST;
  });

  afterEach(() => {
    resetMediaProviderCachesForTesting();
    if (prevUnsplash !== undefined) process.env.UNSPLASH_ACCESS_KEY = prevUnsplash;
    else delete process.env.UNSPLASH_ACCESS_KEY;
    if (prevPixabay !== undefined) process.env.PIXABAY_API_KEY = prevPixabay;
    else delete process.env.PIXABAY_API_KEY;
    if (prevPixHosts !== undefined) process.env.PIXABAY_MEDIA_HOST_ALLOWLIST = prevPixHosts;
    else delete process.env.PIXABAY_MEDIA_HOST_ALLOWLIST;
    if (prevSkipDotenv !== undefined) process.env.STUDIO_SKIP_DOTENV = prevSkipDotenv;
    else delete process.env.STUDIO_SKIP_DOTENV;
  });

  it("1. Skips cleanly without throwing when UNSPLASH_ACCESS_KEY / PIXABAY_API_KEY are unset", async () => {
    const savedUnsplash = process.env.UNSPLASH_ACCESS_KEY;
    const savedPixabay = process.env.PIXABAY_API_KEY;
    const savedSkipDotenv = process.env.STUDIO_SKIP_DOTENV;
    try {
      process.env.STUDIO_SKIP_DOTENV = "1";
      delete process.env.UNSPLASH_ACCESS_KEY;
      delete process.env.PIXABAY_API_KEY;

      const usRes = await searchUnsplashServer("paris skyline", 6);
      assert.equal(usRes.ok, false);
      assert.equal(usRes.configured, false);
      assert.deepEqual(usRes.items, []);

      const pixRes = await searchPixabayServer("paris skyline", { type: "all", limit: 6 });
      assert.equal(pixRes.ok, false);
      assert.equal(pixRes.configured, false);
      assert.deepEqual(pixRes.items, []);
    } finally {
      if (savedUnsplash !== undefined) process.env.UNSPLASH_ACCESS_KEY = savedUnsplash;
      else delete process.env.UNSPLASH_ACCESS_KEY;
      if (savedPixabay !== undefined) process.env.PIXABAY_API_KEY = savedPixabay;
      else delete process.env.PIXABAY_API_KEY;
      if (savedSkipDotenv !== undefined) process.env.STUDIO_SKIP_DOTENV = savedSkipDotenv;
      else delete process.env.STUDIO_SKIP_DOTENV;
    }
  });

  it("2. Allowlists api.unsplash.com, images.unsplash.com, and pixabay.com while honoring optional PIXABAY_MEDIA_HOST_ALLOWLIST", () => {
    assert.ok((OPEN_SOURCE_MEDIA_ALLOWED_HOSTS as readonly string[]).includes("api.unsplash.com"));
    assert.ok((OPEN_SOURCE_MEDIA_ALLOWED_HOSTS as readonly string[]).includes("pixabay.com"));
    assert.ok((MEDIA_PROXY_ALLOWED_HOSTS as readonly string[]).includes("images.unsplash.com"));
    assert.ok((MEDIA_PROXY_ALLOWED_HOSTS as readonly string[]).includes("cdn.pixabay.com"));

    process.env.PIXABAY_MEDIA_HOST_ALLOWLIST = "custom-cdn.pixabay.example, localhost, *.evil.com";
    const allowed = getPixabayAllowedMediaHosts();
    assert.equal(allowed.has("cdn.pixabay.com"), true);
    assert.equal(allowed.has("custom-cdn.pixabay.example"), true);
    assert.equal(allowed.has("localhost"), false);
    assert.equal(allowed.has("*.evil.com"), false);
  });

  it("3. Rejects Unsplash+ assets, enforces orientation=landscape & Client-ID header, caches results, and preserves attribution/downloadLocationUrl", async () => {
    process.env.UNSPLASH_ACCESS_KEY = "unsplash-secret-key-abc";
    const seenCalls: Array<{ url: string; auth: string | null }> = [];

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      seenCalls.push({ url: urlStr, auth: headers.get("authorization") });
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "free-landscape-1",
              description: "European Parliament building exterior",
              width: 1920,
              height: 1280,
              plus: false,
              premium: false,
              urls: {
                regular: "https://images.unsplash.com/photo-free-1",
                small: "https://images.unsplash.com/photo-free-1-sm",
              },
              links: {
                html: "https://unsplash.com/photos/free-landscape-1",
                download_location: "https://api.unsplash.com/photos/free-landscape-1/download?ixid=test123",
              },
              user: {
                name: "Claire Moreau",
                links: { html: "https://unsplash.com/@clairemoreau" },
              },
            },
            {
              id: "plus-asset-2",
              plus: true,
              urls: { regular: "https://plus.unsplash.com/premium_photo-2" },
              links: { html: "https://unsplash.com/plus/photos/2" },
              user: { name: "Paid Author" },
            },
            {
              id: "premium-flag-3",
              premium: true,
              urls: { regular: "https://images.unsplash.com/photo-premium-3" },
              links: { html: "https://unsplash.com/photos/premium-3" },
              user: { name: "Paid Author 2" },
            },
            {
              id: "plus-url-4",
              urls: { regular: "https://images.unsplash.com/photo-4" },
              links: { html: "https://plus.unsplash.com/photos/4" },
              user: { name: "Paid Author 3" },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const first = await searchUnsplashServer("parliament europe", 25, {
      fetchImpl: mockFetch,
      lookupImpl: PUBLIC_DNS_LOOKUP,
    });
    assert.equal(first.ok, true);
    assert.equal(first.items.length, 1);

    // Check query rules: orientation=landscape, per_page <= 10, Client-ID strictly in header
    const parsedReqUrl = new URL(seenCalls[0].url);
    assert.equal(parsedReqUrl.origin, "https://api.unsplash.com");
    assert.equal(parsedReqUrl.searchParams.get("orientation"), "landscape");
    assert.equal(Number(parsedReqUrl.searchParams.get("per_page")), 10);
    assert.equal(parsedReqUrl.searchParams.has("client_id"), false);
    assert.equal(seenCalls[0].auth, "Client-ID unsplash-secret-key-abc");

    const item = first.items[0];
    assert.equal(item.mediaType, "image");
    assert.equal(item.license, "Unsplash License");
    assert.equal(item.artist, "Claire Moreau");
    assert.equal(item.author, "Claire Moreau");
    assert.equal(item.source, "Unsplash");
    assert.equal(item.isGenericStock, true);
    assert.equal(
      item.downloadLocationUrl,
      "https://api.unsplash.com/photos/free-landscape-1/download?ixid=test123"
    );
    assert.equal(item.downloadLocation, item.downloadLocationUrl);

    // Second identical search hits in-memory cache (0 additional upstream calls)
    const second = await searchUnsplashServer("parliament europe", 10, {
      fetchImpl: mockFetch,
      lookupImpl: PUBLIC_DNS_LOOKUP,
    });
    assert.equal(second.ok, true);
    assert.equal(second.items.length, 1);
    assert.equal(seenCalls.length, 1);

    assert.equal(isUnsplashPlusOrPremiumAsset({ sponsored: true }), true);
    assert.equal(
      parseUnsplashPhotosPayload(
        {
          results: [
            {
              id: "bad-host",
              urls: { regular: "https://evil.example.com/photo.jpg" },
              user: { name: "Evil" },
            },
          ],
        },
        new Date().toISOString()
      ).length,
      0
    );
  });

  it("4. P0-A license gate allows Unsplash License and Pixabay License (provider-aware) while blocking NC/ND/missing licenses", () => {
    assert.equal(isFreeEditorialProviderLicense("Unsplash License", "unsplash"), true);
    assert.equal(isFreeEditorialProviderLicense("Unsplash License", "other"), false);
    assert.equal(isFreeEditorialProviderLicense("Pixabay License", "pixabay"), true);
    assert.equal(isFreeEditorialProviderLicense("Pixabay Content License", "pixabay"), true);
    assert.equal(isFreeEditorialProviderLicense("Pixabay License", "other"), false);

    assert.equal(isOpenCommonsLicense("Public domain"), true);
    assert.equal(isOpenCommonsLicense("CC0"), true);
    assert.equal(isOpenCommonsLicense("CC BY"), true);
    assert.equal(isOpenCommonsLicense("CC BY-SA"), true);

    assert.equal(isFreeEditorialProviderLicense("CC BY-NC"), false);
    assert.equal(isFreeEditorialProviderLicense("CC BY-ND"), false);
    assert.equal(hasKnownVerifiedLicense(""), false);
    assert.equal(hasKnownVerifiedLicense("unknown"), false);

    const unsplashRights = classifyMediaLicenseRights("Unsplash License", {
      editorialUseAllowed: true,
    });
    assert.equal(unsplashRights.state, "verified_permitted");

    const ncRights = classifyMediaLicenseRights("CC-BY-NC", {
      editorialUseAllowed: true,
    });
    assert.equal(ncRights.commercialUseRestricted, true);
    assert.notEqual(ncRights.state, "verified_permitted");

    const ndRights = classifyMediaLicenseRights("CC-BY-ND", {
      editorialUseAllowed: true,
    });
    assert.equal(ndRights.noDerivativesRestriction, true);
    assert.notEqual(ndRights.state, "verified_permitted");
  });

  it("5. Pixabay parser selects horizontal web-playable MP4 <= 1280px, rejects unvalidated hosts/portraits, caches responses, and marks isGenericStock=true", async () => {
    process.env.PIXABAY_API_KEY = "pixabay-secret-key-999";
    let fetchCount = 0;

    const mockFetch = (async (input: RequestInfo | URL) => {
      fetchCount += 1;
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.includes("/api/videos/")) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                id: 801,
                user: "CineStock",
                tags: "city, traffic, europe",
                pageURL: "https://pixabay.com/videos/id-801/",
                duration: 15,
                picture_id: "pic801",
                videos: {
                  large: {
                    url: "https://cdn.pixabay.com/video/2026/801_large.mp4",
                    width: 1920,
                    height: 1080,
                    size: 9_000_000,
                  },
                  medium: {
                    url: "https://cdn.pixabay.com/video/2026/801_medium.mp4",
                    width: 1280,
                    height: 720,
                    size: 3_500_000,
                  },
                  small: {
                    url: "https://cdn.pixabay.com/video/2026/801_small.mp4",
                    width: 960,
                    height: 540,
                    size: 1_500_000,
                  },
                },
              },
              {
                id: 802,
                user: "VerticalGuy",
                tags: "portrait, street",
                pageURL: "https://pixabay.com/videos/id-802/",
                duration: 8,
                videos: {
                  medium: {
                    url: "https://cdn.pixabay.com/video/2026/802_vertical.mp4",
                    width: 720,
                    height: 1280,
                    size: 2_000_000,
                  },
                },
              },
              {
                id: 803,
                user: "UntrustedCdn",
                tags: "bad",
                pageURL: "https://pixabay.com/videos/id-803/",
                videos: {
                  medium: {
                    url: "https://evil-untrusted.example.com/video.mp4",
                    width: 1280,
                    height: 720,
                    size: 1_000_000,
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      return new Response(JSON.stringify({ hits: [] }), { status: 200 });
    }) as typeof fetch;

    const r1 = await searchPixabayServer("city europe", {
      type: "video",
      limit: 6,
      fetchImpl: mockFetch,
      lookupImpl: PUBLIC_DNS_LOOKUP,
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.items.length, 1);
    assert.equal(r1.items[0].url, "https://cdn.pixabay.com/video/2026/801_medium.mp4");
    assert.equal(r1.items[0].width, 1280);
    assert.equal(r1.items[0].height, 720);
    assert.equal(r1.items[0].isGenericStock, true);
    assert.equal(r1.items[0].artist, "CineStock");
    assert.equal(r1.items[0].source, "Pixabay");
    assert.equal(fetchCount, 1);

    // Second call hits 24h server-side cache
    const r2 = await searchPixabayServer("city europe", {
      type: "video",
      limit: 6,
      fetchImpl: mockFetch,
      lookupImpl: PUBLIC_DNS_LOOKUP,
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.items.length, 1);
    assert.equal(fetchCount, 1);

    // Verify image parser drops portrait & untrusted CDN hosts
    const imgs = parsePixabayImagesPayload(
      {
        hits: [
          {
            id: 901,
            user: "PhotoA",
            tags: "architecture",
            pageURL: "https://pixabay.com/photos/901/",
            largeImageURL: "https://cdn.pixabay.com/photo/901.jpg",
            imageWidth: 1600,
            imageHeight: 900,
          },
          {
            id: 902,
            user: "PhotoPort",
            tags: "vertical",
            pageURL: "https://pixabay.com/photos/902/",
            largeImageURL: "https://cdn.pixabay.com/photo/902.jpg",
            imageWidth: 800,
            imageHeight: 1200,
          },
          {
            id: 903,
            user: "BadHost",
            tags: "evil",
            pageURL: "https://pixabay.com/photos/903/",
            largeImageURL: "https://untrusted.example.org/903.jpg",
            imageWidth: 1600,
            imageHeight: 900,
          },
        ],
      },
      new Date().toISOString()
    );
    assert.equal(imgs.length, 1);
    assert.equal(imgs[0].isGenericStock, true);
    assert.equal(imgs[0].artist, "PhotoA");

    // Direct video parser test for empty size=0 exclusion
    const vids = parsePixabayVideosPayload(
      {
        hits: [
          {
            id: 904,
            user: "ZeroSize",
            tags: "test",
            videos: {
              large: { url: "https://cdn.pixabay.com/zero.mp4", width: 1920, height: 1080, size: 0 },
              small: { url: "https://cdn.pixabay.com/ok.mp4", width: 960, height: 540, size: 5000 },
            },
          },
        ],
      },
      new Date().toISOString()
    );
    assert.equal(vids.length, 1);
    assert.equal(vids[0].url, "https://cdn.pixabay.com/ok.mp4");
  });

  it("6. visualRanker enforces deterministic Tier 1 > Tier 2 > Tier 3 > Tier 4 cascade, deduplication, and penalizes generic stock on sensitive beats", async () => {
    const rankerSource = await fs.promises.readFile(
      path.resolve(process.cwd(), "src/lib/visualRanker.ts"),
      "utf8"
    );
    assert.equal(/Math\.random\s*\(/.test(rankerSource), false);
    assert.equal(rankerSource.includes("node:crypto"), false);

    const candidates: VisualRankerCandidate[] = [
      {
        id: "proc-map",
        sceneType: "offline-map",
        type: "offline-map",
        title: "Carte Europe",
        editorialUseAllowed: true,
      },
      {
        id: "pix-img",
        provider: "pixabay",
        mediaType: "image",
        type: "image",
        url: "https://cdn.pixabay.com/photo/city.jpg",
        width: 1600,
        height: 900,
        isGenericStock: true,
        editorialUseAllowed: true,
      },
      {
        id: "us-img",
        provider: "unsplash",
        mediaType: "image",
        type: "image",
        url: "https://images.unsplash.com/photo-city",
        width: 1920,
        height: 1080,
        isGenericStock: true,
        editorialUseAllowed: true,
      },
      {
        id: "vault-img",
        provider: "entity-vault",
        mediaType: "image",
        type: "image",
        isEntityVault: true,
        url: "https://commons.wikimedia.org/wiki/vault-entity.jpg",
        width: 1200,
        height: 800,
        editorialUseAllowed: true,
      },
      {
        id: "pix-vid",
        provider: "pixabay",
        mediaType: "video",
        type: "video",
        url: "https://cdn.pixabay.com/video/broll.mp4",
        width: 1280,
        height: 720,
        isGenericStock: true,
        editorialUseAllowed: true,
      },
      {
        id: "pex-vid",
        provider: "pexels",
        mediaType: "video",
        type: "video",
        url: "https://videos.pexels.com/video/broll.mp4",
        width: 1280,
        height: 720,
        isGenericStock: true,
        editorialUseAllowed: true,
      },
      {
        id: "wiki-exact",
        provider: "wikimedia",
        mediaType: "image",
        type: "image",
        url: "https://upload.wikimedia.org/wikipedia/commons/summit.jpg",
        title: "Sommet européen Bruxelles",
        mediaCategory: "documentary_archival",
        isExactFactualMatch: true,
        width: 1600,
        height: 1000,
        editorialUseAllowed: true,
      },
      {
        id: "dvids-mil",
        provider: "dvids",
        mediaType: "video",
        type: "video",
        url: "https://upload.wikimedia.org/dvids-nato.mp4",
        title: "NATO military exercise",
        editorialUseAllowed: true,
      },
      {
        id: "ecb-data",
        provider: "ecb",
        sceneType: "d3-chart",
        type: "d3-chart",
        isDataPortal: true,
        title: "Taux BCE 2026",
        editorialUseAllowed: true,
      },
    ];

    const ranked = rankVisualCandidatesDeterministic(candidates, {
      beatText: "Exercice militaire de l'OTAN en Europe",
      expectedEntities: ["Bruxelles"],
    });

    assert.equal(ranked[0].item.id, "wiki-exact");
    assert.equal(ranked[0].tier, 1);
    assert.equal(classifyVisualTier(candidates[7], { beatText: "Exercice militaire OTAN" }).tier, 1);
    assert.equal(classifyVisualTier(candidates[8]).tier, 1);

    const idsInOrder = ranked.map((r) => r.item.id);
    assert.ok(idsInOrder.indexOf("pex-vid") < idsInOrder.indexOf("pix-vid"));
    assert.ok(idsInOrder.indexOf("pix-vid") < idsInOrder.indexOf("vault-img"));
    assert.ok(idsInOrder.indexOf("vault-img") < idsInOrder.indexOf("us-img"));
    assert.ok(idsInOrder.indexOf("us-img") < idsInOrder.indexOf("pix-img"));
    assert.ok(idsInOrder.indexOf("pix-img") < idsInOrder.indexOf("proc-map"));

    // Edition-wide deduplication via usedAssetKeys
    const usedKeys = new Set<string>();
    const pick1 = selectTopVisualCandidate(candidates, { usedAssetKeys: usedKeys });
    const pick2 = selectTopVisualCandidate(candidates, { usedAssetKeys: usedKeys });
    assert.ok(pick1 && pick2);
    assert.notEqual(pick1.item.id, pick2.item.id);

    // Sensitive judicial/criminal/portrait beat penalizes generic stock
    const sensitivity = isSensitiveVisualBeat({
      beatText: "Procès pour fraude et mise en examen devant le tribunal correctionnel.",
    });
    assert.equal(sensitivity.sensitive, true);
    assert.equal(sensitivity.legalOrJudicial, true);
    assert.equal(sensitivity.criminal, true);

    const sensitiveRanked = rankVisualCandidatesDeterministic(
      [
        {
          id: "stock-person",
          provider: "unsplash",
          mediaType: "image",
          type: "image",
          url: "https://images.unsplash.com/photo-generic-person",
          isGenericStock: true,
          fitScore: 95,
          editorialUseAllowed: true,
        },
        {
          id: "safe-map",
          sceneType: "offline-map",
          type: "offline-map",
          fitScore: 45,
          editorialUseAllowed: true,
        },
      ],
      {
        beatText: "Procès pour fraude devant le tribunal de Paris",
      }
    );
    assert.equal(sensitiveRanked[0].item.id, "safe-map");
    assert.equal(sensitiveRanked[1].item.id, "stock-person");
    assert.equal(sensitiveRanked[1].penalizedForSensitivity, true);
    assert.equal(sensitiveRanked[1].sensitivePenalty, SENSITIVE_GENERIC_STOCK_PENALTY);
  });
});
