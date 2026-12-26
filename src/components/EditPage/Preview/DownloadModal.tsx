import React, { FC, useState, useMemo, useRef, useEffect, useCallback } from "react";
import { Alert, App, Button, Divider, Form, Input, Modal, Progress, Radio, Switch, Tag, Typography } from "antd";
import {
  CheckCircleOutlined,
  DownloadOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FileImageOutlined,
  FileProtectOutlined,
  FileTextOutlined,
  LoadingOutlined,
  LockOutlined,
  SaveOutlined,
  UpOutlined,
} from "@ant-design/icons";
import { useGlobalState } from "@/state/globalState";
import { fr } from "@/lib/i18n";
import {
  isExportAbortError,
  prepareExportSession,
  renderPreparedBatchesSequentially,
  renderPreparedSinglePass,
  ExportProgress,
} from "@/services/videoExportRecorder";
import {
  buildSynchronizedAudioOnlyExport,
  resolveEffectiveVoice,
  syncEditionAudioTimeline,
} from "@/services/ttsService";
import { generateTikTokMetadata, type ExtractedFact, type TikTokMetadata } from "@/services/ollamaClient";
import { validateExportExecution } from "@/lib/editorialGate";
import {
  buildDraftFilename,
  buildExportFilenameSlug,
  estimateEditionDurationSummary,
  type ExportBlockerActionTarget,
  shouldResetModalMetadata,
  summarizeEditionExportBlockers,
} from "@/lib/exportBlockers";
import { evaluateEditionMediaRights } from "@/lib/renderedMedia";
import {
  computeEditionExportFingerprints,
  EXPORT_AUTH_HEADER,
  type ExportAuthorization,
} from "@/lib/exportAuthorization";
import { extractApprovalProductionContext } from "@/lib/scriptFingerprint";
import { serializeGenerationBackup } from "@/lib/indexedDbStorage";
import {
  evaluateBackupComplianceWarnings,
  getGeneration,
  revalidateApprovedTabs,
  updateGenerationData,
  type GenerationRecord,
} from "@/lib/storage";
import { resolveTikTokMetadataFacts } from "@/lib/tiktokMetadata";
import { buildEditionCaptionCues, downloadSubtitleSidecar } from "@/lib/subtitleSidecar";
import {
  buildSocialMetadataPack,
  buildSourceAttribution,
  computeAiActDisclosure,
  detectAiVisuals,
  detectSyntheticVoice,
  extractFirstSentence,
} from "@/lib/aiActDisclosure";
import {
  buildCoverFilename,
  buildCoverHeadline,
  COVER_FRAME_HEIGHT,
  COVER_FRAME_WIDTH,
  COVER_PREVIEW_HEIGHT,
  COVER_PREVIEW_WIDTH,
  downloadCoverFramePng,
  drawCoverPreviewInto,
  renderCoverFrame,
  resolveCoverBadgeLabel,
  resolveCoverExportMode,
} from "@/lib/coverFrame";
import {
  buildCarouselCaption,
  buildCarouselFilename,
  buildCarouselSlides,
  renderCarouselSlide,
  resolveCarouselDimensions,
  type CarouselFactInput,
  type CarouselFormat,
} from "@/lib/carouselExporter";
import {
  buildProvenanceFilename,
  buildProvenanceManifest,
  resolveTtsEngineForVoice,
} from "@/lib/provenanceManifest";
import { getEditorialStyleTokens, motionConfig, resolveEditorialStylePresetId } from "@/config/motionConfig";
import { resolveHookTitleText, resolveHookTitleTokens } from "@/scenes/vox/voxTokens";
import type { Tab } from "@/types";

export { resolveTikTokMetadataFacts, buildExportFilenameSlug, shouldResetModalMetadata };

const videoTypes = [
  {
    name: "Vertical",
    label: "Format Vertical (9:16)",
    description: "Vidéo verticale (1080×1920) optimisée pour TikTok, YouTube Shorts et Reels",
  },
  {
    name: "Horizontal",
    label: "Format Horizontal (16:9)",
    description: "Vidéo horizontale (1920×1080) pour diffusion Web, TV et YouTube",
  },
  {
    name: "Piste audio seule",
    label: "Voix off seule",
    description: "Piste audio de narration seule (.wav)",
  },
  {
    name: "Piste audio MP3",
    label: "Voix off MP3",
    description: "Piste audio de narration compressée (.mp3, 192 kbps, -14 LUFS)",
  },
  {
    name: "Projet AI News Studio",
    label: "Archive de projet",
    description: "Fichier de projet complet et rééditable (.json)",
  },
];

const draftTypes = [
  {
    name: "draft-vertical",
    label: "MP4 brouillon Vertical (9:16)",
    description: "Test rapide 540×960, filigrane « BROUILLON NON CERTIFIÉ », suffixe _BROUILLON",
  },
  {
    name: "draft-horizontal",
    label: "MP4 brouillon Horizontal (16:9)",
    description: "Test rapide 960×540, filigrane « BROUILLON NON CERTIFIÉ », suffixe _BROUILLON",
  },
  {
    name: "draft-audio",
    label: "Voix off brouillon (.wav)",
    description: "Test de rythme, prononciation et durée réelle (_BROUILLON, non certifié)",
  },
  {
    name: "draft-audio-mp3",
    label: "Voix off brouillon (.mp3)",
    description: "Compression MP3 192 kbps normalisée -14 LUFS (_BROUILLON, non certifié)",
  },
];

function isDraftExportType(exportType?: string): boolean {
  return (
    exportType === "draft-vertical" ||
    exportType === "draft-horizontal" ||
    exportType === "draft-audio" ||
    exportType === "draft-audio-mp3"
  );
}

const EXPORT_PHASE_LABELS: Record<NonNullable<ExportProgress["phase"]>, string> = {
  preload: "Préchargement médias",
  tts: "Voix off TTS",
  audio: "Mixage audio WAV",
  auth: "Contrôle d'autorisation",
  render: "Capture des images",
  upload: "Envoi vers le serveur",
  mux: "Encodage / muxage FFmpeg",
  done: "Terminé",
};

interface Props {
  open: boolean;
  setOpen: (open: boolean) => void;
  onJumpToBlocker?: (target: {
    storyId?: string;
    segmentId?: string;
    actionTarget: ExportBlockerActionTarget;
  }) => void;
  onEnrichWithMultiSources?: (storyId?: string) => Promise<void> | void;
}

type FormType = {
  exportType: string;
  logo: boolean;
  audio: boolean;
  voice: boolean;
  music: boolean;
  title: string;
};

