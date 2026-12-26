/**
 * AI News Studio — Cockpit (Milestone 2 Part C, item 1a).
 *
 * Feuille pure : contrat de fraîcheur des segments, dérivation locale de
 * secours, adaptation du graphe de dépendances, éléments de la pellicule
 * de contrôle et géométrie des guides de cadrage. Zéro import d'exécution
 * (ni `@/types`, ni zod, ni `motionConfig`) pour rester testable hors
 * navigateur avec `tsx` ; un seul import de *types* depuis
 * `./staleGraph` (effacé à la compilation), qui lie à la compilation
 * le contrat de l'UI à celui du graphe.
 *
 * ## Contrat de fraîcheur (`StaleInfo`)
 *
 * Défini ici, il est rempli par la piste « graphe de dépendances »
 * (`src/lib/staleGraph.ts`) quand elle a enregistré un rendu pour le
 * segment, sinon par la dérivation locale ci-dessous. Le graphe compare
 * l'empreinte des entrées d'un segment (texte, sources, média, voix,
 * format) au moment du rendu (`renderedAt`) avec l'empreinte actuelle
 * (`inputsChangedAt`) et émet un `StaleInfo` par segment — avec un
 * vocabulaire et des horodatages différents de ceux de l'UI, d'où
 * l'adaptateur `staleInfoFromGraph` (noms `script` → `text`,
 * `sources` / `preset` ajoutés, ms → ISO). L'interface consommée par
 * l'UI (`CockpitStaleBadge`, `CockpitFilmstrip`) ne change pas : seul
 * le producteur change (`preferGraphStaleInfo`).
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

/** Noms d'entrées du graphe (producteur) — voir `staleGraph.ts`. */
import type {
  SegmentInputs,
  StaleInfo as GraphStaleInfo,
  StaleInputName,
} from "./staleGraph";

/**
 * Nature d'une entrée dont la modification rend un segment obsolète
 * (vocabulaire de l'UI). Le graphe nomme les mêmes entrées
 * `script` / `sources` / `media` / `voice` / `preset` ; la traduction
 * est `staleInfoFromGraph` (ci-dessous). `sources` et `preset` n'ont
 * pas d'équivalent dans la dérivation locale (qui ne voit que le texte)
 * : elles n'apparaissent que via le graphe.
 */
export type StaleInputKind = "text" | "media" | "voice" | "sources" | "preset";

