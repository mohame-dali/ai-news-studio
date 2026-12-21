import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  applyBrollAssetsToSegment,
  formatVideoThumbnailSrc,
  hydrateSegmentBroll,
  removeSubBeatAssetOnSegment,
  resolveSegmentThumbnailPreviewMode,
  segmentNeedsBrollHydration,
  selectSubBeatAssetOnSegment,
} from "@/lib/sceneVideoHydration";
import { evaluateSegmentMediaRights } from "@/lib/renderedMedia";
import type { ImageType, MediaAsset, SegmentType, Tab, VideoType } from "@/types";

function makeTestVideo(url: string, posterUrl?: string): VideoType {
  return {
    type: "video",
    url,
    ...(posterUrl ? { posterUrl } : {}),
    videoAsset: {
      id: "vid-test",
      title: "Test video",
      duration: 8,
      streamUrls: { mp4: url },
    },
  };
}

function makeTestImage(url: string): ImageType {
  return {
    type: "image",
    url,
    imageAsset: {
      id: "img-test",
      size: { width: 1080, height: 1920 },
      url,
    },
  };
}

function makeSampleSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  return {
    id: "seg-1",
    text: "Des satellites de la NASA observent la fonte des glaciers au Groenland.",
    mood: "informative",
    style: "bottom",
    cameraMovement: "none",
    graphicMode: "auto",
    ...overrides,
  };
}

function makeSampleTab(segment: SegmentType): Tab {
  return {
    name: "Climat Arctique",
    projectId: "web-1234",
    storyId: "story-1",
    editorialStatus: "draft",
    manuscript: {
      meta: {
        title: "Fonte des glaciers : nouvelles observations satellites au Groenland",
        pubdate: "2026-03-01",
        byline: "Rédaction",
      },
      segments: [segment],
    },
    audio: {},
    renderEngine: "canvas",
  };
}

describe("Vite public asset import fix", () => {
  it("keeps public/assets/geo/flag-palettes.json intact while geoFlagPalettes imports from src/assets/geo", () => {
    const publicJsonPath = path.resolve(process.cwd(), "public/assets/geo/flag-palettes.json");
    const srcJsonPath = path.resolve(process.cwd(), "src/assets/geo/flag-palettes.json");
    const importerPath = path.resolve(process.cwd(), "src/scenes/templates/geoFlagPalettes.ts");

    assert.equal(fs.existsSync(publicJsonPath), true, "public flag-palettes.json must remain present");
    assert.equal(fs.existsSync(srcJsonPath), true, "src/assets/geo/flag-palettes.json must exist");
    assert.equal(
      fs.readFileSync(srcJsonPath, "utf-8"),
      fs.readFileSync(publicJsonPath, "utf-8")
    );

    const importerSource = fs.readFileSync(importerPath, "utf-8");
    assert.equal(importerSource.includes("public/"), false, "src code must not import from public/");
    assert.match(importerSource, /assets\/geo\/flag-palettes\.json/);
  });
});