export const DownloadModal: FC<Props> = ({
  open,
  setOpen,
  onJumpToBlocker,
  onEnrichWithMultiSources,
}) => {
  const { message } = App.useApp();
  const { tabs, processedManuscripts, config, edition, generationId, setTabs } = useGlobalState();
  const [isEnrichingSources, setIsEnrichingSources] = useState(false);
  const [postSyncWarning, setPostSyncWarning] = useState<string | null>(null);
  const [suppressFocusRestore, setSuppressFocusRestore] = useState(false);
  const [downloadForm] = Form.useForm<FormType>();
  const selectedExportType = Form.useWatch("exportType", downloadForm);
  const selectedTitle = Form.useWatch("title", downloadForm);
  const [isProcessing, setIsProcessing] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const activeDownloadUrlRef = useRef<string | null>(null);
  const coverPreviewRef = useRef<HTMLCanvasElement | null>(null);
  const [carouselFormat, setCarouselFormat] = useState<CarouselFormat>("1080x1920");
  const [isCarouselExporting, setIsCarouselExporting] = useState(false);
  const exportAbortControllerRef = useRef<AbortController | null>(null);
  const activeBatchSessionRef = useRef<{
    batchId: string;
    authHeaderStr?: string;
    isDraft?: boolean;
  } | null>(null);
  const cancelNotifiedRef = useRef(false);
  const [tiktokMetadata, setTiktokMetadata] = useState<TikTokMetadata | null>(null);
  const [isMetadataLoading, setIsMetadataLoading] = useState(false);
  const metadataGenerationIdRef = useRef<string | null>(generationId || null);
  const metadataRequestIdRef = useRef(0);
  const prevOpenRef = useRef(open);
  const [muxElapsedSec, setMuxElapsedSec] = useState(0);
  const [showIndicatorDetails, setShowIndicatorDetails] = useState(false);
  const [expandedBlockerKeys, setExpandedBlockerKeys] = useState<Record<string, boolean>>({});
  const [exportProgress, setExportProgress] = useState<ExportProgress>({
    percent: 0,
    message: "",
  });

  const updateDownloadUrl = useCallback((nextUrl: string | null) => {
    const prevUrl = activeDownloadUrlRef.current;
    if (prevUrl && prevUrl !== nextUrl && prevUrl.startsWith("blob:")) {
      URL.revokeObjectURL(prevUrl);
    }
    activeDownloadUrlRef.current = nextUrl;
    setDownloadUrl(nextUrl);
  }, []);

  const abortActiveServerBatch = useCallback(
    (batchSession: { batchId: string; authHeaderStr?: string; isDraft?: boolean } | null) => {
      if (!batchSession) return;
      const abortEndpoint = batchSession.isDraft
        ? "/api/transcode/draft/batch/abort"
        : "/api/transcode/batch/abort";
      void fetch(abortEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Transcode-Batch-Id": batchSession.batchId,
          ...(batchSession.authHeaderStr
            ? { [EXPORT_AUTH_HEADER]: batchSession.authHeaderStr }
            : {}),
        },
        body: JSON.stringify({
          batchId: batchSession.batchId,
          ...(batchSession.isDraft ? { isDraft: true } : {}),
        }),
        keepalive: true,
      }).catch(() => undefined);
    },
    []
  );

  const handleCancelExport = useCallback(() => {
    const controller = exportAbortControllerRef.current;
    if (controller && !controller.signal.aborted) {
      cancelNotifiedRef.current = true;
      controller.abort();
      message.info("Export annulé.");
    }
    const batchSession = activeBatchSessionRef.current;
    if (batchSession) {
      activeBatchSessionRef.current = null;
      abortActiveServerBatch(batchSession);
    }
    updateDownloadUrl(null);
    setIsProcessing(false);
    setMuxElapsedSec(0);
    setExportProgress({ percent: 0, message: "" });
  }, [abortActiveServerBatch, message, updateDownloadUrl]);

  const handleCloseModal = useCallback(() => {
    if (exportAbortControllerRef.current && !exportAbortControllerRef.current.signal.aborted) {
      handleCancelExport();
    }
    setOpen(false);
  }, [handleCancelExport, setOpen]);

  useEffect(() => {
    if (!isProcessing || (exportProgress.phase !== "upload" && exportProgress.phase !== "mux")) {
      setMuxElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setMuxElapsedSec(Math.max(1, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [isProcessing, exportProgress.phase]);

  const defaultExportFilename = useMemo(
    () =>
      buildExportFilenameSlug({
        editionTitle: edition?.editionTitle,
        leadHeadline:
          processedManuscripts[0]?.meta?.title ||
          tabs[0]?.manuscript?.meta?.title ||
          tabs[0]?.originalArticle?.title,
        storyCount: tabs.length || processedManuscripts.length,
      }),
    [edition?.editionTitle, processedManuscripts, tabs]
  );

  useEffect(() => {
    const shouldReset = shouldResetModalMetadata({
      prevGenerationId: metadataGenerationIdRef.current,
      nextGenerationId: generationId,
      prevOpen: prevOpenRef.current,
      nextOpen: open,
    });
    if (shouldReset) {
      metadataRequestIdRef.current += 1;
      metadataGenerationIdRef.current = generationId || null;
      setTiktokMetadata(null);
      setIsMetadataLoading(false);
    }
    prevOpenRef.current = open;
  }, [generationId, open]);

  useEffect(() => {
    if (open) {
      downloadForm.setFieldValue("title", defaultExportFilename);
      setPostSyncWarning(null);
      setSuppressFocusRestore(false);
    } else {
      if (exportAbortControllerRef.current && !exportAbortControllerRef.current.signal.aborted) {
        exportAbortControllerRef.current.abort();
        const batchSession = activeBatchSessionRef.current;
        if (batchSession) {
          activeBatchSessionRef.current = null;
          abortActiveServerBatch(batchSession);
        }
      }
      setPostSyncWarning(null);
      updateDownloadUrl(null);
    }
  }, [open, defaultExportFilename, downloadForm, updateDownloadUrl, abortActiveServerBatch]);

  useEffect(() => {
    return () => {
      if (exportAbortControllerRef.current && !exportAbortControllerRef.current.signal.aborted) {
        exportAbortControllerRef.current.abort();
        const batchSession = activeBatchSessionRef.current;
        if (batchSession) {
          activeBatchSessionRef.current = null;
          abortActiveServerBatch(batchSession);
        }
      }
      const prevUrl = activeDownloadUrlRef.current;
      if (prevUrl && prevUrl.startsWith("blob:")) {
        URL.revokeObjectURL(prevUrl);
        activeDownloadUrlRef.current = null;
      }
    };
  }, [abortActiveServerBatch]);

  // Single shared source of truth for real export blockers vs informative notes
  const blockerSummary = useMemo(
    () => summarizeEditionExportBlockers({ tabs, productionContext: config?.config }),
    [tabs, config?.config]
  );
  const mediaRights = blockerSummary.mediaRights;
  const mediaAttributions = mediaRights.attributions;
  const hasUnvalidatedRights = !mediaRights.canExport;
  const metadataFacts = useMemo<ExtractedFact[]>(
    () => resolveTikTokMetadataFacts(tabs, processedManuscripts),
    [tabs, processedManuscripts]
  );
  const metadataScript = useMemo(() => {
    const scriptText = processedManuscripts
      .flatMap((manuscript) =>
        (manuscript.segments || []).map(
          (segment) => segment.text || segment.texts?.[0]?.displayText || ""
        )
      )
      .filter((txt) => txt.trim().length > 0)
      .join(" ");
    return scriptText || metadataFacts.map(({ fact }) => fact).join(" ");
  }, [processedManuscripts, metadataFacts]);
  const metadataSources = [...new Set(processedManuscripts.flatMap((manuscript) =>
    manuscript.meta.sources?.map((source) => source.name) || []
  ))];

  // Strict multi-story / single-story edition approval gate
  const gate = blockerSummary.gate;
  const editorialStatus = gate.derivedEditorialStatus;
  const isApproved = gate.canExport;

  // Mention de transparence (article 50) : calculée à partir des
  // métadonnées réelles du projet — voix TTS mesurée, visuels IA
  // signalés par l'évaluation des droits, relecture humaine P0-A.
  const aiActDisclosure = useMemo(() => {
    const aiVisuals = detectAiVisuals(mediaRights.segments);
    return computeAiActDisclosure({
      hasSyntheticVoice: detectSyntheticVoice(processedManuscripts),
      hasAiVisuals: aiVisuals.hasAiVisuals,
      aiVisualCount: aiVisuals.aiVisualCount,
      humanReviewComplete: isApproved,
    });
  }, [mediaRights.segments, processedManuscripts, isApproved]);

  // Pack réseaux sociaux : accroche et résumé issus du script / des
  // faits sourcés (rien d'inventé), attribution source/date réelle.
  const socialPack = useMemo(() => {
    const hook = extractFirstSentence(metadataScript, 140);
    const summary = extractFirstSentence(metadataFacts[0]?.fact || metadataScript, 200);
    const sourceAttribution = buildSourceAttribution(
      metadataSources,
      [...new Set(metadataFacts.map((fact) => fact.when).filter((when): when is string => Boolean(when)))]
    );
    return {
      hook,
      summary,
      sourceAttribution,
      text: buildSocialMetadataPack({
        title: tiktokMetadata?.title,
        hook,
        summary,
        caption: tiktokMetadata?.caption,
        hashtags: tiktokMetadata?.hashtags,
        sourceAttribution,
        disclosureText: aiActDisclosure.text,
      }),
    };
  }, [metadataScript, metadataFacts, metadataSources, tiktokMetadata, aiActDisclosure.text]);

  // Image de couverture (P3) : accroche, rubrique et jetons de style
  // résolus à partir des mêmes sources que le rendu (jamais inventés).
  const coverInputs = useMemo(() => {
    const firstSegment = processedManuscripts[0]?.segments?.[0];
    const hookText = firstSegment ? resolveHookTitleText(firstSegment) : "";
    const fallbackTitle =
      tiktokMetadata?.title ||
      edition?.editionTitle ||
      processedManuscripts[0]?.meta?.title ||
      "";
    const presetId = resolveEditorialStylePresetId(undefined, config?.config?.player);
    const styleTokens = getEditorialStyleTokens(presetId);
    return {
      headline: buildCoverHeadline(hookText, fallbackTitle),
      badgeLabel: resolveCoverBadgeLabel(edition?.broadcastStyle),
      tokens: resolveHookTitleTokens(presetId, styleTokens),
      mode: resolveCoverExportMode(isApproved),
      disclosureText: aiActDisclosure.text,
    };
  }, [processedManuscripts, tiktokMetadata?.title, edition?.editionTitle, edition?.broadcastStyle, config?.config?.player, isApproved, aiActDisclosure.text]);

  // Carrousel TikTok Photo Mode (P9) : mêmes faits vérifiés que la
  // vidéo, aucun texte inventé. Le traitement visuel de chaque fait
  // est dérivé de ses champs : nombre -> graphique, lieu -> carte,
  // personne -> document, sinon visuel.
  const carouselInputs = useMemo(() => {
    const firstSegment = processedManuscripts[0]?.segments?.[0];
    const hookText = firstSegment ? resolveHookTitleText(firstSegment) : "";
    const hook = hookText || extractFirstSentence(metadataScript, 140);
    const facts: CarouselFactInput[] = metadataFacts.map((fact) => ({
      fact: fact.fact,
      source: metadataSources[0],
      date: fact.when,
      visualKind: fact.number ? "graphique" : fact.where ? "carte" : fact.who ? "document" : "visuel",
    }));
    return {
      hook,
      facts,
      sources: metadataSources,
      date: metadataFacts.map((fact) => fact.when).find(Boolean),
      badgeLabel: resolveCoverBadgeLabel(edition?.broadcastStyle),
      disclosureText: aiActDisclosure.text,
      isApproved,
    };
  }, [processedManuscripts, metadataScript, metadataFacts, metadataSources, edition?.broadcastStyle, aiActDisclosure.text, isApproved]);

  const carouselSlides = useMemo(() => buildCarouselSlides(carouselInputs), [carouselInputs]);

  const carouselCaption = useMemo(
    () =>
      buildCarouselCaption({
        hook: carouselInputs.hook,
        sources: carouselInputs.sources,
        date: carouselInputs.date,
        disclosureText: carouselInputs.disclosureText,
      }),
    [carouselInputs]
  );

  useEffect(() => {
    if (!open) return;
    if (blockerSummary.canExportCertified) {
      const currentType = downloadForm.getFieldValue("exportType");
      if (!currentType || currentType === "Projet AI News Studio") {
        downloadForm.setFieldValue("exportType", "Vertical");
      }
      setPostSyncWarning(null);
    }
  }, [open, blockerSummary.canExportCertified, downloadForm]);

  // Aperçu de la couverture : rendu 1080x1920 hors écran, recadrage
  // grille 3:4 (120x160) pour vérifier la lisibilité avant téléchargement.
  useEffect(() => {
    if (!open) return;
    const preview = coverPreviewRef.current;
    if (!preview) return;
    const full = document.createElement("canvas");
    full.width = COVER_FRAME_WIDTH;
    full.height = COVER_FRAME_HEIGHT;
    if (!renderCoverFrame(full, coverInputs)) return;
    drawCoverPreviewInto(preview, full);
  }, [open, coverInputs]);

  const durationSummary = useMemo(
    () =>
      estimateEditionDurationSummary({
        tabs,
        broadcastStyle: edition?.broadcastStyle,
        targetDurationSec: edition?.broadcastStyle === "ONE_MINUTE_BRIEF" ? 60 : undefined,
      }),
    [tabs, edition?.broadcastStyle]
  );

  const buildCompleteBackupRecord = useCallback((): GenerationRecord => {
    const existing = generationId ? getGeneration(generationId) : null;
    const nowIso = new Date().toISOString();
    const fallbackId = config?.projectId || "proj-local";
    const resolvedId = generationId || existing?.id || fallbackId;
    return {
      id: resolvedId,
      projectId: existing?.projectId || config?.projectId || resolvedId,
      brandId: existing?.brandId || "default",
      config: config.config,
      data: tabs,
      project: existing?.project || {
        id: config?.projectId || resolvedId,
        name: edition?.editionTitle || processedManuscripts[0]?.meta?.title || "Projet AI News Studio",
      },
      edition: edition || existing?.edition,
      createdDate: existing?.createdDate || nowIso,
      updatedAt: nowIso,
      editorialStatus,
      originalArticle: existing?.originalArticle || tabs[0]?.originalArticle,
    };
  }, [generationId, config?.projectId, config.config, tabs, edition, processedManuscripts, editorialStatus]);

  const backupWarnings = useMemo(
    () => evaluateBackupComplianceWarnings(buildCompleteBackupRecord()),
    [buildCompleteBackupRecord]
  );

  const downloadAsJsonProject = (title: string) => {
    const record = buildCompleteBackupRecord();
    const serialized = serializeGenerationBackup(record);

    const blob = new Blob([serialized], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const currentTime = new Date().toISOString().replace(/[:.]/g, "-");
    a.href = url;
    a.download = `${title || "projet-ai-news-studio"}-${currentTime}.json`;
    a.click();
    URL.revokeObjectURL(url);
    if (backupWarnings.length > 0) {
      message.warning("Sauvegarde JSON complète téléchargée (sujet non finalisé pour publication).");
    } else {
      message.success("Sauvegarde JSON complète du projet téléchargée avec succès");
    }
    setOpen(false);
  };

  const downloadAudio = async (
    title: string,
    options?: { isDraft?: boolean; format?: "wav" | "mp3" }
  ) => {
    const format = options?.format || "wav";
    const { synced, wav } = await buildSynchronizedAudioOnlyExport(tabs, {
      voice: config?.config?.people?.default?.voice,
    });

    if (synced.changed) {
      setTabs(synced.tabs);
      if (generationId) {
        updateGenerationData(generationId, synced.tabs);
      }
    }

    let outputBlob = wav.blob;
    if (format === "mp3") {
      const mp3Res = await fetch("/api/transcode/audio-mp3?bitrateKbps=192", {
        method: "POST",
        headers: {
          "Content-Type": "audio/wav",
        },
        body: wav.blob,
      });
      if (!mp3Res.ok) {
        const errJson = (await mp3Res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(
          errJson?.error || `Échec de la conversion MP3 (HTTP ${mp3Res.status}).`
        );
      }
      outputBlob = await mp3Res.blob();
      if (outputBlob.size === 0) {
        throw new Error("Le fichier MP3 retourné par le serveur est vide.");
      }
    }

    const url = URL.createObjectURL(outputBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = options?.isDraft
      ? buildDraftFilename(title || "narration-voix", format)
      : `${title || "narration-voix"}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
    message.success(
      options?.isDraft
        ? `Piste audio brouillon téléchargée (.${format} — non certifiée)`
        : `Piste audio synchronisée téléchargée avec succès (.${format})`
    );
    setOpen(false);
  };

  const handleGenerateMetadata = async () => {
    const requestId = ++metadataRequestIdRef.current;
    const requestedGenerationId = generationId || null;
    setIsMetadataLoading(true);
    try {
      const generated = await generateTikTokMetadata(metadataScript, metadataFacts, metadataSources);
      if (
        metadataRequestIdRef.current === requestId &&
        (metadataGenerationIdRef.current || null) === requestedGenerationId
      ) {
        setTiktokMetadata(generated);
      }
    } catch (error) {
      if (metadataRequestIdRef.current === requestId) {
        message.error(error instanceof Error ? error.message : "Impossible de générer les métadonnées TikTok.");
      }
    } finally {
      if (metadataRequestIdRef.current === requestId) {
        setIsMetadataLoading(false);
      }
    }
  };

  const copyMetadata = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      message.success(`${label} copié.`);
    } catch {
      message.error(`Impossible de copier ${label.toLowerCase()} dans le presse-papiers.`);
    }
  };

  const exportRightsAuditLog = () => {
    const freshRights = evaluateEditionMediaRights(tabs);
    const segmentsAudit = freshRights.segments.map((seg) => ({
      storyId: seg.storyId,
      storyOrder: seg.storyOrder,
      storyTitle: seg.storyTitle,
      segmentIndex: seg.globalSegmentIndex,
      segmentId: seg.segmentId,
      segmentTitle: seg.segmentTitle,
      rightsStatus: seg.status,
      requiresLicenseCertification: seg.requiresCertification,
      mediaType: seg.mediaType,
      assetId: seg.assetId,
      mediaUrl: seg.mediaUrl || "N/A (Scène / Carte interne)",
      source: seg.source,
      author: seg.author || "Rédaction / Interne",
      license: seg.license || "Licence inconnue",
      licenseUrl: seg.licenseUrl,
      licenseValidated: seg.status === "licensed",
      expectedHash: seg.expectedHash,
      rightsAudit: seg.audit,
      validationTimestamp: seg.audit?.validatedAt || null,
      unusedMedia: seg.unusedMedia,
      rgpdProtection: {
        blurRegionsCount: seg.blurRegionsCount,
        facesOrPlatesProtected: seg.blurRegionsCount > 0,
      },
    }));

    const auditData = {
      projectTitle:
        edition?.editionTitle || processedManuscripts[0]?.meta?.title || "Projet AI News Studio",
      auditExportedAt: new Date().toISOString(),
      legalJurisdiction: "Union Européenne / France (Code de la propriété intellectuelle & RGPD)",
      editorialStatus,
      editorialApproved: isApproved,
      complianceSummary: {
        totalSegments: freshRights.segments.length,
        externalMediaCount: freshRights.segments.filter((s) => s.requiresCertification).length,
        certifiedMediaCount: freshRights.statusCounts.licensed,
        unusedSegmentsCount: freshRights.statusCounts.unused,
        unusedLegacyMediaCount: freshRights.unusedLegacyMediaCount,
        unlicensedCount: freshRights.statusCounts.unlicensed,
        pendingValidationCount: freshRights.statusCounts.pendingValidation,
        allRightsCertified: freshRights.canExport,
        rgpdBlurZonesApplied: freshRights.segments.reduce(
          (acc, s) => acc + s.blurRegionsCount,
          0
        ),
      },
      segments: segmentsAudit,
    };

    const blob = new Blob([JSON.stringify(auditData, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const currentTime = new Date().toISOString().replace(/[:.]/g, "-");
    a.href = url;
    a.download = `registre-droits-auteurs-${currentTime}.json`;
    a.click();
    URL.revokeObjectURL(url);
    message.success("Registre des droits d'auteur exporté avec succès (.json)");
  };

  const handleExportSidecar = (format: "srt" | "vtt") => {
    if (!processedManuscripts || processedManuscripts.length === 0) {
      message.warning("Aucun sous-titre disponible à exporter.");
      return;
    }
    const isLandscape = selectedExportType === "Horizontal";
    const cues = buildEditionCaptionCues({
      manuscripts: processedManuscripts,
      tabs,
      playerConfig: config?.config?.player,
      width: isLandscape ? 1920 : 1080,
      height: isLandscape ? 1080 : 1920,
    });
    if (cues.length === 0) {
      message.warning("Aucun sous-titre disponible à exporter.");
      return;
    }
    const filenameBase =
      selectedTitle ||
      edition?.editionTitle ||
      processedManuscripts[0]?.meta?.title ||
      "sous-titres";
    downloadSubtitleSidecar({
      format,
      filenameBase,
      cues,
    });
    message.success(`Sous-titres ${format.toUpperCase()} téléchargés (.${format})`);
  };

  // Image de couverture (P3) : export PNG 1080x1920 depuis le canvas,
  // sans dépendance serveur. P0-A : sans validation, seul le brouillon
  // filigrané est exporté ; le mode certifié exige `isApproved`.
  const handleExportCoverFrame = async () => {
    if (!processedManuscripts || processedManuscripts.length === 0) {
      message.warning("Aucun contenu disponible pour générer l'image de couverture.");
      return;
    }
    const full = document.createElement("canvas");
    full.width = COVER_FRAME_WIDTH;
    full.height = COVER_FRAME_HEIGHT;
    if (!renderCoverFrame(full, coverInputs)) {
      message.error("Impossible de générer l'image de couverture.");
      return;
    }
    const filename = buildCoverFilename(
      selectedTitle || edition?.editionTitle || processedManuscripts[0]?.meta?.title,
      coverInputs.mode
    );
    const downloaded = await downloadCoverFramePng(full, filename);
    if (!downloaded) {
      message.error("Impossible de générer l'image de couverture (.png).");
      return;
    }
    if (coverInputs.mode === "brouillon") {
      message.warning("Image de couverture brouillon téléchargée (.png, filigrane « BROUILLON NON CERTIFIÉ »). Export certifié après validation (P0-A).");
    } else {
      message.success("Image de couverture certifiée téléchargée (1080×1920, .png)");
    }
  };

  // Carrousel TikTok Photo Mode (P9) : export PNG séquentiel, un
  // fichier par diapositive (aucun ZIP, aucune nouvelle dépendance).
  // P0-A : sans validation, seul le brouillon filigrané est exporté ;
  // le mode certifié exige `isApproved` (même motif que la couverture).
  const handleExportCarousel = async () => {
    if (isCarouselExporting) return;
    if (!processedManuscripts || processedManuscripts.length === 0) {
      message.warning("Aucun contenu disponible pour générer le carrousel.");
      return;
    }
    if (!carouselSlides) {
      message.warning("Au moins 3 faits vérifiés et une accroche sont nécessaires pour générer le carrousel (5 à 8 diapositives).");
      return;
    }
    setIsCarouselExporting(true);
    try {
      const dimensions = resolveCarouselDimensions(carouselFormat);
      const baseTitle = selectedTitle || edition?.editionTitle || processedManuscripts[0]?.meta?.title;
      for (const slide of carouselSlides) {
        const canvas = document.createElement("canvas");
        canvas.width = dimensions.width;
        canvas.height = dimensions.height;
        if (!renderCarouselSlide(canvas, slide, { tokens: coverInputs.tokens })) {
          message.error(`Impossible de générer la diapositive ${slide.index + 1} du carrousel.`);
          return;
        }
        const filename = buildCarouselFilename(baseTitle, slide.index, slide.mode);
        const downloaded = await downloadCoverFramePng(canvas, filename);
        if (!downloaded) {
          message.error(`Impossible de générer la diapositive ${slide.index + 1} du carrousel (.png).`);
          return;
        }
      }
      if (carouselSlides[0]?.mode === "brouillon") {
        message.warning(`Carrousel brouillon téléchargé (${carouselSlides.length} PNG, filigrane « BROUILLON NON CERTIFIÉ »). Export certifié après validation (P0-A).`);
      } else {
        message.success(`Carrousel certifié téléchargé (${carouselSlides.length} PNG, ${dimensions.width}×${dimensions.height})`);
      }
    } finally {
      setIsCarouselExporting(false);
    }
  };

  // Manifeste de provenance de l'édition courante (P11), ou `null` quand
  // aucun contenu ne permet de le construire. Contenu réel uniquement
  // (état de la relecture P0-A, droits médias, voix TTS, mention
  // article 50 déjà calculée) ; fichier local non signé — aucune
  // signature cryptographique C2PA n'est revendiquée, ni ici ni dans le JSON.
  // Aucune donnée inventée : seuls les champs réels du projet sont repris.
  const buildCurrentProvenanceManifest = (): {
    manifest: ReturnType<typeof buildProvenanceManifest>;
    exportedAt: string;
  } | null => {
    if (!processedManuscripts || processedManuscripts.length === 0) {
      return null;
    }
    const exportedAt = new Date().toISOString();
    const approvals = tabs.flatMap((tab) => {
      const approval = tab.approval;
      if (!approval?.approvedBy) return [];
      return [{
        storyId: tab.storyId || "",
        approvedBy: approval.approvedBy,
        approvedAt: approval.approvedAt,
      }];
    });
    const voice = resolveEffectiveVoice({
      configVoice: config?.config?.people?.default?.voice,
    });
    const manifest = buildProvenanceManifest({
      editionId: generationId || config?.projectId || "proj-local",
      title:
        selectedTitle ||
        edition?.editionTitle ||
        processedManuscripts[0]?.meta?.title ||
        null,
      exportedAt,
      review: {
        status: editorialStatus,
        canExport: gate.canExport,
        approvedCount: gate.approvedCount,
        totalCount: gate.totalCount,
        approvals,
      },
      segments: mediaRights.segments,
      tts: {
        engine: resolveTtsEngineForVoice(voice, motionConfig.tts.kokoroDefaultVoice),
        voice,
      },
      aiActDisclosure,
    });
    return { manifest, exportedAt };
  };

  // Fichier de provenance (P11) : sidecar JSON lisible par machine,
  // exporté à côté de la MP4 et du JSON projet (bouton manuel).
  const handleExportProvenance = () => {
    const built = buildCurrentProvenanceManifest();
    if (!built) {
      message.warning("Aucun contenu disponible pour générer le fichier de provenance.");
      return;
    }
    const { manifest, exportedAt } = built;
    const blob = new Blob([JSON.stringify(manifest, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = buildProvenanceFilename(manifest.title, { exportedAt, isApproved });
    a.click();
    URL.revokeObjectURL(url);
    if (!isApproved) {
      message.warning("Fichier de provenance brouillon téléchargé (.json, relecture P0-A non terminée, sidecar local non signé).");
    } else {
      message.success("Fichier de provenance téléchargé (.json, sidecar local non signé).");
    }
  };

  /**
   * Pièce jointe automatique (2a) : télécharge `provenance.json` à côté
   * de la MP4, avec le même nom de base (`video-actualite-broadcast.mp4`
   * -> `video-actualite-broadcast.provenance.json`).
   *
   * Le serveur ne peut pas joindre le sidecar lui-même : la MP4 est
   * diffusée en un seul fichier (`video/mp4`) depuis un dossier
   * temporaire supprimé après l'envoi, et le manifeste n'existe que
   * côté client (construit ici à partir des métadonnées du projet).
   * L'export sans manifeste est inchangé : la fonction retourne `false`
   * sans rien télécharger. Ne lève jamais : un échec ne doit pas
   * remettre en cause la MP4 déjà téléchargée.
   */
  const downloadProvenanceSidecar = (mp4Filename: string): boolean => {
    try {
      const built = buildCurrentProvenanceManifest();
      if (!built) return false;
      const sidecarFilename = mp4Filename.replace(/\.mp4$/i, ".provenance.json");
      if (sidecarFilename === mp4Filename) return false;
      const blob = new Blob([JSON.stringify(built.manifest, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = sidecarFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return true;
    } catch (err) {
      console.warn("[Provenance] pièce jointe provenance.json ignorée :", err);
      return false;
    }
  };

  const handleDownload = async (values: FormType) => {
    if (exportAbortControllerRef.current && !exportAbortControllerRef.current.signal.aborted) {
      exportAbortControllerRef.current.abort();
    }
    const controller = new AbortController();
    exportAbortControllerRef.current = controller;
    cancelNotifiedRef.current = false;
    activeBatchSessionRef.current = null;
    setMuxElapsedSec(0);
    setPostSyncWarning(null);
    setIsProcessing(true);
    updateDownloadUrl(null);

    try {
      const storeState = useGlobalState.getState();
      const latestTabs = storeState.tabs?.length ? storeState.tabs : tabs;
      const latestManuscripts = storeState.processedManuscripts?.length
        ? storeState.processedManuscripts
        : processedManuscripts;

      if (values.exportType === "Projet AI News Studio") {
        // JSON export is always allowed (backup/export, not publication)
        downloadAsJsonProject(values.title);
        return;
      }

      // Separate non-certified Draft / Test export flow (NEVER calls /api/export/authorize)
      if (isDraftExportType(values.exportType)) {
        if (values.exportType === "draft-audio" || values.exportType === "draft-audio-mp3") {
          if (!values.audio || !values.voice) {
            message.error("Activez l'audio principal et la voix off pour exporter la piste audio brouillon.");
            return;
          }
          await downloadAudio(values.title, {
            isDraft: true,
            format: values.exportType === "draft-audio-mp3" ? "mp3" : "wav",
          });
          return;
        }

        if (!latestManuscripts || latestManuscripts.length === 0) {
          message.error("Aucune prévisualisation prête pour l'export brouillon.");
          return;
        }

        const draftOrientation = values.exportType === "draft-vertical" ? "Vertical" : "Horizontal";
        const session = await prepareExportSession(
          latestManuscripts,
          config?.config?.player,
          {
            title: values.title || "video-actualite",
            exportType: draftOrientation,
            logo: Boolean(values.logo),
            audio: Boolean(values.audio),
            voice: Boolean(values.voice),
            music: Boolean(values.music),
            defaultVoice: config?.config?.people?.default?.voice,
            isDraft: true,
            signal: controller.signal,
          },
          (prog) => setExportProgress(prog)
        );

        const draftExpectedDuration =
          session.totalMixedDuration > 0 ? session.totalMixedDuration : 10;
        if (draftExpectedDuration > 600) {
          throw new Error(
            `Durée totale de l'export brouillon (${Math.round(draftExpectedDuration)} s) supérieure au maximum autorisé de 600 s (10 minutes). Réduisez le nombre de sujets ou la durée.`
          );
        }

        let draftMp4Blob: Blob;
        if (session.plan.strategy === "single_pass") {
          const draftBundleBlob = await renderPreparedSinglePass(
            session,
            undefined,
            (prog) => setExportProgress(prog),
            controller.signal
          );

          setExportProgress({
            percent: 96,
            phase: "mux",
            message: "Encodage brouillon rapide FFmpeg (-preset superfast, filigrane incrusté)...",
          });

          const draftRes = await fetch("/api/transcode/draft", {
            method: "POST",
            headers: {
              "Content-Type": draftBundleBlob.type || "application/x-ainews-frame-sequence",
              "X-Expected-Duration": String(draftExpectedDuration),
            },
            body: draftBundleBlob,
            signal: controller.signal,
          });
          if (!draftRes.ok) {
            const errorBody = await draftRes.json().catch(() => null);
            throw new Error(errorBody?.error || `HTTP ${draftRes.status}`);
          }
          draftMp4Blob = await draftRes.blob();
          if (controller.signal.aborted) {
            return;
          }
          if (draftMp4Blob.type !== "video/mp4" || draftMp4Blob.size === 0) {
            throw new Error("La réponse du serveur brouillon n’est pas un MP4 valide.");
          }
        } else {
          let activeDraftBatchId: string | null = null;
          try {
            setExportProgress({
              percent: 24,
              phase: "upload",
              message: `Initialisation de l'export brouillon multi-lots (${session.plan.batches.length} lots)...`,
            });

            const startRes = await fetch("/api/transcode/draft/batch/start", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                totalBatches: session.plan.batches.length,
                expectedTotalDuration: draftExpectedDuration,
                width: session.width,
                height: session.height,
                isDraft: true,
              }),
              signal: controller.signal,
            });
            const startJson = (await startRes.json().catch(() => null)) as {
              success?: boolean;
              batchId?: string;
              error?: string;
            } | null;

            if (!startRes.ok || !startJson?.success || !startJson.batchId) {
              throw new Error(startJson?.error || `HTTP ${startRes.status}`);
            }
            activeDraftBatchId = startJson.batchId;
            activeBatchSessionRef.current = { batchId: activeDraftBatchId, isDraft: true };

            await renderPreparedBatchesSequentially(
              session,
              undefined,
              async (bundleBlob, batch) => {
                const segRes = await fetch("/api/transcode/draft/batch/segment", {
                  method: "POST",
                  headers: {
                    "Content-Type": bundleBlob.type || "application/x-ainews-frame-sequence",
                    "X-Expected-Duration": String(batch.durationSec),
                    "X-Transcode-Batch-Id": activeDraftBatchId!,
                    "X-Transcode-Batch-Index": String(batch.batchIndex),
                  },
                  body: bundleBlob,
                  signal: controller.signal,
                });
                if (!segRes.ok) {
                  const segErr = await segRes.json().catch(() => null);
                  throw new Error(segErr?.error || `HTTP ${segRes.status}`);
                }
              },
              (prog) => setExportProgress(prog),
              controller.signal
            );

            setExportProgress({
              percent: 96,
              phase: "mux",
              message: "Assemblage FFmpeg du brouillon & normalisation audio EBU R128...",
            });

            const finalizeRes = await fetch("/api/transcode/draft/batch/finalize", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Transcode-Batch-Id": activeDraftBatchId,
              },
              body: JSON.stringify({ batchId: activeDraftBatchId, isDraft: true }),
              signal: controller.signal,
            });
            if (!finalizeRes.ok) {
              const finErr = await finalizeRes.json().catch(() => null);
              throw new Error(finErr?.error || `HTTP ${finalizeRes.status}`);
            }
            draftMp4Blob = await finalizeRes.blob();
            if (controller.signal.aborted) {
              return;
            }
            if (draftMp4Blob.type !== "video/mp4" || draftMp4Blob.size === 0) {
              throw new Error("La réponse du serveur brouillon n’est pas un MP4 valide.");
            }
            activeDraftBatchId = null;
            activeBatchSessionRef.current = null;
          } catch (draftBatchErr) {
            const pendingDraftBatch = activeDraftBatchId
              ? { batchId: activeDraftBatchId, isDraft: true }
              : activeBatchSessionRef.current;
            activeDraftBatchId = null;
            activeBatchSessionRef.current = null;
            if (pendingDraftBatch) {
              abortActiveServerBatch(pendingDraftBatch);
            }
            throw draftBatchErr;
          }
        }

        setExportProgress({
          percent: 100,
          phase: "done",
          message: "Export brouillon prêt.",
        });

        const draftFilename = buildDraftFilename(
          `${values.title || "video-actualite"}-${draftOrientation.toLowerCase()}`,
          "mp4"
        );
        const draftUrl = URL.createObjectURL(draftMp4Blob);
        updateDownloadUrl(draftUrl);
        const a = document.createElement("a");
        a.href = draftUrl;
        a.download = draftFilename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        if (downloadProvenanceSidecar(draftFilename)) {
          message.info("Fichier de provenance joint à l’export brouillon (même nom, extension .provenance.json, sidecar local non signé).");
        }
        message.success("Export brouillon téléchargé (_BROUILLON, filigrané et non certifié).");
        return;
      }

      if (
        (values.exportType === "Piste audio seule" || values.exportType === "Piste audio MP3") &&
        (!values.audio || !values.voice)
      ) {
        message.error("Activez l'audio principal et la voix off pour exporter la piste audio.");
        return;
      }

      // All publication exports enforce strict edition gate (UI + execution path)
      const { tabs: revalidatedTabs, invalidatedStories } = revalidateApprovedTabs(
        latestTabs,
        config?.config
      );
      if (invalidatedStories.length > 0) {
        setTabs(revalidatedTabs);
        if (generationId) {
          updateGenerationData(generationId, revalidatedTabs);
        }
        const first = invalidatedStories[0];
        message.error(
          `${
            revalidatedTabs.length > 1 ? `Sujet #${first.index + 1} : ` : ""
          }${fr.editorial.approvalInvalidatedOnEdit}`
        );
        return;
      }

      const freshMediaRights = evaluateEditionMediaRights(revalidatedTabs);
      const executionCheck = validateExportExecution({
        tabs: revalidatedTabs,
        exportType: values.exportType,
        // Warn-only mode: keep editorial approval enforcement, surface rights gaps as warnings.
        hasUnvalidatedRights: false,
        mediaRightsReason: freshMediaRights.blockingReasons[0],
        productionContext: config?.config,
      });
      if (!executionCheck.allowed) {
        message.error(executionCheck.errorMessage || fr.editorial.approvalRequiredForDownload);
        return;
      }

      if (!latestManuscripts || latestManuscripts.length === 0) {
        message.error("Aucune prévisualisation prête pour l'exportation.");
        return;
      }

      if (values.exportType === "Piste audio seule" || values.exportType === "Piste audio MP3") {
        await downloadAudio(values.title, {
          format: values.exportType === "Piste audio MP3" ? "mp3" : "wav",
        });
        return;
      }

      // 1. Prepare export session (bounded media preload, <=2 TTS concurrency, shared timeline + WAV)
      const session = await prepareExportSession(
        latestManuscripts,
        config?.config?.player,
        {
          title: values.title || "video-actualite",
          exportType: values.exportType,
          logo: Boolean(values.logo),
          audio: Boolean(values.audio),
          voice: Boolean(values.voice),
          music: Boolean(values.music),
          defaultVoice: config?.config?.people?.default?.voice,
          signal: controller.signal,
        },
        (prog) => {
          setExportProgress(prog);
        }
      );

      // Persist any measured AudioBuffer durations & verify post-measurement approval integrity
      let finalApprovedTabs: Tab[] = revalidatedTabs;
      const measuredBuffers: Record<string, { duration: number }> = {};
      session.cues.forEach((cue) => {
        if (cue.audioBuffer && cue.audioBuffer.duration > 0) {
          measuredBuffers[`${cue.tabIndex}:${cue.segmentId}`] = cue.audioBuffer;
        }
      });
      if (Object.keys(measuredBuffers).length > 0) {
        const syncedTabsResult = syncEditionAudioTimeline(revalidatedTabs, measuredBuffers);
        if (syncedTabsResult.changed) {
          const postSyncRevalidation = revalidateApprovedTabs(
            syncedTabsResult.tabs,
            config?.config
          );
          setTabs(postSyncRevalidation.tabs);
          if (generationId) {
            updateGenerationData(generationId, postSyncRevalidation.tabs);
          }
          if (postSyncRevalidation.invalidatedStories.length > 0) {
            const labels = postSyncRevalidation.invalidatedStories
              .map((st) => `Sujet #${st.index + 1}`)
              .join(", ");
            setPostSyncWarning(
              `La durée audio mesurée a modifié la timeline (${labels}). Revalidez ci-dessous avant de relancer l'export certifié.`
            );
            message.error(fr.editorial.approvalInvalidatedOnEdit);
            return;
          }
          finalApprovedTabs = postSyncRevalidation.tabs;
        }
      }

      // 2. Request signed server-side ExportAuthorization token before muxing
      const resolvedGenerationId =
        generationId || config?.projectId || `gen-${Date.now()}`;
      const productionContext = extractApprovalProductionContext(config?.config);
      const expectedFingerprints = computeEditionExportFingerprints(
        finalApprovedTabs,
        productionContext
      );

      setExportProgress({
        percent: 23,
        phase: "auth",
        message: "Vérification serveur de l'approbation et des droits médias...",
      });

      const authRes = await fetch("/api/export/authorize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          generationId: resolvedGenerationId,
          tabs: finalApprovedTabs,
          productionContext,
          expectedFingerprints,
        }),
        signal: controller.signal,
      });
      const authJson = (await authRes.json().catch(() => null)) as {
        success?: boolean;
        authorization?: ExportAuthorization;
        error?: string;
      } | null;

      if (!authRes.ok || !authJson?.success || !authJson.authorization) {
        message.error(
          authJson?.error || "Autorisation serveur d'export vidéo refusée."
        );
        return;
      }

      const authorization = authJson.authorization;
      const authMetadata = {
        generationId: authorization.generationId,
        approvalFingerprint: authorization.approvalFingerprint,
        mediaRightsFingerprint: authorization.mediaRightsFingerprint,
        aiReviewFingerprint: authorization.aiReviewFingerprint,
        nonce: authorization.nonce,
      };
      const authHeaderStr = JSON.stringify(authorization);

      let finalBlob: Blob;
      const finalFilename = `${values.title || "video-actualite"}-${values.exportType.toLowerCase()}.mp4`;
      const expectedDuration = session.totalMixedDuration > 0 ? session.totalMixedDuration : 10;
      if (expectedDuration > 600) {
        throw new Error(
          `Durée totale de l'export (${Math.round(expectedDuration)} s) supérieure au maximum autorisé de 600 s (10 minutes). Réduisez le nombre de sujets ou la durée.`
        );
      }

      if (session.plan.strategy === "single_pass") {
        // Fast single-pass render & transcode for exports <= 55s / single-story
        const authorizedBundleBlob = await renderPreparedSinglePass(
          session,
          authMetadata,
          (prog) => setExportProgress(prog),
          controller.signal
        );
        try {
          setExportProgress({
            percent: 96,
            phase: "mux",
            message: "Encodage H.264/AAC et normalisation EBU R128 sur le serveur (peut prendre quelques dizaines de secondes)...",
          });

          const transcodeRes = await fetch("/api/transcode", {
            method: "POST",
            headers: {
              "Content-Type": authorizedBundleBlob.type || "application/x-ainews-frame-sequence",
              "X-Expected-Duration": String(expectedDuration),
              [EXPORT_AUTH_HEADER]: authHeaderStr,
            },
            body: authorizedBundleBlob,
            signal: controller.signal,
          });

          if (!transcodeRes.ok) {
            const errorBody = await transcodeRes.json().catch(() => null);
            throw new Error(errorBody?.error || `HTTP ${transcodeRes.status}`);
          }
          finalBlob = await transcodeRes.blob();
          if (controller.signal.aborted) {
            return;
          }
          if (finalBlob.type !== "video/mp4" || finalBlob.size === 0) {
            throw new Error("La réponse du serveur n’est pas un MP4 valide.");
          }
        } catch (transcodeErr) {
          if (isExportAbortError(transcodeErr) || controller.signal.aborted) {
            if (!cancelNotifiedRef.current) {
              cancelNotifiedRef.current = true;
              message.info("Export annulé.");
            }
            return;
          }
          console.error("[FFmpeg Transcode Request Error]:", transcodeErr);
          message.error(
            transcodeErr instanceof Error
              ? transcodeErr.message
              : "Échec de la conversion MP4. Veuillez vérifier que FFmpeg est installé."
          );
          return;
        }
      } else {
        // Multi-story (> 55s): render/upload one batch/story at a time, then concat with loudnorm on server
        let activeBatchId: string | null = null;
        try {
          setExportProgress({
            percent: 24,
            phase: "upload",
            message: `Initialisation de l'export multi-sujets (${session.plan.batches.length} lots)...`,
          });

          const startRes = await fetch("/api/transcode/batch/start", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              [EXPORT_AUTH_HEADER]: authHeaderStr,
            },
            body: JSON.stringify({
              totalBatches: session.plan.batches.length,
              expectedTotalDuration: expectedDuration,
              ...authMetadata,
            }),
            signal: controller.signal,
          });
          const startJson = (await startRes.json().catch(() => null)) as {
            success?: boolean;
            batchId?: string;
            error?: string;
          } | null;

          if (!startRes.ok || !startJson?.success || !startJson.batchId) {
            throw new Error(startJson?.error || `HTTP ${startRes.status}`);
          }
          activeBatchId = startJson.batchId;
          activeBatchSessionRef.current = { batchId: activeBatchId, authHeaderStr };

          await renderPreparedBatchesSequentially(
            session,
            authMetadata,
            async (bundleBlob, batch) => {
              const segRes = await fetch("/api/transcode/batch/segment", {
                method: "POST",
                headers: {
                  "Content-Type": bundleBlob.type || "application/x-ainews-frame-sequence",
                  "X-Expected-Duration": String(batch.durationSec),
                  "X-Transcode-Batch-Id": activeBatchId!,
                  "X-Transcode-Batch-Index": String(batch.batchIndex),
                  [EXPORT_AUTH_HEADER]: authHeaderStr,
                },
                body: bundleBlob,
                signal: controller.signal,
              });
              if (!segRes.ok) {
                const segErr = await segRes.json().catch(() => null);
                throw new Error(segErr?.error || `HTTP ${segRes.status}`);
              }
            },
            (prog) => setExportProgress(prog),
            controller.signal
          );

          setExportProgress({
            percent: 96,
            phase: "mux",
            message: "Assemblage FFmpeg des séquences & normalisation audio EBU R128 sur le serveur...",
          });

          const finalizeRes = await fetch("/api/transcode/batch/finalize", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Transcode-Batch-Id": activeBatchId,
              [EXPORT_AUTH_HEADER]: authHeaderStr,
            },
            body: JSON.stringify({ batchId: activeBatchId }),
            signal: controller.signal,
          });
          if (!finalizeRes.ok) {
            const finErr = await finalizeRes.json().catch(() => null);
            throw new Error(finErr?.error || `HTTP ${finalizeRes.status}`);
          }
          finalBlob = await finalizeRes.blob();
          if (controller.signal.aborted) {
            return;
          }
          if (finalBlob.type !== "video/mp4" || finalBlob.size === 0) {
            throw new Error("La réponse du serveur n’est pas un MP4 valide.");
          }
          activeBatchId = null;
          activeBatchSessionRef.current = null;
        } catch (batchErr) {
          const pendingBatch = activeBatchId
            ? { batchId: activeBatchId, authHeaderStr }
            : activeBatchSessionRef.current;
          activeBatchId = null;
          activeBatchSessionRef.current = null;
          if (pendingBatch) {
            abortActiveServerBatch(pendingBatch);
          }
          if (isExportAbortError(batchErr) || controller.signal.aborted) {
            if (!cancelNotifiedRef.current) {
              cancelNotifiedRef.current = true;
              message.info("Export annulé.");
            }
            return;
          }
          console.error("[FFmpeg Batch Transcode Request Error]:", batchErr);
          message.error(
            batchErr instanceof Error
              ? batchErr.message
              : "Échec de l'assemblage MP4 multi-sujets."
          );
          return;
        }
      }

      setExportProgress({
        percent: 100,
        phase: "done",
        message: "Fichier MP4 prêt.",
      });

      const finalUrl = URL.createObjectURL(finalBlob);
      updateDownloadUrl(finalUrl);

      // Trigger automatic file download
      const a = document.createElement("a");
      a.href = finalUrl;
      a.download = finalFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);

      if (downloadProvenanceSidecar(finalFilename)) {
        message.info("Fichier de provenance joint à l’export MP4 (même nom, extension .provenance.json, sidecar local non signé).");
      }

      message.success(fr.download.renderSuccess);
    } catch (err) {
      if (isExportAbortError(err) || controller.signal.aborted) {
        if (!cancelNotifiedRef.current) {
          cancelNotifiedRef.current = true;
          message.info("Export annulé.");
        }
        return;
      }
      message.error(err instanceof Error ? err.message : "Erreur lors du téléchargement");
    } finally {
      if (exportAbortControllerRef.current === controller) {
        exportAbortControllerRef.current = null;
      }
      setIsProcessing(false);
    }
  };

  const certifiedVideoTypes = videoTypes.filter((t) => t.name !== "Projet AI News Studio");
  const backupType = videoTypes.find((t) => t.name === "Projet AI News Studio");
  const isSelectedDraft = isDraftExportType(selectedExportType);
  const isSelectedBackup = selectedExportType === "Projet AI News Studio";
  const approvedCount = blockerSummary.gate.validCount;
  const totalStoriesCount = blockerSummary.gate.totalCount;

  const blockerStatusMeta = (kind: (typeof blockerSummary.blockers)[number]["kind"]) => {
    const label =
      kind === "media_rights"
        ? "Droits médias"
        : kind === "factual_unverified"
          ? "Faits"
          : kind === "unapproved_ai_media"
            ? "Visuel IA"
            : kind === "approval_invalidated"
              ? "Modifié"
              : kind === "missing_script"
                ? "Script"
                : kind === "research_blocker"
                  ? "Dossier"
                  : "À valider";
    const color =
      kind === "media_rights" || kind === "factual_unverified" ? "error" : "warning";
    return { label, color };
  };

  const groupedBlockers = (() => {
    const groups = new Map<
      string,
      {
        key: string;
        storyOrder?: number;
        storyTitle: string;
        items: (typeof blockerSummary.blockers)[number][];
      }
    >();
    for (const item of blockerSummary.blockers) {
      const key =
        item.storyId ||
        (typeof item.storyOrder === "number" ? `order-${item.storyOrder}` : item.id);
      const existing = groups.get(key);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.set(key, {
          key,
          storyOrder: item.storyOrder,
          storyTitle: item.storyTitle || item.message,
          items: [item],
        });
      }
    }
    return Array.from(groups.values());
  })();

  const modalFooter = (
    <div
      className="flex flex-wrap items-center justify-between gap-2 w-full"
      data-testid="export-modal-footer"
    >
      <Button
        size="middle"
        icon={<FileProtectOutlined />}
        onClick={exportRightsAuditLog}
        title="Télécharger l'audit légal et le registre des droits d'auteur du projet en JSON"
        className="max-w-full"
      >
        <span className="truncate">Exporter le registre des droits</span>
      </Button>

      <div className="flex items-center gap-2 ml-auto">
        <Button
          danger={isProcessing}
          onClick={isProcessing ? handleCancelExport : handleCloseModal}
        >
          {fr.editor.cancel}
        </Button>
        <Button
          type="primary"
          htmlType="submit"
          form="download-export-form"
          size="middle"
          loading={isProcessing}
          className={isSelectedDraft ? "bg-amber-600 hover:bg-amber-500" : undefined}
          icon={isProcessing ? <LoadingOutlined /> : isSelectedBackup ? <SaveOutlined /> : <DownloadOutlined />}
        >
          {isProcessing
            ? fr.download.renderingInProgress
            : isSelectedDraft
              ? "Exporter le brouillon"
              : isSelectedBackup
                ? "Sauvegarder .json"
                : fr.download.downloadVideo}
        </Button>
      </div>
    </div>
  );

  return (
    <Modal
      open={open}
      centered
      keyboard
      mask={{ closable: true }}
      focusable={{ focusTriggerAfterClose: !suppressFocusRestore }}
      onCancel={handleCloseModal}
      footer={modalFooter}
      width={880}
      className="export-download-modal"
      rootClassName="export-download-modal-root"
      title={
        <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
          <Typography.Title level={4} style={{ margin: 0 }}>
            {fr.download.modalTitle}
          </Typography.Title>
          <div className="flex flex-wrap items-center gap-1.5 text-xs font-normal">
            <Tag color={durationSummary.isBelowTarget ? "warning" : "blue"} className="!mr-0 font-semibold">
              {durationSummary.displayLabel}
            </Tag>
            <span className="text-gray-500 dark:text-gray-400">
              {durationSummary.totalWords} mots
              {durationSummary.hasMeasuredAudio ? " (audio mesuré)" : " (estimation)"}
            </span>
          </div>
        </div>
      }
    >
      {/* Clear 3-state export status strip */}
      <div
        className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-3"
        data-testid="export-state-summary"
      >
        <div
          className={`rounded-md border px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 ${
            blockerSummary.canExportCertified
              ? "border-green-200 dark:border-green-800/70 bg-green-50/70 dark:bg-green-950/30"
              : "border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30"
          }`}
        >
          <span className="font-semibold text-gray-800 dark:text-gray-100 truncate">
            Production certifié
          </span>
          <Tag
            color={blockerSummary.canExportCertified ? "success" : "error"}
            className="!mr-0 shrink-0 text-[10px]"
            icon={blockerSummary.canExportCertified ? <CheckCircleOutlined /> : <LockOutlined />}
          >
            {blockerSummary.canExportCertified
              ? "Prêt"
              : `${approvedCount}/${totalStoriesCount} validés`}
          </Tag>
        </div>
        <div className="rounded-md border border-amber-200 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/25 px-2.5 py-1.5 text-xs flex items-center justify-between gap-2">
          <span className="font-semibold text-amber-950 dark:text-amber-200 truncate">
            Brouillon / Test
          </span>
          <Tag color="warning" className="!mr-0 shrink-0 text-[10px]" icon={<ExperimentOutlined />}>
            Disponible
          </Tag>
        </div>
        <div className="rounded-md border border-slate-200 dark:border-gray-700 bg-slate-50/80 dark:bg-gray-800/50 px-2.5 py-1.5 text-xs flex items-center justify-between gap-2">
          <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
            Sauvegarde .json
          </span>
          <Tag color="blue" className="!mr-0 shrink-0 text-[10px]" icon={<SaveOutlined />}>
            Disponible
          </Tag>
        </div>
      </div>

      {postSyncWarning && (
        <Alert
          type="warning"
          showIcon
          closable
          onClose={() => setPostSyncWarning(null)}
          data-testid="export-post-sync-warning"
          className="mb-3 text-xs !py-2"
          title="Revalidation requise après synchronisation audio"
          description={postSyncWarning}
        />
      )}

      {durationSummary.shortfallWarning && (
        <Alert
          type="warning"
          showIcon
          className="mb-3 text-xs !py-2"
          title={durationSummary.shortfallWarning}
          action={
            onEnrichWithMultiSources ? (
              <Button
                size="small"
                type="primary"
                ghost
                loading={isEnrichingSources}
                disabled={isEnrichingSources || isProcessing}
                onClick={() => {
                  setIsEnrichingSources(true);
                  const firstStoryId = tabs[0]?.storyId || tabs[0]?.manuscript?.uniqueId;
                  void Promise.resolve(onEnrichWithMultiSources(firstStoryId)).finally(() =>
                    setIsEnrichingSources(false)
                  );
                }}
              >
                Enrichir avec d&apos;autres sources
              </Button>
            ) : undefined
          }
        />
      )}

      {/* Compact Blocking Locks List (all subjects visible & actionable) */}
      {blockerSummary.blockers.length > 0 && (
        <section
          className={`mb-3 rounded-lg border px-3 py-2 ${
            hasUnvalidatedRights
              ? "border-red-200 dark:border-red-900/70 bg-red-50/60 dark:bg-red-950/25"
              : "border-amber-200 dark:border-amber-800/70 bg-amber-50/50 dark:bg-amber-950/20"
          }`}
          data-testid="export-validation-list"
          aria-label="Validation éditoriale requise"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-900 dark:text-gray-100">
              <LockOutlined className={hasUnvalidatedRights ? "text-red-600" : "text-amber-600"} />
              <span>{blockerSummary.headline}</span>
            </div>
            <span className="text-[11px] text-gray-600 dark:text-gray-300">
              Bloque uniquement l&apos;export certifié.
            </span>
          </div>
          <ul className="space-y-1 mb-0 p-0 list-none">
            {groupedBlockers.map((group) => {
              const primaryItem =
                group.items.find((it) => it.actionTarget === "approve_story") || group.items[0];
              const isExpanded = !!expandedBlockerKeys[group.key];
              const hasMultiple = group.items.length > 1;
              return (
                <li
                  key={group.key}
                  data-testid={`export-blocker-row-${group.key}`}
                  className="rounded border border-slate-200/80 dark:border-gray-700 bg-white/90 dark:bg-gray-900/60 px-2 py-1 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      {typeof group.storyOrder === "number" && totalStoriesCount > 1 && (
                        <span className="shrink-0 font-mono text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          #{group.storyOrder}
                        </span>
                      )}
                      <span
                        className="min-w-0 flex-1 truncate font-medium text-gray-800 dark:text-gray-100"
                        title={group.storyTitle}
                      >
                        {group.storyTitle}
                      </span>
                      <div className="hidden sm:flex items-center gap-1 shrink-0">
                        {Array.from(new Set(group.items.map((it) => it.kind))).map((kind) => {
                          const meta = blockerStatusMeta(kind);
                          return (
                            <Tag key={kind} color={meta.color} className="!mr-0 text-[10px] leading-tight">
                              {meta.label}
                            </Tag>
                          );
                        })}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {hasMultiple && (
                        <Button
                          size="small"
                          type="text"
                          className="!px-1 !py-0 !h-6 text-[11px] text-slate-500"
                          aria-expanded={isExpanded}
                          aria-label={
                            isExpanded
                              ? `Masquer les détails du sujet ${group.storyOrder ?? ""}`
                              : `Voir les ${group.items.length} verrous du sujet ${group.storyOrder ?? ""}`
                          }
                          onClick={() =>
                            setExpandedBlockerKeys((prev) => ({
                              ...prev,
                              [group.key]: !prev[group.key],
                            }))
                          }
                          icon={isExpanded ? <UpOutlined /> : <DownOutlined />}
                        >
                          {group.items.length}
                        </Button>
                      )}
                      {onJumpToBlocker && primaryItem && (
                        <Button
                          size="small"
                          type="link"
                          className="!px-1.5 !py-0 !h-6 shrink-0 text-xs font-semibold"
                          onClick={() => {
                            setSuppressFocusRestore(true);
                            setOpen(false);
                            onJumpToBlocker({
                              storyId: primaryItem.storyId,
                              segmentId: primaryItem.segmentId,
                              actionTarget: primaryItem.actionTarget,
                            });
                          }}
                        >
                          {primaryItem.actionLabel}
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="flex sm:hidden flex-wrap items-center gap-1 mt-1">
                    {Array.from(new Set(group.items.map((it) => it.kind))).map((kind) => {
                      const meta = blockerStatusMeta(kind);
                      return (
                        <Tag key={kind} color={meta.color} className="!mr-0 text-[10px] leading-tight">
                          {meta.label}
                        </Tag>
                      );
                    })}
                  </div>
                  {isExpanded && (
                    <div className="mt-1.5 pt-1.5 border-t border-slate-200/70 dark:border-gray-700/70 space-y-1">
                      {group.items.map((item) => {
                        const meta = blockerStatusMeta(item.kind);
                        return (
                          <div
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300"
                          >
                            <div className="flex items-center gap-1.5 min-w-0 flex-1">
                              <Tag color={meta.color} className="!mr-0 shrink-0 text-[10px]">
                                {meta.label}
                              </Tag>
                              <span className="min-w-0 break-words">{item.message}</span>
                            </div>
                            {onJumpToBlocker && (
                              <Button
                                size="small"
                                type="link"
                                className="!px-1 !py-0 !h-5 shrink-0 text-[11px]"
                                onClick={() => {
                                  setSuppressFocusRestore(true);
                                  setOpen(false);
                                  onJumpToBlocker({
                                    storyId: item.storyId,
                                    segmentId: item.segmentId,
                                    actionTarget: item.actionTarget,
                                  });
                                }}
                              >
                                {item.actionLabel}
                              </Button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Compact Informative Indicators (strictly non-blocking, expandable details) */}
      {(blockerSummary.informativeNotes.length > 0 || backupWarnings.length > 0) && (
        <section
          className="mb-3 rounded-lg border border-slate-200 dark:border-gray-700 bg-slate-50/70 dark:bg-gray-800/40 px-3 py-2"
          data-testid="export-editorial-indicators"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Indicateurs informatifs (non bloquants) · {blockerSummary.informativeNotes.length}
              {backupWarnings.length > 0 ? ` · ${backupWarnings.length} alerte(s) JSON` : ""}
            </span>
            <Button
              size="small"
              type="text"
              icon={showIndicatorDetails ? <UpOutlined /> : <DownOutlined />}
              className="!px-1 !py-0 !h-6 text-[11px]"
              onClick={() => setShowIndicatorDetails((v) => !v)}
              aria-expanded={showIndicatorDetails}
            >
              {showIndicatorDetails ? "Masquer" : "Détails"}
            </Button>
          </div>
          {!showIndicatorDetails && blockerSummary.informativeNotes.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {blockerSummary.informativeNotes.slice(0, 6).map((note) => (
                <Tag key={note.id} color="default" className="!mr-0 text-[10px]" title={note.detail}>
                  {note.storyOrder ? `#${note.storyOrder} · ` : ""}
                  {note.label}
                </Tag>
              ))}
              {blockerSummary.informativeNotes.length > 6 && (
                <Tag color="default" className="!mr-0 text-[10px]">
                  +{blockerSummary.informativeNotes.length - 6} autres
                </Tag>
              )}
            </div>
          )}
          {showIndicatorDetails && (
            <div className="mt-2 space-y-2">
              {blockerSummary.informativeNotes.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {blockerSummary.informativeNotes.map((note) => (
                    <Tag key={note.id} color="default" className="!mr-0 text-[10px]" title={note.detail}>
                      {note.storyOrder ? `#${note.storyOrder} · ` : ""}
                      {note.label}
                      {note.detail ? ` (${note.detail})` : ""}
                    </Tag>
                  ))}
                </div>
              )}
              {backupWarnings.length > 0 && (
                <div className="rounded border border-blue-200 dark:border-blue-900/60 bg-blue-50/50 dark:bg-blue-950/25 px-2.5 py-1.5 text-[11px] text-blue-950 dark:text-blue-200">
                  <div className="font-semibold mb-0.5">
                    Avertissements de conformité sauvegarde JSON (.json) :
                  </div>
                  <ul className="list-disc list-inside space-y-0.5 mb-0">
                    {backupWarnings.map((warn, idx) => (
                      <li key={`backup-warn-${idx}`}>{warn}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {blockerSummary.hasMediaRightsWarnings && (
        <Alert
          type="warning"
          showIcon
          className="mb-3 text-xs"
          data-testid="media-rights-warning-banner"
          title={`Export autorisé avec avertissement — ${blockerSummary.mediaRightsWarnings.length} média(x) à vérifier`}
          description={
            <div className="space-y-1 mt-1">
              <div>
                Les clips ci-dessous ne bloquent pas l&apos;export, mais vérifiez leurs droits avant publication publique.
              </div>
              <ul className="mb-0 pl-4 list-disc space-y-0.5 text-[11px]">
                {blockerSummary.mediaRightsWarnings.slice(0, 5).map((w) => (
                  <li key={w.id}>{w.message}</li>
                ))}
              </ul>
            </div>
          }
        />
      )}

      <Form
        id="download-export-form"
        form={downloadForm}
        onFinish={handleDownload}
        layout="vertical"
        initialValues={{
          title: defaultExportFilename,
          exportType: isApproved ? "Vertical" : "Projet AI News Studio",
          logo: true,
          audio: true,
          voice: true,
          music: true,
        }}
      >
        <Form.Item
          name="title"
          label={fr.download.filenameLabel}
          rules={[{ required: true }]}
          className="!mb-3"
        >
          <Input placeholder="nom-fichier-export" />
        </Form.Item>

        <Form.Item name="exportType" label={fr.download.formatLabel} className="!mb-3">
          <Radio.Group className="w-full flex flex-col gap-2.5">
            {/* 1. Certified Production Export */}
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-600 dark:text-gray-300 mb-1.5 flex items-center gap-1.5">
                {blockerSummary.canExportCertified ? (
                  <CheckCircleOutlined className="text-green-600" />
                ) : (
                  <LockOutlined className="text-red-500" />
                )}
                <span>Export Production certifié</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {certifiedVideoTypes.map((t) => {
                  const isBlockedByApproval = !isApproved;
                  const isExportRestricted = isBlockedByApproval;
                  return (
                    <Radio
                      key={t.name}
                      value={t.name}
                      className="w-full !mr-0 flex items-start p-2 rounded border border-gray-200 dark:border-gray-700 hover:border-blue-400"
                      disabled={isExportRestricted}
                    >
                      <div className="w-full min-w-0">
                        <div className="font-semibold text-xs">{t.label}</div>
                        <div className="text-[11px] text-gray-500 leading-snug">{t.description}</div>
                        {hasUnvalidatedRights && !isBlockedByApproval && (
                          <div className="text-[10px] text-amber-700 dark:text-amber-400 font-medium mt-0.5 flex items-center gap-1">
                            <ExclamationCircleOutlined /> Droits à vérifier (export autorisé)
                          </div>
                        )}
                        {isBlockedByApproval && (
                          <div className="text-[10px] text-orange-600 mt-0.5 flex items-center gap-1">
                            <LockOutlined /> {fr.editorial.approvalRequired}
                          </div>
                        )}
                      </div>
                    </Radio>
                  );
                })}
              </div>
            </div>

            <Divider className="!my-0.5" />

            {/* 2. Draft / Test Export */}
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400 flex items-center gap-1.5 mb-1.5">
                <ExperimentOutlined /> Export Brouillon / Test (non certifié)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {draftTypes.map((t) => (
                  <Radio
                    key={t.name}
                    value={t.name}
                    className="w-full !mr-0 flex items-start p-2 rounded border border-amber-200 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/20 hover:border-amber-400"
                  >
                    <div className="w-full min-w-0">
                      <div className="font-semibold text-xs text-amber-950 dark:text-amber-200">{t.label}</div>
                      <div className="text-[11px] text-amber-800/80 dark:text-amber-300/80 leading-snug">{t.description}</div>
                    </div>
                  </Radio>
                ))}
              </div>
            </div>

            {/* 3. JSON Project Backup */}
            {backupType && (
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5 mb-1.5">
                  <SaveOutlined /> Sauvegarde de projet (.json)
                </div>
                <Radio
                  key={backupType.name}
                  value={backupType.name}
                  className="w-full !mr-0 flex items-start p-2 rounded border border-slate-200 dark:border-gray-700 bg-slate-50/60 dark:bg-gray-800/40 hover:border-blue-400"
                >
                  <div className="w-full min-w-0">
                    <div className="font-semibold text-xs">{backupType.label}</div>
                    <div className="text-[11px] text-gray-500 leading-snug">{backupType.description}</div>
                  </div>
                </Radio>
              </div>
            )}
          </Radio.Group>
        </Form.Item>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 bg-gray-50 dark:bg-gray-800 rounded-lg mb-3">
          <Form.Item name="logo" label={fr.download.includeLogo} valuePropName="checked" className="!mb-0">
            <Switch size="small" />
          </Form.Item>
          <Form.Item name="audio" label={fr.download.masterAudio} valuePropName="checked" className="!mb-0">
            <Switch size="small" />
          </Form.Item>
          <Form.Item name="voice" label={fr.download.voiceover} valuePropName="checked" className="!mb-0">
            <Switch size="small" />
          </Form.Item>
          <Form.Item name="music" label={fr.download.backgroundMusic} valuePropName="checked" className="!mb-0">
            <Switch size="small" />
          </Form.Item>
        </div>

        <section className="mb-3 border border-gray-200 dark:border-gray-700 rounded-lg p-2.5 bg-gray-50 dark:bg-gray-800/60" aria-label="Mention de transparence IA">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">
              Mention de transparence — article 50 du règlement européen sur l’IA
            </div>
            {aiActDisclosure.text && (
              <Button size="small" onClick={() => void copyMetadata("Mention IA", aiActDisclosure.text ?? "")}>
                Copier
              </Button>
            )}
          </div>
          <p className="text-[11px] text-gray-600 dark:text-gray-400 mb-0">
            {aiActDisclosure.text ??
              "Aucun contenu de synthèse détecté dans ce projet (ni voix de synthèse, ni visuel IA) — aucune mention IA n’est requise."}
          </p>
          {aiActDisclosure.text && !isApproved && (
            <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1 mb-0">
              Relecture humaine (P0-A) non terminée : la mention « vérifié par la rédaction » ne sera ajoutée qu’après validation. Cette mention est informative et ne bloque pas l’export.
            </p>
          )}
        </section>

        <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 mb-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-lg">
          <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">
            Sous-titres synchronisés (UTF-8)
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="small"
              icon={<FileTextOutlined />}
              disabled={!processedManuscripts.length || isProcessing}
              onClick={() => handleExportSidecar("srt")}
            >
              Télécharger .srt
            </Button>
            <Button
              size="small"
              icon={<FileTextOutlined />}
              disabled={!processedManuscripts.length || isProcessing}
              onClick={() => handleExportSidecar("vtt")}
            >
              Télécharger .vtt
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3 p-2.5 mb-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-lg">
          <div className="flex items-start gap-3 min-w-0">
            <canvas
              ref={coverPreviewRef}
              width={COVER_PREVIEW_WIDTH}
              height={COVER_PREVIEW_HEIGHT}
              className="rounded border border-gray-300 dark:border-gray-600 bg-black shrink-0"
              aria-label="Aperçu de l'image de couverture (recadrage grille 3:4)"
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">
                Image de couverture (1080×1920)
              </div>
              <p className="text-[11px] text-gray-600 dark:text-gray-400 mb-1">
                Titre, sujet et rubrique placés dans la zone sûre centrale 1080×1080 (lisible en grille 1:1 et 3:4). L’aperçu montre le recadrage grille 3:4 de TikTok.
              </p>
              <p className="text-[11px] text-gray-600 dark:text-gray-400 mb-0 truncate">
                « {coverInputs.headline} » — {coverInputs.badgeLabel}
              </p>
              {!isApproved && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1 mb-0">
                  Brouillon non certifié : filigrane « BROUILLON NON CERTIFIÉ » et suffixe _BROUILLON. L’export certifié exige la validation (P0-A).
                </p>
              )}
            </div>
          </div>
          <Button
            size="small"
            icon={<FileImageOutlined />}
            disabled={!processedManuscripts.length || isProcessing}
            onClick={() => void handleExportCoverFrame()}
          >
            Télécharger la couverture (.png)
          </Button>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3 p-2.5 mb-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-lg">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">
              Carrousel PNG — TikTok Photo Mode ({carouselSlides ? `${carouselSlides.length} diapositives` : "5 à 8 diapositives"})
            </div>
            <p className="text-[11px] text-gray-600 dark:text-gray-400 mb-1">
              Accroche, un fait vérifié par diapositive (15 à 25 mots, source et date visibles), puis sources et « Suite en vidéo ». PNG téléchargés un par un, sans archive ZIP.
            </p>
            <Radio.Group
              size="small"
              value={carouselFormat}
              onChange={(event) => setCarouselFormat(event.target.value as CarouselFormat)}
              disabled={isProcessing || isCarouselExporting}
              className="mb-1"
            >
              <Radio value="1080x1920">1080×1920 (9:16)</Radio>
              <Radio value="1080x1350">1080×1350 (4:5)</Radio>
            </Radio.Group>
            {carouselSlides ? (
              <p className="text-[11px] text-gray-600 dark:text-gray-400 mb-0 truncate">
                « {carouselSlides[0]?.headline} » — {carouselSlides.length} diapositives
              </p>
            ) : (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 mb-0">
                Au moins 3 faits vérifiés et une accroche sont nécessaires pour générer le carrousel.
              </p>
            )}
            {!isApproved && carouselSlides && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1 mb-0">
                Brouillon non certifié : filigrane « BROUILLON NON CERTIFIÉ » et suffixe _BROUILLON. L’export certifié exige la validation (P0-A).
              </p>
            )}
            {carouselSlides && (
              <div className="flex items-start gap-2 mt-2">
                <Input.TextArea aria-label="Légende du carrousel" value={carouselCaption} readOnly autoSize={{ minRows: 2, maxRows: 4 }} />
                <Button size="small" onClick={() => void copyMetadata("Légende du carrousel", carouselCaption)}>
                  Copier
                </Button>
              </div>
            )}
          </div>
          <Button
            size="small"
            icon={<FileImageOutlined />}
            disabled={!carouselSlides || isProcessing || isCarouselExporting}
            loading={isCarouselExporting}
            onClick={() => void handleExportCarousel()}
          >
            Télécharger le carrousel (.png)
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 mb-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-lg">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">
              Provenance de l&apos;export (JSON)
            </div>
            <p className="text-[11px] text-gray-600 dark:text-gray-400 mb-0">
              Fichier provenance.json lisible par machine : identifiant de l&apos;édition, état de la relecture (P0-A), provenance de chaque segment, voix TTS et mention article 50. Sidecar local non signé, sans signature C2PA.
            </p>
            {!isApproved && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1 mb-0">
                Relecture humaine (P0-A) non terminée : le fichier reflète l&apos;état brouillon.
              </p>
            )}
          </div>
          <Button
            size="small"
            icon={<FileTextOutlined />}
            disabled={!processedManuscripts.length || isProcessing}
            onClick={handleExportProvenance}
          >
            Télécharger provenance.json
          </Button>
        </div>

        <section className="mb-3 border-t border-gray-200 dark:border-gray-700 pt-3" aria-labelledby="tiktok-metadata-heading">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <Typography.Title id="tiktok-metadata-heading" level={5} className="!mb-0 text-sm">
              Métadonnées TikTok
            </Typography.Title>
            <Button
              size="small"
              onClick={() => void handleGenerateMetadata()}
              loading={isMetadataLoading}
              disabled={metadataFacts.length === 0 || isProcessing}
            >
              Générer depuis les faits du script
            </Button>
            <Button
              size="small"
              onClick={() => void copyMetadata("Pack réseaux sociaux", socialPack.text)}
              disabled={!tiktokMetadata || isProcessing}
            >
              Copier le pack complet
            </Button>
          </div>
          {tiktokMetadata && (
            <div className="space-y-2">
              {([
                ["Titre", tiktokMetadata.title],
                ["Accroche", socialPack.hook],
                ["Résumé", socialPack.summary],
                ["Description", tiktokMetadata.caption],
                ["Source", socialPack.sourceAttribution],
                ["Hashtags", tiktokMetadata.hashtags.join(" ")],
              ] as const)
                .filter(([, value]) => value.trim().length > 0)
                .map(([label, value]) => (
                <div key={label} className="flex items-start gap-2">
                  <Input.TextArea aria-label={label} value={value} readOnly autoSize={{ minRows: 1, maxRows: 4 }} />
                  <Button size="small" onClick={() => void copyMetadata(label, value)}>Copier</Button>
                </div>
              ))}
            </div>
          )}
        </section>

        {isProcessing && (
          <div className="mb-3 p-3 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-lg">
            <div className="flex justify-between items-center gap-2 mb-1 text-xs font-semibold text-blue-900 dark:text-blue-200">
              <span>
                {exportProgress.phase
                  ? EXPORT_PHASE_LABELS[exportProgress.phase]
                  : fr.download.renderingInProgress}
              </span>
              <div className="flex items-center gap-2">
                {(exportProgress.phase === "upload" || exportProgress.phase === "mux") && muxElapsedSec > 0 && (
                  <span className="font-mono text-[11px] text-blue-700 dark:text-blue-300">
                    {muxElapsedSec} s
                  </span>
                )}
                <span>{exportProgress.percent}%</span>
              </div>
            </div>
            <Progress percent={exportProgress.percent} showInfo={false} status="active" strokeColor="#2563eb" />
            <div className="text-[11px] text-gray-600 dark:text-gray-300 mt-1.5 text-center font-mono">
              {exportProgress.message}
            </div>
            {(exportProgress.phase === "upload" || exportProgress.phase === "mux") && (
              <div className="text-[11px] text-blue-800/80 dark:text-blue-300/80 mt-1 text-center">
                Encodage serveur en cours : l&apos;opération se poursuit sans figer l&apos;interface.
              </div>
            )}
            <div className="flex justify-center mt-2">
              <Button size="small" danger onClick={handleCancelExport}>
                Annuler l&apos;export
              </Button>
            </div>
          </div>
        )}

        {downloadUrl && (
          <Alert
            type="success"
            title={fr.download.renderSuccess}
            description={
              <a href={downloadUrl} target="_blank" rel="noreferrer" className="text-blue-600 underline text-xs">
                {fr.download.manualDownloadLink}
              </a>
            }
            className="mb-3"
          />
        )}

        {mediaAttributions.length > 0 && (
          <div className="mb-1 p-2.5 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-lg">
            <div className="text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1 flex items-center gap-1.5">
              <span>⚖️</span>
              <span>Crédits médias & droits d&apos;utilisation :</span>
            </div>
            <ul className="list-disc list-inside text-[11px] text-gray-600 dark:text-gray-400 space-y-0.5 mb-0">
              {mediaAttributions.map((attr, idx) => (
                <li key={idx} className="truncate">
                  {attr.licenseUrl ? (
                    <a href={attr.licenseUrl} target="_blank" rel="noreferrer" className="underline">
                      {attr.text}
                    </a>
                  ) : attr.text}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Form>
    </Modal>
  );
};

export default DownloadModal;
