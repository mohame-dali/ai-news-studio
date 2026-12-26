/**
 * AI News Studio — Cockpit (Milestone 2 Part C, item 1a).
 *
 * Feuille pure, zéro import : contrat de fraîcheur des segments, dérivation
 * locale de secours, éléments de la pellicule de contrôle et géométrie des
 * guides de cadrage. Aucune dépendance d'exécution (ni `@/types`, ni zod,
 * ni `motionConfig`) pour rester testable hors navigateur avec `tsx`.
 *
 * ## Contrat de fraîcheur (`StaleInfo`)
 *
 * Défini ici, il sera rempli par la piste « graphe de dépendances » quand
 * elle atterrira : la piste graphe compare l'empreinte des entrées d'un
 * segment (texte, média, voix) au moment du rendu (`renderedAt`) avec
 * l'empreinte actuelle (`inputsChangedAt`) et émet un `StaleInfo` par
 * segment. L'interface consommée par l'UI (`CockpitStaleBadge`,
 * `CockpitFilmstrip`) ne change pas : seul le producteur change.
 *
 * En attendant le graphe, `deriveLocalStaleInfo` approxime la fraîcheur
 * avec ce que le code sait déjà faire : `invalidateSegmentAudioDuration`
 * (`src/lib/manuscriptProcessor.ts`) et les `onChange` de `EditPage` /
 * `Segment` effacent `audioDuration`, `audioAlignment` et `wordTimings`
 * dès que le texte de narration change. Un segment avec un texte non vide
 * mais sans aucune donnée audio est donc « à actualiser ». Cette
 * approximation ne distingue pas « jamais rendu » de « rendu puis invalidé »
 * (les deux états se ressemblent après effacement) : c'est exactement le
 * trou que le graphe comblera avec `renderedAt` / `inputsChangedAt`.
 *
 * ## Statuts de la pellicule
 *
 * - `rendered` : données audio présentes (frais selon la dérivation locale).
 * - `stale` : `StaleInfo.stale` vrai (texte modifié depuis le rendu).
 * - `pending` : pas de texte ou pas encore de rendu audio.
 * - `failed` : jamais produit par la dérivation locale ; réservé à la
 *   piste file d'attente / rendu, qui signalera les échecs de rendu.
 *
 * ## Repères de mots (atWord)
 *
 * Les repères viennent des données réelles du segment, dans cet ordre :
 * `wordTimings` (`WordTimingSpan[]`), sinon `audioAlignment.words`
 * (`WordCue[]`). Sans aucune des deux : pas de repère (on n'invente pas
 * de minutage). Les positions sont des pourcentages de la durée du
 * segment, plafonnées à 60 repères par segment.
 *
 * ## Guides de cadrage
 *
 * `computeCrossCropRectPct` calcule le plus grand cadre de l'autre
 * orientation (16:9 dans un canevas 9:16 et inversement), centré, en
 * pourcentages — pure géométrie, aucune constante inventée. Le rectangle
 * « zone de sécurité » du studio reste celui de `motionConfig.safeZones`
 * via `getSafeZoneRect` (déjà utilisé par `PreviewOutput`).
 */

/** Nature d'une entrée dont la modification rend un segment obsolète. */
export type StaleInputKind = "text" | "media" | "voice";

/** Libellés français des natures d'entrée (affichage uniquement). */
export const STALE_INPUT_LABELS: Record<StaleInputKind, string> = {
  text: "Texte",
  media: "Média",
  voice: "Voix",
};

/**
 * Contrat de fraîcheur d'un segment.
 *
 * Producteur attendu : la piste « graphe de dépendances » (Milestone 2
 * Part C). Producteur de secours : `deriveLocalStaleInfo` (ci-dessous).
 * `renderedAt` / `inputsChangedAt` sont des dates ISO ou `null` quand
 * l'information n'existe pas encore (cas de la dérivation locale).
 */
export interface StaleInfo {
  segmentId: string;
  stale: boolean;
  staleInputs: StaleInputKind[];
  renderedAt: string | null;
  inputsChangedAt: string | null;
}

/** Statut d'un segment dans la pellicule de contrôle. */
export type FilmstripStatus = "rendered" | "stale" | "pending" | "failed";

/** Libellés français des statuts (affichage uniquement). */
export const FILMSTRIP_STATUS_LABELS: Record<FilmstripStatus, string> = {
  rendered: "Rendu",
  stale: "À actualiser",
  pending: "En attente",
  failed: "Échec",
};

/** Forme minimale d'un repère mot (commune à `WordTimingSpan` et `WordCue`). */
export interface CockpitWordSpan {
  word: string;
  startSec: number;
  endSec: number;
}

