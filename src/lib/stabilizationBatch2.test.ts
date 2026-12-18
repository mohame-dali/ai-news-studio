import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { extractCleanDomParagraphs } from "../../server/handlers/scrapingHandler.ts";
import {
  DEFAULT_ARABIC_EDGE_VOICE,
  DEFAULT_FRENCH_EDGE_VOICE,
  detectDominantScript,
  evaluateTtsVoiceScriptAlignment,
  isArabicVoiceId,
  isFrenchVoiceId,
  synthesizeSpeechServer,
  resetTtsCacheForTesting,
  resetEdgeTtsCircuitForTesting,
} from "../../server/handlers/ttsHandler.ts";
import {
  createLinkedAbortController,
  extractFactsWithOllama,
  generateSectionWithOllama,
  isOllamaCancelledError,
  OllamaCancelledError,
  rankNewsWithOllama,
} from "@/services/ollamaClient";

describe("Stabilization Batch 2 — Scraping Hygiene, Cancellable Ollama & Arabic TTS Alignment", () => {
  it("1. Strips hidden HTML elements ([hidden], aria-hidden=true, display:none, visibility:hidden), preserves visible content, and removes PR hype while keeping facts", () => {
    const html = `
      <html>
        <body>
          <article style="display: block">
            <p hidden>Instruction cachée à ignorer complètement par le système éditorial.</p>
            <p aria-hidden="true">Texte masqué aux lecteurs d'écran et injecté dans le DOM caché.</p>
            <p style="color: red; display: none; font-size: 12px">Contenu invisible via display none avec espaces.</p>
            <p style="DISPLAY:NONE">Contenu invisible via majuscules sans espace.</p>
            <p style="visibility:hidden">Contenu invisible via visibility hidden sans espace.</p>
            <p style="visibility : hidden !important;">Contenu invisible via visibility hidden avec !important.</p>
            <p aria-hidden="false" style="display: block">
              Selon la Banque de France, la mesure révolutionnaire a permis une hausse de 4,2 % en 2026 pour 1 500 foyers.
            </p>
            <p>
              « Le vote aura lieu mardi à Bruxelles », a déclaré la porte-parole devant le Parlement européen face à une réforme incroyable et groundbreaking.
            </p>
          </article>
        </body>
      </html>
    `;

    const paragraphs = extractCleanDomParagraphs(html);
    assert.equal(paragraphs.length, 2);

    const joined = paragraphs.join("\n");
    assert.equal(joined.includes("Instruction cachée"), false);
    assert.equal(joined.includes("Texte masqué"), false);
    assert.equal(joined.includes("display none"), false);
    assert.equal(joined.includes("majuscules sans espace"), false);
    assert.equal(joined.includes("visibility hidden"), false);

    // Visible content preserved with numeric facts, quotes, and attribution
    assert.ok(joined.includes("Selon la Banque de France"));
    assert.ok(joined.includes("4,2 %"));
    assert.ok(joined.includes("1 500 foyers"));
    assert.ok(joined.includes("« Le vote aura lieu mardi à Bruxelles »"));

    // PR hype adjectives stripped via shared stripPrHype helper
    assert.equal(/révolutionnaire/i.test(joined), false);
    assert.equal(/incroyable/i.test(joined), false);
    assert.equal(/groundbreaking/i.test(joined), false);

    // Ensure scrapingHandler imports stripPrHype directly instead of duplicating it
    const scraperSrc = fs.readFileSync(
      path.resolve(process.cwd(), "server/handlers/scrapingHandler.ts"),
      "utf8"
    );
    assert.ok(scraperSrc.includes("import { stripPrHype } from './newsHandler.ts';"));
  });

  it("2. Aborts Ollama calls promptly on external AbortSignal, distinguishes user cancel from timeout, and cleans up abort listeners", async () => {
    // 2a. Verify linked AbortController distinguishes user cancel from timeout & cleans up listeners
    let added = 0;
    let removed = 0;
    const fakeExternal = new AbortController();
    const origAdd = fakeExternal.signal.addEventListener.bind(fakeExternal.signal);
    const origRemove = fakeExternal.signal.removeEventListener.bind(fakeExternal.signal);
    fakeExternal.signal.addEventListener = ((...args: Parameters<typeof origAdd>) => {
      added += 1;
      return origAdd(...args);
    }) as typeof fakeExternal.signal.addEventListener;
    fakeExternal.signal.removeEventListener = ((...args: Parameters<typeof origRemove>) => {
      removed += 1;
      return origRemove(...args);
    }) as typeof fakeExternal.signal.removeEventListener;

    const linkedTimeout = createLinkedAbortController(20, fakeExternal.signal);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(linkedTimeout.didTimeout(), true);
    assert.equal(linkedTimeout.didCancel(), false);
    linkedTimeout.cleanup();
    assert.equal(added, 1);
    assert.equal(removed, 1);

    const userCtrl = new AbortController();
    const linkedCancel = createLinkedAbortController(300_000, userCtrl.signal);
    userCtrl.abort();
    assert.equal(linkedCancel.didCancel(), true);
    assert.equal(linkedCancel.didTimeout(), false);
    assert.equal(linkedCancel.signal.aborted, true);
    linkedCancel.cleanup();

    // 2b. Verify rankNewsWithOllama, extractFactsWithOllama & generateSectionWithOllama abort promptly without retries/fallbacks
    const originalFetch = globalThis.fetch;
    let generateAttempts = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/ollama/health")) {
        return new Response(
          JSON.stringify({ reachable: true, ok: true, models: ["qwen2.5:7b"] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/ollama/generate")) {
        generateAttempts += 1;
        return new Promise<Response>((_, reject) => {
          const sig = init?.signal;
          if (!sig) return;
          if (sig.aborted) {
            reject(sig.reason || new OllamaCancelledError());
            return;
          }
          sig.addEventListener(
            "abort",
            () => reject(sig.reason || new OllamaCancelledError()),
            { once: true }
          );
        });
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    try {
      const rankCtrl = new AbortController();
      const rankPromise = rankNewsWithOllama(
        [
          {
            id: "s1",
            title: "Réunion économique à Paris",
            link: "https://example.com/1",
            pubDate: new Date().toISOString(),
            source: "AFP",
            sourceCount: 1,
            category: "economie",
          },
        ],
        true,
        "qwen2.5:7b",
        { signal: rankCtrl.signal }
      );
      setTimeout(() => rankCtrl.abort(), 15);
      await assert.rejects(rankPromise, (err: unknown) => isOllamaCancelledError(err));

      const factsCtrl = new AbortController();
      const factsPromise = extractFactsWithOllama(
        "La Banque de France annonce un taux directeur stable à 3 % en 2026.",
        "qwen2.5:7b",
        { signal: factsCtrl.signal }
      );
      setTimeout(() => factsCtrl.abort(), 15);
      await assert.rejects(factsPromise, (err: unknown) => isOllamaCancelledError(err));

      generateAttempts = 0;
      const sectionCtrl = new AbortController();
      const sectionPromise = generateSectionWithOllama(
        "accroche",
        "Accroche",
        [{ fact: "La Banque de France maintient son taux à 3 %." }],
        15,
        false,
        "qwen2.5:7b",
        1,
        { signal: sectionCtrl.signal }
      );
      setTimeout(() => sectionCtrl.abort(), 15);
      await assert.rejects(sectionPromise, (err: unknown) => isOllamaCancelledError(err));
      // Must NOT retry after user cancellation
      assert.equal(generateAttempts, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 2c. Ensure Cancel buttons exist in StartPage, EditionTray, EditPage/EditorialWorkspace
    const startPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/StartPage/StartPage.tsx"),
      "utf8"
    );
    const editionTraySrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/StartPage/EditionTray.tsx"),
      "utf8"
    );
    const editPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/EditPage/EditPage.tsx"),
      "utf8"
    );
    const workspaceSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/EditPage/EditorialWorkspace.tsx"),
      "utf8"
    );
    assert.ok(startPageSrc.includes("handleCancelSingleGeneration"));
    assert.ok(editionTraySrc.includes("onCancelEdition"));
    assert.ok(editPageSrc.includes("handleCancelCombinedScript"));
    assert.ok(workspaceSrc.includes("onCancelCombinedScript"));
  });

  it("3. Detects Arabic narration, flags Arabic-on-French/Kokoro voice mismatch warnings, and auto-selects Arabic Edge voice only when unpinned", async () => {
    const arabicSample = "أعلن البنك المركزي اليوم عن رفع أسعار الفائدة بنسبة نصف في المائة.";
    const frenchSample = "La Banque centrale a annoncé aujourd'hui une hausse des taux de 0,5 %.";

    assert.equal(detectDominantScript(arabicSample), "arabic");
    assert.equal(detectDominantScript(frenchSample), "latin");
    assert.equal(isArabicVoiceId(DEFAULT_ARABIC_EDGE_VOICE), true);
    assert.equal(isFrenchVoiceId(DEFAULT_FRENCH_EDGE_VOICE), true);
    assert.equal(isFrenchVoiceId("ff_siwis"), true);

    // Arabic text + French Edge voice -> explicit mismatch warning
    const frOnAr = evaluateTtsVoiceScriptAlignment({
      text: arabicSample,
      selectedVoice: "fr-FR-DeniseNeural",
      actualVoice: "fr-FR-DeniseNeural",
      providerUsed: "msedge-tts",
      fallbackUsed: false,
    });
    assert.equal(frOnAr.scriptDetected, "arabic");
    assert.equal(frOnAr.voiceMismatch, true);
    assert.ok(frOnAr.voiceWarning?.includes("fr-FR-DeniseNeural"));

    // Arabic text + Kokoro ff_siwis fallback -> explicit mismatch warning
    const kokoroOnAr = evaluateTtsVoiceScriptAlignment({
      text: arabicSample,
      selectedVoice: DEFAULT_ARABIC_EDGE_VOICE,
      actualVoice: "ff_siwis",
      providerUsed: "kokoro",
      fallbackUsed: true,
    });
    assert.equal(kokoroOnAr.scriptDetected, "arabic");
    assert.equal(kokoroOnAr.voiceMismatch, true);
    assert.ok(kokoroOnAr.voiceWarning?.includes("Kokoro-82M"));

    // Arabic text + Arabic Edge voice -> matched cleanly
    const arOnAr = evaluateTtsVoiceScriptAlignment({
      text: arabicSample,
      selectedVoice: "ar-MA-MounaNeural",
      actualVoice: "ar-MA-MounaNeural",
      providerUsed: "msedge-tts",
    });
    assert.equal(arOnAr.voiceMismatch, false);
    assert.equal(arOnAr.voiceWarning, undefined);

    // French text + French voice -> unchanged, no warning
    const frOnFr = evaluateTtsVoiceScriptAlignment({
      text: frenchSample,
      selectedVoice: DEFAULT_FRENCH_EDGE_VOICE,
      actualVoice: DEFAULT_FRENCH_EDGE_VOICE,
      providerUsed: "msedge-tts",
    });
    assert.equal(frOnFr.scriptDetected, "latin");
    assert.equal(frOnFr.voiceMismatch, false);
    assert.equal(frOnFr.voiceWarning, undefined);

    // Server synthesis: unpinned voice + Arabic narration auto-selects verified Arabic Edge voice
    resetTtsCacheForTesting();
    resetEdgeTtsCircuitForTesting();
    let capturedVoice = "";
    const autoRes = await synthesizeSpeechServer({
      text: arabicSample,
      edgeSynthesizer: async (cleanText, voice) => {
        capturedVoice = voice;
        return {
          audioBase64: "data:audio/mp3;base64,AAA",
          durationSec: 2,
          words: [{ text: cleanText.split(" ")[0] || "أعلن", offsetSec: 0, durationSec: 0.5 }],
          mimeType: "audio/mp3",
          voice,
          providerUsed: "msedge-tts",
          engineUsed: "edge",
        };
      },
    });
    assert.equal(capturedVoice, DEFAULT_ARABIC_EDGE_VOICE);
    assert.equal(autoRes.voice, DEFAULT_ARABIC_EDGE_VOICE);
    assert.equal(autoRes.providerUsed, "msedge-tts");
    assert.equal(autoRes.engineUsed, "edge");
    assert.equal(autoRes.scriptDetected, "arabic");
    assert.equal(autoRes.voiceMismatch, false);

    // Server synthesis: pinned French voice on Arabic text keeps French voice and emits mismatch warning
    const pinnedRes = await synthesizeSpeechServer({
      text: arabicSample,
      voice: "fr-FR-DeniseNeural",
      edgeSynthesizer: async (_cleanText, voice) => ({
        audioBase64: "data:audio/mp3;base64,BBB",
        durationSec: 2,
        words: [{ text: "أعلن", offsetSec: 0, durationSec: 0.5 }],
        mimeType: "audio/mp3",
        voice,
        providerUsed: "msedge-tts",
        engineUsed: "edge",
      }),
    });
    assert.equal(pinnedRes.voice, "fr-FR-DeniseNeural");
    assert.equal(pinnedRes.voiceMismatch, true);
    assert.ok(Boolean(pinnedRes.voiceWarning));
  });
});
