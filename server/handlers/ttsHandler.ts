import type { IncomingMessage, ServerResponse } from 'node:http';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { URL } from 'node:url';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { loadEnvFiles } from '../env.ts';

export interface TtsWord {
  text: string;
  offsetSec: number;
  durationSec: number;
}

export interface TtsVoiceOption {
  id: string;
  name: string;
  label: string;
  gender: 'Female' | 'Male';
  provider: 'msedge-tts' | 'kokoro';
  langCode?: string;
  available: boolean;
}

export interface TtsCacheEntry {
  audioBase64: string;
  durationSec: number;
  words: TtsWord[];
  mimeType: string;
  voice: string;
  providerUsed: 'msedge-tts' | 'kokoro';
  fallbackUsed?: boolean;
  fallbackReason?: string;
}

export interface KokoroAvailability {
  available: boolean;
  mode: 'http' | 'python' | 'none';
  defaultVoice: 'ff_siwis';
}

const EDGE_VOICES: TtsVoiceOption[] = [
  {
    id: 'fr-FR-RemyMultilingualNeural',
    name: 'Rémy (Multilingue)',
    label: 'Rémy (Multilingue)',
    gender: 'Male',
    provider: 'msedge-tts',
    available: true,
  },
  {
    id: 'fr-FR-DeniseNeural',
    name: 'Denise (Française - Naturelle)',
    label: 'Denise (Française - Naturelle)',
    gender: 'Female',
    provider: 'msedge-tts',
    available: true,
  },
  {
    id: 'fr-FR-HenriNeural',
    name: 'Henri (Français - Posé)',
    label: 'Henri (Français - Posé)',
    gender: 'Male',
    provider: 'msedge-tts',
    available: true,
  },
  {
    id: 'fr-FR-EloiseNeural',
    name: 'Eloise (Française - Dynamique)',
    label: 'Eloise (Française - Dynamique)',
    gender: 'Female',
    provider: 'msedge-tts',
    available: true,
  },
];

const KOKORO_VOICE_OPTION: TtsVoiceOption = {
  id: 'ff_siwis',
  name: 'Siwis (Française - Kokoro 82M locale)',
  label: 'Siwis (Française - Kokoro 82M locale)',
  gender: 'Female',
  provider: 'kokoro',
  langCode: 'f',
  available: false,
};

const KOKORO_PYTHON_SCRIPT = `
import base64
import io
import json
import sys
import wave
import numpy as np

def main():
    raw = sys.stdin.read()
    payload = json.loads(raw or "{}")
    text = (payload.get("text") or "").strip()
    voice = payload.get("voice") or "ff_siwis"
    lang_code = payload.get("lang_code") or "f"
    if not text:
        sys.exit(1)
    from kokoro import KPipeline
    pipeline = KPipeline(lang_code=lang_code)
    chunks = []
    for _, _, audio in pipeline(text, voice=voice, speed=1.0):
        chunks.append(np.asarray(audio, dtype=np.float32))
    if not chunks:
        sys.exit(2)
    pcm = np.clip(np.concatenate(chunks), -1.0, 1.0)
    int16 = (pcm * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(24000)
        wf.writeframes(int16.tobytes())
    sys.stdout.write(base64.b64encode(buf.getvalue()).decode("ascii"))

if __name__ == "__main__":
    main()
`.trim();

const ttsCache = new Map<string, TtsCacheEntry>();

export function resetTtsCacheForTesting(): void {
  ttsCache.clear();
}

const DEFAULT_EDGE_VOICE = 'fr-FR-RemyMultilingualNeural';
const DEFAULT_KOKORO_VOICE = 'ff_siwis';
const KNOWN_KOKORO_VOICES = new Set(['ff_siwis']);
const KNOWN_EDGE_VOICE_MAP = new Map(
  EDGE_VOICES.map((v) => [v.id.toLowerCase(), v.id])
);

export function isKokoroVoiceId(voice?: string | null): boolean {
  const clean = (voice || '').trim().toLowerCase();
  return clean === 'ff_siwis' || clean === 'kokoro' || clean.startsWith('kokoro:');
}

export function normalizeKokoroVoiceId(voice?: string | null): string {
  const clean = (voice || '').trim();
  if (!clean) return DEFAULT_KOKORO_VOICE;
  const stripped = clean.toLowerCase().startsWith('kokoro:')
    ? clean.slice('kokoro:'.length).trim()
    : clean;
  const normalized = stripped.toLowerCase();
  if (!normalized || normalized === 'kokoro') {
    return DEFAULT_KOKORO_VOICE;
  }
  return KNOWN_KOKORO_VOICES.has(normalized) ? normalized : DEFAULT_KOKORO_VOICE;
}

