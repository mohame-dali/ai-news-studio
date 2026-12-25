/**
 * AI News Studio — Pro TTS Service (Edge-TTS Microsoft Neural Voices)
 * Interacts with the Vite server proxy (/api/tts) to provide neural audio,
 * word-level timestamps, decoded AudioBuffer caching, and unified WAV concatenation.
 */

import { getDefaultTtsVoice, motionConfig } from "@/config/motionConfig";
import type {
  CustomAudioType,
  SegmentAudioAlignment,
  Tab,
  WordTimingSpan,
} from "@/types";
import { getAudioBlobRecord } from "@/lib/indexedDbStorage";
import {
  buildEstimatedAudioAlignment,
  wordCuesToTimedWords,
  wordCuesToWordTimings,
} from "@/lib/wordHighlight";
import {
  alignTimedWordsToDisplay,
  alignWordTimingsToDisplay,
  parsePronunciationText as parsePronunciationStructured,
} from "@/lib/captionTextProcessor";
import {
  type AudioBufferLike,
  type AudioBufferLookup,
  type EditionAudioCue,
  type EditionAudioTimelineResult,
  getTabCustomAudioLookupKey,
  invalidateSegmentAudioDuration,
  syncEditionAudioTimeline,
  syncManuscriptAudioTimeline,
  updateSegmentNarrationText,
} from "@/lib/manuscriptProcessor";

export {
  invalidateSegmentAudioDuration,
  syncEditionAudioTimeline,
  syncManuscriptAudioTimeline,
  updateSegmentNarrationText,
  type AudioBufferLike,
  type AudioBufferLookup,
  type EditionAudioCue,
  type EditionAudioTimelineResult,
};

export interface TtsWord {
  text: string;
  offsetSec: number;
  durationSec: number;
}

export interface TtsSpeechData {
  audioBase64: string;
  durationSec: number;
  words: TtsWord[];
  wordTimings?: WordTimingSpan[];
  alignment?: SegmentAudioAlignment;
  mimeType: string;
  voice: string;
  providerUsed?: "kokoro" | "msedge-tts" | "piper";
  engineUsed?: "edge" | "kokoro" | "piper";
  fallbackUsed?: boolean;
  fallbackReason?: string;
  edgeCircuitOpen?: boolean;
}

export interface TtsEngineErrorDetail {
  code: string;
  summary: string;
}

export class TtsUnavailableError extends Error {
  readonly degraded: boolean;
  readonly edgeCircuitOpen: boolean;
  readonly code?: string;
  readonly edgeError?: TtsEngineErrorDetail;
  readonly kokoroError?: TtsEngineErrorDetail;

  constructor(
    message: string,
    options: {
      degraded?: boolean;
      edgeCircuitOpen?: boolean;
      code?: string;
      edgeError?: TtsEngineErrorDetail;
      kokoroError?: TtsEngineErrorDetail;
    } = {}
  ) {
    super(message);
    this.name = "TtsUnavailableError";
    this.degraded = options.degraded ?? true;
    this.edgeCircuitOpen = options.edgeCircuitOpen ?? false;
    this.code = options.code;
    this.edgeError = options.edgeError;
    this.kokoroError = options.kokoroError;
  }
}

export interface TtsVoiceOption {
  id: string;
  name: string;
  label?: string;
  gender: "Female" | "Male";
  provider: "msedge-tts" | "kokoro" | "piper";
  langCode?: string;
  available: boolean;
}

export const DEFAULT_FRENCH_TTS_VOICE: string = motionConfig.tts.defaultVoice;

const LEGACY_OR_UNSPECIFIED_VOICE_IDS = new Set([
  "fr-fr-standard",
  "standard",
  "default",
  "none",
]);

function normalizeCandidateVoice(voice?: string | null): string {
  const trimmed = (voice || "").trim();
  if (!trimmed) return "";
  if (LEGACY_OR_UNSPECIFIED_VOICE_IDS.has(trimmed.toLowerCase())) {
    return "";
  }
  return trimmed;
}

