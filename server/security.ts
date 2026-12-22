import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  EXPORT_AUTH_TTL_MS,
  type ExportAuthorization,
  type ExportAuthorizeRequest,
  type ExportFrameBundleMetadata,
  computeEditionExportFingerprints,
  resolveProductionContextInput,
} from '../src/lib/exportAuthorization.ts';
import { evaluateEditionGate } from '../src/lib/editorialGate.ts';
import { evaluateEditionMediaRights } from '../src/lib/renderedMedia.ts';
import { ensureUniqueTabStoryIds, revalidateApprovedTabs } from '../src/lib/scriptFingerprint.ts';

export const NONCE_REPLAY_TTL_MS = 10 * 60 * 1000; // >= 10 minutes
export const MAX_CONCURRENT_TRANSCODES = 2;

export const RATE_LIMIT_PRUNE_THRESHOLD = 256;
export const RATE_LIMIT_PRUNE_INTERVAL_MS = 60 * 1000;

let ephemeralExportAuthSecret: string | null = null;
const defaultUsedNonces = new Map<string, number>();
const rateLimitBuckets = new Map<string, number[]>();
const rateLimitBucketWindows = new Map<string, number>();
let lastRateLimitPruneMs = 0;
let activeTranscodeJobs = 0;

export class PayloadTooLargeError extends Error {
  statusCode = 413;
  constructor(message = 'Charge utile trop volumineuse.') {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

export class BadJsonBodyError extends Error {
  statusCode = 400;
  constructor(message = 'Corps JSON invalide.') {
    super(message);
    this.name = 'BadJsonBodyError';
  }
}

export function resetSecurityStateForTesting(): void {
  defaultUsedNonces.clear();
  rateLimitBuckets.clear();
  rateLimitBucketWindows.clear();
  lastRateLimitPruneMs = 0;
  activeTranscodeJobs = 0;
}

export function getRateLimitBucketCountForTesting(): number {
  return rateLimitBuckets.size;
}

export function getExportAuthSecret(overrideSecret?: string): string {
  const explicit = overrideSecret?.trim() || process.env.EXPORT_AUTH_SECRET?.trim();
  if (explicit) return explicit;
  if (!ephemeralExportAuthSecret) {
    ephemeralExportAuthSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralExportAuthSecret;
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = sha256Buffer(a);
  const bufB = sha256Buffer(b);
  return crypto.timingSafeEqual(bufA, bufB) && a.length === b.length;
}

export function sendJsonError(
  res: ServerResponse,
  statusCode: number,
  error: string,
  extraHeaders?: Record<string, string>
): void {
  if (res.headersSent) return;
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify({ success: false, error }));
}

export function getClientIp(req: IncomingMessage): string {
  return req.socket?.remoteAddress || '127.0.0.1';
}

export function checkStudioAccessAuth(req: IncomingMessage): {
  ok: boolean;
  error?: string;
} {
  const configuredToken = process.env.STUDIO_ACCESS_TOKEN?.trim() || '';
  if (!configuredToken) {
    return { ok: true };
  }

  const authHeader = String(req.headers['authorization'] || '').trim();
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match || !match[1]) {
    return {
      ok: false,
      error: 'Authentification requise : jeton Bearer manquant ou invalide.',
    };
  }

  const provided = match[1].trim();
  if (!constantTimeEqualStrings(provided, configuredToken)) {
    return {
      ok: false,
      error: 'Accès refusé : jeton Bearer invalide.',
    };
  }

  return { ok: true };
}

export function requireStudioAccessAuth(req: IncomingMessage, res: ServerResponse): boolean {
  const check = checkStudioAccessAuth(req);
  if (!check.ok) {
    sendJsonError(res, 401, check.error || 'Authentification requise.', {
      'WWW-Authenticate': 'Bearer realm="ai-news-studio"',
    });
    return false;
  }
  return true;
}

export function getConfiguredHourlyQuota(envVarName: string, defaultLimit: number): number {
  const raw = Number(process.env[envVarName]);
  if (Number.isFinite(raw) && raw >= 1) {
    return Math.floor(raw);
  }
  return defaultLimit;
}

export function pruneExpiredRateLimitBuckets(
  nowMs = Date.now(),
  fallbackWindowMs = 60 * 60 * 1000
): number {
  let prunedCount = 0;
  for (const [key, timestamps] of rateLimitBuckets.entries()) {
    const windowMs = rateLimitBucketWindows.get(key) ?? fallbackWindowMs;
    const cutoff = nowMs - windowMs;
    const fresh = timestamps.filter((ts) => ts > cutoff);
    if (fresh.length === 0) {
      rateLimitBuckets.delete(key);
      rateLimitBucketWindows.delete(key);
      prunedCount += 1;
    } else if (fresh.length !== timestamps.length) {
      rateLimitBuckets.set(key, fresh);
    }
  }
  lastRateLimitPruneMs = nowMs;
  return prunedCount;
}

export function checkPerIpRateLimit(
  req: IncomingMessage,
  bucket: string,
  limit: number,
  windowMs = 60 * 60 * 1000,
  nowMs = Date.now()
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  if (
    rateLimitBuckets.size >= RATE_LIMIT_PRUNE_THRESHOLD ||
    nowMs - lastRateLimitPruneMs >= RATE_LIMIT_PRUNE_INTERVAL_MS
  ) {
    pruneExpiredRateLimitBuckets(nowMs, windowMs);
  }

  const ip = getClientIp(req);
  const key = `${bucket}::${ip}`;
  const cutoff = nowMs - windowMs;
  const existing = (rateLimitBuckets.get(key) || []).filter((ts) => ts > cutoff);

  if (existing.length >= limit) {
    if (existing.length > 0) {
      rateLimitBuckets.set(key, existing);
      rateLimitBucketWindows.set(key, windowMs);
    } else {
      rateLimitBuckets.delete(key);
      rateLimitBucketWindows.delete(key);
    }
    const oldest = existing[0] || nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  existing.push(nowMs);
  rateLimitBuckets.set(key, existing);
  rateLimitBucketWindows.set(key, windowMs);
  return {
    allowed: true,
    remaining: Math.max(0, limit - existing.length),
    retryAfterSec: 0,
  };
}

export function enforcePerIpRateLimit(
  req: IncomingMessage,
  res: ServerResponse,
  bucket: string,
  limit: number,
  windowMs = 60 * 60 * 1000
): boolean {
  const result = checkPerIpRateLimit(req, bucket, limit, windowMs);
  if (!result.allowed) {
    sendJsonError(
      res,
      429,
      'Trop de requêtes effectuées depuis cette adresse. Veuillez patienter avant de réessayer.',
      { 'Retry-After': String(result.retryAfterSec) }
    );
    return false;
  }
  return true;
}

export function getActiveTranscodeJobCount(): number {
  return activeTranscodeJobs;
}

export function acquireTranscodeSlot(
  maxConcurrent = getConfiguredHourlyQuota('TRANSCODE_MAX_CONCURRENT', MAX_CONCURRENT_TRANSCODES)
): boolean {
  if (activeTranscodeJobs >= maxConcurrent) {
    return false;
  }
  activeTranscodeJobs += 1;
  return true;
}

export function releaseTranscodeSlot(): void {
  if (activeTranscodeJobs > 0) {
    activeTranscodeJobs -= 1;
  }
}

export async function readBoundedBuffer(
  req: AsyncIterable<Buffer | string> & { headers?: IncomingMessage['headers'] },
  maxBytes: number
): Promise<Buffer> {
  const rawContentLength = req.headers?.['content-length'];
  const headerLenStr = Array.isArray(rawContentLength) ? rawContentLength[0] : rawContentLength;
  if (typeof headerLenStr === 'string' && /^\d+$/.test(headerLenStr.trim())) {
    const declaredBytes = Number(headerLenStr.trim());
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      throw new PayloadTooLargeError(
        `Charge utile trop volumineuse (maximum autorisé : ${Math.round(maxBytes / 1024)} Ko).`
      );
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const rawChunk of req) {
    const chunk = typeof rawChunk === 'string' ? Buffer.from(rawChunk, 'utf8') : rawChunk;
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError(
        `Charge utile trop volumineuse (maximum autorisé : ${Math.round(maxBytes / 1024)} Ko).`
      );
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

export async function readBoundedJsonBody<T = Record<string, unknown>>(
  req: AsyncIterable<Buffer | string>,
  maxBytes = 2 * 1024 * 1024
): Promise<T> {
  const buffer = await readBoundedBuffer(req, maxBytes);
  if (buffer.length === 0) {
    return {} as T;
  }
  try {
    return JSON.parse(buffer.toString('utf8')) as T;
  } catch {
    throw new BadJsonBodyError('Corps JSON invalide.');
  }
}

function buildExportSignatureMessage(fields: Omit<ExportAuthorization, 'signature'>): string {
  return [
    'v1',
    fields.generationId,
    fields.approvalFingerprint,
    fields.mediaRightsFingerprint,
    fields.aiReviewFingerprint,
    String(fields.issuedAt),
    String(fields.expiresAt),
    fields.nonce,
  ].join('\n');
}

export function signExportAuthorization(
  fields: Omit<ExportAuthorization, 'signature'>,
  secretOverride?: string
): ExportAuthorization {
  const secret = getExportAuthSecret(secretOverride);
  const signature = crypto
    .createHmac('sha256', secret)
    .update(buildExportSignatureMessage(fields), 'utf8')
    .digest('hex');
  return {
    ...fields,
    signature,
  };
}

export function issueExportAuthorization(
  request: ExportAuthorizeRequest,
  options: {
    secret?: string;
    nowMs?: number;
    ttlMs?: number;
  } = {}
):
  | { ok: true; authorization: ExportAuthorization }
  | { ok: false; statusCode: number; error: string } {
  const generationId = String(request?.generationId || '').trim();
  if (!generationId || generationId.length > 200) {
    return { ok: false, statusCode: 400, error: 'Identifiant de génération manquant ou invalide.' };
  }

  if (!Array.isArray(request?.tabs) || request.tabs.length === 0) {
    return { ok: false, statusCode: 400, error: 'Aucun sujet fourni pour l’autorisation d’export.' };
  }

  const productionContext = resolveProductionContextInput(
    request.productionContext || request.config
  );
  const normalizedTabs = ensureUniqueTabStoryIds(request.tabs);
  const { tabs: revalidatedTabs, invalidatedStories } = revalidateApprovedTabs(
    normalizedTabs,
    productionContext
  );

  if (invalidatedStories.length > 0) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Modification après validation : l’approbation a été révoquée.',
    };
  }

  const gate = evaluateEditionGate(revalidatedTabs, productionContext);
  if (!gate.canExport) {
    return {
      ok: false,
      statusCode: 403,
      error:
        gate.blockingReasons[0] ||
        'Export refusé : tous les sujets doivent être approuvés avant le rendu MP4.',
    };
  }

  const rights = evaluateEditionMediaRights(revalidatedTabs);
  if (!rights.canExport) {
    return {
      ok: false,
      statusCode: 403,
      error:
        rights.blockingReasons[0] ||
        'Export refusé : certifiez les droits médias et validez les visuels IA avant le rendu MP4.',
    };
  }

  const serverFingerprints = computeEditionExportFingerprints(
    revalidatedTabs,
    productionContext
  );

  if (request.expectedFingerprints) {
    const exp = request.expectedFingerprints;
    if (
      (exp.approvalFingerprint && exp.approvalFingerprint !== serverFingerprints.approvalFingerprint) ||
      (exp.mediaRightsFingerprint &&
        exp.mediaRightsFingerprint !== serverFingerprints.mediaRightsFingerprint) ||
      (exp.aiReviewFingerprint && exp.aiReviewFingerprint !== serverFingerprints.aiReviewFingerprint)
    ) {
      return {
        ok: false,
        statusCode: 409,
        error:
          'Désynchronisation détectée entre les empreintes client et serveur. Rechargez et réapprouvez le sujet.',
      };
    }
  }

  const issuedAt = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? EXPORT_AUTH_TTL_MS;
  const expiresAt = issuedAt + ttlMs;
  const nonce = crypto.randomUUID();

  const authorization = signExportAuthorization(
    {
      generationId,
      approvalFingerprint: serverFingerprints.approvalFingerprint,
      mediaRightsFingerprint: serverFingerprints.mediaRightsFingerprint,
      aiReviewFingerprint: serverFingerprints.aiReviewFingerprint,
      issuedAt,
      expiresAt,
      nonce,
    },
    options.secret
  );

  return { ok: true, authorization };
}

function pruneExpiredNonces(nonceStore: Map<string, number>, nowMs: number): void {
  for (const [nonce, expiresAt] of nonceStore.entries()) {
    if (expiresAt <= nowMs) {
      nonceStore.delete(nonce);
    }
  }
}

export function parseExportAuthorizationHeader(rawHeader: string | undefined): ExportAuthorization | null {
  if (!rawHeader || typeof rawHeader !== 'string') return null;
  const trimmed = rawHeader.trim();
  if (!trimmed || trimmed.length > 8192) return null;

  try {
    const jsonText = trimmed.startsWith('{')
      ? trimmed
      : Buffer.from(trimmed, 'base64url').toString('utf8');
    const parsed = JSON.parse(jsonText) as Partial<ExportAuthorization>;
    if (!parsed || typeof parsed !== 'object') return null;

    const hex64 = /^[a-f0-9]{64}$/i;
    if (
      typeof parsed.generationId !== 'string' ||
      !parsed.generationId.trim() ||
      typeof parsed.approvalFingerprint !== 'string' ||
      !hex64.test(parsed.approvalFingerprint) ||
      typeof parsed.mediaRightsFingerprint !== 'string' ||
      !hex64.test(parsed.mediaRightsFingerprint) ||
      typeof parsed.aiReviewFingerprint !== 'string' ||
      !hex64.test(parsed.aiReviewFingerprint) ||
      typeof parsed.issuedAt !== 'number' ||
      !Number.isFinite(parsed.issuedAt) ||
      typeof parsed.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt) ||
      typeof parsed.nonce !== 'string' ||
      parsed.nonce.length < 16 ||
      parsed.nonce.length > 128 ||
      typeof parsed.signature !== 'string' ||
      !hex64.test(parsed.signature)
    ) {
      return null;
    }

    return {
      generationId: parsed.generationId,
      approvalFingerprint: parsed.approvalFingerprint.toLowerCase(),
      mediaRightsFingerprint: parsed.mediaRightsFingerprint.toLowerCase(),
      aiReviewFingerprint: parsed.aiReviewFingerprint.toLowerCase(),
      issuedAt: parsed.issuedAt,
      expiresAt: parsed.expiresAt,
      nonce: parsed.nonce,
      signature: parsed.signature.toLowerCase(),
    };
  } catch {
    return null;
  }
}

export function verifyAndConsumeExportAuthorization(
  rawHeader: string | undefined,
  frameMeta: Partial<ExportFrameBundleMetadata> | undefined,
  options: {
    secret?: string;
    nowMs?: number;
    nonceStore?: Map<string, number>;
  } = {}
): { ok: true; authorization: ExportAuthorization } | { ok: false; statusCode: number; error: string } {
  const token = parseExportAuthorizationHeader(rawHeader);
  if (!token) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Jeton d’autorisation d’export manquant ou malformé.',
    };
  }

  const secret = getExportAuthSecret(options.secret);
  const expectedSig = signExportAuthorization(
    {
      generationId: token.generationId,
      approvalFingerprint: token.approvalFingerprint,
      mediaRightsFingerprint: token.mediaRightsFingerprint,
      aiReviewFingerprint: token.aiReviewFingerprint,
      issuedAt: token.issuedAt,
      expiresAt: token.expiresAt,
      nonce: token.nonce,
    },
    secret
  ).signature;

  if (!constantTimeEqualStrings(token.signature, expectedSig)) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Signature du jeton d’autorisation d’export invalide.',
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  if (token.issuedAt > nowMs + 30_000 || token.expiresAt <= nowMs || token.expiresAt <= token.issuedAt) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Jeton d’autorisation d’export expiré.',
    };
  }

  if (
    !frameMeta ||
    typeof frameMeta.generationId !== 'string' ||
    typeof frameMeta.approvalFingerprint !== 'string' ||
    typeof frameMeta.mediaRightsFingerprint !== 'string' ||
    typeof frameMeta.aiReviewFingerprint !== 'string' ||
    typeof frameMeta.nonce !== 'string'
  ) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Métadonnées d’approbation manquantes dans le paquet de séquence vidéo.',
    };
  }

  const matchesFrameMeta =
    constantTimeEqualStrings(token.generationId, frameMeta.generationId) &&
    constantTimeEqualStrings(token.approvalFingerprint, frameMeta.approvalFingerprint.toLowerCase()) &&
    constantTimeEqualStrings(
      token.mediaRightsFingerprint,
      frameMeta.mediaRightsFingerprint.toLowerCase()
    ) &&
    constantTimeEqualStrings(token.aiReviewFingerprint, frameMeta.aiReviewFingerprint.toLowerCase()) &&
    constantTimeEqualStrings(token.nonce, frameMeta.nonce);

  if (!matchesFrameMeta) {
    return {
      ok: false,
      statusCode: 403,
      error:
        'Les empreintes du paquet vidéo ne correspondent pas au jeton d’autorisation signé.',
    };
  }

  const nonceStore = options.nonceStore || defaultUsedNonces;
  pruneExpiredNonces(nonceStore, nowMs);

  if (nonceStore.has(token.nonce)) {
    return {
      ok: false,
      statusCode: 403,
      error: 'Jeton d’autorisation d’export déjà utilisé (rejeu bloqué).',
    };
  }

  const retentionUntil = Math.max(nowMs + NONCE_REPLAY_TTL_MS, token.expiresAt + NONCE_REPLAY_TTL_MS);
  nonceStore.set(token.nonce, retentionUntil);

  return { ok: true, authorization: token };
}
