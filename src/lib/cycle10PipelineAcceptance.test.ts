import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createAppServer } from "../../server.ts";
import { issueExportAuthorization, resetSecurityStateForTesting } from "../../server/security.ts";
import { syncEditionAudioTimeline } from "./manuscriptProcessor.ts";
import { applyTabEditorialStatus } from "./storage.ts";
import { computeEditionExportFingerprints } from "./exportAuthorization.ts";
import { revalidateApprovedTabs } from "./scriptFingerprint.ts";
import { buildEditionCaptionCues, serializeSrt, serializeVtt } from "./subtitleSidecar.ts";
import type { MediaAssetType, SegmentType, Tab } from "../types/index.ts";

function listenEphemeral(
  server: http.Server
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected server address"));
        return;
      }
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((res) => {
            server.closeAllConnections?.();
            server.close(() => res());
          }),
      });
    });
  });
}

function makeVerifiedMedia(url: string, label: string): MediaAssetType {
  const nowIso = "2026-12-22T18:00:00.000Z";
  return {
    type: "image",
    url,
    source: "Wikimedia Commons",
    byline: "Rédaction Cycle 10 / CC BY 4.0",
    license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    licenseValidated: true,
    description: label,
    assetUrl: url,
    sourceUrl: url,
    author: "Archive Cycle 10",
    createdAt: nowIso,
    retrievedAt: nowIso,
    verificationStatus: "verified",
    editorialRightsNote: "Fixture synthétique de validation Cycle 10",
    provenance: {
      source: "Wikimedia Commons",
      sourceUrl: url,
      assetUrl: url,
      author: "Archive Cycle 10",
      credit: "Rédaction Cycle 10 / CC BY 4.0",
      licenseType: "CC BY 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
      attributionRequired: true,
      retrievedAt: nowIso,
      verificationStatus: "verified",
    },
    imageAsset: {
      id: `asset-${label.replace(/\W+/g, "-")}`,
      size: { width: 1280, height: 720 },
    },
  };
}

function makeFrenchThreeStoryEdition(): Tab[] {
  const nowIso = "2026-12-22T18:00:00.000Z";
  const defs = [
    {
      storyId: "c10-story-1",
      title: "Climat : Anomalie thermique majeure au Svalbard",
      scenes: [
        {
          id: 1001,
          text: "Le 15 janv. 2026, la station du Svalbard [SVAAL-bahrd] relève une hausse inédite de huit degrés.",
          duration: 1.5,
          url: "https://upload.wikimedia.org/wikipedia/commons/File:Cycle10_S1_Sc1.png",
        },
        {
          id: 1002,
          text: "M. Dupont confirme l'accélération de la fonte côtière sur l'archipel arctique.",
          duration: 1.5,
          url: "https://upload.wikimedia.org/wikipedia/commons/File:Cycle10_S1_Sc2.png",
        },
      ],
    },
    {
      storyId: "c10-story-2",
      title: "Économie : Débat budgétaire sur l'article 49.3",
      scenes: [
        {
          id: 2001,
          text: "Le texte relatif à l'art. 49.3 suscite de vifs échanges à l'Assemblée nationale.",
          duration: 1.5,
          url: "https://upload.wikimedia.org/wikipedia/commons/File:Cycle10_S2_Sc1.png",
        },
        {
          id: 2002,
          text: "Les commissions examinent deux amendements sur le financement public.",
          duration: 1.5,
          url: "https://upload.wikimedia.org/wikipedia/commons/File:Cycle10_S2_Sc2.png",
        },
      ],
    },
    {
      storyId: "c10-story-3",
      title: "Énergie : Déploiement accéléré du réseau solaire",
      scenes: [
        {
          id: 3001,
          text: "Trois nouvelles centrales photovoltaïques entrent en service dès aujourd'hui.",
          duration: 1.5,
          url: "https://upload.wikimedia.org/wikipedia/commons/File:Cycle10_S3_Sc1.png",
        },
        {
          id: 3002,
          text: "Le stockage sur batterie stabilise la distribution régionale en soirée.",
          duration: 1.5,
          url: "https://upload.wikimedia.org/wikipedia/commons/File:Cycle10_S3_Sc2.png",
        },
      ],
    },
  ];

  return defs.map((story, storyIdx) => {
    let cursor = 0;
    const segments: SegmentType[] = story.scenes.map((sc, idx) => {
      const displayText = sc.text.replace(/\[([^|\]]+)\|[^\]]+\]/g, "$1");
      const start = cursor;
      const end = Number((cursor + sc.duration).toFixed(3));
      cursor = end;
      return {
        id: sc.id,
        type: "segment",
        mood: idx === 0 ? "dramatic" : "neutral",
        style: "bottom",
        cameraMovement: idx === 0 ? "zoom-in" : "pan-right",
        text: sc.text,
        audioDuration: sc.duration,
        start,
        end,
        sourceIds: ["src-primary"],
        sourceFactIds: [`${story.storyId}-fact-${idx + 1}`],
        texts: [
          {
            type: "text",
            line_id: idx + 1,
            text: displayText,
            displayText,
            who: "default",
            start,
            end,
          },
        ],
        mainMedia: makeVerifiedMedia(sc.url, `${story.storyId}-${idx + 1}`),
      };
    });

    const tab: Tab = {
      storyId: story.storyId,
      storyOrder: storyIdx + 1,
      editorialStatus: "under_review",
      aiVisualReview: { status: "approved", reviewedAt: nowIso, reviewer: "cycle10-qa" },
      originalArticle: {
        title: story.title,
        byline: "Rédaction Cycle 10",
        articleUrl: `https://example.org/${story.storyId}`,
        pubdate: nowIso,
        importedAt: nowIso,
        content: story.scenes.map((s) => s.text.replace(/\[([^|\]]+)\|[^\]]+\]/g, "$1")).join(" "),
      },
      sourceMetadata: {
        sourceUrl: `https://example.org/${story.storyId}`,
        publisher: "Agence Cycle 10",
        articleTitle: story.title,
        publishedAt: nowIso,
        extractedAt: nowIso,
        facts: story.scenes.map((s, idx) => ({
          id: `${story.storyId}-fact-${idx + 1}`,
          sourceId: "src-primary",
          fact: s.text.replace(/\[([^|\]]+)\|[^\]]+\]/g, "$1"),
          verificationStatus: "verified" as const,
          confidence: 0.98,
        })),
      },
      manuscript: {
        meta: {
          title: story.title,
          uniqueId: story.storyId,
          articleUrl: story.storyId,
          byline: "Rédaction Cycle 10",
          language: "fr",
        },
        segments,
      },
    };
    return tab;
  });
}

