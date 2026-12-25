import test from "node:test";
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import {
  getScriptEngineFlags,
  readSafeClientEnv,
  saveScriptEngineFlagOverrides,
  SCRIPT_ENGINE_OVERRIDES_STORAGE_KEY,
} from "./scriptEngine/featureFlags";
import {
  runPostPass2ScriptPipeline,
  evaluateScriptRichness,
  buildSlotsFromBroadcastScript,
} from "./scriptEngine/scriptRichnessAdapter";
import {
  fetchFrenchWikipediaBackground,
  resetWikipediaClientCacheForTesting,
} from "./scriptEngine/contextEnricher";
import {
  checkLanguageToolViaServer,
  lintFrenchTextRules,
} from "./scriptEngine/frenchStyleRulesLinter";
import {
  handleScriptContextRequest,
  resetScriptContextCachesForTesting,
} from "../../server/handlers/scriptContextHandler";
import type { FactLedgerResult } from "./scriptEngine/pass1FactLedger";
import type { BroadcastScriptResult } from "./scriptEngine/pass2BroadcastScript";

function createMockReqRes(params: {
  method: string;
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
}): {
  req: IncomingMessage;
  res: ServerResponse;
  getResult: () => { statusCode: number; json: any; headers: Record<string, string> };
} {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = params.method;
  req.url = params.url;
  req.headers = {
    host: "127.0.0.1:3000",
    "content-type": "application/json",
    ...params.headers,
  };

  if (params.body !== undefined) {
    const raw = Buffer.from(JSON.stringify(params.body), "utf8");
    process.nextTick(() => {
      req.push(raw);
      req.push(null);
    });
  } else {
    process.nextTick(() => req.push(null));
  }

  let statusCode = 200;
  const headers: Record<string, string> = {};
  const chunks: Buffer[] = [];
  const res = new ServerResponse(req);
  res.writeHead = ((code: number, hdrs?: Record<string, unknown>) => {
    statusCode = code;
    if (hdrs) {
      for (const [k, v] of Object.entries(hdrs)) {
        headers[k.toLowerCase()] = String(v);
      }
    }
    return res;
  }) as typeof res.writeHead;
  res.setHeader = ((name: string, value: string | number | readonly string[]) => {
    headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
    return res;
  }) as typeof res.setHeader;
  res.end = ((chunk?: any) => {
    if (chunk !== undefined) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8"));
    }
    statusCode = res.statusCode || statusCode;
    return res;
  }) as typeof res.end;

  return {
    req,
    res,
    getResult: () => {
      const text = Buffer.concat(chunks).toString("utf8");
      return {
        statusCode: res.statusCode || statusCode,
        json: text ? JSON.parse(text) : null,
        headers,
      };
    },
  };
}

const sampleLedger: FactLedgerResult = {
  claims: [
    {
      id: "c1",
      exactExcerpt: "Le tarif du transport ferroviaire augmente de 3,5 % en 2026.",
      hedging: "confirmed",
      timeframe: "future",
      numbers: [{ value: "3,5", unit: "%" }],
      publisher: "Agence Économique",
      claimType: "statistical",
      evidenceStatus: "verified",
    },
    {
      id: "c2",
      exactExcerpt: "Selon un syndicat, la fréquentation pourrait reculer de 2 % dès mars 2026.",
      hedging: "projected",
      timeframe: "future",
      numbers: [{ value: "2", unit: "%" }],
      publisher: "Agence Économique",
      claimType: "prediction",
      evidenceStatus: "verified",
    },
  ],
  summary: "Évolution tarifaire ferroviaire annoncée pour 2026.",
  persistedFacts: [],
};

const repetitiveScript: BroadcastScriptResult = {
  hooks: [
    {
      variant: "concrete_number_or_fact",
      text: "Le tarif du transport ferroviaire augmente de 3,5 % en 2026.",
    },
  ],
  selectedHookIndex: 0,
  beats: [
    {
      role: "WHAT_HAPPENED",
      onScreenHook: "Tarif ferroviaire en hausse en 2026",
      spokenText:
        "Le tarif du transport ferroviaire augmente de 3,5 % en 2026. Le tarif du transport ferroviaire concerne tous les abonnés.",
      usedClaimIds: ["c1"],
      visualCue: { subjectKeywords: ["train"], visualType: "documentary" },
    },
    {
      role: "WHY_HOW",
      onScreenHook: "Tarif ferroviaire : fréquentation estimée",
      spokenText:
        "Point de vigilance : Selon un syndicat, la fréquentation pourrait reculer de 2 % en mars 2026. Le tarif du transport ferroviaire reste au cœur du débat, « une hausse difficile à absorber ».",
      usedClaimIds: ["c2"],
      visualCue: { subjectKeywords: ["usagers"], visualType: "data_chart" },
    },
  ],
  closingSynthesis:
    "Point de vigilance : le tarif du transport ferroviaire évoluera dès 2026.",
};

