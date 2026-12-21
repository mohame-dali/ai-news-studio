import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import {
  buildDraftWatermarkFilter,
  buildMuxFfmpegArgs,
  escapeFfmpegFilterValue,
  handleTranscodeRequest,
  resetDraftWatermarkCapabilitiesCacheForTesting,
} from "../../server/handlers/transcodeHandler.ts";
import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
  idbSaveGeneration,
  isIndexedDbAvailable,
} from "./indexedDbStorage";
import {
  getStoragePersistenceStatus,
  resetInMemoryStorageCachesForTesting,
  saveGenerationAsync,
  subscribeStoragePersistenceStatus,
  type GenerationRecord,
  type StoragePersistenceState,
} from "./storage";
import { buildDefaultConfig } from "./constants";

function makeSampleRecord(id: string): GenerationRecord {
  return {
    id,
    projectId: id,
    brandId: "e24-modern",
    config: buildDefaultConfig("e24-modern"),
    project: { id, name: "Test Persistance LOT-C", isUserSaved: true },
    data: [
      {
        storyId: `story-${id}`,
        articleUrl: "https://example.fr/test",
        manuscript: {
          meta: {
            title: "Test persistance",
            pubdate: "2026-12-19T10:00:00Z",
            byline: "Rédaction",
          },
          segments: [
            {
              id: "seg-1",
              type: "segment",
              style: "bottom",
              mood: "neutral",
              cameraMovement: "zoom-in",
              text: "À Paris, le test vérifie le stockage local.",
            },
          ],
        },
      },
    ],
    createdDate: "2026-12-19T10:00:00Z",
    updatedAt: "2026-12-19T10:00:00Z",
  };
}

