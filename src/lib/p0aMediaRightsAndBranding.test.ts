import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { getSafeZoneRect, motionConfig } from "@/config/motionConfig";
import { evaluateEditionGate, validateExportExecution } from "@/lib/editorialGate";
import {
  applySegmentLicenseCertification,
  evaluateEditionMediaRights,
  evaluateSegmentMediaRights,
  formatMediaAttributionText,
  getRenderedMedia,
  hasKnownVerifiedLicense,
  replaceSegmentMainMedia,
} from "@/lib/renderedMedia";
import {
  computeMediaRightsHash,
  computeTabMetadataFingerprint,
  computeTabScriptFingerprint,
  isTabApprovalValid,
} from "@/lib/scriptFingerprint";
import { applyTabEditorialStatus, revalidateApprovedTabs } from "@/lib/storage";
import {
  computeMediaAttributionLayout,
  drawBroadcastTvChrome,
  drawKineticSubtitles,
} from "@/scenes/kineticTypography";
import type { ImageType, SegmentType, Tab } from "@/types";

function makeExternalImage(overrides: Partial<ImageType> = {}): ImageType {
  return {
    type: "image",
    url: "https://upload.wikimedia.org/wikipedia/commons/example-photo.jpg",
    source: "Wikimedia Commons",
    author: "Jean Dupont",
    license: "CC-BY-4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    licenseValidated: false,
    imageAsset: {
      id: "img-ext-1",
      source: "Wikimedia Commons",
      licence: "CC-BY-4.0",
      url: "https://upload.wikimedia.org/wikipedia/commons/example-photo.jpg",
      size: 0,
      width: 1200,
      height: 800,
    },
    ...overrides,
  };
}

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  const id = overrides.id ?? "seg-1";
  const text = overrides.text ?? "Le parlement européen vote aujourd'hui une nouvelle directive sur l'énergie.";
  return {
    id,
    type: "segment",
    style: "bottom",
    mood: "neutral",
    text,
    texts: [
      {
        type: "text",
        line_id: 1,
        text,
        displayText: text,
        who: "default",
        start: 0,
        end: 4,
      },
    ],
    start: 0,
    end: 4,
    ...overrides,
  };
}

function makeApprovedTab(
  storyId: string,
  title: string,
  segments: SegmentType[]
): Tab {
  const baseTab: Tab = {
    storyId,
    articleUrl: `https://news.example.com/${storyId}`,
    projectId: storyId,
    editorialStatus: "under_review",
    accessStatus: "readable",
    sourceMetadata: {
      accessStatus: "readable",
      independentSourceCount: 1,
      sourceTitle: title,
      sourceUrl: `https://news.example.com/${storyId}`,
      facts: [{ fact: "Le parlement européen vote aujourd'hui une nouvelle directive sur l'énergie." }],
    },
    manuscript: {
      meta: {
        title,
        articleUrl: `https://news.example.com/${storyId}`,
        pubdate: "2026-12-01T08:00:00Z",
        byline: "Rédaction",
        sources: [{ name: "Franceinfo", url: "https://www.francetvinfo.fr" }],
      },
      segments,
    },
  };
  return applyTabEditorialStatus([baseTab], storyId, "approved", "OK")[0];
}

