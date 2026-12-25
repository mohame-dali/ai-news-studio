import type { MediaRightsAudit, ProjectOption } from "@/types";
import type { GenerationRecord } from "./storage";
import { evaluateEditionGate } from "./editorialGate";
import { evaluateEditionMediaRights } from "./renderedMedia";

import type { TrackerItem } from "./topicTracker";

export const IDB_DB_NAME = "videofy_news_studio_db";
export const IDB_DB_VERSION = 2;

export const STORE_GENERATIONS = "generations";
export const STORE_PROJECTS = "projects";
export const STORE_AUDIO_BLOBS = "audioBlobs";
export const STORE_MEDIA_CACHE = "mediaCache";
export const STORE_RIGHTS_AUDITS = "rightsAudits";
export const STORE_TRACKER_ITEMS = "trackerItems";

export const MEDIA_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface StoredAudioRecord {
  id: string;
  mimeType: string;
  durationSec: number;
  arrayBuffer: ArrayBuffer;
  createdAt: string;
}

export interface StoredMediaCacheRecord<T = unknown> {
  cacheKey: string;
  provider: string;
  query: string;
  items: T[];
  cachedAt: number;
  expiresAt: number;
}

export interface StoredRightsAuditRecord extends MediaRightsAudit {
  auditKey: string;
  segmentId?: string;
  storyId?: string;
}

export interface ProjectBackupEnvelope {
  schemaVersion: 1;
  app: "ai-news-studio";
  exportedAt: string;
  complianceWarnings?: string[];
  generation: GenerationRecord;
  trackerItems?: TrackerItem[];
}

const memoryFallbackStores = {
  generations: new Map<string, GenerationRecord>(),
  projects: new Map<string, ProjectOption>(),
  audioBlobs: new Map<string, StoredAudioRecord>(),
  mediaCache: new Map<string, StoredMediaCacheRecord>(),
  rightsAudits: new Map<string, StoredRightsAuditRecord>(),
  trackerItems: new Map<string, TrackerItem>(),
};

export interface IdbWriteResult {
  ok: boolean;
  reason?: "indexeddb_unavailable" | "write_failed";
  error?: string;
}

let customIndexedDbFactory: IDBFactory | null = null;
let dbPromise: Promise<IDBDatabase | null> | null = null;
let lastIdbAvailable: boolean | null = null;

