import React, { FC, useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Collapse,
  Divider,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  CalendarOutlined,
  CheckCircleFilled,
  CloseCircleOutlined,
  DeleteOutlined,
  GlobalOutlined,
  LinkOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";
import {
  ClusterArticle,
  MediastackQuotaStatus,
  NEWS_CATEGORIES,
  NewsCategory,
  RankedNewsItem,
  WorldNewsQuotaStatus,
  normalizeNewsCategory,
} from "@/types";
import { buildCorroborationSummaryFr } from "@/lib/sourceIntelligence";
import { buildFreeNewsInTitleQuery } from "@/lib/freeNewsQueryBuilder";

export type SourceProviderFilter = "all" | "rss" | "worldnews" | "mediastack" | "freenewsapi";

export interface SourceStatus {
  id: string;
  name: string;
  region?: string;
  category?: NewsCategory;
  ok: boolean;
  count: number;
  error?: string;
  custom?: boolean;
}

interface CustomRssSource {
  id: string;
  name: string;
  url: string;
  category?: NewsCategory;
  region?: string;
  enabled: boolean;
  custom?: boolean;
}

export const CATEGORY_META: Record<NewsCategory, { label: string; color: string }> = {
  france: { label: "France", color: "blue" },
  europe: { label: "Europe", color: "purple" },
  international: { label: "International", color: "gold" },
  economie: { label: "Économie", color: "green" },
  technologie: { label: "Technologie", color: "cyan" },
  societe: { label: "Société", color: "magenta" },
};

interface Props {
  items: RankedNewsItem[];
  suggestedIds: string[];
  selectedIds: string[];
  maxSelection?: number;
  loading: boolean;
  error: string | null;
  rankingNotice: string | null;
  cachedAt: string | null;
  sourceStatuses: SourceStatus[];
  worldNewsQuota?: WorldNewsQuotaStatus | null;
  worldNewsLoading?: boolean;
  worldNewsNotice?: string | null;
  mediastackQuota?: MediastackQuotaStatus | null;
  mediastackLoading?: boolean;
  mediastackNotice?: string | null;
  freeNewsConfigured?: boolean | null;
  freeNewsSearchLoading?: boolean;
  freeNewsNotice?: string | null;
  freeNewsEnrichingId?: string | null;
  disabled?: boolean;
  onRefresh: () => void;
  onRefreshWorldNews?: () => void;
  onLoadMediastack?: () => void;
  onSearchFreeNewsLive?: (rawQuery: string) => void;
  onEnrichStoryWithFreeNews?: (item: RankedNewsItem) => void;
  onToggleSelect: (item: RankedNewsItem) => void;
  onSelectSuggested: () => void;
  onStartSingleStory: (item: RankedNewsItem) => void;
  onSourceAdded: () => void;
}

function formatDateFr(raw?: string): string {
  if (!raw) return "Date inconnue";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const NewsroomQueue: FC<Props> = ({
  items,
  suggestedIds,
  selectedIds,
  maxSelection = 5,
  loading,
  error,
  rankingNotice,
  cachedAt,
  sourceStatuses,
  worldNewsQuota,
  worldNewsLoading = false,
  worldNewsNotice = null,
  mediastackQuota,
  mediastackLoading = false,
  mediastackNotice = null,
  freeNewsConfigured = null,
  freeNewsSearchLoading = false,
  freeNewsNotice = null,
  freeNewsEnrichingId = null,
  disabled = false,
  onRefresh,
  onRefreshWorldNews,
  onLoadMediastack,
  onSearchFreeNewsLive,
  onEnrichStoryWithFreeNews,
  onToggleSelect,
  onSelectSuggested,
  onStartSingleStory,
  onSourceAdded,
}) => {
  const { message } = App.useApp();
  const [activeCategory, setActiveCategory] = useState<"all" | NewsCategory>("all");
  const [activeSourceFilter, setActiveSourceFilter] = useState<SourceProviderFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [clusterModalItem, setClusterModalItem] = useState<RankedNewsItem | null>(null);
  const [rssModalOpen, setRssModalOpen] = useState(false);
  const [addingRss, setAddingRss] = useState(false);
  const [customSources, setCustomSources] = useState<CustomRssSource[]>([]);
  const [loadingCustomSources, setLoadingCustomSources] = useState(false);
  const [busyCustomSourceId, setBusyCustomSourceId] = useState<string | null>(null);
  const [rssForm] = Form.useForm<{ name: string; url: string; category: NewsCategory }>();

  const freeNewsQueryPreview = useMemo(
    () => buildFreeNewsInTitleQuery(searchQuery, { maxTokens: 5, stripStopWords: true }),
    [searchQuery]
  );

  const hasWorldNewsProvider = (item: RankedNewsItem): boolean =>
    item.sourceProvider === "worldnews" ||
    (item.clusterArticles || []).some((c) => c.sourceProvider === "worldnews");

  const hasMediastackProvider = (item: RankedNewsItem): boolean =>
    item.sourceProvider === "mediastack" ||
    (item.clusterArticles || []).some((c) => c.sourceProvider === "mediastack");

  const hasFreeNewsProvider = (item: RankedNewsItem): boolean =>
    item.sourceProvider === "freenewsapi" ||
    (item.clusterArticles || []).some(
      (c) => c.sourceProvider === "freenewsapi" || c.sourceId === "freenewsapi"
    );

  const hasRssProvider = (item: RankedNewsItem): boolean =>
    !item.sourceProvider ||
    item.sourceProvider === "rss" ||
    (item.clusterArticles || []).some((c) => !c.sourceProvider || c.sourceProvider === "rss");

  const sourceCounts = useMemo(() => {
    let rss = 0;
    let worldnews = 0;
    let mediastack = 0;
    let freenewsapi = 0;
    for (const item of items) {
      if (hasRssProvider(item)) rss += 1;
      if (hasWorldNewsProvider(item)) worldnews += 1;
      if (hasMediastackProvider(item)) mediastack += 1;
      if (hasFreeNewsProvider(item)) freenewsapi += 1;
    }
    return { all: items.length, rss, worldnews, mediastack, freenewsapi };
  }, [items]);

  const categoryCounts = useMemo(() => {
    const counts: Record<NewsCategory, number> = {
      france: 0,
      europe: 0,
      international: 0,
      economie: 0,
      technologie: 0,
      societe: 0,
    };
    for (const item of items) {
      if (activeSourceFilter === "rss" && !hasRssProvider(item)) continue;
      if (activeSourceFilter === "worldnews" && !hasWorldNewsProvider(item)) continue;
      if (activeSourceFilter === "mediastack" && !hasMediastackProvider(item)) continue;
      if (activeSourceFilter === "freenewsapi" && !hasFreeNewsProvider(item)) continue;
      const cat = normalizeNewsCategory(item.category || item.region);
      counts[cat] += 1;
    }
    return counts;
  }, [items, activeSourceFilter]);

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (activeSourceFilter === "rss" && !hasRssProvider(item)) return false;
      if (activeSourceFilter === "worldnews" && !hasWorldNewsProvider(item)) return false;
      if (activeSourceFilter === "mediastack" && !hasMediastackProvider(item)) return false;
      if (activeSourceFilter === "freenewsapi" && !hasFreeNewsProvider(item)) return false;

      const cat = normalizeNewsCategory(item.category || item.region);
      if (activeCategory !== "all" && cat !== activeCategory) {
        return false;
      }
      if (!query) return true;
      const clusterMatches = (item.clusterArticles || []).some(
        (article) =>
          article.title.toLowerCase().includes(query) ||
          article.source.toLowerCase().includes(query)
      );
      return (
        item.title.toLowerCase().includes(query) ||
        item.source.toLowerCase().includes(query) ||
        item.relatedSources.some((s) => s.toLowerCase().includes(query)) ||
        clusterMatches
      );
    });
  }, [items, activeCategory, activeSourceFilter, searchQuery]);

  const quotaBadge = useMemo(() => {
    if (!worldNewsQuota || !worldNewsQuota.configured) {
      return { color: "default", text: "World News : non configurée" };
    }
    if (worldNewsQuota.exhausted) {
      return { color: "error", text: "World News : 0/50 pts (épuisé)" };
    }
    if (worldNewsQuota.quotaLeft !== null && worldNewsQuota.quotaLeft !== undefined) {
      const left = Math.round(worldNewsQuota.quotaLeft);
      const color = left > 15 ? "green" : left >= 5 ? "orange" : "red";
      return { color, text: `World News : ${left}/50 pts` };
    }
    return { color: "cyan", text: "World News : prête (50 pts/j)" };
  }, [worldNewsQuota]);

  const mediastackBadge = useMemo(() => {
    const delayed = mediastackQuota?.delayedNotice || "données différées • non commercial";
    if (!mediastackQuota || !mediastackQuota.configured) {
      return {
        color: "default",
        text: `Mediastack : non configurée (${delayed})`,
      };
    }
    const used = mediastackQuota.requestsUsed ?? 0;
    const limit = mediastackQuota.monthlyLimit ?? 100;
    if (mediastackQuota.exhausted) {
      return {
        color: "error",
        text: `Mediastack : ${used}/${limit} req/mois (épuisé) — ${delayed}`,
      };
    }
    const color = used >= 85 ? "orange" : "purple";
    return {
      color,
      text: `Mediastack : ${used}/${limit} req/mois — ${delayed}`,
    };
  }, [mediastackQuota]);

  const loadCustomRssSources = useCallback(async () => {
    setLoadingCustomSources(true);
    try {
      const response = await fetch("/api/news/sources", { method: "GET" });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || "Impossible de charger les flux RSS personnalisés.");
      }
      const list = Array.isArray(data.sources) ? (data.sources as CustomRssSource[]) : [];
      setCustomSources(list.filter((src) => Boolean(src.custom)));
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : "Erreur lors du chargement des flux RSS."
      );
    } finally {
      setLoadingCustomSources(false);
    }
  }, [message]);

  useEffect(() => {
    if (rssModalOpen) {
      void loadCustomRssSources();
    }
  }, [rssModalOpen, loadCustomRssSources]);

  const handleAddRssSource = async (values: { name: string; url: string; category: NewsCategory }) => {
    setAddingRss(true);
    try {
      const response = await fetch("/api/news/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: values.name?.trim(),
          url: values.url?.trim(),
          category: values.category,
          region: values.category,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || "Impossible d'ajouter ce flux RSS.");
      }
      message.success(
        `Flux « ${data.source?.name || values.url} » validé et enregistré (${data.itemCount || 0} articles).`
      );
      rssForm.resetFields();
      await loadCustomRssSources();
      onSourceAdded();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "Erreur lors de l'ajout du flux RSS.");
    } finally {
      setAddingRss(false);
    }
  };

  const handleToggleCustomRssSource = async (source: CustomRssSource, enabled: boolean) => {
    setBusyCustomSourceId(source.id);
    try {
      const response = await fetch("/api/news/sources", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: source.id, enabled }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || "Impossible de mettre à jour ce flux RSS.");
      }
      const nextCustom = Array.isArray(data.sources)
        ? (data.sources as CustomRssSource[]).filter((src) => Boolean(src.custom))
        : customSources.map((src) => (src.id === source.id ? { ...src, enabled } : src));
      setCustomSources(nextCustom);
      message.success(`Flux « ${source.name} » ${enabled ? "activé" : "désactivé"}.`);
      onSourceAdded();
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : "Erreur lors de la mise à jour du flux RSS."
      );
    } finally {
      setBusyCustomSourceId(null);
    }
  };

  const handleDeleteCustomRssSource = async (source: { id: string; name: string }) => {
    setBusyCustomSourceId(source.id);
    try {
      const response = await fetch(`/api/news/sources?id=${encodeURIComponent(source.id)}`, {
        method: "DELETE",
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || "Impossible de supprimer ce flux RSS.");
      }
      const nextCustom = Array.isArray(data.sources)
        ? (data.sources as CustomRssSource[]).filter((src) => Boolean(src.custom))
        : customSources.filter((src) => src.id !== source.id);
      setCustomSources(nextCustom);
      message.success(`Flux « ${source.name} » supprimé.`);
      onSourceAdded();
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : "Erreur lors de la suppression du flux RSS."
      );
    } finally {
      setBusyCustomSourceId(null);
    }
  };

  const clusterArticlesForModal: ClusterArticle[] = useMemo(() => {
    if (!clusterModalItem) return [];
    if (clusterModalItem.clusterArticles && clusterModalItem.clusterArticles.length > 0) {
      return clusterModalItem.clusterArticles;
    }
    return [
      {
        id: clusterModalItem.id,
        title: clusterModalItem.title,
        link: clusterModalItem.link,
        source: clusterModalItem.source,
        sourceId: clusterModalItem.sourceId,
        pubDate: clusterModalItem.pubDate,
        eventDate: clusterModalItem.eventDate,
        category: normalizeNewsCategory(clusterModalItem.category || clusterModalItem.region),
      },
    ];
  }, [clusterModalItem]);

  return (
    <section className="w-full" aria-label="Salle de rédaction — Actualités à traiter">
      <Flex justify="space-between" align="center" className="mb-3" wrap="wrap" gap="small">
        <div>
          <Flex align="center" gap="small" wrap="wrap">
            <Typography.Title level={3} className="!mb-0">
              Salle de rédaction — Actualités du jour
            </Typography.Title>
            <Tag color="blue">{items.length} sujets dédupliqués</Tag>
          </Flex>
          <Typography.Text type="secondary" className="text-xs sm:text-sm">
            Sélectionnez jusqu&apos;à {maxSelection} sujets vérifiés pour composer l&apos;édition du jour, ou lancez un sujet seul.
          </Typography.Text>
        </div>

        <Flex gap="small" align="center" wrap="wrap">
          <Tooltip
            title={
              worldNewsQuota?.updatedAt
                ? `Dernière mise à jour du quota : ${formatDateFr(worldNewsQuota.updatedAt)}`
                : "Quota journalier gratuit World News API (50 pts/jour, cache 45 min)"
            }
          >
            <Tag color={quotaBadge.color} icon={<GlobalOutlined />} className="!mr-0">
              {quotaBadge.text}
            </Tag>
          </Tooltip>
          <Tooltip
            title={
              mediastackQuota?.updatedAt
                ? `Dernier appel Mediastack (${mediastackQuota.month}) : ${formatDateFr(mediastackQuota.updatedAt)}`
                : "Quota mensuel gratuit Mediastack (100 req/mois, déclenchement manuel uniquement, cache 4h)"
            }
          >
            <Tag color={mediastackBadge.color} className="!mr-0">
              {mediastackBadge.text}
            </Tag>
          </Tooltip>
          {cachedAt && (
            <Typography.Text type="secondary" className="text-xs">
              Cache : {Math.max(0, Math.floor((Date.now() - new Date(cachedAt).getTime()) / 60000))} min
            </Typography.Text>
          )}
          <Button
            size="small"
            onClick={onSelectSuggested}
            disabled={loading || disabled || suggestedIds.length === 0}
          >
            Pré-sélectionner {Math.min(maxSelection, suggestedIds.length)} sujets
          </Button>
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={() => setRssModalOpen(true)}
            disabled={disabled}
          >
            Ajouter un flux RSS
          </Button>
          {onRefreshWorldNews && (
            <Tooltip
              title={
                !worldNewsQuota?.configured
                  ? "Ajoutez WORLD_NEWS_API_KEY dans .env.local pour activer World News API"
                  : worldNewsQuota?.exhausted
                    ? "Quota quotidien World News API épuisé"
                    : "Interroger World News API (consomme ~1,25 pt sur 50/j, cache 45 min)"
              }
            >
              <Button
                size="small"
                icon={<GlobalOutlined />}
                onClick={onRefreshWorldNews}
                loading={worldNewsLoading}
                disabled={
                  disabled ||
                  loading ||
                  !worldNewsQuota?.configured ||
                  Boolean(worldNewsQuota?.exhausted)
                }
              >
                Actualiser World News
              </Button>
            </Tooltip>
          )}
          {onLoadMediastack && (
            <Tooltip
              title={
                !mediastackQuota?.configured
                  ? "Ajoutez MEDIASTACK_API_KEY dans .env.local pour activer Mediastack"
                  : mediastackQuota?.exhausted
                    ? "Quota mensuel Mediastack épuisé (100/100 req)"
                    : "Charger manuellement Mediastack FR (consomme 1 req/mois sur 100, cache 4h)"
              }
            >
              <Button
                size="small"
                icon={<GlobalOutlined />}
                onClick={onLoadMediastack}
                loading={mediastackLoading}
                disabled={
                  disabled ||
                  loading ||
                  !mediastackQuota?.configured ||
                  Boolean(mediastackQuota?.exhausted)
                }
              >
                Charger Mediastack (1 req)
              </Button>
            </Tooltip>
          )}
          <Button
            icon={<ReloadOutlined />}
            onClick={onRefresh}
            loading={loading}
            disabled={disabled}
          >
            Actualiser
          </Button>
        </Flex>
      </Flex>

      {/* Source provider filter + Six category filters + search */}
      <Card size="small" className="mb-4 border-gray-200 dark:border-gray-800">
        <Flex vertical gap="middle">
          <Flex wrap="wrap" gap="small" align="center" justify="space-between">
            <Flex wrap="wrap" gap="small" align="center">
              <Typography.Text type="secondary" className="text-xs font-medium mr-1">
                Source :
              </Typography.Text>
              <Button
                size="small"
                type={activeSourceFilter === "all" ? "primary" : "default"}
                onClick={() => setActiveSourceFilter("all")}
              >
                Tous ({sourceCounts.all})
              </Button>
              <Button
                size="small"
                type={activeSourceFilter === "rss" ? "primary" : "default"}
                onClick={() => setActiveSourceFilter("rss")}
              >
                Flux RSS ({sourceCounts.rss})
              </Button>
              <Button
                size="small"
                type={activeSourceFilter === "worldnews" ? "primary" : "default"}
                onClick={() => setActiveSourceFilter("worldnews")}
              >
                World News API ({sourceCounts.worldnews})
              </Button>
              <Button
                size="small"
                type={activeSourceFilter === "mediastack" ? "primary" : "default"}
                onClick={() => setActiveSourceFilter("mediastack")}
              >
                Mediastack ({sourceCounts.mediastack})
              </Button>
              <Button
                size="small"
                type={activeSourceFilter === "freenewsapi" ? "primary" : "default"}
                onClick={() => setActiveSourceFilter("freenewsapi")}
              >
                FreeNewsApi ({sourceCounts.freenewsapi})
              </Button>
            </Flex>
          </Flex>

          <Flex wrap="wrap" gap="small" align="center">
            <Button
              size="small"
              type={activeCategory === "all" ? "primary" : "default"}
              onClick={() => setActiveCategory("all")}
            >
              Toutes ({activeSourceFilter === "all" ? items.length : sourceCounts[activeSourceFilter]})
            </Button>
            {NEWS_CATEGORIES.map((category) => {
              const meta = CATEGORY_META[category];
              const isSelected = activeCategory === category;
              return (
                <Button
                  key={category}
                  size="small"
                  type={isSelected ? "primary" : "default"}
                  onClick={() => setActiveCategory(category)}
                >
                  {meta.label} ({categoryCounts[category]})
                </Button>
              );
            })}
          </Flex>

          <Flex vertical gap={6}>
            <Flex justify="space-between" align="center" wrap="wrap" gap="small">
              <Space wrap size="small" className="flex-1 min-w-[260px]">
                <Input
                  allowClear
                  prefix={<SearchOutlined className="text-gray-400" />}
                  placeholder="Rechercher RSS local ou in_title FreeNewsApi..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onPressEnter={() => {
                    if (
                      onSearchFreeNewsLive &&
                      freeNewsConfigured === true &&
                      freeNewsQueryPreview.query
                    ) {
                      onSearchFreeNewsLive(searchQuery);
                    }
                  }}
                  className="max-w-md w-full"
                  aria-label="Rechercher par titre"
                />
                {onSearchFreeNewsLive && (
                  <Tooltip
                    title={
                      freeNewsConfigured !== true
                        ? "Non configuré — ajoutez FREENEWSAPI_KEY dans .env"
                        : !freeNewsQueryPreview.query
                          ? "Saisissez au moins un mot de 2+ caractères"
                          : `Rechercher sur FreeNewsApi (in_title: « ${freeNewsQueryPreview.query} »)`
                    }
                  >
                    <Button
                      size="small"
                      type="default"
                      icon={<GlobalOutlined />}
                      loading={freeNewsSearchLoading}
                      disabled={
                        disabled ||
                        freeNewsConfigured !== true ||
                        !freeNewsQueryPreview.query
                      }
                      onClick={() => onSearchFreeNewsLive(searchQuery)}
                    >
                      Rechercher via FreeNewsApi
                    </Button>
                  </Tooltip>
                )}
              </Space>
              <Typography.Text type="secondary" className="text-xs">
                {filteredItems.length} sujet{filteredItems.length > 1 ? "s" : ""} affiché
                {filteredItems.length > 1 ? "s" : ""} (liste complète sans troncature)
              </Typography.Text>
            </Flex>
            {searchQuery.trim() && freeNewsConfigured === true && (
              <Typography.Text type="secondary" className="text-[11px]">
                Requête <code>in_title</code> :{" "}
                <strong>{freeNewsQueryPreview.query || "aucun mot valide"}</strong>{" "}
                ({freeNewsQueryPreview.tokensUsed.length}/5 mots)
                {freeNewsQueryPreview.droppedShortTokens.length > 0 &&
                  ` · 1 car. ignoré(s) : ${freeNewsQueryPreview.droppedShortTokens.join(", ")}`}
                {freeNewsQueryPreview.truncatedTokens.length > 0 &&
                  ` · tronqué(s) : ${freeNewsQueryPreview.truncatedTokens.join(", ")}`}
                {" · vignettes éditeur externes bloquées"}
              </Typography.Text>
            )}
          </Flex>
        </Flex>
      </Card>

      {rankingNotice && <Alert className="mb-3" type="info" showIcon title={rankingNotice} />}
      {worldNewsNotice && <Alert className="mb-3" type="warning" showIcon title={worldNewsNotice} />}
      {mediastackNotice && <Alert className="mb-3" type="warning" showIcon title={mediastackNotice} />}
      {freeNewsNotice && <Alert className="mb-3" type="info" showIcon title={freeNewsNotice} />}
      {error && (
        <Alert
          className="mb-3"
          type="warning"
          showIcon
          title="Salle de rédaction partiellement indisponible"
          description={error}
        />
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <Card key={index} loading size="small" />
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <Alert
          type="info"
          showIcon
          title="Aucun article ne correspond aux filtres actuels."
          description="Modifiez la catégorie ou le mot-clé de recherche, ou actualisez les flux RSS."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredItems.map((item) => {
            const selectedIdx = selectedIds.indexOf(item.id);
            const isSelected = selectedIdx >= 0;
            const selectionFull = !isSelected && selectedIds.length >= maxSelection;
            const cat = normalizeNewsCategory(item.category || item.region);
            const catMeta = CATEGORY_META[cat];
            const clusterCount = item.clusterArticles?.length || item.sourceCount || 1;
            const independentCount = item.independentSourceCount ?? item.sourceCount ?? 1;
            const isPaywalled = Boolean(item.isPaywalled || item.accessStatus === "paywalled");
            const hasOfficial = Boolean(item.hasOfficialSource || item.accessStatus === "official");
            const isSuggested = suggestedIds.includes(item.id);
            const corroborationTip = buildCorroborationSummaryFr(item);

            return (
              <Card
                key={item.id}
                size="small"
                className={`h-full transition-all ${
                  isSelected
                    ? "border-blue-500 ring-1 ring-blue-500 bg-blue-50/40 dark:bg-blue-950/20"
                    : "border-gray-200 dark:border-gray-800 hover:border-gray-300"
                }`}
              >
                <Flex vertical gap="small" className="h-full justify-between">
                  <div>
                    <Flex justify="space-between" align="center" gap="small" wrap="wrap" className="mb-1.5">
                      <Space size={4} wrap>
                        <Tag color={catMeta.color} className="!mr-0">
                          {catMeta.label}
                        </Tag>
                        {hasFreeNewsProvider(item) && (
                          <Tooltip title="Enrichi ou issu de FreeNewsApi (miniature éditeur externe exclue)">
                            <Tag color="geekblue" className="!mr-0">
                              FreeNewsApi
                            </Tag>
                          </Tooltip>
                        )}
                        {hasOfficial && (
                          <Tag color="gold" className="!mr-0">
                            Source officielle
                          </Tag>
                        )}
                        {isPaywalled && (
                          <Tag color="volcano" className="!mr-0">
                            Paywalled · abonnés
                          </Tag>
                        )}
                        {hasWorldNewsProvider(item) && (
                          <Tag color="cyan" className="!mr-0">
                            World News API
                          </Tag>
                        )}
                        {hasMediastackProvider(item) && (
                          <Tag color="purple" className="!mr-0">
                            Mediastack
                          </Tag>
                        )}
                        {(item.text || "").trim().length >= 250 && (
                          <Tag color="green" className="!mr-0">
                            Texte complet
                          </Tag>
                        )}
                        <Tag color={item.isAiRanked ? "geekblue" : "default"} className="!mr-0">
                          {item.score}/10 · {item.isAiRanked ? "IA" : "Auto"}
                        </Tag>
                        {isSuggested && (
                          <Tag color="processing" className="!mr-0">
                            Recommandé
                          </Tag>
                        )}
                        {isSelected && (
                          <Tag color="blue" icon={<CheckCircleFilled />} className="!mr-0 font-semibold">
                            Sélection #{selectedIdx + 1}
                          </Tag>
                        )}
                      </Space>

                      <Typography.Text type="secondary" className="text-[11px] flex items-center gap-1">
                        <CalendarOutlined />
                        {formatDateFr(item.pubDate)}
                      </Typography.Text>
                    </Flex>

                    <Typography.Text strong className="block text-sm leading-snug mb-1.5">
                      {item.title}
                    </Typography.Text>

                    <Flex wrap="wrap" gap="small" align="center" className="mb-1.5 text-xs">
                      <Typography.Text type="secondary" className="text-xs">
                        {item.source}
                      </Typography.Text>
                      {item.eventDate && (
                        <Tag color="orange" className="text-[11px] !mr-0">
                          Événement : {item.eventDate}
                        </Tag>
                      )}
                    </Flex>

                    <Typography.Text type="secondary" className="text-xs italic block">
                      {item.reason}
                    </Typography.Text>
                  </div>

                  <div className="pt-2 mt-2 border-t border-gray-100 dark:border-gray-800 space-y-2">
                    <Flex justify="space-between" align="center" wrap="wrap" gap="small">
                      <Space size="small" wrap>
                        {item.link && (
                          <a
                            href={item.link}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs text-blue-600 hover:underline inline-flex items-center gap-1"
                          >
                            <LinkOutlined /> Source d&apos;origine
                          </a>
                        )}
                        <Tooltip title={corroborationTip}>
                          <Button
                            type="link"
                            size="small"
                            className="!p-0 !h-auto text-xs"
                            icon={<UnorderedListOutlined />}
                            onClick={() => setClusterModalItem(item)}
                          >
                            {independentCount} média{independentCount > 1 ? "s" : ""} indépendant{independentCount > 1 ? "s" : ""} ({clusterCount} article
                            {clusterCount > 1 ? "s" : ""})
                          </Button>
                        </Tooltip>
                      </Space>
                    </Flex>

                    <Flex justify="space-between" align="center" gap="small" wrap="wrap">
                      <Tooltip
                        title={
                          selectionFull
                            ? `Maximum ${maxSelection} sujets atteint dans l'édition du jour`
                            : isSelected
                            ? "Retirer de l'édition du jour"
                            : "Ajouter à l'édition du jour"
                        }
                      >
                        <Checkbox
                          checked={isSelected}
                          disabled={disabled || selectionFull}
                          onChange={() => onToggleSelect(item)}
                        >
                          <span className="text-xs font-medium">
                            {isSelected ? `Retenir (#${selectedIdx + 1})` : "Sélectionner pour l'édition"}
                          </span>
                        </Checkbox>
                      </Tooltip>

                      <Space size={6} wrap>
                        {onEnrichStoryWithFreeNews && (
                          <Tooltip
                            title={
                              freeNewsConfigured === true
                                ? "Corroborer ce sujet via FreeNewsApi (in_title ≤ 5 mots, max 3 sources, sans vignettes éditeur)"
                                : "Non configuré — ajoutez FREENEWSAPI_KEY dans .env"
                            }
                          >
                            <Button
                              size="small"
                              type="default"
                              icon={<GlobalOutlined />}
                              loading={freeNewsEnrichingId === item.id}
                              disabled={
                                disabled ||
                                freeNewsConfigured !== true ||
                                (freeNewsEnrichingId !== null && freeNewsEnrichingId !== item.id)
                              }
                              onClick={() => onEnrichStoryWithFreeNews(item)}
                            >
                              Enrichir avec FreeNewsApi
                            </Button>
                          </Tooltip>
                        )}
                        <Button
                          size="small"
                          type="default"
                          icon={<ThunderboltOutlined />}
                          disabled={disabled || !item.link}
                          onClick={() => onStartSingleStory(item)}
                        >
                          Sujet seul
                        </Button>
                      </Space>
                    </Flex>
                  </div>
                </Flex>
              </Card>
            );
          })}
        </div>
      )}

      {sourceStatuses.length > 0 && (
        <Collapse
          size="small"
          className="mt-4"
          items={[
            {
              key: "sources-health",
              label: (
                <span className="text-xs font-medium">
                  État des flux RSS ({sourceStatuses.filter((s) => s.ok).length}/{sourceStatuses.length} actifs)
                </span>
              ),
              children: (
                <Flex wrap="wrap" gap="small">
                  {sourceStatuses.map((source) => {
                    const isCustom = Boolean(source.custom || source.id.startsWith("custom-"));
                    return (
                      <Tag
                        key={source.id}
                        color={source.ok ? "success" : "error"}
                        icon={!source.ok ? <CloseCircleOutlined /> : undefined}
                        className="inline-flex items-center gap-1"
                      >
                        <span>
                          {source.name}
                          {source.category
                            ? ` [${CATEGORY_META[normalizeNewsCategory(source.category)]?.label}]`
                            : ""}
                          : {source.ok ? `${source.count} articles` : source.error || "indisponible"}
                        </span>
                        {isCustom && (
                          <Popconfirm
                            title="Supprimer ce flux RSS personnalisé ?"
                            okText="Supprimer"
                            cancelText="Annuler"
                            onConfirm={() => void handleDeleteCustomRssSource(source)}
                          >
                            <button
                              type="button"
                              aria-label={`Supprimer le flux ${source.name}`}
                              className="ml-1 text-red-600 hover:text-red-800 cursor-pointer border-0 bg-transparent p-0"
                              disabled={busyCustomSourceId === source.id}
                            >
                              <DeleteOutlined />
                            </button>
                          </Popconfirm>
                        )}
                      </Tag>
                    );
                  })}
                </Flex>
              ),
            },
          ]}
        />
      )}

      {/* Modal: Inspect all articles inside duplicate cluster */}
      <Modal
        open={Boolean(clusterModalItem)}
        onCancel={() => setClusterModalItem(null)}
        footer={[
          <Button key="close" type="primary" onClick={() => setClusterModalItem(null)}>
            Fermer
          </Button>,
        ]}
        width={680}
        title={
          <Space>
            <UnorderedListOutlined className="text-blue-600" />
            <span>
              Sources du groupe ({clusterArticlesForModal.length} article
              {clusterArticlesForModal.length > 1 ? "s" : ""})
            </span>
          </Space>
        }
      >
        {clusterModalItem && (
          <div className="space-y-3 max-h-[60vh] overflow-y-auto">
            <Alert
              type="info"
              showIcon
              title={clusterModalItem.title}
              description={buildCorroborationSummaryFr(clusterModalItem)}
            />
            {clusterArticlesForModal.map((article, idx) => (
              <Card key={`${article.link}-${idx}`} size="small" className="border-gray-200 dark:border-gray-700">
                <Flex vertical gap={4}>
                  <Flex justify="space-between" align="center" wrap="wrap" gap="small">
                    <Space size="small" wrap>
                      <Tag color="blue">{article.source}</Tag>
                      {article.sourceTier === "official" && <Tag color="gold">Officiel</Tag>}
                      {article.sourceTier === "aggregator" && <Tag color="default">Agrégateur</Tag>}
                      {(article.isPaywalled || article.accessStatus === "paywalled") && (
                        <Tag color="volcano">Paywalled</Tag>
                      )}
                      {article.isSyndicated && <Tag color="orange">Reprise agence</Tag>}
                      {article.category && (
                        <Tag color={CATEGORY_META[normalizeNewsCategory(article.category)].color}>
                          {CATEGORY_META[normalizeNewsCategory(article.category)].label}
                        </Tag>
                      )}
                    </Space>
                    <Typography.Text type="secondary" className="text-xs">
                      Publié le {formatDateFr(article.pubDate)}
                    </Typography.Text>
                  </Flex>
                  <Typography.Text strong className="text-sm">
                    {article.title}
                  </Typography.Text>
                  {article.eventDate && (
                    <Typography.Text type="secondary" className="text-xs">
                      Date d&apos;événement détectée : {article.eventDate}
                    </Typography.Text>
                  )}
                  {article.link ? (
                    <a
                      href={article.link}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-blue-600 hover:underline break-all inline-flex items-center gap-1"
                    >
                      <LinkOutlined /> {article.link}
                    </a>
                  ) : (
                    <Typography.Text type="secondary" className="text-xs">
                      URL non fournie par le flux
                    </Typography.Text>
                  )}
                </Flex>
              </Card>
            ))}
          </div>
        )}
      </Modal>

      {/* Modal: Add & manage persistent custom RSS sources */}
      <Modal
        open={rssModalOpen}
        onCancel={() => setRssModalOpen(false)}
        footer={null}
        destroyOnHidden
        title="Gérer les flux RSS personnalisés"
      >
        <Form
          form={rssForm}
          layout="vertical"
          initialValues={{ category: "france" }}
          onFinish={handleAddRssSource}
        >
          <Form.Item
            name="name"
            label="Nom du média / flux"
            rules={[{ required: true, message: "Veuillez saisir un nom de média." }]}
          >
            <Input placeholder="Ex: Franceinfo Culture ou La Tribune" />
          </Form.Item>
          <Form.Item
            name="url"
            label="Adresse URL du flux RSS (HTTPS)"
            rules={[
              { required: true, message: "Veuillez saisir l'URL du flux RSS." },
              { type: "url", message: "Format d'URL invalide." },
            ]}
          >
            <Input placeholder="https://www.exemple.fr/rss.xml" />
          </Form.Item>
          <Form.Item
            name="category"
            label="Catégorie éditoriale"
            rules={[{ required: true }]}
          >
            <Select
              options={NEWS_CATEGORIES.map((cat) => ({
                value: cat,
                label: CATEGORY_META[cat].label,
              }))}
            />
          </Form.Item>
          <div className="flex justify-end gap-2 mt-4">
            <Button onClick={() => setRssModalOpen(false)}>Fermer</Button>
            <Button type="primary" htmlType="submit" loading={addingRss}>
              Valider et enregistrer le flux
            </Button>
          </div>
        </Form>

        <Divider className="!my-4" />

        <div className="space-y-2">
          <Typography.Text strong className="text-xs block">
            Flux personnalisés enregistrés ({customSources.length})
          </Typography.Text>
          {loadingCustomSources ? (
            <Typography.Text type="secondary" className="text-xs">
              Chargement...
            </Typography.Text>
          ) : customSources.length === 0 ? (
            <Typography.Text type="secondary" className="text-xs">
              Aucun flux RSS personnalisé enregistré.
            </Typography.Text>
          ) : (
            <div className="space-y-2 max-h-56 overflow-y-auto">
              {customSources.map((src) => {
                const cat = normalizeNewsCategory(src.category || src.region);
                return (
                  <Card
                    key={src.id}
                    size="small"
                    className="border-gray-200 dark:border-gray-700"
                  >
                    <Flex justify="space-between" align="center" gap="small">
                      <div className="min-w-0 flex-1">
                        <Flex align="center" gap={6} wrap="wrap">
                          <Typography.Text strong className="text-xs truncate">
                            {src.name}
                          </Typography.Text>
                          <Tag color={CATEGORY_META[cat].color} className="text-[10px] !mr-0">
                            {CATEGORY_META[cat].label}
                          </Tag>
                        </Flex>
                        <Typography.Text
                          type="secondary"
                          className="text-[11px] block truncate"
                        >
                          {src.url}
                        </Typography.Text>
                      </div>
                      <Space size="small">
                        <Switch
                          size="small"
                          checked={src.enabled !== false}
                          loading={busyCustomSourceId === src.id}
                          onChange={(checked) => void handleToggleCustomRssSource(src, checked)}
                          aria-label={`Activer ou désactiver ${src.name}`}
                        />
                        <Popconfirm
                          title="Supprimer ce flux RSS personnalisé ?"
                          okText="Supprimer"
                          cancelText="Annuler"
                          onConfirm={() => void handleDeleteCustomRssSource(src)}
                        >
                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<DeleteOutlined />}
                            loading={busyCustomSourceId === src.id}
                            aria-label={`Supprimer ${src.name}`}
                          />
                        </Popconfirm>
                      </Space>
                    </Flex>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      </Modal>
    </section>
  );
};

export default NewsroomQueue;
