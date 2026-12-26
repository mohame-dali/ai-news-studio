import React, { FC, useEffect, useRef, useState } from "react";
import { Bars3Icon } from "@heroicons/react/20/solid";
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Flex,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Tooltip,
} from "antd";
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  CloseOutlined,
  CopyOutlined,
  DeleteOutlined,
  ExclamationCircleOutlined,
  PictureOutlined,
  PlusOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { cameraMovements, moods, textPlacements } from "@/lib/constants";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import MediaAsset from "./MediaAsset";
import SceneConfigPanel from "./SceneConfigPanel";
import SegmentVisualIntelligencePanel from "./SegmentVisualIntelligencePanel";
import AudioRecorder from "../AudioRecorder/AudioRecorder";
import { fr } from "@/lib/i18n";
import CockpitStaleBadge from "./CockpitStaleBadge";
import type { StaleInfo } from "@/lib/cockpitStale";
import { AiImageCandidate, AiVisualStatus, MediaAssetType, SegmentType, Tab } from "@/types";
import { useGlobalState } from "@/state/globalState";
import {
  applySegmentAiVisualReview,
  applySegmentLicenseCertification,
  evaluateSegmentMediaRights,
} from "@/lib/renderedMedia";
import {
  applyValidatedReplacementMediaToSegment,
  planVisualControlActionConfirmation,
} from "@/lib/editorialVisualControl";
import {
  invalidateSegmentAudioDuration,
  updateSegmentNarrationText,
} from "@/lib/manuscriptProcessor";
import { verifyCachedAiMediaSidecar } from "@/services/mediaService";
import { saveRightsAuditRecord } from "@/lib/indexedDbStorage";
import { updateGenerationData } from "@/lib/storage";
import { buildAppliedVideoSegmentUpdate } from "@/lib/videoModalUtils";
import {
  hydrateSegmentBroll,
  removeSubBeatAssetOnSegment,
  segmentNeedsBrollHydration,
  selectSubBeatAssetOnSegment,
} from "@/lib/sceneVideoHydration";

interface SegmentProps {
  id: string | number;
  position: number;
  onDuplicate: () => void;
  onRemove: () => void;
  onAdd: () => void;
  manuscriptIndex: number;
  // Fraîcheur cockpit (contrat StaleInfo) : badge « À actualiser ».
  staleInfo?: StaleInfo | null;
}

const HiddenFormField: FC = () => null;

