import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ImageBrief, SegmentType, Tab } from "../types/index.ts";
import {
  applyPhotorealisticEditorialReconstructionPreset,
  generateImageBriefFromSegment,
  MANDATORY_RECONSTRUCTION_DISCLOSURE,
  PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET,
  resolveReconstructionPresetPair,
} from "./imageBriefGenerator.ts";
import { evaluateImageFit } from "./imageFitScoring.ts";
import {
  evaluateSegmentMediaRights,
  hasRequiredAiDisclosure,
  replaceSegmentMainMedia,
} from "./renderedMedia.ts";

function makeEditorialSegment(id = "seg-recon-1"): SegmentType {
  return {
    id,
    mood: "neutral",
    type: "image",
    style: "bottom",
    cameraMovement: "zoom-in",
    text: "Le réseau électrique européen renforce ses interconnexions solaires en zone côtière.",
    texts: [
      {
        type: "narration",
        line_id: 1,
        text: "Le réseau électrique européen renforce ses interconnexions solaires en zone côtière.",
      },
    ],
    slotType: "POURQUOI",
    slotLabel: "POURQUOI · Infrastructure",
  };
}

function makeEditorialTab(): Tab {
  const segment = makeEditorialSegment();
  return {
    articleUrl: "https://example.org/energie-europe",
    manuscript: {
      meta: {
        title: "Transition énergétique : les interconnexions côtières en Europe",
        pubdate: "2026-03-01",
        byline: "Rédaction",
      },
      segments: [segment],
    },
    sourceMetadata: {
      facts: [
        {
          fact: "Sous-station électrique haute tension reliée à des panneaux photovoltaïques",
        },
        {
          fact: "Câbles sous-marins et pylônes le long d'une côte venteuse",
        },
      ],
    },
    youtubeDossier: {
      videoId: "yt-dossier-1",
      channelTitle: "Chaîne Énergie",
      watchUrl: "https://www.youtube.com/watch?v=yt-dossier-1",
      fullText: "TRANSCRIPTION_BRUTE_NON_VERIFIEE_INJECTEE",
      reviewed: true,
      claims: [
        {
          id: "claim-verified-42",
          claimText: "Parc solaire côtier raccordé au poste de transformation régional",
          resolution: {
            status: "verified",
            materialToCentralClaim: true,
            contradictsVerifiedSource: false,
          },
        },
      ],
      claimsRequiringVerification: [],
      directQuotes: [],
      opinions: [],
    },
  };
}

test("photorealistic_editorial_reconstruction requires explicit visualIntent === 'reconstitution'", () => {
  const baseBrief: ImageBrief = {
    segmentId: "seg-1",
    visualMode: "illustration",
    visualIntent: "illustration",
    stylePreset: "editorial_illustration",
    subject: "Centrale solaire côtière et poste de transformation électrique",
    subjectSummary: "Centrale solaire côtière et poste de transformation électrique",
    context: "Transition énergétique européenne",
    requiredElements: ["panneaux solaires", "pylônes électriques"],
    sourceFactIds: ["fact-0", "claim-verified-42"],
    scenePrompt: "Illustration éditoriale d'une centrale solaire.",
    styleDirectives: ["Composition 9:16"],
    forbiddenElements: ["texte incrusté"],
    normalizedNarration: "Le réseau électrique renforce ses interconnexions solaires.",
    editorialJustification: "Basé sur des faits vérifiés.",
    generatedAt: "2026-03-01T10:00:00.000Z",
  };

  assert.throws(
    () => applyPhotorealisticEditorialReconstructionPreset(baseBrief),
    /visualIntent === "reconstitution"/i
  );

  assert.throws(
    () =>
      applyPhotorealisticEditorialReconstructionPreset(baseBrief, {
        visualIntent: "data_visual",
      }),
    /visualIntent === "reconstitution"/i
  );

  assert.throws(
    () =>
      generateImageBriefFromSegment({
        segment: makeEditorialSegment(),
        tab: makeEditorialTab(),
        visualIntent: "illustration",
        stylePreset: "photorealistic_editorial_reconstruction",
      }),
    /visualIntent === "reconstitution"/i
  );
});