function getIndexedDbFactory(): IDBFactory | null {
  if (customIndexedDbFactory) {
    return customIndexedDbFactory;
  }
  if (typeof globalThis !== "undefined" && "indexedDB" in globalThis && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  return null;
}

export function configureIndexedDbFactory(factory?: IDBFactory | null): void {
  customIndexedDbFactory = factory ?? null;
  dbPromise = null;
  lastIdbAvailable = null;
}

export function getLastIndexedDbAvailability(): boolean | null {
  return lastIdbAvailable;
}

export async function isIndexedDbAvailable(): Promise<boolean> {
  const db = await openStudioDatabase();
  return db !== null;
}

export function clearIndexedDbMemoryFallback(): void {
  memoryFallbackStores.generations.clear();
  memoryFallbackStores.projects.clear();
  memoryFallbackStores.audioBlobs.clear();
  memoryFallbackStores.mediaCache.clear();
  memoryFallbackStores.rightsAudits.clear();
  memoryFallbackStores.trackerItems.clear();
}

export function openStudioDatabase(): Promise<IDBDatabase | null> {
  const factory = getIndexedDbFactory();
  if (!factory) {
    lastIdbAvailable = false;
    return Promise.resolve(null);
  }
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve) => {
    try {
      const request = factory.open(IDB_DB_NAME, IDB_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_GENERATIONS)) {
          db.createObjectStore(STORE_GENERATIONS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
          db.createObjectStore(STORE_PROJECTS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_AUDIO_BLOBS)) {
          db.createObjectStore(STORE_AUDIO_BLOBS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_MEDIA_CACHE)) {
          db.createObjectStore(STORE_MEDIA_CACHE, { keyPath: "cacheKey" });
        }
        if (!db.objectStoreNames.contains(STORE_RIGHTS_AUDITS)) {
          db.createObjectStore(STORE_RIGHTS_AUDITS, { keyPath: "auditKey" });
        }
        if (!db.objectStoreNames.contains(STORE_TRACKER_ITEMS)) {
          db.createObjectStore(STORE_TRACKER_ITEMS, { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        lastIdbAvailable = true;
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        lastIdbAvailable = false;
        resolve(null);
      };
      request.onblocked = () => {
        lastIdbAvailable = false;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      lastIdbAvailable = false;
      resolve(null);
    }
  });

  return dbPromise;
}

function normalizeStorageWriteError(rawErr: unknown): Error {
  if (rawErr instanceof Error) {
    return rawErr;
  }
  if (rawErr && typeof rawErr === "object") {
    const obj = rawErr as { name?: unknown; message?: unknown; code?: unknown };
    const message =
      typeof obj.message === "string" && obj.message.trim()
        ? obj.message
        : "Erreur d'écriture IndexedDB.";
    const err = new Error(message);
    if (typeof obj.name === "string" && obj.name.trim()) {
      err.name = obj.name;
    } else if (obj.code === 22) {
      err.name = "QuotaExceededError";
    }
    return err;
  }
  return new Error(
    typeof rawErr === "string" && rawErr.trim() ? rawErr : "Erreur d'écriture IndexedDB."
  );
}

function idbPutWithStatus<T>(storeName: string, value: T): Promise<IdbWriteResult> {
  return openStudioDatabase().then(
    (db) =>
      new Promise((resolve, reject) => {
        if (!db) {
          lastIdbAvailable = false;
          resolve({
            ok: false,
            reason: "indexeddb_unavailable",
            error: "IndexedDB indisponible dans ce navigateur.",
          });
          return;
        }
        let settled = false;
        const fail = (rawErr: unknown) => {
          if (settled) return;
          settled = true;
          reject(normalizeStorageWriteError(rawErr));
        };
        try {
          const tx = db.transaction(storeName, "readwrite");
          const req = tx.objectStore(storeName).put(value) as IDBRequest | undefined;
          tx.oncomplete = () => {
            if (!settled) {
              settled = true;
              lastIdbAvailable = true;
              resolve({ ok: true });
            }
          };
          tx.onerror = () => fail(tx.error || req?.error);
          tx.onabort = () =>
            fail(tx.error || req?.error || new Error("Transaction IndexedDB interrompue."));
          if (req && typeof req === "object" && "onerror" in req) {
            req.onerror = () => fail(req.error || tx.error);
          }
        } catch (err) {
          fail(err);
        }
      })
  );
}

function idbPut<T>(storeName: string, value: T): Promise<void> {
  return idbPutWithStatus(storeName, value).then(() => undefined);
}

function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | null> {
  return openStudioDatabase().then(
    (db) =>
      new Promise((resolve) => {
        if (!db) {
          resolve(null);
          return;
        }
        try {
          const tx = db.transaction(storeName, "readonly");
          const req = tx.objectStore(storeName).get(key);
          req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      })
  );
}

function idbGetAll<T>(storeName: string): Promise<T[]> {
  return openStudioDatabase().then(
    (db) =>
      new Promise((resolve) => {
        if (!db) {
          resolve([]);
          return;
        }
        try {
          const tx = db.transaction(storeName, "readonly");
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as T[]) : []);
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      })
  );
}

function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  return openStudioDatabase().then(
    (db) =>
      new Promise((resolve) => {
        if (!db) {
          resolve();
          return;
        }
        try {
          const tx = db.transaction(storeName, "readwrite");
          tx.objectStore(storeName).delete(key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      })
  );
}

export async function idbSaveGeneration(record: GenerationRecord): Promise<IdbWriteResult> {
  const cloned = JSON.parse(JSON.stringify(record)) as GenerationRecord;
  memoryFallbackStores.generations.set(cloned.id, cloned);
  return idbPutWithStatus(STORE_GENERATIONS, cloned);
}

export async function idbGetGeneration(id: string): Promise<GenerationRecord | null> {
  const fromDb = await idbGet<GenerationRecord>(STORE_GENERATIONS, id);
  if (fromDb) {
    memoryFallbackStores.generations.set(id, fromDb);
    return fromDb;
  }
  return memoryFallbackStores.generations.get(id) ?? null;
}

export async function idbGetAllGenerations(): Promise<Record<string, GenerationRecord>> {
  const fromDb = await idbGetAll<GenerationRecord>(STORE_GENERATIONS);
  const result: Record<string, GenerationRecord> = {};
  for (const [k, v] of memoryFallbackStores.generations.entries()) {
    result[k] = v;
  }
  for (const item of fromDb) {
    if (item && item.id) {
      result[item.id] = item;
      memoryFallbackStores.generations.set(item.id, item);
    }
  }
  return result;
}

export async function idbSaveProject(project: ProjectOption): Promise<IdbWriteResult> {
  const cloned = { ...project };
  memoryFallbackStores.projects.set(cloned.id, cloned);
  return idbPutWithStatus(STORE_PROJECTS, cloned);
}

export async function idbGetAllProjects(): Promise<ProjectOption[]> {
  const fromDb = await idbGetAll<ProjectOption>(STORE_PROJECTS);
  const merged = new Map<string, ProjectOption>();
  for (const p of memoryFallbackStores.projects.values()) {
    merged.set(p.id, p);
  }
  for (const p of fromDb) {
    if (p && p.id) {
      merged.set(p.id, p);
      memoryFallbackStores.projects.set(p.id, p);
    }
  }
  return Array.from(merged.values());
}

export async function idbDeleteGeneration(id: string): Promise<void> {
  memoryFallbackStores.generations.delete(id);
  await idbDelete(STORE_GENERATIONS, id);
}

export async function idbDeleteProject(id: string): Promise<void> {
  memoryFallbackStores.projects.delete(id);
  await idbDelete(STORE_PROJECTS, id);
}

export async function saveAudioBlobRecord(params: {
  id: string;
  blob: Blob;
  durationSec: number;
  mimeType?: string;
}): Promise<StoredAudioRecord> {
  const arrayBuffer = await params.blob.arrayBuffer();
  const record: StoredAudioRecord = {
    id: params.id,
    mimeType: params.mimeType || params.blob.type || "audio/webm",
    durationSec: Number.isFinite(params.durationSec) && params.durationSec > 0
      ? Number(params.durationSec.toFixed(2))
      : 0.1,
    arrayBuffer,
    createdAt: new Date().toISOString(),
  };
  memoryFallbackStores.audioBlobs.set(record.id, record);
  await idbPut(STORE_AUDIO_BLOBS, record);
  return record;
}

export async function getAudioBlobRecord(
  id: string
): Promise<{ blob: Blob; durationSec: number; mimeType: string; createdAt: string } | null> {
  const fromDb = await idbGet<StoredAudioRecord>(STORE_AUDIO_BLOBS, id);
  const found = fromDb || memoryFallbackStores.audioBlobs.get(id) || null;
  if (!found || !found.arrayBuffer) return null;
  memoryFallbackStores.audioBlobs.set(id, found);
  const mimeType = found.mimeType || "audio/webm";
  const blob = new Blob([found.arrayBuffer], { type: mimeType });
  return {
    blob,
    durationSec: found.durationSec,
    mimeType,
    createdAt: found.createdAt,
  };
}

export async function deleteAudioBlobRecord(id: string): Promise<void> {
  memoryFallbackStores.audioBlobs.delete(id);
  await idbDelete(STORE_AUDIO_BLOBS, id);
}

export function makeMediaCacheKey(provider: string, query: string): string {
  return `${provider.toLowerCase().trim()}::${query.toLowerCase().trim()}`;
}

export async function getCachedMediaSearch<T = unknown>(
  provider: string,
  query: string,
  nowMs = Date.now()
): Promise<T[] | null> {
  const cacheKey = makeMediaCacheKey(provider, query);
  const fromDb = await idbGet<StoredMediaCacheRecord<T>>(STORE_MEDIA_CACHE, cacheKey);
  const record =
    fromDb ||
    (memoryFallbackStores.mediaCache.get(cacheKey) as StoredMediaCacheRecord<T> | undefined) ||
    null;

  if (!record) return null;
  if (typeof record.expiresAt === "number" && nowMs > record.expiresAt) {
    memoryFallbackStores.mediaCache.delete(cacheKey);
    await idbDelete(STORE_MEDIA_CACHE, cacheKey);
    return null;
  }
  return Array.isArray(record.items) ? record.items : null;
}

export async function setCachedMediaSearch<T = unknown>(
  provider: string,
  query: string,
  items: T[],
  ttlMs = MEDIA_CACHE_TTL_MS,
  nowMs = Date.now()
): Promise<void> {
  const cacheKey = makeMediaCacheKey(provider, query);
  const record: StoredMediaCacheRecord<T> = {
    cacheKey,
    provider,
    query,
    items,
    cachedAt: nowMs,
    expiresAt: nowMs + ttlMs,
  };
  memoryFallbackStores.mediaCache.set(cacheKey, record);
  await idbPut(STORE_MEDIA_CACHE, record);
}

export async function saveRightsAuditRecord(
  audit: MediaRightsAudit,
  context?: { storyId?: string; segmentId?: string }
): Promise<StoredRightsAuditRecord> {
  const auditKey = `${audit.mediaId}::${audit.hash}`;
  const record: StoredRightsAuditRecord = {
    ...audit,
    auditKey,
    ...(context?.storyId ? { storyId: context.storyId } : {}),
    ...(context?.segmentId ? { segmentId: context.segmentId } : {}),
  };
  memoryFallbackStores.rightsAudits.set(auditKey, record);
  await idbPut(STORE_RIGHTS_AUDITS, record);
  return record;
}

export async function getAllRightsAuditRecords(): Promise<StoredRightsAuditRecord[]> {
  const fromDb = await idbGetAll<StoredRightsAuditRecord>(STORE_RIGHTS_AUDITS);
  const merged = new Map<string, StoredRightsAuditRecord>();
  for (const r of memoryFallbackStores.rightsAudits.values()) {
    merged.set(r.auditKey, r);
  }
  for (const r of fromDb) {
    if (r && r.auditKey) {
      merged.set(r.auditKey, r);
      memoryFallbackStores.rightsAudits.set(r.auditKey, r);
    }
  }
  return Array.from(merged.values());
}

export async function idbGetAllTrackerItems(): Promise<TrackerItem[]> {
  const fromDb = await idbGetAll<TrackerItem>(STORE_TRACKER_ITEMS);
  const merged = new Map<string, TrackerItem>();
  for (const item of memoryFallbackStores.trackerItems.values()) {
    merged.set(item.id, item);
  }
  for (const item of fromDb) {
    if (item && typeof item.id === "string") {
      merged.set(item.id, item);
      memoryFallbackStores.trackerItems.set(item.id, item);
    }
  }
  return Array.from(merged.values());
}

export async function idbSaveTrackerItem(item: TrackerItem): Promise<void> {
  memoryFallbackStores.trackerItems.set(item.id, item);
  await idbPut(STORE_TRACKER_ITEMS, item);
}

export async function idbDeleteTrackerItem(id: string): Promise<void> {
  memoryFallbackStores.trackerItems.delete(id);
  await idbDelete(STORE_TRACKER_ITEMS, id);
}

export async function idbSaveAllTrackerItems(items: TrackerItem[]): Promise<void> {
  memoryFallbackStores.trackerItems.clear();
  for (const item of items) {
    memoryFallbackStores.trackerItems.set(item.id, item);
  }
  const db = await openStudioDatabase();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_TRACKER_ITEMS, "readwrite");
      const store = tx.objectStore(STORE_TRACKER_ITEMS);
      store.clear();
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

const SENSITIVE_KEY_PATTERN =
  /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|credentials|private[_-]?key|client[_-]?secret|bearer|authorization|studio[_-]?access[_-]?token|export[_-]?auth[_-]?secret|export[_-]?authorization|ollama[_-]?api[_-]?key|gemini[_-]?api[_-]?key|openai[_-]?api[_-]?key)$/i;

function sanitizeBackupValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (seen.has(value)) return undefined;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeBackupValue(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    if (val !== undefined) {
      out[key] = sanitizeBackupValue(val, seen);
    }
  }
  return out;
}

export function sanitizeGenerationForBackup(record: GenerationRecord): GenerationRecord {
  return sanitizeBackupValue(record) as GenerationRecord;
}

export function evaluateBackupComplianceWarnings(record: GenerationRecord): string[] {
  const warnings: string[] = [];
  const tabs = Array.isArray(record?.data) ? record.data : [];
  const gate = evaluateEditionGate(tabs, record?.config);
  const rights = evaluateEditionMediaRights(tabs);

  if (!gate.canExport) {
    warnings.push(
      "Attention : cette sauvegarde contient un ou plusieurs sujets non approuvés (export MP4 bloqué tant que l'approbation n'est pas finalisée)."
    );
  }
  const hasPendingOrRejectedAi = rights.segments.some(
    (seg) => seg.isAiReconstruction && seg.isBlocked
  );
  if (hasPendingOrRejectedAi) {
    warnings.push(
      "Attention : une ou plusieurs illustrations générées par IA sont en attente de validation ou refusées."
    );
  }
  if (rights.blockingIssues.some((issue) => !rights.segments.find((s) => s.segmentId === issue.segmentId && s.isAiReconstruction))) {
    warnings.push(
      "Attention : certains médias externes utilisés ont des droits ou licences non résolus."
    );
  }
  return warnings;
}

export function serializeGenerationBackup(
  record: GenerationRecord,
  trackerItems?: TrackerItem[]
): string {
  const sanitized = sanitizeGenerationForBackup(record);
  const complianceWarnings = evaluateBackupComplianceWarnings(sanitized);
  const envelope: ProjectBackupEnvelope = {
    schemaVersion: 1,
    app: "ai-news-studio",
    exportedAt: new Date().toISOString(),
    ...(complianceWarnings.length > 0 ? { complianceWarnings } : {}),
    generation: sanitized,
    ...(Array.isArray(trackerItems) && trackerItems.length > 0
      ? { trackerItems: sanitizeBackupValue(trackerItems) as TrackerItem[] }
      : {}),
  };
  return JSON.stringify(envelope, null, 2);
}

export function parseGenerationBackupJson(rawJson: string): GenerationRecord {
  const parsed = JSON.parse(rawJson) as
    | Partial<ProjectBackupEnvelope>
    | Partial<GenerationRecord>;

  let candidate: Partial<GenerationRecord> | null = null;
  if (parsed && typeof parsed === "object" && "generation" in parsed && parsed.generation) {
    candidate = parsed.generation;
  } else if (parsed && typeof parsed === "object" && "data" in parsed && Array.isArray(parsed.data)) {
    candidate = parsed as Partial<GenerationRecord>;
  }

  if (!candidate || !candidate.id || !Array.isArray(candidate.data) || !candidate.config) {
    const isLegacyManuscriptsBackup =
      parsed &&
      typeof parsed === "object" &&
      "manuscripts" in parsed &&
      Array.isArray((parsed as { manuscripts?: unknown }).manuscripts);
    if (isLegacyManuscriptsBackup) {
      throw new Error(
        "Format de sauvegarde legacy ({ manuscripts, config, articleUrls }) non pris en charge : il manque les champs requis (id, data). Exportez une sauvegarde récente au format { generation } ou { id, data, config }."
      );
    }
    throw new Error(
      "Fichier de sauvegarde JSON invalide ou incomplet (formats supportés : { generation: GenerationRecord } ou { id, data, config })."
    );
  }

  return sanitizeGenerationForBackup(candidate as GenerationRecord);
}
