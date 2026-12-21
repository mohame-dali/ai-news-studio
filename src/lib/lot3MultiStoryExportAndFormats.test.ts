import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import type { EditorialAudioCue } from "@/lib/manuscriptProcessor";
import {
  ONE_MINUTE_BRIEF_EDITION_TITLE,
  TOP_5_24H_EDITION_TITLE,
  UNVERIFIED_CLAIM_DISCLOSURE_FR,
  countSpokenWords,
} from "@/lib/editorialIntelligence";
import { assembleDailyEdition, selectNonOverlappingStories } from "@/lib/editionBuilder";
import { generateManuscriptFromInput } from "@/lib/articleGenerator";
import { buildDefaultConfig, defaultBrands } from "@/lib/constants";
import { applyTabEditorialStatus } from "@/lib/storage";
import { applySegmentLicenseCertification } from "@/lib/renderedMedia";
import { evaluateScriptQuality } from "@/lib/editorialVerifier";
import {
  EXPORT_AUTH_HEADER,
  type ExportAuthorization,
} from "@/lib/exportAuthorization";
import {
  MAX_BATCH_SEGMENT_FRAMES,
  MULTI_PASS_DURATION_THRESHOLD_SEC,
  encodeFloatChannelsToWavBlob,
  planEditionExportBatches,
  sliceWavBlobByTimeRange,
} from "@/services/videoExportRecorder";
import type { RankedNewsItem, Tab } from "@/types";
import { createAppServer } from "../../server.ts";
import {
  issueExportAuthorization,
  resetSecurityStateForTesting,
} from "../../server/security.ts";
import {
  EXPORT_LOUDNORM_FILTER,
  MAX_FRAME_COUNT,
  concatMp4SegmentsWithLoudnorm,
  muxFrameSequenceToMp4,
  resetTranscodeBatchSessionsForTesting,
  setTranscodeCommandRunnerForTesting,
} from "../../server/handlers/transcodeHandler.ts";

const originalFetch = globalThis.fetch;

function makeServer(cwd: string): Promise<{ server: http.Server; baseUrl: string }> {
  const server = createAppServer({ distDir: path.join(cwd, "dist"), cwd });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === "object");
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function encodeExportAuthHeader(auth: ExportAuthorization): string {
  return Buffer.from(JSON.stringify(auth), "utf8").toString("base64url");
}

