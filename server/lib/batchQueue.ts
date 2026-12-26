/**
 * AI News Studio — File de lots reprise après crash (module feuille,
 * Milestone 2 Part C, item 1d).
 *
 * Persistance sur disque de l'état des exports vidéo multi-lots
 * (`/api/transcode/batch/*`, `server/handlers/transcodeHandler.ts`).
 * Aujourd'hui, une session de lot ne vit que dans la `Map` en mémoire du
 * transcodeur : un redémarrage du serveur perd le `batchId`, le `workDir`
 * et la liste des segments déjà reçus, alors que les MP4 des segments
 * restent orphelins dans `%TEMP%`. Ce module persiste uniquement l'index
 * (jamais les octets vidéo) pour que la reprise soit possible.
 *
 * Choix de conception :
 * - Un fichier JSON par lot (`<jobId>.json`), pas un journal unique : une
 *   écriture interrompue ne peut pas corrompre les autres lots, la purge
 *   est une simple suppression de fichier et `listJobs` est un `readdir`.
 * - Écriture atomique : écriture dans un fichier temporaire du même
 *   dossier, `fsync`, puis `rename` (atomique sur le même système de
 *   fichiers). Un crash en cours d'écriture laisse l'ancien bon fichier
 *   intact ; aucun fichier partiel n'est jamais visible sous le nom final.
 * - Emplacement : `<cwd>/data/batch-queue` par défaut, surchargeable par
 *   `BATCH_QUEUE_DIR` ou par `baseDir` explicite. C'est la convention déjà
 *   utilisée par l'application pour son état local durable
 *   (`getCachedMediaDir()` dans `server/handlers/mediaHandler.ts` :
 *   `MEDIA_CACHE_DIR` ou `<cwd>/data/cached-media`). `data/` n'est pas
 *   dans l'arbre Git à HEAD et ne doit jamais être versionné (voir
 *   `.gitignore` : `data/batch-queue/`). Les MP4 des segments restent
 *   dans `%TEMP%` (`ainews-transcode-batch-*`), là où le transcodeur les
 *   met déjà ; ce module ne fait que les référencer.
 * - Aucune dépendance npm : seuls les modules natifs Node
 *   (`node:fs/promises`, `node:crypto`, `node:path`) sont utilisés.
 *
 * Sémantique de reprise (`resumeJob`) — à lire avant toute utilisation :
 * - Un élément `running` au moment du crash est remis à `queued` : il a
 *   été interrompu, pas terminé. Il sera renvoyé par le client.
 * - Un élément `done` n'est JAMAIS renvoyé : son fichier de segment est
 *   vérifié sur disque ; s'il a disparu (purge de `%TEMP%`, par exemple),
 *   le lot entier est déclaré non reprenable (`fichier-segment-manquant`)
 *   au lieu de ré-encoder silencieusement un segment terminé.
 * - Un élément `failed` n'est remis à `queued` que si
 *   `attempts < maxAttempts` (3 par défaut). Au-delà, il reste `failed`
 *   et le lot est déclaré non reprenable (`tentatives-epuisees`) : la
 *   finalisation exige tous les segments, un export bloqué ne peut pas
 *   aboutir.
 * - `resumeJob` persiste la remise à zéro (les `running`/`failed`
 *   retentables deviennent `queued`) et repasse le lot en `running`.
 *
 * Concurrence : le client envoie les segments séquentiellement, donc
 * aucune écriture concurrente sur le même lot n'est attendue. En cas
 * d'écritures concurrentes, la dernière écriture l'emporte (aucun
 * verrou) ; ce cas est hors périmètre.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const BATCH_QUEUE_DIR_ENV_VAR = 'BATCH_QUEUE_DIR';
export const BATCH_QUEUE_DEFAULT_DIRNAME = 'batch-queue';
export const BATCH_QUEUE_FILE_SUFFIX = '.json';
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_PRUNE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type BatchItemStatus = 'queued' | 'running' | 'done' | 'failed';
export type BatchJobStatus = 'queued' | 'running' | 'done' | 'failed';

/** Résultat conservé pour un segment terminé (chemin vérifiable à la reprise). */
export interface BatchItemResult {
  /** Durée du segment MP4 en secondes (sonde FFmpeg). */
  durationSec?: number;
  /** Chemin absolu du MP4 du segment dans le `workDir` du lot. */
  segmentPath?: string;
  /** Mode de filigrane brouillon appliqué au segment, le cas échéant. */
  draftWatermarkMode?: string;
}

