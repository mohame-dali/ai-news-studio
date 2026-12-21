import {
  ApprovalProductionContext,
  ArticleSourceData,
  Config,
  EditionBroadcastStyle,
  EditionMetadata,
  EditorialApprovalRecord,
  EditorialLayoutMode,
  EditorialStatus,
  NewsCategory,
  ProjectOption,
  Tab,
  normalizeNewsCategory,
} from "@/types";
import type { EditorialStylePresetId } from "@/config/motionConfig";
import {
  applyEditorialStylePresetToConfig,
  buildDefaultConfig,
  defaultBrands,
} from "./constants";
import { sampleNewsStories, sampleSourceArticles } from "./sampleStories";
import { evaluateEditionGate } from "./editorialGate";
import {
  type InvalidatedStoryInfo,
  computeTabApprovalFingerprint,
  createScriptSnapshot,
  ensureUniqueTabStoryIds,
  extractApprovalProductionContext,
  getTabStoryId,
  isTabApprovalValid,
  revalidateApprovedTabs,
} from "./scriptFingerprint";
import {
  computeEditionAiReviewFingerprint,
  computeEditionMediaRightsFingerprint,
} from "./exportAuthorization";
import {
  deleteAudioBlobRecord,
  evaluateBackupComplianceWarnings,
  idbDeleteGeneration,
  idbDeleteProject,
  idbGetAllGenerations,
  idbGetAllProjects,
  idbGetGeneration,
  idbSaveGeneration,
  idbSaveProject,
  isIndexedDbAvailable,
  parseGenerationBackupJson,
  sanitizeGenerationForBackup,
  serializeGenerationBackup,
} from "./indexedDbStorage";

export type GenerationRecord = {
  id: string;
  projectId: string;
  brandId: string;
  config: Config;
  data: Tab[];
  project: ProjectOption;
  edition?: EditionMetadata;
  createdDate: string;
  updatedAt: string;
  editorialStatus?: EditorialStatus;
  originalArticle?: ArticleSourceData;
};

export type { InvalidatedStoryInfo };
export { revalidateApprovedTabs };

export type StorageFailureKind =
  | "quota_exceeded"
  | "indexeddb_error"
  | "serialization_error"
  | "unknown";

export type StoragePersistenceMode = "indexeddb" | "localstorage_only" | "memory_only";

export interface StoragePersistenceState {
  mode: StoragePersistenceMode;
  idbAvailable: boolean;
  degraded: boolean;
  lastError?: string;
  updatedAt: string;
}

export type StoragePersistenceListener = (state: StoragePersistenceState) => void;

export interface StoragePersistenceStatus {
  ok: boolean;
  kind?: StorageFailureKind;
  isQuotaExceeded: boolean;
  message?: string;
  recommendedAction?: string;
  recordId?: string;
  timestamp: string;
  localStoragePersisted: boolean;
  indexedDbFailed?: boolean;
  persistenceMode?: StoragePersistenceMode;
  degraded?: boolean;
}

export type StorageErrorListener = (status: StoragePersistenceStatus) => void;

const STORAGE_KEY_GENERATIONS = "videofy_generations";
const STORAGE_KEY_PROJECTS = "videofy_projects";

export const BUILT_IN_PRESETS: ProjectOption[] = [
  {
    id: "arctic-climate-summit",
    name: "Station Arctique du Spitzberg (Climat)",
    isUserSaved: false,
  },
  {
    id: "mars-water-discovery",
    name: "Mission Martienne — Eau Liquide",
    isUserSaved: false,
  },
];

export const BUILT_IN_PRESET_PROJECT_IDS = new Set<string>([
  "arctic-climate-summit",
  "mars-water-discovery",
  ...Object.keys(sampleNewsStories),
]);

export function isBuiltInPresetProject(
  projectOrId: Pick<ProjectOption, "id"> | string | null | undefined
): boolean {
  if (!projectOrId) return false;
  const rawId = typeof projectOrId === "string" ? projectOrId : projectOrId.id;
  const id = rawId?.trim();
  return Boolean(id && BUILT_IN_PRESET_PROJECT_IDS.has(id));
}

export function isUserSavedProject(
  projectOrId: ProjectOption | string | null | undefined
): boolean {
  if (!projectOrId) return false;
  if (typeof projectOrId === "string") {
    return Boolean(projectOrId.trim()) && !isBuiltInPresetProject(projectOrId);
  }
  if (!projectOrId.id || isBuiltInPresetProject(projectOrId)) {
    return false;
  }
  return projectOrId.isUserSaved !== false;
}

