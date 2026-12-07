import React, { useEffect, useMemo, useState } from "react";
import type {
  AiImageCandidate,
  AspectRatioPreset,
  ImageBrief,
  ImageFitCheck,
  ImageStylePreset,
  MediaAssetType,
  MediaOrientation,
  SegmentType,
  Tab,
} from "@/types";
import { useGlobalState } from "@/state/globalState";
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
  ReloadOutlined,
  BulbOutlined,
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
  verifyCachedAiMediaSidecar,
} from "@/services/mediaService";
import {
  appendAiImageCandidate,
  buildMediaRightsAuditEntry,
  hasKnownVerifiedLicense,
  isAiReconstructionMedia,
  isFreeEditorialProviderLicense,
} from "@/lib/renderedMedia";
import {
  applyPhotorealisticEditorialReconstructionPreset,
  EDITORIAL_ILLUSTRATION_PRESET,
  generateImageBriefFromSegment,
  getActiveSegmentText,
  MANDATORY_RECONSTRUCTION_DISCLOSURE,
  normalizeNarrationForImageBrief,
  PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET,
  resolveReconstructionPresetPair,
} from "@/lib/imageBriefGenerator";
import {
  detectNamedPersonLikenessRisk,
  evaluateImageFit,
} from "@/lib/imageFitScoring";
import { fr } from "@/lib/i18n";
import { saveRightsAuditRecord } from "@/lib/indexedDbStorage";

type ProviderFilter = "all" | Exclude<MediaProviderId, "generated">;
type MediaTypeFilter = "all" | "image" | "video";
type AcquisitionTab = "stock" | "ai";
type AiTypeLabel = "Illustration générée par IA" | "Reconstitution visuelle";

const PROVIDER_LABELS: Record<MediaProviderId, { label: string; color: string }> = {
  pixabay: { label: "Pixabay", color: "green" },
  unsplash: { label: "Unsplash", color: "geekblue" },
  europeana: { label: "Europeana", color: "purple" },
  openverse: { label: "Openverse", color: "cyan" },
  wikimedia: { label: "Wikimedia", color: "blue" },
  generated: { label: "Génération IA", color: "gold" },
};

interface Props {
  alternativeMedia?: MediaAssetType[];
  currentMedia?: MediaAssetType;
  onSelectMedia: (asset: MediaAssetType) => void;
  onValidateLicense?: (validated: boolean) => void;
  segment?: SegmentType;
  tab?: Tab;
  onUpdateAiCandidates?: (candidates: AiImageCandidate[]) => void;
  defaultOrientation?: MediaOrientation;
  defaultAspectRatio?: AspectRatioPreset;
}