/** Libellés français des natures d'entrée (affichage uniquement). */
export const STALE_INPUT_LABELS: Record<StaleInputKind, string> = {
  text: "Texte",
  media: "Média",
  voice: "Voix",
  sources: "Sources",
  preset: "Format",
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
  texts?: Array<{ text?: string; displayText?: string }>;
  mainMedia?: unknown;
  images?: Array<unknown>;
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

/**
 * Méta d'un manuscrit, telle qu'utilisée pour construire les entrées du
 * graphe (`SegmentInputs`) : sources éditoriales, voix et format.
 * La méta du manuscrit *traité* est préférée quand elle est disponible
 * (c'est celle que l'enregistreur d'export a vue) ; sinon la méta brute
 * de l'onglet — le traitement ne réécrit ni `sources` ni
 * `editorialFormat`, et `voice` n'y diffère que via la résolution
 * `tab.voice ?? meta.voice ?? voix par défaut` de `fetchData`
 * (`PreviewOutput`).
 */
export interface CockpitSegmentMeta {
  sources?: unknown;
  voice?: string | null;
  editorialFormat?: string | null;
}

/**
 * Contexte de construction des entrées d'un segment pour le graphe.
 * `segment` est le segment brut (formulaire / onglet) ;
 * `processedSegment` est le segment traité (`processManuscriptLocally`),
 * prioritaire pour le script : c'est celui que l'enregistreur d'export
 * a enregistré, et le traitement réécrit `texts` (une seule entrée,
 * `displayText` issu de `parsePronunciationText`). `defaultVoice` est
 * la voix par défaut de la configuration (`config.people.default.voice`)
 * — la même valeur que `ExportOptions.defaultVoice` à l'export ;
 * `stylePreset` est le preset du lecteur (`config.player.stylePreset`)
 * — la même valeur que `session.playerConfig.stylePreset` à l'export.
 */
export interface CockpitGraphInputsContext {
  segment: CockpitSegmentInput;
  processedSegment?: CockpitSegmentInput;
  meta?: CockpitSegmentMeta | null;
  defaultVoice?: string | null;
  stylePreset?: string | null;
}

/**
 * Construit les entrées courantes d'un segment pour le graphe de
 * dépendances, champ pour champ comme `collectBatchSegmentInputs`
 * (`src/services/videoExportRecorder.ts`) : la comparaison du graphe
 * (`checkSegmentStale`) ne vaut que si les deux côtés décrivent les
 * mêmes valeurs. En particulier, la voix ne reprend PAS `tab.voice`
 * directement : l'enregistreur utilise `defaultVoice ?? meta.voice`,
 * et c'est cette expression qui est reproduite ici (la voix propre à
 * chaque story est déjà fondue dans `meta.voice` du manuscrit traité
 * par `fetchData`). L'identifiant est celui du segment brut (même
 * repli « inconnu » que `deriveLocalStaleInfo`) : si le segment brut
 * n'a pas d'`id`, le graphe ne trouvera pas l'enregistrement — on
 * retombe alors sur la dérivation locale, jamais sur un faux « périmé ».
 */
export function buildSegmentInputs(
  context: CockpitGraphInputsContext
): SegmentInputs {
  const scriptSource = context.processedSegment ?? context.segment;
  const spokenParts = [scriptSource.text ?? ""];
  for (const line of scriptSource.texts ?? []) {
    spokenParts.push(line.displayText || line.text || "");
  }
  const meta = context.meta ?? null;
  // Média : le traitement ne réécrit pas le média (`mainMedia` vaut
  // `mainMedia ?? images[0]`, `images` est reconstruit autour) — le
  // segment brut donne donc la même valeur que le segment traité, avec
  // moins de dépendance à la présence du traité.
  return {
    segmentId: String(context.segment.id ?? "inconnu"),
    script: spokenParts.join("\n"),
    sources: meta?.sources ?? [],
    media: context.segment.mainMedia ?? context.segment.images?.[0] ?? null,
    voice: context.defaultVoice ?? meta?.voice ?? "",
    preset: context.stylePreset ?? meta?.editorialFormat ?? "",
  };
}

/** Traduction des noms d'entrées du graphe vers le vocabulaire de l'UI. */
const GRAPH_TO_UI_INPUT: Record<StaleInputName, StaleInputKind> = {
  script: "text",
  sources: "sources",
  media: "media",
  voice: "voice",
  preset: "preset",
};

/** Horodatage (ms, époque) → date ISO ; `null` (ou invalide) reste `null`. */
function graphTimestampToIso(ms: number | null): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

/**
 * Adapte un `StaleInfo` du graphe (`src/lib/staleGraph.ts`, horodatages
 * en ms, noms d'entrées `script` / `sources` / `media` / `voice` /
 * `preset`) vers le contrat consommé par l'UI (dates ISO, noms
 * `text` / `sources` / `media` / `voice` / `preset`). Fonction pure.
 * L'ordre des entrées est celui du graphe (script, sources, media,
 * voice, preset), simplement traduit.
 */
export function staleInfoFromGraph(graphInfo: GraphStaleInfo): StaleInfo {
  return {
    segmentId: graphInfo.segmentId,
    stale: graphInfo.stale,
    staleInputs: graphInfo.staleInputs.map((name) => GRAPH_TO_UI_INPUT[name]),
    renderedAt: graphTimestampToIso(graphInfo.renderedAt),
    inputsChangedAt: graphTimestampToIso(graphInfo.inputsChangedAt),
  };
}

/**
 * Producteur préféré : le graphe quand il a enregistré un rendu pour le
 * segment (`renderedAt` non `null`), sinon la dérivation locale de
 * secours. Le graphe ne sait rien d'un segment jamais exporté dans
 * cette session — le cockpit doit alors continuer de fonctionner avec
 * la dérivation locale.
 */
export function preferGraphStaleInfo(
  local: StaleInfo,
  graphInfo: GraphStaleInfo | null | undefined
): StaleInfo {
  if (graphInfo && graphInfo.renderedAt !== null) {
    return staleInfoFromGraph(graphInfo);
  }
  return local;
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
