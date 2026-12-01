import React, { FC, useEffect, useRef, useState } from "react";
import { Alert, Button, Flex, Form, Spin, Tag, Tooltip, Typography, message } from "antd";
import {
  ArrowLeftOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  SettingOutlined,
  ShareAltOutlined,
} from "@ant-design/icons";
import { Tab, useGlobalState } from "@/state/globalState";
import { EditorialBeats, EditorialStatus } from "@/types";
import PreviewOutput from "./Preview/PreviewOutput";
import SortableTabs from "../SortableTabs";
import SegmentList from "./SegmentList";
import EditConfig from "./EditConfig";
import AddFetchedArticle from "./AddFetchedArticle";
import EditorialWorkspace from "./EditorialWorkspace";
import EditionStoryNav from "./EditionStoryNav";
import {
  applyTabEditorialStatus,
  findTabIndexByTarget,
  getGeneration,
  revalidateApprovedTabs,
  saveGeneration,
  updateGenerationData,
} from "@/lib/storage";
import { ensureUniqueTabStoryIds, getTabStoryId } from "@/lib/scriptFingerprint";
import { evaluateEditionGate, evaluateStoryReadiness } from "@/lib/editorialGate";
import { fr } from "@/lib/i18n";

interface Props {
  generationParamId?: string;
  onNavigateHome?: () => void;
}

