import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  BUILT_IN_PRESETS,
  BUILT_IN_PRESET_PROJECT_IDS,
  clearAllUserSavedProjects,
  deleteSavedProject,
  initializeStorage,
  isBuiltInPresetProject,
  resetInMemoryStorageCachesForTesting,
} from "@/lib/storage";
import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
} from "@/lib/indexedDbStorage";
import { PLANNED_EXTERNAL_RANKER_PROVIDERS } from "@/lib/visualRanker";
import { resolveEffectiveEditorialLayoutMode } from "@/scenes/renderSpec";
import {
  KOKORO_COOLDOWN_MS,
  KOKORO_PYTHON_TIMEOUT_MAX_MS,
  KOKORO_PYTHON_TIMEOUT_MIN_MS,
  TtsUnavailableError,
  getKokoroCircuitStatus,
  isKokoroCircuitOpen,
  resetEdgeTtsCircuitForTesting,
  resetKokoroCircuitForTesting,
  resetTtsCacheForTesting,
  resolveKokoroPythonTimeoutMs,
  sanitizeLocalServiceError,
  synthesizeSpeechServer,
} from "../../server/handlers/ttsHandler.ts";

function installMockLocalStorage(): void {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function collectNonTestTsFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectNonTestTsFiles(full));
    } else if (
      /\.(ts|tsx)$/i.test(entry.name) &&
      !/\.test\.(ts|tsx)$/i.test(entry.name)
    ) {
      results.push(full);
    }
  }
  return results;
}

