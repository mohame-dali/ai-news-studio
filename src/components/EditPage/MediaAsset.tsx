import React, { FC, Suspense, lazy, useEffect, useRef, useState } from "react";
import { Button, Dropdown, MenuProps, Space, Tooltip } from "antd";
import type {
  AiImageCandidate,
  MediaAsset as StockMediaAsset,
  MediaAssetType,
  SegmentType,
  Tab,
} from "@/types";
import { buildMediaProxyUrl } from "@/lib/videoModalUtils";
import {
  CaretRightOutlined,
  DownOutlined,
  EditOutlined,
  GlobalOutlined,
  PauseOutlined,
  PictureOutlined,
  DeleteOutlined,
} from "@ant-design/icons";
import MapComponent from "../Map/MapComponent";

const LazyEditImage = lazy(() => import("./EditImage"));
const LazyEditVideo = lazy(() => import("./EditVideo"));
const LazyEditMap = lazy(() => import("./EditMap"));
import SegmentCanvasThumbnail from "./SegmentCanvasThumbnail";
import { resolveSegmentThumbnailPreviewMode } from "@/lib/sceneVideoHydration";
import { fr } from "@/lib/i18n";

interface Props {
  value?: MediaAssetType;
  onChange?: (value?: MediaAssetType, updatedSubBeatAssets?: StockMediaAsset[]) => void;
  allMedia?: MediaAssetType[];
  editable?: boolean;
  segment?: SegmentType;
  tab?: Tab;
  onUpdateAiCandidates?: (candidates: AiImageCandidate[]) => void;
  externalOpen?: boolean;
  onExternalOpenChange?: (open: boolean) => void;
  initialSearchQuery?: string;
}

