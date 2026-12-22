import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Tab } from "../types/index.ts";
import {
  CYCLE5_PRODUCTION_DATASET,
  buildSyntheticTabFromScenario,
} from "./cycle5EditorialDataset.fixture.ts";
import { applyTabEditorialStatus, revalidateApprovedTabs } from "./storage.ts";
import { summarizeEditionExportBlockers } from "./exportBlockers.ts";
import { validateExportExecution } from "./editorialGate.ts";
import {
  issueExportAuthorization,
  resetSecurityStateForTesting,
} from "../../server/security.ts";

function buildFiveSubjects(approvedIndices: number[] = []): Tab[] {
  const baseScenarios = Array.from({ length: 5 }, (_, idx) => {
    return CYCLE5_PRODUCTION_DATASET[idx % CYCLE5_PRODUCTION_DATASET.length];
  });

  let tabs = baseScenarios.map((scenario, idx) => {
    const tab = buildSyntheticTabFromScenario(scenario);
    const sid = `cycle8-story-${idx + 1}`;
    const title = `Sujet Cycle 8 #${idx + 1} — ${scenario.storyInput.title}`;
    const segments = (tab.manuscript?.segments || []).map((seg) => ({
      ...seg,
      mainMedia: {
        type: "image" as const,
        url: `https://upload.wikimedia.org/wikipedia/commons/File:Cycle8_${idx + 1}.jpg`,
        source: "Wikimedia Commons",
        author: "Auteur Vérifié",
        license: "CC BY-SA 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
        sourceUrl: `https://commons.wikimedia.org/wiki/File:Cycle8_${idx + 1}.jpg`,
        retrievedAt: "2026-12-22T09:00:00.000Z",
        editorialUseAllowed: true,
        licenseValidated: true,
      },
      licenseValidated: true,
    }));

    return {
      ...tab,
      storyId: sid,
      editorialStatus: idx % 2 === 0 ? "script_generated" : "under_review",
      approvedAt: undefined,
      approvedFingerprint: undefined,
      manuscript: {
        ...tab.manuscript,
        uniqueId: sid,
        title,
        meta: {
          ...tab.manuscript?.meta,
          title,
        },
        segments,
      },
    } as Tab;
  });

  for (const idx of approvedIndices) {
    tabs = applyTabEditorialStatus(tabs, idx, "approved", "Rédacteur en chef");
  }

  return tabs;
}

describe("Cycle 8 — 5-Subject Editorial Approval Regression & Server Enforcement", () => {
  it("1. 0/5 approvals blocks certified export while keeping JSON backup & draft exports allowed", () => {
    resetSecurityStateForTesting();
    const tabs = buildFiveSubjects([]);
    const summary = summarizeEditionExportBlockers({ tabs });

    assert.equal(summary.canExportCertified, false);
    assert.equal(summary.gate.validCount, 0);
    assert.equal(summary.gate.totalCount, 5);
    assert.equal(summary.blockers.length, 5);

    for (const exportType of ["Vertical", "Horizontal", "Piste audio seule", "Piste audio MP3"]) {
      const check = validateExportExecution({ tabs, exportType });
      assert.equal(check.allowed, false, `${exportType} must be blocked at 0/5 approvals`);
    }

    assert.equal(
      validateExportExecution({ tabs, exportType: "Projet AI News Studio" }).allowed,
      true,
      "JSON project backup must remain allowed at 0/5 approvals"
    );

    for (const draftType of ["draft-vertical", "draft-horizontal", "draft-audio", "draft-audio-mp3"]) {
      assert.equal(
        validateExportExecution({ tabs, exportType: draftType }).allowed,
        false,
        `${draftType} must remain blocked by the certified gate (drafts use dedicated watermarked /api/transcode/draft* routes)`
      );
    }

    const auth = issueExportAuthorization({
      generationId: "cycle8-0-of-5",
      tabs,
    });
    assert.equal(auth.ok, false);
    if (!auth.ok) {
      assert.equal(auth.statusCode, 403);
    }
  });

  it("2. Partial approvals (3/5) still block certified export client-side and server-side", () => {
    resetSecurityStateForTesting();
    const tabs = buildFiveSubjects([0, 1, 2]);
    const summary = summarizeEditionExportBlockers({ tabs });

    assert.equal(summary.canExportCertified, false);
    assert.equal(summary.gate.validCount, 3);
    assert.equal(summary.gate.totalCount, 5);
    assert.equal(summary.blockers.length, 2);

    const auth = issueExportAuthorization({
      generationId: "cycle8-3-of-5",
      tabs,
    });
    assert.equal(auth.ok, false);
    if (!auth.ok) {
      assert.equal(auth.statusCode, 403);
    }
  });

  it("3. 5/5 valid approvals unlock certified export client-side and server-side", () => {
    resetSecurityStateForTesting();
    const tabs = buildFiveSubjects([0, 1, 2, 3, 4]);
    const summary = summarizeEditionExportBlockers({ tabs });

    assert.equal(summary.canExportCertified, true);
    assert.equal(summary.gate.validCount, 5);
    assert.equal(summary.gate.totalCount, 5);
    assert.equal(summary.blockers.length, 0);

    for (const exportType of ["Vertical", "Horizontal", "Piste audio seule", "Piste audio MP3"]) {
      const check = validateExportExecution({ tabs, exportType });
      assert.equal(check.allowed, true, `${exportType} must unlock at 5/5 valid approvals`);
    }

    const auth = issueExportAuthorization({
      generationId: "cycle8-5-of-5",
      tabs,
    });
    assert.equal(auth.ok, true, "Server-side authorization must succeed at 5/5 valid approvals");
  });

  it("4. Editing an approved subject invalidates its approval and re-blocks certified export", () => {
    resetSecurityStateForTesting();
    const tabs = buildFiveSubjects([0, 1, 2, 3, 4]);

    const edited = structuredClone(tabs);
    const seg0 = edited[2].manuscript.segments[0];
    seg0.text = `${seg0.text} Modification éditoriale post-validation.`;
    if (seg0.texts?.[0]) {
      seg0.texts[0].text = seg0.text;
    }

    const revalidated = revalidateApprovedTabs(edited);
    assert.equal(revalidated.invalidatedStories.length, 1);
    assert.equal(revalidated.invalidatedStories[0].index, 2);

    const summary = summarizeEditionExportBlockers({ tabs: revalidated.tabs });
    assert.equal(summary.canExportCertified, false);
    assert.equal(summary.gate.validCount, 4);

    const auth = issueExportAuthorization({
      generationId: "cycle8-edited-after-approval",
      tabs: edited,
    });
    assert.equal(auth.ok, false);
    if (!auth.ok) {
      assert.equal(auth.statusCode, 403);
    }
  });
});
