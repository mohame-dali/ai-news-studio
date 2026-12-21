import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { buildDefaultConfig, defaultBrands } from "@/lib/constants";
import { assembleDailyEdition, type SingleStoryGenerationResult } from "@/lib/editionBuilder";
import {
  clearIndexedDbMemoryFallback,
  configureIndexedDbFactory,
  getAudioBlobRecord,
  idbGetAllProjects,
  idbGetGeneration,
  saveAudioBlobRecord,
} from "@/lib/indexedDbStorage";
import {
  BUILT_IN_PRESETS,
  clearAllUserSavedProjects,
  deleteSavedProject,
  deriveSavedProjectDisplayTitle,
  formatSavedProjectTimestamp,
  getGeneration,
  getProjectList,
  hydrateStorageFromIndexedDb,
  initializeStorage,
  isBuiltInPresetProject,
  isUserSavedProject,
  renameSavedProject,
  resetInMemoryStorageCachesForTesting,
  saveGeneration,
  updateSavedProject,
  type GenerationRecord,
} from "@/lib/storage";
import type { RankedNewsItem, Tab } from "@/types";

function installMockLocalStorage(): void {
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeSampleTab(id: string, title: string, customAudioId?: string): Tab {
  return {
    storyId: `story-${id}`,
    articleUrl: `https://example.com/${id}`,
    projectId: id,
    editorialStatus: "script_generated",
    ...(customAudioId
      ? {
          customAudio: {
            id: customAudioId,
            src: "blob:audio-sample",
            duration: 4.5,
          },
        }
      : {}),
    manuscript: {
      meta: {
        title,
        byline: "Rédaction",
        pubdate: "2026-12-16T10:00:00.000Z",
        uniqueId: `story-${id}`,
      },
      segments: [
        {
          id: 1,
          type: "segment",
          mood: "neutral",
          style: "bottom",
          cameraMovement: "zoom-in",
          text: `${title} : le point complet sur les faits vérifiés.`,
          texts: [
            {
              type: "text",
              line_id: 1,
              text: `${title} : le point complet sur les faits vérifiés.`,
              who: "default",
            },
          ],
        },
      ],
    },
  };
}

function makeUserGeneration(
  id: string,
  name: string,
  headline = "Accord européen sur l'énergie solaire"
): GenerationRecord {
  const nowIso = "2026-12-16T13:45:00.000Z";
  return {
    id,
    projectId: id,
    brandId: defaultBrands[0].id,
    config: buildDefaultConfig(id),
    project: {
      id,
      name,
      isUserSaved: true,
      isDailyEdition: id.startsWith("edition-"),
      storyCount: 1,
      editionDate: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    edition: id.startsWith("edition-")
      ? {
          isDailyEdition: true,
          editionDate: nowIso,
          editionTitle: name,
          storyCount: 1,
          selectedCategories: ["Économie"],
          createdAt: nowIso,
        }
      : undefined,
    data: [makeSampleTab(id, headline)],
    editorialStatus: "script_generated",
    createdDate: nowIso,
    updatedAt: nowIso,
  };
}

afterEach(() => {
  resetInMemoryStorageCachesForTesting();
  clearIndexedDbMemoryFallback();
  configureIndexedDbFactory(null);
  delete (globalThis as unknown as { localStorage?: Storage }).localStorage;
});

describe("Saved Project Management CRUD & Lead-Headline Titles", () => {
  it("distinguishes built-in read-only presets from user-saved and legacy projects", () => {
    for (const preset of BUILT_IN_PRESETS) {
      assert.equal(isBuiltInPresetProject(preset), true);
      assert.equal(isUserSavedProject(preset), false);
    }

    assert.equal(
      isUserSavedProject({ id: "edition-2026-12-16-01", name: "Mon édition" }),
      true
    );
    assert.equal(
      isUserSavedProject({ id: "web-1734350000", name: "Sujet importé", isUserSaved: true }),
      true
    );
    assert.equal(isUserSavedProject(""), false);
  });

  it("derives lead-headline + DD/MM HH:mm titles for generic editions and avoids 'Édition 1 sujets'", () => {
    const iso = "2026-12-16T12:30:00.000Z";
    const expectedStamp = formatSavedProjectTimestamp(iso);

    const singleTitle = deriveSavedProjectDisplayTitle({
      rawTitle: "Édition du 16/12/2026",
      tabs: [makeSampleTab("single-1", "Sommet de Bruxelles sur l'intelligence artificielle")],
      createdDate: iso,
      updatedAt: iso,
    });
    assert.ok(singleTitle.includes("Sommet de Bruxelles"));
    assert.ok(singleTitle.includes(expectedStamp));
    assert.equal(/Édition\s*1\s*sujets?/i.test(singleTitle), false);

    const top5Title = deriveSavedProjectDisplayTitle({
      rawTitle: "Top 5 des dernières 24h",
      tabs: [
        makeSampleTab("a", "Tensions maritimes en mer Rouge"),
        makeSampleTab("b", "Rebond de l'euro face au dollar"),
      ],
      broadcastStyle: "TOP_5_24H",
      createdDate: iso,
      updatedAt: iso,
    });
    assert.ok(top5Title.startsWith(`Top 5 (${expectedStamp}) • Tensions maritimes`));

    const customTitle = deriveSavedProjectDisplayTitle({
      rawTitle: "Spécial Plan Climat 2030",
      tabs: [makeSampleTab("c", "Autre titre")],
      createdDate: iso,
      updatedAt: iso,
    });
    assert.equal(customTitle, "Spécial Plan Climat 2030");
  });

  it("assembleDailyEdition creates user-saved project names with lead headline instead of generic labels", async () => {
    const rankedStory: RankedNewsItem = {
      id: "news-lead-1",
      title: "Le Parlement européen vote le nouveau pacte industriel vert",
      summary: "Les députés européens ont approuvé le texte à Strasbourg.",
      text: "Les députés européens réunis en séance plénière à Strasbourg ont officiellement adopté le nouveau pacte industriel vert destiné à soutenir la réindustrialisation bas carbone de l'Union européenne. Le texte prévoit des procédures accélérées pour les sites stratégiques et un financement coordonné sur cinq ans.",
      link: "https://example.com/pacte-industriel",
      pubDate: "2026-12-16T09:00:00.000Z",
      source: "Le Monde",
      category: "Économie",
      score: 92,
      reason: "Vote décisif.",
    };

    const result = await assembleDailyEdition({
      stories: [rankedStory],
      brand: defaultBrands[0],
      prompt: defaultBrands[0].scriptPrompt,
      durationOption: "standard",
      editionTitle: "Édition du 16/12/2026",
      generateStory: async (story): Promise<SingleStoryGenerationResult> => ({
        projectId: "web-story-1",
        brand: defaultBrands[0],
        manuscript: makeSampleTab("web-story-1", story.title).manuscript,
        sourceData: {
          title: story.title,
          content: story.summary,
          articleUrl: story.link,
          source: story.source,
        },
        category: "Économie",
      }),
    });

    assert.ok(result.generationRecord);
    assert.equal(result.generationRecord!.project.isUserSaved, true);
    assert.ok(
      result.generationRecord!.project.name.includes("Le Parlement européen vote"),
      `Unexpected project name: ${result.generationRecord!.project.name}`
    );
    assert.equal(/1\s+sujets?/i.test(result.generationRecord!.project.name), false);
  });

  it("renames saved projects, persists edits back to projectId, and protects built-in presets", () => {
    installMockLocalStorage();
    initializeStorage();

    const userRec = makeUserGeneration("edition-custom-1", "Édition du 16/12/2026");
    saveGeneration(userRec);

    const renameRes = renameSavedProject("edition-custom-1", "Journal Spécial Énergie");
    assert.equal(renameRes.ok, true);
    assert.equal(renameRes.project?.name, "Journal Spécial Énergie");
    assert.equal(getGeneration("edition-custom-1")?.project.name, "Journal Spécial Énergie");
    assert.equal(getGeneration("edition-custom-1")?.edition?.editionTitle, "Journal Spécial Énergie");
    assert.equal(
      getProjectList().find((p) => p.id === "edition-custom-1")?.name,
      "Journal Spécial Énergie"
    );

    const presetRename = renameSavedProject("arctic-climate-summit", "Piratage preset");
    assert.equal(presetRename.ok, false);
    const emptyRename = renameSavedProject("edition-custom-1", "   ");
    assert.equal(emptyRename.ok, false);

    const editedTab = makeSampleTab("edition-custom-1", "Titre édité en studio");
    editedTab.manuscript.segments[0].text = "Narration révisée par la rédaction.";
    const updated = updateSavedProject("edition-custom-1", {
      data: [editedTab],
      voice: "ff_siwis",
      editorialLayoutMode: "broadcast-split",
      stylePreset: "e24-modern",
    });

    assert.ok(updated);
    assert.equal(
      updated!.data[0].manuscript.segments[0].text,
      "Narration révisée par la rédaction."
    );
    assert.equal(updated!.config.people.default?.voice, "ff_siwis");
    assert.equal(updated!.config.player.editorialLayoutMode, "broadcast-split");
    assert.equal(updated!.config.player.stylePreset, "e24-modern");
    assert.equal(updated!.edition?.editorialLayoutMode, "broadcast-split");
    assert.equal(getGeneration("edition-custom-1")?.project.name, "Journal Spécial Énergie");
  });

  it("deletes a single saved project or clears all user projects while preserving built-in presets", async () => {
    installMockLocalStorage();
    initializeStorage();

    await saveAudioBlobRecord({
      id: "audio-user-1",
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/wav" }),
      durationSec: 2.5,
    });

    const firstUser = makeUserGeneration("web-user-1", "Premier sujet utilisateur");
    firstUser.data = [makeSampleTab("web-user-1", "Premier sujet", "audio-user-1")];
    const secondUser = makeUserGeneration("edition-user-2", "Deuxième édition utilisateur");

    saveGeneration(firstUser);
    saveGeneration(secondUser);
    assert.equal(getProjectList().filter(isUserSavedProject).length, 2);

    const presetDel = deleteSavedProject("arctic-climate-summit");
    assert.equal(presetDel.deleted, false);
    assert.ok(presetDel.projects.some((p) => p.id === "arctic-climate-summit"));

    const delOne = deleteSavedProject("web-user-1");
    assert.equal(delOne.deleted, true);
    assert.equal(getGeneration("web-user-1"), null);
    assert.equal(
      delOne.projects.some((p) => p.id === "web-user-1"),
      false
    );
    assert.equal(
      delOne.projects.some((p) => p.id === "edition-user-2"),
      true
    );

    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(await idbGetGeneration("web-user-1"), null);
    assert.equal(await getAudioBlobRecord("audio-user-1"), null);

    const cleared = clearAllUserSavedProjects();
    assert.equal(cleared.deletedCount, 1);
    assert.equal(cleared.projects.filter(isUserSavedProject).length, 0);
    assert.deepEqual(
      cleared.projects.map((p) => p.id),
      BUILT_IN_PRESETS.map((p) => p.id)
    );
    assert.equal(getGeneration("edition-user-2"), null);

    await hydrateStorageFromIndexedDb(true);
    const idbProjects = await idbGetAllProjects();
    assert.equal(idbProjects.some((p) => p.id === "edition-user-2"), false);
  });
});
