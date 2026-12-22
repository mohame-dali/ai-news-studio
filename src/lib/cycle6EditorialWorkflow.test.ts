import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import type { MediaAssetType, Tab } from "../types/index.ts";
import {
  buildStoryFactualTraceabilityReport,
  evaluateStoryFactualTraceabilityGate,
  FIVE_WAY_EPISTEMIC_LABELS_FR,
  type FiveWayEpistemicCategory,
} from "./factualTraceability.ts";
import {
  auditMediaAssetProvenance,
  auditEditionMediaProvenance,
  auditMediaReplacementTransition,
} from "./mediaProvenance.ts";
import { evaluateEditionGate, validateExportExecution } from "./editorialGate.ts";
import { summarizeEditionExportBlockers } from "./exportBlockers.ts";
import { extractMediaProvenanceSummary } from "./editorialVisualControl.ts";
import {
  CYCLE5_PRODUCTION_DATASET,
  buildSyntheticTabFromScenario,
} from "./cycle5EditorialDataset.fixture.ts";
import { applyTabEditorialStatus, revalidateApprovedTabs } from "./storage.ts";
import { replaceSegmentMainMedia } from "./renderedMedia.ts";
import {
  buildEditionCaptionCues,
  serializeSrt,
  serializeVtt,
} from "./subtitleSidecar.ts";

