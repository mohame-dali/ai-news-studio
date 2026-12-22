import React, { FC, useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Collapse,
  Flex,
  Input,
  InputNumber,
  List,
  Modal,
  Row,
  Select,
  Slider,
  Switch,
  Tabs,
  Tag,
  Typography,
} from "antd";
import { BgColorsOutlined, CheckCircleOutlined, EyeOutlined, LayoutOutlined, SaveOutlined, SoundOutlined } from "@ant-design/icons";
import { appConfigSchema, Config, EditorialLayoutMode } from "@/types";
import { useGlobalState } from "@/state/globalState";
import { fr } from "@/lib/i18n";
import {
  DEFAULT_FRENCH_TTS_VOICE,
  fetchAvailableTtsVoices,
  resolveEffectiveVoice,
  type KokoroCircuitSummary,
  type TtsVoiceOption,
} from "@/services/ttsService";
import {
  editorialStylePresets,
  resolveEditorialStylePresetId,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import { applyEditorialStylePresetToConfig } from "@/lib/constants";
import { getGeneration, revalidateApprovedTabs, updateSavedProject } from "@/lib/storage";
import { ensureUniqueTabStoryIds } from "@/lib/scriptFingerprint";
import { resolveEffectiveEditorialLayoutMode } from "@/scenes/renderSpec";

const { TextArea } = Input;

export const EditConfig: FC = () => {
  const { message } = App.useApp();
  const { config, setConfig, generationId, tabs, setTabs, setSelectedProject, setEdition } =
    useGlobalState();
  const [configJsonString, setConfigJsonString] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [voiceOptions, setVoiceOptions] = useState<TtsVoiceOption[]>([]);
  const [kokoroAvailable, setKokoroAvailable] = useState(false);
  const [kokoroConfigured, setKokoroConfigured] = useState(false);
  const [kokoroCircuit, setKokoroCircuit] = useState<KokoroCircuitSummary | null>(null);
  const [previewAsset, setPreviewAsset] = useState<{
    name: string;
    type: string;
    path: string;
    kind: "image" | "video" | "audio";
  } | null>(null);

  useEffect(() => {
    let active = true;
    void fetchAvailableTtsVoices().then((res) => {
      if (!active) return;
      setVoiceOptions(res.allVoices.length > 0 ? res.allVoices : res.voices);
      setKokoroAvailable(res.kokoroAvailable);
      setKokoroConfigured(Boolean(res.kokoroConfigured));
      setKokoroCircuit(res.kokoroCircuit ?? null);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (config?.config) {
      setConfigJsonString(JSON.stringify(config.config, null, 2));
    }
  }, [config]);

  const persistUpdatedConfig = (nextConfig: Config) => {
    setConfig({
      projectId: config.projectId,
      config: nextConfig,
    });
    if (generationId) {
      const existing = getGeneration(generationId);
      if (existing) {
        const sourceTabs = tabs && tabs.length > 0 ? tabs : existing.data;
        const { invalidatedStories } = revalidateApprovedTabs(
          ensureUniqueTabStoryIds(sourceTabs),
          nextConfig
        );
        const updated = updateSavedProject(generationId, {
          config: nextConfig,
          data: sourceTabs,
        });
        if (updated) {
          setTabs(updated.data);
          setSelectedProject(updated.project);
          setEdition(updated.edition);
        }
        if (invalidatedStories.length > 0) {
          message.warning(fr.editorial.approvalInvalidatedOnEdit);
        }
      }
    }
    setConfigJsonString(JSON.stringify(nextConfig, null, 2));
    setSaveSuccess(true);
    setValidationError(null);
  };

  const handleSaveConfig = () => {
    setValidationError(null);
    setSaveSuccess(false);

    try {
      const parsed = JSON.parse(configJsonString);
      const valResult = appConfigSchema.safeParse(parsed);
      if (!valResult.success) {
        setValidationError(
          `Erreur de format de configuration : ${valResult.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", ")}`
        );
        return;
      }

      persistUpdatedConfig(parsed as Config);
      message.success(fr.config.saveSuccess);
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : "JSON invalide");
    }
  };

  const sampleAssets: Array<{
    name: string;
    type: string;
    path: string;
    kind: "image" | "video" | "audio";
  }> = [
    { name: "vs-logo.svg", type: "Logo Vectoriel", path: "/brand_assets/vs-logo.svg", kind: "image" },
    { name: "logo.svg", type: "Logo Principal", path: "/assets/logo.svg", kind: "image" },
    { name: "intro.webm", type: "Transition Intro (Vertical)", path: "/intro_outro_wipes/intro.webm", kind: "video" },
    { name: "intro-16-9.webm", type: "Transition Intro (Horizontal)", path: "/intro_outro_wipes/intro-16-9.webm", kind: "video" },
    { name: "outro.webm", type: "Vignette Outro", path: "/intro_outro_wipes/outro.webm", kind: "video" },
    { name: "voice-sample.wav", type: "Clip Audio Voix Off", path: "/assets/voice-sample.wav", kind: "audio" },
    { name: "ambient-news-bed.wav", type: "Fond Sonore Broadcast (Local)", path: "/assets/ambient-news-bed.wav", kind: "audio" },
  ];

  const currentGlobalVoice = resolveEffectiveVoice({
    configVoice: config?.config?.people?.default?.voice,
    kokoroActive: kokoroAvailable,
  });

  const currentStylePreset: EditorialStylePresetId = resolveEditorialStylePresetId(
    undefined,
    config?.config?.player
  );

  const currentLayoutMode: EditorialLayoutMode | undefined =
    config?.config?.player?.editorialLayoutMode;
  const activeTabManuscript = tabs?.[0]?.manuscript;
  const activeSegment = activeTabManuscript?.segments?.[0];
  const resolvedRuntimeLayoutMode: EditorialLayoutMode = resolveEffectiveEditorialLayoutMode({
    playerConfig: config?.config?.player,
    manuscript: activeTabManuscript,
    segment: activeSegment,
  });
  const isLegacyUnsetClassicFallback =
    !currentLayoutMode && resolvedRuntimeLayoutMode === "classic-bottom";

  const handleStylePresetChange = (nextPreset: EditorialStylePresetId) => {
    if (!config?.config) return;
    const tokens = editorialStylePresets[nextPreset];
    const nextConfig = applyEditorialStylePresetToConfig(config.config, nextPreset);
    persistUpdatedConfig(nextConfig);
    message.success(`Style visuel défini sur « ${tokens.shortLabel} ».`);
  };

  const handleEditorialLayoutModeChange = (nextMode: EditorialLayoutMode) => {
    if (!config?.config) return;
    const nextConfig: Config = {
      ...config.config,
      player: {
        ...config.config.player,
        editorialLayoutMode: nextMode,
      },
    };
    persistUpdatedConfig(nextConfig);
    message.success(
      nextMode === "broadcast-split"
        ? "Mise en page « Broadcast Split 3 Tiers » activée."
        : "Mise en page « Classique » activée."
    );
  };

  const handleGlobalVoiceChange = (nextVoice: string) => {
    if (!config?.config) return;
    const nextConfig: Config = {
      ...config.config,
      people: {
        ...config.config.people,
        default: {
          ...config.config.people?.default,
          voice: nextVoice,
        },
      },
    };
    persistUpdatedConfig(nextConfig);
    message.success(`Voix TTS globale définie sur « ${nextVoice} ».`);
  };

  return (
    <Card title={fr.config.panelTitle} className="w-full min-w-0 max-w-full overflow-hidden">
      <Tabs
        defaultActiveKey="json"
        items={[
          {
            key: "json",
            label: fr.config.jsonTab,
            children: (
              <Flex vertical gap="middle" className="min-w-0 max-w-full">
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-2.5 min-w-0 max-w-full overflow-hidden">
                  <Flex justify="space-between" align="center" wrap="wrap" gap="small">
                    <span className="text-xs font-semibold flex items-center gap-1.5">
                      <BgColorsOutlined className="text-indigo-600" /> Style visuel éditorial (player.stylePreset)
                    </span>
                    <Tag color={currentStylePreset.startsWith("vox_") ? "gold" : currentStylePreset === "e24-modern" ? "magenta" : "geekblue"} className="text-[11px] m-0">
                      {editorialStylePresets[currentStylePreset].shortLabel}
                    </Tag>
                  </Flex>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {(Object.values(editorialStylePresets) as (typeof editorialStylePresets)[EditorialStylePresetId][]).map(
                      (preset) => {
                        const isSelected = currentStylePreset === preset.id;
                        const swatches =
                          preset.id === "e24-modern"
                            ? ["#FF2944", "#3323C4", "#FDFAF3", "#0D0D09"]
                            : preset.id === "vox_classic"
                            ? ["#F4F1EA", "#1A2238", "#FDE047", "#2563EB"]
                            : preset.id === "vox_modern"
                            ? ["#0F172A", "#FACC15", "#38BDF8", "#F8FAFC"]
                            : ["#002664", "#ED1C24", "#FFE500", "#FFFFFF"];
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => handleStylePresetChange(preset.id)}
                            className={`text-left p-2.5 rounded-lg border transition-all cursor-pointer ${
                              isSelected
                                ? "border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40 ring-1 ring-indigo-500"
                                : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/60 hover:border-slate-400"
                            }`}
                          >
                            <Flex justify="space-between" align="center" gap="small">
                              <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                                {preset.shortLabel}
                              </span>
                              <span className="flex items-center gap-1">
                                {swatches.map((hex) => (
                                  <span
                                    key={hex}
                                    className="inline-block w-3 h-3 rounded-xs border border-black/15"
                                    style={{ backgroundColor: hex }}
                                    title={hex}
                                  />
                                ))}
                              </span>
                            </Flex>
                            <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-snug">
                              {preset.description}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 mt-1">
                              Transition {preset.transitionDurationSeconds.toFixed(2)}s ·{" "}
                              {preset.subtitle.layoutMode === "per-line-pills"
                                ? "Pills papier gauche"
                                : "Cartouche centré"}
                            </div>
                          </button>
                        );
                      }
                    )}
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-2.5">
                  <Flex justify="space-between" align="center" wrap="wrap" gap="small">
                    <span className="text-xs font-semibold flex items-center gap-1.5">
                      <LayoutOutlined className="text-rose-600" /> Architecture 9:16 (player.editorialLayoutMode)
                    </span>
                    <Tag
                      color={
                        currentLayoutMode === "broadcast-split"
                          ? "red"
                          : currentLayoutMode === "classic-bottom"
                            ? "default"
                            : isLegacyUnsetClassicFallback
                              ? "orange"
                              : "red"
                      }
                      className="text-[11px] m-0"
                    >
                      {currentLayoutMode === "broadcast-split"
                        ? "Broadcast Split 3 Tiers"
                        : currentLayoutMode === "classic-bottom"
                          ? "Classique"
                          : isLegacyUnsetClassicFallback
                            ? "Hérité : Classique (sous-titres en bas)"
                            : "Par défaut (Broadcast Split 3 Tiers)"}
                    </Tag>
                  </Flex>
                  {isLegacyUnsetClassicFallback && (
                    <Typography.Text type="secondary" className="text-[11px] block">
                      Projet enregistré sans <code>editorialLayoutMode</code> ni style récent : le moteur rend ce projet en mode « Classique (sous-titres en bas) » tant qu&apos;une architecture n&apos;est pas sélectionnée.
                    </Typography.Text>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {(
                      [
                        {
                          id: "classic-bottom" as const,
                          title: "Classique (Sous-titres en bas)",
                          desc: "Scène pleine hauteur et sous-titres synchronisés dans la zone basse 9:16.",
                        },
                        {
                          id: "broadcast-split" as const,
                          title: "Broadcast Split 3 Tiers",
                          desc: "Carte supérieure + sous-titres centraux mot actif + viewport B-roll 4,5 s / 2-up.",
                        },
                      ]
                    ).map((opt) => {
                      const effectiveLayoutMode =
                        tabs && tabs.length > 0
                          ? (currentLayoutMode ?? resolvedRuntimeLayoutMode)
                          : (currentLayoutMode ?? "broadcast-split");
                      const isSelected = effectiveLayoutMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleEditorialLayoutModeChange(opt.id)}
                          className={`text-left p-2.5 rounded-lg border transition-all cursor-pointer ${
                            isSelected
                              ? "border-rose-600 bg-rose-50/70 dark:bg-rose-950/30 ring-1 ring-rose-500"
                              : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950/60 hover:border-slate-400"
                          }`}
                        >
                          <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                            {opt.title}
                          </div>
                          <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-snug">
                            {opt.desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-2">
                  <Flex justify="space-between" align="center" wrap="wrap" gap="small">
                    <span className="text-xs font-semibold flex items-center gap-1.5">
                      <SoundOutlined className="text-blue-600" /> Voix TTS globale par défaut (config.people.default.voice)
                    </span>
                    <Tag
                      color={
                        kokoroAvailable
                          ? "purple"
                          : kokoroCircuit?.open
                            ? "orange"
                            : "default"
                      }
                      className="text-[11px] m-0"
                    >
                      {kokoroAvailable
                        ? "Kokoro-82M (ff_siwis) prêt"
                        : kokoroCircuit?.open
                          ? `Kokoro-82M indisponible (${Math.max(1, Math.ceil((kokoroCircuit.remainingMs || 0) / 1000))}s)`
                          : kokoroConfigured
                            ? "Kokoro-82M hors ligne"
                            : "Edge-TTS actif"}
                    </Tag>
                  </Flex>
                  <Select
                    className="w-full"
                    value={currentGlobalVoice}
                    onChange={handleGlobalVoiceChange}
                    options={(voiceOptions.length > 0
                      ? voiceOptions
                      : [
                          {
                            id: DEFAULT_FRENCH_TTS_VOICE,
                            name: "Rémy (Multilingue)",
                            label: "Rémy (Multilingue)",
                            gender: "Male" as const,
                            provider: "msedge-tts" as const,
                            available: true,
                          },
                        ]
                    ).map((v) => ({
                      value: v.id,
                      disabled: v.provider === "kokoro" && !v.available,
                      label:
                        v.provider === "kokoro"
                          ? `${v.label || v.name} — Kokoro local${v.available ? "" : " (indisponible)"}`
                          : (v.label || v.name),
                    }))}
                  />
                </div>

                <Collapse
                  size="small"
                  items={[
                    {
                      key: "branding",
                      label: "Identité visuelle, couleurs & logo",
                      children: (
                        <Row gutter={[10, 10]}>
                          {(() => {
                            const fallbackColors = {
                              text: { text: "#0D0D09", background: "#FDFAF3" },
                              progress: {
                                active: { background: "#FF2944", text: "#FFFFFF" },
                                inactive: { background: "#E5E7EB", text: "#111827" },
                              },
                              map: { marker: "#FF2944" },
                              fotoCredits: { text: "#FFFFFF", icon: "#FFFFFF" },
                            };
                            const currentColors = config?.config?.player?.colors || fallbackColors;
                            const updateColors = (
                              nextColors: typeof currentColors
                            ) => {
                              if (!config?.config) return;
                              persistUpdatedConfig({
                                ...config.config,
                                player: {
                                  ...config.config.player,
                                  colors: nextColors,
                                },
                              });
                            };
                            return (
                              <>
                                <Col xs={24} sm={12}>
                                  <div className="text-[11px] font-medium mb-1">Couleur texte sous-titres</div>
                                  <Input
                                    size="small"
                                    value={currentColors.text.text}
                                    onChange={(e) =>
                                      updateColors({
                                        ...currentColors,
                                        text: { ...currentColors.text, text: e.target.value },
                                      })
                                    }
                                  />
                                </Col>
                                <Col xs={24} sm={12}>
                                  <div className="text-[11px] font-medium mb-1">Fond sous-titres</div>
                                  <Input
                                    size="small"
                                    value={currentColors.text.background}
                                    onChange={(e) =>
                                      updateColors({
                                        ...currentColors,
                                        text: { ...currentColors.text, background: e.target.value },
                                      })
                                    }
                                  />
                                </Col>
                                <Col xs={24} sm={12}>
                                  <div className="text-[11px] font-medium mb-1">Couleur barre active</div>
                                  <Input
                                    size="small"
                                    value={currentColors.progress.active.background}
                                    onChange={(e) =>
                                      updateColors({
                                        ...currentColors,
                                        progress: {
                                          ...currentColors.progress,
                                          active: {
                                            ...currentColors.progress.active,
                                            background: e.target.value,
                                          },
                                        },
                                      })
                                    }
                                  />
                                </Col>
                                <Col xs={24} sm={12}>
                                  <div className="text-[11px] font-medium mb-1">Couleur marqueur carte</div>
                                  <Input
                                    size="small"
                                    value={currentColors.map.marker}
                                    onChange={(e) =>
                                      updateColors({
                                        ...currentColors,
                                        map: { marker: e.target.value },
                                      })
                                    }
                                  />
                                </Col>
                              </>
                            );
                          })()}
                          <Col xs={24}>
                            <div className="text-[11px] font-medium mb-1">URL / chemin du logo chaîne (channelLogoUrl)</div>
                            <Input
                              size="small"
                              value={config?.config?.player?.channelLogoUrl || config?.config?.player?.logo || ""}
                              placeholder="/brand_assets/vs-logo.svg"
                              onChange={(e) => {
                                if (!config?.config) return;
                                persistUpdatedConfig({
                                  ...config.config,
                                  player: {
                                    ...config.config.player,
                                    channelLogoUrl: e.target.value || undefined,
                                  },
                                });
                              }}
                            />
                          </Col>
                        </Row>
                      ),
                    },
                    {
                      key: "audio-timing",
                      label: "Audio, musique de fond & rythme",
                      children: (
                        <Row gutter={[10, 10]}>
                          <Col xs={24}>
                            <div className="text-[11px] font-medium mb-1">
                              Volume musique de fond :{" "}
                              {Math.round((config?.config?.player?.backgroundMusicVolume ?? 0.14) * 100)}%
                            </div>
                            <Slider
                              min={0}
                              max={0.6}
                              step={0.02}
                              value={config?.config?.player?.backgroundMusicVolume ?? 0.14}
                              onChange={(val) => {
                                if (!config?.config) return;
                                persistUpdatedConfig({
                                  ...config.config,
                                  player: {
                                    ...config.config.player,
                                    backgroundMusicVolume: val,
                                  },
                                });
                              }}
                            />
                          </Col>
                          <Col xs={12}>
                            <div className="text-[11px] font-medium mb-1">Pause inter-segment (s)</div>
                            <InputNumber
                              size="small"
                              min={0}
                              max={3}
                              step={0.1}
                              className="w-full"
                              value={config?.config?.audio?.segment_pause ?? 0.35}
                              onChange={(val) => {
                                if (!config?.config || typeof val !== "number") return;
                                persistUpdatedConfig({
                                  ...config.config,
                                  audio: {
                                    ...config.config.audio,
                                    segment_pause: val,
                                  },
                                });
                              }}
                            />
                          </Col>
                          <Col xs={12}>
                            <div className="text-[11px] font-medium mb-1">Silence synchro (s)</div>
                            <InputNumber
                              size="small"
                              min={0}
                              max={2}
                              step={0.05}
                              className="w-full"
                              value={config?.config?.audio?.sync_silence ?? 0.2}
                              onChange={(val) => {
                                if (!config?.config || typeof val !== "number") return;
                                persistUpdatedConfig({
                                  ...config.config,
                                  audio: {
                                    ...config.config.audio,
                                    sync_silence: val,
                                  },
                                });
                              }}
                            />
                          </Col>
                        </Row>
                      ),
                    },
                    {
                      key: "export-defaults",
                      label: "Préférences d’export par défaut",
                      children: (
                        <Row gutter={[10, 10]} align="middle">
                          <Col xs={24} sm={12}>
                            <div className="text-[11px] font-medium mb-1">Format par défaut</div>
                            <Select
                              size="small"
                              className="w-full"
                              value={config?.config?.exportDefaults?.exportType || "Vertical"}
                              onChange={(exportType) => {
                                if (!config?.config) return;
                                persistUpdatedConfig({
                                  ...config.config,
                                  exportDefaults: {
                                    ...config.config.exportDefaults,
                                    exportType,
                                  },
                                });
                              }}
                              options={[
                                { value: "Vertical", label: "Vertical (9:16)" },
                                { value: "Horizontal", label: "Horizontal (16:9)" },
                                { value: "Piste audio seule", label: "Audio WAV" },
                                { value: "Piste audio MP3", label: "Audio MP3" },
                              ]}
                            />
                          </Col>
                          <Col xs={24} sm={12}>
                            <Flex gap={12} wrap="wrap" className="pt-3">
                              <label className="text-[11px] flex items-center gap-1.5">
                                <Switch
                                  size="small"
                                  checked={config?.config?.exportDefaults?.logo ?? true}
                                  onChange={(logo) => {
                                    if (!config?.config) return;
                                    persistUpdatedConfig({
                                      ...config.config,
                                      exportDefaults: {
                                        ...config.config.exportDefaults,
                                        logo,
                                      },
                                    });
                                  }}
                                />
                                Logo
                              </label>
                              <label className="text-[11px] flex items-center gap-1.5">
                                <Switch
                                  size="small"
                                  checked={config?.config?.exportDefaults?.music ?? true}
                                  onChange={(music) => {
                                    if (!config?.config) return;
                                    persistUpdatedConfig({
                                      ...config.config,
                                      exportDefaults: {
                                        ...config.config.exportDefaults,
                                        music,
                                      },
                                    });
                                  }}
                                />
                                Musique
                              </label>
                            </Flex>
                          </Col>
                        </Row>
                      ),
                    },
                  ]}
                />

                <Typography.Paragraph type="secondary" className="text-xs">
                  {fr.config.description}
                </Typography.Paragraph>

                {validationError && (
                  <Alert type="error" title={validationError} showIcon />
                )}

                {saveSuccess && (
                  <Alert
                    type="success"
                    title="Configuration enregistrée sur le projet actif."
                    showIcon
                    icon={<CheckCircleOutlined />}
                  />
                )}

                <TextArea
                  rows={18}
                  value={configJsonString}
                  onChange={(e) => {
                    setConfigJsonString(e.target.value);
                    setSaveSuccess(false);
                    setValidationError(null);
                  }}
                  className="font-mono text-xs"
                />

                <Button
                  type="primary"
                  size="large"
                  icon={<SaveOutlined />}
                  onClick={handleSaveConfig}
                >
                  {fr.editor.saveChanges}
                </Button>
              </Flex>
            ),
          },
          {
            key: "assets",
            label: fr.config.assetsTab,
            children: (
              <Flex vertical gap="middle">
                <Typography.Text strong>{fr.config.installedAssets}</Typography.Text>

                <List
                  size="small"
                  bordered
                  dataSource={sampleAssets}
                  renderItem={(item) => (
                    <List.Item
                      actions={[
                        <Button
                          key="preview"
                          size="small"
                          type="link"
                          icon={<EyeOutlined />}
                          onClick={() => setPreviewAsset(item)}
                        >
                          Voir
                        </Button>,
                      ]}
                    >
                      <List.Item.Meta
                        title={<span className="font-mono text-xs">{item.name}</span>}
                        description={<span className="text-xs text-gray-400">{item.type}</span>}
                      />
                    </List.Item>
                  )}
                />

                <Modal
                  open={Boolean(previewAsset)}
                  title={previewAsset ? `Aperçu — ${previewAsset.name}` : "Aperçu de l'asset"}
                  onCancel={() => setPreviewAsset(null)}
                  footer={[
                    <Button key="close" type="primary" onClick={() => setPreviewAsset(null)}>
                      Fermer
                    </Button>,
                  ]}
                  destroyOnHidden
                >
                  {previewAsset && (
                    <Flex vertical gap="middle" className="pt-2">
                      <Typography.Text type="secondary" className="text-xs font-mono">
                        {previewAsset.type} · {previewAsset.path}
                      </Typography.Text>
                      {previewAsset.kind === "image" && (
                        <div className="flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 p-4">
                          <img
                            src={previewAsset.path}
                            alt={previewAsset.name}
                            className="max-h-72 max-w-full object-contain"
                          />
                        </div>
                      )}
                      {previewAsset.kind === "video" && (
                        <video
                          key={previewAsset.path}
                          src={previewAsset.path}
                          controls
                          autoPlay
                          playsInline
                          className="w-full max-h-80 rounded-lg bg-black"
                        />
                      )}
                      {previewAsset.kind === "audio" && (
                        <audio
                          key={previewAsset.path}
                          src={previewAsset.path}
                          controls
                          className="w-full"
                        />
                      )}
                    </Flex>
                  )}
                </Modal>
              </Flex>
            ),
          },
        ]}
      />
    </Card>
  );
};

export default EditConfig;
