/**
 * AI News Studio — Tests du garde-fou blocklist sur /api/scrape-url.
 *
 * Un domaine exclu de l'ingestion automatisée (AFP Factuel / Le Monde :
 * `factuel.afp.com`, `afp.com`, `afpforum.com`, `lemonde.fr`) ne doit
 * jamais être confié à l'extracteur tiers World News /extract-news, qui
 * ne valide pas l'URL cible (elle n'est qu'un paramètre `?url=` sur
 * `api.worldnewsapi.com`) : l'appel brûlerait du quota World News
 * (HTTP 402 côté extracteur) et contournerait l'interdiction ToS.
 *
 * Le garde-fou vit à quatre endroits de `server/handlers/scrapingHandler.ts` :
 * arrêt immédiat en entrée de `/api/scrape-url`, garde dans
 * `extractArticleWithWorldNews`, et garde à chacun des deux sites
 * d'appel du repli (HTTP 402/403/451, puis contenu local < 200 car.).
 *
 * Vérification locale en attente : `npx tsx --test server/scrapingHandler.extract-guard.test.ts`
 * (avec `STUDIO_ACCESS_TOKEN` non défini ; chaque appel utilise une IP
 * source distincte pour isoler les compteurs de rate-limit).
 */

import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  handleScrapingRequest,
  resetScrapingCachesForTesting,
} from "./handlers/scrapingHandler.ts";
import { SafeFetchError, type SafeFetchResponse } from "./safeFetch.ts";

// Sans jeton configuré, `requireStudioAccessAuth` laisse passer (voir
// `server/security.ts` : `checkStudioAccessAuth` retourne `{ ok: true }`).
delete process.env.STUDIO_ACCESS_TOKEN;

const LONG_EXTRACT_TEXT =
  "Les équipes de secours sont intervenues dans la nuit après les fortes " +
  "pluies qui ont touché la région. Les autorités locales ont ouvert des " +
  "centres d'accueil pour les habitants évacués et annoncé des mesures " +
  "d'aide d'urgence pour les commerces sinistrés par les inondations.";

const LONG_ARTICLE_HTML = `<!doctype html><html><head><title>Un test de dépêche</title>
<meta property="og:title" content="Un test de dépêche"></head><body><article>
<h1>Un test de dépêche</h1>
<p>Les équipes de secours sont intervenues dans la nuit après les fortes pluies qui ont touché la région et provoqué des inondations dans plusieurs quartiers de la ville.</p>
<p>Les autorités locales ont ouvert des centres d'accueil pour les habitants évacués et annoncé des mesures d'aide d'urgence pour les commerces sinistrés par les inondations.</p>
<p>La circulation reste difficile sur les routes départementales, et les services techniques travaillent à rétablir l'électricité dans les foyers encore privés de courant.</p>
</article></body></html>`;

const THIN_HTML = `<!doctype html><html><head><title>Page courte</title></head><body><p>Texte court.</p></body></html>`;

function mockFetchResponse(status: number, bodyText = ""): SafeFetchResponse {
  const body = Buffer.from(bodyText, "utf8");
  return {
    url: "",
    status,
    statusText: status === 200 ? "OK" : `HTTP ${status}`,
    headers: new Headers(),
    body,
    ok: status >= 200 && status < 300,
    text: () => bodyText,
    json: <T = unknown>() => JSON.parse(bodyText) as T,
  } as SafeFetchResponse;
}

let ipCounter = 0;

async function callScrape(
  targetUrl: string,
  deps: Parameters<typeof handleScrapingRequest>[2]
): Promise<{
  handled: boolean;
  status: number;
  body: Record<string, unknown>;
}> {
  let resolveBody!: (body: string) => void;
  const bodyPromise = new Promise<string>((resolve) => {
    resolveBody = resolve;
  });
  const res = {
    headersSent: false,
    statusCode: 200,
    setHeader(_name: string, _value: string) {},
    end(body: string) {
      resolveBody(body);
    },
  } as unknown as ServerResponse;
  const req = {
    url: `/api/scrape-url?url=${encodeURIComponent(targetUrl)}`,
    method: "GET",
    headers: {},
    // Une IP distincte par appel : le rate-limit `news-scrape` est par IP.
    socket: { remoteAddress: `127.0.0.${101 + (ipCounter++ % 100)}` },
  } as unknown as IncomingMessage;
  const handled = await handleScrapingRequest(req, res, deps);
  const rawBody = await bodyPromise;
  return { handled, status: res.statusCode, body: JSON.parse(rawBody) as Record<string, unknown> };
}

