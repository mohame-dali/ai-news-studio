/**
 * AI News Studio — Broadcast Craft Audit (Pure, Browser-Safe, Deterministic)
 *
 * Evaluates a French news script against measurable newsroom standards:
 * - "Écrire pour l'oreille" (franceinfo / AFP): short active sentences, zero passive heaviness, no JT clichés
 * - Human angle without fabrication: concrete everyday anchors grounded in facts (not abstract institutional prose)
 * - Short-form vertical directing (Reuters / Brut / HugoDécrypte / BBC): fast 3s hook, pattern interrupts,
 *   no static long beats (> 5 s without cut), and sharp anti-climax outro.
 */

import {
  NEWSROOM_STYLE_PROFILES,
  type NewsroomStyleProfile,
} from "./newsroomStyleRules";

/** Matches FINGERPRINT_LEGACY_WPS (2.5 words/sec) for deterministic pacing estimates. */
export const BROADCAST_CRAFT_WPS = 2.5;
export const HOOK_MAX_WORDS = 14;
export const SHORT_SENTENCE_MAX_WORDS = 20;
export const LONG_SENTENCE_MIN_WORDS = 29;
export const STATIC_BEAT_MAX_SEC = 5.0;
/** P8 — Fenêtre d'ouverture surveillée pour la variété des familles de mise en scène. */
export const STAGING_VARIETY_WINDOW_SEC = 15.0;
/** P8 — Durée maximale d'une même famille de mise en scène dans les 15 premières secondes. */
export const STAGING_VARIETY_MAX_SEC = 5.0;
/** P5 — Débit maximal mesuré : au-delà de 150 mots/min (2,5 mots/s), la voix TTS débite. */
export const MAX_MEASURED_WPM = 150;
export const MAX_MEASURED_WPS = 2.5;

/** Audio QC (qa-export) — Cible de loudness de l'export : −14 LUFS ± 1. */
export const AUDIO_QC_TARGET_LUFS = -14;
export const AUDIO_QC_LUFS_TOLERANCE = 1;
/** Audio QC (qa-export) — Plafond de crête vraie de l'export : −1 dBTP. */
export const AUDIO_QC_MAX_TRUE_PEAK_DBTP = -1;

export interface BroadcastVisualBeatInput {
  /** P8 — `visualType` Pass 2 (`visualCue.visualType`) du plan. */
  visualType?: string;
  wordCount?: number;
  durationSec?: number;
  /** P5 — Durée TTS mesurée du plan (secondes), quand elle est connue. */
  measuredDurationSec?: number;
  /**
   * P10 — Rôle narratif du plan (ex. `"HOOK"`, `"RE_HOOK"`) issu de Pass 2.
   * L'appelant mappe le rôle du beat ; sans rôle, la vérification de
   * re-accroche ne peut pas juger et reste silencieuse.
   */
  role?: string;
  label?: string;
}

export interface BroadcastCraftDirective {
  category: "oralite" | "humain" | "realisation";
  severity: "warning" | "info";
  message: string;
}

export interface BroadcastCraftReport {
  oralWriting: {
    totalSentences: number;
    shortSentenceRatio: number;
    avgSentenceWords: number;
    longSentencesCount: number;
    passiveVoiceMatches: string[];
    bannedIntroHits: string[];
    bannedOutroHits: string[];
  };
  humanAngle: {
    hasConcreteHumanAnchor: boolean;
    matchedAnchors: string[];
    institutionalOnlyRisk: boolean;
  };
  directing: {
    hookWordCount: number;
    hookEstimatedSec: number;
    hookTooSlow: boolean;
    maxConsecutiveSameVisual: number;
    repeatedVisualType?: string;
    monotonousVisualRun: boolean;
    /** P8 — Plus longue série de plans consécutifs partageant la même famille de mise en scène. */
    maxConsecutiveSameStaging: number;
    repeatedStagingFamily?: string;
    monotonousStagingRun: boolean;
    /** P8 — Une même famille de mise en scène persiste > 5 s dans les 15 premières secondes. */
    longStagingRunInFirst15Sec: boolean;
    longStagingRunType?: string;
    longStaticBeatsCount: number;
    weakOutroDetected: boolean;
    /** P5 — Plans dont le débit TTS mesuré dépasse 150 mots/min. */
    rushedBeatsCount: number;
    maxMeasuredWpm?: number;
    /** P7 — Un plan répète l'accroche mot pour mot. */
    repeatedHookBeat: boolean;
    /** P7 — La conclusion ne reprend aucun mot porteur de l'accroche. */
    missingHookCallback: boolean;
    /**
     * P10 — Plus long intervalle sans re-accroche (secondes) au-delà de
     * `rehookIntervalSec` : `true` quand un format long (EXPLICATION_150S,
     * 30 s) laisse passer plus de `rehookIntervalSec` sans plan HOOK /
     * RE_HOOK. Sans `rehookIntervalSec` ou sans rôle de plan : `false`.
     */
    missingRehook: boolean;
    maxHookGapSec?: number;
  };
  directives: BroadcastCraftDirective[];
}