describe("Scene B-roll hydration and rights activation", () => {
  it("detects when a loaded segment needs B-roll hydration", () => {
    const emptySeg = makeSampleSegment();
    assert.equal(segmentNeedsBrollHydration(emptySeg), true);

    const blankUrlSeg = makeSampleSegment({
      mainMedia: makeTestVideo("   "),
    });
    assert.equal(segmentNeedsBrollHydration(blankUrlSeg), true);

    const withSubBeatSeg = makeSampleSegment({
      subBeatAssets: [
        {
          provider: "nasa",
          mediaType: "video",
          url: "https://images-assets.nasa.gov/video/demo/demo~orig.mp4",
          license: "Public domain",
          attribution: "NASA",
        },
      ],
    });
    assert.equal(segmentNeedsBrollHydration(withSubBeatSeg), false);
  });

  it("hydrates up to 4 commercial-safe B-roll assets, activates external media, and certifies open licenses", async () => {
    const baseSeg = makeSampleSegment({
      scene: {
        id: "scene-kinetic-1",
        type: "kinetic-type",
        title: "Fonte des glaciers",
        kicker: "Observation",
        headline: "Fonte des glaciers",
      },
      graphicMode: "quote",
    });
    const tab = makeSampleTab(baseSeg);

    const mockPool: MediaAsset[] = [
      {
        provider: "nasa",
        mediaType: "video",
        mediaId: "nasa-1",
        url: "https://images-assets.nasa.gov/video/glacier-1/glacier-1~orig.mp4",
        posterUrl: "https://images-assets.nasa.gov/video/glacier-1/glacier-1~thumb.jpg",
        durationSec: 12,
        license: "Public domain",
        attribution: "NASA Goddard",
        editorialUseAllowed: true,
      },
      {
        provider: "wikimedia",
        mediaType: "video",
        mediaId: "wm-2",
        url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Arctic_ice.webm",
        durationSec: 9,
        license: "CC BY-SA 4.0",
        attribution: "Wikimedia Contributor",
        editorialUseAllowed: true,
      },
      {
        provider: "pexels",
        mediaType: "video",
        mediaId: "px-3",
        url: "https://videos.pexels.com/video-files/12345/12345-hd.mp4",
        posterUrl: "https://images.pexels.com/videos/12345/preview.jpg",
        durationSec: 10,
        license: "Pexels License",
        attribution: "Pexels Video",
        editorialUseAllowed: true,
      },
      {
        provider: "wikimedia",
        mediaType: "image",
        mediaId: "wm-4",
        url: "https://upload.wikimedia.org/wikipedia/commons/b/bc/Greenland_coast.jpg",
        license: "CC0",
        attribution: "Open Archive",
        editorialUseAllowed: true,
      },
      {
        provider: "pixabay",
        mediaType: "video",
        mediaId: "pb-5",
        url: "https://cdn.pixabay.com/video/extra.mp4",
        license: "Pixabay License",
        attribution: "Extra clip beyond 4",
        editorialUseAllowed: true,
      },
    ];

    const result = await hydrateSegmentBroll({
      segment: baseSeg,
      tab,
      fetchCandidates: async () => mockPool,
    });

    assert.equal(result.hydrated, true);
    assert.equal(result.assets.length, 4);
    assert.equal(result.segment.subBeatAssets?.length, 4);
    assert.equal(result.segment.mainMedia?.type, "video");
    assert.equal(
      result.segment.mainMedia && "url" in result.segment.mainMedia
        ? result.segment.mainMedia.url
        : undefined,
      "https://images-assets.nasa.gov/video/glacier-1/glacier-1~orig.mp4"
    );
    assert.equal(
      result.segment.mainMedia && "posterUrl" in result.segment.mainMedia
        ? result.segment.mainMedia.posterUrl
        : undefined,
      "https://images-assets.nasa.gov/video/glacier-1/glacier-1~thumb.jpg"
    );
    // Blocking fallback scene & quote graphicMode cleared so external media activates Carte de Droits
    assert.equal(result.segment.scene, undefined);
    assert.equal(result.segment.graphicMode, "auto");
    assert.equal(result.segment.licenseValidated, true);
    assert.ok(result.segment.rightsAudit?.validatedAt);

    const rights = evaluateSegmentMediaRights(result.segment);
    assert.equal(rights.status, "licensed");
    assert.equal(rights.requiresCertification, true);
  });

  it("refuses auto-certification when license is restricted (CC BY-NC) or unknown", () => {
    const seg = makeSampleSegment();
    const updated = applyBrollAssetsToSegment(seg, [
      {
        provider: "wikimedia",
        mediaType: "video",
        url: "https://upload.wikimedia.org/wikipedia/commons/c/cd/NonCommercial.webm",
        license: "CC BY-NC 4.0",
        attribution: "Author NC",
        editorialUseAllowed: false,
      },
    ]);

    assert.equal(updated.licenseValidated, false);
    assert.equal(updated.rightsAudit, undefined);
    const rights = evaluateSegmentMediaRights(updated);
    assert.notEqual(rights.status, "licensed");
  });

  it("switches active subBeatAsset clip and promotes or clears on removal", () => {
    const baseSeg = applyBrollAssetsToSegment(makeSampleSegment(), [
      {
        provider: "nasa",
        mediaType: "video",
        url: "https://example.com/clip-1.mp4",
        license: "Public domain",
        attribution: "Clip 1",
      },
      {
        provider: "wikimedia",
        mediaType: "image",
        url: "https://example.com/clip-2.jpg",
        license: "CC BY 4.0",
        attribution: "Clip 2",
      },
    ]);

    const switched = selectSubBeatAssetOnSegment(baseSeg, 1);
    assert.equal(switched.mainMedia?.type, "image");
    assert.equal(
      switched.mainMedia && "url" in switched.mainMedia ? switched.mainMedia.url : undefined,
      "https://example.com/clip-2.jpg"
    );

    const afterRemoveActive = removeSubBeatAssetOnSegment(switched, 1);
    assert.equal(afterRemoveActive.subBeatAssets?.length, 1);
    assert.equal(afterRemoveActive.mainMedia?.type, "video");

    const afterRemoveLast = removeSubBeatAssetOnSegment(afterRemoveActive, 0);
    assert.equal(afterRemoveLast.subBeatAssets, undefined);
    assert.equal(afterRemoveLast.mainMedia, undefined);
    assert.equal(afterRemoveLast.licenseValidated, false);
  });
});