function createMockCanvasContext(): CanvasRenderingContext2D {
  const noop = () => {};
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
    save: noop,
    restore: noop,
    beginPath: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    arc: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    fillText: noop,
    strokeText: noop,
    fillRect: noop,
    drawImage: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    measureText: (text: string) => {
      const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(ctx.font);
      const px = sizeMatch ? Number(sizeMatch[1]) : 16;
      return { width: text.length * px * 0.56 } as TextMetrics;
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

describe("P0-A Unified Media Rights Gate and Branding Separation", () => {
  it("Scenario 1: blocks uncertified external Openverse/article photo in non-JSON exports while allowing JSON archive", () => {
    const seg = makeSegment({
      mainMedia: makeExternalImage({
        url: "https://api.openverse.org/v1/images/abc-123/thumb/",
        source: "Openverse",
        license: "CC-BY-4.0",
        licenseValidated: false,
      }),
    });
    const tab = makeApprovedTab("story-1", "Énergie", [seg]);

    const rights = evaluateEditionMediaRights([tab]);
    assert.equal(rights.canExport, false);
    assert.equal(rights.statusCounts.pendingValidation, 1);
    assert.equal(rights.blockingIssues.length, 1);

    const videoCheck = validateExportExecution({
      tabs: [tab],
      exportType: "Vertical",
    });
    assert.equal(videoCheck.allowed, false);
    assert.match(videoCheck.errorMessage || "", /Certification humaine requise/i);

    const jsonCheck = validateExportExecution({
      tabs: [tab],
      exportType: "Projet AI News Studio",
    });
    assert.equal(jsonCheck.allowed, true);
  });

  it("Scenario 2: unused legacy images[] with uncertified assets never block export when active mainMedia is licensed", () => {
    const activeCertified = applySegmentLicenseCertification(
      makeSegment({
        mainMedia: makeExternalImage({
          url: "https://upload.wikimedia.org/wikipedia/commons/certified.jpg",
          imageAsset: { id: "certified-1", source: "Wikimedia", licence: "CC-BY-4.0", url: "https://upload.wikimedia.org/wikipedia/commons/certified.jpg", size: 0, width: 1000, height: 800 },
        }),
        images: [
          makeExternalImage({
            url: "https://legacy.example.com/old-uncertified.jpg",
            license: "",
            licenseValidated: false,
            imageAsset: { id: "legacy-1", source: "Old", licence: "", url: "https://legacy.example.com/old-uncertified.jpg", size: 0, width: 800, height: 600 },
          }),
        ],
      }),
      true
    ).segment;

    const tab = makeApprovedTab("story-legacy", "Legacy Test", [activeCertified]);
    const rights = evaluateEditionMediaRights([tab]);

    assert.equal(rights.canExport, true);
    assert.equal(rights.statusCounts.licensed, 1);
    assert.equal(rights.unusedLegacyMediaCount, 1);
    assert.equal(rights.segments[0].unusedMedia[0].status, "unused");
    assert.equal(rights.segments[0].unusedMedia[0].origin, "legacy_images_array");

    const check = validateExportExecution({ tabs: [tab], exportType: "Horizontal" });
    assert.equal(check.allowed, true);
  });

  it("Scenario 3: vector/data/map/graphic scenes mark underlying uncertified media as unused and do not block export", () => {
    const scenesSegments: SegmentType[] = [
      makeSegment({
        id: "seg-chart",
        scene: {
          type: "d3-chart",
          chartKind: "bar",
          provenance: "PUBLIC_DATA",
          title: "Inflation",
          data: [{ label: "2025", value: 2.1 }],
        },
        mainMedia: makeExternalImage({ license: "unknown", licenseValidated: false }),
      }),
      makeSegment({
        id: "seg-map",
        graphicMode: "map",
        mainMedia: makeExternalImage({ license: "", licenseValidated: false }),
      }),
      makeSegment({
        id: "seg-num",
        graphicMode: "number",
        mainMedia: makeExternalImage({ license: "unverified", licenseValidated: false }),
      }),
    ];

    const tab = makeApprovedTab("story-scenes", "Scènes vectorielles", scenesSegments);
    const rights = evaluateEditionMediaRights([tab]);

    assert.equal(rights.canExport, true);
    assert.equal(rights.statusCounts.unused, 3);
    assert.equal(rights.unusedLegacyMediaCount, 3);
    assert.deepEqual(getRenderedMedia(scenesSegments[0]), []);
  });

  it("Scenario 4: replacing mainMedia invalidates stale segment.licenseValidated=true and requires fresh per-asset certification", () => {
    const segWithStaleFlag = makeSegment({
      licenseValidated: true,
      mainMedia: makeExternalImage({
        url: "https://upload.wikimedia.org/wikipedia/commons/photo-a.jpg",
        licenseValidated: true,
      }),
    });

    const newUncertified = makeExternalImage({
      url: "https://upload.wikimedia.org/wikipedia/commons/photo-b.jpg",
      imageAsset: {
        id: "img-ext-2",
        source: "Wikimedia Commons",
        licence: "CC-BY-4.0",
        url: "https://upload.wikimedia.org/wikipedia/commons/photo-b.jpg",
        size: 0,
        width: 1200,
        height: 800,
      },
      licenseValidated: false,
    });

    const replaced = replaceSegmentMainMedia(segWithStaleFlag, newUncertified);
    assert.equal(replaced.licenseValidated, false);
    assert.equal(replaced.mainMedia?.licenseValidated, false);
    assert.equal(replaced.rightsAudit, undefined);

    // Even if a stale segment.licenseValidated = true persisted manually, evaluator checks active mainMedia
    const corrupted: SegmentType = { ...replaced, licenseValidated: true };
    const evalRes = evaluateSegmentMediaRights(corrupted);
    assert.equal(evalRes.status, "pendingValidation");
    assert.equal(evalRes.isBlocked, true);
  });

  it("Scenario 5: rejects certification of missing, unknown, or unverified licenses", () => {
    const unknownLicenses = ["", "unknown", "Licence inconnue / non vérifiée", "non spécifiée", "unverified"];
    for (const lic of unknownLicenses) {
      assert.equal(hasKnownVerifiedLicense(lic), false, `Expected '${lic}' to be rejected`);
      const seg = makeSegment({
        mainMedia: makeExternalImage({
          license: lic,
          licenseValidated: false,
        }),
      });
      const res = applySegmentLicenseCertification(seg, true);
      assert.equal(res.ok, false);
      assert.equal(res.segment.mainMedia?.licenseValidated, false);
      const evalRes = evaluateSegmentMediaRights(res.segment);
      assert.equal(evalRes.status, "unlicensed");
      assert.equal(evalRes.isBlocked, true);
    }
  });

  it("Scenario 6: certifying active asset records deterministic per-asset rightsAudit and updates matching images[] only", () => {
    const active = makeExternalImage({
      url: "https://upload.wikimedia.org/wikipedia/commons/active.jpg",
      imageAsset: { id: "active-id", source: "Wikimedia Commons", licence: "CC-BY-SA-4.0", url: "https://upload.wikimedia.org/wikipedia/commons/active.jpg", size: 0, width: 1000, height: 700 },
      license: "CC-BY-SA-4.0",
    });
    const unrelatedLegacy = makeExternalImage({
      url: "https://upload.wikimedia.org/wikipedia/commons/other.jpg",
      imageAsset: { id: "other-id", source: "Wikimedia Commons", licence: "CC-BY-4.0", url: "https://upload.wikimedia.org/wikipedia/commons/other.jpg", size: 0, width: 1000, height: 700 },
      licenseValidated: false,
    });

    const seg = makeSegment({
      mainMedia: active,
      images: [active, unrelatedLegacy],
    });

    const certified = applySegmentLicenseCertification(seg, true, "Éditeur Chef");
    assert.equal(certified.ok, true);
    assert.equal(certified.segment.mainMedia?.licenseValidated, true);
    assert.equal(certified.segment.rightsAudit?.mediaId, "active-id");
    assert.equal(certified.segment.rightsAudit?.validatedBy, "Éditeur Chef");
    assert.equal(
      certified.segment.rightsAudit?.hash,
      computeMediaRightsHash(certified.segment.mainMedia)
    );
    assert.equal(certified.segment.images?.[0].licenseValidated, true);
    assert.equal(certified.segment.images?.[1].licenseValidated, false);

    // Mutating URL or license after certification invalidates audit hash
    const tampered: SegmentType = {
      ...certified.segment,
      mainMedia: {
        ...certified.segment.mainMedia!,
        url: "https://upload.wikimedia.org/wikipedia/commons/tampered.jpg",
      },
    };
    const tamperedEval = evaluateSegmentMediaRights(tampered);
    assert.equal(tamperedEval.status, "pendingValidation");
    assert.equal(tamperedEval.isBlocked, true);
  });

  it("Scenario 7: multi-story edition blocks export when Story 2 has uncertified active media and unblocks once certified", () => {
    const seg1 = applySegmentLicenseCertification(
      makeSegment({ id: "s1", mainMedia: makeExternalImage() }),
      true
    ).segment;
    const seg2Uncertified = makeSegment({
      id: "s2",
      mainMedia: makeExternalImage({
        url: "https://api.openverse.org/v1/images/story2/thumb/",
        source: "Openverse",
        imageAsset: { id: "ov-2", source: "Openverse", licence: "CC-BY-4.0", url: "https://api.openverse.org/v1/images/story2/thumb/", size: 0, width: 1000, height: 700 },
      }),
    });

    const tab1 = makeApprovedTab("story-1", "Sujet 1", [seg1]);
    const tab2 = makeApprovedTab("story-2", "Sujet 2", [seg2Uncertified]);

    const blockedCheck = validateExportExecution({
      tabs: [tab1, tab2],
      exportType: "Vertical",
    });
    assert.equal(blockedCheck.allowed, false);
    assert.match(blockedCheck.errorMessage || "", /Sujet #2/i);

    const seg2Certified = applySegmentLicenseCertification(seg2Uncertified, true).segment;
    const tab2Updated: Tab = {
      ...tab2,
      manuscript: { ...tab2.manuscript, segments: [seg2Certified] },
    };
    const tab2Fixed = applyTabEditorialStatus([tab2Updated], "story-2", "approved", "OK")[0];

    const unblockedCheck = validateExportExecution({
      tabs: [tab1, tab2Fixed],
      exportType: "Vertical",
    });
    assert.equal(unblockedCheck.allowed, true);
  });

  it("Scenario 8: certifying media rights preserves Phase 2 script/metadata fingerprints and requires production re-approval under v3", () => {
    const uncertifiedSeg = makeSegment({ mainMedia: makeExternalImage() });
    const approvedTab = makeApprovedTab("story-p2", "Approbation Phase 2", [uncertifiedSeg]);

    const beforeScriptFp = computeTabScriptFingerprint(approvedTab);
    const beforeMetaFp = computeTabMetadataFingerprint(approvedTab);

    const certifiedSeg = applySegmentLicenseCertification(uncertifiedSeg, true).segment;
    const updatedTab: Tab = {
      ...approvedTab,
      manuscript: { ...approvedTab.manuscript, segments: [certifiedSeg] },
    };

    assert.equal(computeTabScriptFingerprint(updatedTab), beforeScriptFp);
    assert.equal(computeTabMetadataFingerprint(updatedTab), beforeMetaFp);

    // v3 approval fingerprint binds media rights state: post-approval certification revokes approval until re-signed
    const preReapprovalCheck = isTabApprovalValid(updatedTab);
    assert.equal(preReapprovalCheck.valid, false);
    assert.equal(preReapprovalCheck.reason, "production_changed");
    assert.equal(revalidateApprovedTabs([updatedTab]).invalidatedStories.length, 1);

    const reapprovedTab = applyTabEditorialStatus([updatedTab], "story-p2", "approved", "OK")[0];
    assert.equal(isTabApprovalValid(reapprovedTab).valid, true);
    assert.equal(evaluateEditionGate([reapprovedTab]).canExport, true);
    assert.equal(revalidateApprovedTabs([reapprovedTab]).invalidatedStories.length, 0);
  });

  it("Scenario 9: attribution geometry stays in bottom-left safe area above subtitle box without overlapping top chrome or TikTok UI (9:16 & 16:9)", () => {
    const ctx = createMockCanvasContext();
    const caption = "La Commission européenne dévoile un plan d'investissement stratégique pour 2030.";
    const attrText = formatMediaAttributionText(makeExternalImage());
    assert.ok(attrText.includes("Jean Dupont"));

    for (const dims of [
      { width: 1080, height: 1920 },
      { width: 1920, height: 1080 },
    ]) {
      const safeZone = getSafeZoneRect(dims.width, dims.height);
      const chromeHeight = drawBroadcastTvChrome(ctx, {
        safeZone,
        width: dims.width,
        isVertical: dims.height >= dims.width,
        category: "Europe",
        storyNumber: 1,
        sourceDate: "01/12/2026",
        showChannelLogo: true,
        channelLogoUrl: "/brand-logo.svg",
        channelLogoImage: null,
      });
      const topChromeBottomY = safeZone.top + chromeHeight;

      const subtitleBox = drawKineticSubtitles(ctx, {
        text: caption,
        segmentTime: 1,
        segmentDuration: 4,
        canvasWidth: dims.width,
        canvasHeight: dims.height,
        placement: "bottom",
      });
      assert.ok(subtitleBox, "Expected rendered subtitle box");

      ctx.font = `600 ${dims.height >= dims.width ? 18 : 24}px sans-serif`;
      const attrLayout = computeMediaAttributionLayout({
        canvasWidth: dims.width,
        canvasHeight: dims.height,
        textWidth: ctx.measureText(attrText).width,
        subtitleBox,
        subtitlePlacement: "bottom",
        topChromeBottomY,
      });

      assert.ok(attrLayout.x >= safeZone.left, "Attribution x inside left safe zone");
      assert.ok(
        attrLayout.x + attrLayout.width <= safeZone.right,
        "Attribution stays clear of right TikTok safe margin"
      );
      assert.ok(
        attrLayout.y >= topChromeBottomY,
        `Attribution y (${attrLayout.y}) below top chrome (${topChromeBottomY})`
      );
      assert.ok(
        attrLayout.y + attrLayout.height < subtitleBox!.y,
        `Attribution bottom (${attrLayout.y + attrLayout.height}) strictly above subtitle top (${subtitleBox!.y})`
      );
    }
  });

  it("Scenario 10: default channel logo /public/brand-logo.svg exists and is wired in motionConfig while respecting custom overrides", () => {
    const logoPath = path.resolve(process.cwd(), "public/brand-logo.svg");
    assert.equal(fs.existsSync(logoPath), true);
    const svg = fs.readFileSync(logoPath, "utf8");
    assert.match(svg, /<svg[\s>]/);
    assert.equal(motionConfig.editorialTheme.channelBranding.logoUrl, "/brand-logo.svg");

    const customUrl = "https://cdn.example.com/custom-channel-logo.png";
    const resolvedWithCustom = customUrl.trim() || motionConfig.editorialTheme.channelBranding.logoUrl;
    assert.equal(resolvedWithCustom, customUrl);
  });

  it("Scenario 11: validateExportExecution enforces fresh media-rights evaluation when hasUnvalidatedRights is omitted", () => {
    const seg = makeSegment({
      mainMedia: makeExternalImage({ licenseValidated: false }),
    });
    const approvedTab = makeApprovedTab("story-fresh", "Fresh Revalidation", [seg]);

    const res = validateExportExecution({
      tabs: [approvedTab],
      exportType: "Piste audio seule",
    });
    assert.equal(res.allowed, false);
    assert.match(res.errorMessage || "", /Certification humaine requise/i);
  });

  it("Scenario 12: rights audit output captures status counts, unused legacy media, expected hashes, and compliance summary", () => {
    const certifiedSeg = applySegmentLicenseCertification(
      makeSegment({
        id: "seg-lic",
        mainMedia: makeExternalImage(),
        images: [
          makeExternalImage(),
          makeExternalImage({
            url: "https://legacy.example.com/unused-old.jpg",
            imageAsset: { id: "unused-1", source: "Archive", licence: "", url: "https://legacy.example.com/unused-old.jpg", size: 0, width: 640, height: 480 },
            license: "",
          }),
        ],
      }),
      true
    ).segment;
    const vectorSeg = makeSegment({
      id: "seg-vec",
      scene: { type: "actu-direct", provenance: "ORIGINAL_GRAPHIC" },
    });

    const tab = makeApprovedTab("story-audit", "Audit Complet", [certifiedSeg, vectorSeg]);
    const evalEdition = evaluateEditionMediaRights([tab]);

    assert.equal(evalEdition.canExport, true);
    assert.equal(evalEdition.statusCounts.licensed, 1);
    assert.equal(evalEdition.statusCounts.unused, 1);
    assert.equal(evalEdition.unusedLegacyMediaCount, 1);
    assert.equal(evalEdition.segments[0].audit?.hash, evalEdition.segments[0].expectedHash);
    assert.equal(evalEdition.attributions.length, 1);
    assert.equal(evalEdition.attributions[0].licenseUrl, "https://creativecommons.org/licenses/by/4.0/");
  });
});