export function normalizeEdgeVoiceId(voice?: string | null): string {
  const clean = (voice || '').trim();
  if (!clean) return DEFAULT_EDGE_VOICE;
  const matched = KNOWN_EDGE_VOICE_MAP.get(clean.toLowerCase());
  return matched || DEFAULT_EDGE_VOICE;
}

function cleanTextForTts(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[\+[^\]]+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseWavDurationSeconds(wavBuffer: Buffer): number {
  if (!wavBuffer || wavBuffer.length < 44) return 0;
  if (
    wavBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
    wavBuffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    return 0;
  }

  let offset = 12;
  let byteRate = 0;
  let sampleRate = 24000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataSize = 0;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && dataStart + 16 <= wavBuffer.length) {
      channels = wavBuffer.readUInt16LE(dataStart + 2) || 1;
      sampleRate = wavBuffer.readUInt32LE(dataStart + 4) || 24000;
      byteRate = wavBuffer.readUInt32LE(dataStart + 8);
      bitsPerSample = wavBuffer.readUInt16LE(dataStart + 14) || 16;
      if (!byteRate) {
        byteRate = sampleRate * channels * (bitsPerSample / 8);
      }
    } else if (chunkId === 'data') {
      dataSize = Math.min(chunkSize, Math.max(0, wavBuffer.length - dataStart));
      break;
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  if (dataSize > 0 && byteRate > 0) {
    return Math.round((dataSize / byteRate) * 1000) / 1000;
  }
  return 0;
}

export function estimateWordTimings(text: string, totalDurationSec: number): TtsWord[] {
  const tokens = text
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0 || totalDurationSec <= 0) return [];

  const weights = tokens.map((tok) => Math.max(2, tok.replace(/[^a-zA-Z0-9À-ÿ]/g, '').length));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0) || tokens.length;

  const words: TtsWord[] = [];
  let cursor = 0;
  tokens.forEach((tok, idx) => {
    const share = (weights[idx] / totalWeight) * totalDurationSec;
    const durationSec = Math.max(0.05, Math.round(share * 1000) / 1000);
    words.push({
      text: tok,
      offsetSec: Math.round(cursor * 1000) / 1000,
      durationSec,
    });
    cursor += share;
  });
  return words;
}

function getKokoroEnvConfig(): { ttsUrl?: string; pythonPath?: string } {
  loadEnvFiles();
  return {
    ttsUrl: process.env.KOKORO_TTS_URL?.trim() || undefined,
    pythonPath: process.env.KOKORO_PYTHON_PATH?.trim() || undefined,
  };
}

function validateSafeLocalEndpoint(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocole Kokoro TTS non autorisé.');
  }
  return parsed;
}

function sanitizeLocalServiceError(err: unknown, secrets: Array<string | undefined>): string {
  let msg = err instanceof Error ? err.message : String(err);
  for (const s of secrets) {
    if (!s) continue;
    msg = msg.split(s).join('[LOCAL_ENGINE]');
  }
  return msg;
}

export async function probeKokoroAvailability(options: {
  fetchImpl?: typeof fetch;
  existsSyncImpl?: (p: string) => boolean;
} = {}): Promise<KokoroAvailability> {
  const { ttsUrl, pythonPath } = getKokoroEnvConfig();
  const fetchFn = options.fetchImpl || fetch;
  const existsFn = options.existsSyncImpl || fs.existsSync;

  if (ttsUrl) {
    try {
      const parsed = validateSafeLocalEndpoint(ttsUrl);
      const baseOrigin = `${parsed.protocol}//${parsed.host}`;
      const probeUrls = parsed.pathname && parsed.pathname !== '/'
        ? [parsed.toString(), `${baseOrigin}/health`]
        : [`${baseOrigin}/health`, `${baseOrigin}/v1/audio/models`];

      for (const probeUrl of probeUrls) {
        try {
          const res = await fetchFn(probeUrl, {
            method: 'GET',
            signal: AbortSignal.timeout(1200),
          });
          if (res.ok || res.status === 405) {
            return { available: true, mode: 'http', defaultVoice: 'ff_siwis' };
          }
        } catch {
          // Try next probe candidate
        }
      }
    } catch {
      // Invalid URL or unreachable
    }
  }

  if (pythonPath) {
    try {
      if (existsFn(pythonPath)) {
        return { available: true, mode: 'python', defaultVoice: 'ff_siwis' };
      }
    } catch {
      // ignore
    }
  }

  return { available: false, mode: 'none', defaultVoice: 'ff_siwis' };
}

