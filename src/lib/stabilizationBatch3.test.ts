import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fetchWithValidatedRedirects, SafeFetchError } from "../../server/safeFetch.ts";
import { resolveDefaultEditorialLayoutMode } from "@/lib/articleGenerator";
import { resolveEffectiveEditorialLayoutMode } from "@/scenes/renderSpec";

const PUBLIC_DNS_LOOKUP = async () => [{ address: "93.184.216.34", family: 4 }];

describe("Stabilization Batch 3 — HTTPS Redirect Downgrade Guard & Default Layout Alignment", () => {
  it("1. Rejects https: -> http: redirect downgrades for Europeana, World News API, and Mediastack while allowing https: hops and http: -> https: upgrades", async () => {
    const hosts = [
      "api.europeana.eu",
      "api.worldnewsapi.com",
      "api.mediastack.com",
    ];

    for (const host of hosts) {
      // Direct https -> http (port 80 and explicit port 443)
      for (const downgradeTarget of [`http://${host}/downgraded`, `http://${host}:443/downgraded`]) {
        await assert.rejects(
          () =>
            fetchWithValidatedRedirects(`https://${host}/start`, {
              allowedHosts: [host],
              allowedPorts: [80, 443],
              maxRedirects: 3,
              lookupImpl: PUBLIC_DNS_LOOKUP,
              fetchImpl: async () =>
                new Response(null, {
                  status: 302,
                  headers: { location: downgradeTarget },
                }),
            }),
          (err: unknown) =>
            err instanceof SafeFetchError &&
            err.statusCode === 403 &&
            err.code === "HTTPS_DOWNGRADE_BLOCKED"
        );
      }

      // Multi-hop: http -> https upgrade allowed, then subsequent https -> http downgrade blocked
      let hop = 0;
      await assert.rejects(
        () =>
          fetchWithValidatedRedirects(`http://${host}/step1`, {
            allowedHosts: [host],
            allowedPorts: [80, 443],
            maxRedirects: 5,
            lookupImpl: PUBLIC_DNS_LOOKUP,
            fetchImpl: async () => {
              hop += 1;
              if (hop === 1) {
                return new Response(null, {
                  status: 301,
                  headers: { location: `https://${host}/step2` },
                });
              }
              return new Response(null, {
                status: 307,
                headers: { location: `http://${host}/step3` },
              });
            },
          }),
        (err: unknown) =>
          err instanceof SafeFetchError &&
          err.statusCode === 403 &&
          err.code === "HTTPS_DOWNGRADE_BLOCKED"
      );
      assert.equal(hop, 2);

      // Valid https -> https redirect succeeds
      let okHop = 0;
      const okRes = await fetchWithValidatedRedirects(`https://${host}/v1`, {
        allowedHosts: [host],
        allowedPorts: [443],
        maxRedirects: 3,
        lookupImpl: PUBLIC_DNS_LOOKUP,
        fetchImpl: async () => {
          okHop += 1;
          if (okHop === 1) {
            return new Response(null, {
              status: 302,
              headers: { location: `https://${host}/v2` },
            });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      });
      assert.equal(okRes.ok, true);
      assert.equal(okRes.url, `https://${host}/v2`);
      assert.deepEqual(okRes.json(), { ok: true });
    }
  });

  it("2. Defaults newly generated stories to broadcast-split when no override is set, preserves explicit classic-bottom overrides, and keeps raw renderSpec fallback intact", () => {
    // No override -> broadcast-split across standard, single-story, DEEP_EXPLAINER, TOP_5_24H, ONE_MINUTE_BRIEF
    assert.equal(resolveDefaultEditorialLayoutMode(), "broadcast-split");
    assert.equal(
      resolveDefaultEditorialLayoutMode({ broadcastStyle: "DEEP_EXPLAINER" }),
      "broadcast-split"
    );
    assert.equal(
      resolveDefaultEditorialLayoutMode({ broadcastStyle: "TOP_5_24H" }),
      "broadcast-split"
    );
    assert.equal(
      resolveDefaultEditorialLayoutMode({ broadcastStyle: "ONE_MINUTE_BRIEF" }),
      "broadcast-split"
    );

    // Explicit overrides win cleanly
    assert.equal(
      resolveDefaultEditorialLayoutMode({ explicitMode: "classic-bottom" }),
      "classic-bottom"
    );
    assert.equal(
      resolveDefaultEditorialLayoutMode({ configMode: "classic-bottom" }),
      "classic-bottom"
    );
    assert.equal(
      resolveDefaultEditorialLayoutMode({
        explicitMode: "broadcast-split",
        configMode: "classic-bottom",
      }),
      "broadcast-split"
    );

    // Raw unannotated manuscript fallback in renderSpec remains classic-bottom (p41 test contract)
    assert.equal(
      resolveEffectiveEditorialLayoutMode({
        manuscript: {
          meta: { title: "Sujet classique", pubdate: "2026-12-16T08:00:00Z" },
          segments: [],
          media: [],
        },
      }),
      "classic-bottom"
    );

    // EditConfig reflects broadcast-split as the active default when unset
    const editConfigSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/EditPage/EditConfig.tsx"),
      "utf8"
    );
    assert.ok(editConfigSrc.includes("Par défaut (Broadcast Split 3 Tiers)"));
    assert.ok(editConfigSrc.includes('currentLayoutMode ?? "broadcast-split"'));
  });
});
