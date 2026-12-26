import React, { FC, Suspense, lazy, useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Badge,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Dropdown,
  Flex,
  Input,
  MenuProps,
  Modal,
  Row,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  AuditOutlined,
  BgColorsOutlined,
  BulbOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  EyeOutlined,
  GlobalOutlined,
  HistoryOutlined,
  LinkOutlined,
  SafetyCertificateOutlined,
  SoundOutlined,
  ThunderboltOutlined,
  WarningOutlined,
  YoutubeOutlined,
} from "@ant-design/icons";
import {
  ArticleSourceData,
  CustomAudioType,
  EditorialBeats,
  EditorialStatus,
  HybridEditorialFormatMode,
  NewsSceneSpec,
  ResolvedStoryFormat,
  SegmentType,
  Tab,
  TranscriptDossier,
} from "@/types";
import {
  DEFAULT_EDITORIAL_STYLE_PRESET,
  editorialStylePresets,
  resolveEditorialFormatPreset,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import { fr } from "@/lib/i18n";
import {
  evaluateScriptQuality,
  verifyScriptAgainstSource,
} from "@/lib/editorialVerifier";
import {
  detectScriptDateConsistencyWarnings,
  recomputeTabEditorialIntelligence,
} from "@/lib/editorialIntelligence";
import {
  planTabFormatModeChange,
  storyInvolvesFrance,
} from "@/lib/articleGenerator";
import { formatDynamicSlotLabel } from "@/lib/editorialRules";
import {
  buildSlotsFromSegments,
  buildVisualSequenceFromSegments,
  evaluateScriptRichness,
} from "@/lib/scriptEngine/scriptRichnessAdapter";
import { auditBroadcastCraft } from "@/lib/scriptEngine/broadcastCraftAudit";
import { createScriptSnapshot } from "@/lib/scriptFingerprint";
import {
  evaluateScriptGenerationReadiness,
  hasValidStoryScript,
} from "@/lib/editorialGate";
import {
  evaluateStoryFactualTraceabilityGate,
  FIVE_WAY_EPISTEMIC_LABELS_FR,
  type FiveWayEpistemicCategory,
} from "@/lib/factualTraceability";
import { estimateEditionDurationSummary } from "@/lib/exportBlockers";
import { evaluateSegmentMediaRights } from "@/lib/renderedMedia";
import { computeEditionVisualSummary } from "@/lib/editorialVisualControl";
import { CATEGORY_META } from "@/components/StartPage/NewsroomQueue";
import {
  DEFAULT_FRENCH_TTS_VOICE,
  fetchAvailableTtsVoices,
  resolveEffectiveVoice,
  type KokoroCircuitSummary,
  type TtsVoiceOption,
} from "@/services/ttsService";
import {
  buildGdeltD3ChartScene,
  fetchGdeltCoverageContextClient,
} from "@/services/gdeltService";
import AudioRecorder from "../AudioRecorder/AudioRecorder";

const LazyYouTubeResearchModal = lazy(() => import("./YouTubeResearchModal"));

const { Text, Paragraph } = Typography;

interface Props {
  tab: Tab;
  storyOrder?: number;
  totalStories?: number;
  broadcastStyle?: string;
  defaultVoice?: string;
  stylePreset?: EditorialStylePresetId;
  onChangeStylePreset?: (preset: EditorialStylePresetId) => void;
  onUpdateStatus: (newStatus: EditorialStatus, note?: string, scriptSnapshot?: string[]) => void;
  onUpdateEditorialBeats?: (beats: EditorialBeats) => void;
  onUpdateTabCustomAudio?: (customAudio: CustomAudioType | undefined) => void;
  onSelectHookVariant?: (variantText: string) => void;
  onChangeTabVoice?: (voice: string | undefined) => void;
  onInsertGdeltChart?: (spec: NewsSceneSpec) => void;
  onSaveYoutubeDossier?: (dossier: TranscriptDossier | undefined) => void;
  onGenerateCombinedScript?: () => void;
  onEnrichWithFreeNews?: () => Promise<void> | void;
  isGeneratingCombined?: boolean;
  onCancelCombinedScript?: () => void;
  combinedCancelNotice?: string | null;
  onDismissCombinedCancelNotice?: () => void;
  onChangeStoryFormatMode?: (
    targetMode: HybridEditorialFormatMode,
    action: "preference_only" | "restructure"
  ) => Promise<void> | void;
  onAcknowledgeHistoricalDateWarning?: (warning: string) => void;
  isSplitView: boolean;
  onToggleSplitView: () => void;
}

const statusConfig: Record<
  EditorialStatus,
  { label: string; color: string; badgeStatus: "default" | "processing" | "warning" | "error" | "success" }
> = {
  imported: { label: fr.editorial.status.imported, color: "default", badgeStatus: "default" },
  script_generated: { label: fr.editorial.status.script_generated, color: "blue", badgeStatus: "processing" },
  under_review: { label: fr.editorial.status.under_review, color: "orange", badgeStatus: "warning" },
  corrections_required: { label: fr.editorial.status.corrections_required, color: "red", badgeStatus: "error" },
  approved: { label: fr.editorial.status.approved, color: "green", badgeStatus: "success" },
};

const EPISTEMIC_CATEGORY_COLORS: Record<FiveWayEpistemicCategory, string> = {
  explicit_source_fact: "success",
  source_derived_summary: "blue",
  editorial_interpretation: "purple",
  generated_or_inferred: "gold",
  unverified: "error",
};

const EPISTEMIC_CATEGORY_ORDER: FiveWayEpistemicCategory[] = [
  "explicit_source_fact",
  "source_derived_summary",
  "editorial_interpretation",
  "generated_or_inferred",
  "unverified",
];

export const EditorialWorkspace: FC<Props> = ({
  tab,
  storyOrder,
  totalStories,
  broadcastStyle,
  defaultVoice,
  stylePreset = DEFAULT_EDITORIAL_STYLE_PRESET,
  onChangeStylePreset,
  onUpdateStatus,
  onUpdateEditorialBeats,
  onUpdateTabCustomAudio,
  onSelectHookVariant,
  onChangeTabVoice,
  onInsertGdeltChart,
  onSaveYoutubeDossier,
  onGenerateCombinedScript,
  onEnrichWithFreeNews,
  isGeneratingCombined = false,
  onCancelCombinedScript,
  combinedCancelNotice,
  onDismissCombinedCancelNotice,
  onChangeStoryFormatMode,
  onAcknowledgeHistoricalDateWarning,
  isSplitView,
  onToggleSplitView,
}) => {
  const { message } = App.useApp();
  const [showVerificationModal, setShowVerificationModal] = useState(false);
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [approvalNote, setApprovalNote] = useState("");
  const [sourceSearchTerm, setSourceSearchTerm] = useState("");
  const [voiceOptions, setVoiceOptions] = useState<TtsVoiceOption[]>([]);
  const [kokoroAvailable, setKokoroAvailable] = useState(false);
  const [kokoroConfigured, setKokoroConfigured] = useState(false);
  const [kokoroCircuit, setKokoroCircuit] = useState<KokoroCircuitSummary | null>(null);
  const [freeNewsEnriching, setFreeNewsEnriching] = useState(false);
  const [gdeltLoading, setGdeltLoading] = useState(false);
  const [showYouTubeModal, setShowYouTubeModal] = useState(false);
  const [showIntelligenceDetails, setShowIntelligenceDetails] = useState(false);
  const [pendingFormatPlan, setPendingFormatPlan] = useState<ReturnType<typeof planTabFormatModeChange> | null>(null);
  const [formatApplying, setFormatApplying] = useState(false);

  const dateConsistencyWarnings = useMemo(
    () =>
      detectScriptDateConsistencyWarnings({
        segments: (tab.manuscript?.segments || []).map((s) => ({
          id: s.id,
          text: s.text,
        })),
        publishedAt: tab.originalArticle?.pubdate,
        headline: tab.manuscript?.meta?.title || tab.originalArticle?.title,
        eventDate: tab.originalArticle?.eventDate || tab.eventDate,
      }),
    [tab]
  );

  const verifiedHistoricalDateMap = useMemo(() => {
    const map = new Map<string, { acknowledgedAt: string; acknowledgedBy: string }>();
    for (const entry of tab.verifiedHistoricalDateWarnings || []) {
      if (entry?.warning) {
        map.set(entry.warning, {
          acknowledgedAt: entry.acknowledgedAt,
          acknowledgedBy: entry.acknowledgedBy,
        });
      }
    }
    return map;
  }, [tab.verifiedHistoricalDateWarnings]);

  const unverifiedDateWarningsCount = useMemo(
    () => dateConsistencyWarnings.filter((w) => !verifiedHistoricalDateMap.has(w)).length,
    [dateConsistencyWarnings, verifiedHistoricalDateMap]
  );

  useEffect(() => {
    let active = true;
    void fetchAvailableTtsVoices().then((res) => {
      if (!active) return;
      setVoiceOptions(res.allVoices.length > 0 ? res.allVoices : res.voices);
      setKokoroAvailable(res.kokoroAvailable);
      setKokoroConfigured(Boolean(res.kokoroConfigured));
      setKokoroCircuit(res.kokoroCircuit ?? null);
    });
    return () => {
      active = false;
    };
  }, []);

  const currentStatus: EditorialStatus = tab.editorialStatus || "under_review";
  const source: ArticleSourceData | undefined = tab.originalArticle;
  const segments: SegmentType[] = useMemo(
    () => tab.manuscript?.segments ?? [],
    [tab.manuscript?.segments]
  );
  const hasValidScript = hasValidStoryScript(tab);
  const storyTitle = tab.manuscript?.meta?.title || "Article sans titre";
  const catMeta = tab.category ? CATEGORY_META[tab.category] : undefined;
  const extractionWarning = tab.extractionWarning || source?.extractionWarning;
  const firstSegment = segments[0];
  const hookVariants = firstSegment?.hookVariants || [];
  const rawSelectedVoice = (tab.voice ?? tab.manuscript?.meta?.voice ?? "").trim();
  const selectedVoiceValue =
    rawSelectedVoice && rawSelectedVoice.toLowerCase() !== "fr-fr-standard"
      ? rawSelectedVoice
      : undefined;
  const effectiveDefaultVoice = resolveEffectiveVoice({
    configVoice: defaultVoice,
    kokoroActive: kokoroAvailable,
  });
  const activeBeats: EditorialBeats = useMemo(() => {
    const segBeats = segments.find((s) => s.editorialBeats)?.editorialBeats;
    return {
      quoi: tab.editorialBeats?.quoi ?? segBeats?.quoi ?? "",
      pourquoi: tab.editorialBeats?.pourquoi ?? segBeats?.pourquoi ?? "",
      pourLaFrance: tab.editorialBeats?.pourLaFrance ?? segBeats?.pourLaFrance ?? "",
    };
  }, [tab.editorialBeats, segments]);

  const verificationReport = useMemo(() => {
    return verifyScriptAgainstSource(segments, source, tab.sourceMetadata?.facts);
  }, [segments, source, tab.sourceMetadata?.facts]);

  const scriptQuality = useMemo(() => {
    const resolvedStyle =
      broadcastStyle ||
      tab.broadcastStyle ||
      tab.manuscript?.meta?.broadcastStyle ||
      (tab.manuscript?.meta?.editorialFormat === "ACTU_60S"
        ? "ONE_MINUTE_BRIEF"
        : undefined);
    const resolvedSourceCount = Math.max(
      tab.sources?.length || 0,
      (tab.externalSources?.length || 0) + (tab.originalArticle ? 1 : 0)
    );
    // P10 — Durée cible du preset de format (EXPLICATION_150S : 150 s).
    const formatPreset = tab.manuscript?.meta?.editorialFormat
      ? resolveEditorialFormatPreset(tab.manuscript.meta.editorialFormat)
      : undefined;
    return evaluateScriptQuality(segments, source, tab.sourceMetadata?.facts, {
      isSensitive: Boolean(tab.isSensitive || tab.manuscript?.meta?.isSensitive),
      broadcastStyle: resolvedStyle,
      targetDurationSec:
        resolvedStyle === "ONE_MINUTE_BRIEF" ? 60 : formatPreset?.targetDurationSec,
      sourceCount: resolvedSourceCount,
    });
  }, [
    segments,
    source,
    tab.sourceMetadata?.facts,
    tab.isSensitive,
    tab.manuscript?.meta?.isSensitive,
    tab.broadcastStyle,
    tab.manuscript?.meta?.broadcastStyle,
    tab.manuscript?.meta?.editorialFormat,
    tab.sources?.length,
    tab.externalSources?.length,
    tab.originalArticle,
    broadcastStyle,
  ]);

  const scriptQualityOverall = Math.round(
    (scriptQuality.hookStrength +
      scriptQuality.factualDensity +
      scriptQuality.readability +
      scriptQuality.contextCoverage) /
      4
  );

  const editorialIntelligence = useMemo(() => {
    return recomputeTabEditorialIntelligence(tab, scriptQuality);
  }, [tab, scriptQuality]);

  const visualPlanSummary = useMemo(() => {
    return computeEditionVisualSummary(tab);
  }, [tab]);

  const scriptRichnessSummary = useMemo(() => {
    const base = tab.sourceMetadata?.scriptRichness;
    if (base) {
      if (base.broadcastCraft || segments.length === 0) {
        return base;
      }
      const spokenSlots = Object.values(buildSlotsFromSegments(segments));
      return {
        ...base,
        broadcastCraft: auditBroadcastCraft({
          spokenSlots,
          visualSequence: buildVisualSequenceFromSegments(segments),
        }),
      };
    }
    if (segments.length === 0) return undefined;
    return evaluateScriptRichness(buildSlotsFromSegments(segments), {
      visualSequence: buildVisualSequenceFromSegments(segments),
    });
  }, [tab.sourceMetadata, segments]);

  const scrollToSegmentControl = (segmentIndex: number) => {
    if (typeof document === "undefined") return;
    const el = document.querySelector(
      `[data-testid="segment-visual-control-${segmentIndex}"]`
    );
    if (el && "scrollIntoView" in el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const formatDecision = editorialIntelligence?.reasoning?.narrativePlan?.formatDecision;
  const selectedFormatMode: HybridEditorialFormatMode =
    tab.storyFormatMode ||
    tab.manuscript?.meta?.storyFormatMode ||
    formatDecision?.selectedMode ||
    "AUTO";
  const recommendedFormat: ResolvedStoryFormat =
    formatDecision?.recommendedFormat ||
    editorialIntelligence?.reasoning?.narrativePlan?.recommendedFormatHint ||
    "DAILY_NEWS";
  const appliedStoryFormat: ResolvedStoryFormat =
    tab.appliedStoryFormat ||
    tab.manuscript?.meta?.appliedStoryFormat ||
    formatDecision?.resolvedFormat ||
    recommendedFormat;
  const expectedTargetForMode: ResolvedStoryFormat =
    selectedFormatMode === "AUTO" ? recommendedFormat : selectedFormatMode;
  const formatDisplayLabel = (fmt: ResolvedStoryFormat) =>
    fmt === "EXPLAINER" ? "Décryptage (EXPLAINER)" : "Brève JT (DAILY_NEWS)";
  const formatShortLabel = (fmt: ResolvedStoryFormat) =>
    fmt === "EXPLAINER" ? "Décryptage" : "Brève JT";

  const handleRequestFormatModeChange = async (nextMode: HybridEditorialFormatMode) => {
    if (!onChangeStoryFormatMode) return;
    const plan = planTabFormatModeChange(tab, nextMode);
    if (plan.requiresConfirmation || currentStatus === "approved") {
      setPendingFormatPlan(plan);
      return;
    }
    setFormatApplying(true);
    try {
      await onChangeStoryFormatMode(nextMode, "preference_only");
    } finally {
      setFormatApplying(false);
    }
  };

  const handleExecuteFormatAction = async (action: "preference_only" | "restructure") => {
    if (!onChangeStoryFormatMode || !pendingFormatPlan) return;
    setFormatApplying(true);
    try {
      await onChangeStoryFormatMode(pendingFormatPlan.targetMode, action);
      setPendingFormatPlan(null);
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : "Impossible d'appliquer le format éditorial."
      );
    } finally {
      setFormatApplying(false);
    }
  };

  const researchReadiness = useMemo(() => {
    return evaluateScriptGenerationReadiness(tab);
  }, [tab]);

  const factualGate = useMemo(() => {
    return evaluateStoryFactualTraceabilityGate(tab);
  }, [tab]);

  const hasYoutubeDossier = Boolean(tab.youtubeDossier);
  const researchBlocksApproval =
    (hasYoutubeDossier && !researchReadiness.canGenerate) ||
    (Boolean(tab.scriptProvenance) && !researchReadiness.provenanceMatchesCurrentSources);
  const factualBlocksApproval = factualGate.hasBlockingUnverifiedClaims;

  const approvalDisabledReason = !hasValidScript
    ? "Ajoutez au moins une séquence de narration non vide avant de valider ce sujet."
    : researchBlocksApproval
      ? researchReadiness.blockingReasons[0] ||
        "Le dossier de recherche (RSS + YouTube) doit être résolu et à jour avant validation."
      : factualBlocksApproval
        ? factualGate.blockingReasons[0] ||
          "Des affirmations factuelles non vérifiées ou contestées bloquent la validation éditoriale."
        : undefined;

  const pendingMediaSummary = useMemo(() => {
    let pendingAiCount = 0;
    let uncertifiedRightsCount = 0;
    segments.forEach((seg, segIdx) => {
      const ev = evaluateSegmentMediaRights(seg, {
        segmentIndex: segIdx,
        globalSegmentIndex: segIdx + 1,
      });
      if (ev.isAiReconstruction && ev.isBlocked) {
        pendingAiCount += 1;
      } else if (ev.isBlocked) {
        uncertifiedRightsCount += 1;
      }
    });
    return { pendingAiCount, uncertifiedRightsCount };
  }, [segments]);

  const statusMenuItems: MenuProps["items"] = [
    {
      key: "under_review",
      label: (
        <Space>
          <Tag color="orange">{fr.editorial.status.under_review}</Tag>
          <Text type="secondary" className="text-xs">
            {fr.editorial.statusHelp.under_review}
          </Text>
        </Space>
      ),
    },
    {
      key: "corrections_required",
      label: (
        <Space>
          <Tag color="red">{fr.editorial.status.corrections_required}</Tag>
          <Text type="secondary" className="text-xs">
            {fr.editorial.statusHelp.corrections_required}
          </Text>
        </Space>
      ),
    },
    {
      key: "script_generated",
      label: (
        <Space>
          <Tag color="blue">{fr.editorial.status.script_generated}</Tag>
          <Text type="secondary" className="text-xs">
            {fr.editorial.statusHelp.script_generated}
          </Text>
        </Space>
      ),
    },
  ];

  const handleStatusMenuClick: MenuProps["onClick"] = (e) => {
    const nextStatus = e.key as EditorialStatus;
    onUpdateStatus(nextStatus);
    message.info(`Statut éditorial mis à jour : ${statusConfig[nextStatus].label}`);
  };

  const handleConfirmApproval = () => {
    if (!hasValidScript) {
      message.error("Ce sujet ne contient aucun script valide à certifier.");
      return;
    }
    if (factualBlocksApproval) {
      message.error(
        factualGate.blockingReasons[0] ||
          "Validation impossible : corrigez ou sourcez les affirmations non vérifiées avant de certifier."
      );
      return;
    }
    // Capture the current script snapshot when approving this story
    const scriptSnapshot = createScriptSnapshot([tab]);
    onUpdateStatus("approved", approvalNote || "Validation éditoriale certifiée par le journaliste", scriptSnapshot);
    setShowApprovalModal(false);
    setApprovalNote("");
    message.success(
      totalStories && totalStories > 1 && storyOrder
        ? `Sujet #${storyOrder}/${totalStories} certifié et validé !`
        : "Sujet certifié et validé pour production vidéo !"
    );
  };

  const handleRevokeApproval = () => {
    onUpdateStatus("under_review", "Réouverture de la révision par le journaliste");
    message.warning("Validation éditoriale révoquée : retour en révision.");
  };

  const handleQuickGdeltChart = async () => {
    if (!onInsertGdeltChart) return;
    const rawKeywords = storyTitle
      .replace(/[«»"'(),.!?;:—–-]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .split(" ")
      .filter((w) => w.length >= 4)
      .slice(0, 3)
      .join(" ");
    const query = rawKeywords || storyTitle.slice(0, 48).trim();
    if (!query) {
      message.warning("Titre insuffisant pour interroger GDELT.");
      return;
    }
    setGdeltLoading(true);
    try {
      const ctx = await fetchGdeltCoverageContextClient({
        query,
        timespan: "7d",
        mode: "timelinevol",
      });
      if (!ctx.success || ctx.degraded || ctx.points.length === 0) {
        message.warning(
          ctx.error || "GDELT indisponible ou aucune donnée pour ce sujet (sans blocage)."
        );
        return;
      }
      const chartSpec = buildGdeltD3ChartScene(ctx, {
        title: `Couverture : ${query}`,
      });
      onInsertGdeltChart(chartSpec);
      message.success("Courbe GDELT ajoutée à la scène analytique du sujet.");
    } finally {
      setGdeltLoading(false);
    }
  };

  return (
    <div className="mb-4 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-3 shadow-xs min-w-0 max-w-full overflow-hidden">
      {/* Top Editorial Toolbar */}
      <Flex justify="space-between" align="center" wrap="wrap" gap="small">
        <Flex align="center" gap="small" wrap="wrap">
          {typeof storyOrder === "number" && (
            <Tag color="geekblue" className="!mr-0 font-bold text-xs">
              Sujet #{storyOrder}{totalStories ? `/${totalStories}` : ""}
            </Tag>
          )}

          {tab.broadcastCategory ? (
            <Tag color="blue" className="!mr-0 text-xs font-semibold">
              {tab.broadcastCategory}
            </Tag>
          ) : (
            catMeta && (
              <Tag color={catMeta.color} className="!mr-0 text-xs">
                {catMeta.label}
              </Tag>
            )
          )}

          <Text strong className="text-xs uppercase tracking-wider text-gray-500">
            {fr.editorial.statusLabel} :
          </Text>

          <Dropdown
            menu={{ items: statusMenuItems, onClick: handleStatusMenuClick }}
            trigger={["click"]}
            disabled={currentStatus === "approved"}
          >
            <Tag
              color={statusConfig[currentStatus].color}
              className="cursor-pointer text-xs font-semibold px-2.5 py-1 rounded-md flex items-center gap-1.5"
            >
              <Badge status={statusConfig[currentStatus].badgeStatus} />
              {statusConfig[currentStatus].label}
            </Tag>
          </Dropdown>

          {(tab.isSensitive || tab.manuscript?.meta?.isSensitive) && (
            <Tag color="red" icon={<WarningOutlined />}>
              Sujet sensible — relecture renforcée
            </Tag>
          )}

          {currentStatus === "approved" && (
            <Tooltip title="Rouvrir la révision pour autoriser des modifications supplémentaires">
              <Button size="small" type="link" danger onClick={handleRevokeApproval}>
                {fr.editorial.revokeApproval}
              </Button>
            </Tooltip>
          )}
        </Flex>

        <Flex align="center" gap="small" wrap="wrap">
          {/* Toggle Split View / Source Panel */}
          <Button
            size="small"
            type={isSplitView ? "primary" : "default"}
            icon={<EyeOutlined />}
            onClick={onToggleSplitView}
          >
            {isSplitView ? fr.editorial.hideSource : fr.editorial.showSource}
          </Button>

          {/* Factual & Ethical Verification Warning Tool */}
          <Button
            size="small"
            danger={verificationReport.totalAlerts > 0 || scriptQuality.unsupportedClaims > 0}
            icon={
              verificationReport.totalAlerts > 0 || scriptQuality.unsupportedClaims > 0 ? (
                <WarningOutlined />
              ) : (
                <CheckCircleOutlined />
              )
            }
            onClick={() => setShowVerificationModal(true)}
            className={
              verificationReport.totalAlerts > 0 || scriptQuality.unsupportedClaims > 0
                ? "border-amber-500 text-amber-600 dark:text-amber-400"
                : ""
            }
          >
            {fr.editorial.verificationButton}
            {(verificationReport.totalAlerts > 0 || scriptQuality.warnings.length > 0) && (
              <span className="ml-1 px-1.5 py-0.2 bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 font-bold text-[11px] rounded-full">
                {verificationReport.totalAlerts + scriptQuality.warnings.length}
              </span>
            )}
          </Button>

          <Tooltip
            title={`Accroche ${scriptQuality.hookStrength}% · Densité factuelle ${scriptQuality.factualDensity}% · Lisibilité ${scriptQuality.readability}% · Contexte ${scriptQuality.contextCoverage}%`}
          >
            <Tag
              color={
                scriptQuality.unsupportedClaims > 0 || scriptQualityOverall < 55
                  ? "error"
                  : scriptQualityOverall >= 75 && scriptQuality.vagueLanguage === 0
                    ? "success"
                    : "warning"
              }
              className="!mr-0 text-xs font-semibold cursor-pointer"
              onClick={() => setShowVerificationModal(true)}
            >
              Qualité script : {scriptQualityOverall}%
              {scriptQuality.unsupportedClaims > 0
                ? ` · ${scriptQuality.unsupportedClaims} non sourcé(s)`
                : ""}
            </Tag>
          </Tooltip>

          {/* Revision History */}
          <Tooltip title="Consulter l'historique des modifications">
            <Button
              size="small"
              icon={<HistoryOutlined />}
              onClick={() => setShowHistoryModal(true)}
            >
              {fr.editorial.revisionsTitle}
            </Button>
          </Tooltip>

          {/* Mandatory Human Approval Action */}
          {currentStatus !== "approved" ? (
            <Tooltip title={approvalDisabledReason}>
              <Button
                size="small"
                type="primary"
                data-editorial-approve-btn="true"
                disabled={!hasValidScript || researchBlocksApproval || factualBlocksApproval}
                className="bg-emerald-600 hover:bg-emerald-500 font-semibold"
                icon={<SafetyCertificateOutlined />}
                onClick={() => setShowApprovalModal(true)}
              >
                {fr.editorial.approveButton}
              </Button>
            </Tooltip>
          ) : (
            <Tag color="success" className="px-2.5 py-1 font-semibold text-xs flex items-center gap-1">
              <CheckCircleOutlined /> {fr.editorial.status.approved}
            </Tag>
          )}
        </Flex>
      </Flex>

      {/* Duration Estimate & Informative (non-blocking) Quality Strip */}
      {(() => {
        const durSummary = estimateEditionDurationSummary({
          tabs: [tab],
          broadcastStyle,
          // P10 — Durée cible du preset de format (EXPLICATION_150S : 150 s).
          targetDurationSec:
            broadcastStyle === "ONE_MINUTE_BRIEF"
              ? 60
              : tab.manuscript?.meta?.editorialFormat
                ? resolveEditorialFormatPreset(tab.manuscript.meta.editorialFormat)
                    .targetDurationSec
                : undefined,
        });
        return (
          <div className="mt-2.5 pt-2 border-t border-gray-100 dark:border-gray-800 space-y-2">
            <Flex align="center" justify="space-between" wrap="wrap" gap="small">
              <Flex align="center" gap={6} wrap="wrap">
                <Text type="secondary" className="text-[11px] uppercase tracking-wider font-semibold">
                  Indicateurs informatifs (non bloquants) :
                </Text>
                <Tag
                  color={durSummary.isBelowTarget ? "warning" : "blue"}
                  className="!mr-0 text-[11px] font-medium"
                >
                  {durSummary.displayLabel}
                </Tag>
                <Text type="secondary" className="text-[11px]">
                  ({durSummary.totalWords} mots)
                </Text>
                <Tag
                  color={factualGate.hasBlockingUnverifiedClaims ? "error" : "success"}
                  className="!mr-0 text-[11px] font-medium cursor-pointer"
                  data-testid="factual-traceability-badge"
                  onClick={() => setShowVerificationModal(true)}
                >
                  {factualGate.hasBlockingUnverifiedClaims
                    ? `Traçabilité : ${factualGate.blockingReasons.length} blocage(s)`
                    : `Traçabilité : ${factualGate.report.scenes.length} scène(s) analysée(s)`}
                </Tag>
                {factualGate.missingAttributionSceneIndices.length > 0 && (
                  <Tag
                    color="warning"
                    className="!mr-0 text-[11px] cursor-pointer"
                    onClick={() => setShowVerificationModal(true)}
                  >
                    Attribution explicite manquante :{" "}
                    {factualGate.missingAttributionSceneIndices.map((i) => `#${i + 1}`).join(", ")}
                  </Tag>
                )}
              </Flex>
            </Flex>
            {durSummary.shortfallWarning && (
              <Alert
                type="warning"
                showIcon
                className="text-xs py-1.5"
                title={durSummary.shortfallWarning}
                action={
                  onEnrichWithFreeNews ? (
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      icon={<GlobalOutlined />}
                      loading={freeNewsEnriching}
                      disabled={freeNewsEnriching || isGeneratingCombined}
                      onClick={() => {
                        if (isGeneratingCombined) return;
                        setFreeNewsEnriching(true);
                        void Promise.resolve(onEnrichWithFreeNews()).finally(() =>
                          setFreeNewsEnriching(false)
                        );
                      }}
                    >
                      Enrichir avec d&apos;autres sources (avis &amp; contexte)
                    </Button>
                  ) : undefined
                }
              />
            )}
          </div>
        );
      })()}

      {/* Partial / Paywall Extraction Warning */}
      {extractionWarning && (
        <Alert
          type="warning"
          showIcon
          className="mt-3 text-xs"
          title={extractionWarning}
          description="L'article complet était protégé par un mur payant ou incomplet ; le script s'appuie sur le résumé RSS officiel."
        />
      )}

      {/* P1-G Dossier & Provenance Bar */}
      {(tab.youtubeDossier || tab.scriptProvenance || onGenerateCombinedScript) && (
        <div className="mt-3 p-2.5 rounded-lg border border-slate-200 dark:border-gray-700 bg-slate-50/70 dark:bg-gray-800/40 space-y-2">
          <Flex justify="space-between" align="center" wrap="wrap" gap="small">
            <Flex align="center" gap={6} wrap="wrap">
              <Tag color={researchReadiness.hasExternalSources ? "success" : "error"} className="!mr-0 text-[11px]">
                {researchReadiness.hasExternalSources ? "Source RSS / Presse OK" : "Source RSS manquante"}
              </Tag>
              {tab.youtubeDossier ? (
                <Tag color={tab.youtubeDossier.reviewed ? "blue" : "warning"} className="!mr-0 text-[11px]">
                  Dossier YouTube : {tab.youtubeDossier.reviewed ? "Relu" : "À relire"} (
                  {tab.youtubeDossier.claims.length} point(s))
                </Tag>
              ) : (
                <Tag color="default" className="!mr-0 text-[11px]">
                  Aucun dossier YouTube attaché
                </Tag>
              )}
              {tab.scriptProvenance && (
                <Tag
                  color={researchReadiness.provenanceMatchesCurrentSources ? "cyan" : "error"}
                  className="!mr-0 text-[11px] font-mono"
                >
                  Provenance {tab.scriptProvenance.combinedFingerprint.slice(0, 8)} ·{" "}
                  {researchReadiness.provenanceMatchesCurrentSources
                    ? "À jour"
                    : "Sources modifiées"}
                </Tag>
              )}
            </Flex>
            {(onGenerateCombinedScript || onEnrichWithFreeNews) && (
              <Space size={6} wrap>
                {onEnrichWithFreeNews && (
                  <Tooltip
                    title={
                      isGeneratingCombined
                        ? "Disponible une fois la génération en cours terminée"
                        : "Corroborer ce sujet via FreeNewsApi (in_title ≤ 5 mots, max 3 sources, sans miniatures éditeur)"
                    }
                  >
                    <Button
                      size="small"
                      type="default"
                      icon={<GlobalOutlined />}
                      loading={freeNewsEnriching}
                      disabled={
                        freeNewsEnriching ||
                        isGeneratingCombined ||
                        currentStatus === "approved"
                      }
                      onClick={() => {
                        if (isGeneratingCombined) return;
                        setFreeNewsEnriching(true);
                        void Promise.resolve(onEnrichWithFreeNews()).finally(() =>
                          setFreeNewsEnriching(false)
                        );
                      }}
                    >
                      Enrichir via FreeNewsApi
                    </Button>
                  </Tooltip>
                )}
                {onGenerateCombinedScript && (
                  <Tooltip
                    title={
                      !researchReadiness.canGenerate
                        ? researchReadiness.blockingReasons[0] ||
                          "Complétez le dossier et la source externe avant génération."
                        : "Générer le script structuré (5-6 séquences) depuis RSS + YouTube"
                    }
                  >
                    <Button
                      size="small"
                      type="default"
                      icon={<ThunderboltOutlined />}
                      loading={isGeneratingCombined}
                      disabled={
                        isGeneratingCombined ||
                        currentStatus === "approved" ||
                        !researchReadiness.canGenerate
                      }
                      onClick={onGenerateCombinedScript}
                    >
                      {isGeneratingCombined
                        ? "Génération en cours..."
                        : "Générer le script (RSS + YouTube)"}
                    </Button>
                  </Tooltip>
                )}
                {isGeneratingCombined && onCancelCombinedScript && (
                  <Button
                    size="small"
                    onClick={onCancelCombinedScript}
                    aria-label="Annuler la génération du script combiné"
                  >
                    Annuler
                  </Button>
                )}
              </Space>
            )}
          </Flex>
          {combinedCancelNotice && (
            <Alert
              type="info"
              showIcon
              closable
              onClose={onDismissCombinedCancelNotice}
              className="text-xs"
              title={combinedCancelNotice}
            />
          )}
          {researchBlocksApproval && researchReadiness.blockingReasons.length > 0 && (
            <Alert
              type="warning"
              showIcon
              className="text-xs"
              title="Revue requise avant génération ou validation éditoriale"
              description={
                <ul className="list-disc list-inside mb-0">
                  {researchReadiness.blockingReasons.map((reason, idx) => (
                    <li key={`rr-${idx}`}>{reason}</li>
                  ))}
                </ul>
              }
            />
          )}
          {dateConsistencyWarnings.length > 0 && (
            <Alert
              type={unverifiedDateWarningsCount > 0 ? "warning" : "info"}
              showIcon
              className="text-xs"
              title={
                unverifiedDateWarningsCount > 0
                  ? `Incohérence de date détectée dans le script (${unverifiedDateWarningsCount} à vérifier)`
                  : "Dates historiques vérifiées manuellement"
              }
              description={
                <ul className="space-y-1.5 mb-0 pl-0 list-none">
                  {dateConsistencyWarnings.map((warn, idx) => {
                    const verified = verifiedHistoricalDateMap.get(warn);
                    return (
                      <li
                        key={`dc-w-${idx}`}
                        className="flex items-start justify-between gap-2 flex-wrap"
                      >
                        <span className="flex-1 min-w-[200px]">
                          • {warn}
                          {verified && (
                            <Tag color="success" icon={<CheckCircleOutlined />} className="!ml-2 !mr-0 text-[10px]">
                              Vérifiée ({verified.acknowledgedBy})
                            </Tag>
                          )}
                        </span>
                        {!verified && onAcknowledgeHistoricalDateWarning && (
                          <Button
                            size="small"
                            type="default"
                            icon={<CheckCircleOutlined />}
                            onClick={() => onAcknowledgeHistoricalDateWarning(warn)}
                          >
                            Date historique vérifiée
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              }
            />
          )}
        </div>
      )}

      {/* P3.1 / P3.2 Editorial Intelligence & Hybrid Editorial Format */}
      {editorialIntelligence && (
        <div className="mt-3 p-2.5 rounded-lg border border-indigo-200/80 dark:border-indigo-900/70 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-2">
          <Flex justify="space-between" align="center" wrap="wrap" gap="small">
            <Flex align="center" gap={6} wrap="wrap" className="min-w-0 flex-1">
              <BulbOutlined className="text-indigo-600 shrink-0" />
              <Text strong className="text-xs text-indigo-950 dark:text-indigo-200 truncate max-w-full sm:max-w-[440px]">
                Angle : {editorialIntelligence.reasoning.narrativePlan.recommendedAngle}
              </Text>
              <Tag
                color={
                  editorialIntelligence.valueAssessment.overallScore >= 75
                    ? "success"
                    : editorialIntelligence.valueAssessment.overallScore >= 55
                      ? "blue"
                      : "warning"
                }
                className="!mr-0 text-[11px] font-semibold"
              >
                Valeur éditoriale : {editorialIntelligence.valueAssessment.overallScore}%
              </Tag>
              <Tooltip title={formatDecision?.reason || "Recommandation éditoriale automatique"}>
                <Tag color="geekblue" className="!mr-0 text-[11px]">
                  Recommandation auto : {formatShortLabel(recommendedFormat)} (
                  {editorialIntelligence.reasoning.narrativePlan.explanatoryPotential}%)
                </Tag>
              </Tooltip>
              <Tag
                color={appliedStoryFormat === "EXPLAINER" ? "purple" : "cyan"}
                className="!mr-0 text-[11px] font-semibold"
              >
                Script actuel : {formatShortLabel(appliedStoryFormat)}
              </Tag>
              <Tooltip
                title={
                  editorialIntelligence.fallbackReason ||
                  (editorialIntelligence.generatorMode === "ollama"
                    ? "Synthèse générée via Ollama et validée contre les sources."
                    : "Synthèse déterministe fondée strictement sur les faits extraits.")
                }
              >
                <Tag
                  color={editorialIntelligence.generatorMode === "ollama" ? "purple" : "default"}
                  className="!mr-0 text-[11px]"
                >
                  {editorialIntelligence.generatorMode === "ollama" ? "Ollama validé" : "Mode déterministe"}
                </Tag>
              </Tooltip>
              {editorialIntelligence.valueAssessment.warnings.length > 0 && (
                <Tag color="warning" className="!mr-0 text-[11px]">
                  {editorialIntelligence.valueAssessment.warnings.length} point(s) d&apos;attention
                </Tag>
              )}
              {visualPlanSummary &&
                (visualPlanSummary.dedupWarnings.length > 0 ||
                  visualPlanSummary.conflictsCount > 0 ||
                  visualPlanSummary.segmentsNeedingAttention > 0) && (
                  <Tag color="orange" className="!mr-0 text-[11px]">
                    Visuels P3.3 : {visualPlanSummary.segmentsNeedingAttention} attention ·{" "}
                    {visualPlanSummary.dedupWarnings.length} dédup. · {visualPlanSummary.conflictsCount} conflit(s)
                  </Tag>
                )}
            </Flex>
            <Button
              size="small"
              type="link"
              className="px-1 text-xs"
              onClick={() => setShowIntelligenceDetails((prev) => !prev)}
            >
              {showIntelligenceDetails ? "Masquer l'analyse" : "Analyse & valeur éditoriale"}
            </Button>
          </Flex>

          {onChangeStoryFormatMode && (
            <Flex
              justify="space-between"
              align="center"
              wrap="wrap"
              gap="small"
              className="pt-2 border-t border-indigo-200/50 dark:border-indigo-800/40"
            >
              <Flex align="center" gap="small" wrap="wrap">
                <Text strong className="text-[11px] uppercase tracking-wider text-gray-600 dark:text-gray-300">
                  Mode éditorial :
                </Text>
                <Select
                  size="small"
                  className="min-w-[215px]"
                  loading={formatApplying}
                  value={selectedFormatMode}
                  onChange={(val) => void handleRequestFormatModeChange(val as HybridEditorialFormatMode)}
                  options={[
                    {
                      value: "AUTO",
                      label: `AUTO (Reco : ${formatShortLabel(recommendedFormat)})`,
                    },
                    { value: "DAILY_NEWS", label: "Brève JT (DAILY_NEWS)" },
                    { value: "EXPLAINER", label: "Décryptage (EXPLAINER)" },
                  ]}
                />
                {selectedFormatMode !== "AUTO" && (
                  <Button
                    size="small"
                    type="link"
                    className="px-1 text-xs"
                    disabled={formatApplying}
                    onClick={() => void handleRequestFormatModeChange("AUTO")}
                  >
                    Revenir en AUTO
                  </Button>
                )}
                {appliedStoryFormat !== expectedTargetForMode && (
                  <Button
                    size="small"
                    type="default"
                    disabled={formatApplying}
                    onClick={() => setPendingFormatPlan(planTabFormatModeChange(tab, selectedFormatMode))}
                  >
                    Aligner le script ({formatShortLabel(expectedTargetForMode)})
                  </Button>
                )}
              </Flex>
              {formatDecision?.reason && (
                <Text type="secondary" className="text-[11px] max-w-[520px]">
                  {formatDecision.reason}
                </Text>
              )}
            </Flex>
          )}

          {showIntelligenceDetails && (
            <div className="pt-2 border-t border-indigo-200/60 dark:border-indigo-800/50 space-y-2 text-xs">
              {formatDecision && (
                <div className="p-2 rounded bg-white/80 dark:bg-gray-900/60 border border-indigo-100 dark:border-indigo-900/50 space-y-1.5">
                  <Flex justify="space-between" align="center" wrap="wrap" gap="small">
                    <Text strong className="text-[11px] uppercase tracking-wider text-indigo-900 dark:text-indigo-200">
                      Décision de format hybride · Confiance {formatDecision.confidence}%
                    </Text>
                    <Space size={4} wrap>
                      <Tag color="default" className="!mr-0 text-[10px]">
                        Mode : {selectedFormatMode}
                      </Tag>
                      <Tag color="geekblue" className="!mr-0 text-[10px]">
                        Reco auto : {formatShortLabel(recommendedFormat)}
                      </Tag>
                      <Tag color={appliedStoryFormat === "EXPLAINER" ? "purple" : "cyan"} className="!mr-0 text-[10px]">
                        Appliqué : {formatShortLabel(appliedStoryFormat)}
                      </Tag>
                    </Space>
                  </Flex>
                  <Paragraph className="mb-1 text-[11px] text-gray-800 dark:text-gray-200">
                    {formatDecision.reason}
                  </Paragraph>
                  {formatDecision.criteriaSummary.length > 0 && (
                    <ul className="list-disc list-inside mb-1 text-[11px] text-gray-600 dark:text-gray-300 space-y-0.5">
                      {formatDecision.criteriaSummary.map((c, idx) => (
                        <li key={`fd-crit-${idx}`}>{c}</li>
                      ))}
                    </ul>
                  )}
                  <Flex wrap="wrap" gap={4}>
                    <Tag className="!mr-0 text-[10px]">Importance : {formatDecision.signals.storyImportance}%</Tag>
                    <Tag className="!mr-0 text-[10px]">Urgence : {formatDecision.signals.noveltyUrgency}%</Tag>
                    <Tag className="!mr-0 text-[10px]">Sources : {formatDecision.signals.sourceDepthReliability}%</Tag>
                    <Tag className="!mr-0 text-[10px]">Complexité : {formatDecision.signals.explanatoryComplexity}%</Tag>
                    <Tag className="!mr-0 text-[10px]">Contexte : {formatDecision.signals.usefulContextScore}%</Tag>
                    <Tag className="!mr-0 text-[10px]">Incertitude : {formatDecision.signals.uncertaintyOrContradictions}%</Tag>
                  </Flex>
                </div>
              )}

              <Row gutter={[10, 8]}>
                <Col xs={24} md={12}>
                  <Text strong className="block text-[11px] uppercase tracking-wider text-gray-500">
                    Fait central & ce qui change
                  </Text>
                  <Paragraph className="mb-1 text-xs text-gray-800 dark:text-gray-200">
                    {editorialIntelligence.reasoning.centralStory.mostImportantFact}
                  </Paragraph>
                  {editorialIntelligence.reasoning.causalAnalysis.links.length > 0 && (
                    <div className="space-y-1 mt-1">
                      <Text strong className="block text-[11px] uppercase tracking-wider text-gray-500">
                        Causes & statut épistémique
                      </Text>
                      {editorialIntelligence.reasoning.causalAnalysis.links.slice(0, 3).map((link, idx) => (
                        <div key={`cl-${idx}`} className="text-[11px] text-gray-700 dark:text-gray-300">
                          <Tag color="blue" className="!mr-1 text-[10px]">
                            {link.status}
                          </Tag>
                          {link.mechanism}
                        </div>
                      ))}
                    </div>
                  )}
                </Col>
                <Col xs={24} md={12}>
                  <Text strong className="block text-[11px] uppercase tracking-wider text-gray-500">
                    Publics concernés & angles
                  </Text>
                  <Paragraph className="mb-1 text-xs text-gray-800 dark:text-gray-200">
                    {editorialIntelligence.reasoning.consequencesAndImpact.affectedGroups.length > 0
                      ? editorialIntelligence.reasoning.consequencesAndImpact.affectedGroups
                          .map((g) => g.group)
                          .join(" · ")
                      : editorialIntelligence.reasoning.consequencesAndImpact.impactLimitationsNote ||
                        "Publics concernés non précisés dans la source."}
                  </Paragraph>
                  {editorialIntelligence.reasoning.overlookedDimension.grounded && (
                    <Paragraph className="mb-1 text-[11px] text-indigo-800 dark:text-indigo-200">
                      <strong>Angle nuancé :</strong> {editorialIntelligence.reasoning.overlookedDimension.explanation}
                    </Paragraph>
                  )}
                  <Text strong className="block text-[11px] uppercase tracking-wider text-gray-500 mt-1">
                    Incertitudes / lacunes source
                  </Text>
                  <Paragraph className="mb-0 text-[11px] text-gray-600 dark:text-gray-300">
                    {editorialIntelligence.reasoning.evidenceGaps[0] ||
                      editorialIntelligence.reasoning.uncertaintyAndNextSteps.nextStepsSummary}
                  </Paragraph>
                </Col>
              </Row>

              <Flex wrap="wrap" gap={6} className="pt-1">
                <Tag className="!mr-0 text-[11px]">
                  Info : {editorialIntelligence.valueAssessment.informationValue}%
                </Tag>
                <Tag className="!mr-0 text-[11px]">
                  Contexte : {editorialIntelligence.valueAssessment.contextualValue}%
                </Tag>
                <Tag className="!mr-0 text-[11px]">
                  Explication : {editorialIntelligence.valueAssessment.explanatoryValue}%
                </Tag>
                <Tag className="!mr-0 text-[11px]">
                  Pratique : {editorialIntelligence.valueAssessment.practicalValue}%
                </Tag>
                <Tag className="!mr-0 text-[11px]">
                  Analyse : {editorialIntelligence.valueAssessment.analyticalValue}%
                </Tag>
                <Tag className="!mr-0 text-[11px]">
                  Clarté : {editorialIntelligence.valueAssessment.clarity}%
                </Tag>
                <Tag className="!mr-0 text-[11px]">
                  Preuve : {editorialIntelligence.valueAssessment.evidenceQuality}%
                </Tag>
              </Flex>

              {editorialIntelligence.valueAssessment.warnings.length > 0 && (
                <Alert
                  type={
                    editorialIntelligence.valueAssessment.findings.unsupportedInformation.length > 0
                      ? "warning"
                      : "info"
                  }
                  showIcon
                  className="text-xs py-1.5"
                  title="Alertes de valeur éditoriale"
                  description={
                    <ul className="list-disc list-inside mb-0">
                      {editorialIntelligence.valueAssessment.warnings.map((w, i) => (
                        <li key={`ei-w-${i}`}>{w}</li>
                      ))}
                    </ul>
                  }
                />
              )}

              {visualPlanSummary && (
                <div className="p-2 rounded bg-white/80 dark:bg-gray-900/60 border border-slate-200 dark:border-slate-700 space-y-1.5 text-[11px]">
                  <Flex justify="space-between" align="center" wrap="wrap" gap={6}>
                    <Text strong className="text-[11px] uppercase tracking-wider text-slate-600 dark:text-slate-300">
                      Diversité visuelle & déduplication d&apos;édition (P3.3)
                    </Text>
                    <Space size={4} wrap>
                      <Tag className="!mr-0 text-[10px]">
                        Types visuels uniques : {visualPlanSummary.uniqueVisualTypes}
                      </Tag>
                      <Tag
                        color={visualPlanSummary.repeatWarnings.length > 0 ? "warning" : "default"}
                        className="!mr-0 text-[10px]"
                      >
                        Répétitions consécutives : {visualPlanSummary.repeatWarnings.length}
                      </Tag>
                      <Tag
                        color={visualPlanSummary.repeatedMediaCount > 0 ? "orange" : "default"}
                        className="!mr-0 text-[10px]"
                      >
                        Médias répétés : {visualPlanSummary.repeatedMediaCount}
                      </Tag>
                      {visualPlanSummary.intentionalContinuityCount > 0 && (
                        <Tag color="blue" className="!mr-0 text-[10px]">
                          Continuité intentionnelle : {visualPlanSummary.intentionalContinuityCount}
                        </Tag>
                      )}
                      {visualPlanSummary.segmentsWithoutSuitableMedia > 0 && (
                        <Tag color="error" className="!mr-0 text-[10px]">
                          Sans média adapté : {visualPlanSummary.segmentsWithoutSuitableMedia}
                        </Tag>
                      )}
                      <Tag
                        color={visualPlanSummary.segmentsNeedingAttention > 0 ? "warning" : "success"}
                        className="!mr-0 text-[10px]"
                      >
                        Attention éditoriale : {visualPlanSummary.segmentsNeedingAttention}
                      </Tag>
                    </Space>
                  </Flex>
                  {(visualPlanSummary.documentaryMediaCount > 0 ||
                    visualPlanSummary.illustrativeMediaCount > 0 ||
                    visualPlanSummary.aiMediaCount > 0 ||
                    visualPlanSummary.dataVizMediaCount > 0) && (
                    <div className="text-[10px] text-gray-600 dark:text-gray-300">
                      <strong>Répartition active :</strong>{" "}
                      {visualPlanSummary.documentaryMediaCount} documentaire(s) ·{" "}
                      {visualPlanSummary.illustrativeMediaCount} illustration(s) thématique(s) ·{" "}
                      {visualPlanSummary.dataVizMediaCount} carte(s)/données ·{" "}
                      {visualPlanSummary.aiMediaCount} reconstitution(s) IA
                    </div>
                  )}
                  {visualPlanSummary.repeatWarnings.length > 0 && (
                    <ul className="list-disc list-inside mb-0 text-amber-800 dark:text-amber-200">
                      {visualPlanSummary.repeatWarnings.slice(0, 3).map((rw, idx) => (
                        <li key={`vp-rw-${idx}`}>{rw}</li>
                      ))}
                    </ul>
                  )}
                  {visualPlanSummary.actionableWarnings.length > 0 && (
                    <ul className="space-y-1 mb-0 pl-0 list-none">
                      {visualPlanSummary.actionableWarnings.slice(0, 5).map((aw, idx) => (
                        <li
                          key={`vp-aw-${idx}`}
                          className="flex items-center justify-between gap-2 text-gray-700 dark:text-gray-300"
                        >
                          <span>
                            • [{aw.isContinuity ? "Continuité" : "Alerte"}] Séquence {aw.segmentIndex + 1} : {aw.message}
                          </span>
                          <Button
                            size="small"
                            type="link"
                            className="p-0 h-auto text-[10px] shrink-0"
                            onClick={() => scrollToSegmentControl(aw.segmentIndex)}
                          >
                            Aller à la séquence {aw.segmentIndex + 1}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {scriptRichnessSummary && (
                <div
                  data-testid="script-richness-panel"
                  className="p-2 rounded bg-white/80 dark:bg-gray-900/60 border border-emerald-200/80 dark:border-emerald-900/50 space-y-1.5 text-[11px]"
                >
                  <Flex justify="space-between" align="center" wrap="wrap" gap={6}>
                    <Text strong className="text-[11px] uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                      Richesse lexicale &amp; anti-répétition
                    </Text>
                    <Space size={4} wrap>
                      <Tag className="!mr-0 text-[10px]">
                        MTLD : {scriptRichnessSummary.mtld}
                      </Tag>
                      <Tag className="!mr-0 text-[10px]">
                        MATTR : {scriptRichnessSummary.mattr}
                      </Tag>
                      <Tag className="!mr-0 text-[10px]">
                        Kandel &amp; Moles : {scriptRichnessSummary.kandelMoles}
                      </Tag>
                      <Tag
                        color={scriptRichnessSummary.maxCrossSlotJaccard >= 0.55 ? "warning" : "default"}
                        className="!mr-0 text-[10px]"
                      >
                        Jaccard inter-séquences : {scriptRichnessSummary.maxCrossSlotJaccard}
                      </Tag>
                      <Tag
                        color={scriptRichnessSummary.repeated3Grams.length > 2 ? "warning" : "default"}
                        className="!mr-0 text-[10px]"
                      >
                        2/3-grammes répétés : {scriptRichnessSummary.repeated2Grams.length}/{scriptRichnessSummary.repeated3Grams.length}
                      </Tag>
                      <Tag
                        color={scriptRichnessSummary.styleLintPassed ? "success" : "warning"}
                        className="!mr-0 text-[10px]"
                      >
                        Style FR : {scriptRichnessSummary.styleLintIssues.length} alerte{scriptRichnessSummary.styleLintIssues.length > 1 ? "s" : ""}
                      </Tag>
                      {scriptRichnessSummary.factualDriftFlags.length > 0 && (
                        <Tag color="error" className="!mr-0 text-[10px]">
                          Dérive factuelle : {scriptRichnessSummary.factualDriftFlags.length}
                        </Tag>
                      )}
                      {scriptRichnessSummary.polishTriggered && (
                        <Tag color={scriptRichnessSummary.polishApplied ? "blue" : "default"} className="!mr-0 text-[10px]">
                          Pass 3b : {scriptRichnessSummary.polishApplied ? "appliquée" : "rejetée"}
                        </Tag>
                      )}
                    </Space>
                  </Flex>
                  {scriptRichnessSummary.styleLintIssues.length > 0 && (
                    <ul className="list-disc list-inside mb-0 text-[10px] text-gray-600 dark:text-gray-300">
                      {scriptRichnessSummary.styleLintIssues.slice(0, 4).map((issue, idx) => (
                        <li key={`sr-lint-${idx}`}>{issue.message}</li>
                      ))}
                    </ul>
                  )}
                  {scriptRichnessSummary.broadcastCraft && (
                    <div
                      data-testid="broadcast-craft-panel"
                      className="pt-2 mt-1 border-t border-emerald-100 dark:border-emerald-900/40 space-y-1.5"
                    >
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                        Diagnostic éditorial, humain &amp; réalisation
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-gray-200/80 dark:divide-gray-700/80 border border-gray-200/80 dark:border-gray-700/80 rounded bg-white/90 dark:bg-gray-900/40 text-[10px]">
                        <div className="px-2 py-1.5">
                          <div className="text-gray-500 dark:text-gray-400">Phrases ≤ 20 mots</div>
                          <div
                            className={`font-semibold tabular-nums ${
                              scriptRichnessSummary.broadcastCraft.oralWriting.totalSentences > 0 &&
                              scriptRichnessSummary.broadcastCraft.oralWriting.shortSentenceRatio < 0.65
                                ? "text-amber-700 dark:text-amber-400"
                                : "text-gray-800 dark:text-gray-100"
                            }`}
                          >
                            {Math.round(
                              scriptRichnessSummary.broadcastCraft.oralWriting.shortSentenceRatio * 100
                            )}{" "}
                            % (moy. {scriptRichnessSummary.broadcastCraft.oralWriting.avgSentenceWords})
                          </div>
                        </div>
                        <div className="px-2 py-1.5">
                          <div className="text-gray-500 dark:text-gray-400">Accroche</div>
                          <div
                            className={`font-semibold tabular-nums ${
                              scriptRichnessSummary.broadcastCraft.directing.hookTooSlow
                                ? "text-amber-700 dark:text-amber-400"
                                : "text-gray-800 dark:text-gray-100"
                            }`}
                          >
                            ~{scriptRichnessSummary.broadcastCraft.directing.hookEstimatedSec} s (
                            {scriptRichnessSummary.broadcastCraft.directing.hookWordCount} mots)
                          </div>
                        </div>
                        <div className="px-2 py-1.5">
                          <div className="text-gray-500 dark:text-gray-400">Voix passive</div>
                          <div
                            className={`font-semibold tabular-nums ${
                              scriptRichnessSummary.broadcastCraft.oralWriting.passiveVoiceMatches.length > 0
                                ? "text-amber-700 dark:text-amber-400"
                                : "text-gray-800 dark:text-gray-100"
                            }`}
                          >
                            {scriptRichnessSummary.broadcastCraft.oralWriting.passiveVoiceMatches.length}
                          </div>
                        </div>
                        <div className="px-2 py-1.5">
                          <div className="text-gray-500 dark:text-gray-400">Angle humain</div>
                          <div
                            className={`font-semibold ${
                              scriptRichnessSummary.broadcastCraft.humanAngle.institutionalOnlyRisk
                                ? "text-amber-700 dark:text-amber-400"
                                : scriptRichnessSummary.broadcastCraft.humanAngle.hasConcreteHumanAnchor
                                  ? "text-emerald-700 dark:text-emerald-400"
                                  : "text-gray-600 dark:text-gray-300"
                            }`}
                          >
                            {scriptRichnessSummary.broadcastCraft.humanAngle.hasConcreteHumanAnchor
                              ? `Présent (${scriptRichnessSummary.broadcastCraft.humanAngle.matchedAnchors
                                  .slice(0, 2)
                                  .join(", ")})`
                              : scriptRichnessSummary.broadcastCraft.humanAngle.institutionalOnlyRisk
                                ? "Risque abstrait"
                                : "Absent"}
                          </div>
                        </div>
                      </div>
                      {scriptRichnessSummary.broadcastCraft.directives.length > 0 ? (
                        <ul className="mb-0 pl-0 list-none space-y-1 text-[10px]">
                          {scriptRichnessSummary.broadcastCraft.directives.slice(0, 5).map((dir, idx) => (
                            <li
                              key={`bc-dir-${idx}`}
                              className={`border-l-2 pl-2 py-0.5 ${
                                dir.severity === "warning"
                                  ? "border-amber-500 text-gray-800 dark:text-gray-200"
                                  : "border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300"
                              }`}
                            >
                              <span className="font-semibold uppercase mr-1 text-[9px] text-gray-500 dark:text-gray-400">
                                {dir.category === "oralite"
                                  ? "Oralité"
                                  : dir.category === "humain"
                                    ? "Humain"
                                    : "Réalisation"}
                              </span>
                              {dir.message}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                          Structure orale, ancrage humain et rythme visuel conformes aux repères de base.
                        </div>
                      )}
                    </div>
                  )}
                  {scriptRichnessSummary.backgroundContext && scriptRichnessSummary.backgroundContext.length > 0 && (
                    <div className="pt-1 border-t border-emerald-100 dark:border-emerald-900/40 text-[10px] text-gray-600 dark:text-gray-300">
                      <strong>Contexte d&apos;arrière-plan (hors faits d&apos;actualité) :</strong>{" "}
                      {scriptRichnessSummary.backgroundContext.map((ctx) => ctx.title).join(" · ")}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Storyboard Slot Badges & Editable QUOI / POURQUOI / ET POUR LA FRANCE Beats */}
      <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-800 space-y-2.5">
        {segments.length > 0 && (
          <Flex wrap="wrap" gap={6} align="center">
            <Text strong className="text-[11px] uppercase tracking-wider text-gray-500 mr-1">
              Séquences :
            </Text>
            {segments.map((seg, idx) => {
              const fallbackCat = (tab.broadcastCategory || catMeta?.label || "ACTU").toUpperCase();
              const seqIndexLabel = String(idx + 1).padStart(2, "0");
              const numLabel = String(seg.storyNumber || storyOrder || 1).padStart(2, "0");
              const rawBadgeLabel =
                seg.slotLabel || `${numLabel} • ${fallbackCat} • SÉQUENCE ${idx + 1}`;
              const durSec =
                typeof seg.start === "number" && typeof seg.end === "number"
                  ? Math.max(0.1, seg.end - seg.start)
                  : undefined;
              const formattedLabel = formatDynamicSlotLabel(rawBadgeLabel, durSec);
              const badgeLabel = formattedLabel.replace(/^\d{2}\s*•\s*/, `${seqIndexLabel} • `);
              const dur = durSec !== undefined ? `${durSec.toFixed(1)}s` : null;
              const segDate =
                seg.sourceDate ||
                (source?.pubdate && !Number.isNaN(Date.parse(source.pubdate))
                  ? new Date(source.pubdate).toLocaleDateString("fr-FR")
                  : undefined);
              return (
                <Tag
                  key={String(seg.id ?? idx)}
                  color={
                    seg.slotType === "HOOK"
                      ? "volcano"
                      : seg.slotType === "POURQUOI"
                      ? "purple"
                      : seg.slotType === "FRANCE"
                      ? "geekblue"
                      : seg.slotType === "OUTRO"
                      ? "cyan"
                      : "blue"
                  }
                  className="!mr-0 text-[11px] font-semibold"
                >
                  {badgeLabel}
                  {dur ? ` (${dur})` : ""}
                  {segDate ? ` · ${segDate}` : ""}
                </Tag>
              );
            })}
          </Flex>
        )}

        <Row gutter={[8, 8]}>
          <Col xs={24} md={8}>
            <Text strong className="text-[11px] uppercase tracking-wider text-gray-500 block mb-1">
              QUOI ?
            </Text>
            <Input.TextArea
              rows={2}
              size="small"
              value={activeBeats.quoi}
              placeholder="Fait central vérifié (date, acteur, chiffre)"
              disabled={currentStatus === "approved"}
              onChange={(e) =>
                onUpdateEditorialBeats?.({
                  ...activeBeats,
                  quoi: e.target.value,
                })
              }
            />
          </Col>
          <Col xs={24} md={8}>
            <Text strong className="text-[11px] uppercase tracking-wider text-gray-500 block mb-1">
              POURQUOI ?
            </Text>
            <Input.TextArea
              rows={2}
              size="small"
              value={activeBeats.pourquoi}
              placeholder="Cause racine ou mécanisme confirmé"
              disabled={currentStatus === "approved"}
              onChange={(e) =>
                onUpdateEditorialBeats?.({
                  ...activeBeats,
                  pourquoi: e.target.value,
                })
              }
            />
          </Col>
          <Col xs={24} md={8}>
            {(() => {
              const showFranceLabel =
                tab.broadcastCategory !== "International" &&
                tab.broadcastCategory !== "Europe" &&
                storyInvolvesFrance({
                  title: source?.title || tab.manuscript?.meta?.title,
                  content: source?.content,
                  facts: tab.sourceMetadata?.facts,
                  category: tab.category,
                  broadcastCategory: tab.broadcastCategory,
                });
              return (
                <>
                  <Text strong className="text-[11px] uppercase tracking-wider text-gray-500 block mb-1">
                    {showFranceLabel ? "ET POUR LA FRANCE ?" : "PORTÉE & ENJEUX"}
                  </Text>
                  <Input.TextArea
                    rows={2}
                    size="small"
                    value={activeBeats.pourLaFrance || ""}
                    placeholder={
                      showFranceLabel
                        ? "Impact direct pour les Français ou l'économie"
                        : "Conséquences concrètes et portée internationale"
                    }
                    disabled={currentStatus === "approved"}
                    onChange={(e) =>
                      onUpdateEditorialBeats?.({
                        ...activeBeats,
                        pourLaFrance: e.target.value,
                      })
                    }
                  />
                </>
              );
            })()}
          </Col>
        </Row>

        {hookVariants.length > 1 && (
          <div id="cockpit-accroche" className="hook-variant-card p-2 rounded-lg bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800/70 space-y-1.5 min-w-0 max-w-full overflow-hidden">
            <Flex justify="space-between" align="center" wrap="wrap" gap="small" className="min-w-0">
              <Space size={6} className="min-w-0">
                <ThunderboltOutlined className="text-amber-600 shrink-0" />
                <Text strong className="text-[11px] uppercase tracking-wider text-amber-900 dark:text-amber-200">
                  Variantes d&apos;accroche A/B (0–3s)
                </Text>
              </Space>
              <Text type="secondary" className="text-[11px]">
                Basculez en 1 clic l&apos;accroche d&apos;ouverture du sujet
              </Text>
            </Flex>
            <Flex vertical gap={4} className="min-w-0 w-full max-w-full">
              {hookVariants.map((variant, vIdx) => {
                const isActive = firstSegment?.text?.trim() === variant.trim();
                const letter = String.fromCharCode(65 + vIdx);
                return (
                  <Button
                    key={`hook-var-${vIdx}`}
                    size="small"
                    type={isActive ? "primary" : "default"}
                    disabled={currentStatus === "approved"}
                    onClick={() => onSelectHookVariant?.(variant)}
                    className="hook-variant-btn w-full max-w-full min-w-0 text-left justify-start h-auto py-1.5 px-2.5 whitespace-normal break-words"
                    style={{
                      width: "100%",
                      maxWidth: "100%",
                      minWidth: 0,
                      height: "auto",
                      whiteSpace: "normal",
                      wordBreak: "break-word",
                      overflowWrap: "anywhere",
                      textAlign: "left",
                    }}
                  >
                    <span className="font-bold mr-1.5 shrink-0">Accroche {letter} :</span>
                    <span className="min-w-0 whitespace-normal break-words">{variant}</span>
                  </Button>
                );
              })}
            </Flex>
          </div>
        )}

        <Flex
          justify="space-between"
          align="center"
          wrap="wrap"
          gap="small"
          className="pt-2 border-t border-gray-100 dark:border-gray-800"
        >
          <Flex align="center" gap="small" wrap="wrap">
            <Space size={6}>
              <SoundOutlined className="text-blue-600" />
              <Text strong className="text-[11px] uppercase tracking-wider text-gray-500">
                Voix TTS du sujet :
              </Text>
            </Space>
            <Select
              size="small"
              className="min-w-[230px]"
              disabled={currentStatus === "approved"}
              value={selectedVoiceValue ?? "__default__"}
              onChange={(val) =>
                onChangeTabVoice?.(val === "__default__" ? undefined : val)
              }
              options={[
                {
                  value: "__default__",
                  label: `Défaut global (${effectiveDefaultVoice})`,
                },
                ...(voiceOptions.length > 0
                  ? voiceOptions
                  : [
                      {
                        id: DEFAULT_FRENCH_TTS_VOICE,
                        name: "Rémy (Multilingue)",
                        label: "Rémy (Multilingue)",
                        gender: "Male" as const,
                        provider: "msedge-tts" as const,
                        available: true,
                      },
                    ]
                ).map((v) => ({
                  value: v.id,
                  disabled: v.provider === "kokoro" && !v.available,
                  label:
                    v.provider === "kokoro"
                      ? `${v.label || v.name} · Kokoro local${v.available ? "" : " (hors ligne)"}`
                      : (v.label || v.name),
                })),
              ]}
            />
            {(kokoroAvailable || kokoroCircuit?.open || kokoroConfigured) && (
              <Tooltip
                title={
                  kokoroAvailable
                    ? "Moteur local Kokoro-82M opérationnel en secours."
                    : kokoroCircuit?.open
                      ? `Kokoro-82M en pause automatique suite à un échec (${kokoroCircuit.lastErrorKind || "erreur"}).`
                      : "Kokoro-82M configuré mais indisponible au dernier contrôle."
                }
              >
                <Tag
                  color={kokoroAvailable ? "purple" : kokoroCircuit?.open ? "orange" : "default"}
                  className="!mr-0 text-[10px]"
                >
                  {kokoroAvailable
                    ? "Kokoro-82M prêt"
                    : kokoroCircuit?.open
                      ? `Kokoro-82M indisponible (${Math.max(1, Math.ceil((kokoroCircuit.remainingMs || 0) / 1000))}s)`
                      : "Kokoro-82M hors ligne"}
                </Tag>
              </Tooltip>
            )}
            {onChangeStylePreset && (
              <Flex align="center" gap={6}>
                <BgColorsOutlined className="text-indigo-600" />
                <Text strong className="text-[11px] uppercase tracking-wider text-gray-500">
                  Style visuel :
                </Text>
                <Select
                  size="small"
                  className="min-w-[165px]"
                  value={stylePreset}
                  onChange={(val) => onChangeStylePreset(val as EditorialStylePresetId)}
                  options={(Object.values(editorialStylePresets) as (typeof editorialStylePresets)[EditorialStylePresetId][]).map(
                    (preset) => ({
                      value: preset.id,
                      label: preset.shortLabel,
                    })
                  )}
                />
              </Flex>
            )}
            {onInsertGdeltChart && (
              <Tooltip title="Ajouter un graphique GDELT DOC 2.0 (Données publiques) sur ce sujet">
                <Button
                  size="small"
                  icon={<GlobalOutlined />}
                  loading={gdeltLoading}
                  disabled={currentStatus === "approved"}
                  onClick={() => void handleQuickGdeltChart()}
                >
                  Graphique GDELT
                </Button>
              </Tooltip>
            )}
            <Tooltip title="Recherche documentaire YouTube Data API v3 (optionnel, sans téléchargement)">
              <Button
                size="small"
                icon={<YoutubeOutlined className="text-red-600" />}
                onClick={() => setShowYouTubeModal(true)}
              >
                Recherche YouTube
              </Button>
            </Tooltip>
          </Flex>

          <Flex align="center" gap="small" wrap="wrap">
            {tab.customAudio?.id || tab.customAudio?.src ? (
              <Tag color="green" className="!mr-0 text-[10px]">
                Narration enregistrée active (prioritaire sur TTS)
              </Tag>
            ) : null}
            <AudioRecorder
              value={tab.customAudio}
              onChange={(nextCustomAudio) => onUpdateTabCustomAudio?.(nextCustomAudio)}
            />
          </Flex>
        </Flex>
      </div>

      {/* Side-by-Side Source View Pane (Expanded on Demand) */}
      {isSplitView && (
        <div className="mt-3 pt-3 border-t border-gray-100 dark:border-gray-800">
          <Card
            size="small"
            className="bg-gray-50/70 dark:bg-gray-900/60 border-blue-200 dark:border-blue-900"
            title={
              <Flex justify="space-between" align="center">
                <Space>
                  <AuditOutlined className="text-blue-600" />
                  <Text strong className="text-sm">
                    {fr.editorial.sourcePanelTitle}
                  </Text>
                </Space>
                <Tag color="cyan" className="font-normal text-xs">
                  {source?.publisher || "Source d'actualité externe"}
                </Tag>
              </Flex>
            }
          >
            {source ? (
              <div className="space-y-3">
                {/* Metadata Summary */}
                <Descriptions
                  size="small"
                  column={{ xs: 1, sm: 2, md: 3 }}
                  bordered
                  className="bg-white dark:bg-gray-800 rounded-md"
                >
                  <Descriptions.Item label={fr.editorial.publisher}>
                    <Text strong>{source.publisher || "Non spécifié"}</Text>
                  </Descriptions.Item>
                  <Descriptions.Item label={fr.editorial.author}>
                    {source.author || "Non spécifié (Dépêche d'agence)"}
                  </Descriptions.Item>
                  <Descriptions.Item label={fr.editorial.pubdate}>
                    {source.pubdate ? new Date(source.pubdate).toLocaleDateString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "Date non précisée"}
                  </Descriptions.Item>
                  {source.url && (
                    <Descriptions.Item label={fr.editorial.originalUrl} span={3}>
                      <a
                        href={source.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 hover:underline flex items-center gap-1 text-xs truncate max-w-xl"
                      >
                        <LinkOutlined /> {source.url}
                      </a>
                    </Descriptions.Item>
                  )}
                </Descriptions>

                {/* Read-Only Notice */}
                <Alert
                  type="info"
                  showIcon
                  title={
                    <span className="text-xs text-gray-600 dark:text-gray-300">
                      {fr.editorial.readOnlyNotice}
                    </span>
                  }
                  className="py-1 px-3"
                />

                {/* Search within original article */}
                <Input
                  size="small"
                  placeholder="Rechercher un terme, un chiffre ou un nom dans la dépêche..."
                  value={sourceSearchTerm}
                  onChange={(e) => setSourceSearchTerm(e.target.value)}
                  allowClear
                  className="max-w-md"
                />

                {/* Source Article Body */}
                <div className="max-h-[280px] overflow-y-auto p-3 bg-white dark:bg-gray-800 rounded-md border border-gray-200 dark:border-gray-700 text-xs sm:text-sm leading-relaxed whitespace-pre-line font-serif text-gray-800 dark:text-gray-200">
                  {source.content}
                </div>
              </div>
            ) : (
              <Alert
                type="warning"
                title="Aucune métadonnée d'article source rattachée à cette séquence."
                description="Importez un nouvel article via l'outil d'importation pour bénéficier de la comparaison directe en double-écran."
              />
            )}
          </Card>
        </div>
      )}

      {/* Modal: Contrôle Déontologique & Factuel */}
      <Modal
        open={showVerificationModal}
        onCancel={() => setShowVerificationModal(false)}
        footer={[
          <Button key="close" type="primary" onClick={() => setShowVerificationModal(false)}>
            Fermer le contrôle
          </Button>,
        ]}
        width={700}
        title={
          <Space>
            <SafetyCertificateOutlined className="text-blue-600" />
            <span>{fr.editorial.verificationTitle}</span>
          </Space>
        }
      >
        <div className="space-y-4">
          <Alert
            type="info"
            showIcon
            icon={<SafetyCertificateOutlined className="text-blue-600 text-base" />}
            title={
              <Flex align="center" gap="small">
                <Text strong className="text-sm">Contrôle factuel et déontologique (Fact-Checking)</Text>
                <Tag color="blue" className="text-[10px] font-semibold uppercase">Outil d'aide à la relecture</Tag>
              </Flex>
            }
            description="Certains éléments du script (chiffres, dates, noms) n'ont pas été trouvés textuellement dans l'article source. Veuillez les vérifier manuellement avant de certifier."
            className="text-xs"
          />

          <Flex justify="space-between" align="center" className="p-2 bg-gray-50 dark:bg-gray-800 rounded-lg">
            <div>
              <Text strong className="text-sm block">
                Séquences sans écart détecté : {verificationReport.verifiedSegmentsCount} / {verificationReport.totalSegmentsCount}
              </Text>
              <Text type="secondary" className="text-xs">
                {verificationReport.totalAlerts === 0 ? fr.editorial.allVerified : `${verificationReport.totalAlerts} point(s) d'attention à vérifier avec la dépêche source.`}
              </Text>
            </div>
            <Tag color={verificationReport.totalAlerts === 0 ? "success" : "warning"} className="font-semibold text-xs px-2.5 py-1">
              {verificationReport.totalAlerts === 0 ? "Conforme" : "À vérifier"}
            </Tag>
          </Flex>

          {/* P1-B Script Quality Breakdown */}
          <div className="p-3 bg-slate-50 dark:bg-gray-800/70 border border-gray-200 dark:border-gray-700 rounded-lg space-y-2 text-xs">
            <Flex justify="space-between" align="center" wrap="wrap" gap="small">
              <Text strong className="text-xs uppercase tracking-wider text-gray-600 dark:text-gray-300">
                Qualité éditoriale du script (P1-B)
              </Text>
              <Flex gap={6} wrap="wrap">
                <Tag color="blue" className="!mr-0 text-[11px]">Accroche : {scriptQuality.hookStrength}%</Tag>
                <Tag color="geekblue" className="!mr-0 text-[11px]">Faits : {scriptQuality.factualDensity}%</Tag>
                <Tag color="cyan" className="!mr-0 text-[11px]">Lisibilité : {scriptQuality.readability}%</Tag>
                <Tag color="purple" className="!mr-0 text-[11px]">Contexte : {scriptQuality.contextCoverage}%</Tag>
                <Tag color={scriptQuality.vagueLanguage > 0 ? "warning" : "success"} className="!mr-0 text-[11px]">
                  Vague : {scriptQuality.vagueLanguage}
                </Tag>
                <Tag color={scriptQuality.unsupportedClaims > 0 ? "error" : "success"} className="!mr-0 text-[11px]">
                  Non sourcé : {scriptQuality.unsupportedClaims}
                </Tag>
              </Flex>
            </Flex>
            {scriptQuality.warnings.length > 0 && (
              <ul className="list-disc list-inside text-amber-700 dark:text-amber-300 space-y-0.5 mb-0">
                {scriptQuality.warnings.map((w, idx) => (
                  <li key={`sq-warn-${idx}`}>{w}</li>
                ))}
              </ul>
            )}
          </div>

          {/* Cycle 6 — 5-Way Factual Traceability & Epistemic Classification */}
          <div
            className="p-3 bg-white dark:bg-gray-900 border border-slate-200 dark:border-gray-700 rounded-lg space-y-2.5 text-xs"
            data-testid="factual-traceability-panel"
          >
            <Flex justify="space-between" align="center" wrap="wrap" gap="small">
              <Text strong className="text-xs uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Traçabilité factuelle (5 catégories épistémiques)
              </Text>
              <Tag
                color={factualGate.hasBlockingUnverifiedClaims ? "error" : "success"}
                className="!mr-0 text-[11px] font-semibold"
              >
                {factualGate.hasBlockingUnverifiedClaims
                  ? `${factualGate.blockingReasons.length} blocage(s) éditorial(aux)`
                  : "Aucun blocage factuel critique"}
              </Tag>
            </Flex>

            <Flex gap={6} wrap="wrap">
              {EPISTEMIC_CATEGORY_ORDER.map((cat) => (
                <Tag
                  key={cat}
                  color={EPISTEMIC_CATEGORY_COLORS[cat]}
                  className="!mr-0 text-[11px]"
                  data-testid={`epistemic-count-${cat}`}
                >
                  {FIVE_WAY_EPISTEMIC_LABELS_FR[cat]} : {factualGate.report.epistemicCounts[cat]}
                </Tag>
              ))}
            </Flex>

            {factualGate.blockingReasons.length > 0 && (
              <Alert
                type="error"
                showIcon
                className="text-xs"
                title="Blocages factuels empêchant la validation et l'export certifié"
                description={
                  <ul className="list-disc list-inside mb-0 space-y-0.5">
                    {factualGate.blockingReasons.map((reason, idx) => (
                      <li key={`ft-block-${idx}`}>{reason}</li>
                    ))}
                  </ul>
                }
              />
            )}

            {factualGate.warnings.length > 0 && (
              <Alert
                type="warning"
                showIcon
                className="text-xs"
                title="Avertissements de traçabilité (non bloquants)"
                description={
                  <ul className="list-disc list-inside mb-0 space-y-0.5">
                    {factualGate.warnings.map((warn, idx) => (
                      <li key={`ft-warn-${idx}`}>{warn}</li>
                    ))}
                  </ul>
                }
              />
            )}

            <div className="space-y-2 max-h-[260px] overflow-y-auto">
              {factualGate.report.scenes.map((scene) => (
                <div
                  key={`ft-scene-${scene.sceneId}-${scene.segmentIndex}`}
                  className="p-2 rounded border border-gray-200 dark:border-gray-700 bg-slate-50/70 dark:bg-gray-800/50 space-y-1 text-[11px]"
                >
                  <Flex justify="space-between" align="center" wrap="wrap" gap={4}>
                    <Space size={4} wrap>
                      <Text strong>Scène #{scene.segmentIndex + 1} · {scene.segmentTitle}</Text>
                      <Tag
                        color={EPISTEMIC_CATEGORY_COLORS[scene.epistemicCategory]}
                        className="!mr-0 text-[10px]"
                      >
                        {scene.epistemicLabelFr}
                      </Tag>
                      {!scene.hasExplicitSceneAttribution && (
                        <Tag color="warning" className="!mr-0 text-[10px]">
                          Sans sourceIds/sourceFactIds explicites
                        </Tag>
                      )}
                    </Space>
                    <Text type="secondary" className="text-[10px]">
                      {scene.attributionLabel}
                    </Text>
                  </Flex>
                  {scene.originalSourceUrl && (
                    <div className="truncate">
                      <span className="text-gray-500">Source : </span>
                      <a
                        href={scene.originalSourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 hover:underline"
                      >
                        {scene.originalSourceUrl}
                      </a>
                    </div>
                  )}
                  {scene.relevantSourceText && (
                    <div className="text-gray-700 dark:text-gray-300 italic line-clamp-2">
                      « {scene.relevantSourceText} »
                    </div>
                  )}
                  <Flex gap={4} wrap="wrap">
                    {scene.numericalValues.map((n, ni) => (
                      <Tag
                        key={`fn-${scene.segmentIndex}-${ni}`}
                        color={n.groundedInSource ? "success" : "error"}
                        className="!mr-0 text-[10px]"
                      >
                        Chiffre : {n.value} {n.groundedInSource ? "✓" : "(non corroboré)"}
                      </Tag>
                    ))}
                    {scene.dates.map((d, di) => (
                      <Tag
                        key={`fd-${scene.segmentIndex}-${di}`}
                        color={d.groundedInSource ? "success" : "error"}
                        className="!mr-0 text-[10px]"
                      >
                        Date : {d.value} {d.groundedInSource ? "✓" : "(non corroborée)"}
                      </Tag>
                    ))}
                  </Flex>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2.5 max-h-[360px] overflow-y-auto">
            {verificationReport.alerts.length === 0 ? (
              <div className="p-6 text-center text-gray-500">
                <CheckCircleOutlined className="text-3xl text-emerald-500 mb-2 block" />
                <Paragraph>{fr.editorial.allVerified}</Paragraph>
              </div>
            ) : (
              verificationReport.alerts.map((alert) => (
                <div
                  key={alert.id}
                  className="p-3 bg-white dark:bg-gray-800 border-l-4 border-l-amber-500 border border-gray-200 dark:border-gray-700 rounded-r-lg shadow-2xs space-y-1 text-xs"
                >
                  <Flex justify="space-between" align="center">
                    <Space size="small">
                      <Tag color={alert.category === "chiffre" ? "volcano" : alert.category === "citation" ? "purple" : "gold"}>
                        {alert.category.toUpperCase()}
                      </Tag>
                      <Text strong>Séquence n°{alert.segmentIndex}</Text>
                    </Space>
                    <Tag color="default" className="font-mono">{alert.term}</Tag>
                  </Flex>
                  <Paragraph className="mb-0 text-gray-700 dark:text-gray-300">{alert.explanation}</Paragraph>
                  <Text type="secondary" className="block text-[11px] italic">
                    Conseil de vérification : {alert.suggestedAction}
                  </Text>
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>

      {/* Modal: Certification & Human Approval */}
      <Modal
        open={showApprovalModal}
        onCancel={() => setShowApprovalModal(false)}
        onOk={handleConfirmApproval}
        okText={fr.editorial.confirmApprove}
        cancelText={fr.editor.cancel}
        okButtonProps={{ className: "bg-emerald-600 hover:bg-emerald-500" }}
        width={600}
        title={
          <Space>
            <SafetyCertificateOutlined className="text-emerald-600 text-lg" />
            <span>{fr.editorial.approvalModalTitle}</span>
          </Space>
        }
      >
        <div className="space-y-4 py-2">
          <Alert
            type="info"
            title={
              totalStories && totalStories > 1 && storyOrder
                ? `Engagement de responsabilité éditoriale — Sujet #${storyOrder} : ${storyTitle}`
                : `Engagement de responsabilité éditoriale — ${storyTitle}`
            }
            description={fr.editorial.approvalModalDesc}
            showIcon
          />

          {factualGate.hasBlockingUnverifiedClaims && (
            <Alert
              type="error"
              showIcon
              title="Validation bloquée : affirmations non vérifiées ou contestées"
              description={
                <ul className="list-disc list-inside text-xs mb-0 space-y-0.5">
                  {factualGate.blockingReasons.map((r, i) => (
                    <li key={`app-ft-b-${i}`}>{r}</li>
                  ))}
                </ul>
              }
            />
          )}

          {verificationReport.totalAlerts > 0 && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/30 p-3.5 shadow-xs">
              <Flex gap="middle" align="start">
                <div className="p-2 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
                  <SafetyCertificateOutlined className="text-xl" />
                </div>
                <div className="flex-1 space-y-1.5">
                  <Flex align="center" justify="space-between" wrap="wrap" gap="small">
                    <Flex align="center" gap="small">
                      <Text strong className="text-amber-900 dark:text-amber-200 text-sm">
                        {verificationReport.totalAlerts} point(s) d'attention non corroborés
                      </Text>
                      <Tag color="gold" className="text-[10px] font-bold uppercase tracking-wider">
                        Fact-Checker Déontologique
                      </Tag>
                    </Flex>
                    <Button
                      size="small"
                      type="link"
                      className="text-amber-700 dark:text-amber-300 p-0 h-auto text-xs font-semibold hover:underline"
                      onClick={() => {
                        setShowApprovalModal(false);
                        setShowVerificationModal(true);
                      }}
                    >
                      Détails des points &rarr;
                    </Button>
                  </Flex>
                  <Paragraph className="text-xs text-amber-800 dark:text-amber-300 mb-0 leading-relaxed font-medium">
                    Certains éléments du script (chiffres, dates, noms) n'ont pas été trouvés textuellement dans l'article source. Veuillez les vérifier manuellement avant de certifier.
                  </Paragraph>
                  <div className="pt-1 border-t border-amber-200/60 dark:border-amber-800/60">
                    <Text className="text-[11px] text-amber-700/90 dark:text-amber-400/90 block italic">
                      ℹ️ Contrôle qualité normal : Ceci est une alerte de relecture journalistique standard, et non une erreur technique. Vous pouvez certifier si vous avez corroboré ces données.
                    </Text>
                  </div>
                </div>
              </Flex>
            </div>
          )}

          {(pendingMediaSummary.pendingAiCount > 0 ||
            pendingMediaSummary.uncertifiedRightsCount > 0) && (
            <Alert
              type="warning"
              showIcon
              title="Médias & visuels IA à finaliser avant l'export MP4"
              description={
                <span className="text-xs">
                  {pendingMediaSummary.pendingAiCount > 0 &&
                    `${pendingMediaSummary.pendingAiCount} illustration(s) IA en attente de validation ou refusée(s). `}
                  {pendingMediaSummary.uncertifiedRightsCount > 0 &&
                    `${pendingMediaSummary.uncertifiedRightsCount} média(s) externe(s) sans licence certifiée. `}
                  L&apos;export MP4 restera bloqué tant que ces vérifications ne sont pas validées.
                </span>
              }
            />
          )}

          <div>
            <Text strong className="text-xs block mb-1">
              Note ou justification éditoriale (facultatif) :
            </Text>
            <Input.TextArea
              rows={3}
              value={approvalNote}
              onChange={(e) => setApprovalNote(e.target.value)}
              placeholder={fr.editorial.revisionNotePlaceholder}
            />
          </div>
        </div>
      </Modal>

      {/* Modal: Revision History */}
      <Modal
        open={showHistoryModal}
        onCancel={() => setShowHistoryModal(false)}
        footer={[
          <Button key="close" onClick={() => setShowHistoryModal(false)}>
            Fermer
          </Button>,
        ]}
        width={650}
        title={
          <Space>
            <HistoryOutlined className="text-blue-600" />
            <span>{fr.editorial.revisionsTitle}</span>
          </Space>
        }
      >
        <div className="space-y-3 max-h-[380px] overflow-y-auto py-2">
          {tab.originalScriptSnapshot && (
            <Card size="small" title={fr.editorial.originalScriptSnapshot} className="bg-gray-50 dark:bg-gray-800">
              <ol className="list-decimal list-inside space-y-1 text-xs text-gray-700 dark:text-gray-300">
                {tab.originalScriptSnapshot.map((s, idx) => (
                  <li key={idx} className="font-medium">{s}</li>
                ))}
              </ol>
            </Card>
          )}

          <Divider className="my-2">{fr.editorial.revisionsTitle}</Divider>

          {(tab.revisions || []).length === 0 ? (
            <Text type="secondary" className="text-xs block text-center py-4">
              Aucune révision enregistrée sur ce projet.
            </Text>
          ) : (
            (tab.revisions || []).map((rev, idx) => (
              <div key={idx} className="p-3 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-xs space-y-1">
                <Flex justify="space-between" align="center">
                  <Tag color={statusConfig[rev.status]?.color || "default"}>
                    {statusConfig[rev.status]?.label || rev.status}
                  </Tag>
                  <Text type="secondary" className="text-[11px]">
                    {new Date(rev.timestamp).toLocaleString("fr-FR")}
                  </Text>
                </Flex>
                {rev.note && <Paragraph className="mb-1 text-gray-800 dark:text-gray-200">{rev.note}</Paragraph>}
              </div>
            ))
          )}
        </div>
      </Modal>

      {showYouTubeModal && (
        <Suspense fallback={null}>
          <LazyYouTubeResearchModal
            open={showYouTubeModal}
            onClose={() => setShowYouTubeModal(false)}
            tab={tab}
            onSaveDossier={onSaveYoutubeDossier}
            onGenerateCombinedScript={onGenerateCombinedScript}
          />
        </Suspense>
      )}

      {/* Modal: Confirmation de changement de format éditorial & protection des retouches manuelles */}
      <Modal
        open={Boolean(pendingFormatPlan)}
        onCancel={() => {
          if (!formatApplying) setPendingFormatPlan(null);
        }}
        width={600}
        title={
          <Space>
            <ExclamationCircleOutlined className="text-amber-600" />
            <span>Changer le format éditorial du sujet</span>
          </Space>
        }
        footer={
          pendingFormatPlan
            ? [
                <Button
                  key="cancel"
                  disabled={formatApplying}
                  onClick={() => setPendingFormatPlan(null)}
                >
                  Annuler
                </Button>,
                <Button
                  key="keep"
                  disabled={formatApplying}
                  onClick={() => void handleExecuteFormatAction("preference_only")}
                >
                  {pendingFormatPlan.hasManualEdits
                    ? "Conserver mes retouches (préférence uniquement)"
                    : "Enregistrer le mode sans modifier le script"}
                </Button>,
                <Button
                  key="restructure"
                  type="primary"
                  danger={pendingFormatPlan.hasManualEdits || currentStatus === "approved"}
                  loading={formatApplying}
                  onClick={() => void handleExecuteFormatAction("restructure")}
                >
                  Restructurer en {formatShortLabel(pendingFormatPlan.targetResolvedFormat)}
                </Button>,
              ]
            : null
        }
      >
        {pendingFormatPlan && (
          <div className="space-y-3 py-1 text-xs">
            {pendingFormatPlan.hasManualEdits && (
              <Alert
                type="warning"
                showIcon
                title="Retouches manuelles détectées sur le script"
                description="La restructuration réécrira les séquences et réinitialisera les durées audio calculées. Choisissez « Conserver mes retouches » pour modifier uniquement le mode sans écraser votre texte."
              />
            )}
            {currentStatus === "approved" && (
              <Alert
                type="info"
                showIcon
                title="Sujet actuellement validé"
                description="Enregistrer la préférence conserve la validation actuelle ; restructurer le script repassera le sujet en révision éditoriale."
              />
            )}
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 space-y-1.5">
              <div>
                <Text strong>Mode demandé :</Text>{" "}
                <Tag color="blue" className="text-[11px]">
                  {pendingFormatPlan.targetMode}
                </Tag>{" "}
                &rarr;{" "}
                <Text strong>{formatDisplayLabel(pendingFormatPlan.targetResolvedFormat)}</Text>
              </div>
              <div>
                <Text strong>Structure actuelle :</Text>{" "}
                {formatDisplayLabel(pendingFormatPlan.currentAppliedFormat)}
              </div>
              <div>
                <Text strong>Recommandation automatique :</Text>{" "}
                {formatDisplayLabel(pendingFormatPlan.recommendedFormat)}
              </div>
              <Text type="secondary" className="block pt-1">
                {pendingFormatPlan.reason}
              </Text>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default EditorialWorkspace;