export interface BatchQueueItem {
  itemId: string;
  index: number;
  status: BatchItemStatus;
  attempts: number;
  lastError?: string;
  result?: BatchItemResult;
}

/** Contexte de la session de transcodage, nécessaire pour rattacher le lot. */
export interface BatchJobContext {
  /** Dossier de travail du lot (`ainews-transcode-batch-*` sous `%TEMP%`). */
  workDir: string;
  /** Nombre total de segments attendus (1 à 32 côté transcodeur). */
  totalItems: number;
  /** Vrai pour la route brouillon (`/api/transcode/draft/batch/*`). */
  isDraft: boolean;
  /** Durée totale attendue de la vidéo en secondes. */
  expectedTotalDurationSec: number;
}

export interface BatchJob {
  jobId: string;
  createdAt: number;
  updatedAt: number;
  status: BatchJobStatus;
  maxAttempts: number;
  lastError?: string;
  context: BatchJobContext;
  items: BatchQueueItem[];
}

export interface BatchQueueOptions {
  /** Dossier du journal. Prioritaire sur `BATCH_QUEUE_DIR` et sur le défaut. */
  baseDir?: string;
  /** Horloge injectée (tests). Par défaut `Date.now()`. */
  nowMs?: number;
}

export interface CreateBatchJobOptions extends BatchQueueOptions {
  /** Identifiant du lot. Par défaut `crypto.randomUUID()` (le `batchId`). */
  jobId?: string;
  totalItems: number;
  context: BatchJobContext;
  /** Nombre maximal de tentatives par élément (défaut 3). */
  maxAttempts?: number;
}

export interface UpdateBatchItemOptions extends BatchQueueOptions {
  lastError?: string;
  result?: BatchItemResult;
}

export interface ResumeBatchJobOptions extends BatchQueueOptions {
  /** Vérifie l'existence des fichiers des segments `done` (défaut vrai). */
  validateSegmentFiles?: boolean;
}

export type BatchJobResumeReason =
  | 'introuvable'
  | 'termine'
  | 'echoue'
  | 'tentatives-epuisees'
  | 'fichier-segment-manquant';

export interface BatchJobResume {
  resumable: boolean;
  reason?: BatchJobResumeReason;
  job: BatchJob | null;
  /** Éléments non terminés, dans l'ordre des index (à renvoyer). */
  unfinishedItems: BatchQueueItem[];
}

export interface PruneBatchJobsOptions extends BatchQueueOptions {
  /** Âge au-delà duquel un lot `done`/`failed` est supprimé (défaut 7 jours). */
  maxAgeMs?: number;
}

export class BatchQueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BatchQueueError';
  }
}

const ITEM_STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'done', 'failed']);
const JOB_STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'done', 'failed']);

/**
 * Identifiants de lot acceptés comme noms de fichiers. Rejette toute
 * traversée de chemin (`../`, `/`, `\`) : un `resumeBatchId` fourni par
 * le client ne doit jamais pouvoir sortir du dossier du journal.
 */
export const SAFE_JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Identifiant d'élément stable, aligné sur `segment-0000.mp4` côté transcodeur. */
export function formatBatchItemId(index: number): string {
  return `segment-${String(index).padStart(4, '0')}`;
}

/**
 * Dossier du journal des lots. Ordre de priorité : `baseDir` explicite,
 * puis `BATCH_QUEUE_DIR`, puis `<cwd>/data/batch-queue` (convention
 * `data/` de l'application, comme `data/cached-media`).
 */
