import React, { FC, useState } from "react";
import { Divider, Flex, Input, Modal, Select, Switch, Typography, type SelectProps } from "antd";
import {
  getScriptEngineFlags,
  saveScriptEngineFlagOverrides,
  type ScriptEngineFlags,
} from "@/lib/scriptEngine/featureFlags";
import { useGlobalState } from "@/state/globalState";
import {
  BROADCAST_FINISH_PRESETS,
  resolveBroadcastFinishConfig,
} from "@/scenes/broadcastFinish";
import type { BroadcastFinishConfig, BroadcastFinishPresetId } from "@/types";

const { Text } = Typography;

export interface LocalEnginesSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

interface FlagItemConfig {
  key: keyof ScriptEngineFlags;
  title: string;
  description: string;
  scopeLabel: string;
}

const FLAG_ITEMS: FlagItemConfig[] = [
  {
    key: "enableRichnessDiagnostics",
    title: "Diagnostics de richesse & style français",
    description:
      "Mesure la diversité lexicale, les répétitions, les anglicismes, la longueur des phrases parlées et la typographie française.",
    scopeLabel: "Local · instantané",
  },
  {
    key: "enablePass3bPolish",
    title: "Polissage éditorial Pass 3b (Ollama)",
    description:
      "Déclenche un unique essai de reformulation locale si des répétitions sont détectées, tout en bloquant toute dérive chiffrée ou factuelle.",
    scopeLabel: "Local · optionnel",
  },
  {
    key: "enableWikipediaContextEnrichment",
    title: "Contexte Wikipédia FR",
    description:
      "Récupère un résumé de contexte étiqueté « contexte général » (distinct des faits d'actualité), avec cache 10 min.",
    scopeLabel: "Gratuit · optionnel",
  },
  {
    key: "enableLanguageToolCheck",
    title: "Vérification LanguageTool local",
    description:
      "Interroge un serveur LanguageTool local configuré côté serveur (repli silencieux s'il est hors ligne).",
    scopeLabel: "Loopback · optionnel",
  },
];

const SHORTCUT_ITEMS: Array<{ keys: string; action: string }> = [
  { keys: "Alt + ← / →", action: "Passer au sujet précédent ou suivant" },
  { keys: "Alt + S", action: "Ouvrir les réglages des moteurs locaux" },
  { keys: "Ctrl / ⌘ + S", action: "Enregistrer immédiatement le projet local" },
];

