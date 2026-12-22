import React, { FC, useEffect, useMemo, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Divider,
  Empty,
  Flex,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  CheckCircleOutlined,
  FileTextOutlined,
  LinkOutlined,
  SaveOutlined,
  SearchOutlined,
  SoundOutlined,
  ThunderboltOutlined,
  UploadOutlined,
  YoutubeOutlined,
} from "@ant-design/icons";
import type {
  ClaimResolutionStatus,
  Tab,
  TranscriptDossier,
} from "@/types";
import { getTabStoryId } from "@/lib/scriptFingerprint";
import {
  buildDossierFromTranscript,
  evaluateScriptGenerationReadiness,
  resolveDossierClaim,
} from "@/lib/transcriptDossierGate";
import {
  type ParsedSrtResponse,
  type WhisperTranscriptionResponse,
  type YouTubeResearchCandidate,
  type YouTubeStatusResponse,
  discoverYouTubeResearch,
  fetchYouTubeResearchStatus,
  parseYouTubeSrtTranscript,
  transcribeMediaWithLocalWhisper,
} from "@/services/youtubeResearchService";

const { Text, Paragraph } = Typography;

interface YouTubeResearchModalProps {
  open: boolean;
  onClose: () => void;
  tab: Tab;
  onSaveDossier?: (dossier: TranscriptDossier | undefined) => void;
  onGenerateCombinedScript?: () => void;
}

function isSafeHttpsUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export const YouTubeResearchModal: FC<YouTubeResearchModalProps> = ({
  open,
  onClose,
  tab,
  onSaveDossier,
  onGenerateCombinedScript,
}) => {
  const { message } = App.useApp();
  const storyId = getTabStoryId(tab, 0);
  const storyTitle =
    tab.originalArticle?.title ||
    tab.manuscript?.meta?.title ||
    "Sujet d'actualité";
  const facts = (tab.sourceMetadata?.facts || [])
    .map((f) => f.fact)
    .filter((f): f is string => Boolean(f && f.trim()));
  const publishedAt =
    tab.originalArticle?.pubdate || tab.manuscript?.meta?.pubdate || undefined;

  const [status, setStatus] = useState<YouTubeStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<YouTubeResearchCandidate[]>([]);
  const [selectedVideo, setSelectedVideo] =
    useState<YouTubeResearchCandidate | null>(null);
  const [lastQuery, setLastQuery] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [maxResults, setMaxResults] = useState<number>(6);
  const [captionsOnly, setCaptionsOnly] = useState<boolean>(false);

  const [srtInput, setSrtInput] = useState("");
  const [srtParsing, setSrtParsing] = useState(false);
  const [parsedSrt, setParsedSrt] = useState<ParsedSrtResponse | null>(null);

  const [whisperLoading, setWhisperLoading] = useState(false);
  const [whisperResult, setWhisperResult] =
    useState<WhisperTranscriptionResponse | null>(null);

  const [draftDossier, setDraftDossier] = useState<TranscriptDossier | null>(
    () => tab.youtubeDossier || null
  );

  useEffect(() => {
    if (!open) return;
    setDraftDossier(tab.youtubeDossier || null);
    let active = true;
    setStatusLoading(true);
    setErrorMsg(null);
    void fetchYouTubeResearchStatus()
      .then((res) => {
        if (active) setStatus(res);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, tab.youtubeDossier]);

  const draftReadiness = useMemo(() => {
    return evaluateScriptGenerationReadiness({
      ...tab,
      youtubeDossier: draftDossier || undefined,
    });
  }, [tab, draftDossier]);

  const handleDiscover = async () => {
    setSearching(true);
    setErrorMsg(null);
    try {
      const res = await discoverYouTubeResearch({
        storyId,
        storyTitle,
        facts,
        editorialBeats: tab.editorialBeats,
        publishedAt,
        windowDaysBefore: 7,
        windowDaysAfter: 3,
        language: "fr",
        maxResults,
        captionsOnly,
      });
      setLastQuery(res.query || "");
      if (res.quota) {
        setStatus((prev) =>
          prev
            ? { ...prev, configured: res.configured, quota: res.quota! }
            : {
                success: true,
                configured: res.configured,
                quota: res.quota!,
                whisperAvailable: false,
                whisperMaxUploadBytes: 25 * 1024 * 1024,
                researchOnly: true,
              }
        );
      }
      if (!res.success) {
        setErrorMsg(res.error || "La recherche YouTube n'a pas pu aboutir.");
        setResults([]);
        return;
      }
      setResults(res.items || []);
      if ((res.items || []).length === 0) {
        message.info("Aucune vidéo YouTube trouvée dans cette fenêtre éditoriale.");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleParseSrt = async () => {
    if (!srtInput.trim()) {
      message.warning("Collez un fichier SRT ou importez un fichier .srt.");
      return;
    }
    setSrtParsing(true);
    setErrorMsg(null);
    try {
      const parsed = await parseYouTubeSrtTranscript({
        storyId,
        srtContent: srtInput,
        facts,
      });
      setParsedSrt(parsed);
      message.success(`${parsed.cueCount} sous-titre(s) SRT analysé(s).`);
    } catch (err) {
      setParsedSrt(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSrtParsing(false);
    }
  };

  const handleSrtFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    setSrtInput(text);
  };

  const handleWhisperUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setWhisperLoading(true);
    setErrorMsg(null);
    try {
      const res = await transcribeMediaWithLocalWhisper({
        file,
        language: "fr",
        storyId,
      });
      setWhisperResult(res);
      message.success("Transcription locale Whisper terminée.");
    } catch (err) {
      setWhisperResult(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setWhisperLoading(false);
    }
  };

  const handleBuildDossier = () => {
    const sourceText =
      whisperResult?.transcriptText?.trim() || parsedSrt?.fullText?.trim() || "";
    if (!sourceText) {
      message.warning(
        "Analysez d'abord un fichier SRT ou une transcription locale Whisper."
      );
      return;
    }
    const nextDossier = buildDossierFromTranscript({
      videoId: selectedVideo?.videoId || draftDossier?.videoId || "manual-srt",
      title: selectedVideo?.title || draftDossier?.title || storyTitle,
      channelTitle:
        selectedVideo?.channelTitle ||
        draftDossier?.channelTitle ||
        "Source audiovisuelle importée",
      watchUrl:
        selectedVideo?.watchUrl ||
        draftDossier?.watchUrl ||
        "https://www.youtube.com",
      fullText: sourceText,
      sourceKind: whisperResult ? "whisper" : "srt",
      existingDossier: draftDossier,
    });
    setDraftDossier(nextDossier);
    message.success(
      `Dossier structuré créé (${nextDossier.claims.length} affirmation(s) extraites). Relisez et qualifiez chaque affirmation.`
    );
  };

  const handleUpdateClaimResolution = (
    claimId: string,
    patch: {
      status?: ClaimResolutionStatus;
      reason?: string;
      sourceRef?: string;
      materialToCentralClaim?: boolean;
      contradictsVerifiedSource?: boolean;
    }
  ) => {
    if (!draftDossier) return;
    const existingClaim = draftDossier.claims.find((c) => c.id === claimId);
    if (!existingClaim) return;

    const nextStatus = patch.status ?? existingClaim.resolution.status;
    const nextMaterial =
      typeof patch.materialToCentralClaim === "boolean"
        ? patch.materialToCentralClaim
        : existingClaim.resolution.materialToCentralClaim;
    const nextContradicts =
      typeof patch.contradictsVerifiedSource === "boolean"
        ? patch.contradictsVerifiedSource
        : existingClaim.resolution.contradictsVerifiedSource;
    const nextReason =
      patch.reason !== undefined
        ? patch.reason
        : existingClaim.resolution.reason || "Qualifié par la rédaction";
    const nextSourceRef =
      patch.sourceRef !== undefined
        ? patch.sourceRef
        : existingClaim.resolution.sourceRef;

    const updated = resolveDossierClaim(draftDossier, claimId, {
      status: nextStatus,
      reason: nextReason || "Qualifié par la rédaction",
      sourceRef: nextSourceRef,
      materialToCentralClaim: nextMaterial,
      contradictsVerifiedSource: nextContradicts,
    });
    setDraftDossier(updated);
  };

  const handleSaveDossier = () => {
    if (!onSaveDossier) return;
    onSaveDossier(draftDossier || undefined);
    message.success("Dossier de recherche YouTube enregistré sur le sujet.");
  };

  const handleGenerateFromModal = () => {
    if (!onSaveDossier || !onGenerateCombinedScript) return;
    onSaveDossier(draftDossier || undefined);
    onGenerateCombinedScript();
    onClose();
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={[
        onSaveDossier ? (
          <Button
            key="save-dossier"
            icon={<SaveOutlined />}
            onClick={handleSaveDossier}
          >
            Enregistrer le dossier
          </Button>
        ) : null,
        onGenerateCombinedScript ? (
          <Button
            key="gen-combined"
            type="primary"
            icon={<ThunderboltOutlined />}
            disabled={!draftReadiness.canGenerate}
            onClick={handleGenerateFromModal}
          >
            Générer le script (RSS + YouTube)
          </Button>
        ) : null,
        <Button key="close" onClick={onClose}>
          Fermer
        </Button>,
      ].filter(Boolean)}
      width={860}
      title={
        <Space>
          <YoutubeOutlined className="text-red-600 text-lg" />
          <span>Veille & Dossier de recherche YouTube (P1-F / P1-G)</span>
        </Space>
      }
    >
      <div className="space-y-4">
        <Alert
          type="info"
          showIcon
          title="Outil de veille documentaire isolé — preuve externe RSS requise"
          description="Utilise l'API officielle YouTube Data API v3 côté serveur (ou un fichier SRT / audio local). Les transcriptions ne servent jamais de preuve autonome : elles doivent être relues, résolues et croisées avec la source RSS/presse avant génération."
          className="text-xs"
        />

        <Flex justify="space-between" align="center" wrap="wrap" gap="small">
          <Space size={6} wrap>
            <Tag color={status?.configured ? "success" : "warning"}>
              {statusLoading
                ? "Vérification API..."
                : status?.configured
                  ? "API YouTube v3 configurée"
                  : "YOUTUBE_API_KEY absente"}
            </Tag>
            {status?.quota && (
              <Tag color={status.quota.exhausted ? "error" : "blue"}>
                Quota PT : {status.quota.remaining} / {status.quota.limit} restants
                {status.quota.resetsAt
                  ? ` (reset ${new Date(status.quota.resetsAt).toLocaleString("fr-FR")})`
                  : ""}
              </Tag>
            )}
            <Tag color={status?.whisperAvailable ? "purple" : "default"}>
              Whisper local : {status?.whisperAvailable ? "Disponible" : "Non détecté"}
            </Tag>
          </Space>
        </Flex>

        {errorMsg && <Alert type="error" showIcon title={errorMsg} className="text-xs" />}

        <div className="p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/60 dark:bg-gray-900/40 space-y-2.5">
          <Flex justify="space-between" align="center" wrap="wrap" gap="small">
            <div>
              <Text strong className="text-xs block">
                Sujet recherché : {storyTitle}
              </Text>
              <Text type="secondary" className="text-[11px]">
                {facts.length} fait(s) extrait(s) inclus pour le ciblage · Fenêtre J-7 / J+3
              </Text>
            </div>
            <Space size="small" wrap>
              <Checkbox
                checked={captionsOnly}
                onChange={(e) => setCaptionsOnly(e.target.checked)}
              >
                <span className="text-xs">Sous-titres uniquement</span>
              </Checkbox>
              <Space size={4}>
                <Text className="text-xs">Max :</Text>
                <InputNumber
                  size="small"
                  min={1}
                  max={10}
                  value={maxResults}
                  onChange={(val) => setMaxResults(typeof val === "number" ? val : 6)}
                  className="w-16"
                />
              </Space>
              <Button
                type="primary"
                size="small"
                icon={<SearchOutlined />}
                loading={searching}
                disabled={!status?.configured}
                onClick={() => void handleDiscover()}
              >
                Rechercher
              </Button>
            </Space>
          </Flex>
          {lastQuery && (
            <Text type="secondary" className="text-[11px] block">
              Requête transmise : <span className="font-mono">{lastQuery}</span>
            </Text>
          )}
        </div>

        <div className="max-h-[210px] overflow-y-auto space-y-2">
          {results.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <span className="text-xs text-gray-500">
                  Lancez une recherche pour afficher des vidéos de référence liées à ce sujet.
                </span>
              }
            />
          ) : (
            results.map((item) => {
              const isSelected = selectedVideo?.videoId === item.videoId;
              return (
                <div
                  key={item.videoId}
                  className={`p-2.5 rounded-lg border flex gap-3 items-start ${
                    isSelected
                      ? "border-blue-500 bg-blue-50/40 dark:bg-blue-950/30"
                      : "border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800"
                  }`}
                >
                  {isSafeHttpsUrl(item.thumbnailUrl) && (
                    <img
                      src={item.thumbnailUrl}
                      alt={item.title}
                      className="w-24 h-14 object-cover rounded shrink-0 bg-gray-100"
                    />
                  )}
                  <div className="flex-1 min-w-0 space-y-1">
                    <Flex justify="space-between" align="start" gap="small">
                      <Text strong className="text-xs line-clamp-2">
                        {item.title}
                      </Text>
                      <Tag color="blue" className="!mr-0 text-[10px] shrink-0">
                        Score {item.relevanceScore}%
                      </Tag>
                    </Flex>
                    <Flex gap={6} wrap="wrap" align="center">
                      <Tag className="!mr-0 text-[10px]">{item.channelTitle}</Tag>
                      <Tag className="!mr-0 text-[10px]">{item.durationFormatted}</Tag>
                      <Tag
                        color={item.hasCaptions ? "green" : "default"}
                        className="!mr-0 text-[10px]"
                      >
                        {item.hasCaptions ? "Sous-titres" : "Sans sous-titres"}
                      </Tag>
                      <Tag color="gold" className="!mr-0 text-[10px]">
                        Référence uniquement
                      </Tag>
                    </Flex>
                    <Flex justify="space-between" align="center" wrap="wrap" gap="small">
                      {isSafeHttpsUrl(item.watchUrl) && (
                        <a
                          href={item.watchUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-blue-600 hover:underline inline-flex items-center gap-1"
                        >
                          <LinkOutlined /> Ouvrir sur YouTube
                        </a>
                      )}
                      <Button
                        size="small"
                        type={isSelected ? "primary" : "default"}
                        onClick={() => setSelectedVideo(item)}
                      >
                        {isSelected ? "Référence sélectionnée" : "Associer au dossier"}
                      </Button>
                    </Flex>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <Divider className="my-2">Analyse manuelle de transcription (SRT ou Whisper local)</Divider>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="p-3 rounded-lg border border-gray-200 dark:border-gray-700 space-y-2">
            <Flex justify="space-between" align="center">
              <Space size={6}>
                <FileTextOutlined className="text-blue-600" />
                <Text strong className="text-xs">
                  Analyseur SRT strict
                </Text>
              </Space>
              <label className="text-xs text-blue-600 cursor-pointer hover:underline">
                <UploadOutlined /> Importer .srt
                <input
                  type="file"
                  accept=".srt,text/plain"
                  className="hidden"
                  onChange={(e) => void handleSrtFileChange(e)}
                />
              </label>
            </Flex>
            <Input.TextArea
              rows={3}
              size="small"
              value={srtInput}
              onChange={(e) => setSrtInput(e.target.value)}
              placeholder={"1\n00:00:01,000 --> 00:00:04,200\nExtrait vérifié..."}
            />
            <Button
              size="small"
              type="default"
              loading={srtParsing}
              onClick={() => void handleParseSrt()}
            >
              Analyser le SRT
            </Button>
            {parsedSrt && (
              <div className="p-2 rounded bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-[11px] max-h-24 overflow-y-auto">
                <Text strong className="block mb-1">
                  {parsedSrt.cueCount} séquence(s) · {parsedSrt.totalDurationSeconds}s
                </Text>
                <Paragraph className="mb-0 whitespace-pre-wrap text-[11px]">
                  {parsedSrt.fullText}
                </Paragraph>
              </div>
            )}
          </div>

          <div className="p-3 rounded-lg border border-gray-200 dark:border-gray-700 space-y-2">
            <Space size={6}>
              <SoundOutlined className="text-purple-600" />
              <Text strong className="text-xs">
                Transcription locale Whisper (multipart)
              </Text>
            </Space>
            <Text type="secondary" className="text-[11px] block">
              Téléversez un extrait audio ou vidéo local via formulaire multipart sécurisé.
            </Text>
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-gray-300 dark:border-gray-600 text-xs cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800">
              <UploadOutlined />
              <span>{whisperLoading ? "Transcription..." : "Téléverser un média"}</span>
              <input
                type="file"
                accept="audio/*,video/*"
                className="hidden"
                disabled={whisperLoading}
                onChange={(e) => void handleWhisperUpload(e)}
              />
            </label>
            {whisperResult && (
              <div className="p-2 rounded bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-[11px] max-h-24 overflow-y-auto">
                <Text strong className="block mb-1">
                  {whisperResult.fileName} ({whisperResult.cues.length} séquences)
                </Text>
                <Paragraph className="mb-0 whitespace-pre-wrap text-[11px]">
                  {whisperResult.transcriptText}
                </Paragraph>
              </div>
            )}
          </div>
        </div>

        <Flex justify="space-between" align="center" wrap="wrap" gap="small">
          <Button
            size="small"
            type="dashed"
            disabled={!parsedSrt?.fullText && !whisperResult?.transcriptText}
            onClick={handleBuildDossier}
          >
            Structurer la transcription en dossier éditorial (P1-G)
          </Button>
          {draftDossier && (
            <Button
              size="small"
              danger
              type="text"
              onClick={() => {
                setDraftDossier(null);
                onSaveDossier?.(undefined);
              }}
            >
              Retirer le dossier YouTube
            </Button>
          )}
        </Flex>

        {draftDossier && (
          <div className="p-3 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/40 dark:bg-blue-950/20 space-y-3">
            <Flex justify="space-between" align="center" wrap="wrap" gap="small">
              <div>
                <Text strong className="text-xs block">
                  Dossier structuré : {draftDossier.title || draftDossier.videoId} (
                  {draftDossier.channelTitle})
                </Text>
                <Text type="secondary" className="text-[11px]">
                  {draftDossier.claims.length} affirmation(s) ·{" "}
                  {draftDossier.directQuotes.length} citation(s) directe(s)
                </Text>
              </div>
              <Checkbox
                checked={draftDossier.reviewed}
                onChange={(e) =>
                  setDraftDossier((prev) =>
                    prev
                      ? {
                          ...prev,
                          reviewed: e.target.checked,
                          reviewedAt: e.target.checked
                            ? new Date().toISOString()
                            : undefined,
                        }
                      : null
                  )
                }
              >
                <Text strong className="text-xs">
                  Dossier relu et validé par la rédaction
                </Text>
              </Checkbox>
            </Flex>

            {!draftReadiness.canGenerate ? (
              <Alert
                type="warning"
                showIcon
                className="text-xs"
                title="Conditions requises avant génération combinée (RSS + YouTube)"
                description={
                  <ul className="list-disc list-inside mb-0">
                    {draftReadiness.blockingReasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                }
              />
            ) : (
              <Alert
                type="success"
                showIcon
                icon={<CheckCircleOutlined />}
                className="text-xs"
                title="Dossier prêt pour la génération du script combiné (RSS + YouTube)."
              />
            )}

            <div className="max-h-[210px] overflow-y-auto space-y-2">
              {draftDossier.claims.map((claim) => (
                <div
                  key={claim.id}
                  className="p-2.5 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 space-y-2 text-xs"
                >
                  <Flex justify="space-between" align="start" gap="small">
                    <Text className="text-xs flex-1">{claim.claimText}</Text>
                    <Select
                      size="small"
                      className="w-44 shrink-0"
                      value={claim.resolution.status}
                      onChange={(statusVal: ClaimResolutionStatus) =>
                        handleUpdateClaimResolution(claim.id, { status: statusVal })
                      }
                      options={[
                        { value: "unresolved", label: "Non résolu" },
                        { value: "verified", label: "Vérifié (source externe)" },
                        { value: "opinion_attributed", label: "Opinion attribuée" },
                        { value: "rejected", label: "Rejeté (exclu)" },
                      ]}
                    />
                  </Flex>
                  <Flex wrap="wrap" gap="small" align="center">
                    <Checkbox
                      checked={claim.resolution.materialToCentralClaim}
                      onChange={(e) =>
                        handleUpdateClaimResolution(claim.id, {
                          materialToCentralClaim: e.target.checked,
                        })
                      }
                    >
                      <span className="text-[11px]">Matériel pour le sujet central</span>
                    </Checkbox>
                    <Checkbox
                      checked={claim.resolution.contradictsVerifiedSource}
                      onChange={(e) =>
                        handleUpdateClaimResolution(claim.id, {
                          contradictsVerifiedSource: e.target.checked,
                        })
                      }
                    >
                      <span className="text-[11px]">Contredit une source vérifiée</span>
                    </Checkbox>
                  </Flex>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Input
                      size="small"
                      placeholder="Justification éditoriale..."
                      value={claim.resolution.reason || ""}
                      onChange={(e) =>
                        handleUpdateClaimResolution(claim.id, {
                          reason: e.target.value,
                        })
                      }
                    />
                    <Input
                      size="small"
                      placeholder="Référence / source externe (optionnel)"
                      value={claim.resolution.sourceRef || ""}
                      onChange={(e) =>
                        handleUpdateClaimResolution(claim.id, {
                          sourceRef: e.target.value,
                        })
                      }
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};

export default YouTubeResearchModal;