export function resolveBatchQueueDir(options: { baseDir?: string } = {}): string {
  const explicit = options.baseDir?.trim();
  if (explicit) return path.resolve(explicit);
  const fromEnv = process.env[BATCH_QUEUE_DIR_ENV_VAR]?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.resolve(process.cwd(), 'data', BATCH_QUEUE_DEFAULT_DIRNAME);
}

function nowMsOf(options: BatchQueueOptions = {}): number {
  return typeof options.nowMs === 'number' && Number.isFinite(options.nowMs)
    ? options.nowMs
    : Date.now();
}

function jobFilePath(jobId: string, baseDir?: string): string {
  if (!SAFE_JOB_ID_RE.test(jobId)) {
    throw new BatchQueueError(
      `Identifiant de lot invalide : "${jobId}".`
    );
  }
  return path.join(resolveBatchQueueDir({ baseDir }), `${jobId}${BATCH_QUEUE_FILE_SUFFIX}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Valide un journal décodé ; lève `BatchQueueError` si la forme est invalide. */
export function parseBatchJob(value: unknown): BatchJob {
  if (!isRecord(value)) {
    throw new BatchQueueError('Journal de lot invalide : objet JSON attendu.');
  }
  const { jobId, createdAt, updatedAt, status, maxAttempts, context, items } = value;
  if (typeof jobId !== 'string' || !SAFE_JOB_ID_RE.test(jobId)) {
    throw new BatchQueueError('Journal de lot invalide : jobId manquant ou invalide.');
  }
  if (typeof createdAt !== 'number' || typeof updatedAt !== 'number') {
    throw new BatchQueueError('Journal de lot invalide : horodatages manquants.');
  }
  if (typeof status !== 'string' || !JOB_STATUSES.has(status)) {
    throw new BatchQueueError('Journal de lot invalide : statut de lot inconnu.');
  }
  if (typeof maxAttempts !== 'number' || !Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new BatchQueueError('Journal de lot invalide : maxAttempts manquant ou invalide.');
  }
  if (
    !isRecord(context) ||
    typeof context.workDir !== 'string' ||
    !context.workDir ||
    typeof context.totalItems !== 'number' ||
    !Number.isInteger(context.totalItems) ||
    context.totalItems < 1 ||
    typeof context.isDraft !== 'boolean' ||
    typeof context.expectedTotalDurationSec !== 'number'
  ) {
    throw new BatchQueueError('Journal de lot invalide : contexte manquant ou invalide.');
  }
  if (!Array.isArray(items)) {
    throw new BatchQueueError('Journal de lot invalide : liste d’éléments manquante.');
  }
  const seenItemIds = new Set<string>();
  const parsedItems: BatchQueueItem[] = items.map((raw) => {
    if (!isRecord(raw)) {
      throw new BatchQueueError('Journal de lot invalide : élément non objet.');
    }
    if (
      typeof raw.itemId !== 'string' ||
      !raw.itemId ||
      typeof raw.index !== 'number' ||
      !Number.isInteger(raw.index) ||
      raw.index < 0 ||
      typeof raw.status !== 'string' ||
      !ITEM_STATUSES.has(raw.status) ||
      typeof raw.attempts !== 'number' ||
      !Number.isInteger(raw.attempts) ||
      raw.attempts < 0
    ) {
      throw new BatchQueueError('Journal de lot invalide : élément mal formé.');
    }
    if (seenItemIds.has(raw.itemId)) {
      throw new BatchQueueError('Journal de lot invalide : itemId en double.');
    }
    seenItemIds.add(raw.itemId);
    if (raw.lastError !== undefined && typeof raw.lastError !== 'string') {
      throw new BatchQueueError('Journal de lot invalide : lastError non textuel.');
    }
    if (raw.result !== undefined) {
      if (
        !isRecord(raw.result) ||
        (raw.result.durationSec !== undefined && typeof raw.result.durationSec !== 'number') ||
        (raw.result.segmentPath !== undefined && typeof raw.result.segmentPath !== 'string') ||
        (raw.result.draftWatermarkMode !== undefined &&
          typeof raw.result.draftWatermarkMode !== 'string')
      ) {
        throw new BatchQueueError('Journal de lot invalide : résultat mal formé.');
      }
    }
    return {
      itemId: raw.itemId,
      index: raw.index,
      status: raw.status as BatchItemStatus,
      attempts: raw.attempts,
      ...(typeof raw.lastError === 'string' ? { lastError: raw.lastError } : {}),
      ...(isRecord(raw.result)
        ? {
            result: {
              ...(typeof raw.result.durationSec === 'number'
                ? { durationSec: raw.result.durationSec }
                : {}),
              ...(typeof raw.result.segmentPath === 'string'
                ? { segmentPath: raw.result.segmentPath }
                : {}),
              ...(typeof raw.result.draftWatermarkMode === 'string'
                ? { draftWatermarkMode: raw.result.draftWatermarkMode }
                : {}),
            },
          }
        : {}),
    };
  });
  if (parsedItems.length !== context.totalItems) {
    throw new BatchQueueError(
      'Journal de lot invalide : le nombre d’éléments ne correspond pas à totalItems.'
    );
  }
  return {
    jobId,
    createdAt,
    updatedAt,
    status: status as BatchJobStatus,
    maxAttempts,
    ...(typeof value.lastError === 'string' ? { lastError: value.lastError } : {}),
    context: {
      workDir: context.workDir,
      totalItems: context.totalItems,
      isDraft: context.isDraft,
      expectedTotalDurationSec: context.expectedTotalDurationSec,
    },
    items: parsedItems,
  };
}

export function isBatchJob(value: unknown): value is BatchJob {
  try {
    parseBatchJob(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Écriture atomique : fichier temporaire dans le même dossier, `fsync`,
 * puis `rename`. Le fichier final n'est jamais visible à moitié écrit ;
 * en cas de crash, l'ancien bon fichier reste en place.
 */
async function writeJobAtomically(job: BatchJob, baseDir?: string): Promise<void> {
  const dir = resolveBatchQueueDir({ baseDir });
  await fs.mkdir(dir, { recursive: true });
  const finalPath = jobFilePath(job.jobId, baseDir);
  const tmpPath = path.join(
    dir,
    `.${job.jobId}${BATCH_QUEUE_FILE_SUFFIX}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  const payload = `${JSON.stringify(job, null, 2)}\n`;
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(tmpPath, 'w');
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } finally {
    await handle?.close().catch(() => undefined);
  }
  try {
    await fs.rename(tmpPath, finalPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** Persiste un lot (création ou mise à jour) de façon atomique. */
export async function saveJob(job: BatchJob, options: BatchQueueOptions = {}): Promise<BatchJob> {
  const validated = parseBatchJob(job);
  await writeJobAtomically(validated, options.baseDir);
  return validated;
}

/**
 * Crée un lot avec tous ses éléments à `queued`. Lève `BatchQueueError`
 * si un lot du même `jobId` existe déjà (un nouveau départ utilise
 * toujours un identifiant frais ; la reprise passe par `resumeJob`).
 */
export async function createJob(options: CreateBatchJobOptions): Promise<BatchJob> {
  const { totalItems, context } = options;
  if (!Number.isInteger(totalItems) || totalItems < 1) {
    throw new BatchQueueError('Création de lot impossible : totalItems invalide.');
  }
  if (totalItems !== context.totalItems) {
    throw new BatchQueueError(
      'Création de lot impossible : totalItems ne correspond pas au contexte.'
    );
  }
  const maxAttempts =
    options.maxAttempts === undefined ? DEFAULT_MAX_ATTEMPTS : options.maxAttempts;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new BatchQueueError('Création de lot impossible : maxAttempts invalide.');
  }
  const jobId = options.jobId ?? crypto.randomUUID();
  if (!SAFE_JOB_ID_RE.test(jobId)) {
    throw new BatchQueueError(`Création de lot impossible : jobId invalide "${jobId}".`);
  }
  const now = nowMsOf(options);
  const job: BatchJob = {
    jobId,
    createdAt: now,
    updatedAt: now,
    status: 'queued',
    maxAttempts,
    context: {
      workDir: context.workDir,
      totalItems: context.totalItems,
      isDraft: context.isDraft,
      expectedTotalDurationSec: context.expectedTotalDurationSec,
    },
    items: Array.from({ length: totalItems }, (_, index) => ({
      itemId: formatBatchItemId(index),
      index,
      status: 'queued' as BatchItemStatus,
      attempts: 0,
    })),
  };
  const filePath = jobFilePath(jobId, options.baseDir);
  try {
    await fs.access(filePath);
    throw new BatchQueueError(`Lot déjà existant : "${jobId}".`);
  } catch (err) {
    if (err instanceof BatchQueueError) throw err;
    // Fichier absent : création normale. Toute autre erreur remonte plus bas.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  await writeJobAtomically(job, options.baseDir);
  return job;
}

/** Charge un lot, ou `null` s'il n'existe pas. Lève si le fichier est corrompu. */
export async function loadJob(
  jobId: string,
  options: BatchQueueOptions = {}
): Promise<BatchJob | null> {
  const filePath = jobFilePath(jobId, options.baseDir);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    throw new BatchQueueError(`Journal de lot corrompu : "${jobId}".`);
  }
  try {
    return parseBatchJob(decoded);
  } catch {
    throw new BatchQueueError(`Journal de lot corrompu : "${jobId}".`);
  }
}

async function loadJobOrThrow(jobId: string, options: BatchQueueOptions): Promise<BatchJob> {
  const job = await loadJob(jobId, options);
  if (!job) {
    throw new BatchQueueError(`Lot introuvable : "${jobId}".`);
  }
  return job;
}

/**
 * Met à jour le statut d'un élément et persiste le lot.
 * - Passage à `running` : `attempts` est incrémenté (une tentative démarre).
 * - Passage à `done` : le `result` fourni est conservé, `lastError` effacé.
 * - Passage à `failed` : `lastError` conservé si fourni.
 */
export async function updateItemStatus(
  jobId: string,
  itemId: string,
  status: BatchItemStatus,
  patch: UpdateBatchItemOptions = {}
): Promise<BatchJob> {
  const job = await loadJobOrThrow(jobId, patch);
  const item = job.items.find((candidate) => candidate.itemId === itemId);
  if (!item) {
    throw new BatchQueueError(`Élément introuvable dans le lot "${jobId}" : "${itemId}".`);
  }
  item.status = status;
  if (status === 'running') {
    item.attempts += 1;
  }
  if (status === 'done') {
    delete item.lastError;
  } else if (typeof patch.lastError === 'string') {
    item.lastError = patch.lastError;
  }
  if (patch.result !== undefined) {
    item.result = patch.result;
  }
  job.updatedAt = nowMsOf(patch);
  await writeJobAtomically(job, patch.baseDir);
  return job;
}

/** Met à jour le statut global d'un lot (`done` à la finalisation, `failed` sinon). */
export async function updateJobStatus(
  jobId: string,
  status: BatchJobStatus,
  patch: BatchQueueOptions & { lastError?: string } = {}
): Promise<BatchJob> {
  const job = await loadJobOrThrow(jobId, patch);
  job.status = status;
  if (typeof patch.lastError === 'string') {
    job.lastError = patch.lastError;
  } else if (status === 'done') {
    delete job.lastError;
  }
  job.updatedAt = nowMsOf(patch);
  await writeJobAtomically(job, patch.baseDir);
  return job;
}

/**
 * Liste les lots persistés, triés par `createdAt` croissant. Les fichiers
 * corrompus ou illisibles sont ignorés (ils ne doivent jamais bloquer la
 * liste) ; les fichiers temporaires (`.*.tmp-*`) ne sont jamais listés.
 */
export async function listJobs(options: BatchQueueOptions = {}): Promise<BatchJob[]> {
  const dir = resolveBatchQueueDir({ baseDir: options.baseDir });
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const jobs: BatchJob[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(BATCH_QUEUE_FILE_SUFFIX) || entry.startsWith('.')) continue;
    const jobId = entry.slice(0, -BATCH_QUEUE_FILE_SUFFIX.length);
    try {
      const job = await loadJob(jobId, options);
      if (job) jobs.push(job);
    } catch {
      // Fichier corrompu : ignoré (voir `parseBatchJob` pour le détail).
    }
  }
  jobs.sort((a, b) => a.createdAt - b.createdAt);
  return jobs;
}

/**
 * Reprise après crash. Voir la sémantique en tête de module : `running`
 * ⇒ `queued`, `done` jamais renvoyé (fichier vérifié), `failed` retenté
 * seulement si `attempts < maxAttempts`. La remise à zéro est persistée
 * et le lot repasse en `running` quand il est reprenable.
 */
export async function resumeJob(
  jobId: string,
  options: ResumeBatchJobOptions = {}
): Promise<BatchJobResume> {
  const job = await loadJob(jobId, options);
  if (!job) {
    return { resumable: false, reason: 'introuvable', job: null, unfinishedItems: [] };
  }
  if (job.status === 'done') {
    return { resumable: false, reason: 'termine', job, unfinishedItems: [] };
  }
  if (job.status === 'failed') {
    return {
      resumable: false,
      reason: 'echoue',
      job,
      unfinishedItems: job.items.filter((item) => item.status !== 'done'),
    };
  }

  let exhausted = false;
  for (const item of job.items) {
    if (item.status === 'running') {
      // Interrompu par le crash, pas terminé : à renvoyer.
      item.status = 'queued';
    } else if (item.status === 'failed') {
      if (item.attempts < job.maxAttempts) {
        item.status = 'queued';
      } else {
        exhausted = true;
      }
    }
  }

  const unfinishedItems = job.items
    .filter((item) => item.status !== 'done')
    .sort((a, b) => a.index - b.index);

  if (exhausted) {
    job.updatedAt = nowMsOf(options);
    await writeJobAtomically(job, options.baseDir);
    return {
      resumable: false,
      reason: 'tentatives-epuisees',
      job,
      unfinishedItems,
    };
  }

  if (options.validateSegmentFiles !== false) {
    for (const item of job.items) {
      if (item.status !== 'done' || !item.result?.segmentPath) continue;
      try {
        await fs.access(item.result.segmentPath);
      } catch {
        job.updatedAt = nowMsOf(options);
        await writeJobAtomically(job, options.baseDir);
        return {
          resumable: false,
          reason: 'fichier-segment-manquant',
          job,
          unfinishedItems,
        };
      }
    }
  }

  job.status = 'running';
  job.updatedAt = nowMsOf(options);
  await writeJobAtomically(job, options.baseDir);
  return { resumable: true, job, unfinishedItems };
}

/**
 * Supprime les journaux des lots `done`/`failed` plus anciens que
 * `maxAgeMs` (défaut 7 jours). Ne touche jamais aux `workDir` des
 * segments : leur cycle de vie appartient au transcodeur.
 */
export async function pruneJobs(
  options: PruneBatchJobsOptions = {}
): Promise<{ removed: string[]; kept: number }> {
  const maxAgeMs =
    options.maxAgeMs === undefined ? DEFAULT_PRUNE_MAX_AGE_MS : options.maxAgeMs;
  const now = nowMsOf(options);
  const jobs = await listJobs(options);
  const removed: string[] = [];
  for (const job of jobs) {
    if (
      (job.status === 'done' || job.status === 'failed') &&
      job.updatedAt <= now - maxAgeMs
    ) {
      await deleteJob(job.jobId, options);
      removed.push(job.jobId);
    }
  }
  return { removed, kept: jobs.length - removed.length };
}

/** Supprime le journal d'un lot. Retourne faux s'il n'existait pas. */
export async function deleteJob(
  jobId: string,
  options: BatchQueueOptions = {}
): Promise<boolean> {
  const filePath = jobFilePath(jobId, options.baseDir);
  try {
    await fs.rm(filePath, { force: false });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}
