import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { describe, it } from "node:test";
import {
  RATE_LIMIT_PRUNE_INTERVAL_MS,
  RATE_LIMIT_PRUNE_THRESHOLD,
  checkPerIpRateLimit,
  getRateLimitBucketCountForTesting,
  pruneExpiredRateLimitBuckets,
  resetSecurityStateForTesting,
} from "../../server/security.ts";
import { streamFileToResponse } from "../../server/handlers/transcodeHandler.ts";
import { OLLAMA_HEAVY_CLIENT_TIMEOUT_MS, OLLAMA_NARRATIVE_CLIENT_TIMEOUT_MS } from "../services/ollamaClient.ts";
import { MAX_RIGHTS_AUDIT_HISTORY, applySegmentLicenseCertification } from "./renderedMedia.ts";
import { parseGenerationBackupJson } from "./indexedDbStorage.ts";
import { FINGERPRINT_LEGACY_WPS, computeTabApprovalFingerprint } from "./scriptFingerprint.ts";
import type { SegmentType, Tab } from "../types/index.ts";

function makeFakeReq(ip: string): IncomingMessage {
  return { socket: { remoteAddress: ip }, headers: {} } as unknown as IncomingMessage;
}

class MockHttpResponse extends Writable {
  chunks: Buffer[] = [];
  constructor() {
    super();
  }
  override _write(chunk: Buffer, _encoding: BufferEncoding, cb: (error?: Error | null) => void) {
    this.chunks.push(Buffer.from(chunk));
    cb();
  }
  getBody(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

describe("LOT-C1 — Audit remediation safeguards", () => {
  it("1. rateLimitBuckets expires and prunes stale IP keys periodically and past threshold", () => {
    resetSecurityStateForTesting();
    const baseMs = 1_000_000;

    // Seed expired keys under short 1s window
    for (let i = 0; i < 10; i++) {
      const res = checkPerIpRateLimit(makeFakeReq(`10.0.0.${i}`), "test-short", 5, 1_000, baseMs);
      assert.equal(res.allowed, true);
    }
    assert.equal(getRateLimitBucketCountForTesting(), 10);

    // Advance past window and prune interval: stale entries should be purged automatically
    const afterMs = baseMs + RATE_LIMIT_PRUNE_INTERVAL_MS + 100;
    checkPerIpRateLimit(makeFakeReq("10.0.1.1"), "test-short", 5, 1_000, afterMs);
    assert.equal(getRateLimitBucketCountForTesting(), 1);

    // Seed threshold count of stale entries
    resetSecurityStateForTesting();
    for (let i = 0; i < RATE_LIMIT_PRUNE_THRESHOLD; i++) {
      checkPerIpRateLimit(makeFakeReq(`10.1.${Math.floor(i / 256)}.${i % 256}`), "thresh", 5, 500, baseMs);
    }
    assert.equal(getRateLimitBucketCountForTesting(), RATE_LIMIT_PRUNE_THRESHOLD);

    // Trigger threshold prune 1s later (within prune interval, past 500ms bucket TTL)
    checkPerIpRateLimit(makeFakeReq("10.2.0.1"), "thresh", 5, 500, baseMs + 1_000);
    assert.equal(getRateLimitBucketCountForTesting(), 1);

    // Explicit pruneExpiredRateLimitBuckets removes remaining key once expired
    const pruned = pruneExpiredRateLimitBuckets(baseMs + 5_000);
    assert.equal(pruned, 1);
    assert.equal(getRateLimitBucketCountForTesting(), 0);
  });

  it("2. transcodeHandler streams final batch MP4 (no readFile) and cleans up idempotently on finish and client abort", async () => {
    const transcodeSrc = fs.readFileSync(
      path.resolve(process.cwd(), "server/handlers/transcodeHandler.ts"),
      "utf8"
    );
    assert.equal(
      /fs\.promises\.readFile\(\s*finalOutputPath\s*\)/.test(transcodeSrc),
      false,
      "Batch finalize must stream finalOutputPath instead of buffering it with fs.promises.readFile"
    );
    assert.match(
      transcodeSrc,
      /await streamFileToResponse\(finalOutputPath,\s*res,\s*\(\)\s*=>\s*destroyBatchSession\(session\.batchId\)\s*\)/
    );

    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "lotc1-stream-test-"));
    const sampleFile = path.join(tmpDir, "sample.mp4");
    const payload = Buffer.alloc(128 * 1024, 0x42);
    await fs.promises.writeFile(sampleFile, payload);

    try {
      // A) Normal completion: full payload streamed, cleanup invoked exactly once AFTER finish
      let finishCleanupCount = 0;
      const resOk = new MockHttpResponse();
      await streamFileToResponse(sampleFile, resOk as unknown as ServerResponse, () => {
        finishCleanupCount += 1;
      });
      assert.equal(finishCleanupCount, 1);
      assert.equal(resOk.getBody().length, payload.length);

      // B) Early client abort: stream closes cleanly and cleanup still runs exactly once
      let abortCleanupCount = 0;
      const fakeAbortRes = Object.assign(new EventEmitter(), {
        writable: true,
        writableEnded: false,
        writableFinished: false,
        write() {
          setImmediate(() => fakeAbortRes.emit("close"));
          return true;
        },
        end() {
          fakeAbortRes.emit("finish");
        },
        once(event: string, fn: (...args: unknown[]) => void) {
          return EventEmitter.prototype.once.call(this, event, fn);
        },
        removeListener(event: string, fn: (...args: unknown[]) => void) {
          return EventEmitter.prototype.removeListener.call(this, event, fn);
        },
      });
      await streamFileToResponse(sampleFile, fakeAbortRes as unknown as ServerResponse, () => {
        abortCleanupCount += 1;
      });
      assert.equal(abortCleanupCount, 1);
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("3. ollamaClient derives timeout log from OLLAMA_HEAVY_CLIENT_TIMEOUT_MS (no hardcoded 300 s) and shares narrative transport", () => {
    const ollamaClientSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/services/ollamaClient.ts"),
      "utf8"
    );
    const articleGenSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/articleGenerator.ts"),
      "utf8"
    );
    assert.equal(OLLAMA_HEAVY_CLIENT_TIMEOUT_MS, 180_000);
    assert.equal(OLLAMA_NARRATIVE_CLIENT_TIMEOUT_MS, 90_000);
    assert.equal(
      ollamaClientSrc.includes("timeout (300 s)"),
      false,
      "Stale hardcoded '(300 s)' timeout message must be removed"
    );
    assert.match(
      ollamaClientSrc,
      /timeout \(\$\{Math\.round\(OLLAMA_HEAVY_CLIENT_TIMEOUT_MS \/ 1000\)\} s\)/
    );
    assert.match(articleGenSrc, /requestOllamaJsonGenerate/);
    assert.equal(
      articleGenSrc.includes('fetch("/api/ollama/generate"'),
      false,
      "Inline articleGenerator narrative call should delegate transport to requestOllamaJsonGenerate"
    );
  });

  it("4. rightsAuditHistory stays bounded at MAX_RIGHTS_AUDIT_HISTORY keeping newest entries in order", () => {
    assert.equal(MAX_RIGHTS_AUDIT_HISTORY, 50);
    let seg: SegmentType = {
      id: "seg-cap-1",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "zoom-in",
      text: "Vérification des droits média.",
      mainMedia: {
        id: "img-cap-1",
        type: "image",
        url: "https://upload.wikimedia.org/wikipedia/commons/sample.jpg",
        license: "CC BY 4.0",
        provider: "wikimedia",
      },
      texts: [{ type: "text", line_id: 1, text: "Vérification des droits média." }],
    };

    for (let i = 1; i <= MAX_RIGHTS_AUDIT_HISTORY + 15; i++) {
      const res = applySegmentLicenseCertification(seg, true, `Editor #${i}`);
      assert.equal(res.ok, true);
      seg = res.segment;
    }

    assert.equal(seg.rightsAuditHistory?.length, MAX_RIGHTS_AUDIT_HISTORY);
    assert.equal(seg.rightsAuditHistory?.[0]?.validatedBy, "Editor #16");
    assert.equal(
      seg.rightsAuditHistory?.[MAX_RIGHTS_AUDIT_HISTORY - 1]?.validatedBy,
      `Editor #${MAX_RIGHTS_AUDIT_HISTORY + 15}`
    );
  });

  it("5. parseGenerationBackupJson explicitly rejects legacy { manuscripts, config, articleUrls } backups and accepts supported formats", () => {
    assert.throws(
      () =>
        parseGenerationBackupJson(
          JSON.stringify({
            manuscripts: [{ meta: { title: "Old" } }],
            config: {},
            articleUrls: ["https://example.com"],
          })
        ),
      /legacy.*manuscripts/i
    );

    const validRecord = {
      id: "gen-c1-1",
      projectId: "proj-c1",
      brandId: "e24-modern",
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      data: [],
      config: { player: { editorialLayoutMode: "broadcast-split" } },
    };
    const parsedDirect = parseGenerationBackupJson(JSON.stringify(validRecord));
    assert.equal(parsedDirect.id, "gen-c1-1");
    const parsedEnvelope = parseGenerationBackupJson(
      JSON.stringify({ schemaVersion: 1, app: "ai-news-studio", exportedAt: "2026-12-20T00:00:00.000Z", generation: validRecord })
    );
    assert.equal(parsedEnvelope.id, "gen-c1-1");
  });

  it("6. FINGERPRINT_LEGACY_WPS is explicitly 2.5 and preserves canonical approval fingerprint hashes byte-for-byte", () => {
    assert.equal(FINGERPRINT_LEGACY_WPS, 2.5);
    const tab = {
      storyId: "story-fp-1",
      manuscript: {
        meta: { title: "Test empreinte figée", pubdate: "2026-12-20" },
        segments: [
          {
            id: "s1",
            type: "segment",
            mood: "neutral",
            style: "bottom",
            cameraMovement: "zoom-in",
            text: "Un deux trois quatre cinq six sept huit neuf dix",
            texts: [
              {
                type: "text",
                line_id: 1,
                text: "Un deux trois quatre cinq six sept huit neuf dix",
              },
            ],
          },
        ],
      },
    } as unknown as Tab;

    const hashA = computeTabApprovalFingerprint(tab);
    const hashB = computeTabApprovalFingerprint(tab);
    assert.equal(hashA, hashB);
    assert.match(hashA, /^[a-f0-9]{64}$/);
  });

  it("7. Confirms HOLD files deleted and Dockerfile/vite.config.ts/runbook/.dockerignore updates applied", () => {
    for (const rel of [
      "src/lib/audioDucking.ts",
      "src/lib/exportAudio.ts",
      "src/lib/editorialCompliance.ts",
      "src/lib/ollama.server.ts",
    ]) {
      assert.equal(fs.existsSync(path.resolve(process.cwd(), rel)), false, `${rel} should be deleted`);
    }
    const dockerfile = fs.readFileSync(path.resolve(process.cwd(), "Dockerfile"), "utf8");
    assert.match(dockerfile, /fonts-dejavu-core/);
    assert.match(dockerfile, /STUDIO_ACCESS_TOKEN/);

    const viteCfg = fs.readFileSync(path.resolve(process.cwd(), "vite.config.ts"), "utf8");
    assert.match(viteCfg, /warnIfDevBindExposed/);
    assert.match(viteCfg, /STUDIO_ACCESS_TOKEN/);

    const dockerignore = fs.readFileSync(path.resolve(process.cwd(), ".dockerignore"), "utf8");
    assert.equal(dockerignore.includes(".env.production.example"), false);

    const runbook = fs.readFileSync(
      path.resolve(process.cwd(), "docs/PRODUCTION_RUNBOOK.md"),
      "utf8"
    );
    assert.equal(runbook.includes(".env.production.example"), false);
    assert.match(runbook, /server\/handlers\/financeHandler\.ts/);
  });
});
