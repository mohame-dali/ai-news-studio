import {
  BroadcastNewsCategory,
  BrandOption,
  Config,
  DurationOption,
  EditionMetadata,
  NewsCategory,
  RankedNewsItem,
  Tab,
  normalizeNewsCategory,
} from "@/types";
import { buildDefaultConfig, defaultBrands } from "@/lib/constants";
import type { GenerationRecord } from "@/lib/storage";
import {
  generateManuscriptFromInput,
  GenerateManuscriptOptions,
  PAYWALL_PARTIAL_WARNING,
  scrapeArticleViaApi,
} from "@/lib/articleGenerator";

export type SingleStoryGenerationResult = Awaited<ReturnType<typeof generateManuscriptFromInput>>;

export interface FailedEditionStory {
  story: RankedNewsItem;
  index: number;
  error: string;
}

export interface DailyEditionAssemblyResult {
  generationRecord: GenerationRecord | null;
  succeededCount: number;
  partialWarningCount: number;
  failedStories: FailedEditionStory[];
}

export const BROADCAST_CATEGORIES: BroadcastNewsCategory[] = [
  "France",
  "Europe",
  "International",
  "Économie",
  "À ne pas manquer",
];

function mapNewsCategoryToBroadcast(cat: NewsCategory): BroadcastNewsCategory {
  switch (cat) {
    case "france":
      return "France";
    case "europe":
      return "Europe";
    case "international":
      return "International";
    case "economie":
      return "Économie";
    case "technologie":
    case "societe":
    default:
      return "À ne pas manquer";
  }
}

export function assignBroadcastCategories(stories: RankedNewsItem[]): BroadcastNewsCategory[] {
  const used = new Set<BroadcastNewsCategory>();
  const assigned: Array<BroadcastNewsCategory | null> = stories.map(() => null);

  // First pass: assign stories whose natural category maps to an unused broadcast slot
  stories.forEach((story, idx) => {
    const preferred =
      story.broadcastCategory ||
      mapNewsCategoryToBroadcast(normalizeNewsCategory(story.category || story.region));
    if (!used.has(preferred)) {
      assigned[idx] = preferred;
      used.add(preferred);
    }
  });

  // Second pass: fill remaining stories from the 5 canonical broadcast categories
  const remaining = BROADCAST_CATEGORIES.filter((c) => !used.has(c));
  stories.forEach((story, idx) => {
    if (assigned[idx] !== null) return;
    const nextCat =
      remaining.shift() ||
      BROADCAST_CATEGORIES[idx % BROADCAST_CATEGORIES.length] ||
      mapNewsCategoryToBroadcast(normalizeNewsCategory(story.category || story.region));
    assigned[idx] = nextCat;
  });

  return assigned.map((c, idx) => c || BROADCAST_CATEGORIES[idx % BROADCAST_CATEGORIES.length]);
}

