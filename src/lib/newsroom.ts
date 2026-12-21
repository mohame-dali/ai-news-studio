import { z } from 'zod';
import {
  NEWS_CATEGORIES,
  normalizeNewsCategory,
  sourceAccessStatusEnum,
  sourceTierEnum,
  type ClusterArticle,
  type NewsCategory,
  type NewsGroupItem,
  type RankedNewsItem,
} from '@/types';
import {
  analyzeClusterIndependence,
  classifySourceTier,
  detectWireSyndication,
  normalizeCanonicalPublisher,
  selectPreferredClusterArticle,
} from '@/lib/sourceIntelligence';

const categoryEnum = z.enum(NEWS_CATEGORIES);
const regionOrCategorySchema = z.string().transform((val) => normalizeNewsCategory(val));

export const clusterArticleSchema = z.object({
  id: z.string().optional(),
  title: z.string(),
  link: z.string(),
  source: z.string(),
  sourceId: z.string().optional(),
  pubDate: z.string(),
  eventDate: z.string().optional(),
  category: categoryEnum.optional(),
  accessStatus: sourceAccessStatusEnum.optional(),
  isPaywalled: z.boolean().optional(),
  canonicalPublisher: z.string().optional(),
  sourceTier: sourceTierEnum.optional(),
  isSyndicated: z.boolean().optional(),
});

export const sourceSchema = z.object({
  id: z.string().max(150),
  name: z.string().min(1).max(150),
  url: z.string().url().max(2048),
  region: regionOrCategorySchema,
  category: categoryEnum.optional(),
  sourceTier: sourceTierEnum.optional(),
  enabled: z.boolean(),
  notes: z.string().max(500).optional(),
  custom: z.boolean().optional(),
});
export type NewsSource = z.infer<typeof sourceSchema>;

export const newsItemSchema = z.object({
  id: z.string(),
  title: z.string().min(1).max(1000),
  link: z.string().url(),
  source: z.string(),
  sourceId: z.string(),
  pubDate: z.string(),
  eventDate: z.string().optional(),
  region: regionOrCategorySchema,
  category: categoryEnum.optional(),
  relatedSources: z.array(z.string()),
  sourceCount: z.number().int().min(1),
  clusterArticles: z.array(clusterArticleSchema).optional(),
  accessStatus: sourceAccessStatusEnum.optional(),
  isPaywalled: z.boolean().optional(),
  canonicalPublisher: z.string().optional(),
  sourceTier: sourceTierEnum.optional(),
  independentSourceCount: z.number().int().min(1).optional(),
  independenceScore: z.number().optional(),
  hasOfficialSource: z.boolean().optional(),
  wireEchoCount: z.number().int().min(0).optional(),
});

export const trendingSchema = z.object({
  items: z.array(newsItemSchema),
  sources: z.array(
    z.object({
      id: z.string(),
      name: z.string().optional(),
      region: z.string().optional(),
      category: categoryEnum.optional(),
      ok: z.boolean(),
      count: z.number(),
      error: z.string().optional(),
    })
  ),
  cachedAt: z.string(),
});
export type TrendingResult = z.infer<typeof trendingSchema>;

export const rankingSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().max(500),
        score: z.number().min(1).max(10),
        category: regionOrCategorySchema,
        reason: z
          .string()
          .max(250)
          .refine((s) => s.trim().split(/\s+/u).length <= 15, '15 mots maximum'),
      })
    )
    .max(40),
});

export const DUPLICATE_THRESHOLD = 0.65;
const stopWords = new Set(
  'les des une pour dans avec sur par est aux qui que son ses leur cette plus après entre selon'.split(' ')
);

export function titleTokens(title: string) {
  return new Set(
    title
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !stopWords.has(w))
  );
}

