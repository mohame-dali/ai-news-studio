import React, { FC, Suspense, lazy, useEffect, useRef, useState } from "react";
import { Alert, App, Button, Flex, Form, Spin, Switch, Tag, Tooltip, Typography } from "antd";
import {
  ArrowLeftOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  SaveOutlined,
  SettingOutlined,
  ShareAltOutlined,
  SlidersOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { Tab, useGlobalState } from "@/state/globalState";
import {
  CustomAudioType,
  EditorialBeats,
  EditorialStatus,
  HybridEditorialFormatMode,
  NewsSceneSpec,
  TranscriptDossier,
} from "@/types";
import PreviewOutput from "./Preview/PreviewOutput";
import SortableTabs from "../SortableTabs";
import SegmentList from "./SegmentList";
import EditorialWorkspace from "./EditorialWorkspace";
import CockpitStepper from "./CockpitStepper";
import EditionStoryNav from "./EditionStoryNav";

const LazyEditConfig = lazy(() => import("./EditConfig"));
const LazyAddFetchedArticle = lazy(() => import("./AddFetchedArticle"));
const LazyLocalEnginesSettingsModal = lazy(() => import("./LocalEnginesSettingsModal"));
import {
  type StoragePersistenceState,
  type StoragePersistenceStatus,
  applyTabEditorialStatus,
  clearLastStoragePersistenceStatus,
  exportGenerationBackup,
  findTabIndexByTarget,
  getGeneration,
  getLastStoragePersistenceStatus,
  getStoragePersistenceStatus,
  importGenerationBackupJson,
  loadGenerationAsync,
  onStoragePersistenceError,
  revalidateApprovedTabs,
  saveGeneration,
  subscribeStoragePersistenceStatus,
  updateGenerationData,
  updateSavedProject,
} from "@/lib/storage";
import { ensureUniqueTabStoryIds, getTabStoryId } from "@/lib/scriptFingerprint";
import {
  evaluateEditionGate,
  evaluateScriptGenerationReadiness,
  evaluateStoryReadiness,
} from "@/lib/editorialGate";
import {
  type ExportBlockerActionTarget,
  shouldResetEditionSwitchState,
  summarizeEditionExportBlockers,
} from "@/lib/exportBlockers";
import {
  applyFormatModePreferenceOnly,
  generateScriptFromCombinedResearch,
  regenerateTabScriptForFormat,
} from "@/lib/articleGenerator";
import {
  isOllamaCancelledError,
  requestOllamaJsonGenerate,
  wrapUntrustedData,
} from "@/services/ollamaClient";
import { enrichRssStoryWithFreeNews } from "@/services/newsService";
import {
  enrichBriefTabWithMultiSourceViewpoints,
  type MultiSourceViewpointItem,
} from "@/lib/freeNewsQueryBuilder";
import { evaluateScriptQuality } from "@/lib/editorialVerifier";
import { recomputeTabEditorialIntelligence } from "@/lib/editorialIntelligence";
import {
  editorialStylePresets,
  resolveEditorialStylePresetId,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import { applyEditorialStylePresetToConfig } from "@/lib/constants";
import {
  invalidateSegmentAudioDuration,
  updateSegmentNarrationText,
} from "@/lib/manuscriptProcessor";
import { fr } from "@/lib/i18n";

interface Props {
  generationParamId?: string;
  onNavigateHome?: () => void;
}

export { shouldResetEditionSwitchState };

export const EditPage: FC<Props> = ({ generationParamId, onNavigateHome }) => {
  const { message } = App.useApp();
  const {
    config,
    tabs,
    edition,
    setConfig,
    setTabs,
    setCurrentTabIndex,
    setSelectedProject,
    setGenerationId,
    setEdition,
    generationId,
  } = useGlobalState();

  const [editTheme, setEditTheme] = useState(false);
  const [selectedTabKey, setSelectedTabKey] = useState<string | undefined>(() =>
    tabs?.[0] ? getTabStoryId(tabs[0], 0) : undefined
  );
  const [openArticleModal, setOpenArticleModal] = useState(false);
  const [hasOpenedArticleModal, setHasOpenedArticleModal] = useState(false);
  const [localSettingsOpen, setLocalSettingsOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [pendingExportReturn, setPendingExportReturn] = useState<{
    storyId?: string;
    actionTarget: ExportBlockerActionTarget;
  } | null>(null);
  const [loadingGeneration, setLoadingGeneration] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSplitView, setIsSplitView] = useState(false);
  const [cockpitEnabled, setCockpitEnabled] = useState(false);
  const [revocationNotice, setRevocationNotice] = useState<string | null>(null);
  const [combinedGenerating, setCombinedGenerating] = useState(false);
  const [combinedCancelNotice, setCombinedCancelNotice] = useState<string | null>(null);
  const [storageFailure, setStorageFailure] = useState<StoragePersistenceStatus | null>(() => {
    const last = getLastStoragePersistenceStatus();
    return last && !last.ok ? last : null;
  });
  const [persistenceState, setPersistenceState] = useState<StoragePersistenceState>(() =>
    getStoragePersistenceStatus()
  );

  const loadedTargetIdRef = useRef<string | null>(null);
  const saveDebounceTimerRef = useRef<number | null>(null);
  const pendingSaveRef = useRef<{ id: string; tabs: Tab[] } | null>(null);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const combinedGenAbortRef = useRef<AbortController | null>(null);
  const [form] = Form.useForm();

  const flushPendingSave = () => {
    if (saveDebounceTimerRef.current !== null) {
      window.clearTimeout(saveDebounceTimerRef.current);
      saveDebounceTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    if (pending) {
      pendingSaveRef.current = null;
      updateGenerationData(pending.id, pending.tabs);
    }
  };

  useEffect(() => {
    const handleBeforeUnload = () => {
      flushPendingSave();
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      combinedGenAbortRef.current?.abort();
      window.removeEventListener("beforeunload", handleBeforeUnload);
      flushPendingSave();
    };
  }, []);

  useEffect(() => {
    const unsubscribeErr = onStoragePersistenceError((status) => {
      setStorageFailure(status);
      message.error(
        `${status.message || "Erreur de sauvegarde locale."} ${status.recommendedAction || "Exportez une sauvegarde JSON."}`,
        8
      );
    });
    const unsubscribeMode = subscribeStoragePersistenceStatus((state) => {
      setPersistenceState(state);
    });
    return () => {
      unsubscribeErr();
      unsubscribeMode();
    };
  }, [message]);

  useEffect(() => {
    const targetId = generationParamId || generationId || "arctic-climate-summit";
    if (loadedTargetIdRef.current === targetId && tabs.length > 0 && config) {
      setLoadingGeneration(false);
      return;
    }

    if (shouldResetEditionSwitchState(loadedTargetIdRef.current, targetId)) {
      flushPendingSave();
      combinedGenAbortRef.current?.abort();
      combinedGenAbortRef.current = null;
      setCombinedGenerating(false);
      setRevocationNotice(null);
      setCombinedCancelNotice(null);
      setPendingExportReturn(null);
      setExportModalOpen(false);
      setEditTheme(false);
    }

    let cancelled = false;
    setLoadingGeneration(true);
    setLoadError(null);

    const loadTarget = async () => {
      try {
        let record = getGeneration(targetId);
        if (!record) {
          record = await loadGenerationAsync(targetId);
        }
        if (cancelled) return;

        if (!record) {
          loadedTargetIdRef.current = null;
          setLoadError("Projet ou sujet vidéo introuvable.");
          setLoadingGeneration(false);
          return;
        }

        const normalizedTabs = ensureUniqueTabStoryIds(record.data || []);
        const { tabs: validatedTabs, invalidatedStories } = revalidateApprovedTabs(
          normalizedTabs,
          record.config
        );

        if (invalidatedStories.length > 0) {
          record.data = validatedTabs;
          record.editorialStatus = evaluateEditionGate(
            validatedTabs,
            record.config
          ).derivedEditorialStatus;
          saveGeneration(record);
          setRevocationNotice(fr.editorial.approvalInvalidatedOnEdit);
        }

        loadedTargetIdRef.current = record.id;

        setConfig({
          projectId: record.projectId,
          config: record.config,
        });
        setTabs(validatedTabs);
        setCurrentTabIndex(0);
        setSelectedProject(record.project);
        setEdition(record.edition);
        setGenerationId(record.id);
        setSelectedTabKey(validatedTabs[0] ? getTabStoryId(validatedTabs[0], 0) : undefined);

        form.setFieldsValue({
          tabs: validatedTabs,
          config: record.config,
        });
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "Erreur de chargement du sujet vidéo");
        }
      } finally {
        if (!cancelled) {
          setLoadingGeneration(false);
        }
      }
    };

    void loadTarget();

    return () => {
      cancelled = true;
    };
  }, [
    generationParamId,
    generationId,
    tabs.length,
    config,
    setConfig,
    setTabs,
    setCurrentTabIndex,
    setSelectedProject,
    setEdition,
    setGenerationId,
    form,
  ]);

  useEffect(() => {
    if (!tabs || tabs.length === 0) return;

    const existingIdx = selectedTabKey
      ? findTabIndexByTarget(tabs, selectedTabKey)
      : -1;

    if (existingIdx < 0) {
      const fallbackKey = getTabStoryId(tabs[0], 0);
      setSelectedTabKey(fallbackKey);
      setCurrentTabIndex(0);
    } else {
      setCurrentTabIndex(existingIdx);
    }
  }, [tabs, selectedTabKey, setCurrentTabIndex]);

  // 500ms debounced auto-save & immediate per-tab approval invalidation whenever tabs change
  useEffect(() => {
    if (!generationId || loadedTargetIdRef.current !== generationId || tabs.length === 0) {
      return;
    }

    const normalizedTabs = ensureUniqueTabStoryIds(tabs);
    const { tabs: revalidatedTabs, invalidatedStories } = revalidateApprovedTabs(
      normalizedTabs,
      config?.config
    );

    if (invalidatedStories.length > 0) {
      const firstInvalid = invalidatedStories[0];
      const prefix =
        revalidatedTabs.length > 1
          ? `Sujet #${firstInvalid.index + 1} (« ${firstInvalid.title} »)`
          : `« ${firstInvalid.title} »`;
      message.warning(`${prefix} : ${fr.editorial.approvalInvalidatedOnEdit}`);
      setRevocationNotice(`${prefix} : ${fr.editorial.approvalInvalidatedOnEdit}`);

      invalidatedStories.forEach((story) => {
        const updatedTab = revalidatedTabs[story.index];
        if (updatedTab) {
          form.setFieldValue(["tabs", story.index, "editorialStatus"], updatedTab.editorialStatus);
          form.setFieldValue(["tabs", story.index, "approvedFingerprint"], updatedTab.approvedFingerprint);
          form.setFieldValue(["tabs", story.index, "approvedAt"], updatedTab.approvedAt);
          form.setFieldValue(["tabs", story.index, "approval"], updatedTab.approval);
          form.setFieldValue(["tabs", story.index, "revisions"], updatedTab.revisions);
        }
      });

      pendingSaveRef.current = { id: generationId, tabs: revalidatedTabs };
      flushPendingSave();
      setTabs(revalidatedTabs);
      return;
    }

    pendingSaveRef.current = { id: generationId, tabs: revalidatedTabs };
    if (saveDebounceTimerRef.current !== null) {
      window.clearTimeout(saveDebounceTimerRef.current);
    }
    saveDebounceTimerRef.current = window.setTimeout(() => {
      flushPendingSave();
    }, 500);
  }, [tabs, config?.config, generationId, setTabs, form, message]);

  // Editor keyboard shortcuts (strictly ignore typing inside editable controls)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isEditable =
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        Boolean(target?.isContentEditable);

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        flushPendingSave();
        message.success("Projet enregistré localement.");
        return;
      }

      if (isEditable || !event.altKey) return;

      if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        setLocalSettingsOpen((prev) => !prev);
        return;
      }

      if (tabs.length <= 1) return;
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const delta = event.key === "ArrowRight" ? 1 : -1;
        const activeIdx = selectedTabKey
          ? Math.max(0, findTabIndexByTarget(tabs, selectedTabKey))
          : 0;
        const nextIdx = (activeIdx + delta + tabs.length) % tabs.length;
        setCurrentTabIndex(nextIdx);
        setSelectedTabKey(getTabStoryId(tabs[nextIdx], nextIdx));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tabs, selectedTabKey, setCurrentTabIndex, message]);

  // Keep AntD Form timing and approval fields in sync when PreviewOutput / DownloadModal update tabs
  useEffect(() => {
    if (!tabs || tabs.length === 0) return;
    tabs.forEach((tabItem, tIdx) => {
      const formTab = form.getFieldValue(["tabs", tIdx]);
      if (formTab) {
        if (formTab.editorialStatus !== tabItem.editorialStatus) {
          form.setFieldValue(["tabs", tIdx, "editorialStatus"], tabItem.editorialStatus);
        }
        if (formTab.approvedFingerprint !== tabItem.approvedFingerprint) {
          form.setFieldValue(["tabs", tIdx, "approvedFingerprint"], tabItem.approvedFingerprint);
        }
        if (formTab.approvedAt !== tabItem.approvedAt) {
          form.setFieldValue(["tabs", tIdx, "approvedAt"], tabItem.approvedAt);
        }
        if (formTab.approval !== tabItem.approval) {
          form.setFieldValue(["tabs", tIdx, "approval"], tabItem.approval);
        }
        if (formTab.revisions !== tabItem.revisions) {
          form.setFieldValue(["tabs", tIdx, "revisions"], tabItem.revisions);
        }
      }
      const segs = tabItem?.manuscript?.segments || [];
      segs.forEach((seg, sIdx) => {
        const formSeg = form.getFieldValue([
          "tabs",
          tIdx,
          "manuscript",
          "segments",
          sIdx,
        ]);
        if (!formSeg) return;
        if (formSeg.audioDuration !== seg.audioDuration) {
          form.setFieldValue(
            ["tabs", tIdx, "manuscript", "segments", sIdx, "audioDuration"],
            seg.audioDuration
          );
        }
        if (formSeg.audioAlignment !== seg.audioAlignment) {
          form.setFieldValue(
            ["tabs", tIdx, "manuscript", "segments", sIdx, "audioAlignment"],
            seg.audioAlignment
          );
        }
        if (formSeg.start !== seg.start) {
          form.setFieldValue(
            ["tabs", tIdx, "manuscript", "segments", sIdx, "start"],
            seg.start
          );
        }
        if (formSeg.end !== seg.end) {
          form.setFieldValue(
            ["tabs", tIdx, "manuscript", "segments", sIdx, "end"],
            seg.end
          );
        }
        if (formSeg.texts !== seg.texts) {
          form.setFieldValue(
            ["tabs", tIdx, "manuscript", "segments", sIdx, "texts"],
            seg.texts
          );
        }
        if (formSeg.wordTimings !== seg.wordTimings) {
          form.setFieldValue(
            ["tabs", tIdx, "manuscript", "segments", sIdx, "wordTimings"],
            seg.wordTimings
          );
        }
      });
    });
  }, [tabs, form]);

  const getLatestTabsSnapshot = (): Tab[] => {
    const formTabs = form.getFieldValue("tabs") as Tab[] | undefined;
    const sourceTabs = Array.isArray(formTabs) && formTabs.length > 0 ? formTabs : tabs;
    return ensureUniqueTabStoryIds(sourceTabs || []);
  };

  const handleSelectStory = (storyId: string) => {
    const latest = getLatestTabsSnapshot();
    const idx = findTabIndexByTarget(latest, storyId);
    setSelectedTabKey(storyId);
    setCurrentTabIndex(idx >= 0 ? idx : 0);
  };

  const handleJumpToBlocker = (target: {
    storyId?: string;
    segmentId?: string;
    actionTarget: ExportBlockerActionTarget;
  }) => {
    if (editTheme) {
      setEditTheme(false);
    }
    setPendingExportReturn({
      storyId: target.storyId,
      actionTarget: target.actionTarget,
    });
    if (target.storyId) {
      handleSelectStory(target.storyId);
    }
    window.setTimeout(() => {
      if (target.segmentId) {
        const segEl = document.getElementById(target.segmentId);
        if (segEl) {
          segEl.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
      }
      const storyScope = target.storyId
        ? Array.from(document.querySelectorAll<HTMLElement>("[data-story-id]")).find(
            (el) => el.dataset.storyId === target.storyId
          ) || null
        : null;
      const approveBtn =
        storyScope?.querySelector<HTMLElement>("[data-editorial-approve-btn]") ||
        document.querySelector<HTMLElement>(".ant-tabs-tabpane-active [data-editorial-approve-btn]") ||
        document.querySelector<HTMLElement>("[data-editorial-approve-btn]");
      if (approveBtn && target.actionTarget === "approve_story") {
        approveBtn.scrollIntoView({ behavior: "smooth", block: "center" });
        approveBtn.focus();
        return;
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    }, 120);
  };

  const handleReopenExportFromBanner = () => {
    const currentTabs = getLatestTabsSnapshot();
    const { tabs: revalidatedTabs, invalidatedStories } = revalidateApprovedTabs(
      currentTabs,
      config?.config
    );
    if (invalidatedStories.length > 0) {
      setTabs(revalidatedTabs);
      form.setFieldValue("tabs", revalidatedTabs);
      if (generationId) {
        updateGenerationData(generationId, revalidatedTabs);
      }
    }
    setPendingExportReturn(null);
    setExportModalOpen(true);
  };

  const handleMoveStory = (fromIndex: number, toIndex: number) => {
    const latest = getLatestTabsSnapshot();
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= latest.length ||
      toIndex >= latest.length ||
      fromIndex === toIndex
    ) {
      return;
    }

    const next = [...latest];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);

    const reordered = next.map((tab, idx) => ({
      ...tab,
      storyOrder: idx + 1,
    }));

    form.setFieldValue("tabs", reordered);
    setTabs(reordered);

    if (selectedTabKey) {
      const nextActiveIdx = findTabIndexByTarget(reordered, selectedTabKey);
      if (nextActiveIdx >= 0) {
        setCurrentTabIndex(nextActiveIdx);
      }
    }
  };

  const handleAddArticle = (newTab: Tab) => {
    const currentTabs = getLatestTabsSnapshot();
    const uniqueId = getTabStoryId(newTab, currentTabs.length);
    const enrichedTab: Tab = {
      ...newTab,
      storyId: uniqueId,
      storyOrder: currentTabs.length + 1,
      manuscript: {
        ...newTab.manuscript,
        meta: {
          ...newTab.manuscript.meta,
          uniqueId,
        },
      },
    };
    const nextTabs = ensureUniqueTabStoryIds([...currentTabs, enrichedTab]);
    const finalKey = getTabStoryId(nextTabs[nextTabs.length - 1], nextTabs.length - 1);

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
    setSelectedTabKey(finalKey);
    setCurrentTabIndex(nextTabs.length - 1);
  };

  const handleUpdateEditorialStatus = (
    targetStoryId: string,
    newStatus: EditorialStatus,
    note?: string,
    scriptSnapshot?: string[]
  ) => {
    const currentTabs = getLatestTabsSnapshot();
    const nextTabs = applyTabEditorialStatus(
      currentTabs,
      targetStoryId,
      newStatus,
      note,
      scriptSnapshot,
      { productionContext: config?.config }
    );

    if (newStatus === "approved") {
      setRevocationNotice(null);
    }

    if (generationId) {
      const existing = getGeneration(generationId);
      if (existing) {
        existing.data = nextTabs;
        existing.editorialStatus = evaluateEditionGate(
          nextTabs,
          config?.config
        ).derivedEditorialStatus;
        saveGeneration(existing);
      }
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
  };

  const handleUpdateEditorialBeats = (targetStoryId: string, nextBeats: EditorialBeats) => {
    const currentTabs = getLatestTabsSnapshot();
    const targetIdx = findTabIndexByTarget(currentTabs, targetStoryId);
    if (targetIdx < 0) return;

    const nextTabs = currentTabs.map((tabItem, idx) => {
      if (idx !== targetIdx) return tabItem;
      return {
        ...tabItem,
        editorialBeats: nextBeats,
        manuscript: {
          ...tabItem.manuscript,
          segments: (tabItem.manuscript?.segments || []).map((seg) => ({
            ...seg,
            editorialBeats: nextBeats,
          })),
        },
      };
    });

    if (generationId) {
      pendingSaveRef.current = { id: generationId, tabs: nextTabs };
      flushPendingSave();
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
  };

  const handleUpdateTabCustomAudio = (
    targetStoryId: string,
    nextCustomAudio: CustomAudioType | undefined
  ) => {
    const currentTabs = getLatestTabsSnapshot();
    const targetIdx = findTabIndexByTarget(currentTabs, targetStoryId);
    if (targetIdx < 0) return;

    const hasCustom = Boolean(
      nextCustomAudio && (nextCustomAudio.id || nextCustomAudio.src)
    );
    const normalizedCustom = hasCustom ? nextCustomAudio : undefined;

    const nextTabs = currentTabs.map((tabItem, idx) => {
      if (idx !== targetIdx) return tabItem;
      const nextSegments = (tabItem.manuscript?.segments || []).map((seg) =>
        seg.customAudio ? seg : invalidateSegmentAudioDuration(seg)
      );

      return {
        ...tabItem,
        customAudio: normalizedCustom,
        manuscript: {
          ...tabItem.manuscript,
          meta: {
            ...tabItem.manuscript.meta,
            customAudio: normalizedCustom,
          },
          segments: nextSegments,
        },
      };
    });

    if (generationId) {
      pendingSaveRef.current = { id: generationId, tabs: nextTabs };
      flushPendingSave();
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
  };

  const handleSelectHookVariant = (targetStoryId: string, variantText: string) => {
    const currentTabs = getLatestTabsSnapshot();
    const targetIdx = findTabIndexByTarget(currentTabs, targetStoryId);
    if (targetIdx < 0) return;

    const nextTabs = currentTabs.map((tabItem, idx) => {
      if (idx !== targetIdx) return tabItem;
      const segs = tabItem.manuscript?.segments || [];
      if (segs.length === 0) return tabItem;
      const updatedSegs = segs.map((seg, sIdx) => {
        if (sIdx !== 0) return seg;
        const withUpdatedText = updateSegmentNarrationText(seg, variantText);
        const nextScene =
          seg.scene?.type === "kinetic-type"
            ? {
                ...seg.scene,
                kicker: seg.scene.kicker || "LE JOUR EN CLAIR",
                headline: "",
              }
            : seg.scene;
        return {
          ...withUpdatedText,
          scene: nextScene,
          audioDuration: seg.customAudio ? seg.audioDuration : undefined,
          audioAlignment: undefined,
        };
      });

      return {
        ...tabItem,
        manuscript: {
          ...tabItem.manuscript,
          segments: updatedSegs,
        },
      };
    });

    if (generationId) {
      pendingSaveRef.current = { id: generationId, tabs: nextTabs };
      flushPendingSave();
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
    message.success("Accroche d'ouverture mise à jour.");
  };

  const handleChangeTabVoice = (targetStoryId: string, nextVoice: string | undefined) => {
    const currentTabs = getLatestTabsSnapshot();
    const targetIdx = findTabIndexByTarget(currentTabs, targetStoryId);
    if (targetIdx < 0) return;

    const normalizedVoice = nextVoice?.trim() || undefined;
    const nextTabs = currentTabs.map((tabItem, idx) => {
      if (idx !== targetIdx) return tabItem;
      const updatedSegs = (tabItem.manuscript?.segments || []).map((seg) =>
        seg.customAudio ? seg : invalidateSegmentAudioDuration(seg)
      );
      return {
        ...tabItem,
        voice: normalizedVoice,
        manuscript: {
          ...tabItem.manuscript,
          meta: {
            ...tabItem.manuscript.meta,
            voice: normalizedVoice,
          },
          segments: updatedSegs,
        },
      };
    });

    if (generationId) {
      pendingSaveRef.current = { id: generationId, tabs: nextTabs };
      flushPendingSave();
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
    message.info(
      normalizedVoice
        ? `Voix TTS du sujet définie sur « ${normalizedVoice} ».`
        : "Voix TTS réinitialisée sur le défaut global."
    );
  };

  const handleInsertGdeltChart = (targetStoryId: string, chartSpec: NewsSceneSpec) => {
    const currentTabs = getLatestTabsSnapshot();
    const targetIdx = findTabIndexByTarget(currentTabs, targetStoryId);
    if (targetIdx < 0) return;

    const nextTabs = currentTabs.map((tabItem, idx) => {
      if (idx !== targetIdx) return tabItem;
      const segs = tabItem.manuscript?.segments || [];
      if (segs.length === 0) return tabItem;
      let targetSegIdx = segs.findIndex(
        (s) => s.slotType === "POURQUOI" || s.slotType === "FLASH"
      );
      if (targetSegIdx < 0) {
        targetSegIdx = segs.length > 1 ? 1 : 0;
      }
      const updatedSegs = segs.map((seg, sIdx) =>
        sIdx === targetSegIdx ? { ...seg, scene: chartSpec } : seg
      );
      return {
        ...tabItem,
        manuscript: {
          ...tabItem.manuscript,
          segments: updatedSegs,
        },
      };
    });

    if (generationId) {
      pendingSaveRef.current = { id: generationId, tabs: nextTabs };
      flushPendingSave();
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
  };

  const handleSaveYoutubeDossier = (
    targetStoryId: string,
    dossier: TranscriptDossier | undefined
  ) => {
    const currentTabs = getLatestTabsSnapshot();
    const targetIdx = findTabIndexByTarget(currentTabs, targetStoryId);
    if (targetIdx < 0) return;

    const nextTabs = currentTabs.map((tabItem, idx) => {
      if (idx !== targetIdx) return tabItem;
      const draftTab: Tab = {
        ...tabItem,
        youtubeDossier: dossier,
      };
      const readiness = evaluateScriptGenerationReadiness(draftTab);
      return {
        ...draftTab,
        researchState: {
          ...tabItem.researchState,
          dossierReviewed: readiness.dossierReviewed,
          externalSourcesFingerprint: readiness.externalSourcesFingerprint,
          dossierFingerprint: readiness.dossierFingerprint,
          combinedFingerprint: readiness.combinedFingerprint,
          lastUpdatedAt: new Date().toISOString(),
        },
      };
    });

    if (generationId) {
      pendingSaveRef.current = { id: generationId, tabs: nextTabs };
      flushPendingSave();
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
  };

  const handleCancelCombinedScript = () => {
    if (combinedGenAbortRef.current) {
      combinedGenAbortRef.current.abort();
      combinedGenAbortRef.current = null;
    }
    setCombinedGenerating(false);
    setCombinedCancelNotice("Génération annulée. Votre script actuel reste intact et modifiable.");
    message.info("Génération annulée.");
  };

  const handleGenerateCombinedScript = async (targetStoryId: string) => {
    const currentTabs = getLatestTabsSnapshot();
    const targetIdx = findTabIndexByTarget(currentTabs, targetStoryId);
    if (targetIdx < 0) return;

    combinedGenAbortRef.current?.abort();
    const controller = new AbortController();
    combinedGenAbortRef.current = controller;
    setCombinedGenerating(true);
    setCombinedCancelNotice(null);

    const targetTab = currentTabs[targetIdx];
    let generated: Awaited<ReturnType<typeof generateScriptFromCombinedResearch>>;
    try {
      generated = await generateScriptFromCombinedResearch(targetTab, {
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted || isOllamaCancelledError(err)) {
        if (combinedGenAbortRef.current === controller) {
          setCombinedCancelNotice("Génération annulée. Votre script actuel reste intact et modifiable.");
        }
        return;
      }
      message.error(
        err instanceof Error
          ? err.message
          : "Impossible de générer le script combiné tant que le dossier n'est pas validé."
      );
      return;
    } finally {
      if (combinedGenAbortRef.current === controller) {
        combinedGenAbortRef.current = null;
        setCombinedGenerating(false);
      }
    }

    if (controller.signal.aborted) {
      return;
    }

    const latestTabs = getLatestTabsSnapshot();
    const latestIdx = findTabIndexByTarget(latestTabs, targetStoryId);
    const applyIdx = latestIdx >= 0 ? latestIdx : targetIdx;
    const nextTabs = latestTabs.map((tabItem, idx) =>
      idx === applyIdx ? generated.tab : tabItem
    );

    if (generationId) {
      pendingSaveRef.current = { id: generationId, tabs: nextTabs };
      flushPendingSave();
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
    message.success(
      `Script combiné généré (${generated.tab.manuscript.segments.length} séquences · provenance horodatée).`
    );
  };

  const handleEnrichTabWithFreeNews = async (targetStoryId?: string) => {
    if (combinedGenAbortRef.current) {
      message.info("Veuillez attendre la fin de la génération en cours avant d'enrichir.");
      return;
    }
    const currentTabs = getLatestTabsSnapshot();
    const fallbackStoryId =
      targetStoryId || currentTabs[0]?.storyId || currentTabs[0]?.manuscript?.uniqueId;
    if (!fallbackStoryId) return;
    const targetIdx = findTabIndexByTarget(currentTabs, fallbackStoryId);
    if (targetIdx < 0) return;

    const targetTab = currentTabs[targetIdx];
    const headline = targetTab.manuscript?.meta?.title || targetTab.originalArticle?.title || "";
    if (!headline.trim()) {
      message.warning("Aucun titre disponible pour enrichir ce sujet via FreeNewsApi.");
      return;
    }

    try {
      const fakeRanked = {
        id: fallbackStoryId,
        title: headline,
        link: targetTab.originalArticle?.url || "",
        source: targetTab.originalArticle?.publisher || "RSS",
        sourceId: "rss",
        pubDate: targetTab.originalArticle?.pubdate || new Date().toISOString(),
        region: "france" as const,
        relatedSources: [targetTab.originalArticle?.publisher || "RSS"].filter(Boolean),
        sourceCount: 1,
        score: 8,
        category: "france" as const,
        reason: "",
        isAiRanked: false,
      };

      const enrichment = await enrichBriefTabWithMultiSourceViewpoints({
        tab: targetTab,
        wrapSecondaryText: wrapUntrustedData,
        fetchSecondaryDossiers: async () => {
          const res = await enrichRssStoryWithFreeNews(fakeRanked, { maxCorroborating: 3 });
          if (!res.success && res.notice) {
            message.info(res.notice);
          }
          return {
            dossiers: res.success ? res.dossiers : [],
            excludedThumbnailsCount: res.excludedThumbnailsCount,
          };
        },
        extractViewpoints: async ({ prompt }) => {
          const llmRes = await requestOllamaJsonGenerate<{
            viewpoints?: Array<Partial<MultiSourceViewpointItem>>;
          }>({
            prompt,
            options: { temperature: 0.15, num_predict: 680 },
          });
          if (!llmRes.ok || !llmRes.data || !Array.isArray(llmRes.data.viewpoints)) {
            return null;
          }
          return llmRes.data.viewpoints;
        },
      });

      if (!enrichment.changed) {
        if (enrichment.emptyQueries.length > 0) {
          message.info(
            `Aucune source secondaire exploitable trouvée (requêtes in_title : ${enrichment.emptyQueries.map((q) => `« ${q} »`).join(", ")}).`
          );
        } else {
          message.info(enrichment.notice);
        }
        return;
      }

      const latestTabs = getLatestTabsSnapshot();
      const latestIdx = findTabIndexByTarget(latestTabs, fallbackStoryId);
      const applyIdx = latestIdx >= 0 ? latestIdx : targetIdx;
      const resolvedStyle =
        enrichment.tab.broadcastStyle ||
        edition?.broadcastStyle ||
        enrichment.tab.manuscript?.meta?.broadcastStyle;
      const updatedSourceCount = Math.max(
        enrichment.tab.sources?.length || 0,
        (enrichment.tab.externalSources?.length || 0) + (enrichment.tab.originalArticle ? 1 : 0)
      );
      const refreshedQuality = evaluateScriptQuality(
        enrichment.tab.manuscript.segments,
        enrichment.tab.originalArticle,
        enrichment.tab.sourceMetadata?.facts,
        {
          isSensitive: Boolean(enrichment.tab.isSensitive),
          broadcastStyle: resolvedStyle,
          targetDurationSec: resolvedStyle === "ONE_MINUTE_BRIEF" ? 60 : undefined,
          sourceCount: updatedSourceCount,
        }
      );
      const refreshedIntelligence = recomputeTabEditorialIntelligence(
        { ...enrichment.tab, scriptQuality: refreshedQuality },
        refreshedQuality
      );

      const updatedTab: Tab = {
        ...enrichment.tab,
        scriptQuality: refreshedQuality,
        ...(refreshedIntelligence ? { editorialIntelligence: refreshedIntelligence } : {}),
        manuscript: {
          ...enrichment.tab.manuscript,
          meta: {
            ...enrichment.tab.manuscript.meta,
            scriptQuality: refreshedQuality,
            ...(refreshedIntelligence ? { editorialIntelligence: refreshedIntelligence } : {}),
          },
        },
      };

      const nextTabs = latestTabs.map((t, idx) => (idx === applyIdx ? updatedTab : t));
      if (generationId) {
        pendingSaveRef.current = { id: generationId, tabs: nextTabs };
        flushPendingSave();
      }
      form.setFieldValue("tabs", nextTabs);
      setTabs(nextTabs);
      message.success(
        enrichment.approvalReset
          ? `${enrichment.notice} Validation précédente réinitialisée.`
          : enrichment.notice
      );
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : "Erreur lors de l'enrichissement FreeNewsApi."
      );
    }
  };

  const handleAcknowledgeHistoricalDateWarning = (targetStoryId: string, warningText: string) => {
    const cleanWarning = String(warningText || "").trim();
    if (!cleanWarning) return;

    const currentTabs = getLatestTabsSnapshot();
    const targetIdx = findTabIndexByTarget(currentTabs, targetStoryId);
    if (targetIdx < 0) return;

    const nextTabs = currentTabs.map((tabItem, idx) => {
      if (idx !== targetIdx) return tabItem;
      const existing = Array.isArray(tabItem.verifiedHistoricalDateWarnings)
        ? tabItem.verifiedHistoricalDateWarnings
        : [];
      if (existing.some((item) => item.warning === cleanWarning)) {
        return tabItem;
      }
      return {
        ...tabItem,
        verifiedHistoricalDateWarnings: [
          ...existing,
          {
            warning: cleanWarning,
            acknowledgedAt: new Date().toISOString(),
            acknowledgedBy: "Rédaction",
          },
        ],
      };
    });

    if (generationId) {
      pendingSaveRef.current = { id: generationId, tabs: nextTabs };
      flushPendingSave();
    }
    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
    message.success("Date historique confirmée et enregistrée dans la trace éditoriale.");
  };

  const handleChangeStoryFormatMode = async (
    targetStoryId: string,
    targetMode: HybridEditorialFormatMode,
    action: "preference_only" | "restructure"
  ) => {
    const currentTabs = getLatestTabsSnapshot();
    const targetIdx = findTabIndexByTarget(currentTabs, targetStoryId);
    if (targetIdx < 0) return;

    const targetTab = currentTabs[targetIdx];
    let updatedTab: Tab;

    if (action === "preference_only") {
      updatedTab = applyFormatModePreferenceOnly(targetTab, targetMode);
    } else {
      const teaseStoryTitle =
        edition?.isDailyEdition && targetIdx === 0 && currentTabs.length >= 2
          ? currentTabs[currentTabs.length - 1]?.manuscript?.meta?.title
          : undefined;
      updatedTab = await regenerateTabScriptForFormat(targetTab, targetMode, {
        confirmOverwriteManualEdits: true,
        teaseStoryTitle,
      });
    }

    const latestTabs = getLatestTabsSnapshot();
    const latestIdx = findTabIndexByTarget(latestTabs, targetStoryId);
    const applyIdx = latestIdx >= 0 ? latestIdx : targetIdx;
    const nextTabs = latestTabs.map((tabItem, idx) =>
      idx === applyIdx ? updatedTab : tabItem
    );

    if (generationId) {
      if (action === "restructure") {
        const existing = getGeneration(generationId);
        if (existing) {
          existing.data = nextTabs;
          existing.editorialStatus = evaluateEditionGate(
            nextTabs,
            config?.config
          ).derivedEditorialStatus;
          saveGeneration(existing);
        } else {
          pendingSaveRef.current = { id: generationId, tabs: nextTabs };
          flushPendingSave();
        }
      } else {
        pendingSaveRef.current = { id: generationId, tabs: nextTabs };
        flushPendingSave();
      }
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);

    const appliedLabel =
      (updatedTab.appliedStoryFormat || updatedTab.manuscript?.meta?.appliedStoryFormat) === "EXPLAINER"
        ? "Décryptage (EXPLAINER)"
        : "Brève JT (DAILY_NEWS)";
    if (action === "preference_only") {
      message.success(`Mode éditorial défini sur ${targetMode} (script conservé).`);
    } else {
      message.success(
        `Script restructuré en ${appliedLabel} (${updatedTab.manuscript.segments.length} séquences).`
      );
    }
  };

  const handleChangeStylePreset = (nextPreset: EditorialStylePresetId) => {
    if (!config?.config) return;
    const tokens = editorialStylePresets[nextPreset];
    const nextConfig = applyEditorialStylePresetToConfig(config.config, nextPreset);
    setConfig({
      projectId: config.projectId,
      config: nextConfig,
    });
    form.setFieldValue("config", nextConfig);
    if (generationId) {
      const existing = getGeneration(generationId);
      if (existing) {
        saveGeneration({
          ...existing,
          config: nextConfig,
        });
      }
    }
    message.success(`Style visuel défini sur « ${tokens.shortLabel} ».`);
  };

  const handleExportBackup = () => {
    if (!generationId) return;
    try {
      flushPendingSave();
      const rawJson = exportGenerationBackup(generationId);
      const blob = new Blob([rawJson], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      a.href = url;
      a.download = `sauvegarde-${generationId}-${stamp}.json`;
      a.click();
      URL.revokeObjectURL(url);
      message.success("Sauvegarde JSON du projet téléchargée.");
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : "Impossible d'exporter la sauvegarde JSON."
      );
    }
  };

  const handleImportBackupFile = async (file: File) => {
    try {
      const rawJson = await file.text();
      const imported = importGenerationBackupJson(rawJson);
      const normalizedTabs = ensureUniqueTabStoryIds(imported.data || []);

      loadedTargetIdRef.current = imported.id;
      setConfig({ projectId: imported.projectId, config: imported.config });
      setTabs(normalizedTabs);
      setCurrentTabIndex(0);
      setSelectedProject(imported.project);
      setEdition(imported.edition);
      setGenerationId(imported.id);
      setSelectedTabKey(normalizedTabs[0] ? getTabStoryId(normalizedTabs[0], 0) : undefined);

      form.setFieldsValue({
        tabs: normalizedTabs,
        config: imported.config,
      });

      window.history.pushState({}, "", `/${encodeURIComponent(imported.id)}`);
      message.success(`Sauvegarde importée : ${imported.project.name}`);
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : "Fichier de sauvegarde JSON invalide."
      );
    }
  };

  const handleSaveChanges = () => {
    if (!generationId) return;
    flushPendingSave();
    const latestTabs = ((form.getFieldsValue(true)?.tabs || tabs) as Tab[]) || [];
    const updated = updateSavedProject(generationId, {
      data: latestTabs,
      config: config?.config,
    });
    if (updated) {
      setTabs(updated.data);
      setSelectedProject(updated.project);
      setEdition(updated.edition);
      setConfig({ projectId: updated.projectId, config: updated.config });
      form.setFieldsValue({
        tabs: updated.data,
        config: updated.config,
      });
      message.success(fr.editor.changesSaved);
    } else {
      message.error("Impossible d'enregistrer les modifications sur ce projet.");
    }
  };

  const handleShare = () => {
    navigator.clipboard.writeText(window.location.href);
    message.success(fr.navigation.shareSuccess);
  };

  if (loadingGeneration || !config) {
    return (
      <Flex vertical align="center" justify="center" className="p-16 min-h-[60vh] gap-4">
        {loadError ? (
          <Alert
            type="error"
            title="Erreur de chargement du sujet"
            description={loadError}
            action={
              <Button type="primary" onClick={onNavigateHome}>
                {fr.navigation.home}
              </Button>
            }
          />
        ) : (
          <Flex vertical align="center" gap="middle">
            <Spin size="large" />
            <Typography.Text className="text-gray-500">
              Chargement du sujet vidéo d&apos;actualité...
            </Typography.Text>
          </Flex>
        )}
      </Flex>
    );
  }

  const isMultiStoryWorkspace = tabs.length > 1 || Boolean(edition?.isDailyEdition);
  const reapprovalSummary = pendingExportReturn
    ? summarizeEditionExportBlockers({
        tabs,
        productionContext: config?.config,
      })
    : null;

  return (
    <Form
      preserve
      initialValues={{ tabs, config: config.config }}
      layout="vertical"
      form={form}
      onValuesChange={(changedValues, allValues) => {
        const fullTabs = (form.getFieldsValue(true)?.tabs || allValues.tabs) as
          | Tab[]
          | undefined;
        if (fullTabs) {
          let nextTabs = fullTabs;
          if (Array.isArray(changedValues?.tabs)) {
            let cleared = false;
            nextTabs = fullTabs.map((tabItem, tIdx) => {
              const changedSegs = changedValues.tabs?.[tIdx]?.manuscript?.segments;
              if (!Array.isArray(changedSegs) || !tabItem?.manuscript?.segments) {
                return tabItem;
              }
              let tabCleared = false;
              const nextSegs = tabItem.manuscript.segments.map((seg, sIdx) => {
                const ch = changedSegs[sIdx];
                if (
                  ch &&
                  (ch.text !== undefined || ch.texts !== undefined) &&
                  (seg.audioDuration !== undefined || seg.audioAlignment !== undefined)
                ) {
                  cleared = true;
                  tabCleared = true;
                  form.setFieldValue(
                    ["tabs", tIdx, "manuscript", "segments", sIdx, "audioDuration"],
                    undefined
                  );
                  form.setFieldValue(
                    ["tabs", tIdx, "manuscript", "segments", sIdx, "audioAlignment"],
                    undefined
                  );
                  return invalidateSegmentAudioDuration(seg);
                }
                return seg;
              });
              return tabCleared
                ? {
                    ...tabItem,
                    manuscript: { ...tabItem.manuscript, segments: nextSegs },
                  }
                : tabItem;
            });
            if (!cleared) {
              nextTabs = fullTabs;
            }
          }
          setTabs(nextTabs);
        }
      }}
    >
      <div className="max-w-[1440px] mx-auto px-4 py-3">
        {/* Top Navbar */}
        <Flex
          justify="space-between"
          align="center"
          wrap="wrap"
          gap="small"
          className="py-2.5 mb-4 border-b border-gray-200 dark:border-gray-800"
        >
          <Flex align="center" gap="small" wrap="wrap" className="min-w-0">
            <Button
              type="text"
              icon={<ArrowLeftOutlined />}
              onClick={onNavigateHome}
              className="text-gray-500 hover:text-black"
            >
              {fr.navigation.home}
            </Button>
            <Typography.Title
              level={4}
              style={{ margin: 0, cursor: "pointer" }}
              onClick={onNavigateHome}
              className="font-bold tracking-tight text-blue-600 whitespace-nowrap shrink-0"
            >
              {fr.app.title}
            </Typography.Title>
            {edition?.isDailyEdition && (
              <Tag color="blue" className="!mr-0 hidden sm:inline-flex">
                Édition du jour · {tabs.length} sujet{tabs.length > 1 ? "s" : ""}
              </Tag>
            )}
          </Flex>

          <Flex gap="small" align="center" wrap="wrap">
            <input
              ref={importFileInputRef}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              style={{ display: "none" }}
              aria-hidden="true"
              tabIndex={-1}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) {
                  void handleImportBackupFile(file);
                }
              }}
            />
            <Tooltip title="Enregistrer toutes les modifications de script et configuration sur ce projet">
              <Button
                type="primary"
                icon={<SaveOutlined />}
                onClick={handleSaveChanges}
              >
                {fr.editor.saveChanges}
              </Button>
            </Tooltip>
            <Tooltip title="Exporter une sauvegarde JSON locale réimportable">
              <Button icon={<DownloadOutlined />} onClick={handleExportBackup}>
                Sauvegarde JSON
              </Button>
            </Tooltip>
            <Tooltip title="Importer une sauvegarde JSON de projet">
              <Button
                icon={<UploadOutlined />}
                onClick={() => importFileInputRef.current?.click()}
              >
                Importer JSON
              </Button>
            </Tooltip>
            <Tooltip title={fr.navigation.share}>
              <Button icon={<ShareAltOutlined />} onClick={handleShare}>
                {fr.navigation.share}
              </Button>
            </Tooltip>
            <Tooltip title="Moteurs locaux, options françaises et raccourcis clavier (Alt+S)">
              <Button
                icon={<SlidersOutlined />}
                onClick={() => setLocalSettingsOpen(true)}
                className="whitespace-nowrap shrink-0"
                data-testid="open-local-engines-settings"
              >
                Moteurs locaux
              </Button>
            </Tooltip>
            <Tooltip title={fr.cockpit.enableTooltip}>
              <label className="flex items-center gap-2 text-xs cursor-pointer whitespace-nowrap">
                <Switch
                  size="small"
                  checked={cockpitEnabled}
                  onChange={(checked) => setCockpitEnabled(checked)}
                />
                {fr.cockpit.enable}
              </label>
            </Tooltip>
            <Tooltip title={editTheme ? fr.navigation.backToSegments : fr.navigation.themeConfig}>

              <Button
                type={editTheme ? "primary" : "default"}
                icon={<SettingOutlined />}
                onClick={() => setEditTheme(!editTheme)}
                className="whitespace-nowrap shrink-0"
              >
                {editTheme ? fr.navigation.editingTheme : fr.navigation.themeConfig}
              </Button>
            </Tooltip>
          </Flex>
        </Flex>

        {storageFailure && !storageFailure.ok && (
          <Alert
            type="error"
            showIcon
            closable
            onClose={() => {
              clearLastStoragePersistenceStatus();
              setStorageFailure(null);
            }}
            title={
              storageFailure.isQuotaExceeded
                ? "Stockage navigateur saturé (QuotaExceededError)"
                : "Erreur de persistance locale (IndexedDB)"
            }
            description={`${storageFailure.message || ""} ${storageFailure.recommendedAction || ""}`.trim()}
            action={
              <Button size="small" type="primary" danger onClick={handleExportBackup}>
                Sauvegarde JSON
              </Button>
            }
            className="mb-4"
          />
        )}

        {persistenceState.mode !== "indexeddb" && !(storageFailure && !storageFailure.ok) && (
          <Alert
            type="warning"
            showIcon
            title={
              persistenceState.mode === "memory_only"
                ? "Mode mémoire uniquement — vos modifications ne survivront pas à la fermeture de l'onglet"
                : "Mode de stockage réduit (localStorage uniquement)"
            }
            description="IndexedDB n'est pas disponible dans ce navigateur. Exportez une sauvegarde JSON avant de fermer cet onglet."
            action={
              <Button size="small" onClick={handleExportBackup}>
                Sauvegarde JSON
              </Button>
            }
            className="mb-4"
          />
        )}

        {revocationNotice && (
          <Alert
            type="warning"
            showIcon
            closable
            onClose={() => setRevocationNotice(null)}
            title={fr.editorial.approvalInvalidatedOnEdit}
            description={revocationNotice}
            className="mb-4"
          />
        )}

        {reapprovalSummary && (
          <div
            data-testid="export-reapproval-banner"
            className={`mb-4 rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs ${
              reapprovalSummary.canExportCertified
                ? "border-emerald-300 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/30 text-emerald-950 dark:text-emerald-100"
                : "border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 text-amber-950 dark:text-amber-100"
            }`}
          >
            <div className="flex items-center gap-2 min-w-0 font-medium">
              {reapprovalSummary.canExportCertified ? (
                <CheckCircleFilled className="text-emerald-600 shrink-0" />
              ) : (
                <ClockCircleOutlined className="text-amber-600 shrink-0" />
              )}
              <span className="truncate">
                {reapprovalSummary.canExportCertified
                  ? "Tous les sujets sont validés — export certifié prêt."
                  : `Validation export : ${reapprovalSummary.blockers.length} verrou(x) restant(s).`}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              {!reapprovalSummary.canExportCertified && reapprovalSummary.blockers[0] && (
                <Button
                  size="small"
                  data-testid="next-export-blocker-btn"
                  onClick={() => {
                    const nextBlocker = reapprovalSummary.blockers[0];
                    handleJumpToBlocker({
                      storyId: nextBlocker.storyId,
                      segmentId: nextBlocker.segmentId,
                      actionTarget: nextBlocker.actionTarget,
                    });
                  }}
                >
                  {reapprovalSummary.blockers[0].actionLabel}
                </Button>
              )}
              <Button
                size="small"
                type="primary"
                icon={<DownloadOutlined />}
                data-testid="reopen-export-btn"
                onClick={handleReopenExportFromBanner}
              >
                Rouvrir l&apos;export
              </Button>
              <Button
                size="small"
                type="text"
                onClick={() => setPendingExportReturn(null)}
              >
                Fermer
              </Button>
            </div>
          </div>
        )}

        {cockpitEnabled && <CockpitStepper />}

        {/* Main Workspace Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: Player & Preview Output */}
          <div className="lg:col-span-5 w-full min-w-0 max-w-full overflow-hidden">
            <Form.Item noStyle shouldUpdate>
              {({ getFieldsValue }) => {
                const currentTabs = getFieldsValue(true).tabs || tabs;
                return (
                  <PreviewOutput
                    tabs={currentTabs}
                    cockpitEnabled={cockpitEnabled}
                    downloadOpen={exportModalOpen}
                    onDownloadOpenChange={setExportModalOpen}
                    onJumpToBlocker={handleJumpToBlocker}
                    onEnrichWithMultiSources={handleEnrichTabWithFreeNews}
                  />
                );
              }}
            </Form.Item>
          </div>

          {/* Right Column: Story Navigation + Article Tabs & Segment Editors OR Theme Config */}
          <div className="lg:col-span-7 w-full min-w-0 max-w-full overflow-hidden">
            {!editTheme ? (
              <div className="min-w-0 max-w-full">
                {isMultiStoryWorkspace && (
                  <EditionStoryNav
                    tabs={tabs}
                    activeStoryId={selectedTabKey}
                    edition={edition}
                    onSelectStory={handleSelectStory}
                    onMoveStory={handleMoveStory}
                  />
                )}

                <Form.List name={["tabs"]}>
                  {(tabItems) => (
                    <SortableTabs
                      allowAdd
                      onAdd={() => {
                        setHasOpenedArticleModal(true);
                        setOpenArticleModal(true);
                      }}
                      activeKey={selectedTabKey}
                      onChange={handleSelectStory}
                      onReorder={handleMoveStory}
                      items={tabItems.map((t, idx) => {
                        const tab: Tab | undefined =
                          form.getFieldValue(["tabs", t.name]) || tabs[t.name];
                        const uniqueId = getTabStoryId(tab, idx);
                        const title = tab?.manuscript?.meta?.title || `Article #${idx + 1}`;
                        const evaluation = tab
                          ? evaluateStoryReadiness(tab, idx, config?.config)
                          : null;

                        return {
                          key: uniqueId,
                          label: (
                            <span
                              className="max-w-[190px] sm:max-w-[240px] flex items-center gap-1.5 select-none text-xs font-semibold"
                              title={title}
                            >
                              {evaluation?.isReadyForExport ? (
                                <CheckCircleFilled className="text-emerald-600 shrink-0" />
                              ) : evaluation && !evaluation.hasValidScript ? (
                                <ExclamationCircleOutlined className="text-red-500 shrink-0" />
                              ) : (
                                <ClockCircleOutlined className="text-amber-500 shrink-0" />
                              )}
                              {isMultiStoryWorkspace && (
                                <span className="text-[11px] font-bold text-gray-500 shrink-0">
                                  #{idx + 1}
                                </span>
                              )}
                              <span className="truncate">{title}</span>
                            </span>
                          ),
                          children: tab ? (
                            <div data-story-id={uniqueId} className="space-y-4 min-w-0 max-w-full">
                              <div id="cockpit-sources">
                              <EditorialWorkspace
                                tab={tab}
                                storyOrder={isMultiStoryWorkspace ? idx + 1 : undefined}
                                totalStories={isMultiStoryWorkspace ? tabItems.length : undefined}
                                broadcastStyle={edition?.broadcastStyle}
                                defaultVoice={config?.config?.people?.default?.voice}
                                stylePreset={resolveEditorialStylePresetId(
                                  undefined,
                                  config?.config?.player
                                )}
                                onChangeStylePreset={handleChangeStylePreset}
                                onUpdateStatus={(newStatus, note, scriptSnapshot) =>
                                  handleUpdateEditorialStatus(
                                    uniqueId,
                                    newStatus,
                                    note,
                                    scriptSnapshot
                                  )
                                }
                                onUpdateEditorialBeats={(nextBeats) =>
                                  handleUpdateEditorialBeats(uniqueId, nextBeats)
                                }
                                onUpdateTabCustomAudio={(nextCustomAudio) =>
                                  handleUpdateTabCustomAudio(uniqueId, nextCustomAudio)
                                }
                                onSelectHookVariant={(variantText) =>
                                  handleSelectHookVariant(uniqueId, variantText)
                                }
                                onChangeTabVoice={(nextVoice) =>
                                  handleChangeTabVoice(uniqueId, nextVoice)
                                }
                                onInsertGdeltChart={(chartSpec) =>
                                  handleInsertGdeltChart(uniqueId, chartSpec)
                                }
                                onSaveYoutubeDossier={(dossier) =>
                                  handleSaveYoutubeDossier(uniqueId, dossier)
                                }
                                onGenerateCombinedScript={() =>
                                  handleGenerateCombinedScript(uniqueId)
                                }
                                onEnrichWithFreeNews={() =>
                                  handleEnrichTabWithFreeNews(uniqueId)
                                }
                                isGeneratingCombined={combinedGenerating}
                                onCancelCombinedScript={handleCancelCombinedScript}
                                combinedCancelNotice={combinedCancelNotice}
                                onDismissCombinedCancelNotice={() => setCombinedCancelNotice(null)}
                                onChangeStoryFormatMode={(targetMode, action) =>
                                  handleChangeStoryFormatMode(uniqueId, targetMode, action)
                                }
                                onAcknowledgeHistoricalDateWarning={(warning) =>
                                  handleAcknowledgeHistoricalDateWarning(uniqueId, warning)
                                }
                                isSplitView={isSplitView}
                                onToggleSplitView={() => setIsSplitView(!isSplitView)}
                              />
                              </div>
                              <div id="cockpit-script">
                              <SegmentList
                                index={t.name}
                                manuscript={tab.manuscript}
                              />
                              </div>
                            </div>
                          ) : null,
                          forceRender: true,
                        };
                      })}
                    />
                  )}
                </Form.List>
              </div>
            ) : (
              <Suspense
                fallback={
                  <div className="flex items-center justify-center py-12">
                    <Spin size="large" />
                  </div>
                }
              >
                <LazyEditConfig />
              </Suspense>
            )}
          </div>
        </div>
      </div>

      {(openArticleModal || hasOpenedArticleModal) && (
        <Suspense fallback={null}>
          <LazyAddFetchedArticle
            open={openArticleModal}
            setOpen={setOpenArticleModal}
            onChange={handleAddArticle}
          />
        </Suspense>
      )}
      {localSettingsOpen && (
        <Suspense fallback={null}>
          <LazyLocalEnginesSettingsModal
            open={localSettingsOpen}
            onClose={() => setLocalSettingsOpen(false)}
          />
        </Suspense>
      )}
    </Form>
  );
};

export default EditPage;
