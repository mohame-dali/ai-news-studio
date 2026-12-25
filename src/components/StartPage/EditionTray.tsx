import React, { FC, useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Checkbox, Empty, Flex, Input, Select, Space, Tag, Tooltip, Typography } from "antd";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckCircleFilled,
  DeleteOutlined,
  FileTextOutlined,
  LoadingOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
  WarningFilled,
} from "@ant-design/icons";
import { EditionBroadcastStyle, NewsCategory, RankedNewsItem, normalizeNewsCategory } from "@/types";
import { checkOllamaHealth, OllamaHealthStatus } from "@/services/ollamaClient";
import { CATEGORY_META } from "./NewsroomQueue";

interface Props {
  selectedStories: RankedNewsItem[];
  maxStories?: number;
  editionTitle: string;
  onEditionTitleChange: (title: string) => void;
  broadcastStyle?: EditionBroadcastStyle;
  onBroadcastStyleChange?: (style: EditionBroadcastStyle) => void;
  onMoveStory: (index: number, direction: "up" | "down") => void;
  onRemoveStory: (id: string) => void;
  onClearAll: () => void;
  onCreateEdition: () => void;
  onCancelEdition?: () => void;
  generating: boolean;
  progressText?: string;
  freeNewsConfigured?: boolean | null;
  enrichBeforeGenerate?: boolean;
  onEnrichBeforeGenerateChange?: (checked: boolean) => void;
}

const BROADCAST_STYLE_OPTIONS: Array<{ value: EditionBroadcastStyle; label: string; hint: string }> = [
  {
    value: "DEEP_EXPLAINER",
    label: "Édition détaillée (~5 sujets)",
    hint: "Structure complète multi-beats pour chaque sujet sélectionné.",
  },
  {
    value: "TOP_5_24H",
    label: "Top 5 — Dernières 24 heures (~90 s)",
    hint: "5 infos distinctes · Fait & lieu → Chiffre/mécanisme → Enjeu (40–55 mots/sujet).",
  },
  {
    value: "ONE_MINUTE_BRIEF",
    label: "Monde en 1 minute (~60 s)",
    hint: "Briefing serré 145–170 mots · transparence des sources & à suivre.",
  },
];

