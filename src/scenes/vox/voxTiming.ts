/**
 * AI News Studio — Constantes de rythme Vox (module feuille, sans dépendance).
 *
 * Ces constantes vivaient dans src/config/motionConfig.ts, qui importe déjà
 * voxClassicTokens / voxModernTokens depuis voxTokens.ts : si voxTokens.ts
 * importait les constantes depuis motionConfig, le cycle motionConfig <->
 * voxTokens exposerait une erreur TDZ dès que voxTokens serait chargé en
 * premier (motionConfig évalue ses presets au chargement). Les constantes
 * vivent donc ici, sans import ; motionConfig les ré-exporte, donc
 * `import { VOX_TIMING } from "@/config/motionConfig"` continue de fonctionner.
 * Valeurs inchangées.
 */

// vox_classic : graphismes quantifiés image par image (12 i/s), caméra continue.
// Cf. quantizeGraphicTime / resolveVoxGraphicProgress dans voxTokens.ts.
export const VOX_CLASSIC_STEPPED_FPS = 12;
// Balayage de surlignage : 6 à 8 images à 24 i/s, soit environ 0,25 à 0,33 s.
export const VOX_HIGHLIGHT_SWEEP_FRAMES_MIN = 6;
export const VOX_HIGHLIGHT_SWEEP_FRAMES_MAX = 8;
export const VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS = 0.3;
// Zoom sur document : fenêtre de 2 à 4 s, surligneur synchronisé à la voix.
export const VOX_DOCUMENT_ZOOM_MIN_SECONDS = 2;
export const VOX_DOCUMENT_ZOOM_MAX_SECONDS = 4;
// Carte : un seul mouvement par plan, fenêtre de 2 à 5 s.
export const VOX_MAP_MOVE_MIN_SECONDS = 2;
export const VOX_MAP_MOVE_MAX_SECONDS = 5;
export const VOX_MAX_MAP_MOVES_PER_SHOT = 1;
// Étiquette : affichée au minimum 1,5 s pour rester lisible.
export const VOX_LABEL_MIN_DISPLAY_SECONDS = 1.5;
// Construction d'un graphique : 1 à 2 s, puis pause sur la valeur finale.
export const VOX_CHART_BUILD_MIN_SECONDS = 1;
export const VOX_CHART_BUILD_MAX_SECONDS = 2;

/** Regroupement des constantes de rythme Vox, à importer tel quel par le rendu. */
export const VOX_TIMING = {
  classicSteppedFps: VOX_CLASSIC_STEPPED_FPS,
  highlightSweepFramesMin: VOX_HIGHLIGHT_SWEEP_FRAMES_MIN,
  highlightSweepFramesMax: VOX_HIGHLIGHT_SWEEP_FRAMES_MAX,
  highlightSweepDurationSeconds: VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS,
  documentZoomMinSeconds: VOX_DOCUMENT_ZOOM_MIN_SECONDS,
  documentZoomMaxSeconds: VOX_DOCUMENT_ZOOM_MAX_SECONDS,
  mapMoveMinSeconds: VOX_MAP_MOVE_MIN_SECONDS,
  mapMoveMaxSeconds: VOX_MAP_MOVE_MAX_SECONDS,
  maxMapMovesPerShot: VOX_MAX_MAP_MOVES_PER_SHOT,
  labelMinDisplaySeconds: VOX_LABEL_MIN_DISPLAY_SECONDS,
  chartBuildMinSeconds: VOX_CHART_BUILD_MIN_SECONDS,
  chartBuildMaxSeconds: VOX_CHART_BUILD_MAX_SECONDS,
} as const;
export type VoxTiming = typeof VOX_TIMING;

/**
 * Fenêtre du balayage de surlignage, en unités de progression (0..1) sur le segment.
 * Le balayage dure VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS (0,3 s) ; comme la
 * progression est normalisée sur le segment, la fenêtre vaut 0,3 s / durée
 * du segment. Sans durée connue, on conserve la fenêtre historique de 0,5
 * pour ne pas modifier le rendu du chemin sans segmentTime/segmentDuration.
 */
export function highlightSweepWindowProgress(segmentDurationSeconds?: number): number {
  return typeof segmentDurationSeconds === "number" &&
    Number.isFinite(segmentDurationSeconds) &&
    segmentDurationSeconds > 0
    ? VOX_HIGHLIGHT_SWEEP_DURATION_SECONDS / segmentDurationSeconds
    : 0.5;
}
