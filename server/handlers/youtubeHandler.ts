import type { IncomingMessage, ServerResponse } from 'node:http';
import { URL } from 'node:url';
import { loadEnvFiles } from '../env.ts';
import {
  BadJsonBodyError,
  PayloadTooLargeError,
  enforcePerIpRateLimit,
  getConfiguredHourlyQuota,
  readBoundedBuffer,
  readBoundedJsonBody,
  requireStudioAccessAuth,
  sendJsonError,
} from '../security.ts';
import {
  type WhisperCommandRunner,
  YouTubeValidationError,
  discoverYouTubeResearchVideos,
  getWhisperConfig,
  getYouTubeQuotaStatus,
  isLocalWhisperAvailable,
  parseSrtTranscript,
  resolveYouTubeApiKey,
  transcribeUploadedMediaWithWhisper,
} from '../services/youtubeDiscoveryService.ts';

interface MultipartFilePart {
  fieldName: string;
  filename: string;
  mimeType: string;
  data: Buffer;
}

interface ParsedMultipartResult {
  fields: Record<string, string>;
  files: MultipartFilePart[];
}

function extractMultipartBoundary(contentTypeHeader: string): string | null {
  if (!/multipart\/form-data/i.test(contentTypeHeader)) {
    return null;
  }
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentTypeHeader);
  return (match?.[1] || match?.[2] || '').trim() || null;
}

/**
 * Pure Buffer-based RFC 7578 multipart/form-data parser so binary audio/video bytes
 * are preserved intact without UTF-8 conversion corruption.
 */
export function parseMultipartFormData(
  body: Buffer,
  contentTypeHeader: string
): ParsedMultipartResult {
  const boundary = extractMultipartBoundary(contentTypeHeader);
  if (!boundary) {
    throw new YouTubeValidationError(
      'En-tête `Content-Type: multipart/form-data` avec `boundary` requis pour l’envoi de média.',
      400
    );
  }

  const delimiter = Buffer.from(`--${boundary}`, 'latin1');
  const headerSep = Buffer.from('\r\n\r\n', 'latin1');
  const fields: Record<string, string> = {};
  const files: MultipartFilePart[] = [];

  let cursor = body.indexOf(delimiter);
  if (cursor === -1) {
    throw new YouTubeValidationError('Corps multipart/form-data malformé (délimiteur introuvable).', 400);
  }

  while (cursor !== -1) {
    const afterDelimiter = cursor + delimiter.length;
    if (
      body.length >= afterDelimiter + 2 &&
      body[afterDelimiter] === 0x2d &&
      body[afterDelimiter + 1] === 0x2d
    ) {
      // Closing `--` boundary reached
      break;
    }

    let partStart = afterDelimiter;
    if (body[partStart] === 0x0d && body[partStart + 1] === 0x0a) {
      partStart += 2;
    } else if (body[partStart] === 0x0a) {
      partStart += 1;
    }

    const nextDelimiter = body.indexOf(delimiter, partStart);
    if (nextDelimiter === -1) {
      break;
    }

    const rawPart = body.subarray(partStart, nextDelimiter);
    const headerEnd = rawPart.indexOf(headerSep);
    if (headerEnd === -1) {
      cursor = nextDelimiter;
      continue;
    }

    const headerStr = rawPart.subarray(0, headerEnd).toString('utf8');
    let contentBuf = rawPart.subarray(headerEnd + headerSep.length);

    // Trim trailing CRLF before next boundary
    if (
      contentBuf.length >= 2 &&
      contentBuf[contentBuf.length - 2] === 0x0d &&
      contentBuf[contentBuf.length - 1] === 0x0a
    ) {
      contentBuf = contentBuf.subarray(0, contentBuf.length - 2);
    } else if (contentBuf.length >= 1 && contentBuf[contentBuf.length - 1] === 0x0a) {
      contentBuf = contentBuf.subarray(0, contentBuf.length - 1);
    }

    const dispLine = headerStr
      .split(/\r?\n/)
      .find((line) => /^content-disposition\s*:/i.test(line));
    const typeLine = headerStr
      .split(/\r?\n/)
      .find((line) => /^content-type\s*:/i.test(line));

    const nameMatch = dispLine ? /\bname="([^"]*)"/i.exec(dispLine) : null;
    const filenameMatch = dispLine ? /\bfilename="([^"]*)"/i.exec(dispLine) : null;
    const fieldName = nameMatch?.[1] || '';

    if (!fieldName) {
      cursor = nextDelimiter;
      continue;
    }

    if (filenameMatch) {
      const mimeType = typeLine
        ? typeLine.split(':').slice(1).join(':').trim()
        : 'application/octet-stream';
      files.push({
        fieldName,
        filename: filenameMatch[1],
        mimeType,
        data: Buffer.from(contentBuf),
      });
    } else {
      fields[fieldName] = contentBuf.toString('utf8');
    }

    cursor = nextDelimiter;
  }

  return { fields, files };
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

