import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { Readable } from "node:stream";
import { motionConfig } from "../config/motionConfig.ts";
import {
  WORDS_PER_SECOND,
  DURATION_PRESETS,
  ONE_MINUTE_BRIEF_MAX_WORDS,
  ONE_MINUTE_BRIEF_MIN_WORDS,
  ONE_MINUTE_BRIEF_TARGET_SEC,
  defaultBrands,
  estimateSpokenDurationSec,
  getSpeechWordsPerSecond,
} from "./constants.ts";
import { assembleDailyEdition } from "./editionBuilder.ts";
import { generateManuscriptFromInput } from "./articleGenerator.ts";
import { countSpokenWords } from "./editorialIntelligence.ts";
import { validateExportExecution } from "./editorialGate.ts";
import {
  buildDraftFilename,
  estimateEditionDurationSummary,
  summarizeEditionExportBlockers,
} from "./exportBlockers.ts";
import {
  buildMuxFfmpegArgs,
  handleTranscodeRequest,
} from "../../server/handlers/transcodeHandler.ts";
import type { RankedNewsItem, Tab } from "../types/index.ts";

function makeRichSingleStory(): RankedNewsItem {
  return {
    id: "lot1-rich-telecom",
    title: "Bouygues Telecom, Iliad et Orange signent un accord engageant pour la vente de SFR",
    link: "https://www.franceinfo.fr/economie/telecoms/accord-sfr-2026",
    source: "Franceinfo",
    canonicalPublisher: "Franceinfo",
    sourceTier: "major_press",
    accessStatus: "readable",
    category: "economie",
    broadcastCategory: "Économie",
    pubDate: "2026-12-19T08:00:00Z",
    text: [
      "À Paris, Bouygues Telecom, Iliad et Orange ont signé vendredi un accord engageant avec Altice en vue de la cession des actifs français de SFR, sous réserve des autorisations réglementaires.",
      "Selon le communiqué conjoint publié par les trois opérateurs, l'opération valorise les activités télécoms françaises à 17 milliards d'euros, incluant la dette nette reprise et les fréquences mobiles.",
      "Les dirigeants expliquent que cette consolidation vise à financer le déploiement de la fibre optique dans 12 millions de foyers ruraux d'ici 2029 et à renforcer la résilience des réseaux mobiles 5G.",
      "Environ 8 500 salariés de SFR sont concernés par le projet de transfert vers les différentes entités repreneuses, avec un engagement écrit de maintien des sites régionaux pendant trois ans.",
      "L'Autorité de la concurrence française et la Commission européenne doivent désormais examiner l'impact sur les prix des forfaits mobiles pour 20 millions d'abonnés avant toute décision finale attendue mi-2027.",
      "Les syndicats demandent dès lundi des garanties précises sur les conditions sociales et la continuité du service public numérique pour les collectivités territoriales.",
      "En attendant le feu vert des régulateurs, les contrats clients actuels et les numéros de téléphone restent inchangés pour l'ensemble des usagers en France.",
    ].join(" "),
  };
}

function makeVeryShortStory(): RankedNewsItem {
  return {
    id: "lot1-short-flash",
    title: "Alerte météo brève dans le Jura",
    link: "https://www.franceinfo.fr/meteo/jura-flash",
    source: "Franceinfo",
    sourceProvider: "freenewsapi",
    canonicalPublisher: "Franceinfo",
    sourceTier: "major_press",
    accessStatus: "readable",
    category: "france",
    broadcastCategory: "France",
    pubDate: "2026-12-19T08:30:00Z",
    text: "À Besançon, la préfecture a placé le département du Jura en vigilance orange vent violent jusqu'à 22 heures ce soir.",
  };
}

function makeMinimalTab(overrides?: Partial<Tab>): Tab {
  return {
    storyId: "story-1",
    editorialStatus: "under_review",
    manuscript: {
      meta: {
        title: "Sujet de test éditorial",
        scriptQuality: {
          hookStrength: 70,
          factualDensity: 65,
          unsupportedClaims: 0,
          vagueLanguage: 1,
          readability: 72,
          contextCoverage: 64,
          warnings: ["Phrase légèrement longue"],
        },
      },
      segments: [
        {
          id: "seg-1",
          type: "segment",
          mood: "neutral",
          style: "bottom",
          cameraMovement: "zoom-in",
          text: "À Paris, un nouveau plan d'investissement ferroviaire a été annoncé par le ministère des Transports.",
          texts: [
            {
              type: "text",
              line_id: 1,
              text: "À Paris, un nouveau plan d'investissement ferroviaire a été annoncé par le ministère des Transports.",
            },
          ],
          mainMedia: {
            type: "image",
            url: "https://upload.wikimedia.org/wikipedia/commons/example.jpg",
            licenseValidated: false,
            source: "Wikimedia Commons",
            license: "CC BY 4.0",
          },
        },
      ],
    },
    ...overrides,
  };
}