export interface AuditBroadcastCraftInput {
  spokenSlots: string[];
  hookText?: string;
  closingText?: string;
  visualSequence?: BroadcastVisualBeatInput[];
  profileId?: NewsroomStyleProfile;
  /**
   * P10 — Intervalle de re-accroche du preset de format (secondes).
   * `EXPLICATION_150S` : 30 s. L'appelant le passe via
   * `getPresetRehookIntervalSec(resolveEditorialFormatPreset(format))`
   * (`src/config/motionConfig.ts`). Absent : aucune vérification de
   * re-accroche (les formats courts n'en ont pas besoin).
   */
  rehookIntervalSec?: number;

  /**
   * Audio QC (`scripts/qa-export.mjs`) — Mesures loudnorm de l'export :
   * niveau intégré (LUFS), crête vraie (dBTP) et plage dynamique (LRA).
   * Absent : aucune vérification audio (l'audit reste purement script).
   * `lra` est accepté mais ignoré pour l'instant ; un futur seuil pourra
   * en faire un critère de contrôle.
   */
  audioQc?: {
    integratedLufs?: number;
    truePeakDbtp?: number;
    lra?: number;
  };
}

const WORD_REGEX = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

const FRENCH_ABBREVIATIONS = new Set([
  "m",
  "mme",
  "mlle",
  "dr",
  "pr",
  "me",
  "st",
  "ste",
  "etc",
  "p",
  "pp",
  "vol",
  "ch",
  "fig",
  "env",
  "cf",
  "av",
  "ap",
  "n",
  "no",
]);

const UNIVERSAL_BANNED_INTROS = [
  "bonjour à tous",
  "bienvenue dans ce journal",
  "bienvenue dans cette vidéo",
  "aujourd'hui nous allons voir",
  "voici les actualités",
  "dans cette vidéo",
  "dans ce format",
  "dans cette explication",
];

const UNIVERSAL_BANNED_OUTROS = [
  "en conclusion",
  "en résumé",
  "ainsi s'achève ce sujet",
  "n'oubliez pas de vous abonner",
  "abonnez-vous",
  "merci d'avoir regardé",
  "à bientôt",
  "voilà c'est tout",
  "c'était tout pour aujourd'hui",
];

