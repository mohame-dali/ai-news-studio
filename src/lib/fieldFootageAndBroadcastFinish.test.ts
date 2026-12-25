import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  isAllowedArchiveMediaHost,
  isAllowedMediaProxyHost,
  resetMediaProviderCachesForTesting,
  searchEuAvPortalVideosServer,
  searchInternetArchiveVideosServer,
} from "../../server/handlers/mediaHandler.ts";
import { SERVER_BROADCAST_FINISH_FILTERS } from "../../server/handlers/transcodeHandler.ts";
import {
  BROADCAST_FINISH_PRESETS,
  buildFfmpegBroadcastFinishFilter,
  resolveBroadcastFinishConfig,
  sampleCameraMicroDrift,
} from "../scenes/broadcastFinish.ts";
import { summarizeEditionExportBlockers } from "./exportBlockers.ts";
import type { Tab } from "@/types";

function makeFakeFetch(routes: Record<string, { status?: number; body: unknown }>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === "string" ? input : input.toString();
    const matchedKey = Object.keys(routes).find((k) => urlStr.includes(k));
    if (!matchedKey) {
      return new Response(JSON.stringify({ error: "not mocked", url: urlStr }), { status: 404 });
    }
    const spec = routes[matchedKey];
    return new Response(JSON.stringify(spec.body), {
      status: spec.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

const PUBLIC_DNS_LOOKUP = (async () => [
  { address: "207.241.224.2", family: 4 },
]) as unknown as Parameters<typeof searchInternetArchiveVideosServer>[2]["lookupImpl"];

describe("Field footage providers & SSRF host guards", () => {
  it("validates Archive.org subdomains strictly and rejects lookalike/local hosts", () => {
    assert.equal(isAllowedArchiveMediaHost("archive.org"), true);
    assert.equal(isAllowedArchiveMediaHost("ia801502.us.archive.org"), true);
    assert.equal(isAllowedArchiveMediaHost("dn720400.ca.archive.org"), false);
    assert.equal(isAllowedArchiveMediaHost("evil-archive.org"), false);
    assert.equal(isAllowedArchiveMediaHost("archive.org.evil.com"), false);
    assert.equal(isAllowedArchiveMediaHost("127.0.0.1"), false);
    assert.equal(isAllowedMediaProxyHost("ia801502.us.archive.org"), true);
    assert.equal(isAllowedMediaProxyHost("localhost"), false);
  });

  it("extracts playable MP4 metadata from Internet Archive two-step search", async () => {
    resetMediaProviderCachesForTesting();
    const fetchImpl = makeFakeFetch({
      "archive.org/advancedsearch.php": {
        body: {
          response: {
            docs: [
              {
                identifier: "newsreel_paris_1960",
                title: "Actualités Paris 1960",
                creator: "Archives Ouvertes",
                description: "<p>Reportage urbain historique.</p>",
                licenseurl: "https://creativecommons.org/publicdomain/mark/1.0/",
                date: "1960-05-01",
              },
            ],
          },
        },
      },
      "archive.org/metadata/newsreel_paris_1960": {
        body: {
          d1: "ia801502.us.archive.org",
          dir: "/12/items/newsreel_paris_1960",
          files: [
            {
              name: "paris_1960_512kb.mp4",
              format: "512Kb MPEG4",
              size: "4200000",
              length: "42.4",
              width: "640",
              height: "480",
            },
          ],
        },
      },
    });

    const res = await searchInternetArchiveVideosServer("paris", 3, {
      fetchImpl,
      lookupImpl: PUBLIC_DNS_LOOKUP,
    });

    assert.equal(res.ok, true);
    assert.equal(res.items.length, 1);
    const clip = res.items[0];
    assert.equal(clip.provider, "internet_archive");
    assert.equal(clip.type, "video");
    assert.equal(
      clip.url,
      "https://ia801502.us.archive.org/12/items/newsreel_paris_1960/paris_1960_512kb.mp4"
    );
    assert.equal(clip.thumbnail, "https://archive.org/services/img/newsreel_paris_1960");
    assert.equal(clip.durationSec, 42);
    assert.equal(clip.license, "Domaine public (Archive.org)");
  });

  it("queries EU AV Portal oEmbed for I-XXXXXX references and data.europa.eu for keywords", async () => {
    resetMediaProviderCachesForTesting();
    const fetchImpl = makeFakeFetch({
      "audiovisual.ec.europa.eu/oembed": {
        body: {
          title: "Briefing quotidien Commission européenne",
          author_name: "European Commission",
          thumbnail_url: "https://audiovisual.ec.europa.eu/thumb/I-276445.jpg",
        },
      },
      "data.europa.eu/api/hub/search/search": {
        body: {
          result: {
            results: [
              {
                id: "eu-energy-2026",
                title: { fr: "Statistiques énergie UE" },
                description: { fr: "Jeu de données public." },
                publisher: { name: "Eurostat" },
              },
            ],
          },
        },
      },
    });

    const byRef = await searchEuAvPortalVideosServer("I-276445", 2, {
      fetchImpl,
      lookupImpl: PUBLIC_DNS_LOOKUP,
    });
    assert.equal(byRef.ok, true);
    assert.equal(byRef.items.length, 1);
    assert.equal(byRef.items[0].provider, "eu_av_portal");
    assert.equal(byRef.items[0].type, "video");
    assert.equal(
      byRef.items[0].url,
      "https://audiovisual.ec.europa.eu/corporateplayer/embed/I-276445"
    );

    const byKeyword = await searchEuAvPortalVideosServer("énergie", 2, {
      fetchImpl,
      lookupImpl: PUBLIC_DNS_LOOKUP,
    });
    assert.equal(byKeyword.ok, true);
    assert.equal(byKeyword.items.length, 1);
    assert.equal(byKeyword.items[0].title, "Statistiques énergie UE");
  });
});

describe("Warn-only media rights mode", () => {
  it("reports unverified media as amber warnings without blocking export in default warn_only mode", () => {
    const tab = {
      id: "story-1",
      title: "Test",
      manuscript: {
        meta: {
          title: "Sujet de test",
          pubdate: "2026-12-25",
          byline: "Rédaction",
        },
        segments: [
          {
            id: "seg-1",
            mood: "neutral",
            type: "video",
            style: "bottom",
            texts: [{ text: "Test segment.", displayText: "Test segment." }],
            cameraMovement: "none",
            mainMedia: {
              type: "video",
              provider: "internet_archive",
              url: "https://archive.org/download/demo/demo.mp4",
              license: "Licence archive à vérifier",
              source: "Internet Archive",
              licenseValidated: false,
            },
          },
        ],
      },
    } as unknown as Tab;

    const fakeGate = {
      canExport: true,
      validCount: 1,
      totalCount: 1,
      blockingReasons: [],
      stories: [],
    };

    const warnOnly = summarizeEditionExportBlockers({
      tabs: [tab],
      gate: fakeGate as never,
      mediaRightsMode: "warn_only",
    });
    assert.equal(warnOnly.canExportCertified, true);
    assert.equal(warnOnly.hasMediaRightsWarnings, true);
    assert.equal(warnOnly.mediaRightsWarnings.length, 1);
    assert.equal(warnOnly.blockers.length, 0);

    const strict = summarizeEditionExportBlockers({
      tabs: [tab],
      gate: fakeGate as never,
      mediaRightsMode: "strict",
    });
    assert.equal(strict.canExportCertified, false);
    assert.equal(strict.blockers.length, 1);
  });
});

describe("Broadcast Finish Engine determinism & FFmpeg parity", () => {
  it("contains zero Math.random() calls and produces identical micro-drift on repeated seeks", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/scenes/broadcastFinish.ts"),
      "utf-8"
    );
    assert.equal(/Math\.random\s*\(/.test(src), false);

    const a = sampleCameraMicroDrift({
      seedKey: "seg-42",
      timeSec: 3.75,
      config: { presetId: "archival_cinema", enableMicroDrift: true },
      frameWidth: 1080,
    });
    const b = sampleCameraMicroDrift({
      seedKey: "seg-42",
      timeSec: 3.75,
      config: { presetId: "archival_cinema", enableMicroDrift: true },
      frameWidth: 1080,
    });
    assert.deepEqual(a, b);
    assert.ok(a.scale > 1);
  });

  it("aligns client FFmpeg filter presets with server allowlisted filters", () => {
    for (const presetId of Object.keys(BROADCAST_FINISH_PRESETS) as Array<
      keyof typeof BROADCAST_FINISH_PRESETS
    >) {
      const resolved = resolveBroadcastFinishConfig({ presetId });
      assert.equal(resolved.preset.id, presetId);
      const clientFilter = buildFfmpegBroadcastFinishFilter({
        presetId,
        enableFilmGrain: BROADCAST_FINISH_PRESETS[presetId].defaults.enableFilmGrain,
      });
      const serverFilter = SERVER_BROADCAST_FINISH_FILTERS[presetId];
      assert.ok(serverFilter && serverFilter.length > 0);
      assert.equal(clientFilter, serverFilter);
    }
  });
});