/** Forme minimale de `SegmentAudioAlignment` (alignement mot à mot). */
export interface CockpitAudioAlignment {
  audioDuration?: number;
  words?: Array<{ word: string; start: number; end: number }>;
}

/**
 * Forme minimale d'un `SegmentType`, structurelle : un vrai `SegmentType`
 * est assignable sans import de `@/types`. Tous les champs sont
 * optionnels (même `id`, repli « inconnu ») pour que la feuille reste
 * utilisable avec des segments partiels (tests, valeurs de formulaire
 * incomplètes, manuscrits en cours d'édition).
 */
export interface CockpitSegmentInput {
  id?: string | number;
  text?: string;
  texts?: Array<{ text?: string }>;
  audioDuration?: number;
  audioAlignment?: CockpitAudioAlignment | null;
  wordTimings?: CockpitWordSpan[];
  start?: number;
  end?: number;
  narrativeRole?: string;
  hookVariants?: string[];
}

/** Un repère mot positionné sur la durée d'un segment (pourcentages). */
export interface WordPin {
  word: string;
  startPct: number;
  endPct: number;
}

/** Un élément de la pellicule de contrôle. */
export interface FilmstripItem {
  segmentId: string;
  tabIndex: number;
  index: number;
  title: string;
  durationSec: number | null;
  status: FilmstripStatus;
  isHook: boolean;
  wordPins: WordPin[];
  staleInfo: StaleInfo | null;
}

/** Nombre maximal de repères mots affichés par segment. */
export const MAX_WORD_PINS_PER_SEGMENT = 60;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function segmentDisplayText(segment: CockpitSegmentInput): string {
  const raw =
    (typeof segment.text === "string" && segment.text.trim()) ||
    (Array.isArray(segment.texts) &&
      typeof segment.texts[0]?.text === "string" &&
      segment.texts[0].text.trim()) ||
    "";
  return raw;
}

function segmentHasAudio(segment: CockpitSegmentInput): boolean {
  if (typeof segment.audioDuration === "number" && segment.audioDuration > 0) {
    return true;
  }
  if (segment.audioAlignment !== undefined && segment.audioAlignment !== null) {
    return true;
  }
  return Array.isArray(segment.wordTimings) && segment.wordTimings.length > 0;
}

function segmentDurationSec(segment: CockpitSegmentInput): number | null {
  if (typeof segment.audioDuration === "number" && segment.audioDuration > 0) {
    return segment.audioDuration;
  }
  if (
    typeof segment.start === "number" &&
    typeof segment.end === "number" &&
    segment.end - segment.start > 0
  ) {
    return segment.end - segment.start;
  }
  return null;
}

/**
 * Dérivation locale de secours (voir l'en-tête) : un segment avec un texte
 * de narration non vide mais sans aucune donnée audio est « à actualiser ».
 * `renderedAt` / `inputsChangedAt` restent `null` : la dérivation locale
 * ne connaît pas les dates, seul le graphe de dépendances les fournira.
 */
export function deriveLocalStaleInfo(segment: CockpitSegmentInput): StaleInfo {
  const segmentId = String(segment.id ?? "inconnu");
  const hasText = segmentDisplayText(segment).length > 0;
  const stale = hasText && !segmentHasAudio(segment);
  return {
    segmentId,
    stale,
    staleInputs: stale ? ["text"] : [],
    renderedAt: null,
    inputsChangedAt: null,
  };
}

/** Statut d'un segment à partir de son `StaleInfo` (local ou graphe). */
export function statusForSegment(
  segment: CockpitSegmentInput,
  staleInfo?: StaleInfo | null
): FilmstripStatus {
  if (staleInfo?.stale) return "stale";
  if (segmentHasAudio(segment)) return "rendered";
  return "pending";
}

/**
 * Repères mots d'un segment, en pourcentages de sa durée.
 * Source : `wordTimings`, sinon `audioAlignment.words`. Sans durée ou
 * sans minutage : tableau vide (aucun repère inventé).
 */
export function wordPinsForSegment(
  segment: CockpitSegmentInput,
  durationSec: number | null
): WordPin[] {
  if (typeof durationSec !== "number" || !(durationSec > 0)) return [];
  let spans: CockpitWordSpan[] = [];
  if (Array.isArray(segment.wordTimings) && segment.wordTimings.length > 0) {
    spans = segment.wordTimings;
  } else if (
    segment.audioAlignment &&
    Array.isArray(segment.audioAlignment.words) &&
    segment.audioAlignment.words.length > 0
  ) {
    spans = segment.audioAlignment.words.map((cue) => ({
      word: cue.word,
      startSec: cue.start,
      endSec: cue.end,
    }));
  }
  if (spans.length === 0) return [];
  return spans.slice(0, MAX_WORD_PINS_PER_SEGMENT).map((span) => ({
    word: span.word,
    startPct: round2(Math.min(100, Math.max(0, (span.startSec / durationSec) * 100))),
    endPct: round2(
      Math.min(
        100,
        Math.max(0, (Math.max(span.startSec, span.endSec) / durationSec) * 100)
      )
    ),
  }));
}