function buildValidEncodedWavBase64(): string {
  const buf = Buffer.alloc(44 + 4800, 0);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + 4800, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(24000, 24);
  buf.writeUInt32LE(48000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(4800, 40);
  return buf.toString("base64");
}

function makeRichStoriesFixture(): RankedNewsItem[] {
  const mk = (
    id: string,
    title: string,
    category: RankedNewsItem["category"],
    broadcastCategory: RankedNewsItem["broadcastCategory"],
    text: string,
    score: number,
    extra: Partial<RankedNewsItem> = {}
  ): RankedNewsItem => ({
    id,
    title,
    link: `https://www.reuters.com/world/${id}`,
    pubDate: "2026-12-15T07:00:00Z",
    source: "Reuters",
    category,
    broadcastCategory,
    text,
    summary: text,
    sourceCount: 3,
    score,
    reason: "Actualité majeure vérifiée",
    ...extra,
  });

  return [
    mk(
      "story-1-mer-rouge",
      "Les tarifs du fret maritime flambent après de nouveaux incidents en mer Rouge",
      "international",
      "International",
      "En mer Rouge, trois navires marchands ont été déroutés autour du cap de Bonne-Espérance lundi. Cette déviation ajoute 14 jours de traversée et fait grimper le coût du conteneur de 28 % sur les routes Asie-Europe selon Drewry. Les importateurs européens anticipent une tension sur les rayons industriels d'ici la fin du trimestre.",
      98
    ),
    mk(
      "story-1b-duplicate",
      "Fret maritime : flambée des tarifs en mer Rouge avec le détour par Bonne-Espérance",
      "international",
      "International",
      "En mer Rouge, plusieurs navires marchands ont été déroutés autour du cap de Bonne-Espérance, ajoutant 14 jours de navigation et augmentant le conteneur de 28 %.",
      96
    ),
    mk(
      "story-2-bce-taux",
      "Francfort : la BCE abaisse son taux directeur à 2,75 % face au ralentissement",
      "economie",
      "Économie",
      "À Francfort, la Banque centrale européenne a réduit son taux de dépôt de 25 points de base à 2,75 % jeudi. La décision vise à soutenir le crédit aux entreprises après un repli de 0,4 % de l'investissement industriel en zone euro. Les emprunteurs immobiliers pourraient constater une baisse graduelle des offres bancaires dès le printemps.",
      93
    ),
    mk(
      "story-3-paris-rail",
      "Paris : la SNCF engage 1,8 milliard d'euros pour moderniser trois lignes régionales",
      "france",
      "France",
      "À Paris, le ministère des Transports et la SNCF ont validé un plan d'investissement de 1,8 milliard d'euros d'ici 2028. Le programme finance le renouvellement de 420 kilomètres de voies et de 35 rames électriques sur les axes saturés. Plus de 650 000 voyageurs quotidiens doivent bénéficier d'une régularité accrue dès l'an prochain.",
      90
    ),
    mk(
      "story-4-bruxelles-ia",
      "Bruxelles : l'Union européenne impose des audits obligatoires aux grands modèles d'IA",
      "europe",
      "Europe",
      "À Bruxelles, la Commission européenne a publié le calendrier d'application des audits de sécurité pour les modèles d'intelligence artificielle dépassant 10 puissance 25 opérations. Les fournisseurs encourent jusqu'à 3 % de leur chiffre d'affaires mondial en cas de non-conformité documentée. Les éditeurs européens disposent de six mois pour désigner un mandataire technique.",
      88
    ),
    mk(
      "story-5-tokyo-puces",
      "Tokyo : le Japon injecte 6 milliards de dollars dans l'assemblage de semi-conducteurs",
      "technologie",
      "À ne pas manquer",
      "À Tokyo, le ministère de l'Industrie a approuvé une subvention de 6 milliards de dollars pour deux usines de gravure avancée sur l'île de Kyushu. Le dispositif couvre jusqu'à 40 % des dépenses d'équipement afin de sécuriser l'approvisionnement automobile. Un vote parlementaire complémentaire doit valider le second volet budgétaire demain à la Diète.",
      86
    ),
  ];
}

function makeApprovedExportAuthContext() {
  const seg = applySegmentLicenseCertification(
    {
      id: "seg-lot3-1",
      type: "segment",
      style: "bottom",
      mood: "neutral",
      cameraMovement: "zoom-in",
      text: "À Paris, la production industrielle progresse de 2 % ce trimestre selon l'INSEE.",
      texts: [
        {
          type: "text",
          line_id: 1,
          text: "À Paris, la production industrielle progresse de 2 % ce trimestre selon l'INSEE.",
          displayText: "À Paris, la production industrielle progresse de 2 % ce trimestre selon l'INSEE.",
          who: "default",
          start: 0,
          end: 2,
        },
      ],
      start: 0,
      end: 2,
    },
    true,
    "Éditeur Chef"
  ).segment;

  const baseTab: Tab = {
    storyId: "lot3-story-1",
    articleUrl: "https://www.insee.fr/fr/statistiques/test",
    projectId: "lot3-story-1",
    editorialStatus: "under_review",
    accessStatus: "official",
    sourceMetadata: {
      accessStatus: "official",
      independentSourceCount: 1,
      sourceTitle: "Production industrielle",
      sourceUrl: "https://www.insee.fr/fr/statistiques/test",
      facts: [
        {
          fact: "À Paris, la production industrielle progresse de 2 % ce trimestre selon l'INSEE.",
        },
      ],
    },
    manuscript: {
      meta: {
        title: "Production industrielle",
        articleUrl: "https://www.insee.fr/fr/statistiques/test",
        pubdate: "2026-12-01T08:00:00Z",
        byline: "INSEE",
      },
      segments: [seg],
    },
    originalScriptSnapshot: [
      "À Paris, la production industrielle progresse de 2 % ce trimestre selon l'INSEE.",
    ],
    revisions: [],
  };

  const [approvedTab] = applyTabEditorialStatus(
    [baseTab],
    0,
    "approved",
    "Validé LOT-3",
    undefined,
    {
      approvedBy: "Éditeur Chef",
      productionContext: {
        voice: "fr-FR-HenriNeural",
        logoEnabled: true,
        audioEnabled: true,
      },
    }
  );

  const issued = issueExportAuthorization({
    generationId: "gen-lot3-batch",
    tabs: [approvedTab],
    productionContext: {
      voice: "fr-FR-HenriNeural",
      logoEnabled: true,
      audioEnabled: true,
    },
  });
  assert.equal(issued.ok, true);
  if (!issued.ok) {
    throw new Error(issued.error);
  }
  return issued.authorization;
}

afterEach(async () => {
  globalThis.fetch = originalFetch;
  setTranscodeCommandRunnerForTesting(null);
  await resetTranscodeBatchSessionsForTesting();
  resetSecurityStateForTesting();
});

describe("P3.4b & LOT-3 — High-Retention Broadcast Formats & Multi-Story MP4 Export Scaling", () => {
  it("1. TOP_5_24H selects top 5 non-overlapping stories, enforces 40–55 spoken words each, and sets edition metadata", async () => {
    const stories = makeRichStoriesFixture(); // 6 stories where #1b duplicates #1
    const deduped = selectNonOverlappingStories(stories, 5);
    assert.equal(deduped.length, 5);
    assert.equal(
      deduped.some((s) => s.id === "story-1b-duplicate"),
      false,
      "Near-duplicate mer Rouge story must be filtered out"
    );
    assert.equal(
      deduped.some((s) => s.id === "story-5-tokyo-puces"),
      true,
      "Distinct 5th story (Tokyo) must be promoted into the Top 5"
    );

    const assembly = await assembleDailyEdition({
      stories,
      brand: defaultBrands[0],
      broadcastStyle: "TOP_5_24H",
      generateStory: async (story, baseConfig, _idx, _total, storyOptions) =>
        generateManuscriptFromInput("web", { url: story.link }, baseConfig, {
          ...storyOptions,
          mediaProviders: [],
        }),
    });

    assert.equal(assembly.succeededCount, 5);
    assert.ok(assembly.generationRecord);
    assert.equal(assembly.generationRecord!.edition?.broadcastStyle, "TOP_5_24H");
    assert.equal(assembly.generationRecord!.edition?.editionTitle, TOP_5_24H_EDITION_TITLE);

    for (const tab of assembly.generationRecord!.data) {
      assert.equal(tab.broadcastStyle, "TOP_5_24H");
      assert.ok(tab.manuscript.segments.length >= 2 && tab.manuscript.segments.length <= 3);
      const storyWords = tab.manuscript.segments.reduce(
        (sum, seg) => sum + countSpokenWords(seg.text || ""),
        0
      );
      assert.ok(
        storyWords >= 40 && storyWords <= 55,
        `TOP_5_24H story "${tab.manuscript.meta.title}" should be 40–55 words, got ${storyWords}`
      );
    }
  });

  it("2. ONE_MINUTE_BRIEF keeps 4–5 items within 145–170 total spoken words, adds transparency disclosure on unverified claims, and includes grounded 'À suivre aujourd'hui'", async () => {
    const stories = makeRichStoriesFixture().map((story) =>
      story.id === "story-2-bce-taux"
        ? {
            ...story,
            claimsRequiringVerification: ["Rumeurs non confirmées sur une baisse supplémentaire en janvier."],
          }
        : story
    );

    const assembly = await assembleDailyEdition({
      stories,
      brand: defaultBrands[0],
      broadcastStyle: "ONE_MINUTE_BRIEF",
      generateStory: async (story, baseConfig, _idx, _total, storyOptions) =>
        generateManuscriptFromInput("web", { url: story.link }, baseConfig, {
          ...storyOptions,
          mediaProviders: [],
        }),
    });

    assert.equal(assembly.succeededCount, 5);
    assert.ok(assembly.generationRecord);
    assert.equal(assembly.generationRecord!.edition?.broadcastStyle, "ONE_MINUTE_BRIEF");
    assert.equal(
      assembly.generationRecord!.edition?.editionTitle,
      ONE_MINUTE_BRIEF_EDITION_TITLE
    );

    const tabs = assembly.generationRecord!.data;
    const allTexts = tabs.flatMap((t) => t.manuscript.segments.map((s) => s.text || ""));
    const totalWords = allTexts.reduce((sum, txt) => sum + countSpokenWords(txt), 0);

    assert.ok(
      totalWords >= 145 && totalWords <= 170,
      `ONE_MINUTE_BRIEF edition total words must be within 145–170, got ${totalWords}`
    );
    assert.equal(
      allTexts.some((t) => t.includes(UNVERIFIED_CLAIM_DISCLOSURE_FR)),
      true,
      "Disclosure must be appended when claimsRequiringVerification is present"
    );
    assert.equal(
      tabs[tabs.length - 1].manuscript.segments.some((s) =>
        (s.text || "").startsWith("À suivre aujourd'hui :")
      ),
      true,
      "Final story must include grounded 'À suivre aujourd'hui' beat when verified upcoming event exists"
    );

    // Ensure editorial quality verifier does not flag the standardized disclosure sentence as fabricated
    const disclosedTab = tabs.find((t) =>
      t.manuscript.segments.some((s) => (s.text || "").includes(UNVERIFIED_CLAIM_DISCLOSURE_FR))
    )!;
    const quality = evaluateScriptQuality(
      disclosedTab.manuscript.segments,
      disclosedTab.originalArticle,
      disclosedTab.sourceMetadata?.facts || []
    );
    assert.equal(quality.unsupportedClaims, 0);
  });

  it("3. planEditionExportBatches keeps <= 55s single-story on single_pass and partitions 95s / 2,850-frame multi-story <= 1,650 frames/batch with valid WAV slicing", async () => {
    const singleCues: EditionAudioCue[] = [
      {
        tabIndex: 0,
        segmentIndex: 0,
        segmentId: "s0",
        segment: { id: "s0", type: "segment", style: "bottom", mood: "neutral", cameraMovement: "zoom-in", text: "Test." },
        start: 0,
        end: 22,
        duration: 22,
        audioBuffer: null,
        isCustomAudio: false,
      },
      {
        tabIndex: 0,
        segmentIndex: 1,
        segmentId: "s1",
        segment: { id: "s1", type: "segment", style: "bottom", mood: "neutral", cameraMovement: "zoom-in", text: "Test 2." },
        start: 22,
        end: 42,
        duration: 20,
        audioBuffer: null,
        isCustomAudio: false,
      },
    ];
    const singlePlan = planEditionExportBatches(singleCues, 30, { storyCount: 1 });
    assert.equal(singlePlan.strategy, "single_pass");
    assert.equal(singlePlan.batches.length, 1);

    // 5 stories x 19s = 95s => 2,850 frames (> MULTI_PASS_DURATION_THRESHOLD_SEC 55s & > 1,800 limit)
    const multiCues: EditionAudioCue[] = [];
    for (let t = 0; t < 5; t++) {
      multiCues.push({
        tabIndex: t,
        segmentIndex: 0,
        segmentId: `tab${t}-s0`,
        segment: { id: `tab${t}-s0`, type: "segment", style: "bottom", mood: "neutral", cameraMovement: "zoom-in", text: "Story." },
        start: t * 19,
        end: (t + 1) * 19,
        duration: 19,
        audioBuffer: null,
        isCustomAudio: false,
      });
    }

    const multiPlan = planEditionExportBatches(multiCues, 30, { storyCount: 5 });
    assert.equal(multiPlan.strategy, "segmented_concat");
    assert.equal(multiPlan.totalFrames, 2850);
    assert.equal(multiPlan.batches.length, 5);
    assert.ok(MULTI_PASS_DURATION_THRESHOLD_SEC === 55);

    let coveredFrames = 0;
    for (let i = 0; i < multiPlan.batches.length; i++) {
      const b = multiPlan.batches[i];
      assert.ok(b.frameCount > 0 && b.frameCount <= MAX_BATCH_SEGMENT_FRAMES);
      assert.ok(b.frameCount <= MAX_FRAME_COUNT);
      if (i > 0) {
        assert.equal(b.startFrame, multiPlan.batches[i - 1].endFrame);
      }
      coveredFrames += b.frameCount;
    }
    assert.equal(coveredFrames, 2850);

    // Slice a 2.0s PCM WAV to [0.5, 1.5) => ~1.0s RIFF/WAVE
    const samples = new Float32Array(24000 * 2).fill(0.25);
    const masterWav = encodeFloatChannelsToWavBlob([samples], 24000);
    const sliced = await sliceWavBlobByTimeRange(masterWav, 0.5, 1.5);
    const slicedBuf = Buffer.from(await sliced.arrayBuffer());
    assert.equal(slicedBuf.subarray(0, 4).toString("ascii"), "RIFF");
    assert.equal(slicedBuf.subarray(8, 12).toString("ascii"), "WAVE");
    assert.equal(slicedBuf.subarray(36, 40).toString("ascii"), "data");
    const pcmBytes = slicedBuf.readUInt32LE(40);
    assert.equal(pcmBytes, 24000 * 2); // 1.0s mono 16-bit @ 24kHz
  });

  it("4. FFmpeg single-pass mux and concat helpers enforce loudnorm=I=-14:TP=-1.5:LRA=11 and Windows forward-slash concat paths", async () => {
    assert.equal(EXPORT_LOUDNORM_FILTER, "loudnorm=I=-14:TP=-1.5:LRA=11");

    const capturedFfmpegArgs: string[][] = [];
    const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "lot3-ffmpeg-args-"));
    try {
      setTranscodeCommandRunnerForTesting(async (cmd, args) => {
        if (cmd.includes("ffprobe")) {
          return {
            code: 0,
            signal: null,
            stdout: JSON.stringify({
              format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "12.00" },
              streams: [
                { codec_type: "video", codec_name: "h264", width: 1080, height: 1920 },
                { codec_type: "audio", codec_name: "aac" },
              ],
            }),
            stderr: "",
          };
        }
        capturedFfmpegArgs.push(args);
        const outFile = args[args.length - 1];
        await fs.promises.writeFile(outFile, Buffer.from("fake-mp4"));
        return { code: 0, signal: null, stdout: "", stderr: "" };
      });

      const outSingle = path.join(workDir, "single.mp4");
      await muxFrameSequenceToMp4({
        framePattern: path.join(workDir, "frame-%06d.jpg"),
        audioPath: path.join(workDir, "audio.wav"),
        outputPath: outSingle,
        fps: 30,
        expectedDuration: 12.0,
      });

      const singleAfIdx = capturedFfmpegArgs[0].indexOf("-af");
      assert.ok(singleAfIdx >= 0);
      assert.equal(capturedFfmpegArgs[0][singleAfIdx + 1], "loudnorm=I=-14:TP=-1.5:LRA=11");

      const concatTxt = path.join(workDir, "concat.txt");
      const concatOut = path.join(workDir, "concat.mp4");
      const concatRes = await concatMp4SegmentsWithLoudnorm({
        segmentPaths: [
          "C:\\Users\\Studio\\AppData\\Local\\Temp\\seg-0.mp4",
          "C:\\Users\\Studio\\AppData\\Local\\Temp\\seg-1.mp4",
        ],
        concatFilePath: concatTxt,
        outputPath: concatOut,
        expectedDuration: 12.0,
      });

      assert.equal(
        concatRes.concatFileContent,
        "file 'C:/Users/Studio/AppData/Local/Temp/seg-0.mp4'\nfile 'C:/Users/Studio/AppData/Local/Temp/seg-1.mp4'\n"
      );
      const concatAfIdx = capturedFfmpegArgs[1].indexOf("-af");
      assert.ok(concatAfIdx >= 0);
      assert.equal(capturedFfmpegArgs[1][concatAfIdx + 1], "loudnorm=I=-14:TP=-1.5:LRA=11");
      assert.equal(capturedFfmpegArgs[1].includes("-safe"), true);
    } finally {
      await fs.promises.rm(workDir, { recursive: true, force: true });
    }
  });

  it("5. HTTP /api/transcode/batch/* concatenates authorized segments, rejects token replay (403), and leaks zero temp dirs on success or 504 timeout", async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "lot3-batch-http-"));
    await fs.promises.mkdir(path.join(tmpDir, "dist"), { recursive: true });
    const { server, baseUrl } = await makeServer(tmpDir);

    const beforeTmpEntries = new Set(
      (await fs.promises.readdir(os.tmpdir())).filter((e) => e.startsWith("ainews-transcode-"))
    );

    try {
      const ffmpegCalls: string[][] = [];
      setTranscodeCommandRunnerForTesting(async (cmd, args) => {
        if (cmd.includes("ffprobe")) {
          const target = args[args.length - 1];
          const isFinal = target.endsWith("final-edition.mp4");
          return {
            code: 0,
            signal: null,
            stdout: JSON.stringify({
              format: { format_name: "mp4", duration: isFinal ? "4.00" : "2.00" },
              streams: [
                { codec_type: "video", codec_name: "h264", width: 320, height: 180 },
                { codec_type: "audio", codec_name: "aac" },
              ],
            }),
            stderr: "",
          };
        }
        ffmpegCalls.push(args);
        const outFile = args[args.length - 1];
        await fs.promises.writeFile(outFile, Buffer.from("fake-mp4-bytes-lot3"));
        return { code: 0, signal: null, stdout: "", stderr: "" };
      });

      const authorization = makeApprovedExportAuthContext();
      const authHeaderStr = encodeExportAuthHeader(authorization);
      const authMeta = {
        generationId: authorization.generationId,
        approvalFingerprint: authorization.approvalFingerprint,
        mediaRightsFingerprint: authorization.mediaRightsFingerprint,
        aiReviewFingerprint: authorization.aiReviewFingerprint,
        nonce: authorization.nonce,
      };

      // 1) Start batch session
      const startRes = await originalFetch(`${baseUrl}/api/transcode/batch/start`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [EXPORT_AUTH_HEADER]: authHeaderStr,
        },
        body: JSON.stringify({
          totalBatches: 2,
          expectedTotalDuration: 4.0,
          ...authMeta,
        }),
      });
      assert.equal(startRes.status, 200);
      const startJson = (await startRes.json()) as { success: boolean; batchId: string };
      assert.equal(startJson.success, true);
      assert.ok(startJson.batchId);

      // Single-use nonce replay MUST be rejected (403)
      const replayRes = await originalFetch(`${baseUrl}/api/transcode/batch/start`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [EXPORT_AUTH_HEADER]: authHeaderStr,
        },
        body: JSON.stringify({
          totalBatches: 2,
          expectedTotalDuration: 4.0,
          ...authMeta,
        }),
      });
      assert.equal(replayRes.status, 403);

      // 2) Upload 2 segments sequentially
      const validJpgBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
      for (let idx = 0; idx < 2; idx++) {
        const segRes = await originalFetch(`${baseUrl}/api/transcode/batch/segment`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Expected-Duration": "2.0",
            "X-Transcode-Batch-Id": startJson.batchId,
            "X-Transcode-Batch-Index": String(idx),
            [EXPORT_AUTH_HEADER]: authHeaderStr,
          },
          body: JSON.stringify({
            fps: 30,
            width: 320,
            height: 180,
            expectedDuration: 2.0,
            frameFormat: "jpeg",
            audioWavBase64: buildValidEncodedWavBase64(),
            framesBase64: [validJpgBase64, validJpgBase64],
            ...authMeta,
          }),
        });
        assert.equal(segRes.status, 200);
      }

      // 3) Finalize -> MP4 with concat + loudnorm=I=-14:TP=-1.5:LRA=11
      const finalizeRes = await originalFetch(`${baseUrl}/api/transcode/batch/finalize`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Transcode-Batch-Id": startJson.batchId,
          [EXPORT_AUTH_HEADER]: authHeaderStr,
        },
        body: JSON.stringify({ batchId: startJson.batchId }),
      });
      assert.equal(finalizeRes.status, 200);
      assert.equal(finalizeRes.headers.get("content-type"), "video/mp4");
      const mp4Bytes = Buffer.from(await finalizeRes.arrayBuffer());
      assert.ok(mp4Bytes.length > 0);

      // Intermediate segments skipped loudnorm; final concat ran with EXPORT_LOUDNORM_FILTER
      assert.equal(ffmpegCalls.length, 3);
      assert.equal(ffmpegCalls[0].includes("-af"), false);
      assert.equal(ffmpegCalls[1].includes("-af"), false);
      const concatArgs = ffmpegCalls[2];
      assert.equal(concatArgs.includes("concat"), true);
      assert.equal(concatArgs[concatArgs.indexOf("-af") + 1], "loudnorm=I=-14:TP=-1.5:LRA=11");

      const afterSuccessEntries = (await fs.promises.readdir(os.tmpdir())).filter(
        (e) => e.startsWith("ainews-transcode-") && !beforeTmpEntries.has(e)
      );
      assert.equal(afterSuccessEntries.length, 0, "Zero batch temp dirs may remain after finalize");

      // 4) Simulated FFmpeg timeout during batch segment -> 504 + zero leaked batch temp dirs
      setTranscodeCommandRunnerForTesting(async () => ({
        code: null,
        signal: "SIGKILL",
        stdout: "",
        stderr: "timed out",
        timedOut: true,
      }));
      const failAuth = makeApprovedExportAuthContext();
      const failHeader = encodeExportAuthHeader(failAuth);
      const failMeta = {
        generationId: failAuth.generationId,
        approvalFingerprint: failAuth.approvalFingerprint,
        mediaRightsFingerprint: failAuth.mediaRightsFingerprint,
        aiReviewFingerprint: failAuth.aiReviewFingerprint,
        nonce: failAuth.nonce,
      };
      const failStartRes = await originalFetch(`${baseUrl}/api/transcode/batch/start`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [EXPORT_AUTH_HEADER]: failHeader,
        },
        body: JSON.stringify({ totalBatches: 2, expectedTotalDuration: 4.0, ...failMeta }),
      });
      assert.equal(failStartRes.status, 200);
      const failStartJson = (await failStartRes.json()) as { batchId: string };

      const failSegRes = await originalFetch(`${baseUrl}/api/transcode/batch/segment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Expected-Duration": "2.0",
          "X-Transcode-Batch-Id": failStartJson.batchId,
          "X-Transcode-Batch-Index": "0",
          [EXPORT_AUTH_HEADER]: failHeader,
        },
        body: JSON.stringify({
          fps: 30,
          width: 320,
          height: 180,
          expectedDuration: 2.0,
          frameFormat: "jpeg",
          audioWavBase64: buildValidEncodedWavBase64(),
          framesBase64: [validJpgBase64],
          ...failMeta,
        }),
      });
      assert.equal(failSegRes.status, 504);

      const afterTimeoutEntries = (await fs.promises.readdir(os.tmpdir())).filter(
        (e) => e.startsWith("ainews-transcode-") && !beforeTmpEntries.has(e)
      );
      assert.equal(
        afterTimeoutEntries.length,
        0,
        "Batch session workDir must be cleaned up before returning 504"
      );
    } finally {
      await closeServer(server);
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