export function buildStoryTabFromResult(
  story: RankedNewsItem,
  result: SingleStoryGenerationResult,
  orderIndex: number,
  durationOption: DurationOption,
  broadcastCategory?: BroadcastNewsCategory
): Tab {
  const category = normalizeNewsCategory(story.category || story.region);
  const resolvedBroadcastCategory = broadcastCategory || result.broadcastCategory;
  const eventDate = story.eventDate;
  const clusterArticles =
    story.clusterArticles && story.clusterArticles.length > 0
      ? story.clusterArticles
      : [
          {
            id: story.id,
            title: story.title,
            link: story.link,
            source: story.source,
            sourceId: story.sourceId,
            pubDate: story.pubDate,
            eventDate: story.eventDate,
            category,
          },
        ];

  const uniqueId = `tab-${result.projectId}-${orderIndex}-${Date.now()}`;
  const cleanedManuscript = {
    ...result.manuscript,
    meta: {
      ...result.manuscript.meta,
      articleUrl: result.projectId,
      uniqueId,
      sources: [
        ...(result.manuscript.meta.sources || []),
        ...clusterArticles
          .filter(
            (c) =>
              c.link &&
              !(result.manuscript.meta.sources || []).some((existing) => existing.url === c.link)
          )
          .map((c) => ({ name: c.source, url: c.link })),
      ],
    },
  };

  const enrichedSource = result.sourceArticle
    ? {
        ...result.sourceArticle,
        eventDate: result.sourceArticle.eventDate || eventDate,
        category,
        corroboratingSources: clusterArticles,
      }
    : undefined;

  const extractionWarning = result.sourceArticle?.extractionWarning;

  const sourceMetadata =
    result.sourceMetadata ??
    (Array.isArray((result as { facts?: unknown[] }).facts)
      ? {
          facts: (result as { facts?: any[] }).facts,
          extractedAt: new Date().toISOString(),
          sourceTitle: cleanedManuscript.meta.title,
          ...(story.link ? { sourceUrl: story.link } : {}),
        }
      : undefined);

  return {
    storyId: uniqueId,
    articleUrl: result.projectId,
    projectId: result.projectId,
    manuscript: cleanedManuscript,
    editorialStatus: "script_generated",
    originalArticle: enrichedSource,
    ...(sourceMetadata ? { sourceMetadata } : {}),
    durationOption,
    isSensitive: cleanedManuscript.meta.isSensitive,
    sources: cleanedManuscript.meta.sources,
    category,
    broadcastCategory: resolvedBroadcastCategory,
    eventDate,
    clusterArticles,
    storyOrder: orderIndex + 1,
    editorialBeats: result.editorialBeats,
    extractionWarning,
    originalScriptSnapshot: cleanedManuscript.segments.map((s) => s.text || ""),
    revisions: [
      {
        timestamp: new Date().toISOString(),
        status: "script_generated",
        note: extractionWarning
          ? `Sujet #${orderIndex + 1} importé (${story.source}) — ${extractionWarning}`
          : `Sujet #${orderIndex + 1} importé dans l'édition du jour (${story.source})`,
        snapshotTexts: cleanedManuscript.segments.map((s) => s.text || ""),
      },
    ],
  };
}

