import React, { FC, useState } from "react";
import {
  Alert,
  App,
  Button,
  Col,
  Collapse,
  Flex,
  Input,
  InputNumber,
  Row,
  Select,
  Switch,
  Tag,
} from "antd";
import {
  DeleteOutlined,
  GlobalOutlined,
  InfoCircleOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import type {
  GraphicMode,
  Mood,
  NewsSceneSpec,
  SceneProvenance,
} from "@/types";
import {
  buildGdeltD3ChartScene,
  fetchGdeltCoverageContextClient,
} from "@/services/gdeltService";
import {
  buildEcbBigNumberScene,
  buildEcbD3ChartScene,
  fetchEcbSeriesClient,
  inferEcbSeriesIdForBeat,
  type EcbSeriesId,
} from "@/services/financeService";
import type {
  BigNumberSceneSpec,
  D3ChartSceneSpec,
  LayeredIllustrationSceneSpec,
  OfflineMapSceneSpec,
  QuoteSceneSpec,
  SceneTemplateType,
  WhiteboardSceneSpec,
} from "@/scenes/types";

export type SceneTemplateSelection =
  | "none"
  | "d3-chart"
  | "offline-map"
  | "whiteboard"
  | "layered-illustration"
  | "big-number"
  | "quote";

interface SceneConfigPanelProps {
  value?: NewsSceneSpec;
  onChange?: (next?: NewsSceneSpec) => void;
  segmentText?: string;
  legacyGraphicMode?: GraphicMode;
}

const PROVENANCE_OPTIONS: Array<{ value: SceneProvenance; label: string }> = [
  { value: "VERIFIED_PRESS", label: "Presse vérifiée" },
  { value: "PUBLIC_DATA", label: "Données publiques" },
  { value: "ORIGINAL_GRAPHIC", label: "Graphique original" },
  {
    value: "AI_RECONSTRUCTION",
    label: "Reconstitution IA (mention obligatoire)",
  },
];

const TEMPLATE_OPTIONS: Array<{
  value: SceneTemplateSelection;
  label: string;
}> = [
  { value: "none", label: "Automatique / Mode hérité" },
  { value: "d3-chart", label: "Graphique animé (D3)" },
  { value: "offline-map", label: "Carte vectorielle hors-ligne" },
  { value: "whiteboard", label: "Tableau blanc (Whiteboard)" },
  { value: "layered-illustration", label: "Illustration 2D multicouche" },
  { value: "big-number", label: "Grand chiffre clé" },
  { value: "quote", label: "Citation déclarative" },
];

const MOOD_TONE_OPTIONS: Array<{ value: Mood; label: string }> = [
  { value: "neutral", label: "Neutre" },
  { value: "hopeful", label: "Positif" },
  { value: "upbeat", label: "Dynamique" },
  { value: "mellow", label: "Calme" },
  { value: "dramatic", label: "Dramatique" },
  { value: "sad", label: "Grave" },
];

function extractShortHeadline(segmentText?: string): string {
  const clean = (segmentText || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > 64 ? `${clean.slice(0, 61)}…` : clean;
}

export function createDefaultSceneSpec(
  templateType: Exclude<SceneTemplateSelection, "none">,
  previous?: NewsSceneSpec,
  segmentText?: string
): NewsSceneSpec {
  const commonTitle =
    previous?.title || extractShortHeadline(segmentText) || undefined;
  const commonSource = previous?.sourceLabel;

  switch (templateType) {
    case "d3-chart":
      return {
        type: "d3-chart",
        provenance: previous?.provenance ?? "PUBLIC_DATA",
        sourceLabel: commonSource || "Données publiques",
        title: commonTitle || "Évolution des indicateurs clés",
        chartKind: "bar",
        unit: "%",
        data: [
          { label: "2023", value: 38 },
          { label: "2024", value: 49 },
          { label: "2025", value: 64, highlight: true },
        ],
        note: "Source : chiffres clés consolidés",
      };

    case "offline-map":
      return {
        type: "offline-map",
        provenance: previous?.provenance ?? "PUBLIC_DATA",
        sourceLabel: commonSource || "Repère géographique",
        placeName: "Paris",
        countryCode: "FR",
        regionFocus: "france",
        location: {
          lat: 48.8566,
          lon: 2.3522,
          zoomStart: 5.5,
          zoomEnd: 6.4,
        },
      };

    case "whiteboard":
      return {
        type: "whiteboard",
        provenance: previous?.provenance ?? "ORIGINAL_GRAPHIC",
        sourceLabel: commonSource,
        headline: commonTitle || "Ce qu'il faut retenir",
        paperStyle: "grid",
        elements: [
          {
            kind: "box",
            label: "1. Constat initial",
            xNorm: 0.06,
            yNorm: 0.08,
            wNorm: 0.86,
            hNorm: 0.22,
          },
          {
            kind: "arrow",
            label: "Impact direct",
            xNorm: 0.48,
            yNorm: 0.34,
            toXNorm: 0.48,
            toYNorm: 0.56,
          },
          {
            kind: "callout",
            label: "2. Conséquence majeure",
            xNorm: 0.06,
            yNorm: 0.6,
            wNorm: 0.86,
            hNorm: 0.24,
          },
        ],
      };

    case "layered-illustration":
      return {
        type: "layered-illustration",
        provenance: previous?.provenance ?? "AI_RECONSTRUCTION",
        sourceLabel: commonSource,
        title: commonTitle || "Contexte visuel",
        moodTone: "neutral",
        layers: [
          {
            id: "layer-sky",
            shape: "sky",
            xNorm: 0.5,
            yNorm: 0.24,
            scale: 1,
            parallaxSpeed: 0.25,
          },
          {
            id: "layer-horizon",
            shape: "horizon",
            xNorm: 0.5,
            yNorm: 0.78,
            scale: 1,
            parallaxSpeed: 0.5,
          },
          {
            id: "layer-silhouette",
            shape: "silhouette",
            label: "Institution / Lieu",
            xNorm: 0.5,
            yNorm: 0.58,
            scale: 1,
            parallaxSpeed: 0.9,
          },
          {
            id: "layer-tag",
            shape: "caption-tag",
            label: "Point de repère",
            xNorm: 0.5,
            yNorm: 0.3,
            scale: 1,
            parallaxSpeed: 1.2,
          },
        ],
      };

    case "big-number":
      return {
        type: "big-number",
        provenance: previous?.provenance ?? "ORIGINAL_GRAPHIC",
        sourceLabel: commonSource,
        formattedValue: "42 %",
        unit: "%",
        badgeLabel: "LE CHIFFRE CLÉ",
        contextText: commonTitle || "Donnée marquante du sujet",
      };

    case "quote":
      return {
        type: "quote",
        provenance: previous?.provenance ?? "VERIFIED_PRESS",
        sourceLabel: commonSource,
        quote:
          segmentText?.trim() ||
          "Une décision structurante pour les prochains mois.",
        speaker: "Porte-parole",
        role: "Déclaration officielle",
        badgeLabel: "DÉCLARATION",
      };
  }
}

function getSelectedTemplate(value?: NewsSceneSpec): SceneTemplateSelection {
  if (!value) return "none";
  const supported: SceneTemplateType[] = [
    "d3-chart",
    "offline-map",
    "whiteboard",
    "layered-illustration",
    "big-number",
    "quote",
  ];
  return supported.includes(value.type)
    ? (value.type as SceneTemplateSelection)
    : "none";
}

function suggestGdeltQueryFromText(segmentText?: string): string {
  const clean = (segmentText || "")
    .replace(/[«»"'(),.!?;:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "France économie";
  const stopWords = new Set([
    "dans",
    "pour",
    "avec",
    "sans",
    "sous",
    "sur",
    "cette",
    "cest",
    "sont",
    "être",
    "avoir",
    "mais",
    "donc",
    "entre",
    "plus",
    "moins",
    "tout",
    "tous",
    "elle",
    "elles",
    "nous",
    "vous",
    "leur",
    "leurs",
    "france",
    "selon",
    "alors",
    "ainsi",
  ]);
  const words = clean
    .split(" ")
    .filter((w) => w.length >= 4 && !stopWords.has(w.toLowerCase()))
    .slice(0, 3);
  return words.join(" ") || clean.split(" ").slice(0, 3).join(" ");
}

export const SceneConfigPanel: FC<SceneConfigPanelProps> = ({
  value,
  onChange,
  segmentText,
  legacyGraphicMode,
}) => {
  const { message } = App.useApp();
  const selectedType = getSelectedTemplate(value);
  const [expandedKeys, setExpandedKeys] = useState<string[]>(
    value ? ["scene-config"] : []
  );
  const [gdeltQuery, setGdeltQuery] = useState<string>(() =>
    suggestGdeltQueryFromText(segmentText)
  );
  const [gdeltTimespan, setGdeltTimespan] = useState<"24h" | "7d" | "30d">("7d");
  const [gdeltMode, setGdeltMode] = useState<"timelinevol" | "timelinetone">(
    "timelinevol"
  );
  const [gdeltLoading, setGdeltLoading] = useState(false);
  const [gdeltWarning, setGdeltWarning] = useState<string | null>(null);
  const [ecbSeries, setEcbSeries] = useState<EcbSeriesId>(() =>
    inferEcbSeriesIdForBeat(segmentText || "")
  );
  const [ecbKind, setEcbKind] = useState<"d3-chart" | "big-number">("d3-chart");
  const [ecbLoading, setEcbLoading] = useState(false);
  const [ecbWarning, setEcbWarning] = useState<string | null>(null);

  const emit = (next?: NewsSceneSpec) => {
    onChange?.(next);
  };

  const handleLoadEcbData = async () => {
    setEcbLoading(true);
    setEcbWarning(null);
    try {
      const data = await fetchEcbSeriesClient({
        series: ecbSeries,
        lastNObservations: 10,
      });
      if (!data.ok || !data.success || data.degraded || data.values.length === 0) {
        setEcbWarning(
          data.error ||
            "Aucune série BCE exploitable pour le moment (mode dégradé sans blocage)."
        );
        return;
      }
      const spec =
        ecbKind === "big-number"
          ? buildEcbBigNumberScene(data)
          : buildEcbD3ChartScene(data);
      emit(spec);
      if (!expandedKeys.includes("scene-config")) {
        setExpandedKeys(["scene-config"]);
      }
      message.success(
        ecbKind === "big-number"
          ? `Chiffre clé BCE (${data.seriesId}) importé.`
          : `Courbe BCE (${data.seriesId}) importée dans la scène graphique.`
      );
    } finally {
      setEcbLoading(false);
    }
  };

  const handleLoadGdeltChart = async () => {
    const query = (gdeltQuery || suggestGdeltQueryFromText(segmentText)).trim();
    if (!query) {
      setGdeltWarning("Saisissez un mot-clé pour interroger GDELT.");
      return;
    }
    setGdeltLoading(true);
    setGdeltWarning(null);
    try {
      const ctx = await fetchGdeltCoverageContextClient({
        query,
        timespan: gdeltTimespan,
        mode: gdeltMode,
      });
      if (!ctx.success || ctx.degraded || ctx.points.length === 0) {
        setGdeltWarning(
          ctx.error ||
            "Aucune série GDELT exploitable pour cette requête (mode dégradé sans blocage)."
        );
        return;
      }
      const chartSpec = buildGdeltD3ChartScene(ctx, {
        title: `Couverture : ${query}`,
      });
      emit(chartSpec);
      if (!expandedKeys.includes("scene-config")) {
        setExpandedKeys(["scene-config"]);
      }
      message.success("Courbe GDELT importée dans la scène graphique.");
    } finally {
      setGdeltLoading(false);
    }
  };

  const handleTemplateChange = (nextType: SceneTemplateSelection) => {
    if (nextType === "none") {
      emit(undefined);
      return;
    }
    const nextSpec = createDefaultSceneSpec(nextType, value, segmentText);
    emit(nextSpec);
    if (!expandedKeys.includes("scene-config")) {
      setExpandedKeys(["scene-config"]);
    }
  };

  const updateCommon = (
    patch: Partial<Pick<NewsSceneSpec, "provenance" | "sourceLabel" | "title">>
  ) => {
    if (!value) return;
    emit({ ...value, ...patch } as NewsSceneSpec);
  };

  const renderD3ChartControls = (spec: D3ChartSceneSpec) => {
    const updateChart = (patch: Partial<D3ChartSceneSpec>) =>
      emit({ ...spec, ...patch });

    const updateDatum = (
      idx: number,
      patch: Partial<D3ChartSceneSpec["data"][number]>
    ) => {
      const nextData = spec.data.map((d, i) => (i === idx ? { ...d, ...patch } : d));
      updateChart({ data: nextData });
    };

    const addDatum = () => {
      updateChart({
        data: [
          ...spec.data,
          { label: `Point ${spec.data.length + 1}`, value: 50 },
        ],
      });
    };

    const removeDatum = (idx: number) => {
      if (spec.data.length <= 1) return;
      updateChart({ data: spec.data.filter((_, i) => i !== idx) });
    };

    return (
      <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-700">
        <Row gutter={[8, 8]}>
          <Col xs={24} sm={12}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Type de graphique
            </div>
            <Select
              size="small"
              className="w-full"
              value={spec.chartKind}
              onChange={(chartKind) => updateChart({ chartKind })}
              options={[
                { value: "bar", label: "Barres animées" },
                { value: "line", label: "Courbe d'évolution" },
                { value: "comparison", label: "Comparatif" },
                { value: "timeline", label: "Chronologie / Étapes" },
              ]}
            />
          </Col>
          <Col xs={24} sm={12}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Unité (%, €, M€…)
            </div>
            <Input
              size="small"
              value={spec.unit ?? ""}
              placeholder="% ou €"
              onChange={(e) => updateChart({ unit: e.target.value || undefined })}
            />
          </Col>
          <Col xs={24} sm={12}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Titre du graphique
            </div>
            <Input
              size="small"
              value={spec.title ?? ""}
              placeholder="Titre affiché au-dessus"
              onChange={(e) => updateChart({ title: e.target.value || undefined })}
            />
          </Col>
          <Col xs={24} sm={12}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Note de bas de graphique
            </div>
            <Input
              size="small"
              value={spec.note ?? ""}
              placeholder="Précision ou méthodologie"
              onChange={(e) => updateChart({ note: e.target.value || undefined })}
            />
          </Col>
        </Row>

        <div>
          <Flex justify="space-between" align="center" className="mb-1.5">
            <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              Points de données ({spec.data.length})
            </span>
            <Button size="small" icon={<PlusOutlined />} onClick={addDatum}>
              Ajouter
            </Button>
          </Flex>
          <div className="space-y-1.5">
            {spec.data.map((datum, idx) => (
              <Flex key={`d3-row-${idx}`} gap={6} align="center">
                <Input
                  size="small"
                  value={datum.label}
                  placeholder="Libellé"
                  className="flex-1 min-w-0"
                  onChange={(e) => updateDatum(idx, { label: e.target.value })}
                />
                <InputNumber
                  size="small"
                  value={datum.value}
                  className="w-24"
                  onChange={(val) =>
                    updateDatum(idx, { value: typeof val === "number" ? val : 0 })
                  }
                />
                <Switch
                  size="small"
                  checked={Boolean(datum.highlight)}
                  checkedChildren="Clé"
                  unCheckedChildren="Std"
                  onChange={(checked) => updateDatum(idx, { highlight: checked })}
                />
                <Button
                  size="small"
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  disabled={spec.data.length <= 1}
                  onClick={() => removeDatum(idx)}
                />
              </Flex>
            ))}
          </div>
        </div>

        <div className="p-2 rounded bg-slate-100/80 dark:bg-slate-800/60 space-y-1.5">
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
            Encadré micro-contexte (Définition à l&apos;écran)
          </div>
          <Row gutter={[8, 6]}>
            <Col xs={24} sm={8}>
              <Input
                size="small"
                value={spec.callout?.term ?? ""}
                placeholder="Terme clé (ex. BCE, OQTF)"
                onChange={(e) => {
                  const term = e.target.value;
                  const definition = spec.callout?.definition ?? "";
                  updateChart({
                    callout:
                      term.trim() || definition.trim()
                        ? { term, definition }
                        : undefined,
                  });
                }}
              />
            </Col>
            <Col xs={24} sm={16}>
              <Input
                size="small"
                value={spec.callout?.definition ?? ""}
                placeholder="Définition courte affichée dans la zone sécurisée"
                onChange={(e) => {
                  const definition = e.target.value;
                  const term = spec.callout?.term ?? "";
                  updateChart({
                    callout:
                      term.trim() || definition.trim()
                        ? { term, definition }
                        : undefined,
                  });
                }}
              />
            </Col>
          </Row>
        </div>
      </div>
    );
  };

  const renderOfflineMapControls = (spec: OfflineMapSceneSpec) => {
    const updateMap = (patch: Partial<OfflineMapSceneSpec>) =>
      emit({ ...spec, ...patch });

    const updateLoc = (patch: Partial<OfflineMapSceneSpec["location"]>) =>
      updateMap({ location: { ...spec.location, ...patch } });

    const hasSecondary = Boolean(spec.secondaryLocation);

    return (
      <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-700">
        <Row gutter={[8, 8]}>
          <Col xs={24} sm={10}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Lieu principal
            </div>
            <Input
              size="small"
              value={spec.placeName ?? ""}
              placeholder="Paris, Bruxelles..."
              onChange={(e) =>
                updateMap({ placeName: e.target.value || undefined })
              }
            />
          </Col>
          <Col xs={12} sm={8}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Cadrage régional
            </div>
            <Select
              size="small"
              className="w-full"
              value={spec.regionFocus ?? "france"}
              onChange={(regionFocus) => updateMap({ regionFocus })}
              options={[
                { value: "france", label: "France" },
                { value: "europe", label: "Europe" },
                { value: "world", label: "Monde" },
              ]}
            />
          </Col>
          <Col xs={12} sm={6}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Code ISO
            </div>
            <Input
              size="small"
              maxLength={3}
              value={spec.countryCode ?? ""}
              placeholder="FR"
              onChange={(e) =>
                updateMap({
                  countryCode: e.target.value.toUpperCase() || undefined,
                })
              }
            />
          </Col>
          <Col xs={12} sm={6}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Latitude
            </div>
            <InputNumber
              size="small"
              step={0.1}
              className="w-full"
              value={spec.location.lat}
              onChange={(v) =>
                updateLoc({ lat: typeof v === "number" ? v : 48.8566 })
              }
            />
          </Col>
          <Col xs={12} sm={6}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Longitude
            </div>
            <InputNumber
              size="small"
              step={0.1}
              className="w-full"
              value={spec.location.lon}
              onChange={(v) =>
                updateLoc({ lon: typeof v === "number" ? v : 2.3522 })
              }
            />
          </Col>
          <Col xs={12} sm={6}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Zoom départ
            </div>
            <InputNumber
              size="small"
              min={1}
              max={14}
              step={0.5}
              className="w-full"
              value={spec.location.zoomStart ?? 5.5}
              onChange={(v) =>
                updateLoc({ zoomStart: typeof v === "number" ? v : 5.5 })
              }
            />
          </Col>
          <Col xs={12} sm={6}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Zoom fin
            </div>
            <InputNumber
              size="small"
              min={1}
              max={14}
              step={0.5}
              className="w-full"
              value={spec.location.zoomEnd ?? 6.4}
              onChange={(v) =>
                updateLoc({ zoomEnd: typeof v === "number" ? v : 6.4 })
              }
            />
          </Col>
        </Row>

        <div className="p-2 rounded bg-slate-100/80 dark:bg-slate-800/60">
          <Flex justify="space-between" align="center" className="mb-1.5">
            <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              Second repère / Trajet animé
            </span>
            <Switch
              size="small"
              checked={hasSecondary}
              onChange={(checked) => {
                if (checked) {
                  updateMap({
                    secondaryLabel: spec.secondaryLabel || "Destination",
                    secondaryLocation: { lat: 50.8503, lon: 4.3517 },
                  });
                } else {
                  updateMap({
                    secondaryLocation: undefined,
                    secondaryLabel: undefined,
                  });
                }
              }}
            />
          </Flex>
          {hasSecondary && spec.secondaryLocation && (
            <Row gutter={[8, 6]}>
              <Col xs={24} sm={10}>
                <Input
                  size="small"
                  placeholder="Libellé du 2ᵉ repère"
                  value={spec.secondaryLabel ?? ""}
                  onChange={(e) =>
                    updateMap({ secondaryLabel: e.target.value || undefined })
                  }
                />
              </Col>
              <Col xs={12} sm={7}>
                <InputNumber
                  size="small"
                  step={0.1}
                  className="w-full"
                  placeholder="Lat 2"
                  value={spec.secondaryLocation.lat}
                  onChange={(v) =>
                    updateMap({
                      secondaryLocation: {
                        ...spec.secondaryLocation!,
                        lat: typeof v === "number" ? v : 50.85,
                      },
                    })
                  }
                />
              </Col>
              <Col xs={12} sm={7}>
                <InputNumber
                  size="small"
                  step={0.1}
                  className="w-full"
                  placeholder="Lon 2"
                  value={spec.secondaryLocation.lon}
                  onChange={(v) =>
                    updateMap({
                      secondaryLocation: {
                        ...spec.secondaryLocation!,
                        lon: typeof v === "number" ? v : 4.35,
                      },
                    })
                  }
                />
              </Col>
            </Row>
          )}
        </div>
      </div>
    );
  };

  const renderWhiteboardControls = (spec: WhiteboardSceneSpec) => {
    const updateWb = (patch: Partial<WhiteboardSceneSpec>) =>
      emit({ ...spec, ...patch });

    const updateElement = (
      idx: number,
      patch: Partial<WhiteboardSceneSpec["elements"][number]>
    ) => {
      const next = spec.elements.map((el, i) => (i === idx ? { ...el, ...patch } : el));
      updateWb({ elements: next });
    };

    const addElement = () => {
      const yOffset = Math.min(0.75, 0.12 + spec.elements.length * 0.2);
      updateWb({
        elements: [
          ...spec.elements,
          {
            kind: "callout",
            label: `Étape ${spec.elements.length + 1}`,
            xNorm: 0.08,
            yNorm: Number(yOffset.toFixed(2)),
            wNorm: 0.84,
            hNorm: 0.2,
          },
        ],
      });
    };

    const removeElement = (idx: number) => {
      if (spec.elements.length <= 1) return;
      updateWb({ elements: spec.elements.filter((_, i) => i !== idx) });
    };

    return (
      <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-700">
        <Row gutter={[8, 8]}>
          <Col xs={24} sm={14}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Titre du tableau blanc
            </div>
            <Input
              size="small"
              value={spec.headline ?? ""}
              placeholder="Titre manuscrit en haut"
              onChange={(e) =>
                updateWb({ headline: e.target.value || undefined })
              }
            />
          </Col>
          <Col xs={24} sm={10}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Style de papier
            </div>
            <Select
              size="small"
              className="w-full"
              value={spec.paperStyle ?? "grid"}
              onChange={(paperStyle) => updateWb({ paperStyle })}
              options={[
                { value: "grid", label: "Quadrillé éditorial" },
                { value: "warm", label: "Papier chaud ligné" },
                { value: "blueprint", label: "Plan bleu (Blueprint)" },
              ]}
            />
          </Col>
        </Row>

        <div>
          <Flex justify="space-between" align="center" className="mb-1.5">
            <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              Éléments esquissés ({spec.elements.length})
            </span>
            <Button size="small" icon={<PlusOutlined />} onClick={addElement}>
              Ajouter étape
            </Button>
          </Flex>
          <div className="space-y-1.5">
            {spec.elements.map((el, idx) => (
              <Flex key={`wb-el-${idx}`} gap={6} align="center" wrap="wrap">
                <Select
                  size="small"
                  className="w-28"
                  value={el.kind}
                  onChange={(kind) => updateElement(idx, { kind })}
                  options={[
                    { value: "box", label: "Cadre" },
                    { value: "callout", label: "Encadré clé" },
                    { value: "circle", label: "Cercle" },
                    { value: "arrow", label: "Flèche" },
                    { value: "underline", label: "Souligné" },
                  ]}
                />
                <Input
                  size="small"
                  value={el.label ?? ""}
                  placeholder="Texte de l'élément"
                  className="flex-1 min-w-[120px]"
                  onChange={(e) =>
                    updateElement(idx, { label: e.target.value || undefined })
                  }
                />
                <InputNumber
                  size="small"
                  min={0}
                  max={1}
                  step={0.05}
                  value={el.xNorm}
                  className="w-16"
                  title="Position X (0-1)"
                  onChange={(v) =>
                    updateElement(idx, { xNorm: typeof v === "number" ? v : 0.1 })
                  }
                />
                <InputNumber
                  size="small"
                  min={0}
                  max={1}
                  step={0.05}
                  value={el.yNorm}
                  className="w-16"
                  title="Position Y (0-1)"
                  onChange={(v) =>
                    updateElement(idx, { yNorm: typeof v === "number" ? v : 0.2 })
                  }
                />
                <Button
                  size="small"
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  disabled={spec.elements.length <= 1}
                  onClick={() => removeElement(idx)}
                />
              </Flex>
            ))}
          </div>
        </div>

        <div className="p-2 rounded bg-slate-100/80 dark:bg-slate-800/60 space-y-1.5">
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
            Encadré micro-contexte (Définition à l&apos;écran)
          </div>
          <Row gutter={[8, 6]}>
            <Col xs={24} sm={8}>
              <Input
                size="small"
                value={spec.callout?.term ?? ""}
                placeholder="Terme clé (ex. PIB, Déficit)"
                onChange={(e) => {
                  const term = e.target.value;
                  const definition = spec.callout?.definition ?? "";
                  updateWb({
                    callout:
                      term.trim() || definition.trim()
                        ? { term, definition }
                        : undefined,
                  });
                }}
              />
            </Col>
            <Col xs={24} sm={16}>
              <Input
                size="small"
                value={spec.callout?.definition ?? ""}
                placeholder="Définition courte affichée dans la zone sécurisée"
                onChange={(e) => {
                  const definition = e.target.value;
                  const term = spec.callout?.term ?? "";
                  updateWb({
                    callout:
                      term.trim() || definition.trim()
                        ? { term, definition }
                        : undefined,
                  });
                }}
              />
            </Col>
          </Row>
        </div>
      </div>
    );
  };

  const renderLayeredIllustrationControls = (
    spec: LayeredIllustrationSceneSpec
  ) => {
    const updateIllu = (patch: Partial<LayeredIllustrationSceneSpec>) =>
      emit({ ...spec, ...patch });

    const updateLayer = (
      idx: number,
      patch: Partial<LayeredIllustrationSceneSpec["layers"][number]>
    ) => {
      const next = spec.layers.map((l, i) => (i === idx ? { ...l, ...patch } : l));
      updateIllu({ layers: next });
    };

    const addLayer = () => {
      updateIllu({
        layers: [
          ...spec.layers,
          {
            id: `layer-${Date.now()}-${spec.layers.length}`,
            shape: "prop",
            label: "Élément visuel",
            xNorm: 0.5,
            yNorm: 0.45,
            scale: 1,
            parallaxSpeed: 1,
          },
        ],
      });
    };

    const removeLayer = (idx: number) => {
      if (spec.layers.length <= 1) return;
      updateIllu({ layers: spec.layers.filter((_, i) => i !== idx) });
    };

    return (
      <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-700">
        <Row gutter={[8, 8]}>
          <Col xs={24} sm={14}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Titre de l&apos;illustration
            </div>
            <Input
              size="small"
              value={spec.title ?? ""}
              placeholder="Titre éditorial"
              onChange={(e) =>
                updateIllu({ title: e.target.value || undefined })
              }
            />
          </Col>
          <Col xs={24} sm={10}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Ambiance lumineuse
            </div>
            <Select
              size="small"
              className="w-full"
              value={spec.moodTone ?? "neutral"}
              onChange={(moodTone) => updateIllu({ moodTone })}
              options={MOOD_TONE_OPTIONS}
            />
          </Col>
        </Row>

        <div>
          <Flex justify="space-between" align="center" className="mb-1.5">
            <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              Couches vectorielles ({spec.layers.length})
            </span>
            <Button size="small" icon={<PlusOutlined />} onClick={addLayer}>
              Ajouter couche
            </Button>
          </Flex>
          <div className="space-y-1.5">
            {spec.layers.map((layer, idx) => (
              <Flex key={layer.id || idx} gap={6} align="center" wrap="wrap">
                <Select
                  size="small"
                  className="w-32"
                  value={layer.shape}
                  onChange={(shape) => updateLayer(idx, { shape })}
                  options={[
                    { value: "sky", label: "Ciel / Halo" },
                    { value: "horizon", label: "Horizon" },
                    { value: "silhouette", label: "Silhouette" },
                    { value: "prop", label: "Objet / Symbole" },
                    { value: "badge", label: "Pastille" },
                    { value: "caption-tag", label: "Étiquette repère" },
                  ]}
                />
                <Input
                  size="small"
                  value={layer.label ?? ""}
                  placeholder="Libellé (optionnel)"
                  className="flex-1 min-w-[110px]"
                  onChange={(e) =>
                    updateLayer(idx, { label: e.target.value || undefined })
                  }
                />
                <InputNumber
                  size="small"
                  min={0}
                  max={2.5}
                  step={0.1}
                  value={layer.parallaxSpeed ?? 1}
                  className="w-16"
                  title="Vitesse parallaxe"
                  onChange={(v) =>
                    updateLayer(idx, {
                      parallaxSpeed: typeof v === "number" ? v : 1,
                    })
                  }
                />
                <Button
                  size="small"
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  disabled={spec.layers.length <= 1}
                  onClick={() => removeLayer(idx)}
                />
              </Flex>
            ))}
          </div>
        </div>
      </div>
    );
  };

  const renderBigNumberControls = (spec: BigNumberSceneSpec) => {
    const updateNum = (patch: Partial<BigNumberSceneSpec>) =>
      emit({ ...spec, ...patch });

    return (
      <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-700">
        <Row gutter={[8, 8]}>
          <Col xs={12} sm={8}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Chiffre affiché
            </div>
            <Input
              size="small"
              value={spec.formattedValue ?? ""}
              placeholder="42 %"
              onChange={(e) =>
                updateNum({ formattedValue: e.target.value || undefined })
              }
            />
          </Col>
          <Col xs={12} sm={6}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Unité
            </div>
            <Input
              size="small"
              value={spec.unit ?? ""}
              placeholder="%"
              onChange={(e) => updateNum({ unit: e.target.value || undefined })}
            />
          </Col>
          <Col xs={24} sm={10}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Badge en-tête
            </div>
            <Input
              size="small"
              value={spec.badgeLabel ?? ""}
              placeholder="LE CHIFFRE CLÉ"
              onChange={(e) =>
                updateNum({ badgeLabel: e.target.value || undefined })
              }
            />
          </Col>
          <Col xs={24}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Texte contextuel
            </div>
            <Input
              size="small"
              value={spec.contextText ?? ""}
              placeholder="Explication courte sous le chiffre"
              onChange={(e) =>
                updateNum({ contextText: e.target.value || undefined })
              }
            />
          </Col>
        </Row>
      </div>
    );
  };

  const renderQuoteControls = (spec: QuoteSceneSpec) => {
    const updateQuote = (patch: Partial<QuoteSceneSpec>) =>
      emit({ ...spec, ...patch });

    return (
      <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-700">
        <div>
          <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
            Texte de la citation
          </div>
          <Input.TextArea
            rows={2}
            size="small"
            value={spec.quote}
            placeholder="Citation exacte"
            onChange={(e) => updateQuote({ quote: e.target.value })}
          />
        </div>
        <Row gutter={[8, 8]}>
          <Col xs={12} sm={8}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Intervenant
            </div>
            <Input
              size="small"
              value={spec.speaker ?? ""}
              placeholder="Nom"
              onChange={(e) =>
                updateQuote({ speaker: e.target.value || undefined })
              }
            />
          </Col>
          <Col xs={12} sm={8}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Fonction
            </div>
            <Input
              size="small"
              value={spec.role ?? ""}
              placeholder="Rôle / Titre"
              onChange={(e) =>
                updateQuote({ role: e.target.value || undefined })
              }
            />
          </Col>
          <Col xs={24} sm={8}>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
              Badge
            </div>
            <Input
              size="small"
              value={spec.badgeLabel ?? ""}
              placeholder="DÉCLARATION"
              onChange={(e) =>
                updateQuote({ badgeLabel: e.target.value || undefined })
              }
            />
          </Col>
        </Row>
      </div>
    );
  };

  const activeTemplateLabel =
    TEMPLATE_OPTIONS.find((opt) => opt.value === selectedType)?.label ||
    "Scène structurée";

  return (
    <Collapse
      size="small"
      activeKey={expandedKeys}
      onChange={(keys) =>
        setExpandedKeys(Array.isArray(keys) ? keys.map(String) : [String(keys)])
      }
      className="bg-slate-50/80 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 rounded-md"
      items={[
        {
          key: "scene-config",
          label: (
            <Flex align="center" justify="space-between" className="w-full pr-1">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Scène Visuelle Structurée
              </span>
              <Flex align="center" gap={6}>
                {value ? (
                  <>
                    <Tag color="blue" className="text-[10px] m-0">
                      {activeTemplateLabel}
                    </Tag>
                    {value.provenance === "AI_RECONSTRUCTION" && (
                      <Tag color="gold" className="text-[10px] m-0">
                        Reconstitution visuelle
                      </Tag>
                    )}
                  </>
                ) : (
                  <Tag className="text-[10px] m-0">
                    Hérité ({legacyGraphicMode || "auto"})
                  </Tag>
                )}
              </Flex>
            </Flex>
          ),
          children: (
            <div className="space-y-2.5">
              <Row gutter={[8, 8]}>
                <Col xs={24} sm={value ? 8 : 24}>
                  <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Modèle de scène Canvas 2D
                  </div>
                  <Select
                    size="small"
                    className="w-full"
                    value={selectedType}
                    onChange={handleTemplateChange}
                    options={TEMPLATE_OPTIONS}
                  />
                </Col>

                {value && (
                  <>
                    <Col xs={24} sm={8}>
                      <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Provenance éditoriale
                      </div>
                      <Select
                        size="small"
                        className="w-full"
                        value={value.provenance}
                        onChange={(provenance) => updateCommon({ provenance })}
                        options={PROVENANCE_OPTIONS}
                      />
                    </Col>
                    <Col xs={24} sm={8}>
                      <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Source affichée
                      </div>
                      <Input
                        size="small"
                        value={value.sourceLabel ?? ""}
                        placeholder="INSEE, AFP, Ministère..."
                        onChange={(e) =>
                          updateCommon({
                            sourceLabel: e.target.value || undefined,
                          })
                        }
                      />
                    </Col>
                  </>
                )}
              </Row>

              {value?.provenance === "AI_RECONSTRUCTION" && (
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200">
                  <InfoCircleOutlined className="shrink-0" />
                  <span>
                    La mention « Reconstitution visuelle » sera incrustée
                    automatiquement dans la zone sécurisée.
                  </span>
                </div>
              )}

              {(selectedType === "none" || selectedType === "d3-chart") && (
                <div className="p-2 rounded bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 space-y-1.5">
                  <Flex justify="space-between" align="center" wrap="wrap" gap={6}>
                    <span className="text-[11px] font-semibold text-sky-900 dark:text-sky-200 flex items-center gap-1">
                      <GlobalOutlined /> Contexte médiatique mondial (GDELT DOC 2.0)
                    </span>
                    <Tag color="cyan" className="text-[10px] m-0">
                      Données publiques
                    </Tag>
                  </Flex>
                  <Flex gap={6} wrap="wrap" align="center">
                    <Input
                      size="small"
                      className="flex-1 min-w-[140px]"
                      value={gdeltQuery}
                      placeholder="Sujet ou mot-clé GDELT"
                      onChange={(e) => setGdeltQuery(e.target.value)}
                    />
                    <Select
                      size="small"
                      className="w-20"
                      value={gdeltTimespan}
                      onChange={setGdeltTimespan}
                      options={[
                        { value: "24h", label: "24h" },
                        { value: "7d", label: "7 j" },
                        { value: "30d", label: "30 j" },
                      ]}
                    />
                    <Select
                      size="small"
                      className="w-32"
                      value={gdeltMode}
                      onChange={setGdeltMode}
                      options={[
                        { value: "timelinevol", label: "Volume média" },
                        { value: "timelinetone", label: "Tonalité média" },
                      ]}
                    />
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      icon={<GlobalOutlined />}
                      loading={gdeltLoading}
                      onClick={() => void handleLoadGdeltChart()}
                    >
                      Graphique GDELT
                    </Button>
                  </Flex>
                  {gdeltWarning && (
                    <Alert
                      type="warning"
                      showIcon
                      title={<span className="text-[11px]">{gdeltWarning}</span>}
                      className="py-1 px-2"
                    />
                  )}
                </div>
              )}

              {(selectedType === "none" ||
                selectedType === "d3-chart" ||
                selectedType === "big-number") && (
                <div className="p-2.5 rounded-md border border-indigo-200 dark:border-indigo-900 bg-indigo-50/60 dark:bg-indigo-950/30 space-y-2">
                  <Flex justify="space-between" align="center" wrap="wrap" gap={6}>
                    <span className="text-[11px] font-semibold text-indigo-800 dark:text-indigo-200 flex items-center gap-1.5">
                      <InfoCircleOutlined /> Données macroéconomiques (BCE / ECB Data Portal)
                    </span>
                    <Tag color="geekblue" className="text-[10px] m-0">
                      Source officielle BCE
                    </Tag>
                  </Flex>
                  <Flex gap={6} wrap="wrap" align="center">
                    <Select
                      size="small"
                      className="flex-1 min-w-[160px]"
                      value={ecbSeries}
                      onChange={setEcbSeries}
                      options={[
                        { value: "EXR", label: "Change EUR/USD (EXR)" },
                        { value: "FM", label: "Taux directeur BCE (FM)" },
                        { value: "ICP", label: "Inflation zone euro IPCH (ICP)" },
                      ]}
                    />
                    <Select
                      size="small"
                      className="w-32"
                      value={ecbKind}
                      onChange={setEcbKind}
                      options={[
                        { value: "d3-chart", label: "Courbe D3" },
                        { value: "big-number", label: "Chiffre clé" },
                      ]}
                    />
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      loading={ecbLoading}
                      onClick={() => void handleLoadEcbData()}
                    >
                      Charger BCE
                    </Button>
                  </Flex>
                  {ecbWarning && (
                    <Alert
                      type="warning"
                      showIcon
                      title={<span className="text-[11px]">{ecbWarning}</span>}
                      className="py-1 px-2"
                    />
                  )}
                </div>
              )}

              {value?.type === "d3-chart" && renderD3ChartControls(value)}
              {value?.type === "offline-map" && renderOfflineMapControls(value)}
              {value?.type === "whiteboard" && renderWhiteboardControls(value)}
              {value?.type === "layered-illustration" &&
                renderLayeredIllustrationControls(value)}
              {value?.type === "big-number" && renderBigNumberControls(value)}
              {value?.type === "quote" && renderQuoteControls(value)}
            </div>
          ),
        },
      ]}
    />
  );
};

export default SceneConfigPanel;