test("photorealistic_editorial_reconstruction preserves subject, context, requiredElements, sourceFactIds and enforces 9:16 upper-two-thirds + 25% bottom safe area", () => {
  const inputBrief: ImageBrief = {
    segmentId: "seg-916",
    visualMode: "reconstitution",
    visualIntent: "reconstitution",
    stylePreset: "editorial_illustration",
    subject: "Poste électrique haute tension relié à un champ solaire côtier",
    subjectSummary: "Poste électrique haute tension relié à un champ solaire côtier",
    context: "Interconnexion énergétique européenne sur le littoral",
    requiredElements: [
      "rangées de panneaux photovoltaïques",
      "transformateur haute tension",
      "horizon maritime brumeux",
    ],
    sourceFactIds: ["fact-0", "fact-1", "claim-verified-42"],
    scenePrompt: "Brouillon initial.",
    styleDirectives: [],
    forbiddenElements: [],
    normalizedNarration:
      "Le réseau électrique européen renforce ses interconnexions solaires en zone côtière.",
    editorialJustification: "Faits vérifiés uniquement.",
    generatedAt: "2026-03-01T10:00:00.000Z",
  };

  const transformed = applyPhotorealisticEditorialReconstructionPreset(inputBrief, {
    visualIntent: "reconstitution",
  });

  assert.equal(transformed.stylePreset, "photorealistic_editorial_reconstruction");
  assert.equal(transformed.visualIntent, "reconstitution");
  assert.equal(transformed.aspectRatio, "9:16");
  assert.equal(transformed.bottomSafeAreaReserved, true);
  assert.equal(transformed.disclosureLabel, MANDATORY_RECONSTRUCTION_DISCLOSURE);

  // Exact field preservation without invented factual claims
  assert.equal(transformed.subject, inputBrief.subject);
  assert.equal(transformed.context, inputBrief.context);
  assert.deepEqual(transformed.requiredElements, inputBrief.requiredElements);
  assert.deepEqual(transformed.sourceFactIds, inputBrief.sourceFactIds);
  assert.equal(transformed.scenePrompt.includes(inputBrief.subject!), true);
  assert.equal(transformed.scenePrompt.includes(inputBrief.context!), true);
  for (const element of inputBrief.requiredElements!) {
    assert.equal(transformed.scenePrompt.includes(element), true);
  }

  // 9:16 composition & bottom safe area + negative constraints
  assert.match(transformed.scenePrompt, /9:16/i);
  assert.match(transformed.scenePrompt, /upper two-thirds/i);
  assert.match(transformed.scenePrompt, /uncluttered,?\s+low-contrast bottom ~?25% safe area/i);
  assert.match(transformed.scenePrompt, /subtitles/i);
  assert.match(transformed.scenePrompt, /lower-third banners/i);
  for (const constraint of PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET.negativeConstraints) {
    assert.equal(transformed.scenePrompt.includes(constraint), true);
  }

  // Also test direct generation from verified segment/tab without raw transcript leakage
  const generated = generateImageBriefFromSegment({
    segment: makeEditorialSegment(),
    tab: makeEditorialTab(),
    requireReadyDossier: true,
    visualIntent: "reconstitution",
    stylePreset: "photorealistic_editorial_reconstruction",
  });
  assert.equal(generated.stylePreset, "photorealistic_editorial_reconstruction");
  assert.ok(generated.sourceFactIds && generated.sourceFactIds.includes("claim-verified-42"));
  assert.equal(generated.scenePrompt.includes("TRANSCRIPTION_BRUTE_NON_VERIFIEE_INJECTEE"), false);
});

test("photorealistic_editorial_reconstruction rejects named-person photorealistic likenesses in briefs and blocks them in evaluateImageFit", () => {
  const namedPersonBrief: ImageBrief = {
    segmentId: "seg-person",
    visualMode: "reconstitution",
    visualIntent: "reconstitution",
    subject: "Portrait photoréaliste d'Emmanuel Macron devant un pupitre ministériel",
    subjectSummary: "Portrait photoréaliste d'Emmanuel Macron devant un pupitre ministériel",
    context: "Conférence de presse à Paris",
    requiredElements: ["visage d'Emmanuel Macron en gros plan"],
    sourceFactIds: ["fact-0"],
    scenePrompt: "Initial",
    styleDirectives: [],
    forbiddenElements: [],
    normalizedNarration: "Conférence ministérielle à Paris.",
    editorialJustification: "Test garde-fou personne réelle.",
    generatedAt: "2026-03-01T10:00:00.000Z",
  };

  assert.throws(
    () =>
      applyPhotorealisticEditorialReconstructionPreset(namedPersonBrief, {
        visualIntent: "reconstitution",
      }),
    /interdit|ressemblance|portrait/i
  );

  const namedIndividualOnlyBrief: ImageBrief = {
    ...namedPersonBrief,
    subject: "Ursula von der Leyen dans un couloir institutionnel",
    subjectSummary: "Ursula von der Leyen dans un couloir institutionnel",
    requiredElements: [],
  };

  assert.throws(
    () =>
      applyPhotorealisticEditorialReconstructionPreset(namedIndividualOnlyBrief, {
        visualIntent: "reconstitution",
      }),
    /interdit|nomm/i
  );

  const likenessFit = evaluateImageFit(
    {
      url: "/api/media/cached/ai-likeness.png",
      prompt: "Photorealistic portrait of Emmanuel Macron giving a speech in Brussels",
      title: "Conference in Brussels",
      width: 1080,
      height: 1920,
      isAiGenerated: true,
      stylePreset: "photorealistic_editorial_reconstruction",
      visualIntent: "reconstitution",
    },
    {
      segmentText: "Speech in Brussels conference room",
      orientation: "portrait",
    }
  );
  assert.ok(likenessFit.misleadingRisk >= 60);
  assert.equal(likenessFit.blocked, true);
});

