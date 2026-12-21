import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  FALLBACK_OLLAMA_MODEL,
  resolveDefaultOllamaModel,
} from "@/config/ollamaConfig";
import {
  WORDS_PER_SECOND,
  buildDefaultConfig,
  defaultBrands,
} from "@/lib/constants";
import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
} from "@/lib/indexedDbStorage";
import { estimateSegmentDurationFromText } from "@/lib/manuscriptProcessor";
import {
  clearLastStoragePersistenceStatus,
  getLastStoragePersistenceStatus,
  onStoragePersistenceError,
  resetInMemoryStorageCachesForTesting,
  saveGeneration,
  saveGenerationAsync,
  type GenerationRecord,
  type StoragePersistenceStatus,
} from "@/lib/storage";

const ROOT = process.cwd();

function collectProductionSourceFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectProductionSourceFiles(full));
    } else if (
      /\.(ts|tsx|js|jsx)$/.test(entry.name) &&
      !/\.test\.(ts|tsx|js|jsx)$/.test(entry.name)
    ) {
      files.push(full);
    }
  }
  return files;
}

function createQuotaFailingIdbFactory(): IDBFactory {
  const dbObj = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    close: () => {},
    onversionchange: null,
    transaction: () => {
      const quotaErr = new Error("QuotaExceededError: browser storage quota exceeded");
      quotaErr.name = "QuotaExceededError";
      const tx: Record<string, unknown> = {
        error: quotaErr,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          put: () => {
            const req: Record<string, unknown> = {
              error: quotaErr,
              onerror: null,
              onsuccess: null,
            };
            queueMicrotask(() => {
              if (typeof req.onerror === "function") {
                (req.onerror as () => void)();
              } else if (typeof tx.onerror === "function") {
                (tx.onerror as () => void)();
              }
            });
            return req;
          },
          get: () => ({ onsuccess: null, onerror: null }),
          getAll: () => ({ onsuccess: null, onerror: null }),
          delete: () => {},
        }),
      };
      return tx;
    },
  };

  return {
    open: () => {
      const openReq: Record<string, unknown> = {
        result: dbObj,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        if (typeof openReq.onsuccess === "function") {
          (openReq.onsuccess as () => void)();
        }
      });
      return openReq as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

afterEach(() => {
  configureIndexedDbFactory(null);
  clearIndexedDbMemoryFallback();
  resetInMemoryStorageCachesForTesting();
  clearLastStoragePersistenceStatus();
});

describe("LOT-4 — Final Cleanup, Config Consolidation, UI Stub Removal & Storage Quota Resilience", () => {
  it("1. Centralizes Ollama model resolution in src/config/ollamaConfig.ts with zero duplicate literals", () => {
    assert.equal(FALLBACK_OLLAMA_MODEL, "jpacifico/chocolatine-2.1:q4_k_m");
    assert.equal(
      resolveDefaultOllamaModel({
        viteEnv: { VITE_OLLAMA_MODEL: "mistral-nemo:latest" },
        processEnv: { OLLAMA_MODEL: "llama3.2:latest" },
      }),
      "mistral-nemo:latest"
    );
    assert.equal(
      resolveDefaultOllamaModel({
        viteEnv: {},
        processEnv: { OLLAMA_MODEL: "qwen2.5:7b" },
      }),
      "qwen2.5:7b"
    );
    assert.equal(resolveDefaultOllamaModel({ viteEnv: {}, processEnv: {} }), FALLBACK_OLLAMA_MODEL);

    const srcFiles = collectProductionSourceFiles(path.join(ROOT, "src"));
    const serverFiles = collectProductionSourceFiles(path.join(ROOT, "server"));
    const allowedFile = path.normalize(path.join(ROOT, "src/config/ollamaConfig.ts"));

    const duplicates: string[] = [];
    for (const file of [...srcFiles, ...serverFiles, path.join(ROOT, "server.ts")]) {
      if (path.normalize(file) === allowedFile) continue;
      const content = fs.readFileSync(file, "utf8");
      if (content.includes("jpacifico/chocolatine-2.1:q4_k_m")) {
        duplicates.push(path.relative(ROOT, file));
      }
    }
    assert.deepEqual(
      duplicates,
      [],
      `Found duplicate hardcoded Ollama model literal outside src/config/ollamaConfig.ts: ${duplicates.join(", ")}`
    );
  });

  it("2. Unifies WORDS_PER_SECOND, defaults TTS to msedge-tts, and bundles offline ambient audio asset", () => {
    assert.equal(WORDS_PER_SECOND, 2.4);
    assert.equal(
      estimateSegmentDurationFromText({
        id: "seg-rate",
        type: "segment",
        style: "bottom",
        mood: "neutral",
        cameraMovement: "zoom-in",
        text: "Un deux trois quatre cinq six sept huit neuf dix onze douze.",
      }),
      5.0
    );

    const cfg = buildDefaultConfig("lot4-test");
    assert.equal(cfg.audio.tts, "msedge-tts");
    assert.equal(cfg.player?.backgroundMusic, "/assets/ambient-news-bed.wav");

    for (const brand of defaultBrands) {
      if (brand.config?.player?.backgroundMusic) {
        assert.ok(
          brand.config.player.backgroundMusic.startsWith("/assets/"),
          `Brand ${brand.id} backgroundMusic must use bundled local /assets/ asset`
        );
      }
    }

    const wavPath = path.join(ROOT, "public/assets/ambient-news-bed.wav");
    assert.equal(fs.existsSync(wavPath), true, "Bundled ambient-news-bed.wav must exist");
    const wavBuf = fs.readFileSync(wavPath);
    assert.equal(wavBuf.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(wavBuf.subarray(8, 12).toString("ascii"), "WAVE");

    const srcFiles = collectProductionSourceFiles(path.join(ROOT, "src"));
    const externalAudioRefs = srcFiles.filter((file) =>
      fs.readFileSync(file, "utf8").includes("actions.google.com")
    );
    assert.deepEqual(
      externalAudioRefs.map((f) => path.relative(ROOT, f)),
      [],
      "Zero external actions.google.com audio URLs may remain in src/"
    );
  });

  it("3. Removes dead Upload stub and window.open popup in EditConfig.tsx and deletes orphaned files", () => {
    const editConfigPath = path.join(ROOT, "src/components/EditPage/EditConfig.tsx");
    const editConfigSource = fs.readFileSync(editConfigPath, "utf8");
    assert.equal(editConfigSource.includes("window.open"), false);
    assert.equal(editConfigSource.includes("<Upload"), false);
    assert.equal(editConfigSource.includes("<Modal"), true);

    const orphanFiles = new Set([
      "src/components/Player/SceneCanvasLayer.tsx",
      "src/lib/sectionedScript.ts",
      "src/lib/ollamaStatus.ts",
    ]);
    const activeFiles = [
      ...collectProductionSourceFiles(path.join(ROOT, "src")),
      ...collectProductionSourceFiles(path.join(ROOT, "server")),
      path.join(ROOT, "server.ts"),
      path.join(ROOT, "package.json"),
      path.join(ROOT, "tsconfig.json"),
      path.join(ROOT, "vite.config.ts"),
    ].filter((filePath) => !orphanFiles.has(path.relative(ROOT, filePath).replace(/\\/g, "/")));

    const orphanRefRe = /\b(?:vitest|SceneCanvasLayer|sectionedScript|ollamaStatus)\b/;
    const staleRefs = activeFiles
      .filter((filePath) => fs.existsSync(filePath) && orphanRefRe.test(fs.readFileSync(filePath, "utf8")))
      .map((filePath) => path.relative(ROOT, filePath));
    assert.deepEqual(
      staleRefs,
      [],
      `Zero active production/config references to orphaned modules or vitest may remain: ${staleRefs.join(", ")}`
    );

    const ollamaClientSource = fs.readFileSync(
      path.join(ROOT, "src/services/ollamaClient.ts"),
      "utf8"
    );
    assert.equal(ollamaClientSource.includes("generateScriptWithOllama"), false);

    assert.equal(fs.existsSync(path.join(ROOT, "api")), true, "api/ directory must be preserved");
    assert.equal(
      fs.existsSync(path.join(ROOT, "plugins")),
      true,
      "plugins/ directory must be preserved"
    );
  });

  it("4. Surfaces IndexedDB QuotaExceededError failures via structured status & callback recommending JSON backup", async () => {
    configureIndexedDbFactory(createQuotaFailingIdbFactory());

    const cfg = buildDefaultConfig("lot4-quota");
    const largeEditionRecord: GenerationRecord = {
      id: "lot4-top5-quota",
      projectId: "lot4-top5-quota",
      brandId: "e24-modern",
      config: cfg,
      project: {
        id: "lot4-top5-quota",
        name: "TOP 5 — Les infos des dernières 24h",
        isDailyEdition: true,
        storyCount: 5,
      },
      edition: {
        isDailyEdition: true,
        editionDate: "2026-12-15",
        editionTitle: "TOP 5",
        broadcastStyle: "TOP_5_24H",
        storyCount: 5,
        selectedCategories: ["france"],
      },
      data: [
        {
          storyId: "story-quota-1",
          articleUrl: "https://example.fr/story-1",
          manuscript: {
            meta: {
              title: "Sujet volumineux",
              pubdate: "2026-12-15T08:00:00Z",
              byline: "Rédaction",
            },
            segments: [
              {
                id: "seg-q-1",
                type: "segment",
                style: "bottom",
                mood: "neutral",
                cameraMovement: "zoom-in",
                text: "À Paris, le budget est voté.",
              },
            ],
          },
        },
      ],
      createdDate: "2026-12-15T08:00:00Z",
      updatedAt: "2026-12-15T08:00:00Z",
    };

    const surfacedEvents: StoragePersistenceStatus[] = [];
    const unsubscribe = onStoragePersistenceError((status) => {
      surfacedEvents.push(status);
    });

    try {
      const asyncStatus = await saveGenerationAsync(largeEditionRecord);
      assert.equal(asyncStatus.ok, false);
      assert.equal(asyncStatus.isQuotaExceeded, true);
      assert.equal(asyncStatus.kind, "quota_exceeded");
      assert.match(asyncStatus.recommendedAction || "", /Sauvegarde JSON/i);

      assert.equal(surfacedEvents.length >= 1, true);
      assert.equal(surfacedEvents[0].isQuotaExceeded, true);
      assert.equal(getLastStoragePersistenceStatus()?.ok, false);
      assert.equal(getLastStoragePersistenceStatus()?.isQuotaExceeded, true);

      // Also confirm fire-and-forget saveGeneration notifies listener on async IDB QuotaExceededError
      clearLastStoragePersistenceStatus();
      let callbackTriggered: StoragePersistenceStatus | null = null;
      saveGeneration(largeEditionRecord, {
        onPersistError: (st) => {
          callbackTriggered = st;
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(callbackTriggered);
      assert.equal((callbackTriggered as StoragePersistenceStatus).isQuotaExceeded, true);
      assert.equal(getLastStoragePersistenceStatus()?.kind, "quota_exceeded");
    } finally {
      unsubscribe();
    }
  });
});