export function groupNews(items: NewsGroupItem[], threshold = DUPLICATE_THRESHOLD): NewsGroupItem[] {
  const groups: NewsGroupItem[] = [];
  for (const item of items) {
    const normalizedCat = normalizeNewsCategory(item.category || item.region);
    const a = titleTokens(item.title);
    const group = groups.find((g) => {
      if (g.link === item.link) return true;
      const b = titleTokens(g.title);
      const overlap = [...a].filter((t) => b.has(t)).length;
      return Math.min(a.size, b.size) >= 3 && overlap / Math.max(a.size, b.size) >= threshold;
    });

    const canonicalPublisher =
      item.canonicalPublisher ||
      normalizeCanonicalPublisher(item.source, item.link, item.sourceId);
    const sourceTier =
      item.sourceTier ||
      classifySourceTier({
        sourceName: item.source,
        link: item.link,
        sourceId: item.sourceId,
        sourceProvider: item.sourceProvider,
      });
    const wire = detectWireSyndication(`${item.title} ${item.contentSnippet || ''}`);

    const entry: ClusterArticle = {
      id: item.id,
      title: item.title,
      link: item.link,
      source: item.source,
      sourceId: item.sourceId,
      sourceProvider: item.sourceProvider,
      pubDate: item.pubDate,
      eventDate: item.eventDate,
      category: normalizedCat,
      accessStatus: item.accessStatus,
      isPaywalled: item.isPaywalled,
      canonicalPublisher,
      sourceTier,
      isSyndicated: wire.isWireEcho,
    };

    if (group) {
      const cluster = group.clusterArticles || [];
      if (!cluster.some((c) => c.link === entry.link && c.sourceId === entry.sourceId)) {
        cluster.push(entry);
      }
      group.clusterArticles = cluster;
      group.relatedSources = [...new Set([...group.relatedSources, item.source])];
      group.sourceCount = Math.max(1, new Set(cluster.map((c) => c.source)).size, group.relatedSources.length);
      if (!group.eventDate && item.eventDate) {
        group.eventDate = item.eventDate;
      }
      const preferred = selectPreferredClusterArticle(cluster);
      if (preferred && preferred.link && preferred.link !== group.link) {
        const repIsSuboptimal =
          group.sourceTier === 'aggregator' || Boolean(group.isPaywalled);
        if (repIsSuboptimal) {
          group.link = preferred.link;
          group.title = preferred.title;
          group.source = preferred.source;
          group.sourceId = preferred.sourceId || group.sourceId;
          group.canonicalPublisher = preferred.canonicalPublisher;
          group.sourceTier = preferred.sourceTier;
          group.accessStatus = preferred.accessStatus;
          group.isPaywalled = preferred.isPaywalled;
        }
      }
    } else {
      const parsed = newsItemSchema.parse({
        ...item,
        region: normalizedCat,
        category: normalizedCat,
      });
      groups.push({
        ...parsed,
        region: normalizedCat,
        category: normalizedCat,
        relatedSources: item.relatedSources?.length ? [...new Set([item.source, ...item.relatedSources])] : [item.source],
        sourceCount: 1,
        clusterArticles: item.clusterArticles?.length ? [...item.clusterArticles] : [entry],
        canonicalPublisher,
        sourceTier,
      });
    }
  }

  return groups.map((group) => {
    const analysis = analyzeClusterIndependence(group.clusterArticles || [], group);
    return {
      ...group,
      canonicalPublisher: analysis.canonicalPublisher,
      sourceTier: analysis.sourceTier,
      accessStatus: group.accessStatus || analysis.accessStatus,
      isPaywalled: group.isPaywalled ?? analysis.isPaywalled,
      independentSourceCount: analysis.independentSourceCount,
      independenceScore: analysis.independenceScore,
      hasOfficialSource: analysis.hasOfficialSource,
      wireEchoCount: analysis.wireEchoCount,
    };
  });
}

export function selectDiverse(items: RankedNewsItem[], limit = 5): RankedNewsItem[] {
  const pending = [...items];
  const result: RankedNewsItem[] = [];
  const counts: Record<NewsCategory, number> = {
    france: 0,
    europe: 0,
    international: 0,
    economie: 0,
    technologie: 0,
    societe: 0,
  };
  while (pending.length && result.length < limit) {
    let index = pending.findIndex((i) => counts[normalizeNewsCategory(i.category)] < 2);
    if (index < 0) index = 0;
    const item = pending.splice(index, 1)[0];
    if (!item || result.some((r) => r.id === item.id)) continue;
    const cat = normalizeNewsCategory(item.category);
    counts[cat]++;
    result.push({ ...item, category: cat });
  }
  return result;
}

export function automaticRanking(items: NewsGroupItem[]): RankedNewsItem[] {
  const effectiveScore = (item: NewsGroupItem) => {
    const independent = item.independentSourceCount ?? item.sourceCount ?? 1;
    const officialBonus = item.hasOfficialSource || item.accessStatus === 'official' ? 1.5 : 0;
    const paywallPenalty = item.isPaywalled || item.accessStatus === 'paywalled' ? -1.25 : 0;
    return independent * 2 + officialBonus + paywallPenalty;
  };
  const sorted = [...items].sort(
    (a, b) =>
      effectiveScore(b) - effectiveScore(a) ||
      (Date.parse(b.pubDate) || 0) - (Date.parse(a.pubDate) || 0)
  );
  return selectDiverse(
    sorted.map((i) => {
      const independent = i.independentSourceCount ?? i.sourceCount ?? 1;
      const officialNote = i.hasOfficialSource ? ' · source officielle incluse' : '';
      return {
        ...i,
        score: Math.min(10, Math.max(1, Number(effectiveScore(i).toFixed(1)))),
        category: normalizeNewsCategory(i.category || i.region),
        reason:
          independent > 1
            ? `Corroboré par ${independent} médias indépendants${officialNote}.`
            : i.hasOfficialSource
              ? 'Source institutionnelle officielle.'
              : 'Classé selon la date de publication.',
        isAiRanked: false,
      };
    })
  );
}

export function applyRatings(items: NewsGroupItem[], input: unknown): RankedNewsItem[] {
  const validated = rankingSchema.parse(input);
  const known = new Map(items.map((i) => [i.id, i]));
  const seen = new Set<string>();
  const rated: RankedNewsItem[] = [];
  for (const rating of validated.items) {
    const original = known.get(rating.id);
    if (!original || seen.has(rating.id)) continue;
    seen.add(rating.id);
    const independent = original.independentSourceCount ?? original.sourceCount ?? 1;
    const officialBoost = original.hasOfficialSource ? 0.75 : 0;
    rated.push({
      ...original,
      ...rating,
      category: normalizeNewsCategory(rating.category),
      score: Math.min(
        10,
        rating.score + Math.min(2.5, (independent - 1) * 0.75) + officialBoost
      ),
      isAiRanked: true,
    });
  }
  if (!rated.length) throw new Error('Aucun identifiant connu');
  return selectDiverse(rated.sort((a, b) => b.score - a.score));
}