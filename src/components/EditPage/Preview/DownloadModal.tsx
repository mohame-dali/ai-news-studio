import React, { FC, useState, useMemo, useRef, useEffect, useCallback } from "react";
import { Alert, Button, Divider, Form, Input, Modal, Progress, Radio, Switch, Tag, Typography, message } from "antd";
import { DownloadOutlined, ExperimentOutlined, FileProtectOutlined, FileTextOutlined, LoadingOutlined, LockOutlined } from "@ant-design/icons";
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
  const { tabs, processedManuscripts, config, edition, generationId, setTabs } = useGlobalState();
  const [isEnrichingSources, setIsEnrichingSources] = useState(false);
  const [downloadForm] = Form.useForm<FormType>();
  const selectedExportType = Form.useWatch("exportType", downloadForm);
  const selectedTitle = Form.useWatch("title", downloadForm);
  const [isProcessing, setIsProcessing] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const activeDownloadUrlRef = useRef<string | null>(null);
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
  }, [abortActiveServerBatch, updateDownloadUrl]);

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
    } else {
      if (exportAbortControllerRef.current && !exportAbortControllerRef.current.signal.aborted) {
        exportAbortControllerRef.current.abort();
        const batchSession = activeBatchSessionRef.current;
        if (batchSession) {
          activeBatchSessionRef.current = null;
          abortActiveServerBatch(batchSession);
        }
      }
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

  const durationSummary = useMemo(
    () =>
      estimateEditionDurationSummary({
        tabs,
        broadcastStyle: edition?.broadcastStyle,
        targetDurationSec: edition?.broadcastStyle === "ONE_MINUTE_BRIEF" ? 60 : undefined,
      }),
    [tabs, edition?.broadcastStyle]
  );

  const buildCompleteBackupRecord = (): GenerationRecord => {
    const existing = generationId ? getGeneration(generationId) : null;
    const nowIso = new Date().toISOString();
    const resolvedId = generationId || existing?.id || config?.projectId || `proj-${Date.now()}`;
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
  };

  const backupWarnings = useMemo(
    () => evaluateBackupComplianceWarnings(buildCompleteBackupRecord()),
    [tabs, config?.config, edition, generationId, editorialStatus]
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

  const handleDownload = async (values: FormType) => {
    if (exportAbortControllerRef.current && !exportAbortControllerRef.current.signal.aborted) {
      exportAbortControllerRef.current.abort();
    }
    const controller = new AbortController();
    exportAbortControllerRef.current = controller;
    cancelNotifiedRef.current = false;
    activeBatchSessionRef.current = null;
    setMuxElapsedSec(0);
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
        hasUnvalidatedRights: !freshMediaRights.canExport,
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

  return (
    <Modal
      open={open}
      onCancel={handleCloseModal}
      footer={null}
      width={560}
      title={<Typography.Title level={3} style={{ margin: 0 }}>{fr.download.modalTitle}</Typography.Title>}
    >
      {/* Duration estimate vs target before export */}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <Tag color={durationSummary.isBelowTarget ? "warning" : "blue"} className="!mr-0 font-semibold">
          {durationSummary.displayLabel}
        </Tag>
        <span className="text-gray-500 dark:text-gray-400">
          {durationSummary.totalWords} mots
          {durationSummary.hasMeasuredAudio ? " (audio mesuré)" : " (estimation)"}
        </span>
      </div>
      {durationSummary.shortfallWarning && (
        <Alert
          type="warning"
          showIcon
          className="mb-3 text-xs"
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
                Enrichir avec d&apos;autres sources (avis &amp; contexte)
              </Button>
            ) : undefined
          }
        />
      )}

      {/* Blocking locks (real export blockers with direct jump actions) */}
      {blockerSummary.blockers.length > 0 && (
        <Alert
          type={hasUnvalidatedRights ? "error" : "warning"}
          showIcon
          icon={<LockOutlined />}
          title={blockerSummary.headline}
          description={
            <div className="space-y-2 mt-1">
              <p className="text-xs text-gray-700 dark:text-gray-300 mb-0">
                Ces verrous bloquent uniquement l&apos;<strong>export Production certifié</strong>. L&apos;<strong>export Brouillon / Test</strong> et la sauvegarde <code>.json</code> restent accessibles.
              </p>
              <ul className="space-y-1.5 text-xs mb-0">
                {blockerSummary.blockers.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start justify-between gap-2 rounded border border-red-200/70 dark:border-red-900/50 bg-white/60 dark:bg-gray-900/40 px-2 py-1"
                  >
                    <span className="min-w-0 font-medium">{item.message}</span>
                    {onJumpToBlocker && (
                      <Button
                        size="small"
                        type="link"
                        className="!px-1 !py-0 !h-auto shrink-0 text-xs font-semibold"
                        onClick={() => {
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
                  </li>
                ))}
              </ul>
            </div>
          }
          className="mb-3"
        />
      )}

      {/* Informative notes (strictly non-blocking) */}
      {blockerSummary.informativeNotes.length > 0 && (
        <div className="mb-4 p-2.5 rounded-lg border border-slate-200 dark:border-gray-700 bg-slate-50/70 dark:bg-gray-800/40">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
            Indicateurs informatifs (ne bloquent pas l&apos;export)
          </div>
          <div className="flex flex-wrap gap-1.5">
            {blockerSummary.informativeNotes.map((note) => (
              <Tag key={note.id} color="default" className="!mr-0 text-[11px]" title={note.detail}>
                {note.storyOrder ? `#${note.storyOrder} · ` : ""}
                {note.label}
              </Tag>
            ))}
          </div>
        </div>
      )}

      {backupWarnings.length > 0 && (
        <Alert
          type="info"
          showIcon
          title="Sauvegarde JSON complète (.json) — avertissements de conformité"
          description={
            <ul className="list-disc list-inside text-xs mt-1 space-y-0.5">
              {backupWarnings.map((warn, idx) => (
                <li key={`backup-warn-${idx}`}>{warn}</li>
              ))}
            </ul>
          }
          className="mb-4"
        />
      )}

      <Form
        form={downloadForm}
        onFinish={handleDownload}
        layout="vertical"
        initialValues={{
          title: defaultExportFilename,
          exportType: isApproved && !hasUnvalidatedRights ? "Vertical" : "Projet AI News Studio",
          logo: true,
          audio: true,
          voice: true,
          music: true,
        }}
      >
        <Form.Item name="title" label={fr.download.filenameLabel} rules={[{ required: true }]}>
          <Input placeholder="nom-fichier-export" />
        </Form.Item>

        <Form.Item name="exportType" label={fr.download.formatLabel}>
          <Radio.Group className="w-full flex flex-col gap-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              Export Production certifié
            </div>
            {videoTypes.map((t) => {
              const isBlockedByApproval = t.name !== "Projet AI News Studio" && !isApproved;
              const isBlockedByRights = t.name !== "Projet AI News Studio" && hasUnvalidatedRights;
              const isExportRestricted = isBlockedByApproval || isBlockedByRights;
              return (
                <Radio
                  key={t.name}
                  value={t.name}
                  className="w-full !mr-0 flex items-start p-2 rounded border border-gray-100 hover:border-blue-400"
                  disabled={isExportRestricted}
                >
                  <div className="w-full">
                    <div className="font-semibold text-sm">{t.label}</div>
                    <div className="text-xs text-gray-500">{t.description}</div>
                    {isBlockedByRights && (
                      <div className="text-xs text-red-600 font-semibold mt-1 flex items-center gap-1">
                        <LockOutlined /> Licence média externe non certifiée
                      </div>
                    )}
                    {isBlockedByApproval && !isBlockedByRights && (
                      <div className="text-xs text-orange-600 mt-1 flex items-center gap-1">
                        <LockOutlined /> {fr.editorial.approvalRequired}
                      </div>
                    )}
                  </div>
                </Radio>
              );
            })}

            <Divider className="!my-1" />
            <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
              <ExperimentOutlined /> Export Brouillon / Test (non certifié)
            </div>
            {draftTypes.map((t) => (
              <Radio
                key={t.name}
                value={t.name}
                className="w-full !mr-0 flex items-start p-2 rounded border border-amber-200 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/20 hover:border-amber-400"
              >
                <div className="w-full">
                  <div className="font-semibold text-sm text-amber-950 dark:text-amber-200">{t.label}</div>
                  <div className="text-xs text-amber-800/80 dark:text-amber-300/80">{t.description}</div>
                </div>
              </Radio>
            ))}
          </Radio.Group>
        </Form.Item>

        <div className="grid grid-cols-2 gap-4 p-3 bg-gray-50 dark:bg-gray-800 rounded-lg mb-4">
          <Form.Item name="logo" label={fr.download.includeLogo} valuePropName="checked" className="mb-0">
            <Switch />
          </Form.Item>
          <Form.Item name="audio" label={fr.download.masterAudio} valuePropName="checked" className="mb-0">
            <Switch />
          </Form.Item>
          <Form.Item name="voice" label={fr.download.voiceover} valuePropName="checked" className="mb-0">
            <Switch />
          </Form.Item>
          <Form.Item name="music" label={fr.download.backgroundMusic} valuePropName="checked" className="mb-0">
            <Switch />
          </Form.Item>
        </div>

        <section className="mb-4 border-t border-gray-200 dark:border-gray-700 pt-4" aria-labelledby="tiktok-metadata-heading">
          <Typography.Title id="tiktok-metadata-heading" level={5} className="!mb-2">
            Métadonnées TikTok
          </Typography.Title>
          <Button
            onClick={() => void handleGenerateMetadata()}
            loading={isMetadataLoading}
            disabled={metadataFacts.length === 0 || isProcessing}
            className="mb-3"
          >
            Générer depuis les faits du script
          </Button>
          {tiktokMetadata && (
            <div className="space-y-2">
              {([
                ["Titre", tiktokMetadata.title],
                ["Description", tiktokMetadata.caption],
                ["Hashtags", tiktokMetadata.hashtags.join(" ")],
              ] as const).map(([label, value]) => (
                <div key={label} className="flex items-start gap-2">
                  <Input.TextArea aria-label={label} value={value} readOnly autoSize={{ minRows: 1, maxRows: 4 }} />
                  <Button onClick={() => void copyMetadata(label, value)}>Copier</Button>
                </div>
              ))}
            </div>
          )}
        </section>

        {isProcessing && (
          <div className="mb-4 p-4 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-lg">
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
            <div className="text-[11px] text-gray-600 dark:text-gray-300 mt-2 text-center font-mono">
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
            className="mb-4"
          />
        )}

        {mediaAttributions.length > 0 && (
          <div className="mb-4 p-3 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-lg">
            <div className="text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1 flex items-center gap-1.5">
              <span>⚖️</span>
              <span>Crédits médias & droits d'utilisation :</span>
            </div>
            <ul className="list-disc list-inside text-[11px] text-gray-600 dark:text-gray-400 space-y-0.5">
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

        <div className="flex flex-wrap items-center justify-between gap-2 p-3 mb-4 bg-gray-50 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-lg">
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

        <div className="flex items-center justify-between gap-2 pt-3 border-t border-gray-100 dark:border-gray-800 mt-2">
          <Button
            icon={<FileProtectOutlined />}
            onClick={exportRightsAuditLog}
            title="Télécharger l'audit légal et le registre des droits d'auteur du projet en JSON"
          >
            Exporter le registre des droits
          </Button>

          <div className="flex gap-2">
            <Button
              danger={isProcessing}
              onClick={isProcessing ? handleCancelExport : handleCloseModal}
            >
              {fr.editor.cancel}
            </Button>
            <Button
              type="primary"
              htmlType="submit"
              size="large"
              loading={isProcessing}
              className={isDraftExportType(selectedExportType) ? "bg-amber-600 hover:bg-amber-500" : undefined}
              icon={isProcessing ? <LoadingOutlined /> : <DownloadOutlined />}
            >
              {isProcessing
                ? fr.download.renderingInProgress
                : isDraftExportType(selectedExportType)
                  ? "Exporter le brouillon"
                  : fr.download.downloadVideo}
            </Button>
          </div>
        </div>
      </Form>
    </Modal>
  );
};

export default DownloadModal;
