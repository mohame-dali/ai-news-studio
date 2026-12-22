import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { handleScrapingRequest, saveCustomSource, loadCustomSources } from "../../server/handlers/scrapingHandler.ts";
import { resetSecurityStateForTesting } from "../../server/security.ts";
import { PLANNED_EXTERNAL_RANKER_PROVIDERS } from "@/lib/visualRanker";

async function startScrapingServer() {
  const server = http.createServer(async (req, res) => {
    const handled = await handleScrapingRequest(req, res);
    if (!handled) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to bind ephemeral port for LOT-F test server");
  }
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function closeServer(server: http.Server) {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve()))
  );
}

describe("LOT-F — ReplaceMedia filter parity, DVIDS guard, WAV label accuracy & custom RSS management", () => {
  it("1. ReplaceMedia.tsx exposes nasa and pexels in status tags, Segmented pills, and handleSearch() branches while disabling DVIDS", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/EditPage/ReplaceMedia.tsx"),
      "utf-8"
    );

    // PLANNED_EXTERNAL_RANKER_PROVIDERS.dvids remains unimplemented
    assert.equal(PLANNED_EXTERNAL_RANKER_PROVIDERS.dvids.implemented, false);
    assert.match(src, /PLANNED_EXTERNAL_RANKER_PROVIDERS\.dvids\.implemented/);

    // Status tags include nasa and pexels, and dvids is shown as non-interactive badge
    assert.match(src, /"nasa",\s*\r?\n\s*"pexels"/);
    assert.match(src, /PROVIDER_LABELS\.dvids\.label\} — non implémenté/);

    // Segmented options expose nasa and pexels and disable dvids
    assert.match(src, /\{\s*label:\s*"NASA",\s*value:\s*"nasa"\s*\}/);
    assert.match(src, /\{\s*label:\s*"Pexels",\s*value:\s*"pexels"\s*\}/);
    assert.match(
      src,
      /value:\s*"dvids",\s*\r?\n\s*disabled:\s*!PLANNED_EXTERNAL_RANKER_PROVIDERS\.dvids\.implemented/
    );

    // handleSearch() routes nasa and pexels to searchUnifiedMedia (/api/media/search)
    assert.match(
      src,
      /effectiveProviderFilter === "nasa"[\s\S]{0,160}searchUnifiedMedia\(cleanQuery,\s*\{\s*\r?\n\s*providers:\s*\["nasa"\]/
    );
    assert.match(
      src,
      /effectiveProviderFilter === "pexels"[\s\S]{0,200}searchUnifiedMedia\(cleanQuery,\s*\{\s*\r?\n\s*providers:\s*\["pexels"\]/
    );

    // Stale dvids filter value safely falls back to "all" instead of running a dead search
    assert.match(
      src,
      /const effectiveProviderFilter:\s*ProviderFilter\s*=\s*\r?\n\s*providerFilter === "dvids" && !dvidsImplemented \? "all" : providerFilter/
    );
  });

  it("2. DownloadModal.tsx accurately separates .wav export and real FFmpeg-backed .mp3 export", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/EditPage/Preview/DownloadModal.tsx"),
      "utf-8"
    );

    assert.match(src, /description:\s*"Piste audio de narration seule \(\.wav\)"/);
    assert.match(src, /name:\s*"Piste audio MP3"/);
    assert.match(src, /\/api\/transcode\/audio-mp3/);
  });

  it("3. DELETE & PATCH /api/news/sources manage custom feeds cleanly, protect built-in sources, enforce validation/auth, and preserve POST SSRF guards", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "lotf-rss-"));
    const customFile = path.join(tmpDir, "custom-sources.json");
    const prevCustomFile = process.env.NEWS_CUSTOM_SOURCES_FILE;
    const prevToken = process.env.STUDIO_ACCESS_TOKEN;

    process.env.NEWS_CUSTOM_SOURCES_FILE = customFile;
    delete process.env.STUDIO_ACCESS_TOKEN;
    resetSecurityStateForTesting();

    const { server, baseUrl } = await startScrapingServer();
    try {
      saveCustomSource(
        {
          id: "custom-lotf-1",
          name: "Flux Test 1",
          url: "https://example.org/rss-one.xml",
          region: "france",
          category: "france",
          enabled: true,
          custom: true,
        },
        customFile
      );
      saveCustomSource(
        {
          id: "custom-lotf-2",
          name: "Flux Test 2",
          url: "https://example.org/rss-two.xml/",
          region: "europe",
          category: "europe",
          enabled: true,
          custom: true,
        },
        customFile
      );

      // 3a. PATCH toggles enabled state and persists on disk
      const patchOffRes = await fetch(`${baseUrl}/api/news/sources`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "custom-lotf-1", enabled: false }),
      });
      assert.equal(patchOffRes.status, 200);
      const patchOffJson = (await patchOffRes.json()) as {
        success: boolean;
        source: { id: string; enabled: boolean };
      };
      assert.equal(patchOffJson.success, true);
      assert.equal(patchOffJson.source.enabled, false);
      assert.equal(
        loadCustomSources(customFile).find((s) => s.id === "custom-lotf-1")?.enabled,
        false
      );

      // 3b. PATCH rejects non-boolean enabled with 400
      const patchBadRes = await fetch(`${baseUrl}/api/news/sources`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "custom-lotf-1", enabled: "false" }),
      });
      assert.equal(patchBadRes.status, 400);

      // 3c. PATCH refuses built-in source (403) and unknown source (404)
      const patchBuiltInRes = await fetch(`${baseUrl}/api/news/sources`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "lemonde-une", enabled: false }),
      });
      assert.equal(patchBuiltInRes.status, 403);

      const patchMissingRes = await fetch(`${baseUrl}/api/news/sources`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "custom-does-not-exist", enabled: false }),
      });
      assert.equal(patchMissingRes.status, 404);

      // 3d. DELETE rejects missing/invalid identifiers with 400
      const delMissingParamRes = await fetch(`${baseUrl}/api/news/sources`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(delMissingParamRes.status, 400);

      const delTraversalIdRes = await fetch(
        `${baseUrl}/api/news/sources?id=${encodeURIComponent("../etc/passwd")}`,
        { method: "DELETE" }
      );
      assert.equal(delTraversalIdRes.status, 400);

      const delBadUrlRes = await fetch(
        `${baseUrl}/api/news/sources?url=${encodeURIComponent("javascript:alert(1)")}`,
        { method: "DELETE" }
      );
      assert.equal(delBadUrlRes.status, 400);

      // 3e. DELETE refuses built-in sources by id and by normalized url (403)
      const delBuiltInIdRes = await fetch(`${baseUrl}/api/news/sources?id=lemonde-une`, {
        method: "DELETE",
      });
      assert.equal(delBuiltInIdRes.status, 403);

      const delBuiltInUrlRes = await fetch(`${baseUrl}/api/news/sources`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://WWW.LEMONDE.FR/rss/une.xml/" }),
      });
      assert.equal(delBuiltInUrlRes.status, 403);

      // 3f. DELETE returns 404 for unknown custom source
      const delUnknownRes = await fetch(`${baseUrl}/api/news/sources?id=custom-unknown-404`, {
        method: "DELETE",
      });
      assert.equal(delUnknownRes.status, 404);

      // 3g. DELETE removes custom source by id and by normalized URL
      const delByIdRes = await fetch(`${baseUrl}/api/news/sources?id=custom-lotf-1`, {
        method: "DELETE",
      });
      assert.equal(delByIdRes.status, 200);
      assert.equal(
        loadCustomSources(customFile).some((s) => s.id === "custom-lotf-1"),
        false
      );

      const delByUrlRes = await fetch(`${baseUrl}/api/news/sources`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://EXAMPLE.ORG/rss-two.xml" }),
      });
      assert.equal(delByUrlRes.status, 200);
      assert.equal(loadCustomSources(customFile).length, 0);

      // 3h. Auth enforced when STUDIO_ACCESS_TOKEN is configured
      process.env.STUDIO_ACCESS_TOKEN = "lotf-secret-token";
      const unauthDelRes = await fetch(`${baseUrl}/api/news/sources?id=custom-x`, {
        method: "DELETE",
      });
      assert.equal(unauthDelRes.status, 401);

      const unauthPatchRes = await fetch(`${baseUrl}/api/news/sources`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "custom-x", enabled: false }),
      });
      assert.equal(unauthPatchRes.status, 401);

      // Authorized call gets past auth to 404
      const authDelRes = await fetch(`${baseUrl}/api/news/sources?id=custom-x`, {
        method: "DELETE",
        headers: { Authorization: "Bearer lotf-secret-token" },
      });
      assert.equal(authDelRes.status, 404);

      // 3i. POST /api/news/sources still enforces SSRF protection (loopback rejected)
      const ssrfPostRes = await fetch(`${baseUrl}/api/news/sources`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer lotf-secret-token",
        },
        body: JSON.stringify({
          name: "Loopback Feed",
          url: "http://127.0.0.1/rss.xml",
          category: "france",
        }),
      });
      assert.ok(ssrfPostRes.status >= 400 && ssrfPostRes.status < 500);
    } finally {
      if (prevCustomFile !== undefined) process.env.NEWS_CUSTOM_SOURCES_FILE = prevCustomFile;
      else delete process.env.NEWS_CUSTOM_SOURCES_FILE;
      if (prevToken !== undefined) process.env.STUDIO_ACCESS_TOKEN = prevToken;
      else delete process.env.STUDIO_ACCESS_TOKEN;
      resetSecurityStateForTesting();
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("4. NewsroomQueue.tsx wires GET, PATCH, and DELETE /api/news/sources controls for custom RSS feeds", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/StartPage/NewsroomQueue.tsx"),
      "utf-8"
    );

    assert.match(src, /fetch\("\/api\/news\/sources",\s*\{\s*method:\s*"GET"\s*\}\)/);
    assert.match(src, /fetch\("\/api\/news\/sources",\s*\{\s*\r?\n\s*method:\s*"PATCH"/);
    assert.match(
      src,
      /fetch\(`\/api\/news\/sources\?id=\$\{encodeURIComponent\(source\.id\)\}`,\s*\{\s*\r?\n\s*method:\s*"DELETE"/
    );
    assert.match(src, /<Switch[\s\S]{0,350}handleToggleCustomRssSource/);
    assert.match(src, /<Popconfirm[\s\S]{0,350}handleDeleteCustomRssSource/);
  });
});
