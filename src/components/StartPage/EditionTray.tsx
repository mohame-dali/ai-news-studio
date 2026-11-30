import React, { FC, useMemo } from "react";
import { Alert, Button, Card, Empty, Flex, Input, Space, Tag, Tooltip, Typography } from "antd";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  FileTextOutlined,
  LoadingOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { NewsCategory, RankedNewsItem, normalizeNewsCategory } from "@/types";
import { CATEGORY_META } from "./NewsroomQueue";

interface Props {
  selectedStories: RankedNewsItem[];
  maxStories?: number;
  editionTitle: string;
  onEditionTitleChange: (title: string) => void;
  onMoveStory: (index: number, direction: "up" | "down") => void;
  onRemoveStory: (id: string) => void;
  onClearAll: () => void;
  onCreateEdition: () => void;
  generating: boolean;
  progressText?: string;
}

export const EditionTray: FC<Props> = ({
  selectedStories,
  maxStories = 5,
  editionTitle,
  onEditionTitleChange,
  onMoveStory,
  onRemoveStory,
  onClearAll,
  onCreateEdition,
  generating,
  progressText,
}) => {
  const categorySummary = useMemo(() => {
    const counts: Partial<Record<NewsCategory, number>> = {};
    for (const story of selectedStories) {
      const cat = normalizeNewsCategory(story.category || story.region);
      counts[cat] = (counts[cat] || 0) + 1;
    }
    return counts;
  }, [selectedStories]);

  return (
    <Card
      className="border-blue-200 dark:border-blue-900 shadow-md lg:sticky lg:top-4"
      title={
        <Flex justify="space-between" align="center" wrap="wrap" gap="small">
          <Space size="small">
            <FileTextOutlined className="text-blue-600" />
            <span className="font-bold">
              Édition du jour — {selectedStories.length}/{maxStories} sujets
            </span>
          </Space>
          {selectedStories.length > 0 && (
            <Button size="small" type="text" danger onClick={onClearAll} disabled={generating}>
              Tout vider
            </Button>
          )}
        </Flex>
      }
    >
      <Flex vertical gap="middle">
        <div>
          <Typography.Text strong className="text-xs block mb-1">
            Titre de l&apos;édition quotidienne
          </Typography.Text>
          <Input
            value={editionTitle}
            onChange={(e) => onEditionTitleChange(e.target.value)}
            placeholder={`Édition du ${new Date().toLocaleDateString("fr-FR")}`}
            disabled={generating}
          />
        </div>

        {selectedStories.length > 0 && (
          <Flex wrap="wrap" gap={4}>
            {(Object.entries(categorySummary) as Array<[NewsCategory, number]>).map(([cat, count]) => (
              <Tag key={cat} color={CATEGORY_META[cat]?.color || "default"} className="text-[11px] !mr-0">
                {CATEGORY_META[cat]?.label || cat} : {count}
              </Tag>
            ))}
          </Flex>
        )}

        {selectedStories.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span className="text-xs text-gray-500">
                Cochez jusqu&apos;à {maxStories} sujets dans la salle de rédaction pour préparer l&apos;édition du jour.
              </span>
            }
          />
        ) : (
          <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
            {selectedStories.map((story, idx) => {
              const cat = normalizeNewsCategory(story.category || story.region);
              const catMeta = CATEGORY_META[cat];
              return (
                <div
                  key={story.id}
                  className="p-2.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-800/60"
                >
                  <Flex justify="space-between" align="start" gap="small">
                    <div className="min-w-0 flex-1">
                      <Flex align="center" gap={6} wrap="wrap" className="mb-1">
                        <Tag color="blue" className="!mr-0 font-bold text-[11px]">
                          #{idx + 1} {idx === 0 ? "· À la une" : ""}
                        </Tag>
                        <Tag color={catMeta.color} className="!mr-0 text-[11px]">
                          {catMeta.label}
                        </Tag>
                      </Flex>
                      <Typography.Text strong className="text-xs block leading-snug">
                        {story.title}
                      </Typography.Text>
                      <Typography.Text type="secondary" className="text-[11px] block mt-0.5">
                        {story.source} · {story.sourceCount} source{story.sourceCount > 1 ? "s" : ""}
                      </Typography.Text>
                    </div>

                    <Space direction="vertical" size={2}>
                      <Space size={2}>
                        <Tooltip title="Monter dans l'ordre du journal">
                          <Button
                            size="small"
                            icon={<ArrowUpOutlined />}
                            disabled={generating || idx === 0}
                            onClick={() => onMoveStory(idx, "up")}
                            aria-label={`Monter le sujet ${idx + 1}`}
                          />
                        </Tooltip>
                        <Tooltip title="Descendre dans l'ordre du journal">
                          <Button
                            size="small"
                            icon={<ArrowDownOutlined />}
                            disabled={generating || idx === selectedStories.length - 1}
                            onClick={() => onMoveStory(idx, "down")}
                            aria-label={`Descendre le sujet ${idx + 1}`}
                          />
                        </Tooltip>
                      </Space>
                      <Tooltip title="Retirer de l'édition">
                        <Button
                          size="small"
                          danger
                          type="text"
                          icon={<DeleteOutlined />}
                          disabled={generating}
                          onClick={() => onRemoveStory(story.id)}
                          aria-label={`Retirer le sujet ${idx + 1}`}
                        />
                      </Tooltip>
                    </Space>
                  </Flex>
                </div>
              );
            })}
          </div>
        )}

        <Alert
          type="info"
          showIcon
          className="text-xs"
          message="Contrôle éditorial maintenu"
          description="Chaque sujet généré démarre en statut « Script généré » et devra être relu et validé avant toute publication."
        />

        <Button
          type="primary"
          size="large"
          block
          icon={generating ? <LoadingOutlined spin /> : <ThunderboltOutlined />}
          disabled={selectedStories.length === 0 || generating}
          onClick={onCreateEdition}
          className="h-11 font-semibold"
        >
          {generating ? progressText || "Création de l'édition en cours..." : "Créer l'édition du jour"}
        </Button>
      </Flex>
    </Card>
  );
};

export default EditionTray;
