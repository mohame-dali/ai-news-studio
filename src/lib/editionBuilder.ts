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
  resolveEffectiveBroadcastCategory,
  scrapeArticleViaApi,
  storyInvolvesFrance,
} from "@/lib/articleGenerator";
import { applyEditionMediaDeduplication } from "@/lib/mediaIntelligence";
import { selectPreferredClusterArticle } from "@/lib/sourceIntelligence";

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
  const storyInvolvesFr = stories.map((story) =>
    storyInvolvesFrance({
      title: story.title,
      content: story.text || story.summary || story.contentSnippet || story.description,
      category: normalizeNewsCategory(story.category || story.region),
      broadcastCategory: story.broadcastCategory,
    })
  );

  // First pass: assign stories whose natural category maps to an unused broadcast slot
  stories.forEach((story, idx) => {
    const rawCat = normalizeNewsCategory(story.category || story.region);
    const natural =
      story.broadcastCategory ||
      mapNewsCategoryToBroadcast(rawCat);
    const preferred =
      natural === "France" && !storyInvolvesFr[idx] ? "International" : natural;
    if (!used.has(preferred)) {
      assigned[idx] = preferred;
      used.add(preferred);
    }
  });

  // Second pass: fill remaining stories without ever forcing a non-France story into "France"
  const remaining = BROADCAST_CATEGORIES.filter((c) => !used.has(c));
  stories.forEach((story, idx) => {
    if (assigned[idx] !== null) return;
    const allowsFrance = storyInvolvesFr[idx];
    const candidateIdx = remaining.findIndex((c) => allowsFrance || c !== "France");
    let nextCat: BroadcastNewsCategory;
    if (candidateIdx >= 0) {
      nextCat = remaining.splice(candidateIdx, 1)[0];
    } else {
      const natural = mapNewsCategoryToBroadcast(normalizeNewsCategory(story.category || story.region));
      if (natural === "France" && !allowsFrance) {
        nextCat = "International";
      } else {
        const fallbackPool = allowsFrance
          ? BROADCAST_CATEGORIES
          : BROADCAST_CATEGORIES.filter((c) => c !== "France");
        nextCat = fallbackPool[idx % fallbackPool.length] || "International";
      }
    }
    assigned[idx] = nextCat;
  });

  return assigned.map((c, idx) => c || (storyInvolvesFr[idx] ? "France" : "International"));
}