export const EditPage: FC<Props> = ({ generationParamId, onNavigateHome }) => {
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
  const [loadingGeneration, setLoadingGeneration] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSplitView, setIsSplitView] = useState(false);

  const loadedTargetIdRef = useRef<string | null>(null);
  const [form] = Form.useForm();

  useEffect(() => {
    const targetId = generationParamId || generationId || "arctic-climate-summit";
    if (loadedTargetIdRef.current === targetId && tabs.length > 0 && config) {
      setLoadingGeneration(false);
      return;
    }

    setLoadingGeneration(true);
    setLoadError(null);

    try {
      const record = getGeneration(targetId);
      if (!record) {
        loadedTargetIdRef.current = null;
        setLoadError("Projet ou sujet vidéo introuvable.");
        setLoadingGeneration(false);
        return;
      }

      const normalizedTabs = ensureUniqueTabStoryIds(record.data || []);
      const { tabs: validatedTabs, invalidatedStories } = revalidateApprovedTabs(normalizedTabs);

      if (invalidatedStories.length > 0) {
        record.data = validatedTabs;
        record.editorialStatus = evaluateEditionGate(validatedTabs).derivedEditorialStatus;
        saveGeneration(record);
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
      setLoadError(err instanceof Error ? err.message : "Erreur de chargement du sujet vidéo");
    } finally {
      setLoadingGeneration(false);
    }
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

  // Auto-save & per-tab approval invalidation whenever tabs change
  useEffect(() => {
    if (!generationId || loadedTargetIdRef.current !== generationId || tabs.length === 0) {
      return;
    }

    const normalizedTabs = ensureUniqueTabStoryIds(tabs);
    const { tabs: revalidatedTabs, invalidatedStories } = revalidateApprovedTabs(normalizedTabs);

    if (invalidatedStories.length > 0) {
      const firstInvalid = invalidatedStories[0];
      const prefix =
        revalidatedTabs.length > 1
          ? `Sujet #${firstInvalid.index + 1} (« ${firstInvalid.title} »)`
          : `« ${firstInvalid.title} »`;
      message.warning(`${prefix} : ${fr.editorial.approvalInvalidatedOnEdit}`);

      invalidatedStories.forEach((story) => {
        const updatedTab = revalidatedTabs[story.index];
        if (updatedTab) {
          form.setFieldValue(["tabs", story.index, "editorialStatus"], updatedTab.editorialStatus);
          form.setFieldValue(["tabs", story.index, "approvedFingerprint"], updatedTab.approvedFingerprint);
          form.setFieldValue(["tabs", story.index, "approvedAt"], updatedTab.approvedAt);
          form.setFieldValue(["tabs", story.index, "revisions"], updatedTab.revisions);
        }
      });

      setTabs(revalidatedTabs);
      updateGenerationData(generationId, revalidatedTabs);
      return;
    }

    updateGenerationData(generationId, revalidatedTabs);
  }, [tabs, generationId, setTabs, form]);

  // Keep AntD Form timing fields in sync when PreviewOutput / DownloadModal persist audioDuration
  useEffect(() => {
    if (!tabs || tabs.length === 0) return;
    tabs.forEach((tabItem, tIdx) => {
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
      scriptSnapshot
    );

    if (generationId) {
      const existing = getGeneration(generationId);
      if (existing) {
        existing.data = nextTabs;
        existing.editorialStatus = evaluateEditionGate(nextTabs).derivedEditorialStatus;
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
      updateGenerationData(generationId, nextTabs);
    }

    form.setFieldValue("tabs", nextTabs);
    setTabs(nextTabs);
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
                  seg.audioDuration !== undefined
                ) {
                  cleared = true;
                  tabCleared = true;
                  form.setFieldValue(
                    ["tabs", tIdx, "manuscript", "segments", sIdx, "audioDuration"],
                    undefined
                  );
                  return { ...seg, audioDuration: undefined };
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
          className="py-2.5 mb-4 border-b border-gray-200 dark:border-gray-800"
        >
          <Flex align="center" gap="middle">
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
              className="font-bold tracking-tight text-blue-600"
            >
              {fr.app.title}
            </Typography.Title>
            {edition?.isDailyEdition && (
              <Tag color="blue" className="!mr-0 hidden sm:inline-flex">
                Édition du jour · {tabs.length} sujet{tabs.length > 1 ? "s" : ""}
              </Tag>
            )}
          </Flex>

          <Flex gap="small" align="center">
            <Tooltip title={fr.navigation.share}>
              <Button icon={<ShareAltOutlined />} onClick={handleShare}>
                {fr.navigation.share}
              </Button>
            </Tooltip>
            <Tooltip title={editTheme ? fr.navigation.backToSegments : fr.navigation.themeConfig}>
              <Button
                type={editTheme ? "primary" : "default"}
                icon={<SettingOutlined />}
                onClick={() => setEditTheme(!editTheme)}
              >
                {editTheme ? fr.navigation.editingTheme : fr.navigation.themeConfig}
              </Button>
            </Tooltip>
          </Flex>
        </Flex>

        {/* Main Workspace Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: Player & Preview Output */}
          <div className="lg:col-span-5 w-full">
            <Form.Item noStyle shouldUpdate>
              {({ getFieldsValue }) => {
                const currentTabs = getFieldsValue(true).tabs || tabs;
                return <PreviewOutput tabs={currentTabs} />;
              }}
            </Form.Item>
          </div>

          {/* Right Column: Story Navigation + Article Tabs & Segment Editors OR Theme Config */}
          <div className="lg:col-span-7 w-full">
            {!editTheme ? (
              <div>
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
                      onAdd={() => setOpenArticleModal(true)}
                      activeKey={selectedTabKey}
                      onChange={handleSelectStory}
                      onReorder={handleMoveStory}
                      items={tabItems.map((t, idx) => {
                        const tab: Tab | undefined =
                          form.getFieldValue(["tabs", t.name]) || tabs[t.name];
                        const uniqueId = getTabStoryId(tab, idx);
                        const title = tab?.manuscript?.meta?.title || `Article #${idx + 1}`;
                        const evaluation = tab ? evaluateStoryReadiness(tab, idx) : null;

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
                            <div className="space-y-4">
                              <EditorialWorkspace
                                tab={tab}
                                storyOrder={isMultiStoryWorkspace ? idx + 1 : undefined}
                                totalStories={isMultiStoryWorkspace ? tabItems.length : undefined}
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
                                isSplitView={isSplitView}
                                onToggleSplitView={() => setIsSplitView(!isSplitView)}
                              />
                              <SegmentList
                                index={t.name}
                                manuscript={tab.manuscript}
                              />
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
              <EditConfig />
            )}
          </div>
        </div>
      </div>

      <AddFetchedArticle
        open={openArticleModal}
        setOpen={setOpenArticleModal}
        onChange={handleAddArticle}
      />
    </Form>
  );
};

export default EditPage;
