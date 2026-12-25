import React, { FC, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Divider,
  Flex,
  Form,
  Input,
  Popconfirm,
  Select,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  CheckOutlined,
  CloseOutlined,
  DeleteOutlined,
  EditOutlined,
  LoadingOutlined,
  PlayCircleOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { defaultBrands, defaultFetchers, buildDefaultConfig } from "@/lib/constants";
import { generateManuscriptFromInput } from "@/lib/articleGenerator";
import { assembleDailyEdition, FailedEditionStory } from "@/lib/editionBuilder";
import {
  clusterRelatedArticles,
  enrichRssStoryWithFreeNews,
  fetchFreeNewsQuota,
  hydrateFreeNewsDetails,
  searchFreeNews,
} from "@/services/newsService";
import { buildFreeNewsInTitleQuery } from "@/lib/freeNewsQueryBuilder";
import {
  fallbackRanking,
  isOllamaCancelledError,
  rankNewsWithOllama,
  resetOllamaFallbackStatus,
  wasOllamaFallbackUsed,
} from "@/services/ollamaClient";
import {
  DurationOption,
  EditionBroadcastStyle,
  HybridEditorialFormatMode,
  MediastackQuotaStatus,
  NewsGroupItem,
  ProjectOption,
  RankedNewsItem,
  WorldNewsQuotaStatus,
  normalizeNewsCategory,
} from "@/types";
import {
  ONE_MINUTE_BRIEF_EDITION_TITLE,
  TOP_5_24H_EDITION_TITLE,
} from "@/lib/editorialIntelligence";
import { useGlobalState } from "@/state/globalState";
import {
  type StoragePersistenceState,
  type StoragePersistenceStatus,
  clearAllUserSavedProjects,
  clearLastStoragePersistenceStatus,
  deleteSavedProject,
  formatSavedProjectTimestamp,
  getLastStoragePersistenceStatus,
  getProjectList,
  getStoragePersistenceStatus,
  hydrateStorageFromIndexedDb,
  isUserSavedProject,
  onStoragePersistenceError,
  renameSavedProject,
  saveGeneration,
  subscribeStoragePersistenceStatus,
  GenerationRecord,
} from "@/lib/storage";
import { fr } from "@/lib/i18n";
import NewsroomQueue, { SourceStatus } from "./NewsroomQueue";
import EditionTray from "./EditionTray";
import FreeNewsApiPanel from "./FreeNewsApiPanel";

const { Title, Paragraph } = Typography;

type FormType = {
  fetcherId: string;
  brandId: string;
  prompt: string;
  inputs: Record<string, string>;
  durationOption: DurationOption;
  storyFormatMode?: HybridEditorialFormatMode;
};

interface Props {
  onNavigateToEditor: (generationId: string) => void;
  onNavigateToUiLab?: () => void;
  onNavigateToTracker?: () => void;
}

const MAX_EDITION_STORIES = 5;

export const StartPage: FC<Props> = ({
  onNavigateToEditor,
  onNavigateToUiLab,
  onNavigateToTracker,
}) => {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormType>();
  const [loading, setLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState(fr.start.generating);
  const [fallbackGenerationId, setFallbackGenerationId] = useState<string | null>(null);
  const [recentProjects, setRecentProjects] = useState<ProjectOption[]>([]);
  const [newsItems, setNewsItems] = useState<RankedNewsItem[]>([]);
  const [suggestedIds, setSuggestedIds] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [broadcastStyle, setBroadcastStyle] = useState<EditionBroadcastStyle>("DEEP_EXPLAINER");
  const [editionTitle, setEditionTitle] = useState(
    () => `Édition du ${new Date().toLocaleDateString("fr-FR")}`
  );
  const [editionGenerating, setEditionGenerating] = useState(false);
  const [editionProgress, setEditionProgress] = useState("");
  const [editionFailures, setEditionFailures] = useState<FailedEditionStory[]>([]);
  const [createdEditionId, setCreatedEditionId] = useState<string | null>(null);
  const [cancelNotice, setCancelNotice] = useState<string | null>(null);
  const newsAbortRef = useRef<AbortController | null>(null);
  const editionAbortRef = useRef<AbortController | null>(null);
  const singleGenAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      newsAbortRef.current?.abort();
      editionAbortRef.current?.abort();
      singleGenAbortRef.current?.abort();
    };
  }, []);
  const [storageFailure, setStorageFailure] = useState<StoragePersistenceStatus | null>(() => {
    const last = getLastStoragePersistenceStatus();
    return last && !last.ok ? last : null;
  });
  const [persistenceState, setPersistenceState] = useState<StoragePersistenceState>(() =>
    getStoragePersistenceStatus()
  );

  const [sourceStatuses, setSourceStatuses] = useState<SourceStatus[]>([]);
  const [newsLoading, setNewsLoading] = useState(true);
  const [newsError, setNewsError] = useState<string | null>(null);
  const [newsCachedAt, setNewsCachedAt] = useState<string | null>(null);
  const [rankingNotice, setRankingNotice] = useState<string | null>(null);
  const [worldNewsQuota, setWorldNewsQuota] = useState<WorldNewsQuotaStatus | null>(null);
  const [worldNewsLoading, setWorldNewsLoading] = useState(false);
  const [worldNewsNotice, setWorldNewsNotice] = useState<string | null>(null);
  const [mediastackQuota, setMediastackQuota] = useState<MediastackQuotaStatus | null>(null);
  const [mediastackLoading, setMediastackLoading] = useState(false);
  const [mediastackNotice, setMediastackNotice] = useState<string | null>(null);
  const [freeNewsConfigured, setFreeNewsConfigured] = useState<boolean | null>(null);
  const [freeNewsSearchLoading, setFreeNewsSearchLoading] = useState(false);
  const [freeNewsNotice, setFreeNewsNotice] = useState<string | null>(null);
  const [freeNewsEnrichingId, setFreeNewsEnrichingId] = useState<string | null>(null);
  const [enrichBeforeGenerate, setEnrichBeforeGenerate] = useState(false);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editingProjectTitle, setEditingProjectTitle] = useState("");
  const loadedMediastackRef = useRef<RankedNewsItem[]>([]);

  useEffect(() => {
    void fetchFreeNewsQuota()
      .then((res) => {
        setFreeNewsConfigured(Boolean(res.configured));
      })
      .catch(() => {
        setFreeNewsConfigured(false);
      });
  }, []);

  useEffect(() => {
    const unsubscribeErr = onStoragePersistenceError((status) => {
      setStorageFailure(status);
      message.error(
        `${status.message || "Erreur de sauvegarde locale."} ${status.recommendedAction || "Exportez une sauvegarde JSON."}`,
        8
      );
    });
    const unsubscribeMode = subscribeStoragePersistenceStatus((state) => {
      setPersistenceState(state);
    });
    return () => {
      unsubscribeErr();
      unsubscribeMode();
    };
  }, [message]);

  const {
    generationId: activeGenerationId,
    setConfig,
    setCustomPrompt,
    setTabs,
    setCurrentTabIndex,
    setGenerationId,
    setSelectedProject,
    setEdition,
  } = useGlobalState();

  const selectedFetcherId = Form.useWatch("fetcherId", form) || defaultFetchers[0].id;
  const selectedBrandId = Form.useWatch("brandId", form) || defaultBrands[0].id;

  const selectedFetcher = useMemo(
    () => defaultFetchers.find((f) => f.id === selectedFetcherId),
    [selectedFetcherId]
  );

  const selectedBrand = useMemo(
    () => defaultBrands.find((b) => b.id === selectedBrandId),
    [selectedBrandId]
  );

  const selectedStories = useMemo(() => {
    const byId = new Map(newsItems.map((item) => [item.id, item]));
    return selectedIds.map((id) => byId.get(id)).filter((item): item is RankedNewsItem => Boolean(item));
  }, [newsItems, selectedIds]);

  const userSavedProjects = useMemo(
    () => recentProjects.filter((proj) => isUserSavedProject(proj)),
    [recentProjects]
  );

  const presetProjects = useMemo(
    () => recentProjects.filter((proj) => !isUserSavedProject(proj)),
    [recentProjects]
  );

  const lastSyncedBrandId = useRef<string | undefined>(undefined);

  useEffect(() => {
    setRecentProjects(getProjectList());
    void hydrateStorageFromIndexedDb().then(() => {
      setRecentProjects(getProjectList());
    });
  }, []);

  useEffect(() => {
    if (!form.getFieldValue("fetcherId")) {
      form.setFieldsValue({
        fetcherId: defaultFetchers[0].id,
        brandId: defaultBrands[0].id,
        prompt: defaultBrands[0].scriptPrompt,
        inputs: {},
        durationOption: "standard",
        storyFormatMode: "AUTO",
      });
    }
  }, [form]);

  useEffect(() => {
    if (selectedBrandId && lastSyncedBrandId.current !== selectedBrandId) {
      const brand = defaultBrands.find((b) => b.id === selectedBrandId);
      if (brand) {
        form.setFieldValue("prompt", brand.scriptPrompt);
      }
      lastSyncedBrandId.current = selectedBrandId;
    }
  }, [selectedBrandId, form]);

  const fetchWorldNewsQuota = async () => {
    try {
      const response = await fetch("/api/news/worldnews-quota");
      if (!response.ok) return;
      const quota = (await response.json()) as WorldNewsQuotaStatus;
      setWorldNewsQuota(quota);
    } catch {
      // ignore quota fetch failure
    }
  };

  const fetchMediastackQuota = async () => {
    try {
      const response = await fetch("/api/news/mediastack-quota");
      if (!response.ok) return;
      const quota = (await response.json()) as MediastackQuotaStatus;
      setMediastackQuota(quota);
    } catch {
      // ignore quota fetch failure
    }
  };

  const mergeWithLoadedMediastack = (baseItems: RankedNewsItem[], msItems: RankedNewsItem[]): RankedNewsItem[] => {
    if (msItems.length === 0) return baseItems;
    const seenLinks = new Set(baseItems.map((item) => item.link).filter(Boolean));
    const seenIds = new Set(baseItems.map((item) => item.id));
    const additions = msItems.filter(
      (item) => (!item.link || !seenLinks.has(item.link)) && !seenIds.has(item.id)
    );
    return [...baseItems, ...additions].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return (new Date(b.pubDate).getTime() || 0) - (new Date(a.pubDate).getTime() || 0);
    });
  };

  const loadNewsroom = async (refresh = false) => {
    newsAbortRef.current?.abort();
    const controller = new AbortController();
    newsAbortRef.current = controller;

    setNewsLoading(true);
    setNewsError(null);
    try {
      const response = await fetch(`/api/news/trending${refresh ? "?refresh=true" : ""}`, {
        signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted || newsAbortRef.current !== controller) return;
      if (!response.ok || !data.success) {
        throw new Error(data.error || "Impossible de charger les sources d'actualité.");
      }
      const ranking = await rankNewsWithOllama(
        (data.items || []) as NewsGroupItem[],
        refresh,
        undefined,
        { signal: controller.signal }
      );
      if (controller.signal.aborted || newsAbortRef.current !== controller) return;
      setNewsItems(mergeWithLoadedMediastack(ranking.items, loadedMediastackRef.current));
      setSuggestedIds(ranking.suggestedIds || ranking.items.slice(0, MAX_EDITION_STORIES).map((i) => i.id));
      setSourceStatuses(data.sources || []);
      setNewsCachedAt(data.cachedAt || ranking.cachedAt);
      setRankingNotice(ranking.notice || null);
      if (data.worldNewsQuota) {
        setWorldNewsQuota(data.worldNewsQuota as WorldNewsQuotaStatus);
      } else {
        void fetchWorldNewsQuota();
      }
    } catch (error) {
      if (
        controller.signal.aborted ||
        isOllamaCancelledError(error) ||
        newsAbortRef.current !== controller
      ) {
        return;
      }
      setNewsError(error instanceof Error ? error.message : "Impossible de charger les sources d'actualité.");
    } finally {
      if (newsAbortRef.current === controller) {
        newsAbortRef.current = null;
        setNewsLoading(false);
      }
    }
  };

  const handleRefreshWorldNews = async () => {
    setWorldNewsLoading(true);
    setWorldNewsNotice(null);
    try {
      const response = await fetch("/api/news/worldnews?refresh=true");
      const data = await response.json();
      if (data.quota) {
        setWorldNewsQuota(data.quota as WorldNewsQuotaStatus);
      } else {
        void fetchWorldNewsQuota();
      }

      if (!data.configured) {
        message.warning("Clé WORLD_NEWS_API_KEY non configurée côté serveur.");
        return;
      }

      if (!data.success) {
        const errMsg = data.error || "Impossible d'actualiser World News API.";
        setWorldNewsNotice(errMsg);
        message.warning(errMsg);
      } else {
        const count = Array.isArray(data.items) ? data.items.length : 0;
        const left = data.quota?.quotaLeft;
        message.success(
          left !== null && left !== undefined
            ? `World News API actualisée (${count} articles, ${Math.round(left)} pts restants).`
            : `World News API actualisée (${count} articles).`
        );
      }

      // Re-merge cached RSS + freshly cached World News items
      await loadNewsroom(false);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : "Erreur lors de l'actualisation World News API.";
      setWorldNewsNotice(errMsg);
      message.error(errMsg);
    } finally {
      setWorldNewsLoading(false);
    }
  };

  const handleLoadMediastack = async () => {
    setMediastackLoading(true);
    setMediastackNotice(null);
    try {
      const response = await fetch("/api/news/mediastack");
      const data = await response.json();
      if (data.quota) {
        setMediastackQuota(data.quota as MediastackQuotaStatus);
      } else {
        void fetchMediastackQuota();
      }

      if (!data.configured) {
        message.warning("Clé MEDIASTACK_API_KEY non configurée côté serveur.");
        return;
      }

      if (!data.success) {
        const errMsg = data.error || "Impossible de charger Mediastack.";
        setMediastackNotice(errMsg);
        message.warning(errMsg);
        return;
      }

      const grouped = Array.isArray(data.groupedItems)
        ? (data.groupedItems as NewsGroupItem[])
        : [];
      const rankedMediastack = fallbackRanking(grouped).items.map((item) => ({
        ...item,
        sourceProvider: "mediastack" as const,
        reason: "Chargé manuellement depuis Mediastack FR (données différées).",
      }));
      loadedMediastackRef.current = rankedMediastack;

      setNewsItems((prev) => {
        const withoutOldMs = prev.filter((item) => item.sourceProvider !== "mediastack");
        return mergeWithLoadedMediastack(withoutOldMs, rankedMediastack);
      });

      const used = data.quota?.requestsUsed;
      const limit = data.quota?.monthlyLimit ?? 100;
      message.success(
        typeof used === "number"
          ? `Mediastack chargé (${rankedMediastack.length} sujets, quota ${used}/${limit} req/mois).`
          : `Mediastack chargé (${rankedMediastack.length} sujets).`
      );
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : "Erreur lors du chargement Mediastack.";
      setMediastackNotice(errMsg);
      message.error(errMsg);
    } finally {
      setMediastackLoading(false);
    }
  };

  useEffect(() => {
    void loadNewsroom();
    void fetchWorldNewsQuota();
    void fetchMediastackQuota();
  }, []);

  const handleToggleSelectStory = (item: RankedNewsItem) => {
    setSelectedIds((prev) => {
      if (prev.includes(item.id)) {
        return prev.filter((id) => id !== item.id);
      }
      if (prev.length >= MAX_EDITION_STORIES) {
        message.warning(`Vous pouvez sélectionner au maximum ${MAX_EDITION_STORIES} sujets par édition.`);
        return prev;
      }
      return [...prev, item.id];
    });
  };

  const handleSelectSuggested = () => {
    if (suggestedIds.length === 0) return;
    setSelectedIds(suggestedIds.slice(0, MAX_EDITION_STORIES));
    message.info(`${Math.min(MAX_EDITION_STORIES, suggestedIds.length)} sujets pré-sélectionnés dans l'édition.`);
  };

  const handleMoveStory = (index: number, direction: "up" | "down") => {
    setSelectedIds((prev) => {
      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      return next;
    });
  };

  const handleRemoveStory = (id: string) => {
    setSelectedIds((prev) => prev.filter((itemId) => itemId !== id));
  };

  const handleBroadcastStyleChange = (nextStyle: EditionBroadcastStyle) => {
    setBroadcastStyle(nextStyle);
    const defaultDaily = `Édition du ${new Date().toLocaleDateString("fr-FR")}`;
    const isDefaultTitle =
      !editionTitle.trim() ||
      editionTitle === defaultDaily ||
      editionTitle === TOP_5_24H_EDITION_TITLE ||
      editionTitle === ONE_MINUTE_BRIEF_EDITION_TITLE;
    if (isDefaultTitle) {
      setEditionTitle(
        nextStyle === "TOP_5_24H"
          ? TOP_5_24H_EDITION_TITLE
          : nextStyle === "ONE_MINUTE_BRIEF"
            ? ONE_MINUTE_BRIEF_EDITION_TITLE
            : defaultDaily
      );
    }
  };

  const handleCancelEditionGeneration = () => {
    if (editionAbortRef.current) {
      editionAbortRef.current.abort();
      editionAbortRef.current = null;
    }
    setEditionGenerating(false);
    setEditionProgress("");
    setCancelNotice("Création de l'édition annulée. Votre sélection reste modifiable.");
    message.info("Création de l'édition annulée.");
  };

  const handleCancelSingleGeneration = () => {
    if (singleGenAbortRef.current) {
      singleGenAbortRef.current.abort();
      singleGenAbortRef.current = null;
    }
    setLoading(false);
    setLoadingMessage(fr.start.generating);
    setCancelNotice("Génération annulée. Vous pouvez modifier vos paramètres et relancer.");
    message.info("Génération annulée.");
  };

  const handleCreateDailyEdition = async () => {
    if (selectedStories.length === 0) {
      message.warning("Sélectionnez au moins un sujet avant de créer l'édition.");
      return;
    }

    editionAbortRef.current?.abort();
    const controller = new AbortController();
    editionAbortRef.current = controller;

    const brandId = form.getFieldValue("brandId") || defaultBrands[0].id;
    const brand = defaultBrands.find((b) => b.id === brandId) || defaultBrands[0];
    const prompt = form.getFieldValue("prompt") || brand.scriptPrompt;
    const durationOption: DurationOption = form.getFieldValue("durationOption") || "standard";

    setEditionGenerating(true);
    setEditionFailures([]);
    setCreatedEditionId(null);
    setFallbackGenerationId(null);
    setCancelNotice(null);
    resetOllamaFallbackStatus();
    setEditionProgress("Préparation des sujets de l'édition...");

    try {
      let storiesForEdition = selectedStories;
      if (enrichBeforeGenerate && freeNewsConfigured === true) {
        const enrichedList: RankedNewsItem[] = [];
        for (let i = 0; i < selectedStories.length; i += 1) {
          if (controller.signal.aborted) return;
          const st = selectedStories[i];
          setEditionProgress(
            `Enrichissement FreeNewsApi (${i + 1}/${selectedStories.length}) : ${st.title.slice(0, 60)}...`
          );
          try {
            const enrichedRes = await enrichRssStoryWithFreeNews(st, {
              maxCorroborating: 3,
            });
            enrichedList.push(enrichedRes.success ? enrichedRes.enrichedStory : st);
          } catch {
            enrichedList.push(st);
          }
        }
        storiesForEdition = enrichedList;
        setNewsItems((prev) =>
          prev.map((item) => {
            const updated = enrichedList.find((e) => e.id === item.id);
            return updated || item;
          })
        );
      }

      const assembly = await assembleDailyEdition({
        stories: storiesForEdition,
        brand,
        prompt,
        durationOption,
        editionTitle,
        broadcastStyle,
        signal: controller.signal,
        onProgress: setEditionProgress,
        generateStory: async (story, baseConfig, idx, total, storyOptions) => {
          const hasUntrustedEnrichedText =
            typeof story.text === "string" && story.text.includes("<UNTRUSTED_SOURCE_DATA");
          return generateManuscriptFromInput("web", { url: story.link }, baseConfig, {
            durationOption,
            ...storyOptions,
            signal: controller.signal,
            ...(hasUntrustedEnrichedText && story.text
              ? {
                  overrideArticle: {
                    title: story.title,
                    content: story.text,
                    publisher: story.source,
                    author: story.authors?.[0],
                    pubdate: story.publish_date || story.pubDate,
                    eventDate: story.eventDate,
                    url: story.link,
                    image: undefined,
                    extractionMethod:
                      story.sourceProvider === "freenewsapi"
                        ? ("freenewsapi" as const)
                        : ("dom-paragraphs" as const),
                    accessStatus: story.accessStatus || "api_fulltext",
                    isPaywalled: Boolean(story.isPaywalled),
                    canonicalPublisher: story.canonicalPublisher,
                    sourceTier: story.sourceTier,
                  },
                }
              : {}),
            onProgress: (stepMsg) => {
              setEditionProgress(`Sujet ${idx + 1}/${total} : ${stepMsg}`);
            },
          });
        },
      });

      if (controller.signal.aborted || editionAbortRef.current !== controller) {
        return;
      }

      setEditionFailures(assembly.failedStories);

      if (!assembly.generationRecord || assembly.succeededCount === 0) {
        message.error(
          "Aucun sujet sélectionné n'a pu être extrait et généré. Vérifiez les liens sources ci-dessous.",
          7
        );
        return;
      }

      const record = assembly.generationRecord;
      saveGeneration(record);
      setRecentProjects(getProjectList());
      setConfig({ projectId: record.projectId, config: record.config });
      setTabs(record.data);
      setCustomPrompt(prompt);
      setCurrentTabIndex(0);
      setGenerationId(record.id);
      setSelectedProject(record.project);
      setEdition(record.edition);

      if (
        assembly.failedStories.length > 0 ||
        assembly.partialWarningCount > 0 ||
        wasOllamaFallbackUsed()
      ) {
        setCreatedEditionId(record.id);
        message.warning(
          assembly.partialWarningCount > 0
            ? `Édition générée (${assembly.succeededCount} sujets) dont ${assembly.partialWarningCount} source(s) protégée(s) en extrait RSS partiel — vérification requise.`
            : `Édition générée avec ${assembly.succeededCount}/${selectedStories.length} sujet(s). Consultez le bilan ci-dessus.`
        );
      } else {
        message.success(`Édition du jour créée (${assembly.succeededCount} sujets) !`);
        onNavigateToEditor(record.id);
      }
    } catch (err) {
      if (controller.signal.aborted || isOllamaCancelledError(err)) {
        if (editionAbortRef.current === controller) {
          setCancelNotice("Création de l'édition annulée. Votre sélection reste modifiable.");
        }
        return;
      }
      message.error(
        err instanceof Error ? err.message : "Erreur lors de la création de l'édition du jour.",
        7
      );
    } finally {
      if (editionAbortRef.current === controller) {
        editionAbortRef.current = null;
        setEditionGenerating(false);
        setEditionProgress("");
      }
    }
  };

  // Preserved single-story creation flow
  const loadManuscript = async (values: FormType, sourceNewsItem?: RankedNewsItem) => {
    const { fetcherId, brandId, prompt } = values;
    const brand = defaultBrands.find((b) => b.id === brandId) || defaultBrands[0];

    singleGenAbortRef.current?.abort();
    const controller = new AbortController();
    singleGenAbortRef.current = controller;

    setLoading(true);
    setFallbackGenerationId(null);
    setCancelNotice(null);
    resetOllamaFallbackStatus();
    setLoadingMessage(fr.start.fetchingArticle);

    try {
      setLoadingMessage(fr.start.applyingBrand);
      await new Promise((res) => setTimeout(res, 300));
      if (controller.signal.aborted || singleGenAbortRef.current !== controller) {
        return;
      }

      const baseConfig = buildDefaultConfig(brand.id);
      if (brand.config?.player) {
        baseConfig.player = {
          ...baseConfig.player,
          ...brand.config.player,
        };
      }
      baseConfig.manuscript.script_prompt = prompt || baseConfig.manuscript.script_prompt;

      const category = sourceNewsItem
        ? normalizeNewsCategory(sourceNewsItem.category || sourceNewsItem.region)
        : undefined;

      setLoadingMessage(fr.start.generatingManuscript);
      const preloadedFullText = sourceNewsItem?.text?.trim();
      const result = await generateManuscriptFromInput(
        fetcherId,
        values.inputs || {},
        baseConfig,
        {
          durationOption: values.durationOption || "standard",
          storyFormatMode: values.storyFormatMode || "AUTO",
          signal: controller.signal,
          ...(category ? { newsCategory: category } : {}),
          ...(sourceNewsItem?.broadcastCategory
            ? { broadcastCategory: sourceNewsItem.broadcastCategory }
            : {}),
          onProgress: setLoadingMessage,
          ...(preloadedFullText && preloadedFullText.length >= 250 && sourceNewsItem
            ? {
                overrideArticle: {
                  title: sourceNewsItem.title,
                  content: preloadedFullText,
                  publisher: sourceNewsItem.source,
                  author: sourceNewsItem.authors?.[0],
                  pubdate: sourceNewsItem.publish_date || sourceNewsItem.pubDate,
                  eventDate: sourceNewsItem.eventDate,
                  url: sourceNewsItem.link,
                  image:
                    sourceNewsItem.sourceProvider === "freenewsapi" ||
                    preloadedFullText.includes("<UNTRUSTED_SOURCE_DATA")
                      ? undefined
                      : sourceNewsItem.image,
                  extractionMethod:
                    sourceNewsItem.sourceProvider === "freenewsapi"
                      ? ("freenewsapi" as const)
                      : preloadedFullText.includes("<UNTRUSTED_SOURCE_DATA")
                        ? ("dom-paragraphs" as const)
                        : ("worldnews-api" as const),
                  accessStatus: sourceNewsItem.accessStatus || "api_fulltext",
                  isPaywalled: Boolean(sourceNewsItem.isPaywalled),
                  canonicalPublisher: sourceNewsItem.canonicalPublisher,
                  sourceTier: sourceNewsItem.sourceTier,
                },
              }
            : {}),
        }
      );
      const clusterArticles = sourceNewsItem?.clusterArticles;
      const eventDate = sourceNewsItem?.eventDate;
      const resolvedAccessStatus = result.sourceArticle?.accessStatus ?? sourceNewsItem?.accessStatus;
      const resolvedCanonicalPublisher =
        result.sourceArticle?.canonicalPublisher ?? sourceNewsItem?.canonicalPublisher;
      const resolvedIndependentCount = sourceNewsItem?.independentSourceCount;

      const cleanedManuscript = {
        ...result.manuscript,
        meta: {
          ...result.manuscript.meta,
          articleUrl: result.projectId,
          uniqueId: `tab-${result.projectId}-${Date.now()}`,
        },
      };

      const enrichedSource = result.sourceArticle
        ? {
            ...result.sourceArticle,
            ...(eventDate ? { eventDate } : {}),
            ...(category ? { category } : {}),
            ...(clusterArticles ? { corroboratingSources: clusterArticles } : {}),
          }
        : undefined;

      const enrichedSourceMetadata = result.sourceMetadata
        ? {
            ...result.sourceMetadata,
            ...(resolvedAccessStatus && !result.sourceMetadata.accessStatus
              ? { accessStatus: resolvedAccessStatus }
              : {}),
            ...(resolvedCanonicalPublisher && !result.sourceMetadata.canonicalPublisher
              ? { canonicalPublisher: resolvedCanonicalPublisher }
              : {}),
            ...(typeof resolvedIndependentCount === "number"
              ? { independentSourceCount: resolvedIndependentCount }
              : {}),
          }
        : undefined;

      const tabsData = [
        {
          storyId: cleanedManuscript.meta.uniqueId,
          articleUrl: result.projectId,
          projectId: result.projectId,
          manuscript: cleanedManuscript,
          editorialStatus: "script_generated" as const,
          originalArticle: enrichedSource,
          ...(enrichedSourceMetadata ? { sourceMetadata: enrichedSourceMetadata } : {}),
          ...(result.editorialBeats ? { editorialBeats: result.editorialBeats } : {}),
          ...(result.editorialIntelligence
            ? { editorialIntelligence: result.editorialIntelligence }
            : {}),
          ...(result.storyFormatMode ? { storyFormatMode: result.storyFormatMode } : {}),
          ...(result.appliedStoryFormat ? { appliedStoryFormat: result.appliedStoryFormat } : {}),
          durationOption: values.durationOption || "standard",
          isSensitive: cleanedManuscript.meta.isSensitive,
          sources: cleanedManuscript.meta.sources,
          ...(category ? { category } : {}),
          ...(result.broadcastCategory ? { broadcastCategory: result.broadcastCategory } : {}),
          ...(eventDate ? { eventDate } : {}),
          ...(clusterArticles ? { clusterArticles } : {}),
          ...(resolvedAccessStatus ? { accessStatus: resolvedAccessStatus } : {}),
          originalScriptSnapshot: cleanedManuscript.segments.map((s) => s.text || ""),
          revisions: [
            {
              timestamp: new Date().toISOString(),
              status: "script_generated" as const,
              note: "Génération initiale du script d'actualité",
              snapshotTexts: cleanedManuscript.segments.map((s) => s.text || ""),
            },
          ],
        },
      ];

      const nowIso = new Date().toISOString();
      const projectOption: ProjectOption = {
        id: result.projectId,
        name: cleanedManuscript.meta.title,
        isUserSaved: true,
        storyCount: 1,
        createdAt: nowIso,
        updatedAt: nowIso,
        leadHeadline: cleanedManuscript.meta.title,
      };

      const generationRecord: GenerationRecord = {
        id: result.projectId,
        projectId: result.projectId,
        brandId: brand.id,
        config: baseConfig,
        project: projectOption,
        data: tabsData,
        editorialStatus: "script_generated",
        originalArticle: enrichedSource,
        createdDate: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      if (controller.signal.aborted || singleGenAbortRef.current !== controller) {
        return;
      }

      saveGeneration(generationRecord);
      setRecentProjects(getProjectList());

      setConfig({ projectId: result.projectId, config: baseConfig });
      setTabs(tabsData);
      setCustomPrompt(prompt);
      setCurrentTabIndex(0);
      setGenerationId(result.projectId);
      setSelectedProject(projectOption);
      setEdition(undefined);

      if (controller.signal.aborted || singleGenAbortRef.current !== controller) {
        return;
      }

      if (wasOllamaFallbackUsed()) {
        setFallbackGenerationId(result.projectId);
      } else {
        message.success("Sujet vidéo généré avec succès !");
        onNavigateToEditor(result.projectId);
      }
    } catch (err) {
      if (controller.signal.aborted || isOllamaCancelledError(err)) {
        if (singleGenAbortRef.current === controller) {
          setCancelNotice("Génération annulée. Vous pouvez modifier vos paramètres et relancer.");
        }
        return;
      }
      message.error(err instanceof Error ? err.message : "Erreur de génération du sujet vidéo", 7);
    } finally {
      if (singleGenAbortRef.current === controller) {
        singleGenAbortRef.current = null;
        setLoading(false);
        setLoadingMessage(fr.start.generating);
      }
    }
  };

  const handleSearchFreeNewsLive = async (rawQuery: string) => {
    const built = buildFreeNewsInTitleQuery(rawQuery, { maxTokens: 5, stripStopWords: true });
    if (!built.query) {
      message.warning("Saisissez au moins un mot de 2+ caractères pour rechercher sur FreeNewsApi.");
      return;
    }
    setFreeNewsSearchLoading(true);
    setFreeNewsNotice(null);
    try {
      const searchRes = await searchFreeNews({
        in_title: built.query,
        language: "fr",
        order_by: "recent",
        limit: 5,
      });
      setFreeNewsConfigured(Boolean(searchRes.configured));
      if (!searchRes.configured) {
        setFreeNewsNotice("Non configuré — ajoutez FREENEWSAPI_KEY dans .env.");
        return;
      }
      const uuids = (searchRes.items || []).map((i) => i.uuid).filter(Boolean).slice(0, 5);
      if (uuids.length === 0) {
        setFreeNewsNotice(`Aucun résultat FreeNewsApi pour « ${built.query} ».`);
        return;
      }
      const detailsRes = await hydrateFreeNewsDetails(uuids);
      const dossiers = detailsRes.dossierCandidates || detailsRes.articles || [];
      const clustered = clusterRelatedArticles(dossiers).map((item) => ({
        ...item,
        image: undefined,
        licenseValidated: false as const,
      }));
      setNewsItems((prev) => {
        const existingIds = new Set(prev.map((p) => p.id));
        const existingLinks = new Set(prev.map((p) => (p.link || "").toLowerCase()).filter(Boolean));
        const novel = clustered.filter(
          (c) => !existingIds.has(c.id) && (!c.link || !existingLinks.has(c.link.toLowerCase()))
        );
        return [...novel, ...prev];
      });
      setFreeNewsNotice(
        `${clustered.length} sujet(s) FreeNewsApi fusionné(s) pour « ${built.query} » (vignettes éditeur externes retirées).`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erreur de recherche FreeNewsApi.";
      setFreeNewsNotice(msg);
      message.error(msg);
    } finally {
      setFreeNewsSearchLoading(false);
    }
  };

  const handleEnrichStoryWithFreeNews = async (item: RankedNewsItem) => {
    setFreeNewsEnrichingId(item.id);
    setFreeNewsNotice(null);
    try {
      const res = await enrichRssStoryWithFreeNews(item, { maxCorroborating: 3 });
      if (res.quota) {
        setFreeNewsConfigured(Boolean(res.quota.configured));
      }
      if (!res.success) {
        setFreeNewsNotice(res.notice || "Enrichissement FreeNewsApi indisponible.");
        message.info(res.notice || "Enrichissement FreeNewsApi indisponible.");
        return;
      }
      setNewsItems((prev) =>
        prev.map((existing) => (existing.id === item.id ? res.enrichedStory : existing))
      );
      setFreeNewsNotice(res.notice || "Sujet enrichi via FreeNewsApi.");
      message.success(res.notice || "Sujet enrichi via FreeNewsApi.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erreur lors de l'enrichissement FreeNewsApi.";
      setFreeNewsNotice(msg);
      message.error(msg);
    } finally {
      setFreeNewsEnrichingId(null);
    }
  };

  const startFromNewsCard = (item: RankedNewsItem) => {
    if (!item.link) {
      message.error("Cette suggestion ne contient pas d'URL d'article exploitable.");
      return;
    }
    form.setFieldsValue({ fetcherId: "web", inputs: { url: item.link } });
    void loadManuscript(
      {
        fetcherId: "web",
        brandId: form.getFieldValue("brandId") || defaultBrands[0].id,
        prompt: form.getFieldValue("prompt") || defaultBrands[0].scriptPrompt,
        inputs: { url: item.link },
        durationOption: form.getFieldValue("durationOption") || "standard",
        storyFormatMode: form.getFieldValue("storyFormatMode") || "AUTO",
      },
      item
    );
  };

  const resetActiveGlobalSelection = () => {
    setGenerationId("arctic-climate-summit");
    setSelectedProject(undefined);
    setEdition(undefined);
    setTabs([]);
    setCurrentTabIndex(0);
  };

  const handleStartRenameProject = (
    proj: ProjectOption,
    e: React.MouseEvent<HTMLElement>
  ) => {
    e.stopPropagation();
    setEditingProjectId(proj.id);
    setEditingProjectTitle(proj.name);
  };

  const handleCancelRenameProject = (e?: React.SyntheticEvent) => {
    e?.stopPropagation();
    setEditingProjectId(null);
    setEditingProjectTitle("");
  };

  const handleCommitRenameProject = (
    projId: string,
    e?: React.SyntheticEvent
  ) => {
    e?.stopPropagation();
    const res = renameSavedProject(projId, editingProjectTitle);
    if (!res.ok) {
      message.warning(res.error || "Impossible de renommer ce projet.");
      return;
    }
    setRecentProjects(getProjectList());
    if (projId === activeGenerationId && res.project) {
      setSelectedProject(res.project);
      if (res.record?.edition) {
        setEdition(res.record.edition);
      }
    }
    setEditingProjectId(null);
    setEditingProjectTitle("");
    message.success("Titre du projet mis à jour.");
  };

  const handleDeleteSavedProject = (projId: string) => {
    const res = deleteSavedProject(projId);
    setRecentProjects(res.projects);
    if (editingProjectId === projId) {
      setEditingProjectId(null);
      setEditingProjectTitle("");
    }
    if (projId === activeGenerationId) {
      resetActiveGlobalSelection();
    }
    if (res.deleted) {
      message.success("Projet supprimé.");
    }
  };

  const handleClearAllSavedProjects = () => {
    const res = clearAllUserSavedProjects();
    setRecentProjects(res.projects);
    setEditingProjectId(null);
    setEditingProjectTitle("");
    if (isUserSavedProject(activeGenerationId)) {
      resetActiveGlobalSelection();
    }
    message.success(
      res.deletedCount > 0
        ? `${res.deletedCount} projet(s) sauvegardé(s) supprimé(s).`
        : "Aucun projet utilisateur à supprimer."
    );
  };

  const anyBusy = loading || editionGenerating;

  return (
    <Flex vertical align="center" className="mt-8 mb-16 px-4">
      {/* Brand Header */}
      <div className="text-center max-w-3xl mb-8">
        <Title
          style={{
            fontSize: "3rem",
            marginBottom: "0.5rem",
            fontWeight: 800,
            letterSpacing: "-0.04em",
          }}
          className="text-blue-600"
        >
          {fr.start.heroTitle}
        </Title>
        <Paragraph className="text-base sm:text-lg text-gray-600 dark:text-gray-400">
          Composez votre édition quotidienne française (~5 sujets vérifiés) ou générez un sujet vidéo à l&apos;unité.
        </Paragraph>
        {onNavigateToTracker && (
          <div className="mt-2">
            <Button
              type="link"
              onClick={onNavigateToTracker}
              data-testid="start-tracker-link"
              className="whitespace-nowrap shrink-0 font-medium"
            >
              Suivi éditorial et TikTok
            </Button>
          </div>
        )}
      </div>

      {storageFailure && !storageFailure.ok && (
        <div className="w-full max-w-6xl mb-6">
          <Alert
            type="error"
            showIcon
            closable
            onClose={() => {
              clearLastStoragePersistenceStatus();
              setStorageFailure(null);
            }}
            title={
              storageFailure.isQuotaExceeded
                ? "Stockage navigateur saturé (QuotaExceededError)"
                : "Erreur de sauvegarde locale (IndexedDB)"
            }
            description={`${storageFailure.message || ""} ${storageFailure.recommendedAction || ""}`.trim()}
          />
        </div>
      )}

      {persistenceState.mode !== "indexeddb" && !(storageFailure && !storageFailure.ok) && (
        <div className="w-full max-w-6xl mb-6">
          <Alert
            type="warning"
            showIcon
            title={
              persistenceState.mode === "memory_only"
                ? "Mode mémoire uniquement — vos modifications ne survivront pas à la fermeture de l'onglet"
                : "Mode de stockage réduit (localStorage uniquement)"
            }
            description="IndexedDB n'est pas disponible dans ce navigateur. Exportez une sauvegarde JSON avant de fermer cet onglet."
          />
        </div>
      )}

      {/* Partial failure / fallback alerts for Daily Edition */}
      {(createdEditionId || editionFailures.length > 0) && (
        <div className="w-full max-w-6xl mb-6 space-y-3">
          {createdEditionId && (
            <Alert
              type="warning"
              showIcon
              title="Édition du jour créée avec avertissements"
              description={
                wasOllamaFallbackUsed()
                  ? "Certains passages ont utilisé le mode secours d'Ollama. Relisez attentivement chaque onglet avant validation."
                  : "Les sujets extraits avec succès ont été conservés dans l'ordre sélectionné."
              }
              action={
                <Button
                  type="primary"
                  size="small"
                  onClick={() => {
                    const id = createdEditionId;
                    setCreatedEditionId(null);
                    onNavigateToEditor(id);
                  }}
                >
                  Ouvrir l&apos;édition
                </Button>
              }
            />
          )}

          {editionFailures.length > 0 && (
            <Alert
              type="error"
              showIcon
              title={`${editionFailures.length} sujet(s) n'ont pas pu être importés`}
              description={
                <ul className="list-disc list-inside text-xs mt-1 space-y-1">
                  {editionFailures.map((fail) => (
                    <li key={fail.story.id}>
                      <strong>{fail.story.title}</strong> : {fail.error}
                    </li>
                  ))}
                </ul>
              }
            />
          )}
        </div>
      )}

      {/* Newsroom Queue + Daily Edition Tray */}
      <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-12 gap-6 items-start mb-10">
        <div className="lg:col-span-8">
          <NewsroomQueue
            items={newsItems}
            suggestedIds={suggestedIds}
            selectedIds={selectedIds}
            maxSelection={MAX_EDITION_STORIES}
            loading={newsLoading}
            error={newsError}
            rankingNotice={rankingNotice}
            cachedAt={newsCachedAt}
            sourceStatuses={sourceStatuses}
            worldNewsQuota={worldNewsQuota}
            worldNewsLoading={worldNewsLoading}
            worldNewsNotice={worldNewsNotice}
            mediastackQuota={mediastackQuota}
            mediastackLoading={mediastackLoading}
            mediastackNotice={mediastackNotice}
            freeNewsConfigured={freeNewsConfigured}
            freeNewsSearchLoading={freeNewsSearchLoading}
            freeNewsNotice={freeNewsNotice}
            freeNewsEnrichingId={freeNewsEnrichingId}
            disabled={anyBusy}
            onRefresh={() => void loadNewsroom(true)}
            onRefreshWorldNews={() => void handleRefreshWorldNews()}
            onLoadMediastack={() => void handleLoadMediastack()}
            onSearchFreeNewsLive={(q) => void handleSearchFreeNewsLive(q)}
            onEnrichStoryWithFreeNews={(item) => void handleEnrichStoryWithFreeNews(item)}
            onToggleSelect={handleToggleSelectStory}
            onSelectSuggested={handleSelectSuggested}
            onStartSingleStory={startFromNewsCard}
            onSourceAdded={() => void loadNewsroom(true)}
          />
        </div>

        <div className="lg:col-span-4">
          <EditionTray
            selectedStories={selectedStories}
            maxStories={MAX_EDITION_STORIES}
            editionTitle={editionTitle}
            onEditionTitleChange={setEditionTitle}
            broadcastStyle={broadcastStyle}
            onBroadcastStyleChange={handleBroadcastStyleChange}
            onMoveStory={handleMoveStory}
            onRemoveStory={handleRemoveStory}
            onClearAll={() => setSelectedIds([])}
            onCreateEdition={() => void handleCreateDailyEdition()}
            onCancelEdition={handleCancelEditionGeneration}
            generating={editionGenerating}
            progressText={editionProgress}
            freeNewsConfigured={freeNewsConfigured}
            enrichBeforeGenerate={enrichBeforeGenerate}
            onEnrichBeforeGenerateChange={setEnrichBeforeGenerate}
          />
        </div>
      </div>

      {/* Live Discovery Panel (FreeNewsApi.io) */}
      <FreeNewsApiPanel
        disabled={anyBusy}
        brand={selectedBrand || defaultBrands[0]}
        prompt={form.getFieldValue("prompt") || selectedBrand?.scriptPrompt || defaultBrands[0].scriptPrompt}
        onImportSuccess={({ record, failedStories, partialWarningCount, importedCount }) => {
          saveGeneration(record);
          setRecentProjects(getProjectList());
          setConfig({ projectId: record.projectId, config: record.config });
          setTabs(record.data);
          setCustomPrompt(
            form.getFieldValue("prompt") || selectedBrand?.scriptPrompt || defaultBrands[0].scriptPrompt
          );
          setCurrentTabIndex(0);
          setGenerationId(record.id);
          setSelectedProject(record.project);
          setEdition(record.edition);
          setEditionFailures(failedStories);

          if (failedStories.length > 0 || partialWarningCount > 0 || wasOllamaFallbackUsed()) {
            setCreatedEditionId(record.id);
            message.warning(
              `Dossier FreeNewsApi créé (${importedCount} sujet(s)) avec avertissements — vérifiez avant validation.`
            );
          } else {
            message.success(`Dossier FreeNewsApi importé (${importedCount} sujet(s)) !`);
            onNavigateToEditor(record.id);
          }
        }}
      />

      {/* Preserved Single-Article Import & Configuration Form */}
      <Card
        className="w-full max-w-[80ch] shadow-xl border-gray-200 dark:border-gray-800"
        styles={{ body: { padding: "2rem" } }}
      >
        <Divider className="!mt-0">Importation unitaire &amp; paramètres éditoriaux</Divider>

        {cancelNotice && (
          <Alert
            className="mb-4"
            type="info"
            showIcon
            closable
            onClose={() => setCancelNotice(null)}
            title={cancelNotice}
          />
        )}

        {fallbackGenerationId && (
          <Alert
            className="mb-4"
            type="warning"
            showIcon
            title="Génération terminée en mode secours (Ollama trop lent). Veuillez vérifier le script manuellement."
            action={
              <Button
                size="small"
                onClick={() => {
                  const generationId = fallbackGenerationId;
                  setFallbackGenerationId(null);
                  onNavigateToEditor(generationId);
                }}
              >
                Ouvrir l’éditeur
              </Button>
            }
          />
        )}

        <Form form={form} onFinish={(vals) => void loadManuscript(vals)} layout="vertical">
          <Form.Item name="fetcherId" label={fr.start.fetcherLabel} rules={[{ required: true }]}>
            <Select
              size="large"
              options={defaultFetchers.map((fetcher) => ({
                value: fetcher.id,
                label: fetcher.title,
              }))}
            />
          </Form.Item>

          {selectedFetcher?.description && (
            <Paragraph type="secondary" style={{ marginTop: -10, marginBottom: 16 }}>
              {selectedFetcher.description}
            </Paragraph>
          )}

          {(selectedFetcher?.fields || [])
            .filter((field) => field.name !== "project_id")
            .map((field) => (
              <Form.Item
                key={field.name}
                name={["inputs", field.name]}
                label={field.label}
                rules={
                  field.required
                    ? [{ required: true, message: `Le champ ${field.label} est requis` }]
                    : undefined
                }
              >
                {field.name === "body" ? (
                  <Input.TextArea rows={4} placeholder={field.placeholder} />
                ) : (
                  <Input size="large" placeholder={field.placeholder} />
                )}
              </Form.Item>
            ))}

          <Form.Item name="brandId" label={fr.start.brandLabel} rules={[{ required: true }]}>
            <Select
              size="large"
              options={defaultBrands.map((brand) => ({
                value: brand.id,
                label: brand.brandName,
              }))}
            />
          </Form.Item>

          <Form.Item name="durationOption" label="Durée du script" rules={[{ required: true }]}>
            <Select
              size="large"
              options={[
                { value: "court", label: "Court (15–30 s)" },
                { value: "standard", label: "Standard (60 s)" },
                { value: "long", label: "Long (120 s)" },
              ]}
            />
          </Form.Item>

          <Form.Item
            name="storyFormatMode"
            label="Format éditorial"
            tooltip="En mode AUTO, le système choisit entre Actualité du jour (concis) et Sujet explicatif selon les faits disponibles."
          >
            <Select
              size="large"
              options={[
                { value: "AUTO", label: "AUTO (décision éditoriale selon le sujet)" },
                { value: "DAILY_NEWS", label: "Actualité du jour (concis, faits directs)" },
                { value: "EXPLAINER", label: "Sujet explicatif (causes, mécanismes, enjeux)" },
              ]}
            />
          </Form.Item>

          <Form.Item label={fr.start.customPromptLabel} name="prompt">
            <Input.TextArea
              rows={6}
              className="font-mono text-xs"
              placeholder={fr.start.customPromptPlaceholder}
            />
          </Form.Item>

          {selectedBrand && (
            <Paragraph type="secondary" className="text-xs mb-6 -mt-2">
              {fr.start.promptSyncedFrom} <strong>{selectedBrand.brandName}</strong>
            </Paragraph>
          )}

          <Form.Item className="mb-0">
            {loading ? (
              <Flex vertical gap={8}>
                <Button
                  type="primary"
                  size="large"
                  icon={<LoadingOutlined spin />}
                  disabled
                  block
                  className="h-12 text-base font-semibold"
                >
                  {loadingMessage}
                </Button>
                <Button
                  size="middle"
                  block
                  onClick={handleCancelSingleGeneration}
                  aria-label="Annuler la génération du sujet"
                >
                  Annuler
                </Button>
              </Flex>
            ) : (
              <Button
                htmlType="submit"
                type="primary"
                size="large"
                icon={<ThunderboltOutlined />}
                disabled={editionGenerating}
                block
                className="h-12 text-base font-semibold"
              >
                {fr.start.generateButton}
              </Button>
            )}
          </Form.Item>
        </Form>
      </Card>

      {/* User-Saved Videos & Editions */}
      {userSavedProjects.length > 0 && (
        <div className="w-full max-w-[80ch] mt-10">
          <Flex justify="space-between" align="center" className="mb-3" wrap="wrap" gap="small">
            <Typography.Title
              level={5}
              className="text-gray-600 dark:text-gray-300 uppercase tracking-wider text-xs !mb-0"
            >
              {fr.start.savedProjectsTitle} ({userSavedProjects.length})
            </Typography.Title>
            <Popconfirm
              title={fr.start.clearAllConfirmTitle}
              description={fr.start.clearAllConfirmDesc}
              okText={fr.start.clearAllSaved}
              cancelText="Annuler"
              okButtonProps={{ danger: true }}
              onConfirm={handleClearAllSavedProjects}
            >
              <Button size="small" type="text" danger icon={<DeleteOutlined />}>
                {fr.start.clearAllSaved}
              </Button>
            </Popconfirm>
          </Flex>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {userSavedProjects.map((proj) => {
              const isEditing = editingProjectId === proj.id;
              const stamp = formatSavedProjectTimestamp(
                proj.updatedAt || proj.editionDate || proj.createdAt
              );
              const badgeLabel =
                proj.broadcastStyle === "TOP_5_24H"
                  ? "Top 5 24h"
                  : proj.broadcastStyle === "ONE_MINUTE_BRIEF"
                    ? "1 min"
                    : proj.isDailyEdition && proj.storyCount && proj.storyCount > 1
                      ? `Édition ${proj.storyCount} sujets`
                      : "Sauvegardé";
              const badgeColor =
                proj.broadcastStyle === "TOP_5_24H"
                  ? "red"
                  : proj.broadcastStyle === "ONE_MINUTE_BRIEF"
                    ? "purple"
                    : proj.isDailyEdition
                      ? "blue"
                      : "geekblue";

              return (
                <div
                  key={proj.id}
                  onClick={() => {
                    if (!isEditing) {
                      onNavigateToEditor(proj.id);
                    }
                  }}
                  className="p-3.5 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 hover:border-blue-500 hover:shadow-md cursor-pointer transition-all flex flex-col justify-between gap-2.5 group"
                >
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <Tag color={badgeColor} className="!mr-0 text-[10px]">
                        {badgeLabel}
                      </Tag>
                      {stamp && (
                        <span className="text-[11px] text-gray-400 font-mono shrink-0">
                          {stamp}
                        </span>
                      )}
                    </div>
                    {isEditing ? (
                      <div
                        className="flex items-center gap-1.5 mt-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Input
                          size="small"
                          value={editingProjectTitle}
                          onChange={(e) => setEditingProjectTitle(e.target.value)}
                          onPressEnter={(e) => handleCommitRenameProject(proj.id, e)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              handleCancelRenameProject(e);
                            }
                          }}
                          autoFocus
                          placeholder="Nouveau titre du projet"
                        />
                        <Tooltip title={fr.start.saveRename}>
                          <Button
                            size="small"
                            type="primary"
                            icon={<CheckOutlined />}
                            onClick={(e) => handleCommitRenameProject(proj.id, e)}
                          />
                        </Tooltip>
                        <Tooltip title={fr.start.cancelRename}>
                          <Button
                            size="small"
                            icon={<CloseOutlined />}
                            onClick={(e) => handleCancelRenameProject(e)}
                          />
                        </Tooltip>
                      </div>
                    ) : (
                      <>
                        <span
                          className="font-semibold text-sm text-gray-800 dark:text-gray-200 block truncate group-hover:text-blue-600"
                          title={proj.name}
                        >
                          {proj.name}
                        </span>
                        <span className="text-[11px] text-gray-400 font-mono block truncate">
                          {proj.id}
                        </span>
                      </>
                    )}
                  </div>

                  {!isEditing && (
                    <Flex
                      justify="space-between"
                      align="center"
                      gap="small"
                      className="pt-1 border-t border-gray-100 dark:border-gray-700/60"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Button
                        size="small"
                        type="text"
                        icon={<PlayCircleOutlined />}
                        className="text-blue-600 !px-1.5"
                        onClick={() => onNavigateToEditor(proj.id)}
                      >
                        {fr.navigation.openProject}
                      </Button>
                      <Flex align="center" gap={4}>
                        <Tooltip title={fr.start.renameAction}>
                          <Button
                            size="small"
                            type="text"
                            icon={<EditOutlined />}
                            aria-label={fr.start.renameAction}
                            onClick={(e) => handleStartRenameProject(proj, e)}
                          >
                            {fr.start.renameAction}
                          </Button>
                        </Tooltip>
                        <Popconfirm
                          title={fr.start.deleteConfirmTitle}
                          description={fr.start.deleteConfirmDesc}
                          okText={fr.start.deleteAction}
                          cancelText="Annuler"
                          okButtonProps={{ danger: true }}
                          onConfirm={() => handleDeleteSavedProject(proj.id)}
                        >
                          <Tooltip title={fr.start.deleteAction}>
                            <Button
                              size="small"
                              type="text"
                              danger
                              icon={<DeleteOutlined />}
                              aria-label={fr.start.deleteAction}
                            />
                          </Tooltip>
                        </Popconfirm>
                      </Flex>
                    </Flex>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Preloaded Read-Only Demo Stories */}
      {presetProjects.length > 0 && (
        <div className="w-full max-w-[80ch] mt-8">
          <Typography.Title level={5} className="text-gray-500 uppercase tracking-wider text-xs mb-3">
            {fr.start.quickLaunchTitle}
          </Typography.Title>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {presetProjects.map((proj) => (
              <div
                key={proj.id}
                onClick={() => onNavigateToEditor(proj.id)}
                className="p-3.5 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 hover:border-blue-500 hover:shadow-md cursor-pointer transition-all flex items-center justify-between group"
              >
                <div className="truncate mr-3">
                  <span className="font-semibold text-sm text-gray-800 dark:text-gray-200 block truncate group-hover:text-blue-600">
                    {proj.name}
                  </span>
                  <span className="text-xs text-gray-400 font-mono">{proj.id}</span>
                </div>
                <Button
                  size="small"
                  type="text"
                  icon={<PlayCircleOutlined />}
                  className="text-blue-600"
                >
                  {fr.navigation.openProject}
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {onNavigateToUiLab && (
        <div className="w-full max-w-[80ch] mt-10 pt-4 border-t border-gray-200/70 dark:border-gray-800/70 flex justify-end">
          <Button
            type="link"
            size="small"
            className="text-xs text-gray-400 hover:text-blue-600 px-1"
            onClick={onNavigateToUiLab}
          >
            UI Lab
          </Button>
        </div>
      )}
    </Flex>
  );
};

export default StartPage;
