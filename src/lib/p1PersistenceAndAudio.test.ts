import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { buildDefaultConfig } from "@/lib/constants";
import { buildStoryTabFromResult, type SingleStoryGenerationResult } from "@/lib/editionBuilder";
import { verifyScriptAgainstSource } from "@/lib/editorialVerifier";
import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
  deleteAudioBlobRecord,
  getAllRightsAuditRecords,
  getAudioBlobRecord,
  getCachedMediaSearch,
  idbGetGeneration,
  MEDIA_CACHE_TTL_MS,
  saveAudioBlobRecord,
  saveRightsAuditRecord,
  setCachedMediaSearch,
  STORE_AUDIO_BLOBS,
  STORE_GENERATIONS,
  STORE_MEDIA_CACHE,
  STORE_PROJECTS,
  STORE_RIGHTS_AUDITS,
} from "@/lib/indexedDbStorage";
import {
  getTabCustomAudioLookupKey,
  syncEditionAudioTimeline,
  type AudioBufferLike,
} from "@/lib/manuscriptProcessor";
import {
  exportGenerationBackup,
  getGeneration,
  hydrateStorageFromIndexedDb,
  importGenerationBackupJson,
  loadGenerationAsync,
  resetInMemoryStorageCachesForTesting,
  saveGeneration,
  type GenerationRecord,
} from "@/lib/storage";
import { resolveTikTokMetadataFacts } from "@/lib/tiktokMetadata";
import { buildTimelineSpecFromTabs } from "@/scenes/renderSpec";
import {
  buildSynchronizedAudioOnlyExport,
  clearClientTtsCaches,
  resolveEditionTtsAudioBuffers,
} from "@/services/ttsService";
import { prepareExportAudioSchedule } from "@/services/videoExportRecorder";
import type { RankedNewsItem, SegmentType, Tab } from "@/types";
import { loadEnvFiles } from "../../server/env.ts";
import { createAppServer } from "../../server.ts";

function createInMemoryIdbFactory(): {
  factory: IDBFactory;
  stores: Map<string, Map<string, unknown>>;
} {
  const stores = new Map<string, Map<string, unknown>>();
  const keyPaths = new Map<string, string>();

  const makeReq = <T>(executor: () => T) => {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === "function") {
          (req.onsuccess as () => void)();
        }
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === "function") {
          (req.onerror as () => void)();
        }
      }
    });
    return req;
  };

  const dbObj = {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string, opts?: { keyPath?: string }) => {
      if (!stores.has(name)) {
        stores.set(name, new Map());
      }
      keyPaths.set(name, opts?.keyPath || "id");
      return {};
    },
    close: () => {},
    onversionchange: null,
    transaction: (storeName: string) => {
      const store = stores.get(storeName) || new Map();
      const keyPath = keyPaths.get(storeName) || "id";
      const tx: Record<string, unknown> = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          put: (value: Record<string, unknown>) => {
            const key = String(value[keyPath]);
            store.set(key, value);
            queueMicrotask(() => {
              if (typeof tx.oncomplete === "function") {
                (tx.oncomplete as () => void)();
              }
            });
          },
          get: (key: IDBValidKey) => makeReq(() => store.get(String(key))),
          getAll: () => makeReq(() => Array.from(store.values())),
          delete: (key: IDBValidKey) => {
            store.delete(String(key));
            queueMicrotask(() => {
              if (typeof tx.oncomplete === "function") {
                (tx.oncomplete as () => void)();
              }
            });
          },
        }),
      };
      return tx;
    },
  };

  const factory = {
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
        if (!stores.has(STORE_GENERATIONS) && typeof openReq.onupgradeneeded === "function") {
          (openReq.onupgradeneeded as () => void)();
        }
        if (typeof openReq.onsuccess === "function") {
          (openReq.onsuccess as () => void)();
        }
      });
      return openReq;
    },
  };

  return {
    factory: factory as unknown as IDBFactory,
    stores,
  };
}

function createMockLocalStorage(throwOnWrite = false): Storage & {
  backing: Map<string, string>;
} {
  const backing = new Map<string, string>();
  return {
    backing,
    get length() {
      return backing.size;
    },
    clear: () => backing.clear(),
    getItem: (key: string) => backing.get(key) ?? null,
    key: (idx: number) => Array.from(backing.keys())[idx] ?? null,
    removeItem: (key: string) => {
      backing.delete(key);
    },
    setItem: (key: string, value: string) => {
      if (throwOnWrite) {
        const err = new Error("QuotaExceededError");
        err.name = "QuotaExceededError";
        throw err;
      }
      backing.set(key, value);
    },
  };
}

