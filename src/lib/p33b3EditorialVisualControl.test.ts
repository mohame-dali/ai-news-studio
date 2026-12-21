import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { buildDefaultConfig } from "@/lib/constants";
import { applyTabEditorialStatus } from "@/lib/storage";
import {
  classifyMediaLicenseRights,
  evaluateSegmentMediaRights,
} from "@/lib/renderedMedia";
import { evaluateMediaCandidateEvidence } from "@/lib/mediaIntelligence";
import {
  computeTabApprovalFingerprint,
  isTabApprovalValid,
} from "@/lib/scriptFingerprint";
import {
  acceptSegmentVisualRecommendation,
  applyValidatedReplacementMediaToSegment,
  buildVisualEditorialExplanation,
  collectSiblingUsedMediaKeys,
  computeEditionVisualSummary,
  evaluateCandidateForSegmentReplacement,
  extractMediaProvenanceSummary,
  getEffectiveSegmentVisualRequirement,
  planVisualControlActionConfirmation,
  rejectSegmentVisualRecommendation,
  restoreSystemVisualRecommendation,
  retainCurrentSegmentMedia,
  retainManualSegmentScene,
} from "@/lib/editorialVisualControl";
import type {
  EditorialEpistemicStatus,
  SegmentType,
  SegmentVisualRequirement,
  Tab,
} from "@/types";

function makeRequirement(
  overrides: Partial<SegmentVisualRequirement> = {}
): SegmentVisualRequirement {
  return {
    segmentId: "seg-1",
    visualIntent: "documentary_proof",
    preferredMedium: "documentary_media",
    suggestedSceneType: undefined,
    searchQueries: ["Assemblée nationale Paris 2026"],
    requiredEntities: ["Assemblée nationale"],
    relevantLocation: "Paris",
    relevantPeriodOrDate: "2026",
    epistemicStatus: "confirmed_fact",
    editorialRationale: "Illustration documentaire liée au vote parlementaire à Paris.",
    confidenceOrLimitations: "Fait vérifié dans le dossier.",
    advisoryOnly: true,
    ...overrides,
  };
}

function makeSegment(overrides: Partial<SegmentType> = {}): SegmentType {
  const text =
    overrides.text ||
    "L'Assemblée nationale a débattu du texte ce mardi à Paris.";
  return {
    id: overrides.id ?? "seg-1",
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
        displayText: text,
        who: "default",
        start: 0,
        end: 5,
      },
    ],
    start: 0,
    end: 5,
    ...overrides,
  };
}

function makeTab(segments: SegmentType[], overrides: Partial<Tab> = {}): Tab {
  return {
    id: "tab-p33b3",
    name: "Test P3.3-B3",
    projectId: "proj-p33b3",
    storyId: "story-p33b3",
    manuscript: {
      meta: {
        title: "Vote à l'Assemblée nationale à Paris en 2026",
        pubdate: "2026-05-01T10:00:00Z",
        byline: "Rédaction",
      },
      segments,
    },
    ...overrides,
  };
}