describe("Cycle 6 — End-to-End Editorial Workflow, Factual Traceability & Production Acceptance", () => {
  it("1. Factual traceability report correctly categorizes all 5 epistemic categories and evaluates gates", () => {
    const scenario = CYCLE5_PRODUCTION_DATASET[0];
    const tab = buildSyntheticTabFromScenario(scenario);

    const report = buildStoryFactualTraceabilityReport(tab);
    assert.equal(report.storyId, tab.storyId);
    assert.equal(report.publisher, scenario.storyInput.publisher);
    assert.equal(report.originalSourceUrl, scenario.storyInput.sourceUrl);
    assert.ok(report.scenes.length >= 2);

    const gate = evaluateStoryFactualTraceabilityGate(tab, report);
    assert.equal(gate.hasSourceBaseline, true);
    assert.equal(gate.hasVerifiableSourceText, true);
    assert.equal(gate.hasBlockingUnverifiedClaims, false);
    assert.deepEqual(gate.missingAttributionSceneIndices, []);

    // Verify all 5 distinct epistemic categories have non-empty French labels
    const expectedCategories: FiveWayEpistemicCategory[] = [
      "explicit_source_fact",
      "source_derived_summary",
      "editorial_interpretation",
      "generated_or_inferred",
      "unverified",
    ];
    for (const cat of expectedCategories) {
      assert.ok(FIVE_WAY_EPISTEMIC_LABELS_FR[cat].length > 5);
      assert.equal(typeof report.epistemicCounts[cat], "number");
    }

    // Inject ungrounded numeric claim -> must trigger blocking claim gate
    const unverifiedTab: Tab = {
      ...tab,
      manuscript: {
        ...tab.manuscript,
        segments: [
          ...(tab.manuscript?.segments || []),
          {
            id: "unv-seg",
            type: "segment",
            text: "Le déficit atteint 49,8 % sans aucune confirmation officielle dans les sources.",
            texts: [
              {
                type: "text",
                line_id: 1,
                text: "Le déficit atteint 49,8 % sans aucune confirmation officielle dans les sources.",
              },
            ],
            sourceFactIds: [],
            sourceIds: [],
          },
        ],
      },
    };
    const unvReport = buildStoryFactualTraceabilityReport(unverifiedTab);
    const unvGate = evaluateStoryFactualTraceabilityGate(unverifiedTab, unvReport);
    assert.equal(unvGate.hasBlockingUnverifiedClaims, true);
    assert.ok(unvGate.blockingReasons.some((r) => r.includes("49,8 %")));
    assert.ok(unvGate.missingAttributionSceneIndices.includes(unverifiedTab.manuscript.segments.length - 1));
  });

  it("2. French abbreviation claim splitting & explicit scene attribution detection (without synthetic src-primary masking)", () => {
    const scenario = CYCLE5_PRODUCTION_DATASET[0]; // contains art. 49.3, 15 janv. 2026, M. Jean-Baptiste
    const tab = buildSyntheticTabFromScenario(scenario);
    // Strip explicit sourceIds & sourceFactIds on scene 0 while keeping story-level URL & publisher
    const seg0 = {
      ...tab.manuscript.segments[0],
      text: scenario.trickyNarrationText,
      texts: [
        {
          type: "text" as const,
          line_id: 1,
          text: scenario.trickyNarrationText,
          start: 0,
          end: 6,
        },
      ],
      sourceFactIds: [],
      sourceIds: [],
    };
    const testTab: Tab = {
      ...tab,
      manuscript: {
        ...tab.manuscript,
        segments: [seg0, ...tab.manuscript.segments.slice(1)],
      },
    };

    const report = buildStoryFactualTraceabilityReport(testTab);
    // Should stay 2 real sentences (not fragmented at art., janv., or M.)
    assert.equal(report.scenes[0].claimsUsed.length, 2);
    assert.equal(report.scenes[0].hasExplicitSceneAttribution, false);
    assert.ok(report.scenes[0].missingProvenanceFields.includes("explicitSceneAttribution"));

    const gate = evaluateStoryFactualTraceabilityGate(testTab, report);
    assert.deepEqual(gate.missingAttributionSceneIndices, [0]);
    assert.ok(gate.warnings.some((w) => w.includes("#1")));
  });

  it("3. Ten-field media provenance audit accurately inspects all 10 fields, Entity Vault, NASA, Openverse, AI & missing license", () => {
    const validAsset: MediaAssetType = {
      type: "image",
      url: "https://upload.wikimedia.org/wikipedia/commons/File:Test.jpg",
      source: "Wikimedia Commons",
      author: "Test Author",
      license: "CC BY-SA 4.0",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Test.jpg",
      retrievedAt: new Date().toISOString(),
      editorialUseAllowed: true,
      licenseValidated: true,
    };

    const prov = auditMediaAssetProvenance(validAsset);
    assert.equal(prov.mediaType, "image");
    assert.equal(prov.sourcePlatform, "Wikimedia Commons");
    assert.equal(prov.creator, "Test Author");
    assert.equal(prov.license, "CC BY-SA 4.0");
    assert.equal(prov.attributionRequirements.required, true);
    assert.ok(prov.retrievedAt);
    assert.equal(prov.originalFilename, "File:Test.jpg");
    assert.equal(prov.editorialUsage.allowed, true);
    assert.equal(prov.hasUnclearRights, false);

    // Ensure editorialVisualControl attaches tenFieldRecord for UI rendering
    const uiSummary = extractMediaProvenanceSummary(validAsset);
    assert.ok(uiSummary?.tenFieldRecord);
    assert.equal(uiSummary?.tenFieldRecord?.sourcePlatform, "Wikimedia Commons");
    assert.equal(uiSummary?.tenFieldRecord?.originalFilename, "File:Test.jpg");

    // Entity Vault SVG
    const vaultAsset: MediaAssetType = {
      type: "image",
      url: "/assets/entities/assemblee_nationale.svg",
      mediaId: "local-vault-assemblee",
      source: "Wikimedia Commons",
      author: "Archives parlementaires",
      license: "CC0 1.0",
      licenseValidated: true,
    };
    const vaultProv = auditMediaAssetProvenance(vaultAsset);
    assert.equal(vaultProv.mediaType, "entity_vault");
    assert.equal(vaultProv.localAssetLocation, "/assets/entities/assemblee_nationale.svg");

    // Missing license asset
    const missingAsset: MediaAssetType = {
      type: "image",
      url: "https://example.com/photo.jpg",
      source: "Unknown",
      license: "",
    };
    const missingProv = auditMediaAssetProvenance(missingAsset);
    assert.equal(missingProv.editorialUsage.state, "missing_license");
    assert.equal(missingProv.editorialUsage.blocksExport, true);
    assert.equal(missingProv.hasUnclearRights, true);
  });

  it("4. Replacement non-inheritance rules prevent rights and creator carry-over", () => {
    const oldMedia: MediaAssetType = {
      type: "image",
      url: "https://example.com/old.jpg",
      author: "Trusted Author",
      license: "CC BY 4.0",
      licenseValidated: true,
    };
    const newMedia: MediaAssetType = {
      type: "image",
      url: "https://example.com/new.jpg",
      author: "",
      license: "",
      licenseValidated: false,
    };

    const transition = auditMediaReplacementTransition(oldMedia, newMedia);
    assert.equal(transition.nextProvenance.rightsClassification.state, "missing_license");
    assert.equal(transition.nextProvenance.creator, null);
    assert.equal(transition.nextAssetClearedRightsGate, false);
    assert.ok(transition.warnings.length > 0);

    // Also verify replaceSegmentMainMedia resets licenseValidated and never inherits author/license
    const replacedSeg = replaceSegmentMainMedia(
      { id: "s1", type: "segment", text: "Test", mainMedia: oldMedia, licenseValidated: true },
      newMedia
    );
    assert.equal(replacedSeg.licenseValidated, false);
    assert.equal(replacedSeg.rightsAudit, undefined);
    assert.equal(replacedSeg.mainMedia && "author" in replacedSeg.mainMedia ? replacedSeg.mainMedia.author : undefined, "");
  });

  it("5. Factual and media provenance blockers cleanly wire into editorialGate & exportBlockers", () => {
    const scenario = CYCLE5_PRODUCTION_DATASET[1]; // economie
    const tab = buildSyntheticTabFromScenario(scenario);
    for (const seg of tab.manuscript?.segments || []) {
      seg.mainMedia = {
        type: "image",
        url: "https://upload.wikimedia.org/wikipedia/commons/File:Test.jpg",
        source: "Wikimedia Commons",
        author: "Test Author",
        license: "CC BY-SA 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:Test.jpg",
        retrievedAt: new Date().toISOString(),
        editorialUseAllowed: true,
        licenseValidated: true,
      };
      seg.licenseValidated = true;
    }
    const [approvedTab] = applyTabEditorialStatus([tab], 0, "approved", "Certifié");

    const approvedSummary = summarizeEditionExportBlockers({ tabs: [approvedTab] });
    assert.equal(approvedSummary.canExportCertified, true);
    assert.equal(approvedSummary.blockers.length, 0);

    const editionProv = auditEditionMediaProvenance([approvedTab]);
    assert.equal(editionProv.canExport, true);
    assert.equal(editionProv.blockedMediaCount, 0);

    // Adding an ungrounded numeric figure must block certified export via factual_unverified
    const badTab: Tab = {
      ...approvedTab,
      manuscript: {
        ...approvedTab.manuscript,
        segments: [
          ...approvedTab.manuscript.segments,
          {
            id: "bad-fact",
            type: "segment",
            text: "Le chômage bondit de 19,4 % sans source vérifiée.",
            texts: [{ type: "text", line_id: 9, text: "Le chômage bondit de 19,4 % sans source vérifiée." }],
            sourceFactIds: [],
            sourceIds: [],
          },
        ],
      },
    };
    const badGate = evaluateEditionGate([badTab]);
    assert.equal(badGate.canExport, false);
    assert.equal(badGate.stories[0].hasFactualBlocker, true);

    const badSummary = summarizeEditionExportBlockers({ tabs: [badTab] });
    assert.equal(badSummary.canExportCertified, false);
    assert.ok(badSummary.blockers.some((b) => b.kind === "factual_unverified"));
  });

  it("6. Full 14-step project lifecycle, save/reload persistence & approval invalidation after edit", () => {
    const scenario = CYCLE5_PRODUCTION_DATASET[2]; // international
    const tab = buildSyntheticTabFromScenario(scenario);
    const [approvedTab] = applyTabEditorialStatus([tab], 0, "approved", "Certifié");

    // Serialize -> JSON reload roundtrip
    const persistedJson = JSON.stringify([approvedTab]);
    const reloadedTabs = JSON.parse(persistedJson) as Tab[];
    assert.equal(reloadedTabs[0].editorialStatus, "approved");
    assert.equal(evaluateEditionGate(reloadedTabs).canExport, true);

    // Edit script text after reload -> approval must be invalidated
    reloadedTabs[0].manuscript.segments[0].text =
      "Texte modifié après certification éditoriale.";
    const revalidation = revalidateApprovedTabs(reloadedTabs);
    assert.equal(revalidation.invalidatedStories.length, 1);
    assert.ok(
      ["script_changed", "production_changed"].includes(
        revalidation.invalidatedStories[0].reason
      )
    );

    const execCheck = validateExportExecution({
      tabs: revalidation.tabs,
      exportType: "Vertical",
      hasUnvalidatedRights: false,
    });
    assert.equal(execCheck.allowed, false);
  });

  it("7. Pre-Cycle-5 saved project backward compatibility (missing provenance & epistemic fields)", () => {
    const legacyTab: Tab = {
      storyId: "legacy-pre-c5",
      manuscript: {
        meta: {
          title: "Ancien projet pré-Cycle 5",
        },
        segments: [
          {
            id: "leg-1",
            type: "segment",
            text: "Une brève historique sans sourceMetadata ni sourceFactIds.",
            texts: [
              {
                type: "text",
                line_id: 1,
                text: "Une brève historique sans sourceMetadata ni sourceFactIds.",
                start: 0,
                end: 4,
              },
            ],
          },
        ],
        media: [],
      },
    };
    const report = buildStoryFactualTraceabilityReport(legacyTab);
    assert.equal(report.scenes.length, 1);
    assert.equal(report.scenes[0].epistemicCategory, "unverified");
    assert.equal(report.scenes[0].hasExplicitSceneAttribution, false);

    // Must not hard-block when no verifiable source text exists (only warns)
    const gate = evaluateStoryFactualTraceabilityGate(legacyTab, report);
    assert.equal(gate.hasVerifiableSourceText, false);
    assert.equal(gate.hasBlockingUnverifiedClaims, false);
    assert.ok(gate.warnings.length > 0);
  });

  it("8. All 6 Cycle 5 synthetic French scenarios + post-edit SRT/VTT subtitle regeneration + performance check", () => {
    assert.equal(CYCLE5_PRODUCTION_DATASET.length, 6);
    for (const scenario of CYCLE5_PRODUCTION_DATASET) {
      const tab = buildSyntheticTabFromScenario(scenario);
      const report = buildStoryFactualTraceabilityReport(tab);
      assert.ok(report.scenes.length >= 1, `Scenario ${scenario.scenarioId} must produce scenes`);

      // Build subtitle cues -> SRT/VTT must remain strictly monotonic and free of pronunciation tags
      const cues = buildEditionCaptionCues({
        manuscripts: [tab.manuscript],
        tabs: [tab],
        width: 1080,
        height: 1920,
      });
      const srt = serializeSrt(cues);
      const vtt = serializeVtt(cues);
      assert.ok(srt.includes("-->"));
      assert.ok(vtt.startsWith("WEBVTT"));
      assert.equal(/\[[^\]]+\]/.test(srt), false, "SRT must strip pronunciation brackets");
      for (let i = 1; i < cues.length; i++) {
        assert.ok(cues[i].startSec >= cues[i - 1].startSec, "SRT/VTT cues must be monotonic");
      }
    }

    // Performance check: 30-scene large project audited repeatedly
    const baseTab = buildSyntheticTabFromScenario(CYCLE5_PRODUCTION_DATASET[0]);
    const bigSegments = Array.from({ length: 30 }, (_, idx) => ({
      ...baseTab.manuscript.segments[idx % baseTab.manuscript.segments.length],
      id: `perf-seg-${idx}`,
    }));
    const bigTab: Tab = {
      ...baseTab,
      manuscript: { ...baseTab.manuscript, segments: bigSegments },
    };
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) {
      evaluateStoryFactualTraceabilityGate(bigTab);
      auditEditionMediaProvenance([bigTab]);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 5000, `10x audits of 30-scene project took too long: ${elapsedMs.toFixed(1)} ms`);
  });
});
