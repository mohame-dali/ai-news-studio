import React, { FC, useEffect, useMemo, useRef, useState } from "react";
import {
  MediaAsset,
  MediaAssetType,
  SegmentType,
  Tab,
  VideoType,
} from "@/types";
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Space,
  Spin,
  Tag,
} from "antd";
import {
  SearchOutlined,
  VideoCameraOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import ReplaceMedia from "./ReplaceMedia";
import { fr } from "@/lib/i18n";
import { fetchSegmentVideoBrollCandidates } from "@/services/mediaService";
import { buildSegmentBrollSearchQuery } from "@/lib/sceneVideoHydration";
import {
  buildMediaProxyUrl,
  clampVideoTrimBounds,
  resolveInitialVideoModalState,
} from "@/lib/videoModalUtils";

interface Props {
  video?: VideoType;
  onClose: () => void;
  onSave: (asset: MediaAssetType, updatedSubBeatAssets?: MediaAsset[]) => void;
  alternativeMedia?: MediaAssetType[];
  segment?: SegmentType;
  tab?: Tab;
  initialSearchQuery?: string;
}

export const EditVideo: FC<Props> = ({
  video,
  onClose,
  onSave,
  alternativeMedia = [],
  segment,
  tab,
  initialSearchQuery,
}) => {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const initialModalState = useMemo(
    () => resolveInitialVideoModalState({ video, segment }),
    [video, segment]
  );

  const [videoUrl, setVideoUrl] = useState<string>(initialModalState.url);
  const [playbackUrl, setPlaybackUrl] = useState<string>(initialModalState.url);
  const [triedProxyFallback, setTriedProxyFallback] = useState(false);
  const [videoDuration, setVideoDuration] = useState<number | null>(
    initialModalState.durationSec
  );
  const [metadataLoading, setMetadataLoading] = useState<boolean>(
    Boolean(initialModalState.url)
  );
  const [videoLoadError, setVideoLoadError] = useState<string | null>(null);

  const [brollSearchQuery, setBrollSearchQuery] = useState<string>(() => {
    if (initialSearchQuery?.trim()) return initialSearchQuery.trim();
    if (segment) return buildSegmentBrollSearchQuery(segment, tab);
    return tab?.manuscript?.meta?.title || "";
  });
  const [brollSearching, setBrollSearching] = useState(false);
  const [brollResults, setBrollResults] = useState<MediaAsset[]>([]);
  const [brollSearchedOnce, setBrollSearchedOnce] = useState(false);

  const [assetMeta, setAssetMeta] = useState<{
    id?: string;
    title?: string;
    posterUrl?: string;
    author?: string;
    source?: string;
    license?: string;
    licenseUrl?: string;
    licenseValidated?: boolean;
    provider?: VideoType["provider"];
    mediaId?: string;
    sourceUrl?: string;
    localPath?: string;
    editorialUseAllowed?: boolean;
    rightsAudit?: VideoType["rightsAudit"];
    blurRegions?: VideoType["blurRegions"];
    publishedAt?: string;
    capturedAt?: string;
    retrievedAt?: string;
    tags?: string[];
    locationHint?: string;
    mediaCategory?: VideoType["mediaCategory"];
    mediaEvaluation?: VideoType["mediaEvaluation"];
    virin?: string;
    nonEndorsementDisclaimer?: string;
    stateOfficialSource?: boolean;
    originalUrl?: string;
    originalSource?: string;
    originalLicense?: string;
  }>(() => ({
    id: initialModalState.videoAssetId,
    title: initialModalState.videoAssetTitle,
    posterUrl: initialModalState.posterUrl,
    author: initialModalState.author || undefined,
    source: initialModalState.source || undefined,
    license: initialModalState.license || undefined,
    licenseUrl: initialModalState.licenseUrl || undefined,
    licenseValidated: initialModalState.licenseValidated,
    provider: initialModalState.provider,
    mediaId: initialModalState.mediaId,
    sourceUrl: initialModalState.sourceUrl,
    localPath: initialModalState.localPath,
    editorialUseAllowed: initialModalState.editorialUseAllowed,
    rightsAudit: initialModalState.rightsAudit,
    blurRegions: initialModalState.blurRegions,
    publishedAt: video?.publishedAt,
    capturedAt: video?.capturedAt,
    retrievedAt: video?.retrievedAt,
    tags: video?.tags,
    locationHint: video?.locationHint,
    mediaCategory: video?.mediaCategory,
    mediaEvaluation: video?.mediaEvaluation,
    virin: initialModalState.virin,
    nonEndorsementDisclaimer: initialModalState.nonEndorsementDisclaimer,
    stateOfficialSource: initialModalState.stateOfficialSource,
    originalUrl: initialModalState.url,
    originalSource: initialModalState.source || undefined,
    originalLicense: initialModalState.license || undefined,
  }));

  useEffect(() => {
    const clean = videoUrl.trim();
    setPlaybackUrl(clean);
    setTriedProxyFallback(false);
    setVideoLoadError(null);
    if (!clean) {
      setVideoDuration(null);
      setMetadataLoading(false);
    } else {
      setMetadataLoading(true);
    }
  }, [videoUrl]);

  const initialValues = useMemo(
    () => ({
      url: initialModalState.url,
      startFrom: initialModalState.startFrom,
      endAt: initialModalState.endAt ?? 8,
      byline: initialModalState.byline,
      author: initialModalState.author,
      source: initialModalState.source,
      license: initialModalState.license,
      licenseUrl: initialModalState.licenseUrl,
      description: initialModalState.description,
    }),
    [initialModalState]
  );

  const handleLoadedVideoMetadata = (el: HTMLVideoElement) => {
    setMetadataLoading(false);
    setVideoLoadError(null);
    const dur = el.duration;
    if (Number.isFinite(dur) && dur > 0) {
      const cleanDur = Number(dur.toFixed(2));
      setVideoDuration(cleanDur);
      const currentStart = form.getFieldValue("startFrom");
      const currentEnd = form.getFieldValue("endAt");
      const clamped = clampVideoTrimBounds({
        startSec: typeof currentStart === "number" ? currentStart : 0,
        endSec: typeof currentEnd === "number" ? currentEnd : undefined,
        durationSec: cleanDur,
      });
      if (clamped) {
        form.setFieldsValue({
          startFrom: clamped.startSec,
          endAt: clamped.endSec,
        });
      }
    } else {
      setVideoDuration(null);
    }
  };

  const handleVideoElementError = () => {
    const clean = videoUrl.trim();
    if (!clean) {
      setMetadataLoading(false);
      return;
    }

    if (!triedProxyFallback) {
      const proxied = buildMediaProxyUrl(clean);
      if (proxied && playbackUrl !== proxied) {
        setTriedProxyFallback(true);
        setPlaybackUrl(proxied);
        setMetadataLoading(true);
        setVideoLoadError(null);
        return;
      }
    }

    setMetadataLoading(false);
    setVideoDuration(null);
    setVideoLoadError(
      "Impossible de charger la prévisualisation vidéo depuis cette source (CORS ou flux inaccessible). Sélectionnez un extrait B-Roll ci-dessous ou vérifiez l'URL."
    );
  };

  const handleQuickBrollSearch = async () => {
    const q =
      brollSearchQuery.trim() ||
      (segment ? buildSegmentBrollSearchQuery(segment, tab) : "actualite monde");
    setBrollSearching(true);
    setBrollSearchedOnce(true);
    try {
      const candidates = await fetchSegmentVideoBrollCandidates({
        query: q,
        headline: tab?.manuscript?.meta?.title,
        segmentText: segment?.text,
        entityNames: segment?.visualRequirement?.requiredEntities,
        visualRequirement: segment?.visualRequirement,
        limit: 6,
        includeImageFallback: false,
      });
      const onlyVideos = candidates.filter((c) => c.mediaType === "video");
      setBrollResults(onlyVideos);
      if (onlyVideos.length === 0) {
        message.info("Aucune vidéo B-Roll trouvée sur Wikimedia / NASA / Pexels pour cette requête.");
      }
    } catch {
      message.error("Erreur lors de la recherche B-Roll.");
    } finally {
      setBrollSearching(false);
    }
  };

  const applyBrollCandidateToForm = (asset: MediaAsset) => {
    const dur =
      typeof asset.durationSec === "number" &&
      Number.isFinite(asset.durationSec) &&
      asset.durationSec > 0
        ? Number(asset.durationSec.toFixed(2))
        : null;
    const providerLabel =
      asset.provider === "nasa"
        ? "NASA"
        : asset.provider === "wikimedia"
          ? "Wikimedia Commons"
          : asset.provider === "pexels"
            ? "Pexels"
            : asset.provider === "pixabay"
              ? "Pixabay"
              : asset.provider === "dvids"
                ? "DVIDS (U.S. DoD)"
                : "Archive ouverte";

    const initialStartSec =
      typeof asset.clipStartSec === "number" &&
      Number.isFinite(asset.clipStartSec) &&
      asset.clipStartSec >= 0
        ? asset.clipStartSec
        : 0;

    const clamped = dur
      ? clampVideoTrimBounds({
          startSec: initialStartSec,
          endSec: Math.min(dur, initialStartSec + 8),
          durationSec: dur,
        })
      : null;

    setVideoUrl(asset.url);
    setVideoDuration(dur);
    setVideoLoadError(null);
    setAssetMeta({
      id: asset.mediaId || `video-${Date.now()}`,
      title: asset.attribution || "Extrait vidéo B-Roll",
      posterUrl: asset.posterUrl,
      author: asset.attribution,
      source: providerLabel,
      license: asset.license,
      licenseUrl: undefined,
      licenseValidated: false,
      provider: asset.provider,
      mediaId: asset.mediaId,
      sourceUrl: asset.sourceUrl,
      localPath: asset.localPath,
      editorialUseAllowed: asset.editorialUseAllowed,
      virin: asset.virin,
      nonEndorsementDisclaimer: asset.nonEndorsementDisclaimer,
      stateOfficialSource: asset.stateOfficialSource,
      rightsAudit: undefined,
      originalUrl: asset.url,
      originalSource: providerLabel,
      originalLicense: asset.license,
    });

    form.setFieldsValue({
      url: asset.url,
      byline: asset.attribution || "",
      author: asset.attribution || "",
      source: providerLabel,
      license: asset.license || "",
      licenseUrl: "",
      description: asset.attribution || "",
      startFrom: clamped ? clamped.startSec : initialStartSec,
      endAt: clamped ? clamped.endSec : initialStartSec + 8,
    });
  };

  const handleFinish = (values: {
    url: string;
    startFrom: number;
    endAt: number;
    byline?: string;
    author?: string;
    source?: string;
    license?: string;
    licenseUrl?: string;
    description?: string;
  }) => {
    const finalUrl = (values.url || videoUrl).trim();
    if (!finalUrl) {
      message.warning("Veuillez saisir une URL vidéo valide ou sélectionner un extrait B-Roll.");
      return;
    }

    const finalSource = values.source?.trim() || undefined;
    const finalLicense = values.license?.trim() || undefined;
    const finalAuthor = values.author?.trim() || undefined;
    const finalLicenseUrl = values.licenseUrl?.trim() || undefined;

    const rawStart = Number(values.startFrom) || 0;
    const rawEnd = Number(values.endAt) || Math.max(0.5, rawStart + 4);
    const clamped =
      videoDuration !== null
        ? clampVideoTrimBounds({
            startSec: rawStart,
            endSec: rawEnd,
            durationSec: videoDuration,
          })
        : null;

    const finalStart = clamped ? clamped.startSec : Math.max(0, rawStart);
    const finalEnd = clamped
      ? clamped.endSec
      : Math.max(finalStart + 0.5, rawEnd);

    const identityOrRightsChanged =
      finalUrl !== (assetMeta.originalUrl || "").trim() ||
      (finalSource || "") !== (assetMeta.originalSource || "").trim() ||
      (finalLicense || "") !== (assetMeta.originalLicense || "").trim();

    const updatedVideo: VideoType = {
      type: "video",
      url: finalUrl,
      ...(assetMeta.posterUrl ? { posterUrl: assetMeta.posterUrl } : {}),
      ...(clamped
        ? { durationSec: clamped.durationSec }
        : videoDuration !== null
          ? { durationSec: videoDuration }
          : {}),
      startFrom: finalStart,
      endAt: finalEnd,
      byline: values.byline?.trim() || undefined,
      author: finalAuthor,
      source: finalSource,
      license: finalLicense,
      licenseUrl: finalLicenseUrl,
      licenseValidated: identityOrRightsChanged
        ? false
        : Boolean(assetMeta.licenseValidated),
      ...(assetMeta.provider && !identityOrRightsChanged
        ? { provider: assetMeta.provider }
        : {}),
      ...(assetMeta.mediaId && !identityOrRightsChanged
        ? { mediaId: assetMeta.mediaId }
        : {}),
      ...(assetMeta.sourceUrl && !identityOrRightsChanged
        ? { sourceUrl: assetMeta.sourceUrl }
        : {}),
      ...(assetMeta.localPath && !identityOrRightsChanged
        ? { localPath: assetMeta.localPath }
        : {}),
      ...(typeof assetMeta.editorialUseAllowed === "boolean" &&
      !identityOrRightsChanged
        ? { editorialUseAllowed: assetMeta.editorialUseAllowed }
        : {}),
      ...(assetMeta.publishedAt && !identityOrRightsChanged
        ? { publishedAt: assetMeta.publishedAt }
        : {}),
      ...(assetMeta.capturedAt && !identityOrRightsChanged
        ? { capturedAt: assetMeta.capturedAt }
        : {}),
      ...(assetMeta.retrievedAt && !identityOrRightsChanged
        ? { retrievedAt: assetMeta.retrievedAt }
        : {}),
      ...(assetMeta.tags && !identityOrRightsChanged
        ? { tags: assetMeta.tags }
        : {}),
      ...(assetMeta.locationHint && !identityOrRightsChanged
        ? { locationHint: assetMeta.locationHint }
        : {}),
      ...(assetMeta.mediaCategory && !identityOrRightsChanged
        ? { mediaCategory: assetMeta.mediaCategory }
        : {}),
      ...(assetMeta.mediaEvaluation && !identityOrRightsChanged
        ? { mediaEvaluation: assetMeta.mediaEvaluation }
        : {}),
      ...(assetMeta.virin && !identityOrRightsChanged
        ? { virin: assetMeta.virin }
        : {}),
      ...(assetMeta.nonEndorsementDisclaimer && !identityOrRightsChanged
        ? { nonEndorsementDisclaimer: assetMeta.nonEndorsementDisclaimer }
        : {}),
      ...(assetMeta.stateOfficialSource && !identityOrRightsChanged
        ? { stateOfficialSource: true }
        : {}),
      rightsAudit: identityOrRightsChanged ? undefined : assetMeta.rightsAudit,
      blurRegions: assetMeta.blurRegions,
      description: values.description?.trim() || undefined,
      videoAsset: {
        id:
          finalUrl !== (assetMeta.originalUrl || "").trim()
            ? `video-${Date.now()}`
            : assetMeta.id || `video-${Date.now()}`,
        title: values.description?.trim() || assetMeta.title || "Extrait Vidéo",
        duration: clamped ? clamped.durationSec : videoDuration ?? Math.max(1, finalEnd),
        streamUrls: {
          mp4: finalUrl,
        },
      },
    };

    const existingSubBeats = segment?.subBeatAssets || [];
    const mergedSubBeats: MediaAsset[] = brollResults.length > 0
      ? [
          ...existingSubBeats,
          ...brollResults.filter(
            (r) => !existingSubBeats.some((e) => e.url.toLowerCase() === r.url.toLowerCase())
          ),
        ]
      : existingSubBeats;

    onSave(updatedVideo, mergedSubBeats);
    onClose();
  };

  const durationLabel = metadataLoading
    ? "Chargement…"
    : videoDuration !== null
      ? `${videoDuration.toFixed(1)}s`
      : "Durée inconnue";

  const clampedMaxEnd =
    videoDuration !== null ? videoDuration : 3600;
  const clampedMaxStart =
    videoDuration !== null ? Math.max(0, Number((videoDuration - 0.5).toFixed(2))) : 3600;

  return (
    <Modal
      open
      title={fr.media.editVideoTitle}
      onCancel={onClose}
      width={720}
      styles={{
        container: {
          maxHeight: "90vh",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        },
        header: {
          flexShrink: 0,
        },
        body: {
          overflowY: "auto",
          flex: "1 1 auto",
          minHeight: 0,
          paddingRight: 6,
        },
        footer: {
          flexShrink: 0,
          marginTop: 0,
          paddingTop: 12,
          borderTop: "1px solid rgba(148, 163, 184, 0.22)",
        },
      }}
      footer={[
        <Button key="cancel" onClick={onClose}>
          {fr.editor.cancel}
        </Button>,
        <Button
          key="apply"
          type="primary"
          onClick={() => form.submit()}
        >
          Appliquer l&apos;extrait
        </Button>,
      ]}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={initialValues}
        onFinish={handleFinish}
      >
        {/* Player preview box */}
        <div className="bg-slate-950 rounded-lg overflow-hidden mb-3 border border-slate-800 min-h-[200px] flex flex-col items-center justify-center relative">
          {playbackUrl ? (
            <>
              <video
                key={playbackUrl}
                ref={videoRef}
                src={playbackUrl}
                poster={assetMeta.posterUrl}
                preload="metadata"
                controls
                muted
                playsInline
                className="w-full max-h-[280px] object-contain bg-black"
                onLoadedMetadata={(e) =>
                  handleLoadedVideoMetadata(e.currentTarget)
                }
                onError={handleVideoElementError}
              />
              {metadataLoading && !videoLoadError && (
                <div className="absolute top-2 right-2 bg-black/75 text-white text-[11px] px-2 py-0.5 rounded flex items-center gap-1.5">
                  <Spin size="small" />
                  <span>Chargement…</span>
                </div>
              )}
            </>
          ) : (
            <div className="p-6 text-center text-slate-300 text-xs space-y-1.5">
              <VideoCameraOutlined className="text-2xl text-slate-400" />
              <div className="font-medium">Aucune vidéo sélectionnée sur cette scène</div>
              <div className="text-slate-400">
                Collez une URL MP4/WebM ci-dessous ou lancez une recherche B-Roll.
              </div>
            </div>
          )}

          {videoLoadError && (
            <div className="w-full p-2 bg-slate-900 border-t border-red-900/50">
              <Alert
                type="error"
                showIcon
                icon={<WarningOutlined />}
                title="Lecture vidéo impossible"
                description={videoLoadError}
              />
            </div>
          )}
        </div>

        {/* Inline B-Roll Quick Search Picker */}
        <div className="mb-3 p-2.5 rounded-lg bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800/70 space-y-2">
          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
            <Input
              size="small"
              value={brollSearchQuery}
              onChange={(e) => setBrollSearchQuery(e.target.value)}
              onPressEnter={(e) => {
                e.preventDefault();
                void handleQuickBrollSearch();
              }}
              placeholder="Mots-clés vidéo (ex : Arctic ocean ice, NASA launch...)"
              className="flex-1 min-w-0"
            />
            <Button
              size="small"
              type="primary"
              loading={brollSearching}
              icon={<SearchOutlined />}
              onClick={() => void handleQuickBrollSearch()}
            >
              Rechercher B-Roll (Wikimedia / NASA / Pexels)
            </Button>
          </div>

          {brollResults.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[190px] overflow-y-auto pt-1">
              {brollResults.map((item, idx) => {
                const isSelected =
                  videoUrl.trim().toLowerCase() === item.url.trim().toLowerCase();
                return (
                  <button
                    key={`${item.url}-${idx}`}
                    type="button"
                    onClick={() => applyBrollCandidateToForm(item)}
                    className={`flex items-center gap-2 p-1.5 rounded border text-left transition-colors cursor-pointer ${
                      isSelected
                        ? "border-blue-600 bg-blue-100/80 dark:bg-blue-900/50"
                        : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-blue-400"
                    }`}
                  >
                    {item.posterUrl ? (
                      <img
                        src={item.posterUrl}
                        alt={item.attribution}
                        className="w-16 h-11 object-cover rounded shrink-0 bg-slate-800"
                      />
                    ) : (
                      <div className="w-16 h-11 rounded shrink-0 bg-slate-800 text-white flex items-center justify-center">
                        <VideoCameraOutlined />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-medium truncate text-slate-900 dark:text-slate-100">
                        {item.attribution || "Extrait vidéo"}
                      </div>
                      <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                        <Tag color="blue" className="!m-0 text-[10px]">
                          {item.provider.toUpperCase()}
                        </Tag>
                        <span className="text-[10px] text-slate-500 truncate">
                          {item.license}
                          {item.durationSec ? ` · ${Math.round(item.durationSec)}s` : ""}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {brollSearchedOnce && !brollSearching && brollResults.length === 0 && (
            <div className="text-[11px] text-slate-500">
              Aucun extrait vidéo retourné pour cette requête. Essayez un mot-clé anglais ou utilisez la médiathèque complète ci-dessous.
            </div>
          )}
        </div>

        <Form.Item
          name="url"
          label={fr.media.videoUrl}
          rules={[{ required: true, message: "Veuillez renseigner l'URL de la vidéo." }]}
        >
          <Input
            placeholder="https://...mp4 ou sélectionner un extrait B-Roll"
            onChange={(e) => setVideoUrl(e.target.value)}
          />
        </Form.Item>

        <Space className="w-full flex flex-wrap" size="large">
          <Form.Item name="startFrom" label={fr.media.startTime}>
            <InputNumber
              min={0}
              max={clampedMaxStart}
              step={0.5}
              onChange={(val) => {
                const rawVal = val === null ? 0 : Number(val);
                const clampedStart =
                  videoDuration !== null
                    ? Math.max(0, Math.min(rawVal, Math.max(0, videoDuration - 0.5)))
                    : Math.max(0, rawVal);

                if (videoDuration !== null) {
                  const curEnd = Number(form.getFieldValue("endAt")) || videoDuration;
                  const fixed = clampVideoTrimBounds({
                    startSec: clampedStart,
                    endSec: curEnd,
                    durationSec: videoDuration,
                  });
                  if (fixed) {
                    form.setFieldsValue({
                      startFrom: fixed.startSec,
                      endAt: fixed.endSec,
                    });
                  }
                }

                if (videoRef.current && Number.isFinite(clampedStart)) {
                  try {
                    videoRef.current.currentTime = clampedStart;
                  } catch {
                    // Wait for metadata if seeking early
                  }
                }
              }}
            />
          </Form.Item>

          <Form.Item name="endAt" label={fr.media.endTime}>
            <InputNumber
              min={0.5}
              max={clampedMaxEnd}
              step={0.5}
              onChange={(val) => {
                if (videoDuration !== null && val !== null) {
                  const curStart = Number(form.getFieldValue("startFrom")) || 0;
                  const fixed = clampVideoTrimBounds({
                    startSec: curStart,
                    endSec: Number(val),
                    durationSec: videoDuration,
                  });
                  if (fixed) {
                    form.setFieldsValue({
                      startFrom: fixed.startSec,
                      endAt: fixed.endSec,
                    });
                  }
                }
              }}
            />
          </Form.Item>

          <div className="pt-7 text-xs text-gray-500">
            {fr.media.totalDuration} {durationLabel}
          </div>
        </Space>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Form.Item name="byline" label={fr.media.byline}>
            <Input placeholder="Ex : Reuters Vidéo / Archives AFP" />
          </Form.Item>

          <Form.Item name="author" label="Auteur">
            <Input placeholder="Ex : Contributeur / Agence" />
          </Form.Item>

          <Form.Item name="source" label="Source">
            <Input placeholder="Ex : Wikimedia Commons, NASA, Pexels..." />
          </Form.Item>

          <Form.Item name="license" label="Licence d'exploitation">
            <Input placeholder="Ex : CC BY-SA 4.0, Public domain..." />
          </Form.Item>
        </div>

        <Form.Item name="licenseUrl" label="URL de la licence (optionnel)">
          <Input placeholder="https://creativecommons.org/licenses/by-sa/4.0/" />
        </Form.Item>

        <Form.Item name="description" label={fr.media.description}>
          <Input placeholder="Brève description de la séquence vidéo" />
        </Form.Item>

        <ReplaceMedia
          alternativeMedia={alternativeMedia}
          segment={segment}
          tab={tab}
          initialSearchQuery={initialSearchQuery}
          currentMedia={{
            type: "video",
            url: videoUrl,
            posterUrl: assetMeta.posterUrl,
            byline: form.getFieldValue("byline") ?? video?.byline,
            author: assetMeta.author,
            source: assetMeta.source,
            license: assetMeta.license,
            licenseUrl: assetMeta.licenseUrl,
            licenseValidated: assetMeta.licenseValidated,
            provider: assetMeta.provider,
            mediaId: assetMeta.mediaId,
            sourceUrl: assetMeta.sourceUrl,
            localPath: assetMeta.localPath,
            editorialUseAllowed: assetMeta.editorialUseAllowed,
            publishedAt: assetMeta.publishedAt,
            capturedAt: assetMeta.capturedAt,
            retrievedAt: assetMeta.retrievedAt,
            tags: assetMeta.tags,
            locationHint: assetMeta.locationHint,
            mediaCategory: assetMeta.mediaCategory,
            mediaEvaluation: assetMeta.mediaEvaluation,
            virin: assetMeta.virin,
            nonEndorsementDisclaimer: assetMeta.nonEndorsementDisclaimer,
            stateOfficialSource: assetMeta.stateOfficialSource,
            rightsAudit: assetMeta.rightsAudit,
            videoAsset: {
              id: assetMeta.id || "video-current",
              title: assetMeta.title || "Extrait Vidéo",
              duration: videoDuration ?? 0,
              streamUrls: { mp4: videoUrl },
            },
          }}
          onSelectMedia={(selected) => {
            if (selected.type === "video") {
              const dur =
                typeof selected.durationSec === "number" && selected.durationSec > 0
                  ? selected.durationSec
                  : selected.videoAsset?.duration && selected.videoAsset.duration > 0
                    ? selected.videoAsset.duration
                    : null;
              const clamped = dur
                ? clampVideoTrimBounds({
                    startSec: selected.startFrom ?? 0,
                    endSec: selected.endAt ?? Math.min(dur, 8),
                    durationSec: dur,
                  })
                : null;
              setVideoUrl(selected.url);
              setVideoDuration(dur);
              setAssetMeta({
                id: selected.videoAsset?.id || `video-${Date.now()}`,
                title: selected.videoAsset?.title || selected.description,
                posterUrl: selected.posterUrl,
                author: selected.author,
                source: selected.source,
                license: selected.license,
                licenseUrl: selected.licenseUrl,
                licenseValidated: Boolean(selected.licenseValidated),
                provider: selected.provider,
                mediaId: selected.mediaId,
                sourceUrl: selected.sourceUrl,
                localPath: selected.localPath,
                editorialUseAllowed: selected.editorialUseAllowed,
                publishedAt: selected.publishedAt,
                capturedAt: selected.capturedAt,
                retrievedAt: selected.retrievedAt,
                tags: selected.tags,
                locationHint: selected.locationHint,
                mediaCategory: selected.mediaCategory,
                mediaEvaluation: selected.mediaEvaluation,
                virin: selected.virin,
                nonEndorsementDisclaimer: selected.nonEndorsementDisclaimer,
                stateOfficialSource: selected.stateOfficialSource,
                rightsAudit: selected.rightsAudit,
                blurRegions: selected.blurRegions,
                originalUrl: selected.url,
                originalSource: selected.source,
                originalLicense: selected.license,
              });
              form.setFieldsValue({
                url: selected.url,
                byline: selected.byline || "",
                author: selected.author || "",
                source: selected.source || "",
                license: selected.license || "",
                licenseUrl: selected.licenseUrl || "",
                description: selected.description || "",
                startFrom: clamped ? clamped.startSec : selected.startFrom ?? 0,
                endAt: clamped ? clamped.endSec : selected.endAt ?? 8,
              });
            } else {
              onSave(selected);
              onClose();
            }
          }}
        />
      </Form>
    </Modal>
  );
};

export default EditVideo;
