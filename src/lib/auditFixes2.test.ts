/**
 * AI News Studio — Tests ciblés pour les correctifs d'audit (scriptEngine,
 * captionChunker, TTS, tracker, IndexedDB, World News).
 *
 * Dépendances inter-zones (à noter) : les tests Kokoro->Edge, .word,
 * onblocked, dates du tracker et neutralisation CSV supposent les correctifs
 * des zones 3, 5 et 6 déjà appliqués sur main ; ils échouent tant que ces
 * correctifs ne sont pas fusionnés. Les tests pass3b / drift / linter /
 * enricher / captionChunker ne dépendent que des fichiers de cette zone.
 * Vérification locale en attente : `npx tsx --test src/lib/*.test.ts`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  polishPass3bScriptWithReport,
  stripSpokenVigilanceInjection,
} from "./scriptEngine/pass3bPolish";
import { auditScriptDriftAndCompliance } from "./scriptEngine/scriptDriftAudit";
import {
  checkLanguageToolViaServer,
  lintFrenchTextRules,
} from "./scriptEngine/frenchStyleRulesLinter";
import {
  fetchFrenchWikipediaBackground,
  resetWikipediaClientCacheForTesting,
} from "./scriptEngine/contextEnricher";
import { chunkCaptionWords } from "./captionChunker";
import type { FactLedgerResult } from "./scriptEngine/pass1FactLedger";
import type { BroadcastScriptResult } from "./scriptEngine/pass2BroadcastScript";
import {
  getTtsCacheStats,
  resetEdgeTtsCircuitForTesting,
  resetKokoroCircuitForTesting,
  resetTtsCacheForTesting,
  synthesizeSpeechServer,
  toWordTimingSpans,
  validateAndNormalizeWordAlignment,
} from "../../server/handlers/ttsHandler";
import {
  getWorldNewsQuotaStatus,
  resetNewsDiscoveryCachesForTesting,
} from "../../server/handlers/scrapingHandler";
import {
  configureIndexedDbFactory,
  openStudioDatabase,
} from "./indexedDbStorage";
import {
  neutralizeCsvCell,
  normalizeIsoDateOnly,
  parseTrackerBackupJson,
} from "./topicTracker";

const emptyLedger: FactLedgerResult = {
  claims: [],
  summary: "",
  persistedFacts: [],
};

function makeLedger(): FactLedgerResult {
  return {
    claims: [
      {
        id: "claim-1",
        exactExcerpt: "Le déficit public atteint 5,1 % en 2026.",
        hedging: "confirmed",
        timeframe: "present",
        claimType: "statistical",
        evidenceStatus: "verified",
      },
    ],
    summary: "Déficit public.",
    persistedFacts: [],
  };
}

function makeBeat(
  spokenText: string,
  role: BroadcastScriptResult["beats"][number]["role"],
  claimIds: string[] = ["claim-1"]
): BroadcastScriptResult["beats"][number] {
  return {
    role,
    onScreenHook: "ACTUALITÉ",
    spokenText,
    usedClaimIds: claimIds,
    visualCue: { subjectKeywords: [], visualType: "documentary" },
  };
}

function makeScript(lines: string[]): BroadcastScriptResult {
  const roles: Array<BroadcastScriptResult["beats"][number]["role"]> = [
    "WHAT_HAPPENED",
    "WHY_HOW",
    "CLOSING",
  ];
  return {
    hooks: [{ variant: "concrete_number_or_fact", text: "Le déficit atteint 5,1 %." }],
    selectedHookIndex: 0,
    beats: lines.map((spokenText, idx) => makeBeat(spokenText, roles[idx] || "WHAT_HAPPENED")),
    closingSynthesis: "Le débat continue au Parlement.",
  };
}

describe("Correctifs pass3bPolish", () => {
  it("rejette un polissage qui introduit une contradiction numérique", async () => {
    const script = makeScript([
      "Le déficit public atteint 5,1 % en 2026 selon les données officielles du ministère.",
      "Le chômage atteint 5,8 % en 2026 selon les données officielles du ministère.",
      "Le déficit public atteint 5,1 % en 2026 selon les données officielles du ministère, et le débat continue.",
    ]);
    const outcome = await polishPass3bScriptWithReport({
      title: "Déficit public",
      script,
      ledger: makeLedger(),
      bodyContent: "Le déficit public atteint 5,1 % en 2026. Le chômage atteint 5,8 % en 2026.",
      generateFn: async () => ({
        data: {
          hooks: script.hooks,
          selectedHookIndex: 0,
          beats: [
            { ...script.beats[0] },
            // Même chiffres, même année, mais le chômage devient le déficit :
            // contradiction nouvelle (5,1 % vs 5,8 % pour le même déficit).
            { ...script.beats[1], spokenText: "Le déficit public atteint 5,8 % en 2026 selon les données officielles du ministère." },
            { ...script.beats[2] },
          ],
          closingSynthesis: script.closingSynthesis,
        },
      }),
    });
    assert.equal(outcome.triggered, true);
    assert.equal(outcome.applied, false);
    assert.match(outcome.rejectedReason || "", /^numeric_contradiction:/);
    assert.deepEqual(outcome.script, script);
  });

  it("rejette un polissage qui supprime le hedging d'un claim non confirmé", async () => {
    const reportedLedger: FactLedgerResult = {
      claims: [
        {
          id: "claim-1",
          exactExcerpt: "La réforme serait adoptée en 2027.",
          hedging: "reported",
          timeframe: "future",
          claimType: "factual",
          evidenceStatus: "verified",
        },
      ],
      summary: "Réforme annoncée.",
      persistedFacts: [],
    };
    const script = makeScript([
      "La réforme est adoptée en 2027 selon les annonces du gouvernement et les syndicats réagissent.",
      "La réforme est adoptée en 2027 selon les annonces du gouvernement et les syndicats réagissent encore.",
      "La réforme est adoptée en 2027 selon les annonces du gouvernement et le débat continue.",
    ]);
    // Le texte d'origine n'a pas de marqueur de hedging, mais le claim est
    // non confirmé : le polissage doit en ajouter un, pas le laisser absent.
    const outcome = await polishPass3bScriptWithReport({
      title: "Réforme",
      script,
      ledger: reportedLedger,
      bodyContent: "La réforme serait adoptée en 2027.",
      generateFn: async () => ({
        data: {
          hooks: script.hooks,
          selectedHookIndex: 0,
          beats: script.beats.map((b) => ({
            ...b,
            spokenText: b.spokenText.replace(
              "selon les annonces du gouvernement",
              "selon les annonces officielles"
            ),
          })),
          closingSynthesis: script.closingSynthesis,
        },
      }),
    });
    // « selon » est conservé : ce polissage est accepté sur ce point ; on
    // vérifie ici le cas inverse ci-dessous.
    assert.equal(outcome.applied, true);

    const rejected = await polishPass3bScriptWithReport({
      title: "Réforme",
      script,
      ledger: reportedLedger,
      bodyContent: "La réforme serait adoptée en 2027.",
      generateFn: async () => ({
        data: {
          hooks: script.hooks,
          selectedHookIndex: 0,
          beats: script.beats.map((b) => ({
            ...b,
            spokenText: b.spokenText.replace(" selon les annonces du gouvernement", ""),
          })),
          closingSynthesis: script.closingSynthesis,
        },
      }),
    });
    assert.equal(rejected.applied, false);
    assert.match(rejected.rejectedReason || "", /^hedging_dropped_beat_0/);
  });

  it("rejette un polissage qui supprime une séquence ou change un rôle", async () => {
    const script = makeScript([
      "Le déficit public atteint 5,1 % en 2026 selon les données officielles du ministère.",
      "Le chômage atteint 5,8 % en 2026 selon les données officielles du ministère.",
      "Le déficit public atteint 5,1 % en 2026 selon les données officielles du ministère, et le débat continue.",
    ]);
    const outcome = await polishPass3bScriptWithReport({
      title: "Déficit public",
      script,
      ledger: makeLedger(),
      bodyContent: "Le déficit public atteint 5,1 % en 2026.",
      generateFn: async () => ({
        data: {
          hooks: script.hooks,
          selectedHookIndex: 0,
          beats: script.beats.slice(0, 2),
          closingSynthesis: script.closingSynthesis,
        },
      }),
    });
    assert.equal(outcome.applied, false);
    assert.match(outcome.rejectedReason || "", /^beat_count_changed:/);
  });

  it("supprime « Point de vigilance » même au milieu d'une phrase", () => {
    const cleaned = stripSpokenVigilanceInjection(
      "Le ministre annonce Point de vigilance : une hausse des impôts."
    );
    assert.ok(!cleaned.includes("Point de vigilance"));
    assert.ok(cleaned.includes("une hausse des impôts"));
  });
});

describe("Correctifs scriptDriftAudit", () => {
  it("ne plante pas sur une séquence sans usedClaimIds ni spokenText", () => {
    const script = {
      hooks: [],
      selectedHookIndex: 0,
      beats: [{ role: "WHAT_HAPPENED", onScreenHook: "ACTUALITÉ" } as never],
      closingSynthesis: "",
    } as BroadcastScriptResult;
    const report = auditScriptDriftAndCompliance({
      title: "Test",
      bodyContent: "Corps de test.",
      ledger: emptyLedger,
      script,
    });
    assert.ok(Array.isArray(report.contradictionsDetected));
  });

  it("détecte une contradiction avec le moins Unicode U+2212 et le sigle PIB", () => {
    const report = auditScriptDriftAndCompliance({
      title: "PIB",
      bodyContent: "Le PIB recule.",
      ledger: emptyLedger,
      script: makeScript([
        "Le PIB recule de \u22122,1 % en 2026 selon les données officielles.",
        "Le PIB recule de \u22121,4 % en 2026 selon les données officielles.",
        "Les économistes commentent la tendance.",
      ]),
    });
    assert.equal(report.contradictionsDetected.length, 1);
    assert.match(report.contradictionsDetected[0], /2,1 %/);
    assert.match(report.contradictionsDetected[0], /1,4 %/);
  });

  it("ne confond pas le déficit français et le déficit allemand", () => {
    const report = auditScriptDriftAndCompliance({
      title: "Déficits",
      bodyContent: "Déficits français et allemand.",
      ledger: emptyLedger,
      script: makeScript([
        "Le déficit français atteint 5,1 % en France en 2026 selon les données officielles.",
        "Le déficit allemand atteint 5,8 % en Allemagne en 2026 selon les données officielles.",
        "Les deux pays débattent de la trajectoire budgétaire.",
      ]),
    });
    assert.equal(report.contradictionsDetected.length, 0, report.contradictionsDetected.join(" | "));
  });
});

describe("Correctifs frenchStyleRulesLinter", () => {
  it("checkedCount compte les règles exécutées, pas la longueur du texte", () => {
    const text = "Il faut monter en haut.";
    const report = lintFrenchTextRules(text);
    assert.ok(report.checkedCount > 0);
    assert.notEqual(report.checkedCount, text.length);
    // 5 pléonasmes + 3 nominalisations + 6 anglicismes + 3 contrôles = 17
    assert.equal(report.checkedCount, 17);
  });

  it("ne signale plus le pléonasme mort « partir de zéro à partir »", () => {
    const report = lintFrenchTextRules("On repart de zéro à partir de demain.");
    assert.equal(report.issues.filter((i) => i.ruleId === "french-pleonasm").length, 0);
  });

  it("ignore les abréviations dans le découpage des phrases", () => {
    const text =
      "Le ministre, accompagné de M. Dupont, président du conseil d'administration, a présenté un plan ambitieux pour les retraites, la santé, l'éducation, le logement, les transports, l'énergie, le climat, la culture et la recherche scientifique française.";
    const report = lintFrenchTextRules(text);
    // Une seule phrase de 35 mots : exactement un signalement de phrase longue.
    assert.equal(
      report.issues.filter((i) => i.ruleId === "long-spoken-sentence").length,
      1
    );
  });

  it("ignore les mots dupliqués à cheval sur deux phrases", () => {
    const report = lintFrenchTextRules("La réforme est fin. Fin de la discussion.");
    assert.equal(
      report.issues.filter((i) => i.ruleId === "duplicate-consecutive-word").length,
      0
    );
    const inside = lintFrenchTextRules("La note note est claire.");
    assert.ok(
      inside.issues.some((i) => i.ruleId === "duplicate-consecutive-word")
    );
  });

  it("checkLanguageToolViaServer refuse une apiBase non loopback", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const issues = await checkLanguageToolViaServer("Ceci est un test.", {
      enabled: true,
      apiBase: "https://evil.example.com",
      fetchImpl,
    });
    assert.deepEqual(issues, []);
    assert.equal(called, false);
  });

  it("checkLanguageToolViaServer rejette une redirection loopback", async () => {
    const fetchImpl = (async () =>
      new Response("", { status: 302, headers: { Location: "https://evil.example.com" } })) as typeof fetch;
    const issues = await checkLanguageToolViaServer("Ceci est un test.", {
      enabled: true,
      apiBase: "http://127.0.0.1:3000",
      fetchImpl,
    });
    assert.deepEqual(issues, []);
  });
});

describe("Correctifs contextEnricher", () => {
  function mockWikipediaFetch(): { fetchImpl: typeof fetch; calls: () => number } {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          ok: true,
          enabled: true,
          result: {
            title: "Test",
            extract: "Un extrait de contexte suffisamment long pour passer le seuil de trente caractères.",
            pageUrl: "https://fr.wikipedia.org/wiki/Test",
            sourceType: "background_context",
            retrievedAt: new Date().toISOString(),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;
    return { fetchImpl, calls: () => calls };
  }

  it("respecte ok/enabled = false du backend", async () => {
    resetWikipediaClientCacheForTesting();
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          ok: false,
          enabled: false,
          result: {
            title: "Test",
            extract: "Un extrait de contexte suffisamment long pour passer le seuil de trente caractères.",
            pageUrl: "https://fr.wikipedia.org/wiki/Test",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch;
    const result = await fetchFrenchWikipediaBackground("Sujet de test unique", {
      enabled: true,
      fetchImpl,
    });
    assert.equal(result, null);
  });

  it("met en cache puis évince les entrées les plus anciennes (plafond 50)", async () => {
    resetWikipediaClientCacheForTesting();
    const { fetchImpl, calls } = mockWikipediaFetch();
    for (let i = 0; i < 55; i += 1) {
      const res = await fetchFrenchWikipediaBackground(`Sujet de test numéro ${i}`, {
        enabled: true,
        fetchImpl,
      });
      assert.ok(res, `requête ${i} attendue`);
    }
    assert.equal(calls(), 55);
    // La première requête a été évincée par le plafond : nouvel appel réseau.
    await fetchFrenchWikipediaBackground("Sujet de test numéro 0", {
      enabled: true,
      fetchImpl,
    });
    assert.equal(calls(), 56);
    // La dernière requête est encore en cache : pas de nouvel appel.
    await fetchFrenchWikipediaBackground("Sujet de test numéro 54", {
      enabled: true,
      fetchImpl,
    });
    assert.equal(calls(), 56);
    resetWikipediaClientCacheForTesting();
  });
});

describe("Correctifs captionChunker", () => {
  it("ne perd aucun mot en paysage, même avec un jeton très long", () => {
    const longWord = "a".repeat(50);
    const text = `${longWord} le budget est vote et le deficit reste eleve pour les menages francais aujourd hui`;
    const cues = chunkCaptionWords(text, null, "landscape-full-broadcast", {
      durationSec: 30,
    });
    const joined = cues.map((c) => c.text).join(" ");
    for (const word of text.split(" ")) {
      assert.ok(joined.includes(word), `mot perdu : ${word}`);
    }
    assert.ok(joined.includes(longWord));
  });

  it("préserve le découpage vertical 3 à 5 mots par carte", () => {
    const text = "Le budget est vote ce soir au Parlement apres un long debat public";
    const cues = chunkCaptionWords(text);
    assert.ok(cues.length > 0);
    for (const cue of cues) {
      assert.ok(cue.tokens.length <= 5, `carte trop longue : ${cue.text}`);
    }
    assert.equal(
      cues.map((c) => c.text).join(" "),
      text
    );
  });

  it("ne traite plus « ; » comme une fin de phrase", () => {
    const cues = chunkCaptionWords(
      "Alpha bêta gamma voté; delta. Epsilon zêta êta thêta iota kappa lambda."
    );
    // Avec « ; » comme simple pause, la première carte doit aller jusqu'au
    // point final (« delta. »), soit 5 mots, et non s'arrêter après « voté; ».
    assert.equal(cues[0]?.text, "Alpha bêta gamma voté; delta.");
  });
});

describe("Correctifs TTS (zone 3)", () => {
  it("toWordTimingSpans accepte .word comme repli de .text", () => {
    const spans = toWordTimingSpans(
      [
        { word: "Bonjour", offsetSec: 0, durationSec: 0.5 },
        { word: "monde", offsetSec: 0.5, durationSec: 0.5 },
      ],
      1
    );
    assert.deepEqual(
      spans.map((s) => s.word),
      ["Bonjour", "monde"]
    );
  });

  it("validateAndNormalizeWordAlignment accepte des limites .word uniquement", () => {
    const result = validateAndNormalizeWordAlignment({
      rawBoundaries: [
        { word: "Bonjour", offsetSec: 0, durationSec: 0.5 },
        { word: "le", offsetSec: 0.5, durationSec: 0.2 },
        { word: "monde", offsetSec: 0.7, durationSec: 0.3 },
      ] as never,
      cleanText: "Bonjour le monde",
      audioDuration: 1,
    });
    assert.equal(result.alignment.alignmentSource, "edge_word_boundary");
    assert.deepEqual(
      result.words.map((w) => w.text),
      ["Bonjour", "le", "monde"]
    );
  });

  it("Kokoro -> Edge : l'audio Edge ne pollue pas la clé de cache Kokoro", async () => {
    const savedPythonPath = process.env.KOKORO_PYTHON_PATH;
    process.env.KOKORO_PYTHON_PATH = "python";
    resetTtsCacheForTesting();
    resetKokoroCircuitForTesting();
    resetEdgeTtsCircuitForTesting();
    try {
      const mp3Base64 = Buffer.from([0x49, 0x44, 0x33, 0, 0, 0, 0, 0, 0, 0]).toString("base64");
      let edgeCalls = 0;
      const edgeSynthesizer = async () => {
        edgeCalls += 1;
        return {
          audioBase64: `data:audio/mp3;base64,${mp3Base64}`,
          durationSec: 1,
          words: [{ text: "Bonjour", offsetSec: 0, durationSec: 0.5 }],
          wordTimings: [{ word: "Bonjour", startSec: 0, endSec: 0.5 }],
          alignment: {
            audioDuration: 1,
            alignmentSource: "edge_word_boundary" as const,
            words: [{ word: "Bonjour", start: 0, end: 0.5, confidence: 0.95 }],
          },
          mimeType: "audio/mp3" as const,
          voice: "fr-FR-RemyMultilingualNeural",
          providerUsed: "msedge-tts" as const,
          engineUsed: "edge" as const,
        };
      };
      const first = await synthesizeSpeechServer({
        text: "Bonjour le monde",
        voice: "ff_siwis",
        pythonRunner: async () => {
          throw new Error("Kokoro indisponible pour le test");
        },
        edgeSynthesizer: edgeSynthesizer as never,
      });
      assert.equal(first.fallbackUsed, true);
      assert.equal(first.providerUsed, "msedge-tts");
      assert.equal(getTtsCacheStats().entries, 0);

      const wav = Buffer.alloc(4800);
      wav.write("RIFF", 0, "ascii");
      wav.write("WAVE", 8, "ascii");
      wav.write("fmt ", 12, "ascii");
      const second = await synthesizeSpeechServer({
        text: "Bonjour le monde",
        voice: "ff_siwis",
        pythonRunner: async () => wav,
        edgeSynthesizer: edgeSynthesizer as never,
      });
      assert.equal(second.providerUsed, "kokoro");
      assert.notEqual(second.fromCache, true);
      assert.equal(edgeCalls, 1);
    } finally {
      if (savedPythonPath === undefined) delete process.env.KOKORO_PYTHON_PATH;
      else process.env.KOKORO_PYTHON_PATH = savedPythonPath;
      resetTtsCacheForTesting();
      resetKokoroCircuitForTesting();
      resetEdgeTtsCircuitForTesting();
    }
  });
});

describe("Correctifs IndexedDB / tracker (zones 5 et 6)", () => {
  it("onblocked libère dbPromise : la base peut être rouverte", async () => {
    let openCount = 0;
    const requests: Array<Record<string, unknown>> = [];
    const fakeFactory = {
      open: () => {
        openCount += 1;
        const req: Record<string, unknown> = {
          result: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
          onupgradeneeded: null,
        };
        requests.push(req);
        return req;
      },
    } as unknown as IDBFactory;
    configureIndexedDbFactory(fakeFactory);
    try {
      const first = openStudioDatabase();
      assert.equal(openCount, 1);
      (requests[0].onblocked as (() => void) | null)?.();
      assert.equal(await first, null);
      const second = openStudioDatabase();
      assert.equal(openCount, 2, "onblocked doit libérer dbPromise pour rouvrir la base");
      (requests[1].onblocked as (() => void) | null)?.();
      assert.equal(await second, null);
    } finally {
      configureIndexedDbFactory(null);
    }
  });

  it("rejette les dates calendaires impossibles", () => {
    assert.equal(normalizeIsoDateOnly("2026-02-30"), undefined);
    assert.equal(normalizeIsoDateOnly("2026-13-99"), undefined);
    assert.equal(normalizeIsoDateOnly("2026-02-28"), "2026-02-28");
  });

  it("n'accepte pas un updatedAt futur ou mal formé à l'import", () => {
    // La ligne peut être assainie (updatedAt ramené à maintenant) ou
    // rejetée ; dans les deux cas, la valeur falsifiée ne doit pas survivre.
    const future = parseTrackerBackupJson(
      JSON.stringify({
        items: [
          {
            id: "trk-futur",
            title: "Sujet futur",
            format: "9:16",
            stylePreset: "e24-modern",
            status: "a_faire",
            updatedAt: "2999-01-01T00:00:00.000Z",
          },
        ],
      })
    );
    assert.ok(future.length <= 1);
    if (future.length === 1) {
      assert.notEqual(future[0].updatedAt, "2999-01-01T00:00:00.000Z");
      assert.ok(new Date(future[0].updatedAt).getTime() <= Date.now() + 60_000);
    }

    const malformed = parseTrackerBackupJson(
      JSON.stringify({
        items: [
          {
            id: "trk-malforme",
            title: "Sujet mal formé",
            format: "9:16",
            stylePreset: "e24-modern",
            status: "a_faire",
            updatedAt: "pas-une-date",
          },
        ],
      })
    );
    assert.ok(malformed.length <= 1);
    if (malformed.length === 1) {
      assert.notEqual(malformed[0].updatedAt, "pas-une-date");
      assert.ok(!Number.isNaN(new Date(malformed[0].updatedAt).getTime()));
    }
  });

  it("neutralise les formules CSV même après espace, saut de ligne ou |", () => {
    for (const raw of ["  =2+3", "\n=2+3", "|=2+3", "\t@2+3"]) {
      const cell = neutralizeCsvCell(raw);
      assert.ok(cell.includes("'"), `cellule non neutralisée : ${JSON.stringify(cell)}`);
      assert.ok(!cell.startsWith("=") && !cell.startsWith("  ="));
    }
    assert.equal(neutralizeCsvCell("=2+3"), "'=2+3");
  });

  it("World News : le reset efface l'état d'épuisement du quota", () => {
    // Garde minimale sur le chemin de reprise : la reprise complète après
    // cooldown (1 h) ne peut pas être testée de façon déterministe via
    // l'API publique à HEAD (fetchWorldNewsSearch n'est pas exportée, pas
    // d'injection d'horloge) ; ce test verrouille le reset explicite.
    resetNewsDiscoveryCachesForTesting();
    const status = getWorldNewsQuotaStatus();
    assert.equal(status.exhausted, false);
    assert.equal(status.quotaLeft, null);
  });
});