test("1. featureFlags stay safe in Node/tsx without import.meta.env crashes and default external/LLM flags to false", () => {
  assert.doesNotThrow(() => readSafeClientEnv("VITE_SCRIPT_ENGINE_PASS3B_POLISH"));
  const flags = getScriptEngineFlags();
  assert.equal(flags.enableRichnessDiagnostics, true);
  assert.equal(flags.enablePass3bPolish, false);
  assert.equal(flags.enableWikipediaContextEnrichment, false);
  assert.equal(flags.enableLanguageToolCheck, false);
});

test("2. runPostPass2ScriptPipeline runs diagnostics deterministically and skips Pass 3b when flag is false", async () => {
  let polishCalls = 0;
  const offResult = await runPostPass2ScriptPipeline({
    title: "Hausse tarifaire ferroviaire",
    bodyContent: "Le tarif du transport ferroviaire augmente de 3,5 % en 2026.",
    ledger: sampleLedger,
    script: repetitiveScript,
    flags: {
      enableRichnessDiagnostics: false,
      enablePass3bPolish: false,
      enableWikipediaContextEnrichment: false,
      enableLanguageToolCheck: false,
    },
    polishGenerateFn: async () => {
      polishCalls++;
      return { data: repetitiveScript };
    },
  });

  assert.equal(polishCalls, 0);
  assert.equal(offResult.richnessReport, undefined);
  // Zero spoken "Point de vigilance" injection on fallback/pass-through path too
  assert.ok(!offResult.script.beats.some((b) => /^\s*point de vigilance/i.test(b.spokenText)));
  assert.ok(!/^\s*point de vigilance/i.test(offResult.script.closingSynthesis));

  const onDiagOnly = await runPostPass2ScriptPipeline({
    title: "Hausse tarifaire ferroviaire",
    bodyContent: "Le tarif du transport ferroviaire augmente de 3,5 % en 2026.",
    ledger: sampleLedger,
    script: repetitiveScript,
    flags: {
      enableRichnessDiagnostics: true,
      enablePass3bPolish: false,
      enableWikipediaContextEnrichment: false,
      enableLanguageToolCheck: false,
    },
  });

  assert.ok(onDiagOnly.richnessReport);
  assert.ok(onDiagOnly.richnessReport.mtld > 0);
  assert.ok(onDiagOnly.richnessReport.mattr > 0);
  assert.ok(onDiagOnly.richnessReport.kandelMoles >= 0);
  assert.ok(onDiagOnly.richnessReport.repeated3Grams.length > 0);
  assert.equal(onDiagOnly.polishOutcome.triggered, false);
});

test("3. Pass 3b polish accepts valid de-duplicated rewrite and preserves facts/quotes/hedging (with metrics output)", async () => {
  const beforeMetrics = evaluateScriptRichness(buildSlotsFromBroadcastScript(repetitiveScript));
  assert.ok(beforeMetrics);

  const validRewrite: BroadcastScriptResult = {
    hooks: [{ variant: "concrete_number_or_fact", text: "Billets de train : +3,5 % prévus en 2026." }],
    selectedHookIndex: 0,
    beats: [
      {
        role: "WHAT_HAPPENED",
        onScreenHook: "Hausses ciblées dès 2026",
        spokenText:
          "Les prix des trajets sur rail progressent de 3,5 % en 2026, une révision applicable à l'ensemble des abonnements.",
        usedClaimIds: ["c1"],
        visualCue: { subjectKeywords: ["train"], visualType: "documentary" },
      },
      {
        role: "WHY_HOW",
        onScreenHook: "Impact voyageurs estimé",
        spokenText:
          "Selon une organisation syndicale, la fréquentation pourrait reculer de 2 % dès mars 2026, évoquant « une hausse difficile à absorber ».",
        usedClaimIds: ["c2"],
        visualCue: { subjectKeywords: ["usagers"], visualType: "data_chart" },
      },
    ],
    closingSynthesis: "La nouvelle grille entrera progressivement en vigueur en 2026.",
  };

  let calls = 0;
  const result = await runPostPass2ScriptPipeline({
    title: "Hausse tarifaire ferroviaire",
    bodyContent:
      "Le tarif du transport ferroviaire augmente de 3,5 % en 2026. Selon un syndicat, la fréquentation pourrait reculer de 2 % dès mars 2026.",
    ledger: sampleLedger,
    script: repetitiveScript,
    flags: {
      enableRichnessDiagnostics: true,
      enablePass3bPolish: true,
      enableWikipediaContextEnrichment: false,
      enableLanguageToolCheck: false,
    },
    polishGenerateFn: async () => {
      calls++;
      return { data: validRewrite };
    },
  });

  assert.equal(calls, 1, "Pass 3b must be bounded to exactly 1 retry");
  assert.equal(result.polishOutcome.triggered, true);
  assert.equal(result.polishOutcome.applied, true);
  assert.ok(result.richnessReport);
  assert.ok(
    result.richnessReport.maxCrossSlotJaccard <= beforeMetrics.maxCrossSlotJaccard,
    "Expected rewritten script not to worsen cross-slot overlap"
  );
  assert.equal(result.richnessReport.factualDriftFlags.length, 0);
  assert.ok(!result.script.beats.some((b) => /point de vigilance/i.test(b.spokenText)));
});

