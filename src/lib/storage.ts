import {
  ArticleSourceData,
  Config,
  EditionMetadata,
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
  computeTabApprovalFingerprint,
  createScriptSnapshot,
  ensureUniqueTabStoryIds,
  getTabStoryId,
  isTabApprovalValid,
} from "./scriptFingerprint";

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

export interface InvalidatedStoryInfo {
  storyId: string;
  index: number;
  title: string;
  reason: "script_changed" | "metadata_changed" | "missing_snapshot";
}

const STORAGE_KEY_GENERATIONS = "videofy_generations";
const STORAGE_KEY_PROJECTS = "videofy_projects";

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
  scriptSnapshot?: string[]
): Tab[] {
  const targetIdx = findTabIndexByTarget(tabs, target);
  if (targetIdx < 0) return tabs;

  const nowIso = new Date().toISOString();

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
      return {
        ...tab,
        storyId: getTabStoryId(tab, idx),
        editorialStatus: "approved",
        approvedScriptSnapshot:
          scriptSnapshot && scriptSnapshot.length > 0 ? scriptSnapshot : createScriptSnapshot([tab]),
        approvedFingerprint: computeTabApprovalFingerprint(tab),
        approvedAt: nowIso,
        revisions,
      };
    }

    return {
      ...tab,
      storyId: getTabStoryId(tab, idx),
      editorialStatus: status,
      approvedFingerprint: undefined,
      approvedAt: undefined,
      revisions,
    };
  });
}

export function revalidateApprovedTabs(tabs: Tab[]): {
  tabs: Tab[];
  invalidatedStories: InvalidatedStoryInfo[];
} {
  const invalidatedStories: InvalidatedStoryInfo[] = [];
  let changed = false;

  const nextTabs = tabs.map((tab, idx) => {
    if (tab.editorialStatus !== "approved") {
      return tab;
    }

    const check = isTabApprovalValid(tab);
    if (check.valid || !check.reason || check.reason === "not_approved") {
      return tab;
    }

    changed = true;
    const storyId = getTabStoryId(tab, idx);
    const title = tab.manuscript?.meta?.title?.trim() || `Sujet #${idx + 1}`;
    invalidatedStories.push({
      storyId,
      index: idx,
      title,
      reason: check.reason,
    });

    const note =
      check.reason === "metadata_changed"
        ? "Validation annulée suite à modification des métadonnées ou sources"
        : check.reason === "missing_snapshot"
        ? "Validation réinitialisée : empreinte de validation absente"
        : "Validation annulée suite à modification du script";

    return {
      ...tab,
      storyId,
      editorialStatus: "under_review" as EditorialStatus,
      approvedFingerprint: undefined,
      approvedAt: undefined,
      revisions: [
        ...(tab.revisions || []),
        {
          timestamp: new Date().toISOString(),
          status: "under_review" as EditorialStatus,
          note,
          snapshotTexts: (tab.manuscript?.segments || []).map((s) => s.text || ""),
        },
      ],
    };
  });

  return {
    tabs: changed ? nextTabs : tabs,
    invalidatedStories,
  };
}

export function initializeStorage(): void {
  try {
    const existingGenerations = localStorage.getItem(STORAGE_KEY_GENERATIONS);
    if (!existingGenerations) {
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

      localStorage.setItem(
        STORAGE_KEY_GENERATIONS,
        JSON.stringify({ "arctic-climate-summit": initialRecord })
      );

      localStorage.setItem(
        STORAGE_KEY_PROJECTS,
        JSON.stringify([
          { id: "arctic-climate-summit", name: "Station Arctique du Spitzberg (Climat)" },
          { id: "mars-water-discovery", name: "Mission Martienne — Eau Liquide" },
        ])
      );
    }
  } catch (err) {
    console.warn("LocalStorage access error:", err);
  }
}

export function getAllGenerations(): Record<string, GenerationRecord> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_GENERATIONS);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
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

  // If id is in sample stories, construct it on the fly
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

export function saveGeneration(record: GenerationRecord): void {
  try {
    const normalizedData = ensureUniqueTabStoryIds(record.data || []);
    const gate = evaluateEditionGate(normalizedData);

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

    const all = getAllGenerations();
    all[record.id] = {
      ...record,
      data: normalizedData,
      edition: updatedEdition,
      editorialStatus: gate.derivedEditorialStatus,
      updatedAt: new Date().toISOString(),
    };
    localStorage.setItem(STORAGE_KEY_GENERATIONS, JSON.stringify(all));

    // Also register or update metadata in projects list
    const projects = getProjectList();
    const projectEntry: ProjectOption = {
      ...record.project,
      isDailyEdition: updatedEdition?.isDailyEdition ?? record.project.isDailyEdition,
      storyCount:
        updatedEdition?.storyCount ??
        (normalizedData.length > 1 ? normalizedData.length : record.project.storyCount),
      editionDate: updatedEdition?.editionDate ?? record.project.editionDate,
    };
    const existingIdx = projects.findIndex((p) => p.id === record.projectId);
    if (existingIdx >= 0) {
      projects[existingIdx] = projectEntry;
    } else {
      projects.unshift(projectEntry);
    }
    localStorage.setItem(STORAGE_KEY_PROJECTS, JSON.stringify(projects));
  } catch (err) {
    console.error("Failed to save generation to localStorage:", err);
  }
}

export function updateGenerationData(id: string, data: Tab[]): GenerationRecord | null {
  const existing = getGeneration(id);
  if (!existing) return null;

  const { tabs: revalidatedTabs } = revalidateApprovedTabs(ensureUniqueTabStoryIds(data));
  existing.data = revalidatedTabs;
  existing.editorialStatus = evaluateEditionGate(revalidatedTabs).derivedEditorialStatus;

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
    scriptSnapshot
  );

  existing.data = nextTabs;
  existing.editorialStatus = evaluateEditionGate(nextTabs).derivedEditorialStatus;
  saveGeneration(existing);
  return getGeneration(id);
}

export function getProjectList(): ProjectOption[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PROJECTS);
    if (raw) return JSON.parse(raw);
  } catch {
    // fallback
  }
  return [
    { id: "arctic-climate-summit", name: "Station Arctique du Spitzberg (Climat)" },
    { id: "mars-water-discovery", name: "Mission Martienne — Eau Liquide" },
  ];
}