export function buildStoryTabFromResult(
  story: RankedNewsItem,
  result: SingleStoryGenerationResult,
  orderIndex: number,
  durationOption: DurationOption,
  broadcastCategory?: BroadcastNewsCategory
): Tab {
  const category = normalizeNewsCategory(story.category || story.region);
  const resolvedBroadcastCategory = resolveEffectiveBroadcastCategory({
    requestedBroadcastCategory:
      result.broadcastCategory === "International" && broadcastCategory === "France"
        ? "International"
        : broadcastCategory || result.broadcastCategory,
    newsCategory: category,
    title: result.sourceArticle?.title || story.title,
    content: result.sourceArticle?.content || story.text || story.summary || story.description,
    facts: result.facts,
  });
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

  const resolvedStoryFormatMode =
    result.storyFormatMode || result.manuscript.meta.storyFormatMode || "AUTO";
  const resolvedAppliedFormat =
    result.appliedStoryFormat || result.manuscript.meta.appliedStoryFormat;

  const uniqueId = `tab-${result.projectId}-${orderIndex}-${Date.now()}`;
  const cleanedManuscript = {
    ...result.manuscript,
    meta: {
      ...result.manuscript.meta,
      articleUrl: result.projectId,
      uniqueId,
      storyFormatMode: resolvedStoryFormatMode,
      ...(resolvedAppliedFormat ? { appliedStoryFormat: resolvedAppliedFormat } : {}),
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

  const accessStatus = result.sourceArticle?.accessStatus ?? story.accessStatus;
  const canonicalPublisher = result.sourceArticle?.canonicalPublisher ?? story.canonicalPublisher;

  const sourceMetadata =
    result.sourceMetadata ??
    (Array.isArray((result as { facts?: unknown[] }).facts)
      ? {
          facts: (result as { facts?: any[] }).facts,
          extractedAt: new Date().toISOString(),
          sourceTitle: cleanedManuscript.meta.title,
          ...(story.link ? { sourceUrl: story.link } : {}),
          ...(accessStatus ? { accessStatus } : {}),
          ...(canonicalPublisher ? { canonicalPublisher } : {}),
          ...(typeof story.independentSourceCount === "number"
            ? { independentSourceCount: story.independentSourceCount }
            : {}),
        }
      : undefined);

  return {
    storyId: uniqueId,
    articleUrl: result.projectId,
    projectId: result.projectId,
    manuscript: cleanedManuscript,
    editorialStatus: "script_generated",
    originalArticle: enrichedSource,
    ...(sourceMetadata
      ? {
          sourceMetadata: {
            ...sourceMetadata,
            ...(accessStatus && !sourceMetadata.accessStatus ? { accessStatus } : {}),
            ...(canonicalPublisher && !sourceMetadata.canonicalPublisher
              ? { canonicalPublisher }
              : {}),
            ...(typeof story.independentSourceCount === "number" &&
            sourceMetadata.independentSourceCount === undefined
              ? { independentSourceCount: story.independentSourceCount }
              : {}),
          },
        }
      : {}),
    durationOption,
    isSensitive: cleanedManuscript.meta.isSensitive,
    sources: cleanedManuscript.meta.sources,
    category,
    broadcastCategory: resolvedBroadcastCategory,
    eventDate,
    clusterArticles,
    ...(accessStatus ? { accessStatus } : {}),
    storyOrder: orderIndex + 1,
    storyFormatMode: resolvedStoryFormatMode,
    ...(resolvedAppliedFormat ? { appliedStoryFormat: resolvedAppliedFormat } : {}),
    editorialBeats: result.editorialBeats,
    ...(result.editorialIntelligence
      ? { editorialIntelligence: result.editorialIntelligence }
      : {}),
    ...(result.visualPlan ? { visualPlan: result.visualPlan } : {}),
    ...(result.visualPlan?.editionMediaWarnings &&
    result.visualPlan.editionMediaWarnings.length > 0
      ? { editionMediaWarnings: result.visualPlan.editionMediaWarnings }
      : {}),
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
  const internationalCount = stories.filter((story, idx) => {
    if (broadcastCategories[idx] === "International") return true;
    const rawCat = normalizeNewsCategory(story.category || story.region);
    return story.broadcastCategory === "International" || rawCat === "international";
  }).length;
  const worldRoundupKicker =
    internationalCount >= 2 ? "GÉOPOLITIQUE • 24 HEURES DANS LE MONDE" : undefined;
  const succeededTabs: Tab[] = [];
  const failedStories: FailedEditionStory[] = [];
  const selectedCategories: NewsCategory[] = [];
  let partialWarningCount = 0;
  const usedExactKeys = new Set<string>();
  const usedNearKeys = new Set<string>();

  const teaseStoryTitle = stories.length >= 2 ? stories[stories.length - 1]?.title : undefined;

  for (let i = 0; i < stories.length; i++) {
    const story = stories[i];
    const storyNumber = i + 1;
    const broadcastCategory = broadcastCategories[i];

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
          accessStatus: story.accessStatus || "api_fulltext",
          isPaywalled: false,
          canonicalPublisher: story.canonicalPublisher,
          sourceTier: story.sourceTier,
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
            accessStatus: scrape.accessStatus || "readable",
            isPaywalled: false,
            canonicalPublisher: scrape.canonicalPublisher || story.canonicalPublisher,
            sourceTier: scrape.sourceTier || story.sourceTier,
          };
        } else {
          // If primary URL is paywalled or short, try an independent non-paywalled cluster source (zero bypass)
          const alternativeCandidates = (story.clusterArticles || []).filter(
            (c) =>
              c.link &&
              c.link !== story.link &&
              !c.isPaywalled &&
              c.accessStatus !== "paywalled" &&
              c.sourceTier !== "aggregator"
          );
          const preferredAlt = selectPreferredClusterArticle(alternativeCandidates);
          if (preferredAlt?.link) {
            const altScrape = await scrapeArticleViaApi(preferredAlt.link);
            const altText = (altScrape.content || "").trim();
            if (altScrape.ok && altText.length >= 200) {
              overrideArticle = {
                title: altScrape.title || preferredAlt.title || story.title,
                content: altText,
                publisher: altScrape.publisher || preferredAlt.source,
                author: altScrape.author || story.authors?.[0],
                pubdate: altScrape.pubdate || preferredAlt.pubDate || story.pubDate,
                eventDate: story.eventDate || preferredAlt.eventDate,
                url: altScrape.url || preferredAlt.link,
                image: altScrape.image || story.image,
                extractionMethod: altScrape.extractionMethod,
                accessStatus: altScrape.accessStatus || "readable",
                isPaywalled: false,
                canonicalPublisher: altScrape.canonicalPublisher || preferredAlt.canonicalPublisher,
                sourceTier: altScrape.sourceTier || preferredAlt.sourceTier,
              };
            }
          }

          if (!overrideArticle) {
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
                accessStatus: scrape.isPaywalled ? "paywalled" : "partial_rss",
                isPaywalled: Boolean(scrape.isPaywalled),
                paywallReason: scrape.paywallReason,
                canonicalPublisher: scrape.canonicalPublisher || story.canonicalPublisher,
                sourceTier: scrape.sourceTier || story.sourceTier,
              };
              partialWarningCount += 1;
            } else {
              const reason =
                scrape.errorCode === "PAYWALL_BLOCKED" || scrape.isPaywalled
                  ? `Source protégée / paywalled (HTTP ${scrape.status}) et extrait RSS insuffisant (< 80 caractères).`
                  : scrape.message || "Contenu extrait inférieur à 200 caractères et aucun extrait RSS exploitable.";
              throw new Error(reason);
            }
          }
        }
      }

      const storyOptions: GenerateManuscriptOptions = {
        durationOption,
        editorialFormat: "LE_JOUR_EN_CLAIR",
        storyFormatMode: "AUTO",
        storyNumber,
        broadcastCategory,
        includeColdOpenHook: i === 0,
        worldRoundupKicker: i === 0 ? worldRoundupKicker : undefined,
        isWorldRoundup: internationalCount >= 2,
        teaseStoryTitle: i === 0 ? teaseStoryTitle : undefined,
        includePunchyClosing: i === stories.length - 1,
        usedExactKeys,
        usedNearKeys,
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

  const deduplicated = applyEditionMediaDeduplication(succeededTabs);
  const finalTabs = deduplicated.tabs;

  const nowIso = new Date().toISOString();
  const formattedDate = new Date().toLocaleDateString("fr-FR");
  const finalTitle = editionTitle?.trim() || `Édition du ${formattedDate}`;

  const editionMeta: EditionMetadata = {
    isDailyEdition: true,
    editionDate: nowIso,
    editionTitle: finalTitle,
    editorialFormat: "LE_JOUR_EN_CLAIR",
    storyCount: finalTabs.length,
    selectedCategories,
    ...(worldRoundupKicker ? { worldRoundupKicker } : {}),
    createdAt: nowIso,
  };

  const generationRecord: GenerationRecord = {
    id: editionId,
    projectId: editionId,
    brandId: brand.id,
    config: baseConfig,
    project: {
      id: editionId,
      name: `${finalTitle} (${finalTabs.length} sujets)`,
      isDailyEdition: true,
      storyCount: finalTabs.length,
      editionDate: nowIso,
    },
    edition: editionMeta,
    data: finalTabs,
    editorialStatus: "script_generated",
    originalArticle: finalTabs[0]?.originalArticle,
    createdDate: nowIso,
    updatedAt: nowIso,
  };

  return {
    generationRecord,
    succeededCount: finalTabs.length,
    partialWarningCount,
    failedStories,
  };
}
