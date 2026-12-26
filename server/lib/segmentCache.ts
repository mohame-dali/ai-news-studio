/**
 * segmentCache.ts — Cache de segments adressable par le contenu, côté serveur.
 *
 * But : éviter de re-transcoder un segment dont les entrées n'ont pas changé.
 * La clé de cache est le SHA-256 (node:crypto) de la sérialisation JSON
 * canonique (clés triées) des entrées du segment : contenu du script,
 * sources, média, voix, preset et paramètres de rendu.
 *
 * Portée :
 * - Feuille serveur : zéro import du code applicatif, uniquement `node:*`.
 *   La sérialisation canonique est implémentée ici (sémantique identique à
 *   `stableStringify` de `src/lib/contentHash.ts` : clés triées,
 *   `undefined`/fonctions/symboles ignorés, `-0` → `0`, nombres non finis
 *   → `null`, `Date` → ISO) pour que la feuille reste autonome côté serveur
 *   et testable sans le reste de l'arbre.
 * - Stockage en mémoire (Map) en premier ; persistance disque optionnelle
 *   derrière un flag (`persistDir`). L'index disque ne contient que des
 *   métadonnées (clé → chemin de sortie) : les fichiers MP4 restent la
 *   propriété de l'appelant et ne sont jamais supprimés par le cache.
 *   Aucune écriture dans l'arborescence du dépôt, jamais.
 * - Journalisation des succès/échecs (hit/miss) en français, sans jamais
 *   journaliser le contenu des segments (seul un préfixe de la clé).
 *
 * NON BRANCHÉ sur le chemin d'export par défaut — voir le câblage pilote
 * (lot de transcodage, `server/handlers/transcodeHandler.ts`, hunk
 * TRANSCODEHANDLER-COLLISION préparé séparément) et le rapport
 * `~/workspace/agents/m2c/t2-cache-graph/REPORT.md`.
 *
 * Exécution des tests : `npx tsx --test server/lib/segmentCache.test.ts`
 */

import { createHash } from 'node:crypto';
import fs, { createReadStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Version du schéma des entrées de clé. Toute évolution du schéma incrémente cette version et invalide les anciennes clés. */
export const SEGMENT_CACHE_VERSION = 1;

/** Préfixe des clés, pour distinguer une clé de cache d'une empreinte brute. */
export const SEGMENT_CACHE_KEY_PREFIX = 'sha256:';

/** Nombre maximal d'entrées en mémoire par défaut (éviction LRU au-delà). */
export const DEFAULT_SEGMENT_CACHE_MAX_ENTRIES = 64;

/** Nom du fichier d'index dans le répertoire de persistance éventuel. */
export const SEGMENT_CACHE_INDEX_FILENAME = 'index.json';

/**
 * Entrées éditoriales d'un segment, telles qu'observées au moment du rendu.
 * `sources` et `media` acceptent n'importe quelle valeur JSON : la
 * sérialisation canonique les normalise (ordre des clés sans effet).
 */
export interface SegmentCacheInput {
  /** Identifiant stable du segment (ex. `storyId:segmentId`). */
  segmentId: string;
  /** Texte parlé du segment (texte brut, sans mise en forme). */
  script: string;
  /** Sources éditoriales du segment (noms / URL). */
  sources?: unknown;
  /** Média actif du segment (identité, licence, découpe, filtres). */
  media?: unknown;
  /** Voix TTS effective du segment. */
  voice?: string;
  /** Preset / format éditorial effectif du segment. */
  preset?: string;
  /** Paramètres de rendu (fps, dimensions, format, musique, …). */
  renderParams?: Record<string, unknown>;
}

/**
 * Entrées observables au point de transcodage d'un lot (route
 * `/api/transcode/batch/segment`) : le texte, la voix et le preset ne sont
 * pas visibles à ce niveau — ils sont couverts indirectement par les
 * empreintes d'approbation / droits / revue IA du lot, calculées côté client
 * (`src/lib/exportAuthorization.ts`). Le contenu binaire (audio + images)
 * est couvert par ses propres empreintes SHA-256.
 */
export interface BatchCacheInput {
  /** Identifiant de session de lot (ex. `batchId:batchIndex`), pour le journal. */
  batchId?: string;
  /** Empreinte d'approbation du lot (`computeTabApprovalFingerprint`). */
  approvalFingerprint?: string;
  /** Empreinte des droits médias du lot. */
  mediaRightsFingerprint?: string;
  /** Empreinte de revue des médias IA du lot. */
  aiReviewFingerprint?: string;
  fps: number;
  width: number;
  height: number;
  frameCount: number;
  expectedDuration: number;
  frameFormat: 'jpeg' | 'png' | 'webp';
  backgroundMusicAsset?: string;
  musicVolume?: number;
  musicStartOffsetSec?: number;
  transitionCueTimestampsSec?: number[];
  audioCueEvents?: Array<{ type: string; atSec: number }>;
  synthBedEnabled?: boolean;
  isDraft?: boolean;
  /** SHA-256 hexadécimal du fichier audio WAV du lot. */
  audioSha256: string;
  /** SHA-256 hexadécimal des fichiers d'images du lot, dans l'ordre des images. */
  framesSha256: string;
}

export interface SegmentCacheEntry {
  key: string;
  segmentId: string;
  outputPath: string;
  bytes: number;
  /** Durée vérifiée du MP4 mis en cache, en secondes (si connue). */
  durationSec?: number;
  createdAt: number;
  lastHitAt: number;
  hits: number;
}

export interface SegmentCacheStats {
  entries: number;
  hits: number;
  misses: number;
  sets: number;
  evictions: number;
  invalidations: number;
}

export interface SegmentCacheOptions {
  maxEntries?: number;
  /** Répertoire de persistance de l'index (hors dépôt). Absent = mémoire seule. */
  persistDir?: string;
  /** Horloge injectable (tests) ; par défaut `Date.now`. */
  clock?: () => number;
}

function normalizeCanonicalValue(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      const normalized = normalizeCanonicalValue(item);
      return normalized === undefined ? null : normalized;
    });
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(
        ([, val]) =>
          val !== undefined && typeof val !== 'function' && typeof val !== 'symbol'
      )
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = {};
    for (const [key, val] of entries) {
      const normalized = normalizeCanonicalValue(val);
      if (normalized !== undefined) {
        sorted[key] = normalized;
      }
    }
    return sorted;
  }
  return undefined;
}

