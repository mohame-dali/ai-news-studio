import React, { useEffect, useState } from "react";
import { MediaAssetType } from "@/types";
import {
  Alert,
  Button,
  Empty,
  Flex,
  Input,
  Segmented,
  Select,
  Spin,
  Tag,
  Typography,
  message,
} from "antd";
import {
  SearchOutlined,
  CheckCircleOutlined,
  WarningOutlined,
  SafetyCertificateOutlined,
  LinkOutlined,
} from "@ant-design/icons";
import {
  AiGeneratorId,
  AiProvidersStatus,
  fetchMediaFromOpenverse,
  generateAiReconstruction,
  getAiProvidersStatus,
  getMediaProvidersStatus,
  MediaProviderId,
  MediaProviderStatus,
  MediaResult,
  searchEuropeanaMedia,
  searchPixabayMedia,
  searchUnifiedMedia,
  searchUnsplashMedia,
  searchWikimediaMedia,
  trackUnsplashDownload,
} from "@/services/mediaService";
import {
  buildMediaRightsAuditEntry,
  hasKnownVerifiedLicense,
  isAiReconstructionMedia,
  isFreeEditorialProviderLicense,
} from "@/lib/renderedMedia";
import { fr } from "@/lib/i18n";
import { saveRightsAuditRecord } from "@/lib/indexedDbStorage";

type ProviderFilter = "all" | Exclude<MediaProviderId, "generated">;
type MediaTypeFilter = "all" | "image" | "video";

const PROVIDER_LABELS: Record<MediaProviderId, { label: string; color: string }> = {
  pixabay: { label: "Pixabay", color: "green" },
  unsplash: { label: "Unsplash", color: "geekblue" },
  europeana: { label: "Europeana", color: "purple" },
  openverse: { label: "Openverse", color: "cyan" },
  wikimedia: { label: "Wikimedia", color: "blue" },
  generated: { label: "ComfyUI IA", color: "gold" },
};

interface Props {
  alternativeMedia?: MediaAssetType[];
  currentMedia?: MediaAssetType;
  onSelectMedia: (asset: MediaAssetType) => void;
  onValidateLicense?: (validated: boolean) => void;
}

