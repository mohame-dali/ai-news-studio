import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createAppServer } from "../../server.ts";

const ROOT = process.cwd();

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "yield",
  "await",
  "in",
  "of",
  "instanceof",
  "new",
  "else",
  "do",
]);

const REGEX_PREFIX_PUNCT = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "!",
  "%",
  "&",
  "|",
  "^",
  "~",
  "?",
  "+",
  "-",
  "*",
  "=",
  "<",
  ">",
]);

/**
 * Checks whether the compiled Vite `dist/` artifacts required by post-build
 * integration checks are present.
 */
export function hasBuiltDistArtifacts(distDir: string): boolean {
  return (
    fs.existsSync(path.join(distDir, "index.html")) &&
    fs.existsSync(path.join(distDir, "assets"))
  );
}

/**
 * Lightweight quote-, escape-, template-literal-, and regex-aware JS comment stripper.
 * Preserves string literals containing `//` or `/*` while removing line and block comments
 * (such as JSDoc `@import { ... } from './values.js'`).
 */
export function stripJsCommentsQuoteAware(source: string): string {
  const out: string[] = [];
  const len = source.length;
  let i = 0;
  let canStartRegex = true;
  // Tracks nested `${ ... }` brace depths inside template literals
  const templateBraceStack: number[] = [];

  const isIdentStart = (ch: string) => /[A-Za-z_$]/.test(ch);
  const isIdentPart = (ch: string) => /[A-Za-z0-9_$]/.test(ch);

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : "";

    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i++;
      if (i < len) {
        out.push("\n");
        i++;
      }
      continue;
    }

    // Block comment (replace with space to avoid merging adjacent tokens)
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out.push("\n");
        i++;
      }
      i = i + 1 < len ? i + 2 : len;
      out.push(" ");
      continue;
    }

    // Single- or double-quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out.push(ch);
      i++;
      while (i < len) {
        const sc = source[i];
        out.push(sc);
        i++;
        if (sc === "\\" && i < len) {
          out.push(source[i]);
          i++;
          continue;
        }
        if (sc === quote) break;
      }
      canStartRegex = false;
      continue;
    }

    // Template literal
    if (ch === "`") {
      out.push(ch);
      i++;
      while (i < len) {
        const tc = source[i];
        if (tc === "\\" && i + 1 < len) {
          out.push(tc, source[i + 1]);
          i += 2;
          continue;
        }
        if (tc === "$" && i + 1 < len && source[i + 1] === "{") {
          out.push("${");
          i += 2;
          templateBraceStack.push(0);
          canStartRegex = true;
          break;
        }
        out.push(tc);
        i++;
        if (tc === "`") {
          canStartRegex = false;
          break;
        }
      }
      continue;
    }

    // Handle braces inside template `${ ... }` expressions
    if (templateBraceStack.length > 0 && ch === "{") {
      templateBraceStack[templateBraceStack.length - 1]++;
      out.push(ch);
      i++;
      canStartRegex = true;
      continue;
    }
    if (templateBraceStack.length > 0 && ch === "}") {
      const depth = templateBraceStack[templateBraceStack.length - 1];
      if (depth === 0) {
        templateBraceStack.pop();
        out.push(ch);
        i++;
        // Resume scanning template literal body
        while (i < len) {
          const tc = source[i];
          if (tc === "\\" && i + 1 < len) {
            out.push(tc, source[i + 1]);
            i += 2;
            continue;
          }
          if (tc === "$" && i + 1 < len && source[i + 1] === "{") {
            out.push("${");
            i += 2;
            templateBraceStack.push(0);
            canStartRegex = true;
            break;
          }
          out.push(tc);
          i++;
          if (tc === "`") {
            canStartRegex = false;
            break;
          }
        }
        continue;
      }
      templateBraceStack[templateBraceStack.length - 1] = depth - 1;
      out.push(ch);
      i++;
      canStartRegex = true;
      continue;
    }

    // Regex literal (when `/` cannot be division)
    if (ch === "/" && canStartRegex) {
      out.push(ch);
      i++;
      let inCharClass = false;
      while (i < len) {
        const rc = source[i];
        out.push(rc);
        i++;
        if (rc === "\\" && i < len) {
          out.push(source[i]);
          i++;
          continue;
        }
        if (rc === "[") {
          inCharClass = true;
          continue;
        }
        if (rc === "]") {
          inCharClass = false;
          continue;
        }
        if (rc === "/" && !inCharClass) break;
        if (rc === "\n") break;
      }
      canStartRegex = false;
      continue;
    }

    // Identifier / keyword
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentPart(source[i])) i++;
      const word = source.slice(start, i);
      out.push(word);
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word);
      continue;
    }

    // Numeric literal
    if (ch >= "0" && ch <= "9") {
      const start = i;
      i++;
      while (i < len && /[0-9A-Za-z_.]/.test(source[i])) i++;
      out.push(source.slice(start, i));
      canStartRegex = false;
      continue;
    }

    out.push(ch);
    i++;
    if (!/\s/.test(ch)) {
      canStartRegex = REGEX_PREFIX_PUNCT.has(ch);
    }
  }

  return out.join("");
}

describe("Production Readiness Patch 2 — Route & Heavy Module Code Splitting", () => {
  it("0a. Strips JS comments quote-aware without corrupting strings, templates, or regex literals", () => {
    const sample = [
      "/** @import { InlineValueStore } from './values.js' */",
      "// import('./ghost-line.js')",
      "const url = 'https://example.com/*not-a-comment*/';",
      'const msg = "keep // and /* inside */ double quotes";',
      "const tpl = `prefix // ${/* drop */ 'ok /* keep */'} tail`;",
      "const re = /https?:\\/\\//g;",
      "import { real } from/*comment*/'./real.js';",
      "const dyn = import('./dyn.js');",
    ].join("\n");

    const stripped = stripJsCommentsQuoteAware(sample);
    assert.equal(stripped.includes("values.js"), false);
    assert.equal(stripped.includes("ghost-line.js"), false);
    assert.equal(stripped.includes("/* drop */"), false);
    assert.ok(stripped.includes("'https://example.com/*not-a-comment*/'"));
    assert.ok(stripped.includes('"keep // and /* inside */ double quotes"'));
    assert.ok(stripped.includes("'ok /* keep */'"));
    assert.ok(stripped.includes("/https?:\\/\\//g"));
    assert.match(stripped, /from\s+'\.\/real\.js'/);
    assert.match(stripped, /import\('\.\/dyn\.js'\)/);
  });

  it("0b. Detects absent vs complete dist/ artifacts cleanly in an isolated temp directory", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ainews-dist-check-"));
    try {
      assert.equal(hasBuiltDistArtifacts(tmp), false);
      fs.writeFileSync(path.join(tmp, "index.html"), "<html></html>", "utf8");
      assert.equal(hasBuiltDistArtifacts(tmp), false);
      fs.mkdirSync(path.join(tmp, "assets"));
      assert.equal(hasBuiltDistArtifacts(tmp), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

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
    if (!hasBuiltDistArtifacts(distDir)) {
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
    // Strip JS comments with a quote-aware scanner so JSDoc examples (e.g. animejs) do not false-positive
    const staticGraph = new Map<string, string[]>();
    for (const file of jsFiles) {
      const code = stripJsCommentsQuoteAware(
        fs.readFileSync(path.join(assetsDir, file), "utf8")
      );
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
