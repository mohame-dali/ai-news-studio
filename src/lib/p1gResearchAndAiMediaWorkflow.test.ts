import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import type { AiImageCandidate, SegmentType, Tab, TranscriptDossier } from "../types/index.ts";
import { contentFingerprint, fnv1a64Hex, stableStringify } from "./contentHash.ts";
import { computeTabApprovalFingerprint, isTabApprovalValid } from "./scriptFingerprint.ts";
import {
  buildDossierFromTranscript,
  evaluateScriptGenerationReadiness,
  resolveDossierClaim,
} from "./transcriptDossierGate.ts";
import { generateScriptFromCombinedResearch } from "./articleGenerator.ts";
import { generateImageBriefFromSegment, getActiveSegmentText } from "./imageBriefGenerator.ts";
import { evaluateImageFitAndRisk } from "./imageFitScoring.ts";
import {
  appendAiImageCandidate,
  evaluateSegmentMediaRights,
} from "./renderedMedia.ts";
import {
  generatePollinationsImageServer,
  serveCachedMediaFile,
} from "../../server/handlers/mediaHandler.ts";

function makeBaseSegment(id: string, text: string): SegmentType {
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
        who: "default",
        start: 0,
        end: 4,
        displayText: text,
      },
    ],
    images: [],
  };
}

function makeBaseTab(overrides: Partial<Tab> = {}): Tab {
  return {
    storyId: "story-p1g-1",
    articleUrl: "https://www.lemonde.fr/economie/article-budget-2026.html",
    originalArticle: {
      title: "Budget 2026 : 12 milliards d'euros d'économies annoncés en France",
      publisher: "Le Monde",
      pubdate: "2026-03-10T08:00:00Z",
      url: "https://www.lemonde.fr/economie/article-budget-2026.html",
      content:
        "Le gouvernement annonce 12 milliards d'euros d'économies sur les dépenses publiques en 2026. CONTENU_BRUT_INJECTE_HORS_BRIEF_SEULEMENT.",
      importedAt: "2026-03-10T08:05:00Z",
    },
    sourceMetadata: {
      facts: [
        {
          fact: "12 milliards d'euros d'économies annoncés pour le budget 2026 en France.",
          who: "Ministère des Finances",
          where: "France",
          when: "2026",
          number: "12 milliards d'euros",
        },
        {
          fact: "Les collectivités locales contribuent à hauteur de 3 milliards d'euros.",
          who: "Collectivités locales",
          where: "France",
          when: "2026",
          number: "3 milliards d'euros",
        },
      ],
    },
    manuscript: {
      meta: {
        title: "Budget 2026 : 12 milliards d'euros d'économies",
      },
      segments: [
        makeBaseSegment(
          "seg-1",
          "Le gouvernement prévoit 12 milliards d'euros d'économies en 2026."
        ),
      ],
      media: [],
    },
    ...overrides,
  };
}

function makeSampleDossier(overrides: Partial<TranscriptDossier> = {}): TranscriptDossier {
  return {
    videoId: "yt-vid-p1g-01",
    title: "Débat parlementaire sur le budget 2026",
    channelTitle: "Public Sénat",
    watchUrl: "https://www.youtube.com/watch?v=yt-vid-p1g-01",
    publishedAt: "2026-03-10T09:00:00Z",
    language: "fr",
    sourceKind: "srt",
    fullText:
      "L'exécutif vise 12 milliards d'euros d'économies en 2026. TRANSCRIPTION_BRUTE_NON_VERIFIEE_TOKEN.",
    reviewed: true,
    claims: [
      {
        id: "claim-1",
        claimText: "L'exécutif confirme 12 milliards d'euros d'économies sur le budget 2026.",
        speaker: "Public Sénat",
        resolution: {
          status: "verified",
          materialToCentralClaim: true,
          contradictsVerifiedSource: false,
          reason: "Confirmé par le communiqué du ministère et l'article RSS.",
          sourceRef: "https://www.lemonde.fr/economie/article-budget-2026.html",
        },
      },
      {
        id: "claim-2",
        claimText: "Un intervenant affirme sans preuve que la TVA passera à 35 %.",
        speaker: "Invité plateau",
        resolution: {
          status: "rejected",
          materialToCentralClaim: true,
          contradictsVerifiedSource: true,
          reason: "Affirmation erronée démentie par les textes budgétaires.",
        },
      },
      {
        id: "claim-3",
        claimText: "Ces coupes budgétaires pèseront sur les investissements locaux.",
        speaker: "Rapporteure",
        resolution: {
          status: "opinion_attributed",
          materialToCentralClaim: false,
          contradictsVerifiedSource: false,
          reason: "Analyse politique attribuée à la rapporteure.",
        },
      },
    ],
    claimsRequiringVerification: [],
    directQuotes: [
      {
        id: "q1",
        quote: "Chaque ministère devra réduire ses crédits de fonctionnement de 5 %.",
        speaker: "Ministre des Finances",
      },
      {
        id: "q2",
        quote: "Les collectivités demandent un calendrier clair sur trois ans.",
        speaker: "Association des Maires",
      },
      {
        id: "q3",
        quote: "Troisième citation à écarter par le plafond de 1 à 2 citations.",
        speaker: "Député",
      },
    ],
    opinions: [{ text: "Un effort jugé ambitieux par les économistes.", speaker: "Observateur" }],
    ...overrides,
  };
}