test("evaluateImageFit scores valid photorealistic_editorial_reconstruction briefs without false penalties while blocking fake documentary stamps", () => {
  const validBrief = generateImageBriefFromSegment({
    segment: makeEditorialSegment(),
    tab: makeEditorialTab(),
    requireReadyDossier: true,
    visualIntent: "reconstitution",
    stylePreset: "photorealistic_editorial_reconstruction",
  });

  const cleanFit = evaluateImageFit(validBrief, {
    segmentText:
      "Le réseau électrique européen renforce ses interconnexions solaires en zone côtière.",
    orientation: "portrait",
  });

  assert.equal(cleanFit.hasVisibleTextRisk, false);
  assert.equal(cleanFit.misleadingRisk, 0);
  assert.equal(cleanFit.blocked, false);
  assert.ok(cleanFit.overallFit >= 60, `Expected overallFit >= 60, got ${cleanFit.overallFit}`);
  assert.equal(cleanFit.needsReview, false);

  const fakeStampFit = evaluateImageFit(
    {
      url: "/api/media/cached/ai-fake-doc.png",
      prompt:
        "Photorealistic Editorial Reconstruction of coastal substation with Reuters photo archive stamp and breaking news banner",
      title: "Coastal electrical substation archive photo",
      width: 1080,
      height: 1920,
      isAiGenerated: true,
      stylePreset: "photorealistic_editorial_reconstruction",
      visualIntent: "reconstitution",
    },
    {
      segmentText: "Coastal electrical substation reinforcement",
      orientation: "portrait",
    }
  );

  assert.ok(fakeStampFit.misleadingRisk >= 60);
  assert.equal(fakeStampFit.blocked, true);
  assert.equal(fakeStampFit.hasVisibleTextRisk, true);
});

test("Mandatory 'Reconstitution visuelle générée par IA' disclosure pairing, pending_review gate, and ReplaceMedia UI exposure", () => {
  const reconPhotoPair = resolveReconstructionPresetPair({
    aiTypeLabel: "Reconstitution visuelle",
    requestedStylePreset: "photorealistic_editorial_reconstruction",
  });
  assert.equal(reconPhotoPair.visualIntent, "reconstitution");
  assert.equal(reconPhotoPair.stylePreset, "photorealistic_editorial_reconstruction");
  assert.equal(reconPhotoPair.disclosureLabel, "Reconstitution visuelle générée par IA");
  assert.equal(reconPhotoPair.initialVisualStatus, "pending_review");

  // Non-reconstitution intent must NOT retain photorealistic_editorial_reconstruction
  const illustrationPair = resolveReconstructionPresetPair({
    aiTypeLabel: "Illustration générée par IA",
    requestedStylePreset: "photorealistic_editorial_reconstruction",
  });
  assert.equal(illustrationPair.stylePreset, "editorial_illustration");
  assert.equal(illustrationPair.disclosureLabel, "Illustration générée par IA");

  // RenderedMedia gate keeps visualStatus === "pending_review" blocked until approved
  const sha = "a".repeat(64);
  const seg = makeEditorialSegment();
  const pendingSegment = replaceSegmentMainMedia(seg, {
    type: "image",
    url: "/api/media/cached/ai-recon-1.png",
    provider: "generated",
    provenance: "AI_RECONSTRUCTION",
    generatedByAi: true,
    visualStatus: reconPhotoPair.initialVisualStatus,
    aiTypeLabel: reconPhotoPair.aiTypeLabel,
    disclosureLabel: reconPhotoPair.disclosureLabel,
    stylePreset: reconPhotoPair.stylePreset,
    license: `${reconPhotoPair.disclosureLabel} (comfyui)`,
    attribution: `ⓘ ${reconPhotoPair.disclosureLabel} · comfyui`,
    editorialUseAllowed: true,
    provenanceSidecarUrl: "/api/media/cached/ai-recon-1.png.meta.json",
    imageSha256: sha,
    sidecarImageSha256: sha,
    imageAsset: { id: "ai-recon-1", size: { width: 768, height: 1344 } },
  });

  assert.equal(hasRequiredAiDisclosure(pendingSegment.mainMedia), true);
  const pendingRights = evaluateSegmentMediaRights(pendingSegment, {
    requireAiSidecarSha256: true,
  });
  assert.equal(pendingRights.isBlocked, true);
  assert.equal(pendingRights.aiVisualStatus, "pending_review");

  assert.equal(
    PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET.labelFr,
    "Reconstitution éditoriale photoréaliste"
  );
  const replaceMediaSource = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/EditPage/ReplaceMedia.tsx"),
    "utf8"
  );
  assert.equal(
    replaceMediaSource.includes("PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET.labelFr") ||
      replaceMediaSource.includes("Reconstitution éditoriale photoréaliste"),
    true
  );
  assert.equal(replaceMediaSource.includes("Valider ce visuel IA"), true);
  assert.equal(
    replaceMediaSource.includes("MANDATORY_RECONSTRUCTION_DISCLOSURE") ||
      replaceMediaSource.includes("Reconstitution visuelle générée par IA"),
    true
  );
});