describe("P3.3-B3 — Editorial Visual Control Center", () => {
  it("1. Separates commercial (NC) vs derivative (ND) license restrictions and never marks CC-BY-ND as non-commercial", () => {
    const ndReview = classifyMediaLicenseRights("CC-BY-ND", {
      editorialUseAllowed: true,
    });
    assert.equal(ndReview.commercialUseRestricted, false);
    assert.equal(ndReview.noDerivativesRestriction, true);
    assert.equal(ndReview.state, "requires_review");
    assert.match(ndReview.reason, /usage commercial autorisé/i);
    assert.doesNotMatch(ndReview.reason, /non commerciale|usage commercial interdit/i);

    const ndBlocked = classifyMediaLicenseRights("CC-BY-ND", {
      editorialUseAllowed: false,
    });
    assert.equal(ndBlocked.commercialUseRestricted, false);
    assert.equal(ndBlocked.noDerivativesRestriction, true);
    assert.equal(ndBlocked.state, "rejected");
    assert.match(ndBlocked.reason, /ND/);
    assert.doesNotMatch(ndBlocked.reason, /non commerciale \(NC\)/i);

    const ncBlocked = classifyMediaLicenseRights("CC-BY-NC", {
      editorialUseAllowed: false,
    });
    assert.equal(ncBlocked.commercialUseRestricted, true);
    assert.equal(ncBlocked.noDerivativesRestriction, false);
    assert.equal(ncBlocked.state, "rejected");

    const openPermitted = classifyMediaLicenseRights("CC BY-SA 4.0", {
      editorialUseAllowed: true,
      licenseValidated: true,
    });
    assert.equal(openPermitted.commercialUseRestricted, false);
    assert.equal(openPermitted.noDerivativesRestriction, false);
    assert.equal(openPermitted.state, "verified_permitted");

    const missing = classifyMediaLicenseRights("", {});
    assert.equal(missing.state, "missing_license");

    // Verify mediaIntelligence evaluation preserves NC vs ND distinction in warnings
    const ndCandidateEval = evaluateMediaCandidateEvidence(
      {
        provider: "europeana",
        url: "https://europeana.example.eu/palais-bourbon-nd.jpg",
        title: "Assemblée nationale Paris 2026",
        license: "CC-BY-ND",
        editorialUseAllowed: true,
        width: 1200,
        height: 1600,
      },
      { visualRequirement: makeRequirement() }
    );
    assert.ok(
      ndCandidateEval.warnings.some((w) => /usage commercial autorisé/i.test(w))
    );
  });

  it("2. Blocks thematic_stock illustrative candidates from replacing documentary proof segments", () => {
    const req = makeRequirement({
      visualIntent: "documentary_proof",
      preferredMedium: "documentary_media",
    });

    const thematicReview = evaluateCandidateForSegmentReplacement(
      {
        provider: "pixabay",
        url: "https://cdn.pixabay.com/photo/generic-parliament-1234.jpg",
        title: "Illustration générique bâtiment Assemblée nationale Paris",
        license: "Pixabay Content License",
        editorialUseAllowed: true,
        width: 1080,
        height: 1920,
      },
      {
        visualRequirement: req,
        segmentText: "Séance à l'Assemblée nationale à Paris en 2026.",
      }
    );

    assert.equal(thematicReview.evaluation.mediaCategory, "thematic_stock");
    assert.equal(thematicReview.evaluation.isThematicIllustrationOnly, true);
    assert.equal(thematicReview.evaluation.requiresDocumentaryProof, true);
    assert.equal(thematicReview.isThematicBlockedForDocumentaryProof, true);
    assert.equal(thematicReview.isSelectableAsReplacement, false);
    assert.match(thematicReview.blockReason || "", /non autorisée comme remplacement documentaire/i);

    const documentaryReview = evaluateCandidateForSegmentReplacement(
      {
        provider: "wikimedia",
        url: "https://upload.wikimedia.org/wikipedia/commons/an-paris-2026.jpg",
        title: "Assemblée nationale Paris séance 2026",
        author: "Jean Photographe",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        sourceUrl: "https://commons.wikimedia.org/wiki/File:An-paris-2026.jpg",
        editorialUseAllowed: true,
        width: 1080,
        height: 1920,
      },
      {
        visualRequirement: req,
        segmentText: "Séance à l'Assemblée nationale à Paris en 2026.",
      }
    );

    assert.equal(documentaryReview.evaluation.mediaCategory, "documentary_archival");
    assert.equal(documentaryReview.isThematicBlockedForDocumentaryProof, false);
    assert.equal(documentaryReview.isSelectableAsReplacement, true);
  });

  it("3. Separates evidence-based rationale from heuristic recommendations and preserves missing provenance fields without fabrication", () => {
    const req = makeRequirement({
      visualIntent: "quantitative_chart",
      preferredMedium: "vector_scene",
      suggestedSceneType: "d3-chart",
      recommendedScene: {
        type: "d3-chart",
        provenance: "PUBLIC_DATA",
        chartKind: "bar",
        title: "Budget 2026",
        data: [
          { label: "2025", value: 10 },
          { label: "2026", value: 14 },
        ],
      },
    });
    const seg = makeSegment({
      visualRequirement: req,
      mainMedia: {
        type: "image",
        url: "https://images.openverse.org/sample.jpg",
        source: "Openverse",
        provider: "openverse",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        licenseValidated: true,
        editorialUseAllowed: true,
        imageAsset: { id: "ov-sample", size: { width: 1000, height: 1500 } },
      },
    });

    const explanation = buildVisualEditorialExplanation(req, seg);
    assert.ok(explanation.evidenceBasedReasons.length >= 2);
    assert.ok(
      explanation.evidenceBasedReasons.some((r) => /graphique D3/i.test(r))
    );
    assert.ok(
      explanation.heuristicReasons.some((r) => /Note du planificateur visuel/i.test(r))
    );

    const provenance = extractMediaProvenanceSummary(seg.mainMedia, seg);
    assert.ok(provenance);
    assert.equal(provenance.publishedAt, undefined);
    assert.equal(provenance.capturedAt, undefined);
    assert.equal(provenance.retrievedAt, undefined);
    assert.equal(provenance.locationHint, undefined);
    assert.equal(provenance.author, undefined);
    assert.ok(provenance.missingFields.includes("Auteur"));
    assert.ok(provenance.missingFields.includes("Localisation"));
    assert.ok(provenance.missingFields.includes("Date d'origine / de prise de vue"));
  });

  it("4. Protects approved editorial tabs and manual overrides behind explicit confirmation", () => {
    const config = buildDefaultConfig();
    const recommendedScene = {
      type: "quote" as const,
      provenance: "VERIFIED_PRESS" as const,
      quote: "Les mesures entrent en vigueur dès juillet.",
      speaker: "La Rapporteure",
    };
    const manualScene = {
      type: "big-number" as const,
      provenance: "ORIGINAL_GRAPHIC" as const,
      formattedValue: "42 %",
      unit: "votants",
    };

    const seg = makeSegment({
      scene: manualScene,
      visualRequirement: makeRequirement({
        visualIntent: "verified_quote",
        preferredMedium: "quote_card",
        suggestedSceneType: "quote",
        recommendedScene,
      }),
      mainMedia: {
        type: "image",
        url: "https://upload.wikimedia.org/wikipedia/commons/an-paris.jpg",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "Jean Photographe",
        license: "CC BY 4.0",
        licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        licenseValidated: true,
        editorialUseAllowed: true,
        imageAsset: { id: "wm-1", size: { width: 1080, height: 1920 } },
      },
      licenseValidated: true,
    });

    const baseTab = makeTab([seg]);
    const [approvedTab] = applyTabEditorialStatus(
      [baseTab],
      0,
      "approved",
      "Validation complète",
      ["L'Assemblée nationale a débattu du texte ce mardi à Paris."],
      { productionContext: config }
    );
    assert.equal(approvedTab.editorialStatus, "approved");

    // 4a. Accepting recommendation that would overwrite manual scene on an approved tab MUST ask confirmation first
    const unconfirmedAccept = acceptSegmentVisualRecommendation(seg, approvedTab, {
      confirmed: false,
    });
    assert.equal(unconfirmedAccept.ok, false);
    assert.equal(unconfirmedAccept.requiresConfirmation, true);
    assert.equal(unconfirmedAccept.confirmationPlan?.approvalWillReset, true);
    assert.equal(unconfirmedAccept.confirmationPlan?.willOverwriteManualScene, true);
    assert.deepEqual(unconfirmedAccept.segment.scene, manualScene);

    // 4b. Rejecting advisory recommendation does NOT mutate production scene/media or break approval fingerprint
    const rejectedRes = rejectSegmentVisualRecommendation(
      approvedTab.manuscript.segments[0],
      approvedTab,
      "La citation n'est pas nécessaire ici"
    );
    assert.equal(rejectedRes.ok, true);
    assert.equal(rejectedRes.segment.visualControl?.recommendationStatus, "rejected");
    const tabWithRejectedAdvice: Tab = {
      ...approvedTab,
      manuscript: {
        ...approvedTab.manuscript,
        segments: [rejectedRes.segment],
      },
    };
    assert.equal(isTabApprovalValid(tabWithRejectedAdvice, config).valid, true);

    // 4c. Retain current media & retain manual scene keep manual selections protected
    const retainedMediaRes = retainCurrentSegmentMedia(rejectedRes.segment, approvedTab);
    assert.equal(retainedMediaRes.ok, true);
    assert.equal(retainedMediaRes.segment.visualControl?.manualMediaProtected, true);

    const retainedSceneRes = retainManualSegmentScene(retainedMediaRes.segment, approvedTab);
    assert.equal(retainedSceneRes.ok, true);
    assert.equal(retainedSceneRes.segment.visualControl?.manualSceneProtected, true);
    assert.deepEqual(retainedSceneRes.segment.scene, manualScene);

    // 4d. Restore system recommendation requires confirmation on approved/manual tab and updates fingerprint once confirmed
    const unconfirmedRestore = restoreSystemVisualRecommendation(
      retainedSceneRes.segment,
      approvedTab,
      { confirmed: false }
    );
    assert.equal(unconfirmedRestore.ok, false);
    assert.equal(unconfirmedRestore.requiresConfirmation, true);

    const confirmedRestore = restoreSystemVisualRecommendation(
      retainedSceneRes.segment,
      approvedTab,
      { confirmed: true }
    );
    assert.equal(confirmedRestore.ok, true);
    assert.deepEqual(confirmedRestore.segment.scene, recommendedScene);
    assert.equal(confirmedRestore.segment.visualControl?.recommendationStatus, "restored");

    const mutatedTab: Tab = {
      ...approvedTab,
      manuscript: {
        ...approvedTab.manuscript,
        segments: [confirmedRestore.segment],
      },
    };
    assert.notEqual(
      computeTabApprovalFingerprint(mutatedTab, config),
      approvedTab.approvalFingerprint
    );
    assert.equal(isTabApprovalValid(mutatedTab, config).valid, false);
  });

  it("5. Replacement media control never bypasses rights certification or AI pending_review gates", () => {
    const seg = makeSegment();
    const tab = makeTab([seg]);

    // 5a. AI replacement stays pending_review even if applied through control helper
    const aiReplacement = applyValidatedReplacementMediaToSegment(
      seg,
      tab,
      {
        type: "image",
        url: "/api/media/cached/ai-1.png",
        provider: "generated",
        provenance: "AI_RECONSTRUCTION",
        generatedByAi: true,
        license: "Reconstitution visuelle (IA)",
        licenseValidated: true,
        editorialUseAllowed: true,
        imageAsset: { id: "ai-1", size: { width: 1080, height: 1920 } },
      },
      { confirmed: true }
    );
    assert.equal(aiReplacement.ok, true);
    assert.equal(
      "visualStatus" in (aiReplacement.segment.mainMedia || {}) &&
        aiReplacement.segment.mainMedia?.visualStatus,
      "pending_review"
    );
    const aiRights = evaluateSegmentMediaRights(aiReplacement.segment);
    assert.equal(aiRights.isBlocked, true);

    // 5b. Unverified license replacement cannot bypass license certification
    const unknownReplacement = applyValidatedReplacementMediaToSegment(
      seg,
      tab,
      {
        type: "image",
        url: "https://example.com/unknown-photo.jpg",
        source: "Source inconnue",
        license: "Licence inconnue",
        licenseValidated: true,
        imageAsset: { id: "ext-unk", size: { width: 1200, height: 800 } },
      },
      { confirmed: true }
    );
    assert.equal(unknownReplacement.ok, true);
    assert.equal(unknownReplacement.segment.licenseValidated, false);
    assert.equal(evaluateSegmentMediaRights(unknownReplacement.segment).isBlocked, true);
  });

  it("6. Collects sibling used media keys excluding the active segment for deduplication checks", () => {
    const seg0 = makeSegment({
      id: "seg-0",
      mainMedia: {
        type: "image",
        url: "https://upload.wikimedia.org/wikipedia/commons/shared.jpg",
        provider: "wikimedia",
        mediaId: "wm-shared",
        imageAsset: { id: "wm-shared", size: { width: 1200, height: 800 } },
      },
    });
    const seg1 = makeSegment({ id: "seg-1" });
    const keys = collectSiblingUsedMediaKeys([seg0, seg1], 1);
    assert.ok(keys.usedExactKeys.size > 0);
    const plan = planVisualControlActionConfirmation({
      tab: makeTab([seg0, seg1]),
      segment: seg1,
      action: "accept_recommendation",
    });
    assert.equal(plan.approvalWillReset, false);
  });

  it("7. Preserves all 6 epistemic statuses, Example C epistemic caution, and DAILY_NEWS vs EXPLAINER differentiation", () => {
    const statuses: EditorialEpistemicStatus[] = [
      "confirmed_fact",
      "official_explanation",
      "expert_interpretation",
      "correlation",
      "hypothesis",
      "disputed_or_unknown",
    ];
    statuses.forEach((status) => {
      const req = makeRequirement({
        epistemicStatus: status,
        visualIntent:
          status === "disputed_or_unknown" ? "epistemic_caution" : "documentary_proof",
      });
      assert.equal(req.epistemicStatus, status);
      if (status === "disputed_or_unknown") {
        assert.equal(req.visualIntent, "epistemic_caution");
      }
    });

    // Example C: disputed causal explanation -> epistemic caution rather than assertive causal diagram
    const disputedSeg = makeSegment({
      narrativeRole: "VIGILANCE",
      text: "L'origine exacte de la panne reste contestée et plusieurs hypothèses restent non confirmées.",
    });
    const disputedTab = makeTab([disputedSeg], {
      appliedStoryFormat: "EXPLAINER",
      sourceMetadata: {
        editorialIntelligence: {
          reasoning: {
            centralStory: {
              mainEvent: "Panne électrique majeure",
              mostImportantFact: "Le réseau est en cours de rétablissement.",
              whoIsInvolved: [],
              actorsAndInstitutions: [],
              whatChangesInPractice: "Des perturbations persistent.",
              isDevelopingOrBreaking: true,
              factIds: [],
            },
            causalAnalysis: {
              links: [
                {
                  cause: "Surcharge technique",
                  effect: "Coupure",
                  mechanism: "Hypothèse technique",
                  status: "disputed_or_unknown",
                  factIds: [],
                },
              ],
              unknownOrDisputedCauses: ["Cause racine non confirmée par l'opérateur."],
            },
            consequencesAndImpact: {
              affectedGroups: [],
              operationalImpactSummary: "",
            },
            uncertaintyAndNextSteps: {
              unconfirmedPoints: ["L'origine exacte reste inconnue."],
              contradictions: ["Deux scénarios s'opposent."],
              nextStepsSummary: "Enquête technique en cours.",
            },
            overlookedDimension: {
              grounded: false,
              angleType: "none",
              explanation: "",
              factIds: [],
            },
            narrativePlan: {
              recommendedAngle: "Prudence factuelle",
              explanatoryPotential: 55,
              preferredNarrativeOrder: ["HOOK", "WHAT_HAPPENED", "VIGILANCE"],
              toneGuidance: "Neutre",
            },
            evidenceGaps: ["Cause non confirmée"],
          },
          valueAssessment: {
            overallScore: 70,
            informationValue: 75,
            contextualValue: 65,
            explanatoryValue: 60,
            practicalValue: 65,
            analyticalValue: 60,
            clarity: 80,
            evidenceQuality: 70,
            warnings: [],
            findings: {
              unsupportedInformation: [],
              genericFillers: [],
              missingConcreteDetails: [],
            },
          },
          generatorMode: "deterministic",
          generatedAt: "2026-05-01T10:00:00Z",
        },
      },
    });
    const disputedReq = getEffectiveSegmentVisualRequirement(disputedSeg, disputedTab, 0);
    assert.equal(disputedReq.epistemicStatus, "disputed_or_unknown");
    assert.equal(disputedReq.visualIntent, "epistemic_caution");

    // Non-geographic WHY_HOW segment differentiates DAILY_NEWS vs EXPLAINER
    const seg = makeSegment({
      narrativeRole: "WHY_HOW",
      text: "Cette réforme modifie durablement le calcul des aides publiques.",
    });
    const baseManuscript = {
      meta: {
        title: "Réforme du calcul des aides publiques",
        pubdate: "2026-05-01T10:00:00Z",
        byline: "Rédaction",
      },
      segments: [seg],
    };
    const dailyTab = makeTab([seg], {
      appliedStoryFormat: "DAILY_NEWS",
      manuscript: baseManuscript,
    });
    const explainerTab = makeTab([seg], {
      appliedStoryFormat: "EXPLAINER",
      manuscript: baseManuscript,
    });

    const dailyReq = getEffectiveSegmentVisualRequirement(seg, dailyTab, 0);
    const explainerReq = getEffectiveSegmentVisualRequirement(seg, explainerTab, 0);
    assert.equal(dailyReq.visualIntent, "documentary_proof");
    assert.equal(explainerReq.visualIntent, "conceptual_illustration");
    assert.notEqual(dailyReq.editorialRationale, explainerReq.editorialRationale);
  });

  it("8. Flags geographic mismatch, temporal mismatch, low resolution, and rejected license in replacement evaluation", () => {
    const req = makeRequirement({
      relevantLocation: "Marseille",
      relevantPeriodOrDate: "2026",
      requiredEntities: ["Port de Marseille"],
    });

    const geoTemporalBad = evaluateCandidateForSegmentReplacement(
      {
        provider: "wikimedia",
        url: "https://upload.wikimedia.org/wikipedia/commons/tokyo-2012.jpg",
        title: "Tokyo street festival 2012",
        locationHint: "Tokyo",
        capturedAt: "2012-05-01",
        license: "CC BY 4.0",
        editorialUseAllowed: true,
        width: 320,
        height: 240,
      },
      {
        visualRequirement: req,
        segmentText: "Activité au Port de Marseille en 2026.",
      }
    );
    assert.ok(geoTemporalBad.evaluation.warnings.length > 0);
    assert.ok(geoTemporalBad.evaluation.scores.resolutionUsability < 50);

    const rejectedLic = evaluateCandidateForSegmentReplacement(
      {
        provider: "europeana",
        url: "https://europeana.example.eu/restricted.jpg",
        title: "Port de Marseille",
        license: "In Copyright",
        editorialUseAllowed: false,
        width: 1080,
        height: 1920,
      },
      { visualRequirement: req }
    );
    assert.equal(rejectedLic.isSelectableAsReplacement, false);
    assert.equal(rejectedLic.rightsClassification.state, "rejected");
  });

  it("9. Computes edition visual summary with continuity, legacy fallback, and JSON round-trip compatibility", () => {
    const legacySeg = makeSegment({ id: "legacy-1", mainMedia: undefined });
    const docSeg = makeSegment({
      id: "doc-2",
      mainMedia: {
        type: "image",
        url: "https://upload.wikimedia.org/wikipedia/commons/paris.jpg",
        provider: "wikimedia",
        source: "Wikimedia Commons",
        author: "A. Reporter",
        license: "CC BY 4.0",
        licenseValidated: true,
        editorialUseAllowed: true,
        mediaCategory: "documentary_archival",
        imageAsset: { id: "doc-2", size: { width: 1080, height: 1920 } },
      },
      licenseValidated: true,
    });
    const tabWithPlan = makeTab([legacySeg, docSeg], {
      manuscript: {
        meta: {
          title: "Édition test",
          pubdate: "2026-05-01T10:00:00Z",
          byline: "Rédaction",
          visualPlan: {
            resolvedFormat: "DAILY_NEWS",
            isBreakingLimitedUpdate: false,
            requirements: [],
            templateSequence: ["kinetic-type", "actu-direct"],
            diversitySummary: {
              uniqueVisualTypes: 2,
              consecutiveRepeatWarnings: [],
              conflictsCount: 0,
            },
            editionMediaWarnings: [
              {
                segmentId: "doc-2",
                kind: "intentional_continuity",
                message: "Continuité visuelle conservée sur la séquence.",
              },
            ],
            generatedAt: "2026-05-01T10:00:00Z",
          },
        },
        segments: [legacySeg, docSeg],
      },
    });

    const summary = computeEditionVisualSummary(tabWithPlan);
    assert.ok(summary);
    assert.equal(summary.uniqueVisualTypes, 2);
    assert.equal(summary.intentionalContinuityCount, 1);
    assert.equal(summary.documentaryMediaCount, 1);
    assert.equal(summary.actionableWarnings[0]?.segmentIndex, 1);

    // Legacy tab without visualPlan/visualRequirement still works and survives JSON round-trip
    const legacyTab = makeTab([legacySeg]);
    const legacySummary = computeEditionVisualSummary(legacyTab);
    assert.ok(legacySummary);
    assert.equal(legacySummary.hasVisualPlan, false);

    const serialized = JSON.stringify(tabWithPlan);
    const restored = JSON.parse(serialized) as Tab;
    assert.equal(
      restored.manuscript.meta.visualPlan?.editionMediaWarnings?.[0]?.kind,
      "intentional_continuity"
    );
  });
});
