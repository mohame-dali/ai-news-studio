import React, { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ProcessedManuscript, Tab } from "@/types";
import {
  type AudioBufferLike,
  processManuscriptLocally,
  syncEditionAudioTimeline,
} from "@/lib/manuscriptProcessor";
import VideofyPlayer from "../../Player/VideofyPlayer";
import ErrorCard from "./ErrorCard";
import LoadingCard from "./LoadingCard";
import { useGlobalState } from "@/state/globalState";
import { DesktopOutlined, MobileOutlined, DownloadOutlined, SyncOutlined } from "@ant-design/icons";
import { Button, Segmented, Spin, Tooltip, message, Alert } from "antd";
import { revalidateApprovedTabs, updateGenerationData } from "@/lib/storage";

const LazyDownloadModal = lazy(() => import("./DownloadModal"));
import { evaluateEditionGate } from "@/lib/editorialGate";
import { fr } from "@/lib/i18n";

interface Props {
  tabs: Tab[];
}

export const PreviewOutput: React.FC<Props> = ({ tabs }) => {
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewType, setPreviewType] = useState<"Vertical" | "Horizontal">("Vertical");
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [hasOpenedDownload, setHasOpenedDownload] = useState(false);
  const [previewRefreshKey, setPreviewRefreshKey] = useState(0);

  const {
    config: { config },
    processedManuscripts,
    setProcessedManuscripts,
    setTabs,
    generationId,
  } = useGlobalState();

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const hasManuscriptsRef = useRef(false);
  hasManuscriptsRef.current = processedManuscripts.length > 0;

  const gate = useMemo(() => evaluateEditionGate(tabs, config), [tabs, config]);
  const isApproved = gate.canExport;

  const fetchData = useCallback(
    async (isUpdate = false) => {
      if (!tabs || tabs.length === 0 || !config) return;

      try {
        if (isUpdate) setUpdating(true);
        else if (!hasManuscriptsRef.current) setLoading(true);

        const validTabs = (tabs || []).filter((tab) => Boolean(tab && tab.manuscript));
        const results: ProcessedManuscript[] = await Promise.all(
          validTabs.map((tab) =>
            processManuscriptLocally(
              {
                ...tab.manuscript,
                meta: {
                  ...tab.manuscript.meta,
                  voice:
                    tab.voice ??
                    tab.manuscript.meta.voice ??
                    config.people?.default?.voice,
                  customAudio: tab.customAudio ?? tab.manuscript.meta.customAudio,
                },
              },
              config
            )
          )
        );

        setError(null);
        setProcessedManuscripts(results);
      } catch (err) {
        console.error("Preview processing error:", err);
        setError(err instanceof Error ? err.message : "Erreur de génération de la prévisualisation");
      } finally {
        setLoading(false);
        setUpdating(false);
      }
    },
    [tabs, config, setProcessedManuscripts]
  );

  const handleAudioBuffersMeasured = useCallback(
    (buffersBySegmentId: Record<string, AudioBufferLike>) => {
      const storeTabs = useGlobalState.getState().tabs;
      const baseTabs = storeTabs && storeTabs.length > 0 ? storeTabs : tabsRef.current;
      if (!baseTabs || baseTabs.length === 0) return;

      const synced = syncEditionAudioTimeline(baseTabs, buffersBySegmentId);
      if (synced.changed) {
        setTabs(synced.tabs);
        if (generationId) {
          updateGenerationData(generationId, synced.tabs);
        }
      }
    },
    [generationId, setTabs]
  );

  const updatePreview = async () => {
    await fetchData(true);
    setPreviewRefreshKey((k) => k + 1);
    if (generationId) {
      updateGenerationData(generationId, tabs);
      message.success(fr.preview.updatedAndSaved);
    }
  };

  const handleDownloadClick = async () => {
    const { tabs: revalidatedTabs, invalidatedStories } = revalidateApprovedTabs(tabs, config);

    if (invalidatedStories.length > 0) {
      setTabs(revalidatedTabs);
      if (generationId) {
        updateGenerationData(generationId, revalidatedTabs);
      }
      const first = invalidatedStories[0];
      message.warning(
        `${
          revalidatedTabs.length > 1 ? `Sujet #${first.index + 1} : ` : ""
        }${fr.editorial.approvalInvalidatedOnEdit}`
      );
    }

    await updatePreview();
    setHasOpenedDownload(true);
    setDownloadOpen(true);
  };

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const playerConfig = useMemo(
    () => ({
      ...(config?.player || {}),
      assetBaseUrl: typeof window !== "undefined" ? window.location.origin : "",
    }),
    [config?.player]
  );

  return (
    <div className="sticky top-4 flex flex-col items-center w-full max-w-[480px] mx-auto">
      {error && !updating && !loading ? (
        <ErrorCard errorMessage={error} onRetry={() => fetchData()} />
      ) : !(processedManuscripts?.length) && (updating || loading) ? (
        <LoadingCard />
      ) : (
        <div className="relative w-full">
          <VideofyPlayer
            height={previewType === "Vertical" ? 1920 : 1080}
            width={previewType === "Vertical" ? 1080 : 1920}
            manuscripts={processedManuscripts || []}
            playerConfig={playerConfig}
            defaultVoice={config?.people?.default?.voice}
            editionKey={generationId}
            refreshKey={previewRefreshKey}
            onAudioBuffersMeasured={handleAudioBuffersMeasured}
            style={{
              maxHeight: previewType === "Vertical" ? "75vh" : "50vh",
              width: "100%",
              aspectRatio: previewType === "Vertical" ? "9/16" : "16/9",
            }}
          />

          {(loading || updating) && (
            <div className="z-30 absolute inset-0 flex justify-center items-center bg-black/60 backdrop-blur-xs rounded-xl">
              <span className="font-semibold text-white text-sm bg-black/70 px-4 py-2 rounded-full border border-white/20">
                {fr.preview.updating}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Control bar beneath preview */}
      <div className="flex flex-wrap items-center justify-center gap-2 mt-4 w-full">
        <Tooltip title="Basculer l'orientation : Format Vertical (9:16) ou Horizontal (16:9)">
          <Segmented
            options={[
              { value: "Vertical", icon: <MobileOutlined />, label: fr.preview.vertical },
              { value: "Horizontal", icon: <DesktopOutlined />, label: fr.preview.horizontal },
            ]}
            value={previewType}
            onChange={(value) => setPreviewType(value as "Vertical" | "Horizontal")}
          />
        </Tooltip>

        <Button
          onClick={updatePreview}
          disabled={loading || updating}
          type="default"
          icon={<SyncOutlined spin={updating} />}
        >
          {fr.editor.update}
        </Button>

        <Button
          disabled={loading || updating || !!error || !processedManuscripts.length}
          type="primary"
          icon={<DownloadOutlined />}
          onClick={() => void handleDownloadClick()}
        >
          {fr.editor.download}
        </Button>
      </div>

      {!isApproved && (
        <Alert
          type="warning"
          title={
            gate.totalCount > 1
              ? `${fr.editorial.approvalRequiredForDownload} (${gate.validCount}/${gate.totalCount} sujets validés)`
              : fr.editorial.approvalRequiredForDownload
          }
          description={
            gate.totalCount > 1 && gate.blockingReasons.length > 0 ? (
              <ul className="list-disc list-inside text-xs mt-1 space-y-0.5">
                {gate.blockingReasons.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            ) : (
              gate.blockingReasons[0] || fr.editorial.approvalRequiredForDownloadDesc
            )
          }
          showIcon
          className="mt-3 text-xs w-full"
        />
      )}

      {(downloadOpen || hasOpenedDownload) && (
        <Suspense
          fallback={
            downloadOpen ? (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25">
                <Spin size="large" />
              </div>
            ) : null
          }
        >
          <LazyDownloadModal open={downloadOpen} setOpen={setDownloadOpen} />
        </Suspense>
      )}
    </div>
  );
};

export default memo(PreviewOutput);
