import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { evaluateEditionGate, validateExportExecution } from "@/lib/editorialGate";
import {
  applySegmentLicenseCertification,
  evaluateEditionMediaRights,
} from "@/lib/renderedMedia";
import {
  computeTabScriptFingerprint,
  isTabApprovalValid,
} from "@/lib/scriptFingerprint";
import { applyTabEditorialStatus, revalidateApprovedTabs } from "@/lib/storage";
import { createSceneGeometryCache } from "@/scenes/registry";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import {
  buildSegmentRenderSpec,
  buildTimelineSpecFromManuscripts,
  buildTimelineSpecFromTabs,
  DEFAULT_RENDER_FPS,
  resolveSegmentHotspot,
} from "@/scenes/renderSpec";
import {
  ANFS_MAGIC,
  ANFS_MIME_TYPE,
  encodeFrameSequenceBundle,
  encodeSilentWavBlob,
} from "@/services/videoExportRecorder";
import {
  renderSpecSchema,
  timelineSpecSchema,
  type ImageType,
  type ProcessedManuscript,
  type SegmentType,
  type Tab,
} from "@/types";
import {
  muxFrameSequenceToMp4,
  parseFrameSequenceStreamToWorkDir,
  probeMedia,
  validateFrameSequenceHeader,
} from "../../plugins/viteTranscodePlugin";

function makeAudioBuffer(durationSec: number, sampleRate = 24000): AudioBuffer {
  const length = Math.round(durationSec * sampleRate);
  const data = new Float32Array(length);
  data.fill(0.1);
  return {
    duration: length / sampleRate,
    sampleRate,
    numberOfChannels: 1,
    length,
    getChannelData: () => data,
  } as unknown as AudioBuffer;
}

function makeCertifiedImage(overrides: Partial<ImageType> = {}): ImageType {
  return {
    type: "image",
    url: "https://upload.wikimedia.org/wikipedia/commons/p0c-photo.jpg",
    source: "Wikimedia Commons",
    author: "Lucie Bernard",
    license: "CC-BY-4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    licenseValidated: true,
    imageAsset: {
      id: "p0c-img-1",
      size: { width: 1200, height: 800 },
    },
    hotspot: {
      x: 120,
      y: 80,
      width: 240,
      height: 160,
      x_norm: 0.25,
      y_norm: 0.3,
    },
    blurRegions: [{ x: 0.4, y: 0.2, w: 0.15, h: 0.15 }],
    ...overrides,
  };
}

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  const id = overrides.id ?? "seg-1";
  const text = overrides.text ?? "La transition énergétique européenne s'accélère en 2026.";
  return {
    id,
    type: "segment",
    style: "bottom",
    mood: "neutral",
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
        end: 3.0,
      },
    ],
    start: 0,
    end: 3.0,
    ...overrides,
  };
}

