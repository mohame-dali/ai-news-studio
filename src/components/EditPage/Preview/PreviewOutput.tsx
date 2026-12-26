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
import { App, Button, Segmented, Spin, Switch, Tooltip, Alert } from "antd";
import { revalidateApprovedTabs, updateGenerationData } from "@/lib/storage";

const LazyDownloadModal = lazy(() => import("./DownloadModal"));
import {
  type ExportBlockerActionTarget,
  summarizeEditionExportBlockers,
} from "@/lib/exportBlockers";
import { fr } from "@/lib/i18n";
import { getCaptionContrastWarning } from "@/lib/captionContrast";
import {
  DEFAULT_EDITOR_PREVIEW_TOGGLES,
  type EditorPreviewToggles,
} from "@/config/motionConfig";
import CockpitSafeZoneOverlay from "./CockpitSafeZoneOverlay";
import CockpitFilmstrip from "../CockpitFilmstrip";
import {
  buildSegmentInputs,
  deriveLocalStaleInfo,
  preferGraphStaleInfo,
  type StaleInfo,
} from "@/lib/cockpitStale";
import { checkSegmentStale } from "@/lib/staleGraph";


interface Props {
  tabs: Tab[];
  onJumpToBlocker?: (target: {
    storyId?: string;
    segmentId?: string;
    actionTarget: ExportBlockerActionTarget;
  }) => void;
  onEnrichWithMultiSources?: (storyId?: string) => Promise<void> | void;
  downloadOpen?: boolean;
  onDownloadOpenChange?: (open: boolean) => void;
  // Mode cockpit (opt-in, EditPage) : pellicule de contrôle sous l'aperçu.
  cockpitEnabled?: boolean;
}