function isHookSegment(
  segment: CockpitSegmentInput,
  indexInTab: number
): boolean {
  if (indexInTab === 0) return true;
  if (segment.narrativeRole === "HOOK") return true;
  return Array.isArray(segment.hookVariants) && segment.hookVariants.length > 0;
}

/**
 * Construit les éléments de la pellicule pour tous les onglets, dans
 * l'ordre. La durée de chaque segment vient d'abord du manuscrit traité
 * correspondant (même `id`, `audioDuration` puis `end - start`), puis du
 * segment brut. `staleById` (graphe ou dérivation locale) prime sur la
 * dérivation locale quand il est fourni pour un segment.
 */
export function buildFilmstripItems<S extends CockpitSegmentInput>(
  tabs: Array<{ manuscript?: { segments?: S[] } }>,
  processed: Array<{ segments?: S[] }>,
  staleById?: Record<string, StaleInfo> | null
): Array<FilmstripItem & { segment: S }> {
  const processedById = new Map<string, S>();
  for (const manuscript of Array.isArray(processed) ? processed : []) {
    for (const segment of manuscript?.segments ?? []) {
      if (segment && !processedById.has(String(segment.id))) {
        processedById.set(String(segment.id), segment);
      }
    }
  }

  const items: Array<FilmstripItem & { segment: S }> = [];
  (Array.isArray(tabs) ? tabs : []).forEach((tab, tabIndex) => {
    const segments = tab?.manuscript?.segments ?? [];
    segments.forEach((segment, index) => {
      const segmentId = String(segment.id ?? `seg-${tabIndex}-${index}`);
      const processedSegment = processedById.get(segmentId);
      const durationSec =
        segmentDurationSec(processedSegment ?? segment) ??
        segmentDurationSec(segment);
      const staleInfo =
        (staleById && staleById[segmentId]) || deriveLocalStaleInfo(segment);
      const text = segmentDisplayText(segment);
      // Repères mots : le segment traité d'abord, puis le segment brut
      // (le traité peut ne pas porter le minutage quand l'audio n'a pas
      // encore été resynchronisé après une édition du texte).
      const pinSource = processedSegment ?? segment;
      let wordPins = wordPinsForSegment(pinSource, durationSec);
      if (wordPins.length === 0 && processedSegment && processedSegment !== segment) {
        wordPins = wordPinsForSegment(segment, durationSec);
      }
      items.push({
        segmentId,
        tabIndex,
        index,
        title: text ? text.slice(0, 48) : `Séquence ${index + 1}`,
        durationSec,
        status: statusForSegment(processedSegment ?? segment, staleInfo),
        isHook: isHookSegment(segment, index),
        wordPins,
        staleInfo,
        segment,
      });
    });
  });
  return items;
}

/**
 * Plus grand rectangle centré de l'autre orientation, en pourcentages du
 * canevas : cadre 16:9 dans un aperçu vertical (9:16), cadre 9:16 dans un
 * aperçu horizontal (16:9). Montre ce qui survivrait à un recadrage.
 */
export function computeCrossCropRectPct(
  canvasWidth: number,
  canvasHeight: number,
  previewType: "Vertical" | "Horizontal"
): { left: number; top: number; width: number; height: number } {
  const targetRatio = previewType === "Vertical" ? 16 / 9 : 9 / 16;
  const canvasRatio =
    canvasWidth > 0 && canvasHeight > 0 ? canvasWidth / canvasHeight : targetRatio;
  let widthPct: number;
  let heightPct: number;
  if (canvasRatio >= targetRatio) {
    heightPct = 100;
    widthPct = (targetRatio / canvasRatio) * 100;
  } else {
    widthPct = 100;
    heightPct = (canvasRatio / targetRatio) * 100;
  }
  return {
    left: round2((100 - widthPct) / 2),
    top: round2((100 - heightPct) / 2),
    width: round2(widthPct),
    height: round2(heightPct),
  };
}

/** Durée en français (« 12,5 s ») ; « – » quand elle est inconnue. */
export function formatDurationFr(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "–";
  }
  return (
    new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 }).format(seconds) +
    " s"
  );
}