function createRecordingCanvasContext(): {
  ctx: CanvasRenderingContext2D;
  calls: string[];
} {
  const calls: string[] = [];
  const noop = (name: string) => (...args: unknown[]) => {
    calls.push(`${name}:${JSON.stringify(args.map((a) => (typeof a === "number" ? Number(a.toFixed(3)) : typeof a === "object" ? "[obj]" : a)))}`);
  };

  const ctx = {
    font: "16px sans-serif",
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    lineJoin: "round",
    textAlign: "left",
    textBaseline: "middle",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetY: 0,
    globalAlpha: 1,
    filter: "none",
    save: noop("save"),
    restore: noop("restore"),
    beginPath: noop("beginPath"),
    closePath: noop("closePath"),
    moveTo: noop("moveTo"),
    lineTo: noop("lineTo"),
    rect: noop("rect"),
    roundRect: noop("roundRect"),
    clip: noop("clip"),
    fill: noop("fill"),
    stroke: noop("stroke"),
    arc: noop("arc"),
    translate: noop("translate"),
    scale: noop("scale"),
    rotate: noop("rotate"),
    fillText: noop("fillText"),
    strokeText: noop("strokeText"),
    fillRect: noop("fillRect"),
    clearRect: noop("clearRect"),
    drawImage: noop("drawImage"),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    measureText: (text: string) => {
      const match = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
      const px = match ? Number(match[1]) : 16;
      return { width: text.length * px * 0.56 } as TextMetrics;
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    calls,
  };
}

describe("P0-C Shared RenderSpec, TimelineSpec, renderFrameAtTime & /api/transcode Frame Muxing", () => {
  it("1. Validates RenderSpec, Hotspot, SegmentTimeline, and TimelineSpec contracts while preserving P0-B durations", () => {
    const media = makeCertifiedImage();
    const hotspot = resolveSegmentHotspot(media);
    assert.deepEqual(hotspot, { x: 0.25, y: 0.3, scale: 1 });

    // Derived pixel-box hotspot when x_norm/y_norm are absent
    const pixelHotspot = resolveSegmentHotspot(
      makeCertifiedImage({
        hotspot: { x: 300, y: 200, width: 600, height: 400 },
      })
    );
    assert.deepEqual(pixelHotspot, { x: 0.5, y: 0.5, scale: 1 });

    const seg = makeSegment({ id: "seg-a", mainMedia: media });
    const renderSpec = buildSegmentRenderSpec({
      segment: seg,
      startFrom: 0,
      endAt: 4.2,
      width: 1080,
      height: 1920,
    });
    assert.equal(renderSpecSchema.parse(renderSpec).fps, DEFAULT_RENDER_FPS);
    assert.deepEqual(renderSpec.hotspot, { x: 0.25, y: 0.3, scale: 1 });

    const m1: ProcessedManuscript = {
      meta: { title: "Sujet 1", pubdate: "2026-12-01", byline: "Rédaction" },
      segments: [seg],
    };
    const m2: ProcessedManuscript = {
      meta: { title: "Sujet 2", pubdate: "2026-12-01", byline: "Rédaction" },
      segments: [
        makeSegment({
          id: "seg-b",
          scene: {
            type: "big-number",
            provenance: "AI_RECONSTRUCTION",
            value: 42,
            unit: "%",
          },
        }),
      ],
    };

    const { timelineSpec } = buildTimelineSpecFromManuscripts([m1, m2], {
      "0:seg-a": makeAudioBuffer(4.2),
      "1:seg-b": makeAudioBuffer(2.8),
    });

    const parsedTimeline = timelineSpecSchema.parse(timelineSpec);
    assert.equal(parsedTimeline.segments.length, 2);
    assert.equal(parsedTimeline.audioCues.length, 2);
    assert.equal(parsedTimeline.segments[0].audioDuration, 4.2);
    assert.equal(parsedTimeline.segments[0].effectiveDuration, 4.2);
    assert.equal(parsedTimeline.segments[1].start, 4.2);
    assert.equal(parsedTimeline.segments[1].end, 7.0);
    assert.equal(parsedTimeline.audioCues[1].tabIndex, 1);
  });

  it("2. Guarantees deterministic pixel/draw-call parity in renderFrameAtTime across preview and export", () => {
    const imgMedia = makeCertifiedImage();
    const loadedImages = new Map<string, HTMLImageElement | null>([
      [
        imgMedia.url,
        {
          naturalWidth: 1200,
          naturalHeight: 800,
        } as unknown as HTMLImageElement,
      ],
    ]);

    const manuscripts: ProcessedManuscript[] = [
      {
        meta: { title: "Énergie", pubdate: "2026-12-01", byline: "Rédaction" },
        segments: [
          makeSegment({
            id: "seg-photo",
            category: "Europe",
            mainMedia: imgMedia,
          }),
        ],
      },
      {
        meta: { title: "Chiffre", pubdate: "2026-12-01", byline: "Rédaction" },
        segments: [
          makeSegment({
            id: "seg-ai-scene",
            category: "France",
            scene: {
              type: "big-number",
              provenance: "AI_RECONSTRUCTION",
              formattedValue: "42 %",
              contextText: "Progression constatée",
            },
          }),
        ],
      },
    ];

    const { timelineSpec } = buildTimelineSpecFromManuscripts(manuscripts, {
      "0:seg-photo": makeAudioBuffer(3.0),
      "1:seg-ai-scene": makeAudioBuffer(3.0),
    });

    // Render identical timestamps in two completely fresh Context + Cache instances (Preview vs Export)
    for (const timeSec of [1.25, 3.12, 4.5]) {
      const previewCtx = createRecordingCanvasContext();
      const exportCtx = createRecordingCanvasContext();

      const previewRes = renderFrameAtTime(previewCtx.ctx, {
        timeSec,
        manuscripts,
        timelineSpec,
        width: 1080,
        height: 1920,
        fps: 30,
        showLogo: true,
        loadedImages,
        sceneCache: createSceneGeometryCache(),
      });

      const exportRes = renderFrameAtTime(exportCtx.ctx, {
        timeSec,
        manuscripts,
        timelineSpec,
        width: 1080,
        height: 1920,
        fps: 30,
        showLogo: true,
        loadedImages,
        sceneCache: createSceneGeometryCache(),
      });

      assert.ok(previewRes && exportRes);
      assert.deepEqual(previewRes.renderSpec, exportRes.renderSpec);
      assert.equal(previewRes.segmentId, exportRes.segmentId);
      assert.equal(previewRes.attributionText, exportRes.attributionText);
      assert.deepEqual(
        previewCtx.calls,
        exportCtx.calls,
        `Expected identical Canvas 2D command stream at t=${timeSec}s`
      );

      if (timeSec === 1.25) {
        assert.equal(previewRes.hasActiveMediaRender, true);
        assert.match(previewRes.attributionText, /Lucie Bernard/);
      }
      if (timeSec === 3.12) {
        assert.equal(previewRes.transitionState.active, true);
        assert.equal(previewRes.transitionState.kind, "story-wipe");
      }
      if (timeSec === 4.5) {
        assert.ok(
          previewCtx.calls.some((c) => c.includes("Reconstitution visuelle")),
          "Mandatory AI_RECONSTRUCTION disclosure pill must be drawn in shared renderer"
        );
      }
    }
  });

  it("3. Streams ANFS frame sequence + WAV audio through /api/transcode muxer into a verified H.264/AAC MP4", async () => {
    const tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "p0c-transcode-test-")
    );
    try {
      // Generate one genuine valid JPEG frame using system FFmpeg
      const sampleJpgPath = path.join(tmpDir, "sample.jpg");
      const gen = spawnSync("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=#1e3a8a:s=320x180:d=0.04",
        "-vframes",
        "1",
        sampleJpgPath,
      ]);
      assert.equal(gen.status, 0, `FFmpeg sample frame failed: ${gen.stderr?.toString()}`);
      const jpgBytes = await fs.promises.readFile(sampleJpgPath);
      const jpgBlob = new Blob([jpgBytes], { type: "image/jpeg" });

      const fps = 30;
      const expectedDuration = 1.0;
      const frameCount = 30;
      const audioWavBlob = encodeSilentWavBlob(expectedDuration, 24000);
      const frameBlobs = Array.from({ length: frameCount }, () => jpgBlob);

      const bundle = encodeFrameSequenceBundle({
        fps,
        width: 320,
        height: 180,
        expectedDuration,
        frameFormat: "jpeg",
        audioWavBlob,
        frameBlobs,
      });
      assert.equal(bundle.type, ANFS_MIME_TYPE);

      const bundleBytes = Buffer.from(await bundle.arrayBuffer());
      assert.equal(bundleBytes.subarray(0, 4).toString("ascii"), ANFS_MAGIC);

      // Stream bundle through the server parser into an isolated work dir (feeding small chunks to verify framing)
      const muxDir = path.join(tmpDir, "mux-work");
      await fs.promises.mkdir(muxDir);

      const chunkSize = 1024;
      async function* chunkedStream() {
        for (let offset = 0; offset < bundleBytes.length; offset += chunkSize) {
          yield bundleBytes.subarray(offset, Math.min(bundleBytes.length, offset + chunkSize));
        }
      }

      const parsed = await parseFrameSequenceStreamToWorkDir(
        Readable.from(chunkedStream()),
        muxDir
      );
      assert.equal(parsed.header.frameCount, frameCount);
      assert.equal(parsed.header.fps, fps);
      assert.equal(fs.existsSync(parsed.audioPath), true);

      const outputMp4 = path.join(muxDir, "verified.mp4");
      const muxed = await muxFrameSequenceToMp4({
        framePattern: parsed.framePattern,
        audioPath: parsed.audioPath,
        outputPath: outputMp4,
        fps,
        expectedDuration,
      });

      const probed = await probeMedia(muxed.outputPath);
      assert.ok(probed.formatName.split(",").includes("mp4"));
      assert.ok(
        probed.streams.some((s) => s.codec_type === "video" && s.codec_name === "h264")
      );
      assert.ok(
        probed.streams.some((s) => s.codec_type === "audio" && s.codec_name === "aac")
      );
      assert.ok(
        Math.abs(probed.duration - expectedDuration) <= 0.5,
        `Expected ~${expectedDuration}s MP4 duration, got ${probed.duration}s`
      );
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("4. Rejects malformed/unsafe frame-sequence headers and preserves P0-A + P0-B + Phase 2 gates", () => {
    assert.throws(
      () =>
        validateFrameSequenceHeader({
          fps: 0,
          width: 1080,
          height: 1920,
          frameCount: 10,
          expectedDuration: 1,
          frameFormat: "jpeg",
          audioByteLength: 1000,
        }),
      /FPS/
    );

    assert.throws(
      () =>
        validateFrameSequenceHeader({
          fps: 30,
          width: 1080,
          height: 1920,
          frameCount: 10,
          expectedDuration: 1,
          frameFormat: "../../etc/passwd" as unknown as "jpeg",
          audioByteLength: 1000,
        }),
      /Format/
    );

    // P0-A + P0-B + Phase 2 preservation check
    const certifiedSeg = applySegmentLicenseCertification(
      makeSegment({
        id: "seg-pres",
        mainMedia: makeCertifiedImage({ licenseValidated: false }),
      }),
      true,
      "Éditeur Chef"
    ).segment;

    const baseTab: Tab = {
      storyId: "p0c-pres",
      articleUrl: "https://news.example.com/p0c",
      projectId: "p0c-pres",
      editorialStatus: "under_review",
      accessStatus: "readable",
      sourceMetadata: {
        accessStatus: "readable",
        independentSourceCount: 1,
        sourceTitle: "Préservation",
        sourceUrl: "https://news.example.com/p0c",
        facts: [{ fact: "La transition énergétique européenne s'accélère en 2026." }],
      },
      manuscript: {
        meta: {
          title: "Préservation",
          articleUrl: "https://news.example.com/p0c",
          pubdate: "2026-12-01T08:00:00Z",
          byline: "Rédaction",
          sources: [{ name: "AFP", url: "https://www.afp.com" }],
        },
        segments: [certifiedSeg],
      },
    };
    const approvedTab = applyTabEditorialStatus([baseTab], "p0c-pres", "approved", "OK")[0];
    const fpBefore = computeTabScriptFingerprint(approvedTab);

    const { rawTimeline, timelineSpec } = buildTimelineSpecFromTabs([approvedTab], {
      "0:seg-pres": makeAudioBuffer(3.8),
    });

    assert.equal(timelineSpec.segments[0].audioDuration, 3.8);
    assert.equal(timelineSpec.segments[0].effectiveDuration, 3.8);
    assert.equal(computeTabScriptFingerprint(rawTimeline.tabs[0]), fpBefore);
    assert.equal(evaluateEditionMediaRights(rawTimeline.tabs).canExport, true);
    assert.equal(isTabApprovalValid(rawTimeline.tabs[0]).reason, "production_changed");

    const reapprovedTabs = applyTabEditorialStatus(
      rawTimeline.tabs,
      "p0c-pres",
      "approved",
      "OK"
    );
    const stableTimeline = buildTimelineSpecFromTabs(reapprovedTabs, {
      "0:seg-pres": makeAudioBuffer(3.8),
    });
    assert.equal(isTabApprovalValid(stableTimeline.rawTimeline.tabs[0]).valid, true);
    assert.equal(revalidateApprovedTabs(stableTimeline.rawTimeline.tabs).invalidatedStories.length, 0);
    assert.equal(evaluateEditionGate(stableTimeline.rawTimeline.tabs).canExport, true);
    assert.equal(evaluateEditionMediaRights(stableTimeline.rawTimeline.tabs).canExport, true);
    assert.equal(
      validateExportExecution({ tabs: stableTimeline.rawTimeline.tabs, exportType: "Vertical" }).allowed,
      true
    );
  });
});
