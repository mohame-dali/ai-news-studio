import React, { FC, useEffect, useState } from "react";
import { Alert, Button, Card, Flex, Input, List, Select, Tabs, Tag, Typography, Upload, message } from "antd";
import { BgColorsOutlined, CheckCircleOutlined, SoundOutlined, UploadOutlined } from "@ant-design/icons";
import { appConfigSchema, Config } from "@/types";
import { useGlobalState } from "@/state/globalState";
import { fr } from "@/lib/i18n";
import {
  DEFAULT_FRENCH_TTS_VOICE,
  fetchAvailableTtsVoices,
  resolveEffectiveVoice,
  type TtsVoiceOption,
} from "@/services/ttsService";
import {
  editorialStylePresets,
  resolveEditorialStylePresetId,
  type EditorialStylePresetId,
} from "@/config/motionConfig";
import { applyEditorialStylePresetToConfig } from "@/lib/constants";
import { getGeneration, revalidateApprovedTabs, saveGeneration } from "@/lib/storage";
import { ensureUniqueTabStoryIds } from "@/lib/scriptFingerprint";

const { TextArea } = Input;

export const EditConfig: FC = () => {
  const { config, setConfig, generationId, setTabs } = useGlobalState();
  const [configJsonString, setConfigJsonString] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [voiceOptions, setVoiceOptions] = useState<TtsVoiceOption[]>([]);
  const [kokoroAvailable, setKokoroAvailable] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchAvailableTtsVoices().then((res) => {
      if (!active) return;
      setVoiceOptions(res.allVoices.length > 0 ? res.allVoices : res.voices);
      setKokoroAvailable(res.kokoroAvailable);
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
        const { tabs: revalidatedTabs, invalidatedStories } = revalidateApprovedTabs(
          ensureUniqueTabStoryIds(existing.data),
          nextConfig
        );
        setTabs(revalidatedTabs);
        saveGeneration({
          ...existing,
          config: nextConfig,
          data: revalidatedTabs,
        });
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

  const sampleAssets = [
    { name: "vs-logo.svg", type: "Logo Vectoriel", path: "/brand_assets/vs-logo.svg" },
    { name: "logo.svg", type: "Logo Principal", path: "/assets/logo.svg" },
    { name: "intro.webm", type: "Transition Intro (Vertical)", path: "/intro_outro_wipes/intro.webm" },
    { name: "intro-16-9.webm", type: "Transition Intro (Horizontal)", path: "/intro_outro_wipes/intro-16-9.webm" },
    { name: "outro.webm", type: "Vignette Outro", path: "/intro_outro_wipes/outro.webm" },
    { name: "voice-sample.wav", type: "Clip Audio Voix Off", path: "/assets/voice-sample.wav" },
  ];

  const currentGlobalVoice = resolveEffectiveVoice({
    configVoice: config?.config?.people?.default?.voice,
    kokoroActive: kokoroAvailable,
  });

  const currentStylePreset: EditorialStylePresetId = resolveEditorialStylePresetId(
    undefined,
    config?.config?.player
  );

  const handleStylePresetChange = (nextPreset: EditorialStylePresetId) => {
    if (!config?.config) return;
    const tokens = editorialStylePresets[nextPreset];
    const nextConfig = applyEditorialStylePresetToConfig(config.config, nextPreset);
    persistUpdatedConfig(nextConfig);
    message.success(`Style visuel défini sur « ${tokens.shortLabel} ».`);
  };

  const handleGlobalVoiceChange = (nextVoice: string) => {
    if (!config?.config) return;
    const nextConfig: Config = {
      ...config.config,
      people: {
        ...config.config.people,
        default: {
          ...(config.config.people?.default || {}),
          voice: nextVoice,
        },
      },
    };
    persistUpdatedConfig(nextConfig);
    message.success(`Voix TTS globale définie sur « ${nextVoice} ».`);
  };

  return (
    <Card title={fr.config.panelTitle} className="w-full">
      <Tabs
        defaultActiveKey="json"
        items={[
          {
            key: "json",
            label: fr.config.jsonTab,
            children: (
              <Flex vertical gap="middle">
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-2.5">
                  <Flex justify="space-between" align="center" wrap="wrap" gap="small">
                    <span className="text-xs font-semibold flex items-center gap-1.5">
                      <BgColorsOutlined className="text-indigo-600" /> Style visuel éditorial (player.stylePreset)
                    </span>
                    <Tag color={currentStylePreset === "e24-modern" ? "magenta" : "geekblue"} className="text-[11px] m-0">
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

                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-2">
                  <Flex justify="space-between" align="center" wrap="wrap" gap="small">
                    <span className="text-xs font-semibold flex items-center gap-1.5">
                      <SoundOutlined className="text-blue-600" /> Voix TTS globale par défaut (config.people.default.voice)
                    </span>
                    <Tag color={kokoroAvailable ? "purple" : "default"} className="text-[11px] m-0">
                      {kokoroAvailable ? "Kokoro-82M (ff_siwis) disponible" : "Edge-TTS actif"}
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

                <Button type="primary" size="large" onClick={handleSaveConfig}>
                  {fr.config.validateAndSave}
                </Button>
              </Flex>
            ),
          },
          {
            key: "assets",
            label: fr.config.assetsTab,
            children: (
              <Flex vertical gap="middle">
                <Flex justify="space-between" align="center">
                  <Typography.Text strong>{fr.config.installedAssets}</Typography.Text>
                  <Upload
                    beforeUpload={(file) => {
                      message.success(`${file.name} : ${fr.config.assetUploaded}`);
                      return false;
                    }}
                    showUploadList={false}
                  >
                    <Button icon={<UploadOutlined />} size="small">
                      {fr.config.uploadAsset}
                    </Button>
                  </Upload>
                </Flex>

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
                          onClick={() => window.open(item.path, "_blank")}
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
              </Flex>
            ),
          },
        ]}
      />
    </Card>
  );
};

export default EditConfig;
