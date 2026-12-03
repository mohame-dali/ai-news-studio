import React, { FC, useEffect, useState } from "react";
import { Alert, Button, Card, Flex, Input, List, Select, Tabs, Tag, Typography, Upload, message } from "antd";
import { CheckCircleOutlined, SoundOutlined, UploadOutlined } from "@ant-design/icons";
import { appConfigSchema, Config } from "@/types";
import { useGlobalState } from "@/state/globalState";
import { fr } from "@/lib/i18n";
import {
  DEFAULT_FRENCH_TTS_VOICE,
  fetchAvailableTtsVoices,
  resolveEffectiveVoice,
  type TtsVoiceOption,
} from "@/services/ttsService";

const { TextArea } = Input;

export const EditConfig: FC = () => {
  const { config, setConfig, selectedProject } = useGlobalState();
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

      setConfig({
        projectId: config.projectId,
        config: parsed as Config,
      });
      setSaveSuccess(true);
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
    setConfig({
      projectId: config.projectId,
      config: nextConfig,
    });
    setConfigJsonString(JSON.stringify(nextConfig, null, 2));
    setSaveSuccess(true);
    setValidationError(null);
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
                            name: "Denise (Française - Naturelle)",
                            gender: "Female" as const,
                            provider: "msedge-tts" as const,
                            available: true,
                          },
                        ]
                    ).map((v) => ({
                      value: v.id,
                      disabled: v.provider === "kokoro" && !v.available,
                      label:
                        v.provider === "kokoro"
                          ? `${v.name} — Kokoro local${v.available ? "" : " (indisponible)"}`
                          : v.name,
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