function createSilentWavBuffer(durationSec = 1, sampleRate = 48000): Buffer {
  const numChannels = 2;
  const bitsPerSample = 16;
  const numSamples = Math.round(durationSec * sampleRate);
  const dataSize = numSamples * numChannels * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

describe("LOT-C — Server-side draft watermark & honest persistence status", () => {
  it("1. escapeFfmpegFilterValue and buildDraftWatermarkFilter handle Windows drive colons, drawbox fallback, and single -vf flag", () => {
    assert.equal(
      escapeFfmpegFilterValue("C:\\Windows\\Fonts\\arial.ttf"),
      "C\\:/Windows/Fonts/arial.ttf"
    );

    const drawtextSpec = buildDraftWatermarkFilter(540, 960, {
      drawtextSupported: true,
      fontPath: "C:\\Windows\\Fonts\\arial.ttf",
    });
    assert.equal(drawtextSpec.mode, "drawtext");
    assert.ok(drawtextSpec.filter.includes("fontfile='C\\:/Windows/Fonts/arial.ttf'"));
    assert.ok(drawtextSpec.filter.includes("BROUILLON NON CERTIFIÉ"));

    const drawboxSpec = buildDraftWatermarkFilter(960, 540, {
      drawtextSupported: false,
      fontPath: null,
    });
    assert.equal(drawboxSpec.mode, "drawbox-fallback");
    assert.ok(drawboxSpec.filter.includes("drawbox="));

    // Odd dimensions + watermark must produce EXACTLY ONE -vf flag
    const combinedArgs = buildMuxFfmpegArgs({
      framePattern: "/tmp/frame-%06d.jpg",
      audioPath: "/tmp/audio.wav",
      outputPath: "/tmp/out.mp4",
      fps: 2,
      expectedDuration: 1,
      width: 541,
      height: 960,
      draftMode: true,
      draftWatermarkFilter: drawtextSpec.filter,
    });
    const vfFlags = combinedArgs.filter((arg) => arg === "-vf");
    assert.equal(vfFlags.length, 1, "Must emit exactly one -vf flag");
    const vfValue = combinedArgs[combinedArgs.indexOf("-vf") + 1];
    assert.ok(vfValue.startsWith("scale=trunc(iw/2)*2:trunc(ih/2)*2,drawtext="));

    // Certified export (no watermark filter) never receives draft watermark
    const certifiedArgs = buildMuxFfmpegArgs({
      framePattern: "/tmp/frame-%06d.jpg",
      audioPath: "/tmp/audio.wav",
      outputPath: "/tmp/out.mp4",
      fps: 30,
      expectedDuration: 10,
      width: 1080,
      height: 1920,
      draftMode: false,
    });
    assert.equal(certifiedArgs.includes("-vf"), false);
  });

  it("2. Real /api/transcode/draft smoke test (540x960) returns HTTP 200 with X-Draft-Watermark header and cleans up temp dir", async () => {
    const ffmpegBin = process.env.FFMPEG_PATH || "ffmpeg";
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lotc-draft-smoke-"));
    try {
      const sampleFrame = path.join(tmpDir, "frame.jpg");
      const gen = spawnSync(
        ffmpegBin,
        ["-y", "-f", "lavfi", "-i", "color=c=0x1e293b:s=540x960:d=1", "-frames:v", "1", sampleFrame],
        { encoding: "utf8" }
      );
      assert.equal(gen.status, 0, `FFmpeg frame fixture failed: ${gen.stderr}`);
      const frameBase64 = fs.readFileSync(sampleFrame).toString("base64");
      const audioBase64 = createSilentWavBuffer(1, 48000).toString("base64");

      const payload = JSON.stringify({
        fps: 2,
        width: 540,
        height: 960,
        frameCount: 2,
        frameFormat: "jpeg",
        expectedDuration: 1,
        isDraft: true,
        framesBase64: [frameBase64, frameBase64],
        audioWavBase64: audioBase64,
      });

      resetDraftWatermarkCapabilitiesCacheForTesting();

      const req = Readable.from([Buffer.from(payload, "utf8")]) as unknown as IncomingMessage;
      req.method = "POST";
      req.url = "/api/transcode/draft";
      req.headers = {
        host: "127.0.0.1:3000",
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(payload, "utf8")),
      };
      req.socket = { remoteAddress: "127.0.0.1" } as IncomingMessage["socket"];
      req.on = req.on.bind(req);

      let statusCode = 200;
      const headers: Record<string, string> = {};
      const bodyChunks: Buffer[] = [];
      let endResolve!: () => void;
      const ended = new Promise<void>((resolve) => {
        endResolve = resolve;
      });
      const EventEmitter = (await import("node:events")).EventEmitter;
      const resEmitter = new EventEmitter();
      const res = Object.assign(resEmitter, {
        headersSent: false,
        get statusCode() {
          return statusCode;
        },
        set statusCode(v: number) {
          statusCode = v;
        },
        setHeader(name: string, val: string | number) {
          headers[name.toLowerCase()] = String(val);
        },
        getHeader(name: string) {
          return headers[name.toLowerCase()];
        },
        write(chunk: Buffer | string) {
          bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          return true;
        },
        end(chunk?: Buffer | string) {
          if (chunk) {
            bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          this.headersSent = true;
          this.emit("finish");
          this.emit("close");
          endResolve();
          return this;
        },
      }) as unknown as ServerResponse;

      const handled = await handleTranscodeRequest(req, res);
      await ended;
      assert.equal(handled, true);
      assert.equal(statusCode, 200, `Unexpected draft transcode status ${statusCode}: ${Buffer.concat(bodyChunks).toString("utf8")}`);
      assert.equal(headers["x-export-mode"], "draft-non-certified");
      assert.ok(
        headers["x-draft-watermark"] === "drawtext" ||
          headers["x-draft-watermark"] === "drawbox-fallback",
        `Expected X-Draft-Watermark header, got ${headers["x-draft-watermark"]}`
      );
      assert.ok(Buffer.concat(bodyChunks).byteLength > 1000, "Draft MP4 should be non-empty");

      // Check no stray temp work directories were left behind from this request
      const stray = fs
        .readdirSync(os.tmpdir())
        .filter((name) => name.startsWith("ainews-transcode-"));
      assert.equal(stray.length, 0, `Stray transcode temp directories found: ${stray.join(", ")}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      resetDraftWatermarkCapabilitiesCacheForTesting();
    }
  });

  it("3. IndexedDB unavailable reports degraded localstorage_only and transitions to memory_only when localStorage also fails", async () => {
    const prevLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;
    const prevIndexedDb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    const observed: StoragePersistenceState[] = [];
    const unsubscribe = subscribeStoragePersistenceStatus((state) => observed.push(state));

    try {
      clearIndexedDbMemoryFallback();
      resetInMemoryStorageCachesForTesting();
      configureIndexedDbFactory(null);
      delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;

      // Case A: IDB unavailable, localStorage writable -> localstorage_only
      const store = new Map<string, string>();
      (globalThis as { localStorage?: Storage }).localStorage = {
        get length() {
          return store.size;
        },
        clear: () => store.clear(),
        getItem: (k: string) => store.get(k) ?? null,
        key: (i: number) => Array.from(store.keys())[i] ?? null,
        removeItem: (k: string) => {
          store.delete(k);
        },
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      };

      assert.equal(await isIndexedDbAvailable(), false);
      const idbDirect = await idbSaveGeneration(makeSampleRecord("lotc-idb-null"));
      assert.equal(idbDirect.ok, false);
      assert.equal(idbDirect.reason, "indexeddb_unavailable");

      const statusLs = await saveGenerationAsync(makeSampleRecord("lotc-ls-only"));
      assert.equal(statusLs.persistenceMode, "localstorage_only");
      assert.equal(statusLs.degraded, true);
      assert.equal(statusLs.ok, true);
      assert.equal(getStoragePersistenceStatus().mode, "localstorage_only");
      assert.equal(getStoragePersistenceStatus().degraded, true);

      // Case B: IDB unavailable AND localStorage throws -> memory_only
      (globalThis as { localStorage?: Storage }).localStorage = {
        length: 0,
        clear: () => undefined,
        getItem: () => null,
        key: () => null,
        removeItem: () => undefined,
        setItem: () => {
          throw new Error("SecurityError: localStorage blocked");
        },
      };

      const statusMem = await saveGenerationAsync(makeSampleRecord("lotc-mem-only"));
      assert.equal(statusMem.persistenceMode, "memory_only");
      assert.equal(statusMem.degraded, true);
      assert.equal(statusMem.ok, false);
      assert.equal(getStoragePersistenceStatus().mode, "memory_only");
      assert.equal(getStoragePersistenceStatus().degraded, true);

      assert.ok(observed.some((s) => s.mode === "localstorage_only"));
      assert.ok(observed.some((s) => s.mode === "memory_only"));
    } finally {
      unsubscribe();
      configureIndexedDbFactory(null);
      if (prevLocalStorage === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        (globalThis as { localStorage?: Storage }).localStorage = prevLocalStorage;
      }
      if (prevIndexedDb !== undefined) {
        (globalThis as { indexedDB?: IDBFactory }).indexedDB = prevIndexedDb;
      }
      resetInMemoryStorageCachesForTesting();
    }
  });
});