function matchFactsAgainstSrt(
  cues: Array<{ index: number; startTimecode: string; text: string }>,
  facts: string[]
): Array<{ fact: string; matchedCueIndices: number[] }> {
  const cleanFacts = facts.filter((f) => typeof f === 'string' && f.trim().length > 0).slice(0, 20);
  if (cleanFacts.length === 0) return [];

  const normalize = (txt: string) =>
    txt
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

  return cleanFacts.map((fact) => {
    const tokens = normalize(fact)
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4);
    if (tokens.length === 0) {
      return { fact, matchedCueIndices: [] };
    }
    const matchedCueIndices: number[] = [];
    for (const cue of cues) {
      const cueNorm = normalize(cue.text);
      const hits = tokens.filter((t) => cueNorm.includes(t)).length;
      if (hits >= Math.min(2, tokens.length)) {
        matchedCueIndices.push(cue.index);
      }
    }
    return { fact, matchedCueIndices: matchedCueIndices.slice(0, 8) };
  });
}

export interface YouTubeHandlerTestOverrides {
  fetchImpl?: typeof fetch;
  whisperRunner?: WhisperCommandRunner;
  whisperCliPath?: string;
  whisperTempRoot?: string;
  now?: Date;
}

export async function handleYouTubeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  overrides: YouTubeHandlerTestOverrides = {}
): Promise<boolean> {
  if (!req.url) return false;
  loadEnvFiles();

  const url = new URL(req.url, 'http://127.0.0.1:3000');
  if (!url.pathname.startsWith('/api/youtube/')) {
    return false;
  }

  if (!requireStudioAccessAuth(req, res)) {
    return true;
  }

  // 1. GET /api/youtube/status
  if (url.pathname === '/api/youtube/status' && req.method === 'GET') {
    const whisperCfg = getWhisperConfig();
    const quota = getYouTubeQuotaStatus(overrides.now);
    sendJson(res, 200, {
      success: true,
      configured: Boolean(resolveYouTubeApiKey()),
      quota,
      whisperAvailable: isLocalWhisperAvailable(),
      whisperMaxUploadBytes: whisperCfg.maxUploadBytes,
      researchOnly: true,
    });
    return true;
  }

  // 2. POST /api/youtube/discover
  if (url.pathname === '/api/youtube/discover' && req.method === 'POST') {
    if (
      !enforcePerIpRateLimit(
        req,
        res,
        'youtube_discover',
        getConfiguredHourlyQuota('YOUTUBE_RATE_LIMIT_PER_HOUR', 30)
      )
    ) {
      return true;
    }

    try {
      const body = await readBoundedJsonBody<Record<string, unknown>>(req, 128 * 1024);
      const result = await discoverYouTubeResearchVideos(body, {
        fetchImpl: overrides.fetchImpl,
        now: overrides.now,
      });
      const status = result.success ? 200 : result.statusCode || 400;
      const { statusCode: _omitted, ...publicPayload } = result;
      sendJson(res, status, publicPayload);
      return true;
    } catch (err) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError || err instanceof YouTubeValidationError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      sendJsonError(
        res,
        500,
        err instanceof Error ? err.message : 'Erreur interne lors de la recherche YouTube.'
      );
      return true;
    }
  }

  // 3. POST /api/youtube/transcript/parse-srt
  if (url.pathname === '/api/youtube/transcript/parse-srt' && req.method === 'POST') {
    try {
      const body = await readBoundedJsonBody<{
        storyId?: string;
        videoId?: string;
        srtContent?: string;
        facts?: string[];
      }>(req, 2 * 1024 * 1024);

      if (typeof body?.srtContent !== 'string') {
        sendJsonError(res, 400, 'Le champ `srtContent` est obligatoire.');
        return true;
      }

      const parsed = parseSrtTranscript(body.srtContent);
      const factMatches = Array.isArray(body.facts)
        ? matchFactsAgainstSrt(parsed.cues, body.facts)
        : [];

      sendJson(res, 200, {
        success: true,
        ...(typeof body.storyId === 'string' && body.storyId.trim()
          ? { storyId: body.storyId.trim() }
          : {}),
        ...(typeof body.videoId === 'string' && body.videoId.trim()
          ? { videoId: body.videoId.trim() }
          : {}),
        ...parsed,
        factMatches,
      });
      return true;
    } catch (err) {
      if (err instanceof PayloadTooLargeError || err instanceof BadJsonBodyError || err instanceof YouTubeValidationError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      sendJsonError(
        res,
        400,
        err instanceof Error ? err.message : 'Impossible d’analyser le fichier SRT.'
      );
      return true;
    }
  }

  // 4. POST /api/youtube/transcript/whisper (multipart/form-data ONLY, never localMediaPath)
  if (url.pathname === '/api/youtube/transcript/whisper' && req.method === 'POST') {
    if (
      !enforcePerIpRateLimit(
        req,
        res,
        'youtube_whisper',
        getConfiguredHourlyQuota('YOUTUBE_RATE_LIMIT_PER_HOUR', 30)
      )
    ) {
      return true;
    }

    if (url.searchParams.has('localMediaPath')) {
      sendJsonError(
        res,
        400,
        'Le paramètre `localMediaPath` est interdit : téléversez le fichier via multipart/form-data.'
      );
      return true;
    }

    const contentType = String(req.headers['content-type'] || '');
    if (!/multipart\/form-data/i.test(contentType)) {
      sendJsonError(
        res,
        400,
        'Requête invalide : `multipart/form-data` requis avec un fichier téléversé (aucun chemin local client accepté).'
      );
      return true;
    }

    try {
      const whisperCfg = getWhisperConfig();
      const rawBuffer = await readBoundedBuffer(
        req,
        whisperCfg.maxUploadBytes + 256 * 1024
      );
      const { fields, files } = parseMultipartFormData(rawBuffer, contentType);

      if ('localMediaPath' in fields) {
        sendJsonError(
          res,
          400,
          'Le champ `localMediaPath` est refusé pour des raisons de sécurité : seul le fichier téléversé est autorisé.'
        );
        return true;
      }

      const uploadedFile = files.find((f) => f.fieldName === 'file') || files[0];
      if (!uploadedFile) {
        sendJsonError(
          res,
          400,
          'Aucun fichier audio ou vidéo trouvé dans le formulaire multipart (champ `file`).'
        );
        return true;
      }

      const result = await transcribeUploadedMediaWithWhisper(
        {
          fileBuffer: uploadedFile.data,
          originalFilename: uploadedFile.filename,
          mimeType: uploadedFile.mimeType,
          language: fields.language,
          storyId: fields.storyId,
        },
        {
          commandRunner: overrides.whisperRunner,
          cliPath: overrides.whisperCliPath,
          maxUploadBytes: whisperCfg.maxUploadBytes,
          timeoutMs: whisperCfg.timeoutMs,
          tempRoot: overrides.whisperTempRoot,
        }
      );

      sendJson(res, 200, result);
      return true;
    } catch (err) {
      if (err instanceof PayloadTooLargeError || err instanceof YouTubeValidationError) {
        sendJsonError(res, err.statusCode, err.message);
        return true;
      }
      sendJsonError(
        res,
        500,
        err instanceof Error ? err.message : 'Erreur lors de la transcription locale Whisper.'
      );
      return true;
    }
  }

  sendJsonError(res, 404, 'Route YouTube introuvable.');
  return true;
}