export function runKokoroPythonSubprocess(
  pythonPath: string,
  text: string,
  voice: string
): Promise<Buffer> {
  const normalizedVoice = normalizeKokoroVoiceId(voice);
  return new Promise((resolve, reject) => {
    const child = execFile(
      pythonPath,
      ['-c', KOKORO_PYTHON_SCRIPT],
      {
        shell: false,
        timeout: 45000,
        maxBuffer: 25 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const stderrText = sanitizeLocalServiceError(
          (typeof stderr === 'string' ? stderr : String(stderr || '')).trim(),
          [pythonPath]
        );
        if (error) {
          const rawCode = (error as NodeJS.ErrnoException & { code?: number | string }).code;
          const exitCode = rawCode !== undefined ? String(rawCode) : 'non-zero';
          const missingEspeak = /espeak(?:-ng)?/i.test(stderrText);
          if (stderrText) {
            console.warn(
              `[Kokoro-TTS] Python stderr (exit=${exitCode}${missingEspeak ? ', espeak-ng unavailable' : ''}): ${stderrText}`
            );
          } else {
            console.warn(`[Kokoro-TTS] Python exited with code=${exitCode}`);
          }
          const detail = missingEspeak
            ? 'espeak-ng introuvable ou indisponible'
            : stderrText
              ? stderrText.slice(0, 240)
              : sanitizeLocalServiceError(error.message, [pythonPath]);
          reject(new Error(`Sous-processus Kokoro échoué (code=${exitCode}) : ${detail}`));
          return;
        }
        const b64 = (stdout || '').trim();
        if (!b64) {
          if (stderrText) {
            console.warn(`[Kokoro-TTS] Python empty stdout; stderr: ${stderrText}`);
          }
          reject(new Error('Sortie Kokoro Python vide.'));
          return;
        }
        try {
          const wavBuf = Buffer.from(b64, 'base64');
          resolve(wavBuf);
        } catch {
          reject(new Error('Décodage WAV Kokoro impossible.'));
        }
      }
    );
    if (child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE if Python exits immediately (e.g. missing espeak-ng or module)
      });
      child.stdin.write(JSON.stringify({ text, voice: normalizedVoice, lang_code: 'f' }));
      child.stdin.end();
    }
  });
}

async function synthesizeWithKokoro(
  cleanText: string,
  requestedVoice: string,
  options: {
    fetchImpl?: typeof fetch;
    pythonRunner?: (pythonPath: string, text: string, voice: string) => Promise<Buffer>;
  } = {}
): Promise<TtsCacheEntry> {
  const { ttsUrl, pythonPath } = getKokoroEnvConfig();
  const voice = normalizeKokoroVoiceId(requestedVoice);
  const fetchFn = options.fetchImpl || fetch;
  const runPy = options.pythonRunner || runKokoroPythonSubprocess;

  if (ttsUrl) {
    const parsed = validateSafeLocalEndpoint(ttsUrl);
    const endpoint =
      parsed.pathname && parsed.pathname !== '/'
        ? parsed.toString()
        : `${parsed.protocol}//${parsed.host}/v1/audio/speech`;

    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'audio/wav, application/json',
      },
      body: JSON.stringify({
        model: 'kokoro',
        input: cleanText,
        text: cleanText,
        voice,
        lang_code: 'f',
        response_format: 'wav',
      }),
      signal: AbortSignal.timeout(25000),
    });

    if (!response.ok) {
      throw new Error(`Kokoro HTTP ${response.status}`);
    }

    const contentType = response.headers.get('content-type') || '';
    let wavBuffer: Buffer;
    let explicitDuration = 0;

    if (contentType.includes('application/json')) {
      const json = (await response.json()) as {
        audioBase64?: string;
        audio_base64?: string;
        durationSec?: number;
      };
      const rawB64 = (json.audioBase64 || json.audio_base64 || '').replace(/^data:[^;]+;base64,/, '');
      if (!rawB64) {
        throw new Error('Réponse JSON Kokoro sans audio.');
      }
      wavBuffer = Buffer.from(rawB64, 'base64');
      explicitDuration = typeof json.durationSec === 'number' ? json.durationSec : 0;
    } else {
      const ab = await response.arrayBuffer();
      wavBuffer = Buffer.from(ab);
    }

    if (wavBuffer.length < 44) {
      throw new Error('Flux WAV Kokoro invalide ou vide.');
    }

    const parsedDuration = parseWavDurationSeconds(wavBuffer);
    const durationSec =
      explicitDuration > 0
        ? explicitDuration
        : parsedDuration > 0
          ? parsedDuration
          : Math.max(1, Math.round((wavBuffer.length / 48000) * 100) / 100);

    return {
      audioBase64: `data:audio/wav;base64,${wavBuffer.toString('base64')}`,
      durationSec: Math.round(durationSec * 100) / 100,
      words: estimateWordTimings(cleanText, durationSec),
      mimeType: 'audio/wav',
      voice,
      providerUsed: 'kokoro',
      fallbackUsed: false,
    };
  }

  if (pythonPath) {
    const wavBuffer = await runPy(pythonPath, cleanText, voice);
    const parsedDuration = parseWavDurationSeconds(wavBuffer);
    const durationSec =
      parsedDuration > 0
        ? parsedDuration
        : Math.max(1, Math.round((wavBuffer.length / 48000) * 100) / 100);

    return {
      audioBase64: `data:audio/wav;base64,${wavBuffer.toString('base64')}`,
      durationSec: Math.round(durationSec * 100) / 100,
      words: estimateWordTimings(cleanText, durationSec),
      mimeType: 'audio/wav',
      voice,
      providerUsed: 'kokoro',
      fallbackUsed: false,
    };
  }

  throw new Error('Aucun moteur local Kokoro-82M configuré.');
}