export const EditionTray: FC<Props> = ({
  selectedStories,
  maxStories = 5,
  editionTitle,
  onEditionTitleChange,
  broadcastStyle = "DEEP_EXPLAINER",
  onBroadcastStyleChange,
  onMoveStory,
  onRemoveStory,
  onClearAll,
  onCreateEdition,
  onCancelEdition,
  generating,
  progressText,
  freeNewsConfigured = null,
  enrichBeforeGenerate = false,
  onEnrichBeforeGenerateChange,
}) => {
  const [ollamaHealth, setOllamaHealth] = useState<OllamaHealthStatus | null>(null);
  const [checkingOllama, setCheckingOllama] = useState(true);
  const [todayDateFr] = useState(() => new Date().toLocaleDateString("fr-FR"));

  const refreshOllamaHealth = async () => {
    setCheckingOllama(true);
    try {
      const status = await checkOllamaHealth(2000);
      setOllamaHealth(status);
    } finally {
      setCheckingOllama(false);
    }
  };

  useEffect(() => {
    let active = true;
    void checkOllamaHealth(2000).then((status) => {
      if (!active) return;
      setOllamaHealth(status);
      setCheckingOllama(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const categorySummary = useMemo(() => {
    const counts: Partial<Record<NewsCategory, number>> = {};
    for (const story of selectedStories) {
      const cat = normalizeNewsCategory(story.category || story.region);
      counts[cat] = (counts[cat] || 0) + 1;
    }
    return counts;
  }, [selectedStories]);

  const activeStyleMeta = useMemo(
    () => BROADCAST_STYLE_OPTIONS.find((opt) => opt.value === broadcastStyle) || BROADCAST_STYLE_OPTIONS[0],
    [broadcastStyle]
  );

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
        {/* Pre-flight Ollama Health Status Pill */}
        <Flex justify="space-between" align="center" gap="small" className="px-2.5 py-1.5 rounded-lg bg-gray-50 dark:bg-gray-800/70 border border-gray-200 dark:border-gray-700">
          <Tooltip
            title={
              ollamaHealth?.reachable
                ? `Serveur Ollama actif (${ollamaHealth.models.length} modèle(s) disponible(s))`
                : ollamaHealth?.error || "Serveur Ollama inaccessible — le générateur basculera sur la rédaction déterministe hors ligne."
            }
          >
            {checkingOllama ? (
              <Tag color="processing" icon={<LoadingOutlined spin />} className="!mr-0 text-[11px] font-medium">
                Vérification Ollama...
              </Tag>
            ) : ollamaHealth?.reachable ? (
              <Tag color="success" icon={<CheckCircleFilled />} className="!mr-0 text-[11px] font-semibold">
                Ollama actif
              </Tag>
            ) : (
              <Tag color="warning" icon={<WarningFilled />} className="!mr-0 text-[11px] font-semibold">
                Ollama hors ligne — mode secours
              </Tag>
            )}
          </Tooltip>
          <Tooltip title="Revérifier la disponibilité d'Ollama">
            <Button
              size="small"
              type="text"
              icon={<ReloadOutlined spin={checkingOllama} />}
              onClick={() => void refreshOllamaHealth()}
              disabled={checkingOllama || generating}
              aria-label="Actualiser le statut Ollama"
            />
          </Tooltip>
        </Flex>

        <div>
          <Typography.Text strong className="text-xs block mb-1">
            Format de diffusion
          </Typography.Text>
          <Select
            value={broadcastStyle}
            onChange={(val: EditionBroadcastStyle) => onBroadcastStyleChange?.(val)}
            disabled={generating}
            className="w-full"
            aria-label="Format de diffusion de l'édition"
            options={BROADCAST_STYLE_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label,
            }))}
          />
          <Typography.Text type="secondary" className="text-[11px] block mt-1 leading-snug">
            {activeStyleMeta.hint}
          </Typography.Text>
        </div>

        <div>
          <Typography.Text strong className="text-xs block mb-1">
            Titre de l&apos;édition quotidienne
          </Typography.Text>
          <Input.TextArea
            value={editionTitle}
            onChange={(e) => onEditionTitleChange(e.target.value)}
            placeholder={`Édition du ${todayDateFr}`}
            autoSize={{ minRows: 1, maxRows: 2 }}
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

                    <Space orientation="vertical" size={2}>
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

        {onEnrichBeforeGenerateChange && (
          <Tooltip
            title={
              freeNewsConfigured === true
                ? "Corrobore chaque sujet sélectionné via FreeNewsApi (in_title ≤ 5 mots, max 3 sources, vignettes éditeur retirées) avant génération du script."
                : "Non configuré — ajoutez FREENEWSAPI_KEY dans .env pour activer l'enrichissement automatique."
            }
          >
            <Checkbox
              checked={freeNewsConfigured === true && enrichBeforeGenerate}
              disabled={generating || freeNewsConfigured !== true}
              onChange={(e) => onEnrichBeforeGenerateChange(e.target.checked)}
              className="text-xs"
            >
              Enrichir avant génération (FreeNewsApi)
            </Checkbox>
          </Tooltip>
        )}

        <Alert
          type="info"
          showIcon
          className="text-xs"
          title="Contrôle éditorial maintenu"
          description="Chaque sujet généré démarre en statut « Script généré » et devra être relu et validé avant toute publication."
        />

        <Flex vertical gap={8}>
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
          {generating && onCancelEdition && (
            <Button
              size="middle"
              block
              onClick={onCancelEdition}
              aria-label="Annuler la génération de l'édition"
            >
              Annuler
            </Button>
          )}
        </Flex>
      </Flex>
    </Card>
  );
};

export default EditionTray;