function approveAllTabs(tabs: Tab[]): Tab[] {
  let current = tabs;
  for (const t of tabs) {
    current = applyTabEditorialStatus(current, t.storyId!, "approved", "Visa Cycle 10");
  }
  return current;
}

describe("Cycle 10 — Narration, Subtitle Sync & Certified Auth Pipeline Acceptance (deterministic fixtures; live TTS NOT TESTED)", () => {
  it("1. Multi-story narration assembly preserves sequential non-overlapping timelines and strips phonetic hints from SRT/VTT", () => {
    const approved = approveAllTabs(makeFrenchThreeStoryEdition());
    const synced = syncEditionAudioTimeline(approved);

    assert.equal(synced.totalDuration, 9.0);
    assert.equal(synced.cues.length, 6);
    for (let i = 1; i < synced.cues.length; i++) {
      assert.equal(
        synced.cues[i].start,
        synced.cues[i - 1].end,
        `Cue ${i} must begin cleanly when cue ${i - 1} ends`
      );
    }

    const cues = buildEditionCaptionCues({
      manuscripts: synced.tabs.map((t) => t.manuscript),
      tabs: synced.tabs,
      width: 1080,
      height: 1920,
    });
    assert.ok(cues.length >= 6, "Must produce subtitle cues across all 6 scenes");

    for (let i = 0; i < cues.length; i++) {
      assert.ok(cues[i].startSec < cues[i].endSec, `Cue ${i} must have positive duration`);
      if (i > 0) {
        assert.ok(
          cues[i].startSec >= cues[i - 1].endSec,
          `Cue ${i} start (${cues[i].startSec}) must be >= previous end (${cues[i - 1].endSec})`
        );
      }
      assert.ok(!cues[i].text.includes("["), "Phonetic opening bracket must be stripped");
      assert.ok(!cues[i].text.includes("SVAAL-bahrd"), "Phonetic hint must not leak into display subtitles");
    }

    const fullSubtitleText = cues.map((c) => c.text).join(" ");
    assert.ok(fullSubtitleText.includes("15 janv. 2026"), "French date abbreviation must survive intact");
    assert.ok(fullSubtitleText.includes("art. 49.3"), "French article abbreviation art. 49.3 must survive intact");
    assert.ok(fullSubtitleText.includes("M. Dupont"), "French honorific M. Dupont must survive intact");
    assert.ok(fullSubtitleText.includes("Svalbard"), "Display token before phonetic hint must remain");

    const srt = serializeSrt(cues);
    const vtt = serializeVtt(cues);
    assert.ok(srt.includes("00:00:00,000 -->"));
    assert.ok(vtt.startsWith("WEBVTT"));
    assert.ok(!srt.includes("SVAAL-bahrd") && !vtt.includes("SVAAL-bahrd"));
  });

  it("2. Recalculates downstream narration and subtitle timings cleanly on scene duration changes and scene reordering", () => {
    const base = makeFrenchThreeStoryEdition();

    // Scene 1 duration increases from 1.5s -> 3.0s
    const expanded = structuredClone(base);
    expanded[0].manuscript.segments[0].audioDuration = 3.0;
    const syncedExpanded = syncEditionAudioTimeline(expanded);
    assert.equal(syncedExpanded.totalDuration, 10.5);
    assert.equal(syncedExpanded.cues[0].end, 3.0);
    assert.equal(syncedExpanded.cues[1].start, 3.0);
    assert.equal(syncedExpanded.cues[2].start, 4.5);

    const expandedCues = buildEditionCaptionCues({
      manuscripts: syncedExpanded.tabs.map((t) => t.manuscript),
      tabs: syncedExpanded.tabs,
    });
    const story2CuesExpanded = expandedCues.filter((c) => c.tabIndex === 1);
    assert.ok(story2CuesExpanded.length > 0);
    assert.ok(
      story2CuesExpanded[0].startSec >= 4.5,
      `Story 2 subtitles must shift right to >= 4.5s after Story 1 Scene 1 expansion (got ${story2CuesExpanded[0].startSec})`
    );

    // Reorder: move Story 3 to index 0 and reverse scenes inside it
    const reordered = structuredClone(base);
    const story3 = reordered.pop()!;
    story3.manuscript.segments = [story3.manuscript.segments[1], story3.manuscript.segments[0]];
    reordered.unshift(story3);
    const syncedReordered = syncEditionAudioTimeline(reordered);
    assert.equal(syncedReordered.totalDuration, 9.0);
    assert.equal(syncedReordered.cues[0].segmentId, "3002");
    assert.equal(syncedReordered.cues[1].segmentId, "3001");

    const reorderedCues = buildEditionCaptionCues({
      manuscripts: syncedReordered.tabs.map((t) => t.manuscript),
      tabs: syncedReordered.tabs,
    });
    assert.ok(
      reorderedCues[0].text.includes("batterie") || reorderedCues[0].text.includes("stockage"),
      "Reordered first subtitle cue must belong to moved scene 3002"
    );
    for (let i = 1; i < reorderedCues.length; i++) {
      assert.ok(reorderedCues[i].startSec >= reorderedCues[i - 1].endSec);
    }
  });

  it("3. Post-sync duration update invalidates drifted approval, and re-approving with synced texts prevents infinite re-revocation loops", () => {
    const initial = makeFrenchThreeStoryEdition();
    initial[0].manuscript.segments[0].audioDuration = 3.2;
    initial[0].manuscript.segments[0].end = 3.2;
    initial[0].manuscript.segments[0].texts![0].end = 3.2;

    const approvedBeforeMeasure = approveAllTabs(initial);
    // Simulate measured WAV of 1.500s on segment 1001
    const firstSync = syncEditionAudioTimeline(approvedBeforeMeasure, {
      "0:1001": { duration: 1.5 },
    });
    assert.equal(firstSync.changed, true);
    assert.equal(firstSync.tabs[0].manuscript.segments[0].end, 1.5);
    assert.equal(
      firstSync.tabs[0].manuscript.segments[0].texts?.[0]?.end,
      1.5,
      "texts[0].end must update together with segment.end"
    );

    const postSyncRevoke = revalidateApprovedTabs(firstSync.tabs);
    assert.equal(postSyncRevoke.invalidatedStories.length, 1);

    // Re-approve after syncing (mirrors EditPage Form receiving synced texts + end)
    const reapproved = applyTabEditorialStatus(
      postSyncRevoke.tabs,
      "c10-story-1",
      "approved",
      "Revalidation post-mesure audio"
    );
    const secondSync = syncEditionAudioTimeline(reapproved, {
      "0:1001": { duration: 1.5 },
    });
    assert.equal(secondSync.changed, false, "Already-synced tab must not drift on subsequent sync");
    const postReapproveValidation = revalidateApprovedTabs(secondSync.tabs);
    assert.equal(postReapproveValidation.invalidatedStories.length, 0);
  });

  it("4. Enforces all negative/positive server-side /api/export/authorize and /api/transcode integrity gates", async () => {
    resetSecurityStateForTesting();
    const server = createAppServer();
    const { baseUrl, close } = await listenEphemeral(server);

    try {
      const approvedTabs = approveAllTabs(makeFrenchThreeStoryEdition());
      const expected = computeEditionExportFingerprints(approvedTabs);

      // Positive control: full valid 3-story approved payload -> 200 signed token
      const okRes = await fetch(`${baseUrl}/api/export/authorize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          generationId: "c10-auth-suite",
          tabs: approvedTabs,
          expectedFingerprints: expected,
        }),
      });
      assert.equal(okRes.status, 200);
      const okJson = (await okRes.json()) as { success: boolean; authorization?: unknown };
      assert.equal(okJson.success, true);
      assert.ok(okJson.authorization);

      // 1. Missing X-Export-Authorization on POST /api/transcode -> 403
      const noAuth = await fetch(`${baseUrl}/api/transcode`, {
        method: "POST",
        headers: { "Content-Type": "application/x-ainews-frame-sequence" },
        body: Buffer.from("ANFS"),
      });
      assert.equal(noAuth.status, 403);

      const dummyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
      const wavSamples = 480;
      const wavBuf = Buffer.alloc(44 + wavSamples * 2);
      wavBuf.write("RIFF", 0, "ascii");
      wavBuf.writeUInt32LE(36 + wavSamples * 2, 4);
      wavBuf.write("WAVE", 8, "ascii");
      wavBuf.write("fmt ", 12, "ascii");
      wavBuf.writeUInt32LE(16, 16);
      wavBuf.writeUInt16LE(1, 20);
      wavBuf.writeUInt16LE(1, 22);
      wavBuf.writeUInt32LE(48000, 24);
      wavBuf.writeUInt32LE(96000, 28);
      wavBuf.writeUInt16LE(2, 32);
      wavBuf.writeUInt16LE(16, 34);
      wavBuf.write("data", 36, "ascii");
      wavBuf.writeUInt32LE(wavSamples * 2, 40);
      for (let i = 0; i < wavSamples; i++) {
        wavBuf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 12000), 44 + i * 2);
      }
      const dummyWav = wavBuf.toString("base64");

      // 2. Forged HMAC signature with well-formed JSON payload -> 403
      const forgedNonce = "11111111-1111-4111-8111-111111111111";
      const forgedAuth = await fetch(`${baseUrl}/api/transcode`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Export-Authorization": JSON.stringify({
            version: 1,
            generationId: "c10-auth-suite",
            approvalFingerprint: expected.approvalFingerprint,
            mediaRightsFingerprint: expected.mediaRightsFingerprint,
            aiReviewFingerprint: expected.aiReviewFingerprint,
            issuedAt: Date.now(),
            expiresAt: Date.now() + 60_000,
            nonce: forgedNonce,
            signature: "f".repeat(64),
          }),
        },
        body: JSON.stringify({
          fps: 30,
          width: 1080,
          height: 1920,
          expectedDuration: 1,
          frameFormat: "jpeg",
          audioWavBase64: dummyWav,
          framesBase64: [dummyJpeg],
          generationId: "c10-auth-suite",
          approvalFingerprint: expected.approvalFingerprint,
          mediaRightsFingerprint: expected.mediaRightsFingerprint,
          aiReviewFingerprint: expected.aiReviewFingerprint,
          nonce: forgedNonce,
        }),
      });
      assert.equal(forgedAuth.status, 403);

      // 3. Expired token -> 403
      const expiredIssued = issueExportAuthorization(
        {
          generationId: "c10-auth-suite",
          tabs: approvedTabs,
        },
        { nowMs: Date.now() - 2_000_000, ttlMs: 1_000 }
      );
      assert.equal(expiredIssued.ok, true);
      if (!expiredIssued.ok) throw new Error("Expected valid issuance before expiry");
      const expiredRes = await fetch(`${baseUrl}/api/transcode`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Export-Authorization": JSON.stringify(expiredIssued.authorization),
        },
        body: JSON.stringify({
          fps: 30,
          width: 1080,
          height: 1920,
          expectedDuration: 1,
          frameFormat: "jpeg",
          audioWavBase64: dummyWav,
          framesBase64: [dummyJpeg],
          generationId: expiredIssued.authorization.generationId,
          approvalFingerprint: expiredIssued.authorization.approvalFingerprint,
          mediaRightsFingerprint: expiredIssued.authorization.mediaRightsFingerprint,
          aiReviewFingerprint: expiredIssued.authorization.aiReviewFingerprint,
          nonce: expiredIssued.authorization.nonce,
        }),
      });
      assert.equal(expiredRes.status, 403);

      // 3b. Valid signed token paired with altered bundle fingerprint -> 403
      const validIssued = issueExportAuthorization({
        generationId: "c10-auth-suite",
        tabs: approvedTabs,
      });
      assert.equal(validIssued.ok, true);
      if (!validIssued.ok) throw new Error("Expected valid token issuance");
      const bundleMismatchRes = await fetch(`${baseUrl}/api/transcode`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Export-Authorization": JSON.stringify(validIssued.authorization),
        },
        body: JSON.stringify({
          fps: 30,
          width: 1080,
          height: 1920,
          expectedDuration: 1,
          frameFormat: "jpeg",
          audioWavBase64: dummyWav,
          framesBase64: [dummyJpeg],
          generationId: validIssued.authorization.generationId,
          approvalFingerprint: "deadbeef".repeat(8),
          mediaRightsFingerprint: validIssued.authorization.mediaRightsFingerprint,
          aiReviewFingerprint: validIssued.authorization.aiReviewFingerprint,
          nonce: validIssued.authorization.nonce,
        }),
      });
      assert.equal(bundleMismatchRes.status, 403);

      // 4. Unapproved story -> 403
      const unapproved = structuredClone(approvedTabs);
      unapproved[1].editorialStatus = "under_review";
      delete unapproved[1].approvedFingerprint;
      const unapprovedRes = await fetch(`${baseUrl}/api/export/authorize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generationId: "c10-auth-suite", tabs: unapproved }),
      });
      assert.equal(unapprovedRes.status, 403);

      // 5. Missing media license -> 403
      const noLicense = structuredClone(approvedTabs);
      const segMedia = noLicense[0].manuscript.segments[0].mainMedia as Record<string, unknown>;
      segMedia.license = "";
      segMedia.licenseValidated = false;
      (segMedia.provenance as Record<string, unknown>).licenseType = "";
      const noLicenseRes = await fetch(`${baseUrl}/api/export/authorize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generationId: "c10-auth-suite", tabs: noLicense }),
      });
      assert.equal(noLicenseRes.status, 403);

      // 6. Unapproved AI visual reconstruction -> 403
      const unapprovedAi = structuredClone(approvedTabs);
      unapprovedAi[2].aiVisualReview = { status: "pending" };
      unapprovedAi[2].manuscript.segments[0].mainMedia = {
        ...makeVerifiedMedia("https://example.org/ai.png", "ai-scene"),
        provider: "generated",
        generatedByAi: true,
        license: "AI Reconstruction",
        visualStatus: "pending",
      } as unknown as MediaAssetType;
      const aiRes = await fetch(`${baseUrl}/api/export/authorize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generationId: "c10-auth-suite", tabs: unapprovedAi }),
      });
      assert.equal(aiRes.status, 403);

      // 7. Modified script text after approval -> 403
      const tamperedText = structuredClone(approvedTabs);
      tamperedText[0].manuscript.segments[0].text = "Texte altéré après approbation.";
      const tamperedTextRes = await fetch(`${baseUrl}/api/export/authorize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generationId: "c10-auth-suite", tabs: tamperedText }),
      });
      assert.equal(tamperedTextRes.status, 403);

      // 8. Tampered expectedFingerprints -> 409
      const fpMismatchRes = await fetch(`${baseUrl}/api/export/authorize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          generationId: "c10-auth-suite",
          tabs: approvedTabs,
          expectedFingerprints: {
            ...expected,
            approvalFingerprint: "deadbeefdeadbeef",
          },
        }),
      });
      assert.equal(fpMismatchRes.status, 409);
    } finally {
      await close();
    }
  });
});