export function resolveEffectiveVoice(options: {
  tabVoice?: string | null;
  manuscriptVoice?: string | null;
  configVoice?: string | null;
  fallbackVoice?: string | null;
  kokoroActive?: boolean;
} = {}): string {
  const defaultVoice = getDefaultTtsVoice(Boolean(options.kokoroActive));
  const candidates = [
    options.tabVoice,
    options.manuscriptVoice,
    options.configVoice,
    options.fallbackVoice,
  ];
  for (const candidate of candidates) {
    const clean = normalizeCandidateVoice(candidate);
    if (clean) return clean;
  }
  return defaultVoice;
}

export interface KokoroCircuitSummary {
  open: boolean;
  remainingMs: number;
  consecutiveFailures: number;
  lastErrorKind: string | null;
}

export async function fetchAvailableTtsVoices(): Promise<{
  voices: TtsVoiceOption[];
  allVoices: TtsVoiceOption[];
  piperAvailable?: boolean;
  piperConfigured?: boolean;
  piperVoice?: string | null;
  kokoroAvailable: boolean;
  kokoroConfigured?: boolean;
  kokoroCircuit?: KokoroCircuitSummary | null;
}> {
  try {
    const response = await fetch("/api/tts/voices");
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = (await response.json()) as {
      voices?: TtsVoiceOption[];
      allVoices?: TtsVoiceOption[];
      piperAvailable?: boolean;
      piperConfigured?: boolean;
      piperVoice?: string | null;
      kokoroAvailable?: boolean;
      kokoroConfigured?: boolean;
      kokoroCircuit?: KokoroCircuitSummary | null;
    };
    const voices = Array.isArray(payload.voices) ? payload.voices : [];
    const allVoices = Array.isArray(payload.allVoices) ? payload.allVoices : voices;
    return {
      voices,
      allVoices,
      piperAvailable: Boolean(payload.piperAvailable),
      piperConfigured: Boolean(payload.piperConfigured),
      piperVoice: payload.piperVoice ?? null,
      kokoroAvailable: Boolean(payload.kokoroAvailable),
      kokoroConfigured:
        typeof payload.kokoroConfigured === "boolean"
          ? payload.kokoroConfigured
          : Boolean(payload.kokoroAvailable),
      kokoroCircuit: payload.kokoroCircuit ?? null,
    };
  } catch {
    const fallback: TtsVoiceOption[] = [
      {
        id: DEFAULT_FRENCH_TTS_VOICE,
        name: "Rémy (Multilingue)",
        label: "Rémy (Multilingue)",
        gender: "Male",
        provider: "msedge-tts",
        available: true,
      },
    ];
    return {
      voices: fallback,
      allVoices: fallback,
      kokoroAvailable: false,
      kokoroConfigured: false,
      kokoroCircuit: null,
    };
  }
}

// Client-side caches: textKey -> TtsSpeechData / decoded AudioBuffer
const clientTtsCache = new Map<string, TtsSpeechData>();
const pendingRequests = new Map<string, Promise<TtsSpeechData>>();
const clientAudioBufferCache = new Map<string, AudioBuffer>();
let sharedDecodeAudioCtx: AudioContext | null = null;

// Client-side degraded-mode gate: when Edge TTS circuit is open (local Kokoro fallback),
// cap concurrent outbound /api/tts requests to 1 to avoid stampeding local synthesis.
const CLIENT_DEGRADED_COOLDOWN_MS = 60_000;
let clientEdgeCircuitOpenUntil = 0;
let clientDegradedActive = 0;
let clientDegradedMaxObserved = 0;
const clientDegradedQueue: Array<() => void> = [];

export function isClientTtsDegraded(now = Date.now()): boolean {
  return now < clientEdgeCircuitOpenUntil;
}

export function getClientTtsDegradedStats(): {
  degraded: boolean;
  openUntil: number;
  active: number;
  queued: number;
  maxObserved: number;
} {
  return {
    degraded: isClientTtsDegraded(),
    openUntil: clientEdgeCircuitOpenUntil,
    active: clientDegradedActive,
    queued: clientDegradedQueue.length,
    maxObserved: clientDegradedMaxObserved,
  };
}