async function invokeTranscodeRoute(params: {
  url: string;
  body: string;
  contentType?: string;
}): Promise<{ statusCode: number; bodyText: string }> {
  const req = Readable.from([Buffer.from(params.body, "utf8")]) as unknown as http.IncomingMessage;
  req.method = "POST";
  req.url = params.url;
  req.headers = {
    "content-type": params.contentType || "application/json",
    host: "127.0.0.1:3000",
  };
  (req as unknown as { socket: { remoteAddress: string } }).socket = { remoteAddress: "127.0.0.1" };

  let statusCode = 200;
  const chunks: Buffer[] = [];
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader: () => undefined,
    getHeader: () => undefined,
    end: (chunk?: string | Buffer) => {
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      statusCode = res.statusCode;
      res.headersSent = true;
    },
    destroy: () => undefined,
  } as unknown as http.ServerResponse;

  await handleTranscodeRequest(req, res);
  return {
    statusCode,
    bodyText: Buffer.concat(chunks).toString("utf8"),
  };
}

describe("Lot 1 — Durée 60s cohérente, blocages unifiés et export brouillon séparé", () => {
  it("1. Centralizes speech rate across formats and aligns ACTU_60S with 60s target", () => {
    assert.equal(WORDS_PER_SECOND, 2.4);
    assert.equal(getSpeechWordsPerSecond(), WORDS_PER_SECOND);
    assert.equal(getSpeechWordsPerSecond("ONE_MINUTE_BRIEF"), WORDS_PER_SECOND);
    assert.equal(getSpeechWordsPerSecond("TOP_5_24H"), WORDS_PER_SECOND);
    assert.equal(motionConfig.editorialFormatPresets.ACTU_60S.targetDurationSec, DURATION_PRESETS.standard.targetSeconds);
    assert.equal(motionConfig.editorialFormatPresets.ACTU_60S.targetDurationSec, 60);
    assert.ok(motionConfig.editorialFormatPresets.ACTU_60S.maxDurationSec >= 60);

    const est = estimateSpokenDurationSec(144, { broadcastStyle: "ONE_MINUTE_BRIEF" });
    assert.equal(est, 60);
  });

  it("2. ONE_MINUTE_BRIEF with 1 rich story scales dynamically past the old 42/44-word cap toward 60s", async () => {
    const story = makeRichSingleStory();
    const assembly = await assembleDailyEdition({
      stories: [story],
      brand: defaultBrands[0],
      broadcastStyle: "ONE_MINUTE_BRIEF",
      generateStory: async (s, baseConfig, _idx, _total, storyOptions) =>
        generateManuscriptFromInput("web", { url: s.link }, baseConfig, {
          ...storyOptions,
          mediaProviders: [],
        }),
    });

    assert.equal(assembly.succeededCount, 1);
    assert.ok(assembly.generationRecord);
    const tabs = assembly.generationRecord!.data;
    const totalWords = tabs
      .flatMap((t) => t.manuscript.segments)
      .reduce((sum, seg) => sum + countSpokenWords(seg.text || ""), 0);

    assert.ok(
      totalWords >= 100 && totalWords <= ONE_MINUTE_BRIEF_MAX_WORDS,
      `Expected single rich ONE_MINUTE_BRIEF story to expand cleanly past 44 words (got ${totalWords})`
    );
    const dur = estimateEditionDurationSummary({
      tabs,
      broadcastStyle: "ONE_MINUTE_BRIEF",
    });
    assert.ok(dur.estimatedSec >= 40, `Expected >= 40s estimated duration, got ${dur.estimatedSec}s`);
    assert.equal(dur.targetSec, ONE_MINUTE_BRIEF_TARGET_SEC);
  });

  it("3. ONE_MINUTE_BRIEF with 1 very short story invents zero filler and emits explicit shortfall warning", async () => {
    const story = makeVeryShortStory();
    const assembly = await assembleDailyEdition({
      stories: [story],
      brand: defaultBrands[0],
      broadcastStyle: "ONE_MINUTE_BRIEF",
      generateStory: async (s, baseConfig, _idx, _total, storyOptions) =>
        generateManuscriptFromInput("web", { url: s.link }, baseConfig, {
          ...storyOptions,
          mediaProviders: [],
        }),
    });

    assert.equal(assembly.succeededCount, 1);
    const tabs = assembly.generationRecord!.data;
    const totalWords = tabs
      .flatMap((t) => t.manuscript.segments)
      .reduce((sum, seg) => sum + countSpokenWords(seg.text || ""), 0);

    assert.ok(
      totalWords < ONE_MINUTE_BRIEF_MIN_WORDS,
      `Short source must not be padded with filler (got ${totalWords} words)`
    );
    assert.match(
      tabs[0].extractionWarning || "",
      /Durée estimée insuffisante/i,
      "Expected explicit shortfall warning on short ONE_MINUTE_BRIEF story"
    );

    const dur = estimateEditionDurationSummary({
      tabs,
      broadcastStyle: "ONE_MINUTE_BRIEF",
    });
    assert.equal(dur.isBelowTarget, true);
    assert.ok(dur.shortfallWarning && /60 s cible/.test(dur.shortfallWarning));
  });

  it("4. Unifies real blockers separately from non-blocking informative indicators and preserves certified export locks", () => {
    const tab = makeMinimalTab();
    const summary = summarizeEditionExportBlockers({ tabs: [tab] });

    assert.equal(summary.canExportCertified, false);
    assert.ok(summary.blockers.some((b) => b.kind === "approval_required" && b.actionTarget === "approve_story"));
    assert.ok(summary.blockers.some((b) => b.kind === "media_rights" && b.actionTarget === "open_segment_rights"));
    assert.ok(summary.informativeNotes.some((n) => n.label.includes("Qualité script")));
    assert.equal(
      summary.blockers.some((b) => /Qualité script|Valeur éditoriale|point\(s\) d'attention/i.test(b.message)),
      false,
      "Informative notes must never be reported as blocking export errors"
    );

    for (const fmt of ["Vertical", "Horizontal", "Piste audio seule"]) {
      const check = validateExportExecution({ tabs: [tab], exportType: fmt });
      assert.equal(check.allowed, false, `Certified export ${fmt} must remain strictly blocked`);
    }
  });

  it("5. Enforces _BROUILLON filename, -preset superfast, Windows guards, and draft route safeguards without /api/export/authorize", async () => {
    assert.equal(buildDraftFilename("mon-sujet-vertical", "mp4"), "mon-sujet-vertical_BROUILLON.mp4");
    assert.equal(buildDraftFilename("mon-sujet_BROUILLON", "mp4"), "mon-sujet_BROUILLON.mp4");
    assert.equal(buildDraftFilename("narration.wav", "wav"), "narration_BROUILLON.wav");

    const draftArgs = buildMuxFfmpegArgs({
      framePattern: "C:\\tmp\\frame-%06d.jpg",
      audioPath: "C:\\tmp\\audio.wav",
      outputPath: "C:\\tmp\\out.mp4",
      fps: 30,
      expectedDuration: 10,
      draftMode: true,
    });
    assert.ok(draftArgs.includes("-f") && draftArgs.includes("image2"));
    assert.ok(draftArgs.includes("-ar") && draftArgs.includes("48000"));
    assert.ok(draftArgs.includes("-ac") && draftArgs.includes("2"));
    assert.equal(draftArgs[draftArgs.indexOf("-preset") + 1], "superfast");
    assert.equal(draftArgs[draftArgs.indexOf("-crf") + 1], "26");

    // /api/transcode/draft rejects missing isDraft flag
    const missingFlag = await invokeTranscodeRoute({
      url: "/api/transcode/draft",
      body: JSON.stringify({
        fps: 30,
        width: 540,
        height: 960,
        expectedDuration: 1,
        audioWavBase64: Buffer.alloc(64).toString("base64"),
        framesBase64: [Buffer.from("jpeg").toString("base64")],
      }),
    });
    assert.equal(missingFlag.statusCode, 400);

    // /api/transcode/draft rejects full-HD (> 960px) resolution to prevent bypassing certified export
    const oversized = await invokeTranscodeRoute({
      url: "/api/transcode/draft",
      body: JSON.stringify({
        fps: 30,
        width: 1080,
        height: 1920,
        expectedDuration: 1,
        isDraft: true,
        audioWavBase64: Buffer.alloc(64).toString("base64"),
        framesBase64: [Buffer.from("jpeg").toString("base64")],
      }),
    });
    assert.equal(oversized.statusCode, 400);

    // Static guard: draft branch in DownloadModal routes to /api/transcode/draft before /api/export/authorize
    const modalPath = path.resolve(process.cwd(), "src/components/EditPage/Preview/DownloadModal.tsx");
    const modalSrc = fs.readFileSync(modalPath, "utf8");
    const draftPos = modalSrc.indexOf('fetch("/api/transcode/draft"');
    const authPos = modalSrc.indexOf('fetch("/api/export/authorize"');
    assert.ok(draftPos > 0 && authPos > 0 && draftPos < authPos);
    assert.match(modalSrc, /BROUILLON NON CERTIFIÉ/);
  });
});