export const ReplaceMedia: React.FC<Props> = ({
  alternativeMedia = [],
  currentMedia,
  onSelectMedia,
  onValidateLicense,
  segment,
  tab,
  onUpdateAiCandidates,
  defaultOrientation,
  defaultAspectRatio,
}) => {
  const globalExportType = useGlobalState((s) => s.config?.config?.exportDefaults?.exportType);
  const currentIsAiReconstruction = isAiReconstructionMedia(currentMedia);
  const [activeTab, setActiveTab] = useState<AcquisitionTab>(
    currentIsAiReconstruction ? "ai" : "stock"
  );

  // Stock media state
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

  // AI generation & preview state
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
    azure_mai: {
      configured: false,
      available: false,
      label: "Microsoft Foundry (MAI-Image-2.6-Flash)",
    },
  });
  const [aiGenerator, setAiGenerator] = useState<AiGeneratorId>("pollinations");
  const [aiTypeLabel, setAiTypeLabel] = useState<AiTypeLabel>(() =>
    currentMedia && "aiTypeLabel" in currentMedia && currentMedia.aiTypeLabel
      ? currentMedia.aiTypeLabel
      : "Reconstitution visuelle"
  );
  const [aiStylePreset, setAiStylePreset] = useState<ImageStylePreset>(() => {
    const initialLabel =
      currentMedia && "aiTypeLabel" in currentMedia && currentMedia.aiTypeLabel
        ? currentMedia.aiTypeLabel
        : "Reconstitution visuelle";
    if (initialLabel !== "Reconstitution visuelle") {
      return "editorial_illustration";
    }
    if (currentMedia && "stylePreset" in currentMedia && currentMedia.stylePreset) {
      return currentMedia.stylePreset;
    }
    return segment?.imageBrief?.stylePreset || "editorial_illustration";
  });
  const presetPair = useMemo(
    () =>
      resolveReconstructionPresetPair({
        aiTypeLabel,
        requestedStylePreset: aiStylePreset,
      }),
    [aiTypeLabel, aiStylePreset]
  );
  const [aiBrief, setAiBrief] = useState<ImageBrief | null>(
    () => segment?.imageBrief || null
  );
  const [aiAspectRatio, setAiAspectRatio] = useState<AspectRatioPreset>(() => {
    if (defaultAspectRatio === "16:9" || defaultOrientation === "landscape") return "16:9";
    if (defaultAspectRatio === "9:16" || defaultOrientation === "portrait") return "9:16";
    if (segment?.imageBrief?.aspectRatio === "16:9") return "16:9";
    if (globalExportType === "Horizontal") return "16:9";
    return "9:16";
  });
  const aiOrientation: MediaOrientation = aiAspectRatio === "16:9" ? "landscape" : "portrait";
  const targetWidth = aiAspectRatio === "16:9" ? 1920 : 1080;
  const targetHeight = aiAspectRatio === "16:9" ? 1080 : 1920;

  const [briefBlocker, setBriefBlocker] = useState<string | null>(null);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiSeed, setAiSeed] = useState<number>(() =>
    Math.floor(100000 + Math.random() * 899999)
  );
  const [rejectionReason, setRejectionReason] = useState("");
  const [isGeneratingAi, setIsGeneratingAi] = useState(false);
  const [isVerifyingSidecar, setIsVerifyingSidecar] = useState(false);

  const [candidates, setCandidates] = useState<AiImageCandidate[]>(
    () => segment?.aiCandidates || []
  );
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(() => {
    const existing = segment?.aiCandidates || [];
    if (existing.length > 0) {
      return existing[existing.length - 1].id;
    }
    return null;
  });

  useEffect(() => {
    setCandidates(segment?.aiCandidates || []);
  }, [segment?.aiCandidates]);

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
      } else if (providers.azure_mai?.available) {
        setAiGenerator("azure_mai");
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

  const activeNarrationText = useMemo(() => {
    if (!segment) return "";
    return getActiveSegmentText(segment);
  }, [segment]);

  const normalizedNarrationPreview = useMemo(() => {
    return normalizeNarrationForImageBrief(activeNarrationText);
  }, [activeNarrationText]);

  useEffect(() => {
    if (!segment || aiPrompt.trim()) return;
    try {
      const brief = generateImageBriefFromSegment({
        segment,
        tab,
        requireReadyDossier: false,
        visualIntent: presetPair.visualIntent,
        stylePreset: presetPair.stylePreset,
        aspectRatio: aiAspectRatio,
        orientation: aiOrientation,
      });
      setAiBrief(brief);
      setAiPrompt(brief.scenePrompt);
    } catch {
      // narration may be empty initially or rejected under strict likeness rules
    }
  }, [segment, tab, aiPrompt, presetPair.visualIntent, presetPair.stylePreset, aiAspectRatio, aiOrientation]);

  const activeCandidate = useMemo(() => {
    if (candidates.length === 0) return null;
    return (
      candidates.find((c) => c.id === selectedCandidateId) ||
      candidates[candidates.length - 1]
    );
  }, [candidates, selectedCandidateId]);

  const commitCandidates = (nextCandidates: AiImageCandidate[]) => {
    setCandidates(nextCandidates);
    onUpdateAiCandidates?.(nextCandidates);
  };

  const applyPresetToCurrentBrief = (
    nextLabel: AiTypeLabel,
    nextStylePreset: ImageStylePreset,
    overrideRatio?: AspectRatioPreset
  ) => {
    const ratioToUse = overrideRatio || aiAspectRatio;
    const orientationToUse: MediaOrientation = ratioToUse === "16:9" ? "landscape" : "portrait";
    const resolved = resolveReconstructionPresetPair({
      aiTypeLabel: nextLabel,
      requestedStylePreset: nextStylePreset,
    });
    if (!segment && !aiBrief) return;

    try {
      let nextBrief: ImageBrief | null = null;
      if (resolved.stylePreset === "photorealistic_editorial_reconstruction") {
        const sourceBrief =
          aiBrief ||
          (segment
            ? generateImageBriefFromSegment({
                segment,
                tab,
                requireReadyDossier: false,
                visualIntent: "reconstitution",
                aspectRatio: ratioToUse,
                orientation: orientationToUse,
              })
            : null);
        if (sourceBrief) {
          nextBrief = applyPhotorealisticEditorialReconstructionPreset(sourceBrief, {
            visualIntent: "reconstitution",
            aspectRatio: ratioToUse,
            orientation: orientationToUse,
          });
        }
      } else if (segment) {
        nextBrief = generateImageBriefFromSegment({
          segment,
          tab,
          requireReadyDossier: false,
          visualIntent: resolved.visualIntent,
          stylePreset: "editorial_illustration",
          aspectRatio: ratioToUse,
          orientation: orientationToUse,
        });
      }

      if (nextBrief) {
        setBriefBlocker(null);
        setAiBrief(nextBrief);
        setAiPrompt(nextBrief.scenePrompt);
      }
    } catch (err) {
      const reason =
        err instanceof Error
          ? err.message
          : "Impossible d'appliquer le style photoréaliste à ce brief.";
      setBriefBlocker(reason);
      message.warning(reason);
    }
  };

  const handlePrefillBrief = () => {
    if (!segment) {
      message.warning("Aucune séquence active pour extraire un brief.");
      return;
    }
    try {
      const brief = generateImageBriefFromSegment({
        segment,
        tab,
        requireReadyDossier: Boolean(tab?.youtubeDossier),
        visualIntent: presetPair.visualIntent,
        stylePreset: presetPair.stylePreset,
        aspectRatio: aiAspectRatio,
        orientation: aiOrientation,
      });
      setBriefBlocker(null);
      setAiBrief(brief);
      setAiPrompt(brief.scenePrompt);
      message.success(
        presetPair.stylePreset === "photorealistic_editorial_reconstruction"
          ? `Brief photoréaliste ${aiAspectRatio} généré avec mention « ${MANDATORY_RECONSTRUCTION_DISCLOSURE} ».`
          : `Brief visuel ${aiAspectRatio} généré à partir du script et des faits vérifiés.`
      );
    } catch (err) {
      const reason =
        err instanceof Error
          ? err.message
          : "Dossier ou narration insuffisante pour le brief.";
      setBriefBlocker(reason);
      message.warning(reason);
    }
  };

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

  const buildAssetFromMediaResult = (
    item: MediaResult,
    overrideTypeLabel?: AiTypeLabel
  ): MediaAssetType => {
    const provider: MediaProviderId = item.provider || "wikimedia";
    const providerDisplay = PROVIDER_LABELS[provider]?.label || item.source || "Média libre";
    const mediaId = String(item.mediaId || item.id || item.url);
    const sourceUrl = item.sourceUrl || item.url;
    const editorialUseAllowed = item.editorialUseAllowed !== false;
    const isAiRec = provider === "generated" || item.provenance === "AI_RECONSTRUCTION";
    const resolvedAiLabel = overrideTypeLabel || item.aiTypeLabel || aiTypeLabel;
    const verifiedEditorialLicense =
      !isAiRec &&
      editorialUseAllowed &&
      hasKnownVerifiedLicense(item.license) &&
      isFreeEditorialProviderLicense(item.license) &&
      Boolean(item.licenseUrl?.trim());

    if (item.type === "video") {
      const vidAsset: MediaAssetType = {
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
              aiTypeLabel: resolvedAiLabel,
            }
          : {}),
        mediaId,
        sourceUrl,
        ...(item.localPath ? { localPath: item.localPath } : {}),
        editorialUseAllowed,
        ...(typeof item.fitScore === "number" ? { fitScore: item.fitScore } : {}),
        ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
        ...(item.capturedAt ? { capturedAt: item.capturedAt } : {}),
        ...(item.retrievedAt ? { retrievedAt: item.retrievedAt } : {}),
        ...(Array.isArray(item.tags) && item.tags.length > 0 ? { tags: item.tags } : {}),
        ...(item.locationHint ? { locationHint: item.locationHint } : {}),
        ...(item.mediaCategory ? { mediaCategory: item.mediaCategory } : {}),
        ...(item.mediaEvaluation ? { mediaEvaluation: item.mediaEvaluation } : {}),
        videoAsset: {
          id: `vid-${provider}-${Date.now()}`,
          title: item.title || `Vidéo ${providerDisplay}`,
          duration: item.duration || 10,
          streamUrls: { mp4: item.url },
        },
      };
      return vidAsset;
    }

    let imgAsset: MediaAssetType = {
      type: "image",
      url: item.url,
      byline: item.author,
      author: item.author,
      description: item.title || item.description,
      license: isAiRec
        ? item.license || `${resolvedAiLabel} (${item.aiGeneratorProvider || "IA"})`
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
            aiTypeLabel: resolvedAiLabel,
            ...(item.disclosureLabel ? { disclosureLabel: item.disclosureLabel } : {}),
            ...(item.stylePreset ? { stylePreset: item.stylePreset } : {}),
            ...(item.provenanceSidecarUrl
              ? { provenanceSidecarUrl: item.provenanceSidecarUrl }
              : {}),
            ...(item.imageSha256 ? { imageSha256: item.imageSha256 } : {}),
            ...(item.sidecarImageSha256
              ? { sidecarImageSha256: item.sidecarImageSha256 }
              : {}),
            ...(item.promptSummary ? { promptSummary: item.promptSummary } : {}),
            ...(item.aiGeneratorProvider
              ? { aiGeneratorProvider: item.aiGeneratorProvider }
              : {}),
          }
        : {}),
      mediaId,
      sourceUrl,
      ...(item.localPath ? { localPath: item.localPath } : {}),
      editorialUseAllowed,
      ...(typeof item.fitScore === "number" ? { fitScore: item.fitScore } : {}),
      ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
      ...(item.capturedAt ? { capturedAt: item.capturedAt } : {}),
      ...(item.retrievedAt ? { retrievedAt: item.retrievedAt } : {}),
      ...(Array.isArray(item.tags) && item.tags.length > 0 ? { tags: item.tags } : {}),
      ...(item.locationHint ? { locationHint: item.locationHint } : {}),
      ...(item.mediaCategory ? { mediaCategory: item.mediaCategory } : {}),
      ...(item.mediaEvaluation ? { mediaEvaluation: item.mediaEvaluation } : {}),
      imageAsset: {
        id: `img-${provider}-${Date.now()}`,
        size: { width: item.width || 1200, height: item.height || 800 },
      },
    };

    if (verifiedEditorialLicense) {
      const audit = buildMediaRightsAuditEntry(imgAsset, `${providerDisplay} (Licence vérifiée)`);
      imgAsset = {
        ...imgAsset,
        rightsAudit: audit,
      };
      void saveRightsAuditRecord(audit);
    }

    return imgAsset;
  };

  const handleSelectMediaResult = (item: MediaResult) => {
    const asset = buildAssetFromMediaResult(item);
    const provider: MediaProviderId = item.provider || "wikimedia";
    const providerDisplay = PROVIDER_LABELS[provider]?.label || item.source || "Média libre";
    const editorialUseAllowed = item.editorialUseAllowed !== false;
    const isAiRec = provider === "generated" || item.provenance === "AI_RECONSTRUCTION";

    if (provider === "unsplash" && item.downloadLocation) {
      void trackUnsplashDownload(item.downloadLocation);
    }

    onSelectMedia(asset);
    onValidateLicense?.(Boolean(asset.licenseValidated));

    if (isAiRec) {
      message.info(
        `Visuel IA sélectionné (« ${aiTypeLabel} ») : la mention réglementaire sera incrustée sur la vidéo.`
      );
    } else if (!editorialUseAllowed) {
      message.warning(
        `Ce média (${providerDisplay}) comporte une restriction éditoriale (${item.license || "droits réservés"}) : export bloqué.`
      );
    } else if (asset.licenseValidated) {
      message.success(`Média ${providerDisplay} sélectionné (${item.license})`);
    } else {
      message.warning(
        "Média sélectionné, mais sa licence est absente ou non vérifiée : validation manuelle requise."
      );
    }
  };

  const selectedAiStatus = aiProviders[aiGenerator];
  const canRunSelectedAiGenerator = Boolean(selectedAiStatus?.available);

  const runAiGeneration = async (promptToUse: string, seedToUse: number, reasonNote?: string) => {
    setIsGeneratingAi(true);
    try {
      const res = await generateAiReconstruction({
        prompt: promptToUse,
        provider: aiGenerator,
        width: targetWidth,
        height: targetHeight,
        aspectRatio: aiAspectRatio,
        orientation: aiOrientation,
        seed: seedToUse,
      });
      if (!res.ok || !res.item) {
        message.error(
          res.error ||
            `La génération via ${selectedAiStatus?.label || aiGenerator} a échoué.`
        );
        return;
      }

      const fitCheck: ImageFitCheck = evaluateImageFit(
        {
          prompt: promptToUse,
          title: res.item.title,
          description: res.item.description,
          attribution: res.item.attribution,
          url: res.item.url,
          width: res.item.width || targetWidth,
          height: res.item.height || targetHeight,
          isAiGenerated: true,
          stylePreset: presetPair.stylePreset,
          visualIntent: presetPair.visualIntent,
        },
        {
          segmentText: activeNarrationText || segment?.text,
          articleTitle: tab?.manuscript?.meta?.title || tab?.originalArticle?.title,
          orientation: aiOrientation,
          aspectRatio: aiAspectRatio,
          stylePreset: presetPair.stylePreset,
          visualIntent: presetPair.visualIntent,
        }
      );

      const nextCandidate: AiImageCandidate = {
        id: String(res.item.mediaId || res.item.id || `cand-${Date.now()}`),
        url: res.item.url,
        provenanceSidecarUrl:
          res.item.provenanceSidecarUrl || `${res.item.url}.meta.json`,
        imageSha256: res.item.imageSha256 || "",
        sidecarImageSha256: undefined,
        sidecarVerified: false,
        provider: res.item.aiGeneratorProvider || aiGenerator,
        prompt: promptToUse,
        seed: res.item.seed ?? seedToUse,
        width: res.item.width || targetWidth,
        height: res.item.height || targetHeight,
        aiTypeLabel: presetPair.aiTypeLabel,
        stylePreset: presetPair.stylePreset,
        disclosureLabel: presetPair.disclosureLabel,
        visualStatus: presetPair.initialVisualStatus,
        fitCheck,
        createdAt: new Date().toISOString(),
      };

      let updatedList = candidates;
      if (reasonNote && activeCandidate) {
        updatedList = updatedList.map((c) =>
          c.id === activeCandidate.id
            ? {
                ...c,
                visualStatus: "rejected",
                rejectionReason: reasonNote,
              }
            : c
        );
      }
      const nextList = appendAiImageCandidate(updatedList, nextCandidate, 4);
      commitCandidates(nextList);
      setSelectedCandidateId(nextCandidate.id);

      if (fitCheck.blocked) {
        message.warning(
          "Visuel généré avec risque trompeur élevé : vérifiez les alertes et régénérez si nécessaire."
        );
      } else if (fitCheck.needsReview) {
        message.info(
          `Visuel généré (pertinence ${fitCheck.overallFit}/100) — vérifiez l'aperçu puis validez le sidecar SHA-256.`
        );
      } else {
        message.success(
          "Visuel IA généré. Cliquez sur « Valider ce visuel IA » pour vérifier son sidecar et l'appliquer."
        );
      }
    } finally {
      setIsGeneratingAi(false);
    }
  };

  const handleGenerateAi = async () => {
    const cleanPrompt = aiPrompt.trim();
    if (!cleanPrompt) {
      message.warning("Décrivez la scène à illustrer ou utilisez le préremplissage depuis le script.");
      return;
    }
    if (presetPair.stylePreset === "photorealistic_editorial_reconstruction") {
      const likenessCheck = detectNamedPersonLikenessRisk(cleanPrompt, {
        checkCapitalizedNames: true,
      });
      if (likenessCheck.flagged) {
        const msg =
          likenessCheck.reason ||
          "Génération bloquée : ressemblance photoréaliste d'une personne réelle nommée interdite.";
        setBriefBlocker(msg);
        message.error(msg);
        return;
      }
    }
    await runAiGeneration(cleanPrompt, aiSeed);
  };

  const handleRegenerateAi = async () => {
    const cleanReason = rejectionReason.trim();
    if (!cleanReason) {
      message.warning(
        "Indiquez une raison de rejet ou d'ajustement avant de régénérer avec un nouveau seed."
      );
      return;
    }
    const cleanPrompt = aiPrompt.trim();
    if (!cleanPrompt) {
      message.warning("Le prompt visuel ne peut pas être vide.");
      return;
    }
    const nextSeed = Math.floor(100000 + Math.random() * 899999);
    const refinedPrompt = `${cleanPrompt}. Ajustement éditorial : ${cleanReason}`;
    setAiSeed(nextSeed);
    setAiPrompt(refinedPrompt);
    setRejectionReason("");
    await runAiGeneration(refinedPrompt, nextSeed, cleanReason);
  };

  const handleValidateCandidateSidecar = async (candidate: AiImageCandidate) => {
    if (!candidate.provenanceSidecarUrl) {
      message.error("URL de sidecar .meta.json manquante sur ce candidat.");
      return;
    }
    setIsVerifyingSidecar(true);
    try {
      const check = await verifyCachedAiMediaSidecar(
        candidate.provenanceSidecarUrl,
        candidate.imageSha256 || undefined
      );
      if (!check.ok || !check.imageSha256) {
        message.error(
          check.error || "Échec de vérification d'intégrité SHA-256 du visuel IA."
        );
        return;
      }

      const resolvedStylePreset = candidate.stylePreset || presetPair.stylePreset;
      const resolvedAiTypeLabel =
        resolvedStylePreset === "photorealistic_editorial_reconstruction"
          ? "Reconstitution visuelle"
          : candidate.aiTypeLabel || aiTypeLabel;
      const resolvedDisclosureLabel =
        resolvedStylePreset === "photorealistic_editorial_reconstruction"
          ? MANDATORY_RECONSTRUCTION_DISCLOSURE
          : candidate.disclosureLabel || resolvedAiTypeLabel;

      const verifiedCandidate: AiImageCandidate = {
        ...candidate,
        imageSha256: candidate.imageSha256 || check.imageSha256,
        sidecarImageSha256: check.imageSha256,
        sidecarVerified: true,
        aiTypeLabel: resolvedAiTypeLabel,
        stylePreset: resolvedStylePreset,
        disclosureLabel: resolvedDisclosureLabel,
        visualStatus: "approved",
      };
      const nextList = candidates.map((c) =>
        c.id === candidate.id ? verifiedCandidate : c
      );
      commitCandidates(nextList);
      message.success(
        `Sidecar SHA-256 vérifié (${check.imageSha256.slice(0, 12)}…) et visuel IA approuvé.`
      );
    } finally {
      setIsVerifyingSidecar(false);
    }
  };

  const handleApplyCandidate = (candidate: AiImageCandidate) => {
    if (candidate.fitCheck?.blocked) {
      message.error(
        "Application bloquée : le score de risque trompeur est critique (>= 60). Régénérez ce visuel."
      );
      return;
    }
    if (
      candidate.visualStatus !== "approved" ||
      !candidate.sidecarVerified ||
      !candidate.sidecarImageSha256
    ) {
      message.warning(
        "Validez d'abord le sidecar SHA-256 via « Valider ce visuel IA » avant d'appliquer."
      );
      return;
    }

    const resolvedStylePreset = candidate.stylePreset || presetPair.stylePreset;
    const effectiveAiTypeLabel: AiTypeLabel =
      resolvedStylePreset === "photorealistic_editorial_reconstruction"
        ? "Reconstitution visuelle"
        : candidate.aiTypeLabel || aiTypeLabel;
    const effectiveDisclosure =
      resolvedStylePreset === "photorealistic_editorial_reconstruction"
        ? MANDATORY_RECONSTRUCTION_DISCLOSURE
        : candidate.disclosureLabel || effectiveAiTypeLabel;

    const mediaItem: MediaResult = {
      id: candidate.id,
      mediaId: candidate.id,
      provider: "generated",
      provenance: "AI_RECONSTRUCTION",
      generatedByAi: true,
      visualStatus: "approved",
      type: "image",
      mediaType: "image",
      url: candidate.url,
      thumbnail: candidate.url,
      author: `${candidate.provider} (IA)`,
      width: candidate.width,
      height: candidate.height,
      license: `${effectiveDisclosure} (${candidate.provider})`,
      licenseUrl: "",
      source: candidate.provider,
      sourceUrl: candidate.url,
      attribution: `ⓘ ${effectiveDisclosure} · ${candidate.provider}`,
      editorialUseAllowed: true,
      title: `${effectiveDisclosure} : ${candidate.prompt.slice(0, 72)}`,
      description: candidate.prompt,
      provenanceSidecarUrl: candidate.provenanceSidecarUrl,
      imageSha256: candidate.imageSha256,
      sidecarImageSha256: candidate.sidecarImageSha256,
      aiTypeLabel: effectiveAiTypeLabel,
      disclosureLabel: effectiveDisclosure,
      stylePreset: resolvedStylePreset,
      promptSummary: candidate.prompt,
      aiGeneratorProvider: candidate.provider,
      seed: candidate.seed,
    };

    const asset = buildAssetFromMediaResult(mediaItem, effectiveAiTypeLabel);
    onSelectMedia(asset);
    onValidateLicense?.(false);
    message.success(`Visuel IA appliqué à la séquence (${effectiveDisclosure}).`);
  };

  const currentEditorialDisallowed = Boolean(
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
    <div className="mt-4 pt-4 border-t border-gray-200 dark:border-gray-700 space-y-4">
      <Alert
        type="warning"
        showIcon
        icon={<WarningOutlined />}
        title="Droit à l'image & Conformité RGPD"
        description="Si le média contient des visages identifiables ou des plaques d'immatriculation sans consentement exprès, veillez à flouter les zones sensibles avant l'exportation."
        className="text-xs"
      />

      {currentMedia && (
        <div className="p-3 bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-lg">
          <Flex justify="space-between" align="center" className="mb-1" wrap="wrap" gap={6}>
            <Typography.Text
              strong
              className="text-xs uppercase tracking-wider text-blue-900 dark:text-blue-300 flex items-center gap-1"
            >
              <SafetyCertificateOutlined /> Carte de Droits d&apos;Auteur
            </Typography.Text>
            {currentIsAiReconstruction ? (
              <Tag
                color={
                  "visualStatus" in currentMedia && currentMedia.visualStatus === "approved"
                    ? "success"
                    : "visualStatus" in currentMedia && currentMedia.visualStatus === "rejected"
                      ? "error"
                      : "warning"
                }
                className="text-[11px] font-semibold"
              >
                ⓘ{" "}
                {"aiTypeLabel" in currentMedia && currentMedia.aiTypeLabel
                  ? currentMedia.aiTypeLabel
                  : "Reconstitution visuelle"}{" "}
                ·{" "}
                {"visualStatus" in currentMedia && currentMedia.visualStatus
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

      <Flex justify="space-between" align="center" wrap="wrap" gap="small">
        <Segmented
          value={activeTab}
          onChange={(val) => setActiveTab(val as AcquisitionTab)}
          options={[
            { label: "Médias libres & Archives", value: "stock" },
            { label: "Génération IA (P1-G)", value: "ai" },
          ]}
        />
        {candidates.length > 0 && (
          <Tag color="gold" className="!mr-0 text-[11px] tabular-nums">
            {candidates.length} / 4 candidat(s) IA
          </Tag>
        )}
      </Flex>

      {activeTab === "stock" ? (
        <div className="space-y-4">
          <div className="space-y-2.5">
            <Flex justify="space-between" align="center" wrap="wrap" gap="small">
              <Typography.Text strong className="text-xs text-gray-700 dark:text-gray-300">
                Rechercher des médias libres et archives éditoriales :
              </Typography.Text>
              <Flex gap={4} wrap="wrap">
                {(
                  ["pixabay", "unsplash", "europeana", "openverse", "wikimedia"] as Exclude<
                    MediaProviderId,
                    "generated"
                  >[]
                ).map((prov) => (
                  <Tag
                    key={prov}
                    color={providerStatus[prov] ? PROVIDER_LABELS[prov].color : "default"}
                    className="text-[10px] !mr-0"
                  >
                    {PROVIDER_LABELS[prov].label}
                    {!providerStatus[prov] ? " (clé requise)" : ""}
                  </Tag>
                ))}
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
                onPressEnter={() => void handleSearch()}
                prefix={<SearchOutlined className="text-gray-400" />}
                size="middle"
              />
              <Button type="primary" onClick={() => void handleSearch()} loading={isSearching}>
                Rechercher
              </Button>
            </Flex>
          </div>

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
            <div>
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
      ) : (
        <div className="space-y-3">
          {/* Provider availability & AI Type Selector */}
          <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 space-y-2.5">
            <Flex justify="space-between" align="center" wrap="wrap" gap="small">
              <Flex align="center" gap="small" wrap="wrap">
                <Typography.Text strong className="text-xs text-amber-900 dark:text-amber-200">
                  Atelier de génération IA éditoriale ({aiAspectRatio})
                </Typography.Text>
                <Segmented
                  size="small"
                  value={aiAspectRatio}
                  onChange={(val) => {
                    const nextRatio = val as AspectRatioPreset;
                    setAiAspectRatio(nextRatio);
                    applyPresetToCurrentBrief(aiTypeLabel, presetPair.stylePreset, nextRatio);
                  }}
                  options={[
                    { label: "9:16 Vertical", value: "9:16" },
                    { label: "16:9 Horizontal", value: "16:9" },
                  ]}
                />
              </Flex>
              <Flex gap={4} wrap="wrap">
                {(
                  [
                    "comfyui",
                    "cloudflare-ai",
                    "pollinations",
                    "google-ai-studio",
                    "azure_mai",
                  ] as AiGeneratorId[]
                ).map((genId) => {
                  const st = aiProviders[genId];
                  const shortName =
                    genId === "comfyui"
                      ? "ComfyUI"
                      : genId === "cloudflare-ai"
                        ? "Cloudflare"
                        : genId === "google-ai-studio"
                          ? "Google AI Studio"
                          : genId === "azure_mai"
                            ? "Microsoft Foundry"
                            : "Pollinations";
                  const isReady = genId === "pollinations" ? st.configured : st.available;
                  return (
                    <Tag
                      key={genId}
                      color={isReady ? "gold" : "default"}
                      className="text-[10px] !mr-0"
                    >
                      {shortName}
                    </Tag>
                  );
                })}
              </Flex>
            </Flex>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <Typography.Text className="text-[11px] text-gray-600 dark:text-gray-300 block mb-1">
                  Générateur IA :
                </Typography.Text>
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
                    {
                      value: "azure_mai",
                      label: `Microsoft Foundry (MAI-Image)${aiProviders.azure_mai.configured ? " — configuré" : " — clé requise"}`,
                    },
                  ]}
                />
              </div>
              <div>
                <Typography.Text className="text-[11px] text-gray-600 dark:text-gray-300 block mb-1">
                  Mention réglementaire incrustée :
                </Typography.Text>
                <Select
                  size="small"
                  className="w-full"
                  value={aiTypeLabel}
                  onChange={(val: AiTypeLabel) => {
                    setAiTypeLabel(val);
                    const nextStyle: ImageStylePreset =
                      val === "Reconstitution visuelle"
                        ? aiStylePreset
                        : "editorial_illustration";
                    if (val !== "Reconstitution visuelle") {
                      setAiStylePreset("editorial_illustration");
                    }
                    applyPresetToCurrentBrief(val, nextStyle);
                  }}
                  options={[
                    {
                      value: "Reconstitution visuelle",
                      label: "Reconstitution visuelle",
                    },
                    {
                      value: "Illustration générée par IA",
                      label: "Illustration générée par IA",
                    },
                  ]}
                />
              </div>
            </div>

            {aiTypeLabel === "Reconstitution visuelle" && (
              <div className="space-y-1.5">
                <Typography.Text className="text-[11px] text-gray-600 dark:text-gray-300 block">
                  Style de reconstitution visuelle :
                </Typography.Text>
                <Select
                  size="small"
                  className="w-full"
                  value={presetPair.stylePreset}
                  onChange={(val: ImageStylePreset) => {
                    setAiStylePreset(val);
                    applyPresetToCurrentBrief("Reconstitution visuelle", val);
                  }}
                  options={[
                    {
                      value: "editorial_illustration",
                      label: EDITORIAL_ILLUSTRATION_PRESET.labelFr,
                    },
                    {
                      value: "photorealistic_editorial_reconstruction",
                      label: PHOTOREALISTIC_EDITORIAL_RECONSTRUCTION_PRESET.labelFr,
                    },
                  ]}
                />
                {presetPair.stylePreset === "photorealistic_editorial_reconstruction" && (
                  <Alert
                    type="info"
                    showIcon
                    className="text-[11px]"
                    title={`Mention obligatoire associée : « ${MANDATORY_RECONSTRUCTION_DISCLOSURE} »`}
                    description={`Cadrage ${aiAspectRatio} avec zone de sécurité inférieure (${aiAspectRatio === "16:9" ? "20 %" : "25 %"}) pour sous-titres. Le visuel reste en attente de validation humaine (pending_review) jusqu'au clic sur « Valider ce visuel IA ».`}
                  />
                )}
              </div>
            )}

            {normalizedNarrationPreview && (
              <div className="p-2 rounded bg-white/80 dark:bg-gray-900/60 border border-amber-200/80 dark:border-amber-800/60 text-[11px]">
                <Flex justify="space-between" align="center" gap="small" wrap="wrap">
                  <Typography.Text strong className="text-[11px]">
                    Narration normalisée du segment :
                  </Typography.Text>
                  <Button
                    size="small"
                    type="link"
                    icon={<BulbOutlined />}
                    onClick={handlePrefillBrief}
                    className="p-0 h-auto text-[11px]"
                  >
                    Préremplir le brief depuis le script
                  </Button>
                </Flex>
                <div className="text-gray-700 dark:text-gray-300 mt-0.5">
                  {aiBrief?.normalizedNarration || normalizedNarrationPreview}
                </div>
              </div>
            )}

            {briefBlocker && (
              <Alert type="warning" showIcon title={briefBlocker} className="text-xs" />
            )}

            <Input.TextArea
              rows={2}
              size="small"
              placeholder="Décrivez le visuel souhaité (aucun texte ou logo dans l'image)..."
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              disabled={isGeneratingAi}
            />

            <Flex justify="space-between" align="center" wrap="wrap" gap="small">
              <Tag className="!mr-0 text-[11px] font-mono tabular-nums">
                Seed : {aiSeed}
              </Tag>
              <Button
                type="primary"
                size="small"
                onClick={() => void handleGenerateAi()}
                loading={isGeneratingAi}
                disabled={!canRunSelectedAiGenerator}
              >
                Générer l&apos;image IA
              </Button>
            </Flex>
          </div>

          {/* Active candidate preview, fit score, sidecar validation, regeneration */}
          {activeCandidate && (
            <div className="p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 space-y-3">
              <Flex gap="middle" align="start" wrap="wrap">
                <div
                  className={`relative rounded overflow-hidden border border-gray-200 dark:border-gray-700 bg-gray-100 shrink-0 ${
                    (activeCandidate.width &&
                    activeCandidate.height &&
                    activeCandidate.width > activeCandidate.height) ||
                    (!activeCandidate.width && aiAspectRatio === "16:9")
                      ? "w-44 aspect-video"
                      : "w-28 aspect-[9/16]"
                  }`}
                >
                  <img
                    src={activeCandidate.url}
                    alt="Aperçu candidat IA"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute bottom-1 left-1 right-1 px-1 py-0.5 bg-black/75 text-white text-[9px] rounded text-center truncate">
                    ⓘ {activeCandidate.disclosureLabel || aiTypeLabel}
                  </div>
                </div>

                <div className="flex-1 min-w-[220px] space-y-2 text-xs">
                  <Flex wrap="wrap" gap={6} align="center">
                    <Tag
                      color={activeCandidate.sidecarVerified ? "success" : "warning"}
                      className="!mr-0 text-[11px]"
                    >
                      {activeCandidate.sidecarVerified
                        ? "Sidecar SHA-256 vérifié"
                        : "Sidecar non vérifié"}
                    </Tag>
                    {activeCandidate.fitCheck && (
                      <>
                        <Tag
                          color={
                            activeCandidate.fitCheck.needsReview ? "warning" : "blue"
                          }
                          className="!mr-0 text-[11px] tabular-nums"
                        >
                          Pertinence : {activeCandidate.fitCheck.overallFit}/100
                        </Tag>
                        <Tag
                          color={
                            activeCandidate.fitCheck.blocked
                              ? "error"
                              : activeCandidate.fitCheck.misleadingRisk >= 35
                                ? "warning"
                                : "success"
                          }
                          className="!mr-0 text-[11px] tabular-nums"
                        >
                          Risque trompeur : {activeCandidate.fitCheck.misleadingRisk}/100
                        </Tag>
                        {activeCandidate.fitCheck.hasVisibleTextRisk && (
                          <Tag color="orange" className="!mr-0 text-[11px]">
                            Risque texte visible
                          </Tag>
                        )}
                      </>
                    )}
                  </Flex>

                  {activeCandidate.fitCheck &&
                    activeCandidate.fitCheck.reasons.length > 0 && (
                      <ul className="list-disc list-inside text-[11px] text-gray-600 dark:text-gray-300 mb-0">
                        {activeCandidate.fitCheck.reasons.map((reason, idx) => (
                          <li key={`fit-r-${idx}`}>{reason}</li>
                        ))}
                      </ul>
                    )}

                  {activeCandidate.imageSha256 && (
                    <div className="text-[10px] font-mono text-gray-500 truncate">
                      SHA-256 : {activeCandidate.imageSha256}
                    </div>
                  )}

                  <Flex gap="small" wrap="wrap">
                    <Button
                      size="small"
                      type="default"
                      icon={<SafetyCertificateOutlined />}
                      loading={isVerifyingSidecar}
                      onClick={() => void handleValidateCandidateSidecar(activeCandidate)}
                    >
                      Valider ce visuel IA
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      disabled={
                        !activeCandidate.sidecarVerified ||
                        Boolean(activeCandidate.fitCheck?.blocked)
                      }
                      onClick={() => handleApplyCandidate(activeCandidate)}
                    >
                      Appliquer à la séquence
                    </Button>
                  </Flex>

                  <div className="pt-2 border-t border-gray-100 dark:border-gray-800 space-y-1.5">
                    <Input
                      size="small"
                      placeholder="Raison du rejet / ajustement requis pour régénérer..."
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                    />
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      loading={isGeneratingAi}
                      disabled={!rejectionReason.trim() || !canRunSelectedAiGenerator}
                      onClick={() => void handleRegenerateAi()}
                    >
                      Régénérer (nouveau seed)
                    </Button>
                  </div>
                </div>
              </Flex>
            </div>
          )}

          {/* Candidate Switcher (FIFO max 4) */}
          {candidates.length > 0 && (
            <div className="space-y-1.5">
              <Typography.Text
                strong
                className="text-[11px] uppercase tracking-wider text-gray-500 block"
              >
                Historique des candidats IA (FIFO max 4) :
              </Typography.Text>
              <div className="grid grid-cols-4 gap-2">
                {candidates.map((cand, idx) => {
                  const isCurrent = activeCandidate?.id === cand.id;
                  return (
                    <div
                      key={cand.id}
                      onClick={() => setSelectedCandidateId(cand.id)}
                      className={`cursor-pointer rounded border overflow-hidden transition-all bg-white dark:bg-gray-900 ${
                        isCurrent
                          ? "border-blue-500 ring-1 ring-blue-500"
                          : "border-gray-200 dark:border-gray-700 hover:border-gray-400"
                      }`}
                    >
                      <img
                        src={cand.url}
                        alt={`Candidat ${idx + 1}`}
                        className="w-full h-16 object-cover"
                      />
                      <div className="p-1 text-[10px] space-y-0.5">
                        <div className="flex justify-between items-center tabular-nums">
                          <span>#{idx + 1}</span>
                          <span>{cand.fitCheck?.overallFit ?? "—"}%</span>
                        </div>
                        <Tag
                          color={
                            cand.visualStatus === "approved"
                              ? "success"
                              : cand.visualStatus === "rejected"
                                ? "error"
                                : "warning"
                          }
                          className="!mr-0 text-[9px] px-1 py-0 leading-tight w-full text-center truncate"
                        >
                          {cand.visualStatus === "approved"
                            ? "Validé"
                            : cand.visualStatus === "rejected"
                              ? "Refusé"
                              : "À vérifier"}
                        </Tag>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ReplaceMedia;