const WEAK_OUTRO_PATTERNS: RegExp[] = [
  /\breste\s+à\s+voir\b/i,
  /\bl['’]avenir\s+nous\s+(?:le\s+)?dira\b/i,
  /\baffaire\s+à\s+suivre\b/i,
  /\bce\s+dossier\s+n['’]a\s+pas\s+fini\b/i,
  /\bon\s+verra\s+bien\b/i,
];

// Stateless regex patterns (no persistent /g lastIndex bugs via matchAll with fresh regex or local copy)
const PASSIVE_AGENT_PATTERN =
  /\b(?:a\s+été|ont\s+été|avait\s+été|avaient\s+été|est|sont|sera|seront|fut|furent)\s+(?:[a-zàâäéèêëîïôöùûüÿç]+(?:é|ée|és|ées|i|ie|is|ies|u|ue|us|ues|t|te|ts|tes))\s+par\b/gi;

const IMPERSONAL_PASSIVE_PATTERN =
  /\bil\s+(?:a\s+été|est|sera|fut)\s+(?:décidé|annoncé|indiqué|confirmé|constaté|rappelé|noté|souligné|prévu|estimé|acté)\s+(?:que|qu['’]|de|d['’]|par)\b/gi;

const HUMAN_ANCHOR_TERMS: Array<{ label: string; regex: RegExp }> = [
  { label: "foyers", regex: /\bfoyers?\b/i },
  { label: "familles", regex: /\bfamilles?\b/i },
  { label: "ménages", regex: /\bménages?\b/i },
  { label: "salariés", regex: /\bsalariés?\b/i },
  { label: "travailleurs", regex: /\btravailleurs?\b|\btravailleuses?\b/i },
  { label: "employés", regex: /\bemployés?\b/i },
  { label: "étudiants", regex: /\bétudiants?\b|\bétudiantes?\b/i },
  { label: "retraités", regex: /\bretraités?\b|\bretraitées?\b/i },
  { label: "usagers", regex: /\busagers?\b|\busagères?\b/i },
  { label: "voyageurs", regex: /\bvoyageurs?\b|\bvoyageuses?\b/i },
  { label: "automobilistes", regex: /\bautomobilistes?\b/i },
  { label: "locataires", regex: /\blocataires?\b/i },
  { label: "propriétaires", regex: /\bpropriétaires?\b/i },
  { label: "consommateurs", regex: /\bconsommateurs?\b|\bconsommatrices?\b/i },
  { label: "patients", regex: /\bpatients?\b|\bpatientes?\b/i },
  { label: "élèves", regex: /\bélèves?\b/i },
  { label: "parents", regex: /\bparents?\b/i },
  { label: "habitants", regex: /\bhabitants?\b|\bhabitantes?\b/i },
  { label: "commerçants", regex: /\bcommerçants?\b|\bcommerçantes?\b/i },
  { label: "agriculteurs", regex: /\bagriculteurs?\b|\bagricultrices?\b/i },
  { label: "facture", regex: /\bfactures?\b/i },
  { label: "pouvoir d'achat", regex: /\bpouvoir\s+d['’]achat\b/i },
  { label: "salaire", regex: /\bsalaires?\b/i },
  { label: "loyer", regex: /\bloyers?\b/i },
  { label: "logement", regex: /\blogements?\b/i },
  { label: "transport", regex: /\btransports?\b|\bmétro\b|\btrains?\b|\bbus\b/i },
  { label: "école", regex: /\bécoles?\b|\blycées?\b|\bcollèges?\b|\buniversités?\b/i },
  { label: "hôpital", regex: /\bhôpitaux\b|\bhôpital\b|\bsoins?\b/i },
  { label: "emploi", regex: /\bemplois?\b|\bchômage\b|\bembauches?\b|\blicenciements?\b/i },
  { label: "retraite", regex: /\bretraites?\b|\bpensions?\b/i },
  { label: "panier / courses", regex: /\bcourses\b|\bpanier\b|\bsupermarchés?\b/i },
  { label: "énergie / carburant", regex: /\bélectricité\b|\bgaz\b|\bcarburants?\b|\bessence\b/i },
  { label: "impôts / taxes", regex: /\bimpôts?\b|\btaxes?\b|\bcotisations?\b/i },
  { label: "quotidien", regex: /\bquotidien\b|\bconcrètement\b/i },
  { label: "adresse directe", regex: /\bpour\s+vous\b|\bvotre\s+(?:facture|loyer|salaire|budget|quotidien|impôt|retraite|trajet)\b/i },
];

const INSTITUTIONAL_TERM_REGEXES: RegExp[] = [
  /\bministères?\b/i,
  /\bgouvernements?\b/i,
  /\bparlements?\b/i,
  /\bcommissions?\b/i,
  /\bassemblée\b/i,
  /\bsénat\b/i,
  /\bdécrets?\b/i,
  /\binstitutions?\b/i,
  /\bautorités?\b/i,
  /\bconseils?\b/i,
  /\badministrations?\b/i,
  /\bexécutif\b/i,
  /\bcommuniqués?\b/i,
  /\brapports?\b/i,
  /\bnégociations?\b/i,
  /\btraités?\b/i,
  /\bprotocoles?\b/i,
  /\bdéclaration\s+officielle\b/i,
  /\bsommet\b/i,
  /\bagences?\b/i,
];

function countWords(text: string): number {
  const matches = text.match(WORD_REGEX);
  return matches ? matches.length : 0;
}

function normalizeForPhraseMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[\u00A0\u202F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** P7 — Mots grammaticaux français exclus de la comparaison accroche / conclusion. */
const FRENCH_CONTENT_STOPWORDS = new Set([
  "le", "la", "les", "de", "des", "du", "un", "une", "et", "est", "dans",
  "pour", "que", "qui", "ce", "cet", "cette", "ces", "il", "ils", "elle",
  "elles", "nous", "vous", "avec", "sur", "par", "au", "aux", "en", "ne",
  "pas", "plus", "moins", "être", "avoir", "faire", "comme", "mais", "donc",
  "car", "ou", "si", "son", "sa", "ses", "mon", "ma", "mes", "ton", "ta",
  "tes", "notre", "votre", "leur", "leurs", "y", "à", "a", "ont", "sont",
  "cest", "estce", "quand", "comment", "pourquoi", "où", "tout", "tous",
  "toute", "toutes", "très", "aussi", "alors", "après", "avant", "chez",
  "sans", "entre", "encore", "déjà", "ici", "là", "merci",
]);

/**
 * P7 — Mots porteurs d'un texte (≥ 3 lettres, accents repliés, mots
 * grammaticaux exclus) : servent à vérifier que la conclusion rappelle
 * l'accroche au lieu de partir ailleurs.
 */
function contentWords(text: string): Set<string> {
  const folded = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  const words = folded.match(/[\p{L}\p{N}]+/gu) ?? [];
  const out = new Set<string>();
  for (const w of words) {
    if (w.length >= 3 && !FRENCH_CONTENT_STOPWORDS.has(w)) out.add(w);
  }
  return out;
}

export function splitFrenchBroadcastSentences(text: string): string[] {
  const cleaned = text.replace(/[\u00A0\u202F]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch !== "." && ch !== "!" && ch !== "?" && ch !== "…") continue;

    // Skip decimal points (e.g. 1.5)
    if (ch === "." && i > 0 && i + 1 < cleaned.length && /\d/.test(cleaned[i - 1]) && /\d/.test(cleaned[i + 1])) {
      continue;
    }

    // Skip French abbreviations like "M.", "Mme.", "Dr.", "etc."
    if (ch === ".") {
      const before = cleaned.slice(Math.max(0, i - 8), i);
      const tokenMatch = before.match(/([a-zàâäéèêëîïôöùûüÿç]+)$/i);
      const abbr = tokenMatch?.[1].toLowerCase();
      if (abbr && FRENCH_ABBREVIATIONS.has(abbr)) {
        const after = cleaned.slice(i + 1);
        const endsWithEtcSentence = abbr === "etc" && /^\s+\p{Lu}/u.test(after);
        if (!endsWithEtcSentence) {
          continue;
        }
      }
      // Collapse ellipsis "..."
      if (cleaned[i + 1] === ".") continue;
    }

    const nextChar = cleaned[i + 1];
    if (nextChar !== undefined && !/\s|["»”)]/.test(nextChar)) {
      continue;
    }

    const candidate = cleaned.slice(start, i + 1).trim();
    if (countWords(candidate) > 0) {
      sentences.push(candidate);
    }
    start = i + 1;
  }

  const trailing = cleaned.slice(start).trim();
  if (countWords(trailing) > 0) {
    sentences.push(trailing);
  }

  return sentences;
}

function collectPassiveMatches(text: string): string[] {
  const matches = new Set<string>();
  const normalized = text.replace(/[\u00A0\u202F]/g, " ").replace(/\s+/g, " ");

  for (const m of normalized.matchAll(new RegExp(PASSIVE_AGENT_PATTERN.source, "gi"))) {
    matches.add(m[0].trim());
  }
  for (const m of normalized.matchAll(new RegExp(IMPERSONAL_PASSIVE_PATTERN.source, "gi"))) {
    matches.add(m[0].trim());
  }

  return Array.from(matches).slice(0, 6);
}

function collectPhraseHits(normalizedText: string, phrases: string[]): string[] {
  const hits: string[] = [];
  const seen = new Set<string>();
  for (const raw of phrases) {
    const p = normalizeForPhraseMatch(raw);
    if (!p || seen.has(p)) continue;
    if (normalizedText.includes(p)) {
      seen.add(p);
      hits.push(raw);
    }
  }
  return hits;
}

function normalizeVisualType(raw?: string): string {
  const v = (raw || "").trim().toLowerCase();
  return v || "documentary";
}

/**
 * P8 — Famille de mise en scène d'un plan, dérivée de son `visualType`.
 * Depuis 69836d38 (`src/scenes/renderFrameAtTime.ts`), la mise en page de
 * l'édition est autoritaire pour tous les `visualType` : le moteur ne
 * bascule plus vers `classic-bottom` pour les supports graphiques, donc
 * l'audit NE prédit plus la mise en page (l'ancien miroir
 * `resolveBeatLayoutMode` prédisait `classic-bottom` pour ces plans, ce
 * que le rendu ne produit plus). Ce qui varie réellement entre deux plans,
 * dans les deux mises en page, c'est la mise en scène : les supports
 * graphiques (`map`, `quote_card`, `data_chart`, `kinetic_typography`,
 * `vector_scene`) sont mis en scène en Tier 1 (graphique vérifié /
 * flashcard), les plans `documentary` occupent le viewport documentaire.
 * Le contrôle de variété porte donc sur l'alternance de ces deux
 * familles, pas sur la mise en page.
 */
function resolveBeatStagingFamily(visualType: string): "graphique" | "documentaire" {
  const v = normalizeVisualType(visualType);
  if (
    v === "map" ||
    v === "quote_card" ||
    v === "data_chart" ||
    v === "kinetic_typography" ||
    v === "vector_scene"
  ) {
    return "graphique";
  }
  return "documentaire";
}

export function auditBroadcastCraft(input: AuditBroadcastCraftInput): BroadcastCraftReport {
  const profileSpec = input.profileId ? NEWSROOM_STYLE_PROFILES[input.profileId] : NEWSROOM_STYLE_PROFILES.neutre_jt;
  const cleanedSlots = input.spokenSlots.map((s) => (s || "").trim()).filter(Boolean);
  const fullText = cleanedSlots.join(" ").trim();
  const totalWords = countWords(fullText);

  const sentences = cleanedSlots.flatMap((slot) => splitFrenchBroadcastSentences(slot));
  const totalSentences = sentences.length;
  const sentenceWordCounts = sentences.map(countWords);
  const shortCount = sentenceWordCounts.filter((w) => w <= SHORT_SENTENCE_MAX_WORDS).length;
  const longSentencesCount = sentenceWordCounts.filter((w) => w >= LONG_SENTENCE_MIN_WORDS).length;
  const shortSentenceRatio =
    totalSentences > 0 ? Number((shortCount / totalSentences).toFixed(2)) : 0;
  const avgSentenceWords =
    totalSentences > 0
      ? Number((sentenceWordCounts.reduce((a, b) => a + b, 0) / totalSentences).toFixed(1))
      : 0;

  const passiveVoiceMatches = collectPassiveMatches(fullText);

  const hookSource = (input.hookText ?? cleanedSlots[0] ?? "").trim();
  const closingSource = (input.closingText ?? cleanedSlots[cleanedSlots.length - 1] ?? "").trim();
  const normalizedOpening = normalizeForPhraseMatch(hookSource);
  const normalizedClosing = normalizeForPhraseMatch(closingSource);

  const introCatalog = [...UNIVERSAL_BANNED_INTROS, ...profileSpec.bannedIntros];
  const outroCatalog = [...UNIVERSAL_BANNED_OUTROS, ...profileSpec.bannedOutros];

  const bannedIntroHits = collectPhraseHits(normalizedOpening, introCatalog);
  const bannedOutroHits = collectPhraseHits(normalizedClosing, outroCatalog);

  const matchedAnchors = HUMAN_ANCHOR_TERMS.filter((term) => term.regex.test(fullText)).map(
    (term) => term.label
  );
  const institutionalTermCount = INSTITUTIONAL_TERM_REGEXES.filter((rx) => rx.test(fullText)).length;
  const hasConcreteHumanAnchor = matchedAnchors.length > 0;
  const institutionalOnlyRisk =
    totalWords >= 25 && !hasConcreteHumanAnchor && institutionalTermCount >= 2;

  const hookFirstSentence = splitFrenchBroadcastSentences(hookSource)[0] ?? hookSource;
  const hookWordCount = countWords(hookFirstSentence);
  const hookEstimatedSec = Number((hookWordCount / BROADCAST_CRAFT_WPS).toFixed(1));
  const hookTooSlow = hookWordCount > HOOK_MAX_WORDS;

  const visualSequence = input.visualSequence ?? [];
  let maxConsecutiveSameVisual = visualSequence.length > 0 ? 1 : 0;
  let repeatedVisualType: string | undefined;
  let currentRun = 0;
  let prevType = "";

  // P8 — Variété des familles de mise en scène : même suivi, mais sur la
  // famille dérivée du `visualType` (support graphique mis en scène en
  // Tier 1 vs plan documentaire), et durée cumulée de chaque série dans
  // les 15 premières secondes. Ce n'est pas une prédiction de mise en
  // page : depuis 69836d38, la mise en page est celle de l'édition pour
  // tous les plans.
  let maxConsecutiveSameStaging = visualSequence.length > 0 ? 1 : 0;
  let repeatedStagingFamily: string | undefined;
  let currentStagingRun = 0;
  let prevStaging: "graphique" | "documentaire" | "" = "";
  let elapsedSec = 0;
  let currentStagingOverlapSec = 0;
  let longStagingRunInFirst15Sec = false;
  let longStagingRunType: string | undefined;
  const closeStagingRun = () => {
    if (currentStagingOverlapSec > STAGING_VARIETY_MAX_SEC && !longStagingRunInFirst15Sec) {
      longStagingRunInFirst15Sec = true;
      longStagingRunType = prevStaging || undefined;
    }
    currentStagingOverlapSec = 0;
  };

  let longStaticBeatsCount = 0;
  // P10 — Re-accroche : on retient le début de chaque plan HOOK / RE_HOOK
  // pour mesurer ensuite le plus long intervalle sans relance.
  const hookBeatStartTimes: number[] = [];
  // P5 — Débit mesuré : on compare la durée TTS réelle de chaque plan à son
  // nombre de mots. Au-delà de 150 mots/min (2,5 mots/s), la voix débite et
  // le spectateur décroche : avertissement non bloquant, jamais un blocage.
  let rushedBeatsCount = 0;
  let maxMeasuredWpm = 0;
  let rushedBeatLabel: string | undefined;
  for (const beat of visualSequence) {
    const vType = normalizeVisualType(beat.visualType);
    if (vType === prevType) {
      currentRun += 1;
    } else {
      prevType = vType;
      currentRun = 1;
    }
    if (currentRun > maxConsecutiveSameVisual) {
      maxConsecutiveSameVisual = currentRun;
      if (currentRun >= 2) {
        repeatedVisualType = vType;
      }
    }

    const estimatedDuration =
      typeof beat.durationSec === "number" && beat.durationSec > 0
        ? beat.durationSec
        : (beat.wordCount ?? 0) / BROADCAST_CRAFT_WPS;
    if (estimatedDuration > STATIC_BEAT_MAX_SEC) {
      longStaticBeatsCount += 1;
    }

    if (
      typeof beat.measuredDurationSec === "number" &&
      beat.measuredDurationSec > 0 &&
      (beat.wordCount ?? 0) > 0
    ) {
      const measuredWpm = (beat.wordCount ?? 0) / (beat.measuredDurationSec / 60);
      if (measuredWpm > maxMeasuredWpm) maxMeasuredWpm = measuredWpm;
      if (measuredWpm > MAX_MEASURED_WPM) {
        rushedBeatsCount += 1;
        rushedBeatLabel = rushedBeatLabel ?? beat.label ?? undefined;
      }
    }

    const beatStaging = resolveBeatStagingFamily(vType);
    if (beatStaging === prevStaging) {
      currentStagingRun += 1;
    } else {
      closeStagingRun();
      prevStaging = beatStaging;
      currentStagingRun = 1;
    }
    if (currentStagingRun > maxConsecutiveSameStaging) {
      maxConsecutiveSameStaging = currentStagingRun;
      if (currentStagingRun >= 2) {
        repeatedStagingFamily = beatStaging;
      }
    }
    const beatStartSec = elapsedSec;
    const beatEndSec = elapsedSec + estimatedDuration;
    const beatRole = (beat.role ?? "").trim().toUpperCase();
    if (beatRole === "HOOK" || beatRole === "RE_HOOK") {
      hookBeatStartTimes.push(beatStartSec);
    }
    currentStagingOverlapSec += Math.max(
      0,
      Math.min(beatEndSec, STAGING_VARIETY_WINDOW_SEC) -
        Math.max(beatStartSec, 0)
    );
    elapsedSec = beatEndSec;
  }
  closeStagingRun();

  const monotonousVisualRun = maxConsecutiveSameVisual >= 2;
  const monotonousStagingRun = maxConsecutiveSameStaging >= 2;
  const weakOutroDetected =
    bannedOutroHits.length > 0 ||
    WEAK_OUTRO_PATTERNS.some((rx) => rx.test(closingSource));

  // P7 — Verrouillage accroche / conclusion (avertissements, jamais de blocage).
  const normalizedHookSentence = normalizeForPhraseMatch(hookFirstSentence);
  let repeatedHookBeat = false;
  for (const slot of cleanedSlots.slice(1)) {
    const normalizedSlot = normalizeForPhraseMatch(slot);
    const slotFirstSentence = splitFrenchBroadcastSentences(slot)[0] ?? slot;
    if (
      normalizedOpening.length > 0 &&
      (normalizedSlot === normalizedOpening ||
        normalizeForPhraseMatch(slotFirstSentence) === normalizedHookSentence)
    ) {
      repeatedHookBeat = true;
      break;
    }
  }
  const hookContent = contentWords(hookSource);
  const closingContent = contentWords(closingSource);
  let missingHookCallback = false;
  if (hookContent.size > 0 && closingContent.size > 0) {
    missingHookCallback = ![...hookContent].some((w) => closingContent.has(w));
  }

  // P10 — Re-accroche (EXPLICATION_150S : 30 s) : un format long ne tient
  // que si une nouvelle question relance l'attention régulièrement.
  // Intervalle mesuré entre les débuts des plans HOOK / RE_HOOK et jusqu'à
  // la fin de l'édition ; avertissement non bloquant, jamais un blocage.
  // Sans `rehookIntervalSec` ou sans aucun plan HOOK / RE_HOOK : pas de
  // verdict (l'appelant ne connaît pas le format ou ne mappe pas les rôles).
  const rehookIntervalSec = input.rehookIntervalSec;
  let missingRehook = false;
  let maxHookGapSec: number | undefined;
  if (
    typeof rehookIntervalSec === "number" &&
    rehookIntervalSec > 0 &&
    hookBeatStartTimes.length > 0
  ) {
    const hookEnds = [...hookBeatStartTimes, elapsedSec];
    let maxGap = 0;
    for (let i = 1; i < hookEnds.length; i++) {
      maxGap = Math.max(maxGap, hookEnds[i] - hookEnds[i - 1]);
    }
    maxHookGapSec = Math.round(maxGap * 10) / 10;
    missingRehook = maxGap > rehookIntervalSec;
  }

  const directives: BroadcastCraftDirective[] = [];

  if (bannedIntroHits.length > 0) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message: `Entrée molle détectée (« ${bannedIntroHits[0]} ») : supprimez toute salutation et attaquez directement par le fait ou l'enjeu.`,
    });
  }

  if (hookTooSlow) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message: `Accroche trop lente (${hookWordCount} mots, ~${hookEstimatedSec} s) : visez ≤ ${HOOK_MAX_WORDS} mots (3 à 4 s max) pour retenir le spectateur.`,
    });
  }

  if (totalSentences > 0 && shortSentenceRatio < 0.65) {
    directives.push({
      category: "oralite",
      severity: "warning",
      message: `Oralité faible : seulement ${Math.round(shortSentenceRatio * 100)} % des phrases font ≤ ${SHORT_SENTENCE_MAX_WORDS} mots (moyenne ${avgSentenceWords}). Coupez en phrases courtes sujet-verbe-complément.`,
    });
  }

  if (longSentencesCount > 0) {
    directives.push({
      category: "oralite",
      severity: "warning",
      message: `${longSentencesCount} phrase${longSentencesCount > 1 ? "s" : ""} dépasse${longSentencesCount > 1 ? "nt" : ""} 28 mots : à l'oreille, le spectateur décroche dès la deuxième subordonnée.`,
    });
  }

  if (passiveVoiceMatches.length > 0) {
    directives.push({
      category: "oralite",
      severity: "info",
      message: `Voix passive détectée (${passiveVoiceMatches.slice(0, 2).map((m) => `« ${m} »`).join(", ")}) : passez à la voix active pour rendre le récit plus direct.`,
    });
  }

  if (institutionalOnlyRisk) {
    directives.push({
      category: "humain",
      severity: "warning",
      message: "Angle trop institutionnel : aucun impact humain ou quotidien concret n'apparaît. Reliez les faits aux personnes concernées présentes dans les sources (sans rien inventer).",
    });
  } else if (totalWords >= 25 && !hasConcreteHumanAnchor) {
    directives.push({
      category: "humain",
      severity: "info",
      message: "Aucun repère concret du quotidien détecté (ménages, salariés, facture, transport, emploi…) : précisez ce que cela change réellement si les sources le permettent.",
    });
  }

  if (monotonousVisualRun && repeatedVisualType) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message: `${maxConsecutiveSameVisual} plans consécutifs utilisent le même type visuel (« ${repeatedVisualType} ») : variez le support visuel pour créer une rupture de rythme.`,
    });
  }

  if (monotonousStagingRun && repeatedStagingFamily) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message: `${maxConsecutiveSameStaging} plans consécutifs restent sur la même famille de mise en scène (« ${repeatedStagingFamily} ») : alternez les supports graphiques (carte, citation, chiffre) et les plans documentaires pour créer une rupture visuelle.`,
    });
  }

  if (longStagingRunInFirst15Sec && longStagingRunType) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message: `La famille de mise en scène « ${longStagingRunType} » persiste plus de ${STAGING_VARIETY_MAX_SEC} s dans les ${STAGING_VARIETY_WINDOW_SEC} premières secondes : insérez un plan de l'autre famille avant ${STAGING_VARIETY_MAX_SEC} s pour éviter le décrochage.`,
    });
  }

  if (longStaticBeatsCount > 0) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message: `${longStaticBeatsCount} plan${longStaticBeatsCount > 1 ? "s" : ""} dépasse${longStaticBeatsCount > 1 ? "nt" : ""} ${STATIC_BEAT_MAX_SEC} s sans coupe : découpez ou ajoutez des plans de coupe B-roll toutes les 2 à 4 s.`,
    });
  }

  if (rushedBeatsCount > 0) {
    directives.push({
      category: "oralite",
      severity: "warning",
      message: `Débit TTS trop rapide : ${rushedBeatsCount} plan${rushedBeatsCount > 1 ? "s" : ""} dépasse${rushedBeatsCount > 1 ? "nt" : ""} ${MAX_MEASURED_WPM} mots/min (max ${Math.round(maxMeasuredWpm)} mots/min${rushedBeatLabel ? `, plan « ${rushedBeatLabel} »` : ""}) : ralentissez la voix ou coupez le texte du plan.`,
    });
  }

  // Audio QC (qa-export) — Vérification loudnorm de l'export, non bloquante :
  // un niveau hors cible ou une crête vraie trop haute se corrige au mixage,
  // jamais en réécrivant le script. `lra` est accepté mais ignoré pour
  // l'instant (un futur seuil pourra en faire un critère de contrôle).
  // Champs absents ou NaN : silencieux (mesure indisponible, pas d'alerte).
  const audioQc = input.audioQc;
  if (audioQc) {
    const { integratedLufs, truePeakDbtp } = audioQc;
    if (
      typeof integratedLufs === "number" &&
      Number.isFinite(integratedLufs) &&
      Math.abs(integratedLufs - AUDIO_QC_TARGET_LUFS) > AUDIO_QC_LUFS_TOLERANCE
    ) {
      directives.push({
        category: "realisation",
        severity: "warning",
        message: `Niveau audio hors cible : ${integratedLufs} LUFS mesurés (cible −14 LUFS ± 1) : renormalisez l'export à −14 LUFS avant diffusion.`,
      });
    }
    if (
      typeof truePeakDbtp === "number" &&
      Number.isFinite(truePeakDbtp) &&
      truePeakDbtp > AUDIO_QC_MAX_TRUE_PEAK_DBTP
    ) {
      directives.push({
        category: "realisation",
        severity: "warning",
        message: `Crête vraie trop haute : ${truePeakDbtp} dBTP mesurés (plafond −1 dBTP) : baissez le gain ou limitez l'export pour éviter l'écrêtage.`,
      });
    }
  }

  if (repeatedHookBeat) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message: "Un plan répète l'accroche mot pour mot : reformulez-le ou coupez-le, la répétition fait décrocher le spectateur.",
    });
  }

  if (missingHookCallback) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message: `La conclusion ne reprend aucun mot porteur de l'accroche (« ${hookFirstSentence} ») : rappelez la question de départ pour boucler le récit.`,
    });
  }

  if (
    missingRehook &&
    typeof rehookIntervalSec === "number" &&
    typeof maxHookGapSec === "number"
  ) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message: `Aucune re-accroche pendant ${maxHookGapSec} s (intervalle cible : ${rehookIntervalSec} s) : ajoutez une nouvelle question ou un rebondissement pour relancer l'attention.`,
    });
  }

  if (weakOutroDetected) {
    directives.push({
      category: "realisation",
      severity: "warning",
      message:
        bannedOutroHits.length > 0
          ? `Formule de fin à éviter (« ${bannedOutroHits[0]} ») : terminez net sur un enjeu ouvert, une conséquence ou un rappel de l'accroche.`
          : "Chute évasive détectée : remplacez-la par un fait concret, une échéance ou une question ouverte ancrée dans les sources.",
    });
  }

  return {
    oralWriting: {
      totalSentences,
      shortSentenceRatio,
      avgSentenceWords,
      longSentencesCount,
      passiveVoiceMatches,
      bannedIntroHits,
      bannedOutroHits,
    },
    humanAngle: {
      hasConcreteHumanAnchor,
      matchedAnchors,
      institutionalOnlyRisk,
    },
    directing: {
      hookWordCount,
      hookEstimatedSec,
      hookTooSlow,
      maxConsecutiveSameVisual,
      ...(repeatedVisualType ? { repeatedVisualType } : {}),
      monotonousVisualRun,
      maxConsecutiveSameStaging,
      ...(repeatedStagingFamily ? { repeatedStagingFamily } : {}),
      monotonousStagingRun,
      longStagingRunInFirst15Sec,
      ...(longStagingRunType ? { longStagingRunType } : {}),
      longStaticBeatsCount,
      weakOutroDetected,
      rushedBeatsCount,
      ...(maxMeasuredWpm > 0 ? { maxMeasuredWpm: Math.round(maxMeasuredWpm * 10) / 10 } : {}),
      repeatedHookBeat,
      missingHookCallback,
      missingRehook,
      ...(maxHookGapSec !== undefined ? { maxHookGapSec } : {}),
    },
    directives,
  };
}
