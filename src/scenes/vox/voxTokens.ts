/**
 * AI News Studio — Vox Explainer Style Tokens & Quantization
 */

import type { EditorialStylePresetId, EditorialStyleTokens } from "@/config/motionConfig";

export type VoxPresetId = "vox_classic" | "vox_modern";

/** Quantizes graphic animation time to N fps for classic vintage poster/print feel, leaving camera continuous. */
export function quantizeGraphicTime(t: number, fps = 12): number {
  if (fps <= 0) return t;
  return Math.floor(t * fps) / fps;
}

export function isVoxStylePreset(presetId?: string | null): presetId is VoxPresetId {
  return presetId === "vox_classic" || presetId === "vox_modern";
}

/**
 * Resolves graphic overlay progress:
 * - vox_classic: quantized strictly to 12 fps for vintage tactile print feel
 * - vox_modern (and others): continuous, zero frame-stepping
 */
export function resolveVoxGraphicProgress(
  segmentTime: number,
  segmentDuration: number,
  presetId?: string | null
): number {
  const safeDur = Math.max(0.1, Number.isFinite(segmentDuration) ? segmentDuration : 1);
  const safeTime = Math.max(0, Number.isFinite(segmentTime) ? segmentTime : 0);
  const effectiveTime =
    presetId === "vox_classic" ? quantizeGraphicTime(safeTime, 12) : safeTime;
  return Math.max(0, Math.min(1, effectiveTime / safeDur));
}


export const voxClassicTokens: EditorialStyleTokens = {
  id: "vox_classic" as EditorialStylePresetId,
  label: "Vox Classic (Explainer Rétro)",
  shortLabel: "Vox Classic",
  description: "Style explainer Vox vintage : fond papier chaud crème, encre ardoise, surlignage jaune vif et quantization 12 fps.",
  transitionDurationSeconds: 0.6,
  kenBurns: {
    baseScale: 1.02,
    zoomDelta: 0.08,
    videoZoomDelta: 0.06,
    panRatio: 0.04,
    videoPanRatio: 0.03,
    rotateDeg: 0.5,
  },
  subtitle: {
    layoutMode: "cartouche",
    fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
    fontWeight: 700,
    verticalFontRatio: 0.042,
    horizontalFontRatio: 0.026,
    lineHeightRatio: 1.35,
    uppercase: false,
    boxRadius: 8,
    backgroundColor: "#1A2238",
    textColor: "#F4F1EA",
    highlightColor: "#FDE047",
    highlightGlowColor: "rgba(253, 224, 71, 0.5)",
    outlineColor: "rgba(0, 0, 0, 0.8)",
    outlineWidthPx: 3,
    outlineWidthRatio: 0.003,
    maxLines: 2,
    maxCharsPerLine: 50,
    alignment: "left",
    bottomAnchorRatio: 0.88,
    pillPadXRatio: 0.02,
    pillPadYRatio: 0.015,
    lineGapRatio: 0.01,
    shadowColor: "rgba(0, 0, 0, 0.4)",
    shadowBlur: 12,
    popScale: 1.05,
  },
  scrim: {
    topHeightRatio: 0.15,
    topStartAlpha: 0.4,
    bottomStartRatio: 0.75,
    bottomEndAlpha: 0.7,
  },
  cards: {
    borderRadius: 12,
    smallRadius: 6,
    badgeRadius: 4,
    strokeWidth: 2,
    cardStrokeWidth: 2,
    shadowColor: "rgba(26, 34, 56, 0.35)",
    shadowBlur: 16,
    glowBlur: 12,
    cardBg: "#F4F1EA",
    cardBorder: "#1A2238",
  },
  wipe: {
    primaryStops: ["#1A2238", "#F4F1EA", "#FDE047"],
    leadingAccent: "#FDE047",
    trailingAccent: "#1A2238",
    shieldBg: "#1A2238",
    shieldRadius: 8,
    skewRatio: -0.1,
  },
  theme: {
    backdrop: {
      neutralStops: ["#F4F1EA", "#EAE4D9", "#DFD5C3"],
      dramaticStops: ["#1A2238", "#121826", "#0A0E17"],
      neutralGlow: "rgba(253, 224, 71, 0.25)",
      dramaticGlow: "rgba(253, 224, 71, 0.4)",
    },
    accent: {
      primary: "#1A2238",
      brightBlue: "#2563EB",
      highlightYellow: "#FDE047",
      alertRed: "#DC2626",
      emerald: "#16A34A",
      violet: "#7C3AED",
    },
    chartSeriesColors: ["#1A2238", "#2563EB", "#D97706", "#DC2626", "#16A34A"],
    whiteboard: {
      paperBg: "#F4F1EA",
      paperSecondary: "#EAE4D9",
      gridLine: "rgba(26, 34, 56, 0.1)",
      inkPrimary: "#1A2238",
      inkSecondary: "#4B5563",
      inkAccent: "#2563EB",
      inkHighlight: "#FDE047",
    },
    tvChrome: {
      pillBg: "#1A2238",
      pillBorder: "#FDE047",
      pillText: "#F4F1EA",
      storyNumberBg: "#FDE047",
      sourceDateBg: "#EAE4D9",
      sourceDateText: "#1A2238",
      radius: 6,
      categoryAccents: {
        France: "#1A2238",
        Europe: "#2563EB",
        International: "#D97706",
        Économie: "#16A34A",
        "À ne pas manquer": "#DC2626",
      },
    },
    channelBranding: {
      logoUrl: "",
      broadcastLabel: "VOX CLASSIC",
      badgeBg: "#1A2238",
      badgeBorder: "#FDE047",
      badgeAccent: "#FDE047",
      badgeText: "#F4F1EA",
    },
    disclosureBadge: {
      text: "Vérifié & sourcé",
      background: "#F4F1EA",
      border: "#1A2238",
      foreground: "#1A2238",
    },
    text: {
      primary: "#1A2238",
      secondary: "#4B5563",
      muted: "#9CA3AF",
    },
  },
};

