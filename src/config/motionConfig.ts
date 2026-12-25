import { voxClassicTokens, voxModernTokens } from "@/scenes/vox/voxTokens";
import { AUDIO_DUCKING, AUDIO_SFX_CUES } from "@/lib/audioCues";

export const motionConfig = {
  previewDriftThresholdSeconds: 0.08,
  highlightColor: "#FFE500",
  popDurationSeconds: 0.16,
  popScale: 1.12,
  transitionFrames: 10,
  transitionDurationSeconds: 0.33,
  safeZones: {
    topPercent: 5,
    bottomPercent: 9.375,
    leftPercent: 8,
    rightPercent: 15,
  },
  /**
   * Ducking / mixage : source unique de vérité `AUDIO_DUCKING`
   * (`src/lib/audioCues.ts`), consommée par `buildBroadcastAudioFilterGraph`
   * dans `server/handlers/transcodeHandler.ts`. Les quatre champs historiques
   * (`duckLevel`, `restoreLevel`, `rampDownSeconds`, `rampUpSeconds`) sont
   * conservés pour compatibilité.
   */
  ducking: {
    ...AUDIO_DUCKING,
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
  // Limites de sous-titres globales : valeurs de repli UNIQUEMENT.
  // La source de vérité est le `subtitle` de chaque preset éditorial
  // (voir resolveSubtitleLimits) : les valeurs par preset priment toujours.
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
      description: "Brève verticale calibrée pour 1 minute (45–70 s)",
      minDurationSec: 45,
      maxDurationSec: 70,
      targetDurationSec: 60,
      defaultMotionPreset: "Actu",
      maxWordsPerSegment: 24,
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
    ACTU_65S: {
      id: "ACTU_65S",
      label: "Actu 65 s",
      description: "Brève verticale calibrée pour 65 secondes (60–75 s) — format quotidien",
      minDurationSec: 60,
      maxDurationSec: 75,
      targetDurationSec: 65,
      // Plafond dur : une « Actu 65 s » ne dépasse jamais 75 s.
      hardCeilingSec: 75,
      // Informatif uniquement : TikTok Creator Rewards exige >= 60 s,
      // mais ce seuil ne bloque jamais l'export.
      tiktokRewardsMinDurationSec: 60,
      defaultMotionPreset: "Actu",
      maxWordsPerSegment: 24,
    },
    EXPLICATION_150S: {
      id: "EXPLICATION_150S",
      label: "Explication 150 s",
      description: "Explication approfondie avec cartes et documents (120–180 s) — format hebdomadaire",
      minDurationSec: 120,
      maxDurationSec: 180,
      targetDurationSec: 150,
      // Re-accroche toutes les 30 s : l'explication longue ne tient que
      // si une nouvelle question relance l'attention régulièrement.
      rehookIntervalSec: 30,
      // Informatif uniquement : TikTok Creator Rewards exige >= 60 s,
      // mais ce seuil ne bloque jamais l'export.
      tiktokRewardsMinDurationSec: 60,
      defaultMotionPreset: "vox_classic",
      maxWordsPerSegment: 24,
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
    defaultVoice: "fr-FR-RemyMultilingualNeural" as string,
    kokoroDefaultVoice: "ff_siwis" as string,
  },
} as const;

/**
 * Constantes de rythme Vox — règles de référence pour les rendus explainer.
 * Définies dans src/scenes/vox/voxTiming.ts (module feuille, sans import)
 * et ré-exportées ici pour que `import { VOX_TIMING } from
 * "@/config/motionConfig"` continue de fonctionner. Voir voxTiming.ts pour
 * la raison du déplacement (cycle motionConfig <-> voxTokens). Valeurs
 * inchangées, aucune valeur de preset existante n'est modifiée.
 */
export {
  VOX_CHART_BUILD_MAX_SECONDS,
  VOX_CHART_BUILD_MIN_SECONDS,
  VOX_CLASSIC_STEPPED_FPS,
  VOX_DOCUMENT_ZOOM_MAX_SECONDS,
  VOX_DOCUMENT_ZOOM_MIN_SECONDS,
  VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS,
  VOX_HIGHLIGHT_SWEEP_FRAMES_MAX,
  VOX_HIGHLIGHT_SWEEP_FRAMES_MIN,
  VOX_LABEL_MIN_DISPLAY_SECONDS,
  VOX_MAP_MOVE_MAX_SECONDS,
  VOX_MAP_MOVE_MIN_SECONDS,
  VOX_MAX_MAP_MOVES_PER_SHOT,
  VOX_TIMING,
} from "@/scenes/vox/voxTiming";
export type { VoxTiming } from "@/scenes/vox/voxTiming";

/**
 * Carte événement -> SFX (P6) : définie dans `src/lib/audioCues.ts`
 * (module feuille) et ré-exportée ici pour l'éditeur. Le transcodage
 * consomme la même carte via `buildSfxCueFilter` : une seule source.
 */
export { AUDIO_DUCKING, AUDIO_SFX_CUES } from "@/lib/audioCues";
export type { AudioCueEvent, AudioSfxCueSpec, AudioSfxCueType } from "@/lib/audioCues";
export const AUDIO_SFX_CUE_MAP = AUDIO_SFX_CUES;

export type MotionPreset = keyof typeof motionConfig.presets;
export type EditorialFormatPresetId = keyof typeof motionConfig.editorialFormatPresets;
export type EditorialFormatPreset = (typeof motionConfig.editorialFormatPresets)[EditorialFormatPresetId];
export type EditorialStylePresetId = "le-jour-en-clair" | "e24-modern" | "vox_classic" | "vox_modern";

export const DEFAULT_EDITORIAL_STYLE_PRESET: EditorialStylePresetId = "le-jour-en-clair";

export interface EditorialStyleTokens {
  id: EditorialStylePresetId;
  label: string;
  shortLabel: string;
  description: string;
  transitionDurationSeconds: number;
  kenBurns: {
    baseScale: number;
    zoomDelta: number;
    videoZoomDelta: number;
    panRatio: number;
    videoPanRatio: number;
    rotateDeg: number;
  };
  subtitle: {
    layoutMode: "cartouche" | "per-line-pills";
    fontFamily: string;
    fontWeight: number;
    verticalFontRatio: number;
    horizontalFontRatio: number;
    lineHeightRatio: number;
    uppercase: boolean;
    boxRadius: number;
    backgroundColor: string;
    textColor: string;
    highlightColor: string;
    highlightGlowColor: string;
    outlineColor: string;
    outlineWidthPx: number;
    outlineWidthRatio: number;
    maxLines: number;
    maxCharsPerLine: number;
    alignment: "center" | "left";
    bottomAnchorRatio: number;
    pillPadXRatio: number;
    pillPadYRatio: number;
    lineGapRatio: number;
    shadowColor: string;
    shadowBlur: number;
    popScale: number;
  };
  scrim: {
    topHeightRatio: number;
    topStartAlpha: number;
    bottomStartRatio: number;
    bottomEndAlpha: number;
  };
  cards: {
    borderRadius: number;
    smallRadius: number;
    badgeRadius: number;
    strokeWidth: number;
    cardStrokeWidth: number;
    shadowColor: string;
    shadowBlur: number;
    glowBlur: number;
    cardBg: string;
    cardBorder: string;
  };
  wipe: {
    primaryStops: [string, string, string];
    leadingAccent: string;
    trailingAccent: string | null;
    shieldBg: string;
    shieldRadius: number;
    skewRatio: number;
  };
  theme: {
    backdrop: {
      neutralStops: readonly [string, string, string];
      dramaticStops: readonly [string, string, string];
      neutralGlow: string;
      dramaticGlow: string;
    };
    accent: {
      primary: string;
      brightBlue: string;
      highlightYellow: string;
      alertRed: string;
      emerald: string;
      violet: string;
    };
    chartSeriesColors: readonly string[];
    whiteboard: {
      paperBg: string;
      paperSecondary: string;
      gridLine: string;
      inkPrimary: string;
      inkSecondary: string;
      inkAccent: string;
      inkHighlight: string;
    };
    tvChrome: {
      pillBg: string;
      pillBorder: string;
      pillText: string;
      storyNumberBg: string;
      sourceDateBg: string;
      sourceDateText: string;
      radius: number;
      categoryAccents: {
        France: string;
        Europe: string;
        International: string;
        Économie: string;
        "À ne pas manquer": string;
      };
    };
    channelBranding: {
      logoUrl: string;
      broadcastLabel: string;
      badgeBg: string;
      badgeBorder: string;
      badgeAccent: string;
      badgeText: string;
    };
    disclosureBadge: {
      text: string;
      background: string;
      border: string;
      foreground: string;
    };
    text: {
      primary: string;
      secondary: string;
      muted: string;
    };
  };
}

export const editorialStylePresets: Record<EditorialStylePresetId, EditorialStyleTokens> = {
  "vox_classic": voxClassicTokens,
  "vox_modern": voxModernTokens,
  "le-jour-en-clair": {
    id: "le-jour-en-clair",
    label: "Le Jour en Clair (Classique)",
    shortLabel: "Le Jour en Clair",
    description: "Habillage broadcast bleu nuit, cartouche centré 2 lignes et accent or.",
    transitionDurationSeconds: motionConfig.transitionDurationSeconds,
    kenBurns: {
      baseScale: 1.03,
      zoomDelta: 0.15,
      videoZoomDelta: 0.12,
      panRatio: 0.06,
      videoPanRatio: 0.05,
      rotateDeg: 1.5,
    },
    subtitle: {
      layoutMode: "cartouche",
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
      fontWeight: 700,
      verticalFontRatio: motionConfig.verticalSubtitleFontRatio,
      horizontalFontRatio: motionConfig.horizontalSubtitleFontRatio,
      lineHeightRatio: motionConfig.subtitleLineHeightRatio,
      uppercase: false,
      boxRadius: 14,
      backgroundColor: "#002664",
      textColor: motionConfig.editorialTheme.text.primary,
      highlightColor: motionConfig.highlightColor,
      highlightGlowColor: "rgba(250, 204, 21, 0.65)",
      outlineColor: "rgba(0, 0, 0, 0.72)",
      outlineWidthPx: motionConfig.subtitleOutlineWidthPx,
      outlineWidthRatio: motionConfig.subtitleOutlineWidthRatio,
      maxLines: motionConfig.maxSubtitleLines,
      maxCharsPerLine: motionConfig.maxSubtitleCharactersPerLine * 2,
      alignment: "center",
      bottomAnchorRatio: 0.9,
      pillPadXRatio: motionConfig.subtitlePaddingHorizontalRatio,
      pillPadYRatio: motionConfig.subtitlePaddingVerticalRatio,
      lineGapRatio: 0,
      shadowColor: "rgba(0, 0, 0, 0.48)",
      shadowBlur: 16,
      popScale: motionConfig.popScale,
    },
    scrim: {
      topHeightRatio: 0.22,
      topStartAlpha: 0.65,
      bottomStartRatio: 0.7,
      bottomEndAlpha: 0.85,
    },
    cards: {
      borderRadius: 18,
      smallRadius: 10,
      badgeRadius: 999,
      strokeWidth: 1.5,
      cardStrokeWidth: 2,
      shadowColor: "rgba(0, 0, 0, 0.55)",
      shadowBlur: 24,
      glowBlur: 16,
      cardBg: "rgba(15, 23, 42, 0.88)",
      cardBorder: "rgba(56, 189, 248, 0.45)",
    },
    wipe: {
      primaryStops: ["#081329", "#002664", "#1e3a8a"],
      leadingAccent: "#ED1C24",
      trailingAccent: null,
      shieldBg: "rgba(8, 19, 41, 0.94)",
      shieldRadius: 18,
      skewRatio: 0.09,
    },
    theme: {
      ...motionConfig.editorialTheme,
      whiteboard: {
        ...motionConfig.editorialTheme.whiteboard,
        paperSecondary: "#f3eee2",
      },
      tvChrome: {
        ...motionConfig.editorialTheme.tvChrome,
        radius: 999,
      },
    },
  },
  "e24-modern": {
    id: "e24-modern",
    label: "E24 Modern (Éditorial)",
    shortLabel: "E24 Modern",
    description: "Design newsroom épuré : capsules papier #FDFAF3 empilées à gauche, indigo #3323C4 et rouge corail #FF2944.",
    transitionDurationSeconds: 0.28,
    kenBurns: {
      baseScale: 1.02,
      zoomDelta: 0.07,
      videoZoomDelta: 0.06,
      panRatio: 0.035,
      videoPanRatio: 0.03,
      rotateDeg: 0.8,
    },
    subtitle: {
      layoutMode: "per-line-pills",
      fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
      fontWeight: 800,
      verticalFontRatio: 0.041,
      horizontalFontRatio: 0.024,
      lineHeightRatio: 1.24,
      uppercase: false,
      boxRadius: 6,
      backgroundColor: "#FDFAF3",
      textColor: "#0D0D09",
      highlightColor: "#3323C4",
      highlightGlowColor: "rgba(51, 35, 196, 0.14)",
      outlineColor: "transparent",
      outlineWidthPx: 0,
      outlineWidthRatio: 0,
      maxLines: 5,
      maxCharsPerLine: 26,
      alignment: "left",
      bottomAnchorRatio: 0.9,
      pillPadXRatio: 0.52,
      pillPadYRatio: 0.3,
      lineGapRatio: 0.22,
      shadowColor: "rgba(0, 0, 0, 0.28)",
      shadowBlur: 8,
      popScale: 1.04,
    },
    scrim: {
      topHeightRatio: 0.18,
      topStartAlpha: 0.48,
      bottomStartRatio: 0.68,
      bottomEndAlpha: 0.72,
    },
    cards: {
      borderRadius: 8,
      smallRadius: 6,
      badgeRadius: 6,
      strokeWidth: 1.5,
      cardStrokeWidth: 2,
      shadowColor: "rgba(0, 0, 0, 0.32)",
      shadowBlur: 10,
      glowBlur: 8,
      cardBg: "rgba(10, 10, 18, 0.90)",
      cardBorder: "rgba(255, 255, 255, 0.24)",
    },
    wipe: {
      primaryStops: ["#FF2944", "#3323C4", "#4938CF"],
      leadingAccent: "#FF2944",
      trailingAccent: "#C5B9FF",
      shieldBg: "#3323C4",
      shieldRadius: 8,
      skewRatio: 0.0,
    },
    theme: {
      backdrop: {
        neutralStops: ["#151158", "#2B1FA8", "#0A091E"],
        dramaticStops: ["#4A0917", "#230610", "#0A0408"],
        neutralGlow: "rgba(73, 56, 207, 0.28)",
        dramaticGlow: "rgba(255, 41, 68, 0.28)",
      },
      accent: {
        primary: "#3323C4",
        brightBlue: "#C5B9FF",
        highlightYellow: "#C5B9FF",
        alertRed: "#FF2944",
        emerald: "#34d399",
        violet: "#4938CF",
      },
      chartSeriesColors: ["#C5B9FF", "#FF2944", "#FDFAF3", "#6366F1", "#34D399"],
      whiteboard: {
        paperBg: "#FDFAF3",
        paperSecondary: "#F3EFE4",
        gridLine: "rgba(51, 35, 196, 0.12)",
        inkPrimary: "#0D0D09",
        inkSecondary: "#26263A",
        inkAccent: "#3323C4",
        inkHighlight: "#FF2944",
      },
      tvChrome: {
        pillBg: "rgba(2, 2, 6, 0.90)",
        pillBorder: "rgba(255, 255, 255, 0.22)",
        pillText: "#FFFFFF",
        storyNumberBg: "#FF2944",
        sourceDateBg: "rgba(2, 2, 6, 0.84)",
        sourceDateText: "#FDFAF3",
        radius: 6,
        categoryAccents: {
          France: "#3323C4",
          Europe: "#4938CF",
          International: "#C5B9FF",
          Économie: "#FF2944",
          "À ne pas manquer": "#FF2944",
        },
      },
      channelBranding: {
        logoUrl: "/brand-logo.svg",
        broadcastLabel: "LE JOUR EN CLAIR",
        badgeBg: "rgba(2, 2, 6, 0.90)",
        badgeBorder: "rgba(255, 255, 255, 0.24)",
        badgeAccent: "#FF2944",
        badgeText: "#FFFFFF",
      },
      disclosureBadge: {
        text: "Reconstitution visuelle",
        background: "rgba(120, 53, 15, 0.90)",
        border: "rgba(251, 191, 36, 0.85)",
        foreground: "#fef3c7",
      },
      text: {
        primary: "#FFFFFF",
        secondary: "#FDFAF3",
        muted: "#C5B9FF",
      },
    },
  },
};

export function resolveEditorialStylePresetId(
  preset?: string | null,
  playerConfig?: { stylePreset?: string | null } | null
): EditorialStylePresetId {
  const candidate = (preset ?? playerConfig?.stylePreset ?? "").trim();
  if (
    candidate === "e24-modern" ||
    candidate === "vox_classic" ||
    candidate === "vox_modern"
  ) {
    return candidate;
  }
  return DEFAULT_EDITORIAL_STYLE_PRESET;
}

export function getEditorialStyleTokens(
  preset?: EditorialStylePresetId | string | null
): EditorialStyleTokens {
  return editorialStylePresets[resolveEditorialStylePresetId(preset)];
}

/**
 * P10 — Résout un preset de format éditorial par son identifiant
 * (`tab.manuscript.meta.editorialFormat`). Identifiant inconnu ou absent :
 * repli sur le format quotidien `ACTU_65S`. C'est le point d'entrée
 * consommateur du registre `editorialFormatPresets` : `editionBuilder` et
 * `EditorialWorkspace` en tirent la durée cible au lieu d'un `60` codé en dur.
 */
export function resolveEditorialFormatPreset(
  id?: string | null
): EditorialFormatPreset {
  const candidate = (id ?? "").trim();
  if (
    candidate &&
    Object.prototype.hasOwnProperty.call(motionConfig.editorialFormatPresets, candidate)
  ) {
    return motionConfig.editorialFormatPresets[
      candidate as EditorialFormatPresetId
    ];
  }
  return motionConfig.editorialFormatPresets.ACTU_65S;
}

/**
 * P10 — Intervalle de re-accroche d'un preset (secondes), ou `undefined`
 * si le preset n'en définit pas (seul `EXPLICATION_150S` en définit un :
 * 30 s). L'audit de réalisation (`broadcastCraftAudit`) le consomme via
 * son entrée `rehookIntervalSec`.
 */
export function getPresetRehookIntervalSec(
  preset?: EditorialFormatPreset | string | null
): number | undefined {
  const resolved =
    typeof preset === "string" || preset === undefined || preset === null
      ? resolveEditorialFormatPreset(preset)
      : preset;
  if (
    resolved &&
    "rehookIntervalSec" in resolved &&
    typeof resolved.rehookIntervalSec === "number" &&
    Number.isFinite(resolved.rehookIntervalSec) &&
    resolved.rehookIntervalSec > 0
  ) {
    return resolved.rehookIntervalSec;
  }
  return undefined;
}

export interface SubtitleLimits {
  maxLines: number;
  maxCharsPerLine: number;
}

/**
 * Limites de sous-titres : source unique de vérité.
 * Les valeurs du `subtitle` du preset éditorial priment toujours ; les
 * valeurs globales (motionConfig.maxSubtitleLines /
 * motionConfig.maxSubtitleCharactersPerLine) ne servent que de repli si un
 * preset ne définit pas de valeur finie. Ne pas lire les globales
 * directement dans le rendu : passer par ce résolveur.
 */
export function resolveSubtitleLimits(
  preset?: EditorialStylePresetId | string | null
): SubtitleLimits {
  const tokens = getEditorialStyleTokens(preset);
  const presetLines = tokens.subtitle.maxLines;
  const presetChars = tokens.subtitle.maxCharsPerLine;
  return {
    maxLines:
      typeof presetLines === "number" && Number.isFinite(presetLines) && presetLines > 0
        ? Math.floor(presetLines)
        : motionConfig.maxSubtitleLines,
    maxCharsPerLine:
      typeof presetChars === "number" && Number.isFinite(presetChars) && presetChars > 0
        ? Math.floor(presetChars)
        : motionConfig.maxSubtitleCharactersPerLine,
  };
}

export function getDefaultTtsVoice(kokoroActive = false): string {
  return kokoroActive
    ? motionConfig.tts.kokoroDefaultVoice
    : motionConfig.tts.defaultVoice;
}

/**
 * Bascules d'aperçu de l'éditeur — aperçu uniquement, jamais un blocage d'export.
 * - `mutePreview` : aperçu sans son (les sous-titres doivent raconter l'histoire seuls).
 * - `safeZoneOverlay` : superposition visuelle des zones sûres du studio
 *   (motionConfig.safeZones, via getSafeZoneRect) dans l'aperçu de l'éditeur.
 *   Il s'agit d'un repère visuel non bloquant : aucun contrôle d'export
 *   dur (notamment aucune règle publicitaire Meta 14 % / 35 %) n'est ajouté.
 * Câblage UI : src/components/EditPage/Preview/PreviewOutput.tsx —
 * bascules de session « Couper le son de l'aperçu » / « Afficher les zones
 * de sécurité » (état local, jamais persisté) ; VideofyPlayer reçoit
 * `muted` quand l'aperçu est coupé.
 */
export interface EditorPreviewToggles {
  mutePreview: boolean;
  safeZoneOverlay: boolean;
}

export const DEFAULT_EDITOR_PREVIEW_TOGGLES: EditorPreviewToggles = {
  mutePreview: false,
  safeZoneOverlay: false,
};

export function resolveEditorPreviewToggles(
  overrides?: Partial<EditorPreviewToggles> | null
): EditorPreviewToggles {
  return { ...DEFAULT_EDITOR_PREVIEW_TOGGLES, ...overrides };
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