/**
 * Sérialisation JSON canonique : clés triées, valeurs normalisées.
 * Deux valeurs égales au sens JSON produisent toujours la même chaîne,
 * quel que soit l'ordre d'insertion des clés.
 */
export function canonicalStringify(value: unknown): string {
  const normalized = normalizeCanonicalValue(value);
  return JSON.stringify(normalized === undefined ? null : normalized);
}

/** SHA-256 hexadécimal (64 caractères) de la forme canonique d'une valeur. */
export function sha256HexCanonical(value: unknown): string {
  return createHash('sha256').update(canonicalStringify(value), 'utf8').digest('hex');
}

function shortKey(key: string): string {
  return key.length > 24 ? `${key.slice(0, 24)}…` : key;
}

/**
 * Clé de cache d'un segment éditorial.
 * Deux entrées identiques (à l'ordre des clés près) donnent la même clé ;
 * le moindre changement d'entrée (script, sources, média, voix, preset,
 * paramètres de rendu) donne une clé différente — donc un miss.
 */
export function buildSegmentCacheKey(input: SegmentCacheInput): string {
  const payload = {
    v: SEGMENT_CACHE_VERSION,
    segmentId: String(input.segmentId ?? ''),
    script: String(input.script ?? '').trim(),
    sources: input.sources ?? null,
    media: input.media ?? null,
    voice: String(input.voice ?? '').trim(),
    preset: String(input.preset ?? '').trim(),
    renderParams: input.renderParams ?? null,
  };
  return `${SEGMENT_CACHE_KEY_PREFIX}${sha256HexCanonical(payload)}`;
}

/**
 * Clé de cache d'un lot transcodé (point de transcodage uniquement).
 * Les entrées éditoriales y sont représentées par leurs empreintes
 * d'approbation / droits / revue IA ; le contenu binaire par ses SHA-256.
 */
export function buildBatchCacheKey(input: BatchCacheInput): string {
  const payload = {
    v: SEGMENT_CACHE_VERSION,
    kind: 'batch',
    // `batchId` est volontairement exclu de la clé : le même contenu
    // téléversé dans une autre session doit donner un hit.
    approvalFingerprint: input.approvalFingerprint ?? null,
    mediaRightsFingerprint: input.mediaRightsFingerprint ?? null,
    aiReviewFingerprint: input.aiReviewFingerprint ?? null,
    fps: input.fps,
    width: input.width,
    height: input.height,
    frameCount: input.frameCount,
    expectedDuration: input.expectedDuration,
    frameFormat: input.frameFormat,
    backgroundMusicAsset: input.backgroundMusicAsset ?? null,
    musicVolume: input.musicVolume ?? null,
    musicStartOffsetSec: input.musicStartOffsetSec ?? null,
    transitionCueTimestampsSec: input.transitionCueTimestampsSec ?? null,
    audioCueEvents: input.audioCueEvents ?? null,
    synthBedEnabled: input.synthBedEnabled ?? null,
    isDraft: input.isDraft ?? false,
    audioSha256: input.audioSha256,
    framesSha256: input.framesSha256,
  };
  return `${SEGMENT_CACHE_KEY_PREFIX}${sha256HexCanonical(payload)}`;
}