export const MediaAsset: FC<Props> = ({
  value,
  onChange = () => {},
  allMedia = [],
  editable = true,
  segment,
  tab,
  onUpdateAiCandidates,
  externalOpen = false,
  onExternalOpenChange,
  initialSearchQuery,
}) => {
  const [isEditAssetOpen, setIsEditAssetOpen] = useState(false);
  const [addType, setAddType] = useState<string | null>(null);
  const [hasVideoError, setHasVideoError] = useState(false);
  const [triedProxyFallback, setTriedProxyFallback] = useState(false);
  const [hasImageError, setHasImageError] = useState(false);
  const [isVideoReady, setIsVideoReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const mediaUrlKey =
    value && "url" in value && typeof value.url === "string" ? value.url : "";

  useEffect(() => {
    setHasVideoError(false);
    setTriedProxyFallback(false);
    setHasImageError(false);
    setIsVideoReady(false);
    setIsPlaying(false);
  }, [mediaUrlKey, value?.type]);

  const modalOpen = Boolean(isEditAssetOpen || externalOpen);
  const closeEditModal = () => {
    setIsEditAssetOpen(false);
    setAddType(null);
    onExternalOpenChange?.(false);
  };

  const mediaMenu: MenuProps["items"] = [
    {
      key: "image",
      label: fr.media.image,
      icon: <PictureOutlined />,
    },
    {
      key: "video",
      label: fr.media.video,
      icon: <CaretRightOutlined />,
    },
    {
      key: "map",
      label: fr.media.map,
      icon: <GlobalOutlined />,
    },
  ];

  const handleMenuClick: MenuProps["onClick"] = (item) => {
    if (item.key === "image") {
      setAddType("image");
      setIsEditAssetOpen(true);
    } else if (item.key === "video") {
      setAddType("video");
      setIsEditAssetOpen(true);
    } else if (item.key === "map") {
      setAddType("map");
      setIsEditAssetOpen(true);
    }
  };

  const handleToggleVideoPlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    const el = videoRef.current;
    if (!el) return;
    if (el.paused || el.ended) {
      void el.play().catch(() => {
        setHasVideoError(true);
      });
    } else {
      el.pause();
    }
  };

  const currentType = value?.type || addType || (externalOpen ? "image" : null);
  const preview = resolveSegmentThumbnailPreviewMode({
    media: value,
    segment,
    hasVideoError,
    hasImageError,
  });

  return (
    <div className="relative w-full aspect-square rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700 bg-slate-900 flex items-center justify-center group">
      {preview.mode === "video" && preview.videoSrc ? (
        <div
          className="relative w-full h-full bg-slate-900 flex items-center justify-center cursor-pointer"
          onClick={handleToggleVideoPlay}
        >
          {!isVideoReady && !preview.posterUrl && (
            <div className="absolute inset-0">
              <SegmentCanvasThumbnail
                segment={segment}
                tab={tab}
                forceProceduralFallback
              />
            </div>
          )}
          <video
            ref={videoRef}
            src={
              triedProxyFallback
                ? buildMediaProxyUrl(mediaUrlKey) || preview.videoSrc
                : preview.videoSrc
            }
            poster={preview.posterUrl}
            preload="metadata"
            muted
            playsInline
            className={`relative z-[1] w-full h-full object-cover transition-opacity duration-200 ${
              isVideoReady || preview.posterUrl ? "opacity-100" : "opacity-0"
            }`}
            onLoadedMetadata={() => setIsVideoReady(true)}
            onLoadedData={() => setIsVideoReady(true)}
            onCanPlay={() => setIsVideoReady(true)}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onError={() => {
              if (!triedProxyFallback && buildMediaProxyUrl(mediaUrlKey)) {
                setTriedProxyFallback(true);
                setIsVideoReady(false);
                return;
              }
              setHasVideoError(true);
              setIsVideoReady(false);
              setIsPlaying(false);
            }}
          />
          <button
            type="button"
            aria-label={isPlaying ? "Mettre en pause l'extrait vidéo" : "Lire l'extrait vidéo"}
            onClick={handleToggleVideoPlay}
            className="absolute bottom-2 left-2 z-[3] w-8 h-8 rounded-full bg-black/70 hover:bg-black/90 border border-white/25 flex items-center justify-center text-white transition-colors"
          >
            {isPlaying ? <PauseOutlined /> : <CaretRightOutlined />}
          </button>
        </div>
      ) : preview.mode === "image" && preview.imageSrc ? (
        <img
          src={preview.imageSrc}
          alt="Segment asset"
          className="w-full h-full object-cover"
          onError={() => setHasImageError(true)}
        />
      ) : preview.mode === "map" && value?.type === "map" ? (
        <div className="w-full h-full">
          <MapComponent
            location={value.location}
            zoom={value.location.zoomStart || 5}
            styles={{ width: "100%", height: "100%", borderRadius: 0 }}
          />
        </div>
      ) : (
        <div className="relative w-full h-full">
          <SegmentCanvasThumbnail
            segment={segment}
            tab={tab}
            posterUrl={preview.posterUrl}
            forceProceduralFallback={hasVideoError || hasImageError || !value}
          />
          {!value && (
            <div className="absolute inset-x-0 bottom-2 z-[2] flex justify-center px-2">
              <Dropdown menu={{ items: mediaMenu, onClick: handleMenuClick }} trigger={["click"]}>
                <Button type="primary" size="small" className="shadow-md">
                  <Space size={4}>
                    {fr.media.addMedia}
                    <DownOutlined />
                  </Space>
                </Button>
              </Dropdown>
            </div>
          )}
        </div>
      )}

      {/* Action overlay buttons on hover (when a media asset exists) */}
      {value && editable && (
        <div className="absolute top-2 right-2 z-[3] opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1.5 bg-black/55 backdrop-blur-xs rounded-full p-1">
          <Tooltip title={fr.media.editAsset}>
            <Button
              shape="circle"
              size="small"
              icon={<EditOutlined />}
              onClick={(e) => {
                e.stopPropagation();
                setIsEditAssetOpen(true);
              }}
            />
          </Tooltip>
          <Tooltip title={fr.media.removeAsset}>
            <Button
              shape="circle"
              size="small"
              danger
              icon={<DeleteOutlined />}
              onClick={(e) => {
                e.stopPropagation();
                onChange(undefined);
              }}
            />
          </Tooltip>
        </div>
      )}

      {/* Edit modals */}
      {modalOpen && currentType === "image" && (
        <Suspense fallback={null}>
          <LazyEditImage
            image={value?.type === "image" ? value : undefined}
            segment={segment}
            tab={tab}
            onUpdateAiCandidates={onUpdateAiCandidates}
            initialSearchQuery={initialSearchQuery}
            onClose={closeEditModal}
            onSave={(asset) => {
              onChange(asset);
              closeEditModal();
            }}
            alternativeMedia={allMedia}
          />
        </Suspense>
      )}

      {modalOpen && currentType === "video" && (
        <Suspense fallback={null}>
          <LazyEditVideo
            video={value?.type === "video" ? value : undefined}
            segment={segment}
            tab={tab}
            initialSearchQuery={initialSearchQuery}
            onClose={closeEditModal}
            onSave={(asset, updatedSubBeatAssets) => {
              onChange(asset, updatedSubBeatAssets);
              closeEditModal();
            }}
            alternativeMedia={allMedia}
          />
        </Suspense>
      )}

      {modalOpen && currentType === "map" && (
        <Suspense fallback={null}>
          <LazyEditMap
            map={value?.type === "map" ? value : undefined}
            onClose={closeEditModal}
            onSave={(asset) => {
              onChange(asset);
              closeEditModal();
            }}
            alternativeMedia={allMedia}
          />
        </Suspense>
      )}
    </div>
  );
};

export default MediaAsset;