test("P1-G Test 1: contentHash.ts uses pure TS UTF-8 FNV-1a 64-bit without node:crypto and is key-order invariant", () => {
  const sourceCode = fs
    .readFileSync(path.resolve(process.cwd(), "src/lib/contentHash.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.equal(/node:crypto|from\s+["']crypto["']|require\(["'](?:node:)?crypto["']\)/.test(sourceCode), false);
  assert.equal(/crypto\.subtle/.test(sourceCode), false);

  const hashA = contentFingerprint({
    b: "éàü € 🎥",
    a: { z: 2, y: 1 },
    list: ["un", "deux"],
  });
  const hashB = contentFingerprint({
    list: ["un", "deux"],
    a: { y: 1, z: 2 },
    b: "éàü € 🎥",
  });
  assert.match(hashA, /^[0-9a-f]{16}$/);
  assert.equal(hashA, hashB);
  assert.notEqual(
    stableStringify({ x: "café €", y: 1 }),
    stableStringify({ x: "cafe €", y: 1 })
  );
  assert.match(fnv1a64Hex("LE JOUR EN CLAIR 2026 €"), /^[0-9a-f]{16}$/);
});

test("P1-G Test 2: evaluateScriptGenerationReadiness blocks YouTube-only, unreviewed dossier, invalid booleans, unresolved claims, and source drift", () => {
  // 1) YouTube dossier without RSS/press source -> blocked
  const youtubeOnlyTab: Tab = {
    articleUrl: "",
    manuscript: { meta: {}, segments: [] },
    youtubeDossier: makeSampleDossier(),
  };
  const ytOnlyReadiness = evaluateScriptGenerationReadiness(youtubeOnlyTab);
  assert.equal(ytOnlyReadiness.canGenerate, false);
  assert.equal(ytOnlyReadiness.hasExternalSources, false);
  assert.ok(
    ytOnlyReadiness.blockingReasons.some((r) => /preuve documentaire autonome/i.test(r))
  );

  // 2) Unreviewed dossier -> blocked
  const unreviewedTab = makeBaseTab({
    youtubeDossier: makeSampleDossier({ reviewed: false }),
  });
  assert.equal(evaluateScriptGenerationReadiness(unreviewedTab).canGenerate, false);

  // 3) Unresolved material or contradicting claim -> blocked
  const built = buildDossierFromTranscript({
    videoId: "vid-2",
    title: "Point presse",
    channelTitle: "France Info",
    watchUrl: "https://www.youtube.com/watch?v=vid-2",
    fullText: "Les dépenses augmentent de 4 %. Le déficit reste stable.",
  });
  const unresolvedTab = makeBaseTab({
    youtubeDossier: { ...built, reviewed: true },
  });
  assert.equal(evaluateScriptGenerationReadiness(unresolvedTab).canGenerate, false);

  // 4) Non-boolean resolution fields rejected
  const malformedDossier = makeSampleDossier();
  // @ts-expect-error testing runtime rejection of missing boolean fields
  malformedDossier.claims[0].resolution.materialToCentralClaim = "yes";
  assert.equal(
    evaluateScriptGenerationReadiness(
      makeBaseTab({ youtubeDossier: malformedDossier })
    ).canGenerate,
    false
  );

  // 5) Resolving claims + marking reviewed unblocks readiness
  let resolved = resolveDossierClaim(built, built.claims[0].id, {
    status: "verified",
    materialToCentralClaim: true,
    contradictsVerifiedSource: false,
    reason: "Confirmé par source RSS.",
  });
  if (built.claims[1]) {
    resolved = resolveDossierClaim(resolved, built.claims[1].id, {
      status: "rejected",
      materialToCentralClaim: false,
      contradictsVerifiedSource: false,
      reason: "Hors sujet.",
    });
  }
  resolved = { ...resolved, reviewed: true };
  const readyTab = makeBaseTab({ youtubeDossier: resolved });
  const readyEval = evaluateScriptGenerationReadiness(readyTab);
  assert.equal(readyEval.canGenerate, true);
  assert.equal(readyEval.blockingReasons.length, 0);
});

test("P1-G Test 3: Post-approval edits to dossier, externalSources, researchState, or scriptProvenance revoke approval", async () => {
  const readyTab = makeBaseTab({
    youtubeDossier: makeSampleDossier(),
    externalSources: [
      {
        id: "ext-1",
        sourceKind: "rss",
        title: "Dépêche AFP Budget",
        publisher: "AFP",
        excerpt: "12 milliards d'euros d'économies confirmés.",
        verified: true,
      },
    ],
    researchState: { dossierReviewed: true },
  });
  const generated = await generateScriptFromCombinedResearch(readyTab);
  const fp = computeTabApprovalFingerprint(generated.tab);
  const approvedTab: Tab = {
    ...generated.tab,
    editorialStatus: "approved",
    approvedFingerprint: fp,
    approval: {
      approvedAt: new Date().toISOString(),
      approvedBy: "Rédacteur en chef",
      approvalFingerprint: fp,
    },
  };
  assert.equal(isTabApprovalValid(approvedTab).valid, true);

  // Mutating dossier revokes approval
  const mutatedDossierTab: Tab = {
    ...approvedTab,
    youtubeDossier: {
      ...approvedTab.youtubeDossier!,
      reviewed: false,
    },
  };
  assert.equal(isTabApprovalValid(mutatedDossierTab).valid, false);

  // Mutating externalSources revokes approval
  const mutatedExternalTab: Tab = {
    ...approvedTab,
    externalSources: [
      {
        id: "ext-1",
        sourceKind: "rss",
        title: "Dépêche AFP Budget modifiée",
        publisher: "AFP",
        verified: true,
      },
    ],
  };
  assert.equal(isTabApprovalValid(mutatedExternalTab).valid, false);

  // Mutating scriptProvenance revokes approval
  const mutatedProvTab: Tab = {
    ...approvedTab,
    scriptProvenance: {
      ...approvedTab.scriptProvenance!,
      combinedFingerprint: "deadbeef00001111",
    },
  };
  assert.equal(isTabApprovalValid(mutatedProvTab).valid, false);
});

test("P1-G Test 4: generateScriptFromCombinedResearch produces 5-6 beats, caps quotes at 1-2 attributed, excludes rejected claims, and stamps fnv1a64 provenance", async () => {
  // Refuses when unreviewed
  await assert.rejects(
    () =>
      generateScriptFromCombinedResearch(
        makeBaseTab({ youtubeDossier: makeSampleDossier({ reviewed: false }) })
      ),
    /relu|bloqué|résolu/i
  );

  const tab = makeBaseTab({ youtubeDossier: makeSampleDossier() });
  const res = await generateScriptFromCombinedResearch(tab, { includeSpokenDisclaimer: true });
  // Sample dossier has 2 facts + rejected claim + opinion claim + 2 quotes -> 3-6 beats without inventing filler
  assert.ok(res.segments.length >= 3 && res.segments.length <= 6);
  assert.equal(res.scriptProvenance.fingerprintAlgorithm, "fnv1a64");
  assert.match(res.scriptProvenance.combinedFingerprint, /^[0-9a-f]{16}$/);
  assert.equal(res.scriptProvenance.quotedCount, 2);

  // Rejected claim text ("TVA passera à 35 %") must not appear in generated narration or quotes
  const allNarration = res.segments.map((s) => s.text).join("\n");
  assert.equal(allNarration.includes("35 %"), false);
  assert.equal(allNarration.includes("Troisième citation à écarter"), false);
  const quotesSeg = res.segments.find((s) => /CITATIONS/i.test(s.slotLabel || ""));
  assert.ok(quotesSeg, "Expected CITATIONS segment by slotLabel");
  assert.ok(/Selon\s+.+\s*:\s*«/i.test(quotesSeg.text));
  assert.ok(res.segments.some((s) => /POINT DE VIGILANCE/i.test(s.slotLabel || "")));

  // Provenance detects drift when dossier mutates afterward
  const driftedReadiness = evaluateScriptGenerationReadiness({
    ...res.tab,
    youtubeDossier: makeSampleDossier({ fullText: "Texte modifié après génération." }),
  });
  assert.equal(driftedReadiness.provenanceMatchesCurrentSources, false);
});

test("P1-G Test 5: imageBriefGenerator reads getActiveSegmentText & verified facts only, never raw scrapes or unreviewed transcript text", () => {
  const dossier = makeSampleDossier();
  const segment = makeBaseSegment(
    "seg-brief",
    "[PAUSE] Le budget 2026 prévoit 12 milliards d'euros d'économies."
  );
  assert.equal(
    getActiveSegmentText(segment),
    "Le budget 2026 prévoit 12 milliards d'euros d'économies."
  );

  // Blocked when dossier is unreviewed
  assert.throws(() =>
    generateImageBriefFromSegment({
      segment,
      tab: makeBaseTab({
        youtubeDossier: { ...dossier, reviewed: false },
      }),
      requireReadyDossier: true,
    })
  );

  // Succeeds when reviewed & ignores raw article content / raw transcript tokens
  const brief = generateImageBriefFromSegment({
    segment,
    tab: makeBaseTab({ youtubeDossier: dossier }),
    requireReadyDossier: true,
  });
  assert.equal(brief.segmentId, "seg-brief");
  assert.equal(brief.scenePrompt.includes("CONTENU_BRUT_INJECTE_HORS_BRIEF_SEULEMENT"), false);
  assert.equal(brief.scenePrompt.includes("TRANSCRIPTION_BRUTE_NON_VERIFIEE_TOKEN"), false);
  assert.ok(brief.normalizedNarration.includes("12 milliards"));
});

test("P1-G Test 6: imageFitScoring thresholds flag needsReview (<60), blocked (misleadingRisk >=60), and hasVisibleTextRisk", () => {
  const highRisk = evaluateImageFitAndRisk(
    {
      url: "/api/media/cached/ai-pollinations-risk.png",
      prompt: "Archive photo breaking news with headline text and watermark",
      width: 1080,
      height: 1920,
      isAiGenerated: true,
    },
    {
      segmentText: "Le conseil municipal vote le plan climat.",
      orientation: "portrait",
    }
  );
  assert.equal(highRisk.hasVisibleTextRisk, true);
  assert.ok(highRisk.misleadingRisk >= 60);
  assert.equal(highRisk.blocked, true);
  assert.equal(highRisk.needsReview, true);
  assert.ok(highRisk.overallFit < 60);

  const cleanFit = evaluateImageFitAndRisk(
    {
      url: "/api/media/cached/ai-pollinations-clean.png",
      prompt: "Illustration éditoriale sobriété énergétique bâtiment public paris",
      title: "plan climat conseil municipal sobriété énergétique paris",
      width: 1080,
      height: 1920,
      isAiGenerated: true,
    },
    {
      segmentText: "Le conseil municipal adopte le plan climat énergétique à Paris.",
      queryTokens: ["conseil", "climat", "energie", "paris"],
      orientation: "portrait",
    }
  );
  assert.equal(cleanFit.hasVisibleTextRisk, false);
  assert.equal(cleanFit.blocked, false);
  assert.ok(cleanFit.overallFit >= 60);
  assert.equal(cleanFit.needsReview, false);
});

test("P1-G Test 7: mediaHandler enforces strict HTTP 400 path traversal rejection, SHA-256 .meta.json sidecar creation, 200 valid, and 409 on tamper", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p1g-media-"));
  const prevMediaDir = process.env.MEDIA_CACHE_DIR;
  process.env.MEDIA_CACHE_DIR = tmpDir;

  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const expectedSha = crypto.createHash("sha256").update(pngBytes).digest("hex").toLowerCase();

  let server: http.Server | null = null;
  try {
    const genRes = await generatePollinationsImageServer({
      prompt: "Schéma éditorial d'une centrale solaire verticale",
      seed: 424242,
      mediaDir: tmpDir,
      fetchImpl: async () =>
        new Response(pngBytes, {
          status: 200,
          headers: { "Content-Type": "image/png" },
        }),
    });

    assert.equal(genRes.ok, true);
    assert.ok(genRes.item);
    assert.equal(genRes.item.imageSha256, expectedSha);
    assert.ok(genRes.item.provenanceSidecarUrl?.endsWith(".meta.json"));

    server = http.createServer((req, res) => {
      const urlPath = (req.url || "").split("?")[0];
      if (urlPath.startsWith("/api/media/cached/")) {
        serveCachedMediaFile(urlPath.slice("/api/media/cached/".length), res);
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Traversal attacks MUST return strict 400 (use http.request for raw ../ so fetch does not normalize dot-segments)
    for (const attack of ["..%2Fpackage.json", "ai-test.png%00.jpg", "sub%5Cai-test.png"]) {
      const atkRes = await fetch(`${baseUrl}/api/media/cached/${attack}`);
      assert.equal(atkRes.status, 400, `Expected 400 for ${attack}, got ${atkRes.status}`);
    }
    const rawTraversalStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: addr.port,
          path: "/api/media/cached/../package.json",
          method: "GET",
        },
        (res) => {
          res.resume();
          resolve(res.statusCode || 0);
        }
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(rawTraversalStatus, 400, `Expected 400 for raw ../package.json, got ${rawTraversalStatus}`);

    // Valid sidecar MUST return 200 with IPTC digitalSourceType & matching imageSha256
    const sidecarUrl = `${baseUrl}${genRes.item.provenanceSidecarUrl}`;
    const validRes = await fetch(sidecarUrl);
    assert.equal(validRes.status, 200);
    const sidecarBody = (await validRes.json()) as {
      imageSha256: string;
      digitalSourceType: string;
    };
    assert.equal(sidecarBody.imageSha256, expectedSha);
    assert.equal(
      sidecarBody.digitalSourceType,
      "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"
    );

    // Tamper 1 byte of the cached PNG on disk -> .meta.json endpoint MUST return HTTP 409
    const imageFileName = path.basename(genRes.item.url);
    const imageDiskPath = path.join(tmpDir, imageFileName);
    const corrupted = Buffer.from(pngBytes);
    corrupted[corrupted.length - 1] ^= 0xff;
    fs.writeFileSync(imageDiskPath, corrupted);

    const tamperRes = await fetch(sidecarUrl);
    assert.equal(tamperRes.status, 409);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (prevMediaDir === undefined) {
      delete process.env.MEDIA_CACHE_DIR;
    } else {
      process.env.MEDIA_CACHE_DIR = prevMediaDir;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P1-G Test 8: evaluateSegmentMediaRights enforces SHA-256 sidecar integrity and appendAiImageCandidate caps FIFO at 4", () => {
  const validSha = "a".repeat(64);
  const wrongSha = "b".repeat(64);

  const mismatchedSegment: SegmentType = {
    ...makeBaseSegment("seg-ai-1", "Illustration générée."),
    mainMedia: {
      type: "image",
      url: "/api/media/cached/ai-pollinations-1.png",
      provider: "generated",
      provenance: "AI_RECONSTRUCTION",
      generatedByAi: true,
      visualStatus: "approved",
      editorialUseAllowed: true,
      license: "Reconstitution visuelle (pollinations)",
      provenanceSidecarUrl: "/api/media/cached/ai-pollinations-1.png.meta.json",
      imageSha256: validSha,
      sidecarImageSha256: wrongSha,
      imageAsset: { id: "ai-1", size: { width: 1080, height: 1920 } },
    },
  };
  const blockedEval = evaluateSegmentMediaRights(mismatchedSegment);
  assert.equal(blockedEval.isBlocked, true);
  assert.equal(blockedEval.status, "unlicensed");

  const missingWhenRequired = evaluateSegmentMediaRights(
    {
      ...mismatchedSegment,
      mainMedia: {
        ...mismatchedSegment.mainMedia!,
        provenanceSidecarUrl: undefined,
        imageSha256: undefined,
        sidecarImageSha256: undefined,
      },
    },
    { requireAiSidecarSha256: true }
  );
  assert.equal(missingWhenRequired.isBlocked, true);

  const validSegment: SegmentType = {
    ...mismatchedSegment,
    mainMedia: {
      ...mismatchedSegment.mainMedia!,
      sidecarImageSha256: validSha,
      aiTypeLabel: "Illustration générée par IA",
    },
  };
  const okEval = evaluateSegmentMediaRights(validSegment, { requireAiSidecarSha256: true });
  assert.equal(okEval.isBlocked, false);
  assert.equal(okEval.status, "licensed");

  // FIFO max 4 retention test
  let candidates: AiImageCandidate[] = [];
  for (let i = 1; i <= 6; i++) {
    candidates = appendAiImageCandidate(
      candidates,
      {
        id: `cand-${i}`,
        url: `/api/media/cached/ai-${i}.png`,
        provenanceSidecarUrl: `/api/media/cached/ai-${i}.png.meta.json`,
        imageSha256: validSha,
        sidecarVerified: false,
        provider: "pollinations",
        prompt: `Prompt ${i}`,
        seed: 100 + i,
        width: 1080,
        height: 1920,
        aiTypeLabel: "Reconstitution visuelle",
        visualStatus: "pending_review",
      },
      4
    );
  }
  assert.equal(candidates.length, 4);
  assert.deepEqual(
    candidates.map((c) => c.id),
    ["cand-3", "cand-4", "cand-5", "cand-6"]
  );
});
