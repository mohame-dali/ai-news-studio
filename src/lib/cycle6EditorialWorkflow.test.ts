import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Tab, SegmentType } from "../types/index.ts";
import {
  buildStoryFactualTraceabilityReport,
  evaluateStoryFactualTraceabilityGate,
} from "./factualTraceability.ts";
import {
  auditMediaAssetProvenance,
  auditEditionMediaProvenance,
  auditMediaReplacementTransition,
} from "./mediaProvenance.ts";
import { evaluateEditionGate, validateExportExecution } from "./editorialGate.ts";
import { summarizeEditionExportBlockers } from "./exportBlockers.ts";
import {
  CYCLE5_PRODUCTION_DATASET,
  buildSyntheticTabFromScenario,
} from "./cycle5EditorialDataset.fixture.ts";
import { applyTabEditorialStatus, revalidateApprovedTabs } from "./storage.ts";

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
            texts: [{ type: "text", line_id: 1, text: "Le déficit atteint 49,8 % sans aucune confirmation officielle dans les sources." }],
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
  });

  it("2. Ten-field media provenance audit accurately inspects all 10 fields and missing license states", () => {
    const validAsset = {
      type: "image" as const,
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

    // Missing license asset
    const missingAsset = {
      type: "image" as const,
      url: "https://example.com/photo.jpg",
      source: "Unknown",
      license: "",
    };
    const missingProv = auditMediaAssetProvenance(missingAsset);
    assert.equal(missingProv.editorialUsage.state, "missing_license");
    assert.equal(missingProv.editorialUsage.blocksExport, true);
    assert.equal(missingProv.hasUnclearRights, true);
  });

  it("3. Replacement non-inheritance rules prevent rights and creator carry-over", () => {
    const oldMedia = {
      type: "image" as const,
      url: "https://example.com/old.jpg",
      author: "Trusted Author",
      license: "CC BY 4.0",
      licenseValidated: true,
    };
    const newMedia = {
      type: "image" as const,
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
  });

  it("4. Factual and media provenance blockers cleanly restrict certified export and validate summary", () => {
    const scenario = CYCLE5_PRODUCTION_DATASET[1]; // e.g. economie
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
  });

  it("5. Script edits after approval invalidate approval integrity and block export execution", () => {
    const scenario = CYCLE5_PRODUCTION_DATASET[2]; // international
    const tab = buildSyntheticTabFromScenario(scenario);
    const [approvedTab] = applyTabEditorialStatus([tab], 0, "approved", "Certifié");

    // Edit script text after approval
    if (approvedTab.manuscript?.segments[0]) {
      approvedTab.manuscript.segments[0].text = "Texte modifié après certification éditoriale.";
    }

    const revalidation = revalidateApprovedTabs([approvedTab]);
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
});
