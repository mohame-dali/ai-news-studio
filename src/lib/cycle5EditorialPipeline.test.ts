import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CYCLE5_PRODUCTION_DATASET,
  buildSyntheticTabFromScenario,
} from "./cycle5EditorialDataset.fixture.ts";
import { buildStoryFactualTraceabilityReport } from "./factualTraceability.ts";
import {
  auditEditionMediaProvenance,
  auditMediaAssetProvenance,
  auditMediaReplacementTransition,
} from "./mediaProvenance.ts";
import {
  UNVERIFIED_ENTITY_CANDIDATES,
  assertCandidateEligibleForVaultIntegration,
  deriveReuseConditionsFromRecord,
  validateEntityVaultManifestData,
  validateEntityVaultSvgSecurity,
} from "./entityVaultProvenance.ts";
import { generateManuscriptFromInput } from "./articleGenerator.ts";
import { buildDefaultConfig } from "./constants.ts";
import { applyEditionMediaDeduplication } from "./mediaIntelligence.ts";
import {
  alignWordTimingsToDisplay,
  parsePronunciationText,
} from "./captionTextProcessor.ts";
import {
  serializeSrt,
  serializeVtt,
} from "./subtitleSidecar.ts";
import { splitFrenchSentences } from "./frenchSentenceUtils.ts";
import { rescaleSegmentAudioAlignment } from "./wordHighlight.ts";
import { replaceSegmentMainMedia } from "./renderedMedia.ts";
import { PLANNED_EXTERNAL_RANKER_PROVIDERS } from "./visualRanker.ts";
import { searchOpenverseServer } from "../../server/handlers/mediaHandler.ts";
import { handleHealthRequest } from "../../server/handlers/healthHandler.ts";