describe("Never-black thumbnail preview mode resolution", () => {
  it("appends #t=0.1 and preserves posterUrl for valid playable videos", () => {
    assert.equal(
      formatVideoThumbnailSrc("https://cdn.example.com/video.mp4"),
      "https://cdn.example.com/video.mp4#t=0.1"
    );
    assert.equal(
      formatVideoThumbnailSrc("https://cdn.example.com/video.mp4#t=2"),
      "https://cdn.example.com/video.mp4#t=2"
    );

    const resolved = resolveSegmentThumbnailPreviewMode({
      media: makeTestVideo(
        "https://cdn.example.com/video.mp4",
        "https://cdn.example.com/poster.jpg"
      ),
      hasVideoError: false,
    });

    assert.equal(resolved.mode, "video");
    assert.equal(resolved.videoSrc, "https://cdn.example.com/video.mp4#t=0.1");
    assert.equal(resolved.posterUrl, "https://cdn.example.com/poster.jpg");
  });

  it("falls back to Canvas 2D thumbnail when video errors, URL is invalid, or only a procedural scene exists", () => {
    assert.equal(
      resolveSegmentThumbnailPreviewMode({
        media: makeTestVideo("https://cdn.example.com/broken.mp4"),
        hasVideoError: true,
      }).mode,
      "canvas"
    );

    assert.equal(
      resolveSegmentThumbnailPreviewMode({
        media: makeTestVideo(""),
      }).mode,
      "canvas"
    );

    assert.equal(
      resolveSegmentThumbnailPreviewMode({
        media: makeTestVideo("undefined"),
      }).mode,
      "canvas"
    );

    const sceneOnlySeg = makeSampleSegment({
      mainMedia: undefined,
      scene: {
        id: "scene-chart-1",
        type: "d3-chart",
        title: "Capacité solaire",
        chartKind: "bar",
        kicker: "Énergie",
        data: [{ label: "2025", value: 42 }],
      },
    });
    assert.equal(
      resolveSegmentThumbnailPreviewMode({
        media: undefined,
        segment: sceneOnlySeg,
      }).mode,
      "canvas"
    );
  });

  it("falls back to Canvas 2D thumbnail if an image fails to load", () => {
    assert.equal(
      resolveSegmentThumbnailPreviewMode({
        media: makeTestImage("https://cdn.example.com/photo.jpg"),
        hasImageError: false,
      }).mode,
      "image"
    );

    assert.equal(
      resolveSegmentThumbnailPreviewMode({
        media: makeTestImage("https://cdn.example.com/broken.jpg"),
        hasImageError: true,
      }).mode,
      "canvas"
    );
  });
});