function makeAudioBuffer(
  durationSec: number,
  fillValue = 0.25,
  sampleRate = 24000
): AudioBufferLike {
  const length = Math.round(durationSec * sampleRate);
  const channel = new Float32Array(length);
  channel.fill(fillValue);
  return {
    duration: length / sampleRate,
    sampleRate,
    numberOfChannels: 1,
    length,
    getChannelData: () => channel,
  };
}

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  const id = overrides.id ?? "seg-1";
  const text = overrides.text ?? "Le budget européen 2026 atteint 192 milliards d'euros.";
  return {
    id,
    type: "segment",
    mood: "neutral",
    style: "bottom",
    cameraMovement: "zoom-in",
    text,
    texts: [
      {
        type: "text",
        line_id: 1,
        text,
        displayText: text,
        who: "default",
        start: 0,
        end: 3.5,
      },
    ],
    start: 0,
    end: 3.5,
    ...overrides,
  };
}

const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;

afterEach(() => {
  configureIndexedDbFactory(null);
  clearIndexedDbMemoryFallback();
  resetInMemoryStorageCachesForTesting();
  clearClientTtsCaches();
  if (originalLocalStorage === undefined) {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  } else {
    (globalThis as { localStorage?: Storage }).localStorage = originalLocalStorage;
  }
});