describe("Cycle 5 — Production Workflow, Factual Traceability, Media Provenance & Entity Vault", () => {
  it("1. Reusable synthetic French dataset spans all 6 categories, short & long formats, and both aspect ratios", () => {
    const categories = new Set(CYCLE5_PRODUCTION_DATASET.map((d) => d.category));
    assert.deepEqual(
      Array.from(categories).sort(),
      ["economie", "europe", "france", "international", "societe", "technologie"]
    );
    assert.ok(CYCLE5_PRODUCTION_DATASET.some((d) => d.format === "short"));
    assert.ok(CYCLE5_PRODUCTION_DATASET.some((d) => d.format === "long"));
    assert.ok(
      CYCLE5_PRODUCTION_DATASET.every(
        (d) =>
          d.isSyntheticTestDataset === true &&
          d.aspectTargets.includes("9:16") &&
          d.aspectTargets.includes("16:9")
      )
    );
  });

  it("2. Factual traceability preserves all 9 source/claim fields, propagates extractedAt + sourceIds, and flags unverified numeric claims", async () => {
    const pol = CYCLE5_PRODUCTION_DATASET[0];
    const generated = await generateManuscriptFromInput(
      "manual",
      {
        title: pol.storyInput.title,
        body: pol.storyInput.content,
      },
      buildDefaultConfig("editorial-fr"),
      {
        durationOption: "standard",
        editorialFormat: "ACTU_DECODEE",
        overrideArticle: {
          title: pol.storyInput.title,
          publisher: pol.storyInput.publisher,
          author: pol.storyInput.author,
          pubdate: pol.storyInput.pubdate,
          url: pol.storyInput.sourceUrl,
          content: pol.storyInput.content,
          extractionMethod: "manual",
          sourceTier: "official",
        },
      }
    );

    assert.equal(
      generated.sourceMetadata?.extractedAt,
      generated.sourceArticle?.importedAt
    );
    assert.ok(generated.manuscript.segments.length >= 2);
    assert.ok(
      generated.manuscript.segments.some(
        (s) => Array.isArray(s.sourceIds) && s.sourceIds.length > 0
      )
    );

    // Exercise all 5 epistemic categories cleanly on buildStoryFactualTraceabilityReport
    const fiveWayTab = buildSyntheticTabFromScenario(pol);
    fiveWayTab.sourceMetadata!.facts!.push({
      id: "c5-hyp-fact",
      fact: "Une révision budgétaire complémentaire pourrait intervenir à l'automne.",
      sourceId: "src-primary",
      epistemicStatus: "hypothesis",
    });
    fiveWayTab.manuscript.segments.push({
      id: "c5-summary-seg",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "none",
      text: "La dotation de la Caisse nationale marque le calendrier financier du vote parlementaire.",
      texts: [{ type: "text", line_id: 3, text: "La dotation de la Caisse nationale marque le calendrier financier du vote parlementaire." }],
      sourceFactIds: ["c5-pol-f1", "c5-pol-f2"],
      sourceIds: ["src-primary"],
    });
    fiveWayTab.manuscript.segments.push({
      id: "c5-inferred-seg",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "none",
      text: "Une révision budgétaire complémentaire pourrait intervenir ultérieurement.",
      texts: [{ type: "text", line_id: 4, text: "Une révision budgétaire complémentaire pourrait intervenir ultérieurement." }],
      sourceFactIds: ["c5-hyp-fact"],
      sourceIds: ["src-primary"],
    });
    fiveWayTab.manuscript.segments.push({
      id: "c5-unverified-seg",
      type: "segment",
      mood: "neutral",
      style: "bottom",
      cameraMovement: "none",
      text: "Le coût net dépasserait 99,4 % du budget sans justification sourcée.",
      texts: [{ type: "text", line_id: 5, text: "Le coût net dépasserait 99,4 % du budget sans justification sourcée." }],
      sourceFactIds: [],
      sourceIds: [],
    });
    const fiveWayReport = buildStoryFactualTraceabilityReport(fiveWayTab);
    const categoriesSeen = new Set(fiveWayReport.scenes.map((s) => s.epistemicCategory));
    assert.ok(categoriesSeen.has("explicit_source_fact"));
    assert.ok(categoriesSeen.has("source_derived_summary"));
    assert.ok(categoriesSeen.has("editorial_interpretation"));
    assert.ok(categoriesSeen.has("generated_or_inferred"));
    assert.ok(categoriesSeen.has("unverified"));

    const completeTab = buildSyntheticTabFromScenario(pol);
    const completeReport = buildStoryFactualTraceabilityReport(completeTab);
    assert.equal(completeReport.hasCompleteStoryProvenance, true);
    assert.equal(completeReport.unverifiedSceneCount, 0);
    assert.equal(completeReport.publisher, pol.storyInput.publisher);
    assert.equal(completeReport.originalSourceUrl, pol.storyInput.sourceUrl);
    assert.ok(completeReport.numericalValues.length >= 1);
    assert.ok(completeReport.dates.length >= 1);
    assert.ok(
      completeReport.scenes.every(
        (s) =>
          s.epistemicCategory !== "unverified" &&
          s.attributionLabel.includes(pol.storyInput.publisher)
      )
    );

    // Inject ungrounded numerical claim (47,5 % not in source) -> must be marked unverified, never explicit_source_fact
    const envScenario = CYCLE5_PRODUCTION_DATASET.find(
      (s) => s.scenarioId === "c5-environment-reseau"
    )!;
    const fabricatedClaimTab = buildSyntheticTabFromScenario(envScenario, {
      extraUnverifiedSegmentText:
        "Les pertes ont déjà chuté de 47,5 % au Portugal sans confirmation officielle.",
    });
    const envReport = buildStoryFactualTraceabilityReport(fabricatedClaimTab);
    assert.equal(envReport.unverifiedSceneCount, 1);
    const unverifiedScene = envReport.scenes[envReport.scenes.length - 1];
    assert.equal(unverifiedScene.epistemicCategory, "unverified");
    assert.deepEqual(unverifiedScene.unverifiedNumbers, ["47,5 %"]);

    // Missing source URL & extractedAt scenario (c5-society-transports) surfaces missing provenance clearly
    const socScenario = CYCLE5_PRODUCTION_DATASET.find(
      (s) => s.scenarioId === "c5-society-transports"
    )!;
    const socReport = buildStoryFactualTraceabilityReport(
      buildSyntheticTabFromScenario(socScenario)
    );
    assert.equal(socReport.hasCompleteStoryProvenance, false);
    assert.ok(socReport.missingStoryProvenanceFields.includes("originalSourceUrl"));
    assert.ok(socReport.missingStoryProvenanceFields.includes("extractedAt"));
  });

  it("3. Openverse normalization does not fabricate CC BY when license is missing and rights gates block export", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              id: "ov-no-lic",
              url: "https://images.example.invalid/no-license.jpg",
              foreign_landing_url: "https://openverse.org/image/ov-no-lic",
              creator: "Photographe Test",
              license: "",
              title: "Image sans licence",
              width: 1200,
              height: 800,
            },
            {
              id: "ov-valid",
              url: "https://images.example.invalid/valid-cc0.jpg",
              foreign_landing_url: "https://openverse.org/image/ov-valid",
              creator: "Archive Publique",
              license: "cc0",
              license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
              title: "Image CC0 vérifiée",
              width: 1600,
              height: 900,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );

    const res = await searchOpenverseServer("cycle5-license-regression", 5, {
      fetchImpl: mockFetch,
    });
    assert.equal(res.ok, true);
    const missingItem = res.items.find((i) => i.id === "ov-no-lic");
    const validItem = res.items.find((i) => i.id === "ov-valid");
    assert.ok(missingItem);
    assert.ok(validItem);
    assert.equal(missingItem.license, "Unknown");
    assert.equal(missingItem.licenseUrl, "");
    assert.equal(missingItem.editorialUseAllowed, false);
    assert.match(missingItem.attribution, /Licence non renseignée/i);

    assert.equal(validItem.license, "CC0");
    assert.equal(validItem.editorialUseAllowed, true);

    // 10-field provenance audit on missing-license asset strictly blocks export
    const techScenario = CYCLE5_PRODUCTION_DATASET.find(
      (s) => s.scenarioId === "c5-tech-ia-strasbourg"
    )!;
    const blockedTab = buildSyntheticTabFromScenario(techScenario, {
      useIncompleteMedia: true,
    });
    const provenanceAudit = auditEditionMediaProvenance([blockedTab]);
    assert.equal(provenanceAudit.canExport, false);
    assert.ok(provenanceAudit.blockedMediaCount >= 1);

    // Replacement with verified asset updates provenance and clears rights gate once validated
    const replacedSeg = replaceSegmentMainMedia(
      blockedTab.manuscript.segments[0],
      techScenario.sampleMedia.replacementCandidate,
      {
        storyId: techScenario.scenarioId,
        validatedBy: "Rédacteur en chef Test",
        validatedAt: "2026-04-09T09:00:00.000Z",
      }
    );
    const replacementCheck = auditMediaReplacementTransition(
      blockedTab.manuscript.segments[0].mainMedia,
      replacedSeg.mainMedia!
    );
    assert.equal(replacementCheck.nextAssetClearedRightsGate, true);
    assert.equal(
      auditMediaAssetProvenance(replacedSeg.mainMedia!).sourcePlatform,
      "wikimedia"
    );

    // Media deduplication across edition tabs detects duplicate visuals cleanly
    const ecoTabA = buildSyntheticTabFromScenario(CYCLE5_PRODUCTION_DATASET[1]);
    const ecoTabB = buildSyntheticTabFromScenario(CYCLE5_PRODUCTION_DATASET[1]);
    ecoTabB.storyId = "c5-economy-dup";
    ecoTabB.projectId = "c5-economy-dup";
    const dedupRes = applyEditionMediaDeduplication([ecoTabA, ecoTabB]);
    assert.ok(dedupRes.warnings.length >= 1);
  });

  it("4. Entity Vault (R-10B): all 8 existing SVGs pass provenance & security checks; XSS/SSRF SVGs and unverified_candidate records are rejected", () => {
    const entitiesDir = path.resolve(process.cwd(), "public/assets/entities");
    const manifestPath = path.join(entitiesDir, "manifest.json");
    const rawManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const validation = validateEntityVaultManifestData(rawManifest);

    assert.equal(validation.valid, true, validation.errors.join("; "));
    assert.ok(validation.manifest);
    assert.equal(validation.manifest.entities.length, 8);

    for (const entity of validation.manifest.entities) {
      const svgFilename = path.basename(entity.url);
      const svgFullPath = path.join(entitiesDir, svgFilename);
      assert.equal(fs.existsSync(svgFullPath), true, `Missing SVG: ${svgFilename}`);
      const svgContent = fs.readFileSync(svgFullPath, "utf8");
      const secCheck = validateEntityVaultSvgSecurity(svgContent, svgFilename);
      assert.equal(
        secCheck.valid,
        true,
        `${svgFilename} failed security validation: ${secCheck.errors.join("; ")}`
      );

      const reuse = deriveReuseConditionsFromRecord(entity);
      const enrichedGate = assertCandidateEligibleForVaultIntegration(
        {
          ...entity,
          verificationStatus: "verified",
          reuseConditions: reuse,
        },
        svgContent
      );
      assert.equal(enrichedGate.eligible, true, enrichedGate.reasons.join("; "));
    }

    // Security rejections: XSS script, event handler, external image SSRF
    const unsafeSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)"><script>fetch("http://evil")</script><image href="https://remote.invalid/x.png" /></svg>';
    const unsafeCheck = validateEntityVaultSvgSecurity(unsafeSvg, "malicious.svg");
    assert.equal(unsafeCheck.valid, false);
    assert.ok(unsafeCheck.errors.length >= 3);

    // Unverified candidate registry cannot be promoted to active manifest
    assert.ok(UNVERIFIED_ENTITY_CANDIDATES.length >= 2);
    for (const candidate of UNVERIFIED_ENTITY_CANDIDATES) {
      assert.equal(candidate.verificationStatus, "unverified_candidate");
      const gate = assertCandidateEligibleForVaultIntegration(candidate);
      assert.equal(gate.eligible, false);
    }
  });

  it("5. French narration segmentation preserves art. 49.3, janv. 2026 & U.S.A.; phonetic alignment & subtitles remain valid after duration edits", () => {
    const complexSentence =
      "La procédure de l'art. 49.3 s'applique dès le 15 janv. 2026 aux U.S.A. et en France. M. Lecomte-Vasseur confirme 12,8 milliards d'euros.";
    const split = splitFrenchSentences(complexSentence);
    assert.equal(split.length, 2, `Unexpected split: ${JSON.stringify(split)}`);
    assert.match(split[0], /art\. 49\.3/);
    assert.match(split[0], /15 janv\. 2026/);
    assert.match(split[0], /U\.S\.A\./);

    const parsed = parsePronunciationText(
      "M. António Guterres [An-to-nio Gou-tè-rech] réunit la CNIL [Knil] le 4 févr. 2026."
    );
    assert.equal(
      parsed.displayText,
      "M. António Guterres réunit la CNIL le 4 févr. 2026."
    );
    assert.equal(
      parsed.spokenText,
      "M. António An-to-nio Gou-tè-rech réunit la Knil le 4 févr. 2026."
    );

    const aligned = alignWordTimingsToDisplay(
      parsed.displayText,
      [
        { word: "M.", startSec: 0, endSec: 0.25 },
        { word: "António", startSec: 0.25, endSec: 0.6 },
        { word: "An-to-nio", startSec: 0.6, endSec: 0.9 },
        { word: "Gou-tè-rech", startSec: 0.9, endSec: 1.3 },
        { word: "réunit", startSec: 1.3, endSec: 1.7 },
        { word: "la", startSec: 1.7, endSec: 1.85 },
        { word: "Knil", startSec: 1.85, endSec: 2.2 },
        { word: "le", startSec: 2.2, endSec: 2.35 },
        { word: "4", startSec: 2.35, endSec: 2.55 },
        { word: "févr.", startSec: 2.55, endSec: 2.9 },
        { word: "2026.", startSec: 2.9, endSec: 3.4 },
      ],
      3.4,
      {
        displayToSpokenMap: parsed.displayToSpokenMap,
        spokenText: parsed.spokenText,
      }
    );
    assert.equal(aligned.length, 10);
    assert.ok(aligned.every((w, i, arr) => i === 0 || w.startSec >= arr[i - 1].endSec));

    const rescaled = rescaleSegmentAudioAlignment(
      {
        audioDuration: 3.4,
        alignmentSource: "edge-tts",
        words: aligned.map((w) => ({
          word: w.word,
          start: w.startSec,
          end: w.endSec,
        })),
      },
      4.5
    );
    assert.ok(rescaled);
    assert.equal(rescaled.audioDuration, 4.5);
    assert.equal(rescaled.words[rescaled.words.length - 1].end, 4.5);

    const cues = [
      {
        index: 1,
        startSec: 0,
        endSec: 2.2,
        text: "M. António Guterres réunit la CNIL",
        lines: ["M. António Guterres réunit la CNIL"],
      },
      {
        index: 2,
        startSec: 2.2,
        endSec: 4.5,
        text: "le 4 févr. 2026.",
        lines: ["le 4 févr. 2026."],
      },
    ];
    const srt = serializeSrt(cues);
    const vtt = serializeVtt(cues);
    assert.match(srt, /00:00:00,000 --> 00:00:02,200/);
    assert.match(vtt, /^WEBVTT/);
    assert.match(vtt, /00:00:02\.200 --> 00:00:04\.500/);
  });

  it("6. DVIDS status contract explicitly reports implemented === false across /api/ready and provider registry", async () => {
    assert.equal(PLANNED_EXTERNAL_RANKER_PROVIDERS.dvids.implemented, false);

    const prevKey = process.env.DVIDS_API_KEY;
    process.env.DVIDS_API_KEY = "dummy-test-key";
    try {
      let statusCode = 0;
      let body = "";
      const req = { method: "GET", url: "/api/ready" } as IncomingMessage;
      const res = {
        statusCode: 200,
        headersSent: false,
        setHeader: () => undefined,
        writeHead: (code: number) => {
          statusCode = code;
          return res;
        },
        end: (chunk?: unknown) => {
          body = String(chunk || "");
          return res;
        },
      } as unknown as ServerResponse;

      const handled = await handleHealthRequest(req, res);
      assert.equal(handled, true);
      assert.equal(res.statusCode || statusCode, 200);
      const parsed = JSON.parse(body);
      assert.equal(parsed.checks.providerStatuses.dvids.implemented, false);
      assert.equal(parsed.checks.providerStatuses.dvids.status, "disabled");
      assert.equal(parsed.checks.providerStatuses.dvids.configured, true);
    } finally {
      if (prevKey === undefined) delete process.env.DVIDS_API_KEY;
      else process.env.DVIDS_API_KEY = prevKey;
    }
  });
});