async function synthesizeWithEdgeTts(
  cleanText: string,
  voice: string
): Promise<TtsCacheEntry> {
  const effectiveEdgeVoice = normalizeEdgeVoiceId(voice);
  const tts = new MsEdgeTTS();
  await tts.setMetadata(effectiveEdgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, {
    wordBoundaryEnabled: true,
    sentenceBoundaryEnabled: true,
  });

  const resStream = await tts.toStream(cleanText);
  const audioChunks: Buffer[] = [];
  const words: TtsWord[] = [];
  let maxTimeSec = 0;

  if (resStream.metadataStream) {
    resStream.metadataStream.on('data', (chunk) => {
      try {
        const parsed = JSON.parse(chunk.toString('utf-8'));
        for (const item of parsed.Metadata || []) {
          if (item.Type === 'WordBoundary' && item.Data) {
            const offsetSec = (item.Data.Offset || 0) / 10000000;
            const durationSec = (item.Data.Duration || 0) / 10000000;
            const wordText = item.Data.text?.Text || '';
            words.push({
              text: wordText,
              offsetSec: Math.round(offsetSec * 1000) / 1000,
              durationSec: Math.round(durationSec * 1000) / 1000,
            });
            const endSec = offsetSec + durationSec;
            if (endSec > maxTimeSec) maxTimeSec = endSec;
          } else if (item.Type === 'SentenceBoundary' && item.Data) {
            const sEnd = ((item.Data.Offset || 0) + (item.Data.Duration || 0)) / 10000000;
            if (sEnd > maxTimeSec) maxTimeSec = sEnd;
          }
        }
      } catch {
        // Ignore transient parsing errors on chunks
      }
    });
  }

  resStream.audioStream.on('data', (chunk: Buffer) => {
    audioChunks.push(chunk);
  });

  await Promise.all([
    new Promise<void>((resolve, reject) => {
      resStream.audioStream.on('end', () => resolve());
      resStream.audioStream.on('error', reject);
    }),
    resStream.metadataStream
      ? new Promise<void>((resolve) => {
          resStream.metadataStream!.on('close', () => resolve());
          resStream.metadataStream!.on('end', () => resolve());
          resStream.metadataStream!.on('error', () => resolve());
        })
      : Promise.resolve(),
  ]);

  const totalBuffer = Buffer.concat(audioChunks);
  const audioBase64 = `data:audio/mp3;base64,${totalBuffer.toString('base64')}`;

  let durationSec = maxTimeSec;
  if (durationSec <= 0) {
    durationSec = Math.max(1, Math.round((totalBuffer.length / 6000) * 10) / 10);
  }

  return {
    audioBase64,
    durationSec: Math.round(durationSec * 100) / 100,
    words,
    mimeType: 'audio/mp3',
    voice: effectiveEdgeVoice,
    providerUsed: 'msedge-tts',
    fallbackUsed: false,
  };
}

