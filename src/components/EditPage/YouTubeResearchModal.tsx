import React, { FC, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Empty,
  Flex,
  Input,
  InputNumber,
  Modal,
  Space,
  Tag,
  Typography,
  message,
} from "antd";
import {
  FileTextOutlined,
  LinkOutlined,
  SearchOutlined,
  SoundOutlined,
  UploadOutlined,
  YoutubeOutlined,
} from "@ant-design/icons";
import type { Tab } from "@/types";
import { getTabStoryId } from "@/lib/scriptFingerprint";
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
}) => {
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

  useEffect(() => {
    if (!open) return;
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
  }, [open]);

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

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={[
        <Button key="close" onClick={onClose}>
          Fermer
        </Button>,
      ]}
      width={780}
      title={
        <Space>
          <YoutubeOutlined className="text-red-600 text-lg" />
          <span>Recherche documentaire YouTube (P1-F · Optionnel)</span>
        </Space>
      }
    >
      <div className="space-y-4">
        <Alert
          type="info"
          showIcon
          title="Outil de veille documentaire isolé — aucun téléchargement ni intégration vidéo"
          description="Utilise exclusivement l'API officielle YouTube Data API v3 côté serveur (ou un fichier SRT / audio local fourni par vos soins). Les résultats ne modifient ni les droits médias ni le script."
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

        <div className="max-h-[240px] overflow-y-auto space-y-2">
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
            results.map((item) => (
              <div
                key={item.videoId}
                className="p-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 flex gap-3 items-start"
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
                    <Tag color={item.hasCaptions ? "green" : "default"} className="!mr-0 text-[10px]">
                      {item.hasCaptions ? "Sous-titres" : "Sans sous-titres"}
                    </Tag>
                    <Tag color="gold" className="!mr-0 text-[10px]">
                      Référence uniquement
                    </Tag>
                  </Flex>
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
                </div>
              </div>
            ))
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
              rows={4}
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
              <div className="p-2 rounded bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-[11px] max-h-28 overflow-y-auto">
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
              Téléversez un extrait audio ou vidéo local via formulaire multipart sécurisé. Aucun chemin disque client n&apos;est accepté.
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
              <div className="p-2 rounded bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 text-[11px] max-h-28 overflow-y-auto">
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
      </div>
    </Modal>
  );
};

export default YouTubeResearchModal;