describe("Production Readiness Patch 1 — Code & Asset Closure", () => {
  let savedKokoroPython: string | undefined;
  let savedKokoroTimeout: string | undefined;
  let savedKokoroPythonTimeout: string | undefined;

  beforeEach(() => {
    installMockLocalStorage();
    configureIndexedDbFactory(null);
    clearIndexedDbMemoryFallback();
    resetInMemoryStorageCachesForTesting();
    savedKokoroPython = process.env.KOKORO_PYTHON_PATH;
    savedKokoroTimeout = process.env.KOKORO_TIMEOUT_MS;
    savedKokoroPythonTimeout = process.env.KOKORO_PYTHON_TIMEOUT_MS;
    delete process.env.KOKORO_PYTHON_PATH;
    delete process.env.KOKORO_TIMEOUT_MS;
    delete process.env.KOKORO_PYTHON_TIMEOUT_MS;
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
  });

  afterEach(() => {
    configureIndexedDbFactory(null);
    clearIndexedDbMemoryFallback();
    resetInMemoryStorageCachesForTesting();
    if (savedKokoroPython === undefined) delete process.env.KOKORO_PYTHON_PATH;
    else process.env.KOKORO_PYTHON_PATH = savedKokoroPython;
    if (savedKokoroTimeout === undefined) delete process.env.KOKORO_TIMEOUT_MS;
    else process.env.KOKORO_TIMEOUT_MS = savedKokoroTimeout;
    if (savedKokoroPythonTimeout === undefined) delete process.env.KOKORO_PYTHON_TIMEOUT_MS;
    else process.env.KOKORO_PYTHON_TIMEOUT_MS = savedKokoroPythonTimeout;
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    resetKokoroCircuitForTesting();
  });

  it("1. Verifies public/brand-logo.svg exists, has valid <svg> markup, and has zero external URLs", () => {
    const svgPath = path.resolve(process.cwd(), "public/brand-logo.svg");
    assert.equal(fs.existsSync(svgPath), true, "public/brand-logo.svg must exist");

    const svgContent = fs.readFileSync(svgPath, "utf8");
    assert.match(svgContent, /<svg\b[^>]*>/i);
    assert.match(svgContent, /<\/svg>\s*$/i);
    // Strip standard SVG xmlns attribute, then verify zero external http:// or https:// references remain
    const nonXmlnsUrls = svgContent.replace(/xmlns="https?:\/\/www\.w3\.org\/2000\/svg"/gi, "");
    assert.equal(/https?:\/\//i.test(nonXmlnsUrls), false, "SVG must not embed external URLs");
    assert.equal(/<image\b/i.test(svgContent), false, "SVG must be purely geometric/vector");
    assert.equal(/\bVS\b/.test(svgContent), false, "Brand watermark must not render VS text");
  });

  it("2. Refuses deletion of built-in presets in storage helpers (including whitespace-padded IDs)", () => {
    initializeStorage();

    for (const presetId of BUILT_IN_PRESET_PROJECT_IDS) {
      assert.equal(isBuiltInPresetProject(presetId), true);
      assert.equal(isBuiltInPresetProject(`  ${presetId}  `), true);

      const directAttempt = deleteSavedProject(presetId);
      assert.equal(directAttempt.deleted, false, `Must refuse deleting preset ${presetId}`);

      const paddedAttempt = deleteSavedProject(`  ${presetId} `);
      assert.equal(paddedAttempt.deleted, false, `Must refuse deleting whitespace-padded preset ${presetId}`);
    }

    const cleared = clearAllUserSavedProjects();
    assert.deepEqual(
      cleared.projects.map((p) => p.id),
      BUILT_IN_PRESETS.map((p) => p.id)
    );
  });

  it("3. Omits inline Python source in Kokoro error formatter, bounds KOKORO_TIMEOUT_MS, and opens 60s cooldown on ENOENT/ModuleNotFoundError", async () => {
    const fakePy = "/opt/venvs/kokoro/bin/python";
    const syntheticCommandErr = new Error(
      `Command failed: ${fakePy} -c import base64\nimport sys\nfrom kokoro import KPipeline\n`
    );
    const formatted = sanitizeLocalServiceError(syntheticCommandErr, [fakePy]);
    assert.equal(formatted.includes("import base64"), false, "Inline Python script must be omitted");
    assert.equal(formatted.includes("KPipeline"), false, "Inline Python script body must be omitted");
    assert.equal(formatted.includes(fakePy), false, "Resolved executable path must be redacted");
    assert.ok(formatted.includes("[LOCAL_ENGINE]"));
    assert.ok(formatted.includes("[SCRIPT_OMITTED]"));

    const standaloneInlineErr = new Error("spawn failure -c import base64\nprint('secret')");
    const formattedStandalone = sanitizeLocalServiceError(standaloneInlineErr, []);
    assert.equal(formattedStandalone.includes("import base64"), false);
    assert.ok(formattedStandalone.includes("[SCRIPT_OMITTED]"));

    // Supports KOKORO_TIMEOUT_MS env var with [5s, 180s] bounds
    process.env.KOKORO_TIMEOUT_MS = "45000";
    assert.equal(resolveKokoroPythonTimeoutMs(), 45_000);
    process.env.KOKORO_TIMEOUT_MS = "500";
    assert.equal(resolveKokoroPythonTimeoutMs(), KOKORO_PYTHON_TIMEOUT_MIN_MS);
    process.env.KOKORO_TIMEOUT_MS = "999999";
    assert.equal(resolveKokoroPythonTimeoutMs(), KOKORO_PYTHON_TIMEOUT_MAX_MS);

    // ModuleNotFoundError opens Kokoro circuit immediately for 60s
    let now = 5_000_000;
    let runnerCalls = 0;
    process.env.KOKORO_PYTHON_PATH = "/mock/kokoro/python";
    await assert.rejects(
      () =>
        synthesizeSpeechServer({
          text: "Test ModuleNotFoundError",
          voice: "ff_siwis",
          nowFn: () => now,
          pythonRunner: async () => {
            runnerCalls += 1;
            throw new Error("ModuleNotFoundError: No module named 'kokoro'");
          },
          edgeSynthesizer: async () => {
            throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
          },
        }),
      (err: unknown) => err instanceof TtsUnavailableError
    );

    assert.equal(runnerCalls, 1);
    assert.equal(isKokoroCircuitOpen(now), true);
    assert.equal(getKokoroCircuitStatus(now).lastErrorKind, "missing_module");
    assert.equal(getKokoroCircuitStatus(now).remainingMs, KOKORO_COOLDOWN_MS);
  });

  it("4. Leaves zero Math.random() and zero node:crypto imports across non-test src runtime directories", () => {
    const targetDirs = [
      "src/scenes",
      "src/lib",
      "src/components/Player",
      "src/services",
    ];
    for (const relDir of targetDirs) {
      const files = collectNonTestTsFiles(path.resolve(process.cwd(), relDir));
      for (const filePath of files) {
        const content = fs.readFileSync(filePath, "utf8");
        const codeOnly = content
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/.*$/gm, "");
        const relPath = path.relative(process.cwd(), filePath);
        assert.equal(
          /\bMath\.random\s*\(/.test(codeOnly),
          false,
          `${relPath} must not call Math.random()`
        );
        assert.equal(
          codeOnly.includes("node:crypto"),
          false,
          `${relPath} must remain browser-safe (no node:crypto)`
        );
      }
    }
  });

  it("5. Keeps DVIDS implemented=false, marks ECB implemented=true, and preserves legacy classic-bottom layout fallback", () => {
    assert.equal(PLANNED_EXTERNAL_RANKER_PROVIDERS.dvids.implemented, false);
    assert.equal(PLANNED_EXTERNAL_RANKER_PROVIDERS.ecb.implemented, true);

    // Legacy manuscript with neither editorialLayoutMode nor TOP_5_24H/ONE_MINUTE_BRIEF
    const legacyMode = resolveEffectiveEditorialLayoutMode({
      manuscript: {
        meta: {
          title: "Projet historique",
          pubdate: "2026-01-01T00:00:00Z",
          byline: "Rédaction",
        },
        segments: [],
      },
    });
    assert.equal(legacyMode, "classic-bottom");
  });
});