export async function synthesizeSpeechServer(options: {
  text: string;
  voice?: string;
  fetchImpl?: typeof fetch;
  pythonRunner?: (pythonPath: string, text: string, voice: string) => Promise<Buffer>;
  edgeSynthesizer?: (cleanText: string, voice: string) => Promise<TtsCacheEntry>;
}): Promise<TtsCacheEntry & { fromCache?: boolean }> {
  const cleanText = cleanTextForTts(options.text || '');
  const rawVoice = (options.voice || '').trim();
  const useKokoro = isKokoroVoiceId(rawVoice);
  const canonicalVoice = useKokoro
    ? normalizeKokoroVoiceId(rawVoice)
    : normalizeEdgeVoiceId(rawVoice);

  if (!cleanText) {
    return {
      audioBase64: '',
      durationSec: 0,
      words: [],
      mimeType: useKokoro ? 'audio/wav' : 'audio/mp3',
      voice: canonicalVoice,
      providerUsed: useKokoro ? 'kokoro' : 'msedge-tts',
    };
  }

  const cacheKey = `${canonicalVoice}:${cleanText}`;
  const cached = ttsCache.get(cacheKey);
  if (cached) {
    return { ...cached, fromCache: true };
  }

  const edgeFn = options.edgeSynthesizer || synthesizeWithEdgeTts;
  const { ttsUrl, pythonPath } = getKokoroEnvConfig();

  let resultPayload: TtsCacheEntry;
  if (useKokoro) {
    try {
      resultPayload = await synthesizeWithKokoro(cleanText, canonicalVoice, {
        fetchImpl: options.fetchImpl,
        pythonRunner: options.pythonRunner,
      });
    } catch (kokoroErr) {
      const safeReason = sanitizeLocalServiceError(kokoroErr, [ttsUrl, pythonPath]);
      console.warn(
        `[Kokoro-TTS] Unavailable (${safeReason}), falling back to Edge-TTS (${DEFAULT_EDGE_VOICE}).`
      );
      const fallback = await edgeFn(cleanText, DEFAULT_EDGE_VOICE);
      resultPayload = {
        ...fallback,
        voice: normalizeEdgeVoiceId(fallback.voice),
        providerUsed: 'msedge-tts',
        fallbackUsed: true,
        fallbackReason: 'Kokoro-82M indisponible localement, repli Edge-TTS effectué.',
      };
    }
  } else {
    resultPayload = await edgeFn(cleanText, canonicalVoice);
  }

  if (ttsCache.size > 150) {
    const firstKey = ttsCache.keys().next().value;
    if (firstKey) ttsCache.delete(firstKey);
  }
  ttsCache.set(cacheKey, resultPayload);

  return resultPayload;
}

function readJsonBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let bodyStr = '';
    req.on('data', (chunk) => {
      bodyStr += chunk.toString();
      if (bodyStr.length > 512 * 1024) {
        reject(new Error('Requête TTS trop volumineuse.'));
      }
    });
    req.on('end', () => resolve(bodyStr));
    req.on('error', reject);
  });
}

export async function handleTtsRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  if (!req.url) return false;
  const fullUrl = new URL(req.url, 'http://127.0.0.1:3000');

  if (fullUrl.pathname === '/api/tts/health' && req.method === 'GET') {
    const kokoro = await probeKokoroAvailability();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        status: 'ok',
        provider: 'msedge-tts',
        defaultVoice: DEFAULT_EDGE_VOICE,
        kokoro,
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/tts/voices' && req.method === 'GET') {
    const kokoro = await probeKokoroAvailability();
    const kokoroOption: TtsVoiceOption = {
      ...KOKORO_VOICE_OPTION,
      available: kokoro.available,
    };
    const voices = kokoro.available ? [...EDGE_VOICES, kokoroOption] : [...EDGE_VOICES];
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        defaultVoice: DEFAULT_EDGE_VOICE,
        voices,
        allVoices: [...EDGE_VOICES, kokoroOption],
        kokoroAvailable: kokoro.available,
        kokoroMode: kokoro.mode,
      })
    );
    return true;
  }

  if (fullUrl.pathname === '/api/tts') {
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, error: 'Méthode non autorisée. Utilisez POST.' }));
      return true;
    }

    try {
      const bodyStr = await readJsonBody(req);
      let parsedBody: { text?: string; voice?: string; rate?: string | number } = {};
      if (bodyStr) {
        try {
          parsedBody = JSON.parse(bodyStr);
        } catch {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: 'JSON de requête invalide.' }));
          return true;
        }
      }

      const resultPayload = await synthesizeSpeechServer({
        text: parsedBody.text || '',
        voice: parsedBody.voice,
      });

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, ...resultPayload }));
    } catch (err: unknown) {
      const { ttsUrl, pythonPath } = getKokoroEnvConfig();
      const safeMsg = sanitizeLocalServiceError(err, [ttsUrl, pythonPath]);
      console.error('[TTS Handler] Synthesis error:', safeMsg);
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: false,
          error: `Erreur TTS : ${safeMsg}`,
        })
      );
    }

    return true;
  }

  return false;
}
