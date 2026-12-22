import React, { FC, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Radio,
  Row,
  Select,
  Slider,
  Space,
  Switch,
  Tabs,
  Tag,
  Typography,
} from "antd";
import {
  ArrowLeftOutlined,
  ExperimentOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import {
  ANIME_MOTION_PRESET_IDS,
  type AnimeMotionPresetId,
  getAnimeJsVersion,
  sampleAnimePreset,
} from "@/scenes/animeMotionBridge";
import {
  animateCardStaggerEntry,
  animatePanelReveal,
  animateSvgLineDraw,
  prefersReducedMotion,
} from "@/lib/uiMotion";
import { renderFrameAtTime } from "@/scenes/renderFrameAtTime";
import { buildTimelineSpecFromManuscripts } from "@/scenes/renderSpec";
import { createSceneGeometryCache } from "@/scenes/registry";
import { shouldShowVsMapOverlay } from "@/scenes/templates/OfflineMapScene";
import type { TtsWord } from "@/services/ttsService";
import type {
  EditorialLayoutMode,
  EditorialStylePresetId,
  ProcessedManuscript,
} from "@/types";

const { Title, Text, Paragraph } = Typography;

interface UiLabPageProps {
  onNavigateHome: () => void;
}

type BroadcastFixtureId =
  | "split-9x16"
  | "horizontal-16x9"
  | "domestic-map-fr"
  | "dual-perspective-vs"
  | "arabic-rtl";

interface BroadcastFixture {
  id: BroadcastFixtureId;
  label: string;
  description: string;
  width: number;
  height: number;
  editorialLayoutMode: EditorialLayoutMode;
  stylePreset: EditorialStylePresetId;
  manuscript: ProcessedManuscript;
  ttsWords: Record<string, TtsWord[]>;
  vsOverlayExpected: boolean;
}

function makeWordTimings(segmentText: string, durationSec: number): TtsWord[] {
  const words = segmentText.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const slice = (durationSec * 0.92) / words.length;
  return words.map((word, idx) => ({
    text: word,
    offsetSec: Number((idx * slice).toFixed(3)),
    durationSec: Number(slice.toFixed(3)),
  }));
}

function buildBroadcastFixtures(): BroadcastFixture[] {
  const durationSec = 4.0;

  const frSplitText =
    "À Paris, 18 000 manifestants demandent des mesures sur le pouvoir d'achat.";
  const frSplit: BroadcastFixture = {
    id: "split-9x16",
    label: "9:16 Broadcast Split · keyStatCard + impactTag + geoBridge",
    description:
      "Format vertical 1080×1920 avec tiers supérieur, carte de chiffre clé, badge d'impact, pont géographique et sous-titres FR.",
    width: 1080,
    height: 1920,
    editorialLayoutMode: "broadcast-split",
    stylePreset: "e24-modern",
    vsOverlayExpected: false,
    manuscript: {
      meta: {
        title: "Manifestations du 19 décembre à Paris",
        pubdate: "2026-12-19T08:00:00Z",
        byline: "Rédaction Studio",
        editorialLayoutMode: "broadcast-split",
        storyFormatMode: "DAILY_NEWS",
        appliedStoryFormat: "DAILY_NEWS",
      },
      segments: [
        {
          id: "lab-split-seg-1",
          type: "segment",
          category: "France",
          storyNumber: 1,
          style: "bottom",
          mood: "neutral",
          cameraMovement: "zoom-in",
          text: frSplitText,
          start: 0,
          end: durationSec,
          texts: [
            {
              type: "text",
              line_id: 1,
              text: frSplitText,
              displayText: frSplitText,
              who: "default",
              start: 0,
              end: durationSec,
            },
          ],
          directorCue: {
            geoAnchor: "À Paris",
            geoBridge: "France · Île-de-France",
            impactTag: "TRANSPORTS PERTURBÉS",
            keyStatCard: {
              value: "18 000",
              label: "manifestants recensés",
              source: "Préfecture",
            },
            kineticWords: ["18 000", "Paris", "pouvoir d'achat"],
            rhythmPattern: "impact-stat",
          },
          scene: {
            type: "big-number",
            provenance: "PUBLIC_DATA",
            title: "Mobilisation nationale",
            value: 18000,
            formattedValue: "18 000",
            unit: "manifestants",
            subtitle: "Cortège entre République et Nation",
          },
        },
      ],
    },
    ttsWords: {
      "lab-split-seg-1": makeWordTimings(frSplitText, durationSec),
    },
  };

  const horText =
    "En zone euro, le tarif de gros recule de 12 % sur un trimestre.";
  const horFixture: BroadcastFixture = {
    id: "horizontal-16x9",
    label: "16:9 Safe Zones · keyStatCard & impactTag",
    description:
      "Format horizontal 1920×1080 vérifiant les zones de sécurité, le bandeau bas et la carte statistique.",
    width: 1920,
    height: 1080,
    editorialLayoutMode: "classic-bottom",
    stylePreset: "e24-modern",
    vsOverlayExpected: false,
    manuscript: {
      meta: {
        title: "Baisse des tarifs énergétiques européens",
        pubdate: "2026-12-19T09:00:00Z",
        byline: "Rédaction Studio",
        editorialLayoutMode: "classic-bottom",
      },
      segments: [
        {
          id: "lab-16x9-seg-1",
          type: "segment",
          category: "Économie",
          storyNumber: 2,
          style: "bottom",
          mood: "neutral",
          cameraMovement: "zoom-in",
          text: horText,
          start: 0,
          end: durationSec,
          texts: [
            {
              type: "text",
              line_id: 1,
              text: horText,
              displayText: horText,
              who: "default",
              start: 0,
              end: durationSec,
            },
          ],
          directorCue: {
            geoAnchor: "En zone euro",
            geoBridge: "Bruxelles · Francfort",
            impactTag: "FACTURES INDUSTRIELLES",
            keyStatCard: {
              value: "-12 %",
              label: "prix de gros trimestriel",
              source: "Eurostat",
            },
            kineticWords: ["-12 %", "zone euro"],
            rhythmPattern: "impact-stat",
          },
          scene: {
            type: "d3-chart",
            provenance: "PUBLIC_DATA",
            chartKind: "line",
            title: "Évolution trimestrielle",
            unit: "€/MWh",
            data: [
              { label: "T1", value: 94 },
              { label: "T2", value: 89 },
              { label: "T3", value: 83 },
              { label: "T4", value: 78 },
            ],
          },
        },
      ],
    },
    ttsWords: {
      "lab-16x9-seg-1": makeWordTimings(horText, durationSec),
    },
  };

  const domesticText = "À Paris, les cortèges convergent vers la place de la Nation.";
  const domesticVs = shouldShowVsMapOverlay({
    countryCodes: ["FR"],
    countries: ["France"],
    headline: "Manifestations du 19 décembre à Paris",
  });
  const domesticMap: BroadcastFixture = {
    id: "domestic-map-fr",
    label: "Carte France seule (sans badge VS)",
    description:
      "Sujet national France / Paris confirmant l'absence de surimpression VS sur une carte mono-pays.",
    width: 1080,
    height: 1920,
    editorialLayoutMode: "broadcast-split",
    stylePreset: "e24-modern",
    vsOverlayExpected: domesticVs,
    manuscript: {
      meta: {
        title: "Manifestations du 19 décembre à Paris",
        pubdate: "2026-12-19T10:00:00Z",
        byline: "Rédaction Studio",
        editorialLayoutMode: "broadcast-split",
      },
      segments: [
        {
          id: "lab-dom-seg-1",
          type: "segment",
          category: "France",
          storyNumber: 1,
          style: "bottom",
          mood: "neutral",
          cameraMovement: "pan-right",
          text: domesticText,
          start: 0,
          end: durationSec,
          texts: [
            {
              type: "text",
              line_id: 1,
              text: domesticText,
              displayText: domesticText,
              who: "default",
              start: 0,
              end: durationSec,
            },
          ],
          directorCue: {
            geoAnchor: "À Paris",
            geoBridge: "France · Paris",
            impactTag: "CIRCULATION ADAPTÉE",
            kineticWords: ["Paris", "Nation"],
            rhythmPattern: "geo-lead",
          },
          scene: {
            type: "offline-map",
            provenance: "ORIGINAL_GRAPHIC",
            title: "Paris · France",
            subtitle: "Cortège déclaré en préfecture",
            location: { lat: 48.8566, lon: 2.3522 },
            placeName: "Paris",
            countryCode: "FR",
            regionFocus: "france",
          },
        },
      ],
    },
    ttsWords: {
      "lab-dom-seg-1": makeWordTimings(domesticText, durationSec),
    },
  };

  const dualText =
    "Entre Washington et Pékin, les droits douaniers relancent la confrontation commerciale.";
  const dualVs = shouldShowVsMapOverlay({
    countryCodes: ["US", "CN"],
    comparisonMode: "DUAL_PERSPECTIVE",
    isDualPerspective: true,
    headline: "Tensions commerciales États-Unis vs Chine",
  });
  const dualMap: BroadcastFixture = {
    id: "dual-perspective-vs",
    label: "Carte DUAL_PERSPECTIVE (VS autorisé)",
    description:
      "Comparaison bilatérale États-Unis / Chine avec pont géographique (geoBridge) et logique dual-perspective.",
    width: 1080,
    height: 1920,
    editorialLayoutMode: "broadcast-split",
    stylePreset: "e24-modern",
    vsOverlayExpected: dualVs,
    manuscript: {
      meta: {
        title: "Tensions commerciales États-Unis vs Chine",
        pubdate: "2026-12-19T11:00:00Z",
        byline: "Rédaction Studio",
        editorialLayoutMode: "broadcast-split",
      },
      segments: [
        {
          id: "lab-dual-seg-1",
          type: "segment",
          category: "International",
          storyNumber: 3,
          style: "bottom",
          mood: "dramatic",
          cameraMovement: "zoom-in",
          text: dualText,
          start: 0,
          end: durationSec,
          texts: [
            {
              type: "text",
              line_id: 1,
              text: dualText,
              displayText: dualText,
              who: "default",
              start: 0,
              end: durationSec,
            },
          ],
          directorCue: {
            geoAnchor: "Entre Washington et Pékin",
            geoBridge: "États-Unis ⇄ Chine",
            impactTag: "SURTAXES DOUANIÈRES",
            kineticWords: ["Washington", "Pékin", "douaniers"],
            rhythmPattern: "context-bridge",
          },
          scene: {
            type: "offline-map",
            provenance: "ORIGINAL_GRAPHIC",
            title: "États-Unis · Chine",
            subtitle: "Axes commerciaux sous tension",
            location: { lat: 38.9072, lon: -77.0369 },
            placeName: "Washington",
            countryCode: "US",
            secondaryLocation: { lat: 39.9042, lon: 116.4074 },
            secondaryLabel: "Pékin · Chine",
            regionFocus: "world",
            conflictTint: true,
            conflictLabel: "VS",
          },
        },
      ],
    },
    ttsWords: {
      "lab-dual-seg-1": makeWordTimings(dualText, durationSec),
    },
  };

  const arText = "في باريس، تتواصل المظاهرات السلمية للمطالبة بدعم القدرة الشرائية.";
  const arabicFixture: BroadcastFixture = {
    id: "arabic-rtl",
    label: "Sous-titres Arabes RTL (P5.1)",
    description:
      "Vérification du rendu typographique et de l'alignement droit-à-gauche pour les séquences en arabe.",
    width: 1080,
    height: 1920,
    editorialLayoutMode: "broadcast-split",
    stylePreset: "e24-modern",
    vsOverlayExpected: false,
    manuscript: {
      meta: {
        title: "تغطية إخبارية خاصة من باريس",
        pubdate: "2026-12-19T12:00:00Z",
        byline: "Rédaction Studio",
        editorialLayoutMode: "broadcast-split",
      },
      segments: [
        {
          id: "lab-ar-seg-1",
          type: "segment",
          category: "International",
          storyNumber: 4,
          style: "bottom",
          mood: "neutral",
          cameraMovement: "zoom-in",
          text: arText,
          start: 0,
          end: durationSec,
          texts: [
            {
              type: "text",
              line_id: 1,
              text: arText,
              displayText: arText,
              who: "default",
              start: 0,
              end: durationSec,
            },
          ],
          scene: {
            type: "kinetic-type",
            provenance: "ORIGINAL_GRAPHIC",
            kicker: "تغطية إخبارية",
            headline: "متابعة ميدانية في باريس",
            subtitle: "بيانات رسمية محدثة",
            highlightWords: ["باريس", "القدرة الشرائية"],
          },
        },
      ],
    },
    ttsWords: {
      "lab-ar-seg-1": makeWordTimings(arText, durationSec),
    },
  };

  return [frSplit, horFixture, domesticMap, dualMap, arabicFixture];
}

export const UiLabPage: FC<UiLabPageProps> = ({ onNavigateHome }) => {
  const animeVersion = useMemo(() => getAnimeJsVersion(), []);
  const fixtures = useMemo(() => buildBroadcastFixtures(), []);

  // Tab 1 state — Canvas Preset Lab
  const [presetId, setPresetId] = useState<AnimeMotionPresetId>("broadcast-slide-up");
  const [durationSec, setDurationSec] = useState<number>(1.2);
  const [localTimeSec, setLocalTimeSec] = useState<number>(0.45);
  const [playing, setPlaying] = useState(false);
  const tab1CanvasRef = useRef<HTMLCanvasElement | null>(null);

  const sample = useMemo(
    () => sampleAnimePreset(presetId, localTimeSec, durationSec),
    [presetId, localTimeSec, durationSec]
  );

  // Scrubber playback loop strictly scoped to UI sandbox preview
  useEffect(() => {
    if (!playing) return;
    let rafId = 0;
    let lastTs = performance.now();
    const tick = (now: number) => {
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      setLocalTimeSec((prev) => {
        const next = prev + dt;
        return next > durationSec ? 0 : Number(next.toFixed(3));
      });
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [playing, durationSec]);

  useEffect(() => {
    const canvas = tab1CanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle broadcast grid backdrop
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    for (let x = 32; x < w; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 32; y < h; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Clipped animated card sample
    const cardW = 320;
    const cardH = 128;
    const cx = w / 2;
    const cy = h / 2;

    ctx.save();
    ctx.globalAlpha = sample.opacity;
    ctx.translate(cx + sample.translateX, cy + sample.translateY);
    ctx.scale(sample.scale, sample.scale);

    const clipW = cardW * Math.max(0.02, sample.clipProgress);
    ctx.beginPath();
    ctx.rect(-cardW / 2, -cardH / 2, clipW, cardH);
    ctx.clip();

    ctx.fillStyle = "#fdfaf3";
    ctx.beginPath();
    ctx.roundRect(-cardW / 2, -cardH / 2, cardW, cardH, 10);
    ctx.fill();

    ctx.fillStyle = "#ff2944";
    ctx.fillRect(-cardW / 2, -cardH / 2, 8, cardH);

    ctx.fillStyle = "#0d0d09";
    ctx.font = "bold 14px system-ui, -apple-system, sans-serif";
    ctx.fillText(`PRESET · ${presetId.toUpperCase()}`, -cardW / 2 + 22, -cardH / 2 + 34);

    ctx.fillStyle = "#334155";
    ctx.font = "600 22px system-ui, -apple-system, sans-serif";
    ctx.fillText("Édition Broadcast 2026", -cardW / 2 + 22, -cardH / 2 + 68);

    ctx.fillStyle = "#64748b";
    ctx.font = "13px ui-monospace, SFMono-Regular, monospace";
    ctx.fillText(
      `t=${localTimeSec.toFixed(2)}s / ${durationSec.toFixed(2)}s · alpha=${sample.opacity.toFixed(2)}`,
      -cardW / 2 + 22,
      -cardH / 2 + 98
    );

    ctx.restore();
  }, [sample, presetId, localTimeSec, durationSec]);

  // Tab 2 state — Broadcast Scene Fixtures
  const [selectedFixtureId, setSelectedFixtureId] = useState<BroadcastFixtureId>("split-9x16");
  const [fixtureTimeSec, setFixtureTimeSec] = useState<number>(1.8);
  const tab2CanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fixtureMeta, setFixtureMeta] = useState<string>("");

  const activeFixture = useMemo(
    () => fixtures.find((f) => f.id === selectedFixtureId) || fixtures[0],
    [fixtures, selectedFixtureId]
  );

  useEffect(() => {
    const canvas = tab2CanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    canvas.width = activeFixture.width;
    canvas.height = activeFixture.height;

    const sceneCache = createSceneGeometryCache();
    const { timelineSpec } = buildTimelineSpecFromManuscripts([activeFixture.manuscript]);
    const res = renderFrameAtTime(ctx, {
      timeSec: fixtureTimeSec,
      manuscripts: [activeFixture.manuscript],
      timelineSpec,
      width: activeFixture.width,
      height: activeFixture.height,
      stylePreset: activeFixture.stylePreset,
      editorialLayoutMode: activeFixture.editorialLayoutMode,
      showLogo: false,
      sceneCache,
      ttsWordsBySegment: activeFixture.ttsWords,
    });

    if (res) {
      setFixtureMeta(
        `Segment ${res.segmentId} · scene=${res.resolvedScene?.type || "auto"} · vsOverlay=${
          activeFixture.vsOverlayExpected ? "autorisé" : "supprimé"
        }${res.subtitleBox ? ` · sous-titres y=${Math.round(res.subtitleBox.y)}` : ""}`
      );
    } else {
      setFixtureMeta("Aucun segment actif à ce timestamp.");
    }
  }, [activeFixture, fixtureTimeSec]);

  // Tab 3 state — Web UI DOM/SVG Lab
  const cardsContainerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const svgContainerRef = useRef<SVGSVGElement | null>(null);
  const [replayNonce, setReplayNonce] = useState(0);
  const [simulateReducedMotion, setSimulateReducedMotion] = useState<boolean>(false);
  const osReducedMotion = useMemo(() => prefersReducedMotion(), []);
  const effectiveReducedMotion = osReducedMotion || simulateReducedMotion;

  useEffect(() => {
    const cleanups: Array<() => void> = [];
    if (cardsContainerRef.current) {
      const cards = Array.from(
        cardsContainerRef.current.querySelectorAll<HTMLElement>("[data-lab-card]")
      );
      cleanups.push(
        animateCardStaggerEntry(cards, {
          reducedMotionOverride: effectiveReducedMotion,
        })
      );
    }
    if (panelRef.current) {
      cleanups.push(
        animatePanelReveal(panelRef.current, {
          reducedMotionOverride: effectiveReducedMotion,
        })
      );
    }
    if (svgContainerRef.current) {
      const paths = Array.from(
        svgContainerRef.current.querySelectorAll<SVGGeometryElement>("path, line, polyline")
      );
      cleanups.push(
        animateSvgLineDraw(paths, {
          reducedMotionOverride: effectiveReducedMotion,
        })
      );
    }
    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, [replayNonce, effectiveReducedMotion]);

  return (
    <div className="max-w-6xl mx-auto w-full px-4 py-6 space-y-6">
      <Flex justify="space-between" align="center" wrap="wrap" gap="small">
        <Flex align="center" gap="small" wrap="wrap">
          <Button
            type="text"
            icon={<ArrowLeftOutlined />}
            onClick={onNavigateHome}
          >
            Accueil Studio
          </Button>
          <ExperimentOutlined className="text-blue-600 text-xl" />
          <Title level={3} className="!mb-0">
            UI &amp; Motion Lab (Sandbox hors ligne)
          </Title>
          <Tag color="geekblue">animejs v{animeVersion}</Tag>
          <Tag color="default">100 % hors ligne · 0 appel réseau</Tag>
        </Flex>
      </Flex>

      <Alert
        type="info"
        showIcon
        title="Bac à sable interne isolé du bundle principal"
        description="Cette route chargée dynamiquement permet de inspecter les presets seek-driven Anime.js (autoplay: false), les scènes Canvas renderFrameAtTime et les micro-interactions DOM/SVG sans aucun appel Ollama, TTS ou API."
      />

      <Tabs
        defaultActiveKey="canvas-preset-lab"
        items={[
          {
            key: "canvas-preset-lab",
            label: "1. Anime.js Canvas Preset Lab",
            children: (
              <Row gutter={[16, 16]}>
                <Col xs={24} lg={14}>
                  <Card size="small" title="Rendu Canvas 2D synchrone (seek)">
                    <div className="flex justify-center bg-slate-950 rounded-lg p-3">
                      <canvas
                        ref={tab1CanvasRef}
                        width={540}
                        height={280}
                        className="w-full max-w-[540px] rounded border border-slate-800"
                      />
                    </div>
                  </Card>
                </Col>
                <Col xs={24} lg={10}>
                  <Card size="small" title="Contrôles de scrubber déterministe">
                    <Space orientation="vertical" className="w-full" size="middle">
                      <div>
                        <Text strong className="text-xs block mb-1">
                          Preset broadcast
                        </Text>
                        <Select
                          className="w-full"
                          value={presetId}
                          onChange={(val) => setPresetId(val as AnimeMotionPresetId)}
                          options={ANIME_MOTION_PRESET_IDS.map((id) => ({
                            value: id,
                            label: id,
                          }))}
                        />
                      </div>

                      <div>
                        <Flex justify="space-between" align="center">
                          <Text strong className="text-xs">
                            Scrubber ({localTimeSec.toFixed(2)}s / {durationSec.toFixed(2)}s)
                          </Text>
                          <Button
                            size="small"
                            type="primary"
                            icon={playing ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                            onClick={() => setPlaying((p) => !p)}
                          >
                            {playing ? "Pause" : "Lire"}
                          </Button>
                        </Flex>
                        <Slider
                          min={0}
                          max={durationSec}
                          step={0.01}
                          value={localTimeSec}
                          onChange={(v) => {
                            setPlaying(false);
                            setLocalTimeSec(v);
                          }}
                        />
                      </div>

                      <div>
                        <Text strong className="text-xs block mb-1">
                          Durée du preset ({durationSec.toFixed(2)}s)
                        </Text>
                        <Slider
                          min={0.4}
                          max={2.5}
                          step={0.1}
                          value={durationSec}
                          onChange={(v) => {
                            setDurationSec(v);
                            setLocalTimeSec((prev) => Math.min(prev, v));
                          }}
                        />
                      </div>

                      <div className="p-3 rounded bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-xs space-y-1">
                        <div>animejs : v{animeVersion} (autoplay: false)</div>
                        <div>opacity : {sample.opacity.toFixed(4)}</div>
                        <div>translateX : {sample.translateX.toFixed(2)} px</div>
                        <div>translateY : {sample.translateY.toFixed(2)} px</div>
                        <div>scale : {sample.scale.toFixed(4)}</div>
                        <div>clipProgress : {sample.clipProgress.toFixed(4)}</div>
                      </div>
                    </Space>
                  </Card>
                </Col>
              </Row>
            ),
          },
          {
            key: "broadcast-fixtures",
            label: "2. Broadcast Scene Fixtures",
            children: (
              <Row gutter={[16, 16]}>
                <Col xs={24} lg={10}>
                  <Card size="small" title="Jeux d'essai hors ligne (renderFrameAtTime)">
                    <Space orientation="vertical" className="w-full" size="middle">
                      <Radio.Group
                        value={selectedFixtureId}
                        onChange={(e) => setSelectedFixtureId(e.target.value)}
                        className="w-full flex flex-col gap-2"
                      >
                        {fixtures.map((fix) => (
                          <Radio
                            key={fix.id}
                            value={fix.id}
                            className="p-2 rounded border border-gray-200 dark:border-gray-700"
                          >
                            <div className="font-semibold text-xs">{fix.label}</div>
                            <div className="text-[11px] text-gray-500">{fix.description}</div>
                          </Radio>
                        ))}
                      </Radio.Group>

                      <div>
                        <Text strong className="text-xs block mb-1">
                          Timestamp de rendu : {fixtureTimeSec.toFixed(2)}s / 4.00s
                        </Text>
                        <Slider
                          min={0}
                          max={4}
                          step={0.05}
                          value={fixtureTimeSec}
                          onChange={setFixtureTimeSec}
                        />
                      </div>

                      <Alert
                        type="info"
                        showIcon
                        title="Diagnostic déterministe"
                        description={fixtureMeta || "Rendu prêt."}
                      />
                    </Space>
                  </Card>
                </Col>
                <Col xs={24} lg={14}>
                  <Card
                    size="small"
                    title={`${activeFixture.width}×${activeFixture.height} (${activeFixture.editorialLayoutMode})`}
                  >
                    <div className="flex justify-center bg-slate-950 rounded-lg p-3 overflow-auto">
                      <canvas
                        ref={tab2CanvasRef}
                        className="max-h-[560px] w-auto max-w-full rounded border border-slate-800"
                      />
                    </div>
                  </Card>
                </Col>
              </Row>
            ),
          },
          {
            key: "web-ui-lab",
            label: "3. Web UI DOM / SVG Lab",
            children: (
              <Card
                size="small"
                title="Transitions uiMotion.ts (DOM & SVG)"
                extra={
                  <Space wrap>
                    <Flex align="center" gap={6}>
                      <Text className="text-xs">Simuler prefers-reduced-motion :</Text>
                      <Switch
                        size="small"
                        checked={simulateReducedMotion}
                        onChange={setSimulateReducedMotion}
                      />
                    </Flex>
                    <Tag color={effectiveReducedMotion ? "orange" : "green"}>
                      {effectiveReducedMotion ? "Reduced Motion ACTIF" : "Animations actives"}
                    </Tag>
                    <Button
                      size="small"
                      type="primary"
                      icon={<ReloadOutlined />}
                      onClick={() => setReplayNonce((n) => n + 1)}
                    >
                      Rejouer
                    </Button>
                  </Space>
                }
              >
                <div className="space-y-5">
                  <div ref={panelRef} className="p-3 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800">
                    <Text strong className="text-xs block">
                      animatePanelReveal
                    </Text>
                    <Paragraph className="!mb-0 text-xs text-gray-600 dark:text-gray-300">
                      Panneau de démonstration avec nettoyage automatique StrictMode et application instantanée si reduced-motion est actif.
                    </Paragraph>
                  </div>

                  <div ref={cardsContainerRef} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {["Carte Source RSS", "Dossier FreeNewsApi", "Contrôle Éditorial"].map(
                      (cardTitle, i) => (
                        <div
                          key={cardTitle}
                          data-lab-card
                          className="p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900"
                        >
                          <Tag color="blue" className="!mb-1">
                            #{i + 1}
                          </Tag>
                          <div className="font-semibold text-sm">{cardTitle}</div>
                          <div className="text-xs text-gray-500 mt-1">
                            Entrée échelonnée via stagger()
                          </div>
                        </div>
                      )
                    )}
                  </div>

                  <div className="p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-slate-950 flex items-center justify-between gap-4 flex-wrap">
                    <div>
                      <Text className="text-xs text-slate-200 block font-semibold">
                        animateSvgLineDraw (svg.createDrawable)
                      </Text>
                      <Text className="text-[11px] text-slate-400">
                        Tracé vectoriel SVG isolé de l&apos;export vidéo MP4.
                      </Text>
                    </div>
                    <svg
                      ref={svgContainerRef}
                      width="240"
                      height="64"
                      viewBox="0 0 240 64"
                      fill="none"
                      aria-label="Aperçu de tracé SVG"
                    >
                      <path
                        d="M 10 48 L 62 22 L 114 38 L 166 14 L 228 30"
                        stroke="#38bdf8"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <line
                        x1="10"
                        y1="56"
                        x2="228"
                        y2="56"
                        stroke="#ff2944"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                      />
                    </svg>
                  </div>
                </div>
              </Card>
            ),
          },
        ]}
      />
    </div>
  );
};

export default UiLabPage;