export async function assembleDailyEdition(params: {
  stories: RankedNewsItem[];
  brand?: BrandOption;
  prompt?: string;
  durationOption?: DurationOption;
  editionTitle?: string;
  generateStory?: (
    story: RankedNewsItem,
    config: Config,
    index: number,
    total: number,
    storyOptions?: GenerateManuscriptOptions
  ) => Promise<SingleStoryGenerationResult>;
  onProgress?: (message: string) => void;
}): Promise<DailyEditionAssemblyResult> {
  const {
    stories,
    brand = defaultBrands[0],
    prompt,
    durationOption = "standard",
    editionTitle,
    generateStory,
    onProgress,
  } = params;

  const editionId = `edition-${Date.now().toString(36)}`;
  const baseConfig = buildDefaultConfig(editionId);
  if (brand.config?.player) {
    baseConfig.player = {
      ...baseConfig.player,
      ...brand.config.player,
    };
  }
  baseConfig.manuscript.script_prompt = prompt || brand.scriptPrompt || baseConfig.manuscript.script_prompt;

  const broadcastCategories = assignBroadcastCategories(stories);
  const succeededTabs: Tab[] = [];
  const failedStories: FailedEditionStory[] = [];
  const selectedCategories: NewsCategory[] = [];
  let partialWarningCount = 0;

  const teaseStoryTitle = stories.length >= 2 ? stories[stories.length - 1]?.title : undefined;

  for (let i = 0; i < stories.length; i++) {
    const story = stories[i];
    const storyNumber = i + 1;
    const broadcastCategory = broadcastCategories[i];
    const pacingMode = i < 2 ? "deep-dive" : "flash";

    onProgress?.(`Sujet ${storyNumber}/${stories.length} (${broadcastCategory}) : ${story.title.slice(0, 52)}...`);

    if (!story.link) {
      failedStories.push({
        story,
        index: i,
        error: "URL de l'article manquante.",
      });
      continue;
    }

    try {
      // Stage 1: Full-text pass-through for World News API stories (>= 250 chars),
      // otherwise attempt article scrape with deterministic paywall / <200 char RSS fallback
      const preloadedFullText = (story.text || "").trim();
      let overrideArticle: GenerateManuscriptOptions["overrideArticle"];

      if (preloadedFullText.length >= 250) {
        overrideArticle = {
          title: story.title,
          content: preloadedFullText,
          publisher: story.source,
          author: story.authors?.[0],
          pubdate: story.publish_date || story.pubDate,
          eventDate: story.eventDate,
          url: story.link,
          image: story.image,
          extractionMethod: "worldnews-api",
        };
      } else {
        const scrape = await scrapeArticleViaApi(story.link);
        const scrapedText = (scrape.content || "").trim();

        if (scrape.ok && scrapedText.length >= 200) {
          overrideArticle = {
            title: scrape.title || story.title,
            content: scrapedText,
            publisher: scrape.publisher || story.source,
            author: scrape.author || story.authors?.[0],
            pubdate: scrape.pubdate || story.publish_date || story.pubDate,
            eventDate: story.eventDate,
            url: scrape.url || story.link,
            image: scrape.image || story.image,
            extractionMethod: scrape.extractionMethod,
          };
        } else {
          const rssSnippet = (story.summary || story.contentSnippet || story.description || "").trim();
          if (rssSnippet.length >= 80) {
            overrideArticle = {
              title: scrape.title || story.title,
              content: rssSnippet,
              publisher: scrape.publisher || story.source,
              author: story.authors?.[0],
              pubdate: scrape.pubdate || story.publish_date || story.pubDate,
              eventDate: story.eventDate,
              url: story.link,
              image: scrape.image || story.image,
              extractionMethod: "rss-fallback",
              extractionWarning: PAYWALL_PARTIAL_WARNING,
            };
            partialWarningCount += 1;
          } else {
            const reason =
              scrape.errorCode === "PAYWALL_BLOCKED"
                ? `Source protégée (HTTP ${scrape.status}) et extrait RSS insuffisant (< 80 caractères).`
                : scrape.message || "Contenu extrait inférieur à 200 caractères et aucun extrait RSS exploitable.";
            throw new Error(reason);
          }
        }
      }

      const storyOptions: GenerateManuscriptOptions = {
        durationOption,
        editorialFormat: "LE_JOUR_EN_CLAIR",
        storyNumber,
        broadcastCategory,
        pacingMode,
        includeColdOpenHook: i === 0,
        teaseStoryTitle: i === 0 ? teaseStoryTitle : undefined,
        includePunchyClosing: i === stories.length - 1,
        overrideArticle,
        onProgress: (stepMsg) => {
          onProgress?.(`Sujet ${storyNumber}/${stories.length} : ${stepMsg}`);
        },
      };

      const result = generateStory
        ? await generateStory(story, baseConfig, i, stories.length, storyOptions)
        : await generateManuscriptFromInput("web", { url: story.link }, baseConfig, storyOptions);

      const tab = buildStoryTabFromResult(
        story,
        result,
        succeededTabs.length,
        durationOption,
        broadcastCategory
      );
      succeededTabs.push(tab);
      if (tab.category && !selectedCategories.includes(tab.category)) {
        selectedCategories.push(tab.category);
      }
    } catch (err) {
      failedStories.push({
        story,
        index: i,
        error: err instanceof Error ? err.message : "Échec de génération du sujet",
      });
    }
  }

  if (succeededTabs.length === 0) {
    return {
      generationRecord: null,
      succeededCount: 0,
      partialWarningCount,
      failedStories,
    };
  }

  const nowIso = new Date().toISOString();
  const formattedDate = new Date().toLocaleDateString("fr-FR");
  const finalTitle = editionTitle?.trim() || `Édition du ${formattedDate}`;

  const editionMeta: EditionMetadata = {
    isDailyEdition: true,
    editionDate: nowIso,
    editionTitle: finalTitle,
    editorialFormat: "LE_JOUR_EN_CLAIR",
    storyCount: succeededTabs.length,
    selectedCategories,
    createdAt: nowIso,
  };

  const generationRecord: GenerationRecord = {
    id: editionId,
    projectId: editionId,
    brandId: brand.id,
    config: baseConfig,
    project: {
      id: editionId,
      name: `${finalTitle} (${succeededTabs.length} sujets)`,
      isDailyEdition: true,
      storyCount: succeededTabs.length,
      editionDate: nowIso,
    },
    edition: editionMeta,
    data: succeededTabs,
    editorialStatus: "script_generated",
    originalArticle: succeededTabs[0]?.originalArticle,
    createdDate: nowIso,
    updatedAt: nowIso,
  };

  return {
    generationRecord,
    succeededCount: succeededTabs.length,
    partialWarningCount,
    failedStories,
  };
}