test("4. Pass 3b polish rejects rewrites that drop hedging, alter numbers/dates, drop claim IDs, or inject spoken vigilance", async () => {
  // 4a. Drops hedging on non-confirmed claim c2
  const droppedHedging = await runPostPass2ScriptPipeline({
    title: "Hausse tarifaire ferroviaire",
    bodyContent: "Le tarif augmente de 3,5 % en 2026. La fréquentation pourrait reculer de 2 %.",
    ledger: sampleLedger,
    script: repetitiveScript,
    flags: { enablePass3bPolish: true },
    polishGenerateFn: async () => ({
      data: {
        ...repetitiveScript,
        beats: [
          repetitiveScript.beats[0],
          {
            ...repetitiveScript.beats[1],
            spokenText:
              "La fréquentation va reculer de 2 % en mars 2026, « une hausse difficile à absorber ».",
          },
        ],
      },
    }),
  });
  assert.equal(droppedHedging.polishOutcome.applied, false);
  assert.match(droppedHedging.polishOutcome.rejectedReason || "", /hedging_dropped/);

  // 4b. Alters number 3,5 -> 4,5
  const alteredNumber = await runPostPass2ScriptPipeline({
    title: "Hausse tarifaire ferroviaire",
    bodyContent: "Le tarif augmente de 3,5 % en 2026.",
    ledger: sampleLedger,
    script: repetitiveScript,
    flags: { enablePass3bPolish: true },
    polishGenerateFn: async () => ({
      data: {
        ...repetitiveScript,
        beats: [
          {
            ...repetitiveScript.beats[0],
            spokenText: "Les billets progressent de 4,5 % en 2026.",
          },
          repetitiveScript.beats[1],
        ],
      },
    }),
  });
  assert.equal(alteredNumber.polishOutcome.applied, false);
  assert.match(alteredNumber.polishOutcome.rejectedReason || "", /number_or_date_drifted/);

  // 4c. Drops claim ID c2
  const droppedClaim = await runPostPass2ScriptPipeline({
    title: "Hausse tarifaire ferroviaire",
    bodyContent: "Le tarif augmente de 3,5 % en 2026.",
    ledger: sampleLedger,
    script: repetitiveScript,
    flags: { enablePass3bPolish: true },
    polishGenerateFn: async () => ({
      data: {
        ...repetitiveScript,
        beats: [
          repetitiveScript.beats[0],
          { ...repetitiveScript.beats[1], usedClaimIds: [] },
        ],
      },
    }),
  });
  assert.equal(droppedClaim.polishOutcome.applied, false);
  assert.match(droppedClaim.polishOutcome.rejectedReason || "", /claim_id_dropped:c2/);

  // 4d. Injects spoken "Point de vigilance :"
  const injectedVigilance = await runPostPass2ScriptPipeline({
    title: "Hausse tarifaire ferroviaire",
    bodyContent: "Le tarif augmente de 3,5 % en 2026.",
    ledger: sampleLedger,
    script: repetitiveScript,
    flags: { enablePass3bPolish: true },
    polishGenerateFn: async () => ({
      data: {
        ...repetitiveScript,
        beats: [
          {
            ...repetitiveScript.beats[0],
            spokenText:
              "Point de vigilance : le tarif du transport ferroviaire augmente de 3,5 % en 2026.",
          },
          repetitiveScript.beats[1],
        ],
      },
    }),
  });
  assert.equal(injectedVigilance.polishOutcome.applied, false);
  assert.equal(injectedVigilance.polishOutcome.rejectedReason, "spoken_vigilance_injected");
});