export const Segment: FC<SegmentProps> = ({
  id,
  manuscriptIndex,
  position,
  onAdd,
  onDuplicate,
  onRemove,
  staleInfo,
}) => {
  const { message } = App.useApp();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: String(id) });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    width: "100%",
  };

  const { setTabs, generationId } = useGlobalState();
  const form = Form.useFormInstance();
  const allMedia =
    form?.getFieldValue(["tabs", manuscriptIndex, "manuscript", "media"]) || [];

  const watchedTab = form?.getFieldValue(["tabs", manuscriptIndex]) as Tab | undefined;
  const watchedSegment = Form.useWatch(
    ["tabs", manuscriptIndex, "manuscript", "segments", position],
    form
  ) as SegmentType | undefined;

  const watchedText = watchedSegment?.text;
  const watchedGraphicMode = watchedSegment?.graphicMode;
  const watchedScene = watchedSegment?.scene;

  const [mediaModalOpen, setMediaModalOpen] = useState(false);
  const [replaceInitialQuery, setReplaceInitialQuery] = useState<string | undefined>(undefined);
  const [brollLoading, setBrollLoading] = useState(false);
  const autoHydratedKeysRef = useRef<Set<string>>(new Set());
  const [pendingMediaChange, setPendingMediaChange] = useState<{
    nextMedia: MediaAssetType | undefined;
    reasons: string[];
  } | null>(null);

  const syncSegmentUpdate = (nextSegment: SegmentType) => {
    form.setFieldValue(
      ["tabs", manuscriptIndex, "manuscript", "segments", position],
      nextSegment
    );
    const latestTabs = form.getFieldValue("tabs") as Tab[] | undefined;
    if (Array.isArray(latestTabs)) {
      setTabs([...latestTabs]);
    }
  };

  useEffect(() => {
    if (!watchedSegment) return;
    if (watchedTab?.editorialStatus === "approved") return;
    if (!segmentNeedsBrollHydration(watchedSegment)) return;
    if (watchedSegment.visualControl?.manualSceneProtected) return;
    const sceneType = watchedSegment.scene?.type;
    if (
      sceneType &&
      sceneType !== "kinetic-type" &&
      sceneType !== "actu-direct"
    ) {
      return;
    }

    const tabKey =
      watchedTab?.projectId ||
      watchedTab?.storyId ||
      watchedTab?.manuscript?.meta?.uniqueId ||
      `tab-${manuscriptIndex}`;
    const hydrationKey = `${tabKey}:${String(watchedSegment.id || position)}`;
    if (autoHydratedKeysRef.current.has(hydrationKey)) return;
    autoHydratedKeysRef.current.add(hydrationKey);

    let cancelled = false;
    setBrollLoading(true);
    void hydrateSegmentBroll({
      segment: watchedSegment,
      tab: watchedTab,
    })
      .then((res) => {
        if (cancelled || !res.hydrated) return;
        const latestTab = form.getFieldValue([
          "tabs",
          manuscriptIndex,
        ]) as Tab | undefined;
        if (latestTab?.editorialStatus === "approved") return;
        const latestSegment = form.getFieldValue([
          "tabs",
          manuscriptIndex,
          "manuscript",
          "segments",
          position,
        ]) as SegmentType | undefined;
        if (!latestSegment || !segmentNeedsBrollHydration(latestSegment)) {
          return;
        }
        const applied = hydrateWithFallbackPreserve(latestSegment, res.segment);
        syncSegmentUpdate(applied);
      })
      .catch(() => {
        // Keep silent on background auto-hydration errors; user can retry manually.
      })
      .finally(() => {
        if (!cancelled) setBrollLoading(false);
      });

    return () => {
      cancelled = true;
      setBrollLoading(false);
    };
  }, [
    form,
    manuscriptIndex,
    position,
    watchedSegment?.id,
    watchedSegment?.mainMedia,
    watchedSegment?.subBeatAssets,
    watchedTab?.editorialStatus,
    watchedTab?.projectId,
    watchedTab?.storyId,
  ]);

  function hydrateWithFallbackPreserve(
    latestSegment: SegmentType,
    hydratedSegment: SegmentType
  ): SegmentType {
    return {
      ...latestSegment,
      subBeatAssets: hydratedSegment.subBeatAssets,
      mainMedia: hydratedSegment.mainMedia,
      images: hydratedSegment.images,
      scene: hydratedSegment.scene,
      graphicMode: hydratedSegment.graphicMode,
      licenseValidated: hydratedSegment.licenseValidated,
      rightsAudit: hydratedSegment.rightsAudit,
    };
  }

  const handleManualBrollSearch = async () => {
    const currentTab =
      (form.getFieldValue(["tabs", manuscriptIndex]) as Tab | undefined) ||
      watchedTab;
    const baseSegment =
      (form.getFieldValue([
        "tabs",
        manuscriptIndex,
        "manuscript",
        "segments",
        position,
      ]) as SegmentType | undefined) || watchedSegment;
    if (!baseSegment) return;

    setBrollLoading(true);
    try {
      const res = await hydrateSegmentBroll({
        segment: baseSegment,
        tab: currentTab,
        force: true,
      });
      if (!res.hydrated) {
        message.info("Aucun extrait vidéo libre de droits trouvé pour cette scène.");
        return;
      }

      const plan = planVisualControlActionConfirmation({
        tab: currentTab,
        segment: baseSegment,
        action: "select_alternative_media",
      });
      if (plan.approvalWillReset) {
        const latestSeg = {
          ...baseSegment,
          subBeatAssets: res.segment.subBeatAssets,
        };
        syncSegmentUpdate(latestSeg);
        setPendingMediaChange({
          nextMedia: res.segment.mainMedia,
          reasons: plan.reasons,
        });
        return;
      }

      syncSegmentUpdate(res.segment);
      const videoCount = (res.assets || []).filter(
        (a) => a.mediaType === "video"
      ).length;
      message.success(
        videoCount > 0
          ? `${res.assets.length} média(s) B-Roll activé(s) (${videoCount} vidéo${videoCount > 1 ? "s" : ""}).`
          : `${res.assets.length} visuel(s) documentaire(s) activé(s).`
      );
    } catch {
      message.error("Erreur lors de la recherche d'extraits vidéo B-Roll.");
    } finally {
      setBrollLoading(false);
    }
  };

  const rightsEvaluation = watchedSegment
    ? evaluateSegmentMediaRights(watchedSegment, {
        tabIndex: manuscriptIndex,
        segmentIndex: position,
      })
    : null;

  const statusTag = (() => {
    if (rightsEvaluation?.isAiReconstruction) {
      if (rightsEvaluation.aiVisualStatus === "approved" && !rightsEvaluation.isBlocked) {
        return { color: "success" as const, label: fr.editorial.aiVisualStatus.approved };
      }
      if (rightsEvaluation.aiVisualStatus === "rejected") {
        return { color: "error" as const, label: fr.editorial.aiVisualStatus.rejected };
      }
      return { color: "warning" as const, label: fr.editorial.aiVisualStatus.pending_review };
    }
    switch (rightsEvaluation?.status) {
      case "licensed":
        return { color: "success" as const, label: "Licence certifiée" };
      case "pendingValidation":
        return { color: "warning" as const, label: "Validation requise" };
      case "unlicensed":
        return { color: "error" as const, label: "Licence inconnue" };
      case "unused":
      default:
        return { color: "default" as const, label: "Non requis (Scène / Interne)" };
    }
  })();

  const handleAiVisualReview = async (nextStatus: AiVisualStatus) => {
    let baseSegment =
      (form.getFieldValue([
        "tabs",
        manuscriptIndex,
        "manuscript",
        "segments",
        position,
      ]) as SegmentType | undefined) || watchedSegment;
    if (!baseSegment) return;

    if (
      nextStatus === "approved" &&
      baseSegment.mainMedia &&
      "provenanceSidecarUrl" in baseSegment.mainMedia &&
      baseSegment.mainMedia.provenanceSidecarUrl
    ) {
      const sidecarCheck = await verifyCachedAiMediaSidecar(
        baseSegment.mainMedia.provenanceSidecarUrl,
        "imageSha256" in baseSegment.mainMedia ? baseSegment.mainMedia.imageSha256 : undefined
      );
      if (!sidecarCheck.ok || !sidecarCheck.imageSha256) {
        message.error(
          sidecarCheck.error ||
            "Vérification du sidecar .meta.json requise avant d'approuver ce visuel IA."
        );
        return;
      }
      baseSegment = {
        ...baseSegment,
        mainMedia: {
          ...baseSegment.mainMedia,
          imageSha256:
            "imageSha256" in baseSegment.mainMedia && baseSegment.mainMedia.imageSha256
              ? baseSegment.mainMedia.imageSha256
              : sidecarCheck.imageSha256,
          sidecarImageSha256: sidecarCheck.imageSha256,
        },
      };
    }

    const result = applySegmentAiVisualReview(baseSegment, nextStatus);
    if (!result.ok) {
      message.error(result.error || "Impossible de mettre à jour la validation IA.");
      return;
    }
    syncSegmentUpdate(result.segment);
    if (nextStatus === "approved") {
      message.success(fr.editorial.aiVisualStatus.approved);
    } else if (nextStatus === "rejected") {
      message.warning(fr.editorial.aiVisualStatus.rejected);
    } else {
      message.info(fr.editorial.aiVisualStatus.pending_review);
    }
  };

  const handleToggleLicense = (checked: boolean) => {
    const baseSegment =
      (form.getFieldValue([
        "tabs",
        manuscriptIndex,
        "manuscript",
        "segments",
        position,
      ]) as SegmentType | undefined) || watchedSegment;
    if (!baseSegment) return;

    const result = applySegmentLicenseCertification(baseSegment, checked);
    if (!result.ok) {
      message.error(result.error || "Impossible de certifier ce média.");
      syncSegmentUpdate(result.segment);
      return;
    }

    syncSegmentUpdate(result.segment);
    if (checked) {
      if (result.segment.rightsAudit) {
        const currentTab = form.getFieldValue(["tabs", manuscriptIndex]) as Tab | undefined;
        void saveRightsAuditRecord(result.segment.rightsAudit, {
          storyId: currentTab?.storyId || currentTab?.projectId,
          segmentId: String(baseSegment.id),
        });
      }
      message.success("Licence du média actif certifiée et horodatée.");
    } else {
      message.info("Certification du média actif retirée.");
    }
  };

  return (
    <div ref={setNodeRef} style={style} id={`segment-${String(id)}`}>
      <Card
        className="w-full shadow-xs hover:shadow-md transition-shadow"
        styles={{ body: { paddingBottom: 12, paddingTop: 16 } }}
      >
        <Flex align="start" gap="middle" justify="space-between" className="flex-col sm:flex-row min-w-0">
          {/* Drag Handle + Media Thumbnail header row on mobile */}
          <div className="flex items-start gap-2 w-full sm:w-auto shrink-0">
            {/* Drag Handle */}
            <div
              className="cursor-move p-2 mt-2 text-gray-400 hover:text-gray-700 flex items-center justify-center rounded hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors shrink-0"
              {...attributes}
              {...listeners}
              title={fr.editor.dragHandleTooltip}
            >
              <Bars3Icon className="w-5 h-5" aria-hidden="true" />
            </div>
            <CockpitStaleBadge staleInfo={staleInfo} />

            {/* Media Thumbnail & Picker */}
            <div className="flex-1 min-w-0 max-w-[200px] sm:flex-none sm:w-[170px] shrink-0">
            <Form.Item name={[position, "id"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "mainMedia"]} hidden>
              <Input />
            </Form.Item>
            <Form.Item name={[position, "subBeatAssets"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "audioDuration"]} hidden>
              <Input />
            </Form.Item>
            <Form.Item name={[position, "audioAlignment"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "start"]} hidden>
              <Input />
            </Form.Item>
            <Form.Item name={[position, "end"]} hidden>
              <Input />
            </Form.Item>
            <Form.Item name={[position, "customAudio"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "aiCandidates"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "imageBrief"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "visualRequirement"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "visualControl"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "rightsAudit"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "rightsAuditHistory"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "blurRegions"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "texts"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item name={[position, "sourceFactIds"]} hidden>
              <HiddenFormField />
            </Form.Item>
            <Form.Item
              name={[position, "licenseValidated"]}
              valuePropName="checked"
              hidden
            >
              <Switch />
            </Form.Item>
            <MediaAsset
              value={watchedSegment?.mainMedia}
              allMedia={allMedia}
              segment={watchedSegment}
              tab={watchedTab}
              externalOpen={mediaModalOpen}
              onExternalOpenChange={(open) => {
                setMediaModalOpen(open);
                if (!open) setReplaceInitialQuery(undefined);
              }}
              initialSearchQuery={replaceInitialQuery}
              onUpdateAiCandidates={(nextCandidates: AiImageCandidate[]) => {
                const baseSegment =
                  (form.getFieldValue([
                    "tabs",
                    manuscriptIndex,
                    "manuscript",
                    "segments",
                    position,
                  ]) as SegmentType | undefined) || watchedSegment;
                if (!baseSegment) return;
                syncSegmentUpdate({
                  ...baseSegment,
                  aiCandidates: nextCandidates,
                });
              }}
              onChange={(nextMedia, updatedSubBeatAssets) => {
                const currentTab =
                  (form.getFieldValue(["tabs", manuscriptIndex]) as Tab | undefined) || watchedTab;
                const baseSegment =
                  (form.getFieldValue([
                    "tabs",
                    manuscriptIndex,
                    "manuscript",
                    "segments",
                    position,
                  ]) as SegmentType | undefined) || watchedSegment;
                if (!baseSegment) return;
                const plan = planVisualControlActionConfirmation({
                  tab: currentTab,
                  segment: baseSegment,
                  action: "select_alternative_media",
                });
                if (plan.approvalWillReset) {
                  setPendingMediaChange({
                    nextMedia,
                    reasons: plan.reasons,
                  });
                  return;
                }
                if (nextMedia?.type === "video") {
                  const appliedVideo = buildAppliedVideoSegmentUpdate({
                    segment: baseSegment,
                    videoPayload: nextMedia,
                    subBeatAssets: updatedSubBeatAssets,
                    tab: currentTab,
                  });
                  syncSegmentUpdate(appliedVideo.segment);
                  const latestTabs = form.getFieldValue("tabs") as Tab[] | undefined;
                  if (generationId && Array.isArray(latestTabs)) {
                    updateGenerationData(generationId, latestTabs);
                  }
                  if (appliedVideo.missingSourceOrLicense) {
                    message.warning(
                      "Extrait vidéo appliqué, mais la source ou la licence est manquante pour certifier la Carte de Droits (P0-A)."
                    );
                  } else {
                    message.success("Extrait vidéo appliqué et prévisualisation actualisée.");
                  }
                  return;
                }
                const applied = applyValidatedReplacementMediaToSegment(
                  baseSegment,
                  currentTab,
                  nextMedia,
                  { confirmed: true }
                );
                syncSegmentUpdate(applied.segment);
                const latestTabs = form.getFieldValue("tabs") as Tab[] | undefined;
                if (generationId && Array.isArray(latestTabs)) {
                  updateGenerationData(generationId, latestTabs);
                }
              }}
            />
            </div>
          </div>

          {/* Content & Settings */}
          <Flex vertical flex="auto" className="min-w-0 w-full">
            <Form.Item className="mb-2">
              <Form.Item noStyle name={[position, "text"]}>
                <Input.TextArea
                  rows={3}
                  placeholder={fr.editor.textPlaceholder}
                  className="font-medium"
                  onChange={(e) => {
                    const nextText = e.target.value;
                    const baseSegment =
                      (form.getFieldValue([
                        "tabs",
                        manuscriptIndex,
                        "manuscript",
                        "segments",
                        position,
                      ]) as SegmentType | undefined) || watchedSegment;
                    form.setFieldValue(
                      [
                        "tabs",
                        manuscriptIndex,
                        "manuscript",
                        "segments",
                        position,
                        "audioDuration",
                      ],
                      undefined
                    );
                    form.setFieldValue(
                      [
                        "tabs",
                        manuscriptIndex,
                        "manuscript",
                        "segments",
                        position,
                        "audioAlignment",
                      ],
                      undefined
                    );
                    if (baseSegment) {
                      const updated = updateSegmentNarrationText(baseSegment, nextText);
                      if (updated.texts) {
                        form.setFieldValue(
                          [
                            "tabs",
                            manuscriptIndex,
                            "manuscript",
                            "segments",
                            position,
                            "texts",
                          ],
                          updated.texts
                        );
                      }
                    }
                  }}
                />
              </Form.Item>
              <div className="mt-1 text-[11px] text-gray-500">
                {fr.editor.pronunciationHint}
              </div>
            </Form.Item>

            <Row gutter={[12, 12]}>
              <Col xs={24} sm={8} key="mood">
                <Form.Item
                  label={fr.editor.moodLabel}
                  name={[position, "mood"]}
                  className="mb-2"
                >
                  <Select
                    options={moods.map((m) => ({
                      value: m.id,
                      label: m.name,
                    }))}
                  />
                </Form.Item>
              </Col>

              <Col xs={24} sm={8} key="style">
                <Form.Item
                  label={fr.editor.placementLabel}
                  name={[position, "style"]}
                  className="mb-2"
                >
                  <Select
                    options={textPlacements.map((t) => ({
                      value: t.id,
                      label: t.name,
                    }))}
                  />
                </Form.Item>
              </Col>

              <Col xs={24} sm={8} key="camera">
                <Form.Item
                  label={fr.editor.cameraLabel}
                  name={[position, "cameraMovement"]}
                  className="mb-2"
                >
                  <Select
                    options={cameraMovements.map((c) => ({
                      value: c.id,
                      label: c.name,
                    }))}
                  />
                </Form.Item>
              </Col>

              <Col xs={24} sm={12} key="graphicMode">
                <Form.Item
                  label={
                    <Flex align="center" gap={6}>
                      <span>Mode Graphique / Visuel</span>
                      {watchedScene && (
                        <Tag color="blue" className="text-[10px] m-0">
                          Scène active
                        </Tag>
                      )}
                    </Flex>
                  }
                  name={[position, "graphicMode"]}
                  initialValue="auto"
                  className="mb-2"
                >
                  <Select
                    options={[
                      { value: "auto", label: "Auto (Chiffre / Citation / Média)" },
                      { value: "none", label: "Média plein écran uniquement" },
                      { value: "number", label: "Grand Chiffre clé animé (Yellow)" },
                      { value: "quote", label: "Citation déclarative (Italique)" },
                      { value: "map", label: "Repère cartographique" },
                    ]}
                  />
                </Form.Item>
              </Col>

              <Col xs={24} sm={12} key="licenseValidation">
                <div className="p-2 bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-md">
                  <div className="flex items-center justify-between mb-1 gap-1 flex-wrap">
                    <span className="text-[11px] font-semibold text-blue-900 dark:text-blue-200 flex items-center gap-1">
                      <SafetyCertificateOutlined />{" "}
                      {rightsEvaluation?.isAiReconstruction ? "Reconstitution visuelle (IA)" : "Carte de Droits"}
                    </span>
                    <Tag color={statusTag.color} className="text-[10px] m-0">
                      {statusTag.label}
                    </Tag>
                  </div>
                  {rightsEvaluation?.isAiReconstruction ? (
                    <div className="space-y-1.5">
                      <Flex gap={6} wrap="wrap">
                        <Button
                          size="small"
                          type={rightsEvaluation.aiVisualStatus === "approved" && !rightsEvaluation.isBlocked ? "primary" : "default"}
                          icon={<CheckCircleOutlined />}
                          onClick={() => void handleAiVisualReview("approved")}
                          className="text-[11px]"
                        >
                          Valider IA
                        </Button>
                        <Button
                          size="small"
                          danger
                          type={rightsEvaluation.aiVisualStatus === "rejected" ? "primary" : "default"}
                          icon={<CloseCircleOutlined />}
                          onClick={() => void handleAiVisualReview("rejected")}
                          className="text-[11px]"
                        >
                          Refuser IA
                        </Button>
                      </Flex>
                      <div className="text-[10px] text-gray-600 dark:text-gray-300">
                        {rightsEvaluation.reason || "Mention « Reconstitution visuelle » requise (non certifiable photo)."}
                      </div>
                    </div>
                  ) : (
                    <>
                      <Switch
                        checked={rightsEvaluation?.status === "licensed"}
                        disabled={!rightsEvaluation?.requiresCertification}
                        onChange={handleToggleLicense}
                        checkedChildren="Licence certifiée"
                        unCheckedChildren={
                          rightsEvaluation?.requiresCertification
                            ? "Licence non certifiée"
                            : "Aucun média externe actif"
                        }
                        className="w-full text-xs"
                      />
                      {rightsEvaluation?.requiresCertification && (
                        <div className="mt-1 text-[10px] text-gray-600 dark:text-gray-300 truncate">
                          {rightsEvaluation.source} ·{" "}
                          {rightsEvaluation.license || "Licence inconnue / à renseigner"}
                        </div>
                      )}
                      {watchedSegment?.mainMedia &&
                        "stateOfficialSource" in watchedSegment.mainMedia &&
                        watchedSegment.mainMedia.stateOfficialSource && (
                          <div className="mt-1">
                            <Tag color="default" className="text-[10px] m-0">
                              Source officielle étatique
                            </Tag>
                          </div>
                        )}
                    </>
                  )}
                  <div className="mt-2 pt-1.5 border-t border-blue-200/70 dark:border-blue-800/70">
                    <Button
                      size="small"
                      block
                      loading={brollLoading}
                      icon={<SearchOutlined />}
                      onClick={() => void handleManualBrollSearch()}
                      className="text-[11px] !h-auto !py-1 !whitespace-normal leading-tight"
                    >
                      Rechercher des extraits vidéo (B-Roll)
                    </Button>
                  </div>
                </div>
              </Col>
            </Row>

            {Array.isArray(watchedSegment?.subBeatAssets) &&
              watchedSegment.subBeatAssets.length > 0 && (
                <div className="mb-2 p-2 rounded-md bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800">
                  <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1.5 flex items-center justify-between gap-2">
                    <span>
                      Clips B-Roll du segment ({watchedSegment.subBeatAssets.length}/4)
                    </span>
                    <span className="text-[10px] text-slate-400">
                      Cliquez pour prévisualiser ou activer
                    </span>
                  </div>
                  <Flex gap={6} wrap="wrap">
                    {watchedSegment.subBeatAssets.map((clip, clipIdx) => {
                      const activeUrl =
                        watchedSegment.mainMedia &&
                        "url" in watchedSegment.mainMedia
                          ? watchedSegment.mainMedia.url?.trim().toLowerCase()
                          : "";
                      const isActive =
                        Boolean(activeUrl) &&
                        clip.url.trim().toLowerCase() === activeUrl;
                      const isVideoClip = clip.mediaType === "video";
                      return (
                        <div
                          key={`${clip.url}-${clipIdx}`}
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] transition-colors ${
                            isActive
                              ? "border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-200"
                              : "border-slate-300 bg-white text-slate-700 hover:border-blue-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const currentTab =
                                (form.getFieldValue([
                                  "tabs",
                                  manuscriptIndex,
                                ]) as Tab | undefined) || watchedTab;
                              const baseSegment =
                                (form.getFieldValue([
                                  "tabs",
                                  manuscriptIndex,
                                  "manuscript",
                                  "segments",
                                  position,
                                ]) as SegmentType | undefined) || watchedSegment;
                              if (!baseSegment) return;
                              const nextSeg = selectSubBeatAssetOnSegment(
                                baseSegment,
                                clipIdx
                              );
                              const plan = planVisualControlActionConfirmation({
                                tab: currentTab,
                                segment: baseSegment,
                                action: "select_alternative_media",
                              });
                              if (plan.approvalWillReset) {
                                setPendingMediaChange({
                                  nextMedia: nextSeg.mainMedia,
                                  reasons: plan.reasons,
                                });
                                return;
                              }
                              syncSegmentUpdate(nextSeg);
                            }}
                            className="inline-flex items-center gap-1 bg-transparent border-0 p-0 text-inherit cursor-pointer"
                            title={clip.attribution || clip.provider}
                          >
                            {isVideoClip ? (
                              <VideoCameraOutlined />
                            ) : (
                              <PictureOutlined />
                            )}
                            <span>
                              {isVideoClip ? "Vidéo" : "Image"} #{clipIdx + 1}
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Retirer le clip ${clipIdx + 1}`}
                            onClick={() => {
                              const baseSegment =
                                (form.getFieldValue([
                                  "tabs",
                                  manuscriptIndex,
                                  "manuscript",
                                  "segments",
                                  position,
                                ]) as SegmentType | undefined) || watchedSegment;
                              if (!baseSegment) return;
                              syncSegmentUpdate(
                                removeSubBeatAssetOnSegment(baseSegment, clipIdx)
                              );
                            }}
                            className="inline-flex items-center justify-center ml-0.5 text-slate-400 hover:text-red-500 bg-transparent border-0 p-0 cursor-pointer"
                          >
                            <CloseOutlined className="text-[10px]" />
                          </button>
                        </div>
                      );
                    })}
                  </Flex>
                </div>
              )}

            <Form.Item name={[position, "scene"]} className="mb-2 mt-1">
              <SceneConfigPanel
                segmentText={watchedText}
                legacyGraphicMode={watchedGraphicMode}
              />
            </Form.Item>

            {watchedSegment && (
              <SegmentVisualIntelligencePanel
                segment={watchedSegment}
                tab={watchedTab}
                segmentIndex={position}
                onSyncSegment={syncSegmentUpdate}
                onOpenReplaceMedia={(initialQuery) => {
                  setReplaceInitialQuery(initialQuery);
                  setMediaModalOpen(true);
                }}
              />
            )}

            <Modal
              open={Boolean(pendingMediaChange)}
              onCancel={() => setPendingMediaChange(null)}
              onOk={() => {
                if (!pendingMediaChange) return;
                const currentTab =
                  (form.getFieldValue(["tabs", manuscriptIndex]) as Tab | undefined) || watchedTab;
                const baseSegment =
                  (form.getFieldValue([
                    "tabs",
                    manuscriptIndex,
                    "manuscript",
                    "segments",
                    position,
                  ]) as SegmentType | undefined) || watchedSegment;
                if (baseSegment) {
                  const applied = applyValidatedReplacementMediaToSegment(
                    baseSegment,
                    currentTab,
                    pendingMediaChange.nextMedia,
                    { confirmed: true }
                  );
                  syncSegmentUpdate(applied.segment);
                }
                setPendingMediaChange(null);
              }}
              okText="Confirmer le remplacement"
              cancelText={fr.editor.cancel}
              okButtonProps={{ danger: true }}
              title={
                <Space>
                  <ExclamationCircleOutlined className="text-amber-600" />
                  <span>Modifier un sujet validé</span>
                </Space>
              }
            >
              <div className="space-y-2 py-1 text-xs">
                {(pendingMediaChange?.reasons || []).map((r, i) => (
                  <Alert key={`pmc-${i}`} type="warning" showIcon title={r} />
                ))}
              </div>
            </Modal>

            <Flex
              justify="space-between"
              align="center"
              wrap="wrap"
              gap="small"
              className="mt-2 pt-2 border-t border-gray-100 dark:border-gray-800"
            >
              <AudioRecorder
                value={watchedSegment?.customAudio}
                onChange={(nextCustomAudio) => {
                  const baseSegment =
                    (form.getFieldValue([
                      "tabs",
                      manuscriptIndex,
                      "manuscript",
                      "segments",
                      position,
                    ]) as SegmentType | undefined) || watchedSegment;
                  if (!baseSegment) return;
                  const hasCustom = Boolean(
                    nextCustomAudio && (nextCustomAudio.id || nextCustomAudio.src)
                  );
                  const nextDuration =
                    hasCustom &&
                    typeof nextCustomAudio?.duration === "number" &&
                    nextCustomAudio.duration > 0
                      ? Number(nextCustomAudio.duration.toFixed(3))
                      : undefined;
                  const invalidated = invalidateSegmentAudioDuration(baseSegment);
                  syncSegmentUpdate({
                    ...invalidated,
                    customAudio: hasCustom ? nextCustomAudio : undefined,
                    audioDuration: nextDuration,
                    audioAlignment: undefined,
                  });
                }}
              />

              <Flex gap="small">
                <Tooltip title={fr.editor.addBelowTooltip}>
                  <Button
                    size="small"
                    icon={<PlusOutlined />}
                    onClick={onAdd}
                  />
                </Tooltip>
                <Tooltip title={fr.editor.duplicateTooltip}>
                  <Button
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={onDuplicate}
                  />
                </Tooltip>
                <Tooltip title={fr.editor.deleteTooltip}>
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    onClick={onRemove}
                  />
                </Tooltip>
              </Flex>
            </Flex>
          </Flex>
        </Flex>
      </Card>
    </div>
  );
};

export default Segment;
