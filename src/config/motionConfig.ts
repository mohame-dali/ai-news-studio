export const motionConfig = {
  previewDriftThresholdSeconds: 0.08,
  highlightColor: "#FFE500",
  popDurationSeconds: 0.16,
  popScale: 1.12,
  transitionFrames: 10,
  transitionDurationSeconds: 0.33,
  safeZones: {
    topPercent: 10,
    bottomPercent: 25,
    leftPercent: 8,
    rightPercent: 15,
  },
  ducking: {
    duckLevel: 0.15,
    restoreLevel: 0.5,
    rampDownSeconds: 0.2,
    rampUpSeconds: 0.4,
  },
  presets: {
    Actu: { pop: true, colourHighlight: true },
    Sobre: { pop: false, colourHighlight: false },
    "Mouvement réduit": { pop: false, colourHighlight: true },
  },
  maxSubtitleLines: 2,
  maxSubtitleCharactersPerLine: 30,
  logoMaxWidthSafeAreaRatio: 0.25,
  sourceBadgeMaxWidthSafeAreaRatio: 0.55,
  logoReservedWidthRem: 5.5,
  logoHeightPercent: 4.5,
  verticalSubtitleFontRatio: 0.048,
  horizontalSubtitleFontRatio: 0.028,
  subtitleLineHeightRatio: 1.35,
  subtitlePaddingVerticalRatio: 0.65,
  subtitlePaddingHorizontalRatio: 0.9,
  subtitleOutlineWidthRatio: 0.07,
  subtitleOutlineWidthPx: 1.5,
  editorialFormatPresets: {
    ACTU_60S: {
      id: "ACTU_60S",
      label: "Actu 60s",
      description: "Brève verticale percutante (20–45 s)",
      minDurationSec: 20,
      maxDurationSec: 45,
      targetDurationSec: 35,
      defaultMotionPreset: "Actu",
      maxWordsPerSegment: 18,
    },
    ACTU_DECODEE: {
      id: "ACTU_DECODEE",
      label: "Actu Décodée",
      description: "Décryptage avec cartes et graphiques (45–75 s)",
      minDurationSec: 45,
      maxDurationSec: 75,
      targetDurationSec: 60,
      defaultMotionPreset: "Actu",
      maxWordsPerSegment: 24,
    },
    HISTOIRE_ACTU: {
      id: "HISTOIRE_ACTU",
      label: "Histoire d'Actu",
      description: "Récit illustré et contextualisé (60–90 s)",
      minDurationSec: 60,
      maxDurationSec: 90,
      targetDurationSec: 75,
      defaultMotionPreset: "Mouvement réduit",
      maxWordsPerSegment: 28,
    },
    LE_JOUR_EN_CLAIR: {
      id: "LE_JOUR_EN_CLAIR",
      label: "Le Jour en Clair",
      description: "Journal quotidien 5 sujets (90–120 s, ouverture & clôture)",
      minDurationSec: 90,
      maxDurationSec: 120,
      targetDurationSec: 105,
      defaultMotionPreset: "Actu",
      maxWordsPerSegment: 24,
      storyCount: 5,
      hasOpeningAndClosing: true,
    },
  },
  editorialTheme: {
    backdrop: {
      neutralStops: ["#081329", "#0d1b3e", "#030712"],
      dramaticStops: ["#2d080c", "#150305", "#050102"],
      neutralGlow: "rgba(59, 130, 246, 0.22)",
      dramaticGlow: "rgba(239, 68, 68, 0.22)",
    },
    accent: {
      primary: "#2C4FE3",
      brightBlue: "#38bdf8",
      highlightYellow: "#facc15",
      alertRed: "#ED1C24",
      emerald: "#34d399",
      violet: "#a78bfa",
    },
    chartSeriesColors: ["#38bdf8", "#facc15", "#34d399", "#f87171", "#a78bfa"],
    whiteboard: {
      paperBg: "#faf7f0",
      gridLine: "rgba(148, 163, 184, 0.22)",
      inkPrimary: "#111827",
      inkSecondary: "#334155",
      inkAccent: "#1d4ed8",
      inkHighlight: "#d97706",
    },
    tvChrome: {
      pillBg: "rgba(10, 18, 36, 0.86)",
      pillBorder: "rgba(255, 255, 255, 0.24)",
      pillText: "#ffffff",
      storyNumberBg: "#2C4FE3",
      sourceDateBg: "rgba(15, 23, 42, 0.78)",
      sourceDateText: "#cbd5e1",
      categoryAccents: {
        France: "#2563eb",
        Europe: "#0284c7",
        International: "#7c3aed",
        Économie: "#d97706",
        "À ne pas manquer": "#dc2626",
      },
    },
    channelBranding: {
      logoUrl: "/brand-logo.svg" as string,
      broadcastLabel: "LE JOUR EN CLAIR",
      badgeBg: "rgba(10, 18, 36, 0.88)",
      badgeBorder: "rgba(255, 255, 255, 0.24)",
      badgeAccent: "#ED1C24",
      badgeText: "#ffffff",
    },
    disclosureBadge: {
      text: "Reconstitution visuelle",
      background: "rgba(120, 53, 15, 0.88)",
      border: "rgba(251, 191, 36, 0.85)",
      foreground: "#fef3c7",
    },
    text: {
      primary: "#ffffff",
      secondary: "#e2e8f0",
      muted: "#94a3b8",
    },
  },
  tts: {
    defaultVoice: "fr-FR-DeniseNeural" as string,
    kokoroDefaultVoice: "ff_siwis" as string,
  },
} as const;

export type MotionPreset = keyof typeof motionConfig.presets;
export type EditorialFormatPresetId = keyof typeof motionConfig.editorialFormatPresets;
export type EditorialFormatPreset = (typeof motionConfig.editorialFormatPresets)[EditorialFormatPresetId];

export function getDefaultTtsVoice(kokoroActive = false): string {
  return kokoroActive
    ? motionConfig.tts.kokoroDefaultVoice
    : motionConfig.tts.defaultVoice;
}

export interface SafeZoneRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export function getSafeZoneRect(canvasWidth: number, canvasHeight: number): SafeZoneRect {
  const { topPercent, bottomPercent, leftPercent, rightPercent } = motionConfig.safeZones;
  const left = Math.round((canvasWidth * leftPercent) / 100);
  const top = Math.round((canvasHeight * topPercent) / 100);
  const right = Math.round(canvasWidth * (1 - rightPercent / 100));
  const bottom = Math.round(canvasHeight * (1 - bottomPercent / 100));
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

const defaultFrNumberFormatter = new Intl.NumberFormat("fr-FR");

export function formatFrenchNumber(
  value: number,
  options?: Intl.NumberFormatOptions
): string {
  if (!Number.isFinite(value)) return "0";
  if (!options) return defaultFrNumberFormatter.format(value);
  return new Intl.NumberFormat("fr-FR", options).format(value);
}

export function formatFrenchPercent(value: number, fractionDigits = 1): string {
  if (!Number.isFinite(value)) return "0 %";
  return new Intl.NumberFormat("fr-FR", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value) + " %";
}

export function formatFrenchCurrency(
  value: number,
  currency = "EUR",
  fractionDigits = 0
): string {
  if (!Number.isFinite(value)) return "0 €";
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value);
}