function updateHashFromFile(
  hash: ReturnType<typeof createHash>,
  filePath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk: Buffer | string) => {
      hash.update(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    stream.on('end', () => {
      resolve();
    });
  });
}

/** SHA-256 hexadécimal d'un fichier, lu en flux (sans tout charger en mémoire). */
export async function hashFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await updateHashFromFile(hash, filePath);
  return hash.digest('hex');
}

/**
 * SHA-256 hexadécimal de la concaténation de plusieurs fichiers, dans
 * l'ordre donné (l'appelant trie les chemins pour un résultat déterministe).
 * Un seul fichier donne le même résultat que `hashFileSha256`.
 */
export async function hashFilesSha256(filePaths: string[]): Promise<string> {
  const hash = createHash('sha256');
  for (const filePath of filePaths) {
    await updateHashFromFile(hash, filePath);
  }
  return hash.digest('hex');
}

/**
 * Répertoire de persistance suggéré pour l'index disque (hors dépôt,
 * dans le temporaire du système). Le cache n'écrit jamais dans le dépôt.
 */
export function defaultSegmentCachePersistDir(): string {
  return path.join(os.tmpdir(), 'ai-news-studio', 'segment-cache');
}

interface PersistedIndex {
  v: number;
  entries: SegmentCacheEntry[];
}

export class SegmentCache {
  private readonly entriesMap = new Map<string, SegmentCacheEntry>();
  private readonly maxEntries: number;
  private readonly persistDir: string | undefined;
  private readonly clock: () => number;
  private statsHits = 0;
  private statsMisses = 0;
  private statsSets = 0;
  private statsEvictions = 0;
  private statsInvalidations = 0;

  constructor(options: SegmentCacheOptions = {}) {
    this.maxEntries = Math.max(
      1,
      Math.floor(options.maxEntries ?? DEFAULT_SEGMENT_CACHE_MAX_ENTRIES)
    );
    this.persistDir = options.persistDir;
    this.clock = options.clock ?? Date.now;
    if (this.persistDir) {
      this.loadPersistedIndex();
    }
  }

  get size(): number {
    return this.entriesMap.size;
  }

  /** Lecture : hit si la clé existe, miss sinon (journalisé dans les deux cas). */
  get(key: string): SegmentCacheEntry | undefined {
    const entry = this.entriesMap.get(key);
    if (!entry) {
      this.statsMisses += 1;
      console.info(`[Cache segment] MISS clé=${shortKey(key)}`);
      return undefined;
    }
    entry.hits += 1;
    entry.lastHitAt = this.clock();
    // Marquer comme récemment utilisé (éviction LRU).
    this.entriesMap.delete(key);
    this.entriesMap.set(key, entry);
    this.statsHits += 1;
    console.info(
      `[Cache segment] HIT clé=${shortKey(key)} segment=${entry.segmentId} succès=${entry.hits}`
    );
    if (this.persistDir) {
      this.savePersistedIndex();
    }
    return { ...entry };
  }

  has(key: string): boolean {
    return this.entriesMap.has(key);
  }

  /** Écriture : toute entrée existante sous la même clé est remplacée. */
  set(input: {
    key: string;
    segmentId: string;
    outputPath: string;
    bytes: number;
    durationSec?: number;
  }): SegmentCacheEntry {
    if (!input.key || !input.segmentId || !input.outputPath) {
      throw new Error('Entrée de cache de segment incomplète (clé, segment et chemin requis).');
    }
    if (!Number.isFinite(input.bytes) || input.bytes < 0) {
      throw new Error('Taille de sortie de cache de segment invalide.');
    }
    const now = this.clock();
    const entry: SegmentCacheEntry = {
      key: input.key,
      segmentId: input.segmentId,
      outputPath: input.outputPath,
      bytes: Math.floor(input.bytes),
      ...(input.durationSec !== undefined ? { durationSec: input.durationSec } : {}),
      createdAt: now,
      lastHitAt: now,
      hits: 0,
    };
    this.entriesMap.delete(input.key);
    this.entriesMap.set(input.key, entry);
    this.statsSets += 1;
    while (this.entriesMap.size > this.maxEntries) {
      const oldestKey = this.entriesMap.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      // L'éviction retire l'index uniquement : le fichier reste propriété de l'appelant.
      this.entriesMap.delete(oldestKey);
      this.statsEvictions += 1;
    }
    console.info(
      `[Cache segment] SET clé=${shortKey(input.key)} segment=${input.segmentId} entrées=${this.entriesMap.size}`
    );
    if (this.persistDir) {
      this.savePersistedIndex();
    }
    return { ...entry };
  }

