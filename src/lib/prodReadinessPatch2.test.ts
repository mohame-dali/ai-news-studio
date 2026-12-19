import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createAppServer } from "../../server.ts";

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Production Readiness Patch 2 — Route & Heavy Module Code Splitting", () => {
  it("1. Lazy-loads secondary routes and heavy modals with Suspense while keeping StartPage eager", () => {
    const appSrc = readWorkspaceFile("src/App.tsx");
    assert.match(appSrc, /import StartPage from ["']\.\/components\/StartPage\/StartPage["']/);
    assert.match(appSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/components\/EditPage\/EditPage["']\s*\)\s*\)/);
    assert.match(appSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/components\/UiLab\/UiLabPage["']\s*\)\s*\)/);
    assert.match(appSrc, /<Suspense\b[\s\S]*?<LazyEditPage\b/);
    assert.match(appSrc, /<Suspense\b[\s\S]*?<LazyUiLabPage\b/);

    const previewOutputSrc = readWorkspaceFile("src/components/EditPage/Preview/PreviewOutput.tsx");
    assert.match(previewOutputSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/DownloadModal["']\s*\)\s*\)/);
    assert.doesNotMatch(previewOutputSrc, /^import\s+DownloadModal\s+from\s+["']\.\/DownloadModal["']/m);
    assert.match(previewOutputSrc, /<Suspense\b[\s\S]*?<LazyDownloadModal\b/);

    const editPageSrc = readWorkspaceFile("src/components/EditPage/EditPage.tsx");
    assert.match(editPageSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/EditConfig["']\s*\)\s*\)/);
    assert.match(editPageSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/AddFetchedArticle["']\s*\)\s*\)/);
    assert.match(editPageSrc, /<Suspense\b[\s\S]*?<LazyEditConfig\b/);
    assert.match(editPageSrc, /<Suspense\b[\s\S]*?<LazyAddFetchedArticle\b/);

    const workspaceSrc = readWorkspaceFile("src/components/EditPage/EditorialWorkspace.tsx");
    assert.match(workspaceSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/YouTubeResearchModal["']\s*\)\s*\)/);
    assert.match(workspaceSrc, /<Suspense\b[\s\S]*?<LazyYouTubeResearchModal\b/);

    const mediaAssetSrc = readWorkspaceFile("src/components/EditPage/MediaAsset.tsx");
    assert.match(mediaAssetSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/EditImage["']\s*\)\s*\)/);
    assert.match(mediaAssetSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/EditVideo["']\s*\)\s*\)/);
    assert.match(mediaAssetSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*["']\.\/EditMap["']\s*\)\s*\)/);
  });

  it("2. Configures deterministic Vite Rolldown chunk groups while keeping viteSharedApiPlugin intact", () => {
    const viteConfigSrc = readWorkspaceFile("vite.config.ts");
    assert.match(viteConfigSrc, /function viteSharedApiPlugin\(\)/);
    assert.match(viteConfigSrc, /viteSharedApiPlugin\(\)/);
    assert.match(viteConfigSrc, /rolldownOptions/);
    assert.match(viteConfigSrc, /codeSplitting/);

    for (const chunkName of [
      "vendor-react",
      "vendor-icons",
      "vendor-rc",
      "vendor-antd",
      "vendor-viz",
      "vendor-animejs",
      "vendor-dnd",
      "vendor-core",
    ]) {
      assert.ok(
        viteConfigSrc.includes(`name: '${chunkName}'`),
        `Expected deterministic chunk group ${chunkName} in vite.config.ts`
      );
    }
  });

  it("3. Produces acyclic split dist/ chunks with small entry bundle and serves every chunk over HTTP", async (t) => {
    const distDir = path.join(ROOT, "dist");
    const assetsDir = path.join(distDir, "assets");
    if (!fs.existsSync(path.join(distDir, "index.html")) || !fs.existsSync(assetsDir)) {
      t.skip("dist/ not built — run `npm run build` to execute post-build chunk verification");
      return;
    }
    assert.equal(fs.existsSync(path.join(distDir, "index.html")), true, "dist/index.html must exist");
    assert.equal(fs.existsSync(assetsDir), true, "dist/assets must exist");

    const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js")).sort();
    const jsFileSet = new Set(jsFiles);

    const entryChunk = jsFiles.find((f) => /^index-[A-Za-z0-9_-]+\.js$/.test(f));
    const editPageChunk = jsFiles.find((f) => /^EditPage-[A-Za-z0-9_-]+\.js$/.test(f));
    const uiLabChunk = jsFiles.find((f) => /^UiLabPage-[A-Za-z0-9_-]+\.js$/.test(f));
    const downloadChunk = jsFiles.find((f) => /^DownloadModal-[A-Za-z0-9_-]+\.js$/.test(f));

    assert.ok(entryChunk, "Expected index entry chunk in dist/assets");
    assert.ok(editPageChunk, "Expected lazy EditPage chunk in dist/assets");
    assert.ok(uiLabChunk, "Expected lazy UiLabPage chunk in dist/assets");
    assert.ok(downloadChunk, "Expected lazy DownloadModal chunk in dist/assets");

    const entrySizeBytes = fs.statSync(path.join(assetsDir, entryChunk)).size;
    assert.ok(
      entrySizeBytes < 750 * 1024,
      `Expected entry chunk ${entryChunk} to be < 750 KiB, got ${(entrySizeBytes / 1024).toFixed(2)} KiB`
    );

    // Every static and dynamic import inside dist/assets/*.js must resolve to an emitted chunk
    const staticGraph = new Map<string, string[]>();
    for (const file of jsFiles) {
      const code = fs.readFileSync(path.join(assetsDir, file), "utf8");
      const statics = new Set<string>();
      for (const match of code.matchAll(/from\s*["']\.\/([^"']+\.js)["']/g)) {
        assert.ok(jsFileSet.has(match[1]), `${file} imports missing static chunk ${match[1]}`);
        statics.add(match[1]);
      }
      for (const match of code.matchAll(/import\(\s*["']\.\/([^"']+\.js)["']\s*\)/g)) {
        assert.ok(jsFileSet.has(match[1]), `${file} dynamically imports missing chunk ${match[1]}`);
      }
      staticGraph.set(file, [...statics]);
    }

    // Detect any circular static chunk dependency across dist/assets/*.js
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const cycles: string[][] = [];
    const dfs = (node: string, stack: string[]) => {
      visiting.add(node);
      stack.push(node);
      for (const next of staticGraph.get(node) || []) {
        if (visiting.has(next)) {
          cycles.push([...stack.slice(stack.indexOf(next)), next]);
        } else if (!visited.has(next)) {
          dfs(next, stack);
        }
      }
      stack.pop();
      visiting.delete(node);
      visited.add(node);
    };
    for (const file of jsFiles) {
      if (!visited.has(file)) dfs(file, []);
    }
    assert.deepEqual(cycles, [], `Circular static chunk dependencies detected: ${JSON.stringify(cycles)}`);

    // Entry HTML preloads must not eagerly preload lazy editor, viz, dnd, or animejs chunks
    const indexHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
    assert.doesNotMatch(indexHtml, /EditPage-[^"]+\.js/);
    assert.doesNotMatch(indexHtml, /UiLabPage-[^"]+\.js/);
    assert.doesNotMatch(indexHtml, /DownloadModal-[^"]+\.js/);
    assert.doesNotMatch(indexHtml, /vendor-(?:viz|animejs|dnd)-[^"]+\.js/);

    // Verify serving built routes and split chunks via standalone server
    const server = createAppServer({ distDir, cwd: ROOT });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      const getText = (reqPath: string): Promise<{ status: number; contentType: string; body: string }> =>
        new Promise((resolve, reject) => {
          http
            .get(`${baseUrl}${reqPath}`, (res) => {
              const chunks: Buffer[] = [];
              res.on("data", (chunk: Buffer) => chunks.push(chunk));
              res.on("end", () =>
                resolve({
                  status: res.statusCode || 0,
                  contentType: String(res.headers["content-type"] || ""),
                  body: Buffer.concat(chunks).toString("utf8"),
                })
              );
            })
            .on("error", reject);
        });

      for (const route of ["/", "/ui-lab", "/arctic-climate-summit"]) {
        const res = await getText(route);
        assert.equal(res.status, 200, `Expected HTTP 200 for SPA route ${route}`);
        assert.match(res.contentType, /text\/html/);
        assert.ok(res.body.includes(entryChunk));
      }

      for (const chunkFile of [entryChunk, editPageChunk, uiLabChunk, downloadChunk]) {
        const res = await getText(`/assets/${chunkFile}`);
        assert.equal(res.status, 200, `Expected HTTP 200 for split chunk ${chunkFile}`);
        assert.match(res.contentType, /application\/javascript/);
        assert.ok(res.body.length > 0);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
