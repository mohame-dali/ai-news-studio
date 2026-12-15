import {
  ApprovalProductionContext,
  ArticleSourceData,
  Config,
  EditionMetadata,
  EditorialApprovalRecord,
  EditorialStatus,
  NewsCategory,
  ProjectOption,
  Tab,
  normalizeNewsCategory,
} from "@/types";
import { buildDefaultConfig, defaultBrands } from "./constants";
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
  evaluateBackupComplianceWarnings,
  idbGetAllGenerations,
  idbGetAllProjects,
  idbGetGeneration,
  idbSaveGeneration,
  idbSaveProject,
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
}

export type StorageErrorListener = (status: StoragePersistenceStatus) => void;

const STORAGE_KEY_GENERATIONS = "videofy_generations";
const STORAGE_KEY_PROJECTS = "videofy_projects";

// Authoritative in-memory mirror keeps synchronous APIs fast and resilient even when
// localStorage hits browser quota limits on large multi-story projects.
let memoryGenerationsCache: Record<string, GenerationRecord> = {};
let memoryProjectsCache: ProjectOption[] | null = null;
let hydrationPromise: Promise<{ migratedCount: number; totalCount: number }> | null = null;
let lastStoragePersistenceStatus: StoragePersistenceStatus | null = null;
const storageErrorListeners = new Set<StorageErrorListener>();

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

      const defaultProjects: ProjectOption[] = [
        { id: "arctic-climate-summit", name: "Station Arctique du Spitzberg (Climat)" },
        { id: "mars-water-discovery", name: "Mission Martienne — Eau Liquide" },
      ];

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

  const normalizedRecord: GenerationRecord = {
    ...record,
    data: normalizedData,
    edition: updatedEdition,
    editorialStatus: gate.derivedEditorialStatus,
    updatedAt: new Date().toISOString(),
  };

  const projectEntry: ProjectOption = {
    ...record.project,
    isDailyEdition: updatedEdition?.isDailyEdition ?? record.project.isDailyEdition,
    storyCount:
      updatedEdition?.storyCount ??
      (normalizedData.length > 1 ? normalizedData.length : record.project.storyCount),
    editionDate: updatedEdition?.editionDate ?? record.project.editionDate,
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

    const handleIdbError = (err: unknown) => {
      const status = recordAndNotifyStorageFailure(err, {
        recordId: normalizedRecord.id,
        localStoragePersisted: lsGenWrite.ok,
        source: "indexeddb",
      });
      options?.onPersistError?.(status);
    };

    void idbSaveGeneration(normalizedRecord).catch(handleIdbError);
    void idbSaveProject(projectEntry).catch(handleIdbError);

    const syncStatus: StoragePersistenceStatus = {
      ok: true,
      isQuotaExceeded: false,
      recordId: normalizedRecord.id,
      timestamp: new Date().toISOString(),
      localStoragePersisted: lsGenWrite.ok && lsProjWrite.ok,
    };
    lastStoragePersistenceStatus = syncStatus;
    return syncStatus;
  } catch (err) {
    const status = recordAndNotifyStorageFailure(err, {
      recordId: record?.id,
      localStoragePersisted: false,
      source: "sync",
    });
    options?.onPersistError?.(status);
    return status;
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

    await idbSaveGeneration(normalizedRecord);
    await idbSaveProject(projectEntry);

    const status: StoragePersistenceStatus = {
      ok: true,
      isQuotaExceeded: false,
      recordId: normalizedRecord.id,
      timestamp: new Date().toISOString(),
      localStoragePersisted: lsGenWrite.ok && lsProjWrite.ok,
    };
    lastStoragePersistenceStatus = status;
    return status;
  } catch (err) {
    const status = recordAndNotifyStorageFailure(err, {
      recordId: record?.id,
      localStoragePersisted: false,
      source: "indexeddb",
    });
    options?.onPersistError?.(status);
    return status;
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

export function getProjectList(): ProjectOption[] {
  const fromLs = readLocalStorageJson<ProjectOption[]>(STORAGE_KEY_PROJECTS);
  if (memoryProjectsCache && memoryProjectsCache.length > 0) {
    return memoryProjectsCache;
  }
  if (Array.isArray(fromLs) && fromLs.length > 0) {
    return fromLs;
  }
  return [
    { id: "arctic-climate-summit", name: "Station Arctique du Spitzberg (Climat)" },
    { id: "mars-water-discovery", name: "Mission Martienne — Eau Liquide" },
  ];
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
  const imported: GenerationRecord = {
    ...parsed,
    data: ensureUniqueTabStoryIds(parsed.data || []),
    updatedAt: new Date().toISOString(),
  };
  saveGeneration(imported);
  return getGeneration(imported.id) || imported;
}