export const voxModernTokens: EditorialStyleTokens = {
  id: "vox_modern" as EditorialStylePresetId,
  label: "Vox Modern (Explainer Actuel)",
  shortLabel: "Vox Modern",
  description: "Style explainer Vox contemporain : espace ouvert 70%, palette 3 encres, surlignage citron et coupes nettes.",
  transitionDurationSeconds: 0.4,
  kenBurns: {
    baseScale: 1.04,
    zoomDelta: 0.12,
    videoZoomDelta: 0.1,
    panRatio: 0.05,
    videoPanRatio: 0.04,
    rotateDeg: 0,
  },
  subtitle: {
    layoutMode: "per-line-pills",
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
    fontWeight: 800,
    verticalFontRatio: 0.045,
    horizontalFontRatio: 0.028,
    lineHeightRatio: 1.3,
    uppercase: true,
    boxRadius: 6,
    backgroundColor: "#0F172A",
    textColor: "#F8FAFC",
    highlightColor: "#FACC15",
    highlightGlowColor: "rgba(250, 204, 21, 0.7)",
    outlineColor: "rgba(0, 0, 0, 0.85)",
    outlineWidthPx: 3,
    outlineWidthRatio: 0.003,
    maxLines: 2,
    maxCharsPerLine: 45,
    alignment: "left",
    bottomAnchorRatio: 0.86,
    pillPadXRatio: 0.022,
    pillPadYRatio: 0.016,
    lineGapRatio: 0.012,
    shadowColor: "rgba(15, 23, 42, 0.6)",
    shadowBlur: 14,
    popScale: 1.08,
  },
  scrim: {
    topHeightRatio: 0.12,
    topStartAlpha: 0.5,
    bottomStartRatio: 0.7,
    bottomEndAlpha: 0.75,
  },
  cards: {
    borderRadius: 8,
    smallRadius: 4,
    badgeRadius: 3,
    strokeWidth: 2,
    cardStrokeWidth: 2,
    shadowColor: "rgba(0, 0, 0, 0.5)",
    shadowBlur: 20,
    glowBlur: 16,
    cardBg: "#0F172A",
    cardBorder: "#FACC15",
  },
  wipe: {
    primaryStops: ["#0F172A", "#1E293B", "#FACC15"],
    leadingAccent: "#FACC15",
    trailingAccent: "#38BDF8",
    shieldBg: "#0F172A",
    shieldRadius: 6,
    skewRatio: -0.15,
  },
  theme: {
    backdrop: {
      neutralStops: ["#0F172A", "#1E293B", "#090D16"],
      dramaticStops: ["#090D16", "#020617", "#000000"],
      neutralGlow: "rgba(250, 204, 21, 0.3)",
      dramaticGlow: "rgba(56, 189, 248, 0.4)",
    },
    accent: {
      primary: "#F8FAFC",
      brightBlue: "#38BDF8",
      highlightYellow: "#FACC15",
      alertRed: "#EF4444",
      emerald: "#22C55E",
      violet: "#A855F7",
    },
    chartSeriesColors: ["#38BDF8", "#FACC15", "#22C55E", "#A855F7", "#EF4444"],
    whiteboard: {
      paperBg: "#0F172A",
      paperSecondary: "#1E293B",
      gridLine: "rgba(255, 255, 255, 0.08)",
      inkPrimary: "#F8FAFC",
      inkSecondary: "#94A3B8",
      inkAccent: "#38BDF8",
      inkHighlight: "#FACC15",
    },
    tvChrome: {
      pillBg: "#0F172A",
      pillBorder: "#FACC15",
      pillText: "#F8FAFC",
      storyNumberBg: "#FACC15",
      sourceDateBg: "#1E293B",
      sourceDateText: "#F8FAFC",
      radius: 4,
      categoryAccents: {
        France: "#38BDF8",
        Europe: "#6366F1",
        International: "#FACC15",
        Économie: "#22C55E",
        "À ne pas manquer": "#EF4444",
      },
    },
    channelBranding: {
      logoUrl: "",
      broadcastLabel: "VOX MODERN",
      badgeBg: "#0F172A",
      badgeBorder: "#FACC15",
      badgeAccent: "#FACC15",
      badgeText: "#F8FAFC",
    },
    disclosureBadge: {
      text: "Vérifié & sourcé",
      background: "#0F172A",
      border: "#FACC15",
      foreground: "#F8FAFC",
    },
    text: {
      primary: "#F8FAFC",
      secondary: "#94A3B8",
      muted: "#64748B",
    },
  },
};
