import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { createAppServer } from "../../server.ts";
import {
  GDELT_DEFAULT_MAX_RECORDS,
  GDELT_REQUEST_TIMEOUT_MS,
  GDELT_RETRY_DELAY_MS,
  buildGdeltDocUrl,
  fetchGdeltCoverageContext,
  fetchWithValidatedRedirects,
  resetGdeltCacheForTesting,
} from "../../server/handlers/scrapingHandler.ts";
import { SafeFetchError } from "../../server/safeFetch.ts";
import { generateScriptFromCombinedResearch } from "@/lib/articleGenerator";
import {
  evaluateEditionGate,
  evaluateScriptGenerationReadiness,
  validateExportExecution,
} from "@/lib/editorialGate";
import { applySegmentLicenseCertification } from "@/lib/renderedMedia";
import { applyTabEditorialStatus } from "@/lib/storage";
import type { Tab, TranscriptDossier } from "@/types";

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function makeServer(cwd: string): Promise<{ server: http.Server; baseUrl: string }> {
  const server = createAppServer({ distDir: path.join(cwd, "dist"), cwd });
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
  resetGdeltCacheForTesting();
});

describe("GDELT Context Timeout, Bounded Params, Retry & Non-Blocking Fallback", () => {
  it("configures 22_000 ms GDELT timeout, 1_000 ms retry delay, bounded timespan=7d & maxrecords=10, and per-request timeoutMs override in fetchWithValidatedRedirects", async () => {
    assert.equal(GDELT_REQUEST_TIMEOUT_MS, 22_000);
    assert.equal(GDELT_RETRY_DELAY_MS, 1_000);
    assert.equal(GDELT_DEFAULT_MAX_RECORDS, 10);

    const defaultUrl = buildGdeltDocUrl({ query: "transition énergétique" });
    assert.equal(defaultUrl.searchParams.get("timespan"), "7d");
    assert.equal(defaultUrl.searchParams.get("maxrecords"), "10");
    assert.equal(defaultUrl.searchParams.get("mode"), "timelinevol");
    assert.equal(defaultUrl.searchParams.get("format"), "json");

    const customUrl = buildGdeltDocUrl({
      query: "inflation",
      timespan: "30d",
      mode: "timelinetone",
      maxRecords: 25,
    });
    assert.equal(customUrl.searchParams.get("timespan"), "30d");
    assert.equal(customUrl.searchParams.get("maxrecords"), "25");
    assert.equal(customUrl.searchParams.get("mode"), "timelinetone");

    // Verify fetchWithValidatedRedirects enforces explicit per-request timeoutMs override
    await assert.rejects(
      () =>
        fetchWithValidatedRedirects("https://api.gdeltproject.org/api/v2/doc/doc?query=test", {
          timeoutMs: 120,
          lookupImpl: publicLookup,
          fetchImpl: ((_input: RequestInfo | URL, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
              const keepAlive = setTimeout(() => {
                reject(new Error("Expected AbortSignal.timeout(120) to abort before 1000ms"));
              }, 1000);
              init?.signal?.addEventListener(
                "abort",
                () => {
                  clearTimeout(keepAlive);
                  reject(
                    init.signal?.reason instanceof Error
                      ? init.signal.reason
                      : new DOMException("The operation was aborted due to timeout", "TimeoutError")
                  );
                },
                { once: true }
              );
            })) as typeof fetch,
        }),
      (err: unknown) => err instanceof SafeFetchError && err.code === "TIMEOUT" && err.statusCode === 504
    );

    // P0-2 SSRF redirect protection remains enforced with timeoutMs override
    await assert.rejects(
      () =>
        fetchWithValidatedRedirects("https://api.gdeltproject.org/api/v2/doc/doc?query=test", {
          timeoutMs: 22_000,
          lookupImpl: publicLookup,
          fetchImpl: (async () =>
            new Response(null, {
              status: 302,
              headers: { location: "http://169.254.169.254/latest/meta-data/" },
            })) as typeof fetch,
        }),
      (err: unknown) => err instanceof SafeFetchError && err.statusCode === 403
    );
  });

  it("retries once after 1_000 ms on transient TimeoutError and HTTP 429 and succeeds on second attempt", async () => {
    const attemptTimes: number[] = [];
    const seenUrls: string[] = [];

    const timeoutRetryResult = await fetchGdeltCoverageContext({
      query: "énergie nucléaire",
      minIntervalMs: 0,
      lookupImpl: publicLookup,
      fetchImpl: (async (input: RequestInfo | URL) => {
        attemptTimes.push(Date.now());
        seenUrls.push(String(input));
        if (attemptTimes.length === 1) {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }
        return new Response(
          JSON.stringify({
            timeline: [
              {
                series: "Volume Intensity",
                data: [
                  { date: "20261201T000000Z", value: 1.5 },
                  { date: "20261202T000000Z", value: 2.75 },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch,
    });

    assert.equal(timeoutRetryResult.success, true);
    assert.equal(timeoutRetryResult.degraded, false);
    assert.equal(timeoutRetryResult.points.length, 2);
    assert.equal(attemptTimes.length, 2);
    assert.ok(
      attemptTimes[1] - attemptTimes[0] >= 950,
      `Expected >=1000ms retry delay, got ${attemptTimes[1] - attemptTimes[0]}ms`
    );
    const parsedOutbound = new URL(seenUrls[0]);
    assert.equal(parsedOutbound.searchParams.get("timespan"), "7d");
    assert.equal(parsedOutbound.searchParams.get("maxrecords"), "10");

    // Also verify HTTP 429 transient retry succeeds on second attempt
    let rateAttempts = 0;
    const rateRetryResult = await fetchGdeltCoverageContext({
      query: "commerce extérieur",
      minIntervalMs: 0,
      retryDelayMs: 25,
      lookupImpl: publicLookup,
      fetchImpl: (async () => {
        rateAttempts += 1;
        if (rateAttempts === 1) {
          return new Response("Rate limit", { status: 429 });
        }
        return new Response(
          JSON.stringify({
            timeline: [
              {
                series: "Volume Intensity",
                data: [{ date: "20261203T000000Z", value: 3.2 }],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch,
    });

    assert.equal(rateRetryResult.success, true);
    assert.equal(rateAttempts, 2);
    assert.equal(rateRetryResult.points.length, 1);
  });

  it("degrades gracefully without blocking RSS + YouTube draft generation or production approval when GDELT persistently times out", async () => {
    let callCount = 0;
    const degraded = await fetchGdeltCoverageContext({
      query: "budget européen",
      minIntervalMs: 0,
      retryDelayMs: 20,
      lookupImpl: publicLookup,
      fetchImpl: (async () => {
        callCount += 1;
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }) as typeof fetch,
    });

    assert.equal(callCount, 2);
    assert.equal(degraded.success, false);
    assert.equal(degraded.degraded, true);
    assert.deepEqual(degraded.points, []);
    assert.match(degraded.error || "", /Contexte GDELT indisponible/);

    // Verify HTTP endpoint /api/news/gdelt-context also returns HTTP 200 graceful fallback on timeout
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "gdelt-fallback-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    const { server, baseUrl } = await makeServer(tmpDir);
    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const urlStr = typeof input === "string" ? input : String(input);
        if (urlStr.startsWith("http://127.0.0.1:")) {
          return prevFetch(input, init);
        }
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }) as typeof fetch;

      const res = await prevFetch(
        `${baseUrl}/api/news/gdelt-context?query=climat&timeoutMs=1200`
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        success: boolean;
        degraded: boolean;
        points: unknown[];
        error?: string;
      };
      assert.equal(body.success, false);
      assert.equal(body.degraded, true);
      assert.deepEqual(body.points, []);
    } finally {
      globalThis.fetch = prevFetch;
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }

    // Verify RSS + YouTube draft generation and independent-source production approval remain unblocked
    const youtubeDossier: TranscriptDossier = {
      videoId: "yt-gdelt-1",
      title: "Débat budgétaire européen",
      channelTitle: "Chaîne Parlementaire",
      watchUrl: "https://www.youtube.com/watch?v=yt-gdelt-1",
      publishedAt: "2026-12-02T12:00:00Z",
      language: "fr",
      sourceKind: "srt",
      fullText:
        "Le Conseil européen examine une enveloppe de 12 milliards d'euros pour les réseaux électriques.",
      reviewed: true,
      claims: [
        {
          id: "c-1",
          claimText:
            "Le Conseil européen examine une enveloppe de 12 milliards d'euros pour les réseaux électriques.",
          speaker: "Chaîne Parlementaire",
          resolution: {
            status: "verified",
            materialToCentralClaim: true,
            contradictsVerifiedSource: false,
            reason: "Confirmé par Le Monde et Vie-publique.fr.",
            sourceRef: "https://www.lemonde.fr/economie/article/2026/12/03/reseaux-budget.html",
          },
        },
      ],
      claimsRequiringVerification: [],
      directQuotes: [],
      opinions: [],
    };

    const readyTab: Tab = {
      storyId: "story-gdelt-independent",
      articleUrl: "https://www.lemonde.fr/economie/article/2026/12/03/reseaux-budget.html",
      projectId: "story-gdelt-independent",
      editorialStatus: "under_review",
      accessStatus: "readable",
      youtubeDossier,
      researchState: { dossierReviewed: true },
      originalArticle: {
        title: "Les États membres négocient le budget des réseaux",
        publisher: "Le Monde",
        pubdate: "2026-12-03T08:00:00Z",
        url: "https://www.lemonde.fr/economie/article/2026/12/03/reseaux-budget.html",
        content:
          "Les ministres européens de l'énergie ont discuté d'une enveloppe de 12 milliards d'euros pour moderniser les interconnexions transfrontalières d'ici 2030.",
        importedAt: "2026-12-03T08:05:00Z",
      },
      externalSources: [
        {
          id: "ext-1",
          sourceKind: "rss",
          title: "Investissements prioritaires pour le réseau européen",
          url: "https://www.vie-publique.fr/en-bref/2026-reseaux-electriques",
          publisher: "Vie-publique.fr",
          excerpt:
            "La feuille de route prévoit le financement de nouvelles interconnexions transfrontalières d'ici 2030.",
          verified: true,
        },
      ],
      sourceMetadata: {
        accessStatus: "readable",
        independentSourceCount: 2,
        sourceTitle: "Les États membres négocient le budget des réseaux",
        sourceUrl: "https://www.lemonde.fr/economie/article/2026/12/03/reseaux-budget.html",
        facts: [
          {
            fact: "Le Conseil européen examine une enveloppe de 12 milliards d'euros pour les réseaux électriques.",
          },
        ],
      },
      manuscript: {
        meta: {
          title: "Budget des réseaux électriques européens",
        },
        segments: [],
        media: [],
      },
    };

    const readiness = evaluateScriptGenerationReadiness(readyTab);
    assert.equal(readiness.canGenerate, true);

    const generated = await generateScriptFromCombinedResearch(readyTab);
    const segs = generated.tab.manuscript?.segments || [];
    assert.ok(segs.length >= 2);
    for (const seg of segs) {
      assert.doesNotMatch(
        seg.text || "",
        /Information vérifiée par la rédaction|Les autorités poursuivent|Les autorités maintiennent|ces éléments restent encadrés par les vérifications officielles|Les sources disponibles ne précisent pas|Contexte limité aux éléments immédiatement confirmés/i
      );
    }

    const postGenReadiness = evaluateScriptGenerationReadiness(generated.tab);
    assert.equal(postGenReadiness.canGenerate, true);

    const certifiedSegments = (generated.tab.manuscript?.segments || []).map((seg) =>
      applySegmentLicenseCertification(seg, true, "Éditeur").segment
    );
    const tabForApproval: Tab = {
      ...generated.tab,
      scriptProvenance: generated.tab.scriptProvenance
        ? {
            ...generated.tab.scriptProvenance,
            externalSourcesFingerprint: postGenReadiness.externalSourcesFingerprint,
            dossierFingerprint: postGenReadiness.dossierFingerprint,
            combinedFingerprint: postGenReadiness.combinedFingerprint,
          }
        : undefined,
      manuscript: {
        ...generated.tab.manuscript,
        segments: certifiedSegments,
      },
    };

    const approvedTabs = applyTabEditorialStatus(
      [tabForApproval],
      "story-gdelt-independent",
      "approved",
      "Validé sans dépendance GDELT"
    );
    const gate = evaluateEditionGate(approvedTabs);
    assert.equal(gate.canExport, true, gate.blockingReasons.join("; "));
    const exportCheck = validateExportExecution({
      tabs: approvedTabs,
      exportType: "Vertical",
    });
    assert.equal(exportCheck.allowed, true, exportCheck.errorMessage);
  });
});
