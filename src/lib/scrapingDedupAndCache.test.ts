import test from "node:test";
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import {
  getScrapingCacheStatsForTesting,
  handleScrapingRequest,
  resetScrapingCachesForTesting,
} from "../../server/handlers/scrapingHandler";
import { resetSecurityStateForTesting } from "../../server/security";
import type { SafeFetchResponse } from "../../server/safeFetch";

function createMockReqRes(url: string): {
  req: IncomingMessage;
  res: ServerResponse;
  getResult: () => { statusCode: number; json: any };
} {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = "GET";
  req.url = url;
  req.headers = { host: "127.0.0.1:3000" };
  process.nextTick(() => req.push(null));

  const chunks: Buffer[] = [];
  const res = new ServerResponse(req);
  res.setHeader = (() => res) as typeof res.setHeader;
  res.end = ((chunk?: any) => {
    if (chunk !== undefined) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8"));
    }
    return res;
  }) as typeof res.end;

  return {
    req,
    res,
    getResult: () => {
      const text = Buffer.concat(chunks).toString("utf8");
      return {
        statusCode: res.statusCode,
        json: text ? JSON.parse(text) : null,
      };
    },
  };
}

function make402Response(targetUrl: string): SafeFetchResponse {
  return {
    url: targetUrl,
    status: 402,
    statusText: "Payment Required",
    headers: new Headers({ "content-type": "text/html" }),
    body: Buffer.from("<html><body>Abonnement requis</body></html>", "utf8"),
    ok: false,
    text: () => "<html><body>Abonnement requis</body></html>",
    json: () => {
      throw new Error("not json");
    },
  };
}

test("1. Simultaneous and back-to-back 402 scrapes trigger only one upstream fetch and respect 5-min TTL expiry", async () => {
  resetSecurityStateForTesting();
  resetScrapingCachesForTesting();

  let nowMs = 1_700_000_000_000;
  let upstreamCalls = 0;
  let releaseFetch!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });

  const deps = {
    nowFn: () => nowMs,
    canUseWorldNewsExtractFn: () => false,
    fetchUrlFn: async (targetUrl: string) => {
      upstreamCalls++;
      if (upstreamCalls === 1) {
        await gate;
      }
      return make402Response(targetUrl);
    },
  };

  const urlA = "https://www.exemple-presse.fr/article/reforme-2026/?b=2&a=1#section";
  const urlB = "https://www.exemple-presse.fr/article/reforme-2026?a=1&b=2";

  const call1 = createMockReqRes(`/api/scrape-url?url=${encodeURIComponent(urlA)}`);
  const call2 = createMockReqRes(`/api/scrape-url?url=${encodeURIComponent(urlB)}`);

  const p1 = handleScrapingRequest(call1.req, call1.res, deps);
  const p2 = handleScrapingRequest(call2.req, call2.res, deps);

  // Release first upstream request after both calls have entered handler
  await new Promise((r) => setImmediate(r));
  releaseFetch();
  await Promise.all([p1, p2]);

  assert.equal(upstreamCalls, 1, "Simultaneous normalized URLs must deduplicate to 1 upstream fetch");
  assert.equal(call1.getResult().statusCode, 402);
  assert.equal(call2.getResult().statusCode, 402);
  assert.equal(call1.getResult().json.errorCode, "PAYWALL_BLOCKED");
  assert.equal(call2.getResult().json.errorCode, "PAYWALL_BLOCKED");
  assert.equal(getScrapingCacheStatsForTesting().inFlightCount, 0);
  assert.equal(getScrapingCacheStatsForTesting().negativeCacheSize, 1);

  // Back-to-back call within 5-minute TTL hits negative cache
  nowMs += 60 * 1000;
  const call3 = createMockReqRes(`/api/scrape-url?url=${encodeURIComponent(urlB)}`);
  await handleScrapingRequest(call3.req, call3.res, deps);
  assert.equal(upstreamCalls, 1, "Back-to-back call within TTL must hit negative cache");
  assert.equal(call3.getResult().statusCode, 402);
  assert.equal(call3.getResult().json.cached, true);

  // After 5-minute TTL expires, a new upstream fetch occurs
  nowMs += 5 * 60 * 1000;
  const call4 = createMockReqRes(`/api/scrape-url?url=${encodeURIComponent(urlB)}`);
  await handleScrapingRequest(call4.req, call4.res, deps);
  assert.equal(upstreamCalls, 2, "Expired negative cache entry must trigger fresh upstream fetch");
  assert.equal(call4.getResult().statusCode, 402);
  assert.equal(getScrapingCacheStatsForTesting().inFlightCount, 0);
});

test("2. In-flight entry is cleaned up on fetch error and URL query secrets are redacted from logs", async () => {
  resetSecurityStateForTesting();
  resetScrapingCachesForTesting();

  const logged: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };

  try {
    const secretUrl = "https://www.exemple-presse.fr/flux?apikey=SUPER_SECRET_123&token=XYZ";
    const call = createMockReqRes(`/api/scrape-url?url=${encodeURIComponent(secretUrl)}`);
    await handleScrapingRequest(call.req, call.res, {
      fetchUrlFn: async () => {
        throw new Error("network down");
      },
    });
    assert.equal(call.getResult().statusCode, 500);
    assert.equal(getScrapingCacheStatsForTesting().inFlightCount, 0);
    const joined = logged.join("\n");
    assert.ok(!joined.includes("SUPER_SECRET_123"), "Logs must redact URL query API keys");
    assert.ok(!joined.includes("token=XYZ"), "Logs must redact URL query tokens");
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});