export function resetClientTtsDegradedStateForTesting(): void {
  clientEdgeCircuitOpenUntil = 0;
  clientDegradedActive = 0;
  clientDegradedMaxObserved = 0;
  clientDegradedQueue.length = 0;
}

async function runWithClientDegradedLimit<T>(fn: () => Promise<T>): Promise<T> {
  if (!isClientTtsDegraded()) {
    return fn();
  }
  if (clientDegradedActive >= 1) {
    await new Promise<void>((resolve) => {
      clientDegradedQueue.push(resolve);
    });
  }
  clientDegradedActive += 1;
  if (clientDegradedActive > clientDegradedMaxObserved) {
    clientDegradedMaxObserved = clientDegradedActive;
  }
  try {
    return await fn();
  } finally {
    clientDegradedActive -= 1;
    const next = clientDegradedQueue.shift();
    if (next) next();
  }
}

function getSharedDecodeAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (sharedDecodeAudioCtx && sharedDecodeAudioCtx.state !== "closed") {
    return sharedDecodeAudioCtx;
  }
  const AudioContextClass =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioContextClass) return null;
  try {
    sharedDecodeAudioCtx = new AudioContextClass();
    return sharedDecodeAudioCtx;
  } catch {
    return null;
  }
}

export function clearClientTtsCaches(): void {
  clientTtsCache.clear();
  pendingRequests.clear();
  clientAudioBufferCache.clear();
  resetClientTtsDegradedStateForTesting();
}

export function getTtsCacheKey(text: string, voice = DEFAULT_FRENCH_TTS_VOICE): string {
  return `${voice}:::${cleanSpokenText(text)}`;
}

export function getCachedTtsSpeech(
  text: string,
  voice = DEFAULT_FRENCH_TTS_VOICE
): TtsSpeechData | null {
  const clean = cleanSpokenText(text);
  if (!clean) return null;
  return clientTtsCache.get(`${voice}:::${clean}`) ?? null;
}

export function getCachedTtsAudioBuffer(
  text: string,
  voice = DEFAULT_FRENCH_TTS_VOICE
): AudioBuffer | null {
  const clean = cleanSpokenText(text);
  if (!clean) return null;
  return clientAudioBufferCache.get(`${voice}:::${clean}`) ?? null;
}

export function setCachedTtsAudioBuffer(
  text: string,
  voice: string,
  buffer: AudioBuffer
): void {
  const clean = cleanSpokenText(text);
  if (!clean) return;
  clientAudioBufferCache.set(`${voice}:::${clean}`, buffer);
}

/**
 * Extracts and sanitizes clean speech text.
 */