export function formatSavedProjectTimestamp(dateInput?: string | Date | null): string {
  if (!dateInput) return "";
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${dd}/${mm} ${hh}:${min}`;
}

const GENERIC_EDITION_TITLE_PATTERN =
  /^(?:[ÉE]dition(?:\s+du\s+\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)?(?:\s*\(\d+\s+sujets?\))?|[ÉE]dition\s+\d+\s+sujets?|Top\s+5\s+des\s+derni[eè]res\s+24h(?:\s*\(\d+\s+sujets?\))?|L['’]actualit[eé]\s+en\s+1\s+minute(?:\s*\(\d+\s+sujets?\))?)$/i;

export function isGenericEditionTitle(title?: string | null): boolean {
  const trimmed = (title || "").trim();
  if (!trimmed) return true;
  return GENERIC_EDITION_TITLE_PATTERN.test(trimmed);
}

function truncateHeadline(raw: string, maxLen = 68): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  const sliced = cleaned.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const base = lastSpace > 24 ? sliced.slice(0, lastSpace) : sliced;
  return `${base.replace(/[,:;.\-–—\s]+$/g, "")}…`;
}

export function extractLeadHeadlineFromTabs(tabs?: Tab[]): string {
  if (!Array.isArray(tabs) || tabs.length === 0) return "";
  for (const tab of tabs) {
    const candidate =
      tab?.manuscript?.meta?.title?.trim() || tab?.originalArticle?.title?.trim() || "";
    if (candidate && !isGenericEditionTitle(candidate)) {
      return truncateHeadline(candidate);
    }
  }
  return "";
}

export function deriveSavedProjectDisplayTitle(params: {
  rawTitle?: string;
  tabs?: Tab[];
  edition?: EditionMetadata;
  broadcastStyle?: EditionBroadcastStyle;
  createdDate?: string;
  updatedAt?: string;
}): string {
  const trimmed = (params.rawTitle || "").trim();
  if (trimmed && !isGenericEditionTitle(trimmed)) {
    return trimmed;
  }

  const leadHeadline = extractLeadHeadlineFromTabs(params.tabs);
  const storyCount = Array.isArray(params.tabs)
    ? params.tabs.length
    : params.edition?.storyCount || 0;
  const style = params.broadcastStyle || params.edition?.broadcastStyle;
  const stamp = formatSavedProjectTimestamp(
    params.edition?.editionDate || params.updatedAt || params.createdDate
  );

  const stylePrefix =
    style === "TOP_5_24H" || /^Top\s+5/i.test(trimmed)
      ? "Top 5"
      : style === "ONE_MINUTE_BRIEF" || /1\s+minute/i.test(trimmed)
        ? "1 min"
        : "";

  if (leadHeadline) {
    if (stylePrefix) {
      return `${stylePrefix}${stamp ? ` (${stamp})` : ""} • ${leadHeadline}`;
    }
    if (storyCount > 1) {
      return `${leadHeadline} (+${storyCount - 1})${stamp ? ` • ${stamp}` : ""}`;
    }
    return `${leadHeadline}${stamp ? ` • ${stamp}` : ""}`;
  }

  if (stylePrefix) {
    return `${stylePrefix}${stamp ? ` (${stamp})` : ""}`;
  }
  if (trimmed) {
    const withoutSingularSujets = trimmed.replace(/\s*\(1\s+sujets?\)$/i, "").trim();
    return stamp ? `${withoutSingularSujets} • ${stamp}` : withoutSingularSujets;
  }
  return stamp ? `Édition • ${stamp}` : "Sujet d'actualité sauvegardé";
}

// Authoritative in-memory mirror keeps synchronous APIs fast and resilient even when
// localStorage hits browser quota limits on large multi-story projects.
let memoryGenerationsCache: Record<string, GenerationRecord> = {};
let memoryProjectsCache: ProjectOption[] | null = null;
let hydrationPromise: Promise<{ migratedCount: number; totalCount: number }> | null = null;
let lastStoragePersistenceStatus: StoragePersistenceStatus | null = null;
const storageErrorListeners = new Set<StorageErrorListener>();
let storagePersistenceState: StoragePersistenceState = {
  mode: "indexeddb",
  idbAvailable: true,
  degraded: false,
  updatedAt: new Date(0).toISOString(),
};
const storagePersistenceListeners = new Set<StoragePersistenceListener>();

function probeLocalStorageWritable(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    const probeKey = "__videofy_storage_probe__";
    localStorage.setItem(probeKey, "1");
    localStorage.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

function updateStoragePersistenceState(next: {
  mode: StoragePersistenceMode;
  idbAvailable: boolean;
  degraded: boolean;
  lastError?: string;
}): StoragePersistenceState {
  const prev = storagePersistenceState;
  const changed =
    prev.mode !== next.mode ||
    prev.idbAvailable !== next.idbAvailable ||
    prev.degraded !== next.degraded ||
    prev.lastError !== next.lastError;
  storagePersistenceState = {
    mode: next.mode,
    idbAvailable: next.idbAvailable,
    degraded: next.degraded,
    ...(next.lastError ? { lastError: next.lastError } : {}),
    updatedAt: new Date().toISOString(),
  };
  if (changed) {
    for (const listener of storagePersistenceListeners) {
      try {
        listener(storagePersistenceState);
      } catch (err) {
        console.warn("[Storage] Error inside persistence status listener:", err);
      }
    }
  }
  return storagePersistenceState;
}

export function getStoragePersistenceStatus(): StoragePersistenceState {
  return { ...storagePersistenceState };
}

export function subscribeStoragePersistenceStatus(
  listener: StoragePersistenceListener
): () => void {
  storagePersistenceListeners.add(listener);
  return () => {
    storagePersistenceListeners.delete(listener);
  };
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return typeof err === "string" && /quota/i.test(err);
  }
  const obj = err as { name?: unknown; message?: unknown; code?: unknown };
  const name = typeof obj.name === "string" ? obj.name : "";
  const message = typeof obj.message === "string" ? obj.message : "";
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    obj.code === 22 ||
    obj.code === 1014 ||
    /quota|exceeded|storage full|espace insuffisant/i.test(message)
  );
}

export function getLastStoragePersistenceStatus(): StoragePersistenceStatus | null {
  return lastStoragePersistenceStatus;
}

export function clearLastStoragePersistenceStatus(): void {
  lastStoragePersistenceStatus = null;
}

export function onStoragePersistenceError(listener: StorageErrorListener): () => void {
  storageErrorListeners.add(listener);
  return () => {
    storageErrorListeners.delete(listener);
  };
}

function buildStorageFailureStatus(
  err: unknown,
  context: { recordId?: string; localStoragePersisted: boolean; source: "indexeddb" | "sync" }
): StoragePersistenceStatus {
  const quota = isQuotaExceededError(err);
  const rawMessage = err instanceof Error ? err.message : String(err || "");
  const kind: StorageFailureKind = quota
    ? "quota_exceeded"
    : context.source === "indexeddb"
      ? "indexeddb_error"
      : "unknown";

  return {
    ok: false,
    kind,
    isQuotaExceeded: quota,
    recordId: context.recordId,
    timestamp: new Date().toISOString(),
    localStoragePersisted: context.localStoragePersisted,
    indexedDbFailed: context.source === "indexeddb",
    message: quota
      ? "Espace de stockage navigateur saturé (QuotaExceededError) : l'édition volumineuse n'a pas pu être enregistrée durablement."
      : `Échec de sauvegarde locale (${rawMessage || "erreur IndexedDB"}).`,
    recommendedAction:
      "Exportez immédiatement une sauvegarde JSON (« Sauvegarde JSON ») pour sécuriser votre travail.",
  };
}

function recordAndNotifyStorageFailure(
  err: unknown,
  context: { recordId?: string; localStoragePersisted: boolean; source: "indexeddb" | "sync" }
): StoragePersistenceStatus {
  const status = buildStorageFailureStatus(err, context);
  lastStoragePersistenceStatus = status;
  console.error("[Storage] Persistence failure surfaced:", status.message, err);
  for (const listener of storageErrorListeners) {
    try {
      listener(status);
    } catch (listenerErr) {
      console.warn("[Storage] Error inside storage error listener:", listenerErr);
    }
  }
  return status;
}

function readLocalStorageJson<T>(key: string): T | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeLocalStorageSafe(key: string, value: unknown): { ok: boolean; error?: unknown } {
  try {
    if (typeof localStorage === "undefined") return { ok: false };
    localStorage.setItem(key, JSON.stringify(value));
    return { ok: true };
  } catch (err) {
    console.warn(`LocalStorage write skipped for "${key}" (IndexedDB primary):`, err);
    return { ok: false, error: err };
  }
}

export function resetInMemoryStorageCachesForTesting(): void {
  memoryGenerationsCache = {};
  memoryProjectsCache = null;
  hydrationPromise = null;
  lastStoragePersistenceStatus = null;
  storagePersistenceState = {
    mode: "indexeddb",
    idbAvailable: true,
    degraded: false,
    updatedAt: new Date(0).toISOString(),
  };
}

export function findTabIndexByTarget(tabs: Tab[], target: string | number = 0): number {
  if (!tabs || tabs.length === 0) return -1;
  if (typeof target === "number") {
    return target >= 0 && target < tabs.length ? target : -1;
  }
  const byStoryId = tabs.findIndex((tab, idx) => getTabStoryId(tab, idx) === target);
  if (byStoryId >= 0) return byStoryId;
  return -1;
}

export function applyTabEditorialStatus(
  tabs: Tab[],
  target: string | number,
  status: EditorialStatus,
  note?: string,
  scriptSnapshot?: string[],
  options?: {
    approvedBy?: string;
    productionContext?: ApprovalProductionContext | Config | null;
  }
): Tab[] {
  const targetIdx = findTabIndexByTarget(tabs, target);
  if (targetIdx < 0) return tabs;

  const nowIso = new Date().toISOString();
  const normalizedContext: ApprovalProductionContext | undefined =
    options?.productionContext && "people" in options.productionContext
      ? extractApprovalProductionContext(options.productionContext)
      : (options?.productionContext as ApprovalProductionContext | undefined);

  return tabs.map((tab, idx) => {
    if (idx !== targetIdx) {
      return tab;
    }

    const segmentTexts = (tab.manuscript?.segments || []).map((s) => s.text || "");
    const revisions = [...(tab.revisions || [])];
    revisions.push({
      timestamp: nowIso,
      status,
      note: note || `Statut passé à : ${status}`,
      snapshotTexts: segmentTexts,
    });

    if (status === "approved") {
      const approvalFingerprint = computeTabApprovalFingerprint(tab, normalizedContext);
      const mediaRightsFingerprint = computeEditionMediaRightsFingerprint([tab]);
      const aiReviewFingerprint = computeEditionAiReviewFingerprint([tab]);
      const approvalRecord: EditorialApprovalRecord = {
        approvedAt: nowIso,
        approvedBy: options?.approvedBy || "Journaliste responsable",
        ...(note ? { note } : {}),
        approvalFingerprint,
        mediaRightsFingerprint,
        aiReviewFingerprint,
        ...(normalizedContext ? { productionContext: normalizedContext } : {}),
      };
      return {
        ...tab,
        storyId: getTabStoryId(tab, idx),
        editorialStatus: "approved",
        approvedScriptSnapshot:
          scriptSnapshot && scriptSnapshot.length > 0 ? scriptSnapshot : createScriptSnapshot([tab]),
        approvedFingerprint: approvalFingerprint,
        approvedAt: nowIso,
        approval: approvalRecord,
        revisions,
      };
    }

    return {
      ...tab,
      storyId: getTabStoryId(tab, idx),
      editorialStatus: status,
      approvedFingerprint: undefined,
      approvedAt: undefined,
      approval: undefined,
      revisions,
    };
  });
}


export function initializeStorage(): void {
  try {
    const existingGenerations = readLocalStorageJson<Record<string, GenerationRecord>>(
      STORAGE_KEY_GENERATIONS
    );
    if (!existingGenerations && Object.keys(memoryGenerationsCache).length === 0) {
      const defaultStory = sampleNewsStories["arctic-climate-summit"];
      const defaultSource = sampleSourceArticles["arctic-climate-summit"];
      const defaultBrand = defaultBrands[0];
      const defaultConfig = buildDefaultConfig("arctic-climate-summit");
      if (defaultBrand.config?.player) {
        defaultConfig.player = {
          ...defaultConfig.player,
          ...defaultBrand.config.player,
        };
      }

      const initialRecord: GenerationRecord = {
        id: "arctic-climate-summit",
        projectId: "arctic-climate-summit",
        brandId: defaultBrand.id,
        config: defaultConfig,
        editorialStatus: "under_review",
        originalArticle: defaultSource,
        project: {
          id: "arctic-climate-summit",
          name: "Station Arctique du Spitzberg (Climat)",
        },
        data: [
          {
            storyId: defaultStory.meta.uniqueId || "arctic-climate-summit",
            articleUrl: "arctic-climate-summit",
            projectId: "arctic-climate-summit",
            manuscript: defaultStory,
            editorialStatus: "under_review",
            originalArticle: defaultSource,
            originalScriptSnapshot: defaultStory.segments.map((s) => s.text || ""),
          },
        ],
        createdDate: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const defaultProjects: ProjectOption[] = BUILT_IN_PRESETS.map((p) => ({ ...p }));

      memoryGenerationsCache = { "arctic-climate-summit": initialRecord };
      memoryProjectsCache = defaultProjects;

      writeLocalStorageSafe(STORAGE_KEY_GENERATIONS, memoryGenerationsCache);
      writeLocalStorageSafe(STORAGE_KEY_PROJECTS, defaultProjects);
      void idbSaveGeneration(initialRecord).catch((err) => {
        recordAndNotifyStorageFailure(err, {
          recordId: initialRecord.id,
          localStoragePersisted: true,
          source: "indexeddb",
        });
      });
      defaultProjects.forEach((p) => {
        void idbSaveProject(p).catch((err) => {
          recordAndNotifyStorageFailure(err, {
            recordId: p.id,
            localStoragePersisted: true,
            source: "indexeddb",
          });
        });
      });
    }
  } catch (err) {
    console.warn("Storage initialization error:", err);
  }
}

/**
 * Hydrates in-memory & localStorage caches from IndexedDB and transparently
 * migrates any legacy `localStorage` records missing in IndexedDB.
 */
export async function hydrateStorageFromIndexedDb(
  force = false
): Promise<{ migratedCount: number; totalCount: number }> {
  if (hydrationPromise && !force) {
    return hydrationPromise;
  }

  hydrationPromise = (async () => {
    const legacyGenerations =
      readLocalStorageJson<Record<string, GenerationRecord>>(STORAGE_KEY_GENERATIONS) || {};
    const legacyProjects = readLocalStorageJson<ProjectOption[]>(STORAGE_KEY_PROJECTS) || [];

    const idbOk = await isIndexedDbAvailable();
    if (!idbOk) {
      const lsOk = probeLocalStorageWritable();
      updateStoragePersistenceState({
        mode: lsOk ? "localstorage_only" : "memory_only",
        idbAvailable: false,
        degraded: true,
        lastError: "IndexedDB indisponible dans ce navigateur.",
      });
    } else {
      updateStoragePersistenceState({
        mode: "indexeddb",
        idbAvailable: true,
        degraded: false,
      });
    }

    const dbGenerations = await idbGetAllGenerations();
    const dbProjects = await idbGetAllProjects();

    let migratedCount = 0;

    const mergedGenerations: Record<string, GenerationRecord> = {
      ...legacyGenerations,
      ...memoryGenerationsCache,
      ...dbGenerations,
    };

    for (const [id, legacyRec] of Object.entries(legacyGenerations)) {
      if (!dbGenerations[id] && legacyRec && legacyRec.id) {
        const normalized: GenerationRecord = {
          ...legacyRec,
          data: ensureUniqueTabStoryIds(legacyRec.data || []),
        };
        mergedGenerations[id] = normalized;
        try {
          await idbSaveGeneration(normalized);
          migratedCount += 1;
        } catch (err) {
          recordAndNotifyStorageFailure(err, {
            recordId: id,
            localStoragePersisted: true,
            source: "indexeddb",
          });
        }
      }
    }

    const projectMap = new Map<string, ProjectOption>();
    for (const p of legacyProjects) {
      if (p?.id) projectMap.set(p.id, p);
    }
    for (const p of memoryProjectsCache || []) {
      if (p?.id) projectMap.set(p.id, p);
    }
    for (const p of dbProjects) {
      if (p?.id) projectMap.set(p.id, p);
    }
    for (const p of legacyProjects) {
      if (p?.id && !dbProjects.some((dp) => dp.id === p.id)) {
        try {
          await idbSaveProject(p);
        } catch (err) {
          recordAndNotifyStorageFailure(err, {
            recordId: p.id,
            localStoragePersisted: true,
            source: "indexeddb",
          });
        }
      }
    }

    const mergedProjects = Array.from(projectMap.values());
    memoryGenerationsCache = mergedGenerations;
    if (mergedProjects.length > 0) {
      memoryProjectsCache = mergedProjects;
      writeLocalStorageSafe(STORAGE_KEY_PROJECTS, mergedProjects);
    }
    if (Object.keys(mergedGenerations).length > 0) {
      writeLocalStorageSafe(STORAGE_KEY_GENERATIONS, mergedGenerations);
    }

    return {
      migratedCount,
      totalCount: Object.keys(mergedGenerations).length,
    };
  })();

  return hydrationPromise;
}

export function getAllGenerations(): Record<string, GenerationRecord> {
  const fromLs =
    readLocalStorageJson<Record<string, GenerationRecord>>(STORAGE_KEY_GENERATIONS) || {};
  return {
    ...fromLs,
    ...memoryGenerationsCache,
  };
}

export function getGeneration(id: string): GenerationRecord | null {
  const all = getAllGenerations();
  if (all[id]) {
    const record = all[id];
    if (Array.isArray(record.data)) {
      record.data = ensureUniqueTabStoryIds(record.data);
    }
    return record;
  }

  if (sampleNewsStories[id]) {
    const defaultStory = sampleNewsStories[id];
    const defaultSource = sampleSourceArticles[id];
    const defaultConfig = buildDefaultConfig(id);
    const record: GenerationRecord = {
      id,
      projectId: id,
      brandId: "default",
      config: defaultConfig,
      editorialStatus: "under_review",
      originalArticle: defaultSource,
      project: { id, name: defaultStory.meta.title },
      data: [
        {
          storyId: defaultStory.meta.uniqueId || id,
          articleUrl: id,
          projectId: id,
          manuscript: defaultStory,
          editorialStatus: "under_review",
          originalArticle: defaultSource,
          originalScriptSnapshot: defaultStory.segments.map((s) => s.text || ""),
        },
      ],
      createdDate: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    saveGeneration(record);
    return record;
  }

  return null;
}

export async function loadGenerationAsync(id: string): Promise<GenerationRecord | null> {
  await hydrateStorageFromIndexedDb();
  const dbRecord = await idbGetGeneration(id);
  if (dbRecord) {
    if (Array.isArray(dbRecord.data)) {
      dbRecord.data = ensureUniqueTabStoryIds(dbRecord.data);
    }
    memoryGenerationsCache[id] = dbRecord;
    writeLocalStorageSafe(STORAGE_KEY_GENERATIONS, getAllGenerations());
    return dbRecord;
  }
  return getGeneration(id);
}

function prepareGenerationSavePayload(record: GenerationRecord): {
  normalizedRecord: GenerationRecord;
  projectEntry: ProjectOption;
} {
  const normalizedData = ensureUniqueTabStoryIds(record.data || []);
  const gate = evaluateEditionGate(normalizedData, record.config);
  const nowIso = new Date().toISOString();
  const isBuiltIn = isBuiltInPresetProject(record.id);

  const selectedCategories: NewsCategory[] = [];
  for (const tab of normalizedData) {
    if (tab.category) {
      const normalizedCat = normalizeNewsCategory(tab.category);
      if (!selectedCategories.includes(normalizedCat)) {
        selectedCategories.push(normalizedCat);
      }
    }
  }

  const updatedEdition: EditionMetadata | undefined = record.edition
    ? {
        ...record.edition,
        storyCount: normalizedData.length,
        selectedCategories:
          selectedCategories.length > 0
            ? selectedCategories
            : record.edition.selectedCategories,
      }
    : undefined;

  const leadHeadline = extractLeadHeadlineFromTabs(normalizedData) || record.project?.leadHeadline;
  const resolvedName = isBuiltIn
    ? record.project?.name || BUILT_IN_PRESETS.find((p) => p.id === record.id)?.name || record.id
    : deriveSavedProjectDisplayTitle({
        rawTitle: record.project?.name,
        tabs: normalizedData,
        edition: updatedEdition,
        broadcastStyle: updatedEdition?.broadcastStyle ?? record.project?.broadcastStyle,
        createdDate: record.createdDate,
        updatedAt: nowIso,
      });

  const projectEntry: ProjectOption = {
    ...record.project,
    id: record.project?.id || record.projectId || record.id,
    name: resolvedName,
    isUserSaved: !isBuiltIn,
    isDailyEdition: updatedEdition?.isDailyEdition ?? record.project?.isDailyEdition,
    storyCount:
      updatedEdition?.storyCount ??
      (normalizedData.length > 1 ? normalizedData.length : record.project?.storyCount),
    editionDate: updatedEdition?.editionDate ?? record.project?.editionDate,
    createdAt: record.project?.createdAt || record.createdDate || nowIso,
    updatedAt: nowIso,
    ...(updatedEdition?.broadcastStyle || record.project?.broadcastStyle
      ? { broadcastStyle: updatedEdition?.broadcastStyle ?? record.project?.broadcastStyle }
      : {}),
    ...(leadHeadline ? { leadHeadline } : {}),
  };

  const normalizedRecord: GenerationRecord = {
    ...record,
    project: projectEntry,
    data: normalizedData,
    edition: updatedEdition,
    editorialStatus: gate.derivedEditorialStatus,
    updatedAt: nowIso,
  };

  return { normalizedRecord, projectEntry };
}

export function saveGeneration(
  record: GenerationRecord,
  options?: { onPersistError?: StorageErrorListener }
): StoragePersistenceStatus {
  try {
    const { normalizedRecord, projectEntry } = prepareGenerationSavePayload(record);

    const all = getAllGenerations();
    all[record.id] = normalizedRecord;
    memoryGenerationsCache = all;
    const lsGenWrite = writeLocalStorageSafe(STORAGE_KEY_GENERATIONS, all);

    const projects = getProjectList();
    const existingIdx = projects.findIndex((p) => p.id === record.projectId);
    if (existingIdx >= 0) {
      projects[existingIdx] = projectEntry;
    } else {
      projects.unshift(projectEntry);
    }
    memoryProjectsCache = projects;
    const lsProjWrite = writeLocalStorageSafe(STORAGE_KEY_PROJECTS, projects);

    const lsOk = lsGenWrite.ok && lsProjWrite.ok;
    const handleIdbError = (err: unknown) => {
      const fallbackMode: StoragePersistenceMode = lsOk ? "localstorage_only" : "memory_only";
      updateStoragePersistenceState({
        mode: fallbackMode,
        idbAvailable: false,
        degraded: true,
        lastError: err instanceof Error ? err.message : String(err || "Erreur IndexedDB."),
      });
      const status = recordAndNotifyStorageFailure(err, {
        recordId: normalizedRecord.id,
        localStoragePersisted: lsGenWrite.ok,
        source: "indexeddb",
      });
      options?.onPersistError?.({
        ...status,
        persistenceMode: fallbackMode,
        degraded: true,
      });
    };

    void Promise.all([idbSaveGeneration(normalizedRecord), idbSaveProject(projectEntry)])
      .then(([genRes, projRes]) => {
        const idbOk = genRes.ok && projRes.ok;
        const mode: StoragePersistenceMode = idbOk
          ? "indexeddb"
          : lsOk
            ? "localstorage_only"
            : "memory_only";
        updateStoragePersistenceState({
          mode,
          idbAvailable: idbOk,
          degraded: mode !== "indexeddb",
          ...(mode !== "indexeddb"
            ? { lastError: genRes.error || projRes.error || "IndexedDB indisponible." }
            : {}),
        });
      })
      .catch(handleIdbError);

    const syncStatus: StoragePersistenceStatus = {
      ok: true,
      isQuotaExceeded: false,
      recordId: normalizedRecord.id,
      timestamp: new Date().toISOString(),
      localStoragePersisted: lsOk,
      persistenceMode: storagePersistenceState.mode,
      degraded: storagePersistenceState.degraded,
    };
    lastStoragePersistenceStatus = syncStatus;
    return syncStatus;
  } catch (err) {
    const status = recordAndNotifyStorageFailure(err, {
      recordId: record?.id,
      localStoragePersisted: false,
      source: "sync",
    });
    updateStoragePersistenceState({
      mode: "memory_only",
      idbAvailable: storagePersistenceState.idbAvailable,
      degraded: true,
      lastError: status.message,
    });
    options?.onPersistError?.({
      ...status,
      persistenceMode: "memory_only",
      degraded: true,
    });
    return {
      ...status,
      persistenceMode: "memory_only",
      degraded: true,
    };
  }
}

export async function saveGenerationAsync(
  record: GenerationRecord,
  options?: { onPersistError?: StorageErrorListener }
): Promise<StoragePersistenceStatus> {
  try {
    const { normalizedRecord, projectEntry } = prepareGenerationSavePayload(record);

    const all = getAllGenerations();
    all[record.id] = normalizedRecord;
    memoryGenerationsCache = all;
    const lsGenWrite = writeLocalStorageSafe(STORAGE_KEY_GENERATIONS, all);

    const projects = getProjectList();
    const existingIdx = projects.findIndex((p) => p.id === record.projectId);
    if (existingIdx >= 0) {
      projects[existingIdx] = projectEntry;
    } else {
      projects.unshift(projectEntry);
    }
    memoryProjectsCache = projects;
    const lsProjWrite = writeLocalStorageSafe(STORAGE_KEY_PROJECTS, projects);

    const genRes = await idbSaveGeneration(normalizedRecord);
    const projRes = await idbSaveProject(projectEntry);
    const idbOk = genRes.ok && projRes.ok;
    const lsOk = lsGenWrite.ok && lsProjWrite.ok;
    const mode: StoragePersistenceMode = idbOk
      ? "indexeddb"
      : lsOk
        ? "localstorage_only"
        : "memory_only";
    const degraded = mode !== "indexeddb";

    updateStoragePersistenceState({
      mode,
      idbAvailable: idbOk,
      degraded,
      ...(degraded
        ? { lastError: genRes.error || projRes.error || "IndexedDB indisponible." }
        : {}),
    });

    const status: StoragePersistenceStatus = {
      ok: mode !== "memory_only",
      isQuotaExceeded: false,
      recordId: normalizedRecord.id,
      timestamp: new Date().toISOString(),
      localStoragePersisted: lsOk,
      persistenceMode: mode,
      degraded,
      ...(degraded
        ? {
            indexedDbFailed: !idbOk,
            message:
              mode === "localstorage_only"
                ? "IndexedDB indisponible : sauvegarde réduite au stockage local limité (localStorage)."
                : "Aucun stockage persistant disponible : les modifications sont conservées uniquement en mémoire.",
            recommendedAction:
              "Exportez une sauvegarde JSON (« Sauvegarde JSON ») avant de fermer cet onglet.",
          }
        : {}),
    };
    lastStoragePersistenceStatus = status;
    return status;
  } catch (err) {
    const status = recordAndNotifyStorageFailure(err, {
      recordId: record?.id,
      localStoragePersisted: false,
      source: "indexeddb",
    });
    updateStoragePersistenceState({
      mode: "memory_only",
      idbAvailable: false,
      degraded: true,
      lastError: status.message,
    });
    const enriched: StoragePersistenceStatus = {
      ...status,
      persistenceMode: "memory_only",
      degraded: true,
    };
    options?.onPersistError?.(enriched);
    return enriched;
  }
}

export function updateGenerationData(id: string, data: Tab[]): GenerationRecord | null {
  const existing = getGeneration(id);
  if (!existing) return null;

  const { tabs: revalidatedTabs } = revalidateApprovedTabs(
    ensureUniqueTabStoryIds(data),
    existing.config
  );
  existing.data = revalidatedTabs;
  existing.editorialStatus = evaluateEditionGate(
    revalidatedTabs,
    existing.config
  ).derivedEditorialStatus;

  if (revalidatedTabs.length === 1 && revalidatedTabs[0]?.originalArticle) {
    existing.originalArticle = revalidatedTabs[0].originalArticle;
  }

  saveGeneration(existing);
  return getGeneration(id);
}

export function updateEditorialStatus(
  id: string,
  status: EditorialStatus,
  note?: string,
  scriptSnapshot?: string[],
  targetStoryKeyOrIndex: string | number = 0
): GenerationRecord | null {
  const existing = getGeneration(id);
  if (!existing) return null;

  const nextTabs = applyTabEditorialStatus(
    existing.data || [],
    targetStoryKeyOrIndex,
    status,
    note,
    scriptSnapshot,
    { productionContext: existing.config }
  );

  existing.data = nextTabs;
  existing.editorialStatus = evaluateEditionGate(
    nextTabs,
    existing.config
  ).derivedEditorialStatus;
  saveGeneration(existing);
  return getGeneration(id);
}

function normalizeProjectOptionEntry(project: ProjectOption): ProjectOption {
  const isBuiltIn = isBuiltInPresetProject(project.id);
  return {
    ...project,
    isUserSaved: !isBuiltIn,
  };
}

export function getProjectList(): ProjectOption[] {
  const fromLs = readLocalStorageJson<ProjectOption[]>(STORAGE_KEY_PROJECTS);
  const rawList =
    memoryProjectsCache && memoryProjectsCache.length > 0
      ? memoryProjectsCache
      : Array.isArray(fromLs) && fromLs.length > 0
        ? fromLs
        : BUILT_IN_PRESETS;
  return rawList.map(normalizeProjectOptionEntry);
}

function collectAudioBlobIdsFromRecord(record?: GenerationRecord | null): string[] {
  if (!record || !Array.isArray(record.data)) return [];
  const ids = new Set<string>();
  for (const tab of record.data) {
    if (tab?.customAudio?.id) ids.add(tab.customAudio.id);
    if (tab?.manuscript?.meta?.customAudio?.id) ids.add(tab.manuscript.meta.customAudio.id);
    for (const seg of tab?.manuscript?.segments || []) {
      if (seg?.customAudio?.id) ids.add(seg.customAudio.id);
    }
  }
  return Array.from(ids);
}

function cleanupOrphanedAudioBlobs(
  removedRecords: Array<GenerationRecord | undefined | null>,
  remainingGenerations: Record<string, GenerationRecord>
): void {
  const retainedIds = new Set<string>();
  for (const rec of Object.values(remainingGenerations)) {
    for (const id of collectAudioBlobIdsFromRecord(rec)) {
      retainedIds.add(id);
    }
  }
  for (const removed of removedRecords) {
    for (const id of collectAudioBlobIdsFromRecord(removed)) {
      if (!retainedIds.has(id)) {
        void deleteAudioBlobRecord(id).catch(() => {});
      }
    }
  }
}

export function deleteSavedProject(projectId: string): {
  deleted: boolean;
  projects: ProjectOption[];
} {
  const normalizedProjectId = projectId?.trim();
  if (!normalizedProjectId || isBuiltInPresetProject(normalizedProjectId)) {
    return { deleted: false, projects: getProjectList() };
  }

  const all = { ...getAllGenerations() };
  const removedRecord = all[projectId] || null;
  if (removedRecord) {
    delete all[projectId];
  }
  memoryGenerationsCache = all;
  writeLocalStorageSafe(STORAGE_KEY_GENERATIONS, all);

  const currentProjects = getProjectList();
  const existedInList = currentProjects.some((p) => p.id === projectId);
  const filteredProjects = currentProjects.filter((p) => p.id !== projectId);
  const nextProjects =
    filteredProjects.length > 0
      ? filteredProjects
      : BUILT_IN_PRESETS.map((p) => ({ ...p }));

  memoryProjectsCache = nextProjects;
  writeLocalStorageSafe(STORAGE_KEY_PROJECTS, nextProjects);

  void idbDeleteGeneration(projectId).catch(() => {});
  void idbDeleteProject(projectId).catch(() => {});
  if (removedRecord) {
    cleanupOrphanedAudioBlobs([removedRecord], all);
  }

  return {
    deleted: Boolean(removedRecord || existedInList),
    projects: nextProjects,
  };
}

export function clearAllUserSavedProjects(): {
  deletedCount: number;
  projects: ProjectOption[];
} {
  const all = { ...getAllGenerations() };
  const currentProjects = getProjectList();

  const idsToDelete = new Set<string>();
  for (const id of Object.keys(all)) {
    if (!isBuiltInPresetProject(id)) {
      idsToDelete.add(id);
    }
  }
  for (const p of currentProjects) {
    if (p?.id && !isBuiltInPresetProject(p.id)) {
      idsToDelete.add(p.id);
    }
  }

  const removedRecords: GenerationRecord[] = [];
  const nextGenerations: Record<string, GenerationRecord> = {};
  for (const [id, rec] of Object.entries(all)) {
    if (idsToDelete.has(id)) {
      removedRecords.push(rec);
    } else {
      nextGenerations[id] = rec;
    }
  }

  const existingPresetsById = new Map<string, ProjectOption>();
  for (const p of currentProjects) {
    if (p?.id && isBuiltInPresetProject(p.id)) {
      existingPresetsById.set(p.id, normalizeProjectOptionEntry(p));
    }
  }
  const remainingPresets = BUILT_IN_PRESETS.map(
    (preset) => existingPresetsById.get(preset.id) || { ...preset }
  );

  memoryGenerationsCache = nextGenerations;
  memoryProjectsCache = remainingPresets;
  writeLocalStorageSafe(STORAGE_KEY_GENERATIONS, nextGenerations);
  writeLocalStorageSafe(STORAGE_KEY_PROJECTS, remainingPresets);

  for (const id of idsToDelete) {
    void idbDeleteGeneration(id).catch(() => {});
    void idbDeleteProject(id).catch(() => {});
  }
  if (removedRecords.length > 0) {
    cleanupOrphanedAudioBlobs(removedRecords, nextGenerations);
  }

  return {
    deletedCount: idsToDelete.size,
    projects: remainingPresets,
  };
}

export function renameSavedProject(
  projectId: string,
  newTitle: string
): {
  ok: boolean;
  project: ProjectOption | null;
  record: GenerationRecord | null;
  error?: string;
} {
  if (!projectId || isBuiltInPresetProject(projectId)) {
    return {
      ok: false,
      project: null,
      record: null,
      error: "Les sujets préconfigurés ne peuvent pas être renommés.",
    };
  }
  const trimmedTitle = newTitle.trim();
  if (!trimmedTitle) {
    return {
      ok: false,
      project: null,
      record: null,
      error: "Le titre du projet ne peut pas être vide.",
    };
  }

  const nowIso = new Date().toISOString();
  const existingRecord = getGeneration(projectId);
  if (existingRecord) {
    const nextRecord: GenerationRecord = {
      ...existingRecord,
      project: {
        ...existingRecord.project,
        id: existingRecord.project?.id || projectId,
        name: trimmedTitle,
        isUserSaved: true,
        updatedAt: nowIso,
      },
      ...(existingRecord.edition
        ? {
            edition: {
              ...existingRecord.edition,
              editionTitle: trimmedTitle,
            },
          }
        : {}),
      updatedAt: nowIso,
    };
    saveGeneration(nextRecord);
    const saved = getGeneration(projectId) || nextRecord;
    return { ok: true, project: saved.project, record: saved };
  }

  const projects = getProjectList();
  const idx = projects.findIndex((p) => p.id === projectId);
  if (idx < 0) {
    return {
      ok: false,
      project: null,
      record: null,
      error: "Projet sauvegardé introuvable.",
    };
  }

  const updatedProject: ProjectOption = {
    ...projects[idx],
    name: trimmedTitle,
    isUserSaved: true,
    updatedAt: nowIso,
  };
  const nextProjects = [...projects];
  nextProjects[idx] = updatedProject;
  memoryProjectsCache = nextProjects;
  writeLocalStorageSafe(STORAGE_KEY_PROJECTS, nextProjects);
  void idbSaveProject(updatedProject).catch(() => {});

  return { ok: true, project: updatedProject, record: null };
}

export interface UpdateSavedProjectInput {
  name?: string;
  title?: string;
  data?: Tab[];
  config?: Config;
  edition?: EditionMetadata;
  voice?: string;
  editorialLayoutMode?: EditorialLayoutMode;
  stylePreset?: EditorialStylePresetId;
  project?: Partial<ProjectOption>;
}

export function updateSavedProject(
  projectId: string,
  updates: UpdateSavedProjectInput
): GenerationRecord | null {
  const existing = getGeneration(projectId);
  if (!existing) return null;

  let nextConfig: Config = updates.config
    ? (JSON.parse(JSON.stringify(updates.config)) as Config)
    : (JSON.parse(JSON.stringify(existing.config)) as Config);

  if (updates.stylePreset) {
    nextConfig = applyEditorialStylePresetToConfig(nextConfig, updates.stylePreset);
  }
  if (updates.editorialLayoutMode) {
    nextConfig = {
      ...nextConfig,
      player: {
        ...nextConfig.player,
        editorialLayoutMode: updates.editorialLayoutMode,
      },
    };
  }
  if (updates.voice) {
    nextConfig = {
      ...nextConfig,
      people: {
        ...nextConfig.people,
        default: {
          ...(nextConfig.people?.default || {}),
          voice: updates.voice,
        },
      },
    };
  }

  const rawTabs = updates.data ?? existing.data ?? [];
  const { tabs: revalidatedTabs } = revalidateApprovedTabs(
    ensureUniqueTabStoryIds(rawTabs),
    nextConfig
  );

  const trimmedTitle = (updates.name ?? updates.title ?? updates.project?.name)?.trim();
  const baseEdition = updates.edition ?? existing.edition;
  const nextEdition: EditionMetadata | undefined = baseEdition
    ? {
        ...baseEdition,
        ...(trimmedTitle && !isBuiltInPresetProject(projectId)
          ? { editionTitle: trimmedTitle }
          : {}),
        ...(updates.editorialLayoutMode
          ? { editorialLayoutMode: updates.editorialLayoutMode }
          : {}),
      }
    : undefined;

  const nextProject: ProjectOption = {
    ...existing.project,
    ...(updates.project || {}),
    id: existing.project?.id || projectId,
    ...(trimmedTitle && !isBuiltInPresetProject(projectId) ? { name: trimmedTitle } : {}),
  };

  const updatedRecord: GenerationRecord = {
    ...existing,
    config: nextConfig,
    data: revalidatedTabs,
    edition: nextEdition,
    project: nextProject,
    ...(revalidatedTabs.length === 1 && revalidatedTabs[0]?.originalArticle
      ? { originalArticle: revalidatedTabs[0].originalArticle }
      : {}),
  };

  saveGeneration(updatedRecord);
  return getGeneration(projectId) || updatedRecord;
}

export { evaluateBackupComplianceWarnings, sanitizeGenerationForBackup };

export function exportGenerationBackup(id: string): string {
  const record = getGeneration(id);
  if (!record) {
    throw new Error("Projet introuvable pour l'export JSON.");
  }
  return serializeGenerationBackup(record);
}

export function importGenerationBackupJson(rawJson: string): GenerationRecord {
  const parsed = parseGenerationBackupJson(rawJson);
  const nowIso = new Date().toISOString();
  const normalizedData = ensureUniqueTabStoryIds(parsed.data || []);
  const isBuiltIn = isBuiltInPresetProject(parsed.id);
  const imported: GenerationRecord = {
    ...parsed,
    project: {
      ...parsed.project,
      id: parsed.project?.id || parsed.id,
      isUserSaved: !isBuiltIn,
      createdAt: parsed.project?.createdAt || parsed.createdDate || nowIso,
      updatedAt: nowIso,
    },
    data: normalizedData,
    updatedAt: nowIso,
  };
  saveGeneration(imported);
  return getGeneration(imported.id) || imported;
}