describe("P1 Persistence, IndexedDB Blobs, Custom Voiceovers, Facts Metadata & Standalone Server", () => {
  it("1. Migrates legacy localStorage projects to IndexedDB, handles AudioRecorder Blobs, 24h media cache, rights audits, and JSON backups", async () => {
    const idb = createInMemoryIdbFactory();
    configureIndexedDbFactory(idb.factory);
    const mockLs = createMockLocalStorage(false);
    (globalThis as { localStorage?: Storage }).localStorage = mockLs;

    const cfg = buildDefaultConfig("legacy-p1");
    const legacyRecord: GenerationRecord = {
      id: "legacy-p1",
      projectId: "legacy-p1",
      brandId: "default",
      config: cfg,
      project: { id: "legacy-p1", name: "Projet Historique P1" },
      editorialStatus: "under_review",
      createdDate: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-01T08:00:00.000Z",
      data: [
        {
          storyId: "story-legacy-1",
          articleUrl: "https://example.fr/article",
          manuscript: {
            meta: {
              title: "Projet Historique P1",
              pubdate: "2026-12-01T08:00:00.000Z",
              byline: "Rédaction",
            },
            segments: [makeSegment({ id: "seg-a" })],
          },
        },
      ],
    };

    mockLs.setItem("videofy_generations", JSON.stringify({ "legacy-p1": legacyRecord }));
    mockLs.setItem(
      "videofy_projects",
      JSON.stringify([{ id: "legacy-p1", name: "Projet Historique P1" }])
    );

    const migration = await hydrateStorageFromIndexedDb(true);
    assert.equal(migration.migratedCount, 1);
    assert.ok(idb.stores.get(STORE_GENERATIONS)?.has("legacy-p1"));
    assert.ok(idb.stores.get(STORE_PROJECTS)?.has("legacy-p1"));

    // Clear both memory caches and localStorage to prove loadGenerationAsync reads directly from IndexedDB
    mockLs.clear();
    resetInMemoryStorageCachesForTesting();
    const loadedFromIdb = await loadGenerationAsync("legacy-p1");
    assert.ok(loadedFromIdb);
    assert.equal(loadedFromIdb.project.name, "Projet Historique P1");

    // QuotaExceededError on localStorage must not crash saveGeneration -> IndexedDB still persists cleanly
    (globalThis as { localStorage?: Storage }).localStorage = createMockLocalStorage(true);
    saveGeneration({
      ...loadedFromIdb,
      id: "large-idb-only",
      projectId: "large-idb-only",
      project: { id: "large-idb-only", name: "Édition Multi-Sujets Lourde" },
    });
    await new Promise((r) => setTimeout(r, 15));
    const fromDbDirect = await idbGetGeneration("large-idb-only");
    assert.equal(fromDbDirect?.project.name, "Édition Multi-Sujets Lourde");

    // JSON export/import backup round-trip
    const backupJson = exportGenerationBackup("large-idb-only");
    resetInMemoryStorageCachesForTesting();
    mockLs.clear();
    const restored = importGenerationBackupJson(backupJson);
    assert.equal(restored.id, "large-idb-only");
    assert.equal(getGeneration("large-idb-only")?.project.name, "Édition Multi-Sujets Lourde");
    assert.throws(() => importGenerationBackupJson("{}"), /invalide/);

    // AudioRecorder Blob persistence in IndexedDB audioBlobs (seconds duration, never byte KB)
    const audioBytes = new Uint8Array([10, 20, 30, 40, 50]);
    const recBlob = new Blob([audioBytes], { type: "audio/webm" });
    await saveAudioBlobRecord({
      id: "rec-test-1",
      blob: recBlob,
      durationSec: 4.37,
      mimeType: "audio/webm",
    });
    assert.ok(idb.stores.get(STORE_AUDIO_BLOBS)?.has("rec-test-1"));
    const fetchedRec = await getAudioBlobRecord("rec-test-1");
    assert.ok(fetchedRec);
    assert.equal(fetchedRec.durationSec, 4.37);
    assert.equal(fetchedRec.blob.size, 5);
    await deleteAudioBlobRecord("rec-test-1");
    assert.equal(await getAudioBlobRecord("rec-test-1"), null);

    // 24h TTL mediaCache
    const now = 1_700_000_000_000;
    await setCachedMediaSearch(
      "wikimedia",
      "paris",
      [{ url: "https://upload.wikimedia.org/p.jpg" }],
      MEDIA_CACHE_TTL_MS,
      now
    );
    assert.ok(idb.stores.get(STORE_MEDIA_CACHE)?.has("wikimedia::paris"));
    const cachedFresh = await getCachedMediaSearch("wikimedia", "paris", now + 1000);
    assert.equal(cachedFresh?.length, 1);
    const cachedExpired = await getCachedMediaSearch(
      "wikimedia",
      "paris",
      now + MEDIA_CACHE_TTL_MS + 1
    );
    assert.equal(cachedExpired, null);

    // Persistent media rights audit records
    await saveRightsAuditRecord(
      {
        mediaId: "m-1",
        source: "Wikimedia Commons",
        license: "CC-BY-4.0",
        validatedAt: "2026-12-01T09:00:00.000Z",
        validatedBy: "Journaliste",
        hash: "sha256-abc",
      },
      { storyId: "story-legacy-1", segmentId: "seg-a" }
    );
    assert.ok(idb.stores.get(STORE_RIGHTS_AUDITS)?.has("m-1::sha256-abc"));
    const audits = await getAllRightsAuditRecords();
    assert.equal(audits.length, 1);
    assert.equal(audits[0].storyId, "story-legacy-1");
  });

  it("2. Persists extracted facts on Tab.sourceMetadata through save/reload, editorialVerifier, and DownloadModal TikTok metadata", async () => {
    const idb = createInMemoryIdbFactory();
    configureIndexedDbFactory(idb.factory);
    (globalThis as { localStorage?: Storage }).localStorage = createMockLocalStorage(false);

    const extractedFacts = [
      {
        fact: "L'investissement européen atteint 42 milliards d'euros en 2026.",
        date: "2026",
        who: "Commission européenne",
        where: "Bruxelles",
        numbers: ["42"],
      },
      {
        fact: "Vingt-sept États membres ont ratifié l'accord lundi.",
        numbers: ["27"],
      },
    ];

    const story: RankedNewsItem = {
      id: "news-1",
      title: "Plan européen 2026",
      link: "https://news.example.fr/plan-2026",
      source: "AFP",
      sourceId: "afp",
      pubDate: "2026-12-01T07:00:00.000Z",
      region: "europe",
      category: "europe",
      relatedSources: ["AFP"],
      sourceCount: 1,
      score: 95,
      reason: "Major policy story",
      isAiRanked: true,
    };

    const genResult: SingleStoryGenerationResult = {
      projectId: "proj-facts-1",
      manuscript: {
        meta: {
          title: "Plan européen 2026",
          pubdate: "2026-12-01T07:00:00.000Z",
          byline: "AFP",
          sources: [{ name: "AFP", url: story.link }],
        },
        segments: [
          makeSegment({
            id: "seg-facts-1",
            text: "Le plan atteint 42 milliards d'euros en 2026 à Bruxelles.",
          }),
        ],
      },
      sourceArticle: {
        title: "Plan européen 2026",
        content: "Résumé bref sans chiffres détaillés.",
        importedAt: "2026-12-01T07:05:00.000Z",
        fetcherId: "web",
      },
      facts: extractedFacts,
      sourceMetadata: {
        facts: extractedFacts,
        extractedAt: "2026-12-01T07:05:00.000Z",
        sourceTitle: "Plan européen 2026",
        sourceUrl: story.link,
      },
      editorialBeats: {
        quoi: "Plan de 42 milliards d'euros.",
        pourquoi: "Transition industrielle.",
      },
      broadcastCategory: "Europe",
    };

    const builtTab = buildStoryTabFromResult(story, genResult, 0, "standard", "Europe");
    assert.equal(builtTab.sourceMetadata?.facts?.length, 2);
    assert.equal(builtTab.sourceMetadata?.sourceTitle, "Plan européen 2026");

    saveGeneration({
      id: "proj-facts-1",
      projectId: "proj-facts-1",
      brandId: "default",
      config: buildDefaultConfig("proj-facts-1"),
      project: { id: "proj-facts-1", name: "Plan européen 2026" },
      data: [builtTab],
      createdDate: "2026-12-01T07:05:00.000Z",
      updatedAt: "2026-12-01T07:05:00.000Z",
    });

    resetInMemoryStorageCachesForTesting();
    const reloaded = await loadGenerationAsync("proj-facts-1");
    const reloadedTab = reloaded?.data[0];
    assert.ok(reloadedTab?.sourceMetadata?.facts);
    assert.equal(reloadedTab.sourceMetadata.facts[0].numbers?.[0], "42");

    // Without persisted facts, verifier flags "42" & "2026"; WITH persisted facts, it corroborates cleanly!
    const withoutFactsReport = verifyScriptAgainstSource(
      reloadedTab.manuscript.segments,
      reloadedTab.originalArticle
    );
    assert.ok(withoutFactsReport.totalAlerts > 0);

    const withFactsReport = verifyScriptAgainstSource(
      reloadedTab.manuscript.segments,
      reloadedTab.originalArticle,
      reloadedTab.sourceMetadata.facts
    );
    assert.equal(withFactsReport.totalAlerts, 0);

    // DownloadModal TikTok metadata prefers persisted sourceMetadata.facts over rewritten segment sentences
    const resolvedFacts = resolveTikTokMetadataFacts([reloadedTab], [reloadedTab.manuscript]);
    assert.equal(resolvedFacts.length, 2);
    assert.equal(resolvedFacts[0].fact, extractedFacts[0].fact);

    // Legacy tab without sourceMetadata falls back to script segment text
    const legacyOnlyTab: Tab = {
      ...reloadedTab,
      sourceMetadata: undefined,
    };
    const legacyFacts = resolveTikTokMetadataFacts([legacyOnlyTab], [legacyOnlyTab.manuscript]);
    assert.equal(legacyFacts.length, 1);
    assert.match(legacyFacts[0].fact, /42 milliards/);
  });

  it("3. Overrides Edge-TTS with tab.customAudio and segment.customAudio (segment priority, proportional sync, WAV export & zero TTS calls)", async () => {
    const idb = createInMemoryIdbFactory();
    configureIndexedDbFactory(idb.factory);
    clearClientTtsCaches();

    // Persist actual microphone Blobs in IndexedDB audioBlobs for both tab-level & segment-level recordings
    const tabAudioPayload = new Uint8Array([1, 2, 3, 4]);
    const segAudioPayload = new Uint8Array([5, 6, 7, 8]);
    await saveAudioBlobRecord({
      id: "tab-rec-1",
      blob: new Blob([tabAudioPayload], { type: "audio/webm" }),
      durationSec: 6.0,
      mimeType: "audio/webm",
    });
    await saveAudioBlobRecord({
      id: "seg-rec-3",
      blob: new Blob([segAudioPayload], { type: "audio/webm" }),
      durationSec: 2.5,
      mimeType: "audio/webm",
    });

    const tabVoiceBuffer = makeAudioBuffer(6.0, 0.2, 24000);
    const segVoiceBuffer = makeAudioBuffer(2.5, -0.4, 24000);
    const ttsBuffer = makeAudioBuffer(3.0, 0.1, 24000);

    // Tab 0 has tab.customAudio covering seg 0 & seg 1, while seg 2 has segment.customAudio override
    // Tab 1 has normal Edge-TTS text
    const tab0: Tab = {
      storyId: "custom-story-0",
      articleUrl: "custom-0",
      customAudio: {
        id: "tab-rec-1",
        duration: 6.0,
        mimeType: "audio/webm",
      },
      manuscript: {
        meta: {
          title: "Sujet Voix Off Personnalisée",
          pubdate: "2026-12-01",
          byline: "Journaliste",
          customAudio: {
            id: "tab-rec-1",
            duration: 6.0,
            mimeType: "audio/webm",
          },
        },
        segments: [
          makeSegment({ id: "t0-s0", text: "Un deux trois quatre" }),
          makeSegment({ id: "t0-s1", text: "Cinq six sept huit" }),
          makeSegment({
            id: "t0-s2",
            text: "Commentaire spécifique du segment trois.",
            customAudio: {
              id: "seg-rec-3",
              duration: 2.5,
              mimeType: "audio/webm",
            },
          }),
        ],
      },
    };

    const tab1: Tab = {
      storyId: "tts-story-1",
      articleUrl: "tts-1",
      manuscript: {
        meta: {
          title: "Sujet Edge TTS",
          pubdate: "2026-12-01",
          byline: "Rédaction",
        },
        segments: [
          makeSegment({
            id: "t1-s0",
            text: "Dernier sujet synthétisé via Edge TTS.",
          }),
        ],
      },
    };

    const fetchedFor: string[] = [];
    const customResolvedIds: string[] = [];

    const resolved = await resolveEditionTtsAudioBuffers([tab0, tab1], {
      voice: "fr-FR-DeniseNeural",
      customAudioBufferResolver: async (ca) => {
        if (ca.id) customResolvedIds.push(ca.id);
        // Verify Blob also exists in IndexedDB for persisted recordings
        if (ca.id) {
          const rec = await getAudioBlobRecord(ca.id);
          assert.ok(rec && rec.blob.size > 0);
        }
        return ca.id === "tab-rec-1" ? tabVoiceBuffer : segVoiceBuffer;
      },
      fetcher: async (text) => {
        fetchedFor.push(text);
        return {
          audioBase64: "data:audio/mp3;base64,AA==",
          durationSec: 3.0,
          words: [],
          mimeType: "audio/mp3",
          voice: "fr-FR-DeniseNeural",
        };
      },
      decoder: async () => ttsBuffer as unknown as AudioBuffer,
      audioCtx: {} as AudioContext,
    });

    // Edge-TTS MUST NOT be called for any segment inside Tab 0 (covered by tab.customAudio or seg.customAudio)
    assert.deepEqual(fetchedFor, ["Dernier sujet synthétisé via Edge TTS."]);
    assert.deepEqual(customResolvedIds, ["tab-rec-1", "seg-rec-3"]);
    assert.ok(resolved.audioBuffersBySegmentId[getTabCustomAudioLookupKey(0)]);
    assert.ok(resolved.audioBuffersBySegmentId["0:t0-s2"]);
    assert.ok(resolved.audioBuffersBySegmentId["1:t1-s0"]);

    const synced = syncEditionAudioTimeline([tab0, tab1], resolved.audioBuffersBySegmentId);
    assert.equal(synced.cues.length, 4);
    assert.equal(synced.cues[0].customAudioSource, "tab");
    assert.equal(synced.cues[1].customAudioSource, "tab");
    assert.equal(synced.cues[0].tabCustomAudioId, "tab-rec-1");
    assert.equal(synced.cues[2].customAudioSource, "segment");
    assert.equal(synced.cues[3].customAudioSource, undefined);

    // Tab 0 covered segments (t0-s0 + t0-s1) sum cleanly to 6.0s; t0-s2 gets 2.5s; t1-s0 gets 3.0s
    const coveredTotal = Number((synced.cues[0].duration + synced.cues[1].duration).toFixed(3));
    assert.equal(coveredTotal, 6.0);
    assert.equal(synced.cues[2].duration, 2.5);
    assert.equal(synced.cues[3].duration, 3.0);
    assert.equal(synced.totalDuration, 11.5);

    const { timelineSpec } = buildTimelineSpecFromTabs([tab0, tab1], resolved.audioBuffersBySegmentId);
    assert.equal(timelineSpec.audioCues[0].customAudioSource, "tab");
    assert.equal(timelineSpec.audioCues[2].customAudioSource, "segment");

    // Video export scheduler + audio-only WAV export match exact durations & cue order
    const exportSchedule = prepareExportAudioSchedule(
      synced.tabs.map((t) => t.manuscript),
      resolved.audioBuffersBySegmentId,
      0
    );
    assert.equal(exportSchedule.totalMixedDuration, 11.5);

    const wavResult = await buildSynchronizedAudioOnlyExport([tab0, tab1], {
      audioBuffersBySegmentId: resolved.audioBuffersBySegmentId,
    });
    assert.ok(Math.abs(wavResult.wav.totalDuration - 11.5) < 0.01);
    const wavBytes = new Uint8Array(await wavResult.wav.blob.arrayBuffer());
    assert.equal(String.fromCharCode(wavBytes[0], wavBytes[1], wavBytes[2], wavBytes[3]), "RIFF");
  });

  it("4. Serves standalone Node API routes, static dist/, SPA fallback, .env loading, and rejects path traversal", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "p1-server-test-"));
    const distDir = path.join(tmpDir, "dist");
    await fs.promises.mkdir(path.join(distDir, "assets"), { recursive: true });
    await fs.promises.writeFile(
      path.join(distDir, "index.html"),
      "<!doctype html><html><body>AI News Studio SPA</body></html>",
      "utf-8"
    );
    await fs.promises.writeFile(
      path.join(distDir, "assets", "sample.txt"),
      "asset-ok",
      "utf-8"
    );
    await fs.promises.writeFile(
      path.join(tmpDir, ".env.local"),
      "P1_TEST_ENV_LOCAL=from_local_file\n",
      "utf-8"
    );
    await fs.promises.writeFile(
      path.join(tmpDir, ".env"),
      "P1_TEST_ENV_LOCAL=from_env_should_not_override\nP1_TEST_ENV_BASE=from_base\n",
      "utf-8"
    );

    const loadedEnv = loadEnvFiles(tmpDir, true);
    assert.equal(loadedEnv.P1_TEST_ENV_LOCAL, "from_local_file");
    assert.equal(loadedEnv.P1_TEST_ENV_BASE, "from_base");
    delete process.env.P1_TEST_ENV_LOCAL;
    delete process.env.P1_TEST_ENV_BASE;

    const server = createAppServer({ distDir, cwd: tmpDir });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      // 1. /api/news/worldnews-quota JSON endpoint
      const quotaRes = await fetch(`${baseUrl}/api/news/worldnews-quota`);
      assert.equal(quotaRes.status, 200);
      assert.equal(quotaRes.headers.get("x-content-type-options"), "nosniff");
      const quotaJson = await quotaRes.json();
      assert.equal(typeof quotaJson.configured, "boolean");

      // 2. /api/tts/health JSON endpoint
      const ttsHealthRes = await fetch(`${baseUrl}/api/tts/health`);
      assert.equal(ttsHealthRes.status, 200);
      const ttsHealthJson = await ttsHealthRes.json();
      assert.equal(ttsHealthJson.status, "ok");
      assert.equal(ttsHealthJson.provider, "msedge-tts");

      // 3. Unknown /api/* route returns JSON 404 (never HTML SPA fallback)
      const missingApiRes = await fetch(`${baseUrl}/api/unknown-p1-endpoint`);
      assert.equal(missingApiRes.status, 404);
      const missingApiJson = await missingApiRes.json();
      assert.equal(missingApiJson.success, false);

      // 4. Root and client SPA routes serve index.html
      const spaRes = await fetch(`${baseUrl}/mon-projet-editorial`);
      assert.equal(spaRes.status, 200);
      assert.match(await spaRes.text(), /AI News Studio SPA/);

      // 5. Static asset serving
      const assetRes = await fetch(`${baseUrl}/assets/sample.txt`);
      assert.equal(assetRes.status, 200);
      assert.equal(await assetRes.text(), "asset-ok");

      // 6. Missing file with extension returns 404
      const missingAssetRes = await fetch(`${baseUrl}/assets/missing.js`);
      assert.equal(missingAssetRes.status, 404);

      // 7. Encoded path traversal outside dist/ is explicitly blocked (403)
      const traversalRes = await new Promise<{ status: number }>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: addr.port,
            path: "/%2e%2e/package.json",
            method: "GET",
          },
          (res) => {
            res.resume();
            resolve({ status: res.statusCode || 0 });
          }
        );
        req.on("error", reject);
        req.end();
      });
      assert.equal(traversalRes.status, 403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