export const ReplaceMedia: React.FC<Props> = ({
  alternativeMedia = [],
  currentMedia,
  onSelectMedia,
  onValidateLicense,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>("all");
  const [mediaTypeFilter, setMediaTypeFilter] = useState<MediaTypeFilter>("all");
  const [providerStatus, setProviderStatus] = useState<MediaProviderStatus>({
    openverse: true,
    wikimedia: true,
    pixabay: false,
    unsplash: false,
    europeana: false,
  });
  const [isSearching, setIsSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<MediaResult[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [aiProviders, setAiProviders] = useState<AiProvidersStatus>({
    comfyui: { configured: true, available: false, label: "ComfyUI (Local)" },
    "cloudflare-ai": {
      configured: false,
      available: false,
      label: "Cloudflare Workers AI (FLUX)",
    },
    pollinations: {
      configured: false,
      available: true,
      label: "Pollinations (FLUX)",
    },
    "google-ai-studio": {
      configured: false,
      available: false,
      label: "Google AI Studio",
    },
  });
  const [aiGenerator, setAiGenerator] = useState<AiGeneratorId>("pollinations");
  const [aiPrompt, setAiPrompt] = useState("");
  const [isGeneratingAi, setIsGeneratingAi] = useState(false);

  useEffect(() => {
    let active = true;
    void getMediaProvidersStatus().then((status) => {
      if (active) setProviderStatus(status);
    });
    void getAiProvidersStatus().then((providers) => {
      if (!active) return;
      setAiProviders(providers);
      if (providers["cloudflare-ai"].available) {
        setAiGenerator("cloudflare-ai");
      } else if (providers["google-ai-studio"].available) {
        setAiGenerator("google-ai-studio");
      } else if (providers.pollinations.configured) {
        setAiGenerator("pollinations");
      } else if (providers.comfyui.available) {
        setAiGenerator("comfyui");
      } else {
        setAiGenerator("pollinations");
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleSearch = async () => {
    const cleanQuery = searchQuery.trim();
    if (!cleanQuery) {
      message.warning("Entrez un terme de recherche (ex: Paris, économie, Parlement européen...)");
      return;
    }

    setIsSearching(true);
    setHasSearched(true);
    try {
      let results: MediaResult[] = [];

      if (providerFilter === "all") {
        const res = await searchUnifiedMedia(cleanQuery, {
          type: mediaTypeFilter,
          limit: 6,
        });
        results = res.items;
        if (res.providers) {
          setProviderStatus(res.providers);
        }
      } else if (providerFilter === "pixabay") {
        results = await searchPixabayMedia(cleanQuery, {
          type: mediaTypeFilter,
          limit: 12,
        });
      } else if (providerFilter === "unsplash") {
        if (mediaTypeFilter !== "video") {
          results = await searchUnsplashMedia(cleanQuery, 12);
        }
      } else if (providerFilter === "europeana") {
        const raw = await searchEuropeanaMedia(cleanQuery, {
          limit: 12,
          reusability: "open",
        });
        results =
          mediaTypeFilter === "all"
            ? raw
            : raw.filter((item) => item.type === mediaTypeFilter);
      } else if (providerFilter === "openverse") {
        if (mediaTypeFilter !== "video") {
          results = await fetchMediaFromOpenverse(cleanQuery);
        }
      } else if (providerFilter === "wikimedia") {
        const raw = await searchWikimediaMedia(cleanQuery, 12);
        results =
          mediaTypeFilter === "all"
            ? raw
            : raw.filter((item) => item.type === mediaTypeFilter);
      }

      setSearchResults(results);
    } catch {
      message.error("Échec de la recherche sur les bibliothèques média.");
    } finally {
      setIsSearching(false);
    }
  };

  const handleSelectMediaResult = (item: MediaResult) => {
    const provider: MediaProviderId = item.provider || "wikimedia";
    const providerDisplay = PROVIDER_LABELS[provider]?.label || item.source || "Média libre";
    const mediaId = String(item.mediaId || item.id || item.url);
    const sourceUrl = item.sourceUrl || item.url;
    const editorialUseAllowed = item.editorialUseAllowed !== false;
    const isAiRec = provider === "generated" || item.provenance === "AI_RECONSTRUCTION";
    const verifiedEditorialLicense =
      !isAiRec &&
      editorialUseAllowed &&
      hasKnownVerifiedLicense(item.license) &&
      isFreeEditorialProviderLicense(item.license) &&
      Boolean(item.licenseUrl?.trim());

    let asset: MediaAssetType;
    if (item.type === "video") {
      asset = {
        type: "video",
        url: item.url,
        byline: item.author,
        author: item.author,
        description: item.title || item.description,
        license: item.license || "",
        licenseUrl: item.licenseUrl || "",
        licenseValidated: verifiedEditorialLicense,
        source: item.source || providerDisplay,
        provider,
        ...(isAiRec
          ? {
              provenance: "AI_RECONSTRUCTION" as const,
              generatedByAi: true,
              visualStatus: item.visualStatus || ("pending_review" as const),
            }
          : {}),
        mediaId,
        sourceUrl,
        ...(item.localPath ? { localPath: item.localPath } : {}),
        editorialUseAllowed,
        videoAsset: {
          id: `vid-${provider}-${Date.now()}`,
          title: item.title || `Vidéo ${providerDisplay}`,
          duration: item.duration || 10,
          streamUrls: { mp4: item.url },
        },
      };
    } else {
      asset = {
        type: "image",
        url: item.url,
        byline: item.author,
        author: item.author,
        description: item.title || item.description,
        license: isAiRec
          ? item.license || "AI Reconstruction (Local ComfyUI)"
          : item.license || "",
        licenseUrl: item.licenseUrl || "",
        licenseValidated: verifiedEditorialLicense,
        source: item.source || providerDisplay,
        provider,
        ...(isAiRec
          ? {
              provenance: "AI_RECONSTRUCTION" as const,
              generatedByAi: true,
              visualStatus: item.visualStatus || ("pending_review" as const),
            }
          : {}),
        mediaId,
        sourceUrl,
        ...(item.localPath ? { localPath: item.localPath } : {}),
        editorialUseAllowed,
        imageAsset: {
          id: `img-${provider}-${Date.now()}`,
          size: { width: item.width || 1200, height: item.height || 800 },
        },
      };
    }

    if (verifiedEditorialLicense) {
      const audit = buildMediaRightsAuditEntry(asset, `${providerDisplay} (Licence vérifiée)`);
      asset = {
        ...asset,
        rightsAudit: audit,
      };
      void saveRightsAuditRecord(audit);
    }

    if (provider === "unsplash" && item.downloadLocation) {
      void trackUnsplashDownload(item.downloadLocation);
    }

    onSelectMedia(asset);
    onValidateLicense?.(verifiedEditorialLicense);

    if (isAiRec) {
      message.info(
        "Reconstitution visuelle sélectionnée (en attente de validation IA) : la mention « Reconstitution visuelle » sera incrustée sur la vidéo."
      );
    } else if (!editorialUseAllowed) {
      message.warning(
        `Ce média (${providerDisplay}) comporte une restriction éditoriale (${item.license || "droits réservés"}) : export bloqué.`
      );
    } else if (verifiedEditorialLicense) {
      message.success(`Média ${providerDisplay} sélectionné (${item.license})`);
    } else {
      message.warning(
        "Média sélectionné, mais sa licence est absente ou non vérifiée : validation manuelle requise."
      );
    }
  };

  const selectedAiStatus = aiProviders[aiGenerator];
  const canRunSelectedAiGenerator = Boolean(selectedAiStatus?.available);

  const handleGenerateAi = async () => {
    const cleanPrompt = aiPrompt.trim();
    if (!cleanPrompt) {
      message.warning("Décrivez la scène à reconstituer visuellement.");
      return;
    }
    setIsGeneratingAi(true);
    try {
      const res = await generateAiReconstruction({
        prompt: cleanPrompt,
        provider: aiGenerator,
        width: 1080,
        height: 1920,
      });
      if (!res.ok || !res.item) {
        message.error(
          res.error ||
            `La génération via ${selectedAiStatus?.label || aiGenerator} a échoué.`
        );
        return;
      }
      handleSelectMediaResult(res.item);
    } finally {
      setIsGeneratingAi(false);
    }
  };

  const currentIsAiReconstruction = isAiReconstructionMedia(currentMedia);
  const currentEditorialDisallowed =
    Boolean(
      currentMedia &&
        "editorialUseAllowed" in currentMedia &&
        currentMedia.editorialUseAllowed === false
    );
  const currentLicenseKnown = hasKnownVerifiedLicense(currentMedia?.license);
  const isCurrentCertified = Boolean(
    !currentIsAiReconstruction &&
      currentMedia?.licenseValidated &&
      currentLicenseKnown &&
      !currentEditorialDisallowed
  );

  return (
    <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700">
      {/* STEP 5: Face & Plate Blurring Warning */}
      <Alert
        type="warning"
        showIcon
        icon={<WarningOutlined />}
        title="Droit à l'image & Conformité RGPD"
        description="Si le média contient des visages identifiables ou des plaques d'immatriculation sans consentement exprès, veillez à flouter les zones sensibles avant l'exportation."
        className="mb-4 text-xs"
      />

      {/* RIGHTS CARD (Current Media) */}
      {currentMedia && (
        <div className="mb-4 p-3 bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-lg">
          <Flex justify="space-between" align="center" className="mb-1">
            <Typography.Text
              strong
              className="text-xs uppercase tracking-wider text-blue-900 dark:text-blue-300 flex items-center gap-1"
            >
              <SafetyCertificateOutlined /> Carte de Droits d&apos;Auteur
            </Typography.Text>
            {currentIsAiReconstruction ? (
              <Tag
                color={
                  currentMedia && "visualStatus" in currentMedia && currentMedia.visualStatus === "approved"
                    ? "success"
                    : currentMedia && "visualStatus" in currentMedia && currentMedia.visualStatus === "rejected"
                    ? "error"
                    : "warning"
                }
                className="text-[11px] font-semibold"
              >
                ⓘ Reconstitution visuelle ·{" "}
                {currentMedia && "visualStatus" in currentMedia && currentMedia.visualStatus
                  ? fr.editorial.aiVisualStatus[currentMedia.visualStatus]
                  : fr.editorial.aiVisualStatus.pending_review}
              </Tag>
            ) : isCurrentCertified ? (
              <Tag color="success" className="text-[11px] font-semibold">
                <CheckCircleOutlined /> Licence Validée
              </Tag>
            ) : currentEditorialDisallowed ? (
              <Tag color="error" className="text-[11px] font-semibold">
                ⛔ Usage éditorial restreint
              </Tag>
            ) : (
              <Tag
                color={currentLicenseKnown ? "warning" : "error"}
                className="text-[11px] font-semibold"
              >
                {currentLicenseKnown ? "⚠️ Validation Requise" : "⛔ Licence Inconnue"}
              </Tag>
            )}
          </Flex>

          <div className="grid grid-cols-2 gap-2 text-[11px] text-gray-700 dark:text-gray-300 mt-2">
            <div>
              <span className="text-gray-500 block">Source :</span>
              <span className="font-semibold">{currentMedia.source || "Article source"}</span>
            </div>
            <div>
              <span className="text-gray-500 block">Auteur / Crédit :</span>
              <span className="font-semibold truncate block" title={currentMedia.byline}>
                {currentMedia.byline || currentMedia.author || "Non spécifié"}
              </span>
            </div>
            <div className="col-span-2">
              <span className="text-gray-500 block">Licence d&apos;exploitation :</span>
              {currentLicenseKnown && currentMedia.licenseUrl ? (
                <a
                  href={currentMedia.licenseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-600 hover:underline font-semibold"
                >
                  {currentMedia.license}
                </a>
              ) : (
                <span
                  className={`font-semibold ${
                    currentLicenseKnown && !currentEditorialDisallowed
                      ? ""
                      : "text-red-600 dark:text-red-400"
                  }`}
                >
                  {currentMedia.license || "Licence inconnue / non vérifiée"}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Multi-Provider Stock & Archive Search */}
      <div className="mb-4 space-y-2.5">
        <Flex justify="space-between" align="center" wrap="wrap" gap="small">
          <Typography.Text strong className="text-xs text-gray-700 dark:text-gray-300">
            Rechercher des médias libres et archives éditoriales :
          </Typography.Text>
          <Flex gap={4} wrap="wrap">
            {(["pixabay", "unsplash", "europeana", "openverse", "wikimedia"] as Exclude<MediaProviderId, "generated">[]).map(
              (prov) => (
                <Tag
                  key={prov}
                  color={providerStatus[prov] ? PROVIDER_LABELS[prov].color : "default"}
                  className="text-[10px] !mr-0"
                >
                  {PROVIDER_LABELS[prov].label}
                  {!providerStatus[prov] ? " (clé requise)" : ""}
                </Tag>
              )
            )}
          </Flex>
        </Flex>

        <Flex gap="small" wrap="wrap" align="center">
          <Segmented
            size="small"
            value={providerFilter}
            onChange={(val) => setProviderFilter(val as ProviderFilter)}
            options={[
              { label: "Tous", value: "all" },
              { label: "Pixabay", value: "pixabay" },
              { label: "Unsplash", value: "unsplash" },
              { label: "Europeana", value: "europeana" },
              { label: "Openverse", value: "openverse" },
              { label: "Wikimedia", value: "wikimedia" },
            ]}
          />
          <Segmented
            size="small"
            value={mediaTypeFilter}
            onChange={(val) => setMediaTypeFilter(val as MediaTypeFilter)}
            options={[
              { label: "Tous", value: "all" },
              { label: "Images", value: "image" },
              { label: "Vidéos", value: "video" },
            ]}
          />
        </Flex>

        {providerFilter !== "all" && !providerStatus[providerFilter] && (
          <Alert
            type="info"
            showIcon
            className="text-xs"
            title={`Clé serveur non configurée pour ${PROVIDER_LABELS[providerFilter].label}. Openverse et Wikimedia Commons restent immédiatement disponibles.`}
          />
        )}

        <Flex gap="small">
          <Input
            placeholder="Ex : Tour Eiffel, Parlement européen, transition énergétique..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onPressEnter={handleSearch}
            prefix={<SearchOutlined className="text-gray-400" />}
            size="middle"
          />
          <Button type="primary" onClick={handleSearch} loading={isSearching}>
            Rechercher
          </Button>
        </Flex>
      </div>

      {/* AI Visual Reconstruction (ComfyUI / Cloudflare Workers AI / Pollinations / Google AI Studio) */}
      <div className="mb-4 p-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 space-y-2">
        <Flex justify="space-between" align="center" wrap="wrap" gap="small">
          <Typography.Text strong className="text-xs text-amber-900 dark:text-amber-200">
            Reconstitution visuelle par IA (Illustration conceptuelle)
          </Typography.Text>
          <Flex gap={4} wrap="wrap">
            {(
              ["comfyui", "cloudflare-ai", "pollinations", "google-ai-studio"] as AiGeneratorId[]
            ).map((genId) => {
              const st = aiProviders[genId];
              const shortName =
                genId === "comfyui"
                  ? "ComfyUI"
                  : genId === "cloudflare-ai"
                    ? "Cloudflare"
                    : genId === "google-ai-studio"
                      ? "Google AI Studio"
                      : "Pollinations";
              const isReady = genId === "pollinations" ? st.configured : st.available;
              return (
                <Tag
                  key={genId}
                  color={isReady ? "gold" : "default"}
                  className="text-[10px] !mr-0"
                >
                  {shortName}
                  {genId === "comfyui"
                    ? st.available
                      ? " (prêt)"
                      : " (hors ligne)"
                    : st.configured
                      ? " (configuré)"
                      : genId === "pollinations"
                        ? " (sans clé / optionnelle)"
                        : " (clé requise)"}
                </Tag>
              );
            })}
          </Flex>
        </Flex>
        <div className="text-[11px] text-amber-800 dark:text-amber-300">
          Usage strictement réservé à l&apos;illustration conceptuelle : la mention « Reconstitution visuelle » est incrustée automatiquement et l&apos;image ne peut pas être certifiée comme photo documentaire.
        </div>
        <Select
          size="small"
          className="w-full"
          value={aiGenerator}
          onChange={(val) => setAiGenerator(val as AiGeneratorId)}
          options={[
            {
              value: "comfyui",
              label: `ComfyUI (Local)${aiProviders.comfyui.available ? " — prêt" : " — hors ligne"}`,
            },
            {
              value: "cloudflare-ai",
              label: `Cloudflare Workers AI${aiProviders["cloudflare-ai"].configured ? " — configuré" : " — clé requise"}`,
            },
            {
              value: "pollinations",
              label: `Pollinations AI${aiProviders.pollinations.configured ? " — configuré" : " — clé optionnelle"}`,
            },
            {
              value: "google-ai-studio",
              label: `Google AI Studio${aiProviders["google-ai-studio"].configured ? " — configuré" : " — clé requise"}`,
            },
          ]}
        />
        <Flex gap="small">
          <Input
            size="small"
            placeholder="Ex : schéma d'un câble sous-marin européen, style éditorial sobre..."
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            onPressEnter={() => void handleGenerateAi()}
            disabled={!canRunSelectedAiGenerator || isGeneratingAi}
          />
          <Button
            size="small"
            onClick={() => void handleGenerateAi()}
            loading={isGeneratingAi}
            disabled={!canRunSelectedAiGenerator}
          >
            Générer (IA)
          </Button>
        </Flex>
      </div>

      {/* Search Results */}
      {isSearching && (
        <div className="py-6 text-center">
          <Spin tip="Interrogation des bibliothèques média..." />
        </div>
      )}

      {!isSearching && hasSearched && searchResults.length === 0 && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="Aucun média trouvé pour cette recherche ou ce fournisseur."
          className="my-3"
        />
      )}

      {!isSearching && searchResults.length > 0 && (
        <div className="mb-4">
          <Typography.Text
            strong
            className="block mb-2 text-xs text-gray-500 uppercase tracking-wider"
          >
            Résultats ({searchResults.length}) :
          </Typography.Text>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-64 overflow-y-auto p-1 bg-gray-50 dark:bg-gray-800/50 rounded-lg">
            {searchResults.map((item, index) => {
              const prov = item.provider || "wikimedia";
              const provMeta = PROVIDER_LABELS[prov] || PROVIDER_LABELS.wikimedia;
              const editorialOk = item.editorialUseAllowed !== false;
              const linkUrl = item.sourceUrl || item.url;

              return (
                <div
                  key={`${prov}-${item.mediaId || item.id || index}`}
                  onClick={() => handleSelectMediaResult(item)}
                  className={`group relative cursor-pointer rounded overflow-hidden border transition-all shadow-2xs hover:shadow-sm bg-white dark:bg-gray-900 ${
                    editorialOk
                      ? "border-gray-200 dark:border-gray-700 hover:border-blue-500"
                      : "border-red-300 dark:border-red-800 hover:border-red-500"
                  }`}
                >
                  <div className="relative">
                    <img
                      src={item.thumbnail}
                      alt={item.title || item.description || "Média"}
                      className="w-full h-24 object-cover group-hover:scale-105 transition-transform duration-150"
                      loading="lazy"
                    />
                    <Tag
                      color={provMeta.color}
                      className="absolute top-1 left-1 text-[9px] px-1 py-0 leading-tight m-0"
                    >
                      {provMeta.label}
                    </Tag>
                    {item.type === "video" && (
                      <Tag
                        color="magenta"
                        className="absolute top-1 right-1 text-[9px] px-1 py-0 leading-tight m-0"
                      >
                        ▶ Vidéo
                      </Tag>
                    )}
                  </div>
                  <div className="p-1.5 space-y-1">
                    <div
                      className="text-[10px] font-semibold truncate text-gray-800 dark:text-gray-200"
                      title={item.title || item.description}
                    >
                      {item.title || item.description || "Média"}
                    </div>
                    <div
                      className="text-[9px] text-gray-500 truncate"
                      title={item.attribution}
                    >
                      {item.attribution}
                    </div>
                    <Flex justify="space-between" align="center" gap={4}>
                      <Tag
                        color={editorialOk ? "blue" : "error"}
                        className="text-[9px] px-1 py-0 leading-tight m-0 max-w-[115px] truncate"
                      >
                        {editorialOk ? item.license || "Libre" : `⚠️ ${item.license || "Restreint"}`}
                      </Tag>
                      {linkUrl && (
                        <a
                          href={linkUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          title="Voir la source d'origine"
                          className="text-[10px] text-blue-600 hover:underline inline-flex items-center"
                        >
                          <LinkOutlined />
                        </a>
                      )}
                    </Flex>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Media from original article */}
      {alternativeMedia.length > 0 && (
        <div>
          <Typography.Text
            strong
            className="block mb-2 text-xs text-gray-500 uppercase tracking-wider"
          >
            Médias de l&apos;article source :
          </Typography.Text>
          <Flex gap="small" wrap="wrap">
            {alternativeMedia.map((asset, idx) => {
              if (asset.type === "image") {
                return (
                  <img
                    key={idx}
                    src={asset.url}
                    alt={asset.description || "Photo de l'article"}
                    className="w-16 h-16 object-cover rounded cursor-pointer border-2 border-transparent hover:border-blue-500 transition-all shadow-xs"
                    onClick={() => {
                      onSelectMedia(asset);
                      onValidateLicense?.(Boolean(asset.licenseValidated));
                    }}
                  />
                );
              }
              if (asset.type === "video") {
                return (
                  <div
                    key={idx}
                    className="w-16 h-16 bg-gray-900 rounded cursor-pointer border-2 border-transparent hover:border-blue-500 flex flex-col items-center justify-center text-white text-[10px] p-1 text-center"
                    onClick={() => {
                      onSelectMedia(asset);
                      onValidateLicense?.(Boolean(asset.licenseValidated));
                    }}
                  >
                    <span>▶ Vidéo</span>
                  </div>
                );
              }
              return (
                <div
                  key={idx}
                  className="w-16 h-16 bg-blue-100 dark:bg-blue-900 rounded cursor-pointer border-2 border-transparent hover:border-blue-500 flex items-center justify-center text-blue-700 dark:text-blue-200 text-[10px] font-semibold"
                  onClick={() => {
                    onSelectMedia(asset);
                    onValidateLicense?.(true);
                  }}
                >
                  📍 Carte
                </div>
              );
            })}
          </Flex>
        </div>
      )}
    </div>
  );
};

export default ReplaceMedia;
