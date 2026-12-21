import React, { FC } from "react";
import { Alert, Button, Card, Flex, Progress, Space, Tag, Tooltip, Typography } from "antd";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  LockOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
} from "@ant-design/icons";
import { EditionMetadata, EditorialStatus, NewsCategory, Tab } from "@/types";
import { evaluateEditionGate } from "@/lib/editorialGate";
import { CATEGORY_META } from "@/components/StartPage/NewsroomQueue";
import { fr } from "@/lib/i18n";

const { Text } = Typography;

const STATUS_BADGE: Record<EditorialStatus, { label: string; color: string }> = {
  imported: { label: fr.editorial.status.imported, color: "default" },
  script_generated: { label: fr.editorial.status.script_generated, color: "blue" },
  under_review: { label: fr.editorial.status.under_review, color: "orange" },
  corrections_required: { label: fr.editorial.status.corrections_required, color: "red" },
  approved: { label: fr.editorial.status.approved, color: "green" },
};

interface Props {
  tabs: Tab[];
  activeStoryId?: string;
  edition?: EditionMetadata;
  onSelectStory: (storyId: string) => void;
  onMoveStory: (fromIndex: number, toIndex: number) => void;
}

export const EditionStoryNav: FC<Props> = ({
  tabs,
  activeStoryId,
  edition,
  onSelectStory,
  onMoveStory,
}) => {
  const gate = evaluateEditionGate(tabs);
  const nextPendingStory = gate.stories.find((s) => !s.isReadyForExport);
  const progressPercent =
    gate.totalCount > 0 ? Math.round((gate.validCount / gate.totalCount) * 100) : 0;

  return (
    <Card
      size="small"
      className="mb-4 border-blue-200 dark:border-blue-900 bg-white dark:bg-gray-900 shadow-xs"
      title={
        <Flex justify="space-between" align="center" wrap="wrap" gap="small">
          <Space size="small" wrap>
            <FileTextOutlined className="text-blue-600" />
            <Text strong className="text-sm">
              {edition?.editionTitle || "Édition multi-sujets"}
            </Text>
            <Tag color={gate.canExport ? "success" : "warning"} className="!mr-0 font-semibold">
              {gate.canExport ? (
                <span>
                  <SafetyCertificateOutlined className="mr-1" />
                  Édition validée ({gate.validCount}/{gate.totalCount})
                </span>
              ) : (
                <span>
                  <LockOutlined className="mr-1" />
                  {gate.validCount}/{gate.totalCount} sujet{gate.totalCount > 1 ? "s" : ""} validé
                  {gate.validCount > 1 ? "s" : ""}
                </span>
              )}
            </Tag>
          </Space>

          {nextPendingStory && (
            <Button
              size="small"
              type="link"
              icon={<RightOutlined />}
              iconPlacement="end"
              onClick={() => onSelectStory(nextPendingStory.storyId)}
              className="!px-1 text-xs font-semibold"
            >
              Sujet suivant à valider (#{nextPendingStory.order})
            </Button>
          )}
        </Flex>
      }
    >
      <div className="space-y-2.5">
        <Progress
          percent={progressPercent}
          size="small"
          status={gate.canExport ? "success" : "active"}
          showInfo={false}
          strokeColor={gate.canExport ? "#16a34a" : "#2563eb"}
        />

        <div className="space-y-1.5">
          {gate.stories.map((story, idx) => {
            const isActive = story.storyId === activeStoryId;
            const catMeta = story.category
              ? CATEGORY_META[story.category as NewsCategory]
              : undefined;
            const statusMeta = STATUS_BADGE[story.editorialStatus] || STATUS_BADGE.under_review;

            return (
              <div
                key={story.storyId}
                role="button"
                tabIndex={0}
                onClick={() => onSelectStory(story.storyId)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectStory(story.storyId);
                  }
                }}
                className={`p-2 rounded-lg border transition-all cursor-pointer flex items-center justify-between gap-2 ${
                  isActive
                    ? "border-blue-500 bg-blue-50/70 dark:bg-blue-950/30 ring-1 ring-blue-500/40"
                    : "border-gray-200 dark:border-gray-800 hover:border-blue-300 bg-gray-50/50 dark:bg-gray-800/40"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <Flex align="center" gap={6} wrap="wrap">
                    <Tag color={isActive ? "blue" : "default"} className="!mr-0 font-bold text-[11px]">
                      #{story.order}
                    </Tag>

                    {catMeta && (
                      <Tag color={catMeta.color} className="!mr-0 text-[11px]">
                        {catMeta.label}
                      </Tag>
                    )}

                    <Text
                      strong
                      className={`text-xs truncate max-w-[240px] sm:max-w-[340px] ${
                        isActive ? "text-blue-700 dark:text-blue-300" : ""
                      }`}
                      title={story.title}
                    >
                      {story.title}
                    </Text>
                  </Flex>
                </div>

                <Flex align="center" gap={6} className="shrink-0" wrap="wrap">
                  <Tag color={statusMeta.color} className="!mr-0 text-[11px]">
                    {statusMeta.label}
                  </Tag>

                  {story.isReadyForExport ? (
                    <Tag
                      color="success"
                      icon={<CheckCircleFilled />}
                      className="!mr-0 text-[11px] font-semibold"
                    >
                      Approuvé
                    </Tag>
                  ) : !story.hasValidScript ? (
                    <Tag
                      color="error"
                      icon={<ExclamationCircleOutlined />}
                      className="!mr-0 text-[11px]"
                    >
                      Script vide
                    </Tag>
                  ) : (
                    <Tag
                      color="default"
                      icon={<ClockCircleOutlined />}
                      className="!mr-0 text-[11px]"
                    >
                      Non approuvé
                    </Tag>
                  )}

                  <Space size={2} onClick={(e) => e.stopPropagation()}>
                    <Tooltip title="Monter ce sujet dans l'ordre du journal">
                      <Button
                        size="small"
                        type="text"
                        icon={<ArrowUpOutlined />}
                        disabled={idx === 0}
                        onClick={() => onMoveStory(idx, idx - 1)}
                        aria-label={`Monter le sujet ${story.order}`}
                      />
                    </Tooltip>
                    <Tooltip title="Descendre ce sujet dans l'ordre du journal">
                      <Button
                        size="small"
                        type="text"
                        icon={<ArrowDownOutlined />}
                        disabled={idx === gate.stories.length - 1}
                        onClick={() => onMoveStory(idx, idx + 1)}
                        aria-label={`Descendre le sujet ${story.order}`}
                      />
                    </Tooltip>
                  </Space>
                </Flex>
              </div>
            );
          })}
        </div>

        {!gate.canExport && (
          <Alert
            type="info"
            showIcon
            className="text-xs py-1.5"
            title={`Export verrouillé : chaque sujet doit être validé individuellement (${gate.validCount}/${gate.totalCount} prêts).`}
          />
        )}
      </div>
    </Card>
  );
};

export default EditionStoryNav;
