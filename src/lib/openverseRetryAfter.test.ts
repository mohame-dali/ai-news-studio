/**
 * AI News Studio — Openverse 429 / Retry-After + cache de recherche.
 *
 * Couvre le correctif « Issue 4 » (Milestone 2) dans
 * `server/handlers/mediaHandler.ts` :
 *  - `parseOpenverseRetryAfterMs` : secondes, date HTTP, en-tête absent ou
 *    invalide, plafond 24 h ;
 *  - 429 avec `retry-after: 84208` → refroidissement ≈ 23,4 h (et non 60 s),
 *    sans nouvel appel amont tant que le cooldown est actif ;
 *  - 429 sans en-tête (ou en-tête invalide) → repli sur 60 s ;
 *  - cache de recherche (Map + TTL) : hit, miss, TTL positif 15 min,
 *    TTL négatif 30 s.
 *
 * Exécution : `npx tsx --test src/lib/openverseRetryAfter.test.ts`
 * (aussi couvert par `npm test`).
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  OPENVERSE_COOLDOWN_MS,
  OPENVERSE_MAX_RETRY_AFTER_MS,
  getOpenverseCooldownRemainingSec,
  isOpenverseCooldownActive,
  parseOpenverseRetryAfterMs,
  resetMediaProviderCachesForTesting,
  searchOpenverseServer,
} from "../../server/handlers/mediaHandler.ts";

const publicLookup = (async () => [
  { address: "93.184.216.34", family: 4 },
]) as unknown as NonNullable<
  Parameters<typeof searchOpenverseServer>[2]
>["lookupImpl"];

function openverseBody(items: Array<Record<string, unknown>>): string {
  return JSON.stringify({ results: items });
}

function oneImage(id: string): Record<string, unknown> {
  return {
    id,
    url: `https://example.com/${id}.jpg`,
    foreign_landing_url: `https://example.com/landing/${id}`,
    thumbnail: `https://example.com/${id}-thumb.jpg`,
    creator: "Photographe Test",
    creator_url: "https://example.com/auteur",
    license: "by",
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    title: `Image ${id}`,
    width: 1200,
    height: 800,
    source: "flickr",
    category: "photograph",
    tags: [{ name: "test" }],
  };
}

function makeCountingFetch(
  respond: (callIndex: number, url: string) => Response
): { fetchImpl: typeof fetch; calls: () => number } {
  let count = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    count += 1;
    return respond(count, String(input));
  }) as typeof fetch;
  return { fetchImpl, calls: () => count };
}

describe("Openverse — Retry-After (429) et cache de recherche", () => {
  beforeEach(() => {
    resetMediaProviderCachesForTesting();
  });
  afterEach(() => {
    resetMediaProviderCachesForTesting();
  });

  describe("parseOpenverseRetryAfterMs (seam pure, testable sans réseau)", () => {
    it("parse un délai en secondes", () => {
      assert.equal(parseOpenverseRetryAfterMs("120"), 120_000);
      assert.equal(parseOpenverseRetryAfterMs("84208"), 84_208_000);
      assert.equal(parseOpenverseRetryAfterMs("  45  "), 45_000);
      assert.equal(parseOpenverseRetryAfterMs("0"), 0);
      assert.equal(parseOpenverseRetryAfterMs("1.5"), 1_500);
    });

    it("parse une date HTTP future, rejette une date passée", () => {
      const nowMs = 1_800_000_000_000;
      const future = new Date(nowMs + 5_000).toUTCString();
      const parsed = parseOpenverseRetryAfterMs(future, nowMs);
      assert.ok(parsed !== null && parsed >= 4_000 && parsed <= 5_000);
      const past = new Date(nowMs - 1_000).toUTCString();
      assert.equal(parseOpenverseRetryAfterMs(past, nowMs), null);
    });

    it("retourne null si l'en-tête est absent ou invalide", () => {
      assert.equal(parseOpenverseRetryAfterMs(null), null);
      assert.equal(parseOpenverseRetryAfterMs(undefined), null);
      assert.equal(parseOpenverseRetryAfterMs(""), null);
      assert.equal(parseOpenverseRetryAfterMs("   "), null);
      assert.equal(parseOpenverseRetryAfterMs("abc"), null);
      assert.equal(parseOpenverseRetryAfterMs("-5"), null);
      assert.equal(parseOpenverseRetryAfterMs("12abc"), null);
    });

    it("plafonne à 24 h (OPENVERSE_MAX_RETRY_AFTER_MS)", () => {
      assert.equal(OPENVERSE_MAX_RETRY_AFTER_MS, 24 * 60 * 60 * 1000);
      assert.equal(parseOpenverseRetryAfterMs("999999999"), OPENVERSE_MAX_RETRY_AFTER_MS);
      const nowMs = 1_800_000_000_000;
      const farFuture = new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toUTCString();
      assert.equal(parseOpenverseRetryAfterMs(farFuture, nowMs), OPENVERSE_MAX_RETRY_AFTER_MS);
    });
  });

  describe("searchOpenverseServer — 429 honore Retry-After", () => {
    it("429 + retry-after 84208 s → cooldown ≈ 84208 s, sans nouvel appel amont", async () => {
      const { fetchImpl, calls } = makeCountingFetch(
        () =>
          new Response("Too Many Requests", {
            status: 429,
            headers: { "retry-after": "84208" },
          })
      );
      const startedAt = Date.now();
      const first = await searchOpenverseServer("plage tunisie", 5, {
        lookupImpl: publicLookup,
        fetchImpl,
      });
      assert.equal(first.ok, false);
      assert.equal(first.degraded, true);
      assert.equal(calls(), 1);

      const remaining = getOpenverseCooldownRemainingSec();
      assert.ok(remaining > 84_200 && remaining <= 84_208);
      assert.equal(isOpenverseCooldownActive(startedAt + 84_207_000), true);
      assert.equal(isOpenverseCooldownActive(startedAt + 84_209_000), false);

      const second = await searchOpenverseServer("plage tunisie", 5, {
        lookupImpl: publicLookup,
        fetchImpl,
      });
      assert.equal(second.degraded, true);
      assert.equal(calls(), 1);
    });

    it("429 + date HTTP future → cooldown ≈ délai jusqu'à la date", async () => {
      const retryAfter = new Date(Date.now() + 3_600_000).toUTCString();
      const { fetchImpl } = makeCountingFetch(
        () =>
          new Response("Too Many Requests", {
            status: 429,
            headers: { "retry-after": retryAfter },
          })
      );
      const res = await searchOpenverseServer("date http", 5, {
        lookupImpl: publicLookup,
        fetchImpl,
      });
      assert.equal(res.degraded, true);
      const remaining = getOpenverseCooldownRemainingSec();
      assert.ok(remaining > 3_590 && remaining <= 3_600);
    });

    it("429 sans retry-after (ou invalide) → repli sur 60 s", async () => {
      for (const headers of [{}, { "retry-after": "abc" }]) {
        resetMediaProviderCachesForTesting();
        const { fetchImpl } = makeCountingFetch(
          () =>
            new Response("Too Many Requests", { status: 429, headers })
        );
        const res = await searchOpenverseServer("repli 60s", 5, {
          lookupImpl: publicLookup,
          fetchImpl,
        });
        assert.equal(res.degraded, true);
        const remaining = getOpenverseCooldownRemainingSec();
        assert.ok(remaining > OPENVERSE_COOLDOWN_MS / 1000 - 5 && remaining <= 60);
      }
    });
  });

  describe("searchOpenverseServer — cache de recherche (hit / miss / TTL)", () => {
    it("hit : la 2e recherche identique ne rappelle pas l'amont", async () => {
      const { fetchImpl, calls } = makeCountingFetch(
        () =>
          new Response(openverseBody([oneImage("img-1")]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
      );
      const opts = { lookupImpl: publicLookup, fetchImpl };
      const first = await searchOpenverseServer("tour eiffel", 5, opts);
      assert.equal(first.ok, true);
      assert.equal(first.items.length, 1);
      const second = await searchOpenverseServer("tour eiffel", 5, opts);
      assert.equal(second.ok, true);
      assert.equal(second.items.length, 1);
      assert.equal(calls(), 1);
    });

    it("miss : une requête différente rappelle l'amont", async () => {
      const { fetchImpl, calls } = makeCountingFetch(
        () =>
          new Response(openverseBody([oneImage("img-1")]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
      );
      const opts = { lookupImpl: publicLookup, fetchImpl };
      await searchOpenverseServer("requête a", 5, opts);
      await searchOpenverseServer("requête b", 5, opts);
      assert.equal(calls(), 2);
    });

    it("TTL positif 15 min : expiré, la recherche rappelle l'amont", async () => {
      const { fetchImpl, calls } = makeCountingFetch(
        () =>
          new Response(openverseBody([oneImage("img-1")]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
      );
      const opts = { lookupImpl: publicLookup, fetchImpl };
      const realNow = Date.now;
      try {
        let fakeNow = realNow();
        Date.now = () => fakeNow;
        await searchOpenverseServer("ttl positif", 5, opts);
        assert.equal(calls(), 1);
        fakeNow += 15 * 60 * 1000;
        await searchOpenverseServer("ttl positif", 5, opts);
        assert.equal(calls(), 1);
        fakeNow += 1_000;
        await searchOpenverseServer("ttl positif", 5, opts);
        assert.equal(calls(), 2);
      } finally {
        Date.now = realNow;
      }
    });

    it("TTL négatif 30 s : un résultat vide est servi du cache puis réinterrogé", async () => {
      const { fetchImpl, calls } = makeCountingFetch(
        () =>
          new Response(openverseBody([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
      );
      const opts = { lookupImpl: publicLookup, fetchImpl };
      const realNow = Date.now;
      try {
        let fakeNow = realNow();
        Date.now = () => fakeNow;
        const first = await searchOpenverseServer("aucun résultat", 5, opts);
        assert.equal(first.ok, true);
        assert.equal(first.items.length, 0);
        await searchOpenverseServer("aucun résultat", 5, opts);
        assert.equal(calls(), 1);
        fakeNow += 31_000;
        await searchOpenverseServer("aucun résultat", 5, opts);
        assert.equal(calls(), 2);
      } finally {
        Date.now = realNow;
      }
    });
  });
});