test("5. Server Wikipedia endpoint uses safeFetch, caches, labels background_context, and respects disabled flag", async () => {
  resetScriptContextCachesForTesting();
  resetWikipediaClientCacheForTesting();

  // Client disabled flag performs zero fetch calls
  let clientFetches = 0;
  const disabledClient = await fetchFrenchWikipediaBackground("Parlement européen", {
    enabled: false,
    fetchImpl: (async () => {
      clientFetches++;
      throw new Error("should not be called");
    }) as typeof fetch,
  });
  assert.equal(disabledClient, null);
  assert.equal(clientFetches, 0);

  // Server disabled flag returns enabled: false without outbound fetch
  let serverFetches = 0;
  const disMock = createMockReqRes({ method: "GET", url: "/api/context/wikipedia?q=Parlement%20europ%C3%A9en" });
  const handledDis = await handleScriptContextRequest(disMock.req, disMock.res, {
    wikipediaEnabled: false,
    fetchImpl: (async () => {
      serverFetches++;
      throw new Error("should not be called");
    }) as typeof fetch,
  });
  assert.equal(handledDis, true);
  assert.equal(serverFetches, 0);
  assert.equal(disMock.getResult().json.enabled, false);
  assert.equal(disMock.getResult().json.sourceType, "background_context");

  // Server enabled: fetches via safeFetch with User-Agent and caches result
  let capturedUserAgent = "";
  const mockDeps = {
    wikipediaEnabled: true,
    dnsLookup: async () => [{ address: "185.15.59.224", family: 4 }],
    now: () => 1_700_000_000_000,
    fetchImpl: (async (_input: unknown, init?: RequestInit) => {
      serverFetches++;
      const headers = new Headers(init?.headers);
      capturedUserAgent = headers.get("user-agent") || "";
      return new Response(
        JSON.stringify({
          title: "Parlement européen",
          extract:
            "Le Parlement européen est l'organe parlementaire de l'Union européenne élu au suffrage universel direct.",
          content_urls: { desktop: { page: "https://fr.wikipedia.org/wiki/Parlement_europ%C3%A9en" } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch,
  };

  const first = createMockReqRes({ method: "GET", url: "/api/context/wikipedia?q=Parlement%20europ%C3%A9en" });
  await handleScriptContextRequest(first.req, first.res, mockDeps);
  const firstPayload = first.getResult().json;
  assert.equal(firstPayload.ok, true);
  assert.equal(firstPayload.cached, false);
  assert.equal(firstPayload.sourceType, "background_context");
  assert.equal(firstPayload.result.sourceType, "background_context");
  assert.match(capturedUserAgent, /AINewsStudio\/2\.0/);
  assert.equal(serverFetches, 1);

  const second = createMockReqRes({ method: "GET", url: "/api/context/wikipedia?q=Parlement%20europ%C3%A9en" });
  await handleScriptContextRequest(second.req, second.res, mockDeps);
  const secondPayload = second.getResult().json;
  assert.equal(secondPayload.cached, true);
  assert.equal(serverFetches, 1, "Second lookup must hit server TTL cache");

  // Client enabled routes strictly to /api/context/wikipedia
  let requestedUrl = "";
  const clientRes = await fetchFrenchWikipediaBackground("Parlement européen", {
    enabled: true,
    apiBase: "http://127.0.0.1:3000",
    fetchImpl: (async (url: unknown) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify(firstPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch,
  });
  assert.equal(
    requestedUrl,
    "http://127.0.0.1:3000/api/context/wikipedia?q=Parlement%20europ%C3%A9en"
  );
  assert.equal(clientRes?.sourceType, "background_context");
});

test("6. Server LanguageTool endpoint enforces loopback-only URLs and fails open when offline", async () => {
  // Rejects non-loopback URL with zero fetch
  let ltFetches = 0;
  const nonLoopback = createMockReqRes({
    method: "POST",
    url: "/api/context/languagetool",
    body: { text: "Ceci est une phrase de test." },
  });
  await handleScriptContextRequest(nonLoopback.req, nonLoopback.res, {
    languageToolUrl: "https://api.languagetool.org/v2/check",
    fetchImpl: (async () => {
      ltFetches++;
      throw new Error("must not call external host");
    }) as typeof fetch,
  });
  assert.equal(ltFetches, 0);
  assert.equal(nonLoopback.getResult().json.rejectedNonLoopback, true);
  assert.deepEqual(nonLoopback.getResult().json.issues, []);

  // Fails open when offline
  const offline = createMockReqRes({
    method: "POST",
    url: "/api/context/languagetool",
    body: { text: "Il faut monter en haut." },
  });
  await handleScriptContextRequest(offline.req, offline.res, {
    languageToolUrl: "http://127.0.0.1:18080/v2/check",
    fetchImpl: (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch,
  });
  assert.equal(offline.getResult().statusCode, 200);
  assert.deepEqual(offline.getResult().json.issues, []);

  // Browser helper respects flag false vs true and routes strictly to local API route
  let browserLtUrl = "";
  const skipped = await checkLanguageToolViaServer("Test phrase", {
    enabled: false,
    fetchImpl: (async () => {
      browserLtUrl = "called";
      return new Response("{}");
    }) as typeof fetch,
  });
  assert.deepEqual(skipped, []);
  assert.equal(browserLtUrl, "");

  const issues = await checkLanguageToolViaServer("Test phrase", {
    enabled: true,
    apiBase: "http://127.0.0.1:3000",
    fetchImpl: (async (url: unknown) => {
      browserLtUrl = String(url);
      return new Response(
        JSON.stringify({
          ok: true,
          enabled: true,
          issues: [{ ruleId: "FR_PLEONASME", message: "Pléonasme détecté.", severity: "warning" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch,
  });
  assert.equal(browserLtUrl, "http://127.0.0.1:3000/api/context/languagetool");
  assert.equal(issues.length, 1);
});

test("7. Deepened French style rules detect anglicisms, long sentences, typography spacing, accented duplicates, and stay stateless", () => {
  const sample =
    "Cette mesure impactante doit solutionner un challenge majeur dans le secteur digital: cela fait sens? Également également, il faut monter en haut.";
  const firstRun = lintFrenchTextRules(sample);
  const secondRun = lintFrenchTextRules(sample);

  assert.equal(firstRun.passed, false);
  assert.deepEqual(
    firstRun.issues.map((i) => i.ruleId),
    secondRun.issues.map((i) => i.ruleId),
    "Repeated lint calls must remain stateless without /g lastIndex flakiness"
  );
  assert.ok(firstRun.issues.some((i) => i.ruleId === "french-anglicism"));
  assert.ok(firstRun.issues.some((i) => i.ruleId === "french-typography-spacing"));
  assert.ok(firstRun.issues.some((i) => i.ruleId === "duplicate-consecutive-word"));
  assert.ok(firstRun.issues.some((i) => i.ruleId === "french-pleonasm"));

  // Long spoken sentence > 34 words
  const longSentence =
    "Aujourd'hui le ministère français de l'économie a présenté devant les députés un nouveau plan pluriannuel destiné à accompagner la transformation industrielle des régions rurales tout en réduisant sensiblement la facture énergétique des petites entreprises locales dès l'année prochaine.";
  const longReport = lintFrenchTextRules(longSentence);
  assert.ok(longReport.issues.some((i) => i.ruleId === "long-spoken-sentence"));

  // URLs and clock times must NOT trigger French typography spacing warning
  const cleanBroadcast =
    "La conférence débute à 14:30 sur https://www.info.gouv.fr/actualites et dure une heure.";
  const cleanReport = lintFrenchTextRules(cleanBroadcast);
  assert.ok(!cleanReport.issues.some((i) => i.ruleId === "french-typography-spacing"));

  // localStorage override precedence (when window.localStorage is present)
  const store = new Map<string, string>();
  const origWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    },
  };
  try {
    saveScriptEngineFlagOverrides({ enablePass3bPolish: true, enableWikipediaContextEnrichment: true });
    assert.ok(store.has(SCRIPT_ENGINE_OVERRIDES_STORAGE_KEY));
    const resolved = getScriptEngineFlags();
    assert.equal(resolved.enablePass3bPolish, true);
    assert.equal(resolved.enableWikipediaContextEnrichment, true);
    assert.equal(resolved.enableLanguageToolCheck, false);
    // Explicit override always wins over localStorage
    const explicit = getScriptEngineFlags({ enablePass3bPolish: false });
    assert.equal(explicit.enablePass3bPolish, false);
  } finally {
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  }
});

