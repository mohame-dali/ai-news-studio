import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { assembleDailyEdition } from "@/lib/editionBuilder";
import { verifyScriptAgainstSource } from "@/lib/editorialVerifier";
import { automaticRanking, groupNews } from "@/lib/newsroom";
import {
  analyzeClusterIndependence,
  detectPaywallSignals,
  normalizeCanonicalPublisher,
} from "@/lib/sourceIntelligence";
import { fallbackRanking } from "@/services/ollamaClient";
import type { NewsGroupItem, RankedNewsItem, SegmentType } from "@/types";
import { createAppServer } from "../../server.ts";
import {
  groupSimilarNews,
  resetNewsDiscoveryCachesForTesting,
  type RawNewsItem,
} from "../../server/handlers/scrapingHandler.ts";

const originalFetch = globalThis.fetch;
const savedWorldNewsKey = process.env.WORLD_NEWS_API_KEY;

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

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetNewsDiscoveryCachesForTesting();
  if (savedWorldNewsKey === undefined) {
    delete process.env.WORLD_NEWS_API_KEY;
  } else {
    process.env.WORLD_NEWS_API_KEY = savedWorldNewsKey;
  }
});

describe("P1-A Source Depth, Source Independence & French Editorial Intelligence", () => {
  it("1. Classifies paywalled URLs and subscriber-only HTTP 200 HTML strictly as 'paywalled' with zero bypass, and marks official .gouv.fr/.europa.eu sources as 'official'", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p1a-paywall-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    delete process.env.WORLD_NEWS_API_KEY;

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith("http://127.0.0.1:")) {
        return originalFetch(input, init);
      }
      if (urlStr === "https://example.com/abonnes-403") {
        return new Response("Forbidden", { status: 403 });
      }
      if (urlStr === "https://example.com/abonnes-200-jsonld") {
        return new Response(
          `<html><head>
            <meta property="og:title" content="Réforme énergétique 2026" />
            <meta property="article:content_tier" content="locked" />
            <script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script>
          </head><body><article><p>Cet article est réservé aux abonnés. Abonnez-vous pour lire la suite de cette enquête économique nationale.</p></article></body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }
      if (urlStr === "https://www.vie-publique.fr/loi-finances-2026") {
        return new Response(
          `<html><head><meta property="og:title" content="Loi de finances 2026" /></head>
          <body><article>
            <p>La loi de finances pour 2026 fixe les objectifs budgétaires de l'État et prévoit une enveloppe de 12 milliards d'euros pour la transition écologique.</p>
            <p>Les collectivités territoriales recevront une dotation globale de fonctionnement revalorisée selon les chiffres publiés par la direction générale du Trésor et l'INSEE.</p>
          </article></body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const { server, baseUrl } = await makeServer(tmpDir, { fetchImpl: mockFetch });
    try {
      const res403 = await originalFetch(
        `${baseUrl}/api/scrape-url?url=${encodeURIComponent("https://example.com/abonnes-403")}`
      );
      const data403 = await res403.json();
      assert.equal(res403.status, 403);
      assert.equal(data403.ok, false);
      assert.equal(data403.errorCode, "PAYWALL_BLOCKED");
      assert.equal(data403.accessStatus, "paywalled");
      assert.equal(data403.isPaywalled, true);

      const res200Paywall = await originalFetch(
        `${baseUrl}/api/scrape-url?url=${encodeURIComponent("https://example.com/abonnes-200-jsonld")}`
      );
      const data200Paywall = await res200Paywall.json();
      assert.equal(res200Paywall.status, 403);
      assert.equal(data200Paywall.ok, false);
      assert.equal(data200Paywall.errorCode, "PAYWALL_BLOCKED");
      assert.equal(data200Paywall.accessStatus, "paywalled");
      assert.equal(data200Paywall.isPaywalled, true);

      const resOfficial = await originalFetch(
        `${baseUrl}/api/scrape-url?url=${encodeURIComponent("https://www.vie-publique.fr/loi-finances-2026")}`
      );
      const dataOfficial = await resOfficial.json();
      assert.equal(resOfficial.status, 200);
      assert.equal(dataOfficial.ok, true);
      assert.equal(dataOfficial.accessStatus, "official");
      assert.equal(dataOfficial.isPaywalled, false);
      assert.equal(dataOfficial.sourceTier, "official");
    } finally {
      await closeServer(server);
    }

    // Direct signal check on French subscriber wall copy
    const signal = detectPaywallSignals({
      status: 200,
      extractedText: "Déjà abonné ? Connectez-vous pour lire la suite.",
      url: "https://www.lemonde.fr/article-abonne",
    });
    assert.equal(signal.isPaywalled, true);
    assert.equal(signal.accessStatus, "paywalled");
  });

  it("2. Deduplicates multi-feed same-publisher articles, strips aggregator/wire echoes from independentSourceCount, and rewards official sources", () => {
    assert.equal(
      normalizeCanonicalPublisher("Le Monde (La Une)", "https://www.lemonde.fr/politique/article.html"),
      "lemonde"
    );
    assert.equal(
      normalizeCanonicalPublisher("Le Monde Économie", "https://www.lemonde.fr/economie/article.html"),
      "lemonde"
    );
    assert.equal(
      normalizeCanonicalPublisher("Google Actualités France", "https://news.google.com/rss/articles/abc"),
      "google-news"
    );

    // Same publisher across 2 feeds + aggregator -> independentSourceCount must remain 1, representative non-aggregator
    const samePublisherCluster: RawNewsItem[] = [
      {
        id: "gn-1",
        title: "Budget 2026 : l'Assemblée examine les mesures fiscales",
        link: "https://news.google.com/rss/articles/budget-2026",
        pubDate: "2026-12-01T08:00:00Z",
        source: "Google Actualités France",
        sourceId: "google-news-fr",
        sourceProvider: "rss",
        region: "economie",
        category: "economie",
      },
      {
        id: "lm-une",
        title: "Budget 2026 : l'Assemblée examine les mesures fiscales",
        link: "https://www.lemonde.fr/politique/budget-2026.html",
        pubDate: "2026-12-01T08:15:00Z",
        source: "Le Monde (La Une)",
        sourceId: "lemonde-une",
        sourceProvider: "rss",
        region: "france",
        category: "france",
      },
      {
        id: "lm-eco",
        title: "Budget 2026 : l'Assemblée examine les mesures fiscales clés",
        link: "https://www.lemonde.fr/economie/budget-2026.html",
        pubDate: "2026-12-01T08:20:00Z",
        source: "Le Monde Économie",
        sourceId: "lemonde-economie",
        sourceProvider: "rss",
        region: "economie",
        category: "economie",
      },
    ];

    const groupedSame = groupSimilarNews(samePublisherCluster, 0.4);
    assert.equal(groupedSame.length, 1);
    assert.equal(groupedSame[0].independentSourceCount, 1);
    assert.ok(!groupedSame[0].link.includes("news.google.com"));

    // Wire echo from AFP + official source + independent press
    const multiClusterAnalysis = analyzeClusterIndependence([
      {
        title: "Transition énergétique : publication du décret 2026",
        link: "https://www.vie-publique.fr/decret-transition-2026",
        source: "Vie-publique.fr (Institutionnel)",
        sourceId: "vie-publique-actualites",
        pubDate: "2026-12-01T09:00:00Z",
        sourceTier: "official",
      },
      {
        title: "Transition énergétique : le décret entre en application",
        link: "https://www.francetvinfo.fr/economie/transition-2026.html",
        source: "franceinfo Éco / Conso",
        sourceId: "franceinfo-economie",
        pubDate: "2026-12-01T09:10:00Z",
      },
      {
        title: "Transition énergétique : publication du décret 2026 (AFP)",
        link: "https://www.bfmtv.com/economie/decret-afp.html",
        source: "BFM Économie",
        sourceId: "bfmtv-economie",
        pubDate: "2026-12-01T09:12:00Z",
      },
    ]);

    assert.equal(multiClusterAnalysis.hasOfficialSource, true);
    assert.equal(multiClusterAnalysis.accessStatus, "official");
    assert.equal(multiClusterAnalysis.independentSourceCount, 2);
    assert.equal(multiClusterAnalysis.wireEchoCount, 1);

    // Client-side groupNews + automaticRanking + fallbackRanking prefer independent+official over paywalled single source
    const clientItems: NewsGroupItem[] = [
      {
        id: "paywall-only",
        title: "Analyse exclusive réservée aux abonnés",
        link: "https://www.exemple-payant.fr/exclusif",
        source: "Presse Abonnés",
        sourceId: "payant",
        pubDate: new Date().toISOString(),
        region: "france",
        category: "france",
        relatedSources: ["Presse Abonnés"],
        sourceCount: 1,
        independentSourceCount: 1,
        isPaywalled: true,
        accessStatus: "paywalled",
      },
      {
        id: "official-multi",
        title: "Plan national de sobriété hydrique adopté",
        link: "https://www.vie-publique.fr/plan-eau",
        source: "Vie-publique.fr",
        sourceId: "vie-publique-actualites",
        pubDate: new Date().toISOString(),
        region: "france",
        category: "france",
        relatedSources: ["Vie-publique.fr", "franceinfo"],
        sourceCount: 2,
        independentSourceCount: 2,
        hasOfficialSource: true,
        accessStatus: "official",
      },
    ];

    const groupedClient = groupNews(clientItems);
    assert.equal(groupedClient.length, 2);
    const autoRanked = automaticRanking(groupedClient);
    assert.equal(autoRanked[0].id, "official-multi");
    const fallbackRanked = fallbackRanking(groupedClient);
    assert.equal(fallbackRanked.items[0].id, "official-multi");
  });

  it("3. Switches to readable non-paywalled cluster alternative in editionBuilder and verifies French spaced numbers, ordinals & acronyms", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p1a-edition-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    delete process.env.WORLD_NEWS_API_KEY;

    const upstreamMockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === "https://example.com/payant-article") {
        return new Response("Forbidden", { status: 403 });
      }
      if (urlStr === "https://www.francetvinfo.fr/pouvoir-achat-2026.html") {
        return new Response(
          `<html><head><meta property="og:title" content="Pouvoir d'achat : hausse de 1 500 €" /></head>
          <body><article>
            <p>Selon l'INSEE, le dispositif public représente 1 500 euros par foyer bénéficiaire dès le 1er janvier 2026 sur l'ensemble du territoire.</p>
            <p>La mesure concerne 3,5 millions de ménages et s'accompagne d'un suivi mensuel publié par les services économiques de Bercy.</p>
          </article></body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }
      if (urlStr.startsWith("http://127.0.0.1:")) {
        return originalFetch(input, init);
      }
      return new Response("Not Found", { status: 404 });
    };

    const { server, baseUrl } = await makeServer(tmpDir, { fetchImpl: upstreamMockFetch as typeof fetch });
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.startsWith("/")) {
          return originalFetch(`${baseUrl}${urlStr}`, init);
        }
        return upstreamMockFetch(input, init);
      }) as typeof fetch;

      const story: RankedNewsItem = {
        id: "story-alt-cluster",
        title: "Pouvoir d'achat : hausse de 1 500 €",
        link: "https://example.com/payant-article",
        source: "Journal Payant",
        sourceId: "payant",
        pubDate: "2026-12-01T10:00:00Z",
        region: "economie",
        category: "economie",
        relatedSources: ["Journal Payant", "franceinfo"],
        sourceCount: 2,
        independentSourceCount: 2,
        score: 8.5,
        reason: "Corroboré par 2 médias indépendants.",
        isAiRanked: false,
        clusterArticles: [
          {
            title: "Pouvoir d'achat : hausse de 1 500 €",
            link: "https://example.com/payant-article",
            source: "Journal Payant",
            pubDate: "2026-12-01T10:00:00Z",
            isPaywalled: true,
            accessStatus: "paywalled",
          },
          {
            title: "Pouvoir d'achat : 1 500 euros dès le 1er janvier",
            link: "https://www.francetvinfo.fr/pouvoir-achat-2026.html",
            source: "franceinfo",
            pubDate: "2026-12-01T10:05:00Z",
            accessStatus: "readable",
          },
        ],
      };

      let capturedUrl: string | undefined;
      let capturedAccessStatus: string | undefined;
      await assembleDailyEdition({
        stories: [story],
        generateStory: async (_s, cfg, _i, _t, opts) => {
          capturedUrl = opts?.overrideArticle?.url;
          capturedAccessStatus = opts?.overrideArticle?.accessStatus;
          return {
            projectId: "proj-alt",
            manuscript: {
              meta: { title: opts?.overrideArticle?.title || story.title, audio: { src: "/assets/voice-sample.wav" } },
              segments: [
                {
                  id: "seg-1",
                  type: "segment",
                  mood: "neutral",
                  style: "bottom",
                  cameraMovement: "zoom-in",
                  text: "Selon l'INSEE, l'aide atteint 1 500 euros dès le 1er janvier.",
                  texts: [
                    {
                      type: "text",
                      line_id: 1,
                      text: "Selon l'INSEE, l'aide atteint 1 500 euros dès le 1er janvier.",
                      displayText: "Selon l'INSEE, l'aide atteint 1 500 euros dès le 1er janvier.",
                      who: "default",
                      start: 0,
                      end: 4,
                    },
                  ],
                  start: 0,
                  end: 4,
                },
              ],
              media: [],
            },
            sourceArticle: {
              title: story.title,
              content: opts?.overrideArticle?.content || "",
              url: capturedUrl,
              accessStatus: opts?.overrideArticle?.accessStatus,
            },
          };
        },
      });

      assert.equal(capturedUrl, "https://www.francetvinfo.fr/pouvoir-achat-2026.html");
      assert.equal(capturedAccessStatus, "readable");
    } finally {
      await closeServer(server);
    }

    // French editorial verifier: spaced thousands (1 500 <-> 1500), decimal commas, ordinals & acronyms
    const okSegments: SegmentType[] = [
      {
        id: "verif-ok",
        type: "segment",
        mood: "neutral",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: "Selon l'INSEE, 1 500 euros bénéficient à 3.5 millions de foyers dès le 1er janvier.",
        texts: [],
        start: 0,
        end: 4,
      },
    ];
    const cleanReport = verifyScriptAgainstSource(okSegments, {
      title: "Pouvoir d'achat",
      content: "D'après l'INSEE, le gain atteint 1500 euros pour 3,5 millions de foyers dès le 1er janvier.",
    });
    assert.equal(cleanReport.totalAlerts, 0);

    const flaggedSegments: SegmentType[] = [
      {
        id: "verif-flag",
        type: "segment",
        mood: "neutral",
        style: "bottom",
        cameraMovement: "zoom-in",
        text: "La BCE prévoit 9 999 euros dès le 3ème trimestre.",
        texts: [],
        start: 0,
        end: 4,
      },
    ];
    const flaggedReport = verifyScriptAgainstSource(flaggedSegments, {
      title: "Pouvoir d'achat",
      content: "D'après l'INSEE, le gain atteint 1500 euros pour 3,5 millions de foyers dès le 1er janvier.",
    });
    assert.ok(flaggedReport.alerts.some((a) => a.term === "BCE" && a.category === "entite"));
    assert.ok(flaggedReport.alerts.some((a) => a.term.includes("9 999") && a.category === "chiffre"));
  });
});