export const LocalEnginesSettingsModal: FC<LocalEnginesSettingsModalProps> = ({
  open,
  onClose,
}) => {
  const [flags, setFlags] = useState<ScriptEngineFlags>(() => getScriptEngineFlags());
  const config = useGlobalState((s) => s.config);
  const setConfig = useGlobalState((s) => s.setConfig);

  const rawFinish = config?.config?.player?.broadcastFinish;
  const resolvedFinish = resolveBroadcastFinishConfig(rawFinish);

  const handleToggle = (key: keyof ScriptEngineFlags, checked: boolean) => {
    const patch: Partial<ScriptEngineFlags> = { [key]: checked };
    saveScriptEngineFlagOverrides(patch);
    setFlags((prev) => ({ ...prev, ...patch }));
  };

  const updateFinish = (patch: Partial<BroadcastFinishConfig>) => {
    if (!config?.config) return;
    const nextFinish: BroadcastFinishConfig = {
      presetId: patch.presetId ?? resolvedFinish.preset.id,
      showChapterRail: patch.showChapterRail ?? resolvedFinish.showChapterRail,
      showSourceStamp: patch.showSourceStamp ?? resolvedFinish.showSourceStamp,
      showTickerStrip: patch.showTickerStrip ?? resolvedFinish.showTickerStrip,
      enableFilmGrain: patch.enableFilmGrain ?? resolvedFinish.enableFilmGrain,
      enableMicroDrift: patch.enableMicroDrift ?? resolvedFinish.enableMicroDrift,
      tickerHeadline: patch.tickerHeadline ?? resolvedFinish.tickerHeadline,
    };
    setConfig({
      projectId: config.projectId,
      config: {
        ...config.config,
        player: {
          ...config.config.player,
          broadcastFinish: nextFinish,
        },
      },
    });
  };

  // Props typées du sélecteur de profil de rendu. Le générique ne peut pas
  // rester sur la balise JSX : le tagger Dyad insère ses attributs après le
  // nom du composant et corrompt `<Select<BroadcastFinishPresetId>>` en dev
  // (erreur vite:oxc) ; la balise nue avec ces mêmes props multilignes ne
  // passe pas non plus le parseur TS/oxc dans ce fichier. L'objet typé
  // conserve la sécurité de type sans générique JSX.
  const finishPresetSelectProps: SelectProps<BroadcastFinishPresetId> = {
    size: "small",
    className: "w-48 shrink-0",
    value: resolvedFinish.preset.id,
    onChange: (presetId) => {
      const p = BROADCAST_FINISH_PRESETS[presetId];
      updateFinish({
        presetId,
        showChapterRail: p.defaults.showChapterRail,
        showSourceStamp: p.defaults.showSourceStamp,
        showTickerStrip: p.defaults.showTickerStrip,
        enableFilmGrain: p.defaults.enableFilmGrain,
        enableMicroDrift: p.defaults.enableMicroDrift,
      });
    },
    options: Object.values(BROADCAST_FINISH_PRESETS).map((p) => ({
      value: p.id,
      label: p.label,
    })),
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={560}
      title="Moteurs locaux, finition vidéo & raccourcis"
      destroyOnHidden
    >
      <div className="space-y-3" data-testid="local-engines-settings-modal">
        <Text type="secondary" className="text-xs block leading-relaxed">
          Ces préférences sont enregistrées uniquement dans votre navigateur (100 % local et
          gratuit). Les changements s&apos;appliquent aux prochaines générations et analyses de
          script.
        </Text>

        <div className="border border-slate-200 dark:border-slate-700 rounded-md divide-y divide-slate-200 dark:divide-slate-700">
          {FLAG_ITEMS.map((item) => (
            <Flex
              key={item.key}
              align="flex-start"
              justify="space-between"
              gap={16}
              className="p-3"
            >
              <div className="min-w-0 flex-1">
                <Flex align="center" justify="space-between" gap={8}>
                  <Text strong className="text-sm">
                    {item.title}
                  </Text>
                </Flex>
                <Text type="secondary" className="text-xs block mt-0.5 leading-relaxed">
                  {item.description}
                </Text>
                <Text className="text-[11px] text-slate-500 block mt-1 tabular-nums">
                  {item.scopeLabel}
                </Text>
              </div>
              <Switch
                checked={flags[item.key]}
                onChange={(checked) => handleToggle(item.key, checked)}
                data-testid={`flag-toggle-${item.key}`}
                aria-label={item.title}
              />
            </Flex>
          ))}
        </div>

        <Divider className="!my-3" />

        <div data-testid="broadcast-finish-settings">
          <Text strong className="text-xs uppercase tracking-wide text-slate-500 block mb-2">
            Finition visuelle &amp; réalisation (Canvas &amp; FFmpeg)
          </Text>
          <div className="border border-slate-200 dark:border-slate-700 rounded-md p-3 space-y-2.5">
            <Flex align="center" justify="space-between" gap={12}>
              <div className="min-w-0 flex-1">
                <Text strong className="text-xs block">
                  Profil de rendu
                </Text>
                <Text type="secondary" className="text-[11px] block">
                  {resolvedFinish.preset.description}
                </Text>
              </div>
              <Select {...finishPresetSelectProps} data-testid="broadcast-finish-preset-select" />
            </Flex>

            <div className="grid grid-cols-2 gap-x-4 gap-y-2 pt-1 text-xs border-t border-slate-100 dark:border-slate-800">
              <Flex align="center" justify="space-between">
                <span>Grain film léger</span>
                <Switch
                  size="small"
                  checked={resolvedFinish.enableFilmGrain}
                  onChange={(checked) => updateFinish({ enableFilmGrain: checked })}
                />
              </Flex>
              <Flex align="center" justify="space-between">
                <span>Micro-mouvement caméra</span>
                <Switch
                  size="small"
                  checked={resolvedFinish.enableMicroDrift}
                  onChange={(checked) => updateFinish({ enableMicroDrift: checked })}
                />
              </Flex>
              <Flex align="center" justify="space-between">
                <span>Rail de progression</span>
                <Switch
                  size="small"
                  checked={resolvedFinish.showChapterRail}
                  onChange={(checked) => updateFinish({ showChapterRail: checked })}
                />
              </Flex>
              <Flex align="center" justify="space-between">
                <span>Tampon source vérifiée</span>
                <Switch
                  size="small"
                  checked={resolvedFinish.showSourceStamp}
                  onChange={(checked) => updateFinish({ showSourceStamp: checked })}
                />
              </Flex>
              <Flex align="center" justify="space-between" className="col-span-2">
                <span>Bandeau défilant d&apos;actualité (ticker)</span>
                <Switch
                  size="small"
                  checked={resolvedFinish.showTickerStrip}
                  onChange={(checked) => updateFinish({ showTickerStrip: checked })}
                />
              </Flex>
            </div>
            {resolvedFinish.showTickerStrip && (
              <Input
                size="small"
                placeholder="Texte court du bandeau (ex. Actualité vérifiée — Édition du jour)"
                value={resolvedFinish.tickerHeadline}
                onChange={(e) => updateFinish({ tickerHeadline: e.target.value })}
                maxLength={140}
              />
            )}
          </div>
        </div>

        <Divider className="!my-3" />

        <div>
          <Text strong className="text-xs uppercase tracking-wide text-slate-500 block mb-2">
            Raccourcis clavier
          </Text>
          <div className="border border-slate-200 dark:border-slate-700 rounded-md divide-y divide-slate-200 dark:divide-slate-700">
            {SHORTCUT_ITEMS.map((shortcut) => (
              <Flex
                key={shortcut.keys}
                align="center"
                justify="space-between"
                className="px-3 py-2 text-xs"
              >
                <span className="text-slate-700 dark:text-slate-200">{shortcut.action}</span>
                <kbd className="font-mono text-[11px] px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap shrink-0">
                  {shortcut.keys}
                </kbd>
              </Flex>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default LocalEnginesSettingsModal;