export const PreviewOutput: React.FC<Props> = ({
  tabs,
  onJumpToBlocker,
  onEnrichWithMultiSources,
  downloadOpen: controlledDownloadOpen,
  onDownloadOpenChange,
  cockpitEnabled = false,
}) => {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewType, setPreviewType] = useState<"Vertical" | "Horizontal">("Vertical");
  const [internalDownloadOpen, setInternalDownloadOpen] = useState(false);
  const [hasOpenedDownload, setHasOpenedDownload] = useState(false);
  const [previewRefreshKey, setPreviewRefreshKey] = useState(0);
  // Bascules d'aperçu — état de session uniquement, jamais persisté dans le projet.
  const [previewToggles, setPreviewToggles] = useState<EditorPreviewToggles>({
    ...DEFAULT_EDITOR_PREVIEW_TOGGLES,
  });

  const downloadOpen =
    typeof controlledDownloadOpen === "boolean"
      ? controlledDownloadOpen
      : internalDownloadOpen;

  const setDownloadOpen = useCallback(
    (next: boolean) => {
      if (next) {
        setHasOpenedDownload(true);
      }
      if (onDownloadOpenChange) {
        onDownloadOpenChange(next);
      }
      if (typeof controlledDownloadOpen !== "boolean") {
        setInternalDownloadOpen(next);
      }
    },
    [controlledDownloadOpen, onDownloadOpenChange]
  );

  useEffect(() => {
    if (downloadOpen) {
      setHasOpenedDownload(true);
    }
  }, [downloadOpen]);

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

  const blockerSummary = useMemo(
    () => summarizeEditionExportBlockers({ tabs, productionContext: config }),
    [tabs, config]
  );
  const isApproved = blockerSummary.canExportCertified;

  const fetchData = useCallback(
    async (isUpdate = false, overrideTabs?: Tab[]) => {
      const targetTabs = overrideTabs ?? tabs;
      if (!targetTabs || targetTabs.length === 0 || !config) return;

      try {
        if (isUpdate) setUpdating(true);
        else if (!hasManuscriptsRef.current) setLoading(true);

        const validTabs = (targetTabs || []).filter((tab) => Boolean(tab && tab.manuscript));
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

  const updatePreview = async (overrideTabs?: Tab[]) => {
    const initialTabs =
      overrideTabs ??
      (useGlobalState.getState().tabs?.length ? useGlobalState.getState().tabs : tabsRef.current);
    await fetchData(true, initialTabs);
    setPreviewRefreshKey((k) => k + 1);
    if (generationId) {
      // Read the latest tabs from the store after await so a concurrent revocation is never overwritten
      const latestTabs = useGlobalState.getState().tabs;
      const tabsToPersist =
        overrideTabs && (!latestTabs || latestTabs.length === 0)
          ? overrideTabs
          : latestTabs?.length
            ? latestTabs
            : tabsRef.current;
      updateGenerationData(generationId, tabsToPersist);
      message.success(fr.preview.updatedAndSaved);
    }
  };

  const handleDownloadClick = () => {
    const storeTabs = useGlobalState.getState().tabs;
    const currentTabs = storeTabs && storeTabs.length > 0 ? storeTabs : tabsRef.current;
    const { tabs: revalidatedTabs, invalidatedStories } = revalidateApprovedTabs(
      currentTabs,
      config
    );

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

    // Do not trigger a redundant full preview recomputation/refresh before prepareExportSession
    setHasOpenedDownload(true);
    setDownloadOpen(true);
  };

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Fraîcheur des segments (contrat StaleInfo, src/lib/cockpitStale.ts) :
  // le graphe de dépendances (`src/lib/staleGraph.ts`) est le producteur
  // préféré quand il a enregistré un rendu pour le segment ; sinon la
  // dérivation locale de secours. Les entrées courantes sont construites
  // exactement comme l'enregistreur d'export (`collectBatchSegmentInputs`,
  // `src/services/videoExportRecorder.ts`) pour que la comparaison porte
  // sur les mêmes valeurs ; le segment traité (quand il existe) est
  // prioritaire pour le script, et sa méta pour la voix / le format.
  const staleById = useMemo<Record<string, StaleInfo>>(() => {
    const next: Record<string, StaleInfo> = {};
    const processedById = new Map<string, ProcessedManuscript["segments"][number]>();
    const processedMetaBySegmentId = new Map<string, ProcessedManuscript["meta"]>();
    for (const manuscript of processedManuscripts ?? []) {
      for (const segment of manuscript?.segments ?? []) {
        const id = String(segment.id);
        if (!processedById.has(id)) {
          processedById.set(id, segment);
          processedMetaBySegmentId.set(id, manuscript.meta);
        }
      }
    }
    for (const tab of tabs) {
      for (const segment of tab?.manuscript?.segments ?? []) {
        const segmentId = String(segment.id);
        const inputs = buildSegmentInputs({
          segment,
          processedSegment: processedById.get(segmentId),
          meta: processedMetaBySegmentId.get(segmentId) ?? tab.manuscript.meta,
          defaultVoice: config?.people?.default?.voice,
          stylePreset: config?.player?.stylePreset,
        });
        next[segmentId] = preferGraphStaleInfo(
          deriveLocalStaleInfo(segment),
          checkSegmentStale(segmentId, inputs)
        );
      }
    }
    return next;
  }, [tabs, processedManuscripts, config]);

  const handleSelectFilmstripSegment = useCallback((segmentId: string) => {
    document
      .getElementById(`segment-${segmentId}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);


  const playerConfig = useMemo(
    () => ({
      ...config?.player,
      assetBaseUrl: typeof window !== "undefined" ? window.location.origin : "",
    }),
    [config?.player]
  );

  // Avertissement de contraste des sous-titres (WCAG AA 4,5:1) :
  // informatif uniquement, jamais un blocage d'export. Le style actif
  // vient de la configuration du lecteur (repli : preset par défaut).
  const captionContrastWarning = useMemo(
    () =>
      getCaptionContrastWarning(
        (playerConfig as { stylePreset?: string | null } | undefined)?.stylePreset ?? null
      ),
    [playerConfig]
  );

  return (
    <div id="cockpit-preview" className="sticky top-4 flex flex-col items-center w-full max-w-[480px] mx-auto">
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
            muted={previewToggles.mutePreview}
            onAudioBuffersMeasured={handleAudioBuffersMeasured}
            style={{
              maxHeight: previewType === "Vertical" ? "75vh" : "50vh",
              width: "100%",
              aspectRatio: previewType === "Vertical" ? "9/16" : "16/9",
            }}
          />

          <CockpitSafeZoneOverlay
            previewType={previewType}
            visible={previewToggles.safeZoneOverlay}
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

        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <Switch
              size="small"
              checked={previewToggles.mutePreview}
              onChange={(checked) =>
                setPreviewToggles((prev) => ({ ...prev, mutePreview: checked }))
              }
            />
            Couper le son de l&apos;aperçu
          </label>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <Switch
              size="small"
              checked={previewToggles.safeZoneOverlay}
              onChange={(checked) =>
                setPreviewToggles((prev) => ({ ...prev, safeZoneOverlay: checked }))
              }
            />
            Afficher les zones de sécurité
          </label>
        </div>

        <Button
          onClick={() => void updatePreview()}
          disabled={loading || updating}
          type="default"
          icon={<SyncOutlined spin={updating} />}
        >
          {fr.editor.update}
        </Button>

        <Button
          id="cockpit-queue"
          disabled={loading || updating || !!error || !processedManuscripts.length}
          type="primary"
          icon={<DownloadOutlined />}
          onClick={() => void handleDownloadClick()}
        >
          {fr.editor.download}
        </Button>
      </div>

      {cockpitEnabled && processedManuscripts.length > 0 && (
        <CockpitFilmstrip
          tabs={tabs}
          processedManuscripts={processedManuscripts}
          staleById={staleById}
          onSelectSegment={handleSelectFilmstripSegment}
        />
      )}

      {!isApproved && blockerSummary.blockers.length > 0 && (

        <Alert
          type="warning"
          title={blockerSummary.headline}
          description={
            <div className="space-y-1.5 mt-1 text-xs">
              <ul className="space-y-1">
                {blockerSummary.blockers.slice(0, 4).map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0">{b.message}</span>
                    {onJumpToBlocker && (
                      <Button
                        size="small"
                        type="link"
                        className="!px-1 !h-auto shrink-0 text-[11px] font-semibold"
                        onClick={() =>
                          onJumpToBlocker({
                            storyId: b.storyId,
                            segmentId: b.segmentId,
                            actionTarget: b.actionTarget,
                          })
                        }
                      >
                        {b.actionLabel}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              {blockerSummary.blockers.length > 4 && (
                <div className="text-[11px] text-gray-600 dark:text-gray-400">
                  + {blockerSummary.blockers.length - 4} autre(s) verrou(x) dans la fenêtre d&apos;export.
                </div>
              )}
            </div>
          }
          showIcon
          className="mt-3 text-xs w-full"
        />
      )}
      {blockerSummary.hasMediaRightsWarnings && (
        <Alert
          type="warning"
          showIcon
          className="mt-2 text-xs w-full"
          title={`Droits à vérifier : ${blockerSummary.mediaRightsWarnings.length} média(x) — export autorisé avec avertissement`}
          description={
            <ul className="space-y-0.5 mt-1 text-[11px] mb-0 pl-0 list-none">
              {blockerSummary.mediaRightsWarnings.slice(0, 3).map((w) => (
                <li key={w.id} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">{w.message}</span>
                  {onJumpToBlocker && (
                    <Button
                      size="small"
                      type="link"
                      className="!px-1 !h-auto shrink-0 text-[11px]"
                      onClick={() =>
                        onJumpToBlocker({
                          storyId: w.storyId,
                          segmentId: w.segmentId,
                          actionTarget: w.actionTarget,
                        })
                      }
                    >
                      {w.actionLabel}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          }
        />
      )}

      {captionContrastWarning && (
        <Alert
          type="warning"
          showIcon
          className="mt-2 text-xs w-full"
          title="Contraste des sous-titres à vérifier"
          description={<div className="mt-1 text-[11px]">{captionContrastWarning}</div>}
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
          <LazyDownloadModal
            open={downloadOpen}
            setOpen={setDownloadOpen}
            onJumpToBlocker={onJumpToBlocker}
            onEnrichWithMultiSources={onEnrichWithMultiSources}
          />
        </Suspense>
      )}
    </div>
  );
};

export default memo(PreviewOutput);