  /** Invalidation par clé exacte. Retourne vrai si une entrée a été retirée. */
  invalidateByKey(key: string): boolean {
    const removed = this.entriesMap.delete(key);
    if (removed) {
      this.statsInvalidations += 1;
      console.info(`[Cache segment] INVALIDATION clé=${shortKey(key)}`);
      if (this.persistDir) {
        this.savePersistedIndex();
      }
    }
    return removed;
  }

  /** Invalidation de toutes les entrées d'un segment (toutes clés confondues). */
  invalidateBySegment(segmentId: string): number {
    let removed = 0;
    for (const [key, entry] of Array.from(this.entriesMap.entries())) {
      if (entry.segmentId === segmentId) {
        this.entriesMap.delete(key);
        removed += 1;
      }
    }
    if (removed > 0) {
      this.statsInvalidations += removed;
      console.info(
        `[Cache segment] INVALIDATION segment=${segmentId} entrées=${removed}`
      );
      if (this.persistDir) {
        this.savePersistedIndex();
      }
    }
    return removed;
  }

  stats(): SegmentCacheStats {
    return {
      entries: this.entriesMap.size,
      hits: this.statsHits,
      misses: this.statsMisses,
      sets: this.statsSets,
      evictions: this.statsEvictions,
      invalidations: this.statsInvalidations,
    };
  }

  clear(): void {
    this.entriesMap.clear();
    this.statsHits = 0;
    this.statsMisses = 0;
    this.statsSets = 0;
    this.statsEvictions = 0;
    this.statsInvalidations = 0;
    if (this.persistDir) {
      this.savePersistedIndex();
    }
  }

  private indexPath(): string {
    return path.join(this.persistDir as string, SEGMENT_CACHE_INDEX_FILENAME);
  }

  private loadPersistedIndex(): void {
    try {
      const raw = fs.readFileSync(this.indexPath(), 'utf8');
      const parsed = JSON.parse(raw) as PersistedIndex;
      if (!parsed || parsed.v !== SEGMENT_CACHE_VERSION || !Array.isArray(parsed.entries)) {
        return;
      }
      for (const entry of parsed.entries) {
        if (
          typeof entry?.key !== 'string' ||
          typeof entry?.segmentId !== 'string' ||
          typeof entry?.outputPath !== 'string' ||
          !fs.existsSync(entry.outputPath)
        ) {
          continue;
        }
        this.entriesMap.set(entry.key, {
          key: entry.key,
          segmentId: entry.segmentId,
          outputPath: entry.outputPath,
          bytes: Number.isFinite(entry.bytes) ? entry.bytes : 0,
          ...(entry.durationSec !== undefined ? { durationSec: entry.durationSec } : {}),
          createdAt: entry.createdAt ?? this.clock(),
          lastHitAt: entry.lastHitAt ?? this.clock(),
          hits: entry.hits ?? 0,
        });
      }
    } catch {
      // Index absent ou corrompu : repartir d'un cache vide, sans échouer.
      console.warn('[Cache segment] Index disque illisible ou absent, cache vide.');
    }
  }

  private savePersistedIndex(): void {
    try {
      const dir = this.persistDir as string;
      fs.mkdirSync(dir, { recursive: true });
      const payload: PersistedIndex = {
        v: SEGMENT_CACHE_VERSION,
        entries: Array.from(this.entriesMap.values()),
      };
      const tmpPath = path.join(dir, `${SEGMENT_CACHE_INDEX_FILENAME}.tmp`);
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpPath, this.indexPath());
    } catch (err) {
      console.warn(
        '[Cache segment] Écriture de l’index disque impossible.',
        err instanceof Error ? err.message : String(err)
      );
    }
  }
}

let defaultCache = new SegmentCache();

/** Instance partagée par défaut (mémoire seule). */
export function getDefaultSegmentCache(): SegmentCache {
  return defaultCache;
}

/**
 * Reconfigure l'instance partagée (démarrage serveur). À n'appeler qu'une
 * fois, avant le premier rendu ; les tests utilisent `resetSegmentCacheForTesting`.
 */
export function configureSegmentCache(options: SegmentCacheOptions): SegmentCache {
  defaultCache = new SegmentCache(options);
  return defaultCache;
}

export function getCachedSegment(key: string): SegmentCacheEntry | undefined {
  return defaultCache.get(key);
}

export function setCachedSegment(input: {
  key: string;
  segmentId: string;
  outputPath: string;
  bytes: number;
  durationSec?: number;
}): SegmentCacheEntry {
  return defaultCache.set(input);
}

export function invalidateCachedSegmentByKey(key: string): boolean {
  return defaultCache.invalidateByKey(key);
}

export function invalidateCachedSegmentsById(segmentId: string): number {
  return defaultCache.invalidateBySegment(segmentId);
}

export function getSegmentCacheStats(): SegmentCacheStats {
  return defaultCache.stats();
}

export function resetSegmentCacheForTesting(): void {
  defaultCache.clear();
}