describe("Garde-fou blocklist — /extract-news ne voit jamais un domaine exclu", () => {
  beforeEach(() => {
    resetScrapingCachesForTesting();
  });

  it("une erreur BLOCKED_INGESTION_HOST arrête immédiatement, sans fetch ni extract", async () => {
    for (const targetUrl of [
      "https://www.lemonde.fr/article-test-1",
      "https://factuel.afp.com/article-test-1",
      "https://www.afp.com/fr/article-test-1",
      "https://www.afpforum.com/article-test-1",
    ]) {
      let fetchCalls = 0;
      let extractCalls = 0;
      const result = await callScrape(targetUrl, {
        fetchUrlFn: async () => {
          fetchCalls++;
          throw new SafeFetchError(
            "Domaine exclu de l’ingestion automatisée (AFP Factuel / Le Monde : référence humaine uniquement).",
            403,
            "BLOCKED_INGESTION_HOST"
          );
        },
        canUseWorldNewsExtractFn: () => true,
        worldNewsExtractFn: async () => {
          extractCalls++;
          return { ok: true, text: LONG_EXTRACT_TEXT };
        },
      });
      assert.equal(result.handled, true, targetUrl);
      assert.equal(result.status, 403, targetUrl);
      assert.match(String(result.body.error), /Domaine exclu/, targetUrl);
      // Arrêt immédiat : le fetch n'est même pas tenté.
      assert.equal(fetchCalls, 0, targetUrl);
      assert.equal(extractCalls, 0, targetUrl);
    }
  });

  it("un domaine exclu qui renverrait HTTP 402 n'atteint pas /extract-news (site A)", async () => {
    let fetchCalls = 0;
    let extractCalls = 0;
    const result = await callScrape("https://www.lemonde.fr/article-test-402", {
      fetchUrlFn: async () => {
        fetchCalls++;
        return mockFetchResponse(402);
      },
      canUseWorldNewsExtractFn: () => true,
      worldNewsExtractFn: async () => {
        extractCalls++;
        return { ok: true, text: LONG_EXTRACT_TEXT };
      },
    });
    assert.equal(result.handled, true);
    assert.equal(result.status, 403);
    assert.match(String(result.body.error), /Domaine exclu/);
    assert.equal(fetchCalls, 0);
    assert.equal(extractCalls, 0);
  });

  it("un domaine exclu à contenu local mince n'atteint pas /extract-news (site B)", async () => {
    let fetchCalls = 0;
    let extractCalls = 0;
    const result = await callScrape("https://www.lemonde.fr/article-test-mince", {
      fetchUrlFn: async () => {
        fetchCalls++;
        return mockFetchResponse(200, THIN_HTML);
      },
      canUseWorldNewsExtractFn: () => true,
      worldNewsExtractFn: async () => {
        extractCalls++;
        return { ok: true, text: LONG_EXTRACT_TEXT };
      },
    });
    assert.equal(result.handled, true);
    assert.equal(result.status, 403);
    assert.match(String(result.body.error), /Domaine exclu/);
    assert.equal(fetchCalls, 0);
    assert.equal(extractCalls, 0);
  });

  it("une erreur SSRF ordinaire se comporte comme avant (fetch tenté, pas d'extract)", async () => {
    let fetchCalls = 0;
    let extractCalls = 0;
    const result = await callScrape("https://www.franceinfo.fr/article-test-ssrf", {
      fetchUrlFn: async () => {
        fetchCalls++;
        throw new SafeFetchError("Hôte local ou interne non autorisé.", 403, "FORBIDDEN_HOST");
      },
      canUseWorldNewsExtractFn: () => true,
      worldNewsExtractFn: async () => {
        extractCalls++;
        return { ok: true, text: LONG_EXTRACT_TEXT };
      },
    });
    assert.equal(result.handled, true);
    assert.equal(result.status, 403);
    assert.match(String(result.body.error), /Hôte local/);
    assert.equal(fetchCalls, 1);
    assert.equal(extractCalls, 0);
  });

  it("un fetch normal se comporte comme avant (readability, pas d'extract)", async () => {
    let fetchCalls = 0;
    let extractCalls = 0;
    const result = await callScrape("https://www.franceinfo.fr/article-test-normal", {
      fetchUrlFn: async () => {
        fetchCalls++;
        return mockFetchResponse(200, LONG_ARTICLE_HTML);
      },
      canUseWorldNewsExtractFn: () => true,
      worldNewsExtractFn: async () => {
        extractCalls++;
        return { ok: true, text: LONG_EXTRACT_TEXT };
      },
    });
    assert.equal(result.handled, true);
    assert.equal(result.status, 200);
    assert.equal(result.body.extractionMethod, "readability");
    assert.ok(String(result.body.content).length >= 200);
    assert.equal(fetchCalls, 1);
    assert.equal(extractCalls, 0);
  });

  it("le repli /extract-news fonctionne toujours pour un domaine autorisé (site A)", async () => {
    let fetchCalls = 0;
    let extractCalls = 0;
    const result = await callScrape("https://www.franceinfo.fr/article-test-paywall", {
      fetchUrlFn: async () => {
        fetchCalls++;
        return mockFetchResponse(403);
      },
      canUseWorldNewsExtractFn: () => true,
      worldNewsExtractFn: async () => {
        extractCalls++;
        return { ok: true, text: LONG_EXTRACT_TEXT, title: "Titre extrait" };
      },
    });
    assert.equal(result.handled, true);
    assert.equal(result.status, 200);
    assert.equal(result.body.extractionMethod, "worldnews-extract");
    assert.equal(fetchCalls, 1);
    assert.equal(extractCalls, 1);
  });
});