export function cleanSpokenText(text: string): string {
  if (!text) return "";
  return text
    .replace(/<[^>]+>/g, " ")
    .replace(/\[\+[^\]]+\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function createTtsAbortError(): Error {
  const err = new Error("Synthèse vocale annulée.");
  err.name = "AbortError";
  return err;
}

function awaitWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createTtsAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createTtsAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Requests synthesized speech with word-level timestamps from the server proxy.
 */
export async function fetchEdgeTts(
  text: string,
  voice = DEFAULT_FRENCH_TTS_VOICE,
  timeoutMs = 30000,
  signal?: AbortSignal
): Promise<TtsSpeechData> {
  if (signal?.aborted) {
    throw createTtsAbortError();
  }
  const effectiveVoice = resolveEffectiveVoice({ fallbackVoice: voice });
  const parsed = parsePronunciationStructured(text);
  const hasHints = parsed.displayToSpokenMap.some((m) => m.hasPronunciationHint);
  const clean = cleanSpokenText(hasHints ? parsed.spokenText : text);
  if (!clean) {
    return {
      audioBase64: "",
      durationSec: 0,
      words: [],
      wordTimings: [],
      mimeType: "audio/mp3",
      voice: effectiveVoice,
    };
  }

  const cacheKey = `${effectiveVoice}:::${clean}`;
  if (clientTtsCache.has(cacheKey)) {
    return clientTtsCache.get(cacheKey)!;
  }

  // Prevent duplicate in-flight requests for the exact same text
  if (pendingRequests.has(cacheKey)) {
    return awaitWithAbortSignal(pendingRequests.get(cacheKey)!, signal);
  }

  const requestPromise = runWithClientDegradedLimit(async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (signal) {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    try {
      const response = await fetch("/api/tts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text: clean,
          voice: effectiveVoice,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        let errorPayload: {
          error?: string;
          degraded?: boolean;
          edgeCircuitOpen?: boolean;
          code?: string;
          edgeError?: TtsEngineErrorDetail;
          kokoroError?: TtsEngineErrorDetail;
        } | null = null;
        try {
          errorPayload = await response.json();
        } catch {
          errorPayload = null;
        }
        if (errorPayload?.edgeCircuitOpen) {
          clientEdgeCircuitOpenUntil = Date.now() + CLIENT_DEGRADED_COOLDOWN_MS;
        }
        if (response.status === 503 || errorPayload?.degraded) {
          throw new TtsUnavailableError(
            errorPayload?.error ||
              "Synthèse vocale indisponible : Edge TTS inaccessible et Kokoro-82M local non disponible.",
            {
              degraded: true,
              edgeCircuitOpen: Boolean(errorPayload?.edgeCircuitOpen),
              code: errorPayload?.code,
              edgeError: errorPayload?.edgeError,
              kokoroError: errorPayload?.kokoroError,
            }
          );
        }
        if (errorPayload?.error) {
          throw new TtsUnavailableError(errorPayload.error, {
            degraded: response.status >= 500,
            code: errorPayload.code || (response.status === 502 ? "TTS_INVALID_AUDIO" : `HTTP_${response.status}`),
            edgeError: errorPayload.edgeError,
            kokoroError: errorPayload.kokoroError,
          });
        }
        throw new Error(`Erreur serveur TTS (HTTP ${response.status}).`);
      }

      const data = await response.json();
      if (!data.success) {
        throw new TtsUnavailableError(data.error || "Réponse TTS invalide.", {
          degraded: Boolean(data.degraded),
          edgeCircuitOpen: Boolean(data.edgeCircuitOpen),
          code: data.code,
        });
      }
      if (data.edgeCircuitOpen) {
        clientEdgeCircuitOpenUntil = Date.now() + CLIENT_DEGRADED_COOLDOWN_MS;
      }

      const rawAudioField = typeof data.audioBase64 === "string" ? data.audioBase64.trim() : "";
      const rawBase64Body = rawAudioField.includes(",")
        ? rawAudioField.slice(rawAudioField.indexOf(",") + 1).trim()
        : rawAudioField;
      if (!rawBase64Body) {
        throw new TtsUnavailableError(
          data.error || data.fallbackReason || "La réponse TTS ne contient pas d’audio.",
          {
            degraded: true,
            edgeCircuitOpen: Boolean(data.edgeCircuitOpen),
            code: "TTS_EMPTY_AUDIO",
          }
        );
      }

      const durationSec = typeof data.durationSec === "number" ? data.durationSec : 0;
      const rawAlignment =
        data.alignment &&
        typeof data.alignment === "object" &&
        Array.isArray(data.alignment.words) &&
        typeof data.alignment.audioDuration === "number"
          ? (data.alignment as SegmentAudioAlignment)
          : undefined;
      const fallbackAlignment =
        rawAlignment ?? buildEstimatedAudioAlignment(clean, durationSec);
      const rawWords: TtsWord[] =
        Array.isArray(data.words) && data.words.length > 0
          ? data.words
          : wordCuesToTimedWords(fallbackAlignment.words);
      const rawWordTimings: WordTimingSpan[] =
        Array.isArray(data.wordTimings) && data.wordTimings.length > 0
          ? (data.wordTimings as WordTimingSpan[])
          : wordCuesToWordTimings(fallbackAlignment.words, durationSec);

      const alignedWordTimings = hasHints
        ? alignWordTimingsToDisplay(
            parsed.displayText,
            rawWordTimings.length > 0 ? rawWordTimings : rawWords,
            durationSec,
            {
              displayToSpokenMap: parsed.displayToSpokenMap,
              spokenText: parsed.spokenText,
            }
          )
        : rawWordTimings;
      const alignedWords = hasHints
        ? alignTimedWordsToDisplay(
            parsed.displayText,
            rawWords.length > 0 ? rawWords : rawWordTimings,
            durationSec,
            {
              displayToSpokenMap: parsed.displayToSpokenMap,
              spokenText: parsed.spokenText,
            }
          )
        : rawWords;
      const alignedAlignment: SegmentAudioAlignment | undefined = hasHints
        ? {
            audioDuration: durationSec > 0 ? durationSec : fallbackAlignment.audioDuration,
            alignmentSource: fallbackAlignment.alignmentSource,
            words: alignedWordTimings.map((span) => ({
              word: span.word,
              start: span.startSec,
              end: span.endSec,
              confidence: 0.9,
            })),
          }
        : fallbackAlignment;

      const speechData: TtsSpeechData = {
        audioBase64: data.audioBase64,
        durationSec,
        words: alignedWords,
        wordTimings: alignedWordTimings,
        alignment: alignedAlignment,
        mimeType: data.mimeType || "audio/mp3",
        voice: typeof data.voice === "string" && data.voice.trim() ? data.voice : voice,
        providerUsed: data.providerUsed,
        engineUsed:
          data.engineUsed ||
          (data.providerUsed === "kokoro"
            ? "kokoro"
            : data.providerUsed === "piper"
              ? "piper"
              : "edge"),
        fallbackUsed: Boolean(data.fallbackUsed),
        fallbackReason: data.fallbackReason,
        edgeCircuitOpen: Boolean(data.edgeCircuitOpen),
      };

      clientTtsCache.set(cacheKey, speechData);
      return speechData;
    } catch (err) {
      if (signal?.aborted) {
        throw createTtsAbortError();
      }
      if (err instanceof TtsUnavailableError) {
        throw err;
      }
      console.warn("[TTS Service] Failed to synthesize:", err);
      throw new Error("Échec de la génération audio (TTS)");
    } finally {
      clearTimeout(timeoutId);
      if (signal) {
        signal.removeEventListener("abort", onExternalAbort);
      }
      pendingRequests.delete(cacheKey);
    }
  });

  pendingRequests.set(cacheKey, requestPromise);
  return awaitWithAbortSignal(requestPromise, signal);
}

/**
 * Converts a base64 audio data URI to an AudioBuffer via Web Audio API.
 */
export async function decodeAudioBase64(
  audioCtx: AudioContext,
  dataUri: string
): Promise<AudioBuffer | null> {
  if (!dataUri || !dataUri.includes(",")) return null;

  try {
    const base64Content = dataUri.slice(dataUri.indexOf(",") + 1).trim();
    if (!base64Content) return null;
    const binaryStr = atob(base64Content);
    const len = binaryStr.length;
    if (len === 0) return null;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    // decodeAudioData consumes the buffer
    const arrayBuffer = bytes.buffer;
    return await audioCtx.decodeAudioData(arrayBuffer);
  } catch (err) {
    console.warn("[TTS Service] AudioBuffer decode error:", err);
    return null;
  }
}

/**
 * Decodes a TtsSpeechData clip into an AudioBuffer and caches it by spoken text + voice.
 */
export async function decodeAndCacheTtsAudioBuffer(
  spokenText: string,
  speechData: TtsSpeechData,
  audioCtx?: AudioContext | null
): Promise<AudioBuffer | null> {
  const voice = speechData.voice || DEFAULT_FRENCH_TTS_VOICE;
  const cached = getCachedTtsAudioBuffer(spokenText, voice);
  if (cached) {
    return cached;
  }
  if (!speechData.audioBase64) {
    return null;
  }
  const ctx = audioCtx || getSharedDecodeAudioContext();
  if (!ctx) {
    return null;
  }
  const buffer = await decodeAudioBase64(ctx, speechData.audioBase64);
  if (buffer) {
    setCachedTtsAudioBuffer(spokenText, voice, buffer);
  }
  return buffer;
}

export function hasCustomAudioOverride(customAudio?: CustomAudioType | null): boolean {
  return Boolean(customAudio && (customAudio.id || customAudio.src));
}

export async function resolveCustomAudioBlob(
  customAudio?: CustomAudioType | null
): Promise<{ blob: Blob; durationSec?: number } | null> {
  if (!customAudio) return null;
  if (customAudio.id) {
    const idbRecord = await getAudioBlobRecord(customAudio.id);
    if (idbRecord?.blob) {
      return {
        blob: idbRecord.blob,
        durationSec: idbRecord.durationSec || customAudio.duration,
      };
    }
  }
  if (customAudio.src && typeof fetch === "function") {
    try {
      const response = await fetch(customAudio.src);
      if (response.ok) {
        const blob = await response.blob();
        return {
          blob,
          durationSec: customAudio.duration,
        };
      }
    } catch {
      // Ignore unreachable stale object URL when IndexedDB fallback wasn't found
    }
  }
  return null;
}

export async function resolveCustomAudioToBlobAndBuffer(
  customAudio?: CustomAudioType | null,
  audioCtx?: AudioContext | null,
  customDecoder?: (arrayBuffer: ArrayBuffer, audioCtx?: AudioContext | null) => Promise<AudioBufferLike | null>
): Promise<{ blob: Blob; buffer: AudioBufferLike | null; durationSec?: number } | null> {
  const resolved = await resolveCustomAudioBlob(customAudio);
  if (!resolved) return null;

  const ctx = audioCtx || getSharedDecodeAudioContext();
  let buffer: AudioBufferLike | null = null;
  try {
    const arrayBuffer = await resolved.blob.arrayBuffer();
    if (customDecoder) {
      buffer = await customDecoder(arrayBuffer, ctx);
    } else if (ctx) {
      buffer = await ctx.decodeAudioData(arrayBuffer);
    }
  } catch (err) {
    console.warn("[TTS Service] Custom audio decode failed:", err);
  }

  return {
    blob: resolved.blob,
    buffer,
    durationSec:
      buffer && typeof buffer.duration === "number" && buffer.duration > 0
        ? buffer.duration
        : resolved.durationSec,
  };
}

/**
 * Resolves per-segment and per-tab AudioBuffers across all edition tabs, prioritizing
 * user-recorded custom voiceovers (`tab.customAudio` / `segment.customAudio`) over Edge-TTS.
 */
export async function resolveEditionTtsAudioBuffers(
  tabs: Tab[],
  options: {
    voice?: string;
    audioCtx?: AudioContext | null;
    fetcher?: (text: string, voice: string) => Promise<TtsSpeechData>;
    decoder?: (audioCtx: AudioContext, dataUri: string) => Promise<AudioBuffer | null>;
    customAudioBufferResolver?: (
      customAudio: CustomAudioType,
      audioCtx?: AudioContext | null
    ) => Promise<AudioBufferLike | null>;
  } = {}
): Promise<{
  audioBuffersBySegmentId: Record<string, AudioBufferLike>;
  wordsBySegmentId: Record<string, TtsWord[]>;
}> {
  const defaultVoice = resolveEffectiveVoice({ configVoice: options.voice });
  const fetcher = options.fetcher || fetchEdgeTts;
  const audioBuffersBySegmentId: Record<string, AudioBufferLike> = {};
  const wordsBySegmentId: Record<string, TtsWord[]> = {};

  for (let tabIndex = 0; tabIndex < tabs.length; tabIndex++) {
    const tab = tabs[tabIndex];
    const tabVoice = resolveEffectiveVoice({
      tabVoice: tab?.voice,
      manuscriptVoice: tab?.manuscript?.meta?.voice,
      configVoice: defaultVoice,
    });
    const tabCustomAudio = tab?.customAudio || tab?.manuscript?.meta?.customAudio;
    const hasTabOverride = hasCustomAudioOverride(tabCustomAudio);

    if (hasTabOverride && tabCustomAudio) {
      let tabBuf: AudioBufferLike | null = null;
      if (options.customAudioBufferResolver) {
        tabBuf = await options.customAudioBufferResolver(tabCustomAudio, options.audioCtx);
      } else {
        const resolvedCustom = await resolveCustomAudioToBlobAndBuffer(
          tabCustomAudio,
          options.audioCtx
        );
        tabBuf = resolvedCustom?.buffer ?? null;
      }
      if (tabBuf) {
        audioBuffersBySegmentId[getTabCustomAudioLookupKey(tabIndex)] = tabBuf;
      }
    }

    const segments = tab?.manuscript?.segments || [];
    for (let segIndex = 0; segIndex < segments.length; segIndex++) {
      const seg = segments[segIndex];
      const segId = String(seg?.id ?? `tab-${tabIndex}-seg-${segIndex}`);
      const scopedKey = `${tabIndex}:${segId}`;

      if (hasCustomAudioOverride(seg?.customAudio)) {
        const segCustom = seg.customAudio!;
        let segBuf: AudioBufferLike | null = null;
        if (options.customAudioBufferResolver) {
          segBuf = await options.customAudioBufferResolver(segCustom, options.audioCtx);
        } else {
          const resolvedSeg = await resolveCustomAudioToBlobAndBuffer(
            segCustom,
            options.audioCtx
          );
          segBuf = resolvedSeg?.buffer ?? null;
        }
        if (segBuf) {
          audioBuffersBySegmentId[scopedKey] = segBuf;
          audioBuffersBySegmentId[segId] = segBuf;
        }
        continue;
      }

      // Skip TTS synthesis when the parent tab has an active custom voiceover recording
      if (hasTabOverride) {
        continue;
      }

      const rawText = seg?.text || seg?.texts?.[0]?.displayText || "";
      const parsed = parsePronunciationStructured(rawText);
      const clean = cleanSpokenText(parsed.spokenText);
      if (!clean) continue;

      const speechData = await fetcher(clean, tabVoice);

      let buffer = getCachedTtsAudioBuffer(clean, tabVoice);
      if (!buffer && speechData.audioBase64) {
        if (options.decoder && options.audioCtx) {
          buffer = await options.decoder(options.audioCtx, speechData.audioBase64);
          if (buffer) setCachedTtsAudioBuffer(clean, tabVoice, buffer);
        } else {
          buffer = await decodeAndCacheTtsAudioBuffer(
            clean,
            { ...speechData, voice: tabVoice },
            options.audioCtx
          );
        }
      }

      const effectiveDuration =
        buffer && buffer.duration > 0 ? buffer.duration : speechData.durationSec || 0;
      const alignedWords = alignTimedWordsToDisplay(
        parsed.displayText,
        speechData.words,
        effectiveDuration,
        {
          displayToSpokenMap: parsed.displayToSpokenMap,
          spokenText: parsed.spokenText,
        }
      );
      wordsBySegmentId[scopedKey] = alignedWords;
      wordsBySegmentId[segId] = alignedWords;

      if (buffer) {
        audioBuffersBySegmentId[scopedKey] = buffer;
        audioBuffersBySegmentId[segId] = buffer;
      }
    }
  }

  return { audioBuffersBySegmentId, wordsBySegmentId };
}

function resampleChannel(
  input: Float32Array,
  fromRate: number,
  toRate: number,
  targetLength: number
): Float32Array {
  if (fromRate === toRate && input.length === targetLength) {
    return input;
  }
  const output = new Float32Array(targetLength);
  if (input.length === 0 || targetLength === 0) return output;
  const ratio = (input.length - 1) / Math.max(1, targetLength - 1);
  for (let i = 0; i < targetLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[idx] ?? 0;
    const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0;
    output[i] = s0 + (s1 - s0) * frac;
  }
  return output;
}

/**
 * Concatenates synchronized cue AudioBuffers in exact cue order into a single
 * 16-bit PCM WAV Blob without triggering any duplicate TTS synthesis.
 */
export function concatenateCueAudioBuffersToWavBlob(
  cues: EditionAudioCue[]
): {
  blob: Blob;
  totalDuration: number;
  sampleRate: number;
  numberOfChannels: number;
  totalSamples: number;
} {
  const bufferedCues = cues.filter((c) => c.audioBuffer && typeof c.audioBuffer.getChannelData === "function");
  const sampleRate = bufferedCues[0]?.audioBuffer?.sampleRate || 24000;
  const numberOfChannels = Math.max(
    1,
    ...bufferedCues.map((c) => c.audioBuffer?.numberOfChannels || 1)
  );

  const segmentsPcm: Float32Array[][] = [];
  let totalSamples = 0;

  for (const cue of cues) {
    const buf = cue.audioBuffer;
    if (buf && typeof buf.getChannelData === "function") {
      const srcRate = buf.sampleRate || sampleRate;
      const srcChannels = Math.max(1, buf.numberOfChannels || 1);
      const srcLength = buf.length ?? Math.round(buf.duration * srcRate);
      const targetLen =
        srcRate === sampleRate
          ? srcLength
          : Math.max(1, Math.round((srcLength / srcRate) * sampleRate));

      const chArrays: Float32Array[] = [];
      for (let ch = 0; ch < numberOfChannels; ch++) {
        const srcCh = Math.min(ch, srcChannels - 1);
        const raw = buf.getChannelData(srcCh);
        chArrays.push(
          srcRate === sampleRate && raw.length === targetLen
            ? raw
            : resampleChannel(raw, srcRate, sampleRate, targetLen)
        );
      }
      segmentsPcm.push(chArrays);
      totalSamples += targetLen;
    } else if (cue.duration > 0) {
      const silentLen = Math.max(1, Math.round(cue.duration * sampleRate));
      const chArrays = Array.from(
        { length: numberOfChannels },
        () => new Float32Array(silentLen)
      );
      segmentsPcm.push(chArrays);
      totalSamples += silentLen;
    }
  }

  const dataByteLength = totalSamples * numberOfChannels * 2;
  const wavBuffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(wavBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numberOfChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numberOfChannels * 2, true);
  view.setUint16(32, numberOfChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataByteLength, true);

  let byteOffset = 44;
  for (const chArrays of segmentsPcm) {
    const segLen = chArrays[0]?.length || 0;
    for (let i = 0; i < segLen; i++) {
      for (let ch = 0; ch < numberOfChannels; ch++) {
        const sample = Math.max(-1, Math.min(1, chArrays[ch][i] || 0));
        const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        view.setInt16(byteOffset, Math.round(int16), true);
        byteOffset += 2;
      }
    }
  }

  return {
    blob: new Blob([wavBuffer], { type: "audio/wav" }),
    totalDuration: totalSamples / sampleRate,
    sampleRate,
    numberOfChannels,
    totalSamples,
  };
}

/**
 * Builds an audio-only track by resolving per-segment AudioBuffers (cache-first,
 * zero full-script synthesis), synchronizing the edition timeline, and
 * concatenating the AudioBuffers in exact cue order.
 */
export async function buildSynchronizedAudioOnlyExport(
  tabs: Tab[],
  options: {
    voice?: string;
    audioBuffersBySegmentId?: AudioBufferLookup;
    audioCtx?: AudioContext | null;
    fetcher?: (text: string, voice: string) => Promise<TtsSpeechData>;
    decoder?: (audioCtx: AudioContext, dataUri: string) => Promise<AudioBuffer | null>;
    customAudioBufferResolver?: (
      customAudio: CustomAudioType,
      audioCtx?: AudioContext | null
    ) => Promise<AudioBufferLike | null>;
  } = {}
): Promise<{
  synced: EditionAudioTimelineResult;
  wav: ReturnType<typeof concatenateCueAudioBuffersToWavBlob>;
}> {
  let buffers = options.audioBuffersBySegmentId;
  if (!buffers) {
    const resolved = await resolveEditionTtsAudioBuffers(tabs, {
      voice: options.voice,
      audioCtx: options.audioCtx,
      fetcher: options.fetcher,
      decoder: options.decoder,
      customAudioBufferResolver: options.customAudioBufferResolver,
    });
    buffers = resolved.audioBuffersBySegmentId;
  }

  const synced = syncEditionAudioTimeline(tabs, buffers);
  const hasAnyAudio = synced.cues.some((cue) => cue.audioBuffer !== null);
  if (!hasAnyAudio) {
    throw new Error("Aucun texte ou enregistrement vocal disponible pour générer la piste audio.");
  }

  const wav = concatenateCueAudioBuffersToWavBlob(synced.cues);
  return { synced, wav };
}
