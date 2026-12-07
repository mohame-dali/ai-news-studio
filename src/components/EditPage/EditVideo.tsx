import React, { FC, useMemo, useRef, useState } from "react";
import { MediaAssetType, SegmentType, Tab, VideoType } from "@/types";
import { Button, Form, Input, InputNumber, Modal, Space } from "antd";
import ReplaceMedia from "./ReplaceMedia";
import { fr } from "@/lib/i18n";

interface Props {
  video?: VideoType;
  onClose: () => void;
  onSave: (asset: MediaAssetType) => void;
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
  const [form] = Form.useForm();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoDuration, setVideoDuration] = useState(video?.videoAsset?.duration || 15);
  const [videoUrl, setVideoUrl] = useState(
    video?.url ||
      "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4"
  );

  const [assetMeta, setAssetMeta] = useState<{
    id?: string;
    title?: string;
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
    originalUrl?: string;
    originalSource?: string;
    originalLicense?: string;
  }>(() => ({
    id: video?.videoAsset?.id,
    title: video?.videoAsset?.title,
    author: video?.author,
    source: video?.source,
    license: video?.license,
    licenseUrl: video?.licenseUrl,
    licenseValidated: video?.licenseValidated,
    provider: video?.provider,
    mediaId: video?.mediaId,
    sourceUrl: video?.sourceUrl,
    localPath: video?.localPath,
    editorialUseAllowed: video?.editorialUseAllowed,
    rightsAudit: video?.rightsAudit,
    blurRegions: video?.blurRegions,
    publishedAt: video?.publishedAt,
    capturedAt: video?.capturedAt,
    retrievedAt: video?.retrievedAt,
    tags: video?.tags,
    locationHint: video?.locationHint,
    mediaCategory: video?.mediaCategory,
    mediaEvaluation: video?.mediaEvaluation,
    originalUrl: video?.url,
    originalSource: video?.source,
    originalLicense: video?.license,
  }));

  const initialValues = useMemo(
    () => ({
      url: videoUrl,
      startFrom: video?.startFrom ?? 0,
      endAt: video?.endAt ?? Math.min(10, videoDuration),
      byline: video?.byline || "",
      author: video?.author || "",
      source: video?.source || "",
      license: video?.license || "",
      licenseUrl: video?.licenseUrl || "",
      description: video?.description || "",
    }),
    [video, videoUrl, videoDuration]
  );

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
    const finalSource = values.source?.trim() || undefined;
    const finalLicense = values.license?.trim() || undefined;
    const finalAuthor = values.author?.trim() || undefined;
    const finalLicenseUrl = values.licenseUrl?.trim() || undefined;

    const identityOrRightsChanged =
      finalUrl !== (assetMeta.originalUrl || "").trim() ||
      (finalSource || "") !== (assetMeta.originalSource || "").trim() ||
      (finalLicense || "") !== (assetMeta.originalLicense || "").trim();

    const updatedVideo: VideoType = {
      type: "video",
      url: finalUrl,
      startFrom: Number(values.startFrom) || 0,
      endAt: Number(values.endAt) || 10,
      byline: values.byline,
      author: finalAuthor,
      source: finalSource,
      license: finalLicense,
      licenseUrl: finalLicenseUrl,
      licenseValidated: identityOrRightsChanged ? false : Boolean(assetMeta.licenseValidated),
      ...(assetMeta.provider && !identityOrRightsChanged ? { provider: assetMeta.provider } : {}),
      ...(assetMeta.mediaId && !identityOrRightsChanged ? { mediaId: assetMeta.mediaId } : {}),
      ...(assetMeta.sourceUrl && !identityOrRightsChanged ? { sourceUrl: assetMeta.sourceUrl } : {}),
      ...(assetMeta.localPath && !identityOrRightsChanged ? { localPath: assetMeta.localPath } : {}),
      ...(typeof assetMeta.editorialUseAllowed === "boolean" && !identityOrRightsChanged
        ? { editorialUseAllowed: assetMeta.editorialUseAllowed }
        : {}),
      ...(assetMeta.publishedAt && !identityOrRightsChanged ? { publishedAt: assetMeta.publishedAt } : {}),
      ...(assetMeta.capturedAt && !identityOrRightsChanged ? { capturedAt: assetMeta.capturedAt } : {}),
      ...(assetMeta.retrievedAt && !identityOrRightsChanged ? { retrievedAt: assetMeta.retrievedAt } : {}),
      ...(assetMeta.tags && !identityOrRightsChanged ? { tags: assetMeta.tags } : {}),
      ...(assetMeta.locationHint && !identityOrRightsChanged ? { locationHint: assetMeta.locationHint } : {}),
      ...(assetMeta.mediaCategory && !identityOrRightsChanged ? { mediaCategory: assetMeta.mediaCategory } : {}),
      ...(assetMeta.mediaEvaluation && !identityOrRightsChanged
        ? { mediaEvaluation: assetMeta.mediaEvaluation }
        : {}),
      rightsAudit: identityOrRightsChanged ? undefined : assetMeta.rightsAudit,
      blurRegions: assetMeta.blurRegions,
      description: values.description,
      videoAsset: {
        id:
          finalUrl !== (assetMeta.originalUrl || "").trim()
            ? `video-${Date.now()}`
            : assetMeta.id || `video-${Date.now()}`,
        title: values.description || assetMeta.title || "Extrait Vidéo",
        duration: videoDuration,
        streamUrls: {
          mp4: finalUrl,
        },
      },
    };

    onSave(updatedVideo);
    onClose();
  };

  return (
    <Modal
      open
      title={fr.media.editVideoTitle}
      onCancel={onClose}
      onOk={() => form.submit()}
      width={680}
      okText={fr.media.saveChanges}
      cancelText={fr.editor.cancel}
    >
      <Form form={form} layout="vertical" initialValues={initialValues} onFinish={handleFinish}>
        <div className="bg-black rounded-lg overflow-hidden mb-4 flex justify-center max-h-[320px]">
          <video
            ref={videoRef}
            src={videoUrl}
            controls
            className="w-full max-h-[300px] object-contain"
            onLoadedMetadata={(e) => {
              const dur = (e.target as HTMLVideoElement).duration;
              if (Number.isFinite(dur)) {
                setVideoDuration(dur);
              }
            }}
          />
        </div>

        <Form.Item name="url" label={fr.media.videoUrl} rules={[{ required: true }]}>
          <Input onChange={(e) => setVideoUrl(e.target.value)} />
        </Form.Item>

        <Space className="w-full flex" size="large">
          <Form.Item name="startFrom" label={fr.media.startTime}>
            <InputNumber
              min={0}
              max={videoDuration}
              step={0.5}
              onChange={(val) => {
                if (videoRef.current && val !== null) {
                  videoRef.current.currentTime = Number(val);
                }
              }}
            />
          </Form.Item>

          <Form.Item name="endAt" label={fr.media.endTime}>
            <InputNumber min={0.5} max={videoDuration || 60} step={0.5} />
          </Form.Item>

          <div className="pt-7 text-xs text-gray-500">
            {fr.media.totalDuration} {videoDuration.toFixed(1)}s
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
            <Input placeholder="Ex : Wikimedia Commons, Reuters..." />
          </Form.Item>

          <Form.Item name="license" label="Licence d'exploitation">
            <Input placeholder="Ex : CC BY-SA 4.0, Droits acquis..." />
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
            rightsAudit: assetMeta.rightsAudit,
            videoAsset: {
              id: assetMeta.id || "video-current",
              title: assetMeta.title || "Extrait Vidéo",
              duration: videoDuration,
              streamUrls: { mp4: videoUrl },
            },
          }}
          onSelectMedia={(selected) => {
            if (selected.type === "video") {
              const dur = selected.videoAsset?.duration || videoDuration;
              setVideoUrl(selected.url);
              setVideoDuration(dur);
              setAssetMeta({
                id: selected.videoAsset?.id || `video-${Date.now()}`,
                title: selected.videoAsset?.title || selected.description,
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
                startFrom: selected.startFrom ?? 0,
                endAt: selected.endAt ?? 6,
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
