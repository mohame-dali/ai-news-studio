import React, { FC, useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Collapse,
  Flex,
  Input,
  Select,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  ApiOutlined,
  CheckCircleOutlined,
  CloudDownloadOutlined,
  GlobalOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import {
  BrandOption,
  FreeNewsQuotaStatus,
} from "@/types";
import {
  clusterRelatedArticles,
  fetchFreeNewsQuota,
  FreeNewsSearchItem,
  hydrateFreeNewsDetails,
  routeBatchFormat,
  searchFreeNews,
} from "@/services/newsService";
import {
  buildFreeNewsInTitleQuery,
  resolveFreeNewsUiStatus,
} from "@/lib/freeNewsQueryBuilder";
import { assembleDailyEdition, FailedEditionStory } from "@/lib/editionBuilder";
import {
  ONE_MINUTE_BRIEF_EDITION_TITLE,
  TOP_5_24H_EDITION_TITLE,
} from "@/lib/editorialIntelligence";
import { GenerationRecord } from "@/lib/storage";

const { Text } = Typography;

const MAX_FREENEWS_SELECTION = 5;

interface Props {
  disabled?: boolean;
  brand: BrandOption;
  prompt: string;
  onImportSuccess: (params: {
    record: GenerationRecord;
    failedStories: FailedEditionStory[];
    partialWarningCount: number;
    importedCount: number;
  }) => void;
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

export const FreeNewsApiPanel: FC<Props> = ({
  disabled = false,
  brand,
  prompt,
  onImportSuccess,
}) => {
  const { message } = App.useApp();

  const [language, setLanguage] = useState<string>("fr");
  const [country, setCountry] = useState<string>("");
  const [inTitle, setInTitle] = useState<string>("");
  const [limit, setLimit] = useState<number>(5);

  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<string>("");

  const [configured, setConfigured] = useState<boolean | null>(null);
  const [quota, setQuota] = useState<FreeNewsQuotaStatus | null>(null);
  const [items, setItems] = useState<FreeNewsSearchItem[]>([]);
  const [selectedUuids, setSelectedUuids] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  useEffect(() => {
    void fetchFreeNewsQuota()
      .then((res) => {
        setConfigured(res.configured);
        setQuota(res.quota);
      })
      .catch(() => {
        // Quota badge stays unobtrusive if endpoint isn't reachable yet
      });
  }, []);

  const titlePreview = useMemo(
    () => buildFreeNewsInTitleQuery(inTitle, { maxTokens: 5, stripStopWords: true }),
    [inTitle]
  );

  const statusUi = useMemo(
    () => resolveFreeNewsUiStatus({ configured, quota }),
    [configured, quota]
  );

  const routedFormatHint = useMemo(() => {
    if (selectedUuids.length === 0) return null;
    if (selectedUuids.length === 1) return "Brief 1 min (ONE_MINUTE_BRIEF)";
    if (selectedUuids.length >= 3) return "Top 5 24h (TOP_5_24H)";
    return "Édition Duo (DEEP_EXPLAINER)";
  }, [selectedUuids.length]);

  const handleSearch = async () => {
    setSearching(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await searchFreeNews({
        language,
        country: country.trim() || undefined,
        in_title: titlePreview.query || undefined,
        order_by: "recent",
        limit,
      });
      setConfigured(res.configured);
      setQuota(res.quota);
      setItems(res.items || []);
      setSelectedUuids([]);
      if (!res.configured) {
        setNoticeMsg(
          res.notice ||
            "Clé FREENEWSAPI_KEY non configurée côté serveur. Ajoutez-la dans .env pour activer la recherche."
        );
      } else if (res.items.length === 0) {
        setNoticeMsg("Aucun article trouvé pour ces filtres. Essayez d'élargir les mots-clés du titre.");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Erreur de recherche FreeNewsApi.");
    } finally {
      setSearching(false);
    }
  };

  const toggleSelection = (uuid: string) => {
    setSelectedUuids((prev) => {
      if (prev.includes(uuid)) {
        return prev.filter((id) => id !== uuid);
      }
      if (prev.length >= MAX_FREENEWS_SELECTION) {
        message.warning(`Maximum ${MAX_FREENEWS_SELECTION} sujets par importation.`);
        return prev;
      }
      return [...prev, uuid];
    });
  };

  const handleImportToDossier = async () => {
    if (selectedUuids.length === 0) {
      message.warning("Sélectionnez au moins un article à importer.");
      return;
    }

    setImporting(true);
    setErrorMsg(null);
    setImportProgress("Récupération des articles sélectionnés (FreeNewsApi)...");

    try {
      const detailsRes = await hydrateFreeNewsDetails(selectedUuids);
      setQuota(detailsRes.quota);
      setConfigured(detailsRes.configured);

      const dossiers = detailsRes.articles || [];
      if (dossiers.length === 0) {
        throw new Error("Aucun article exploitable n'a pu être hydraté depuis FreeNewsApi.");
      }

      setImportProgress("Regroupement par sujet et routage éditorial...");
      const clusteredStories = clusterRelatedArticles(dossiers);
      const route = routeBatchFormat(clusteredStories);

      const editionTitle =
        route.broadcastStyle === "ONE_MINUTE_BRIEF"
          ? ONE_MINUTE_BRIEF_EDITION_TITLE
          : route.broadcastStyle === "TOP_5_24H"
            ? TOP_5_24H_EDITION_TITLE
            : `Dossier FreeNewsApi — ${new Date().toLocaleDateString("fr-FR")}`;

      const assembly = await assembleDailyEdition({
        stories: clusteredStories,
        brand,
        prompt,
        durationOption: route.durationOption,
        editionTitle,
        broadcastStyle: route.broadcastStyle,
        onProgress: setImportProgress,
      });

      if (!assembly.generationRecord || assembly.succeededCount === 0) {
        const firstErr = assembly.failedStories[0]?.error || "Échec de génération du dossier.";
        throw new Error(firstErr);
      }

      onImportSuccess({
        record: assembly.generationRecord,
        failedStories: assembly.failedStories,
        partialWarningCount: assembly.partialWarningCount,
        importedCount: assembly.succeededCount,
      });
    } catch (err) {
      const errText =
        err instanceof Error ? err.message : "Impossible d'importer les articles FreeNewsApi.";
      setErrorMsg(errText);
      message.error(errText, 6);
    } finally {
      setImporting(false);
      setImportProgress("");
    }
  };

  const busy = disabled || searching || importing;

  return (
    <Card
      className="w-full max-w-6xl mb-8 border-gray-200 dark:border-gray-800 shadow-sm"
      styles={{ body: { padding: "1.25rem" } }}
    >
      <div className="min-w-0 space-y-4">
        <Flex justify="space-between" align="center" wrap="wrap" gap="small">
          <div className="flex items-center gap-2 min-w-0">
            <ApiOutlined className="text-blue-600 text-lg shrink-0" />
            <span className="font-semibold text-base text-gray-900 dark:text-gray-100 truncate">
              Actualités en direct (FreeNewsApi)
            </span>
          </div>

          <Space wrap size="small">
            {statusUi.mode === "unconfigured" ? (
              <Tag color="default">{statusUi.label}</Tag>
            ) : (
              <>
                <Tag color={statusUi.mode === "exhausted" ? "red" : "blue"}>
                  {statusUi.showQuota && statusUi.quotaLabel
                    ? statusUi.quotaLabel
                    : statusUi.label}
                </Tag>
                {statusUi.showQuota && quota?.dailyResetAt && (
                  <Text type="secondary" className="text-xs">
                    Reset : {formatDateFr(quota.dailyResetAt)}
                  </Text>
                )}
              </>
            )}
          </Space>
        </Flex>

        {statusUi.mode === "unconfigured" && (
          <Collapse
            size="small"
            items={[
              {
                key: "freenews-config-hint",
                label: (
                  <span className="text-xs text-gray-600 dark:text-gray-300">
                    Configuration serveur requise (afficher l&apos;aide)
                  </span>
                ),
                children: (
                  <Text type="secondary" className="text-xs">
                    {statusUi.hint}
                  </Text>
                ),
              },
            ]}
          />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end min-w-0">
          <div className="sm:col-span-2 min-w-0">
            <Text className="text-xs text-gray-500 block mb-1">Langue</Text>
            <Select
              value={language}
              onChange={setLanguage}
              disabled={busy}
              className="w-full"
              options={[
                { value: "fr", label: "Français (fr)" },
                { value: "en", label: "Anglais (en)" },
                { value: "ar", label: "Arabe (ar)" },
                { value: "es", label: "Espagnol (es)" },
                { value: "de", label: "Allemand (de)" },
              ]}
            />
          </div>

          <div className="sm:col-span-2 min-w-0">
            <Text className="text-xs text-gray-500 block mb-1">Pays (optionnel)</Text>
            <Select
              value={country}
              onChange={setCountry}
              disabled={busy}
              className="w-full"
              options={[
                { value: "", label: "Tous les pays" },
                { value: "fr", label: "France (fr)" },
                { value: "us", label: "États-Unis (us)" },
                { value: "gb", label: "Royaume-Uni (gb)" },
                { value: "de", label: "Allemagne (de)" },
                { value: "es", label: "Espagne (es)" },
                { value: "it", label: "Italie (it)" },
                { value: "ma", label: "Maroc (ma)" },
              ]}
            />
          </div>

          <div className="sm:col-span-5 min-w-0">
            <Text className="text-xs text-gray-500 block mb-1">
              Mots-clés dans le titre (<code>in_title</code>)
            </Text>
            <Input
              value={inTitle}
              onChange={(e) => setInTitle(e.target.value)}
              onPressEnter={() => void handleSearch()}
              disabled={busy}
              allowClear
              prefix={<GlobalOutlined className="text-gray-400" />}
              placeholder="Ex. inflation energie europe (max 5 mots)"
            />
          </div>

          <div className="sm:col-span-1 min-w-0">
            <Text className="text-xs text-gray-500 block mb-1">Résultats</Text>
            <Select
              value={limit}
              onChange={setLimit}
              disabled={busy}
              className="w-full"
              options={[
                { value: 5, label: "5" },
                { value: 10, label: "10" },
              ]}
            />
          </div>

          <div className="sm:col-span-2 min-w-0">
            <Button
              type="primary"
              icon={<SearchOutlined />}
              loading={searching}
              disabled={busy}
              onClick={() => void handleSearch()}
              block
            >
              Rechercher
            </Button>
          </div>
        </div>

        <Text type="secondary" className="text-xs block">
          Recherche ciblée sur les titres (<code>in_title</code>, 5 mots max — les mots d&apos;1 caractère sont ignorés). Les vignettes éditeurs externes ne sont jamais auto-intégrées sans droits vérifiés.
          {(titlePreview.truncatedTokens.length > 0 || titlePreview.droppedShortTokens.length > 0) && (
            <span className="text-amber-600 ml-1">
              Requête transmise : « {titlePreview.query || "aucun mot valide"} »
              {titlePreview.droppedShortTokens.length > 0
                ? ` · ignoré(s) : ${titlePreview.droppedShortTokens.join(", ")}`
                : ""}
              {titlePreview.truncatedTokens.length > 0
                ? ` · tronqué(s) : ${titlePreview.truncatedTokens.join(", ")}`
                : ""}
              .
            </span>
          )}
        </Text>

        {errorMsg && <Alert type="error" showIcon message={errorMsg} />}
        {noticeMsg && !errorMsg && <Alert type="info" showIcon message={noticeMsg} />}

        {items.length > 0 && (
          <div className="space-y-2 min-w-0">
            <div className="divide-y divide-gray-100 dark:divide-gray-800 border border-gray-200 dark:border-gray-800 rounded-lg overflow-hidden">
              {items.map((item) => {
                const checked = selectedUuids.includes(item.uuid);
                return (
                  <div
                    key={item.uuid}
                    onClick={() => {
                      if (!busy) toggleSelection(item.uuid);
                    }}
                    className={`p-3 flex items-start gap-3 cursor-pointer transition-colors min-w-0 ${
                      checked
                        ? "bg-blue-50/70 dark:bg-blue-950/30"
                        : "bg-white dark:bg-gray-900 hover:bg-gray-50 dark:hover:bg-gray-800/50"
                    }`}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={busy}
                      onChange={() => toggleSelection(item.uuid)}
                      onClick={(e) => e.stopPropagation()}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-sm text-gray-900 dark:text-gray-100 break-words">
                        {item.title}
                      </div>
                      <Flex align="center" gap="small" wrap="wrap" className="mt-1">
                        <Tag color="geekblue" className="!mr-0 text-[11px]">
                          {item.publisher || "Source non précisée"}
                        </Tag>
                        <Text type="secondary" className="text-xs">
                          {formatDateFr(item.published_at)}
                        </Text>
                      </Flex>
                    </div>
                  </div>
                );
              })}
            </div>

            <Flex justify="space-between" align="center" wrap="wrap" gap="small" className="pt-1">
              <Space wrap size="small">
                <Tag icon={<CheckCircleOutlined />} color={selectedUuids.length > 0 ? "blue" : "default"}>
                  {selectedUuids.length} / {MAX_FREENEWS_SELECTION} sélectionné(s)
                </Tag>
                {routedFormatHint && <Tag color="purple">Format : {routedFormatHint}</Tag>}
                {importProgress && <Text type="secondary" className="text-xs">{importProgress}</Text>}
              </Space>

              <Button
                type="primary"
                icon={<CloudDownloadOutlined />}
                loading={importing}
                disabled={busy || selectedUuids.length === 0}
                onClick={() => void handleImportToDossier()}
              >
                Importer vers Dossier / Script
              </Button>
            </Flex>
          </div>
        )}
      </div>
    </Card>
  );
};

export default FreeNewsApiPanel;
